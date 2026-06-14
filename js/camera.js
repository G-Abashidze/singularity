/* ============================================================================
 * SINGULARITY — camera.js
 * Two camera modes around the hole (origin, r_s = 1):
 *   • Orbit: inertial drag-to-orbit + scroll dolly (clamped at 1.2 r_s),
 *     slow idle drift (disabled under prefers-reduced-motion).
 *   • Ship:  6-DoF — WASD/QE + mouse look, Shift boost. Velocity is stored
 *     in units of c (c = 1 in sim units) and capped at 0.95c; it feeds the
 *     relativistic aberration in the shaders.
 * ========================================================================== */
'use strict';

class CameraRig {
  constructor() {
    // Orbit state
    this.az = 0.6;
    this.el = 0.12;                 // slightly above the disk plane
    this.r = 13.0;
    this.azVel = 0; this.elVel = 0;
    this.idleTimer = 0;

    // Ship state
    this.pos = [0, 0, 13];
    this.quat = QUAT.identity();
    this.vel = [0, 0, 0];           // units of c

    this.keys = Object.create(null);
    this.dragging = false;
    this.lastTouchDist = 0;
    this.fovDeg = STATE.fovDeg;
  }

  /* ------------------------------------------------------------ orbit */
  orbitPos() {
    const ce = Math.cos(this.el);
    return [
      this.r * Math.sin(this.az) * ce,
      this.r * Math.sin(this.el),
      this.r * Math.cos(this.az) * ce,
    ];
  }

  enterShip() {
    if (STATE.mode === 'ship') return;
    this.pos = this.orbitPos();
    // Face the hole: build quaternion from current orbit look direction.
    const fwd = V3.norm(V3.scale(this.pos, -1));
    this.quat = this.quatFromForward(fwd);
    this.vel = [0, 0, 0];
    STATE.mode = 'ship';
  }

  enterOrbit() {
    if (STATE.mode === 'orbit') return;
    // Re-derive orbit angles from the ship position.
    const p = this.pos;
    this.r = MU.clamp(V3.len(p), CONST.MIN_ORBIT_R, CONST.MAX_ORBIT_R);
    this.el = Math.asin(MU.clamp(p[1] / (V3.len(p) || 1), -0.99, 0.99));
    this.az = Math.atan2(p[0], p[2]);
    this.azVel = this.elVel = 0;
    STATE.mode = 'orbit';
  }

