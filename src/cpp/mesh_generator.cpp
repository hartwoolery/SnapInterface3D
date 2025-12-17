#include <emscripten.h>
#include <cmath>
#include <cstring>
#include <vector>
#include <algorithm>

// Some toolchains don't define M_PI unless special macros are enabled.
// Define it here so the math below compiles consistently.
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

// Mesh data structure
struct MeshData {
    float* vertices;
    float* normals;
    float* uvs;
    float* barycentrics;
    uint32_t* indices;
    int vertexCount;
    int indexCount;
};

struct Vec2 {
    float x;
    float y;
};

static float polygonArea(const std::vector<Vec2>& pts) {
    float a = 0.0f;
    const int n = (int)pts.size();
    for (int i = 0; i < n; i++) {
        const Vec2& p = pts[i];
        const Vec2& q = pts[(i + 1) % n];
        a += p.x * q.y - q.x * p.y;
    }
    return 0.5f * a;
}

static bool pointInTri(const Vec2& p, const Vec2& a, const Vec2& b, const Vec2& c) {
    // Barycentric technique (works for CCW or CW as long as consistent)
    const float v0x = c.x - a.x;
    const float v0y = c.y - a.y;
    const float v1x = b.x - a.x;
    const float v1y = b.y - a.y;
    const float v2x = p.x - a.x;
    const float v2y = p.y - a.y;

    const float dot00 = v0x * v0x + v0y * v0y;
    const float dot01 = v0x * v1x + v0y * v1y;
    const float dot02 = v0x * v2x + v0y * v2y;
    const float dot11 = v1x * v1x + v1y * v1y;
    const float dot12 = v1x * v2x + v1y * v2y;

    const float denom = dot00 * dot11 - dot01 * dot01;
    if (fabs(denom) < 1e-8f) return false;
    const float invDen = 1.0f / denom;
    const float u = (dot11 * dot02 - dot01 * dot12) * invDen;
    const float v = (dot00 * dot12 - dot01 * dot02) * invDen;
    return (u >= 0.0f) && (v >= 0.0f) && (u + v <= 1.0f);
}

static float cross2(const Vec2& a, const Vec2& b, const Vec2& c) {
    // cross of (b-a) x (c-a) in 2D
    const float abx = b.x - a.x;
    const float aby = b.y - a.y;
    const float acx = c.x - a.x;
    const float acy = c.y - a.y;
    return abx * acy - aby * acx;
}

static std::vector<uint32_t> triangulateEarClipping(std::vector<Vec2> poly) {
    // Ensure CCW for ear clipping
    if (polygonArea(poly) < 0.0f) {
        std::reverse(poly.begin(), poly.end());
    }

    std::vector<uint32_t> indices;
    const int n = (int)poly.size();
    if (n < 3) return indices;

    std::vector<int> V(n);
    for (int i = 0; i < n; i++) V[i] = i;

    int guard = 0;
    while ((int)V.size() > 3 && guard < 10000) {
        bool earFound = false;
        const int m = (int)V.size();
        for (int i = 0; i < m; i++) {
            const int i0 = V[(i + m - 1) % m];
            const int i1 = V[i];
            const int i2 = V[(i + 1) % m];

            const Vec2& a = poly[i0];
            const Vec2& b = poly[i1];
            const Vec2& c = poly[i2];

            // convex?
            if (cross2(a, b, c) <= 1e-8f) continue;

            // no other point inside
            bool anyInside = false;
            for (int j = 0; j < m; j++) {
                const int vi = V[j];
                if (vi == i0 || vi == i1 || vi == i2) continue;
                if (pointInTri(poly[vi], a, b, c)) {
                    anyInside = true;
                    break;
                }
            }
            if (anyInside) continue;

            // ear
            indices.push_back((uint32_t)i0);
            indices.push_back((uint32_t)i1);
            indices.push_back((uint32_t)i2);
            V.erase(V.begin() + i);
            earFound = true;
            break;
        }

        if (!earFound) {
            // fallback: give up to avoid infinite loop
            break;
        }
        guard++;
    }

    if ((int)V.size() == 3) {
        indices.push_back((uint32_t)V[0]);
        indices.push_back((uint32_t)V[1]);
        indices.push_back((uint32_t)V[2]);
    }

    return indices;
}

