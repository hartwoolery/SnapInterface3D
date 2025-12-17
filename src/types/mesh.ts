export interface MeshData {
  vertices: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  barycentrics: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
}

export interface MeshGenerator {
  generateSphere(radius: number, segments: number, rings: number): MeshData;
  generateBox(width: number, height: number, depth: number): MeshData;
  freeMesh(ptr: number): void;
}

