import { Pane } from 'tweakpane';
import * as EssentialsPlugin from '@tweakpane/plugin-essentials';
import * as TextareaPlugin from '@pangenerator/tweakpane-textarea-plugin';

const maxSubdivisions = 128;

export interface ObjectParams {
  type: 'sphere' | 'box' | 'torus' | 'pyramid' | 'starPrism';
  radius?: number;
  segments?: number;
  rings?: number;
  width?: number;
  height?: number;
  depth?: number;
  majorRadius?: number;
  minorRadius?: number;
  majorSegments?: number;
  minorSegments?: number;
  outerRadius?: number;
  innerRadius?: number;
  positionX: number;
  positionY: number;
  positionZ: number;
  scale: number;
  rotationX: number;
  rotationY: number;
}

export interface CameraParams {
  x: number;
  y: number;
  z: number;
  rotationX: number;
  rotationY: number;
}

export interface ShaderParams {
  shader: string;
  fragmentShader: string;
}

export interface LightParams {
  // 2D picker: direction is expressed as yaw/pitch (radians)
  direction: { x: number; y: number };
  ambient: number;
  color: { r: number; g: number; b: number };
}

export class ControlsUI {
  private pane: Pane;
  private objectParams: ObjectParams;
  private cameraParams: CameraParams;
  private shaderParams: ShaderParams;
  private lightParams: LightParams;
  private onObjectChange: (params: ObjectParams) => void;
  private onCameraChange: (params: CameraParams) => void;
  private onShaderChange: (params: ShaderParams) => void;
  private onLightChange: (params: LightParams) => void;
  
  // Store binding references for visibility control
  private sphereBindings: { radius: any; segments: any; rings: any } | null = null;
  private boxBindings: { width: any; height: any; depth: any } | null = null;
  private torusBindings: { majorRadius: any; minorRadius: any; majorSegments: any; minorSegments: any } | null = null;
  private pyramidBindings: { width: any; height: any; depth: any } | null = null;
  private starBindings: { outerRadius: any; innerRadius: any; depth: any } | null = null;
  private rotationParams: { rotation: { x: number; y: number } } | null = null;
  private lightDirectionParams: { direction: { x: number; y: number } } | null = null;

  // Accordion behavior (only one top-level folder expanded at a time)
  private accordionFolders: any[] = [];
  private accordionUpdating: boolean = false;
  private objectFolderApi: any | null = null;
  
