/* ============================================================================
 * SINGULARITY — objects.js
 * CPU-simulated bodies around the hole:
 *   • Thrown asteroids / small stars on 1PN-corrected trajectories
 *     (physics.js accel1PN). Approaching the hole, tidal acceleration
 *     (∝ 1/r³) stretches them radially; past a threshold they shred into a
 *     glowing debris stream that spirals in and feeds the accretion disk
 *     (hot spots passed to the disk shader as uniforms → bright streak+flare).
 *   • The time-dilation probe (G): holds/spirals at a chosen radius, its
 *     beacon blinking at its OWN proper rate and redshifting toward deep red
 *     as r → r_s.
 * All bodies render as lensed point emitters via the particle layer; a body
 * being stretched is drawn as a short chain of points along the radial
 * direction so the spaghettification is visible.
 * ========================================================================== */
'use strict';

class ObjectSystem {
  constructor() {
    this.bodies = [];          // intact thrown objects
    this.debris = [];          // shredded particle streams
    this.hotSpots = [];        // up to 8: {r, phi, age, strength}
    this.hotSpotArray = new Float32Array(32);
    this.probe = { active: false, r: 8, phi: 0, tau: 0, blink: 0, dil: 1 };
    this.maxDebris = 3200;
    // Particle vertex scratch buffer: aPos(3)+aColor(4)+aMeta(2) × 2 images.
    this.vertexData = new Float32Array(4096 * 2 * 9);
    this.flash = 0;            // brief flare when debris feeds the disk
  }

  /* ------------------------------------------------------------- throw */
  launch(camPos, dir, power, kind) {
    if (this.bodies.length >= 6) this.bodies.shift();
    const speed = 0.06 + power * 0.5;          // up to ~0.56 c
    this.bodies.push({
      pos: V3.add(camPos, V3.scale(dir, 1.2)),
      vel: V3.scale(dir, speed),
      kind,                                     // 'asteroid' | 'star'
      size: kind === 'star' ? 0.16 : 0.09,
      heat: 0,
      stretch: 1,
    });
  }

  /* RK4 integration of the 1PN equations of motion. */
  integrate(body, dt) {
    const f = (p, v) => PHYS.accel1PN(p, v);
    const p0 = body.pos, v0 = body.vel;
    const a1 = f(p0, v0);
    const p2 = V3.add(p0, V3.scale(v0, dt / 2)), v2 = V3.add(v0, V3.scale(a1, dt / 2));
    const a2 = f(p2, v2);
    const p3 = V3.add(p0, V3.scale(v2, dt / 2)), v3 = V3.add(v0, V3.scale(a2, dt / 2));
    const a3 = f(p3, v3);
    const p4 = V3.add(p0, V3.scale(v3, dt)), v4 = V3.add(v0, V3.scale(a3, dt));
    const a4 = f(p4, v4);
    body.pos = V3.add(p0, V3.scale(
      V3.add(V3.add(v0, V3.scale(V3.add(v2, v3), 2)), v4), dt / 6));
    body.vel = V3.add(v0, V3.scale(
      V3.add(V3.add(a1, V3.scale(V3.add(a2, a3), 2)), a4), dt / 6));
  }

  shred(body) {
    const n = body.kind === 'star' ? 150 : 110;
    const r = V3.len(body.pos);
    const rhat = V3.norm(body.pos);
    const spread = body.stretch * 0.09;
    const rng = makeRNG((this.debris.length * 7919 + 13) | 0);
    // Prograde shear: by the time matter is shredding it has been torqued
    // toward the local flow — gives the stream its inward spiral.
    const flow = V3.norm([body.pos[2], 0, -body.pos[0]]);
    for (let i = 0; i < n; i++) {
      if (this.debris.length >= this.maxDebris) break;
      const s = (rng() - 0.5) * 2;             // position along the stretch axis
      const jitter = [(rng() - 0.5), (rng() - 0.5), (rng() - 0.5)];
      const swirl = V3.scale(flow, 0.05 + rng() * 0.06);
      this.debris.push({
        pos: V3.add(body.pos, V3.add(V3.scale(rhat, s * spread), V3.scale(jitter, 0.05))),
        // Tidal velocity gradient: a_tidal ∝ +(2M/r³)·Δr·r̂ — inner debris
        // (s<0) is pulled inward, outer debris flung outward → the stream
        // stretches radially.
        vel: V3.add(V3.add(body.vel, swirl), V3.add(
          V3.scale(rhat, s * Math.sqrt(PHYS.tidal(r)) * 0.55),
          V3.scale(jitter, 0.012))),
        heat: 0.25 + rng() * 0.3,
        size: 0.5 + rng() * 1.4,
        star: body.kind === 'star',
        life: 1,
      });
    }
  }

  /* True when any hot spot is live — lets the shader skip its hot-spot
   * loop + atan entirely in the common (idle disk) case. */
  anyHotActive() {
    for (const h of this.hotSpots) if (h.strength > 0.001) return true;
    return false;
  }

