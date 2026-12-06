import { evaluateSourceWaveform } from './coefficients';
import type {
  CoefficientBuffers,
  FdtdSolver,
  GridConfig,
  RenderMode,
  SourceElement,
  WaveformKind,
} from './types';

const MAX_GPU_SOURCES = 48;

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

// Pass 1: Yee magnetic field update (Hx, Hy)
const STEP_H_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uField;
uniform sampler2D uDCoeff;
uniform ivec2 uSize;
out vec4 outField;

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 f = texelFetch(uField, c, 0);
  if (c.x >= uSize.x - 1 || c.y >= uSize.y - 1) {
    outField = f;
    return;
  }
  vec4 d = texelFetch(uDCoeff, c, 0); // dax, dbx, day, dby
  float ezC = f.b + f.a;
  vec4 fRight = texelFetch(uField, c + ivec2(1, 0), 0);
  vec4 fUp = texelFetch(uField, c + ivec2(0, 1), 0);
  float ezRight = fRight.b + fRight.a;
  float ezUp = fUp.b + fUp.a;

  float hxNew = d.z * f.r - d.w * (ezUp - ezC);
  float hyNew = d.x * f.g + d.y * (ezRight - ezC);
  outField = vec4(hxNew, hyNew, f.b, f.a);
}
`;

// Pass 2: Yee split electric field update (Ezx, Ezy) + soft source injection + power EMA
const STEP_E_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uField;
uniform sampler2D uCCoeff;
uniform sampler2D uAux;
uniform ivec2 uSize;
uniform float uPowerBeta;
uniform int uSourceCount;
uniform ivec2 uSourcePos[${MAX_GPU_SOURCES}];
uniform float uSourceVal[${MAX_GPU_SOURCES}];

layout(location = 0) out vec4 outField;
layout(location = 1) out vec4 outAux;

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 f = texelFetch(uField, c, 0);
  vec4 prevAux = texelFetch(uAux, c, 0);

  if (c.x <= 0 || c.y <= 0 || c.x >= uSize.x - 1 || c.y >= uSize.y - 1) {
    outField = f;
    outAux = prevAux;
    return;
  }

  vec4 cc = texelFetch(uCCoeff, c, 0); // cax, cbx, cay, cby
  vec4 fLeft = texelFetch(uField, c + ivec2(-1, 0), 0);
  vec4 fDown = texelFetch(uField, c + ivec2(0, -1), 0);

  float dHyDx = f.g - fLeft.g;
  float dHxDy = f.r - fDown.r;

  float ezx = cc.x * f.b + cc.y * dHyDx;
  float ezy = cc.z * f.a - cc.w * dHxDy;

  // Inject additive soft sources unless cell is PEC (cax == 0 && cbx == 0)
  if (cc.x != 0.0 || cc.y != 0.0) {
    for (int i = 0; i < ${MAX_GPU_SOURCES}; i++) {
      if (i >= uSourceCount) break;
      if (c == uSourcePos[i]) {
        float halfVal = 0.5 * uSourceVal[i];
        ezx += halfVal;
        ezy += halfVal;
      }
    }
  }

  float ez = ezx + ezy;
  float power = (1.0 - uPowerBeta) * prevAux.r + uPowerBeta * ez * ez;

  outField = vec4(f.r, f.g, ezx, ezy);
  outAux = vec4(power, ez, 0.0, 1.0);
}
`;

// Scientific display shader (supports E-field diverging, RF dBm power contours, and Schlieren optical plate)
const DISPLAY_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uAux;
uniform sampler2D uMat;
uniform ivec2 uGridSize;
uniform int uPml;
uniform int uRenderMode; // 0 = efield, 1 = power (dBm), 2 = schlieren (light plate)
uniform float uExposure;

in vec2 vUv;
out vec4 fragColor;

