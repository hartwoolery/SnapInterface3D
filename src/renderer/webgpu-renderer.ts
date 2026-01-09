import type { MeshData } from '../types/mesh';

/**
 * WebGPU renderer for real-time 3D scene rendering
 */
export class WebGPURenderer {
  private device: GPUDevice | null = null;
  private context: GPUCanvasContext | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private renderPipeline: GPURenderPipeline | null = null;
  private depthTexture: GPUTexture | null = null;
  private depthTextureView: GPUTextureView | null = null;
  private uniformBuffer: GPUBuffer | null = null;
  // Reused scratch buffers to avoid per-frame allocations (GC churn).
  private readonly uniformData: Float32Array = new Float32Array(48); // 2 mat4s + time + lightDir + lightColor + ambient
  private readonly viewMatrixScratch: Float32Array = new Float32Array(16);
  private readonly projMatrixScratch: Float32Array = new Float32Array(16);
  private readonly startTimeMs: number = performance.now();
  private light: { yaw: number; pitch: number; ambient: number; color: [number, number, number] } = {
    yaw: Math.PI * 0.25,
    pitch: Math.PI * 0.25,
    ambient: 0.30,
    color: [1.0, 1.0, 1.0]
  };
  private meshes: Map<string, MeshResources> = new Map();
  setLight(yaw: number, pitch: number, ambient: number, r: number, g: number, b: number): void {
    // Flip yaw sign so the Light direction 2D picker feels intuitive in X.
    // (cos is even, sin is odd) => this flips X response while keeping Z consistent.
    this.light.yaw = -yaw;
    this.light.pitch = pitch;
    this.light.ambient = ambient;
    this.light.color = [r, g, b];
  }

  private modelUniformBuffers: Map<string, GPUBuffer> = new Map();
  private fragmentShaderCode: string = '';
  private camera: { x: number; y: number; z: number; rotationX: number; rotationY: number } = {
    x: 0,
    y: 0,
    z: 5,
    rotationX: 0,
    rotationY: 0
  };
  
