/* ============================================================================
 * SINGULARITY — renderer.js
 * Raw WebGL2 pipeline. Passes per frame:
 *   1. starLayer  ← lensed impostors (dynamic stars + far debris), additive
 *   2. sceneHDR   ← relativistic raymarch (samples starLayer + LUT)
 *   3. sceneHDR   +← near debris / beacons (in front of the hole, unlensed)
 *   4. bloom      ← threshold + dual-filter down/up chain
 *   5. canvas     ← composite: ACES, bloom, CA, grain, vignette, transit FX
 * The tesseract scene replaces passes 1–3 with a single raymarched lattice.
 * ========================================================================== */
'use strict';

class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = null;
    this.programs = {};
    this.targets = {};       // FBO/texture bundles
    this.width = 0; this.height = 0;   // canvas pixels
    this.rw = 0; this.rh = 0;          // internal render resolution
    this.scale = 1;
    this.bloomMips = 6;
    this.starVertexCount = 0;
    this.maxParticles = 4096;
    this.hdrOK = true;
    this.lut = null;
  }

  /* ---------------------------------------------------------------- init */
  initGL() {
    const gl = this.canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 not available');
    this.gl = gl;
    this.hdrOK = !!gl.getExtension('EXT_color_buffer_float');
    this.parallelExt = gl.getExtension('KHR_parallel_shader_compile');

    // Fullscreen triangle
    this.fsqVAO = gl.createVertexArray();
    gl.bindVertexArray(this.fsqVAO);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    // Dynamic particle buffer: aPos(3) + aColor(4) + aMeta(2), 2 verts/particle
    this.particleVAO = gl.createVertexArray();
    gl.bindVertexArray(this.particleVAO);
    this.particleBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.maxParticles * 2 * 9 * 4, gl.DYNAMIC_DRAW);
    const stride = 9 * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 28);
    gl.bindVertexArray(null);
  }

  /* Compile all programs; resolves when every one has linked. Progress is
   * real — with KHR_parallel_shader_compile we poll completion status. */
  compileAll(onProgress) {
    const gl = this.gl;
    const raymarchSrc = SHADERS.raymarchFS
      .replace('__COMMON__', SHADERS.common)
      .replace('__SKY__', SHADERS.sky);
    const starSrc = SHADERS.starVS
      .replace('__COMMON__', SHADERS.common)
      .replace('__LENS__', SHADERS.lensChunk);
    const partSrc = SHADERS.particleVS
      .replace('__COMMON__', SHADERS.common)
      .replace('__LENS__', SHADERS.lensChunk);
    const tessSrc = SHADERS.tesseractFS.replace('__COMMON__', SHADERS.common);

    const defs = [
      ['raymarch',  SHADERS.fsqVS, raymarchSrc],
      ['stars',     starSrc,       SHADERS.pointFS],
      ['particles', partSrc,       SHADERS.pointFS],
      ['bright',    SHADERS.fsqVS, SHADERS.brightFS],
      ['down',      SHADERS.fsqVS, SHADERS.downFS],
      ['up',        SHADERS.fsqVS, SHADERS.upFS],
      ['composite', SHADERS.fsqVS, SHADERS.compositeFS],
      ['tesseract', SHADERS.fsqVS, tessSrc],
    ];

    const pending = defs.map(([name, vs, fs]) => {
      const prog = gl.createProgram();
      const v = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(v, vs); gl.compileShader(v);
      const f = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(f, fs); gl.compileShader(f);
      gl.attachShader(prog, v); gl.attachShader(prog, f);
      gl.linkProgram(prog);
      return { name, prog, v, f, done: false };
    });

    return new Promise((resolve, reject) => {
      const check = () => {
        let done = 0;
        for (const p of pending) {
          if (p.done) { done++; continue; }
          if (this.parallelExt &&
              !gl.getProgramParameter(p.prog, this.parallelExt.COMPLETION_STATUS_KHR)) {
            continue;
          }
          if (!gl.getProgramParameter(p.prog, gl.LINK_STATUS)) {
            const vlog = gl.getShaderInfoLog(p.v) || '';
            const flog = gl.getShaderInfoLog(p.f) || '';
            const plog = gl.getProgramInfoLog(p.prog) || '';
            reject(new Error(`Shader '${p.name}' failed:\n${vlog}\n${flog}\n${plog}`));
            return;
          }
          p.done = true;
          this.programs[p.name] = { prog: p.prog, locs: {} };
          done++;
        }
        if (onProgress) onProgress(done / pending.length);
        if (done === pending.length) resolve();
        else setTimeout(check, 16);
      };
      check();
    });
  }

  /* Lazy uniform-location cache. */
  u(p, name) {
    if (!(name in p.locs)) p.locs[name] = this.gl.getUniformLocation(p.prog, name);
    return p.locs[name];
  }

  /* ------------------------------------------------------------ targets */
  makeTarget(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const ifmt = this.hdrOK ? gl.RGBA16F : gl.RGBA8;
    const type = this.hdrOK ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fbo, w, h };
  }

  deleteTarget(t) {
    if (!t) return;
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fbo);
  }

  /* (Re)allocate render targets for the current size × renderScale. */
  ensureTargets(width, height, scale, bloomMips) {
    const rw = Math.max(64, Math.round(width * scale));
    const rh = Math.max(64, Math.round(height * scale));
    if (rw === this.rw && rh === this.rh && bloomMips === this.bloomMips &&
        this.targets.scene) return;
    this.rw = rw; this.rh = rh; this.bloomMips = bloomMips;

    const T = this.targets;
    this.deleteTarget(T.scene); this.deleteTarget(T.stars);
    (T.down || []).forEach((t) => this.deleteTarget(t));
    (T.up || []).forEach((t) => this.deleteTarget(t));

    T.scene = this.makeTarget(rw, rh);
    T.stars = this.makeTarget(rw, rh);
    T.down = []; T.up = [];
    let bw = rw, bh = rh;
    for (let i = 0; i < bloomMips; i++) {
      bw = Math.max(8, bw >> 1); bh = Math.max(8, bh >> 1);
      T.down.push(this.makeTarget(bw, bh));
      T.up.push(this.makeTarget(bw, bh));
    }
  }

  setCanvasSize(width, height) {
    this.width = width; this.height = height;
    this.canvas.width = width; this.canvas.height = height;
  }

  /* --------------------------------------------------------------- data */
  uploadLUT(lut) {
    const gl = this.gl;
    this.lut = lut;
    if (this.lutTex) gl.deleteTexture(this.lutTex);
    this.lutTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, lut.size, 1, 0, gl.RGBA, gl.FLOAT, lut.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /* Build the dynamic star buffer: count stars × 2 lensed images each.
   * Orbits stay outside the disk (r 12–45) with a spread of inclinations. */
  buildStars(count, seed) {
    const gl = this.gl;
    const rng = makeRNG(seed);
    const verts = new Float32Array(count * 2 * 8);
    let o = 0;
    for (let i = 0; i < count; i++) {
      const r = 12 + Math.pow(rng(), 1.4) * 33;
      const incl = (rng() - 0.5) * 2.4 + (rng() < 0.5 ? 0.35 : -0.35);
      const node = rng() * Math.PI * 2;
      const phase = rng() * Math.PI * 2;
      const tempH = rng();
      const bright = 0.25 + Math.pow(rng(), 7.0) * 3.0;
      const size = 1.6 + rng() * 2.6;
      for (let img = 0; img < 2; img++) {
        verts[o++] = r; verts[o++] = incl; verts[o++] = node; verts[o++] = phase;
        verts[o++] = tempH; verts[o++] = bright; verts[o++] = size; verts[o++] = img;
      }
    }
    if (this.starVAO) { gl.deleteVertexArray(this.starVAO); gl.deleteBuffer(this.starBuf); }
    this.starVAO = gl.createVertexArray();
    gl.bindVertexArray(this.starVAO);
    this.starBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.starBuf);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.bindVertexArray(null);
    this.starVertexCount = count * 2;
  }

  /* Upload per-frame particle vertices (already split near/far by caller). */
  uploadParticles(data, vertexCount) {
    const gl = this.gl;
    this.particleVertexCount = vertexCount;
    if (vertexCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, vertexCount * 9);
    }
  }

  /* ------------------------------------------------------------- passes */
  setCamUniforms(p, f) {
    const gl = this.gl;
    gl.uniform3fv(this.u(p, 'uCamPos'), f.camPos);
    gl.uniformMatrix3fv(this.u(p, 'uCamBasis'), false, f.basis);
    gl.uniform1f(this.u(p, 'uTanHalfFov'), f.tanHalfFov);
    gl.uniform1f(this.u(p, 'uAspect'), this.rw / this.rh);
    const sb = this.u(p, 'uShipBeta');
    if (sb) gl.uniform3fv(sb, f.shipBeta);
    const rs = this.u(p, 'uRes');
    if (rs) gl.uniform2f(rs, this.rw, this.rh);
  }

  renderBlackHole(f) {
    const gl = this.gl;
    const T = this.targets;

    // -- pass 1: lensed impostor layer (stars + far debris), additive ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.stars.fbo);
    gl.viewport(0, 0, this.rw, this.rh);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    let p = this.programs.stars;
    gl.useProgram(p.prog);
    this.setCamUniforms(p, f);
    gl.uniform1f(this.u(p, 'uTime'), f.time);
    gl.bindVertexArray(this.starVAO);
    gl.drawArrays(gl.POINTS, 0, this.starVertexCount);

    if (f.farParticleCount > 0) {
      p = this.programs.particles;
      gl.useProgram(p.prog);
      this.setCamUniforms(p, f);
      gl.bindVertexArray(this.particleVAO);
      gl.drawArrays(gl.POINTS, f.farParticleOffset, f.farParticleCount);
    }
    gl.disable(gl.BLEND);

    // -- pass 2: relativistic raymarch --------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.scene.fbo);
    gl.viewport(0, 0, this.rw, this.rh);
    p = this.programs.raymarch;
    gl.useProgram(p.prog);
    this.setCamUniforms(p, f);
    gl.uniform1f(this.u(p, 'uTime'), f.time);
    gl.uniform1f(this.u(p, 'uSpin'), f.spin);
    gl.uniform1f(this.u(p, 'uDiskInner'), f.diskInner);
    gl.uniform1f(this.u(p, 'uDiskOuter'), f.diskOuter);
    gl.uniform1f(this.u(p, 'uDiskBrightness'), f.diskBrightness);
    gl.uniform1f(this.u(p, 'uDiskTemp'), f.diskTemp);
    gl.uniform1f(this.u(p, 'uDiskDensity'), f.diskDensity);
    gl.uniform1f(this.u(p, 'uBeamExp'), f.beamExp);
    gl.uniform1i(this.u(p, 'uMaxSteps'), f.maxSteps);
    gl.uniform1i(this.u(p, 'uFbmOct'), f.fbmOct);
    gl.uniform1i(this.u(p, 'uDiskMaxK'), f.diskMaxK);
    gl.uniform1i(this.u(p, 'uHotCount'), f.hotCount);
    gl.uniform1i(this.u(p, 'uUseLUT'), f.useLUT ? 1 : 0);
    gl.uniform2f(this.u(p, 'uLUTRange'), CONST.LUT_B_MIN, CONST.LUT_B_MAX);
    gl.uniform1f(this.u(p, 'uUniverse'), f.universe);
    gl.uniform1f(this.u(p, 'uDiskTintShift'), f.universe > 0.5 ? 0.55 : 0.0);
    gl.uniform3fv(this.u(p, 'uWormPos'), f.wormPos);
    gl.uniform1f(this.u(p, 'uWormR'), f.wormR);
    gl.uniform4fv(this.u(p, 'uHotSpots'), f.hotSpots);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.uniform1i(this.u(p, 'uLUT'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, T.stars.tex);
    gl.uniform1i(this.u(p, 'uStarLayer'), 1);
    gl.bindVertexArray(this.fsqVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // -- pass 3: near emitters (in front of the hole), additive ---------
    if (f.nearParticleCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      p = this.programs.particles;
      gl.useProgram(p.prog);
      this.setCamUniforms(p, f);
      gl.bindVertexArray(this.particleVAO);
      gl.drawArrays(gl.POINTS, f.nearParticleOffset, f.nearParticleCount);
      gl.disable(gl.BLEND);
    }
  }

  renderTesseract(f) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets.scene.fbo);
    gl.viewport(0, 0, this.rw, this.rh);
    const p = this.programs.tesseract;
    gl.useProgram(p.prog);
    this.setCamUniforms(p, f);
    gl.uniform1f(this.u(p, 'uTime'), f.time);
    gl.uniform1f(this.u(p, 'uMorse'), f.morse);
    gl.uniform3fv(this.u(p, 'uMorsePos'), f.morsePos);
    gl.bindVertexArray(this.fsqVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  bloomAndComposite(f) {
    const gl = this.gl;
    const T = this.targets;
    gl.bindVertexArray(this.fsqVAO);

    // Threshold bright pass into the first bloom mip.
    let p = this.programs.bright;
    gl.useProgram(p.prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.down[0].fbo);
    gl.viewport(0, 0, T.down[0].w, T.down[0].h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, T.scene.tex);
    gl.uniform1i(this.u(p, 'uTex'), 0);
    gl.uniform1f(this.u(p, 'uThreshold'), this.hdrOK ? 1.0 : 0.65);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Downsample chain.
    p = this.programs.down;
    gl.useProgram(p.prog);
    for (let i = 1; i < T.down.length; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.down[i].fbo);
      gl.viewport(0, 0, T.down[i].w, T.down[i].h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, T.down[i - 1].tex);
      gl.uniform1i(this.u(p, 'uTex'), 0);
      gl.uniform2f(this.u(p, 'uTexel'), 1 / T.down[i - 1].w, 1 / T.down[i - 1].h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Upsample + accumulate chain.
    p = this.programs.up;
    gl.useProgram(p.prog);
    const n = T.down.length;
    for (let i = n - 2; i >= 0; i--) {
      const src = (i === n - 2) ? T.down[n - 1] : T.up[i + 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.up[i].fbo);
      gl.viewport(0, 0, T.up[i].w, T.up[i].h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(this.u(p, 'uTex'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, T.down[i].tex);
      gl.uniform1i(this.u(p, 'uPrev'), 1);
      gl.uniform2f(this.u(p, 'uTexel'), 1 / src.w, 1 / src.h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Composite to the canvas at full resolution.
    p = this.programs.composite;
    gl.useProgram(p.prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, T.scene.tex);
    gl.uniform1i(this.u(p, 'uScene'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, T.up[0].tex);
    gl.uniform1i(this.u(p, 'uBloom'), 1);
    gl.uniform1f(this.u(p, 'uBloomStrength'), f.bloomStrength);
    gl.uniform1f(this.u(p, 'uGrain'), f.grain);
    gl.uniform1f(this.u(p, 'uTime'), f.time);
    gl.uniform2fv(this.u(p, 'uBHScreen'), f.bhScreen);
    gl.uniform1f(this.u(p, 'uRingRadius'), f.ringRadius);
    gl.uniform1f(this.u(p, 'uAspect'), this.width / this.height);
    gl.uniform1f(this.u(p, 'uCAStrength'), f.caStrength);
    gl.uniform1f(this.u(p, 'uTransit'), f.transit);
    gl.uniform1f(this.u(p, 'uFade'), f.fade);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  renderFrame(f) {
    this.ensureTargets(this.width, this.height, f.renderScale, f.bloomMips);
    if (f.scene === 'tesseract') this.renderTesseract(f);
    else this.renderBlackHole(f);
    this.bloomAndComposite(f);
  }
}
