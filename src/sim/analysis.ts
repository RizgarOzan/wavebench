import type { GridConfig } from './types';

export interface PolarSample {
  angleDeg: number;
  power: number;
  db: number; // Normalized to 0 dB peak
}

export interface PolarSummary {
  samples: PolarSample[];
  peakAngleDeg: number;
  peakPower: number;
  beamwidth3DbDeg: number;
}

export function powerToRelativeDb(power: number, refPower = 0.08): number {
  const safe = Math.max(power, 1e-10);
  return 10 * Math.log10(safe / refPower);
}

/**
 * Sample far-field time-averaged power along a semicircular arc centered at (originX, originY),
 * sweeping angleDeg in [-75, +75] where +angle points upward (-y in screen coordinates).
 */
export function samplePolarPattern(
  powerField: Float32Array,
  grid: GridConfig,
  originX: number,
  originY: number,
  radiusCells: number,
): PolarSummary {
  const { nx, ny, pml } = grid;
  const minX = pml + 2;
  const maxX = nx - pml - 3;
  const minY = pml + 2;
  const maxY = ny - pml - 3;

  const raw: Array<{ angleDeg: number; power: number }> = [];
  let peakPower = 1e-12;
  let peakAngleDeg = 0;

  for (let deg = -75; deg <= 75; deg += 2) {
    const rad = (deg * Math.PI) / 180;
    // Average across a small radial band [r-2, r+2] to suppress standing-wave ripple
    let accum = 0;
    let count = 0;
    for (let dr = -2; dr <= 2; dr++) {
      const r = radiusCells + dr;
      const sx = Math.round(originX + r * Math.cos(rad));
      const sy = Math.round(originY - r * Math.sin(rad));
      if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
        accum += powerField[sy * nx + sx];
        count++;
      }
    }
    const p = count > 0 ? accum / count : 0;
    raw.push({ angleDeg: deg, power: p });
    if (p > peakPower) {
      peakPower = p;
      peakAngleDeg = deg;
    }
  }

  const samples: PolarSample[] = raw.map((s) => ({
    angleDeg: s.angleDeg,
    power: s.power,
    db: Math.max(-30, 10 * Math.log10(Math.max(s.power, 1e-12) / peakPower)),
  }));

  // Estimate half-power (-3 dB) main-lobe beamwidth around peak
  const peakIdx = samples.findIndex((s) => s.angleDeg === peakAngleDeg);
  let leftDeg = peakAngleDeg;
  let rightDeg = peakAngleDeg;
  for (let i = peakIdx; i >= 0; i--) {
    if (samples[i].db <= -3) {
      leftDeg = samples[i].angleDeg;
      break;
    }
    leftDeg = samples[i].angleDeg;
  }
  for (let i = peakIdx; i < samples.length; i++) {
    if (samples[i].db <= -3) {
      rightDeg = samples[i].angleDeg;
      break;
    }
    rightDeg = samples[i].angleDeg;
  }

  return {
    samples,
    peakAngleDeg,
    peakPower,
    beamwidth3DbDeg: Math.max(2, Math.abs(rightDeg - leftDeg)),
  };
}

export interface SliceSummary {
  values: number[]; // Normalized 0..1 intensity along vertical interior column
  peakYNorm: number;
  peakDb: number;
}

/**
 * Sample vertical cross-section of time-averaged power at grid column `xCol`.
 */
export function sampleVerticalSlice(
  powerField: Float32Array,
  grid: GridConfig,
  xCol: number,
): SliceSummary {
  const { nx, ny, pml } = grid;
  const cx = Math.max(pml + 1, Math.min(nx - pml - 2, Math.round(xCol)));
  const interiorH = ny - 2 * pml;
  const raw = new Float32Array(interiorH);

  let peak = 1e-12;
  let peakIdx = Math.floor(interiorH / 2);

  for (let i = 0; i < interiorH; i++) {
    const y = pml + i;
    // 3-cell horizontal average for smooth profile
    const p =
      (powerField[y * nx + cx - 1] + powerField[y * nx + cx] + powerField[y * nx + cx + 1]) / 3;
    raw[i] = p;
    if (p > peak) {
      peak = p;
      peakIdx = i;
    }
  }

  const values: number[] = new Array(interiorH);
  for (let i = 0; i < interiorH; i++) {
    values[i] = raw[i] / peak;
  }

  return {
    values,
    peakYNorm: peakIdx / Math.max(1, interiorH - 1),
    peakDb: powerToRelativeDb(peak),
  };
}