  async initialize(canvas: HTMLCanvasElement): Promise<void> {
    this.canvas = canvas;
    
    // Request WebGPU adapter and device
    if (!navigator.gpu) {
      throw new Error('WebGPU is not supported in this browser');
    }

    const adapterErrors: string[] = [];
    const tryRequestAdapter = async (options: GPURequestAdapterOptions): Promise<GPUAdapter | null> => {
      try {
        const adapter = await navigator.gpu!.requestAdapter(options);
        if (adapter) {
          return adapter;
        }
        adapterErrors.push(`${JSON.stringify(options)} → returned null`);
        return null;
      } catch (e) {
        // Browser may log "Failed to create WebGPU Context Provider" internally
        // This is expected in some environments - we catch and try alternatives
        adapterErrors.push(
          `${JSON.stringify(options)} → ${e instanceof Error ? e.message : String(e)}`,
        );
        return null;
      }
    };

    // Some environments expose `navigator.gpu` but fail to provide an adapter unless
    // we pick a preference or explicitly request a fallback adapter. In other cases,
    // `requestAdapter()` can throw (Chrome may log "Failed to create WebGPU Context Provider").
    const adapter =
      (await tryRequestAdapter({ powerPreference: 'high-performance' })) ??
      (await tryRequestAdapter({ powerPreference: 'low-power' })) ??
      (await tryRequestAdapter({ forceFallbackAdapter: true }));

    if (!adapter) {
      const secure = (globalThis as any).isSecureContext;
      const ua = navigator.userAgent;
      throw new Error(
        [
          'Failed to get WebGPU adapter.',
          '',
          'This usually means WebGPU is unavailable or disabled in your current browser/environment.',
          `- Secure context: ${String(secure)}`,
          `- User agent: ${ua}`,
          ...(adapterErrors.length ? ['', 'Adapter request errors:', ...adapterErrors.map((s) => `- ${s}`)] : []),
          '',
          'Try:',
          '- Ensure hardware acceleration is enabled in the browser settings',
          '- Check `chrome://gpu` for WebGPU status (Hardware accelerated vs unavailable)',
          '- On older macOS versions (e.g. 10.15/Catalina), WebGPU may not be available at all → upgrade macOS',
          '- Or use a WebGL2 fallback renderer (we can add one)',
        ].join('\n'),
      );
    }
    
    this.device = await adapter.requestDevice();
    
    // Get canvas context
    this.context = canvas.getContext('webgpu') as GPUCanvasContext;
    if (!this.context) {
      throw new Error('Failed to get WebGPU context');
    }
    
    const format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({
      device: this.device,
      format,
      alphaMode: 'opaque'
    });
    
    // Create depth texture
    this.depthTexture = this.device.createTexture({
      size: { width: canvas.width, height: canvas.height },
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT
    });
    this.depthTextureView = this.depthTexture.createView();
    
    // Create uniform buffer for camera matrices
    this.uniformBuffer = this.device.createBuffer({
      // 2 mat4s (view + projection) + vec4 time + vec4 lightDir + vec4 lightColor + vec4 ambient
      size: (16 * 4 * 2) + (4 * 4) + (4 * 4) + (4 * 4) + (4 * 4),
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    
    // Create render pipeline
    await this.createRenderPipeline();
    
    // Handle resize
    this.handleResize();
    window.addEventListener('resize', () => this.handleResize());
  }
  
  private handleResize(): void {
    if (!this.canvas || !this.device) return;
    
    const dpr = window.devicePixelRatio || 1;
    const width = this.canvas.clientWidth * dpr;
    const height = this.canvas.clientHeight * dpr;
    
    this.canvas.width = width;
    this.canvas.height = height;
    
    if (this.depthTexture) {
      this.depthTexture.destroy();
    }
    
    this.depthTexture = this.device.createTexture({
      size: { width, height },
      format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT
    });
    this.depthTextureView = this.depthTexture.createView();
  }
  
  private getDefaultFragmentShader(): string {
    return `
          let lightDir = normalize(vec3<f32>(0.5, 1.0, 0.5));
          let ndotl = max(dot(input.normal, lightDir), 0.3);
          return vec4<f32>(ndotl * 0.8, ndotl * 0.9, ndotl, 1.0);`;
  }
  
  private async createRenderPipeline(): Promise<void> {
    if (!this.device) return;
    
    // Use custom fragment shader if set, otherwise default
    const fragmentCode = this.fragmentShaderCode || this.getDefaultFragmentShader();
    
    const shaderModule = this.device.createShaderModule({
      label: 'Basic shader',
      code: `
        struct Uniforms {
          viewMatrix: mat4x4<f32>,
          projMatrix: mat4x4<f32>,
          time: vec4<f32>,
          lightDir: vec4<f32>,
          lightColor: vec4<f32>,
          ambient: vec4<f32>,
        }
        @group(0) @binding(0) var<uniform> uniforms: Uniforms;
        
        struct ModelUniforms {
          modelMatrix: mat4x4<f32>,
        }
        @group(0) @binding(1) var<uniform> modelUniforms: ModelUniforms;
        
        struct VertexInput {
          @location(0) position: vec3<f32>,
          @location(1) normal: vec3<f32>,
          @location(2) uv: vec2<f32>,
          @location(3) barycentric: vec3<f32>,
        }
        
        struct VertexOutput {
          @builtin(position) position: vec4<f32>,
          @location(0) normal: vec3<f32>,
          @location(1) uv: vec2<f32>,
          @location(2) barycentric: vec3<f32>,
          @location(3) viewNormal: vec3<f32>,
          @location(4) viewPos: vec3<f32>,
        }
        
        @vertex
        fn vs(input: VertexInput) -> VertexOutput {
          var output: VertexOutput;
          let localPos = vec4<f32>(input.position, 1.0);
          let worldPos = modelUniforms.modelMatrix * localPos;
          let viewPos = uniforms.viewMatrix * worldPos;
          let clipPos = uniforms.projMatrix * viewPos;

          output.position = clipPos;
          let worldNormal = modelUniforms.modelMatrix * vec4<f32>(input.normal, 0.0);
          output.normal = normalize(worldNormal.xyz);
          // View-space normal for reflection-style shaders
          let viewNormal4 = uniforms.viewMatrix * vec4<f32>(output.normal, 0.0);
          output.viewNormal = normalize(viewNormal4.xyz);
          output.viewPos = viewPos.xyz;
          output.uv = input.uv;
          output.barycentric = input.barycentric;
          return output;
        }
        
        @fragment
        fn fs(input: VertexOutput) -> @location(0) vec4<f32> {
          ${fragmentCode}
        }
      `
    });
    
    this.renderPipeline = this.device.createRenderPipeline({
      label: 'Basic pipeline',
      layout: 'auto',
      vertex: {
        module: shaderModule,
        entryPoint: 'vs',
        buffers: [
          {
            // Interleaved vertex layout (11 floats):
            // position.xyz, normal.xyz, uv.xy, barycentric.xyz
            arrayStride: 11 * 4,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },       // position
              { shaderLocation: 1, offset: 3 * 4, format: 'float32x3' },   // normal
              { shaderLocation: 2, offset: 6 * 4, format: 'float32x2' },   // uv
              { shaderLocation: 3, offset: 8 * 4, format: 'float32x3' },   // barycentric
            ]
          }
        ]
      },
      fragment: {
        module: shaderModule,
        entryPoint: 'fs',
        targets: [{
          format: navigator.gpu!.getPreferredCanvasFormat(),
          blend: {
            color: {
              srcFactor: 'src-alpha',
              dstFactor: 'one-minus-src-alpha',
              operation: 'add'
            },
            alpha: {
              srcFactor: 'one',
              dstFactor: 'one-minus-src-alpha',
              operation: 'add'
            }
          }
        }]
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none', // Disable culling for safety - can re-enable later
        frontFace: 'ccw',
      },
      depthStencil: {
        depthWriteEnabled: true,
        depthCompare: 'less-equal', // More lenient depth testing
        format: 'depth24plus'
      }
    });

    // Pipeline layout may have changed; bind groups must be recreated against the new layout.
    this.rebuildMeshBindGroups();
  }
  