  quatFromForward(fwd) {
    const up0 = Math.abs(fwd[1]) > 0.96 ? [1, 0, 0] : [0, 1, 0];
    const right = V3.norm(V3.cross(fwd, up0));
    const up = V3.cross(right, fwd);
    // Columns right/up/back → quaternion (standard matrix→quat).
    const m = [right, up, V3.scale(fwd, -1)];
    const tr = m[0][0] + m[1][1] + m[2][2];
    let q;
    if (tr > 0) {
      const s = Math.sqrt(tr + 1) * 2;
      q = [(m[1][2] - m[2][1]) / s, (m[2][0] - m[0][2]) / s, (m[0][1] - m[1][0]) / s, s / 4];
    } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
      const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
      q = [s / 4, (m[1][0] + m[0][1]) / s, (m[2][0] + m[0][2]) / s, (m[1][2] - m[2][1]) / s];
    } else if (m[1][1] > m[2][2]) {
      const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
      q = [(m[1][0] + m[0][1]) / s, s / 4, (m[2][1] + m[1][2]) / s, (m[2][0] - m[0][2]) / s];
    } else {
      const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
      q = [(m[2][0] + m[0][2]) / s, (m[2][1] + m[1][2]) / s, s / 4, (m[0][1] - m[1][0]) / s];
    }
    return QUAT.norm(q);
  }

  /* ------------------------------------------------------------ input */
  onDragStart() { this.dragging = true; this.idleTimer = 0; }
  onDragEnd() { this.dragging = false; }

  onDragMove(dx, dy) {
    this.idleTimer = 0;
    if (STATE.mode === 'orbit') {
      this.azVel = -dx * 0.0035;
      this.elVel = -dy * 0.0035;
      this.az += this.azVel; this.el += this.elVel;
      this.el = MU.clamp(this.el, -1.45, 1.45);
    } else if (STATE.mode === 'ship' || STATE.mode === 'tesseract') {
      this.lookDelta(dx, dy);
    }
  }

  lookDelta(dx, dy) {
    const yaw = QUAT.fromAxisAngle([0, 1, 0], -dx * 0.0022);
    const pitch = QUAT.fromAxisAngle([1, 0, 0], -dy * 0.0022);
    // Local-axis rotations: q' = q * pitch (local), then yaw around local up.
    this.quat = QUAT.norm(QUAT.mul(QUAT.mul(this.quat, yaw), pitch));
  }

  onWheel(deltaY) {
    this.idleTimer = 0;
    if (STATE.mode !== 'orbit') return;
    this.r *= Math.exp(deltaY * 0.0011);
    this.r = MU.clamp(this.r, CONST.MIN_ORBIT_R, CONST.MAX_ORBIT_R);
  }

  onPinch(dist) {
    if (this.lastTouchDist > 0 && STATE.mode === 'orbit') {
      this.r *= this.lastTouchDist / dist;
      this.r = MU.clamp(this.r, CONST.MIN_ORBIT_R, CONST.MAX_ORBIT_R);
    }
    this.lastTouchDist = dist;
  }

  /* ----------------------------------------------------------- update */
  update(dt) {
    this.fovDeg += (STATE.fovDeg - this.fovDeg) * MU.damp(8, dt);

    if (STATE.mode === 'orbit') {
      if (!this.dragging) {
        this.az += this.azVel; this.el += this.elVel;
        this.el = MU.clamp(this.el, -1.45, 1.45);
        const k = Math.exp(-3.2 * dt);
        this.azVel *= k; this.elVel *= k;
        this.idleTimer += dt;
        if (this.idleTimer > 8 && !STATE.reducedMotion) {
          this.az += dt * 0.018;            // slow automatic drift when idle
        }
      }
      this.pos = this.orbitPos();
      this.vel = [0, 0, 0];
      return;
    }

    if (STATE.mode === 'ship') {
      const k = this.keys;
      const boost = (k['ShiftLeft'] || k['ShiftRight']) ? 4.0 : 1.0;
      const thrust = 0.55 * boost;
      let a = [0, 0, 0];
      const fwd = QUAT.rotate(this.quat, [0, 0, -1]);
      const right = QUAT.rotate(this.quat, [1, 0, 0]);
      const up = QUAT.rotate(this.quat, [0, 1, 0]);
      if (k['KeyW']) a = V3.add(a, fwd);
      if (k['KeyS']) a = V3.sub(a, fwd);
      if (k['KeyD']) a = V3.add(a, right);
      if (k['KeyA']) a = V3.sub(a, right);
      if (k['KeyE']) a = V3.add(a, up);
      if (k['KeyQ']) a = V3.sub(a, up);
      const accelerating = V3.len(a) > 0.01;
      if (accelerating) a = V3.scale(V3.norm(a), thrust);
      this.vel = V3.add(this.vel, V3.scale(a, dt));
      if (!accelerating) this.vel = V3.scale(this.vel, Math.exp(-0.8 * dt));
      const sp = V3.len(this.vel);
      if (sp > 0.95) this.vel = V3.scale(this.vel, 0.95 / sp);
      this.pos = V3.add(this.pos, V3.scale(this.vel, dt * 6.0));
      // (×6: one unit of c covers 6 r_s/s of *map* distance so flight feels
      // navigable; the HUD's v/c reads the true capped velocity.)
      const rr = V3.len(this.pos);
      if (rr > CONST.MAX_ORBIT_R * 2.2) {
        this.pos = V3.scale(this.pos, (CONST.MAX_ORBIT_R * 2.2) / rr);
        this.vel = [0, 0, 0];
      }
    }

    if (STATE.mode === 'tesseract') {
      // Slow drift through the lattice; mouse look only.
      const fwd = QUAT.rotate(this.quat, [0, 0, -1]);
      const drift = STATE.reducedMotion ? 0 : 0.22;
      this.pos = V3.add(this.pos, V3.scale(fwd, drift * dt));
    }
  }

  /* --------------------------------------------------------- frame out */
  basisVectors() {
    if (STATE.mode === 'orbit') {
      const fwd = V3.norm(V3.scale(this.pos, -1));
      const up0 = Math.abs(fwd[1]) > 0.96 ? [1, 0, 0] : [0, 1, 0];
      const right = V3.norm(V3.cross(fwd, up0));
      const up = V3.cross(right, fwd);
      return { right, up, back: V3.scale(fwd, -1), fwd };
    }
    const right = QUAT.rotate(this.quat, [1, 0, 0]);
    const up = QUAT.rotate(this.quat, [0, 1, 0]);
    const back = QUAT.rotate(this.quat, [0, 0, 1]);
    return { right, up, back, fwd: V3.scale(back, -1) };
  }

  /* Column-major 3×3 for the shaders: columns = right, up, back. Fills `out`
   * (a Float32Array(9)) when provided to avoid per-frame allocation. */
  basisMatrix(out) {
    const b = this.basisVectors();
    const m = out || new Float32Array(9);
    m[0] = b.right[0]; m[1] = b.right[1]; m[2] = b.right[2];
    m[3] = b.up[0];    m[4] = b.up[1];    m[5] = b.up[2];
    m[6] = b.back[0];  m[7] = b.back[1];  m[8] = b.back[2];
    return m;
  }

  tanHalfFov() {
    return Math.tan((this.fovDeg * Math.PI) / 360);
  }

  /* Screen px → world ray direction (for aiming throws). */
  screenRay(px, py, w, h) {
    const b = this.basisVectors();
    const ndcX = (px / w) * 2 - 1, ndcY = 1 - (py / h) * 2;
    const t = this.tanHalfFov();
    return V3.norm(V3.add(
      V3.add(V3.scale(b.right, ndcX * t * (w / h)), V3.scale(b.up, ndcY * t)),
      b.fwd));
  }

  /* World point → fractional CSS coords {x, y, visible} (for HUD markers). */
  project(world, w, h) {
    const b = this.basisVectors();
    const rel = V3.sub(world, this.pos);
    const x = V3.dot(rel, b.right), y = V3.dot(rel, b.up), z = V3.dot(rel, b.back);
    if (z > -1e-4) return { x: 0, y: 0, visible: false };
    const t = this.tanHalfFov();
    const ndcX = (x / -z) / (t * (w / h));
    const ndcY = (y / -z) / t;
    return {
      x: (ndcX + 1) / 2,
      y: 1 - (ndcY + 1) / 2,
      visible: Math.abs(ndcX) < 1.15 && Math.abs(ndcY) < 1.15,
    };
  }
}