vec3 rampDiverging(float v) {
  // Perceptually balanced diverging scientific map:
  // Negative = Precision Cobalt/Cyan, Zero = Deep Chamber Slate, Positive = Signal Amber/Vermilion
  float t = tanh(v * 2.4);
  vec3 zeroCol = vec3(0.055, 0.078, 0.106);
  vec3 negMid  = vec3(0.060, 0.360, 0.680);
  vec3 negHigh = vec3(0.420, 0.840, 0.980);
  vec3 posMid  = vec3(0.760, 0.270, 0.090);
  vec3 posHigh = vec3(0.990, 0.820, 0.420);

  if (t >= 0.0) {
    return t < 0.55
      ? mix(zeroCol, posMid, t / 0.55)
      : mix(posMid, posHigh, (t - 0.55) / 0.45);
  } else {
    float a = -t;
    return a < 0.55
      ? mix(zeroCol, negMid, a / 0.55)
      : mix(negMid, negHigh, (a - 0.55) / 0.45);
  }
}

vec3 rampDbm(float power) {
  // Calibrated 42 dB dynamic range: -42 dB .. 0 dB (obsidian -> deep slate-teal -> ochre -> gold -> ivory)
  float db = 10.0 * log(max(power, 1e-8)) / log(10.0);
  // Reference 0 dB around power = 0.08 * exposure
  float norm = clamp((db + 42.0) / 40.0, 0.0, 1.0);

  vec3 c0 = vec3(0.050, 0.070, 0.095);
  vec3 c1 = vec3(0.065, 0.220, 0.310);
  vec3 c2 = vec3(0.140, 0.470, 0.470);
  vec3 c3 = vec3(0.840, 0.520, 0.140);
  vec3 c4 = vec3(0.990, 0.930, 0.720);

  vec3 col;
  if (norm < 0.25) col = mix(c0, c1, norm / 0.25);
  else if (norm < 0.52) col = mix(c1, c2, (norm - 0.25) / 0.27);
  else if (norm < 0.80) col = mix(c2, c3, (norm - 0.52) / 0.28);
  else col = mix(c3, c4, (norm - 0.80) / 0.20);

  // Subtle 6 dB iso-contour lines for quantitative RF readability
  if (norm > 0.08 && norm < 0.98) {
    float contourPhase = fract((db + 42.0) / 6.0);
    float line = 1.0 - smoothstep(0.0, 0.045, min(contourPhase, 1.0 - contourPhase));
    col = mix(col, vec3(0.98, 0.98, 0.96), line * 0.14);
  }
  return col;
}

vec3 rampSchlieren(float v) {
  // Light architectural technical plate: crisp warm-cool paper + carbon ink wavefronts
  float t = tanh(v * 2.6);
  vec3 paper = vec3(0.935, 0.950, 0.965);
  vec3 negCol = vec3(0.020, 0.310, 0.720);
  vec3 posCol = vec3(0.750, 0.240, 0.060);
  if (t >= 0.0) {
    return mix(paper, posCol, pow(t, 0.82) * 0.88);
  } else {
    return mix(paper, negCol, pow(-t, 0.82) * 0.88);
  }
}