  // Predefined shader presets (WGSL syntax, but formatted to be more readable)
  private shaderPresets: Record<string, string> = {
    'Default': `// Standard lighting
let lightDir = normalize(uniforms.lightDir.xyz);
let ndotl = max(dot(input.normal, lightDir), uniforms.ambient.x);
let col = uniforms.lightColor.xyz * vec3<f32>(ndotl * 0.8, ndotl * 0.9, ndotl);
return vec4<f32>(col, 1.0);`,
    'Wireframe': `// Wireframe effect using barycentric coordinates
// NOTE: We discard interior pixels so they don't write depth (prevents "overwriting" behind faces).
let lightDir = normalize(uniforms.lightDir.xyz);
let ndotl = max(dot(input.normal, lightDir), uniforms.ambient.x);
let edge = min(min(input.barycentric.x, input.barycentric.y), input.barycentric.z);
let thickness = 0.02;
let a = 1.0 - smoothstep(0.0, thickness, edge);
if (a < 0.01) {
  discard;
}
let c = ndotl;
let rgb = uniforms.lightColor.xyz * vec3<f32>(c);
return vec4<f32>(rgb, a);`,
     'UV': `// UV gradient
 let lightDir = normalize(uniforms.lightDir.xyz);
 let ndotl = max(dot(input.normal, lightDir), uniforms.ambient.x);
let x = abs(input.uv.x-0.5)*2.0;
let y = abs(input.uv.y-0.5)*2.0;
let base = vec3<f32>(x, y, x+y);
 return vec4<f32>((base * uniforms.lightColor.xyz) * ndotl, 1.0);`
    ,
    'Color Cycle': `// Color cycle based on UVs + time
let lightDir = normalize(uniforms.lightDir.xyz);
let ndotl = max(dot(input.normal, lightDir), uniforms.ambient.x);

// Cycle phase from UV space + time (uniforms.time.x is seconds)
let t = (input.uv.x + input.uv.y) * 6.28318530718 * 2.0 + uniforms.time.x * 1.25;

// 3 phase-shifted sine waves -> smooth RGB cycle
let r = 0.5 + 0.5 * sin(t + 0.0);
let g = 0.5 + 0.5 * sin(t + 2.09439510239); // +120°
let b = 0.5 + 0.5 * sin(t + 4.18879020479); // +240°

let col = (vec3<f32>(r, g, b) * uniforms.lightColor.xyz) * ndotl;
return vec4<f32>(col, 1.0);`
      ,
    'Chrome Clouds': `// Seamless spherical clouds driven by reflection direction (no textures)
// Uses simple 3D value-noise on the reflection vector (no seams like lat/long has).
// Responds to Light settings via uniforms.lightDir / uniforms.lightColor / uniforms.ambient.
var n = normalize(input.viewNormal);
let v = normalize(-input.viewPos);
if (dot(n, v) < 0.0) {
  n = -n;
}
let r = normalize(reflect(-v, n));

let lightDir = normalize(uniforms.lightDir.xyz);
let ndotl = max(dot(n, lightDir), uniforms.ambient.x);
let lightColor = uniforms.lightColor.xyz;

// 3D value noise (one octave), inline:
// p -> i=floor(p), f=fract(p), then trilinear blend of 8 hashed corners
// Faster movement: increase time contribution
var p3 = r * 4.0 + vec3<f32>(uniforms.time.x * 0.06, uniforms.time.x * 0.02, uniforms.time.x * 0.04);
let i0 = floor(p3);
let f0 = fract(p3);
let w0 = f0 * f0 * (3.0 - 2.0 * f0);

let h000 = fract(sin(dot(i0 + vec3<f32>(0.0, 0.0, 0.0), vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
let h100 = fract(sin(dot(i0 + vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
let h010 = fract(sin(dot(i0 + vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
let h110 = fract(sin(dot(i0 + vec3<f32>(1.0, 1.0, 0.0), vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
let h001 = fract(sin(dot(i0 + vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
let h101 = fract(sin(dot(i0 + vec3<f32>(1.0, 0.0, 1.0), vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
let h011 = fract(sin(dot(i0 + vec3<f32>(0.0, 1.0, 1.0), vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);
let h111 = fract(sin(dot(i0 + vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(127.1, 311.7, 74.7))) * 43758.5453);

let x00 = mix(h000, h100, w0.x);
let x10 = mix(h010, h110, w0.x);
let x01 = mix(h001, h101, w0.x);
let x11 = mix(h011, h111, w0.x);
let y0 = mix(x00, x10, w0.y);
let y1 = mix(x01, x11, w0.y);
let n0 = mix(y0, y1, w0.z);

// Octave 2
p3 = r * 8.0 + vec3<f32>(uniforms.time.x * 0.10, uniforms.time.x * 0.06, uniforms.time.x * 0.08);
let i1 = floor(p3);
let f1 = fract(p3);
let w1 = f1 * f1 * (3.0 - 2.0 * f1);
let g000 = fract(sin(dot(i1 + vec3<f32>(0.0, 0.0, 0.0), vec3<f32>(269.5, 183.3, 246.1))) * 43758.5453);
let g100 = fract(sin(dot(i1 + vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(269.5, 183.3, 246.1))) * 43758.5453);
let g010 = fract(sin(dot(i1 + vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(269.5, 183.3, 246.1))) * 43758.5453);
let g110 = fract(sin(dot(i1 + vec3<f32>(1.0, 1.0, 0.0), vec3<f32>(269.5, 183.3, 246.1))) * 43758.5453);
let g001 = fract(sin(dot(i1 + vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(269.5, 183.3, 246.1))) * 43758.5453);
let g101 = fract(sin(dot(i1 + vec3<f32>(1.0, 0.0, 1.0), vec3<f32>(269.5, 183.3, 246.1))) * 43758.5453);
let g011 = fract(sin(dot(i1 + vec3<f32>(0.0, 1.0, 1.0), vec3<f32>(269.5, 183.3, 246.1))) * 43758.5453);
let g111 = fract(sin(dot(i1 + vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(269.5, 183.3, 246.1))) * 43758.5453);
let xx00 = mix(g000, g100, w1.x);
let xx10 = mix(g010, g110, w1.x);
let xx01 = mix(g001, g101, w1.x);
let xx11 = mix(g011, g111, w1.x);
let yy0 = mix(xx00, xx10, w1.y);
let yy1 = mix(xx01, xx11, w1.y);
let n1 = mix(yy0, yy1, w1.z);

// Octave 3
p3 = r * 16.0 + vec3<f32>(uniforms.time.x * 0.16, uniforms.time.x * 0.10, uniforms.time.x * 0.12);
let i2 = floor(p3);
let f2 = fract(p3);
let w2 = f2 * f2 * (3.0 - 2.0 * f2);
let k000 = fract(sin(dot(i2 + vec3<f32>(0.0, 0.0, 0.0), vec3<f32>(419.2, 371.9, 91.7))) * 43758.5453);
let k100 = fract(sin(dot(i2 + vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(419.2, 371.9, 91.7))) * 43758.5453);
let k010 = fract(sin(dot(i2 + vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(419.2, 371.9, 91.7))) * 43758.5453);
let k110 = fract(sin(dot(i2 + vec3<f32>(1.0, 1.0, 0.0), vec3<f32>(419.2, 371.9, 91.7))) * 43758.5453);
let k001 = fract(sin(dot(i2 + vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(419.2, 371.9, 91.7))) * 43758.5453);
let k101 = fract(sin(dot(i2 + vec3<f32>(1.0, 0.0, 1.0), vec3<f32>(419.2, 371.9, 91.7))) * 43758.5453);
let k011 = fract(sin(dot(i2 + vec3<f32>(0.0, 1.0, 1.0), vec3<f32>(419.2, 371.9, 91.7))) * 43758.5453);
let k111 = fract(sin(dot(i2 + vec3<f32>(1.0, 1.0, 1.0), vec3<f32>(419.2, 371.9, 91.7))) * 43758.5453);
let xxx00 = mix(k000, k100, w2.x);
let xxx10 = mix(k010, k110, w2.x);
let xxx01 = mix(k001, k101, w2.x);
let xxx11 = mix(k011, k111, w2.x);
let yyy0 = mix(xxx00, xxx10, w2.y);
let yyy1 = mix(xxx01, xxx11, w2.y);
let n2 = mix(yyy0, yyy1, w2.z);

let fbm = n0 * 0.60 + n1 * 0.28 + n2 * 0.12;

// Clouds mask (soft threshold)
let clouds = smoothstep(0.50, 0.72, fbm);

// Base sky gradient
let skyTop = vec3<f32>(0.50, 0.70, 0.95);
let skyHorizon = vec3<f32>(0.82, 0.88, 0.95);
let sky = mix(skyHorizon, skyTop, smoothstep(0.15, 0.85, r.y * 0.5 + 0.5));

// Clouds color + subtle shadowing from fbm
let cloudCol = vec3<f32>(0.98, 0.99, 1.00) * (0.85 + 0.15 * fbm);
var env = mix(sky, cloudCol, clouds);

// Light-driven "sun" highlight based on reflection dir
let sun = pow(max(dot(r, lightDir), 0.0), 64.0);
env = env + lightColor * (sun * 1.5);

// Apply light tint + a gentle diffuse brightness response
env = env * lightColor * (0.6 + 0.4 * ndotl);

// Fresnel makes it feel reflective
let f0Fres = 0.88;
let fres = f0Fres + (1.0 - f0Fres) * pow(1.0 - max(dot(n, v), 0.0), 5.0);
let col = env * fres + lightColor * vec3<f32>(uniforms.ambient.x * 0.05);
return vec4<f32>(col, 1.0);`
      ,
    'Sprinkles': `// Donut-style sprinkles (procedural, based on UVs)
// Notes:
// - This code runs inside fs(), so we avoid declaring helper functions.
// - Uses a simple hash via sin/dot/fract on the UV grid cell.
let lightDir = normalize(uniforms.lightDir.xyz);
let ndotl = max(dot(input.normal, lightDir), uniforms.ambient.x);

// Base "donut" color
let baseCol = (vec3<f32>(0.92, 0.78, 0.62) * uniforms.lightColor.xyz) * ndotl;

// Sprinkle grid density
let density = 35.0;
let p = input.uv * density;
let cell = floor(p);
let f = fract(p);

// Hashes from the cell id (inline; no helper fn)
let h0 = fract(sin(dot(cell, vec2<f32>(127.1, 311.7))) * 43758.5453);
let h1 = fract(sin(dot(cell + vec2<f32>(1.0, 0.0), vec2<f32>(269.5, 183.3))) * 43758.5453);
let h2 = fract(sin(dot(cell + vec2<f32>(0.0, 1.0), vec2<f32>(419.2, 371.9))) * 43758.5453);
let h3 = fract(sin(dot(cell + vec2<f32>(2.0, 3.0), vec2<f32>(12.9898, 78.233))) * 43758.5453);

// Random center inside cell
let center = vec2<f32>(h1, h2);

// Random sprinkle orientation
let ang = h3 * 6.28318530718;
let dir = vec2<f32>(cos(ang), sin(ang));

// Sprinkle size (capsule/line segment)
let halfLen = 0.22 + 0.10 * h2;
let radius = 0.055;

// Distance to line segment (capsule)
let d = f - center;
let t = clamp(dot(d, dir), -halfLen, halfLen);
let dist = length(d - dir * t);
var mask = 1.0 - smoothstep(radius, radius + 0.01, dist);

// Control how many sprinkles appear
let spawn = step(0.55, h0); // ~45% of cells
mask = mask * spawn;

// Pick from a small sprinkle palette
var sprinkleCol = vec3<f32>(1.0, 0.2, 0.4); // default pink
if (h0 < 0.16) { sprinkleCol = vec3<f32>(0.95, 0.25, 0.25); }        // red
else if (h0 < 0.32) { sprinkleCol = vec3<f32>(0.25, 0.55, 0.95); }   // blue
else if (h0 < 0.48) { sprinkleCol = vec3<f32>(0.25, 0.85, 0.45); }   // green
else if (h0 < 0.64) { sprinkleCol = vec3<f32>(0.95, 0.85, 0.25); }   // yellow
else if (h0 < 0.80) { sprinkleCol = vec3<f32>(0.75, 0.35, 0.95); }   // purple
else { sprinkleCol = vec3<f32>(0.95, 0.95, 0.95); }                  // white

// Slightly light the sprinkles too
sprinkleCol *= uniforms.lightColor.xyz * (0.75 + 0.25 * ndotl);

let col = baseCol * (1.0 - mask) + sprinkleCol * mask;
return vec4<f32>(col, 1.0);`
  };
  
