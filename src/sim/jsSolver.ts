import { evaluateSourceWaveform } from './coefficients';
import type {
  CoefficientBuffers,
  FdtdSolver,
  GridConfig,
  SourceElement,
  WaveformKind,
} from './types';

export class JsFdtdSolver implements FdtdSolver {
  readonly backend = 'js' as const;
  readonly grid: GridConfig;
  private _stepCount = 0;

  private readonly hx: Float32Array;
  private readonly hy: Float32Array;
  private readonly ezx: Float32Array;
  private readonly ezy: Float32Array;
  private readonly ez: Float32Array;
  private readonly power: Float32Array;

  private cax: Float32Array;
  private cbx: Float32Array;
  private cay: Float32Array;
  private cby: Float32Array;
  private dax: Float32Array;
  private dbx: Float32Array;
  private day: Float32Array;
  private dby: Float32Array;

  constructor(grid: GridConfig) {
    this.grid = grid;
    const size = grid.nx * grid.ny;
    this.hx = new Float32Array(size);
    this.hy = new Float32Array(size);
    this.ezx = new Float32Array(size);
    this.ezy = new Float32Array(size);
    this.ez = new Float32Array(size);
    this.power = new Float32Array(size);

    this.cax = new Float32Array(size);
    this.cbx = new Float32Array(size);
    this.cay = new Float32Array(size);
    this.cby = new Float32Array(size);
    this.dax = new Float32Array(size);
    this.dbx = new Float32Array(size);
    this.day = new Float32Array(size);
    this.dby = new Float32Array(size);
  }

  get stepCount(): number {
    return this._stepCount;
  }

  loadCoefficients(coeffs: CoefficientBuffers): void {
    this.cax.set(coeffs.cax);
    this.cbx.set(coeffs.cbx);
    this.cay.set(coeffs.cay);
    this.cby.set(coeffs.cby);
    this.dax.set(coeffs.dax);
    this.dbx.set(coeffs.dbx);
    this.day.set(coeffs.day);
    this.dby.set(coeffs.dby);
  }

  clearFields(): void {
    this.hx.fill(0);
    this.hy.fill(0);
    this.ezx.fill(0);
    this.ezy.fill(0);
    this.ez.fill(0);
    this.power.fill(0);
    this._stepCount = 0;
  }

  clearPower(): void {
    this.power.fill(0);
  }

  step(
    sources: ReadonlyArray<SourceElement>,
    omegaDt: number,
    waveform: WaveformKind,
    powerBeta: number,
  ): void {
    const { nx, ny } = this.grid;
    const { hx, hy, ezx, ezy, ez, power, cax, cbx, cay, cby, dax, dbx, day, dby } = this;

    // Pass 1: Update Hx, Hy (Yee staggered magnetic field)
    const nyMinus1 = ny - 1;
    const nxMinus1 = nx - 1;
    for (let y = 0; y < nyMinus1; y++) {
      const row = y * nx;
      const nextRow = row + nx;
      for (let x = 0; x < nxMinus1; x++) {
        const idx = row + x;
        const ezCenter = ez[idx];
        const dEzDy = ez[nextRow + x] - ezCenter;
        const dEzDx = ez[idx + 1] - ezCenter;
        hx[idx] = day[idx] * hx[idx] - dby[idx] * dEzDy;
        hy[idx] = dax[idx] * hy[idx] + dbx[idx] * dEzDx;
      }
    }

    // Pass 2: Update split Ezx, Ezy and accumulate time-averaged power <Ez^2>
    const oneMinusBeta = 1.0 - powerBeta;
    for (let y = 1; y < nyMinus1; y++) {
      const row = y * nx;
      const prevRow = row - nx;
      for (let x = 1; x < nxMinus1; x++) {
        const idx = row + x;
        const dHyDx = hy[idx] - hy[idx - 1];
        const dHxDy = hx[idx] - hx[prevRow + x];
        const nextEzx = cax[idx] * ezx[idx] + cbx[idx] * dHyDx;
        const nextEzy = cay[idx] * ezy[idx] - cby[idx] * dHxDy;
        const totalEz = nextEzx + nextEzy;
        ezx[idx] = nextEzx;
        ezy[idx] = nextEzy;
        ez[idx] = totalEz;
        power[idx] = oneMinusBeta * power[idx] + powerBeta * totalEz * totalEz;
      }
    }

    // Pass 3: Inject soft sources
    const t = this._stepCount;
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      if (s.x <= 0 || s.x >= nxMinus1 || s.y <= 0 || s.y >= nyMinus1) continue;
      const idx = s.y * nx + s.x;
      if (cax[idx] === 0 && cbx[idx] === 0) continue;
      const val = s.amplitude * evaluateSourceWaveform(t, omegaDt, s.phase, waveform);
      const half = 0.5 * val;
      ezx[idx] += half;
      ezy[idx] += half;
      ez[idx] = ezx[idx] + ezy[idx];
    }

    this._stepCount++;
  }

  getEzField(): Float32Array {
    return this.ez;
  }

  getPowerField(): Float32Array {
    return this.power;
  }

  sampleEz(x: number, y: number): number {
    const cx = Math.max(0, Math.min(this.grid.nx - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(this.grid.ny - 1, Math.round(y)));
    return this.ez[cy * this.grid.nx + cx];
  }

  samplePower(x: number, y: number): number {
    const cx = Math.max(0, Math.min(this.grid.nx - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(this.grid.ny - 1, Math.round(y)));
    return this.power[cy * this.grid.nx + cx];
  }
}
