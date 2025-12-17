import { WebGPURenderer } from './renderer/webgpu-renderer';
import { MeshAPI } from './api/mesh-api';
import { ControlsUI, type ObjectParams, type CameraParams, type ShaderParams, type LightParams } from './ui/controls';

/**
 * Main application entry point
 * Orchestrates the UI, compute layer, and rendering
 */
class App {
  private renderer: WebGPURenderer;
  private meshAPI: MeshAPI;
  private controls: ControlsUI;
  private canvas: HTMLCanvasElement;
  private animationFrameId: number = 0;
  private currentMeshId: string = 'main-object';
  private lastGeometryParams: { type: string; radius?: number; segments?: number; rings?: number; width?: number; height?: number; depth?: number; majorRadius?: number; minorRadius?: number; majorSegments?: number; minorSegments?: number; outerRadius?: number; innerRadius?: number } | null = null;
  private isDragging: boolean = false;
  private lastMouseX: number = 0;
  private lastMouseY: number = 0;
  
  constructor() {
    this.canvas = document.getElementById('canvas') as HTMLCanvasElement;
    this.renderer = new WebGPURenderer();
    this.meshAPI = new MeshAPI();
    
    this.controls = new ControlsUI(
      (params) => this.onObjectParamsChange(params),
      (params) => this.onCameraParamsChange(params),
      (params) => this.onShaderParamsChange(params),
      (params) => this.onLightParamsChange(params),
    );
  }
  
  async initialize(): Promise<void> {
    try {
      console.log('Initializing WebGPU renderer...');
      await this.renderer.initialize(this.canvas);
      console.log('WebGPU renderer initialized');
      
      console.log('Initializing WASM mesh generator...');
      await this.meshAPI.initialize();
      console.log('WASM mesh generator initialized');
      
      // Generate initial mesh
      const initialParams = this.controls.getObjectParams();
      this.generateMesh(initialParams);
      
      // Set initial camera
      const cameraParams = this.controls.getCameraParams();
      this.renderer.setCamera(
        cameraParams.x,
        cameraParams.y,
        cameraParams.z,
        cameraParams.rotationX,
        cameraParams.rotationY
      );
      
      // Set initial shader
      const shaderParams = this.controls.getShaderParams();
      await this.renderer.updateFragmentShader(shaderParams.fragmentShader);

      // Set initial light
      const lightParams = this.controls.getLightParams();
      this.renderer.setLight(
        lightParams.direction.x,
        lightParams.direction.y,
        lightParams.ambient,
        lightParams.color.r,
        lightParams.color.g,
        lightParams.color.b,
      );
      
      // Start render loop
      this.startRenderLoop();
      
      // Setup mouse drag for rotation
      this.setupMouseControls();
      
      console.log('Application initialized successfully');
    } catch (error) {
      console.error('Failed to initialize application:', error);
      this.showError(error instanceof Error ? error.message : 'Unknown error');
    }
  }
  
  private onObjectParamsChange(params: ObjectParams): void {
    // Check if geometry parameters changed
    const currentGeometry = {
      type: params.type,
      radius: params.radius,
      segments: params.segments,
      rings: params.rings,
      width: params.width,
      height: params.height,
      depth: params.depth,
      majorRadius: params.majorRadius,
      minorRadius: params.minorRadius,
      majorSegments: params.majorSegments,
      minorSegments: params.minorSegments,
      outerRadius: params.outerRadius,
      innerRadius: params.innerRadius,
    };
    
    const geometryChanged = !this.lastGeometryParams ||
      this.lastGeometryParams.type !== currentGeometry.type ||
      (currentGeometry.type === 'sphere' && (
        this.lastGeometryParams.radius !== currentGeometry.radius ||
        this.lastGeometryParams.segments !== currentGeometry.segments ||
        this.lastGeometryParams.rings !== currentGeometry.rings
      )) ||
      (currentGeometry.type === 'box' && (
        this.lastGeometryParams.width !== currentGeometry.width ||
        this.lastGeometryParams.height !== currentGeometry.height ||
        this.lastGeometryParams.depth !== currentGeometry.depth
      )) ||
      (currentGeometry.type === 'torus' && (
        this.lastGeometryParams.majorRadius !== currentGeometry.majorRadius ||
        this.lastGeometryParams.minorRadius !== currentGeometry.minorRadius ||
        this.lastGeometryParams.majorSegments !== currentGeometry.majorSegments ||
        this.lastGeometryParams.minorSegments !== currentGeometry.minorSegments
      )) ||
      (currentGeometry.type === 'pyramid' && (
        this.lastGeometryParams.width !== currentGeometry.width ||
        this.lastGeometryParams.height !== currentGeometry.height ||
        this.lastGeometryParams.depth !== currentGeometry.depth
      )) ||
      (currentGeometry.type === 'starPrism' && (
        this.lastGeometryParams.outerRadius !== currentGeometry.outerRadius ||
        this.lastGeometryParams.innerRadius !== currentGeometry.innerRadius ||
        this.lastGeometryParams.depth !== currentGeometry.depth
      ));
    
    if (geometryChanged) {
      // Regenerate mesh when geometry changes
      this.generateMesh(params);
      this.lastGeometryParams = currentGeometry;
    } else if (this.renderer.hasMesh(this.currentMeshId)) {
      // Only update transform if geometry hasn't changed
      this.renderer.updateMeshTransform(this.currentMeshId, {
        x: params.positionX,
        y: params.positionY,
        z: params.positionZ,
        scale: params.scale,
        rotationX: params.rotationX,
        rotationY: params.rotationY
      });
    }
  }
  
