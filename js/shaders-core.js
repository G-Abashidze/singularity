/* ============================================================================
 * SINGULARITY — shaders-core.js
 * GLSL for the relativistic raymarcher, stored as template literals.
 *
 * THE PHYSICS, in brief:
 * A photon in the Schwarzschild metric moves in a plane through the hole's
 * center. Writing u = 1/r and φ for the angle in that plane, the path obeys
 * the Binet equation
 *
 *      d²u/dφ² = −u + (3/2) r_s u²            (G = c = 1, r_s = 1 here)
 *
 * The −u term alone gives a straight line; the (3/2) r_s u² term is general
 * relativity, producing light bending, the photon sphere at r = 1.5 r_s and
 * capture below the critical impact parameter b_crit = (3√3/2) r_s ≈ 2.598.
 *
 * Every camera ray is reduced to this 2D problem (basis e1 = radial unit at
 * the camera, e2 = in-plane tangential unit along the ray), integrated with
 * RK4 in φ, and mapped back to 3D after every step to test the accretion
 * disk slab and the wormhole. Rays that pass far from the hole skip the
 * integration and use a precomputed deflection LUT (baked in physics.js).
 * ========================================================================== */
'use strict';

const SHADERS = {};

/* --- Fullscreen triangle vertex shader (shared by all screen passes) ----- */
SHADERS.fsqVS = `#version 300 es
layout(location = 0) in vec2 aPos;
out vec2 vUV;
void main() {
  vUV = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

/* --- Shared GLSL chunk: hashes, noise, blackbody, rotations -------------- */
SHADERS.common = `
const float PI  = 3.14159265358979;
const float TAU = 6.28318530717959;

/* Integer hashes → [0,1). Stable across GPUs, no trig. */
float hash13(vec3 p) {
  uvec3 q = uvec3(ivec3(floor(p))) * uvec3(1597334673u, 3812015801u, 2798796415u);
  uint n = (q.x ^ q.y ^ q.z) * 1597334673u;
  n = n * 747796405u + 2891336453u;
  return float((n >> 22) ^ n) * (1.0 / 4294967296.0);
}
vec4 hash43(vec3 p) {
  uvec3 q = uvec3(ivec3(floor(p))) * uvec3(1597334673u, 3812015801u, 2798796415u);
  uint n = (q.x ^ q.y ^ q.z) * 1597334673u;
  uvec4 v = uvec4(n, n * 16807u, n * 48271u, n * 69621u);
  v = ((v >> 8u) ^ v.yzwx) * 1103515245u;
  v = ((v >> 8u) ^ v.yzwx) * 1103515245u;
  return vec4(v) * (1.0 / 4294967296.0);
}

/* 3D value noise + fBm (4 octaves). */
float vnoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i),                    n100 = hash13(i + vec3(1, 0, 0));
  float n010 = hash13(i + vec3(0, 1, 0)),    n110 = hash13(i + vec3(1, 1, 0));
  float n001 = hash13(i + vec3(0, 0, 1)),    n101 = hash13(i + vec3(1, 0, 1));
  float n011 = hash13(i + vec3(0, 1, 1)),    n111 = hash13(i + vec3(1, 1, 1));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
             mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}
uniform int uFbmOct;          // fBm octave budget (tier knob; 4 = ULTRA/HIGH)
float fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i >= uFbmOct) break;  // lower tiers pay fewer octaves
    s += a * vnoise(p);
    p = p * 2.13 + vec3(17.7, 9.2, 31.1);
    a *= 0.5;
  }
  return s;
}

/* Blackbody color, T in Kelvin (Planckian-locus rational fit, normalized
 * so ~6600 K is white; hotter → blue, cooler → amber/red). */
vec3 blackbody(float T) {
  T = clamp(T, 1000.0, 40000.0);
  float t = T * 0.01;
  float r = (t <= 66.0) ? 1.0
          : clamp(1.2929 * pow(t - 60.0, -0.1332), 0.0, 1.0);
  float g = (t <= 66.0) ? clamp(0.3901 * log(t) - 0.6318, 0.0, 1.0)
          : clamp(1.1299 * pow(t - 60.0, -0.0755), 0.0, 1.0);
  float b = (t >= 66.0) ? 1.0
          : (t <= 19.0) ? 0.0
          : clamp(0.5432 * log(t - 10.0) - 1.1962, 0.0, 1.0);
  return vec3(r, g, b);
}

