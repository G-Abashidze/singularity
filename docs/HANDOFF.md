# HANDOFF — current state and continuation queue

> UPDATE 2026-06-14: PROJECT COMPLETE. git repo committed in 10 stages.
> Round-2 audit fixes applied (escape outward-motion guard, u<1 LUT gate,
> radial-ray horizon clamp). PERFORMANCE PASS landed (Opus workflow
> `wf_dfe65553-74c`): per-tier fbmOct/diskMaxK knobs + new LOW preset,
> GPU-vendor detection (iGPU starts LOW + capped DPR), DPR cap via STATE.maxDPR,
> hot-spot loop gated on uHotCount, GC-free render hot path. Headless iGPU floor
> went from frozen (0.5 fps) to ~23 fps mean / p99 88 ms; ULTRA bit-identical.
> Audio confirmed by the user. FINAL acceptance review (`wf_548f0219-9e2`, Opus)
> completed: 4 confirmed findings all FIXED + verified (GPU heuristic narrowed
> to not demote Arc/Apple-Silicon; `precision highp int` added to composite +
> tesseract shaders for mobile correctness; context-restore wrapped in
> try/catch; setQuality restores the DPR cap; per-tier star budget wired).
> All scenes + interactions re-verified headlessly with zero console errors.
> Only remaining items are human-only: confirm 60fps on a DISCRETE GPU (this
> box is an Intel iGPU) — auto-degrade is verified to handle weak GPUs.

---


Last update: 2026-06-12 (after interaction verification). All application code
is **written**; renderer core, special scenes, and ALL major interactions are
**verified headlessly with zero console errors**; README is **done**. A
round-2 audit workflow is in flight (§2). What remains is small (§3).

## 1. Verified (evidence in `out/`, every run zero console errors)

**Visuals**
- Renderer core (`m4-full/center.png`): shadow + thin photon ring, disk wraps
  over AND under, obvious Doppler asymmetry, spiral filaments, lensed sky.
- Edge-on view (`m6-edge.png`): the Interstellar silhouette, no banding.
- Wormhole portal (`m5-wormhole.png`): universe-B sky + cyan rim.
- Tesseract (`m8-tesseract.png`): calibrated warm lattice; Morse beacon seen
  in `m6-tesseract.png`.
- Transit tunnel mid-flight (`i6-there-mid.png`): radial streaks + blue rush.
- Ship boost at 0.95c (`i3-boost.png`): starfield crowds forward — correct
  headlight aberration after the swap fix.
- Disk hot streak after a feeding throw (`i7-hotstreak.png`).

**Behaviors (scripted end-to-end, `interact.js`/`interact2.js`/`debug-feed.js`
in %TEMP%\sing-test, JSON assertions)**
- Probe (G): activates, spirals toward hold radius, dil = 0.889 @ r = 7.15,
  τ < observer clock at the right ratio (timebase fix in place).
- Throw (T): body falls 11.4→2.2 r_s with stretch 1.0→2.2+, shreds into ~110
  debris; debris feeds the disk (hot spot strength 2.47, flash) and a
  dead-center plunge is mostly swallowed instead (physically right).
- Ship (F): WASD+Shift reaches the 0.95c cap; mode transitions clean.
- Wormhole transit BOTH directions: universe 0→1→0, exit ~8 units out,
  velocity preserved outward.
- Horizon crossing → tesseract: mode flips, `MORSE: ... - .- -.-- [STAY]`
  logged to console, EJECT returns to ship mode at r≈8.4 with fade clean.
- Audio graph: init/update/whoosh/mute/volume all no-throw; ctx running.
- Auto-degradation: on this machine's Intel UHD iGPU @1080p, ULTRA auto-dropped
  to MEDIUM + scale 0.68 over 240 frames with no errors (perf probe). The
  60 fps ULTRA target applies to discrete GPUs — NOT verifiable on this box.
- Boot → INITIATE, HUD live values, 42/42 DOM ids present.

