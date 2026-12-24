# Pose-Based Detection — Design

Sub-project E, running alongside sub-project B's `trackEvents` engine
(`docs/superpowers/specs/2026-12-19-event-detection-design.md`) rather than
replacing it — per your explicit choice, both pipelines fire independently
off the same video feed, so a real fall or a real movement can legitimately
produce two alerts (one from each system) rather than one being silenced.

## Goal

Add real posture- and gesture-based detection using MediaPipe Pose's 33
body landmarks, computed entirely client-side at full camera frame rate
(decoupled from the slow per-frame Mirage `/describe` round trip that
today's bbox-based detection is bottlenecked by):

1. **Falling**, from actual torso angle rather than a bounding-box aspect
   ratio guess.
2. **Movement**, from body-center displacement, independent of Mirage's
   sampling rate.
3. **Hand raised** (either wrist above its shoulder) — directly answers
   the earlier complaint that a quick hand wave between slow Mirage
   samples went undetected.

All three log through the existing scrolling `#alertList` (and email,
same as every other real alert) on both `camera.html` and `admin.html`,
tagged `(pose)` in their message text so they're visibly distinct from
the bbox-based alerts of the same name running alongside them.

Explicitly out of scope: drawing a skeleton overlay on screen (nothing
asked for this), multi-person pose tracking (single-room demo, same
scope limitation sub-project B already accepted), and any attempt to
reconcile pose-tracked identity with the confirmation gate's bbox-tracked
identity (sub-project D) — they are independent systems with no shared
notion of "this pose is that confirmed human."

## Where this runs

Two new files, split the same way sub-project B split pure logic from
rendering:

- **`cactus/playground/pose_events.js`** — pure functions (angle math,
  edge-triggered state machine), no DOM, no MediaPipe API calls. Gets a
  real automated test the same way `detect.js` does
  (`pose_events.test.js`, plain Node `assert`, no framework).
- **`cactus/playground/pose.js`** — the MediaPipe wiring: loads
  `PoseLandmarker`, runs its own `requestAnimationFrame` loop against the
  `<video>` element (started/stopped alongside the existing camera
  start/stop buttons, independent of the Mirage loop), and on each result
  calls into `pose_events.js`, then into the already-global
  `renderAlert`/`sendAlert` (defined by `camera.js`/`admin.js`, loaded
  before `pose.js` in both HTML files — same dependency order `detect.js`
  already establishes).

`pose.js` is loaded as `<script type="module">` (it needs ES module
`import` for `@mediapipe/tasks-vision`'s bundle) — this can coexist with
the existing non-module scripts on the page; a module script still shares
`window`, so it can freely call the global functions the other scripts
define, same as if it weren't a module.

## Self-hosted assets (not committed to git, not from jsdelivr at runtime)

Mirrors this repo's existing pattern for Mirage/Whistle weights exactly:
downloaded once into `~/.cache/cactus/` on first use, checksummed, served
locally after that — nothing fetched from a CDN at page-load time, no
32MB binary blob added to git.

**New Python module: `cactus/playground/mediapipe_assets.py`**

```python
import hashlib
import os
import urllib.request
from pathlib import Path

_PACKAGE_VERSION = "1.5.0"
_BASE_URL = f"https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@{_PACKAGE_VERSION}"
_MODEL_REPO = "litert-community/MediaPipe-PoseLandmarker-Lite"
_MODEL_FILENAME = "pose_landmarker_lite.task"

# path (relative to the cache dir) -> (source path under the npm package, sha256)
_FILES = {
    "vision_bundle.mjs": ("vision_bundle.mjs", "841243fae6e875aabc14ee1578edb8ca3eb718aaa2914685dedb9ad198a5e43e"),
    "wasm/vision_wasm_internal.js": ("wasm/vision_wasm_internal.js", "67b4ad679449712b3711f2979a580f893980e05e6ccec74c89149094387ed8b4"),
    "wasm/vision_wasm_internal.wasm": ("wasm/vision_wasm_internal.wasm", "19a52123f13011bc106556d5c40f5deda922e01220ebb9acca9b2c7292bd0122"),
    "wasm/vision_wasm_module_internal.js": ("wasm/vision_wasm_module_internal.js", "359a23ccd39f2f4184bc5938d5788c859eff7f0760c36dc29b5facc3522210c8"),
    "wasm/vision_wasm_module_internal.wasm": ("wasm/vision_wasm_module_internal.wasm", "9551169cf8ba633aef26ce709ec4fc9084540b119706440f66ce8f967418cf1a"),
}
_MODEL_SHA256 = "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a"


def cache_dir():
    root = os.environ.get("XDG_CACHE_HOME", os.path.expanduser("~/.cache"))
    return Path(root) / "cactus" / "mediapipe" / _PACKAGE_VERSION


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _download(url, dest, expected_sha256):
    if dest.exists() and _sha256(dest) == expected_sha256:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".tmp")
    urllib.request.urlretrieve(url, tmp)
    if _sha256(tmp) != expected_sha256:
        tmp.unlink()
        raise RuntimeError(f"checksum mismatch downloading {url}")
    tmp.replace(dest)


def ensure_assets():
    """Downloads the WASM runtime and pose model into cache_dir() if not
    already present and verified. Safe to call every time the server
    starts - a no-op once cached."""
    base = cache_dir()
    for relative_path, (package_path, sha256) in _FILES.items():
        _download(f"{_BASE_URL}/{package_path}", base / relative_path, sha256)
    from huggingface_hub import hf_hub_download
    cached = hf_hub_download(repo_id=_MODEL_REPO, filename=_MODEL_FILENAME)
    if _sha256(cached) != _MODEL_SHA256:
        raise RuntimeError(f"checksum mismatch for {_MODEL_FILENAME}")
    model_dest = base / _MODEL_FILENAME
    if not model_dest.exists():
        model_dest.parent.mkdir(parents=True, exist_ok=True)
        import shutil
        shutil.copyfile(cached, model_dest)
    return base
```

`ensure_assets()` is called once from `camera_server.main()`, right next
to the existing `engine.load()` call, before the server starts listening
- consistent with "downloads and initializes the model" already printing
for Mirage; the console message extends naturally to mention this too.

## Serving the assets

`camera_server.py`'s `do_GET` only serves a hardcoded `_STATIC` dict of
exact paths today — not a general static-file server. Rather than add six
individual entries (and refuse any future addition without another code
change), add one small prefix rule: any `/mediapipe/...` path is resolved
against `mediapipe_assets.cache_dir()`, with a path-traversal check
(`resolved` must stay inside the cache dir) before serving.

Replace, in `cactus/playground/camera_server.py`:

```python
    def do_GET(self):
        path = self.path.split("?")[0]
        if path in _STATIC:
            f = _DIR / _STATIC[path]
            self._send(200, f.read_bytes(), _CTYPE[f.suffix])
        elif path == "/model":
```

with:

```python
    def do_GET(self):
        path = self.path.split("?")[0]
        if path in _STATIC:
            f = _DIR / _STATIC[path]
            self._send(200, f.read_bytes(), _CTYPE[f.suffix])
        elif path.startswith("/mediapipe/"):
            base = mediapipe_assets.cache_dir().resolve()
            f = (base / path[len("/mediapipe/"):]).resolve()
            if base not in f.parents or not f.is_file():
                self._send(404, b"not found", "text/plain")
                return
            ctype = _MEDIAPIPE_CTYPE.get(f.suffix, "application/octet-stream")
            self._send(200, f.read_bytes(), ctype)
        elif path == "/model":
```

With a new module-level constant alongside `_CTYPE`:

```python
_MEDIAPIPE_CTYPE = {".mjs": "text/javascript; charset=utf-8",
                     ".js": "application/javascript; charset=utf-8",
                     ".wasm": "application/wasm",
                     ".task": "application/octet-stream"}
```

## Pure logic: `pose_events.js`

Mirrors `detect.js`'s shape and calibration-knob style exactly.

```js
// Shared between camera.html and admin.html - the pure half of
// pose-based detection (sub-project E). pose.js (the MediaPipe wiring)
// is the only caller; this file has no DOM and no MediaPipe API calls,
// so it's unit-testable the same way detect.js is.

// Landmark indices (MediaPipe Pose's fixed 33-point layout).
var _L_SHOULDER = 11, _R_SHOULDER = 12, _L_HIP = 23, _R_HIP = 24, _L_WRIST = 15, _R_WRIST = 16;

// Calibration knobs, tuned by eye - same caveat as detect.js's.
var POSE_MOVEMENT_THRESHOLD = 0.04;       // hip-midpoint delta (normalized image space) that counts as "moving"
var TORSO_FALL_ANGLE_DEGREES = 60;        // degrees from vertical above this = fallen
var TORSO_UPRIGHT_ANGLE_DEGREES = 40;     // degrees from vertical below this = upright (hysteresis band between the two)
var POSE_FALL_STREAK_FRAMES = 3;               // consecutive fallen-angle frames required, same anti-jitter fix as detect.js's bbox falling

function _midpoint(a, b) { return [(a.x + b.x) / 2, (a.y + b.y) / 2]; }

// Degrees between the hip->shoulder vector and vertical (0 = perfectly
// upright, 90 = lying flat). Image y grows downward.
function torsoAngleDegrees(landmarks) {
  var hip = _midpoint(landmarks[_L_HIP], landmarks[_R_HIP]);
  var shoulder = _midpoint(landmarks[_L_SHOULDER], landmarks[_R_SHOULDER]);
  var dx = shoulder[0] - hip[0], dy = hip[1] - shoulder[1];
  var radians = Math.atan2(Math.abs(dx), Math.abs(dy));
  return radians * 180 / Math.PI;
}

function handRaised(landmarks) {
  return landmarks[_L_WRIST].y < landmarks[_L_SHOULDER].y || landmarks[_R_WRIST].y < landmarks[_R_SHOULDER].y;
}

function _distance(a, b) { var dx = a[0] - b[0], dy = a[1] - b[1]; return Math.sqrt(dx * dx + dy * dy); }

// landmarks: this frame's 33-point array from PoseLandmarkerResult.landmarks[0],
//   or null if no pose was detected this frame.
// state: the previous call's returned `state`, or {} to start.
// Returns {state, events}: events is [{type, message}], zero or more.
function trackPoseEvents(landmarks, state) {
  state = state || {};
  if (!landmarks) {
    // No pose this frame (person left, or detection missed) - drop
    // continuity, same "leaving frame drops identity" rule as detect.js.
    return { state: {}, events: [] };
  }

  var hip = _midpoint(landmarks[_L_HIP], landmarks[_R_HIP]);
  var wasHip = state.hip;
  var movingNow = wasHip ? _distance(hip, wasHip) > POSE_MOVEMENT_THRESHOLD : false;
  var wasMoving = state.wasMoving || false;

  var angle = torsoAngleDegrees(landmarks);
  var fallenStreak = state.fallenStreak || 0;
  var wasFallen = state.wasFallen || false;
  var fallenNow = wasFallen;
  if (angle > TORSO_FALL_ANGLE_DEGREES) {
    fallenStreak += 1;
    if (fallenStreak >= POSE_FALL_STREAK_FRAMES) fallenNow = true;
  } else if (angle < TORSO_UPRIGHT_ANGLE_DEGREES) {
    fallenStreak = 0;
    fallenNow = false;
  }

  var raisedNow = handRaised(landmarks);
  var wasRaised = state.wasRaised || false;

  var events = [];
  if (movingNow && !wasMoving) events.push({ type: "movement", message: "Movement detected (pose)" });
  if (fallenNow && !wasFallen) events.push({ type: "falling", message: "Falling down detected (pose)" });
  if (raisedNow && !wasRaised) events.push({ type: "gesture", message: "Hand raised (pose)" });

  return {
    state: { hip: hip, wasMoving: movingNow, wasFallen: fallenNow, fallenStreak: fallenStreak, wasRaised: raisedNow },
    events: events,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    trackPoseEvents: trackPoseEvents,
    torsoAngleDegrees: torsoAngleDegrees,
    handRaised: handRaised,
    POSE_MOVEMENT_THRESHOLD: POSE_MOVEMENT_THRESHOLD,
    TORSO_FALL_ANGLE_DEGREES: TORSO_FALL_ANGLE_DEGREES,
    TORSO_UPRIGHT_ANGLE_DEGREES: TORSO_UPRIGHT_ANGLE_DEGREES,
    POSE_FALL_STREAK_FRAMES: POSE_FALL_STREAK_FRAMES,
  };
}
```

All three events are edge-triggered exactly like `detect.js`'s, including
reusing its exact anti-jitter fix (3 consecutive frames) for falling,
learned from the real bug that fix addressed (`bb985a2`) - no reason to
reintroduce the same single-frame flakiness here.

New alert type `"gesture"` needs a log color, same reuse pattern as
`"danger"`/`"falling"`/`"movement"`:

```css
.side-item.alert-gesture { border-left-color: #d29922; }
```

## MediaPipe wiring: `pose.js`

```js
import { FilesetResolver, PoseLandmarker } from "/mediapipe/vision_bundle.mjs";

var poseLandmarker = null;
var poseState = {};
var poseRunning = false;

async function initPoseLandmarker() {
  var vision = await FilesetResolver.forVisionTasks("/mediapipe/wasm");
  poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: "/mediapipe/pose_landmarker_lite.task" },
    runningMode: "VIDEO",
    numPoses: 1,
  });
}

function posedEvent(evt) {
  evt.type === "movement" || evt.type === "falling" || evt.type === "gesture" ? sendAlert(evt) : renderAlert(evt);
}

function poseLoop() {
  if (!poseRunning) return;
  var result = poseLandmarker.detectForVideo(video, performance.now());
  var landmarks = result.landmarks && result.landmarks[0] ? result.landmarks[0] : null;
  var tracked = trackPoseEvents(landmarks, poseState);
  poseState = tracked.state;
  tracked.events.forEach(posedEvent);
  requestAnimationFrame(poseLoop);
}

async function startPose() {
  if (!poseLandmarker) await initPoseLandmarker();
  poseRunning = true;
  poseState = {};
  requestAnimationFrame(poseLoop);
}

function stopPose() {
  poseRunning = false;
  poseState = {};
}

window.addEventListener("cactus:camera-started", startPose);
window.addEventListener("cactus:camera-stopped", stopPose);
```

`posedEvent` sends every pose event type through the existing
`sendAlert` (so movement/falling/gesture all email, consistent with how
every other real alert in this project already behaves - no new
email-suppression special case beyond the one `"identified"` already
has from sub-project D). `video` is the same global the existing
`camera.js`/`admin.js` already define (`document.getElementById("video")`)
- `pose.js` reads it, doesn't redeclare it.

`cactus:camera-started`/`cactus:camera-stopped` are new custom events -
the cleanest way for `pose.js` to start/stop in lockstep with the
existing `startBtn`/`stopBtn` handlers without `pose.js` needing to know
anything about those buttons, and without editing `camera.js`/`admin.js`'s
existing handlers beyond dispatching one event each.

## Script loading order (both HTML files)

```html
<script src="/detect.js"></script>
<script src="/camera.js"></script>
<script src="/pose_events.js"></script>
<script type="module" src="/pose.js"></script>
```

(and the admin.html equivalent with `/admin.js`). Module scripts defer
automatically, so `pose.js` running after `camera.js`/`admin.js` have
defined their globals is guaranteed regardless of script tag order, but
keeping the natural reading order matches the rest of this project's
style.

## File structure

- Create: `cactus/playground/mediapipe_assets.py`
- Create: `cactus/playground/pose_events.js`
- Create: `cactus/playground/pose_events.test.js`
- Create: `cactus/playground/pose.js`
- Modify: `cactus/playground/camera_server.py` - `_MEDIAPIPE_CTYPE`, the
  `/mediapipe/` `do_GET` branch, `ensure_assets()` call in `main()`.
- Modify: `cactus/playground/camera.js` - dispatch `cactus:camera-started`/
  `cactus:camera-stopped` from the existing `startBtn`/`stopBtn` handlers.
- Modify: `cactus/playground/admin.js` - same.
- Modify: `cactus/playground/camera.html` / `admin.html` - the new
  `<script src="/pose_events.js"></script>` and
  `<script type="module" src="/pose.js">` tags.
- Modify: `cactus/playground/camera.css` - `.side-item.alert-gesture`.

## Error handling

- `ensure_assets()` raises `RuntimeError` on a checksum mismatch for any
  file - fails loudly at server startup rather than silently serving a
  corrupted/wrong-version asset, same posture as `fetch.py`'s existing
  engine-artifact verification.
- `initPoseLandmarker()`'s promise rejecting (e.g. WASM failed to load)
  is not caught inside `pose.js` itself - it surfaces as an unhandled
  rejection in the console. No alert/email pipeline exists for "pose
  detection itself is broken" because that's a setup/ops problem, not a
  detection event; out of scope to build monitoring for monitoring.
- `trackPoseEvents(null, state)` (no pose this frame) returns fresh,
  empty state - consistent with how `detect.js` drops a human's state
  the moment they leave frame rather than holding stale flags.
- The `/mediapipe/` route's path-traversal check (`base not in
  f.parents`) rejects any `..`-escaping request with 404, not a crash.

## Testing

`pose_events.js` is pure, so `pose_events.test.js` gets real coverage,
same style as `detect.test.js` (plain Node `assert`, run via `node
cactus/playground/pose_events.test.js`):

- `torsoAngleDegrees` returns ~0 for a perfectly vertical hip->shoulder
  vector and ~90 for a perfectly horizontal one.
- `handRaised` is true when either wrist's `y` is above its shoulder's,
  false when both are below.
- Movement fires once on the transition to moving, stays quiet while
  continuously moving, re-arms after a still frame - same contract as
  `detect.js`'s `testMovementFiresOnceAndRearms`.
- Falling requires 3 consecutive above-`TORSO_FALL_ANGLE_DEGREES` frames
  before firing, holds in the hysteresis band without flickering, and
  recovering below `TORSO_UPRIGHT_ANGLE_DEGREES` re-arms silently - same
  contract as `detect.js`'s falling tests, reusing the identical fix.
- Hand-raise fires once on the transition to raised, re-arms after
  lowering.
- `trackPoseEvents(null, state)` returns `{state: {}, events: []}`
  regardless of prior state - losing the pose drops continuity cleanly.

`mediapipe_assets.ensure_assets()` gets a `pytest` test (monkeypatching
`urllib.request.urlretrieve` and `huggingface_hub.hf_hub_download`, same
`monkeypatch` convention every other test in this repo already uses):
checksum match skips the download; checksum mismatch after download
raises; a second call with everything already cached makes no download
calls at all.

`pose.js`'s MediaPipe wiring (the async loading, `requestAnimationFrame`
loop, custom-event listeners) has no automated test - it's DOM- and
WASM-runtime-bound, same category as `camera.js`'s own frame loop, which
also has none. Verified by `node --check`, a server-side check that
`ensure_assets()` + the new `/mediapipe/` routes serve real files with
matching checksums, and a manual browser checklist (open the page, start
the camera, confirm pose-sourced alerts appear for a real fall/wave).

## Alternatives considered

**Feeding pose-derived "human" detections into the existing gate +
`trackEvents` pipeline**, so there's one unified identity and one set of
events instead of two independent systems. Rejected per your explicit
choice to run both side by side - unifying them would mean solving
cross-system identity reconciliation (a bbox-matched human and a
pose-matched human have no shared coordinate feature to match on) for no
immediate benefit, and would still need the bbox system to exist anyway
for bed-zone and knife-proximity detection, which pose landmarks can't
provide.

## Out of scope (future work)

- Skeleton overlay rendering.
- Multi-person pose tracking.
- Reconciling pose-tracked and bbox-tracked identity into one event
  stream (see Alternatives Considered).
- Additional gestures beyond hand-raised (pointing, waving as a distinct
  signal from a raised-and-held hand, two-hands-up).