  /**
   * Add or update a mesh in the scene
   */
  addMesh(id: string, meshData: MeshData, transform: { x: number; y: number; z: number; scale: number; rotationX: number; rotationY: number } = { x: 0, y: 0, z: 0, scale: 1, rotationX: 0, rotationY: 0 }): void {
    if (!this.device || !this.renderPipeline || !this.uniformBuffer) return;

    // Basic sanity checks to catch silent "nothing renders" cases.
    if (!meshData.vertices?.length || !meshData.indices?.length || meshData.indexCount <= 0) {
      console.warn('[WebGPURenderer] Skipping mesh with no geometry', {
        id,
        vertexCount: meshData.vertexCount,
        indexCount: meshData.indexCount,
        verticesLength: meshData.vertices?.length,
        indicesLength: meshData.indices?.length,
      });
      return;
    }

    // This project expects meshes to be expanded to a triangle list (non-indexed-per-triangle)
    // and provide barycentrics directly from WASM.
    const hasBarycentrics =
      meshData.barycentrics &&
      meshData.barycentrics.length === meshData.vertexCount * 3;
    if (!hasBarycentrics) {
      console.warn('[WebGPURenderer] Mesh is missing barycentrics; rebuild WASM and reload.', {
        id,
        vertexCount: meshData.vertexCount,
        barycentricsLength: meshData.barycentrics?.length ?? 0,
      });
      return;
    }
    
    // Remove existing mesh if present
    if (this.meshes.has(id)) {
      this.removeMesh(id);
    }
    
    // Create model matrix uniform buffer for this mesh
    const modelBuffer = this.device.createBuffer({
      size: 16 * 4, // mat4
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    
    this.modelUniformBuffers.set(id, modelBuffer);

    const bindGroup = this.device.createBindGroup({
      layout: this.renderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: modelBuffer } },
      ],
    });

    // Interleave vertex attributes into one buffer:
    // [px,py,pz, nx,ny,nz, u,v, bx,by,bz]
    const vertexCount = meshData.vertexCount;
    const interleavedStrideF32 = 11;
    const interleavedBytes = vertexCount * interleavedStrideF32 * 4;

    // WebGPU disallows MAP_WRITE combined with VERTEX. Use a staging buffer then copy.
    const staging = this.device.createBuffer({
      size: interleavedBytes,
      usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
      mappedAtCreation: true,
    });
    {
      const dst = new Float32Array(staging.getMappedRange());
      const pos = meshData.vertices;
      const nrm = meshData.normals;
      const uv = meshData.uvs;
      const bary = meshData.barycentrics;
      for (let i = 0; i < vertexCount; i++) {
        const di = i * interleavedStrideF32;
        const pi = i * 3;
        const ui = i * 2;
        dst[di + 0] = pos[pi + 0];
        dst[di + 1] = pos[pi + 1];
        dst[di + 2] = pos[pi + 2];
        dst[di + 3] = nrm[pi + 0];
        dst[di + 4] = nrm[pi + 1];
        dst[di + 5] = nrm[pi + 2];
        dst[di + 6] = uv[ui + 0];
        dst[di + 7] = uv[ui + 1];
        dst[di + 8] = bary[pi + 0];
        dst[di + 9] = bary[pi + 1];
        dst[di + 10] = bary[pi + 2];
      }
    }
    staging.unmap();

