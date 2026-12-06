# WaveBench

[![CI](https://github.com/RizgarOzan/wavebench/actions/workflows/ci.yml/badge.svg)](https://github.com/RizgarOzan/wavebench/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-0b7285)](https://rizgarozan.github.io/wavebench/)

Interactive 2D TMz Maxwell's equations (FDTD) electromagnetic wave and RF propagation workbench running in the browser on WebGL2 `RGBA32F` ping-pong shaders and a 2.10 KB compiled WebAssembly kernel.

**[Launch interactive workbench →](https://rizgarozan.github.io/wavebench/)**

**Measured result (`npm run bench`, Node v24.22.1):** On the default `320x220` grid (70,400 cells, 16-cell Berenger PML), the 2.10 KB WebAssembly FDTD kernel sustains **159.7 MC/s** (**2.06x** faster than the TypeScript `Float32Array` solver, max `|ΔEz| = 3.17e-7`), with **87.1 dB** PML boundary reflection suppression, **0.82%** vacuum wave-speed error against `c0`, and **7/7** numerical physics tests passing.

![WaveBench live demo: 5G phased-array beam steering and 2.4 GHz Wi-Fi apartment propagation](docs/demo.gif)

## Problem

Interactive electromagnetic wave simulators on the web usually fall into one of two failure modes: either they approximate wave physics with ray optics or non-physical ripple animations, or they lock real Finite-Difference Time-Domain (FDTD) solvers behind offline Python/MATLAB batch scripts that take minutes per parameter tweak.

WaveBench runs an exact staggered Yee-grid 2D TMz FDTD solver live at interactive frame rates in a browser, exposing real-time RF diagnostics (draggable time-domain probe oscilloscope, far-field polar + azimuth gain pattern, and vertical detector cross-sections) alongside direct wall painting with physical materials.

## How It Works

### Discretized Maxwell PDE (2D TMz + Berenger Split-Field PML)

WaveBench solves the transverse magnetic (`Ez, Hx, Hy`) Maxwell system on a staggered Yee lattice at Courant number `S = c0 * dt / dx = 0.70` (`< 1/sqrt(2)`):

- **Split-field Berenger PML (`Ez = Ezx + Ezy`):** 16 cells of cubic-graded matched absorbing boundary on all four edges (`target R0 = 1e-7`), keeping the visible `288x188` chamber free of artificial boundary reflections.
- **Inhomogeneous lossy materials:** Per-cell relative permittivity (`εr`) and conductivity (`σ` in S/m) precomputed into 8 update coefficient arrays (`cax, cbx, cay, cby, dax, dbx, day, dby`): Copper PEC (`Ez = 0`), Reinforced Concrete (`εr = 4.5, σ = 0.08 S/m`), Drywall (`εr = 2.4, σ = 0.015 S/m`), Lossless Glass (`εr = 4.0, n = 2.0`), and Carbon RF Absorber (`εr = 1.2, σ = 0.45 S/m`).
- **Three interchangeable compute backends sharing identical update coefficients:**
  1. **WebGL2 GPGPU (`src/sim/webglSolver.ts`):** Two-pass `RGBA32F` floating-point ping-pong compute pipeline using Multiple Render Targets (`fieldTex` + `auxTex`) for zero-copy GPU field stepping, exponential power averaging `<Ez^2>`, and multi-colormap rendering (`E-field`, `dB Power` with 6 dB iso-contours, and light `Plate` mode).
  2. **WebAssembly (`wasm/fdtd.ts` -> `public/wasm/fdtd.wasm`, 2.10 KB):** AssemblyScript kernel operating directly on flat linear memory `StaticArray<f32>` buffers with zero per-step allocations.
  3. **TypeScript Reference (`src/sim/jsSolver.ts`):** Pure `Float32Array` reference implementation used for cross-backend numerical verification and benchmarking.

### Built-in Presets

- **5G Phased Array Beamformer (3.5 GHz):** 8-element uniform linear array (`λ/2` spacing) with a quarter-wave copper backplane, electronic phase-shift steering (`-55°` to `+55°`), and live dual Polar + Cartesian Gain (dB) radiation plot.
- **2.4 GHz Wi-Fi Apartment:** Two-bedroom floorplan with reinforced concrete structural walls, concrete pillar, drywall partitions, glass balcony opening, and metal kitchen block. Drag the transmitter across rooms to inspect dB coverage shadows.
- **Biconvex Dielectric Lens (10 GHz):** Plane wavefront refracting through a lossless `n = 2.0` glass lens, visibly contracting wavelength by `2x` inside the glass and focusing onto the probe plane.
- **Double-Slit Diffraction (6 GHz):** Coherent line source illuminating twin PEC apertures (`d = 3.5λ`), plotting constructive/destructive interference fringes along the detector column.
- **Copper Waveguide Splitter (8 GHz):** Hollow metallic Y-junction divider with a dielectric phase-delay post in the lower output arm.

## Screenshots

| 5G Phased Array (`+22°`, Dual Polar + Gain) | 2.4 GHz Wi-Fi Floorplan (`dB Power`) |
|---|---|
| ![5G Phased Array](docs/phased-array.png) | ![Wi-Fi Floorplan](docs/wifi-apartment.png) |

| Biconvex Dielectric Lens (`10 GHz`, Optical Plate View) |
|---|
| ![Dielectric Lens](docs/lens-plate.png) |

## Measured Results

Exact output of `npm run bench`:

```text
WaveBench 2D TMz FDTD Solver Benchmark & Physics Verification
Node v24.22.1 | WASM kernel: 2.10 KB

| Grid | Cells | JS (ms/step) | WASM (ms/step) | JS (MC/s) | WASM (MC/s) | Speedup | Max |ΔEz| |
|---|---:|---:|---:|---:|---:|---:|---:|
| 160x110 | 17,600 | 0.243 | 0.099 | 72.3 | 178.0 | 2.46x | 5.29e-7 |
| 320x220 | 70,400 | 0.908 | 0.441 | 77.5 | 159.7 | 2.06x | 3.17e-7 |
| 480x330 | 158,400 | 2.102 | 0.894 | 75.4 | 177.2 | 2.35x | 2.68e-7 |

Physical Validation (exact 2D TMz Maxwell PDE checks):
- Berenger 16-cell PML reflection suppression: 87.1 dB
- Vacuum group velocity error vs c0:           0.82%
- Glass slab (epsR=4.0) measured index n:      2.030 (exact: 2.000)
- 8-el 5G ULA beam peak (target +25 deg):     +27.0 deg
```

Exact output of `npm test`:

```text
 ✓ tests/fdtd.test.ts (7 tests) 1252ms
   ✓ WaveBench 2D TMz FDTD Physics & Solvers > enforces CFL stability with bounded energy and zero NaN/Inf over 500 steps
   ✓ WaveBench 2D TMz FDTD Physics & Solvers > propagates a vacuum pulse at theoretical speed c0 within < 2% dispersion error
   ✓ WaveBench 2D TMz FDTD Physics & Solvers > Berenger 16-cell PML suppresses boundary reflections by > 45 dB vs bare wall
   ✓ WaveBench 2D TMz FDTD Physics & Solvers > Copper (PEC) reflects incident wave with |R| > 0.90 and inverted phase (pi rad)
   ✓ WaveBench 2D TMz FDTD Physics & Solvers > contracts wavelength by sqrt(epsR) = 2.0 inside a dielectric glass slab (epsR = 4.0)
   ✓ WaveBench 2D TMz FDTD Physics & Solvers > steers the 8-element 5G phased array main lobe to +25 deg within +/- 3.5 deg
   ✓ WaveBench 2D TMz FDTD Physics & Solvers > WASM FDTD kernel matches JS reference solver to < 1e-5 max abs error on inhomogeneous Wi-Fi scene

 Test Files  1 passed (1)
      Tests  7 passed (7)
```

Browser verification (headless Chromium with Playwright + `axe-core` across `1440x900`, `768x1024`, `390x844`):

- Console errors: `0` | Page errors: `0`
- Horizontal overflow: `0 px` across all tested viewports (`1440x900` fits in `900 px` with `0 px` vertical overflow)
- `axe-core` WCAG 2.2 AA violations: `0`
- `prefers-reduced-motion: reduce`: pauses live animation automatically on a pre-propagated steady-state wave frame

## Run Locally

Requires Node.js 20+.

```bash
npm install
npm run dev
```

Build, test, and benchmark commands:

```bash
npm run build      # Compiles wasm/fdtd.ts -> public/wasm/fdtd.wasm, type-checks, bundles dist/
npm test           # Runs 7 numerical physics & WASM-vs-JS equivalence tests
npm run bench      # Runs JS vs WASM throughput benchmark and prints physical accuracy metrics
npm run preview    # Serves production dist/ locally
```

Keyboard shortcuts in the workbench: `Space` run/pause, `R` reset field, `1`–`5` switch presets.

## Known Limitations

- **2D scalar TMz model:** Models cylindrical wave spreading (`1/sqrt(r)`) and single vertical polarization (`Ez`), not full 3D spherical attenuation (`1/r`), floor/ceiling reflections, or depolarization.
- **No GPU benchmark in Node CLI:** `npm run bench` measures JS and WASM on CPU; WebGL2 GPU throughput depends on host GPU/driver and is reported live in the browser telemetry footer (under headless SwiftShader software rendering, WASM outperforms WebGL2).
- **Fixed grid dimensions:** The chamber resolution is fixed at `320x220` (`288x188` interior + 16 PML) for predictable 60 FPS frame budgets; changing grid dimensions currently requires editing `GRID` in `src/main.ts`.
- **Single-frequency material parameters:** Material `εr` and `σ` are treated as non-dispersive constants over each preset's frequency slider range rather than frequency-dependent Debye/Drude models.
