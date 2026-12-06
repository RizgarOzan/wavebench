import type { GridConfig, RenderMode } from './types';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Software 2D Canvas fallback renderer used only when WebGL2 float rendering is unavailable.
 */
export class Canvas2DFdtdRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly offscreen: HTMLCanvasElement;
  private readonly offCtx: CanvasRenderingContext2D;
  private readonly imgData: ImageData;
  private readonly grid: GridConfig;

  constructor(canvas: HTMLCanvasElement, grid: GridConfig) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    this.grid = grid;

    const iw = grid.nx - 2 * grid.pml;
    const ih = grid.ny - 2 * grid.pml;
    this.offscreen = document.createElement('canvas');
    this.offscreen.width = iw;
    this.offscreen.height = ih;
    const offCtx = this.offscreen.getContext('2d');
    if (!offCtx) throw new Error('Offscreen 2D context unavailable');
    this.offCtx = offCtx;
    this.imgData = offCtx.createImageData(iw, ih);
  }

  render(
    ez: Float32Array,
    power: Float32Array,
    materials: Uint8Array,
    mode: RenderMode,
    exposure: number,
  ): void {
    const { nx, ny, pml } = this.grid;
    const iw = nx - 2 * pml;
    const ih = ny - 2 * pml;
    const data = this.imgData.data;

    for (let j = 0; j < ih; j++) {
      const gy = j + pml;
      const gRow = gy * nx;
      const pRow = j * iw;
      for (let i = 0; i < iw; i++) {
        const gx = i + pml;
        const idx = gRow + gx;
        const mat = materials[idx];

        let r = 14;
        let g = 20;
        let b = 27;

        if (mode === 'power') {
          const db = 10 * Math.log10(Math.max(power[idx] * exposure * exposure, 1e-8));
          const norm = clamp01((db + 42) / 40);
          r = lerp(13, 252, Math.pow(norm, 1.3));
          g = lerp(18, 236, Math.pow(norm, 0.9));
          b = lerp(24, 184, norm * 0.8);
        } else if (mode === 'schlieren') {
          const t = Math.tanh(ez[idx] * exposure * 2.6);
          if (t >= 0) {
            r = lerp(238, 191, t);
            g = lerp(242, 61, t);
            b = lerp(246, 15, t);
          } else {
            const a = -t;
            r = lerp(238, 5, a);
            g = lerp(242, 79, a);
            b = lerp(246, 184, a);
          }
        } else {
          const t = Math.tanh(ez[idx] * exposure * 2.4);
          if (t >= 0) {
            r = lerp(14, 245, t);
            g = lerp(20, 140, t);
            b = lerp(27, 50, t);
          } else {
            const a = -t;
            r = lerp(14, 60, a);
            g = lerp(20, 170, a);
            b = lerp(27, 248, a);
          }
        }

        if (mat === 1) {
          r = 188;
          g = 99;
          b = 31;
        } else if (mat === 2) {
          r = lerp(r, 92, 0.82);
          g = lerp(g, 107, 0.82);
          b = lerp(b, 125, 0.82);
        } else if (mat === 3) {
          r = lerp(r, 138, 0.65);
          g = lerp(g, 153, 0.65);
          b = lerp(b, 168, 0.65);
        } else if (mat === 4) {
          r = lerp(r, 70, 0.25);
          g = lerp(g, 200, 0.25);
          b = lerp(b, 245, 0.25);
        } else if (mat === 5) {
          r = lerp(r, 42, 0.82);
          g = lerp(g, 51, 0.82);
          b = lerp(b, 64, 0.82);
        }

        const out = (pRow + i) * 4;
        data[out] = r;
        data[out + 1] = g;
        data[out + 2] = b;
        data[out + 3] = 255;
      }
    }

    this.offCtx.putImageData(this.imgData, 0, 0);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.drawImage(this.offscreen, 0, 0, this.ctx.canvas.width, this.ctx.canvas.height);
  }
}
