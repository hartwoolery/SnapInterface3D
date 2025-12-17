import type { MeshData } from '../types/mesh';

/**
 * Efficient API layer for communication between UI and C++ compute layer
 * Handles WASM module interaction and data marshalling
 */
export class MeshAPI {
  private wasmModule: any = null;
  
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
    } catch (error) {
      console.error('Failed to load WASM module:', error);
      if (error instanceof Error && (error.message.includes('Emscripten') || error.message.includes('WASM'))) {
        throw error;
      }
      throw new Error('WASM module not found. Please build it first with: npm run build:wasm');
    }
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
   * Generate a sphere mesh procedurally
   */
  generateSphere(radius: number, segments: number, rings: number): MeshData {
    if (!this.wasmModule) {
      throw new Error('WASM module not initialized. Call initialize() first.');
    }
    
    const generateSpherePtr = this.wasmModule.cwrap('generateSphere', 'number', ['number', 'number', 'number']);
    const meshPtr = generateSpherePtr(radius, segments, rings);
    
    return this.extractMeshData(meshPtr);
  }
  
  /**
   * Generate a box mesh procedurally
   */
  generateBox(width: number, height: number, depth: number): MeshData {
    if (!this.wasmModule) {
      throw new Error('WASM module not initialized. Call initialize() first.');
    }
    
    const generateBoxPtr = this.wasmModule.cwrap('generateBox', 'number', ['number', 'number', 'number']);
    const meshPtr = generateBoxPtr(width, height, depth);
    
    return this.extractMeshData(meshPtr);
  }
  
  /**
   * Generate a torus mesh procedurally
   */
  generateTorus(majorRadius: number, minorRadius: number, majorSegments: number, minorSegments: number): MeshData {
    if (!this.wasmModule) {
      throw new Error('WASM module not initialized. Call initialize() first.');
    }
    
    const generateTorusPtr = this.wasmModule.cwrap('generateTorus', 'number', ['number', 'number', 'number', 'number']);
    const meshPtr = generateTorusPtr(majorRadius, minorRadius, majorSegments, minorSegments);
    
    return this.extractMeshData(meshPtr);
  }
  
  /**
   * Generate a pyramid mesh procedurally
   */
  generatePyramid(width: number, height: number, depth: number): MeshData {
    if (!this.wasmModule) {
      throw new Error('WASM module not initialized. Call initialize() first.');
    }
    
    const generatePyramidPtr = this.wasmModule.cwrap('generatePyramid', 'number', ['number', 'number', 'number']);
    const meshPtr = generatePyramidPtr(width, height, depth);
    
    return this.extractMeshData(meshPtr);
  }

  /**
   * Generate a star prism mesh procedurally
   */
  generateStarPrism(outerRadius: number, innerRadius: number, depth: number): MeshData {
    if (!this.wasmModule) {
      throw new Error('WASM module not initialized. Call initialize() first.');
    }

    const generatePtr = this.wasmModule.cwrap('generateStarPrism', 'number', ['number', 'number', 'number']);
    const meshPtr = generatePtr(outerRadius, innerRadius, depth);

    return this.extractMeshData(meshPtr);
  }
  
  /**
   * Extract mesh data from WASM memory and convert to JavaScript arrays
   */
  private extractMeshData(meshPtr: number): MeshData {
    const getVertices = this.wasmModule.cwrap('getMeshVertices', 'number', ['number']);
    const getNormals = this.wasmModule.cwrap('getMeshNormals', 'number', ['number']);
    const getUVs = this.wasmModule.cwrap('getMeshUVs', 'number', ['number']);
    const getBarycentrics = this.wasmModule.cwrap('getMeshBarycentrics', 'number', ['number']);
    const getIndices = this.wasmModule.cwrap('getMeshIndices', 'number', ['number']);
    const getVertexCount = this.wasmModule.cwrap('getMeshVertexCount', 'number', ['number']);
    const getIndexCount = this.wasmModule.cwrap('getMeshIndexCount', 'number', ['number']);
    const freeMesh = this.wasmModule.cwrap('freeMesh', null, ['number']);
    
    const vertexCount = getVertexCount(meshPtr);
    const indexCount = getIndexCount(meshPtr);
    
    const verticesPtr = getVertices(meshPtr);
    const normalsPtr = getNormals(meshPtr);
    const uvsPtr = getUVs(meshPtr);
    const baryPtr = getBarycentrics(meshPtr);
    const indicesPtr = getIndices(meshPtr);
    
    // Copy data from WASM memory to JavaScript arrays
    // Emscripten pointers are byte offsets, so we use them directly
    const vertices = new Float32Array(
      this.wasmModule.HEAPF32.buffer,
      verticesPtr,
      vertexCount * 3
    ).slice();
    
    const normals = new Float32Array(
      this.wasmModule.HEAPF32.buffer,
      normalsPtr,
      vertexCount * 3
    ).slice();
    
    const uvs = new Float32Array(
      this.wasmModule.HEAPF32.buffer,
      uvsPtr,
      vertexCount * 2
    ).slice();

    // Optional on older WASM builds; new builds provide it.
    const barycentrics = baryPtr
      ? new Float32Array(this.wasmModule.HEAPF32.buffer, baryPtr, vertexCount * 3).slice()
      : new Float32Array(0);
    
    const indices = new Uint32Array(
      this.wasmModule.HEAPU32.buffer,
      indicesPtr,
      indexCount
    ).slice();
    
    // Free the mesh memory in WASM
    freeMesh(meshPtr);
    
    return {
      vertices,
      normals,
      uvs,
      barycentrics,
      indices,
      vertexCount,
      indexCount
    };
  }
  
  /**
   * Check if WASM module is loaded
   */
  isReady(): boolean {
    return this.wasmModule !== null;
  }
}

