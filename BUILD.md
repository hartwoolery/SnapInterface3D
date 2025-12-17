# Build Instructions

## Building the WASM Module

The C++ mesh generator needs to be compiled to WebAssembly using Emscripten.

### Step 1: Install Emscripten

If you haven't already, install the Emscripten SDK:

```bash
# Clone the emsdk repository
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk

# Install and activate the latest SDK
./emsdk install latest
./emsdk activate latest

# Activate PATH and other environment variables in the current terminal
source ./emsdk_env.sh
```

### Step 2: Build the WASM Module

**Option A: Automated build script (recommended)**

From the project root:

```bash
npm run build:wasm:auto
# or directly:
./build-wasm.sh
```

The script will:
- Check if Emscripten is installed
- Try to find and activate emsdk automatically
- Build the WASM module
- Verify the output files

**Option B: Manual build**

If Emscripten is already activated in your terminal:

```bash
npm run build:wasm
```

This will generate:
- `public/mesh_generator.js` - JavaScript wrapper for the WASM module
- `public/mesh_generator.wasm` - Compiled WebAssembly binary

### Step 3: Verify Build

Check that the files were created:

```bash
ls -la public/mesh_generator.*
```

You should see both `.js` and `.wasm` files.

### Troubleshooting

**Error: "emcc: command not found"**
- Make sure Emscripten is installed and activated
- Run `source /path/to/emsdk/emsdk_env.sh` in your terminal
- Or add Emscripten to your system PATH

**Error: "Cannot find mesh_generator.js"**
- Make sure you ran `npm run build:wasm` before starting the dev server
- Check that files exist in the `public/` directory

**Build succeeds but module doesn't load**
- Check browser console for errors
- Ensure you're using a WebGPU-compatible browser
- Verify the WASM file was generated correctly

