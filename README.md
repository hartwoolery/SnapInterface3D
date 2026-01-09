# SnapInterface3D

A real-time 3D scene renderer using JavaScript and C++ (via WebAssembly) for procedural mesh generation. Built with Vite, TypeScript, WebGPU, and Emscripten.

## Features

- **Real-time 3D Rendering**: WebGPU-powered rendering engine for high-performance graphics
- **Procedural Mesh Generation**: C++ compute layer compiled to WASM for efficient mesh generation
- **Interactive UI**: Tweakpane-based controls for adjusting object parameters in real-time
- **No Pre-existing Assets**: All 3D objects are generated procedurally at runtime
- **Efficient API Layer**: Optimized communication between UI and compute layers

## Tech Stack

- **Vite + TypeScript**: Modern build tooling and type safety
- **WebGPU**: Next-generation graphics API for high-performance rendering
- **Tweakpane**: Beautiful parameter UI controls
- **C++ → WASM (Emscripten)**: Procedural mesh generation in native code

## Prerequisites

- Node.js 18+ and npm
- Emscripten SDK (for building WASM module)
  - Install from: https://emscripten.org/docs/getting_started/downloads.html
  - Or via: `git clone https://github.com/emscripten-core/emsdk.git && cd emsdk && ./emsdk install latest && ./emsdk activate latest`

## Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Build the WASM module:**
   ```bash
   npm run build:wasm
   ```
   
   This compiles the C++ mesh generator to WebAssembly. Make sure Emscripten is in your PATH or source the emsdk environment:
   ```bash
   source /path/to/emsdk/emsdk_env.sh
   ```
   
   If you are using the repo-local SDK, you can usually do:
   ```bash
   source ./emsdk/emsdk_env.sh
   npm run build:wasm
   ```

3. **Start the development server:**
   ```bash
   npm run dev
   ```

4. **Build for production:**
   ```bash
   npm run build
   ```

## Usage

1. Open the application in a WebGPU-compatible browser (Chrome 113+, Edge 113+, or Safari 18+)
2. Use the Tweakpane controls to:
   - Pick a shape: **Sphere**, **Box**, **Torus**, **Pyramid**, **Star Prism**
   - Adjust shape parameters (varies by shape)
   - Transform the object (position/scale/rotation)
   - Control camera (position + yaw/pitch rotation)
   - Adjust light (direction/ambient/color)
   - Choose a shader preset or edit the fragment shader

## API / Code Guide (with examples)

This repo is intentionally small and direct. The key pieces are:

- **UI**: `src/ui/controls.ts` (`ControlsUI`)
- **App orchestration**: `src/main.ts` (`App`)
- **WASM compute**: `src/cpp/mesh_generator.cpp`
- **WASM bridge**: `src/api/mesh-api.ts` (`MeshAPI`)
- **Renderer**: `src/renderer/webgpu-renderer.ts` (`WebGPURenderer`)

### MeshAPI (WASM)

`MeshAPI` loads `public/mesh_generator.js` + `public/mesh_generator.wasm` and provides typed mesh generators.

Example (from `src/main.ts`):

```ts
await meshAPI.initialize();

// The current API avoids JS-owned mesh copies:
// it exposes *views* into WASM memory, uploads them immediately, then frees WASM memory.
meshAPI.withBoxMeshViews(1.0, 1.0, 1.0, (meshViews) => {
  renderer.addMeshFromWasmViews('main-object', meshViews, {
    x: 0, y: 0, z: 0,
    scale: 1,
    rotationX: 0,
    rotationY: 0,
  });
});
```

Available generators (see `src/api/mesh-api.ts`):

- `withSphereMeshViews(radius, segments, rings, fn)`
- `withBoxMeshViews(width, height, depth, fn)`
- `withTorusMeshViews(majorRadius, minorRadius, majorSegments, minorSegments, fn)`
- `withPyramidMeshViews(width, height, depth, fn)`
- `withStarPrismMeshViews(outerRadius, innerRadius, depth, fn)` *(requires a rebuilt WASM bundle; see notes below)*

### WebGPURenderer (rendering)

The renderer owns:

- WebGPU device/context setup
- vertex/index buffers
- uniform buffers (camera matrices, time, light)
- pipeline compilation (WGSL)

Example usage (simplified from `src/main.ts`):

