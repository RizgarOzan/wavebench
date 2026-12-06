# WaveBench — Design Specification

## 1. Concept, Audience, and Feeling
- **One-sentence concept:** WaveBench is an interactive 2D Maxwell's equations (FDTD) electromagnetic wave and RF propagation laboratory that runs live in the browser via WebGL2 float-texture GPGPU shaders and a compiled WebAssembly kernel.
- **Audience:** RF/telecom engineers, systems and graphics engineers, physics students, and curious technical builders who want to see real wave physics (5G phased-array beam steering, Wi-Fi concrete wall attenuation, dielectric focusing, diffraction) respond immediately to direct manipulation.
- **The single feeling:** Stepping up to a calibrated Rohde & Schwarz / Braun laboratory bench — crisp, tactile, quiet, physically honest, zero marketing noise.

## 2. Art Direction
- **Named direction:** **Anodized Lab Bench (Braun Atelier / Rohde & Schwarz Precision Chassis)**.
- **Core visual thesis:** The electromagnetic chamber is the singular dramatic focal point. Everything around it behaves like machined anodized aluminum and laser-etched technical silkscreen: matte cool-grey surfaces, 1px hairline dividers, tabular monospace readouts, and functional color used strictly to encode state or physical material.
- **What we refuse to do:**
  - No marketing hero, no landing page pitch, no feature card grid, no fake testimonials or logos. The user lands straight into the live laboratory.
  - No neon-on-black "cyber" chrome, no purple/violet gradients, no glowing blobs, no glassmorphism blur overlays.
  - No generic Inter/Roboto/Space Grotesk/Playfair defaults.
  - No emojis in UI chrome, no tracked-out ALL-CAPS eyebrow labels above every heading, no decorative arrows (`→`) on buttons, no rounded-2xl SaaS cards with soft drop shadows.

## 3. Color System (OKLCH + Hex Tokens)
| Token | Hex | OKLCH | Role |
|---|---|---|---|
| `--chassis` | `#E6EAEE` | `oklch(0.935 0.008 240)` | Outer aluminum bench frame & header strip |
| `--surface` | `#F4F6F8` | `oklch(0.972 0.004 240)` | Recessed control panels and readout wells |
| `--surface-raised` | `#FFFFFF` | `oklch(1.000 0 0)` | Active segmented control & crisp instrument cards |
| `--border` | `#C5CDD6` | `oklch(0.842 0.015 245)` | Structural 1px machined hairlines |
| `--border-strong` | `#8F9BA8` | `oklch(0.680 0.020 245)` | Focused/active borders and scale tick marks |
| `--ink` | `#11161C` | `oklch(0.195 0.015 250)` | Primary text & active labels (contrast ≥ 13:1 on `--surface`) |
| `--ink-muted` | `#475361` | `oklch(0.435 0.022 250)` | Secondary labels & units (contrast ≥ 6.4:1 on `--surface`) |
| `--accent` | `#0050C8` | `oklch(0.470 0.190 258)` | Active tool, selected preset, focus ring (contrast ≥ 6.8:1 on white) |
| `--accent-soft` | `#DCE8FA` | `oklch(0.925 0.032 255)` | Subtle active state fill |
| `--copper` | `#B45309` | `oklch(0.555 0.145 58)` | Copper (PEC conductor) swatch & RF probe marker |
| `--chamber-bg` | `#0D1218` | `oklch(0.175 0.016 250)` | Recessed dark chamber bezel for high-dynamic-range wave plots |
| `--danger` | `#B91C1C` | `oklch(0.480 0.185 27)` | Warning / clear / boundary clip indicator |

## 4. Typography System
- **Families (self-hosted via `@fontsource`):**
  - UI & Headings: `IBM Plex Sans` (weights 400, 500, 600) — industrial precision, clear numerals, unmistakable technical character.
  - Telemetry & Physics Readouts: `IBM Plex Mono` (weights 400, 500, 600) with `font-variant-numeric: tabular-nums`.
- **Modular scale (ratio 1.25, 4/8px spacing grid):**
  - Wordmark / Instrument Title: `clamp(1.05rem, 1.2vw, 1.2rem)` (600, tight tracking `-0.02em`)
  - Panel Section Heading: `0.875rem` (14px, 600, sentence case — no all-caps eyebrows)
  - Control Label / Body: `0.8125rem` (13px, 400–500)
  - Numeric Readout Primary (dBm / GHz / MC/s): `1.125rem` (18px, mono 600)
  - Micro Scale & Axis Ticks: `0.75rem` (12px, mono 400, contrast ≥ 4.5:1)

## 5. Layout Architecture
- **Desktop (`1440×900`):** Full-viewport laboratory workbench (`100dvh`, zero page scroll lock-in on desktop while staying cleanly scrollable on small viewports).
  ```
  +-------------------------------------------------------------------------+
  | WaveBench | [5G Array][Wi-Fi Flat][Lens][Double Slit][Waveguide] | Run  |
  +---------------------------------------------------+---------------------+
  |                                                   | Experiment Controls |
  |                                                   |  Freq / Beam Angle  |
  |             LIVE 2D FDTD WAVE CHAMBER             |  Display / Backend  |
  |          (WebGL2 RGBA32F / WASM / JS)             +---------------------+
  |      Draggable Source & RF Probe, Scale Bar,      | Material Brush      |
  |       Direct Wall Painting, Colorbar Legend       |  Probe/PEC/Conc/... |
  |                                                   +---------------------+
  |                                                   | RF Probe Scope      |
  |                                                   |  Ez(t) + dBm RMS    |
  |                                                   +---------------------+
  |                                                   | Polar / Slice Plot  |
  +---------------------------------------------------+---------------------+
  | Solver: WebGL2 RGBA32F | 320×220 | dx=1.0cm | CFL=0.70 | 412 MC/s       |
  +-------------------------------------------------------------------------+
  ```
- **Tablet (`768px`) & Mobile (`390px`):** Single-column stacked bench: compact top preset switcher, square/4:3 interactive wave chamber (touch-draggable probe & brush), followed by crisp control modules with ≥44px touch targets and zero horizontal overflow.

## 6. Motion & Accessibility
- **Signature motion:** The live physical wave field itself (60 FPS Maxwell PDE evolution) paired with immediate oscilloscope and polar beam response as the user drags the beam-steering angle or moves the Wi-Fi router.
- **UI micro-interactions:** 150ms cubic-bezier `(0.2, 0.8, 0.2, 1)` press/toggle transitions on segmented controls; zero scroll-triggered fade-ins, zero hover tilt/bounce gimmicks.
- **Reduced motion (`prefers-reduced-motion: reduce`):** Loads a deterministic pre-propagated 260-step snapshot of the active experiment so the wave physics is immediately visible and legible without continuous animation; users can click `Step +10` or `Run` explicitly.
- **Accessibility:** Semantic landmarks, keyboard shortcuts (`Space`, `R`, `1–5`), visible 2px cobalt focus outlines, explicit labels for all range inputs and radio groups, WCAG AA contrast verified with `axe-core`.