/* Rodrigues rotation of v around unit axis by angle a. */
vec3 rotAxis(vec3 v, vec3 axis, float a) {
  float c = cos(a), s = sin(a);
  return v * c + cross(axis, v) * s + axis * dot(axis, v) * (1.0 - c);
}

/* Rotation in the equatorial (xz) plane matching the disk flow sense:
 * +angle moves +x toward −z, the direction the gas streams (prograde). */
vec2 rotFlow(vec2 xz, float a) {
  float c = cos(a), s = sin(a);
  return vec2(xz.x * c + xz.y * s, -xz.x * s + xz.y * c);
}
`;

/* --- Procedural skybox chunk (two universes, selected by 'uni') ---------- */
SHADERS.sky = `
/* Star field: gnomonic cube-face cells, one candidate star per cell.
 * Brightness follows a steep power law (few bright stars, many faint),
 * color from a blackbody temperature hash. Evaluated once per escaped ray. */
vec3 starField(vec3 d, float uni, float densityMul) {
  vec3 a = abs(d);
  vec2 uv; float face;
  if (a.x >= a.y && a.x >= a.z) { uv = d.zy / a.x; face = d.x > 0.0 ? 0.0 : 1.0; }
  else if (a.y >= a.z)          { uv = d.xz / a.y; face = d.y > 0.0 ? 2.0 : 3.0; }
  else                          { uv = d.xy / a.z; face = d.z > 0.0 ? 4.0 : 5.0; }
  uv = uv * 0.5 + 0.5;
  float N = 110.0;
  vec2 cell = floor(uv * N);
  vec3 col = vec3(0.0);
  for (int oy = -1; oy <= 1; oy++)
  for (int ox = -1; ox <= 1; ox++) {
    vec2 c = cell + vec2(float(ox), float(oy));
    vec4 h = hash43(vec3(c, face + uni * 6.0 + 11.0));
    if (h.x > 0.06 * densityMul) continue;          // star present in cell?
    vec2 sp = (c + vec2(h.y, h.z)) / N;             // jittered position
    vec2 dd = (uv - sp) * N;
    float d2 = dot(dd, dd);
    float B = 0.0012 + pow(h.w, 13.0) * 2.4;        // power-law brightness
    float Tk = mix(2600.0, 12000.0, h.w * h.w);
    col += blackbody(Tk) * B * exp(-d2 * 14.0);
  }
  return col;
}

