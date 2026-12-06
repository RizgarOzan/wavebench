import './styles/tokens.css';
import './styles/bench.css';

import {
  powerToRelativeDb,
  samplePolarPattern,
  sampleVerticalSlice,
} from './sim/analysis';
import { Canvas2DFdtdRenderer } from './sim/canvas2dRenderer';
import {
  buildCoefficients,
  buildSourceElements,
  computeCellsPerWavelength,
  computeOmegaDt,
} from './sim/coefficients';
import { JsFdtdSolver } from './sim/jsSolver';
import { MATERIAL_LIST, MATERIALS } from './sim/materials';
import { createPresets, PRESET_ORDER } from './sim/presets';
import {
  COURANT,
  type CoefficientBuffers,
  type FdtdSolver,
  type GridConfig,
  type MaterialId,
  type PresetDefinition,
  type PresetId,
  type ProbeState,
  type RenderMode,
  type SolverBackend,
  type SourceConfig,
  type SourceElement,
  type WaveformKind,
} from './sim/types';
import { WasmFdtdSolver } from './sim/wasmSolver';
import { WebGL2FdtdEngine } from './sim/webglSolver';
import {
  drawOscilloscope,
  drawOverlayHud,
  drawPolarAnalyzer,
  drawSliceAnalyzer,
} from './ui/instruments';

type ToolMode = 'interact' | MaterialId;

const GRID: GridConfig = {
  nx: 320,
  ny: 220,
  pml: 16,
  dx: 0.006,
};

const POLAR_RADIUS_CELLS = 148;
const POWER_BETA = 0.025;
const STEPS_PER_FRAME_GPU = 4;
const STEPS_PER_FRAME_CPU = 3;
const SCOPE_HISTORY_LEN = 120;

interface AppState {
  presetId: PresetId;
  preset: PresetDefinition;
  grid: GridConfig;
  source: SourceConfig;
  sourceElements: SourceElement[];
  probe: ProbeState;
  renderMode: RenderMode;
  backend: SolverBackend;
  running: boolean;
  tool: ToolMode;
  brushRadius: number;
  showAnnotations: boolean;
  hoverGrid: { x: number; y: number } | null;
}

