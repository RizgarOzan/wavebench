import { MATERIALS } from './materials';
import {
  C0,
  COURANT,
  EPS0,
  type CoefficientBuffers,
  type GridConfig,
  type MaterialId,
  type SourceConfig,
  type SourceElement,
} from './types';

export function computeDt(dx: number): number {
  return (COURANT * dx) / C0;
}

export function computeOmegaDt(freqGhz: number, dx: number): number {
  const freqHz = freqGhz * 1e9;
  const dt = computeDt(dx);
  return 2 * Math.PI * freqHz * dt;
}

export function computeCellsPerWavelength(freqGhz: number, dx: number): number {
  const lambda = C0 / (freqGhz * 1e9);
  return lambda / dx;
}

/**
 * Evaluate Berenger cubic polynomial PML damping parameter a(d) = sigma_pml(d) * dt / (2 * eps0).
 * Using target reflection R0 = 1e-7 and grading order m = 3:
 *   a_max = S * (m + 1) * (-ln R0) / (4 * L_pml)
 */
function pmlDampingParam(coord: number, size: number, pml: number): number {
  if (pml <= 0) return 0;
  const order = 3;
  const negLnR0 = 16.11809565; // -ln(1e-7)
  const aMax = (COURANT * (order + 1) * negLnR0) / (4 * pml);

  if (coord < pml) {
    const depth = (pml - coord) / pml;
    return aMax * depth * depth * depth;
  }
  const rightStart = size - 1 - pml;
  if (coord > rightStart) {
    const depth = (coord - rightStart) / pml;
    return aMax * depth * depth * depth;
  }
  return 0;
}

/**
 * Precompute Yee staggered-grid FDTD update coefficients for all cells,
 * combining inhomogeneous lossy dielectrics, PEC conductors, and matched Berenger PML.
 */
export function buildCoefficients(
  grid: GridConfig,
  materials: Uint8Array,
  out?: CoefficientBuffers,
): CoefficientBuffers {
  const { nx, ny, pml, dx } = grid;
  const size = nx * ny;
  const dt = computeDt(dx);

  const buffers: CoefficientBuffers = out ?? {
    cax: new Float32Array(size),
    cbx: new Float32Array(size),
    cay: new Float32Array(size),
    cby: new Float32Array(size),
    dax: new Float32Array(size),
    dbx: new Float32Array(size),
    day: new Float32Array(size),
    dby: new Float32Array(size),
  };

  const { cax, cbx, cay, cby, dax, dbx, day, dby } = buffers;

  for (let y = 0; y < ny; y++) {
    const aEyPml = pmlDampingParam(y, ny, pml);
    // Hx sits staggered at y + 0.5
    const aHyPml = pmlDampingParam(y + 0.5, ny, pml);
    const dayVal = (1 - aHyPml) / (1 + aHyPml);
    const dbyVal = COURANT / (1 + aHyPml);

    const row = y * nx;
    for (let x = 0; x < nx; x++) {
      const idx = row + x;
      const aExPml = pmlDampingParam(x, nx, pml);
      // Hy sits staggered at x + 0.5
      const aHxPml = pmlDampingParam(x + 0.5, nx, pml);

      dax[idx] = (1 - aHxPml) / (1 + aHxPml);
      dbx[idx] = COURANT / (1 + aHxPml);
      day[idx] = dayVal;
      dby[idx] = dbyVal;

      const matId = (materials[idx] ?? 0) as MaterialId;
      const mat = MATERIALS[matId] ?? MATERIALS[0];

      if (mat.isPec) {
        cax[idx] = 0;
        cbx[idx] = 0;
        cay[idx] = 0;
        cby[idx] = 0;
      } else {
        const aMat = (mat.sigma * dt) / (2 * EPS0 * mat.epsR);
        // Combine material loss and Berenger PML directional loss
        const ax = aMat + aExPml;
        const ay = aMat + aEyPml;
        cax[idx] = (1 - ax) / (1 + ax);
        cbx[idx] = COURANT / (mat.epsR * (1 + ax));
        cay[idx] = (1 - ay) / (1 + ay);
        cby[idx] = COURANT / (mat.epsR * (1 + ay));
      }
    }
  }

  return buffers;
}

/**
 * Expand a high-level SourceConfig (point, 5G ULA phased array, or plane-wave line)
 * into individual grid excitation elements with exact progressive phase shifts.
 */
export function buildSourceElements(
  source: SourceConfig,
  grid: GridConfig,
): SourceElement[] {
  const { pml, nx, ny, dx } = grid;
  const minX = pml + 2;
  const maxX = nx - pml - 3;
  const minY = pml + 2;
  const maxY = ny - pml - 3;

  const clampX = (v: number) => Math.max(minX, Math.min(maxX, Math.round(v)));
  const clampY = (v: number) => Math.max(minY, Math.min(maxY, Math.round(v)));

  if (source.kind === 'point') {
    return [
      {
        x: clampX(source.x),
        y: clampY(source.y),
        phase: 0,
        amplitude: source.amplitude,
      },
    ];
  }

  const count = Math.max(1, Math.round(source.elementCount));
  const elements: SourceElement[] = [];

  // For vertical ULA in screen coordinates (y increases downward):
  // Steering upward by +theta (standard polar angle above +x axis) means lower elements
  // (larger y, offset > 0) are farther from the target and must lead in phase:
  //   phi(offset) = +k * offset * sin(theta).
  const lambdaCells = computeCellsPerWavelength(source.freqGhz, dx);
  const kCell = (2 * Math.PI) / lambdaCells;
  const steerRad = (source.steerDeg * Math.PI) / 180;
  const phaseStep =
    source.kind === 'phased-array'
      ? kCell * source.spacingCells * Math.sin(steerRad)
      : 0;

  // Normalize amplitude across elements so total radiated energy stays legible
  const perElemAmp = source.amplitude / Math.sqrt(count);
  const centerOffset = (count - 1) / 2;

  for (let i = 0; i < count; i++) {
    const offset = (i - centerOffset) * source.spacingCells;
    // Hann-like gentle aperture taper for line source reduces edge diffraction artifacts
    const taper =
      source.kind === 'line' && count > 4
        ? 0.35 + 0.65 * Math.sin((Math.PI * (i + 0.5)) / count)
        : 1.0;

    const ex = source.orientation === 'horizontal' ? source.x + offset : source.x;
    const ey = source.orientation === 'vertical' ? source.y + offset : source.y;
    elements.push({
      x: clampX(ex),
      y: clampY(ey),
      phase: (i - centerOffset) * phaseStep,
      amplitude: perElemAmp * taper,
    });
  }

  return elements;
}

/**
 * Evaluate the excitation signal at integer time step `step`.
 */
export function evaluateSourceWaveform(
  step: number,
  omegaDt: number,
  phase: number,
  waveform: 'cw' | 'pulse',
): number {
  if (waveform === 'pulse') {
    // Modulated Gaussian RF pulse centered at t0 = 28 steps
    const t0 = 28;
    const spread = 9.0;
    const u = (step - t0) / spread;
    if (Math.abs(u) > 5.0) return 0;
    const env = Math.exp(-0.5 * u * u);
    return env * Math.sin(omegaDt * (step - t0) + phase);
  }
  // Smooth turn-on ramp over first 18 steps to suppress DC transient
  const ramp = step < 18 ? 0.5 * (1 - Math.cos((Math.PI * step) / 18)) : 1.0;
  return ramp * Math.sin(omegaDt * step + phase);
}
