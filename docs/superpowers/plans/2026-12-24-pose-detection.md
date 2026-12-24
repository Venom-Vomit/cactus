# Pose-Based Detection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add real posture/gesture detection (falling via torso angle, movement, hand-raise) using MediaPipe Pose, running client-side at full frame rate alongside (not replacing) the existing bbox-based `trackEvents` engine, logging through the existing scrolling alert list with a `(pose)` tag, with the ~32MB of WASM/model assets self-hosted via a download-once-into-cache step mirroring how Mirage weights already work in this repo.

**Architecture:** `cactus/playground/pose_events.js` holds pure angle math and an edge-triggered state machine (no DOM, no MediaPipe calls), tested the same way `detect.js` is. `cactus/playground/pose.js` is an ES module that loads `@mediapipe/tasks-vision`'s `PoseLandmarker`, runs its own `requestAnimationFrame` loop independent of the Mirage `/describe` loop, and calls the already-global `renderAlert`/`sendAlert`/`trackPoseEvents`. `cactus/playground/mediapipe_assets.py` downloads and checksums the WASM runtime (from the pinned npm package version, via jsdelivr) and the `pose_landmarker_lite.task` model (via `huggingface_hub`, same mechanism as Mirage) into `~/.cache/cactus/mediapipe/<version>/`, served by a new `/mediapipe/` route in `camera_server.py`.

