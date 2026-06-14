/* ============================================================================
 * SINGULARITY — hud.js
 * Sci-fi instrument layer (DOM):
 *   • Boot sequence with type-on log tied to REAL init steps → [ INITIATE ]
 *   • Corner telemetry — every value computed from live simulation state
 *   • Physics info markers (ⓘ) with accurate explanation cards
 *   • Parameter panel, probe clock panel, throw-aim overlay, ship cockpit
 *   • Deadpan ship-AI status log (humor setting: 75%)
 * ========================================================================== */
'use strict';

const AI_LINES = [
  'Gravity remains undefeated.',
  'Reminder: the photon ring is not a docking target.',
  'Hull integrity: theoretical.',
  'Recommend against crossing the event horizon. Again.',
  'Spaghettification is not covered by your insurance tier.',
  'Disk temperature: several thousand kelvin. Windows stay closed.',
  'Time dilation active. Your deadlines will still find you.',
  'Note: the far side of the anomaly appears on no chart.',
  'Escape velocity locally exceeds c. Filing under: problems.',
  'All systems nominal. Statistically unusual.',
  'That star just became two stars. Optics, not mitosis.',
  'Orbit stable. Existential dread: manageable.',
  'Survival odds recalculated. You do not want them.',
  'Frame dragging detected. Not a hull malfunction.',
  'Telemetry suggests awe. Carry on.',
];

const INFO_CARDS = {
  horizon: {
    title: 'EVENT HORIZON — r = 1 r_s',
    body: 'The point of no return. Inside this radius, all futures point inward; ' +
      'not even light can escape, which is why the central region renders pure ' +
      'black. Nothing special is felt crossing it — for this mass, tidal forces ' +
      'at the horizon are survivable. Leaving, however, is not physics-compliant.',
    anchor: () => [0, 1.25, 0],
  },
  photon: {
    title: 'PHOTON SPHERE — r = 1.5 r_s',
    body: 'Here gravity bends light into circular orbits. They are unstable: a ' +
      'photon grazing this radius can loop the hole once, twice, many times ' +
      'before escaping — those near-trapped paths stack up into the thin bright ' +
      'ring hugging the shadow. Its apparent edge corresponds to impact ' +
      'parameter b = (3√3/2) r_s ≈ 2.6 r_s.',
    anchor: () => [1.1, 1.1, 0],
  },
  isco: {
    title: 'ISCO — INNERMOST STABLE CIRCUIT',
    body: 'Inside the innermost stable circular orbit (3 r_s for a non-spinning ' +
      'hole, closer in with spin) no stable orbits exist: gas spirals in and ' +
      'plunges. That is why the disk has a sharp inner edge. Orbital speed ' +
      'there is already 0.5c, which powers the strong Doppler beaming you see.',
    anchor: () => [STATE.diskInner * 0.98, 0.18, 0],
  },
  lensing: {
    title: 'GRAVITATIONAL LENSING',
    body: 'Mass curves spacetime and light follows that curvature. Objects ' +
      'behind the hole stay visible: their light bends around it, splitting ' +
      'into a bright primary image and a fainter secondary image on the other ' +
      'side. On perfect alignment the two merge into an Einstein ring. The ' +
      'disk’s far side is lensed over and under the shadow — you see its top ' +
      'and bottom at once.',
    anchor: () => [0, 2.9, 0],
  },
  anomaly: {
    title: 'ANOMALY — TRAVERSABLE WORMHOLE',
    body: 'A hypothetical shortcut between two regions of spacetime, held open ' +
      'by exotic matter. Unlike the black hole it has no horizon: light passes ' +
      'through. Rays grazing the throat are bent hard, smearing the other ' +
      'galaxy into a ring around its rim. Approach in ship mode [F] to transit.',
    anchor: () => CONST.WORM_POS,
  },
};

class HUD {
  constructor() {
    this.el = (id) => document.getElementById(id);
    this.aiTimer = 18;
    this.glitchTimer = 7;
    this.telemetryTimer = 0;
    this.logLines = [];
    this.markerEls = {};
    this.onInitiate = null;
    this.bootDone = false;
  }