  constructor(
    onObjectChange: (params: ObjectParams) => void,
    onCameraChange: (params: CameraParams) => void,
    onShaderChange: (params: ShaderParams) => void,
    onLightChange: (params: LightParams) => void
  ) {
    this.onObjectChange = onObjectChange;
    this.onCameraChange = onCameraChange;
    this.onShaderChange = onShaderChange;
    this.onLightChange = onLightChange;
    
    this.objectParams = {
      type: 'box',
      radius: 1.0,
      segments: 32,
      rings: 32,
      width: 1.0,
      height: 1.0,
      depth: 1.0,
      majorRadius: 0.7,
      minorRadius: 0.4,
      majorSegments: 32,
      minorSegments: 16,
      outerRadius: 0.8,
      innerRadius: 0.45,
      positionX: 0,
      positionY: 0,
      positionZ: 0,
      scale: 1.0,
      rotationX: -0.80,
      rotationY: 1.15
    };
    
    this.cameraParams = {
      x: 0,
      y: 0,
      z: 5,
      rotationX: 0,
      rotationY: 0
    };
    
    this.shaderParams = {
      shader: 'Default',
      fragmentShader: this.shaderPresets['Default']
    };

    // Light params (yaw/pitch in radians)
    this.lightParams = {
      direction: { x: Math.PI * 0.25, y: Math.PI * 0.25 },
      ambient: 0.30,
      color: { r: 1.0, g: 1.0, b: 1.0 }
    };
    
    this.pane = new Pane({
      title: '3D Scene Controls',
      expanded: true
    });
    
    // Register plugins
    this.pane.registerPlugin(EssentialsPlugin);
    this.pane.registerPlugin(TextareaPlugin);
    
    this.setupObjectControls();
    this.setupTransformControls();
    this.setupCameraControls();
    this.setupLightControls();
    this.setupShaderControls();

    // Make top-level folders act like an accordion
    this.initAccordion();
  }

