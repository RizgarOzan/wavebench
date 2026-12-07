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

## More

Architecture, design notes, full measurements and everything else: **[docs/DETAILS.md](docs/DETAILS.md)**.
