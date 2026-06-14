/* ============================================================================
 * SINGULARITY — audio.js
 * Fully procedural ambient audio (Web Audio API, zero samples):
 *   • Layered drone: detuned low oscillators → swept lowpass → feedback
 *     delay network ("cathedral" tail) with a slow LFO swell.
 *   • Sub layer + soft metronomic tick (every 1.25 s) that swell with
 *     proximity to the horizon.
 *   • Airy shimmer cluster that rises near the wormhole.
 *   • Whoosh with pitch-drop for wormhole transit / tesseract entry.
 * Built only after the INITIATE click (autoplay-policy gate).
 * ========================================================================== */
'use strict';

class AudioEngine {
  constructor() {
    this.ready = false;
    this.ctx = null;
    this.nextTick = 0;
  }

  init() {
    if (this.ready) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    // Master chain: gentle compressor keeps swells from clipping.
    this.master = ctx.createGain();
    this.master.gain.value = STATE.muted ? 0 : STATE.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 24; comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);

    // --- Drone: three detuned oscillator pairs → lowpass → delay net ----
    this.droneFilter = ctx.createBiquadFilter();
    this.droneFilter.type = 'lowpass';
    this.droneFilter.frequency.value = 360;
    this.droneFilter.Q.value = 0.7;
    const droneGain = ctx.createGain();
    droneGain.gain.value = 0.16;
    this.droneFilter.connect(droneGain);
    droneGain.connect(this.master);

    // Feedback delay network — long, dark "cathedral" tail.
    const d1 = ctx.createDelay(3); d1.delayTime.value = 0.83;
    const d2 = ctx.createDelay(3); d2.delayTime.value = 1.27;
    const f1 = ctx.createGain(); f1.gain.value = 0.42;
    const f2 = ctx.createGain(); f2.gain.value = 0.38;
    const dlp = ctx.createBiquadFilter();
    dlp.type = 'lowpass'; dlp.frequency.value = 1600;
    droneGain.connect(d1); droneGain.connect(d2);
    d1.connect(f1).connect(dlp); d2.connect(f2).connect(dlp);
    dlp.connect(d1);                                  // cross-feed loop
    const wet = ctx.createGain(); wet.gain.value = 0.5;
    dlp.connect(wet).connect(this.master);

    const baseFreqs = [55, 82.41, 110];
    for (const f of baseFreqs) {
      for (const det of [-6, 6]) {
        const o = ctx.createOscillator();
        o.type = f < 60 ? 'sawtooth' : 'sine';
        o.frequency.value = f;
        o.detune.value = det;
        const g = ctx.createGain();
        g.gain.value = f < 60 ? 0.05 : 0.09;
        o.connect(g).connect(this.droneFilter);
        o.start();
      }
    }

    // Slow LFO swell on the drone filter cutoff.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.045;
    const lfoG = ctx.createGain();
    lfoG.gain.value = 130;
    lfo.connect(lfoG).connect(this.droneFilter.frequency);
    lfo.start();

    // --- Sub layer (proximity-driven) -----------------------------------
    this.subGain = ctx.createGain(); this.subGain.gain.value = 0;
    for (const f of [34, 28.5]) {
      const o = ctx.createOscillator();
      o.type = 'sine'; o.frequency.value = f;
      const g = ctx.createGain(); g.gain.value = 0.5;
      o.connect(g).connect(this.subGain);
      o.start();
    }
    this.subGain.connect(this.master);

    // --- Tick bus ---------------------------------------------------------
    this.tickGain = ctx.createGain();
    this.tickGain.gain.value = 0.05;
    this.tickGain.connect(this.master);
    this.nextTick = ctx.currentTime + 0.5;

    // --- Wormhole shimmer cluster ----------------------------------------
    this.shimmerGain = ctx.createGain(); this.shimmerGain.gain.value = 0;
    [1244, 1866, 2489].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.type = 'sine'; o.frequency.value = f;
      const am = ctx.createGain(); am.gain.value = 0.0;
      const amLFO = ctx.createOscillator();
      amLFO.frequency.value = 0.13 + i * 0.07;
      const amDepth = ctx.createGain(); amDepth.gain.value = 0.045;
      amLFO.connect(amDepth).connect(am.gain);
      o.connect(am).connect(this.shimmerGain);
      o.start(); amLFO.start();
    });
    this.shimmerGain.connect(this.master);

    // Reusable noise buffer for whooshes (generated, not sampled).
    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = this.noiseBuf.getChannelData(0);
    let s = 1234567;
    for (let i = 0; i < len; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      ch[i] = (s / 0x3fffffff) - 1;
    }

    this.ready = true;
  }

  /* Per-frame parameter drive. camR in r_s; wormDist in sim units. */
  update(camR, wormDist) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    // Proximity 0 (far) → 1 (at the horizon).
    const p = MU.clamp(1.6 / Math.max(camR - 0.9, 0.25) - 0.12, 0, 1);
    this.subGain.gain.setTargetAtTime(p * p * 0.55, t, 0.4);
    this.tickGain.gain.setTargetAtTime(0.03 + p * 0.22, t, 0.4);
    this.droneFilter.frequency.setTargetAtTime(330 + p * 720, t, 0.8);

    const sh = 0.12 / (1 + Math.pow(wormDist / 5.5, 2));
    this.shimmerGain.gain.setTargetAtTime(sh, t, 0.5);

    // Schedule metronomic ticks (1.25 s) slightly ahead of time.
    while (this.nextTick < t + 0.3) {
      this.tick(this.nextTick);
      this.nextTick += 1.25;
    }
  }

  tick(at) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(1180, at);
    o.frequency.exponentialRampToValueAtTime(640, at + 0.05);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.8, at + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.09);
    o.connect(g).connect(this.tickGain);
    o.start(at); o.stop(at + 0.12);
  }

  /* Deep whoosh with pitch drop — wormhole transit, tesseract entry/exit. */
  whoosh(strength = 1) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(1500, t);
    bp.frequency.exponentialRampToValueAtTime(150, t + 1.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.65 * strength, t + 0.18);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.9);
    src.connect(bp).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 2);

    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(130, t);
    o.frequency.exponentialRampToValueAtTime(36, t + 1.4);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.exponentialRampToValueAtTime(0.5 * strength, t + 0.25);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);
    o.connect(og).connect(this.master);
    o.start(t); o.stop(t + 2);
  }

  setMuted(m) {
    STATE.muted = m;
    if (!this.ready) return;
    this.master.gain.setTargetAtTime(m ? 0 : STATE.volume, this.ctx.currentTime, 0.08);
  }

  setVolume(v) {
    STATE.volume = v;
    if (!this.ready || STATE.muted) return;
    this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.08);
  }
}