static void expandMeshToBarycentric(MeshData* mesh) {
    if (!mesh || !mesh->indices || mesh->indexCount <= 0) return;
    if (!mesh->vertices || !mesh->normals || !mesh->uvs) return;

    const int oldIndexCount = mesh->indexCount;
    const uint32_t* oldIndices = mesh->indices;
    const float* oldVerts = mesh->vertices;
    const float* oldNorms = mesh->normals;
    const float* oldUVs = mesh->uvs;

    // Expanded triangle list:
    // - vertexCount = indexCount (3 vertices per triangle)
    // - indices become 0..vertexCount-1
    const int newVertexCount = oldIndexCount;

    float* newVerts = new float[newVertexCount * 3];
    float* newNorms = new float[newVertexCount * 3];
    float* newUVs = new float[newVertexCount * 2];
    float* newBary = new float[newVertexCount * 3];
    uint32_t* newIndices = new uint32_t[newVertexCount];

    for (int i = 0; i < oldIndexCount; i++) {
        const uint32_t src = oldIndices[i];
        const int dst = i;

        newVerts[dst * 3 + 0] = oldVerts[src * 3 + 0];
        newVerts[dst * 3 + 1] = oldVerts[src * 3 + 1];
        newVerts[dst * 3 + 2] = oldVerts[src * 3 + 2];

        newNorms[dst * 3 + 0] = oldNorms[src * 3 + 0];
        newNorms[dst * 3 + 1] = oldNorms[src * 3 + 1];
        newNorms[dst * 3 + 2] = oldNorms[src * 3 + 2];

        newUVs[dst * 2 + 0] = oldUVs[src * 2 + 0];
        newUVs[dst * 2 + 1] = oldUVs[src * 2 + 1];

        // Barycentric: per-triangle, repeating every 3 vertices
        const int k = i % 3;
        newBary[dst * 3 + 0] = (k == 0) ? 1.0f : 0.0f;
        newBary[dst * 3 + 1] = (k == 1) ? 1.0f : 0.0f;
        newBary[dst * 3 + 2] = (k == 2) ? 1.0f : 0.0f;

        newIndices[dst] = (uint32_t)dst;
    }

    delete[] mesh->vertices;
    delete[] mesh->normals;
    if (mesh->uvs) delete[] mesh->uvs;
    if (mesh->barycentrics) delete[] mesh->barycentrics;
    delete[] mesh->indices;

    mesh->vertices = newVerts;
    mesh->normals = newNorms;
    mesh->uvs = newUVs;
    mesh->barycentrics = newBary;
    mesh->indices = newIndices;
    mesh->vertexCount = newVertexCount;
    mesh->indexCount = newVertexCount;
}