  private registerAccordionFolder(folder: any): void {
    if (!folder) return;
    this.accordionFolders.push(folder);

    // FolderApi emits 'fold' when expanded changes
    folder.on('fold', (ev: any) => {
      if (this.accordionUpdating) return;
      const expanded = (ev && (ev.expanded ?? ev.value)) ?? folder.expanded;
      if (expanded) {
        this.openAccordionFolder(folder);
      }
    });
  }

  private openAccordionFolder(folder: any): void {
    if (!folder) return;
    this.accordionUpdating = true;
    for (const f of this.accordionFolders) {
      if (f !== folder) {
        f.expanded = false;
      }
    }
    folder.expanded = true;
    this.accordionUpdating = false;
  }

  private initAccordion(): void {
    const initial =
      this.objectFolderApi ??
      this.accordionFolders.find((f: any) => f?.title === 'Object') ??
      this.accordionFolders[0];
    if (!initial) return;
    this.openAccordionFolder(initial);
  }

  private setupLightControls(): void {
    const lightFolder = (this.pane as any).addFolder({
      title: 'Light',
      expanded: true
    });
    this.registerAccordionFolder(lightFolder);

    // 2D picker for light direction (yaw/pitch)
    this.lightDirectionParams = {
      direction: { x: this.lightParams.direction.x, y: this.lightParams.direction.y }
    };

    lightFolder.addBinding(this.lightDirectionParams, 'direction', {
      label: 'Direction',
      x: { min: -Math.PI, max: Math.PI },
      y: { min: -Math.PI / 2, max: Math.PI / 2 },
      picker: 'inline',
      expanded: true
    }).on('change', () => {
      this.lightParams.direction.x = this.lightDirectionParams!.direction.x;
      this.lightParams.direction.y = this.lightDirectionParams!.direction.y;
      this.onLightChange(this.lightParams);
    });

    lightFolder.addBinding(this.lightParams, 'ambient', {
      label: 'Ambient',
      min: 0.0,
      max: 1.0,
      step: 0.01
    }).on('change', () => {
      this.onLightChange(this.lightParams);
    });

    // Light color (RGB floats 0..1)
    lightFolder.addBinding(this.lightParams, 'color', {
      label: 'Color',
      color: { type: 'float' }
    }).on('change', () => {
      this.onLightChange(this.lightParams);
    });
  }
  