  feedDisk(p) {
    // Deposit the particle's energy as a co-rotating hot spot in the disk.
    // Plunges inside the ISCO flare at the disk's inner edge (the matter
    // joins the inner flow there); the hot spot must sit in the visible
    // annulus or the shader's radial window would zero it out.
    const r = MU.clamp(V3.len([p.pos[0], 0, p.pos[2]]),
      STATE.diskInner + 0.25, CONST.DISK_OUTER - 0.4);
    const phi = Math.atan2(p.pos[2], p.pos[0]);
    let slot = null;
    for (const h of this.hotSpots) {
      const dphi = Math.abs(((phi - h.phi + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      if (Math.abs(h.r - r) < 0.7 && dphi < 0.5) { slot = h; break; }
    }
    if (!slot) {
      if (this.hotSpots.length < 8) {
        slot = { r, phi, age: 0, strength: 0 };
        this.hotSpots.push(slot);
      } else {
        slot = this.hotSpots.reduce((a, b) => (a.strength < b.strength ? a : b));
        slot.r = r; slot.phi = phi; slot.age = 0; slot.strength *= 0.3;
      }
    }
    slot.strength = Math.min(slot.strength + 0.035, 2.6);
    slot.age = 0;
    this.flash = Math.min(this.flash + 0.01, 0.6);
  }

  /* ------------------------------------------------------------- update */
  /* dt is in sim units (r_s/c); obsDt is far-observer wall seconds — the
   * probe's clocks/blink must run on observer time, not sim units. */
  update(dt, obsDt) {
    const subMax = 4;

    for (let bi = this.bodies.length - 1; bi >= 0; bi--) {
      const b = this.bodies[bi];
      const r = V3.len(b.pos);
      const sub = r < 4 ? subMax : 1;          // finer integration near the hole
      for (let s = 0; s < sub; s++) this.integrate(b, dt / sub);
      const r2 = V3.len(b.pos);
      // Radial tidal strain ~ 2M·size/r³ relative to self-gravity (visual scale).
      b.stretch = MU.clamp(1 + PHYS.tidal(r2) * b.size * 400, 1, 14);
      b.heat = MU.clamp(b.heat + dt * (PHYS.tidal(r2) * 14 + 0.002), 0, 1);
      if (r2 < 1.05) { this.bodies.splice(bi, 1); continue; }
      if (b.stretch > 5.2 || (r2 < 2.2 && b.stretch > 2.5)) {
        this.shred(b);
        this.bodies.splice(bi, 1);
      }
    }

    for (let i = this.debris.length - 1; i >= 0; i--) {
      const p = this.debris[i];
      const r = V3.len(p.pos);
      const yPrev = p.pos[1];
      const sub = r < 4 ? 3 : 1;
      for (let s = 0; s < sub; s++) this.integrate(p, dt / sub);
      const r2 = V3.len(p.pos);
      p.heat = MU.clamp(p.heat + dt * PHYS.tidal(r2) * 9, 0, 1.6);
      const rcyl = Math.hypot(p.pos[0], p.pos[2]);
      // Disk capture FIRST (a plunging particle may skim the plane on the
      // same step it would be swallowed): crossing the equatorial plane
      // (sign change — point sampling misses fast crossings) or skimming it.
      // Crossings inside the ISCO feed the disk's inner edge via feedDisk.
      const crossed = yPrev * p.pos[1] < 0 || Math.abs(p.pos[1]) < 0.18;
      if (crossed && rcyl > 1.05 && rcyl < CONST.DISK_OUTER) {
        this.feedDisk(p);
        this.debris.splice(i, 1);
        continue;
      }
      if (r2 < 1.04) { this.debris.splice(i, 1); continue; }
      if (r2 > 80) { this.debris.splice(i, 1); }
    }

    // Hot spots: co-rotate at the local Keplerian rate, decay over ~6 units.
    for (let i = this.hotSpots.length - 1; i >= 0; i--) {
      const h = this.hotSpots[i];
      h.phi -= 0.70710678 * Math.pow(h.r, -1.5) * dt;   // matches shader flow sense
      h.age += dt;
      h.strength *= Math.exp(-dt / 6);
      if (h.strength < 0.004) this.hotSpots.splice(i, 1);
    }
    this.hotSpotArray.fill(0);
    this.hotSpots.forEach((h, i) => {
      this.hotSpotArray[i * 4 + 0] = h.r;
      this.hotSpotArray[i * 4 + 1] = h.phi;
      this.hotSpotArray[i * 4 + 2] = h.age;
      this.hotSpotArray[i * 4 + 3] = h.strength;
    });
    this.flash *= Math.exp(-dt * 1.4);

    this.updateProbe(dt, obsDt || 0);
  }

  updateProbe(dt, obsDt) {
    const pr = this.probe;
    if (!pr.active) return;
    // Slow spiral toward the hold radius set by the panel slider.
    pr.r += (STATE.probeHoldR - pr.r) * MU.damp(0.25, dt);
    pr.r = Math.max(pr.r, 1.01);
    // Above the ISCO it orbits (circular geodesic); below, it hovers on
    // thrusters — the correct dτ/dt formula for each case:
    const orbiting = pr.r >= 3;
    pr.dil = orbiting ? PHYS.dilationOrbit(pr.r) : PHYS.dilationStatic(pr.r);
    if (orbiting) pr.phi += 0.70710678 * Math.pow(pr.r, -1.5) * dt;
    else pr.phi += dt * 0.02;
    // Proper time advances at dτ = dil · d(observer time); the beacon blinks
    // at 0.8 Hz of ITS OWN proper time — so we see it slow as dil → 0.
    pr.tau += pr.dil * obsDt;
    pr.blink += pr.dil * obsDt * 0.8;
  }

  probePos() {
    const pr = this.probe;
    // Slightly inclined orbit so the beacon isn't hidden inside the disk.
    const inc = 0.42;
    const p = [Math.cos(pr.phi) * pr.r, 0, -Math.sin(pr.phi) * pr.r];
    return [p[0], -p[2] * Math.sin(inc), p[2] * Math.cos(inc)];
  }

  /* -------------------------------------------- particle vertex packing */
  /* Returns {data, nearOffset, nearCount, farOffset, farCount} in VERTICES.
   * "Near" = closer to the camera than the hole → drawn over the raymarch;
   * "far"  = beyond → drawn into the lensed star layer (behind the disk). */
  pack(camPos) {
    const camR = V3.len(camPos);
    const near = [], far = [];

    const emit = (list, pos, col, size) => {
      list.push([pos[0], pos[1], pos[2], col[0], col[1], col[2], 1, size]);
    };
    const classify = (pos) =>
      (V3.len(V3.sub(pos, camPos)) < camR ? near : far);

    for (const b of this.bodies) {
      const r = V3.len(b.pos);
      const T = 900 + b.heat * 9000 + (b.kind === 'star' ? 4800 : 0);
      const cc = PHYS.blackbodyRGB(T);
      const amp = (b.kind === 'star' ? 5.0 : 1.6) * (0.5 + b.heat * 2.2);
      const g = Math.sqrt(Math.max(1 - 1 / Math.max(r, 1.01), 0)); // grav. dimming
      const col = [cc[0] * amp * g, cc[1] * amp * g, cc[2] * amp * g];
      // Spaghettification: draw the body as a chain along the radial axis.
      const nseg = b.stretch < 1.6 ? 1 : MU.clamp(Math.round(b.stretch), 2, 7);
      const rhat = V3.norm(b.pos);
      for (let s = 0; s < nseg; s++) {
        const off = (nseg === 1) ? 0 : (s / (nseg - 1) - 0.5) * b.stretch * 0.13;
        const pp = V3.add(b.pos, V3.scale(rhat, off));
        emit(classify(pp), pp, col, b.size * 38 / Math.sqrt(nseg));
      }
    }

    for (const p of this.debris) {
      const r = V3.len(p.pos);
      const g = Math.sqrt(Math.max(1 - 1 / Math.max(r, 1.01), 0));
      const T = 1100 + p.heat * 6800;
      const cc = PHYS.blackbodyRGB(T);
      const amp = (p.star ? 1.5 : 0.9) * (0.25 + p.heat) * g;
      emit(classify(p.pos), p.pos,
        [cc[0] * amp, cc[1] * amp, cc[2] * amp], p.size * 7);
    }

    if (this.probe.active) {
      const pp = this.probePos();
      const pr = this.probe;
      // Beacon: blinks at its own proper rate; redshifts and fades as dil→0.
      const pulse = Math.pow(Math.max(Math.sin(pr.blink * Math.PI * 2), 0), 6);
      const cc = PHYS.blackbodyRGB(1200 + 8000 * pr.dil * pr.dil);
      const amp = (0.3 + pulse * 2.6) * Math.pow(pr.dil, 3.5) * 4;
      emit(classify(pp), pp, [cc[0] * amp, cc[1] * amp, cc[2] * amp], 22);
    }

    // Pack: near block first, then far block; 2 image-vertices per emitter.
    const d = this.vertexData;
    let o = 0, vi = 0;
    const writeBlock = (arr) => {
      const start = vi;
      for (const e of arr) {
        for (let img = 0; img < 2; img++) {
          d[o++] = e[0]; d[o++] = e[1]; d[o++] = e[2];      // aPos
          d[o++] = e[3]; d[o++] = e[4]; d[o++] = e[5]; d[o++] = e[6]; // aColor
          d[o++] = e[7]; d[o++] = img;                       // aMeta
          vi++;
          if (vi >= 4096 * 2) return vi - start;
        }
      }
      return vi - start;
    };
    const nearCount = writeBlock(near);
    const farCount = writeBlock(far);
    return {
      data: d,
      vertexCount: vi,
      nearOffset: 0, nearCount,
      farOffset: nearCount, farCount,
    };
  }
}
