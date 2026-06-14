/* ============================================================================
 * SINGULARITY — main.js
 * Orchestration: boot sequence (tied to real init), input routing, the
 * simulation/render loop, auto quality scaling, and lifecycle handling
 * (visibility pause, WebGL context loss, resize, mobile fallback).
 * ========================================================================== */
'use strict';

(function () {
  const canvas = document.getElementById('view');
  const renderer = new Renderer(canvas);
  const camera = new CameraRig();
  const objects = new ObjectSystem();
  const audio = new AudioEngine();
  const hud = new HUD();
  const scenes = new SceneDirector(camera, audio, hud);

  const SIM_RATE = 2.0;              // sim time units (r_s/c) per real second
  let rafId = 0;
  let lastT = 0;
  let frameEMA = 16.7;
  let qualityTimer = 0;
  let slowStreak = 0;
  let running = false;

  // The DPR cap we restore to when the user manually raises quality (so a
  // transient auto-drop to LOW doesn't pin resolution forever). Lowered for
  // touch / detected-weak GPUs below.
  let baseMaxDPR = 2;

  const isTouch = matchMedia('(pointer: coarse)').matches;
  if (isTouch && !STATE.debug.quality) {
    STATE.quality = 'MEDIUM';            // spec: mobile fallback is MEDIUM
    baseMaxDPR = 1.5;                     // but cap DPR so high-DPR phones cope
    STATE.maxDPR = 1.5;
  }

  /* Pick a starting tier + DPR cap from the GPU string (initial values only —
   * the panel and auto-scaler can still move from here; a ?q= override wins).
   * Integrated/software GPUs would otherwise spend seconds as a slideshow
   * before the auto-degrade ladder converges. The match is deliberately
   * narrow: integrated Intel (HD/UHD/Iris) and software/old-mobile backends,
   * but NOT Intel Arc or Apple M-series, which are fully capable. */
  function detectGPUTier() {
    let name = '';
    try {
      const gl = renderer.gl;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
    } catch (e) { /* blocked by privacy settings — keep defaults */ }
    const s = name.toLowerCase();
    const weak = /swiftshader|llvmpipe|software|microsoft basic|adreno|mali|powervr/.test(s) ||
                 (/intel/.test(s) && /(hd|uhd|iris)/.test(s) && !/arc/.test(s));
    if (weak && !STATE.debug.quality && !isTouch) {
      STATE.quality = 'LOW';
      STATE.renderScale = 0.75;
      STATE.maxDPR = 1.25;
      baseMaxDPR = 1.25;
    }
  }

  /* Star impostor count honoring the active tier's budget (LOW draws fewer). */
  function tierStars() {
    return Math.min(STATE.starCount, QUALITY_PRESETS[STATE.quality].stars);
  }
  function rebuildStars() {
    if (renderer.gl) renderer.buildStars(tierStars(), 1337);
  }

  /* ---------------------------------------------------------------- boot */
  async function boot() {
    await hud.bootPrint('SINGULARITY OS v2.6 — relativistic optics suite');
    await hud.bootPrint('────────────────────────────────────────');

    let t = await hud.bootTask('Acquiring WebGL2 context ');
    try {
      renderer.initGL();
      detectGPUTier();
      hud.syncQualitySelect();
      t.done();
    } catch (err) {
      t.fail(err.message);
      await hud.bootPrint('This experience needs WebGL2. Try a current Chrome/Firefox/Edge.');
      return;
    }
    if (!renderer.hdrOK) {
      await hud.bootPrint('NOTE: float render targets unavailable — LDR fallback engaged.');
    }

    t = await hud.bootTask('Compiling relativistic shader suite [8 programs] ');
    try {
      await renderer.compileAll((p) => t.progress(p));
      t.done();
    } catch (err) {
      t.fail('shader compile');
      console.error(err);
      await hud.bootPrint(String(err.message).slice(0, 400));
      return;
    }

    t = await hud.bootTask(`Baking geodesic deflection LUT [${CONST.LUT_SIZE} rays] `);
    const lut = await PHYS.bakeDeflectionLUT((p) => t.progress(p));
    renderer.uploadLUT(lut);
    t.done();

    t = await hud.bootTask('Seeding dynamic star field ');
    rebuildStars();
    t.done();

    t = await hud.bootTask('Calibrating event-horizon optics ');
    resize();
    for (let i = 0; i < 3; i++) {                   // pipeline warm-up frames
      renderer.renderFrame(buildFrame(0.25));
      t.progress((i + 1) / 3);
      await new Promise((r) => setTimeout(r, 0));
    }
    t.done();

    await hud.bootPrint('All systems nominal.');
    hud.showInitiate();
    if (STATE.debug.autostart) document.getElementById('initiate').click();
  }

  hud.onInitiate = () => {
    audio.init();
    STATE.booted = true;
    applyDebugView();
    hud.log('Welcome to SINGULARITY. Try not to fall in.');
    start();
  };

  function applyDebugView() {
    if (STATE.debug.t0 !== null) STATE.time = STATE.debug.t0;
    if (STATE.debug.freeze) STATE.timeScale = 0;
    switch (STATE.debug.view) {
      case 'edge':   camera.el = 0.02; camera.r = 13; break;
      case 'top':    camera.el = 1.15; camera.r = 16; break;
      case 'close':  camera.el = 0.10; camera.r = 4.5; break;
      case 'wormhole':
        camera.enterShip();
        camera.pos = V3.add(CONST.WORM_POS, [5.5, 0.8, 5.5]);
        camera.quat = camera.quatFromForward(
          V3.norm(V3.sub(CONST.WORM_POS, camera.pos)));
        break;
      case 'tesseract':
        STATE.mode = 'tesseract';
        scenes.tessPhase = 'inside';
        scenes.tessTimer = 5;            // past the fade-in
        STATE.fade = 0;
        camera.pos = [0.35, 0.42, 0.27];
        camera.quat = QUAT.identity();
        hud.showEject(true);
        break;
    }
  }

  /* ------------------------------------------------------------- sizing */
  function resize() {
    // The raymarch fragment cost scales with backing-store pixels; on a HiDPI
    // panel dpr=2 quadruples it before renderScale. STATE.maxDPR is lowered on
    // weak GPUs (detectGPUTier) so the base buffer starts small.
    const dpr = Math.min(window.devicePixelRatio || 1, STATE.maxDPR);
    renderer.setCanvasSize(
      Math.round(canvas.clientWidth * dpr),
      Math.round(canvas.clientHeight * dpr));
  }
  window.addEventListener('resize', resize);

  /* --------------------------------------------------------------- input */
  let dragId = -1, lastX = 0, lastY = 0;
  let aiming = false, aimSX = 0, aimSY = 0, aimCX = 0, aimCY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    if (!STATE.booted) return;
    canvas.setPointerCapture(e.pointerId);
    if (STATE.throwMode && STATE.mode !== 'tesseract') {
      aiming = true;
      aimSX = aimCX = e.clientX; aimSY = aimCY = e.clientY;
      return;
    }
    dragId = e.pointerId;
    lastX = e.clientX; lastY = e.clientY;
    camera.onDragStart();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (aiming) {
      aimCX = e.clientX; aimCY = e.clientY;
      hud.drawAim(aimSX, aimSY, aimCX, aimCY);
      return;
    }
    if (e.pointerId !== dragId) return;
    camera.onDragMove(e.clientX - lastX, e.clientY - lastY);
    lastX = e.clientX; lastY = e.clientY;
  });

  const endPointer = (e) => {
    if (aiming) {
      aiming = false;
      hud.clearAim();
      const power = MU.clamp(Math.hypot(aimCX - aimSX, aimCY - aimSY) / 260, 0.05, 1);
      const dir = camera.screenRay(aimSX, aimSY, canvas.clientWidth, canvas.clientHeight);
      const kind = e.shiftKey ? 'star' : 'asteroid';
      objects.launch(camera.pos, dir, power, kind);
      hud.log(`${kind === 'star' ? 'Star' : 'Asteroid'} away — ${(power * 100).toFixed(0)}% power.`);
      return;
    }
    if (e.pointerId === dragId) { dragId = -1; camera.onDragEnd(); }
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  canvas.addEventListener('wheel', (e) => {
    if (!STATE.booted) return;
    e.preventDefault();
    camera.onWheel(e.deltaY);
  }, { passive: false });

  // Pinch dolly on touch.
  canvas.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      camera.onPinch(Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY));
    }
  }, { passive: false });
  canvas.addEventListener('touchend', () => { camera.lastTouchDist = 0; });

  window.addEventListener('keydown', (e) => {
    if (!STATE.booted) return;
    camera.keys[e.code] = true;
    switch (e.code) {
      case 'KeyF':
        if (STATE.mode === 'orbit') { camera.enterShip(); hud.log('Ship mode. You have the conn.'); }
        else if (STATE.mode === 'ship') { camera.enterOrbit(); hud.log('Orbit mode restored.'); }
        break;
      case 'KeyT':
        toggleThrow();
        break;
      case 'KeyG':
        toggleProbe();
        break;
      case 'KeyH':
        hud.setHudVisible(!STATE.hudVisible);
        break;
      case 'KeyM':
        audio.setMuted(!STATE.muted);
        hud.log(STATE.muted ? 'Audio muted.' : 'Audio live.');
        break;
      case 'Escape':
        hud.closeCard();
        if (STATE.throwMode) toggleThrow();
        break;
    }
  });
  window.addEventListener('keyup', (e) => { camera.keys[e.code] = false; });

  function toggleThrow() {
    STATE.throwMode = !STATE.throwMode;
    document.getElementById('btn-throw').classList.toggle('active', STATE.throwMode);
    hud.log(STATE.throwMode
      ? 'Throw armed: drag to aim and set power. Shift-release launches a star.'
      : 'Throw disarmed.');
  }

  function toggleProbe() {
    STATE.probeActive = !STATE.probeActive;
    objects.probe.active = STATE.probeActive;
    if (STATE.probeActive) {
      objects.probe.r = Math.max(V3.len(camera.pos) * 0.7, 3.5);
      objects.probe.tau = 0;
      hud.log('Probe away. Watch its clock fall behind ours.');
    }
    hud.showProbePanel(STATE.probeActive);
    document.getElementById('btn-probe').classList.toggle('active', STATE.probeActive);
  }

  hud.buildMarkers((key) => hud.openCard(key));
  hud.bindPanel({
    setStarCount: (n) => { STATE.starCount = n; rebuildStars(); },
    setQuality: (q) => {
      STATE.quality = q;
      slowStreak = 0;
      // A manual tier pick must undo a previous auto-drop's DPR clamp and
      // re-evaluate the backing-store size, else resolution stays pinned.
      if (q !== 'LOW') STATE.maxDPR = baseMaxDPR;
      resize();
      rebuildStars();              // apply the tier's star budget
    },
    toggleThrow,
    toggleProbe,
    eject: () => scenes.eject(),
    setVolume: (v) => audio.setVolume(v),
  });

  /* ----------------------------------------------------- frame assembly */
  // Persistent frame object + scratch typed arrays: buildFrame mutates these
  // every frame instead of allocating, so the render hot path produces no
  // garbage (steady-state GC was a source of stutter). The renderer copies all
  // of these into GL synchronously within renderFrame, so reuse is safe.
  const ORIGIN3 = [0, 0, 0];
  const _frame = {
    camPos: new Float32Array(3),
    basis: new Float32Array(9),
    shipBeta: new Float32Array(3),
    wormPos: new Float32Array(CONST.WORM_POS),   // constant
    bhScreen: new Float32Array(2),
    morsePos: new Float32Array(3),
    hotSpots: objects.hotSpotArray,
    wormR: CONST.WORM_R,
  };

  function buildFrame(scaleOverride) {
    const preset = QUALITY_PRESETS[STATE.quality];
    const camR = V3.len(camera.pos);
    const bh = camera.project(ORIGIN3, canvas.clientWidth || 1, canvas.clientHeight || 1);
    const shadowAng = PHYS.shadowAngle(camR);
    const vel = camera.vel;
    const ship = STATE.mode === 'ship';
    const tess = scenes.tesseractUniforms();
    const f = _frame;

    camera.basisMatrix(f.basis);
    f.camPos[0] = camera.pos[0]; f.camPos[1] = camera.pos[1]; f.camPos[2] = camera.pos[2];
    f.shipBeta[0] = ship ? vel[0] : 0; f.shipBeta[1] = ship ? vel[1] : 0; f.shipBeta[2] = ship ? vel[2] : 0;
    f.bhScreen[0] = bh.x; f.bhScreen[1] = 1 - bh.y;
    f.morsePos[0] = tess.morsePos[0]; f.morsePos[1] = tess.morsePos[1]; f.morsePos[2] = tess.morsePos[2];

    f.scene = STATE.mode === 'tesseract' ? 'tesseract' : 'blackhole';
    f.time = STATE.time;
    f.tanHalfFov = camera.tanHalfFov();
    f.spin = STATE.spin;
    f.diskInner = STATE.diskInner;
    f.diskOuter = CONST.DISK_OUTER;
    f.diskBrightness = STATE.diskBrightness * (1 + objects.flash);
    f.diskTemp = STATE.diskTemp;
    f.diskDensity = STATE.diskDensity;
    f.beamExp = STATE.beamingExp;
    f.maxSteps = preset.steps;
    f.fbmOct = preset.fbmOct;
    f.diskMaxK = preset.diskMaxK;
    // 8 (scan all slots, bit-identical) when any spot is active, else 0 so the
    // shader skips the hot-spot loop + atan entirely — the common case.
    f.hotCount = objects.anyHotActive() ? 8 : 0;
    f.useLUT = STATE.useLUT && preset.lut;
    f.universe = STATE.universe;
    f.renderScale = scaleOverride || STATE.renderScale;
    f.bloomMips = preset.bloomMips;
    f.bloomStrength = STATE.bloomStrength * 0.7;
    f.grain = STATE.reducedMotion ? 0 : 0.028;
    // Disable the photon-ring CA when the hole is off/behind the camera or the
    // shadow wraps past a hemisphere edge (tan blows up near θ = π/2).
    f.ringRadius = (bh.visible && shadowAng < 1.25)
      ? Math.tan(shadowAng) / (2 * camera.tanHalfFov()) : 0;
    f.caStrength = bh.visible ? 0.0016 : 0;
    f.transit = STATE.transit;
    f.fade = STATE.fade;
    f.morse = tess.morse;
    f.farParticleOffset = 0; f.farParticleCount = 0;
    f.nearParticleOffset = 0; f.nearParticleCount = 0;
    return f;
  }

  /* ------------------------------------------------------------ the loop */
  let frameCount = 0;
  function tick(now) {
    // Self-test hook: render N frames then halt (deterministic screenshots).
    if (STATE.debug.frames && ++frameCount > STATE.debug.frames) {
      window.__READY = true;
      stop();
      return;
    }
    rafId = requestAnimationFrame(tick);
    if (STATE.contextLost) return;
    const dt = Math.min((now - lastT) / 1000 || 0.016, 0.1);
    lastT = now;

    // --- simulation ---
    const simDt = dt * STATE.timeScale * SIM_RATE;
    STATE.time += simDt;
    camera.update(dt);
    objects.update(simDt, dt * STATE.timeScale);
    scenes.update(dt);

    const camR = V3.len(camera.pos);
    STATE.camR = camR;
    const vc = STATE.mode === 'ship' ? Math.min(V3.len(camera.vel), 0.95) : 0;
    const grav = PHYS.dilationStatic(Math.max(camR, 1.001));
    STATE.camDilation = STATE.mode === 'tesseract'
      ? 0
      : grav * Math.sqrt(Math.max(1 - vc * vc, 0));
    STATE.obsClock += dt * STATE.timeScale;
    STATE.missionClock += dt * STATE.timeScale * STATE.camDilation;

    // Reticle: does the center ray's impact parameter graze the photon ring?
    const bv = camera.basisVectors();
    const toBH = V3.norm(V3.scale(camera.pos, -1));
    const cosA = V3.dot(bv.fwd, toBH);
    const sinA = Math.sqrt(Math.max(1 - cosA * cosA, 0));
    const bCenter = PHYS.impactParam(camR, sinA);
    STATE.reticleOnRing = cosA > 0 && Math.abs(bCenter - CONST.B_CRIT) < 0.4;

    // --- render ---
    const frame = buildFrame();
    if (frame.scene === 'blackhole') {
      const pk = objects.pack(camera.pos);
      renderer.uploadParticles(pk.data, pk.vertexCount);
      frame.nearParticleOffset = pk.nearOffset;
      frame.nearParticleCount = pk.nearCount;
      frame.farParticleOffset = pk.farOffset;
      frame.farParticleCount = pk.farCount;
    }
    renderer.renderFrame(frame);

    // --- HUD + audio ---
    let velScreen = null;
    if (STATE.mode === 'ship' && vc > 0.01) {
      velScreen = [V3.dot(camera.vel, bv.right), V3.dot(camera.vel, bv.up)];
    }
    hud.update(dt, {
      camR, vc, velScreen,
      camDilation: STATE.camDilation,
      probe: objects.probe.active ? objects.probe : null,
    });
    hud.updateMarkers(camera, canvas.clientWidth, canvas.clientHeight);
    audio.update(camR, V3.len(V3.sub(camera.pos, CONST.WORM_POS)));

    // --- quality manager ---
    frameEMA = frameEMA * 0.92 + dt * 1000 * 0.08;
    STATE.fps = STATE.fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
    qualityTimer += dt;
    if (qualityTimer > 0.6 && STATE.autoScale) {
      qualityTimer = 0;
      if (frameEMA > 17.5) {
        STATE.renderScale = Math.max(STATE.renderScale - 0.07, 0.5);
        if (STATE.renderScale <= 0.5) slowStreak++; else slowStreak = 0;
      } else if (frameEMA < 13.0 && STATE.renderScale < 1) {
        STATE.renderScale = Math.min(STATE.renderScale + 0.04, 1);
        slowStreak = 0;
      }
      // Persistently slow at minimum scale → drop a quality tier (down to LOW).
      if (slowStreak >= 4) {
        slowStreak = 0;
        const i = QUALITY_ORDER.indexOf(STATE.quality);
        if (i > 0) {
          STATE.quality = QUALITY_ORDER[i - 1];
          STATE.renderScale = 0.75;
          if (STATE.quality === 'LOW') STATE.maxDPR = Math.min(STATE.maxDPR, 1.25);
          resize();                       // re-apply the (possibly lower) DPR cap
          rebuildStars();                 // apply the lower tier's star budget
          hud.syncQualitySelect();
          hud.log(`Render load high — dropping to ${STATE.quality}.`);
        }
      }
    }
  }

  function start() {
    if (running) return;
    running = true;
    lastT = performance.now();
    rafId = requestAnimationFrame(tick);
  }

  function stop() {
    running = false;
    cancelAnimationFrame(rafId);
  }

  /* ----------------------------------------------------------- lifecycle */
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stop(); }
    else if (STATE.booted) { start(); }
  });

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    STATE.contextLost = true;
    hud.log('GPU context lost — recovering…');
  });

  canvas.addEventListener('webglcontextrestored', async () => {
    // Every GL object died with the context: rebuild VAOs/buffers (initGL),
    // then programs, LUT texture, star buffer; targets lazily via ensureTargets.
    // A second loss (or a link failure) during recompile must NOT leave the
    // app frozen with contextLost stuck true and an unhandled rejection.
    try {
      renderer.programs = {};
      renderer.targets = {};
      renderer.rw = renderer.rh = 0;
      renderer.starVAO = null;
      renderer.lutTex = null;
      renderer.initGL();
      await renderer.compileAll(() => {});
      if (renderer.lut) renderer.uploadLUT(renderer.lut);
      else STATE.useLUT = false;          // never sample a missing LUT texture
      rebuildStars();
      STATE.contextLost = false;
      hud.log('GPU context restored.');
    } catch (err) {
      console.error(err);
      window.__errors.push('context restore failed: ' + (err && err.message));
      hud.log('GPU restore failed — reload required.');
    }
  });

  /* --------------------------------------------------------------- go */
  resize();
  boot();

  // Dev/self-test handle (used by the headless interaction harness).
  window.__app = { camera, objects, scenes, renderer, audio, hud };
})();
