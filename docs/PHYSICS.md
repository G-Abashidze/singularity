# PHYSICS — derivations and conventions used in the code

Geometric units **G = c = 1, r_s = 1 ⇒ M = ½**. One sim time unit = r_s/c
(seconds-per-unit = `PHYS.secondsPerUnit()` = r_s[km]/c, mass-dependent).
Sim time advances at `SIM_RATE = 2` units per real second × timeScale.

## 1. Photon geodesics (shaders-core.js `trace`, physics.js bake)

Null geodesics in Schwarzschild are planar. With u = 1/r and φ the angle in the
photon's orbital plane, the Binet equation is

    u″ = −u + (3/2) r_s u²        (r_s = 1 in code)

**Per-ray plane reduction.** e1 = r̂ at the camera, e2 = unit tangential
component of the ray (so φ increases along the motion):
- `rv = dot(rd, e1)`, `tv = |rd − rv·e1|`, `e2 = (rd − rv·e1)/tv`
- Initial conditions: `u₀ = 1/r₀`, `u′₀ = −u₀·rv/tv`
  (from dr/dφ = r·v_r/v_t and u′ = −u²·dr/dφ).
- Conserved impact parameter: `u′² + u² − u³ = 1/b²` ⇒
  `b = 1/√(u′²+u²(1−u))`. Critical value b_crit = 3√3/2 ≈ 2.598.
- Position at angle φ: `pos = (cosφ·e1 + sinφ·e2)/u`.
- Propagation direction ∝ d(pos)/dφ:
  `dir = normalize((−sinφ·e1 + cosφ·e2) − (u′/u)(cosφ·e1 + sinφ·e2))`.
- Capture: u > 1/1.02 (r ≤ 1.02 r_s). Escape: r > 60 → sample sky along dir.
- RK4 in φ; adaptive step `h = clamp(0.045/(2u + 1.5|u′| + 0.02), …)·stepMul`
  PLUS a **spatial clamp** `h ≤ Lmax·u/√(1+(u′/u)²)` with
  `Lmax = 0.5 + 0.12·max(r−r_outer, 0)` — without it, long far-field chords
  alias the thin disk into concentric bands (bug found in verification).
- Radial rays (tv≈0): no angular momentum, no bending — straight march.

**Deflection LUT** (physics.js `bakeDeflectionLUT`): for b ∈ [8, 64], integrate
from u = 0 (infinity), u′(0) = 1/b, through periapsis, back to u = 0. Store
α = Δφ_total − π and r_p = 1/u_max in an RGBA16F 2048×1 texture, x linear in
**1/b** (resolution where α is largest). Beyond b = 64: α = 2r_s/b analytic.
Shader far-field path (`uUseLUT`, inbound rays with b > 8, spin ≈ 0):
**bent stick** — straight to the pulled-in periapsis point
(`normalize(straight-line closest approach)·r_p`), then straight along
`rotAxis(rd, n̂, +α)` where `n̂ = e1×e2` (rotation toward the mass; the velocity
turns in the same sense as the orbital sweep). Disk/wormhole tested on both legs.

## 2. Accretion disk shading (diskSegment)

- Annulus [ISCO(a), 9 r_s]; ISCO from Bardeen's Kerr formula (`PHYS.iscoKerr`,
  result divided by 2 to convert M-units → r_s-units; a=0 → 3, a=1 → 0.5).
- Local Keplerian flow speed for a static observer:
  **β(r) = √(r_s/(2(r−r_s)))** → 0.5c at ISCO, →c at the photon sphere.
- Flow direction prograde: `v̂ = (z, 0, −x)/r` (angular momentum +y).
- Doppler factor with d̂ = photon's direction of travel toward the camera
  (= −marching direction): **δ = √(1−β²)/(1 − β v̂·d̂)**.
- Gravitational redshift to far observer: **g = √(1−r_s/r)**.
- Combined shift s = δ·g multiplies the local temperature
  (T(r) = 7400·diskTemp·(r_in/r)^0.75 K) for color via a Planckian-locus fit
  (then `pow(c, (1, 1.18, 1.45))` to deepen the amber), and intensity scales
  as **s^beamExp** (default 3.5 ∈ [3,4] — relativistic beaming).
- Volumetrics: Gaussian vertical profile, scale height
  H(r) = 0.045 + 0.05·max(r − 0.8·r_in, 0); fBm filaments sampled in a frame
  co-rotated by Ω(r)·t (Ω = √(M/r³) = √0.5·r^−1.5) with a 2.2·log(r) spiral
  pre-wind; density floor 0.15 so shear gaps never go black.
  Segments are clipped to the slab |y| ≤ 0.9 before K ≤ 64 sub-samples.
