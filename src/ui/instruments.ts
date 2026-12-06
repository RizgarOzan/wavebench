import type { PolarSummary, SliceSummary } from '../sim/analysis';
import { computeCellsPerWavelength } from '../sim/coefficients';
import type {
  GridConfig,
  PresetDefinition,
  ProbeState,
  RenderMode,
  SourceConfig,
  SourceElement,
} from '../sim/types';

export interface HudDrawParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  grid: GridConfig;
  preset: PresetDefinition;
  source: SourceConfig;
  sourceElements: ReadonlyArray<SourceElement>;
  probe: ProbeState;
  renderMode: RenderMode;
  showAnnotations: boolean;
  hoverGrid: { x: number; y: number } | null;
  brushRadius: number | null; // null when in Move/Probe mode
  polarRadiusCells: number;
}

export function drawOverlayHud(p: HudDrawParams): void {
  const {
    ctx,
    width,
    height,
    grid,
    preset,
    source,
    sourceElements,
    probe,
    renderMode,
    showAnnotations,
    hoverGrid,
    brushRadius,
    polarRadiusCells,
  } = p;

  ctx.clearRect(0, 0, width, height);

  const iw = grid.nx - 2 * grid.pml;
  const ih = grid.ny - 2 * grid.pml;
  const toPxX = (gx: number) => ((gx - grid.pml) / iw) * width;
  const toPxY = (gy: number) => ((gy - grid.pml) / ih) * height;
  const cellPxX = width / iw;
  const cellPxY = height / ih;
  const isLight = renderMode === 'schlieren';

  ctx.save();

  // 1. Analyzer geometry guide (far-field arc for polar mode, vertical detector line for slice mode)
  if (preset.analyzerMode === 'polar') {
    const ox = toPxX(source.x);
    const oy = toPxY(source.y);
    const rx = polarRadiusCells * cellPxX;
    const ry = polarRadiusCells * cellPxY;

    ctx.beginPath();
    ctx.ellipse(ox, oy, rx, ry, 0, (-75 * Math.PI) / 180, (75 * Math.PI) / 180);
    ctx.strokeStyle = isLight ? 'rgba(17, 22, 28, 0.28)' : 'rgba(230, 238, 246, 0.28)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 5]);
    ctx.stroke();

    // Draw electronic steering reference ray from phased array center
    const steerRad = (source.steerDeg * Math.PI) / 180;
    const rayX = ox + rx * Math.cos(steerRad);
    const rayY = oy - ry * Math.sin(steerRad);
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(rayX, rayY);
    ctx.strokeStyle = isLight ? 'rgba(0, 80, 200, 0.55)' : 'rgba(96, 178, 255, 0.60)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  } else {
    // Vertical cross-section slice line passing through probe.x
    const px = toPxX(probe.x);
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
    ctx.strokeStyle = isLight ? 'rgba(180, 83, 9, 0.30)' : 'rgba(245, 165, 36, 0.28)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 2. Transmitter / Phased Array Elements
  const srcColor = isLight ? '#0050C8' : '#FFFFFF';
  const srcOutline = isLight ? '#FFFFFF' : '#0D1218';

  if (source.kind === 'point') {
    const sx = toPxX(source.x);
    const sy = toPxY(source.y);
    ctx.beginPath();
    ctx.arc(sx, sy, 9, 0, Math.PI * 2);
    ctx.strokeStyle = isLight ? 'rgba(0, 80, 200, 0.55)' : 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = srcColor;
    ctx.fill();
    ctx.strokeStyle = srcOutline;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    drawTag(ctx, sx + 12, sy - 10, 'TX', isLight, '#0050C8');
  } else {
    // Phased array or line source elements
    for (let i = 0; i < sourceElements.length; i++) {
      const el = sourceElements[i];
      const ex = toPxX(el.x);
      const ey = toPxY(el.y);
      ctx.beginPath();
      ctx.arc(ex, ey, source.kind === 'phased-array' ? 3.2 : 1.8, 0, Math.PI * 2);
      ctx.fillStyle = srcColor;
      ctx.fill();
      ctx.strokeStyle = srcOutline;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    const sx = toPxX(source.x);
    const sy = toPxY(source.y);
    drawTag(
      ctx,
      sx + 10,
      sy - (source.kind === 'phased-array' ? 38 : 26),
      source.kind === 'phased-array' ? `TX ${source.steerDeg >= 0 ? '+' : ''}${source.steerDeg}°` : 'LINE TX',
      isLight,
      '#0050C8',
    );
  }

  // 3. Draggable RF Probe Crosshair
  const prx = toPxX(probe.x);
  const pry = toPxY(probe.y);
  const probeColor = isLight ? '#B45309' : '#F59E0B';

  ctx.strokeStyle = probeColor;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(prx, pry, 7.5, 0, Math.PI * 2);
  ctx.moveTo(prx - 13, pry);
  ctx.lineTo(prx - 4, pry);
  ctx.moveTo(prx + 4, pry);
  ctx.lineTo(prx + 13, pry);
  ctx.moveTo(prx, pry - 13);
  ctx.lineTo(prx, pry - 4);
  ctx.moveTo(prx, pry + 4);
  ctx.lineTo(prx, pry + 13);
  ctx.stroke();

  drawTag(ctx, prx + 12, pry - 12, 'RX PROBE', isLight, '#B45309');

  // 4. Optional subtle chamber labels (hidden automatically on compact mobile widths to prevent overlap)
  if (showAnnotations && preset.annotations && width >= 460) {
    ctx.font = '500 11px "IBM Plex Mono", monospace';
    ctx.textBaseline = 'middle';
    for (const note of preset.annotations) {
      const nx = note.xNorm * width;
      const ny = note.yNorm * height;
      const metrics = ctx.measureText(note.label);
      const padX = 6;
      const boxW = metrics.width + padX * 2;
      const boxH = 19;
      const bx = Math.max(8, Math.min(width - boxW - 8, nx - boxW / 2));
      const by = Math.max(8, Math.min(height - boxH - 8, ny - boxH / 2));

      ctx.fillStyle = isLight ? 'rgba(244, 246, 248, 0.88)' : 'rgba(13, 18, 24, 0.76)';
      ctx.strokeStyle = isLight ? 'rgba(17, 22, 28, 0.25)' : 'rgba(200, 212, 226, 0.25)';
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx, by, boxW, boxH);

      ctx.fillStyle = isLight ? '#11161C' : '#E6EDF5';
      ctx.fillText(note.label, bx + padX, by + boxH / 2 + 0.5);
    }
  }

  // 5. Brush cursor preview when painting walls
  if (hoverGrid && brushRadius !== null) {
    const hx = toPxX(hoverGrid.x);
    const hy = toPxY(hoverGrid.y);
    ctx.beginPath();
    ctx.ellipse(hx, hy, brushRadius * cellPxX, brushRadius * cellPxY, 0, 0, Math.PI * 2);
    ctx.strokeStyle = isLight ? '#0050C8' : '#FFFFFF';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // 6. Physical Scale Bar (bottom-left)
  const totalWidthMeters = iw * grid.dx;
  const barMeters = totalWidthMeters > 2.2 ? 0.5 : totalWidthMeters > 1.0 ? 0.25 : 0.1;
  const barPx = Math.min((barMeters / totalWidthMeters) * width, width * 0.34);
  const lambdaCm = (computeCellsPerWavelength(source.freqGhz, grid.dx) * grid.dx * 100).toFixed(1);
  const compactHud = width < 460;

  const sbX = compactHud ? 10 : 14;
  const sbY = height - (compactHud ? 12 : 16);
  const sbLabel = compactHud
    ? `${barMeters >= 1 ? barMeters.toFixed(1) + 'm' : Math.round(barMeters * 100) + 'cm'} · λ=${lambdaCm}cm`
    : `${barMeters >= 1 ? barMeters.toFixed(1) + ' m' : Math.round(barMeters * 100) + ' cm'}  |  λ=${lambdaCm} cm`;
  ctx.font = compactHud ? '500 9.5px "IBM Plex Mono", monospace' : '500 11px "IBM Plex Mono", monospace';
  const sbTextW = ctx.measureText(sbLabel).width;
  ctx.fillStyle = isLight ? 'rgba(244, 246, 248, 0.88)' : 'rgba(13, 18, 24, 0.80)';
  ctx.fillRect(sbX - 6, sbY - 22, Math.max(barPx, sbTextW) + 12, 30);

  ctx.strokeStyle = isLight ? '#11161C' : '#E6EDF5';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(sbX, sbY - 4);
  ctx.lineTo(sbX, sbY);
  ctx.lineTo(sbX + barPx, sbY);
  ctx.lineTo(sbX + barPx, sbY - 4);
  ctx.stroke();

  ctx.fillStyle = isLight ? '#11161C' : '#E6EDF5';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(sbLabel, sbX, sbY - 8);

  // 7. Calibrated Colorbar Legend (bottom-right)
  const cbW = compactHud ? 96 : 132;
  const cbH = 7;
  const cbX = width - cbW - (compactHud ? 10 : 14);
  const cbY = height - (compactHud ? 16 : 20);

  ctx.fillStyle = isLight ? 'rgba(244, 246, 248, 0.88)' : 'rgba(13, 18, 24, 0.78)';
  ctx.fillRect(cbX - 8, cbY - 18, cbW + 16, 30);

  const grad = ctx.createLinearGradient(cbX, 0, cbX + cbW, 0);
  if (renderMode === 'power') {
    grad.addColorStop(0.0, '#0D1218');
    grad.addColorStop(0.3, '#10384F');
    grad.addColorStop(0.55, '#247878');
    grad.addColorStop(0.82, '#D68524');
    grad.addColorStop(1.0, '#FCEDB8');
  } else if (renderMode === 'schlieren') {
    grad.addColorStop(0.0, '#054FB8');
    grad.addColorStop(0.5, '#EEF2F6');
    grad.addColorStop(1.0, '#BF3D0F');
  } else {
    grad.addColorStop(0.0, '#6BD6FA');
    grad.addColorStop(0.26, '#0F5CAD');
    grad.addColorStop(0.5, '#0E141B');
    grad.addColorStop(0.74, '#C24517');
    grad.addColorStop(1.0, '#FCD16B');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(cbX, cbY, cbW, cbH);
  ctx.strokeStyle = isLight ? 'rgba(17, 22, 28, 0.35)' : 'rgba(230, 238, 246, 0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(cbX, cbY, cbW, cbH);

  ctx.font = compactHud ? '500 9px "IBM Plex Mono", monospace' : '500 10px "IBM Plex Mono", monospace';
  ctx.fillStyle = isLight ? '#11161C' : '#E6EDF5';
  const leftLbl = renderMode === 'power' ? (compactHud ? '-42' : '-42 dB') : '-Ez';
  const midLbl = renderMode === 'power' ? '-20' : '0';
  const rightLbl = renderMode === 'power' ? '0 dB' : '+Ez';
  ctx.fillText(leftLbl, cbX, cbY - 5);
  ctx.fillText(midLbl, cbX + cbW / 2 - ctx.measureText(midLbl).width / 2, cbY - 5);
  ctx.fillText(rightLbl, cbX + cbW - ctx.measureText(rightLbl).width, cbY - 5);

  ctx.restore();
}

function drawTag(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  isLight: boolean,
  accent: string,
): void {
  ctx.font = '600 10px "IBM Plex Mono", monospace';
  const w = ctx.measureText(text).width + 10;
  const h = 16;
  const bx = Math.max(6, Math.min(ctx.canvas.width - w - 6, x));
  const by = Math.max(6, Math.min(ctx.canvas.height - h - 6, y));

  ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(13, 18, 24, 0.86)';
  ctx.fillRect(bx, by, w, h);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  ctx.strokeRect(bx, by, w, h);

  ctx.fillStyle = isLight ? '#11161C' : '#F4F7FA';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx + 5, by + h / 2 + 0.5);
}

/**
 * Draw real-time RF Probe time-domain Ez(t) oscilloscope trace.
 */
export function drawOscilloscope(
  canvas: HTMLCanvasElement,
  history: ReadonlyArray<number>,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const midY = h / 2;

  ctx.fillStyle = '#10161D';
  ctx.fillRect(0, 0, w, h);

  // Graticule lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < 6; i++) {
    const gx = (w * i) / 6;
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, h);
  }
  ctx.moveTo(0, h * 0.25);
  ctx.lineTo(w, h * 0.25);
  ctx.moveTo(0, h * 0.75);
  ctx.lineTo(w, h * 0.75);
  ctx.stroke();

  // Zero baseline
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(w, midY);
  ctx.stroke();

  if (history.length < 2) return;

  // Dynamic auto-range with minimum floor so quiet noise stays calm
  let peak = 0.08;
  for (let i = 0; i < history.length; i++) {
    const a = Math.abs(history[i]);
    if (a > peak) peak = a;
  }
  const scale = (h * 0.42) / peak;

  ctx.beginPath();
  for (let i = 0; i < history.length; i++) {
    const x = (i / (history.length - 1)) * w;
    const y = midY - history[i] * scale;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#F59E0B';
  ctx.lineWidth = 1.7;
  ctx.stroke();

  // Scale annotation
  ctx.font = '500 10px "IBM Plex Mono", monospace';
  ctx.fillStyle = 'rgba(226, 232, 240, 0.75)';
  ctx.textBaseline = 'top';
  ctx.fillText(`±${peak.toFixed(2)} V/m`, 6, 4);
}

/**
 * Draw real-time far-field angular radiation diagram:
 * Left half: Polar radiation lobe (-75° .. +75°, 0 to -30 dB rings)
 * Right half: Azimuth gain curve (dB vs θ) with -3 dB beamwidth line & target marker
 */
export function drawPolarAnalyzer(
  canvas: HTMLCanvasElement,
  polar: PolarSummary,
  targetSteerDeg: number,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  ctx.fillStyle = '#10161D';
  ctx.fillRect(0, 0, w, h);

  // Left half: Polar semicircle
  const cx = 32;
  const cy = h / 2;
  const maxR = Math.min(72, h / 2 - 11);

  // Concentric dB rings (0, -10, -20 dB)
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 1;
  for (const ring of [1.0, 0.667, 0.333]) {
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * ring, (-75 * Math.PI) / 180, (75 * Math.PI) / 180);
    ctx.stroke();
  }

  // Angle spokes (-60, -30, 0, +30, +60)
  ctx.font = '500 9px "IBM Plex Mono", monospace';
  ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
  ctx.textBaseline = 'middle';
  for (const deg of [-60, -30, 0, 30, 60]) {
    const rad = (deg * Math.PI) / 180;
    const x2 = cx + maxR * Math.cos(rad);
    const y2 = cy - maxR * Math.sin(rad);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = deg === 0 ? 'rgba(148, 163, 184, 0.38)' : 'rgba(148, 163, 184, 0.16)';
    ctx.stroke();

    const lx = cx + (maxR + 13) * Math.cos(rad) - (deg === 0 ? 4 : 9);
    const ly = cy - (maxR + 9) * Math.sin(rad);
    ctx.fillText(`${deg > 0 ? '+' : ''}${deg}°`, Math.max(4, lx), ly);
  }

  // Target steering angle dashed marker (polar)
  const tRad = (targetSteerDeg * Math.PI) / 180;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + maxR * Math.cos(tRad), cy - maxR * Math.sin(tRad));
  ctx.strokeStyle = 'rgba(96, 178, 255, 0.85)';
  ctx.lineWidth = 1.3;
  ctx.setLineDash([4, 3]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Measured radiation pattern polygon
  if (polar.samples.length > 2) {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let i = 0; i < polar.samples.length; i++) {
      const s = polar.samples[i];
      const norm = Math.max(0, (s.db + 30) / 30);
      const r = norm * maxR;
      const rad = (s.angleDeg * Math.PI) / 180;
      ctx.lineTo(cx + r * Math.cos(rad), cy - r * Math.sin(rad));
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(245, 158, 11, 0.26)';
    ctx.fill();
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 1.7;
    ctx.stroke();
  }

  // Divider between polar and azimuth gain curve
  const splitX = 128;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.20)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(splitX, 6);
  ctx.lineTo(splitX, h - 6);
  ctx.stroke();

  // Right half: Cartesian Azimuth Gain (dB vs angle -75..+75)
  const gx = splitX + 10;
  const gy = 14;
  const gw = w - gx - 10;
  const gh = h - gy - 18;

  // Horizontal dB gridlines (0, -10, -20, -30 dB)
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.beginPath();
  for (let i = 0; i <= 3; i++) {
    const y = gy + (gh * i) / 3;
    ctx.moveTo(gx, y);
    ctx.lineTo(gx + gw, y);
  }
  ctx.stroke();

  // -3 dB half-power reference line
  const y3db = gy + (3 / 30) * gh;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.moveTo(gx, y3db);
  ctx.lineTo(gx + gw, y3db);
  ctx.stroke();
  ctx.setLineDash([]);

  // Target steer angle vertical marker
  const tx = gx + ((targetSteerDeg + 75) / 150) * gw;
  ctx.strokeStyle = 'rgba(96, 178, 255, 0.78)';
  ctx.lineWidth = 1.2;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(tx, gy);
  ctx.lineTo(tx, gy + gh);
  ctx.stroke();
  ctx.setLineDash([]);

  // Gain curve
  if (polar.samples.length > 2) {
    ctx.beginPath();
    ctx.moveTo(gx, gy + gh);
    for (let i = 0; i < polar.samples.length; i++) {
      const s = polar.samples[i];
      const x = gx + ((s.angleDeg + 75) / 150) * gw;
      const y = gy + (1 - Math.max(0, (s.db + 30) / 30)) * gh;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(gx + gw, gy + gh);
    ctx.closePath();
    ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < polar.samples.length; i++) {
      const s = polar.samples[i];
      const x = gx + ((s.angleDeg + 75) / 150) * gw;
      const y = gy + (1 - Math.max(0, (s.db + 30) / 30)) * gh;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  ctx.font = '500 8.5px "IBM Plex Mono", monospace';
  ctx.fillStyle = 'rgba(203, 213, 225, 0.70)';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('0 dB', 4, 11);
  ctx.fillText('-30', 4, h - 5);
  ctx.fillText('-75°', gx, h - 4);
  ctx.fillText('0°', gx + gw / 2 - 5, h - 4);
  ctx.fillText('+75°', gx + gw - 21, h - 4);
  ctx.fillText('Gain (dB)', gx, 10);
}

/**
 * Draw vertical cross-section power profile along the probe column.
 */
export function drawSliceAnalyzer(
  canvas: HTMLCanvasElement,
  slice: SliceSummary,
  probeYNorm: number,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const padL = 8;
  const padR = 8;
  const padT = 14;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.fillStyle = '#10161D';
  ctx.fillRect(0, 0, w, h);

  // Grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i <= 4; i++) {
    const x = padL + (plotW * i) / 4;
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
  }
  ctx.moveTo(padL, padT + plotH * 0.5);
  ctx.lineTo(padL + plotW, padT + plotH * 0.5);
  ctx.moveTo(padL, padT + plotH);
  ctx.lineTo(padL + plotW, padT + plotH);
  ctx.stroke();

  if (slice.values.length < 2) return;

  // Area fill + curve
  ctx.beginPath();
  ctx.moveTo(padL, padT + plotH);
  for (let i = 0; i < slice.values.length; i++) {
    const x = padL + (i / (slice.values.length - 1)) * plotW;
    const y = padT + plotH * (1 - slice.values[i]);
    ctx.lineTo(x, y);
  }
  ctx.lineTo(padL + plotW, padT + plotH);
  ctx.closePath();
  ctx.fillStyle = 'rgba(56, 161, 248, 0.22)';
  ctx.fill();

  ctx.beginPath();
  for (let i = 0; i < slice.values.length; i++) {
    const x = padL + (i / (slice.values.length - 1)) * plotW;
    const y = padT + plotH * (1 - slice.values[i]);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = '#38A1F8';
  ctx.lineWidth = 1.75;
  ctx.stroke();

  // Probe position vertical marker
  const markerX = padL + Math.max(0, Math.min(1, probeYNorm)) * plotW;
  ctx.beginPath();
  ctx.moveTo(markerX, padT);
  ctx.lineTo(markerX, padT + plotH);
  ctx.strokeStyle = '#F59E0B';
  ctx.lineWidth = 1.3;
  ctx.setLineDash([3, 3]);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = '500 9.5px "IBM Plex Mono", monospace';
  ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('Top', padL, h - 4);
  ctx.fillText('Vertical slice along probe X', padL + plotW / 2 - 78, h - 4);
  ctx.fillText('Bot', padL + plotW - 18, h - 4);
}
