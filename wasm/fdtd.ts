// 2D TMz Maxwell's Equations (Yee Grid + Berenger Split-Field PML) FDTD Kernel
// Compiled to WebAssembly via AssemblyScript (`npm run build:wasm`)

let gNx: i32 = 0;
let gNy: i32 = 0;
let gSize: i32 = 0;

let hxArr: StaticArray<f32> = new StaticArray<f32>(0);
let hyArr: StaticArray<f32> = new StaticArray<f32>(0);
let ezxArr: StaticArray<f32> = new StaticArray<f32>(0);
let ezyArr: StaticArray<f32> = new StaticArray<f32>(0);
let ezArr: StaticArray<f32> = new StaticArray<f32>(0);
let powerArr: StaticArray<f32> = new StaticArray<f32>(0);

let caxArr: StaticArray<f32> = new StaticArray<f32>(0);
let cbxArr: StaticArray<f32> = new StaticArray<f32>(0);
let cayArr: StaticArray<f32> = new StaticArray<f32>(0);
let cbyArr: StaticArray<f32> = new StaticArray<f32>(0);

let daxArr: StaticArray<f32> = new StaticArray<f32>(0);
let dbxArr: StaticArray<f32> = new StaticArray<f32>(0);
let dayArr: StaticArray<f32> = new StaticArray<f32>(0);
let dbyArr: StaticArray<f32> = new StaticArray<f32>(0);

export function initGrid(nx: i32, ny: i32): i32 {
  gNx = nx;
  gNy = ny;
  gSize = nx * ny;

  hxArr = new StaticArray<f32>(gSize);
  hyArr = new StaticArray<f32>(gSize);
  ezxArr = new StaticArray<f32>(gSize);
  ezyArr = new StaticArray<f32>(gSize);
  ezArr = new StaticArray<f32>(gSize);
  powerArr = new StaticArray<f32>(gSize);

  caxArr = new StaticArray<f32>(gSize);
  cbxArr = new StaticArray<f32>(gSize);
  cayArr = new StaticArray<f32>(gSize);
  cbyArr = new StaticArray<f32>(gSize);

  daxArr = new StaticArray<f32>(gSize);
  dbxArr = new StaticArray<f32>(gSize);
  dayArr = new StaticArray<f32>(gSize);
  dbyArr = new StaticArray<f32>(gSize);

  return gSize;
}

export function clearFields(): void {
  const n = gSize;
  for (let i = 0; i < n; i++) {
    unchecked(hxArr[i] = 0.0);
    unchecked(hyArr[i] = 0.0);
    unchecked(ezxArr[i] = 0.0);
    unchecked(ezyArr[i] = 0.0);
    unchecked(ezArr[i] = 0.0);
    unchecked(powerArr[i] = 0.0);
  }
}

export function clearPower(): void {
  const n = gSize;
  for (let i = 0; i < n; i++) {
    unchecked(powerArr[i] = 0.0);
  }
}

export function getHxPtr(): usize { return changetype<usize>(hxArr); }
export function getHyPtr(): usize { return changetype<usize>(hyArr); }
export function getEzxPtr(): usize { return changetype<usize>(ezxArr); }
export function getEzyPtr(): usize { return changetype<usize>(ezyArr); }
export function getEzPtr(): usize { return changetype<usize>(ezArr); }
export function getPowerPtr(): usize { return changetype<usize>(powerArr); }

export function getCaxPtr(): usize { return changetype<usize>(caxArr); }
export function getCbxPtr(): usize { return changetype<usize>(cbxArr); }
export function getCayPtr(): usize { return changetype<usize>(cayArr); }
export function getCbyPtr(): usize { return changetype<usize>(cbyArr); }

export function getDaxPtr(): usize { return changetype<usize>(daxArr); }
export function getDbxPtr(): usize { return changetype<usize>(dbxArr); }
export function getDayPtr(): usize { return changetype<usize>(dayArr); }
export function getDbyPtr(): usize { return changetype<usize>(dbyArr); }