  private setupObjectControls(): void {
    const objectFolder = (this.pane as any).addFolder({
      title: 'Object',
      expanded: true
    });
    this.objectFolderApi = objectFolder;
    this.registerAccordionFolder(objectFolder);
    
    objectFolder.addBinding(this.objectParams, 'type', {
      options: { Sphere: 'sphere', Box: 'box', Torus: 'torus', Pyramid: 'pyramid', 'Star Prism': 'starPrism' }
    }).on('change', () => {
      this.updateObjectVisibility();
      this.onObjectChange(this.objectParams);
    });

    // Shader preset dropdown (moved here under Object Type)
    objectFolder.addBinding(this.shaderParams, 'shader', {
      label: 'Shader',
      options: Object.keys(this.shaderPresets).reduce((acc, key) => {
        acc[key] = key;
        return acc;
      }, { Custom: 'Custom' } as Record<string, string>)
    }).on('change', () => {
      // If user selects a built-in preset, update the shader code.
      // If "Custom" is selected, keep whatever is currently in the textarea.
      if (this.shaderParams.shader !== 'Custom') {
        const newShaderCode = this.shaderPresets[this.shaderParams.shader];
        if (newShaderCode) {
          this.shaderParams.fragmentShader = newShaderCode;
          // Refresh the pane to update the textarea UI
          (this.pane as any).refresh();
        }
      }
      this.onShaderChange(this.shaderParams);
    });
    
    // Sphere parameters
    const sphereParams = {
      radius: this.objectParams.radius!,
      segments: this.objectParams.segments!,
      rings: this.objectParams.rings!
    };
    
    this.sphereBindings = {
      radius: objectFolder.addBinding(sphereParams, 'radius', {
        min: 0.1,
        max: 3.0,
        step: 0.1
      }).on('change', () => {
        this.objectParams.radius = sphereParams.radius;
        this.onObjectChange(this.objectParams);
      }),
      segments: objectFolder.addBinding(sphereParams, 'segments', {
        min: 8,
        max: maxSubdivisions,
        step: 1
      }).on('change', () => {
        this.objectParams.segments = sphereParams.segments;
        this.onObjectChange(this.objectParams);
      }),
      rings: objectFolder.addBinding(sphereParams, 'rings', {
        min: 8,
        max: maxSubdivisions,
        step: 1
      }).on('change', () => {
        this.objectParams.rings = sphereParams.rings;
        this.onObjectChange(this.objectParams);
      })
    };
    
    // Box parameters
    const boxParams = {
      width: this.objectParams.width!,
      height: this.objectParams.height!,
      depth: this.objectParams.depth!
    };
    
    this.boxBindings = {
      width: objectFolder.addBinding(boxParams, 'width', {
        min: 0.1,
        max: 3.0,
        step: 0.1
      }).on('change', () => {
        this.objectParams.width = boxParams.width;
        this.onObjectChange(this.objectParams);
      }),
      height: objectFolder.addBinding(boxParams, 'height', {
        min: 0.1,
        max: 3.0,
        step: 0.1
      }).on('change', () => {
        this.objectParams.height = boxParams.height;
        this.onObjectChange(this.objectParams);
      }),
      depth: objectFolder.addBinding(boxParams, 'depth', {
        min: 0.1,
        max: 3.0,
        step: 0.1
      }).on('change', () => {
        this.objectParams.depth = boxParams.depth;
        this.onObjectChange(this.objectParams);
      })
    };
    
    // Torus parameters
    const torusParams = {
      majorRadius: this.objectParams.majorRadius!,
      minorRadius: this.objectParams.minorRadius!,
      majorSegments: this.objectParams.majorSegments!,
      minorSegments: this.objectParams.minorSegments!
    };
    
    this.torusBindings = {
      majorRadius: objectFolder.addBinding(torusParams, 'majorRadius', {
        min: 0.1,
        max: 3.0,
        step: 0.1
      }).on('change', () => {
        this.objectParams.majorRadius = torusParams.majorRadius;
        this.onObjectChange(this.objectParams);
      }),
      minorRadius: objectFolder.addBinding(torusParams, 'minorRadius', {
        min: 0.1,
        max: 1.0,
        step: 0.1
      }).on('change', () => {
        this.objectParams.minorRadius = torusParams.minorRadius;
        this.onObjectChange(this.objectParams);
      }),
      majorSegments: objectFolder.addBinding(torusParams, 'majorSegments', {
        min: 8,
        max: maxSubdivisions,
        step: 1
      }).on('change', () => {
        this.objectParams.majorSegments = torusParams.majorSegments;
        this.onObjectChange(this.objectParams);
      }),
      minorSegments: objectFolder.addBinding(torusParams, 'minorSegments', {
        min: 8,
        max: maxSubdivisions,
        step: 1
      }).on('change', () => {
        this.objectParams.minorSegments = torusParams.minorSegments;
        this.onObjectChange(this.objectParams);
      })
    };
    
    // Pyramid parameters (reuse box params since pyramid also uses width/height/depth)
    const pyramidParams = {
      width: this.objectParams.width!,
      height: this.objectParams.height!,
      depth: this.objectParams.depth!
    };
    
    this.pyramidBindings = {
      width: objectFolder.addBinding(pyramidParams, 'width', {
        min: 0.1,
        max: 3.0,
        step: 0.1
      }).on('change', () => {
        this.objectParams.width = pyramidParams.width;
        this.onObjectChange(this.objectParams);
      }),
      height: objectFolder.addBinding(pyramidParams, 'height', {
        min: 0.1,
        max: 3.0,
        step: 0.1
      }).on('change', () => {
        this.objectParams.height = pyramidParams.height;
        this.onObjectChange(this.objectParams);
      }),
      depth: objectFolder.addBinding(pyramidParams, 'depth', {
        min: 0.1,
        max: 3.0,
        step: 0.1
      }).on('change', () => {
        this.objectParams.depth = pyramidParams.depth;
        this.onObjectChange(this.objectParams);
      })
    };

    // Star prism parameters (outer/inner radius + depth)
    const starParams = {
      outerRadius: this.objectParams.outerRadius!,
      innerRadius: this.objectParams.innerRadius!,
      depth: this.objectParams.depth!,
    };

    this.starBindings = {
      outerRadius: objectFolder.addBinding(starParams, 'outerRadius', {
        label: 'Outer Radius',
        min: 0.1,
        max: 3.0,
        step: 0.05
      }).on('change', () => {
        // Keep inner radius sane if user drags outer below it
        if (starParams.innerRadius >= starParams.outerRadius) {
          starParams.innerRadius = Math.max(0.05, starParams.outerRadius * 0.45);
          (this.pane as any).refresh();
        }
        this.objectParams.outerRadius = starParams.outerRadius;
        this.objectParams.innerRadius = starParams.innerRadius;
        this.objectParams.depth = starParams.depth;
        this.onObjectChange(this.objectParams);
      }),
      innerRadius: objectFolder.addBinding(starParams, 'innerRadius', {
        label: 'Inner Radius',
        min: 0.05,
        max: 2.5,
        step: 0.05
      }).on('change', () => {
        if (starParams.innerRadius >= starParams.outerRadius) {
          starParams.innerRadius = Math.max(0.05, starParams.outerRadius * 0.45);
          (this.pane as any).refresh();
        }
        this.objectParams.outerRadius = starParams.outerRadius;
        this.objectParams.innerRadius = starParams.innerRadius;
        this.objectParams.depth = starParams.depth;
        this.onObjectChange(this.objectParams);
      }),
      depth: objectFolder.addBinding(starParams, 'depth', {
        label: 'Depth',
        min: 0.05,
        max: 3.0,
        step: 0.05
      }).on('change', () => {
        this.objectParams.outerRadius = starParams.outerRadius;
        this.objectParams.innerRadius = starParams.innerRadius;
        this.objectParams.depth = starParams.depth;
        this.onObjectChange(this.objectParams);
      }),
    };
    
    this.updateObjectVisibility();
  }

