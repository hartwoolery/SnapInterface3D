export interface MeshData {
  vertices: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  barycentrics: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
}

