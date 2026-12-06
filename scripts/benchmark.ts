import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { samplePolarPattern } from '../src/sim/analysis';
import {
  buildCoefficients,
  buildSourceElements,
  computeCellsPerWavelength,
  computeOmegaDt,
} from '../src/sim/coefficients';
import { JsFdtdSolver } from '../src/sim/jsSolver';
import { createPresets } from '../src/sim/presets';
import { COURANT, type GridConfig } from '../src/sim/types';
import { WasmFdtdSolver } from '../src/sim/wasmSolver';

const WASM_PATH = resolve(process.cwd(), 'public/wasm/fdtd.wasm');
const WASM_BYTES = readFileSync(WASM_PATH);

interface BenchRow {
  grid: string;
  cells: number;
  jsMsPerStep: number;
  wasmMsPerStep: number;
  jsMcs: number;
  wasmMcs: number;
  speedup: number;
  maxDiff: number;
}

async function benchGrid(nx: number, ny: number, steps: number): Promise<BenchRow> {
  const grid: GridConfig = { nx, ny, pml: 16, dx: 0.006 };
  const presets = createPresets(grid);
  const materials = new Uint8Array(nx * ny);
  presets['wifi-apartment'].buildMaterials(grid, materials);
  const coeffs = buildCoefficients(grid, materials);

  const elements = buildSourceElements(presets['wifi-apartment'].source, grid);
  const omegaDt = computeOmegaDt(2.4, grid.dx);

  const jsSolver = new JsFdtdSolver(grid);
  const wasmSolver = await WasmFdtdSolver.create(grid, WASM_BYTES);
  jsSolver.loadCoefficients(coeffs);
  wasmSolver.loadCoefficients(coeffs);

  // Warmup
  for (let i = 0; i < 30; i++) {
    jsSolver.step(elements, omegaDt, 'cw', 0.03);
    wasmSolver.step(elements, omegaDt, 'cw', 0.03);
  }
  jsSolver.clearFields();
  wasmSolver.clearFields();

  const t0 = performance.now();
  for (let i = 0; i < steps; i++) {
    jsSolver.step(elements, omegaDt, 'cw', 0.03);
  }
  const jsTotalMs = performance.now() - t0;

  const t1 = performance.now();
  for (let i = 0; i < steps; i++) {
    wasmSolver.step(elements, omegaDt, 'cw', 0.03);
  }
  const wasmTotalMs = performance.now() - t1;

  const jsEz = jsSolver.getEzField();
  const wasmEz = wasmSolver.getEzField();
  let maxDiff = 0;
  for (let i = 0; i < jsEz.length; i++) {
    const d = Math.abs(jsEz[i] - wasmEz[i]);
    if (d > maxDiff) maxDiff = d;
  }

  const cells = nx * ny;
  const jsMsPerStep = jsTotalMs / steps;
  const wasmMsPerStep = wasmTotalMs / steps;
  const jsMcs = (cells * steps) / (jsTotalMs / 1000) / 1e6;
  const wasmMcs = (cells * steps) / (wasmTotalMs / 1000) / 1e6;

  return {
    grid: `${nx}x${ny}`,
    cells,
    jsMsPerStep,
    wasmMsPerStep,
    jsMcs,
    wasmMcs,
    speedup: jsTotalMs / wasmTotalMs,
    maxDiff,
  };
}