void main() {
  // Flip Y so grid y=0 is at the top of the viewport (matches pointer/screen coordinates)
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  vec2 interiorSize = vec2(uGridSize - 2 * uPml);
  vec2 gridPos = vec2(float(uPml)) + uv * interiorSize;
  vec2 texUv = gridPos / vec2(uGridSize);

  // Bilinear sample for crisp wave visualization
  vec4 aux = texture(uAux, texUv);
  float power = aux.r * uExposure * uExposure;
  float ez = aux.g * uExposure;

  vec3 col;
  if (uRenderMode == 1) {
    col = rampDbm(power);
  } else if (uRenderMode == 2) {
    col = rampSchlieren(ez);
  } else {
    col = rampDiverging(ez);
  }

  // Subtle physical calibration grid lines inside chamber (every 32 cells)
  vec2 cellCoord = gridPos - vec2(float(uPml));
  vec2 gridMod = abs(fract(cellCoord / 32.0 - 0.5) - 0.5) * 32.0;
  float gLine = 1.0 - smoothstep(0.0, 0.75, min(gridMod.x, gridMod.y));
  vec3 gridTint = uRenderMode == 2 ? vec3(0.68, 0.74, 0.80) : vec3(0.24, 0.31, 0.38);
  col = mix(col, gridTint, gLine * 0.16);

  // Material overlay with crisp 1-cell boundary detection
  ivec2 ic = clamp(ivec2(floor(gridPos)), ivec2(0), uGridSize - ivec2(1));
  int mat = int(round(texelFetch(uMat, ic, 0).r * 255.0));

  if (mat > 0) {
    int mL = int(round(texelFetch(uMat, max(ic - ivec2(1, 0), ivec2(0)), 0).r * 255.0));
    int mR = int(round(texelFetch(uMat, min(ic + ivec2(1, 0), uGridSize - ivec2(1)), 0).r * 255.0));
    int mU = int(round(texelFetch(uMat, max(ic - ivec2(0, 1), ivec2(0)), 0).r * 255.0));
    int mD = int(round(texelFetch(uMat, min(ic + ivec2(0, 1), uGridSize - ivec2(1)), 0).r * 255.0));
    bool isEdge = (mL != mat || mR != mat || mU != mat || mD != mat);

    if (mat == 1) {
      // Copper PEC: solid warm metallic tone + crisp bevel border + diagonal micro-hatch
      float hatch = mod(float(ic.x + ic.y), 6.0) < 1.2 ? 0.08 : 0.0;
      vec3 baseCopper = vec3(0.74, 0.39, 0.12) + vec3(hatch);
      col = isEdge ? vec3(0.95, 0.68, 0.36) : baseCopper;
    } else if (mat == 2) {
      // Reinforced concrete wall: architectural slate-concrete
      float grain = fract(sin(dot(vec2(ic), vec2(12.9898, 78.233))) * 43758.5453) * 0.06;
      vec3 baseConc = uRenderMode == 2
        ? vec3(0.32, 0.37, 0.43) + vec3(grain)
        : vec3(0.36, 0.42, 0.49) + vec3(grain);
      col = mix(col, baseConc, 0.84);
      if (isEdge) col = uRenderMode == 2 ? vec3(0.14, 0.18, 0.22) : vec3(0.72, 0.78, 0.84);
    } else if (mat == 3) {
      // Drywall partition
      vec3 baseDry = uRenderMode == 2 ? vec3(0.55, 0.60, 0.66) : vec3(0.54, 0.60, 0.66);
      col = mix(col, baseDry, 0.65);
      if (isEdge) col = vec3(0.78, 0.83, 0.88);
    } else if (mat == 4) {
      // Dielectric glass (epsR = 4.0): translucent refractive tint so compressed waves show clearly!
      vec3 glassTint = uRenderMode == 2 ? vec3(0.05, 0.48, 0.78) : vec3(0.28, 0.78, 0.96);
      col = mix(col, glassTint, 0.22);
      if (isEdge) col = mix(col, uRenderMode == 2 ? vec3(0.02, 0.34, 0.64) : vec3(0.55, 0.92, 1.0), 0.85);
    } else if (mat == 5) {
      // Carbon RF foam absorber
      float checker = mod(float(ic.x ^ ic.y), 4.0) < 1.5 ? 0.05 : 0.0;
      vec3 baseAbs = vec3(0.16, 0.20, 0.25) + vec3(checker);
      col = mix(col, baseAbs, 0.82);
      if (isEdge) col = vec3(0.44, 0.50, 0.58);
    }
  }

  fragColor = vec4(col, 1.0);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Unable to allocate WebGL2 shader');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Unable to allocate WebGL2 program');
  gl.attachShader(prog, vert);
  gl.attachShader(prog, frag);
  gl.linkProgram(prog);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'Unknown link error';
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  return prog;
}