**Tech Stack:** Vanilla ES5 JS for the pure/shared logic (matches `detect.js`'s style), one ES module (`pose.js`) for the only part that needs `import`, Python stdlib (`urllib.request`, `hashlib`) plus the already-a-dependency `huggingface_hub`, plain Node `assert` tests for JS, `pytest`/`monkeypatch` for Python (existing repo conventions).

Spec: `docs/superpowers/specs/2026-12-24-pose-detection-design.md`

## Global Constraints

- Nothing in this plan touches `detect.js`/`trackEvents`/`gateObjects` — pose detection is a fully independent pipeline, firing its own alerts through the same `renderAlert`/`sendAlert` plumbing, per your explicit choice to run both side by side rather than unify or replace.
- All pose-sourced alert messages end with `" (pose)"` to stay visually distinguishable from bbox-sourced alerts of the same type in the shared scrolling log.
- MediaPipe assets are never committed to git and never fetched from a CDN at page-load time — downloaded once (checksummed) into `~/.cache/cactus/mediapipe/1.5.0/` on server startup, served locally from there after.
- Pinned npm package version: `@mediapipe/tasks-vision@1.5.0`. Pinned model: `litert-community/MediaPipe-PoseLandmarker-Lite`, file `pose_landmarker_lite.task`. Every downloaded file is SHA-256 verified against a hardcoded hash before being trusted; a mismatch raises `RuntimeError`, never silently serves a bad file.
- Single person only (`numPoses: 1`) — matches this project's existing "single-room demo" scope limitation.
- `handRaised` means either wrist's normalized `y` is above (numerically less than) its shoulder's `y` (image space: y grows downward).
- Falling uses the same anti-jitter design as the bbox engine's fix (commit `bb985a2`): 3 consecutive above-threshold frames required before firing, with a hysteresis band between the fall and upright thresholds.
- No skeleton overlay, no multi-person tracking, no identity reconciliation with the confirmation gate (sub-project D) — all explicitly out of scope per the spec.

---

### Task 1: `mediapipe_assets.py` — download, cache, checksum

**Files:**
- Create: `cactus/playground/mediapipe_assets.py`
- Create: `tests/test_mediapipe_assets.py`

**Interfaces:**
- Produces (consumed by Task 2): `cache_dir() -> Path`, `ensure_assets() -> Path` (raises `RuntimeError` on checksum mismatch).

- [ ] **Step 1: Write the failing tests**

Create `tests/test_mediapipe_assets.py`:

```python
import hashlib

import pytest

from cactus.playground import mediapipe_assets


def _sha256_hex(data):
    return hashlib.sha256(data).hexdigest()


def test_ensure_assets_downloads_and_verifies_wasm_files(tmp_path, monkeypatch):
    monkeypatch.setattr(mediapipe_assets, "cache_dir", lambda: tmp_path)
    content = b"fake-wasm-bytes"
    monkeypatch.setattr(mediapipe_assets, "_FILES", {
        "wasm/vision_wasm_internal.wasm": ("wasm/vision_wasm_internal.wasm", _sha256_hex(content)),
    })

    def fake_urlretrieve(url, dest):
        from pathlib import Path
        Path(dest).write_bytes(content)

    monkeypatch.setattr(mediapipe_assets.urllib.request, "urlretrieve", fake_urlretrieve)
    monkeypatch.setattr("huggingface_hub.hf_hub_download", lambda **kwargs: str(_write_model(tmp_path)))
    monkeypatch.setattr(mediapipe_assets, "_MODEL_SHA256", _sha256_hex(b"fake-model-bytes"))

    mediapipe_assets.ensure_assets()

    dest = tmp_path / "wasm" / "vision_wasm_internal.wasm"
    assert dest.read_bytes() == content


def _write_model(tmp_path):
    path = tmp_path / "_hf_cache_model.task"
    path.write_bytes(b"fake-model-bytes")
    return path


def test_ensure_assets_raises_on_wasm_checksum_mismatch(tmp_path, monkeypatch):
    monkeypatch.setattr(mediapipe_assets, "cache_dir", lambda: tmp_path)
    monkeypatch.setattr(mediapipe_assets, "_FILES", {
        "wasm/vision_wasm_internal.wasm": ("wasm/vision_wasm_internal.wasm", _sha256_hex(b"expected")),
    })

    def fake_urlretrieve(url, dest):
        from pathlib import Path
        Path(dest).write_bytes(b"corrupted")

    monkeypatch.setattr(mediapipe_assets.urllib.request, "urlretrieve", fake_urlretrieve)

    with pytest.raises(RuntimeError):
        mediapipe_assets.ensure_assets()
    assert not (tmp_path / "wasm" / "vision_wasm_internal.wasm").exists()
    assert not (tmp_path / "wasm" / "vision_wasm_internal.wasm.tmp").exists()


def test_ensure_assets_skips_download_when_already_cached_and_verified(tmp_path, monkeypatch):
    monkeypatch.setattr(mediapipe_assets, "cache_dir", lambda: tmp_path)
    content = b"already-here"
    monkeypatch.setattr(mediapipe_assets, "_FILES", {
        "vision_bundle.mjs": ("vision_bundle.mjs", _sha256_hex(content)),
    })
    (tmp_path / "vision_bundle.mjs").write_bytes(content)

    def fail_if_called(url, dest):
        raise AssertionError("must not re-download an already-verified file")

    monkeypatch.setattr(mediapipe_assets.urllib.request, "urlretrieve", fail_if_called)
    monkeypatch.setattr("huggingface_hub.hf_hub_download", lambda **kwargs: str(_write_model(tmp_path)))
    monkeypatch.setattr(mediapipe_assets, "_MODEL_SHA256", _sha256_hex(b"fake-model-bytes"))

    mediapipe_assets.ensure_assets()


def test_ensure_assets_raises_on_model_checksum_mismatch(tmp_path, monkeypatch):
    monkeypatch.setattr(mediapipe_assets, "cache_dir", lambda: tmp_path)
    monkeypatch.setattr(mediapipe_assets, "_FILES", {})
    monkeypatch.setattr("huggingface_hub.hf_hub_download", lambda **kwargs: str(_write_model(tmp_path)))
    monkeypatch.setattr(mediapipe_assets, "_MODEL_SHA256", _sha256_hex(b"not-the-right-bytes"))

    with pytest.raises(RuntimeError):
        mediapipe_assets.ensure_assets()
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pytest tests/test_mediapipe_assets.py -v`
Expected: `ModuleNotFoundError: No module named 'cactus.playground.mediapipe_assets'`.

- [ ] **Step 3: Create `cactus/playground/mediapipe_assets.py`**

```python
import hashlib
import os
import shutil
import urllib.request
from pathlib import Path

_PACKAGE_VERSION = "1.5.0"
_BASE_URL = f"https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@{_PACKAGE_VERSION}"
_MODEL_REPO = "litert-community/MediaPipe-PoseLandmarker-Lite"
_MODEL_FILENAME = "pose_landmarker_lite.task"

# cache-relative path -> (path under the npm package, expected sha256)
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
    try:
        urllib.request.urlretrieve(url, tmp)
        if _sha256(tmp) != expected_sha256:
            raise RuntimeError(f"checksum mismatch downloading {url}")
        tmp.replace(dest)
    finally:
        if tmp.exists():
            tmp.unlink()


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
        shutil.copyfile(cached, model_dest)
    return base
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pytest tests/test_mediapipe_assets.py -v`
Expected: all 4 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add cactus/playground/mediapipe_assets.py tests/test_mediapipe_assets.py
git commit -m "Add self-hosted MediaPipe asset downloader with checksum verification"
```

---

### Task 2: Serve `/mediapipe/` assets from `camera_server.py`

**Files:**
- Modify: `cactus/playground/camera_server.py`
- Modify: `tests/test_camera_server.py`

**Interfaces:**
- Consumes: `mediapipe_assets.cache_dir`, `mediapipe_assets.ensure_assets` from Task 1.
- Produces: `_resolve_mediapipe_path(path) -> Path | None` (consumed only by `do_GET`, but exposed module-level for direct testing of the path-traversal guard).

- [ ] **Step 1: Write the failing tests**

Append to `tests/test_camera_server.py`:

```python


def test_resolve_mediapipe_path_serves_a_file_inside_the_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    (tmp_path / "wasm").mkdir()
    (tmp_path / "wasm" / "vision_wasm_internal.wasm").write_bytes(b"fake-wasm-bytes")
    resolved = cs._resolve_mediapipe_path("/mediapipe/wasm/vision_wasm_internal.wasm")
    assert resolved == (tmp_path / "wasm" / "vision_wasm_internal.wasm").resolve()


def test_resolve_mediapipe_path_rejects_traversal_outside_the_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    secret = tmp_path.parent / "secret.txt"
    secret.write_text("nope")
    assert cs._resolve_mediapipe_path("/mediapipe/../secret.txt") is None


def test_resolve_mediapipe_path_returns_none_for_a_missing_file(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    assert cs._resolve_mediapipe_path("/mediapipe/does-not-exist.wasm") is None


def test_get_mediapipe_route_serves_a_cached_file_with_the_right_content_type(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    (tmp_path / "wasm").mkdir()
    (tmp_path / "wasm" / "vision_wasm_internal.wasm").write_bytes(b"fake-wasm-bytes")
    engine = cs.Engine(config_path=tmp_path / "admin_config.json")
    httpd, thread = _start_server(engine)
    try:
        url = f"http://127.0.0.1:{httpd.server_port}/mediapipe/wasm/vision_wasm_internal.wasm"
        with urllib.request.urlopen(url) as response:
            assert response.status == 200
            assert response.read() == b"fake-wasm-bytes"
            assert response.headers["Content-Type"] == "application/wasm"
    finally:
        httpd.shutdown()
        thread.join()


def test_get_mediapipe_route_404s_for_a_missing_file(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    engine = cs.Engine(config_path=tmp_path / "admin_config.json")
    httpd, thread = _start_server(engine)
    try:
        url = f"http://127.0.0.1:{httpd.server_port}/mediapipe/does-not-exist.wasm"
        try:
            urllib.request.urlopen(url)
            assert False, "expected an HTTPError"
        except urllib.error.HTTPError as exc:
            assert exc.code == 404
    finally:
        httpd.shutdown()
        thread.join()
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pytest tests/test_camera_server.py -v -k mediapipe`
Expected: `AttributeError: module 'cactus.playground.camera_server' has no attribute 'mediapipe_assets'` (or `_resolve_mediapipe_path`).

- [ ] **Step 3: Wire `mediapipe_assets` into `camera_server.py`**

Replace:

```python
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import mailer
```

with:

```python
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import mailer
from . import mediapipe_assets
```

Replace:

```python
_CTYPE = {".html": "text/html; charset=utf-8",
          ".js": "application/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8"}
```

with:

```python
_CTYPE = {".html": "text/html; charset=utf-8",
          ".js": "application/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8"}
_MEDIAPIPE_CTYPE = {".mjs": "text/javascript; charset=utf-8",
                    ".js": "application/javascript; charset=utf-8",
                    ".wasm": "application/wasm",
                    ".task": "application/octet-stream"}


def _resolve_mediapipe_path(path):
    base = mediapipe_assets.cache_dir().resolve()
    candidate = (base / path[len("/mediapipe/"):]).resolve()
    if candidate != base and base not in candidate.parents:
        return None
    if not candidate.is_file():
        return None
    return candidate
```

Replace:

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
            f = _resolve_mediapipe_path(path)
            if f is None:
                self._send(404, b"not found", "text/plain")
                return
            self._send(200, f.read_bytes(), _MEDIAPIPE_CTYPE.get(f.suffix, "application/octet-stream"))
        elif path == "/model":
```

Replace:

```python
def main(args):
    engine = Engine(weights=getattr(args, "weights", None))
    print("cactus mirage camera: downloading and initializing the model...", flush=True)
    engine.load()
    _Handler.engine = engine
```

with:

```python
def main(args):
    engine = Engine(weights=getattr(args, "weights", None))
    print("cactus mirage camera: downloading and initializing the model and pose assets...", flush=True)
    engine.load()
    mediapipe_assets.ensure_assets()
    _Handler.engine = engine
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pytest tests/test_camera_server.py -v`
Expected: all tests PASS (the pre-existing ones plus the 5 new `mediapipe`-related ones).

- [ ] **Step 5: Commit**

```bash
git add cactus/playground/camera_server.py tests/test_camera_server.py
git commit -m "Serve self-hosted MediaPipe assets from a new /mediapipe/ route"
```

---

### Task 3: `pose_events.js` — pure angle/gesture/movement logic

**Files:**
- Create: `cactus/playground/pose_events.js`
- Create: `cactus/playground/pose_events.test.js`

**Interfaces:**
- Produces (consumed by Task 4): `trackPoseEvents(landmarks, state) -> {state, events}`, `torsoAngleDegrees(landmarks)`, `handRaised(landmarks)`.
- Deliberately does **not** reuse any name already global in `detect.js` (loaded on the same page) - verified by Step 4's full-suite run alongside `detect.test.js`.

- [ ] **Step 1: Write the failing tests**

Create `cactus/playground/pose_events.test.js`:

```js
// Plain Node script (no test framework) verifying pose_events.js's pure
// logic. Run: node cactus/playground/pose_events.test.js
var assert = require("assert");
var poseEvents = require("./pose_events.js");
var trackPoseEvents = poseEvents.trackPoseEvents;
var torsoAngleDegrees = poseEvents.torsoAngleDegrees;
var handRaised = poseEvents.handRaised;

// Landmark indices, matching MediaPipe Pose's fixed layout.
var L_SHOULDER = 11, R_SHOULDER = 12, L_HIP = 23, R_HIP = 24, L_WRIST = 15, R_WRIST = 16;

function lm(x, y) { return { x: x, y: y, z: 0, visibility: 1, presence: 1 }; }

// Builds a full 33-point landmark array with only the points this logic
// reads set meaningfully; everything else is a harmless placeholder.
function pose(overrides) {
  var points = [];
  for (var i = 0; i < 33; i++) points.push(lm(0.5, 0.5));
  Object.keys(overrides).forEach(function (index) { points[index] = overrides[index]; });
  return points;
}

function uprightPose(hipY, shoulderY) {
  var o = {};
  o[L_HIP] = lm(0.5, hipY); o[R_HIP] = lm(0.5, hipY);
  o[L_SHOULDER] = lm(0.5, shoulderY); o[R_SHOULDER] = lm(0.5, shoulderY);
  o[L_WRIST] = lm(0.4, hipY); o[R_WRIST] = lm(0.6, hipY);
  return pose(o);
}

function fallenPose(hipY, shoulderY, hipX, shoulderX) {
  var o = {};
  o[L_HIP] = lm(hipX, hipY); o[R_HIP] = lm(hipX, hipY);
  o[L_SHOULDER] = lm(shoulderX, shoulderY); o[R_SHOULDER] = lm(shoulderX, shoulderY);
  o[L_WRIST] = lm(hipX, hipY); o[R_WRIST] = lm(hipX, hipY);
  return pose(o);
}

function testTorsoAngleDegrees() {
  var upright = uprightPose(0.7, 0.3); // hip below shoulder, same x -> perfectly vertical
  assert.ok(torsoAngleDegrees(upright) < 1, "perfectly vertical torso is ~0 degrees");

  var flat = fallenPose(0.5, 0.5, 0.3, 0.7); // hip and shoulder at same y, different x -> perfectly horizontal
  assert.ok(torsoAngleDegrees(flat) > 89, "perfectly horizontal torso is ~90 degrees");

  console.log("testTorsoAngleDegrees passed");
}

function testHandRaised() {
  var neither = uprightPose(0.7, 0.3); // wrists at hip height, well below shoulder
  assert.strictEqual(handRaised(neither), false);

  var oneRaised = uprightPose(0.7, 0.3);
  oneRaised[L_WRIST] = lm(0.4, 0.1); // above the shoulder (smaller y)
  assert.strictEqual(handRaised(oneRaised), true, "either wrist above its shoulder counts");

  console.log("testHandRaised passed");
}

function testMovementFiresOnceAndRearms() {
  var state = {};
  var still = uprightPose(0.7, 0.3);

  var r1 = trackPoseEvents(still, state);
  assert.deepStrictEqual(r1.events, [], "no movement on first sighting");
  state = r1.state;

  var r2 = trackPoseEvents(still, state);
  assert.deepStrictEqual(r2.events, [], "no movement while staying still");
  state = r2.state;

  var moved = uprightPose(0.7, 0.3);
  moved[L_HIP] = lm(0.9, 0.7); moved[R_HIP] = lm(0.9, 0.7);
  var r3 = trackPoseEvents(moved, state);
  assert.deepStrictEqual(r3.events, [{ type: "movement", message: "Movement detected (pose)" }]);
  state = r3.state;

  var r4 = trackPoseEvents(moved, state);
  assert.deepStrictEqual(r4.events, [], "must not re-fire while continuously still at the new position");
  state = r4.state;

  var movedAgain = uprightPose(0.7, 0.3);
  movedAgain[L_HIP] = lm(0.1, 0.1); movedAgain[R_HIP] = lm(0.1, 0.1);
  var r5 = trackPoseEvents(movedAgain, state);
  assert.deepStrictEqual(r5.events, [{ type: "movement", message: "Movement detected (pose)" }], "re-arms after stillness");

  console.log("testMovementFiresOnceAndRearms passed");
}

function testFallingRequiresConsecutiveFrames() {
  var state = {};
  var upright = uprightPose(0.7, 0.3);
  var fallen = fallenPose(0.5, 0.5, 0.3, 0.7);

  state = trackPoseEvents(upright, state).state;

  var r2 = trackPoseEvents(fallen, state);
  assert.deepStrictEqual(r2.events, [], "one above-threshold frame alone must not fire");
  state = r2.state;

  var r3 = trackPoseEvents(fallen, state);
  assert.deepStrictEqual(r3.events, [], "still only two consecutive frames");
  state = r3.state;

  var r4 = trackPoseEvents(fallen, state);
  assert.deepStrictEqual(r4.events, [{ type: "falling", message: "Falling down detected (pose)" }],
    "fires once three consecutive frames confirm it");
  state = r4.state;

  var r5 = trackPoseEvents(fallen, state);
  assert.deepStrictEqual(r5.events, [], "stays quiet while still down");
  state = r5.state;

  var r6 = trackPoseEvents(upright, state);
  assert.deepStrictEqual(r6.events, [], "recovering to upright re-arms silently");

  console.log("testFallingRequiresConsecutiveFrames passed");
}

function testHandRaiseFiresOnceAndRearms() {
  var state = {};
  var down = uprightPose(0.7, 0.3);

  state = trackPoseEvents(down, state).state;

  var raised = uprightPose(0.7, 0.3);
  raised[L_WRIST] = lm(0.4, 0.1);
  var r2 = trackPoseEvents(raised, state);
  assert.deepStrictEqual(r2.events, [{ type: "gesture", message: "Hand raised (pose)" }]);
  state = r2.state;

  var r3 = trackPoseEvents(raised, state);
  assert.deepStrictEqual(r3.events, [], "must not re-fire while continuously raised");
  state = r3.state;

  var r4 = trackPoseEvents(down, state);
  assert.deepStrictEqual(r4.events, [], "lowering the hand fires nothing");
  state = r4.state;

  var r5 = trackPoseEvents(raised, state);
  assert.deepStrictEqual(r5.events, [{ type: "gesture", message: "Hand raised (pose)" }], "re-arms after lowering");

  console.log("testHandRaiseFiresOnceAndRearms passed");
}

function testLosingThePoseDropsContinuity() {
  var state = {};
  var upright = uprightPose(0.7, 0.3);
  state = trackPoseEvents(upright, state).state;

  var r2 = trackPoseEvents(null, state);
  assert.deepStrictEqual(r2, { state: {}, events: [] }, "no pose this frame resets state cleanly");

  console.log("testLosingThePoseDropsContinuity passed");
}

testTorsoAngleDegrees();
testHandRaised();
testMovementFiresOnceAndRearms();
testFallingRequiresConsecutiveFrames();
testHandRaiseFiresOnceAndRearms();
testLosingThePoseDropsContinuity();
console.log("All pose_events.test.js checks passed");
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node cactus/playground/pose_events.test.js`
Expected: `Error: Cannot find module './pose_events.js'`.

- [ ] **Step 3: Create `cactus/playground/pose_events.js`**

```js
// Shared between camera.html and admin.html - the pure half of
// pose-based detection (sub-project E). pose.js (the MediaPipe wiring)
// is the only caller; this file has no DOM and no MediaPipe API calls,
// so it's unit-testable the same way detect.js is.
//
// Deliberately does not reuse any name detect.js declares globally -
// both files load as plain <script> tags sharing one `window`, so a
// repeated top-level `var`/`function` name would silently clobber
// whichever loaded first.

var _L_SHOULDER = 11, _R_SHOULDER = 12, _L_HIP = 23, _R_HIP = 24, _L_WRIST = 15, _R_WRIST = 16;

// Calibration knobs, tuned by eye - same caveat as detect.js's.
var POSE_MOVEMENT_THRESHOLD = 0.04;       // hip-midpoint delta (normalized image space) that counts as "moving"
var TORSO_FALL_ANGLE_DEGREES = 60;        // degrees from vertical above this = fallen
var TORSO_UPRIGHT_ANGLE_DEGREES = 40;     // degrees from vertical below this = upright (hysteresis band between the two)
var POSE_FALL_STREAK_FRAMES = 3;          // consecutive fallen-angle frames required, same anti-jitter fix as detect.js's bbox falling

function _midpoint(a, b) { return [(a.x + b.x) / 2, (a.y + b.y) / 2]; }

function _distance(a, b) {
  var dx = a[0] - b[0], dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy);
}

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

// landmarks: this frame's 33-point array from PoseLandmarkerResult.landmarks[0],
//   or null if no pose was detected this frame.
// state: the previous call's returned `state`, or {} to start.
// Returns {state, events}: events is [{type, message}], zero or more.
function trackPoseEvents(landmarks, state) {
  state = state || {};
  if (!landmarks) {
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

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node cactus/playground/pose_events.test.js`
Expected: all 6 tests PASS, ending with "All pose_events.test.js checks passed".

Then run the existing suite alongside it to confirm no global-name collision:

Run: `node cactus/playground/detect.test.js`
Expected: unaffected, still "All detect.test.js checks passed" (this only matters once both files are loaded on the same page in Task 4, but running them independently now is the first check).

- [ ] **Step 5: Syntax check**

Run: `node --check cactus/playground/pose_events.js`
Expected: no output (success).

- [ ] **Step 6: Commit**

```bash
git add cactus/playground/pose_events.js cactus/playground/pose_events.test.js
git commit -m "Add pure pose-based fall/movement/gesture detection logic"
```

---

### Task 4: `pose.js` wiring, HTML/CSS, and camera/admin event dispatch

**Files:**
- Create: `cactus/playground/pose.js`
- Modify: `cactus/playground/camera.js`
- Modify: `cactus/playground/admin.js`
- Modify: `cactus/playground/camera.html`
- Modify: `cactus/playground/admin.html`
- Modify: `cactus/playground/camera.css`
- Modify: `cactus/playground/camera_server.py`

**Interfaces:**
- Consumes: `trackPoseEvents` from Task 3 (as a global, via `<script src="/pose_events.js">`); `renderAlert`/`sendAlert`/`video` globals already defined by `camera.js`/`admin.js`; `/mediapipe/` route from Task 2.
- Produces: nothing consumed elsewhere - completes this feature.

No new JS test for `pose.js` itself - it's DOM- and WASM-runtime-bound, same category as `camera.js`'s own frame loop, which also has none; verified by `node --check` plus the manual checklist in Step 7.

- [ ] **Step 1: Serve `pose_events.js` and `pose.js` as static files**

Replace, in `cactus/playground/camera_server.py`:

```python
_STATIC = {"/": "camera.html", "/camera.html": "camera.html",
           "/camera.js": "camera.js", "/camera.css": "camera.css", "/style.css": "style.css",
           "/detect.js": "detect.js",
           "/admin": "admin.html", "/admin.html": "admin.html",
           "/admin.js": "admin.js", "/admin.css": "admin.css"}
```

with:

```python
_STATIC = {"/": "camera.html", "/camera.html": "camera.html",
           "/camera.js": "camera.js", "/camera.css": "camera.css", "/style.css": "style.css",
           "/detect.js": "detect.js",
           "/pose_events.js": "pose_events.js", "/pose.js": "pose.js",
           "/admin": "admin.html", "/admin.html": "admin.html",
           "/admin.js": "admin.js", "/admin.css": "admin.css"}
```

- [ ] **Step 2: Create `cactus/playground/pose.js`**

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
  if (evt.type === "movement" || evt.type === "falling" || evt.type === "gesture") {
    sendAlert(evt);
  } else {
    renderAlert(evt);
  }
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

- [ ] **Step 3: Dispatch the custom events from `camera.js`**

Replace:

```js
    renderZones();
    loop();
  } catch (err) {
    hint.textContent = "Could not open the camera: " + err.message;
  }
});
```

with:

```js
    renderZones();
    loop();
    window.dispatchEvent(new Event("cactus:camera-started"));
  } catch (err) {
    hint.textContent = "Could not open the camera: " + err.message;
  }
});
```

Replace:

```js
  prevIds = new Set();
  eventState = { humans: [] };
  gateState = { tracks: [] };
  activePulses = {};
});
```

with:

```js
  prevIds = new Set();
  eventState = { humans: [] };
  gateState = { tracks: [] };
  activePulses = {};
  window.dispatchEvent(new Event("cactus:camera-stopped"));
});
```

- [ ] **Step 4: Dispatch the same custom events from `admin.js`**

Replace:

```js
    renderZones();
    loop();
  } catch (err) {
    hint.textContent = "Could not open the camera: " + err.message;
  }
});
```

with:

```js
    renderZones();
    loop();
    window.dispatchEvent(new Event("cactus:camera-started"));
  } catch (err) {
    hint.textContent = "Could not open the camera: " + err.message;
  }
});
```

Replace:

```js
  overlay.innerHTML = "";
  eventState = { humans: [] };
  gateState = { tracks: [] };
  activePulses = {};
});
```

with:

```js
  overlay.innerHTML = "";
  eventState = { humans: [] };
  gateState = { tracks: [] };
  activePulses = {};
  window.dispatchEvent(new Event("cactus:camera-stopped"));
});
```

- [ ] **Step 5: Add the script tags to both HTML files**

Replace, in `cactus/playground/camera.html`:

```html
  <script src="/detect.js"></script>
  <script src="/camera.js"></script>
</body>
```

with:

```html
  <script src="/detect.js"></script>
  <script src="/camera.js"></script>
  <script src="/pose_events.js"></script>
  <script type="module" src="/pose.js"></script>
</body>
```

Replace, in `cactus/playground/admin.html`:

```html
  <script src="/detect.js"></script>
  <script src="/admin.js"></script>
</body>
```

with:

```html
  <script src="/detect.js"></script>
  <script src="/admin.js"></script>
  <script src="/pose_events.js"></script>
  <script type="module" src="/pose.js"></script>
</body>
```

- [ ] **Step 6: Add the `gesture` alert color**

Append to `cactus/playground/camera.css`:

```css

.side-item.alert-gesture { border-left-color: #d29922; }
```

- [ ] **Step 7: Verify syntax and run the full regression suite**

Run: `node --check cactus/playground/camera.js`
Run: `node --check cactus/playground/admin.js`
Run: `node --check cactus/playground/pose.js` (this will fail - `node --check` doesn't understand `import` outside a module context; instead run `node --input-type=module --check < cactus/playground/pose.js`)
Expected: no output (success) for all three.

Run: `node cactus/playground/detect.test.js`
Run: `node cactus/playground/pose_events.test.js`
Expected: both still print their full "All ... checks passed" - confirms the new script tags didn't introduce any collision Task 3 didn't already catch standalone.

Run: `pytest tests/test_camera_server.py tests/test_mediapipe_assets.py tests/test_mailer.py -q`
Expected: all PASS.

- [ ] **Step 8: Manual verification**

1. Run `cactus mirage camera --port 7862` (first run downloads the ~32MB of MediaPipe assets - watch for "downloading and initializing the model and pose assets..." then "ready").
2. Open `http://127.0.0.1:7862`, open the browser console, start the camera.
3. Confirm no console errors from `pose.js` (a successful `PoseLandmarker.createFromOptions` and the `requestAnimationFrame` loop running).
4. Stand up straight in frame, then bend over or lie down - confirm a "... - Falling down detected (pose)" row appears in Alerts after holding the position briefly (the 3-frame confirmation), not instantly on the first bent frame.
5. Walk across frame - confirm "... - Movement detected (pose)" appears.
6. Raise one hand above shoulder height - confirm "... - Hand raised (pose)" appears immediately (not bottlenecked by the slow Mirage loop - this is the point of the whole feature).
7. Repeat steps 2-6 on `http://127.0.0.1:7862/admin`.
8. Confirm the existing bbox-based alerts (plain "Movement detected", "Falling down detected", without "(pose)") still appear independently from Mirage's own detections - the two systems should both be visibly active, not one replacing the other.

- [ ] **Step 9: Commit**

```bash
git add cactus/playground/pose.js cactus/playground/camera.js cactus/playground/admin.js cactus/playground/camera.html cactus/playground/admin.html cactus/playground/camera.css cactus/playground/camera_server.py
git commit -m "Wire MediaPipe Pose fall/movement/gesture detection into camera.html and admin.html"
```
