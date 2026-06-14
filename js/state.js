/* ============================================================================
 * SINGULARITY — state.js
 * Global simulation state + quality presets + tunable constants.
 * All distances are in Schwarzschild radii (r_s = 1), G = c = 1.
 * Loaded first; every other module reads/writes STATE.
 * ========================================================================== */
'use strict';

const CONST = {
  RS: 1.0,                       // Schwarzschild radius in sim units
  PHOTON_SPHERE: 1.5,            // r = 1.5 r_s
  B_CRIT: Math.sqrt(27) / 2,     // critical impact parameter 3*sqrt(3)/2 r_s ≈ 2.598
  ISCO: 3.0,                     // innermost stable circular orbit, 3 r_s (a = 0)
  DISK_OUTER: 9.0,               // accretion disk outer edge
  ESCAPE_R: 60.0,                // ray escape radius (beyond wormhole + star shell)
  LUT_B_MIN: 8.0,                // below this impact parameter: full integration
  LUT_B_MAX: 64.0,               // above this: analytic alpha = 2/b
  LUT_SIZE: 2048,
  RS_KM_PER_MSUN: 2.953,         // Schwarzschild radius of the Sun ≈ 2.953 km
  C_KM_S: 299792.458,
  WORM_POS: [19.0, 4.5, -16.0],  // wormhole anomaly position (sim units)
  WORM_R: 2.2,                   // wormhole throat radius
  MIN_ORBIT_R: 1.2,              // orbit-mode dolly clamp
  MAX_ORBIT_R: 42.0,
};

// fbmOct (fBm octave budget) and diskMaxK (disk sub-sample cap) are per-tier
// GPU-cost knobs — pure quality, not physics. ULTRA/HIGH keep the maxima so
// the verified output is bit-identical there; MEDIUM/LOW trade fine filament
// detail for frame rate. LOW is the iGPU floor.
const QUALITY_PRESETS = {
  ULTRA:  { steps: 384, lut: true,  stars: 4000, bloomMips: 6, fbmOct: 4, diskMaxK: 64, label: 'ULTRA'  },
  HIGH:   { steps: 192, lut: true,  stars: 2800, bloomMips: 5, fbmOct: 4, diskMaxK: 48, label: 'HIGH'   },
  MEDIUM: { steps: 96,  lut: true,  stars: 2000, bloomMips: 4, fbmOct: 3, diskMaxK: 32, label: 'MEDIUM' },
  LOW:    { steps: 48,  lut: true,  stars: 1200, bloomMips: 3, fbmOct: 2, diskMaxK: 16, label: 'LOW'    },
};
const QUALITY_ORDER = ['LOW', 'MEDIUM', 'HIGH', 'ULTRA'];

const STATE = {
  // --- lifecycle ---
  booted: false,            // INITIATE pressed
  paused: false,            // tab hidden
  contextLost: false,
  reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,

  // --- simulation ---
  time: 0,                  // sim time, units of r_s/c
  timeScale: 1.0,
  obsClock: 0,              // far-observer elapsed seconds
  missionClock: 0,          // camera proper-time elapsed seconds

  // --- physical parameters (panel) ---
  massSolar: 4.1e6,         // black hole mass in solar masses (Sgr A*-ish default)
  spin: 0.0,                // Kerr a in [0,1] (visually approximated)
  diskBrightness: 1.0,
  diskTemp: 1.0,            // multiplier on disk temperature profile
  diskDensity: 1.0,
  starCount: 4000,
  bloomStrength: 1.0,
  fovDeg: 62,
  beamingExp: 3.5,          // Doppler beaming exponent (delta^3..4)

  // --- derived (updated by physics.update) ---
  diskInner: 3.0,           // ISCO(a)
  camR: 12.0,
  camDilation: 1.0,         // dτ/dt at camera
  shadowAngRad: 0,          // apparent angular radius of the shadow
  reticleOnRing: false,

  // --- quality ---
  quality: 'ULTRA',
  renderScale: 1.0,
  autoScale: true,
  useLUT: true,
  maxDPR: 2,                // device-pixel-ratio cap (lowered on weak GPUs)
  fps: 0,

  // --- modes ---
  mode: 'orbit',            // 'orbit' | 'ship' | 'tesseract'
  throwMode: false,
  probeActive: false,
  probeHoldR: 2.5,
  hudVisible: true,
  muted: false,
  volume: 0.7,

  // --- universe / scenes ---
  universe: 0,              // 0 = home galaxy, 1 = far galaxy
  transit: 0,               // wormhole tunnel transition progress [0..1], 0 = off
  fade: 0,                  // full-screen fade (horizon crossing) [0..1]

  // --- debug/self-test (URL params) ---
  debug: {},
};

// Parse self-test URL params (?autostart=1&view=edge&t=12&freeze=1&errors=1)
(function () {
  const q = new URLSearchParams(location.search);
  STATE.debug = {
    autostart: q.get('autostart') === '1',
    view: q.get('view') || null,
    t0: q.get('t') ? parseFloat(q.get('t')) : null,
    freeze: q.get('freeze') === '1',
    errors: q.get('errors') === '1',
    quality: q.get('q') || null,
    frames: q.get('frames') ? parseInt(q.get('frames'), 10) : 0,
  };
  if (q.get('lut') === '0') STATE.useLUT = false;
  if (STATE.debug.quality && QUALITY_PRESETS[STATE.debug.quality.toUpperCase()]) {
    STATE.quality = STATE.debug.quality.toUpperCase();
  }
})();

// Error capture for headless self-testing (?errors=1 overlays them in DOM).
window.__errors = [];
window.addEventListener('error', (e) => {
  window.__errors.push(String(e.message || e.error));
  if (STATE.debug.errors) {
    const el = document.getElementById('err-overlay');
    if (el) { el.style.display = 'block'; el.textContent = window.__errors.join('\n'); }
  }
});
