#!/bin/bash

# Build script for WASM module
# This script checks for Emscripten and builds the mesh generator

set -e  # Exit on error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo -e "${GREEN}SnapInterface3D - WASM Build Script${NC}"
echo "=========================================="
echo ""

# Check if emcc is available
if ! command -v emcc &> /dev/null; then
    echo -e "${YELLOW}Emscripten (emcc) not found in PATH${NC}"
    echo ""
    echo "Please set up Emscripten first:"
    echo "  1. Clone: git clone https://github.com/emscripten-core/emsdk.git"
    echo "  2. Install: cd emsdk && ./emsdk install latest && ./emsdk activate latest"
    echo "  3. Activate: source ./emsdk_env.sh"
    echo ""
    echo "Or if you have emsdk installed elsewhere, run:"
    echo "  source /path/to/emsdk/emsdk_env.sh"
    echo ""
    
    # Try to find emsdk in common locations
    EMSDK_PATHS=(
        "$HOME/emsdk"
        "$HOME/.emsdk"
        "./emsdk"
        "../emsdk"
    )
    
    FOUND_EMSDK=""
    for path in "${EMSDK_PATHS[@]}"; do
        if [ -d "$path" ] && [ -f "$path/emsdk_env.sh" ]; then
            FOUND_EMSDK="$path"
            break
        fi
    done
    
    if [ -n "$FOUND_EMSDK" ]; then
        echo -e "${YELLOW}Found emsdk at: $FOUND_EMSDK${NC}"
        read -p "Do you want to activate it now? (y/n) " -n 1 -r
        echo
        if [[ $REPLY =~ ^[Yy]$ ]]; then
            echo "Activating Emscripten..."
            source "$FOUND_EMSDK/emsdk_env.sh"
            echo -e "${GREEN}Emscripten activated!${NC}"
        else
            echo -e "${RED}Please activate Emscripten manually and run this script again.${NC}"
            exit 1
        fi
    else
        echo -e "${RED}Emscripten not found. Please install it first.${NC}"
        exit 1
    fi
fi

# Verify emcc is now available
if ! command -v emcc &> /dev/null; then
    echo -e "${RED}Error: emcc still not found after activation attempt.${NC}"
    exit 1
fi

# Show Emscripten version
echo -e "${GREEN}Emscripten found!${NC}"
emcc --version | head -n 1
echo ""

# Check if source file exists
CPP_FILE="src/cpp/mesh_generator.cpp"
if [ ! -f "$CPP_FILE" ]; then
    echo -e "${RED}Error: Source file not found: $CPP_FILE${NC}"
    exit 1
fi

# Create public directory if it doesn't exist
mkdir -p public

# Build the WASM module
echo -e "${GREEN}Building WASM module...${NC}"
echo "Source: $CPP_FILE"
echo "Output: public/mesh_generator.js"
echo ""

npm run build:wasm

# Check if build succeeded
if [ $? -eq 0 ]; then
    echo ""
    echo -e "${GREEN}✓ Build successful!${NC}"
    echo ""
    
    # Verify output files
    if [ -f "public/mesh_generator.js" ]; then
        JS_SIZE=$(du -h public/mesh_generator.js | cut -f1)
        echo -e "  ${GREEN}✓${NC} mesh_generator.js ($JS_SIZE)"
    else
        echo -e "  ${RED}✗${NC} mesh_generator.js (not found)"
    fi
    
    if [ -f "public/mesh_generator.wasm" ]; then
        WASM_SIZE=$(du -h public/mesh_generator.wasm | cut -f1)
        echo -e "  ${GREEN}✓${NC} mesh_generator.wasm ($WASM_SIZE)"
    else
        echo -e "  ${YELLOW}⚠${NC} mesh_generator.wasm (not found - may be embedded in .js)"
    fi
    
    echo ""
    echo -e "${GREEN}You can now run 'npm run dev' to start the development server!${NC}"
else
    echo ""
    echo -e "${RED}✗ Build failed!${NC}"
    echo "Check the error messages above for details."
    exit 1
fi