/* Full sky: stars + a galactic band + 3 fBm nebulae. 'uni' picks the galaxy. */
vec3 skyColor(vec3 d, float uni) {
  vec3 gn = (uni < 0.5) ? normalize(vec3(0.14, 1.0, 0.21))
                        : normalize(vec3(0.62, 0.55, -0.46));
  float lat = dot(d, gn);
  float band = exp(-lat * lat * 34.0);
  float dust  = fbm(d * 5.5 + vec3(uni * 41.0));
  float dlane = fbm(d * 11.0 + vec3(7.0 + uni * 23.0));

  float dens = (1.0 + band * 1.6) * (uni < 0.5 ? 1.0 : 1.55);
  vec3 col = starField(d, uni, dens);

  vec3 bandTint = (uni < 0.5) ? vec3(0.55, 0.62, 0.80) : vec3(0.45, 0.75, 0.70);
  col += band * bandTint * (0.012 + 0.045 * dust)
       * (1.0 - 0.7 * smoothstep(0.45, 0.8, dlane));

  vec3 palA = (uni < 0.5) ? vec3(0.10, 0.13, 0.30) : vec3(0.05, 0.28, 0.26);
  vec3 palB = (uni < 0.5) ? vec3(0.38, 0.20, 0.10) : vec3(0.34, 0.10, 0.33);
  for (int i = 0; i < 3; i++) {
    vec4 h = hash43(vec3(float(i) * 3.1 + 1.0, uni * 9.0 + 2.0, 5.0));
    vec3 nd = normalize(vec3(h.x - 0.5, (h.y - 0.5) * 0.6, h.z - 0.5));
    float am = dot(d, nd);
    float w = smoothstep(0.86, 0.985, am);
    if (w <= 0.0) continue;
    float f1 = fbm(d * 3.4 + vec3(uni * 31.0 + float(i) * 13.0));
    float f2 = fbm(d * 9.0 + vec3(uni * 17.0 + float(i) * 7.0));
    col += w * (palA * f1 * f1 * 0.9 + palB * f2 * f2 * f2 * 0.8) * (0.5 + 0.5 * h.w);
  }
  return col;
}
`;

/* --- Main relativistic raymarch fragment shader (assembled in renderer) -- */
SHADERS.raymarchFS = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUV;
layout(location = 0) out vec4 outColor;

uniform vec2  uRes;
uniform float uTime;          // sim time (units of r_s/c)
uniform vec3  uCamPos;        // camera position, hole at origin, r_s = 1
uniform mat3  uCamBasis;      // columns: right, up, forward
uniform float uTanHalfFov;
uniform float uAspect;
uniform vec3  uShipBeta;      // ship velocity / c (relativistic aberration)
uniform float uSpin;          // Kerr a in [0,1] (visual approximation)
uniform float uDiskInner;     // ISCO(a)
uniform float uDiskOuter;
uniform float uDiskBrightness;
uniform float uDiskTemp;
uniform float uDiskDensity;
uniform float uBeamExp;       // Doppler beaming exponent (3..4)
uniform int   uMaxSteps;
uniform int   uDiskMaxK;      // disk sub-sample cap (tier knob; 64 = ULTRA)
uniform int   uUseLUT;
uniform sampler2D uLUT;       // b → (α, r_p), baked in physics.js
uniform vec2  uLUTRange;      // (bMin, bMax)
uniform sampler2D uStarLayer; // lensed impostor layer (apparent screen space)
uniform float uUniverse;      // 0 = home, 1 = far galaxy
uniform float uDiskTintShift; // disk tint swap in universe B
uniform vec3  uWormPos;
uniform float uWormR;
uniform vec4  uHotSpots[8];   // (r, φ, age, strength) — infall flare spots
uniform int   uHotCount;      // 0 = no active spots (skip the loop + atan)

__COMMON__
__SKY__

const float ESCAPE_R = 60.0;
const float SLAB_Y   = 0.9;   // quick-reject half-thickness of the disk slab

/* ---------------------------------------------------------------------------
 * Accretion disk volumetrics.
 * Density: radial window [ISCO, outer] (denser inward), Gaussian vertical
 * profile with flaring scale height H(r), and fBm filaments advected by the
 * Keplerian differential rotation Ω(r) = √(M/r³) = √0.5 · r^(−3/2). Each
 * radius is rotated back along the flow by Ω(r)·t before sampling the
 * noise, so the shear stretches it into trailing streaks automatically.
 * ------------------------------------------------------------------------- */
float diskH(float r) {
  return 0.045 + 0.05 * max(r - uDiskInner * 0.8, 0.0);
}
float diskDensity(vec3 p, float r) {
  float t = (r - uDiskInner) / (uDiskOuter - uDiskInner);
  if (t < 0.0 || t > 1.0) return 0.0;
  float H = diskH(r);
  float vert = exp(-p.y * p.y / (2.0 * H * H));
  if (vert < 0.004) return 0.0;
  float win = smoothstep(0.0, 0.04, t) * (1.0 - smoothstep(0.55, 1.0, t));
  float radial = pow(uDiskInner / r, 1.8);

  // Differential-rotation advection (co-rotating noise sample).
  float om = 0.70710678 * pow(r, -1.5);     // Ω = √(M/r³), M = ½ r_s
  vec2 q = rotFlow(p.xz, -om * uTime);
  // Pre-wound trailing spiral + mild anisotropy → filamentary streaks that
  // the differential rotation keeps shearing. Azimuth enters via cos/sin
  // (no seam); the 2.2·log(r) phase term winds the pattern into spirals.
  float phiQ = atan(q.y, q.x) + 2.2 * log(r);
  vec3 nc = vec3(cos(phiQ) * 3.2, sin(phiQ) * 3.2, log(r) * 5.5);
  float n1 = fbm(nc);
  float n2 = fbm(nc * 2.7 + vec3(5.0));
  float fil = pow(clamp(n1 * 1.35 + n2 * 0.5 - 0.35, 0.0, 1.4), 1.5);
  fil = fil * 0.85 + 0.15;                  // density floor — no black gaps

  // Infall hot spots (fed by shredded objects), advected on the CPU. The
  // common case is zero active spots — skip the whole block, including the
  // costly atan, when uHotCount == 0. (uHotCount is 8 when any spot is active,
  // so the result is bit-identical to scanning all slots.)
  float hot = 0.0;
  if (uHotCount > 0) {
    float phi = atan(p.z, p.x);
    for (int i = 0; i < 8; i++) {
      if (i >= uHotCount) break;
      float s = uHotSpots[i].w;
      if (s <= 0.001) continue;
      float dphi = mod(phi - uHotSpots[i].y + PI, TAU) - PI;
      float dr = r - uHotSpots[i].x;
      float d2 = dr * dr + (r * dphi) * (r * dphi) * 0.6;
      hot += s * exp(-d2 * 2.2);
    }
  }
  return win * radial * vert * (fil + hot * 1.5) * (1.0 + hot);
}

/* ---------------------------------------------------------------------------
 * March one path segment through the disk slab, accumulating emission.
 *
 * Per-sample relativistic shading:
 *   Keplerian flow speed measured by a local static observer:
 *       β(r) = √( r_s / (2(r − r_s)) )          → 0.5c at the ISCO
 *   Doppler factor toward the camera (d̂ = photon direction of travel,
 *   the reverse of our backward-marching direction):
 *       δ = √(1−β²) / (1 − β v̂·d̂)
 *   Gravitational redshift to a far observer:
 *       g = √(1 − r_s/r)
 *   The combined shift δ·g multiplies the local temperature (color), and
 *   intensity scales as (δ·g)^uBeamExp — relativistic beaming. Approaching
 *   side: brighter and bluer. Receding side: dimmer and redder.
 * ------------------------------------------------------------------------- */
void diskSegment(vec3 a, vec3 b, inout vec3 acc, inout float T) {
  if (T < 0.012) return;
  if (a.y >  SLAB_Y && b.y >  SLAB_Y) return;
  if (a.y < -SLAB_Y && b.y < -SLAB_Y) return;

  // CLIP the segment to the slab |y| ≤ SLAB_Y before subdividing — far-field
  // segments are hundreds of units long, and sampling them uniformly would
  // moiré against the thin disk (concentric banding).
  vec3 seg0 = b - a;
  float t0 = 0.0, t1 = 1.0;
  float dy = seg0.y;
  if (abs(dy) > 1e-6) {
    float ta = (-SLAB_Y - a.y) / dy;
    float tb = ( SLAB_Y - a.y) / dy;
    t0 = max(0.0, min(ta, tb));
    t1 = min(1.0, max(ta, tb));
    if (t1 <= t0) return;
  }
  vec3 ca = a + seg0 * t0;
  vec3 cb = a + seg0 * t1;

  // Cylindrical-radius quick reject (clipped segment vs disk outer edge).
  vec2 a2 = ca.xz, ab2 = cb.xz - ca.xz;
  float L2 = dot(ab2, ab2);
  float tc = (L2 > 1e-9) ? clamp(-dot(a2, ab2) / L2, 0.0, 1.0) : 0.0;
  vec2 cp2 = a2 + ab2 * tc;
  float pad = uDiskOuter + 0.6;
  if (dot(cp2, cp2) > pad * pad) return;

  vec3 seg = cb - ca;
  float len = length(seg);
  if (len < 1e-5) return;
  vec3 dphoton = -seg / len;            // photon travel direction (to camera)
  // Runtime sub-sample count; the static loop bound below stays 64 (GLSL needs
  // a compile-time constant). ds = len/K keeps the optical depth consistent at
  // any K, so total emission is preserved — only granularity changes.
  int K = int(clamp(len / 0.06, 3.0, float(uDiskMaxK)));
  float ds = len / float(K);

  for (int k = 0; k < 64; k++) {
    if (k >= K) break;
    vec3 p = ca + seg * ((float(k) + 0.5) / float(K));
    float r = length(p.xz);
    if (r < uDiskInner || r > uDiskOuter) continue;
    float dens = diskDensity(p, r) * uDiskDensity;
    if (dens < 1e-4) continue;

    float beta = min(sqrt(0.5 / max(r - 1.0, 0.05)), 0.99);
    vec3 vdir = normalize(vec3(p.z, 0.0, -p.x));        // prograde flow
    float dop = sqrt(1.0 - beta * beta) / (1.0 - beta * dot(vdir, dphoton));
    float g = sqrt(max(1.0 - 1.0 / max(r, 1.001), 0.0));
    float shift = dop * g;

    float Tloc = uDiskTemp * 7400.0 * pow(uDiskInner / r, 0.75);
    vec3 c = blackbody(Tloc * shift);
    c = pow(c, vec3(1.0, 1.18, 1.45));     // deepen the amber ramp
    c = mix(c, c.zyx, uDiskTintShift);
    vec3 em = c * dens * pow(shift, uBeamExp) * uDiskBrightness * 2.1;

    acc += T * em * ds;
    T *= exp(-dens * ds * 1.9);
    if (T < 0.012) return;
  }
}

/* ---------------------------------------------------------------------------
 * Wormhole: an opaque "portal sphere" whose surface maps rays into the OTHER
 * universe's sky. Rays near the limb are swept hard around the throat,
 * smearing the far galaxy into the classic crystal-ball Einstein rim.
 * ------------------------------------------------------------------------- */
bool wormholeHit(vec3 a, vec3 b, inout vec3 acc, inout float T) {
  if (uWormR <= 0.0) return false;
  vec3 ab = b - a;
  float L = length(ab);
  if (L < 1e-6) return false;
  vec3 d = ab / L;
  vec3 oc = a - uWormPos;
  float tb = -dot(oc, d);
  float h2 = dot(oc, oc) - tb * tb;
  float R2 = uWormR * uWormR;
  if (h2 > R2) return false;
  float t0 = tb - sqrt(R2 - h2);
  if (t0 < 0.0 || t0 > L) return false;
  vec3 hp = a + d * t0;
  vec3 n = normalize(hp - uWormPos);
  float g = clamp(1.0 + dot(n, d), 0.0, 1.0);     // 0 head-on → 1 grazing
  vec3 axis = cross(d, n);
  float al = length(axis);
  vec3 mdir = d;
  if (al > 1e-4) mdir = rotAxis(d, axis / al, 2.6 * g * g * g);
  float other = 1.0 - uUniverse;
  vec3 portal = skyColor(mdir, other) * (1.0 + 1.5 * g * g);
  portal += vec3(0.55, 0.8, 1.0) * pow(g, 9.0) * 2.0;   // bright lensed rim
  acc += T * portal;
  T = 0.0;
  return true;
}

/* LUT lookup: impact parameter b → (deflection α, periapsis r_p).
 * Texture x-coordinate is linear in 1/b, matching the bake in physics.js.
 * Beyond the table, the weak-field analytic result α = 2 r_s / b is exact
 * to first order. */
vec2 lutLookup(float b) {
  if (b > uLUTRange.y) return vec2(2.0 / b, b);
  float wMin = 1.0 / uLUTRange.y, wMax = 1.0 / uLUTRange.x;
  float x = clamp((1.0 / b - wMax) / (wMin - wMax), 0.0, 1.0);
  vec4 t = texture(uLUT, vec2(x, 0.5));
  return vec2(t.r, t.g);
}

/* Frame-dragging swirl (visual Kerr cue): twist escaped-ray directions
 * around the spin axis, stronger for rays that passed close to the hole. */
vec3 frameDrag(vec3 d, float rmin) {
  if (uSpin < 0.01) return d;
  float ps = uSpin * 1.1 / (rmin * rmin + 0.4);
  vec2 q = rotFlow(d.xz, ps);
  return normalize(vec3(q.x, d.y, q.y));
}

/* ---------------------------------------------------------------------------
 * Trace one camera ray through the curved spacetime.
 * Returns accumulated radiance; bgT = transmittance for the (already lensed)
 * impostor star layer — zero when the ray is captured or exits via a portal.
 * ------------------------------------------------------------------------- */
vec3 trace(vec3 ro, vec3 rd, out float bgT) {
  vec3 acc = vec3(0.0);
  float T = 1.0;
  bgT = 0.0;

  float r0 = length(ro);
  vec3 er = ro / max(r0, 1e-6);
  float rv = dot(rd, er);
  vec3 tg = rd - rv * er;
  float tv = length(tg);

  // Degenerate (anti)radial ray: zero angular momentum → no bending.
  // Inbound rays terminate AT the horizon — nothing beyond it may shade.
  if (tv < 1e-4) {
    float reach = (rv < 0.0) ? max(r0 - 1.0, 0.0) : ESCAPE_R * 2.5;
    vec3 pb = ro + rd * reach;
    if (wormholeHit(ro, pb, acc, T)) return acc;
    diskSegment(ro, pb, acc, T);
    if (rv < 0.0) return acc;                 // straight into the horizon
    acc += T * skyColor(rd, uUniverse);
    bgT = T;
    return acc;
  }

  vec3 e2 = tg / tv;
  vec3 nrm = cross(er, e2);                   // photon orbital plane normal
  float u = 1.0 / r0;
  float du = -u * rv / tv;                    // du/dφ = −u · v_r / v_t
  // Conserved impact parameter from  u′² + u² − r_s u³ = 1/b².
  float b = inversesqrt(max(du * du + u * u * (1.0 - u), 1e-12));

  // Kerr (visual approximation): prograde photons — orbital sense aligned
  // with the spin axis +y — feel a weaker effective GR term, tightening the
  // photon ring on that side; retrograde photons the opposite.
  float kerrB = 1.0 - 0.55 * uSpin * clamp(nrm.y, -1.0, 1.0);

  /* ---- Far-field fast path: bent-stick + deflection LUT ----
   * Inbound rays with b above the table minimum never approach the photon
   * sphere. Model the path as two straight segments joined at the pulled-in
   * periapsis point; rotate the outgoing leg by the baked deflection α(b)
   * about the orbital plane normal (light bends toward the mass). */
  // (u < 1 guard: inside the horizon the conserved expression goes negative
  // and the 1e-12 clamp would fake a huge b, routing captured rays here.)
  if (uUseLUT == 1 && uSpin < 0.01 && rv < 0.0 && u < 1.0 && b > uLUTRange.x) {
    vec2 ar = lutLookup(b);
    float tca = -dot(ro, rd);
    vec3 bp = normalize(ro + rd * tca) * ar.y;
    vec3 d2 = rotAxis(rd, nrm, ar.x);
    if (wormholeHit(ro, bp, acc, T)) return acc;
    diskSegment(ro, bp, acc, T);
    vec3 pe = bp + d2 * (ESCAPE_R * 2.5);
    if (wormholeHit(bp, pe, acc, T)) return acc;
    diskSegment(bp, pe, acc, T);
    acc += T * skyColor(d2, uUniverse);
    bgT = T;
    return acc;
  }

  /* ---- Full RK4 integration of  u″ = −u + 1.5·kerrB·u²  ---- */
  float phi = 0.0;
  vec3 prev = ro;
  float rmin = r0;
  float stepMul = 384.0 / float(uMaxSteps);   // budget-scaled step size
  bool escaped = false, captured = false;
  vec3 dirOut = rd;

  for (int i = 0; i < 512; i++) {
    if (i >= uMaxSteps) break;
    // Adaptive step: fine near the photon sphere (u ≈ 2/3), coarse far out.
    float h = clamp(0.045 / (u * 2.0 + abs(du) * 1.5 + 0.02), 0.005, 0.45) * stepMul;
    // Also clamp the SPATIAL step length near the disk: long chords would
    // quantize the slab-crossing geometry into concentric bands.
    float Lmax = 0.5 + 0.12 * max(1.0 / u - uDiskOuter, 0.0);
    float hSpace = Lmax * u * inversesqrt(1.0 + (du / u) * (du / u));
    h = min(h, hSpace);

    float k1u = du,               k1v = -u + 1.5 * kerrB * u * u;
    float u2 = u + 0.5 * h * k1u, v2 = du + 0.5 * h * k1v;
    float k2u = v2,               k2v = -u2 + 1.5 * kerrB * u2 * u2;
    float u3 = u + 0.5 * h * k2u, v3 = du + 0.5 * h * k2v;
    float k3u = v3,               k3v = -u3 + 1.5 * kerrB * u3 * u3;
    float u4 = u + h * k3u,       v4 = du + h * k3v;
    float k4u = v4,               k4v = -u4 + 1.5 * kerrB * u4 * u4;
    u  += (h / 6.0) * (k1u + 2.0 * k2u + 2.0 * k3u + k4u);
    du += (h / 6.0) * (k1v + 2.0 * k2v + 2.0 * k3v + k4v);
    phi += h;

    if (u > 0.98039) captured = true;         // r ≤ 1.02 r_s → plunges

    float r = 1.0 / max(u, 1e-6);
    rmin = min(rmin, r);
    float cp = cos(phi), sp = sin(phi);
    vec3 pos = (cp * er + sp * e2) * r;
    // Propagation direction = normalized d(pos)/dφ:
    //   d/dφ [ r̂(φ)/u ] ∝ (−sinφ e1 + cosφ e2) − (u′/u)(cosφ e1 + sinφ e2)
    vec3 dir = normalize((-sp * er + cp * e2) - (du / u) * (cp * er + sp * e2));

    if (captured) {
      diskSegment(prev, pos, acc, T);         // shade the final plunge leg
      break;
    }
    if (wormholeHit(prev, pos, acc, T)) return acc;
    diskSegment(prev, pos, acc, T);
    if (T < 0.012) break;

    // Escape requires OUTWARD motion (du < 0 ⇔ r increasing): the camera can
    // sit beyond ESCAPE_R in ship mode, and inbound rays must keep marching.
    if (r > ESCAPE_R && du < 0.0) { escaped = true; dirOut = dir; break; }
    prev = pos;
    if (i == uMaxSteps - 1) {                 // budget exhausted: classify
      if (r > 2.6) { escaped = true; dirOut = dir; }
      else captured = true;
    }
  }

  if (escaped) {
    acc += T * skyColor(frameDrag(dirOut, rmin), uUniverse);
    bgT = T;
  }
  return acc;
}

/* Relativistic aberration: the screen ray is an APPARENT (ship-frame) viewing
 * direction; recover the TRUE static-frame direction to trace. The forward
 * transform (true→apparent) is cosθ′ = (cosθ + β)/(1 + β cosθ), which crowds
 * stars toward the velocity vector (headlight effect); its inverse is
 *   cosθ = (cosθ′ − β) / (1 − β cosθ′)
 * so the forward screen samples a widening swath of true sky as speed rises. */
vec3 aberrate(vec3 d) {
  float beta = length(uShipBeta);
  if (beta < 1e-4) return d;
  vec3 vh = uShipBeta / beta;
  float c = dot(d, vh);
  float cN = (c - beta) / (1.0 - beta * c);
  vec3 perp = d - c * vh;
  float pl = length(perp);
  if (pl < 1e-6) return vh * sign(cN + 1e-9);
  float sN = sqrt(max(1.0 - cN * cN, 0.0));
  return normalize(vh * cN + (perp / pl) * sN);
}

void main() {
  vec2 ndc = vUV * 2.0 - 1.0;
  vec3 rd = normalize(uCamBasis *
            vec3(ndc.x * uTanHalfFov * uAspect, ndc.y * uTanHalfFov, -1.0));
  rd = aberrate(rd);
  float bgT;
  vec3 col = trace(uCamPos, rd, bgT);
  col += texture(uStarLayer, vUV).rgb * bgT;
  outColor = vec4(col, 1.0);
}`;