    const vertexBuffer = this.device.createBuffer({
      size: interleavedBytes,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    {
      const enc = this.device.createCommandEncoder();
      enc.copyBufferToBuffer(staging, 0, vertexBuffer, 0, interleavedBytes);
      this.device.queue.submit([enc.finish()]);
    }
    staging.destroy();

    const indexBuffer = this.device.createBuffer({
      size: meshData.indices.byteLength,
      usage: GPUBufferUsage.INDEX,
      mappedAtCreation: true
    });
    new Uint32Array(indexBuffer.getMappedRange()).set(meshData.indices);
    indexBuffer.unmap();

    this.meshes.set(id, {
      vertexBuffer,
      indexBuffer,
      indexCount: meshData.indexCount,
      transform,
      bindGroup,
    });
    
    // Update model matrix
    this.updateModelMatrix(id);
  }

  /**
   * Add or update a mesh using *views into WASM memory* (no JS-owned copies).
   * This path uploads data via `queue.writeBuffer()` and expects the caller to
   * free the WASM allocations after this returns.
   */
  addMeshFromWasmViews(
    id: string,
    meshViews: MeshData,
    transform: { x: number; y: number; z: number; scale: number; rotationX: number; rotationY: number } = { x: 0, y: 0, z: 0, scale: 1, rotationX: 0, rotationY: 0 },
  ): void {
    if (!this.device || !this.renderPipeline || !this.uniformBuffer) return;

    if (!meshViews.vertices?.length || !meshViews.indices?.length || meshViews.indexCount <= 0) {
      console.warn('[WebGPURenderer] Skipping mesh with no geometry', {
        id,
        vertexCount: meshViews.vertexCount,
        indexCount: meshViews.indexCount,
        verticesLength: meshViews.vertices?.length,
        indicesLength: meshViews.indices?.length,
      });
      return;
    }

    const hasBarycentrics =
      meshViews.barycentrics &&
      meshViews.barycentrics.length === meshViews.vertexCount * 3;
    if (!hasBarycentrics) {
      console.warn('[WebGPURenderer] Mesh is missing barycentrics; rebuild WASM and reload.', {
        id,
        vertexCount: meshViews.vertexCount,
        barycentricsLength: meshViews.barycentrics?.length ?? 0,
      });
      return;
    }

    if (this.meshes.has(id)) {
      this.removeMesh(id);
    }

    const modelBuffer = this.device.createBuffer({
      size: 16 * 4, // mat4
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.modelUniformBuffers.set(id, modelBuffer);

    const bindGroup = this.device.createBindGroup({
      layout: this.renderPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuffer } },
        { binding: 1, resource: { buffer: modelBuffer } },
      ],
    });

    // Interleave vertex attributes into one buffer (no intermediate JS-owned copies).
    const vertexCount = meshViews.vertexCount;
    const interleavedStrideF32 = 11;
    const interleavedBytes = vertexCount * interleavedStrideF32 * 4;

    // WebGPU disallows MAP_WRITE combined with VERTEX. Use a staging buffer then copy.
    const staging = this.device.createBuffer({
      size: interleavedBytes,
      usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
      mappedAtCreation: true,
    });
    {
      const dst = new Float32Array(staging.getMappedRange());
      const pos = meshViews.vertices;
      const nrm = meshViews.normals;
      const uv = meshViews.uvs;
      const bary = meshViews.barycentrics;
      for (let i = 0; i < vertexCount; i++) {
        const di = i * interleavedStrideF32;
        const pi = i * 3;
        const ui = i * 2;
        dst[di + 0] = pos[pi + 0];
        dst[di + 1] = pos[pi + 1];
        dst[di + 2] = pos[pi + 2];
        dst[di + 3] = nrm[pi + 0];
        dst[di + 4] = nrm[pi + 1];
        dst[di + 5] = nrm[pi + 2];
        dst[di + 6] = uv[ui + 0];
        dst[di + 7] = uv[ui + 1];
        dst[di + 8] = bary[pi + 0];
        dst[di + 9] = bary[pi + 1];
        dst[di + 10] = bary[pi + 2];
      }
    }
    staging.unmap();

    const vertexBuffer = this.device.createBuffer({
      size: interleavedBytes,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    {
      const enc = this.device.createCommandEncoder();
      enc.copyBufferToBuffer(staging, 0, vertexBuffer, 0, interleavedBytes);
      this.device.queue.submit([enc.finish()]);
    }
    staging.destroy();

    const indexBuffer = this.device.createBuffer({
      size: meshViews.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(indexBuffer, 0, meshViews.indices);

    this.meshes.set(id, {
      vertexBuffer,
      indexBuffer,
      indexCount: meshViews.indexCount,
      transform,
      bindGroup,
    });

    this.updateModelMatrix(id);
  }
  
  /**
   * Update model matrix for a mesh based on its transform
   */
  private updateModelMatrix(id: string): void {
    const mesh = this.meshes.get(id);
    if (!mesh || !this.device) return;
    
    const { x, y, z, scale, rotationX, rotationY } = mesh.transform;

    // NOTE: WGSL expects column-major matrices and uses column vectors: M * v.
    // To avoid the common "transposition hell", we build all matrices directly in
    // column-major form here and upload without transposing.

    const S = this.mat4Scale(scale);
    const RX = this.mat4RotationX(rotationX);
    const RY = this.mat4RotationY(rotationY);
    const T = this.mat4Translation(x, y, z);

    // Model matrix: M = T * RY * RX * S
    const modelMatrix = this.mat4Multiply(T, this.mat4Multiply(RY, this.mat4Multiply(RX, S)));
    
    const buffer = this.modelUniformBuffers.get(id);
    if (buffer) {
      this.device.queue.writeBuffer(buffer, 0, modelMatrix);
    }
  }
  
  /**
   * Multiply two 4x4 matrices (column-major).
   * Returns a * b.
   */
  private mat4Multiply(a: Float32Array, b: Float32Array): Float32Array {
    const result = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        result[c * 4 + r] =
          a[0 * 4 + r] * b[c * 4 + 0] +
          a[1 * 4 + r] * b[c * 4 + 1] +
          a[2 * 4 + r] * b[c * 4 + 2] +
          a[3 * 4 + r] * b[c * 4 + 3];
      }
    }
    return result;
  }

  /**
   * Column-major mat4 helpers (WGSL-friendly).
   */
  private mat4Translation(x: number, y: number, z: number): Float32Array {
    return new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      x, y, z, 1,
    ]);
  }