  private onCameraParamsChange(params: CameraParams): void {
    this.renderer.setCamera(
      params.x,
      params.y,
      params.z,
      params.rotationX,
      params.rotationY
    );
  }
  
  private async onShaderParamsChange(params: ShaderParams): Promise<void> {
    await this.renderer.updateFragmentShader(params.fragmentShader);
  }

  private onLightParamsChange(params: LightParams): void {
    this.renderer.setLight(
      params.direction.x,
      params.direction.y,
      params.ambient,
      params.color.r,
      params.color.g,
      params.color.b,
    );
  }
  
  private generateMesh(params: ObjectParams): void {
    try {
      let meshData;
      
      if (params.type === 'sphere') {
        meshData = this.meshAPI.generateSphere(
          params.radius || 1.0,
          params.segments || 32,
          params.rings || 32
        );
      } else if (params.type === 'box') {
        meshData = this.meshAPI.generateBox(
          params.width || 1.0,
          params.height || 1.0,
          params.depth || 1.0
        );
      } else if (params.type === 'torus') {
        meshData = this.meshAPI.generateTorus(
          params.majorRadius || 0.7,
          params.minorRadius || 0.3,
          params.majorSegments || 32,
          params.minorSegments || 16
        );
      } else if (params.type === 'pyramid') {
        meshData = this.meshAPI.generatePyramid(
          params.width || 1.0,
          params.height || 1.0,
          params.depth || 1.0
        );
      } else if (params.type === 'starPrism') {
        meshData = this.meshAPI.generateStarPrism(
          params.outerRadius || 1.0,
          params.innerRadius || 0.45,
          params.depth || 0.4
        );
      } else {
        throw new Error(`Unknown shape type: ${params.type}`);
      }
      
      // Apply scale to vertices
      if (params.scale !== 1.0) {
        for (let i = 0; i < meshData.vertices.length; i++) {
          meshData.vertices[i] *= params.scale;
        }
      }
      
      this.renderer.addMesh(this.currentMeshId, meshData, {
        x: params.positionX,
        y: params.positionY,
        z: params.positionZ,
        scale: params.scale,
        rotationX: params.rotationX,
        rotationY: params.rotationY
      });
      
      console.log(`Generated ${params.type} mesh:`, {
        vertices: meshData.vertexCount,
        indices: meshData.indexCount
      });
    } catch (error) {
      console.error('Failed to generate mesh:', error);
    }
  }
  
  private setupMouseControls(): void {
    this.canvas.addEventListener('mousedown', (e) => {
      this.isDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.canvas.style.cursor = 'grabbing';
    });
    
    this.canvas.addEventListener('mousemove', (e) => {
      if (!this.isDragging) return;
      
      const deltaX = e.clientX - this.lastMouseX;
      const deltaY = e.clientY - this.lastMouseY;
      
      // Get current rotation values
      const currentParams = this.controls.getObjectParams();
      
      // Update rotation based on mouse movement
      // Scale the movement to rotation (adjust sensitivity as needed)
      const sensitivity = 0.01;
      const newRotationY = currentParams.rotationY + deltaX * sensitivity;
      const newRotationX = currentParams.rotationX + deltaY * sensitivity;
      
      // Clamp rotation to reasonable bounds
      const clampedRotationX = Math.max(-Math.PI, Math.min(Math.PI, newRotationX));
      const clampedRotationY = Math.max(-Math.PI, Math.min(Math.PI, newRotationY));
      
      // Update the object transform directly
      if (this.renderer.hasMesh(this.currentMeshId)) {
        this.renderer.updateMeshTransform(this.currentMeshId, {
          x: currentParams.positionX,
          y: currentParams.positionY,
          z: currentParams.positionZ,
          scale: currentParams.scale,
          rotationX: clampedRotationX,
          rotationY: clampedRotationY
        });
      }
      
      // Update the controls to reflect the new rotation
      // We need to update the internal state and refresh the UI
      this.updateObjectRotation(clampedRotationX, clampedRotationY);
      
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    });
    
    this.canvas.addEventListener('mouseup', () => {
      this.isDragging = false;
      this.canvas.style.cursor = 'default';
    });
    
    this.canvas.addEventListener('mouseleave', () => {
      this.isDragging = false;
      this.canvas.style.cursor = 'default';
    });
  }
  
  private updateObjectRotation(rotationX: number, rotationY: number): void {
    // Update the controls' rotation which will also update the 2D picker
    this.controls.updateObjectRotation(rotationX, rotationY);
  }
  
  private startRenderLoop(): void {
    const render = () => {
      // Render the scene
      this.renderer.render();
      this.animationFrameId = requestAnimationFrame(render);
    };
    requestAnimationFrame(render);
  }
  
  private showError(message: string): void {
    const errorDiv = document.createElement('div');
    errorDiv.style.cssText = `
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      background: #ff4444;
      color: white;
      padding: 20px 40px;
      border-radius: 8px;
      font-size: 18px;
      z-index: 1000;
      max-width: 80%;
      text-align: center;
      white-space: pre-wrap;
    `;
    errorDiv.textContent = `Error: ${message}`;
    document.body.appendChild(errorDiv);
  }
  
  dispose(): void {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }
    this.controls.dispose();
  }
}

// Initialize app when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    const app = new App();
    app.initialize();
  });
} else {
  const app = new App();
  app.initialize();
}

