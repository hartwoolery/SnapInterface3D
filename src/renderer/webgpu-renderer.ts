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
          
          // Debug: Check if position is in valid clip space range
          // Clip space should be [-1, 1] for X and Y, [0, 1] for Z in WebGPU
          // If all positions are outside this range, nothing will render
          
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
            arrayStride: 3 * 4, // 3 floats * 4 bytes
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' }, // position
            ]
          },
          {
            arrayStride: 3 * 4,
            attributes: [
              { shaderLocation: 1, offset: 0, format: 'float32x3' }, // normal
            ]
          },
          {
            arrayStride: 2 * 4,
            attributes: [
              { shaderLocation: 2, offset: 0, format: 'float32x2' }, // uv
            ]
          },
          {
            arrayStride: 3 * 4,
            attributes: [
              { shaderLocation: 3, offset: 0, format: 'float32x3' }, // barycentric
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
  }
  
  /**
   * Add or update a mesh in the scene
   */
  addMesh(id: string, meshData: MeshData, transform: { x: number; y: number; z: number; scale: number; rotationX: number; rotationY: number } = { x: 0, y: 0, z: 0, scale: 1, rotationX: 0, rotationY: 0 }): void {
    if (!this.device) return;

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
    
    // Remove existing mesh if present
    if (this.meshes.has(id)) {
      this.removeMesh(id);
    }
    
    const vertexBuffer = this.device.createBuffer({
      size: meshData.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX,
      mappedAtCreation: true
    });
    new Float32Array(vertexBuffer.getMappedRange()).set(meshData.vertices);
    vertexBuffer.unmap();
    
    const normalBuffer = this.device.createBuffer({
      size: meshData.normals.byteLength,
      usage: GPUBufferUsage.VERTEX,
      mappedAtCreation: true
    });
    new Float32Array(normalBuffer.getMappedRange()).set(meshData.normals);
    normalBuffer.unmap();
    
    const indexBuffer = this.device.createBuffer({
      size: meshData.indices.byteLength,
      usage: GPUBufferUsage.INDEX,
      mappedAtCreation: true
    });
    new Uint32Array(indexBuffer.getMappedRange()).set(meshData.indices);
    indexBuffer.unmap();
    
    // Create model matrix uniform buffer for this mesh
    const modelBuffer = this.device.createBuffer({
      size: 16 * 4, // mat4
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    
    this.modelUniformBuffers.set(id, modelBuffer);
    
    // Generate barycentric coordinates from index buffer
    // For indexed meshes with shared vertices, we need to duplicate vertices
    // to get proper barycentrics. We'll expand the mesh to have unique vertices per triangle.
    const expandedVertices: number[] = [];
    const expandedNormals: number[] = [];
    const expandedUVs: number[] = [];
    const expandedBarycentrics: number[] = [];
    const newIndices: number[] = [];
    
    // For each triangle, duplicate its vertices with proper barycentrics
    for (let i = 0; i < meshData.indexCount; i += 3) {
      const idx0 = meshData.indices[i];
      const idx1 = meshData.indices[i + 1];
      const idx2 = meshData.indices[i + 2];
      
      const baseIndex = expandedVertices.length / 3;
      
      // Vertex 0: (1, 0, 0)
      expandedVertices.push(
        meshData.vertices[idx0 * 3 + 0],
        meshData.vertices[idx0 * 3 + 1],
        meshData.vertices[idx0 * 3 + 2]
      );
      expandedNormals.push(
        meshData.normals[idx0 * 3 + 0],
        meshData.normals[idx0 * 3 + 1],
        meshData.normals[idx0 * 3 + 2]
      );
      expandedUVs.push(
        meshData.uvs[idx0 * 2 + 0],
        meshData.uvs[idx0 * 2 + 1]
      );
      expandedBarycentrics.push(1.0, 0.0, 0.0);
      
      // Vertex 1: (0, 1, 0)
      expandedVertices.push(
        meshData.vertices[idx1 * 3 + 0],
        meshData.vertices[idx1 * 3 + 1],
        meshData.vertices[idx1 * 3 + 2]
      );
      expandedNormals.push(
        meshData.normals[idx1 * 3 + 0],
        meshData.normals[idx1 * 3 + 1],
        meshData.normals[idx1 * 3 + 2]
      );
      expandedUVs.push(
        meshData.uvs[idx1 * 2 + 0],
        meshData.uvs[idx1 * 2 + 1]
      );
      expandedBarycentrics.push(0.0, 1.0, 0.0);
      
      // Vertex 2: (0, 0, 1)
      expandedVertices.push(
        meshData.vertices[idx2 * 3 + 0],
        meshData.vertices[idx2 * 3 + 1],
        meshData.vertices[idx2 * 3 + 2]
      );
      expandedNormals.push(
        meshData.normals[idx2 * 3 + 0],
        meshData.normals[idx2 * 3 + 1],
        meshData.normals[idx2 * 3 + 2]
      );
      expandedUVs.push(
        meshData.uvs[idx2 * 2 + 0],
        meshData.uvs[idx2 * 2 + 1]
      );
      expandedBarycentrics.push(0.0, 0.0, 1.0);
      
      // Add indices for this triangle
      newIndices.push(baseIndex, baseIndex + 1, baseIndex + 2);
    }
    
    // Update buffers with expanded data
    const expandedVerticesArray = new Float32Array(expandedVertices);
    const expandedNormalsArray = new Float32Array(expandedNormals);
    const expandedBarycentricsArray = new Float32Array(expandedBarycentrics);
    const newIndicesArray = new Uint32Array(newIndices);
    
    // Update vertex and normal buffers
    vertexBuffer.destroy();
    normalBuffer.destroy();
    indexBuffer.destroy();
    
    const newVertexBuffer = this.device.createBuffer({
      size: expandedVerticesArray.byteLength,
      usage: GPUBufferUsage.VERTEX,
      mappedAtCreation: true
    });
    new Float32Array(newVertexBuffer.getMappedRange()).set(expandedVerticesArray);
    newVertexBuffer.unmap();
    
    const newNormalBuffer = this.device.createBuffer({
      size: expandedNormalsArray.byteLength,
      usage: GPUBufferUsage.VERTEX,
      mappedAtCreation: true
    });
    new Float32Array(newNormalBuffer.getMappedRange()).set(expandedNormalsArray);
    newNormalBuffer.unmap();
    
    const newIndexBuffer = this.device.createBuffer({
      size: newIndicesArray.byteLength,
      usage: GPUBufferUsage.INDEX,
      mappedAtCreation: true
    });
    new Uint32Array(newIndexBuffer.getMappedRange()).set(newIndicesArray);
    newIndexBuffer.unmap();
    
    const expandedUVsArray = new Float32Array(expandedUVs);
    const uvBuffer = this.device.createBuffer({
      size: expandedUVsArray.byteLength,
      usage: GPUBufferUsage.VERTEX,
      mappedAtCreation: true
    });
    new Float32Array(uvBuffer.getMappedRange()).set(expandedUVsArray);
    uvBuffer.unmap();
    
    const barycentricBuffer = this.device.createBuffer({
      size: expandedBarycentricsArray.byteLength,
      usage: GPUBufferUsage.VERTEX,
      mappedAtCreation: true
    });
    new Float32Array(barycentricBuffer.getMappedRange()).set(expandedBarycentricsArray);
    barycentricBuffer.unmap();
    
    // Update mesh resources
    this.meshes.set(id, {
      vertexBuffer: newVertexBuffer,
      normalBuffer: newNormalBuffer,
      uvBuffer,
      barycentricBuffer,
      indexBuffer: newIndexBuffer,
      indexCount: newIndicesArray.length,
      transform
    });
    
    // Update model matrix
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

  private vec3Normalize(v: [number, number, number]): [number, number, number] {
    const len = Math.hypot(v[0], v[1], v[2]);
    if (len > 1e-8) return [v[0] / len, v[1] / len, v[2] / len];
    return [0, 0, 0];
  }

  private vec3Cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  }

  private vec3Dot(a: [number, number, number], b: [number, number, number]): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  }

  private mat4LookAt(eye: [number, number, number], target: [number, number, number], up: [number, number, number]): Float32Array {
    // Right-handed look-at for column-vector convention (WGSL-friendly).
    const f = this.vec3Normalize([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
    const s = this.vec3Normalize(this.vec3Cross(f, up));
    const u = this.vec3Cross(s, f);

    return new Float32Array([
      s[0], u[0], -f[0], 0,
      s[1], u[1], -f[1], 0,
      s[2], u[2], -f[2], 0,
      -this.vec3Dot(s, eye), -this.vec3Dot(u, eye), this.vec3Dot(f, eye), 1,
    ]);
  }

  private mat4PerspectiveWebGPU(fovY: number, aspect: number, near: number, far: number): Float32Array {
    // Right-handed, NDC Z in [0, 1], WGSL-friendly (column-vector).
    // Ensures clip.w = -view.z.
    const f = 1.0 / Math.tan(fovY / 2);
    const range = near - far;
    const m22 = far / range;
    const m32 = (far * near) / range;
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, m22, -1,
      0, 0, m32, 0,
    ]);
  }
  
  
  /**
   * Remove a mesh from the scene
   */
  removeMesh(id: string): void {
    const mesh = this.meshes.get(id);
    if (mesh) {
      mesh.vertexBuffer.destroy();
      mesh.normalBuffer.destroy();
      mesh.uvBuffer.destroy();
      mesh.barycentricBuffer.destroy();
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
    
    // Ensure model matrices are up to date
    for (const [id] of this.meshes) {
      this.updateModelMatrix(id);
    }
    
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
      const modelBuffer = this.modelUniformBuffers.get(id);
      if (!modelBuffer) {
        console.warn(`[WebGPURenderer] No model buffer for mesh "${id}"`);
        continue;
      }
      
      // Safety check: ensure mesh has valid index count
      if (mesh.indexCount === 0) {
        console.warn(`[WebGPURenderer] Mesh "${id}" has zero indices, skipping`);
        continue;
      }
      
      // Create bind group with both view/proj and model matrices
      const bindGroup = this.device.createBindGroup({
        layout: this.renderPipeline.getBindGroupLayout(0),
        entries: [
          {
            binding: 0,
            resource: { buffer: this.uniformBuffer }
          },
          {
            binding: 1,
            resource: { buffer: modelBuffer }
          }
        ]
      });
      
      pass.setBindGroup(0, bindGroup);
      pass.setVertexBuffer(0, mesh.vertexBuffer);
      pass.setVertexBuffer(1, mesh.normalBuffer);
      pass.setVertexBuffer(2, mesh.uvBuffer);
      pass.setVertexBuffer(3, mesh.barycentricBuffer);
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
    const projMatrix = this.mat4PerspectiveWebGPU(fov, aspect, near, far);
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
    const viewMatrix = this.mat4LookAt(eye, target, [0, 1, 0]);
    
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

    // Upload to GPU
    const uniformData = new Float32Array(48); // 2 mat4s + time + lightDir + lightColor + ambient
    uniformData.set(viewMatrix, 0);
    uniformData.set(projMatrix, 16);
    const timeSec = (performance.now() - this.startTimeMs) * 0.001;
    uniformData.set([timeSec, 0, 0, 0], 32);
    uniformData.set([lx, ly, lz, 0], 36);
    uniformData.set([this.light.color[0], this.light.color[1], this.light.color[2], 1], 40);
    uniformData.set([this.light.ambient, 0, 0, 0], 44);
    
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniformData);
  }
}

interface MeshResources {
  vertexBuffer: GPUBuffer;
  normalBuffer: GPUBuffer;
  uvBuffer: GPUBuffer;
  barycentricBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  transform: { x: number; y: number; z: number; scale: number; rotationX: number; rotationY: number };
}