  /* ------------------------------------------------------------- boot */
  bootPrint(text) {
    const log = this.el('boot-log');
    const line = document.createElement('div');
    line.className = 'boot-line';
    log.appendChild(line);
    return new Promise((resolve) => {
      let i = 0;
      const tick = () => {
        i = Math.min(i + 3, text.length);
        line.textContent = text.slice(0, i);
        if (i < text.length) setTimeout(tick, 12);
        else resolve(line);
      };
      tick();
    });
  }

  /* A boot task line with live progress percentage, tied to real work. */
  async bootTask(text) {
    const line = await this.bootPrint(text);
    const status = document.createElement('span');
    status.className = 'boot-status';
    line.appendChild(status);
    return {
      progress: (p) => { status.textContent = ` ${Math.round(p * 100)}%`; },
      done: () => { status.textContent = ' OK'; status.classList.add('ok'); },
      fail: (msg) => { status.textContent = ` FAILED — ${msg}`; status.classList.add('fail'); },
    };
  }

  showInitiate() {
    const btn = this.el('initiate');
    btn.classList.add('ready');
    btn.addEventListener('click', () => {
      this.el('boot').classList.add('hidden');
      this.bootDone = true;
      if (this.onInitiate) this.onInitiate();
    }, { once: true });
  }

  /* --------------------------------------------------------- markers */
  buildMarkers(onOpen) {
    const root = this.el('markers');
    for (const key of Object.keys(INFO_CARDS)) {
      const m = document.createElement('button');
      m.className = 'marker';
      m.textContent = 'ⓘ';
      m.title = INFO_CARDS[key].title;
      m.addEventListener('click', (e) => { e.stopPropagation(); onOpen(key); });
      root.appendChild(m);
      this.markerEls[key] = m;
    }
  }

  openCard(key) {
    const c = INFO_CARDS[key];
    this.el('card-title').textContent = c.title;
    this.el('card-body').textContent = c.body;
    this.el('info-card').classList.remove('hidden');
  }

  closeCard() { this.el('info-card').classList.add('hidden'); }

  updateMarkers(camera, w, h) {
    const show = STATE.hudVisible && STATE.booted && STATE.mode !== 'tesseract';
    for (const key of Object.keys(this.markerEls)) {
      const el = this.markerEls[key];
      if (!show) { el.style.display = 'none'; continue; }
      const p = camera.project(INFO_CARDS[key].anchor(), w, h);
      if (!p.visible) { el.style.display = 'none'; continue; }
      el.style.display = 'block';
      el.style.left = (p.x * 100) + '%';
      el.style.top = (p.y * 100) + '%';
    }
  }

  /* -------------------------------------------------------------- log */
  log(line) {
    this.logLines.push(line);
    if (this.logLines.length > 4) this.logLines.shift();
    const el = this.el('ai-log');
    el.innerHTML = this.logLines
      .map((l, i) => `<div style="opacity:${0.45 + 0.55 * (i / Math.max(this.logLines.length - 1, 1))}">&gt; ${l}</div>`)
      .join('');
  }

  /* -------------------------------------------------------- telemetry */
  formatKm(km) {
    if (km >= 1e9) return (km / 1e9).toFixed(2) + 'B km';
    if (km >= 1e6) return (km / 1e6).toFixed(2) + 'M km';
    if (km >= 1e3) return (km / 1e3).toFixed(1) + 'k km';
    return km.toFixed(0) + ' km';
  }

