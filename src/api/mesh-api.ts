import type { MeshData } from '../types/mesh';

/**
 * Efficient API layer for communication between UI and C++ compute layer
 * Handles WASM module interaction and data marshalling
 */
export class MeshAPI {
  private wasmModule: any = null;
  private exports: {
    generateSphere: (radius: number, segments: number, rings: number) => number;
    generateBox: (width: number, height: number, depth: number) => number;
    generateTorus: (majorRadius: number, minorRadius: number, majorSegments: number, minorSegments: number) => number;
    generatePyramid: (width: number, height: number, depth: number) => number;
    generateStarPrism: (outerRadius: number, innerRadius: number, depth: number) => number;
    getMeshVertices: (meshPtr: number) => number;
    getMeshNormals: (meshPtr: number) => number;
    getMeshUVs: (meshPtr: number) => number;
    getMeshBarycentrics: (meshPtr: number) => number;
    getMeshIndices: (meshPtr: number) => number;
    getMeshVertexCount: (meshPtr: number) => number;
    getMeshIndexCount: (meshPtr: number) => number;
    freeMesh: (meshPtr: number) => void;
  } | null = null;
  
  async initialize(): Promise<void> {
    if (this.wasmModule) return;
    
    try {
      const baseUrl = (import.meta as any).env?.BASE_URL || '/';
      const joinBase = (p: string) => (baseUrl.endsWith('/') ? `${baseUrl}${p}` : `${baseUrl}/${p}`);
      const jsUrl = joinBase('mesh_generator.js');
      const wasmUrl = joinBase('mesh_generator.wasm');

      // Load Emscripten module as a script (files in /public can't be imported as ES modules)
      await this.loadScript(jsUrl);
      
      // Wait for the module factory to be available
      let createModule = (window as any).createModule;
      let retries = 10;
      while (typeof createModule === 'undefined' && retries > 0) {
        await new Promise(resolve => setTimeout(resolve, 100));
        createModule = (window as any).createModule;
        retries--;
      }
      
      if (typeof createModule === 'undefined') {
        throw new Error('Emscripten module factory not found. Make sure mesh_generator.js is loaded.');
      }
      
      // Create the module instance
      const moduleResult = await createModule({
        locateFile: (path: string) => {
          if (path.endsWith('.wasm')) {
            return wasmUrl;
          }
          return path;
        }
      });
      
      // Handle Promise result
      this.wasmModule = moduleResult instanceof Promise ? await moduleResult : moduleResult;
      
      if (!this.wasmModule || !this.wasmModule.HEAPF32) {
        throw new Error('WASM module initialization failed. HEAPF32 not available.');
      }

      this.bindExports();
    } catch (error) {
      console.error('Failed to load WASM module:', error);
      if (error instanceof Error && (error.message.includes('Emscripten') || error.message.includes('WASM'))) {
        throw error;
      }
      throw new Error('WASM module not found. Please build it first with: npm run build:wasm');
    }
  }

  private bindExports(): void {
    if (!this.wasmModule) {
      throw new Error('WASM module not initialized. Call initialize() first.');
    }
    if (this.exports) return;

    this.exports = {
      generateSphere: this.wasmModule.cwrap('generateSphere', 'number', ['number', 'number', 'number']),
      generateBox: this.wasmModule.cwrap('generateBox', 'number', ['number', 'number', 'number']),
      generateTorus: this.wasmModule.cwrap('generateTorus', 'number', ['number', 'number', 'number', 'number']),
      generatePyramid: this.wasmModule.cwrap('generatePyramid', 'number', ['number', 'number', 'number']),
      generateStarPrism: this.wasmModule.cwrap('generateStarPrism', 'number', ['number', 'number', 'number']),
      getMeshVertices: this.wasmModule.cwrap('getMeshVertices', 'number', ['number']),
      getMeshNormals: this.wasmModule.cwrap('getMeshNormals', 'number', ['number']),
      getMeshUVs: this.wasmModule.cwrap('getMeshUVs', 'number', ['number']),
      getMeshBarycentrics: this.wasmModule.cwrap('getMeshBarycentrics', 'number', ['number']),
      getMeshIndices: this.wasmModule.cwrap('getMeshIndices', 'number', ['number']),
      getMeshVertexCount: this.wasmModule.cwrap('getMeshVertexCount', 'number', ['number']),
      getMeshIndexCount: this.wasmModule.cwrap('getMeshIndexCount', 'number', ['number']),
      freeMesh: this.wasmModule.cwrap('freeMesh', null, ['number']),
    };
  }
  