  private mat4Scale(s: number): Float32Array {
    return new Float32Array([
      s, 0, 0, 0,
      0, s, 0, 0,
      0, 0, s, 0,
      0, 0, 0, 1,
    ]);
  }

  private mat4RotationX(a: number): Float32Array {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return new Float32Array([
      1, 0, 0, 0,
      0, c, s, 0,
      0, -s, c, 0,
      0, 0, 0, 1,
    ]);
  }

  private mat4RotationY(a: number): Float32Array {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return new Float32Array([
      c, 0, -s, 0,
      0, 1, 0, 0,
      s, 0, c, 0,
      0, 0, 0, 1,
    ]);
  }

  // Note: we intentionally use the `*Into` variants below in the render loop
  // to avoid allocating new Float32Arrays every frame.

  private mat4PerspectiveWebGPUInto(out: Float32Array, fovY: number, aspect: number, near: number, far: number): void {
    const f = 1.0 / Math.tan(fovY / 2);
    const range = near - far;
    const m22 = far / range;
    const m32 = (far * near) / range;
    out[0] = f / aspect; out[1] = 0; out[2] = 0; out[3] = 0;
    out[4] = 0; out[5] = f; out[6] = 0; out[7] = 0;
    out[8] = 0; out[9] = 0; out[10] = m22; out[11] = -1;
    out[12] = 0; out[13] = 0; out[14] = m32; out[15] = 0;
  }

