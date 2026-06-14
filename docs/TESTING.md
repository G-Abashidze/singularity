# TESTING — headless verification harness

## Harness location

`%TEMP%\sing-test\` (i.e. `C:\Users\bunte\AppData\Local\Temp\sing-test\`):
- `shot.js` — puppeteer-core driver using installed Chrome
  (`C:\Program Files\Google\Chrome\Application\chrome.exe`). Loads a URL, waits
  for `window.__READY === true` (set by the app's `?frames=N` hook), prints all
  console/page errors, screenshots.
- `crop.ps1` — crops a region from a PNG (System.Drawing) for 1:1 inspection.
- `perf.js` — free-runs N frames, then reads `STATE.fps/quality/renderScale`
  and the unmasked GPU renderer string.
- `interact.js` — end-to-end: probe (G), throw (T + mouse drag), ship boost
  (F + W + Shift), wormhole transit, horizon→tesseract→eject; JSON assertions
  + evidence screenshots. Uses the `window.__app` debug handle exposed by
  main.js (camera/objects/scenes/renderer/audio/hud).
- `interact2.js` — transit both ways with thrust held + disk-feeding watch.
- `debug-feed.js` — direct `objects.launch()` with off-center aim; dumps
  debris trajectories until the disk hot spot forms.
- `hotspot-shot.js` — audio-graph sanity + hot-streak screenshot.
- `node_modules/puppeteer-core` — already installed (npm i puppeteer-core).

If the temp dir was cleaned: `mkdir`, `npm init -y`, `npm i puppeteer-core`,
re-create the two scripts (both are short; shot.js waits for __READY with a
fallback timeout, collects console + `window.__errors`).

## Usage

```powershell
node "$env:TEMP\sing-test\shot.js" '<URL>' '<out.png>' <width> <height> <timeoutMs>
& "$env:TEMP\sing-test\crop.ps1" <in.png> <out.png> <x> <y> <w> <h>
```

Canonical smoke test (expect "(no console output)" = zero errors):

```powershell
node "$env:TEMP\sing-test\shot.js" 'file:///C:/Users/bunte/OneDrive/Desktop/Projects/galaxy-web/index.html?autostart=1&errors=1&t=80&freeze=1&q=ULTRA&frames=3' "$PWD\out\test.png" 1920 1080 240000
```

Pending shots from the continuation queue:

```powershell
# tesseract (after the fade fix — expect warm lattice + Morse beacon)
node "$env:TEMP\sing-test\shot.js" 'file:///C:/Users/bunte/OneDrive/Desktop/Projects/galaxy-web/index.html?autostart=1&errors=1&t=10&view=tesseract&frames=3' "$PWD\out\m6-tesseract.png" 1280 720 240000
# edge-on disk (check slab volumetrics, no banding at grazing angle)
node "$env:TEMP\sing-test\shot.js" 'file:///C:/Users/bunte/OneDrive/Desktop/Projects/galaxy-web/index.html?autostart=1&errors=1&t=80&freeze=1&view=edge&frames=3' "$PWD\out\m6-edge.png" 1280 720 240000
```

For interaction tests, extend shot.js with `page.keyboard.down/up('KeyW')`,
`page.mouse.move/down/up`, multiple screenshots between actions, and a higher
`frames` budget (e.g. `frames=600` ≈ 10 s of sim) — or remove `frames` and
screenshot on a timer while the loop free-runs.

## URL debug params (state.js → STATE.debug)

| Param | Effect |
|---|---|
| `autostart=1` | auto-clicks INITIATE after boot (audio stays suspended — fine) |
| `errors=1` | mirrors window errors into the `#err-overlay` DOM (visible in screenshots) |
| `t=80` | initial sim time (80 gives well-sheared disk filaments) |
| `freeze=1` | timeScale = 0 (deterministic stills) |
| `q=ULTRA\|HIGH\|MEDIUM` | force quality preset |
| `frames=3` | stop the loop after N frames and set `window.__READY` |
| `view=edge\|top\|close\|wormhole\|tesseract` | preset camera/scene |
| `lut=0` | disable the deflection LUT (full integration everywhere — seam check) |

## Reading screenshots

The Read tool downsamples large images — never judge from the full frame alone.
Crop the regions of interest at 1:1: shadow/ring (center ~660,240 at 1080p
default view), left disk edge (Doppler bright side), right disk edge (receding,
where banding artifacts appeared), star field areas. Compare LUT on/off shots
for seams along the b≈8 boundary circle.

## Notes / gotchas learned

- Plain `chrome --headless --screenshot` is NOT controllable enough:
  `--virtual-time-budget` races ahead of real GPU compile, `--timeout` caps
  rather than extends. Use the puppeteer harness.
- Headless WebGL may run on SwiftShader or ANGLE-d3d11 (shot.js passes
  `--use-angle=d3d11` + `--enable-unsafe-swiftshader` fallback): performance
  numbers from headless runs are meaningless — only correctness. Do the real
  perf pass interactively (`npx serve .`).
- ULTRA 1920×1080 headless frames take a while; timeouts ≥ 240 s.
- `out/` holds all verification screenshots so far (m1…m5 progression).