  formatClock(s) {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${ss.toFixed(1).padStart(4, '0')}`;
  }

  update(dt, sim) {
    if (!STATE.booted) return;

    // AI status lines on a lazy random cadence.
    this.aiTimer -= dt;
    if (this.aiTimer <= 0) {
      this.log(AI_LINES[Math.floor(Math.random() * AI_LINES.length)]);
      this.aiTimer = 45 + Math.random() * 70;
    }

    // Occasional single-frame glitch (disabled for reduced motion).
    if (!STATE.reducedMotion) {
      this.glitchTimer -= dt;
      if (this.glitchTimer <= 0) {
        const hud = this.el('hud');
        hud.classList.add('glitch');
        setTimeout(() => hud.classList.remove('glitch'), 60);
        this.glitchTimer = 9 + Math.random() * 22;
      }
    }

    this.telemetryTimer -= dt;
    if (this.telemetryTimer > 0) return;
    this.telemetryTimer = 0.1;                      // 10 Hz text refresh

    const r = sim.camR;
    const rsKm = PHYS.rsKm();
    const distRs = Math.max(r - 1, 0);
    const vOrb = PHYS.orbitalBeta(r);
    const vEsc = PHYS.escapeBeta(r);

    this.el('t-dist').textContent = `${distRs.toFixed(2)} r_s  ·  ${this.formatKm(distRs * rsKm)}`;
    this.el('t-rs').textContent = `${this.formatKm(rsKm)}  (M = ${STATE.massSolar.toExponential(1)} M☉)`;
    this.el('t-dil').textContent = sim.camDilation.toFixed(4);
    this.el('t-vc').textContent = sim.vc.toFixed(3) + ' c';
    this.el('t-vorb').textContent = vOrb < 1 ? vOrb.toFixed(3) + ' c' : '— (inside photon sphere)';
    this.el('t-vesc').textContent = vEsc < 1 ? vEsc.toFixed(3) + ' c' : '— (inside horizon)';
    this.el('t-obs').textContent = this.formatClock(STATE.obsClock);
    this.el('t-mission').textContent = this.formatClock(STATE.missionClock);
    this.el('t-fps').textContent = `${STATE.fps.toFixed(0)} fps`;
    this.el('t-quality').textContent =
      `${STATE.quality} · scale ${(STATE.renderScale * 100).toFixed(0)}%` +
      (STATE.useLUT ? ' · LUT' : ' · FULL-INT');
    this.el('t-mode').textContent =
      STATE.mode === 'ship' ? 'SHIP — 6DOF' :
      STATE.mode === 'tesseract' ? '— INTERIOR —' :
      STATE.throwMode ? 'ORBIT · THROW ARMED' : 'ORBIT';

    // Reticle highlight when aimed at the photon ring.
    this.el('reticle').classList.toggle('hot', STATE.reticleOnRing);

    // Ship overlay
    const ship = STATE.mode === 'ship';
    this.el('cockpit').classList.toggle('hidden', !ship || !STATE.hudVisible);
    if (ship) {
      this.el('ship-speed').textContent = `v = ${sim.vc.toFixed(3)} c`;
      // Velocity vector indicator: arrow toward the camera-local direction
      // of travel, length scaled with speed.
      const arrow = this.el('velvec').firstElementChild;
      if (sim.vc > 0.01 && sim.velScreen) {
        const ang = Math.atan2(sim.velScreen[0], sim.velScreen[1]);
        arrow.style.display = 'block';
        arrow.style.transform =
          `translateX(-50%) rotate(${(ang * 180 / Math.PI).toFixed(1)}deg) ` +
          `translateY(${(-9 - sim.vc * 10).toFixed(1)}px) scaleY(${(0.4 + sim.vc).toFixed(2)})`;
      } else {
        arrow.style.display = 'none';
      }
    }

    // Probe panel
    if (STATE.probeActive && sim.probe) {
      this.el('p-obs').textContent = this.formatClock(STATE.obsClock);
      this.el('p-tau').textContent = this.formatClock(sim.probe.tau);
      this.el('p-ratio').textContent = sim.probe.dil.toFixed(4);
      this.el('p-r').textContent = sim.probe.r.toFixed(2) + ' r_s';
      this.el('p-regime').textContent = sim.probe.r >= 3
        ? 'circular orbit: dτ/dt = √(1 − 1.5 r_s/r)'
        : 'hovering on thrusters: dτ/dt = √(1 − r_s/r)';
    }
  }

  /* ------------------------------------------------------ visibility */
  setHudVisible(v) {
    STATE.hudVisible = v;
    this.el('hud').classList.toggle('hidden', !v);
  }

  showEject(v) { this.el('eject').classList.toggle('hidden', !v); }

  showProbePanel(v) { this.el('probe-panel').classList.toggle('hidden', !v); }

  /* ------------------------------------------------------- aim overlay */
  drawAim(ax, ay, bx, by) {
    const cv = this.el('aim');
    const ctx = cv.getContext('2d');
    cv.width = cv.clientWidth; cv.height = cv.clientHeight;
    ctx.clearRect(0, 0, cv.width, cv.height);
    const power = MU.clamp(Math.hypot(bx - ax, by - ay) / 260, 0, 1);
    ctx.strokeStyle = `rgba(150, 220, 255, ${0.4 + power * 0.6})`;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(ax, ay, 5 + power * 14, 0, Math.PI * 2); ctx.stroke();
    ctx.font = '11px "Share Tech Mono", monospace';
    ctx.fillStyle = 'rgba(150,220,255,0.9)';
    ctx.fillText(`POWER ${(power * 100).toFixed(0)}%`, ax + 12, ay - 10);
  }

  clearAim() {
    const cv = this.el('aim');
    cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
  }

  /* ------------------------------------------------------ param panel */
  bindPanel(handlers) {
    const bind = (id, fn, fmt) => {
      const input = this.el(id);
      const out = this.el(id + '-v');
      const apply = (isUser) => {
        const v = parseFloat(input.value);
        fn(v, isUser);
        if (out && fmt) out.textContent = fmt(v);
      };
      input.addEventListener('input', () => apply(true));
      apply(false);
    };

    bind('s-mass', (v) => { STATE.massSolar = Math.pow(10, v); },
      (v) => Math.pow(10, v).toExponential(1) + ' M☉');
    bind('s-spin', (v) => { STATE.spin = v; STATE.diskInner = PHYS.iscoKerr(v); },
      (v) => v.toFixed(2));
    bind('s-bright', (v) => { STATE.diskBrightness = v; }, (v) => v.toFixed(2));
    bind('s-temp', (v) => { STATE.diskTemp = v; }, (v) => v.toFixed(2));
    bind('s-dens', (v) => { STATE.diskDensity = v; }, (v) => v.toFixed(2));
    bind('s-stars', (v) => handlers.setStarCount(Math.round(v)), (v) => Math.round(v).toString());
    bind('s-bloom', (v) => { STATE.bloomStrength = v; }, (v) => v.toFixed(2));
    bind('s-fov', (v) => { STATE.fovDeg = v; }, (v) => v.toFixed(0) + '°');
    bind('s-tscale', (v) => { STATE.timeScale = v; }, (v) => v.toFixed(2) + '×');
    bind('s-scale', (v, isUser) => {
      if (!isUser) return;            // don't clobber auto-scaling on init
      STATE.renderScale = v;
      STATE.autoScale = false;
      this.el('c-auto').checked = false;
    }, (v) => (v * 100).toFixed(0) + '%');
    bind('s-volume', (v) => handlers.setVolume(v), (v) => (v * 100).toFixed(0) + '%');
    bind('s-probe-r', (v) => { STATE.probeHoldR = v; }, (v) => v.toFixed(2) + ' r_s');

    this.el('c-auto').addEventListener('change', (e) => { STATE.autoScale = e.target.checked; });
    this.el('c-lut').addEventListener('change', (e) => { STATE.useLUT = e.target.checked; });
    this.el('sel-quality').addEventListener('change', (e) => handlers.setQuality(e.target.value));

    this.el('panel-toggle').addEventListener('click', () => {
      this.el('panel').classList.toggle('collapsed');
    });
    this.el('btn-throw').addEventListener('click', () => handlers.toggleThrow());
    this.el('btn-probe').addEventListener('click', () => handlers.toggleProbe());
    this.el('card-close').addEventListener('click', () => this.closeCard());
    this.el('eject').addEventListener('click', () => handlers.eject());
  }

  /* Reflect externally-changed state into the panel controls. */
  syncQualitySelect() {
    this.el('sel-quality').value = STATE.quality;
  }
}