  private mat4LookAtInto(
    out: Float32Array,
    eye: [number, number, number],
    target: [number, number, number],
    up: [number, number, number],
  ): void {
    // Compute forward f = normalize(target - eye)
    let fx = target[0] - eye[0];
    let fy = target[1] - eye[1];
    let fz = target[2] - eye[2];
    let fl = Math.hypot(fx, fy, fz);
    if (fl > 1e-8) { fx /= fl; fy /= fl; fz /= fl; } else { fx = 0; fy = 0; fz = -1; }

    // s = normalize(cross(f, up))
    let sx = fy * up[2] - fz * up[1];
    let sy = fz * up[0] - fx * up[2];
    let sz = fx * up[1] - fy * up[0];
    let sl = Math.hypot(sx, sy, sz);
    if (sl > 1e-8) { sx /= sl; sy /= sl; sz /= sl; } else { sx = 1; sy = 0; sz = 0; }

    // u = cross(s, f)
    const ux = sy * fz - sz * fy;
    const uy = sz * fx - sx * fz;
    const uz = sx * fy - sy * fx;

    // Column-major:
    // [ s.x  u.x  -f.x  0
    //   s.y  u.y  -f.y  0
    //   s.z  u.z  -f.z  0
    //   -dot(s,eye) -dot(u,eye) dot(f,eye) 1 ]
    out[0] = sx; out[1] = ux; out[2] = -fx; out[3] = 0;
    out[4] = sy; out[5] = uy; out[6] = -fy; out[7] = 0;
    out[8] = sz; out[9] = uz; out[10] = -fz; out[11] = 0;
    out[12] = -(sx * eye[0] + sy * eye[1] + sz * eye[2]);
    out[13] = -(ux * eye[0] + uy * eye[1] + uz * eye[2]);
    out[14] = (fx * eye[0] + fy * eye[1] + fz * eye[2]);
    out[15] = 1;
  }
  
  
  /**
   * Remove a mesh from the scene
   */
  removeMesh(id: string): void {
    const mesh = this.meshes.get(id);
    if (mesh) {
      mesh.vertexBuffer.destroy();
      mesh.indexBuffer.destroy();
      this.meshes.delete(id);
    }
    
    const modelBuffer = this.modelUniformBuffers.get(id);
    if (modelBuffer) {
      modelBuffer.destroy();
      this.modelUniformBuffers.delete(id);
    }
  }
  
  /**
   * Check if a mesh exists
   */
  hasMesh(id: string): boolean {
    return this.meshes.has(id);
  }
  
  /**
   * Update mesh transform (called when object params change)
   */
  updateMeshTransform(id: string, transform: { x: number; y: number; z: number; scale: number; rotationX: number; rotationY: number }): void {
    const mesh = this.meshes.get(id);
    if (mesh) {
      mesh.transform = transform;
      this.updateModelMatrix(id);
    }
  }
  
  /**
   * Update camera position
   */
  setCamera(x: number, y: number, z: number, rotationX: number = 0, rotationY: number = 0): void {
    this.camera = { x, y, z, rotationX, rotationY };
  }
  
  /**
   * Update fragment shader and recreate pipeline
   */
  async updateFragmentShader(fragmentCode: string): Promise<void> {
    this.fragmentShaderCode = fragmentCode;
    if (this.device) {
      await this.createRenderPipeline();
    }
  }
  
