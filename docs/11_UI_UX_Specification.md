# 11 — UI/UX & Holographic Visual Specification

## 1. Visual Identity & Design Tokens

HOLO AI embodies a **high-contrast cybernetic hologram aesthetic** inspired by JARVIS spatial telemetry combined with a stylized Japanese anime VRM focal character.

| Token | Value | Usage |
| :--- | :--- | :--- |
| `--holo-bg-void` | `#040811` (Standard) / `#000000` (Hardware OLED/Fan) | Deep backdrop ensuring luminous cyan contrast |
| `--holo-cyan-primary` | `#00F0FF` | Primary glow, active rings, rim-light shader, HUD borders |
| `--holo-blue-deep` | `#0077FF` | Secondary volumetric gradients, orbital arcs, depth fog |
| `--holo-amber-warn` | `#FFB800` | Tool confirmation prompts, listening/processing accents |
| `--holo-crimson-alert` | `#FF3B5C` | Barge-in stop indicator, permission warnings, errors |
| `--holo-panel-glass` | `rgba(6, 18, 36, 0.58)` + `backdrop-filter: blur(12px)` | Floating dashboard panels (with `1px solid rgba(0, 240, 255, 0.28)`) |
| `--font-display` | `Orbitron` / `Rajdhani` (monospace numerals) | Circular HUD labels, clock, KPI readouts |
| `--font-body` | `Inter` / system UI sans | Readable chat transcripts, memory editor, settings |

---

## 2. Spatial Viewport Layout (Standard 2D Desktop)

```
+--------------------------------------------------------------------------+
| [HOLO AI ● READY]   [Clock: 07:30] [Voice: VAD] [Cam: OFF]   [Display]⚙ |
+-------------------+----------------------------------+-------------------+
|                   |                                  |                   |
|  LEFT HUD ZONE    |         CENTER STAGE             |  RIGHT HUD ZONE   |
|  - Weather Card   |   [3D Anime VRM Avatar]          |  - Project KPI    |
|  - Calendar Next  |   - Fresnel Cyan Rim Shader      |  - Analytics Chart|
|  - Notifications  |   - Scanline / Alpha Pulse       |  - Memory Hits    |
|                   |   - Rotating Circular Base Rings |                   |
|                   |   - Ambient GPU Particles        |                   |
+-------------------+----------------------------------+-------------------+
|  [Mic Waveform]  [ Type command or ask HOLO... (Cmd+K) ]  [Send] [Mute]  |
+--------------------------------------------------------------------------+
```

### Key UX Rules
1. **Center-Stage Clarity**: The anime avatar occupies the central 40% vertical corridor with floating panels anchored cleanly to outer peripheral zones so UI cards never obscure the character's face or lip-sync.
2. **Focus & Collapse**: Panels auto-dim to 45% opacity when idle and brighten to 100% on hover, pinch-focus, or AI mention. Users can toggle **Zen Hologram Mode** (`H` shortcut) to hide all text chrome except the avatar, rings, and subtitles.
3. **Subtlety in Motion**: Post-processing bloom (`UnrealBloomPass` / `@react-three/postprocessing` `Bloom`) is clamped below `0.45` intensity on a selective luminance threshold (`> 0.85`) so anime facial features stay crisp and readable rather than washed out.

---

## 3. Holographic Shader & Avatar Visual States

| Avatar FSM State | Visual & Animation Behavior |
| :--- | :--- |
| `BOOTING` | Vertical holographic scanline materialization (`progress 0 -> 1`), expanding base ring, particle burst. |
| `IDLE` | Slow breathing cycle, randomized blinking (every 2.5–5.5 s), subtle cursor/camera gaze follow, slow cyan base-ring rotation. |
| `LISTENING` | Avatar leans/tilts head slightly forward (~4°), iris/ring glow shifts toward bright cyan `#00F0FF`, concentric audio-reactive ring pulses with mic RMS. |
| `THINKING` | Gaze drifts upward-right briefly, orbital HUD ring accelerates, subtle floating telemetry dots orbit pedestal. |
| `SPEAKING` | Lip-sync visemes (`aa`, `ih`, `ou`, `ee`, `oh`) driven at 60 FPS by audio analyser; facial preset interpolates to AI emotion tag (`happy`, `surprised`, `relaxed`). |
| `REACTING` | Brief micro-nod or hand/upper-body reaction to user gesture (`PINCH`, `SWIPE`) before returning to `IDLE`. |
| `SLEEP` | Dimmed shader opacity (0.45), eyelids closed (`blink = 1.0`), slow minimal particle drift. |

---

## 4. Future Hardware Display Profiles (Software-Simulated in M1/M10)

`DisplayProfileManager` switches Three.js camera/render targets cleanly:
1. **`STANDARD_2D`**: Full dark HUD + interactive floating panels + free orbit camera.
2. **`PEPPERS_GHOST_QUAD`**: Pure `#000000` background; splits viewport into 4 orthographic/perspective cameras arranged top/bottom/left/right rotated 0°, 180°, 90°, 270° (with horizontal flip toggle for acrylic pyramid reflection).
3. **`TRANSPARENT_OLED`**: Pure `#000000` background (renders transparent on OLED panels), hides opaque glass card fills in favor of crisp luminous `#00F0FF` wireframe borders.
4. **`HOLO_FAN_POLAR`**: Pure `#000000` background, circular aperture mask (`border-radius: 50%` vignette), elevated rim contrast so the anime silhouette reads clearly on spinning LED blades.

---

## 5. Accessibility & Ergonomics

- **Reduced Motion Mode**: Disables continuous ring spin, glitch pulses, and particle turbulence while preserving clear avatar state indicators.
- **Always-On Subtitle Strip**: Optional high-contrast captions for all TTS output.
- **Full Keyboard Fallback**: Every gesture and voice action has a keyboard shortcut (`Space` push-to-talk, `Esc` barge-in interrupt, `Cmd+K` command palette, `1-4` display profile preview).
