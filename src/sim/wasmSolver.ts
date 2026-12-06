import { evaluateSourceWaveform } from './coefficients';
import type {
  CoefficientBuffers,
  FdtdSolver,
  GridConfig,
  SourceElement,
  WaveformKind,
} from './types';

interface WasmFdtdExports {
  memory: WebAssembly.Memory;
  initGrid(nx: number, ny: number): number;
  clearFields(): void;
  clearPower(): void;
  getHxPtr(): number;
  getHyPtr(): number;
  getEzxPtr(): number;
  getEzyPtr(): number;
  getEzPtr(): number;
  getPowerPtr(): number;
  getCaxPtr(): number;
  getCbxPtr(): number;
  getCayPtr(): number;
  getCbyPtr(): number;
  getDaxPtr(): number;
  getDbxPtr(): number;
  getDayPtr(): number;
  getDbyPtr(): number;
  stepH(): void;
  stepE(powerBeta: number): void;
  injectSoftSource(x: number, y: number, value: number): void;
}

export class WasmFdtdSolver implements FdtdSolver {
  readonly backend = 'wasm' as const;
  readonly grid: GridConfig;
  private readonly exports: WasmFdtdExports;
  private _stepCount = 0;

  private ezView!: Float32Array;
  private powerView!: Float32Array;

  private constructor(grid: GridConfig, exports: WasmFdtdExports) {
    this.grid = grid;
    this.exports = exports;
    this.exports.initGrid(grid.nx, grid.ny);
    this.refreshViews();
  }

  static async create(
    grid: GridConfig,
    wasmBytesOrUrl: ArrayBuffer | Uint8Array | string = './wasm/fdtd.wasm',
  ): Promise<WasmFdtdSolver> {
    let bytes: ArrayBuffer;
    if (typeof wasmBytesOrUrl === 'string') {
      const resp = await fetch(wasmBytesOrUrl);
      if (!resp.ok) {
        throw new Error(`Failed to fetch WASM kernel (${resp.status}): ${wasmBytesOrUrl}`);
      }
      bytes = await resp.arrayBuffer();
    } else if (wasmBytesOrUrl instanceof Uint8Array) {
      bytes = wasmBytesOrUrl.buffer.slice(
        wasmBytesOrUrl.byteOffset,
        wasmBytesOrUrl.byteOffset + wasmBytesOrUrl.byteLength,
      ) as ArrayBuffer;
    } else {
      bytes = wasmBytesOrUrl;
    }

    const instantiated = await WebAssembly.instantiate(bytes, {
      env: {
        abort(_msg: number, _file: number, line: number, col: number) {
          throw new Error(`WASM FDTD abort at ${line}:${col}`);
        },
      },
    });

    const rawExports = instantiated.instance.exports as unknown as WasmFdtdExports;
    return new WasmFdtdSolver(grid, rawExports);
  }

  private refreshViews(): void {
    const size = this.grid.nx * this.grid.ny;
    const buf = this.exports.memory.buffer;
    this.ezView = new Float32Array(buf, this.exports.getEzPtr(), size);
    this.powerView = new Float32Array(buf, this.exports.getPowerPtr(), size);
  }

  get stepCount(): number {
    return this._stepCount;
  }

  loadCoefficients(coeffs: CoefficientBuffers): void {
    const size = this.grid.nx * this.grid.ny;
    const buf = this.exports.memory.buffer;
    new Float32Array(buf, this.exports.getCaxPtr(), size).set(coeffs.cax);
    new Float32Array(buf, this.exports.getCbxPtr(), size).set(coeffs.cbx);
    new Float32Array(buf, this.exports.getCayPtr(), size).set(coeffs.cay);
    new Float32Array(buf, this.exports.getCbyPtr(), size).set(coeffs.cby);
    new Float32Array(buf, this.exports.getDaxPtr(), size).set(coeffs.dax);
    new Float32Array(buf, this.exports.getDbxPtr(), size).set(coeffs.dbx);
    new Float32Array(buf, this.exports.getDayPtr(), size).set(coeffs.day);
    new Float32Array(buf, this.exports.getDbyPtr(), size).set(coeffs.dby);
    this.refreshViews();
  }

  clearFields(): void {
    this.exports.clearFields();
    this._stepCount = 0;
  }

  clearPower(): void {
    this.exports.clearPower();
  }

  step(
    sources: ReadonlyArray<SourceElement>,
    omegaDt: number,
    waveform: WaveformKind,
    powerBeta: number,
  ): void {
    this.exports.stepH();
    this.exports.stepE(powerBeta);

    const t = this._stepCount;
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      const val = s.amplitude * evaluateSourceWaveform(t, omegaDt, s.phase, waveform);
      this.exports.injectSoftSource(s.x, s.y, val);
    }

    this._stepCount++;
  }

  getEzField(): Float32Array {
    if (this.ezView.buffer !== this.exports.memory.buffer) {
      this.refreshViews();
    }
    return this.ezView;
  }

  getPowerField(): Float32Array {
    if (this.powerView.buffer !== this.exports.memory.buffer) {
      this.refreshViews();
    }
    return this.powerView;
  }

  sampleEz(x: number, y: number): number {
    const field = this.getEzField();
    const cx = Math.max(0, Math.min(this.grid.nx - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(this.grid.ny - 1, Math.round(y)));
    return field[cy * this.grid.nx + cx];
  }

  samplePower(x: number, y: number): number {
    const field = this.getPowerField();
    const cx = Math.max(0, Math.min(this.grid.nx - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(this.grid.ny - 1, Math.round(y)));
    return field[cy * this.grid.nx + cx];
  }
}
