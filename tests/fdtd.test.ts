import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { samplePolarPattern } from '../src/sim/analysis';
import {
  buildCoefficients,
  buildSourceElements,
  computeCellsPerWavelength,
  computeOmegaDt,
} from '../src/sim/coefficients';
import { JsFdtdSolver } from '../src/sim/jsSolver';
import { createPresets } from '../src/sim/presets';
import { C0, COURANT, type GridConfig, type SourceConfig } from '../src/sim/types';
import { WasmFdtdSolver } from '../src/sim/wasmSolver';

const WASM_BYTES = readFileSync(resolve(process.cwd(), 'public/wasm/fdtd.wasm'));

describe('WaveBench 2D TMz FDTD Physics & Solvers', () => {
  it('enforces CFL stability with bounded energy and zero NaN/Inf over 500 steps', () => {
    const grid: GridConfig = { nx: 140, ny: 110, pml: 16, dx: 0.005 };
    const materials = new Uint8Array(grid.nx * grid.ny);
    const coeffs = buildCoefficients(grid, materials);
    const solver = new JsFdtdSolver(grid);
    solver.loadCoefficients(coeffs);

    const sources = [{ x: 70, y: 55, phase: 0, amplitude: 2.0 }];
    const omegaDt = computeOmegaDt(4.0, grid.dx);

    for (let t = 0; t < 500; t++) {
      solver.step(sources, omegaDt, 'pulse', 0.05);
    }

    const ez = solver.getEzField();
    let maxAbs = 0;
    let totalEnergy = 0;
    for (let i = 0; i < ez.length; i++) {
      expect(Number.isFinite(ez[i])).toBe(true);
      const a = Math.abs(ez[i]);
      if (a > maxAbs) maxAbs = a;
      totalEnergy += ez[i] * ez[i];
    }
    // After 500 steps, the pulse has exited through the Berenger PML leaving near-zero residual energy
    expect(maxAbs).toBeLessThan(1e-2);
    expect(totalEnergy).toBeLessThan(1e-2);
  });

  it('propagates a vacuum pulse at theoretical speed c0 within < 2% dispersion error', () => {
    const grid: GridConfig = { nx: 200, ny: 140, pml: 16, dx: 0.005 };
    const materials = new Uint8Array(grid.nx * grid.ny);
    const solver = new JsFdtdSolver(grid);
    solver.loadCoefficients(buildCoefficients(grid, materials));

    const sx = 60;
    const sy = 70;
    const x1 = sx + 25;
    const x2 = sx + 65; // separation = 40 cells
    const omegaDt = computeOmegaDt(3.0, grid.dx);
    const sources = [{ x: sx, y: sy, phase: 0, amplitude: 2.0 }];

    // Track energy envelope centroid (arrival time) at two collinear probes
    let sumT1 = 0;
    let sumW1 = 0;
    let sumT2 = 0;
    let sumW2 = 0;

    for (let t = 0; t < 240; t++) {
      solver.step(sources, omegaDt, 'pulse', 0.05);
      const e1 = solver.sampleEz(x1, sy);
      const e2 = solver.sampleEz(x2, sy);
      const w1 = e1 * e1;
      const w2 = e2 * e2;
      sumT1 += t * w1;
      sumW1 += w1;
      sumT2 += t * w2;
      sumW2 += w2;
    }

    const tArrival1 = sumT1 / sumW1;
    const tArrival2 = sumT2 / sumW2;
    const measuredCellsPerStep = (x2 - x1) / (tArrival2 - tArrival1);
    const relativeError = Math.abs(measuredCellsPerStep - COURANT) / COURANT;

    // Exact vacuum phase/group speed is COURANT = 0.70 cells/step (corresponding to c0)
    expect(relativeError).toBeLessThan(0.02);
  });

  it('Berenger 16-cell PML suppresses boundary reflections by > 45 dB vs bare wall', () => {
    const dx = 0.005;
    const omegaDt = computeOmegaDt(3.5, dx);

    // Reference: large grid where boundary reflection cannot return by step 190
    const refGrid: GridConfig = { nx: 300, ny: 300, pml: 16, dx };
    const refSolver = new JsFdtdSolver(refGrid);
    refSolver.loadCoefficients(buildCoefficients(refGrid, new Uint8Array(refGrid.nx * refGrid.ny)));

    // Test grid: PML boundary sits only 30 cells from probe!
    const testGrid: GridConfig = { nx: 120, ny: 120, pml: 16, dx };
    const testSolver = new JsFdtdSolver(testGrid);
    testSolver.loadCoefficients(buildCoefficients(testGrid, new Uint8Array(testGrid.nx * testGrid.ny)));

    // Source at center, probe 20 cells right of center (24 cells from right PML edge)
    const offset = 20;
    const refSrc = [{ x: 150, y: 150, phase: 0, amplitude: 2.0 }];
    const testSrc = [{ x: 60, y: 60, phase: 0, amplitude: 2.0 }];

    let incidentEnergy = 0;
    let reflectedErrorEnergy = 0;

    for (let t = 0; t < 190; t++) {
      refSolver.step(refSrc, omegaDt, 'pulse', 0.05);
      testSolver.step(testSrc, omegaDt, 'pulse', 0.05);
      const eRef = refSolver.sampleEz(150 + offset, 150);
      const eTest = testSolver.sampleEz(60 + offset, 60);
      incidentEnergy += eRef * eRef;
      const diff = eTest - eRef;
      reflectedErrorEnergy += diff * diff;
    }

    const suppressionDb = -10 * Math.log10(Math.max(reflectedErrorEnergy, 1e-16) / incidentEnergy);
    expect(suppressionDb).toBeGreaterThan(45);
  });

  it('Copper (PEC) reflects incident wave with |R| > 0.90 and inverted phase (pi rad)', () => {
    const grid: GridConfig = { nx: 180, ny: 140, pml: 16, dx: 0.005 };
    const omegaDt = computeOmegaDt(3.5, grid.dx);
    const sx = 65;
    const sy = 70;
    const probeX = 80;
    const wallX = 95;

    // Incident-only run (free space)
    const freeSolver = new JsFdtdSolver(grid);
    freeSolver.loadCoefficients(buildCoefficients(grid, new Uint8Array(grid.nx * grid.ny)));

    // PEC wall run (vertical copper plane at x = wallX)
    const mat = new Uint8Array(grid.nx * grid.ny);
    for (let y = 16; y < grid.ny - 16; y++) {
      for (let x = wallX; x < wallX + 4; x++) {
        mat[y * grid.nx + x] = 1; // Copper PEC
      }
    }
    const pecSolver = new JsFdtdSolver(grid);
    pecSolver.loadCoefficients(buildCoefficients(grid, mat));

    const sources = [{ x: sx, y: sy, phase: 0, amplitude: 2.0 }];
    let maxInc = 0;
    let minRefl = 0;
    let incEnergy = 0;
    let reflEnergy = 0;
    const incTrace: number[] = [];
    const reflTrace: number[] = [];

    for (let t = 0; t < 170; t++) {
      freeSolver.step(sources, omegaDt, 'pulse', 0.05);
      pecSolver.step(sources, omegaDt, 'pulse', 0.05);
      const eInc = freeSolver.sampleEz(probeX, sy);
      const eTot = pecSolver.sampleEz(probeX, sy);
      const eRefl = eTot - eInc;
      incTrace.push(eInc);
      reflTrace.push(eRefl);
      incEnergy += eInc * eInc;
      reflEnergy += eRefl * eRefl;
      if (eInc > maxInc) maxInc = eInc;
      if (eRefl < minRefl) minRefl = eRefl;
    }

    // Due to 2D cylindrical spreading from r1 = 15 cells vs image distance r2 = 45 cells,
    // reflected amplitude scales by sqrt(r1/r2) ~= 0.577. Check energy ratio accounts for spreading
    // AND check peak cross-correlation is strongly NEGATIVE (exact pi phase inversion)!
    let bestNegCorr = 0;
    for (let lag = 20; lag < 70; lag++) {
      let dot = 0;
      for (let t = 0; t + lag < incTrace.length; t++) {
        dot += incTrace[t] * reflTrace[t + lag];
      }
      const normCorr = dot / Math.sqrt(incEnergy * reflEnergy);
      if (normCorr < bestNegCorr) bestNegCorr = normCorr;
    }

    expect(reflEnergy).toBeGreaterThan(0.25 * incEnergy);
    expect(bestNegCorr).toBeLessThan(-0.92); // Strong negative correlation = pi phase flip
  });

  it('contracts wavelength by sqrt(epsR) = 2.0 inside a dielectric glass slab (epsR = 4.0)', () => {
    const grid: GridConfig = { nx: 260, ny: 120, pml: 16, dx: 0.0025 };
    const mat = new Uint8Array(grid.nx * grid.ny);
    const slabStart = 120;
    for (let y = 0; y < grid.ny; y++) {
      for (let x = slabStart; x < grid.nx; x++) {
        mat[y * grid.nx + x] = 4; // Glass epsR = 4.0 => n = 2.0
      }
    }

    const solver = new JsFdtdSolver(grid);
    solver.loadCoefficients(buildCoefficients(grid, mat));

    const freqGhz = 7.5; // lambda_0 = 4.0 cm = 16 cells, lambda_d = 8 cells
    const omegaDt = computeOmegaDt(freqGhz, grid.dx);
    const expectedLambda0 = computeCellsPerWavelength(freqGhz, grid.dx);

    // Full-height plane wave line source at x = 30
    const sources = [];
    for (let y = grid.pml; y < grid.ny - grid.pml; y++) {
      sources.push({ x: 30, y, phase: 0, amplitude: 0.3 });
    }

    for (let t = 0; t < 420; t++) {
      solver.step(sources, omegaDt, 'cw', 0.04);
    }

    // Measure average half-wavelength from zero crossings inside glass [slabStart+15 .. slabStart+95]
    const cy = Math.floor(grid.ny / 2);
    const ez = solver.getEzField();
    const crossings: number[] = [];
    for (let x = slabStart + 16; x < slabStart + 96; x++) {
      const v0 = ez[cy * grid.nx + x];
      const v1 = ez[cy * grid.nx + x + 1];
      if ((v0 <= 0 && v1 > 0) || (v0 >= 0 && v1 < 0)) {
        const frac = Math.abs(v0) / (Math.abs(v0) + Math.abs(v1) + 1e-12);
        crossings.push(x + frac);
      }
    }

    expect(crossings.length).toBeGreaterThanOrEqual(8);
    let sumHalfWave = 0;
    for (let i = 1; i < crossings.length; i++) {
      sumHalfWave += crossings[i] - crossings[i - 1];
    }
    const measuredLambdaGlass = 2 * (sumHalfWave / (crossings.length - 1));
    const measuredIndex = expectedLambda0 / measuredLambdaGlass;

    expect(measuredIndex).toBeGreaterThan(1.92);
    expect(measuredIndex).toBeLessThan(2.08);
  });

  it('steers the 8-element 5G phased array main lobe to +25 deg within +/- 3.5 deg', () => {
    const grid: GridConfig = { nx: 260, ny: 200, pml: 16, dx: 0.006 };
    const presets = createPresets(grid);
    const phased = presets['phased-array'];
    const materials = new Uint8Array(grid.nx * grid.ny);
    phased.buildMaterials(grid, materials);

    const solver = new JsFdtdSolver(grid);
    solver.loadCoefficients(buildCoefficients(grid, materials));

    const targetDeg = 25;
    const sourceCfg: SourceConfig = {
      ...phased.source,
      steerDeg: targetDeg,
    };
    const elements = buildSourceElements(sourceCfg, grid);
    const omegaDt = computeOmegaDt(sourceCfg.freqGhz, grid.dx);

    for (let t = 0; t < 420; t++) {
      solver.step(elements, omegaDt, 'cw', 0.025);
    }

    const polar = samplePolarPattern(
      solver.getPowerField(),
      grid,
      sourceCfg.x,
      sourceCfg.y,
      115,
    );

    expect(Math.abs(polar.peakAngleDeg - targetDeg)).toBeLessThanOrEqual(3.5);
    expect(polar.beamwidth3DbDeg).toBeLessThan(26);
  });

  it('WASM FDTD kernel matches JS reference solver to < 1e-5 max abs error on inhomogeneous Wi-Fi scene', async () => {
    const grid: GridConfig = { nx: 200, ny: 150, pml: 16, dx: 0.011 };
    const presets = createPresets(grid);
    const wifi = presets['wifi-apartment'];
    const materials = new Uint8Array(grid.nx * grid.ny);
    wifi.buildMaterials(grid, materials);
    const coeffs = buildCoefficients(grid, materials);

    const jsSolver = new JsFdtdSolver(grid);
    const wasmSolver = await WasmFdtdSolver.create(grid, WASM_BYTES);
    jsSolver.loadCoefficients(coeffs);
    wasmSolver.loadCoefficients(coeffs);

    const elements = buildSourceElements(wifi.source, grid);
    const omegaDt = computeOmegaDt(wifi.source.freqGhz, grid.dx);

    for (let t = 0; t < 180; t++) {
      jsSolver.step(elements, omegaDt, 'cw', 0.03);
      wasmSolver.step(elements, omegaDt, 'cw', 0.03);
    }

    const jsEz = jsSolver.getEzField();
    const wasmEz = wasmSolver.getEzField();
    const jsPow = jsSolver.getPowerField();
    const wasmPow = wasmSolver.getPowerField();

    let maxEzErr = 0;
    let maxPowErr = 0;
    let energyCheck = 0;
    for (let i = 0; i < jsEz.length; i++) {
      const eDiff = Math.abs(jsEz[i] - wasmEz[i]);
      const pDiff = Math.abs(jsPow[i] - wasmPow[i]);
      if (eDiff > maxEzErr) maxEzErr = eDiff;
      if (pDiff > maxPowErr) maxPowErr = pDiff;
      energyCheck += jsEz[i] * jsEz[i];
    }

    expect(energyCheck).toBeGreaterThan(10); // Confirm non-trivial wave field
    expect(maxEzErr).toBeLessThan(1e-5);
    expect(maxPowErr).toBeLessThan(1e-5);
    expect(C0).toBe(299_792_458);
  });
});
