# SINGULARITY — project instructions for Claude

Interactive black-hole visualization (Interstellar-style Gargantua): GPU-raymarched
Schwarzschild geodesics, relativistic accretion disk, wormhole, tesseract easter egg,
sci-fi HUD, procedural audio. **Pure front-end, zero dependencies, no build step.**

**Read `docs/HANDOFF.md` first** — it has the current build status, the pending
work queue, and the result location of an in-flight multi-agent audit workflow.

## Hard constraints (do not break)

- Must run by opening `index.html` directly from `file://`. Therefore: **plain
  `<script>` files sharing globals — NO ES modules** (CORS blocks them on file://),
  no bundler, no npm deps in the app itself. CDN is allowed only for Google Fonts.
- Every HUD number must derive from real simulation state. No fake telemetry.
- Original/procedural assets only (audio, stars, nebulae are all generated).
- Target 60 fps @1080p ULTRA on discrete GPU; auto-degrade elsewhere.

## Conventions (deliberate choices — do not "fix")

- Geometric units G = c = 1, **r_s = 1**, so M = ½. Sim time unit = r_s/c.
- Binet equation in the shader: `u'' = −u + 1.5u²` (u = 1/r), RK4 in φ.
- Camera basis matrix columns are **(right, up, BACK)**; rays = `basis * (x, y, −1)`.
- Disk flow (prograde) is `v̂ = (z, 0, −x)/r`; `rotFlow(xz, +a)` rotates with the flow;
  noise advection uses `rotFlow(p.xz, −Ω t)`; hot spots advect `phi -= Ω dt`.
- Documented visual approximations (intentional): kerrB modulation of the GR term
  for spin, frame-drag twist of escaped rays, thin-lens point-mass equation for
  star/debris impostors (images pinned outside b_crit ≈ 2.598), far-field
  "bent-stick" path using the deflection LUT, wormhole as a portal sphere with an
  ad-hoc rim bend, ship map-speed ×6 while telemetry reads true v/c.
- GLSL placeholders `__COMMON__`, `__SKY__`, `__LENS__` are substituted in
  `renderer.compileAll()` via `String.replace` (each may appear **at most once**
  per shader source).

## Script load order (index.html — order matters, globals)

state → math → physics → shaders-core → shaders-fx → audio → camera → objects
→ scenes → hud → renderer → main

## Testing

Headless harness lives in `%TEMP%\sing-test` (puppeteer-core + installed Chrome).
See `docs/TESTING.md` for commands, URL debug params (`?autostart=1&frames=3&view=…`),
and the screenshot-crop inspection workflow. Never judge visuals from the full-frame
thumbnail alone — crop regions at 1:1.