```ts
await renderer.initialize(canvas);

renderer.setCamera(0, 0, 5, /*pitch*/ 0, /*yaw*/ 0);
renderer.setLight(/*yaw*/ 0.8, /*pitch*/ 0.6, /*ambient*/ 0.3, /*r*/ 1, /*g*/ 1, /*b*/ 1);

meshAPI.withSphereMeshViews(1.0, 32, 32, (meshViews) => {
  renderer.addMeshFromWasmViews('main-object', meshViews, {
    x: 0, y: 0, z: 0,
    scale: 1,
    rotationX: -0.8,
    rotationY: 1.15,
  });
});

await renderer.updateFragmentShader(fragmentShaderBody);

// In your render loop:
renderer.render();
```

### ControlsUI (Tweakpane)

`ControlsUI` is a thin UI layer that owns the parameter state and fires callbacks:

- object param changes → regenerate mesh or update transform
- camera changes → `renderer.setCamera(...)`
- light changes → `renderer.setLight(...)`
- shader changes → `renderer.updateFragmentShader(...)`

See `src/main.ts` for the wiring.

### Custom fragment shaders (WGSL) and available inputs

The shader editor injects your code **inside** `fn fs(input: VertexOutput) -> vec4<f32> { ... }`.
That means:

- **You should return a `vec4<f32>`**
- **You generally cannot declare helper functions** (`fn`) inside the textarea (WGSL doesn’t allow nested function declarations)

#### Fragment inputs

In your fragment code you can use:

- `input.normal: vec3<f32>` *(world space)*
- `input.uv: vec2<f32>`
- `input.barycentric: vec3<f32>` *(for wireframe effects)*
- `input.viewNormal: vec3<f32>` *(view space; useful for reflection)*
- `input.viewPos: vec3<f32>` *(view space position; camera is at origin)*

#### Uniforms

In your fragment code you can use:

- `uniforms.time.x` *(seconds since start)*
- `uniforms.lightDir.xyz` *(unit vector)*
- `uniforms.lightColor.xyz` *(0..1)*
- `uniforms.ambient.x` *(0..1)*

Example: simple lit color

```wgsl
let n = normalize(input.normal);
let l = normalize(uniforms.lightDir.xyz);
let ndotl = max(dot(n, l), uniforms.ambient.x);
return vec4<f32>(uniforms.lightColor.xyz * ndotl, 1.0);
```

## Adding a new shape (WASM + TS)

Adding procedural geometry touches all layers:

1. **C++**: implement `EMSCRIPTEN_KEEPALIVE MeshData* generateYourShape(...)` in `src/cpp/mesh_generator.cpp`
2. **Rebuild WASM**: run `npm run build:wasm` (this updates `public/mesh_generator.js/.wasm`)
3. **TS bridge**: add a `MeshAPI.withYourShapeMeshViews(..., fn)` wrapper in `src/api/mesh-api.ts`
4. **App**: add the shape to `generateMesh()` in `src/main.ts`
5. **UI**: add it to the Object Type dropdown in `src/ui/controls.ts` + any parameter controls

**Important:** if you change C++ exports but don’t rebuild WASM, the app will throw at runtime (e.g. `cwrap(...) is not a function`).

## Project Structure

```
├── src/
│   ├── api/           # API layer for UI-compute communication
│   ├── cpp/           # C++ source for mesh generation
│   ├── renderer/      # WebGPU renderer implementation
│   ├── types/         # TypeScript type definitions
│   ├── ui/            # Tweakpane UI controls
│   └── main.ts        # Application entry point
├── public/            # Static assets (WASM files)
└── index.html         # HTML entry point
```

## API Architecture

The application uses a clean separation between layers:

- **UI Layer** (`src/ui/controls.ts`): Tweakpane-based parameter controls
- **API Layer** (`src/api/mesh-api.ts`): Efficient marshalling between JS and WASM
- **Compute Layer** (`src/cpp/mesh_generator.cpp`): C++ procedural mesh generation
- **Render Layer** (`src/renderer/webgpu-renderer.ts`): WebGPU scene rendering

## Browser Compatibility

WebGPU is required. Supported browsers:
- Chrome 113+
- Edge 113+
- Safari 18+ (macOS/iOS)
- Firefox (experimental, requires flag)

## License

See LICENSE file for details.
