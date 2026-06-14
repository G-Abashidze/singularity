# SINGULARITY

An interactive, scientifically grounded black hole in your browser — GPU-raymarched
Schwarzschild geodesics, a relativistic accretion disk, gravitationally lensed
stars, a traversable wormhole, a time-dilation lab, and one easter egg you'll
find by doing the thing you were told not to do.

**Run it:** open `index.html` directly in a current Chrome / Edge / Firefox
(WebGL2 required), or serve it with `npx serve .`. No build step, no
dependencies, no assets — every star, nebula, and sound is procedural.

---

## Controls

| Input | Action |
|---|---|
| **drag** | orbit the hole (inertial) |
| **scroll / pinch** | dolly in & out (clamped at 1.2 r_s) |
| **F** | ship mode — 6-DoF free flight |
| **W A S D / Q E** | ship translation (forward/strafe/vertical) |
| **mouse drag** (ship) | look |
| **Shift** | boost (speed capped at 0.95c — watch the sky aberrate) |
| **T** | arm throw mode: drag to aim, drag distance sets power; release launches an asteroid, **Shift-release** a small star |
| **G** | launch the time-dilation probe (panel with OBSERVER τ vs PROBE τ) |
| **H** | toggle HUD |
| **M** | mute |
| **Esc** | close cards / disarm throw |
| **ⓘ markers** | physics explainers (photon sphere, ISCO, horizon, lensing, wormhole) |
| **PARAMETERS panel** (right edge) | mass, spin, disk, stars, bloom, FOV, time scale, quality, render scale, volume |

Fly the ship into the spherical anomaly off to the side to transit to another
galaxy (it works in both directions). Crossing the event horizon in ship mode
does not end the way physics says it should — someone left a message in there.

## Quality

Presets ULTRA / HIGH / MEDIUM / LOW control geodesic integration steps
(384/192/96/48), disk sub-sampling, fBm octaves, bloom depth, and star counts.
On first load the app reads the GPU string and starts integrated/software GPUs
at LOW with a capped device-pixel-ratio, so it is immediately interactive
instead of a slideshow; discrete GPUs start at ULTRA. The renderer then
measures frame time and auto-adjusts an internal render scale (0.5–1.0),
dropping a preset tier if pinned at the floor — a discrete GPU holds 60 fps at
1080p ULTRA. ULTRA and HIGH render identically to the reference; LOW/MEDIUM
trade fine filament detail for frame rate (the silhouette, photon ring,
Doppler asymmetry, and lensing are unchanged). The loop pauses when the tab is
hidden, survives WebGL context loss, and honors `prefers-reduced-motion` (no
idle drift, grain, or HUD glitches). On touch devices: one-finger orbit, pinch
dolly, MEDIUM preset.

## The physics behind it

Everything you see derives from the Schwarzschild metric in geometric units
(G = c = 1, r_s = 1):

- **Lensing.** Each pixel's ray is reduced to the photon's orbital plane and
  integrated through the Binet equation `u″ = −u + (3/2) r_s u²` (u = 1/r)
  with RK4 and adaptive steps. Rays that pass close to the photon sphere
  (r = 1.5 r_s) wrap around the hole — that's why the disk appears above and
  below the shadow, why the sky smears into an Einstein ring, and why a thin
  photon ring hugs the shadow at impact parameter b = (3√3/2) r_s. Far-field
  rays skip the integrator and use a deflection lookup table baked at load
  time (you watched it happen on the boot screen).
- **The disk.** Gas on Keplerian orbits — Ω ∝ r^(−3/2), already 0.5c at the
  inner edge (the ISCO, 3 r_s, moving inward if you add spin). Emission is a
  blackbody ramp in temperature, multiplied by relativistic beaming
  `(δ·g)^3.5`: the Doppler factor δ brightens and blue-shifts the approaching
  side, and gravitational redshift `g = √(1−r_s/r)` reddens everything near
  the hole. The bright/dim asymmetry you see is the real δ, not paint.
- **Lensed stars.** Thousands of stars on orbits around the hole are drawn
  twice each through the weak-field point-mass lens equation
  `θ± = ½(β ± √(β²+4θ_E²))` — watch a star pass behind the shadow and split
  into a bright primary and a faint counter-image that merge into a ring on
  perfect alignment.
- **Time dilation.** The probe's clock runs at dτ/dt = √(1−r_s/r) hovering or
  √(1−1.5 r_s/r) on a circular orbit; its beacon blinks in *its own* proper
  time and redshifts toward deep red, freezing as it approaches the horizon.
  Every HUD number — distances in r_s and km, orbital/escape velocity, your
  own dτ/dt — is computed from the same formulas, live.
- **Honest approximations.** Spin is visualized (asymmetric photon ring,
  inward ISCO, frame-drag swirl), not full Kerr; thrown objects use a
  first-order post-Newtonian integrator with a tidal-gradient (∝ 1/r³)
  disruption model; the wormhole is a portal with rim deflection, not an
  integrated Ellis metric; ship speed is scaled ×6 for navigability while
  the telemetry reads true v/c. Details in `docs/PHYSICS.md`.

## Structure

```
index.html          boot screen, HUD skeleton, parameter panel, script order
css/style.css       instrument styling (mono telemetry, cyan accent, scanlines)
js/state.js         constants, presets, live state, debug params
js/math.js          vec3/quaternion helpers
js/physics.js       Schwarzschild observables, Kerr ISCO, 1PN, deflection-LUT bake
js/shaders-core.js  the geodesic raymarcher GLSL (commented derivations)
js/shaders-fx.js    lensed impostors, bloom, composite, tesseract GLSL
js/renderer.js      WebGL2 pipeline (HDR targets, passes, bloom chain)
js/audio.js         procedural Web Audio (drone, ticks, shimmer, whoosh)
js/camera.js        orbit + 6-DoF ship rigs
js/objects.js       thrown bodies, tidal shredding, hot spots, probe
js/scenes.js        wormhole transit + tesseract state machines, Morse
js/hud.js           boot log, telemetry, markers, cards, panel
js/main.js          orchestration, input, sim loop, auto quality
docs/               physics derivations, architecture, testing notes
```

Boot is gated behind `[ INITIATE ]` — that click also unlocks the Web Audio
graph (browsers require a gesture). All audio is synthesized: detuned
oscillator drones through a feedback-delay cathedral, a 1.25 s navigation
tick, proximity-driven sub bass, a shimmer near the wormhole, and a pitch-drop
whoosh on transit.