function createFloatTexture(
  gl: WebGL2RenderingContext,
  nx: number,
  ny: number,
  linearFilter = false,
): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('Unable to allocate WebGL2 texture');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linearFilter ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linearFilter ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, nx, ny, 0, gl.RGBA, gl.FLOAT, null);
  return tex;
}

function createMaterialTexture(gl: WebGL2RenderingContext, nx: number, ny: number): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('Unable to allocate material texture');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, nx, ny, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(nx * ny));
  return tex;
}

export class WebGL2FdtdEngine implements FdtdSolver {
  readonly backend = 'webgl2' as const;
  readonly grid: GridConfig;
  readonly gl: WebGL2RenderingContext;
  readonly supportsFloatRender: boolean;

  private _stepCount = 0;
  private auxCur = 0;

  private readonly vao: WebGLVertexArrayObject;
  private readonly stepHProg: WebGLProgram;
  private readonly stepEProg: WebGLProgram;
  private readonly displayProg: WebGLProgram;

  private readonly fieldTex: [WebGLTexture, WebGLTexture];
  private readonly auxTex: [WebGLTexture, WebGLTexture];
  private readonly cCoeffTex: WebGLTexture;
  private readonly dCoeffTex: WebGLTexture;
  private readonly matTex: WebGLTexture;
  private readonly cpuUploadTex: WebGLTexture;

  private readonly fboField: [WebGLFramebuffer, WebGLFramebuffer];
  private readonly fboE: [WebGLFramebuffer, WebGLFramebuffer];
  private readonly fboAuxRead: [WebGLFramebuffer, WebGLFramebuffer];

  private readonly cPack: Float32Array;
  private readonly dPack: Float32Array;
  private readonly cpuPack: Float32Array;
  private readonly ezSnapshot: Float32Array;
  private readonly powerSnapshot: Float32Array;
  private readonly rgbaReadBuf: Float32Array;
  private readonly pixelBuf = new Float32Array(4);
  private readonly srcPosBuf = new Int32Array(MAX_GPU_SOURCES * 2);
  private readonly srcValBuf = new Float32Array(MAX_GPU_SOURCES);

  private readonly uH: {
    uField: WebGLUniformLocation | null;
    uDCoeff: WebGLUniformLocation | null;
    uSize: WebGLUniformLocation | null;
  };
  private readonly uE: {
    uField: WebGLUniformLocation | null;
    uCCoeff: WebGLUniformLocation | null;
    uAux: WebGLUniformLocation | null;
    uSize: WebGLUniformLocation | null;
    uPowerBeta: WebGLUniformLocation | null;
    uSourceCount: WebGLUniformLocation | null;
    uSourcePos: WebGLUniformLocation | null;
    uSourceVal: WebGLUniformLocation | null;
  };
  private readonly uDisp: {
    uAux: WebGLUniformLocation | null;
    uMat: WebGLUniformLocation | null;
    uGridSize: WebGLUniformLocation | null;
    uPml: WebGLUniformLocation | null;
    uRenderMode: WebGLUniformLocation | null;
    uExposure: WebGLUniformLocation | null;
  };

  constructor(canvas: HTMLCanvasElement, grid: GridConfig) {
    this.grid = grid;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 context unavailable');
    }
    this.gl = gl;

    const floatExt = gl.getExtension('EXT_color_buffer_float');
    const linearExt = gl.getExtension('OES_texture_float_linear');
    this.supportsFloatRender = Boolean(floatExt);
    if (!this.supportsFloatRender) {
      throw new Error('EXT_color_buffer_float unavailable');
    }

    const vao = gl.createVertexArray();
    if (!vao) throw new Error('Unable to create VAO');
    this.vao = vao;

