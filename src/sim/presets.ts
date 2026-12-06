import type { GridConfig, MaterialId, PresetDefinition, PresetId } from './types';

function fillRect(
  materials: Uint8Array,
  nx: number,
  ny: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  mat: MaterialId,
): void {
  const xStart = Math.max(0, Math.floor(x0));
  const yStart = Math.max(0, Math.floor(y0));
  const xEnd = Math.min(nx, Math.ceil(x0 + w));
  const yEnd = Math.min(ny, Math.ceil(y0 + h));
  for (let y = yStart; y < yEnd; y++) {
    const row = y * nx;
    for (let x = xStart; x < xEnd; x++) {
      materials[row + x] = mat;
    }
  }
}

function fillCircle(
  materials: Uint8Array,
  nx: number,
  ny: number,
  cx: number,
  cy: number,
  r: number,
  mat: MaterialId,
): void {
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(nx - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(ny - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const row = y * nx;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        materials[row + x] = mat;
      }
    }
  }
}

export function createPresets(grid: GridConfig): Record<PresetId, PresetDefinition> {
  const { pml, nx, ny } = grid;
  const ix = nx - 2 * pml;
  const iy = ny - 2 * pml;
  const gx = (norm: number) => Math.round(pml + norm * ix);
  const gy = (norm: number) => Math.round(pml + norm * iy);

  return {
    'phased-array': {
      id: 'phased-array',
      name: '5G Phased Array Beamformer',
      shortName: '5G Array',
      summary: '8-element 3.5 GHz uniform linear array (λ/2 spacing) with electronic phase-shift steering.',
      dx: 0.006, // 6 mm/cell => lambda(3.5GHz) = 8.57cm ~= 14.3 cells => lambda/2 ~= 7.1 cells
      defaultRenderMode: 'efield',
      freqRangeGhz: [2.2, 5.2],
      source: {
        kind: 'phased-array',
        waveform: 'cw',
        x: gx(0.16),
        y: gy(0.5),
        freqGhz: 3.5,
        elementCount: 8,
        spacingCells: 7,
        steerDeg: 22,
        orientation: 'vertical',
        amplitude: 1.8,
      },
      probe: {
        x: gx(0.74),
        y: gy(0.28),
      },
      analyzerMode: 'polar',
      buildMaterials(g, mat) {
        mat.fill(0);
        // Copper reflector backplane behind the 8-element ULA (quarter-wave spacing ~= 4 cells)
        // Gives realistic unidirectional front-lobe radiation like a real 5G sector antenna!
        const backX = gx(0.16) - 4;
        const halfSpan = Math.round(4.4 * 7);
        fillRect(mat, g.nx, g.ny, backX - 2, gy(0.5) - halfSpan, 3, halfSpan * 2, 1);
      },
      annotations: [
        { label: '8-el ULA + PEC backplane', xNorm: 0.16, yNorm: 0.87 },
        { label: 'Far-field arc (r = 0.95 m)', xNorm: 0.78, yNorm: 0.87 },
      ],
    },

    'wifi-apartment': {
      id: 'wifi-apartment',
      name: '2.4 GHz Wi-Fi Apartment',
      shortName: 'Wi-Fi Flat',
      summary: '2-bedroom floorplan with reinforced concrete columns, drywall partitions, and metal kitchen block.',
      dx: 0.011, // 1.1 cm/cell => 288*0.011 = 3.17 m scaled indoor RF bench; 2.4 GHz lambda = 12.5 cm ~= 11.4 cells
      defaultRenderMode: 'power',
      freqRangeGhz: [1.8, 3.6],
      source: {
        kind: 'point',
        waveform: 'cw',
        x: gx(0.26),
        y: gy(0.48),
        freqGhz: 2.4,
        elementCount: 1,
        spacingCells: 1,
        steerDeg: 0,
        orientation: 'vertical',
        amplitude: 2.2,
      },
      probe: {
        x: gx(0.76),
        y: gy(0.68),
      },
      analyzerMode: 'slice',
      buildMaterials(g, mat) {
        mat.fill(0);
        const x0 = gx(0.06);
        const y0 = gy(0.07);
        const w = gx(0.94) - x0;
        const h = gy(0.93) - y0;
        const tConcrete = 5;
        const tDrywall = 3;

        // Outer reinforced concrete perimeter walls
        fillRect(mat, g.nx, g.ny, x0, y0, w, tConcrete, 2); // Top
        fillRect(mat, g.nx, g.ny, x0, y0 + h - tConcrete, w, tConcrete, 2); // Bottom
        fillRect(mat, g.nx, g.ny, x0, y0, tConcrete, h, 2); // Left
        fillRect(mat, g.nx, g.ny, x0 + w - tConcrete, y0, tConcrete, h, 2); // Right

        // Glass balcony opening on top wall (living room)
        fillRect(mat, g.nx, g.ny, x0 + Math.round(w * 0.12), y0, Math.round(w * 0.24), tConcrete, 4);

        // Central load-bearing concrete structural spine with hallway doorway
        const midX = x0 + Math.round(w * 0.50);
        fillRect(mat, g.nx, g.ny, midX, y0, tConcrete, Math.round(h * 0.36), 2);
        fillRect(mat, g.nx, g.ny, midX, y0 + Math.round(h * 0.56), tConcrete, Math.round(h * 0.44), 2);

        // Reinforced concrete structural pillar in living area
        fillRect(mat, g.nx, g.ny, x0 + Math.round(w * 0.34), y0 + Math.round(h * 0.62), 10, 10, 2);

        // Right-side bedroom divider (drywall) with doorway
        const bedY = y0 + Math.round(h * 0.50);
        fillRect(mat, g.nx, g.ny, midX + Math.round(w * 0.11), bedY, Math.round(w * 0.39), tDrywall, 3);

        // Kitchen metallic appliance wall (PEC copper/steel fridge & range) on top-left
        fillRect(mat, g.nx, g.ny, x0 + tConcrete + 3, y0 + Math.round(h * 0.72), Math.round(w * 0.16), 9, 1);

        // Study nook drywall divider
        fillRect(mat, g.nx, g.ny, x0 + Math.round(w * 0.26), y0, tDrywall, Math.round(h * 0.28), 3);
      },
      annotations: [
        { label: 'Living / Router', xNorm: 0.20, yNorm: 0.17 },
        { label: 'Concrete Core', xNorm: 0.51, yNorm: 0.17 },
        { label: 'Bedroom 1', xNorm: 0.76, yNorm: 0.22 },
        { label: 'Bedroom 2 (Shadow)', xNorm: 0.76, yNorm: 0.78 },
      ],
    },

    'dielectric-lens': {
      id: 'dielectric-lens',
      name: 'Biconvex Dielectric Lens',
      shortName: 'Lens',
      summary: '10 GHz plane wavefront refracting and focusing through a lossless glass lens (εr = 4.0, n = 2.0).',
      dx: 0.0025, // 2.5 mm/cell => lambda(10 GHz) = 3.0 cm = 12 cells (6 cells inside glass!)
      defaultRenderMode: 'efield',
      freqRangeGhz: [6.0, 13.0],
      source: {
        kind: 'line',
        waveform: 'cw',
        x: gx(0.10),
        y: gy(0.50),
        freqGhz: 10.0,
        elementCount: 36,
        spacingCells: 3,
        steerDeg: 0,
        orientation: 'vertical',
        amplitude: 2.2,
      },
      probe: {
        x: gx(0.68),
        y: gy(0.50),
      },
      analyzerMode: 'slice',
      buildMaterials(g, mat) {
        mat.fill(0);
        // Biconvex lens formed by intersection of two circles
        const lensCenterX = gx(0.37);
        const lensCenterY = gy(0.50);
        const radius = Math.round(iy * 0.52);
        const offset = Math.round(iy * 0.37);
        const c1x = lensCenterX - offset;
        const c2x = lensCenterX + offset;
        const r2 = radius * radius;
        const halfAperture = Math.round(iy * 0.36);

        for (let y = lensCenterY - halfAperture; y <= lensCenterY + halfAperture; y++) {
          const dy = y - lensCenterY;
          const row = y * g.nx;
          for (let x = lensCenterX - 30; x <= lensCenterX + 30; x++) {
            const d1 = (x - c1x) * (x - c1x) + dy * dy;
            const d2 = (x - c2x) * (x - c2x) + dy * dy;
            if (d1 <= r2 && d2 <= r2) {
              mat[row + x] = 4;
            }
          }
        }
        // Copper aperture stops above and below lens to suppress bypass waves
        fillRect(mat, g.nx, g.ny, lensCenterX - 2, pml, 5, lensCenterY - halfAperture - pml, 1);
        fillRect(
          mat,
          g.nx,
          g.ny,
          lensCenterX - 2,
          lensCenterY + halfAperture,
          5,
          g.ny - pml - (lensCenterY + halfAperture),
          1,
        );
      },
      annotations: [
        { label: 'Glass lens (n = 2.0)', xNorm: 0.37, yNorm: 0.90 },
        { label: 'Focal zone', xNorm: 0.68, yNorm: 0.63 },
      ],
    },

    'double-slit': {
      id: 'double-slit',
      name: 'Double-Slit Diffraction',
      shortName: 'Double Slit',
      summary: 'Coherent 6 GHz wavefront passing through twin PEC apertures, producing interference fringes.',
      dx: 0.004, // 4 mm/cell => lambda(6 GHz) = 5.0 cm = 12.5 cells
      defaultRenderMode: 'efield',
      freqRangeGhz: [4.0, 9.0],
      source: {
        kind: 'line',
        waveform: 'cw',
        x: gx(0.11),
        y: gy(0.50),
        freqGhz: 6.0,
        elementCount: 30,
        spacingCells: 3,
        steerDeg: 0,
        orientation: 'vertical',
        amplitude: 2.3,
      },
      probe: {
        x: gx(0.80),
        y: gy(0.50),
      },
      analyzerMode: 'slice',
      buildMaterials(g, mat) {
        mat.fill(0);
        const wallX = gx(0.34);
        const cy = gy(0.50);
        const slitWidth = 10;
        const slitOffset = 22; // center-to-center = 44 cells ~= 3.5 lambda

        // Full vertical copper barrier
        fillRect(mat, g.nx, g.ny, wallX, pml, 5, iy, 1);
        // Carve upper slit
        fillRect(mat, g.nx, g.ny, wallX, cy - slitOffset - Math.floor(slitWidth / 2), 5, slitWidth, 0);
        // Carve lower slit
        fillRect(mat, g.nx, g.ny, wallX, cy + slitOffset - Math.floor(slitWidth / 2), 5, slitWidth, 0);
      },
      annotations: [
        { label: 'Twin PEC slits (d = 3.5λ)', xNorm: 0.34, yNorm: 0.90 },
        { label: 'Detector plane', xNorm: 0.80, yNorm: 0.90 },
      ],
    },

    waveguide: {
      id: 'waveguide',
      name: 'Copper Waveguide Splitter',
      shortName: 'Waveguide',
      summary: 'Metallic PEC hollow microwave waveguide with a Y-junction splitter and dielectric tuner post.',
      dx: 0.003, // 3 mm/cell => lambda(8 GHz) = 3.75 cm = 12.5 cells
      defaultRenderMode: 'efield',
      freqRangeGhz: [4.5, 11.0],
      source: {
        kind: 'point',
        waveform: 'cw',
        x: gx(0.12),
        y: gy(0.50),
        freqGhz: 8.0,
        elementCount: 1,
        spacingCells: 1,
        steerDeg: 0,
        orientation: 'vertical',
        amplitude: 2.2,
      },
      probe: {
        x: gx(0.76),
        y: gy(0.32),
      },
      analyzerMode: 'slice',
      buildMaterials(g, mat) {
        mat.fill(0);
        const cy = gy(0.50);
        const halfCh = 11; // channel width = 22 cells (~1.75 lambda, supports TM1 above cutoff!)
        const wallT = 4;

        // Start by filling main waveguide body with copper? No, draw clean walls so exterior stays open!
        const xIn = gx(0.08);
        const xSplit = gx(0.40);
        const xOut = gx(0.86);

        // Input section walls + back shorting plate
        fillRect(mat, g.nx, g.ny, xIn - wallT, cy - halfCh - wallT, wallT, 2 * (halfCh + wallT), 1);
        fillRect(mat, g.nx, g.ny, xIn, cy - halfCh - wallT, xSplit - xIn, wallT, 1);
        fillRect(mat, g.nx, g.ny, xIn, cy + halfCh, xSplit - xIn, wallT, 1);

        // Y-junction diagonal upper and lower channels + center wedge
        const branchOffset = 34;
        const xElbow = gx(0.58);
        for (let x = xSplit; x <= xElbow; x++) {
          const u = (x - xSplit) / Math.max(1, xElbow - xSplit);
          const upCenter = Math.round(cy - u * branchOffset);
          const dnCenter = Math.round(cy + u * branchOffset);
          // Upper outer wall
          fillRect(mat, g.nx, g.ny, x, upCenter - halfCh - wallT, 2, wallT, 1);
          // Lower outer wall
          fillRect(mat, g.nx, g.ny, x, dnCenter + halfCh, 2, wallT, 1);
          // Center splitter wedge (begins slightly past xSplit)
          if (u > 0.14) {
            const topInner = upCenter + halfCh;
            const botInner = dnCenter - halfCh;
            if (botInner > topInner) {
              fillRect(mat, g.nx, g.ny, x, topInner, 2, botInner - topInner, 1);
            }
          }
        }

        // Straight horizontal upper & lower output arms
        const upCy = cy - branchOffset;
        const dnCy = cy + branchOffset;
        fillRect(mat, g.nx, g.ny, xElbow, upCy - halfCh - wallT, xOut - xElbow, wallT, 1);
        fillRect(mat, g.nx, g.ny, xElbow, upCy + halfCh, xOut - xElbow, wallT, 1);
        fillRect(mat, g.nx, g.ny, xElbow, dnCy - halfCh - wallT, xOut - xElbow, wallT, 1);
        fillRect(mat, g.nx, g.ny, xElbow, dnCy + halfCh, xOut - xElbow, wallT, 1);

        // Small glass impedance-matching post in the lower output arm to demonstrate phase lag
        fillCircle(mat, g.nx, g.ny, gx(0.68), dnCy, 7, 4);
      },
      annotations: [
        { label: 'PEC Y-splitter', xNorm: 0.44, yNorm: 0.16 },
        { label: 'Phase-delay glass post', xNorm: 0.68, yNorm: 0.87 },
      ],
    },
  };
}

export const PRESET_ORDER: PresetId[] = [
  'phased-array',
  'wifi-apartment',
  'dielectric-lens',
  'double-slit',
  'waveguide',
];