  /**
   * Render the scene
   */
  render(): void {
    if (!this.device || !this.context || !this.renderPipeline || !this.canvas || !this.uniformBuffer) {
      return;
    }
    
    // Safety check: ensure depth texture exists
    if (!this.depthTextureView) {
      console.warn('[WebGPURenderer] Depth texture not initialized, skipping render');
      return;
    }
    
    // Safety check: ensure canvas has valid dimensions
    if (this.canvas.width === 0 || this.canvas.height === 0) {
      return;
    }
    
    // Update uniform buffer with camera matrices
    this.updateUniforms();
    
    // Safety check: ensure we have meshes to render
    if (this.meshes.size === 0) {
      return;
    }
    
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: 0.1, g: 0.1, b: 0.15, a: 1.0 },
        loadOp: 'clear',
        storeOp: 'store'
      }],
      depthStencilAttachment: {
        view: this.depthTextureView,
        depthClearValue: 1.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store'
      }
    });
    
    pass.setPipeline(this.renderPipeline);
    
    // Render all meshes
    for (const [id, mesh] of this.meshes) {
      // Safety check: ensure mesh has valid index count
      if (mesh.indexCount === 0) {
        console.warn(`[WebGPURenderer] Mesh "${id}" has zero indices, skipping`);
        continue;
      }

      if (!mesh.bindGroup) {
        console.warn(`[WebGPURenderer] No bind group for mesh "${id}" (pipeline changed?)`);
        continue;
      }

      pass.setBindGroup(0, mesh.bindGroup);
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setIndexBuffer(mesh.indexBuffer, 'uint32');
      pass.drawIndexed(mesh.indexCount);
    }
    
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }
  
  private updateUniforms(): void {
    if (!this.device || !this.uniformBuffer || !this.canvas) return;
    
    // Safety check: ensure canvas has valid dimensions
    if (this.canvas.width === 0 || this.canvas.height === 0) {
      console.warn('[WebGPURenderer] Canvas has zero dimensions, skipping uniform update');
      return;
    }
    
    const aspect = this.canvas.width / this.canvas.height;
    if (!isFinite(aspect) || aspect <= 0) {
      console.warn('[WebGPURenderer] Invalid aspect ratio:', aspect);
      return;
    }
    
    const fov = Math.PI / 4;
    const near = 0.1;
    const far = 100.0;

    // Column-major matrices matching WGSL (no transpose).
    const projMatrix = this.projMatrixScratch;
    this.mat4PerspectiveWebGPUInto(projMatrix, fov, aspect, near, far);
    // Camera orientation: yaw/pitch from UI (rotationY/yaw, rotationX/pitch)
    // At (0,0) the camera looks down -Z.
    const yaw = this.camera.rotationY;
    const pitch = this.camera.rotationX;
    const cyCam = Math.cos(yaw);
    const syCam = Math.sin(yaw);
    const cpCam = Math.cos(pitch);
    const spCam = Math.sin(pitch);
    const fx = syCam * cpCam;
    const fy = spCam;
    const fz = -cyCam * cpCam;

    const eye: [number, number, number] = [this.camera.x, this.camera.y, this.camera.z];
    const target: [number, number, number] = [eye[0] + fx, eye[1] + fy, eye[2] + fz];
    const viewMatrix = this.viewMatrixScratch;
    this.mat4LookAtInto(viewMatrix, eye, target, [0, 1, 0]);
    
    // Light direction from yaw/pitch (right-handed)
    const cy = Math.cos(this.light.yaw);
    const sy = Math.sin(this.light.yaw);
    const cp = Math.cos(this.light.pitch);
    const sp = Math.sin(this.light.pitch);
    // yaw around Y, pitch up/down
    let lx = cp * sy;
    let ly = sp;
    let lz = cp * cy;
    const llen = Math.hypot(lx, ly, lz);
    if (llen > 1e-6) {
      lx /= llen; ly /= llen; lz /= llen;
    } else {
      lx = 0; ly = 1; lz = 0;
    }

    // Upload to GPU (no per-frame allocations).
    const uniformData = this.uniformData;
    uniformData.set(viewMatrix, 0);
    uniformData.set(projMatrix, 16);
    const timeSec = (performance.now() - this.startTimeMs) * 0.001;
    uniformData[32] = timeSec; uniformData[33] = 0; uniformData[34] = 0; uniformData[35] = 0;
    uniformData[36] = lx; uniformData[37] = ly; uniformData[38] = lz; uniformData[39] = 0;
    uniformData[40] = this.light.color[0]; uniformData[41] = this.light.color[1]; uniformData[42] = this.light.color[2]; uniformData[43] = 1;
    uniformData[44] = this.light.ambient; uniformData[45] = 0; uniformData[46] = 0; uniformData[47] = 0;
    
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniformData);
  }

  private rebuildMeshBindGroups(): void {
    if (!this.device || !this.renderPipeline || !this.uniformBuffer) return;

    for (const [id, mesh] of this.meshes) {
      const modelBuffer = this.modelUniformBuffers.get(id);
      if (!modelBuffer) continue;
      mesh.bindGroup = this.device.createBindGroup({
        layout: this.renderPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer } },
          { binding: 1, resource: { buffer: modelBuffer } },
        ],
      });
    }
  }
}

interface MeshResources {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  transform: { x: number; y: number; z: number; scale: number; rotationX: number; rotationY: number };
  bindGroup?: GPUBindGroup;
}