  private setupTransformControls(): void {
    const transformFolder = (this.pane as any).addFolder({
      title: 'Transform',
      expanded: true
    });
    this.registerAccordionFolder(transformFolder);
    
    transformFolder.addBinding(this.objectParams, 'positionX', {
      min: -5,
      max: 5,
      step: 0.1
    }).on('change', () => {
      this.onObjectChange(this.objectParams);
    });
    
    transformFolder.addBinding(this.objectParams, 'positionY', {
      min: -5,
      max: 5,
      step: 0.1
    }).on('change', () => {
      this.onObjectChange(this.objectParams);
    });
    
    transformFolder.addBinding(this.objectParams, 'positionZ', {
      min: -5,
      max: 5,
      step: 0.1
    }).on('change', () => {
      this.onObjectChange(this.objectParams);
    });
    
    transformFolder.addBinding(this.objectParams, 'scale', {
      min: 0.1,
      max: 3.0,
      step: 0.1
    }).on('change', () => {
      this.onObjectChange(this.objectParams);
    });
    
    // 2D picker for object rotation
    this.rotationParams = {
      rotation: { x: -0.80, y: 1.15 }
    };
    
    transformFolder.addBinding(this.rotationParams, 'rotation', {
      x: { min: -Math.PI, max: Math.PI },
      y: { min: -Math.PI, max: Math.PI },
      picker: 'inline',
      expanded: false
    }).on('change', () => {
      this.objectParams.rotationX = this.rotationParams!.rotation.x;
      this.objectParams.rotationY = this.rotationParams!.rotation.y;
      this.onObjectChange(this.objectParams);
    });
  }
  
