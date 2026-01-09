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
  private lastGeometrySignature: string | null = null;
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
      await this.renderer.initialize(this.canvas);
      
      await this.meshAPI.initialize();
      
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
    } catch (error) {
      console.error('Failed to initialize application:', error);
      this.showError(error instanceof Error ? error.message : 'Unknown error');
    }
  }
  
  private onObjectParamsChange(params: ObjectParams): void {
    const geometrySignature = this.getGeometrySignature(params);
    const geometryChanged = this.lastGeometrySignature !== geometrySignature;
    
    if (geometryChanged) {
      // Regenerate mesh when geometry changes
      this.generateMesh(params);
      this.lastGeometrySignature = geometrySignature;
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

  private getGeometrySignature(params: ObjectParams): string {
    // Stable string signature used to decide whether geometry regeneration is required.
    // Keep this small + explicit so adding shapes is trivial and we don't accidentally
    // regenerate due to unrelated UI params.
    switch (params.type) {
      case 'sphere':
        return `sphere:${params.radius ?? ''}:${params.segments ?? ''}:${params.rings ?? ''}`;
      case 'box':
        return `box:${params.width ?? ''}:${params.height ?? ''}:${params.depth ?? ''}`;
      case 'torus':
        return `torus:${params.majorRadius ?? ''}:${params.minorRadius ?? ''}:${params.majorSegments ?? ''}:${params.minorSegments ?? ''}`;
      case 'pyramid':
        return `pyramid:${params.width ?? ''}:${params.height ?? ''}:${params.depth ?? ''}`;
      case 'starPrism':
        return `starPrism:${params.outerRadius ?? ''}:${params.innerRadius ?? ''}:${params.depth ?? ''}`;
      default:
        return `unknown:${String((params as any).type)}`;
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
      const transform = {
        x: params.positionX,
        y: params.positionY,
        z: params.positionZ,
        scale: params.scale,
        rotationX: params.rotationX,
        rotationY: params.rotationY
      };

      // No JS-owned mesh arrays: upload directly from WASM heap views, then free WASM memory.
      if (params.type === 'sphere') {
        this.meshAPI.withSphereMeshViews(
          params.radius || 1.0,
          params.segments || 32,
          params.rings || 32,
          (meshViews) => this.renderer.addMeshFromWasmViews(this.currentMeshId, meshViews, transform),
        );
      } else if (params.type === 'box') {
        this.meshAPI.withBoxMeshViews(
          params.width || 1.0,
          params.height || 1.0,
          params.depth || 1.0,
          (meshViews) => this.renderer.addMeshFromWasmViews(this.currentMeshId, meshViews, transform),
        );
      } else if (params.type === 'torus') {
        this.meshAPI.withTorusMeshViews(
          params.majorRadius || 0.7,
          params.minorRadius || 0.3,
          params.majorSegments || 32,
          params.minorSegments || 16,
          (meshViews) => this.renderer.addMeshFromWasmViews(this.currentMeshId, meshViews, transform),
        );
      } else if (params.type === 'pyramid') {
        this.meshAPI.withPyramidMeshViews(
          params.width || 1.0,
          params.height || 1.0,
          params.depth || 1.0,
          (meshViews) => this.renderer.addMeshFromWasmViews(this.currentMeshId, meshViews, transform),
        );
      } else if (params.type === 'starPrism') {
        this.meshAPI.withStarPrismMeshViews(
          params.outerRadius || 1.0,
          params.innerRadius || 0.45,
          params.depth || 0.4,
          (meshViews) => this.renderer.addMeshFromWasmViews(this.currentMeshId, meshViews, transform),
        );
      } else {
        throw new Error(`Unknown shape type: ${params.type}`);
      }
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