  /**
   * Dynamically load a script and return a promise that resolves when loaded
   */
  private loadScript(src: string): Promise<void> {
    return new Promise((resolve, reject) => {
      // Check if script is already loaded
      const existingScript = document.querySelector(`script[src="${src}"]`);
      if (existingScript && typeof (window as any).createModule !== 'undefined') {
        resolve();
        return;
      }
      
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.type = 'text/javascript';
      
      script.onload = () => {
        // Give the script a moment to execute and initialize the global
        setTimeout(() => resolve(), 100);
      };
      script.onerror = () => {
        reject(new Error(`Failed to load script: ${src}. Make sure the file exists in the public directory.`));
      };
      
      document.head.appendChild(script);
    });
  }
  
  /**
   * Generate a mesh, expose it as *views into the WASM heap* (no JS-owned copies),
   * upload it immediately, then free WASM memory deterministically.
   *
   * IMPORTANT: The views passed to `fn` are only valid during the callback.
   */
  withGeneratedMeshViews<T>(meshPtr: number, fn: (mesh: MeshData) => T): T {
    if (!this.wasmModule) {
      throw new Error('WASM module not initialized. Call initialize() first.');
    }
    this.bindExports();

    try {
      const meshViews = this.extractMeshViews(meshPtr);
      return fn(meshViews);
    } finally {
      this.exports!.freeMesh(meshPtr);
    }
  }

  withSphereMeshViews<T>(radius: number, segments: number, rings: number, fn: (mesh: MeshData) => T): T {
    if (!this.wasmModule) throw new Error('WASM module not initialized. Call initialize() first.');
    this.bindExports();
    const meshPtr = this.exports!.generateSphere(radius, segments, rings);
    return this.withGeneratedMeshViews(meshPtr, fn);
  }

  withBoxMeshViews<T>(width: number, height: number, depth: number, fn: (mesh: MeshData) => T): T {
    if (!this.wasmModule) throw new Error('WASM module not initialized. Call initialize() first.');
    this.bindExports();
    const meshPtr = this.exports!.generateBox(width, height, depth);
    return this.withGeneratedMeshViews(meshPtr, fn);
  }

  withTorusMeshViews<T>(majorRadius: number, minorRadius: number, majorSegments: number, minorSegments: number, fn: (mesh: MeshData) => T): T {
    if (!this.wasmModule) throw new Error('WASM module not initialized. Call initialize() first.');
    this.bindExports();
    const meshPtr = this.exports!.generateTorus(majorRadius, minorRadius, majorSegments, minorSegments);
    return this.withGeneratedMeshViews(meshPtr, fn);
  }

  withPyramidMeshViews<T>(width: number, height: number, depth: number, fn: (mesh: MeshData) => T): T {
    if (!this.wasmModule) throw new Error('WASM module not initialized. Call initialize() first.');
    this.bindExports();
    const meshPtr = this.exports!.generatePyramid(width, height, depth);
    return this.withGeneratedMeshViews(meshPtr, fn);
  }

  withStarPrismMeshViews<T>(outerRadius: number, innerRadius: number, depth: number, fn: (mesh: MeshData) => T): T {
    if (!this.wasmModule) throw new Error('WASM module not initialized. Call initialize() first.');
    this.bindExports();
    const meshPtr = this.exports!.generateStarPrism(outerRadius, innerRadius, depth);
    return this.withGeneratedMeshViews(meshPtr, fn);
  }

  private extractMeshViews(meshPtr: number): MeshData {
    const exp = this.exports!;

    const vertexCount = exp.getMeshVertexCount(meshPtr);
    const indexCount = exp.getMeshIndexCount(meshPtr);

    const verticesPtr = exp.getMeshVertices(meshPtr);
    const normalsPtr = exp.getMeshNormals(meshPtr);
    const uvsPtr = exp.getMeshUVs(meshPtr);
    const baryPtr = exp.getMeshBarycentrics(meshPtr);
    const indicesPtr = exp.getMeshIndices(meshPtr);

    // Views into WASM memory (NO .slice()).
    const vertices = new Float32Array(this.wasmModule.HEAPF32.buffer, verticesPtr, vertexCount * 3);
    const normals = new Float32Array(this.wasmModule.HEAPF32.buffer, normalsPtr, vertexCount * 3);
    const uvs = new Float32Array(this.wasmModule.HEAPF32.buffer, uvsPtr, vertexCount * 2);
    const barycentrics = baryPtr
      ? new Float32Array(this.wasmModule.HEAPF32.buffer, baryPtr, vertexCount * 3)
      : new Float32Array(0);
    const indices = new Uint32Array(this.wasmModule.HEAPU32.buffer, indicesPtr, indexCount);

    return { vertices, normals, uvs, barycentrics, indices, vertexCount, indexCount };
  }
  
  /**
   * Check if WASM module is loaded
   */
  isReady(): boolean {
    return this.wasmModule !== null;
  }
}