    this.stepHProg = createProgram(gl, FULLSCREEN_VERT, STEP_H_FRAG);
    this.stepEProg = createProgram(gl, FULLSCREEN_VERT, STEP_E_FRAG);
    this.displayProg = createProgram(gl, FULLSCREEN_VERT, DISPLAY_FRAG);

    const { nx, ny } = grid;
    const useLinear = Boolean(linearExt);
    this.fieldTex = [createFloatTexture(gl, nx, ny, false), createFloatTexture(gl, nx, ny, false)];
    this.auxTex = [createFloatTexture(gl, nx, ny, useLinear), createFloatTexture(gl, nx, ny, useLinear)];
    this.cCoeffTex = createFloatTexture(gl, nx, ny, false);
    this.dCoeffTex = createFloatTexture(gl, nx, ny, false);
    this.matTex = createMaterialTexture(gl, nx, ny);
    this.cpuUploadTex = createFloatTexture(gl, nx, ny, useLinear);

    this.fboField = [this.makeSingleFbo(this.fieldTex[0]), this.makeSingleFbo(this.fieldTex[1])];
    // fboE[k] writes settled field back to fieldTex[0] and updated power/Ez to auxTex[k]
    this.fboE = [
      this.makeMrtFbo(this.fieldTex[0], this.auxTex[0]),
      this.makeMrtFbo(this.fieldTex[0], this.auxTex[1]),
    ];
    this.fboAuxRead = [this.makeSingleFbo(this.auxTex[0]), this.makeSingleFbo(this.auxTex[1])];

    const size = nx * ny;
    this.cPack = new Float32Array(size * 4);
    this.dPack = new Float32Array(size * 4);
    this.cpuPack = new Float32Array(size * 4);
    this.ezSnapshot = new Float32Array(size);
    this.powerSnapshot = new Float32Array(size);
    this.rgbaReadBuf = new Float32Array(size * 4);

    this.uH = {
      uField: gl.getUniformLocation(this.stepHProg, 'uField'),
      uDCoeff: gl.getUniformLocation(this.stepHProg, 'uDCoeff'),
      uSize: gl.getUniformLocation(this.stepHProg, 'uSize'),
    };
    this.uE = {
      uField: gl.getUniformLocation(this.stepEProg, 'uField'),
      uCCoeff: gl.getUniformLocation(this.stepEProg, 'uCCoeff'),
      uAux: gl.getUniformLocation(this.stepEProg, 'uAux'),
      uSize: gl.getUniformLocation(this.stepEProg, 'uSize'),
      uPowerBeta: gl.getUniformLocation(this.stepEProg, 'uPowerBeta'),
      uSourceCount: gl.getUniformLocation(this.stepEProg, 'uSourceCount'),
      uSourcePos: gl.getUniformLocation(this.stepEProg, 'uSourcePos'),
      uSourceVal: gl.getUniformLocation(this.stepEProg, 'uSourceVal'),
    };
    this.uDisp = {
      uAux: gl.getUniformLocation(this.displayProg, 'uAux'),
      uMat: gl.getUniformLocation(this.displayProg, 'uMat'),
      uGridSize: gl.getUniformLocation(this.displayProg, 'uGridSize'),
      uPml: gl.getUniformLocation(this.displayProg, 'uPml'),
      uRenderMode: gl.getUniformLocation(this.displayProg, 'uRenderMode'),
      uExposure: gl.getUniformLocation(this.displayProg, 'uExposure'),
    };