async function boot(): Promise<void> {
  const simCanvas = document.getElementById('sim-canvas') as HTMLCanvasElement;
  const hudCanvas = document.getElementById('hud-canvas') as HTMLCanvasElement;
  const viewportEl = document.getElementById('chamber-viewport') as HTMLDivElement;
  const scopeCanvas = document.getElementById('scope-canvas') as HTMLCanvasElement;
  const analyzerCanvas = document.getElementById('analyzer-canvas') as HTMLCanvasElement;

  const presetTabsEl = document.getElementById('preset-tabs') as HTMLElement;
  const presetTitleEl = document.getElementById('preset-title') as HTMLElement;
  const presetSummaryEl = document.getElementById('preset-summary') as HTMLElement;
  const cursorReadoutEl = document.getElementById('cursor-readout') as HTMLElement;

  const btnRun = document.getElementById('btn-run') as HTMLButtonElement;
  const btnStep = document.getElementById('btn-step') as HTMLButtonElement;
  const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
  const btnSnapshot = document.getElementById('btn-snapshot') as HTMLButtonElement;
  const btnClearWalls = document.getElementById('btn-clear-walls') as HTMLButtonElement;
  const chkAnnotations = document.getElementById('chk-annotations') as HTMLInputElement;

  const sliderFreq = document.getElementById('slider-freq') as HTMLInputElement;
  const outFreq = document.getElementById('out-freq') as HTMLOutputElement;
  const lambdaBadge = document.getElementById('lambda-badge') as HTMLElement;
  const steerWrap = document.getElementById('steer-control-wrap') as HTMLElement;
  const sliderSteer = document.getElementById('slider-steer') as HTMLInputElement;
  const outSteer = document.getElementById('out-steer') as HTMLOutputElement;

  const renderModeGroup = document.getElementById('render-mode-group') as HTMLElement;
  const waveformGroup = document.getElementById('waveform-group') as HTMLElement;
  const backendGroup = document.getElementById('backend-group') as HTMLElement;
  const toolGridEl = document.getElementById('tool-grid') as HTMLElement;
  const brushSizeGroup = document.getElementById('brush-size-group') as HTMLElement;
  const brushSizeRow = document.getElementById('brush-size-row') as HTMLElement;

  const probePosBadge = document.getElementById('probe-pos-badge') as HTMLElement;
  const metricEz = document.getElementById('metric-ez') as HTMLElement;
  const metricDb = document.getElementById('metric-db') as HTMLElement;
  const analyzerTitleEl = document.getElementById('heading-analyzer') as HTMLElement;
  const analyzerBadgeEl = document.getElementById('analyzer-badge') as HTMLElement;

  const statEngine = document.getElementById('stat-engine') as HTMLElement;
  const statGrid = document.getElementById('stat-grid') as HTMLElement;
  const statDx = document.getElementById('stat-dx') as HTMLElement;
  const statCfl = document.getElementById('stat-cfl') as HTMLElement;
  const statStep = document.getElementById('stat-step') as HTMLElement;
  const statMcs = document.getElementById('stat-mcs') as HTMLElement;

  const hudCtx = hudCanvas.getContext('2d');
  if (!hudCtx) throw new Error('2D overlay canvas unavailable');

  const materials = new Uint8Array(GRID.nx * GRID.ny);
  let coeffs: CoefficientBuffers = buildCoefficients(GRID, materials);

  // Initialize compute backends: WebGL2 GPGPU, compiled WASM, and JS reference
  let glEngine: WebGL2FdtdEngine | null = null;
  let canvas2dFallback: Canvas2DFdtdRenderer | null = null;
  try {
    glEngine = new WebGL2FdtdEngine(simCanvas, GRID);
  } catch {
    glEngine = null;
    canvas2dFallback = new Canvas2DFdtdRenderer(simCanvas, GRID);
  }

  const jsSolver = new JsFdtdSolver(GRID);
  let wasmSolver: WasmFdtdSolver | null = null;
  try {
    wasmSolver = await WasmFdtdSolver.create(GRID, './wasm/fdtd.wasm');
  } catch {
    wasmSolver = null;
  }

  // Disable unavailable backend buttons gracefully
  const gpuBtn = backendGroup.querySelector<HTMLButtonElement>('[data-backend="webgl2"]');
  const wasmBtn = backendGroup.querySelector<HTMLButtonElement>('[data-backend="wasm"]');
  if (!glEngine && gpuBtn) gpuBtn.disabled = true;
  if (!wasmSolver && wasmBtn) wasmBtn.disabled = true;

  const initialBackend: SolverBackend = glEngine ? 'webgl2' : wasmSolver ? 'wasm' : 'js';
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const presets = createPresets(GRID);
  const initialPreset = presets['phased-array'];
  const state: AppState = {
    presetId: initialPreset.id,
    preset: initialPreset,
    grid: { ...GRID, dx: initialPreset.dx },
    source: { ...initialPreset.source },
    sourceElements: [],
    probe: { ...initialPreset.probe },
    renderMode: initialPreset.defaultRenderMode,
    backend: initialBackend,
    running: !prefersReducedMotion,
    tool: 'interact',
    brushRadius: 4,
    showAnnotations: true,
    hoverGrid: null,
  };

  const scopeHistory: number[] = new Array(SCOPE_HISTORY_LEN).fill(0);
  let frameCounter = 0;
  let lastMcs = 0;
  let accumComputeMs = 0;
  let accumSteps = 0;

  function activeSolver(): FdtdSolver {
    if (state.backend === 'webgl2' && glEngine) return glEngine;
    if (state.backend === 'wasm' && wasmSolver) return wasmSolver;
    return jsSolver;
  }

  function syncCoefficientsToSolvers(): void {
    coeffs = buildCoefficients(state.grid, materials, coeffs);
    jsSolver.loadCoefficients(coeffs);
    wasmSolver?.loadCoefficients(coeffs);
    if (glEngine) {
      glEngine.loadCoefficients(coeffs);
      glEngine.uploadMaterials(materials);
    }
  }

  function rebuildSourceElements(): void {
    state.sourceElements = buildSourceElements(state.source, state.grid);
  }

  function clearAllSolvers(): void {
    jsSolver.clearFields();
    wasmSolver?.clearFields();
    glEngine?.clearFields();
    scopeHistory.fill(0);
  }

const PREWARM_STEPS: Record<PresetId, number> = {
  'phased-array': 340,
  'wifi-apartment': 360,
  'dielectric-lens': 460,
  'double-slit': 420,
  waveguide: 390,
};

function prewarmSimulation(steps: number): void {
    const solver = activeSolver();
    const omegaDt = computeOmegaDt(state.source.freqGhz, state.grid.dx);
    const bulkSteps = Math.max(0, steps - SCOPE_HISTORY_LEN);
    const t0 = performance.now();

    for (let i = 0; i < bulkSteps; i++) {
      solver.step(state.sourceElements, omegaDt, state.source.waveform, POWER_BETA);
    }

    const tailSteps = Math.min(steps, SCOPE_HISTORY_LEN);
    scopeHistory.fill(0);
    for (let i = 0; i < tailSteps; i++) {
      solver.step(state.sourceElements, omegaDt, state.source.waveform, POWER_BETA);
      const val =
        solver === glEngine && glEngine
          ? glEngine.sampleGpuPoint(state.probe.x, state.probe.y).ez
          : solver.sampleEz(state.probe.x, state.probe.y);
      scopeHistory[SCOPE_HISTORY_LEN - tailSteps + i] = val;
    }

    const elapsedMs = Math.max(0.2, performance.now() - t0);
    const totalCells = state.grid.nx * state.grid.ny * steps;
    lastMcs = totalCells / (elapsedMs / 1000) / 1e6;
  }

  function updateControlsUI(): void {
    presetTitleEl.textContent = state.preset.name;
    presetSummaryEl.textContent = state.preset.summary;

    const [minF, maxF] = state.preset.freqRangeGhz;
    sliderFreq.min = String(minF);
    sliderFreq.max = String(maxF);
    sliderFreq.value = state.source.freqGhz.toFixed(2);
    outFreq.textContent = `${state.source.freqGhz.toFixed(2)} GHz`;

    const lambdaCells = computeCellsPerWavelength(state.source.freqGhz, state.grid.dx);
    const lambdaCm = lambdaCells * state.grid.dx * 100;
    lambdaBadge.textContent = `λ = ${lambdaCm.toFixed(1)} cm (${lambdaCells.toFixed(1)}Δx)`;

    const showSteer = state.source.kind === 'phased-array';
    steerWrap.classList.toggle('is-hidden', !showSteer);
    sliderSteer.value = String(state.source.steerDeg);
    outSteer.textContent = `${state.source.steerDeg >= 0 ? '+' : ''}${state.source.steerDeg}°`;

    viewportEl.classList.toggle('is-plate', state.renderMode === 'schlieren');

    presetTabsEl.querySelectorAll<HTMLButtonElement>('.preset-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.preset === state.presetId));
    });
    renderModeGroup.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.mode === state.renderMode));
    });
    waveformGroup.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.wave === state.source.waveform));
    });
    backendGroup.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.backend === state.backend));
    });
    toolGridEl.querySelectorAll<HTMLButtonElement>('.tool-btn').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.tool === String(state.tool)));
    });
    brushSizeRow.classList.toggle('is-disabled', state.tool === 'interact');
    brushSizeGroup.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => {
      btn.setAttribute('aria-checked', String(Number(btn.dataset.radius) === state.brushRadius));
      btn.disabled = state.tool === 'interact';
    });

    btnRun.textContent = state.running ? 'Pause' : 'Run';
    btnRun.setAttribute('aria-pressed', String(state.running));

    analyzerTitleEl.textContent =
      state.preset.analyzerMode === 'polar'
        ? 'Far-field polar pattern'
        : 'Detector cross-section';

    statEngine.textContent =
      state.backend === 'webgl2'
        ? 'WebGL2 RGBA32F'
        : state.backend === 'wasm'
          ? 'WASM (2.1 KB)'
          : 'TypeScript Float32';
    statGrid.textContent = `${state.grid.nx - 2 * state.grid.pml}×${state.grid.ny - 2 * state.grid.pml} + ${state.grid.pml} PML`;
    statDx.textContent = `${(state.grid.dx * 1000).toFixed(1)} mm`;
    statCfl.textContent = COURANT.toFixed(2);
  }

  function loadPreset(id: PresetId): void {
    const preset = presets[id];
    state.presetId = id;
    state.preset = preset;
    state.grid = { ...GRID, dx: preset.dx };
    state.source = { ...preset.source };
    state.probe = { ...preset.probe };
    state.renderMode = preset.defaultRenderMode;

    preset.buildMaterials(state.grid, materials);
    syncCoefficientsToSolvers();
    rebuildSourceElements();
    clearAllSolvers();
    prewarmSimulation(PREWARM_STEPS[id]);
    updateControlsUI();
    renderFrame(true);
  }

  // Build preset tabs
  for (const id of PRESET_ORDER) {
    const p = presets[id];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-btn';
    btn.dataset.preset = id;
    btn.textContent = p.shortName;
    btn.addEventListener('click', () => loadPreset(id));
    presetTabsEl.appendChild(btn);
  }

  // Build geometry tool buttons (Move/Probe + Material brushes)
  const moveBtn = document.createElement('button');
  moveBtn.type = 'button';
  moveBtn.className = 'tool-btn tool-span';
  moveBtn.role = 'radio';
  moveBtn.dataset.tool = 'interact';
  moveBtn.innerHTML = `<i class="swatch" style="--sw:#0050C8"></i><span>Move source / RF probe</span>`;
  moveBtn.addEventListener('click', () => {
    state.tool = 'interact';
    updateControlsUI();
  });
  toolGridEl.appendChild(moveBtn);

  for (const mat of MATERIAL_LIST) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tool-btn';
    btn.role = 'radio';
    btn.dataset.tool = String(mat.id);
    btn.title = mat.description;
    btn.innerHTML = `<i class="swatch" style="--sw:${mat.swatchHex}"></i><span>${mat.shortLabel}</span>`;
    btn.addEventListener('click', () => {
      state.tool = mat.id;
      updateControlsUI();
    });
    toolGridEl.appendChild(btn);
  }

  // Control listeners
  btnRun.addEventListener('click', () => {
    state.running = !state.running;
    updateControlsUI();
  });

  btnStep.addEventListener('click', () => {
    state.running = false;
    const solver = activeSolver();
    const omegaDt = computeOmegaDt(state.source.freqGhz, state.grid.dx);
    for (let i = 0; i < 12; i++) {
      solver.step(state.sourceElements, omegaDt, state.source.waveform, POWER_BETA);
      const val =
        solver === glEngine && glEngine
          ? glEngine.sampleGpuPoint(state.probe.x, state.probe.y).ez
          : solver.sampleEz(state.probe.x, state.probe.y);
      scopeHistory.push(val);
      if (scopeHistory.length > SCOPE_HISTORY_LEN) scopeHistory.shift();
    }
    updateControlsUI();
    renderFrame(true);
  });

  btnReset.addEventListener('click', () => {
    clearAllSolvers();
    if (!state.running) {
      prewarmSimulation(state.source.waveform === 'pulse' ? 85 : 220);
    }
    renderFrame(true);
  });

  btnClearWalls.addEventListener('click', () => {
    materials.fill(0);
    syncCoefficientsToSolvers();
    activeSolver().clearPower();
    renderFrame(true);
  });

  btnSnapshot.addEventListener('click', () => {
    renderFrame(true);
    const out = document.createElement('canvas');
    out.width = simCanvas.width;
    out.height = simCanvas.height;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(simCanvas, 0, 0);
    ctx.drawImage(hudCanvas, 0, 0);
    const link = document.createElement('a');
    link.download = `wavebench-${state.presetId}-${state.renderMode}.png`;
    link.href = out.toDataURL('image/png');
    link.click();
  });

  chkAnnotations.addEventListener('change', () => {
    state.showAnnotations = chkAnnotations.checked;
    renderFrame(false);
  });

  sliderFreq.addEventListener('input', () => {
    state.source.freqGhz = Number(sliderFreq.value);
    rebuildSourceElements();
    activeSolver().clearPower();
    updateControlsUI();
  });

  sliderSteer.addEventListener('input', () => {
    state.source.steerDeg = Number(sliderSteer.value);
    rebuildSourceElements();
    activeSolver().clearPower();
    updateControlsUI();
    if (!state.running) {
      clearAllSolvers();
      prewarmSimulation(PREWARM_STEPS[state.presetId]);
      renderFrame(true);
    }
  });

  renderModeGroup.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]');
    if (!btn) return;
    state.renderMode = btn.dataset.mode as RenderMode;
    updateControlsUI();
    renderFrame(false);
  });

  waveformGroup.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-wave]');
    if (!btn) return;
    state.source.waveform = btn.dataset.wave as WaveformKind;
    clearAllSolvers();
    if (!state.running) {
      prewarmSimulation(state.source.waveform === 'pulse' ? 85 : 220);
    }
    updateControlsUI();
    renderFrame(true);
  });

  backendGroup.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-backend]');
    if (!btn || btn.disabled) return;
    const nextBackend = btn.dataset.backend as SolverBackend;
    if (nextBackend === state.backend) return;
    state.backend = nextBackend;
    accumComputeMs = 0;
    accumSteps = 0;
    lastMcs = 0;
    clearAllSolvers();
    prewarmSimulation(PREWARM_STEPS[state.presetId]);
    updateControlsUI();
    renderFrame(true);
  });

  brushSizeGroup.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-radius]');
    if (!btn) return;
    state.brushRadius = Number(btn.dataset.radius);
    updateControlsUI();
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.code === 'Space') {
      e.preventDefault();
      state.running = !state.running;
      updateControlsUI();
    } else if (e.key === 'r' || e.key === 'R') {
      clearAllSolvers();
      if (!state.running) prewarmSimulation(220);
      renderFrame(true);
    } else if (e.key >= '1' && e.key <= '5') {
      const idx = Number(e.key) - 1;
      if (PRESET_ORDER[idx]) loadPreset(PRESET_ORDER[idx]);
    }
  });

  // Pointer interaction inside wave chamber
  let dragMode: 'none' | 'probe' | 'source' | 'paint' = 'none';
  let lastPaintPt: { x: number; y: number } | null = null;

  function clientToGrid(clientX: number, clientY: number): { x: number; y: number } {
    const rect = viewportEl.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const v = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    const iw = state.grid.nx - 2 * state.grid.pml;
    const ih = state.grid.ny - 2 * state.grid.pml;
    return {
      x: Math.round(state.grid.pml + u * iw),
      y: Math.round(state.grid.pml + v * ih),
    };
  }

  function paintDisc(cx: number, cy: number, radius: number, matId: MaterialId): void {
    const { nx, ny, pml } = state.grid;
    const r2 = radius * radius;
    const x0 = Math.max(pml, Math.floor(cx - radius));
    const x1 = Math.min(nx - pml - 1, Math.ceil(cx + radius));
    const y0 = Math.max(pml, Math.floor(cy - radius));
    const y1 = Math.min(ny - pml - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * nx;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= r2) {
          materials[row + x] = matId;
        }
      }
    }
  }

  function paintStroke(a: { x: number; y: number }, b: { x: number; y: number }, matId: MaterialId): void {
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(dist));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      paintDisc(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, state.brushRadius, matId);
    }
    syncCoefficientsToSolvers();
    activeSolver().clearPower();
  }

  function updateCursorReadout(pt: { x: number; y: number } | null): void {
    if (!pt) {
      cursorReadoutEl.textContent = 'Drag source or probe inside chamber';
      return;
    }
    const xm = (pt.x - state.grid.pml) * state.grid.dx;
    const ym = (pt.y - state.grid.pml) * state.grid.dx;
    const matId = (materials[pt.y * state.grid.nx + pt.x] ?? 0) as MaterialId;
    const mat = MATERIALS[matId];
    cursorReadoutEl.textContent = `x=${xm.toFixed(2)} m  y=${ym.toFixed(2)} m  ·  ${mat.name}`;
  }

  viewportEl.addEventListener('pointerdown', (e) => {
    viewportEl.setPointerCapture(e.pointerId);
    const pt = clientToGrid(e.clientX, e.clientY);
    state.hoverGrid = pt;

    if (state.tool === 'interact') {
      const distSrc = Math.hypot(pt.x - state.source.x, pt.y - state.source.y);
      const distPrb = Math.hypot(pt.x - state.probe.x, pt.y - state.probe.y);
      if (distSrc < 18 && distSrc <= distPrb) {
        dragMode = 'source';
      } else {
        dragMode = 'probe';
        state.probe.x = pt.x;
        state.probe.y = pt.y;
      }
    } else {
      dragMode = 'paint';
      lastPaintPt = pt;
      paintDisc(pt.x, pt.y, state.brushRadius, state.tool);
      syncCoefficientsToSolvers();
      activeSolver().clearPower();
    }
    updateCursorReadout(pt);
    renderFrame(true);
  });

  viewportEl.addEventListener('pointermove', (e) => {
    const pt = clientToGrid(e.clientX, e.clientY);
    state.hoverGrid = pt;
    updateCursorReadout(pt);

    if (dragMode === 'probe') {
      state.probe.x = pt.x;
      state.probe.y = pt.y;
      renderFrame(true);
    } else if (dragMode === 'source') {
      state.source.x = pt.x;
      state.source.y = pt.y;
      rebuildSourceElements();
      activeSolver().clearPower();
      renderFrame(true);
    } else if (dragMode === 'paint' && state.tool !== 'interact' && lastPaintPt) {
      paintStroke(lastPaintPt, pt, state.tool);
      lastPaintPt = pt;
      renderFrame(false);
    }
  });

  const endDrag = () => {
    dragMode = 'none';
    lastPaintPt = null;
  };
  viewportEl.addEventListener('pointerup', endDrag);
  viewportEl.addEventListener('pointercancel', endDrag);
  viewportEl.addEventListener('pointerleave', () => {
    state.hoverGrid = null;
    updateCursorReadout(null);
  });

  // Handle crisp DPR resize
  function resizeCanvases(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = viewportEl.getBoundingClientRect();
    const w = Math.max(288, Math.round(rect.width * dpr));
    const h = Math.max(188, Math.round(rect.height * dpr));
    if (simCanvas.width !== w || simCanvas.height !== h) {
      simCanvas.width = w;
      simCanvas.height = h;
      hudCanvas.width = Math.round(rect.width);
      hudCanvas.height = Math.round(rect.height);
    }
  }
  const resizeObserver = new ResizeObserver(() => {
    resizeCanvases();
    renderFrame(false);
  });
  resizeObserver.observe(viewportEl);
  resizeCanvases();

  function renderFrame(updateAnalyzer: boolean): void {
    const solver = activeSolver();

    // 1. Render electromagnetic wave field
    const exposure = state.renderMode === 'power' ? 1.65 : 1.38;
    if (glEngine) {
      if (state.backend === 'webgl2') {
        glEngine.render(state.renderMode, exposure);
      } else {
        glEngine.render(state.renderMode, exposure, {
          ez: solver.getEzField(),
          power: solver.getPowerField(),
        });
      }
    } else if (canvas2dFallback) {
      canvas2dFallback.render(
        solver.getEzField(),
        solver.getPowerField(),
        materials,
        state.renderMode,
        exposure,
      );
    }

    // 2. Render crisp vector HUD overlay
    drawOverlayHud({
      ctx: hudCtx!,
      width: hudCanvas.width,
      height: hudCanvas.height,
      grid: state.grid,
      preset: state.preset,
      source: state.source,
      sourceElements: state.sourceElements,
      probe: state.probe,
      renderMode: state.renderMode,
      showAnnotations: state.showAnnotations,
      hoverGrid: state.hoverGrid,
      brushRadius: state.tool === 'interact' ? null : state.brushRadius,
      polarRadiusCells: POLAR_RADIUS_CELLS,
    });

    // 3. Probe telemetry + oscilloscope
    let ezNow = 0;
    let powNow = 0;
    if (solver === glEngine && glEngine) {
      const sample = glEngine.sampleGpuPoint(state.probe.x, state.probe.y);
      ezNow = sample.ez;
      powNow = sample.power;
    } else {
      ezNow = solver.sampleEz(state.probe.x, state.probe.y);
      powNow = solver.samplePower(state.probe.x, state.probe.y);
    }

    const pxM = (state.probe.x - state.grid.pml) * state.grid.dx;
    const pyM = (state.probe.y - state.grid.pml) * state.grid.dx;
    probePosBadge.textContent = `x=${pxM.toFixed(2)} m, y=${pyM.toFixed(2)} m`;
    metricEz.textContent = `${ezNow >= 0 ? '+' : ''}${ezNow.toFixed(3)}`;
    metricDb.textContent = `${powerToRelativeDb(powNow).toFixed(1)} dB`;
    drawOscilloscope(scopeCanvas, scopeHistory);

    // 4. Far-field Polar Pattern OR Vertical Slice Analyzer
    if (updateAnalyzer) {
      const powerField = solver.getPowerField();
      if (state.preset.analyzerMode === 'polar') {
        const polar = samplePolarPattern(
          powerField,
          state.grid,
          state.source.x,
          state.source.y,
          POLAR_RADIUS_CELLS,
        );
        analyzerBadgeEl.textContent = `Peak ${polar.peakAngleDeg >= 0 ? '+' : ''}${polar.peakAngleDeg}° · BW ${polar.beamwidth3DbDeg}°`;
        drawPolarAnalyzer(analyzerCanvas, polar, state.source.steerDeg);
      } else {
        const slice = sampleVerticalSlice(powerField, state.grid, state.probe.x);
        const probeYNorm = (state.probe.y - state.grid.pml) / (state.grid.ny - 2 * state.grid.pml);
        analyzerBadgeEl.textContent = `Peak ${slice.peakDb.toFixed(1)} dB`;
        drawSliceAnalyzer(analyzerCanvas, slice, probeYNorm);
      }
    }

    statStep.textContent = solver.stepCount.toLocaleString('en-US');
    if (lastMcs > 0) {
      statMcs.textContent = `${lastMcs.toFixed(0)} MC/s`;
    }
  }

  // Main animation loop
  function tick(): void {
    if (state.running) {
      const solver = activeSolver();
      const omegaDt = computeOmegaDt(state.source.freqGhz, state.grid.dx);
      const stepsThisFrame = state.backend === 'webgl2' ? STEPS_PER_FRAME_GPU : STEPS_PER_FRAME_CPU;

      const t0 = performance.now();
      for (let i = 0; i < stepsThisFrame; i++) {
        solver.step(state.sourceElements, omegaDt, state.source.waveform, POWER_BETA);
      }
      const ezSample =
        solver === glEngine && glEngine
          ? glEngine.sampleGpuPoint(state.probe.x, state.probe.y).ez
          : solver.sampleEz(state.probe.x, state.probe.y);
      const elapsed = performance.now() - t0;

      scopeHistory.push(ezSample);
      if (scopeHistory.length > SCOPE_HISTORY_LEN) scopeHistory.shift();

      accumComputeMs += elapsed;
      accumSteps += stepsThisFrame;
      if (accumSteps >= 48) {
        const cells = state.grid.nx * state.grid.ny;
        lastMcs = (cells * accumSteps) / (Math.max(accumComputeMs, 0.1) / 1000) / 1e6;
        accumComputeMs = 0;
        accumSteps = 0;
      }

      frameCounter++;
      renderFrame(frameCounter % 5 === 0);
    }
    requestAnimationFrame(tick);
  }

  // Expose minimal inspection API for Playwright QA & demo recording
  (window as unknown as Record<string, unknown>).__wavebench = {
    loadPreset,
    setSteerDeg(deg: number) {
      state.source.steerDeg = deg;
      rebuildSourceElements();
      activeSolver().clearPower();
      updateControlsUI();
      if (!state.running) {
        clearAllSolvers();
        prewarmSimulation(PREWARM_STEPS[state.presetId]);
        renderFrame(true);
      }
    },
    setRenderMode(mode: RenderMode) {
      state.renderMode = mode;
      updateControlsUI();
      renderFrame(true);
    },
    setBackend(b: SolverBackend) {
      if (b === 'webgl2' && !glEngine) return;
      if (b === 'wasm' && !wasmSolver) return;
      state.backend = b;
      clearAllSolvers();
      prewarmSimulation(PREWARM_STEPS[state.presetId]);
      updateControlsUI();
      renderFrame(true);
    },
    setRunning(r: boolean) {
      state.running = r;
      updateControlsUI();
    },
    advance(steps: number) {
      const solver = activeSolver();
      const omegaDt = computeOmegaDt(state.source.freqGhz, state.grid.dx);
      for (let i = 0; i < steps; i++) {
        solver.step(state.sourceElements, omegaDt, state.source.waveform, POWER_BETA);
      }
      const ez =
        solver === glEngine && glEngine
          ? glEngine.sampleGpuPoint(state.probe.x, state.probe.y).ez
          : solver.sampleEz(state.probe.x, state.probe.y);
      scopeHistory.push(ez);
      if (scopeHistory.length > SCOPE_HISTORY_LEN) scopeHistory.shift();
      renderFrame(true);
    },
    getState() {
      return {
        presetId: state.presetId,
        backend: state.backend,
        renderMode: state.renderMode,
        stepCount: activeSolver().stepCount,
        mcs: lastMcs,
      };
    },
  };

  loadPreset('phased-array');
  requestAnimationFrame(tick);
}

boot().catch((err) => {
  console.error('WaveBench initialization failed:', err);
});