// Generate a sphere mesh procedurally
extern "C" {
    EMSCRIPTEN_KEEPALIVE
    MeshData* generateSphere(float radius, int segments, int rings) {
        int vertexCount = (rings + 1) * (segments + 1);
        int indexCount = rings * segments * 6;
        
        MeshData* mesh = new MeshData();
        mesh->vertices = new float[vertexCount * 3];
        mesh->normals = new float[vertexCount * 3];
        mesh->uvs = new float[vertexCount * 2];
        mesh->barycentrics = nullptr;
        mesh->indices = new uint32_t[indexCount];
        mesh->vertexCount = vertexCount;
        mesh->indexCount = indexCount;
        
        int vertexIndex = 0;
        
        // Generate vertices
        for (int ring = 0; ring <= rings; ring++) {
            float theta = M_PI * ring / rings;
            float sinTheta = sin(theta);
            float cosTheta = cos(theta);
            
            for (int seg = 0; seg <= segments; seg++) {
                float phi = 2.0f * M_PI * seg / segments;
                float sinPhi = sin(phi);
                float cosPhi = cos(phi);
                
                float x = cosPhi * sinTheta;
                float y = cosTheta;
                float z = sinPhi * sinTheta;
                
                mesh->vertices[vertexIndex * 3 + 0] = x * radius;
                mesh->vertices[vertexIndex * 3 + 1] = y * radius;
                mesh->vertices[vertexIndex * 3 + 2] = z * radius;
                
                mesh->normals[vertexIndex * 3 + 0] = x;
                mesh->normals[vertexIndex * 3 + 1] = y;
                mesh->normals[vertexIndex * 3 + 2] = z;
                
                // UV coordinates: u based on phi (0 to 1), v based on theta (0 to 1)
                mesh->uvs[vertexIndex * 2 + 0] = (float)seg / segments;
                mesh->uvs[vertexIndex * 2 + 1] = (float)ring / rings;
                
                vertexIndex++;
            }
        }
        
        // Generate indices
        int indexIndex = 0;
        for (int ring = 0; ring < rings; ring++) {
            for (int seg = 0; seg < segments; seg++) {
                int first = ring * (segments + 1) + seg;
                int second = first + segments + 1;
                
                mesh->indices[indexIndex++] = first;
                mesh->indices[indexIndex++] = second;
                mesh->indices[indexIndex++] = first + 1;
                
                mesh->indices[indexIndex++] = second;
                mesh->indices[indexIndex++] = second + 1;
                mesh->indices[indexIndex++] = first + 1;
            }
        }
        
        expandMeshToBarycentric(mesh);
        return mesh;
    }
    
    EMSCRIPTEN_KEEPALIVE
    MeshData* generateBox(float width, float height, float depth) {
        float w = width / 2.0f;
        float h = height / 2.0f;
        float d = depth / 2.0f;
        
        MeshData* mesh = new MeshData();
        mesh->vertexCount = 24; // 6 faces * 4 vertices
        mesh->indexCount = 36;  // 6 faces * 2 triangles * 3 indices
        mesh->vertices = new float[mesh->vertexCount * 3];
        mesh->normals = new float[mesh->vertexCount * 3];
        mesh->uvs = new float[mesh->vertexCount * 2];
        mesh->barycentrics = nullptr;
        mesh->indices = new uint32_t[mesh->indexCount];
        
        // Cube map unwrap: Layout all 6 faces in a single 0-1 UV space
        // Layout: 3x2 grid (top row: front, right, back | bottom row: left, top, bottom)
        // Each face occupies 1/3 width and 1/2 height
        
        int v = 0;
        
        // Front face (top-left: 0-1/3, 0-1/2)
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 1;
        mesh->uvs[v * 2 + 0] = 0.0f / 3.0f; mesh->uvs[v * 2 + 1] = 0.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 1;
        mesh->uvs[v * 2 + 0] = 1.0f / 3.0f; mesh->uvs[v * 2 + 1] = 0.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 1;
        mesh->uvs[v * 2 + 0] = 1.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 1;
        mesh->uvs[v * 2 + 0] = 0.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        
        // Right face (top-middle: 1/3-2/3, 0-1/2)
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 1; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 1.0f / 3.0f; mesh->uvs[v * 2 + 1] = 0.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 1; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 2.0f / 3.0f; mesh->uvs[v * 2 + 1] = 0.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 1; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 2.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 1; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 1.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        
        // Back face (top-right: 2/3-1, 0-1/2)
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = -1;
        mesh->uvs[v * 2 + 0] = 2.0f / 3.0f; mesh->uvs[v * 2 + 1] = 0.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = -1;
        mesh->uvs[v * 2 + 0] = 3.0f / 3.0f; mesh->uvs[v * 2 + 1] = 0.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = -1;
        mesh->uvs[v * 2 + 0] = 3.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = -1;
        mesh->uvs[v * 2 + 0] = 2.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        
        // Left face (bottom-left: 0-1/3, 1/2-1)
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = -1; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 0.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = -1; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 1.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = -1; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 1.0f / 3.0f; mesh->uvs[v * 2 + 1] = 2.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = -1; mesh->normals[v * 3 + 1] = 0; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 0.0f / 3.0f; mesh->uvs[v * 2 + 1] = 2.0f / 2.0f;
        v++;
        
        // Top face (bottom-middle: 1/3-2/3, 1/2-1)
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 1.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 2.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 2.0f / 3.0f; mesh->uvs[v * 2 + 1] = 2.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 1.0f / 3.0f; mesh->uvs[v * 2 + 1] = 2.0f / 2.0f;
        v++;
        
        // Bottom face (bottom-right: 2/3-1, 1/2-1)
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = -1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 2.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = -1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 3.0f / 3.0f; mesh->uvs[v * 2 + 1] = 1.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = -1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 3.0f / 3.0f; mesh->uvs[v * 2 + 1] = 2.0f / 2.0f;
        v++;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = -h; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = -1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 2.0f / 3.0f; mesh->uvs[v * 2 + 1] = 2.0f / 2.0f;
        v++;
        
        // Indices
        uint32_t indices[] = {
            0, 1, 2, 2, 3, 0,      // front
            4, 5, 6, 6, 7, 4,      // back
            8, 9, 10, 10, 11, 8,   // top
            12, 13, 14, 14, 15, 12, // bottom
            16, 17, 18, 18, 19, 16, // right
            20, 21, 22, 22, 23, 20  // left
        };
        
        memcpy(mesh->indices, indices, sizeof(indices));
        
        expandMeshToBarycentric(mesh);
        return mesh;
    }
    
    EMSCRIPTEN_KEEPALIVE
    void freeMesh(MeshData* mesh) {
        if (mesh) {
            delete[] mesh->vertices;
            delete[] mesh->normals;
            if (mesh->uvs) delete[] mesh->uvs;
            if (mesh->barycentrics) delete[] mesh->barycentrics;
            delete[] mesh->indices;
            delete mesh;
        }
    }
    
    EMSCRIPTEN_KEEPALIVE
    float* getMeshVertices(MeshData* mesh) {
        return mesh ? mesh->vertices : nullptr;
    }
    
    EMSCRIPTEN_KEEPALIVE
    float* getMeshNormals(MeshData* mesh) {
        return mesh ? mesh->normals : nullptr;
    }
    
    EMSCRIPTEN_KEEPALIVE
    uint32_t* getMeshIndices(MeshData* mesh) {
        return mesh ? mesh->indices : nullptr;
    }
    
    EMSCRIPTEN_KEEPALIVE
    int getMeshVertexCount(MeshData* mesh) {
        return mesh ? mesh->vertexCount : 0;
    }
    
    EMSCRIPTEN_KEEPALIVE
    int getMeshIndexCount(MeshData* mesh) {
        return mesh ? mesh->indexCount : 0;
    }
    
    EMSCRIPTEN_KEEPALIVE
    float* getMeshUVs(MeshData* mesh) {
        return mesh ? mesh->uvs : nullptr;
    }

    EMSCRIPTEN_KEEPALIVE
    float* getMeshBarycentrics(MeshData* mesh) {
        return mesh ? mesh->barycentrics : nullptr;
    }
    
    EMSCRIPTEN_KEEPALIVE
    MeshData* generateTorus(float majorRadius, float minorRadius, int majorSegments, int minorSegments) {
        int vertexCount = (majorSegments + 1) * (minorSegments + 1);
        int indexCount = majorSegments * minorSegments * 6;
        
        MeshData* mesh = new MeshData();
        mesh->vertices = new float[vertexCount * 3];
        mesh->normals = new float[vertexCount * 3];
        mesh->uvs = new float[vertexCount * 2];
        mesh->barycentrics = nullptr;
        mesh->indices = new uint32_t[indexCount];
        mesh->vertexCount = vertexCount;
        mesh->indexCount = indexCount;
        
        int vertexIndex = 0;
        
        // Generate vertices
        for (int i = 0; i <= majorSegments; i++) {
            float u = 2.0f * M_PI * i / majorSegments;
            float cosU = cos(u);
            float sinU = sin(u);
            
            for (int j = 0; j <= minorSegments; j++) {
                float v = 2.0f * M_PI * j / minorSegments;
                float cosV = cos(v);
                float sinV = sin(v);
                
                float x = (majorRadius + minorRadius * cosV) * cosU;
                float y = (majorRadius + minorRadius * cosV) * sinU;
                float z = minorRadius * sinV;
                
                mesh->vertices[vertexIndex * 3 + 0] = x;
                mesh->vertices[vertexIndex * 3 + 1] = y;
                mesh->vertices[vertexIndex * 3 + 2] = z;
                
                // Normal calculation
                float nx = cosV * cosU;
                float ny = cosV * sinU;
                float nz = sinV;
                float len = sqrt(nx * nx + ny * ny + nz * nz);
                mesh->normals[vertexIndex * 3 + 0] = nx / len;
                mesh->normals[vertexIndex * 3 + 1] = ny / len;
                mesh->normals[vertexIndex * 3 + 2] = nz / len;
                
                // UV coordinates: u based on major angle (0 to 1), v based on minor angle (0 to 1)
                mesh->uvs[vertexIndex * 2 + 0] = (float)i / majorSegments;
                mesh->uvs[vertexIndex * 2 + 1] = (float)j / minorSegments;
                
                vertexIndex++;
            }
        }
        
        // Generate indices
        int indexIndex = 0;
        for (int i = 0; i < majorSegments; i++) {
            for (int j = 0; j < minorSegments; j++) {
                int first = i * (minorSegments + 1) + j;
                int second = first + minorSegments + 1;
                
                mesh->indices[indexIndex++] = first;
                mesh->indices[indexIndex++] = second;
                mesh->indices[indexIndex++] = first + 1;
                
                mesh->indices[indexIndex++] = second;
                mesh->indices[indexIndex++] = second + 1;
                mesh->indices[indexIndex++] = first + 1;
            }
        }
        
        expandMeshToBarycentric(mesh);
        return mesh;
    }
    
    EMSCRIPTEN_KEEPALIVE
    MeshData* generatePyramid(float width, float height, float depth) {
        float w = width / 2.0f;
        float h = height;
        float d = depth / 2.0f;
        
        MeshData* mesh = new MeshData();
        mesh->vertexCount = 5; // 4 base vertices + 1 apex
        mesh->indexCount = 18; // 4 triangular sides + 2 triangles for base = 6 triangles * 3 indices
        mesh->vertices = new float[mesh->vertexCount * 3];
        mesh->normals = new float[mesh->vertexCount * 3];
        mesh->uvs = new float[mesh->vertexCount * 2];
        mesh->barycentrics = nullptr;
        mesh->indices = new uint32_t[mesh->indexCount];
        
        // Pyramid unwrap: Base at bottom (0-1, 0-0.5), 4 sides around (0-1, 0.5-1), apex at top center
        // Base vertices (z = -d)
        int v = 0;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = 0; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = -1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 0.0f; mesh->uvs[v * 2 + 1] = 0.0f; // Base bottom-left
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = 0; mesh->vertices[v * 3 + 2] = -d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = -1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 1.0f; mesh->uvs[v * 2 + 1] = 0.0f; // Base bottom-right
        v++;
        mesh->vertices[v * 3 + 0] = w; mesh->vertices[v * 3 + 1] = 0; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = -1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 1.0f; mesh->uvs[v * 2 + 1] = 0.5f; // Base top-right
        v++;
        mesh->vertices[v * 3 + 0] = -w; mesh->vertices[v * 3 + 1] = 0; mesh->vertices[v * 3 + 2] = d;
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = -1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 0.0f; mesh->uvs[v * 2 + 1] = 0.5f; // Base top-left
        v++;
        
        // Apex (top vertex) - positioned at center top of unwrap
        mesh->vertices[v * 3 + 0] = 0; mesh->vertices[v * 3 + 1] = h; mesh->vertices[v * 3 + 2] = 0;
        // Normal will be calculated per face
        mesh->normals[v * 3 + 0] = 0; mesh->normals[v * 3 + 1] = 1; mesh->normals[v * 3 + 2] = 0;
        mesh->uvs[v * 2 + 0] = 0.5f; mesh->uvs[v * 2 + 1] = 1.0f; // Apex at top center
        v++;
        
        // Indices: 4 triangular sides + base (2 triangles)
        // Note: UVs for sides need to be adjusted - each side triangle uses base vertex + apex
        // We'll need to duplicate base vertices with different UVs for each side
        // For now, keep the indices but we'll need to adjust UVs per side
        // Front face (z = d) - uses vertices 3 (base) and 4 (apex)
        // Right face (x = w) - uses vertices 1 (base) and 4 (apex)  
        // Back face (z = -d) - uses vertices 0 (base) and 4 (apex)
        // Left face (x = -w) - uses vertices 2 (base) and 4 (apex)
        uint32_t indices[] = {
            4, 2, 3,  // front triangle (apex, base vertex 2, base vertex 3)
            4, 1, 2,  // right triangle (apex, base vertex 1, base vertex 2)
            4, 0, 1,  // back triangle (apex, base vertex 0, base vertex 1)
            4, 3, 0,  // left triangle (apex, base vertex 3, base vertex 0)
            0, 2, 1,  // base triangle 1
            0, 3, 2   // base triangle 2
        };
        
        // Adjust UVs for side faces to create a continuous unwrap
        // Each side face should map to a quarter of the top half (0.5-1.0 in V)
        // Front face (z = d): vertices 3 and 4 -> UV region 0-0.25, 0.5-1.0
        mesh->uvs[3 * 2 + 0] = 0.0f; mesh->uvs[3 * 2 + 1] = 0.5f; // Keep base vertex 3 at bottom of side region
        // Apex UV will be shared, but we need different UVs per side
        // Since we can't have different UVs for the same vertex in different triangles,
        // we'll use the apex UV as the center and map sides around it
        // Actually, for a proper unwrap, we'd need to duplicate the apex vertex per side
        // For simplicity, let's map each side to a quarter of the top region
        // Front: 0-0.25, Right: 0.25-0.5, Back: 0.5-0.75, Left: 0.75-1.0
        // But since we share vertices, we'll use a simpler mapping:
        // Each base vertex maps to its corner, apex maps to center top
        
        memcpy(mesh->indices, indices, sizeof(indices));
        
        // Calculate proper normals for side faces
        for (int i = 0; i < 4; i++) {
            int baseV0 = i;
            int baseV1 = (i + 1) % 4;
            int apex = 4;
            
            float v0x = mesh->vertices[baseV0 * 3 + 0];
            float v0y = mesh->vertices[baseV0 * 3 + 1];
            float v0z = mesh->vertices[baseV0 * 3 + 2];
            
            float v1x = mesh->vertices[baseV1 * 3 + 0];
            float v1y = mesh->vertices[baseV1 * 3 + 1];
            float v1z = mesh->vertices[baseV1 * 3 + 2];
            
            float apexX = mesh->vertices[apex * 3 + 0];
            float apexY = mesh->vertices[apex * 3 + 1];
            float apexZ = mesh->vertices[apex * 3 + 2];
            
            // Calculate face normal
            float dx1 = v1x - v0x;
            float dy1 = v1y - v0y;
            float dz1 = v1z - v0z;
            
            float dx2 = apexX - v0x;
            float dy2 = apexY - v0y;
            float dz2 = apexZ - v0z;
            
            float nx = dy1 * dz2 - dz1 * dy2;
            float ny = dz1 * dx2 - dx1 * dz2;
            float nz = dx1 * dy2 - dy1 * dx2;
            
            float len = sqrt(nx * nx + ny * ny + nz * nz);
            if (len > 0.0001f) {
                nx /= len;
                ny /= len;
                nz /= len;
            }
            
            // Assign normal to base vertices (simplified - each vertex gets one normal)
            mesh->normals[baseV0 * 3 + 0] = nx;
            mesh->normals[baseV0 * 3 + 1] = ny;
            mesh->normals[baseV0 * 3 + 2] = nz;
        }
        
        expandMeshToBarycentric(mesh);
        return mesh;
    }

    EMSCRIPTEN_KEEPALIVE
    MeshData* generateStarPrism(float outerRadius, float innerRadius, float depth) {
        // Build a 10-vertex star (outer/inner alternating) in the XY plane, then extrude along Z.
        const int points = 5;
        const int n = points * 2; // 10 vertices
        const float halfZ = depth * 0.5f;

        // Clamp params to safe ranges
        if (outerRadius < 0.01f) outerRadius = 0.01f;
        if (innerRadius < 0.005f) innerRadius = 0.005f;
        if (innerRadius >= outerRadius) innerRadius = outerRadius * 0.45f;
        if (halfZ < 0.005f) {
            // Avoid zero-thickness geometry
            depth = 0.01f;
        }

        std::vector<Vec2> poly;
        poly.reserve(n);
        const float start = -M_PI * 0.5f; // point up
        for (int i = 0; i < points; i++) {
            const float aOuter = start + (2.0f * M_PI * (float)i / (float)points);
            const float aInner = aOuter + (M_PI / (float)points);
            poly.push_back(Vec2{ (float)(outerRadius * cos(aOuter)), (float)(outerRadius * sin(aOuter)) });
            poly.push_back(Vec2{ (float)(innerRadius * cos(aInner)), (float)(innerRadius * sin(aInner)) });
        }

        // Ensure CCW for consistent normals/UVs
        if (polygonArea(poly) < 0.0f) {
            std::reverse(poly.begin(), poly.end());
        }

        // Triangulate cap
        std::vector<uint32_t> capTris = triangulateEarClipping(poly);
        const int capTriCount = (int)capTris.size() / 3;

        // Vertex layout:
        // - front cap: n
        // - back cap:  n
        // - sides:     n edges * 4 verts
        const int sideVerts = n * 4;
        const int vertexCount = (n * 2) + sideVerts;
        const int indexCount = (capTriCount * 3 * 2) + (n * 6);

        MeshData* mesh = new MeshData();
        mesh->vertexCount = vertexCount;
        mesh->indexCount = indexCount;
        mesh->vertices = new float[vertexCount * 3];
        mesh->normals = new float[vertexCount * 3];
        mesh->uvs = new float[vertexCount * 2];
        mesh->barycentrics = nullptr;
        mesh->indices = new uint32_t[indexCount];

        auto setV = [&](int vi, float x, float y, float z) {
            mesh->vertices[vi * 3 + 0] = x;
            mesh->vertices[vi * 3 + 1] = y;
            mesh->vertices[vi * 3 + 2] = z;
        };
        auto setN = [&](int vi, float x, float y, float z) {
            mesh->normals[vi * 3 + 0] = x;
            mesh->normals[vi * 3 + 1] = y;
            mesh->normals[vi * 3 + 2] = z;
        };
        auto setUV = [&](int vi, float u, float v) {
            mesh->uvs[vi * 2 + 0] = u;
            mesh->uvs[vi * 2 + 1] = v;
        };

        // Cap vertices + UVs (map XY into 0..1)
        for (int i = 0; i < n; i++) {
            const float x = poly[i].x;
            const float y = poly[i].y;
            const float u = (x / (2.0f * outerRadius)) + 0.5f;
            const float v = (y / (2.0f * outerRadius)) + 0.5f;

            // Front cap (+Z)
            setV(i, x, y, halfZ);
            setN(i, 0, 0, 1);
            setUV(i, u, v);

            // Back cap (-Z)
            const int bi = n + i;
            setV(bi, x, y, -halfZ);
            setN(bi, 0, 0, -1);
            setUV(bi, u, v);
        }

        // Perimeter lengths for side UVs
        std::vector<float> accum(n + 1);
        accum[0] = 0.0f;
        float totalLen = 0.0f;
        for (int i = 0; i < n; i++) {
            const Vec2& a = poly[i];
            const Vec2& b = poly[(i + 1) % n];
            const float dx = b.x - a.x;
            const float dy = b.y - a.y;
            const float len = sqrt(dx * dx + dy * dy);
            totalLen += len;
            accum[i + 1] = totalLen;
        }
        if (totalLen < 1e-6f) totalLen = 1.0f;

        // Side vertices
        int sideBase = n * 2;
        for (int i = 0; i < n; i++) {
            const int j = (i + 1) % n;
            const Vec2& a = poly[i];
            const Vec2& b = poly[j];

            // Outward normal (right side of edge for CCW polygon)
            float nx = (b.y - a.y);
            float ny = -(b.x - a.x);
            float nl = sqrt(nx * nx + ny * ny);
            if (nl > 1e-6f) { nx /= nl; ny /= nl; } else { nx = 1.0f; ny = 0.0f; }

            const float u0 = accum[i] / totalLen;
            const float u1 = accum[i + 1] / totalLen;

            // 4 verts for quad (a-front, b-front, b-back, a-back)
            const int v0 = sideBase + i * 4 + 0;
            const int v1 = sideBase + i * 4 + 1;
            const int v2 = sideBase + i * 4 + 2;
            const int v3 = sideBase + i * 4 + 3;

            setV(v0, a.x, a.y, halfZ);  setN(v0, nx, ny, 0); setUV(v0, u0, 0.0f);
            setV(v1, b.x, b.y, halfZ);  setN(v1, nx, ny, 0); setUV(v1, u1, 0.0f);
            setV(v2, b.x, b.y, -halfZ); setN(v2, nx, ny, 0); setUV(v2, u1, 1.0f);
            setV(v3, a.x, a.y, -halfZ); setN(v3, nx, ny, 0); setUV(v3, u0, 1.0f);
        }

        // Indices
        int idx = 0;

        // Front cap (CCW, +Z)
        for (int t = 0; t < capTriCount; t++) {
            mesh->indices[idx++] = capTris[t * 3 + 0];
            mesh->indices[idx++] = capTris[t * 3 + 1];
            mesh->indices[idx++] = capTris[t * 3 + 2];
        }

        // Back cap (reverse winding, -Z), offset by n
        for (int t = 0; t < capTriCount; t++) {
            mesh->indices[idx++] = n + capTris[t * 3 + 2];
            mesh->indices[idx++] = n + capTris[t * 3 + 1];
            mesh->indices[idx++] = n + capTris[t * 3 + 0];
        }

        // Sides
        for (int i = 0; i < n; i++) {
            const int v0 = sideBase + i * 4 + 0;
            const int v1 = sideBase + i * 4 + 1;
            const int v2 = sideBase + i * 4 + 2;
            const int v3 = sideBase + i * 4 + 3;
            mesh->indices[idx++] = v0;
            mesh->indices[idx++] = v1;
            mesh->indices[idx++] = v2;
            mesh->indices[idx++] = v2;
            mesh->indices[idx++] = v3;
            mesh->indices[idx++] = v0;
        }

        expandMeshToBarycentric(mesh);
        return mesh;
    }
}