  private updateObjectVisibility(): void {
    if (!this.sphereBindings || !this.boxBindings || !this.torusBindings || !this.pyramidBindings || !this.starBindings) return;
    
    const type = this.objectParams.type;
    
    // Show/hide sphere controls
    this.sphereBindings.radius.hidden = type !== 'sphere';
    this.sphereBindings.segments.hidden = type !== 'sphere';
    this.sphereBindings.rings.hidden = type !== 'sphere';
    
    // Show/hide box controls
    this.boxBindings.width.hidden = type !== 'box';
    this.boxBindings.height.hidden = type !== 'box';
    this.boxBindings.depth.hidden = type !== 'box';
    
    // Show/hide torus controls
    this.torusBindings.majorRadius.hidden = type !== 'torus';
    this.torusBindings.minorRadius.hidden = type !== 'torus';
    this.torusBindings.majorSegments.hidden = type !== 'torus';
    this.torusBindings.minorSegments.hidden = type !== 'torus';
    
    // Show/hide pyramid controls
    this.pyramidBindings.width.hidden = type !== 'pyramid';
    this.pyramidBindings.height.hidden = type !== 'pyramid';
    this.pyramidBindings.depth.hidden = type !== 'pyramid';

    // Show/hide star prism controls
    this.starBindings.outerRadius.hidden = type !== 'starPrism';
    this.starBindings.innerRadius.hidden = type !== 'starPrism';
    this.starBindings.depth.hidden = type !== 'starPrism';
  }
  
