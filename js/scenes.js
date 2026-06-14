/* ============================================================================
 * SINGULARITY — scenes.js
 * Scene transitions:
 *   • Wormhole transit (both directions): flying the ship into the anomaly
 *     ramps a radial-streak tunnel effect, swaps the universe at the apex
 *     (different sky, tinted disk), and ejects the camera out the far side —
 *     with the wormhole behind you leading home.
 *   • Event-horizon crossing (ship mode): fades through black into the
 *     tesseract — an endless warm lattice where one light pulses Morse for
 *     "STAY". After ~20 s, or on [ EJECT ], you are returned safely outside.
 * ========================================================================== */
'use strict';

const MORSE_UNIT = 0.17; // seconds per Morse unit

/* Build the on/off timeline for "STAY": S=···  T=−  A=·−  Y=−·−− */
function buildMorse(word) {
  const map = { S: [1, 1, 1], T: [3], A: [1, 3], Y: [3, 1, 3, 3] };
  const seq = [];
  for (const ch of word) {
    const marks = map[ch];
    marks.forEach((m, i) => {
      seq.push([m, true]);
      seq.push([i === marks.length - 1 ? 3 : 1, false]);
    });
  }
  seq[seq.length - 1][0] = 7;            // word gap before repeating
  const total = seq.reduce((s, e) => s + e[0], 0);
  return { seq, total };
}

class SceneDirector {
  constructor(camera, audio, hud) {
    this.camera = camera;
    this.audio = audio;
    this.hud = hud;
    this.transitDir = 0;        // 1 ramping up, -1 ramping down
    this.tessTimer = 0;
    this.tessPhase = 'none';    // none | fadein | inside | fadeout
    this.morse = buildMorse('STAY');
    this.savedShipPos = null;
  }

  morseIntensity(t) {
    let m = (t / MORSE_UNIT) % this.morse.total;
    for (const [len, on] of this.morse.seq) {
      if (m < len) return on ? 1 : 0;
      m -= len;
    }
    return 0;
  }

  update(dt) {
    this.updateWormhole(dt);
    this.updateTesseract(dt);
  }

  /* ------------------------------------------------------- wormhole */
  updateWormhole(dt) {
    if (STATE.mode === 'tesseract') return;
    const cam = this.camera;
    if (this.transitDir === 0 && STATE.transit === 0) {
      const d = V3.len(V3.sub(cam.pos, CONST.WORM_POS));
      if (d < CONST.WORM_R * 0.75 && STATE.mode === 'ship') {
        this.transitDir = 1;
        this.audio.whoosh();
        this.hud.log('Anomaly transit in progress — hold on.');
      }
    }
    if (this.transitDir === 1) {
      STATE.transit = Math.min(STATE.transit + dt / 0.8, 1);
      if (STATE.transit >= 1) {
        // Apex: swap universes and pass the ship through the throat.
        STATE.universe = 1 - STATE.universe;
        const rel = V3.sub(cam.pos, CONST.WORM_POS);
        cam.pos = V3.sub(CONST.WORM_POS, V3.scale(V3.norm(rel), CONST.WORM_R * 1.6));
        // Keep flying in the same direction, gently pushed outward.
        const out = V3.norm(V3.sub(cam.pos, CONST.WORM_POS));
        cam.vel = V3.scale(out, Math.max(V3.len(cam.vel), 0.12));
        this.transitDir = -1;
        this.hud.log(STATE.universe === 1
          ? 'Transit complete. This is not our galaxy.'
          : 'Transit complete. Home galaxy reacquired.');
      }
    } else if (this.transitDir === -1) {
      STATE.transit = Math.max(STATE.transit - dt / 1.1, 0);
      if (STATE.transit <= 0) this.transitDir = 0;
    }
  }

  /* ------------------------------------------------------ tesseract */
  enterTesseract() {
    this.tessPhase = 'fadein';
    this.tessTimer = 0;
    this.savedShipPos = V3.clone(this.camera.pos);
    console.log('MORSE: ... - .- -.--   [STAY]');
    this.hud.log('Interior detected. That should not be possible.');
    this.audio.whoosh(0.6);
  }

  eject() {
    if (this.tessPhase === 'inside') {
      this.tessPhase = 'fadeout';
      this.tessTimer = 0;
      this.audio.whoosh(1.2);
    }
  }

  updateTesseract(dt) {
    const cam = this.camera;
    if (this.tessPhase === 'none') {
      // Horizon crossing only happens under ship control.
      if (STATE.mode === 'ship' && V3.len(cam.pos) < 1.06) this.enterTesseract();
      return;
    }
    this.tessTimer += dt;
    if (this.tessPhase === 'fadein') {
      STATE.fade = Math.min(this.tessTimer / 1.1, 1);
      if (STATE.fade >= 1) {
        STATE.mode = 'tesseract';
        cam.pos = [0.35, 0.42, 0.27];
        cam.quat = QUAT.identity();
        cam.vel = [0, 0, 0];
        this.tessPhase = 'inside';
        this.tessTimer = 0;
        this.hud.showEject(true);
      }
    } else if (this.tessPhase === 'inside') {
      STATE.fade = Math.max(1 - this.tessTimer / 1.4, 0);
      if (this.tessTimer > 20) this.eject();
    } else if (this.tessPhase === 'fadeout') {
      STATE.fade = Math.min(this.tessTimer / 1.1, 1);
      if (STATE.fade >= 1 && STATE.mode === 'tesseract') {
        // Return safely outside the hole, pointed away from it.
        STATE.mode = 'ship';
        cam.pos = [2.2, 1.4, 7.5];
        cam.quat = cam.quatFromForward(V3.norm(cam.pos));
        cam.vel = V3.scale(V3.norm(cam.pos), 0.1);
        this.hud.showEject(false);
        this.hud.log('Ejected. Whatever that was, it said STAY. We did not.');
      } else if (STATE.mode === 'ship') {
        STATE.fade = Math.max(1 - (this.tessTimer - 1.1) / 1.2, 0);
        if (STATE.fade <= 0) { this.tessPhase = 'none'; STATE.fade = 0; }
      }
    }
  }

  /* Morse drive for the renderer. Returns a stable object (no per-frame
   * allocation — the render loop calls this every frame). */
  tesseractUniforms() {
    const u = this._tessU || (this._tessU = { morse: 0, morsePos: [2.5, 1.5, -6.0] });
    u.morse = STATE.mode === 'tesseract' ? this.morseIntensity(this.tessTimer) : 0;
    return u;
  }
}
