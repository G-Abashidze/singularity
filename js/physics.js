/* ============================================================================
 * SINGULARITY — physics.js
 * CPU-side relativity:
 *   • Geodesic deflection LUT bake (Binet equation, RK4) — used by the shader
 *     fast path and tied to the boot progress bar.
 *   • Schwarzschild observables for the HUD (all exact formulas, geometric
 *     units G = c = 1, r_s = 1):
 *       - hovering time dilation        dτ/dt = √(1 − r_s/r)
 *       - circular-orbit time dilation  dτ/dt = √(1 − 1.5 r_s/r)
 *       - local orbital velocity        β = √( r_s / (2(r − r_s)) )   (0.5c at ISCO)
 *       - escape velocity               β = √(r_s/r)
 *       - apparent shadow radius        sin θ = (b_crit/r)·√(1 − r_s/r)
 *   • Kerr ISCO (Bardeen) for the disk inner edge as spin varies.
 *   • First-order post-Newtonian acceleration for thrown massive bodies.
 * ========================================================================== */
'use strict';

const PHYS = {

  /* dτ/dt for a static (hovering) observer at radius r (r in r_s). */
  dilationStatic(r) {
    return r > 1 ? Math.sqrt(1 - 1 / r) : 0;
  },

  /* dτ/dt for a circular geodesic orbit at radius r — valid r > 1.5 r_s.
   * Derived from dτ² = (1−r_s/r)dt² − r²Ω²dt² with Ω² = M/r³ = r_s/(2r³). */
  dilationOrbit(r) {
    return r > 1.5 ? Math.sqrt(1 - 1.5 / r) : 0;
  },

  /* Orbital speed measured by a local static observer: β = √(r_s/(2(r−r_s))).
   * Gives the textbook 0.5c at the ISCO (r = 3 r_s) and c at the photon sphere. */
  orbitalBeta(r) {
    return r > 1 ? Math.sqrt(0.5 / (r - 1)) : 1;
  },

  /* Escape velocity — identical in form to Newtonian: β = √(r_s/r). */
  escapeBeta(r) {
    return r > 1 ? Math.sqrt(1 / r) : 1;
  },

  /* Exact apparent angular radius of the shadow seen from radius r (Synge).
   * Inside the photon sphere (r < 1.5 r_s) the shadow subtends MORE than a
   * hemisphere — take the obtuse branch there. */
  shadowAngle(r) {
    if (r <= 1) return Math.PI;
    const s = (CONST.B_CRIT / r) * Math.sqrt(1 - 1 / r);
    const a = Math.asin(MU.clamp(s, 0, 1));
    return r >= 1.5 ? a : Math.PI - a;
  },

  /* Conserved photon impact parameter for a ray leaving radius r at angle θ
   * from the radial direction: b = r sinθ / √(1 − r_s/r). */
  impactParam(r, sinTheta) {
    return r > 1 ? (r * sinTheta) / Math.sqrt(1 - 1 / r) : 0;
  },

  /* Kerr ISCO radius (Bardeen 1972), prograde, in units of r_s (= 2M).
   * a in [0,1]. a=0 → 3 r_s, a=1 → 0.5 r_s. */
  iscoKerr(a) {
    const Z1 = 1 + Math.cbrt(1 - a * a) * (Math.cbrt(1 + a) + Math.cbrt(1 - a));
    const Z2 = Math.sqrt(3 * a * a + Z1 * Z1);
    const rM = 3 + Z2 - Math.sqrt((3 - Z1) * (3 + Z1 + 2 * Z2)); // in units of M
    return rM / 2; // convert M → r_s
  },

  /* First-order post-Newtonian acceleration for a (test-mass) thrown body.
   * a⃗ = −(M/r²) r̂  +  (M/r²)[ (4M/r − v²) r̂ + 4 (v·r̂) v⃗ ]      (G = c = 1, M = ½ r_s)
   * Newtonian term plus the standard 1PN correction — captures periapsis
   * precession and the stronger-than-Newtonian pull near the hole. */
  accel1PN(pos, vel) {
    const M = 0.5;
    const r = V3.len(pos);
    if (r < 1e-4) return [0, 0, 0];
    const rhat = V3.scale(pos, 1 / r);
    const v2 = V3.dot(vel, vel);
    const vr = V3.dot(vel, rhat);
    const newt = -M / (r * r);
    const pn = M / (r * r);
    return [
      newt * rhat[0] + pn * ((4 * M / r - v2) * rhat[0] + 4 * vr * vel[0]),
      newt * rhat[1] + pn * ((4 * M / r - v2) * rhat[1] + 4 * vr * vel[1]),
      newt * rhat[2] + pn * ((4 * M / r - v2) * rhat[2] + 4 * vr * vel[2]),
    ];
  },

  /* Tidal (radial stretching) acceleration gradient ~ 2M/r³ per unit length. */
  tidal(r) {
    return 1 / (r * r * r); // 2M/r³ with M = 0.5
  },

  /* Schwarzschild radius in km for the current mass. */
  rsKm() {
    return CONST.RS_KM_PER_MSUN * STATE.massSolar;
  },

  /* Seconds of coordinate time per sim time unit (1 unit = r_s/c). */
  secondsPerUnit() {
    return PHYS.rsKm() / CONST.C_KM_S;
  },

  /* ----------------------------------------------------------------------
   * Geodesic deflection LUT.
   * Integrates the photon Binet equation  u'' = −u + (3/2) r_s u²  (r_s = 1)
   * from u = 0 (infinity) with u'(0) = 1/b, through periapsis and back out,
   * for impact parameters b ∈ [LUT_B_MIN, LUT_B_MAX].
   * Texture row, RGBA32F:  R = total deflection α = Δφ_total − π
   *                        G = periapsis radius r_p
   *                        B = captured flag (always 0 in this b range)
   * Sampled in the shader as x = (1/b − 1/bMax)/(1/bMin − 1/bMax) so that
   * resolution concentrates where α is largest.
   * Baked in chunks so the boot screen can report real progress.
   * -------------------------------------------------------------------- */
  bakeDeflectionLUT(onProgress) {
    const N = CONST.LUT_SIZE;
    const data = new Float32Array(N * 4);
    const wMin = 1 / CONST.LUT_B_MAX, wMax = 1 / CONST.LUT_B_MIN;
    let i = 0;

    function binetRHS(u) { return -u + 1.5 * u * u; }

    function traceOne(b) {
      // State y = (u, u'), independent variable φ. RK4, adaptive step.
      let u = 0, v = 1 / b, phi = 0, uMax = 0;
      for (let it = 0; it < 40000; it++) {
        // Finer steps when u is large (close approach) — far field is mild.
        const h = Math.min(0.02, 0.004 / Math.max(u, 0.002));
        const k1u = v,             k1v = binetRHS(u);
        const k2u = v + 0.5 * h * k1v, k2v = binetRHS(u + 0.5 * h * k1u);
        const k3u = v + 0.5 * h * k2v, k3v = binetRHS(u + 0.5 * h * k2u);
        const k4u = v + h * k3v,       k4v = binetRHS(u + h * k3u);
        u += (h / 6) * (k1u + 2 * k2u + 2 * k3u + k4u);
        v += (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
        phi += h;
        if (u > uMax) uMax = u;
        if (u > 1.05) return { alpha: 0, rp: 1, captured: 1 };       // plunged
        if (u <= 0) {
          // Escaped back to infinity: refine exit φ by linear interpolation.
          const f = u / (u - (u - v * h)); // fraction back along last step
          return { alpha: phi - f * h - Math.PI, rp: 1 / uMax, captured: 0 };
        }
      }
      return { alpha: 0, rp: 1 / Math.max(uMax, 1e-6), captured: 1 };
    }

    return new Promise((resolve) => {
      const CHUNK = 128;
      function step() {
        const end = Math.min(i + CHUNK, N);
        for (; i < end; i++) {
          const w = wMax + (wMin - wMax) * (i / (N - 1)); // x=0 → b=bMin
          const b = 1 / w;
          const res = traceOne(b);
          data[i * 4 + 0] = res.alpha;
          data[i * 4 + 1] = res.rp;
          data[i * 4 + 2] = res.captured;
          data[i * 4 + 3] = b;
        }
        if (onProgress) onProgress(i / N);
        if (i < N) setTimeout(step, 0);
        else resolve({ data, size: N, bMin: CONST.LUT_B_MIN, bMax: CONST.LUT_B_MAX });
      }
      step();
    });
  },

  /* CPU blackbody → RGB (Planckian locus fit), T in Kelvin. Used for the
   * probe beacon and thrown-star tints; the shader has its own GLSL copy. */
  blackbodyRGB(T) {
    T = MU.clamp(T, 800, 40000) / 100;
    let r, g, b;
    if (T <= 66) { r = 255; }
    else { r = 329.698727446 * Math.pow(T - 60, -0.1332047592); }
    if (T <= 66) { g = 99.4708025861 * Math.log(T) - 161.1195681661; }
    else { g = 288.1221695283 * Math.pow(T - 60, -0.0755148492); }
    if (T >= 66) { b = 255; }
    else if (T <= 19) { b = 0; }
    else { b = 138.5177312231 * Math.log(T - 10) - 305.0447927307; }
    return [MU.clamp(r / 255, 0, 1), MU.clamp(g / 255, 0, 1), MU.clamp(b / 255, 0, 1)];
  },
};