- Hot spots (debris infall): up to 8 `(r, φ, age, strength)` uniforms,
  advected on CPU at the local Ω (`phi −= Ω dt`, matching `rotFlow` sense),
  Gaussian bumps added to density + temperature → bright streak + flare.

## 3. Observables shown in the HUD (all exact; physics.js)

- Hovering dilation dτ/dt = √(1−r_s/r); circular-orbit dτ/dt = √(1−1.5·r_s/r)
  (valid r > 1.5; probe uses orbit formula above r = 3, hover below).
- Orbital velocity β = √(r_s/(2(r−r_s))); escape velocity β = √(r_s/r).
- Apparent shadow angular radius: sinθ = (b_crit/r)·√(1−r_s/r) (exact);
  used for the CA annulus and the reticle "on-ring" check via
  b = r·sinθ/√(1−r_s/r) ∈ b_crit ± 0.4.
- Camera dilation combines gravity × speed: √(1−1/r)·√(1−β²) (approximation,
  exact only for static/inertial split — documented).
- r_s[km] = 2.953 × M/M☉. Mission clock integrates dτ; observer clock dt.

## 4. Thin-lens impostors (shaders-fx.js lensImage)

For finite-distance emitters (dynamic stars r∈[12,45], debris, probe) the
weak-field point-mass lens is used: with D_L = |cam|, D_S = dot(src−cam, ẑ)
along the lens axis ẑ = −cam/|cam|, D_LS = D_S − D_L:

    θ_E² = 4M·D_LS/(D_L·D_S) = 2·D_LS/(D_L·D_S)      (M = ½)
    θ± = ½(β ± √(β² + 4θ_E²)),   μ± = 1/|1 − (θ_E/θ±)⁴|

Two vertices per emitter (imageIdx 0/1). Secondary image lands on the opposite
side via sin(θ₋ < 0). Apparent impact parameter |θ|·D_L is pinned outside
1.05·b_crit (nothing pokes into the shadow; secondary images pile on the ring —
physically correct limit). Sources NOT behind the lens (D_S < 1.02·D_L) draw
unlensed primary only. μ capped at 28 (display).

**Aberration consistency**: the raymarcher applies forward relativistic
aberration to rays (ship velocity β); impostor directions therefore use the
inverse transform (same formula with −β) before projection (`aberrateInv`).

## 5. Thrown bodies (objects.js)

1PN test-particle acceleration (harmonic gauge, c=1, M=½):

    a⃗ = −(M/r²)r̂ + (M/r²)[(4M/r − v²)r̂ + 4(v·r̂)v⃗]

RK4 with substeps near the hole. Radial tidal gradient ∝ 2M/r³ (`PHYS.tidal` =
1/r³ with M=½): stretch factor 1+tidal·size·220 (capped 14), rendered as a
radial chain of glowing points; shred at stretch > 5.2 (or >2.5 inside r=2.2)
into ~110–150 debris particles with a tidal velocity gradient along r̂
(inner falls faster). Debris reaching |y|<0.18 inside the annulus feeds a hot
spot and dies; r < 1.04 → swallowed (gravitationally dimmed by g = √(1−1/r) as
it approaches). Probe beacon blinks in ITS proper time (blink += dil·dt·0.8 Hz)
and its color/intensity redshift as blackbody(1200+8000·dil²)·dil^3.5.

## 6. Known deliberate approximations (do not "fix")

1. **Kerr spin** is visual: the GR term becomes 1.5·u²·(1 − 0.55·a·(n̂·ŷ))
   (prograde photons bend less → asymmetric ring), escaped rays get a
   frame-drag twist ψ = 1.1·a/(r_min²+0.4) about +y, ISCO(a) is exact Bardeen.
   True Kerr geodesics are non-planar; out of scope.
2. **Bent-stick far field** — O(α²) positional error, only used for b > 8.
3. **Thin-lens impostors** — weak-field; breaks near the photon ring, where
   images are pinned to the ring instead (correct limiting behavior).
4. **Wormhole** = portal sphere; rim bend `rotAxis(d, d×n̂, 2.6·g³)` toward the
   grazing tangent — an Ellis-throat look, not an integrated metric.
5. **Ship map speed ×6** for navigability; telemetry reads the true capped v/c,
   and aberration/dilation use the true velocity.
6. Disk hot-spot Gaussians and the density floor are artistic.
