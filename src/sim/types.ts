export const C0 = 299_792_458; // Speed of light in vacuum (m/s)
export const EPS0 = 8.854187817e-12; // Vacuum permittivity (F/m)
export const COURANT = 0.7; // S = c0 * dt / dx <= 1/sqrt(2) ~= 0.7071

export type MaterialId = 0 | 1 | 2 | 3 | 4 | 5;

export interface MaterialSpec {
  id: MaterialId;
  name: string;
  shortLabel: string;
  epsR: number;
  sigma: number; // Electrical conductivity (S/m)
  isPec: boolean;
  swatchHex: string;
  description: string;
}

export type SolverBackend = 'webgl2' | 'wasm' | 'js';
export type RenderMode = 'efield' | 'power' | 'schlieren';
export type SourceKind = 'point' | 'phased-array' | 'line';
export type WaveformKind = 'cw' | 'pulse';
export type PresetId =
  | 'phased-array'
  | 'wifi-apartment'
  | 'dielectric-lens'
  | 'double-slit'
  | 'waveguide';

export interface GridConfig {
  nx: number; // Total grid width including PML on both sides
  ny: number; // Total grid height including PML on both sides
  pml: number; // Berenger PML cell thickness on each edge
  dx: number; // Spatial cell size in meters
}

export interface SourceElement {
  x: number; // Grid index x
  y: number; // Grid index y
  phase: number; // Phase offset (radians)
  amplitude: number; // Relative amplitude
}

export interface SourceConfig {
  kind: SourceKind;
  waveform: WaveformKind;
  x: number; // Anchor x in grid cells
  y: number; // Anchor y in grid cells
  freqGhz: number; // Carrier frequency in GHz
  elementCount: number; // For phased-array or line
  spacingCells: number; // Spacing between elements in cells
  steerDeg: number; // Electronic steering angle in degrees (-60..+60)
  orientation: 'vertical' | 'horizontal';
  amplitude: number;
}

export interface ProbeState {
  x: number; // Grid x
  y: number; // Grid y
}

export interface PresetDefinition {
  id: PresetId;
  name: string;
  shortName: string;
  summary: string;
  dx: number; // meters per cell
  defaultRenderMode: RenderMode;
  freqRangeGhz: [number, number];
  source: SourceConfig;
  probe: ProbeState;
  analyzerMode: 'polar' | 'slice';
  buildMaterials: (grid: GridConfig, materials: Uint8Array) => void;
  annotations?: Array<{
    label: string;
    xNorm: number; // 0..1 within interior chamber
    yNorm: number; // 0..1 within interior chamber
  }>;
}

export interface CoefficientBuffers {
  cax: Float32Array;
  cbx: Float32Array;
  cay: Float32Array;
  cby: Float32Array;
  dax: Float32Array;
  dbx: Float32Array;
  day: Float32Array;
  dby: Float32Array;
}

export interface FdtdSolver {
  readonly backend: SolverBackend;
  readonly grid: GridConfig;
  readonly stepCount: number;
  loadCoefficients(coeffs: CoefficientBuffers): void;
  clearFields(): void;
  clearPower(): void;
  step(sources: ReadonlyArray<SourceElement>, omegaDt: number, waveform: WaveformKind, powerBeta: number): void;
  getEzField(): Float32Array;
  getPowerField(): Float32Array;
  sampleEz(x: number, y: number): number;
  samplePower(x: number, y: number): number;
}
