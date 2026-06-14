/* ============================================================================
 * SINGULARITY — shaders-fx.js
 * GLSL for: the lensed impostor layer (dynamic stars / debris / beacons),
 * the HDR bloom chain, the final composite (ACES, grain, chromatic
 * aberration, vignette, wormhole-transit streaks), and the tesseract scene.
 * ========================================================================== */
'use strict';

/* ---------------------------------------------------------------------------
 * Gravitational point-lens chunk (used by impostor vertex shaders).
 *
 * For emitters at finite distance we use the classic thin-lens point-mass
 * approximation (excellent in the weak-field region where these objects
 * live). With β the source's true angular offset from the lens axis and
 * θ_E the Einstein radius,  θ_E² = 4M·D_LS/(D_L·D_S)  (M = ½ r_s):
 *
 *      θ± = ½ ( β ± √(β² + 4θ_E²) )       two images, opposite sides
 *      μ± = 1 / | 1 − (θ_E/θ±)⁴ |          magnifications
 *
 * As a star passes behind the hole, β → 0 and the two images brighten and
 * merge into an Einstein ring. Secondary images are pinned just outside the
 * critical impact parameter b_crit so nothing pokes into the shadow.
 * ------------------------------------------------------------------------- */
SHADERS.lensChunk = `
vec4 lensImage(vec3 starPos, vec3 camPos, float idx) {
  vec3 cs = starPos - camPos;
  vec3 zh = normalize(-camPos);            // lens axis: camera → black hole
  float DL = length(camPos);
  float DS = dot(cs, zh);                  // source distance along the axis
  vec3 sdir = normalize(cs);
  if (DS < DL * 1.02) {                    // source not behind the lens
    return (idx < 0.5) ? vec4(sdir, 1.0) : vec4(0.0);
  }
  float DLS = DS - DL;
  float thE2 = 2.0 * DLS / (DL * DS);      // θ_E², with 4M = 2 r_s = 2
  float cosb = clamp(dot(sdir, zh), -1.0, 1.0);
  float beta = acos(cosb);
  vec3 perp = sdir - cosb * zh;
  float pl = length(perp);
  vec3 ep = (pl > 1e-6) ? perp / pl : vec3(0.0, 1.0, 0.0);
  float disc = sqrt(beta * beta + 4.0 * thE2);
  float th = (idx < 0.5) ? 0.5 * (beta + disc) : 0.5 * (beta - disc);
  float q = thE2 / (th * th);
  float mu = 1.0 / max(abs(1.0 - q * q), 0.02);
  float bApp = abs(th) * DL;               // apparent impact parameter
  if (bApp < 2.598 * 1.05) {               // pin outside the photon ring
    th = sign(th) * (2.598 * 1.07) / DL;
    mu *= 0.5;
  }
  vec3 dir = normalize(zh * cos(th) + ep * sin(th));
  return vec4(dir, min(mu, 60.0));
}

/* True static-frame direction → APPARENT ship-frame direction (the forward
 * aberration transform), so impostors land where the raymarched scene puts
 * the rest of the sky: cosθ′ = (cosθ + β)/(1 + β cosθ). */
vec3 aberrateInv(vec3 d, vec3 shipBeta) {
  float b = length(shipBeta);
  if (b < 1e-4) return d;
  vec3 vh = shipBeta / b;
  float c = dot(d, vh);
  float cN = (c + b) / (1.0 + b * c);
  vec3 perp = d - c * vh;
  float pl = length(perp);
  if (pl < 1e-6) return vh * sign(cN + 1e-9);
  float sN = sqrt(max(1.0 - cN * cN, 0.0));
  return normalize(vh * cN + (perp / pl) * sN);
}

/* Project a world direction to NDC (returns w=0 if behind the camera). */
vec4 dirToClip(vec3 dir, mat3 camBasis, float tanHalfFov, float aspect, vec3 shipBeta) {
  vec3 d = aberrateInv(dir, shipBeta);
  vec3 v = transpose(camBasis) * d;        // camera space, forward = −z
  if (v.z > -1e-4) return vec4(0.0, 0.0, 0.0, 0.0);
  return vec4((v.x / -v.z) / (tanHalfFov * aspect),
              (v.y / -v.z) / tanHalfFov, 0.0, 1.0);
}
`;