function measurePhysicsAccuracy(): {
  pmlSuppressionDb: number;
  vacuumSpeedErrorPct: number;
  dielectricIndexMeasured: number;
  beamPeakDeg: number;
  beamTargetDeg: number;
} {
  // 1. PML suppression
  const dx = 0.005;
  const omegaDt = computeOmegaDt(3.5, dx);
  const refGrid: GridConfig = { nx: 300, ny: 300, pml: 16, dx };
  const testGrid: GridConfig = { nx: 120, ny: 120, pml: 16, dx };
  const refS = new JsFdtdSolver(refGrid);
  const testS = new JsFdtdSolver(testGrid);
  refS.loadCoefficients(buildCoefficients(refGrid, new Uint8Array(refGrid.nx * refGrid.ny)));
  testS.loadCoefficients(buildCoefficients(testGrid, new Uint8Array(testGrid.nx * testGrid.ny)));

  let incE = 0;
  let errE = 0;
  for (let t = 0; t < 190; t++) {
    refS.step([{ x: 150, y: 150, phase: 0, amplitude: 2.0 }], omegaDt, 'pulse', 0.05);
    testS.step([{ x: 60, y: 60, phase: 0, amplitude: 2.0 }], omegaDt, 'pulse', 0.05);
    const er = refS.sampleEz(170, 150);
    const et = testS.sampleEz(80, 60);
    incE += er * er;
    errE += (et - er) * (et - er);
  }
  const pmlSuppressionDb = -10 * Math.log10(Math.max(errE, 1e-16) / incE);

  // 2. Vacuum speed error
  const vGrid: GridConfig = { nx: 200, ny: 140, pml: 16, dx: 0.005 };
  const vS = new JsFdtdSolver(vGrid);
  vS.loadCoefficients(buildCoefficients(vGrid, new Uint8Array(vGrid.nx * vGrid.ny)));
  const vOmega = computeOmegaDt(3.0, vGrid.dx);
  let t1 = 0, w1 = 0, t2 = 0, w2 = 0;
  for (let t = 0; t < 240; t++) {
    vS.step([{ x: 60, y: 70, phase: 0, amplitude: 2.0 }], vOmega, 'pulse', 0.05);
    const a = vS.sampleEz(85, 70);
    const b = vS.sampleEz(125, 70);
    t1 += t * a * a; w1 += a * a;
    t2 += t * b * b; w2 += b * b;
  }
  const speedMeasured = 40 / (t2 / w2 - t1 / w1);
  const vacuumSpeedErrorPct = (Math.abs(speedMeasured - COURANT) / COURANT) * 100;

  // 3. Dielectric refractive index (epsR = 4.0 -> n = 2.0)
  const dGrid: GridConfig = { nx: 260, ny: 120, pml: 16, dx: 0.0025 };
  const dMat = new Uint8Array(dGrid.nx * dGrid.ny);
  for (let y = 0; y < dGrid.ny; y++) {
    for (let x = 120; x < dGrid.nx; x++) dMat[y * dGrid.nx + x] = 4;
  }
  const dS = new JsFdtdSolver(dGrid);
  dS.loadCoefficients(buildCoefficients(dGrid, dMat));
  const dSources = [];
  for (let y = dGrid.pml; y < dGrid.ny - dGrid.pml; y++) {
    dSources.push({ x: 30, y, phase: 0, amplitude: 0.3 });
  }
  const dOmega = computeOmegaDt(7.5, dGrid.dx);
  for (let t = 0; t < 420; t++) dS.step(dSources, dOmega, 'cw', 0.04);
  const cy = Math.floor(dGrid.ny / 2);
  const ez = dS.getEzField();
  const crossings: number[] = [];
  for (let x = 136; x < 216; x++) {
    const v0 = ez[cy * dGrid.nx + x];
    const v1 = ez[cy * dGrid.nx + x + 1];
    if ((v0 <= 0 && v1 > 0) || (v0 >= 0 && v1 < 0)) {
      crossings.push(x + Math.abs(v0) / (Math.abs(v0) + Math.abs(v1) + 1e-12));
    }
  }
  let halfSum = 0;
  for (let i = 1; i < crossings.length; i++) halfSum += crossings[i] - crossings[i - 1];
  const dielectricIndexMeasured =
    computeCellsPerWavelength(7.5, dGrid.dx) / (2 * (halfSum / (crossings.length - 1)));

  // 4. 5G Phased Array steering accuracy
  const pGrid: GridConfig = { nx: 260, ny: 200, pml: 16, dx: 0.006 };
  const presets = createPresets(pGrid);
  const phased = presets['phased-array'];
  const pMat = new Uint8Array(pGrid.nx * pGrid.ny);
  phased.buildMaterials(pGrid, pMat);
  const pS = new JsFdtdSolver(pGrid);
  pS.loadCoefficients(buildCoefficients(pGrid, pMat));
  const beamTargetDeg = 25;
  const pElems = buildSourceElements({ ...phased.source, steerDeg: beamTargetDeg }, pGrid);
  const pOmega = computeOmegaDt(phased.source.freqGhz, pGrid.dx);
  for (let t = 0; t < 420; t++) pS.step(pElems, pOmega, 'cw', 0.025);
  const polar = samplePolarPattern(pS.getPowerField(), pGrid, phased.source.x, phased.source.y, 115);

  return {
    pmlSuppressionDb,
    vacuumSpeedErrorPct,
    dielectricIndexMeasured,
    beamPeakDeg: polar.peakAngleDeg,
    beamTargetDeg,
  };
}

async function main() {
  console.log('WaveBench 2D TMz FDTD Solver Benchmark & Physics Verification');
  console.log(`Node ${process.version} | WASM kernel: ${(WASM_BYTES.byteLength / 1024).toFixed(2)} KB\n`);

  const rows: BenchRow[] = [];
  rows.push(await benchGrid(160, 110, 400));
  rows.push(await benchGrid(320, 220, 300));
  rows.push(await benchGrid(480, 330, 150));

  console.log('| Grid | Cells | JS (ms/step) | WASM (ms/step) | JS (MC/s) | WASM (MC/s) | Speedup | Max |ΔEz| |');
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of rows) {
    console.log(
      `| ${r.grid} | ${r.cells.toLocaleString('en-US')} | ${r.jsMsPerStep.toFixed(3)} | ${r.wasmMsPerStep.toFixed(3)} | ${r.jsMcs.toFixed(1)} | ${r.wasmMcs.toFixed(1)} | ${r.speedup.toFixed(2)}x | ${r.maxDiff.toExponential(2)} |`,
    );
  }

  const phys = measurePhysicsAccuracy();
  console.log('\nPhysical Validation (exact 2D TMz Maxwell PDE checks):');
  console.log(`- Berenger 16-cell PML reflection suppression: ${phys.pmlSuppressionDb.toFixed(1)} dB`);
  console.log(`- Vacuum group velocity error vs c0:           ${phys.vacuumSpeedErrorPct.toFixed(2)}%`);
  console.log(`- Glass slab (epsR=4.0) measured index n:      ${phys.dielectricIndexMeasured.toFixed(3)} (exact: 2.000)`);
  console.log(`- 8-el 5G ULA beam peak (target +${phys.beamTargetDeg} deg):     +${phys.beamPeakDeg.toFixed(1)} deg`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