    this.clearFields();
  }

  private makeSingleFbo(tex: WebGLTexture): WebGLFramebuffer {
    const gl = this.gl;
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error('Failed to create FBO');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Incomplete single FBO: 0x${status.toString(16)}`);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return fbo;
  }

  private makeMrtFbo(field: WebGLTexture, aux: WebGLTexture): WebGLFramebuffer {
    const gl = this.gl;
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error('Failed to create MRT FBO');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, field, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, aux, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Incomplete MRT FBO: 0x${status.toString(16)}`);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return fbo;
  }

  get stepCount(): number {
    return this._stepCount;
  }

  uploadMaterials(materials: Uint8Array): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.matTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.grid.nx, this.grid.ny, gl.RED, gl.UNSIGNED_BYTE, materials);
  }

  loadCoefficients(coeffs: CoefficientBuffers): void {
    const gl = this.gl;
    const { nx, ny } = this.grid;
    const size = nx * ny;
    const { cPack, dPack } = this;
    for (let i = 0; i < size; i++) {
      const o = i * 4;
      cPack[o] = coeffs.cax[i];
      cPack[o + 1] = coeffs.cbx[i];
      cPack[o + 2] = coeffs.cay[i];
      cPack[o + 3] = coeffs.cby[i];

      dPack[o] = coeffs.dax[i];
      dPack[o + 1] = coeffs.dbx[i];
      dPack[o + 2] = coeffs.day[i];
      dPack[o + 3] = coeffs.dby[i];
    }

    gl.bindTexture(gl.TEXTURE_2D, this.cCoeffTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, nx, ny, gl.RGBA, gl.FLOAT, cPack);

    gl.bindTexture(gl.TEXTURE_2D, this.dCoeffTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, nx, ny, gl.RGBA, gl.FLOAT, dPack);
  }

  clearFields(): void {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    for (let i = 0; i < 2; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboField[i]);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboAuxRead[i]);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.auxCur = 0;
    this._stepCount = 0;
    this.ezSnapshot.fill(0);
    this.powerSnapshot.fill(0);
  }

  clearPower(): void {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    for (let i = 0; i < 2; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboAuxRead[i]);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.powerSnapshot.fill(0);
  }

  step(
    sources: ReadonlyArray<SourceElement>,
    omegaDt: number,
    waveform: WaveformKind,
    powerBeta: number,
  ): void {
    const gl = this.gl;
    const { nx, ny } = this.grid;
    const auxSrc = this.auxCur;
    const auxDst = 1 - auxSrc;

    gl.viewport(0, 0, nx, ny);
    gl.bindVertexArray(this.vao);

    // Pass 1: H update (reads fieldTex[0] -> writes fieldTex[1])
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboField[1]);
    gl.useProgram(this.stepHProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fieldTex[0]);
    gl.uniform1i(this.uH.uField, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.dCoeffTex);
    gl.uniform1i(this.uH.uDCoeff, 1);
    gl.uniform2i(this.uH.uSize, nx, ny);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Prepare source uniforms
    const count = Math.min(sources.length, MAX_GPU_SOURCES);
    const t = this._stepCount;
    for (let i = 0; i < count; i++) {
      const s = sources[i];
      this.srcPosBuf[i * 2] = s.x;
      this.srcPosBuf[i * 2 + 1] = s.y;
      this.srcValBuf[i] = s.amplitude * evaluateSourceWaveform(t, omegaDt, s.phase, waveform);
    }

    // Pass 2: E update + sources + power EMA
    // Reads fieldTex[1] and auxTex[auxSrc] -> writes fieldTex[0] and auxTex[auxDst] (zero aliasing)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboE[auxDst]);
    gl.useProgram(this.stepEProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fieldTex[1]);
    gl.uniform1i(this.uE.uField, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.cCoeffTex);
    gl.uniform1i(this.uE.uCCoeff, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.auxTex[auxSrc]);
    gl.uniform1i(this.uE.uAux, 2);
    gl.uniform2i(this.uE.uSize, nx, ny);
    gl.uniform1f(this.uE.uPowerBeta, powerBeta);
    gl.uniform1i(this.uE.uSourceCount, count);
    if (count > 0) {
      gl.uniform2iv(this.uE.uSourcePos, this.srcPosBuf);
      gl.uniform1fv(this.uE.uSourceVal, this.srcValBuf);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this.auxCur = auxDst;
    this._stepCount++;
  }

  /**
   * Synchronize GPU aux texture (power, Ez) to CPU arrays for Polar / Cross-Section plots.
   */
  syncSnapshotToCpu(): void {
    const gl = this.gl;
    const { nx, ny } = this.grid;
    const size = nx * ny;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboAuxRead[this.auxCur]);
    gl.readPixels(0, 0, nx, ny, gl.RGBA, gl.FLOAT, this.rgbaReadBuf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const buf = this.rgbaReadBuf;
    for (let i = 0; i < size; i++) {
      this.powerSnapshot[i] = buf[i * 4];
      this.ezSnapshot[i] = buf[i * 4 + 1];
    }
  }

  sampleGpuPoint(x: number, y: number): { ez: number; power: number } {
    const gl = this.gl;
    const cx = Math.max(0, Math.min(this.grid.nx - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(this.grid.ny - 1, Math.round(y)));
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboAuxRead[this.auxCur]);
    gl.readPixels(cx, cy, 1, 1, gl.RGBA, gl.FLOAT, this.pixelBuf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return {
      power: this.pixelBuf[0],
      ez: this.pixelBuf[1],
    };
  }

  getEzField(): Float32Array {
    this.syncSnapshotToCpu();
    return this.ezSnapshot;
  }

  getPowerField(): Float32Array {
    this.syncSnapshotToCpu();
    return this.powerSnapshot;
  }

  sampleEz(x: number, y: number): number {
    return this.sampleGpuPoint(x, y).ez;
  }

  samplePower(x: number, y: number): number {
    return this.sampleGpuPoint(x, y).power;
  }

  /**
   * Render either the live GPU field OR uploaded CPU (WASM/JS) field to the display canvas.
   */
  render(
    mode: RenderMode,
    exposure: number,
    externalFields?: { ez: Float32Array; power: Float32Array },
  ): void {
    const gl = this.gl;
    const { nx, ny, pml } = this.grid;

    let auxToBind = this.auxTex[this.auxCur];
    if (externalFields) {
      const { ez, power } = externalFields;
      const size = nx * ny;
      const pack = this.cpuPack;
      for (let i = 0; i < size; i++) {
        const o = i * 4;
        pack[o] = power[i];
        pack[o + 1] = ez[i];
        pack[o + 2] = 0;
        pack[o + 3] = 1;
      }
      gl.bindTexture(gl.TEXTURE_2D, this.cpuUploadTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, nx, ny, gl.RGBA, gl.FLOAT, pack);
      auxToBind = this.cpuUploadTex;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.bindVertexArray(this.vao);
    gl.useProgram(this.displayProg);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, auxToBind);
    gl.uniform1i(this.uDisp.uAux, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.matTex);
    gl.uniform1i(this.uDisp.uMat, 1);

    gl.uniform2i(this.uDisp.uGridSize, nx, ny);
    gl.uniform1i(this.uDisp.uPml, pml);
    gl.uniform1i(this.uDisp.uRenderMode, mode === 'power' ? 1 : mode === 'schlieren' ? 2 : 0);
    gl.uniform1f(this.uDisp.uExposure, exposure);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.stepHProg);
    gl.deleteProgram(this.stepEProg);
    gl.deleteProgram(this.displayProg);
    gl.deleteVertexArray(this.vao);
    for (let i = 0; i < 2; i++) {
      gl.deleteTexture(this.fieldTex[i]);
      gl.deleteTexture(this.auxTex[i]);
      gl.deleteFramebuffer(this.fboField[i]);
      gl.deleteFramebuffer(this.fboE[i]);
      gl.deleteFramebuffer(this.fboAuxRead[i]);
    }
    gl.deleteTexture(this.cCoeffTex);
    gl.deleteTexture(this.dCoeffTex);
    gl.deleteTexture(this.matTex);
    gl.deleteTexture(this.cpuUploadTex);
  }
}