  private setupCameraControls(): void {
    const cameraFolder = (this.pane as any).addFolder({
      title: 'Camera',
      expanded: true
    });
    this.registerAccordionFolder(cameraFolder);
    
    cameraFolder.addBinding(this.cameraParams, 'x', {
      min: -10,
      max: 10,
      step: 0.1
    }).on('change', () => {
      this.onCameraChange(this.cameraParams);
    });
    
    cameraFolder.addBinding(this.cameraParams, 'y', {
      min: -10,
      max: 10,
      step: 0.1
    }).on('change', () => {
      this.onCameraChange(this.cameraParams);
    });
    
    cameraFolder.addBinding(this.cameraParams, 'z', {
      min: -20,
      max: 20,
      step: 0.1
    }).on('change', () => {
      this.onCameraChange(this.cameraParams);
    });
    
    cameraFolder.addBinding(this.cameraParams, 'rotationX', {
      min: -Math.PI,
      max: Math.PI,
      step: 0.1
    }).on('change', () => {
      this.onCameraChange(this.cameraParams);
    });
    
    cameraFolder.addBinding(this.cameraParams, 'rotationY', {
      min: -Math.PI,
      max: Math.PI,
      step: 0.1
    }).on('change', () => {
      this.onCameraChange(this.cameraParams);
    });
  }
  
  getObjectParams(): ObjectParams {
    return { ...this.objectParams };
  }
  
  getCameraParams(): CameraParams {
    return { ...this.cameraParams };
  }
  
  getShaderParams(): ShaderParams {
    return { ...this.shaderParams };
  }

  getLightParams(): LightParams {
    return {
      direction: { ...this.lightParams.direction },
      ambient: this.lightParams.ambient,
      color: { ...this.lightParams.color },
    };
  }
  
  /**
   * Update object rotation programmatically (e.g., from mouse drag)
   */
  updateObjectRotation(rotationX: number, rotationY: number): void {
    this.objectParams.rotationX = rotationX;
    this.objectParams.rotationY = rotationY;
    
    // Update the rotation params object that the binding watches
    if (this.rotationParams) {
      this.rotationParams.rotation.x = rotationX;
      this.rotationParams.rotation.y = rotationY;
    }
    
    // Refresh the pane to update the 2D picker
    (this.pane as any).refresh();
  }
  
  /**
   * Setup shader controls
   */
  private setupShaderControls(): void {
    const shaderFolder = (this.pane as any).addFolder({
      title: 'Edit Shader',
      expanded: false
    });
    this.registerAccordionFolder(shaderFolder);
    
    // Fragment shader textarea using textarea plugin
    shaderFolder.addBinding(this.shaderParams, 'fragmentShader', {
      view: 'textarea',
      rows: 12,
      label: 'Shader Code',
      placeholder: `// WGSL Fragment Shader
// Available: input.normal (vec3<f32>), input.barycentric (vec3<f32>)
// Return: vec4<f32>(r, g, b, a)
let lightDir = normalize(vec3<f32>(0.5, 1.0, 0.5));
let ndotl = max(dot(input.normal, lightDir), 0.3);
return vec4<f32>(ndotl, ndotl, ndotl, 1.0);`
    }).on('change', (ev: any) => {
      this.shaderParams.fragmentShader = ev.value;
      // Update dropdown to 'Custom' if manually edited
      if (this.shaderParams.shader !== 'Custom' &&
          this.shaderParams.fragmentShader !== this.shaderPresets[this.shaderParams.shader]) {
        this.shaderParams.shader = 'Custom';
      }
      this.onShaderChange(this.shaderParams);
    });
  }
  
  dispose(): void {
    this.pane.dispose();
  }
}