## 2. Audits

**Round 1** (`wf_a3f3dd1b-14c`, partial — 2 of 4 dimensions ran before a rate
limit): five real bugs found, ALL FIXED and re-verified: aberration formula
swap, context-restore missing initGL, tidal-gradient sign in shred(), probe
clock timebase (~60 Hz beacon), shadowAngle branch + CA phantom-corner guards.

**Round 2 IN FLIGHT**: `singularity-audit-round2`, run `wf_d26a21f4-76a` —
re-runs the two missed dimensions (geodesics, glsl-integration) with 3-vote
adversarial verification. Returns `{confirmed, contested, lows}`.
- Script: `C:\Users\bunte\.claude\projects\C--Users-bunte-OneDrive-Desktop-Projects-galaxy-web\8c4b9857-630f-4cc9-8516-74c4200b6df3\workflows\scripts\singularity-audit-round2-wf_d26a21f4-76a.js`
- Transcripts: same path under `subagents\workflows\wf_d26a21f4-76a`
- If it died, resume with `Workflow({scriptPath, resumeFromRunId: "wf_d26a21f4-76a"})`.
- Apply `confirmed` mechanically; re-derive `contested` yourself; `lows` are
  optional. Watch for false positives against CLAUDE.md's documented
  approximations (now including: hot spots clamped to the annulus, debris
  prograde swirl kick, dead-center plunges swallowed).

## 3. Remaining queue

1. **Collect round-2 audit results**, apply confirmed fixes, re-shoot the
   standard views (TESTING.md commands) to confirm nothing regressed.
2. **One unverified visual**: a bright star SPLITTING into two images as it
   passes directly behind the hole (the lens math is audited and secondary
   images are visible near the ring in m4-center — what's missing is watching
   the split happen; an interaction script could place a star or just watch
   `?t` advance with a slow camera).
3. **Human-only checks** (cannot be done headlessly): audio by EAR (drone,
   1.25 s tick, proximity swell, wormhole shimmer, transit whoosh, mute) and
   60 fps on a DISCRETE GPU (this dev box exposes only an Intel iGPU).
   Run `npx serve .` and play: orbit, dolly to 1.2 r_s, F-flight, sliders
   (mass→km readouts, spin→ISCO inward + asymmetric ring), info cards, panel.
4. Optional final acceptance review workflow (broad, against §4) if budget
   allows; otherwise the checklist below stands on the evidence noted.
5. Cleanup before shipping: delete or .gitignore `out/` (dev screenshots);
   `docs/` can stay (README links nothing from it; PHYSICS.md is referenced).

## 4. Acceptance checklist

- [x] Shadow + thin photon ring; disk wraps over AND under (m4, m6-edge)
- [x] Double images near the ring (m4-center secondaries) — star-split
      MOTION check still pending (§3.2); Einstein-ring math audited
- [x] Obvious Doppler asymmetry (m4)
- [x] Throw: radial stretch → shred → debris stream → disk brightening
      (interact timeline + i7-hotstreak)
- [x] Probe: ratio diverges, beacon blinks in proper time, redshifts (state
      verified; beacon rendering code-reviewed)
- [x] Wormhole rim lensed second sky + fly-through both ways (m5, i6)
- [x] Horizon → tesseract (Morse STAY in console) → safe return (interact)
- [x] HUD numbers from real state; boot → INITIATE → audio graph runs; mute
      path verified (by ear still pending)
- [x] Zero console errors in every run; auto-scaling verified on iGPU;
      [ ] 60 fps @1080p ULTRA needs a discrete GPU (not on this box)

## 5. Claude Code task list state

#1 core — done · #2 audit r1 — done (5 fixes applied) · #3 interactions —
verified · #4 UI layer — verified except by-ear audio · #5 scenes — verified ·
#6 perf/README — README done, iGPU degradation verified, discrete-GPU check
pending · #7 audit r2 — in flight (`wf_d26a21f4-76a`).