/**
 * Pass 1: Advance magnetic fields Hx, Hy by half a Yee step using Ez.
 */
export function stepH(): void {
  const nx = gNx;
  const ny = gNy;
  const hx = hxArr;
  const hy = hyArr;
  const ez = ezArr;
  const dax = daxArr;
  const dbx = dbxArr;
  const day = dayArr;
  const dby = dbyArr;

  const nyMinus1 = ny - 1;
  const nxMinus1 = nx - 1;

  for (let y = 0; y < nyMinus1; y++) {
    const row = y * nx;
    const nextRow = row + nx;
    for (let x = 0; x < nxMinus1; x++) {
      const idx = row + x;
      const ezCenter = unchecked(ez[idx]);
      const dEzDy = unchecked(ez[nextRow + x]) - ezCenter;
      const dEzDx = unchecked(ez[idx + 1]) - ezCenter;

      unchecked(hx[idx] = unchecked(day[idx]) * unchecked(hx[idx]) - unchecked(dby[idx]) * dEzDy);
      unchecked(hy[idx] = unchecked(dax[idx]) * unchecked(hy[idx]) + unchecked(dbx[idx]) * dEzDx);
    }
  }
}

/**
 * Pass 2: Advance split electric fields Ezx, Ezy, recombine Ez = Ezx + Ezy,
 * and update exponential time-averaged power <Ez^2>.
 */
export function stepE(powerBeta: f32): void {
  const nx = gNx;
  const ny = gNy;
  const hx = hxArr;
  const hy = hyArr;
  const ezx = ezxArr;
  const ezy = ezyArr;
  const ez = ezArr;
  const power = powerArr;
  const cax = caxArr;
  const cbx = cbxArr;
  const cay = cayArr;
  const cby = cbyArr;

  const oneMinusBeta: f32 = 1.0 - powerBeta;
  const nyMinus1 = ny - 1;
  const nxMinus1 = nx - 1;

  for (let y = 1; y < nyMinus1; y++) {
    const row = y * nx;
    const prevRow = row - nx;
    for (let x = 1; x < nxMinus1; x++) {
      const idx = row + x;
      const dHyDx = unchecked(hy[idx]) - unchecked(hy[idx - 1]);
      const dHxDy = unchecked(hx[idx]) - unchecked(hx[prevRow + x]);

      const nextEzx = unchecked(cax[idx]) * unchecked(ezx[idx]) + unchecked(cbx[idx]) * dHyDx;
      const nextEzy = unchecked(cay[idx]) * unchecked(ezy[idx]) - unchecked(cby[idx]) * dHxDy;
      const totalEz = nextEzx + nextEzy;

      unchecked(ezx[idx] = nextEzx);
      unchecked(ezy[idx] = nextEzy);
      unchecked(ez[idx] = totalEz);
      unchecked(power[idx] = oneMinusBeta * unchecked(power[idx]) + powerBeta * totalEz * totalEz);
    }
  }
}

/**
 * Inject soft additive source into Ezx & Ezy (split equally so PML stays symmetric)
 */
export function injectSoftSource(x: i32, y: i32, value: f32): void {
  if (x <= 0 || x >= gNx - 1 || y <= 0 || y >= gNy - 1) return;
  const idx = y * gNx + x;
  // Respect PEC conductors (cbx == 0 and cax == 0)
  if (unchecked(caxArr[idx]) == 0.0 && unchecked(cbxArr[idx]) == 0.0) return;
  const half: f32 = 0.5 * value;
  const nextEzx = unchecked(ezxArr[idx]) + half;
  const nextEzy = unchecked(ezyArr[idx]) + half;
  unchecked(ezxArr[idx] = nextEzx);
  unchecked(ezyArr[idx] = nextEzy);
  unchecked(ezArr[idx] = nextEzx + nextEzy);
}