/* --- Dynamic orbiting stars: positions computed from orbital elements ---- */
SHADERS.starVS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aOrbit;   // radius, inclination, node, phase0
layout(location = 1) in vec4 aProps;   // tempHash, brightness, size, imageIdx
uniform float uTime;
uniform vec3  uCamPos;
uniform mat3  uCamBasis;
uniform float uTanHalfFov;
uniform float uAspect;
uniform vec3  uShipBeta;
uniform vec2  uRes;
out vec3 vColor;

__COMMON__
__LENS__

void main() {
  float r = aOrbit.x;
  // Keplerian angular speed Ω = √(M/r³) (prograde, same sense as the disk).
  float ph = aOrbit.w + 0.70710678 * pow(r, -1.5) * uTime;
  vec3 p = vec3(cos(ph), 0.0, -sin(ph)) * r;
  float ci = cos(aOrbit.y), si = sin(aOrbit.y);
  p = vec3(p.x, -p.z * si, p.z * ci);                  // incline about x
  float cn = cos(aOrbit.z), sn = sin(aOrbit.z);
  p = vec3(p.x * cn + p.z * sn, p.y, -p.x * sn + p.z * cn); // precess about y

  vec4 img = lensImage(p, uCamPos, aProps.w);
  vec4 clip = (img.w > 0.0)
    ? dirToClip(img.xyz, uCamBasis, uTanHalfFov, uAspect, uShipBeta)
    : vec4(0.0);
  if (clip.w == 0.0) { gl_Position = vec4(0.0, 0.0, 2.0, 0.0); gl_PointSize = 0.0; return; }

  float mu = min(img.w, 28.0);
  float Tk = mix(2400.0, 14000.0, aProps.x * aProps.x);
  vColor = blackbody(Tk) * aProps.y * mu * 0.7;
  gl_PointSize = clamp(aProps.z * sqrt(mu) * uRes.y / 540.0, 1.5, 24.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
}`;

/* --- Direct-positioned emitters: debris particles, probe beacon, bodies -- */
SHADERS.particleVS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;     // world position (sim units)
layout(location = 1) in vec4 aColor;   // rgb premultiplied intensity, a unused
layout(location = 2) in vec2 aMeta;    // size, imageIdx
uniform vec3  uCamPos;
uniform mat3  uCamBasis;
uniform float uTanHalfFov;
uniform float uAspect;
uniform vec3  uShipBeta;
uniform vec2  uRes;
out vec3 vColor;

__COMMON__
__LENS__

void main() {
  vec4 img = lensImage(aPos, uCamPos, aMeta.y);
  vec4 clip = (img.w > 0.0)
    ? dirToClip(img.xyz, uCamBasis, uTanHalfFov, uAspect, uShipBeta)
    : vec4(0.0);
  if (clip.w == 0.0 || aColor.a <= 0.0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 0.0); gl_PointSize = 0.0; return;
  }
  float mu = img.w;
  vColor = aColor.rgb * mu;
  // Perspective size: nearer emitters are larger.
  float dist = max(length(aPos - uCamPos), 0.3);
  gl_PointSize = clamp(aMeta.x * sqrt(mu) * uRes.y / (dist * 110.0), 1.0, 64.0);
  gl_Position = vec4(clip.xy, 0.0, 1.0);
}`;

SHADERS.pointFS = `#version 300 es
precision highp float;
in vec3 vColor;
out vec4 o;
void main() {
  vec2 pc = gl_PointCoord * 2.0 - 1.0;
  float d2 = dot(pc, pc);
  if (d2 > 1.0) discard;
  // Gaussian core + faint halo — reads as a point of light, blooms nicely.
  float f = exp(-d2 * 8.0) + 0.04 * exp(-d2 * 2.0);
  o = vec4(vColor * f, 1.0);
}`;

/* --- Bloom: threshold + dual-filter (Kawase) down/up chain ---------------- */
SHADERS.brightFS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 o;
uniform sampler2D uTex;
uniform float uThreshold;
void main() {
  vec3 c = texture(uTex, vUV).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float w = smoothstep(uThreshold, uThreshold * 2.2, l);
  o = vec4(c * w, 1.0);
}`;

SHADERS.downFS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 o;
uniform sampler2D uTex;
uniform vec2 uTexel;
void main() {
  vec4 s = texture(uTex, vUV) * 4.0;
  s += texture(uTex, vUV + uTexel * vec2(-1.0, -1.0));
  s += texture(uTex, vUV + uTexel * vec2( 1.0, -1.0));
  s += texture(uTex, vUV + uTexel * vec2(-1.0,  1.0));
  s += texture(uTex, vUV + uTexel * vec2( 1.0,  1.0));
  o = s * 0.125;
}`;

SHADERS.upFS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 o;
uniform sampler2D uTex;     // smaller mip being upsampled
uniform sampler2D uPrev;    // same-size accumulation from the down chain
uniform vec2 uTexel;
void main() {
  vec4 s = vec4(0.0);
  s += texture(uTex, vUV + uTexel * vec2(-1.0,  0.0)) * 2.0;
  s += texture(uTex, vUV + uTexel * vec2( 1.0,  0.0)) * 2.0;
  s += texture(uTex, vUV + uTexel * vec2( 0.0, -1.0)) * 2.0;
  s += texture(uTex, vUV + uTexel * vec2( 0.0,  1.0)) * 2.0;
  s += texture(uTex, vUV + uTexel * vec2(-1.0, -1.0));
  s += texture(uTex, vUV + uTexel * vec2( 1.0, -1.0));
  s += texture(uTex, vUV + uTexel * vec2(-1.0,  1.0));
  s += texture(uTex, vUV + uTexel * vec2( 1.0,  1.0));
  o = s / 12.0 + texture(uPrev, vUV);
}`;

/* --- Final composite ------------------------------------------------------ */
SHADERS.compositeFS = `#version 300 es
precision highp float;
precision highp int;          // hash21 does 32-bit uint math (mediump int = 16-bit)
in vec2 vUV;
out vec4 o;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomStrength;
uniform float uGrain;          // 0 disables (prefers-reduced-motion)
uniform float uTime;
uniform vec2  uBHScreen;       // black-hole center in UV
uniform float uRingRadius;     // apparent photon-ring radius (UV, y-normalized)
uniform float uAspect;
uniform float uCAStrength;
uniform float uTransit;        // wormhole tunnel progress 0..1
uniform float uFade;           // fade to black (horizon crossing)

float hash21(vec2 p) {
  uvec2 q = uvec2(ivec2(p)) * uvec2(1597334673u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334673u;
  return float(n) * (1.0 / 4294967296.0);
}
/* ACES filmic tonemap (Narkowicz fit). */
vec3 aces(vec3 x) {
  return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 uv = vUV;

  /* Wormhole transit: radial streak blur + flash, centered on screen. */
  vec3 scene = texture(uScene, uv).rgb;
  if (uTransit > 0.001) {
    vec2 cdir = uv - 0.5;
    float amt = uTransit * 0.55;
    vec3 acc = vec3(0.0);
    float wsum = 0.0;
    for (int i = 0; i < 14; i++) {
      float t = float(i) / 13.0;
      float w = 1.0 - t * 0.55;
      acc += texture(uScene, 0.5 + cdir * (1.0 - amt * t)).rgb * w;
      wsum += w;
    }
    vec3 streaked = acc / wsum * 1.4;            // streaks read brighter
    streaked += vec3(0.5, 0.75, 1.0) * uTransit * uTransit * 0.6;
    scene = mix(scene, streaked, smoothstep(0.0, 0.18, uTransit));
  }

  /* Chromatic aberration, concentrated in an annulus around the photon
   * ring — the strong-deflection zone where real dispersion would smear. */
  if (uCAStrength > 0.0001 && uRingRadius > 0.0) {
    vec2 rel = (uv - uBHScreen) * vec2(uAspect, 1.0);
    float d = length(rel);
    float mask = exp(-pow((d - uRingRadius) / (uRingRadius * 0.6 + 1e-3), 2.0) * 3.0);
    vec2 off = normalize(rel + 1e-6) * uCAStrength * mask / vec2(uAspect, 1.0);
    scene.r = (uTransit > 0.001) ? scene.r : texture(uScene, uv + off).r;
    scene.b = (uTransit > 0.001) ? scene.b : texture(uScene, uv - off).b;
  }

  scene += texture(uBloom, uv).rgb * uBloomStrength;
  vec3 col = aces(scene);

  /* Gentle vignette. */
  vec2 vv = uv - 0.5;
  col *= 1.0 - dot(vv, vv) * 0.55;

  /* Subtle film grain (disabled under prefers-reduced-motion). */
  if (uGrain > 0.0) {
    float gseed = hash21(gl_FragCoord.xy + fract(uTime) * 731.0);
    col += (gseed - 0.5) * uGrain;
  }

  col = mix(col, vec3(0.0), clamp(uFade, 0.0, 1.0));
  o = vec4(col, 1.0);
}`;

/* --- Tesseract: raymarched infinite glowing lattice ----------------------- */
SHADERS.tesseractFS = `#version 300 es
precision highp float;
precision highp int;          // shared hash13/hash43 do 32-bit uint math
in vec2 vUV;
out vec4 o;
uniform vec2  uRes;
uniform float uTime;
uniform vec3  uCamPos;
uniform mat3  uCamBasis;
uniform float uTanHalfFov;
uniform float uAspect;
uniform float uMorse;       // 0..1 intensity of the Morse beacon
uniform vec3  uMorsePos;

__COMMON__

/* Distance to the edge lattice of a unit grid: glowing strands along all
 * three axes where the other two coordinates are near cell boundaries. */
float latticeGlow(vec3 p) {
  vec3 q = abs(fract(p) - 0.5);
  // distance to the three edge families (pairs of coordinates both ≈ 0.5)
  float ex = length(vec2(q.y - 0.5, q.z - 0.5));
  float ey = length(vec2(q.x - 0.5, q.z - 0.5));
  float ez = length(vec2(q.x - 0.5, q.y - 0.5));
  float d = min(ex, min(ey, ez));
  return exp(-d * d * 170.0);
}

void main() {
  vec2 ndc = vUV * 2.0 - 1.0;
  vec3 rd = normalize(uCamBasis *
            vec3(ndc.x * uTanHalfFov * uAspect, ndc.y * uTanHalfFov, -1.0));
  vec3 ro = uCamPos;

  vec3 acc = vec3(0.0);
  float jitter = hash13(vec3(gl_FragCoord.xy, fract(uTime) * 119.0));
  float t = 0.1 + jitter * 0.16;
  vec3 warm = vec3(1.0, 0.72, 0.42);   // the lattice's warm strand color
  for (int i = 0; i < 72; i++) {
    vec3 p = ro + rd * t;
    float g = latticeGlow(p * 0.85);
    float fog = exp(-t * 0.17);
    acc += warm * g * fog * 0.05;
    // floating dust motes
    float dm = hash13(floor(p * 5.0));
    if (dm > 0.992) {
      vec3 dp = (fract(p * 5.0) - 0.5);
      acc += vec3(0.9, 0.8, 0.7) * exp(-dot(dp, dp) * 90.0) * fog * 0.07;
    }
    t += 0.16 + t * 0.035;
  }

  // Morse beacon: one light in the lattice pulsing "STAY".
  vec3 toB = uMorsePos - ro;
  float bd = length(toB);
  float ca = clamp(dot(normalize(toB), rd), 0.0, 1.0);
  float beam = pow(ca, 1500.0 / (1.0 + bd * 0.4)) * uMorse;
  acc += vec3(1.0, 0.85, 0.6) * beam * 3.5 / (1.0 + bd * bd * 0.05);

  o = vec4(acc, 1.0);
}`;
