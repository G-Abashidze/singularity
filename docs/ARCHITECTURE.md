# ARCHITECTURE — module map and render pipeline

Plain scripts sharing globals (file:// constraint — no ES modules). Load order in
index.html matters: `state → math → physics → shaders-core → shaders-fx → audio →
camera → objects → scenes → hud → renderer → main`.

## Globals by file

| File | Exports (globals) | Role |
|---|---|---|
| js/state.js | `CONST`, `QUALITY_PRESETS`, `STATE` | All tunables + live state + URL debug params (`STATE.debug`) + window error capture |
| js/math.js | `V3`, `QUAT`, `MU`, `makeRNG` | Array-vec3 helpers, quaternions, deterministic RNG |
| js/physics.js | `PHYS` | Exact Schwarzschild observables for HUD, Kerr ISCO (Bardeen), 1PN acceleration, **deflection-LUT bake** (chunked, drives boot progress), CPU blackbody |
| js/shaders-core.js | `SHADERS` (fsqVS, common, sky, raymarchFS) | The geodesic raymarcher GLSL (see PHYSICS.md) |
| js/shaders-fx.js | adds to `SHADERS` (lensChunk, starVS, particleVS, pointFS, brightFS, downFS, upFS, compositeFS, tesseractFS) | Impostor lensing, bloom, composite, tesseract |
| js/audio.js | `AudioEngine` | Procedural Web Audio graph (built on INITIATE click only) |
| js/camera.js | `CameraRig` | Orbit (inertia, idle drift, dolly clamp 1.2 r_s) + 6-DoF ship (quat, vel in units of c, cap 0.95) + project()/screenRay() |
| js/objects.js | `ObjectSystem` | Thrown bodies (RK4 over 1PN), tidal stretch→shred→debris, disk hot spots (8 vec4 uniform slots), time-dilation probe, per-frame particle vertex packing with near/far split |
| js/scenes.js | `SceneDirector`, `buildMorse` | Wormhole transit state machine (universe swap at apex), horizon→tesseract→eject state machine, Morse "STAY" timeline |
| js/hud.js | `HUD`, `AI_LINES`, `INFO_CARDS` | Boot log/tasks, telemetry (10 Hz), markers + cards, param panel binding, probe panel, aim overlay, AI log, glitch |
| js/renderer.js | `Renderer` | WebGL2 pipeline below |
| js/main.js | (IIFE) | Boot sequencing, input routing, frame assembly, sim loop, quality manager, lifecycle |

## Render pipeline (per frame, renderer.renderFrame)

```
1. starLayer FBO   ← stars program (orbital elements → Kepler position →
   (RGBA16F, scaled)   thin-lens double images, additive) + "far" particles
2. sceneHDR FBO    ← raymarch fullscreen pass
                      samples: uLUT (deflection), uStarLayer (composited with
                      per-ray background transmittance bgT)
3. sceneHDR        +← "near" particles (closer than the hole), additive
4. bloom           ← brightFS threshold → down[] dual-filter chain →
                      up[] accumulate (up[i] = upsample(up[i+1]) + down[i])
5. canvas          ← compositeFS: transit streaks → CA (annulus around
                      photon ring, uBHScreen/uRingRadius from CPU) → bloom add
                      → ACES → vignette → grain → uFade
```
Tesseract mode replaces 1–3 with a single `tesseractFS` raymarched lattice pass.

- All intermediate targets are RGBA16F (requires `EXT_color_buffer_float`;
  RGBA8 LDR fallback with lowered bloom threshold if missing).
- Internal targets sized canvas×`STATE.renderScale` (0.5–1.0, auto-managed);
  composite upscales to canvas. Targets reallocate on size/scale/mips change
  (`ensureTargets`), throttled by the quality manager cadence.
- Particle buffer: 4096 emitters × 2 image-vertices × 9 floats
  (aPos3, aColor4, aMeta2 = size, imageIdx), `bufferSubData` each frame.
  Near block first, far block second; draw ranges via frame fields.
- Shader compile: all 8 programs linked up-front; KHR_parallel_shader_compile
  polled for real boot progress.

## Frame data contract (main.buildFrame → renderer)

`{scene, time, camPos, basis(3x3 col-major right/up/back), tanHalfFov, shipBeta,
spin, diskInner(ISCO(a)), diskOuter, diskBrightness(×1+flash), diskTemp,
diskDensity, beamExp, maxSteps, useLUT, universe, wormPos, wormR,
hotSpots(Float32Array 32), renderScale, bloomMips, bloomStrength, grain,
bhScreen(uv, y-up), ringRadius(uv y-normalized), caStrength, transit, fade,
morse, morsePos, near/farParticleOffset/Count}`

## State machines (scenes.js)

- **Wormhole**: `transitDir 0→1` when ship enters r < 0.75·WORM_R of the anomaly;
  `STATE.transit` ramps 0→1 (0.8 s) → at apex: `STATE.universe = 1−universe`,
  camera teleported through the throat, outward velocity → ramps down (1.1 s).
  Symmetric in both universes (the anomaly exists at the same coords).
- **Tesseract**: ship r < 1.06 → fadein (1.1 s, STATE.fade→1) → mode='tesseract',
  camera placed in lattice → inside (fade back, Morse drives uMorse; auto-eject
  at 20 s or [ EJECT ]) → fadeout → ship repositioned at [2.2,1.4,7.5], fade in.

## Quality manager (main.js)

frameEMA-driven, every 0.6 s when `STATE.autoScale`: >17.5 ms → scale −0.07;
<13 ms → scale +0.04 (0.5–1.0). Pinned at 0.5 for 4 cycles → drop tier
ULTRA→HIGH→MEDIUM, reset scale 0.75. Presets: steps 384/192/96 (shader stepMul
rescales h by 384/maxSteps), bloom mips 6/5/4, LUT always on. Touch devices
start at MEDIUM. Loop pauses on `visibilitychange`; context-lost sets a flag,
restore recompiles programs and re-uploads LUT/stars.

## DOM contract

hud.js `el(id)` targets must exist in index.html. Current id list: boot,
boot-log, initiate, hud, hud-title, t-dist, t-rs, t-dil, t-vc, t-vorb, t-vesc,
t-obs, t-mission, t-fps, t-quality, t-mode, reticle, cockpit, ship-speed,
velvec, ai-log, markers, info-card, card-title, card-body, card-close,
probe-panel, p-obs, p-tau, p-ratio, p-r, p-regime, s-probe-r(-v), eject, panel,
panel-toggle, panel-body, s-mass(-v), s-spin(-v), s-bright(-v), s-temp(-v),
s-dens(-v), s-stars(-v), s-bloom(-v), s-fov(-v), s-tscale(-v), s-scale(-v),
c-auto, c-lut, sel-quality, s-volume(-v), btn-throw, btn-probe, aim, scanlines,
err-overlay, view.
