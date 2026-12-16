# Admin Tagging Section Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an `/admin` page to the Mirage camera playground where an admin maps detected object names to roles (human, bed, knife, ...) and draws a fixed "bed zone" rectangle, and make the existing camera page read that same configuration instead of its hardcoded human-detection regex.

**Architecture:** Extend `cactus/playground/camera_server.py` (same process, same port) with a `GET/POST /config` endpoint backed by a JSON file (`cactus/playground/admin_config.json`), atomic-written and falling back to a seeded default on missing/corrupt data. Extract the bbox/video-rect/DOM helpers currently duplicated in `camera.js` into a shared `detect.js` used by both `camera.js` and the new `admin.js`.

**Tech Stack:** Python stdlib `http.server` (existing pattern — no new dependency), vanilla ES5 `var`-based JS (existing pattern — no build step, no framework), plain CSS custom properties (existing `style.css` design tokens).

Spec: `docs/superpowers/specs/2026-12-15-admin-tagging-design.md`

## Global Constraints

- Config shape: `{"roles": {<role>: [<keyword>, ...], ...}, "zones": [{"role": <role>, "points": [x1, y1, x2, y2]}, ...]}`. `points` are normalized 0–1.
- Zones are axis-aligned rectangles only — no polygons.
- `roles` is an open dict — not fixed to `human`/`bed`/`knife`.
- Config persists to `cactus/playground/admin_config.json`, written atomically (temp file + rename).
- Missing or corrupt config file on disk → fall back to the seeded default in memory; the server must not crash.
- A `POST /config` with an invalid body is rejected (JSON error body, non-2xx status) and must not change the on-disk file or the in-memory config.
- No JS test harness exists in this repo — JS changes get a `node --check` syntax pass plus a manual browser verification checklist, not automated tests. Python changes get real `pytest` tests.

---

### Task 1: Config persistence helpers

**Files:**
- Modify: `cactus/playground/camera_server.py` (add helpers near the top, after the existing `_STATIC`/`_CTYPE` block)
- Test: `tests/test_camera_server.py` (new file)

**Interfaces:**
- Produces: `_DEFAULT_CONFIG` (dict constant), `_validate_config(data) -> dict` (raises `ValueError` on malformed input, otherwise returns `{"roles": ..., "zones": ...}`), `_load_config(path) -> dict` (never raises — returns a fresh copy of `_DEFAULT_CONFIG` on any `OSError`/`ValueError`), `_save_config(path, config) -> dict` (validates, writes atomically, returns the validated config; raises `ValueError` and writes nothing if invalid).

- [ ] **Step 1: Write the failing tests**

Create `tests/test_camera_server.py`:

```python
import pytest

from cactus.playground import camera_server as cs


def test_validate_config_accepts_well_formed_data():
    config = {"roles": {"human": ["person"]}, "zones": [{"role": "human", "points": [0.1, 0.2, 0.3, 0.4]}]}
    assert cs._validate_config(config) == config


@pytest.mark.parametrize("bad", [
    {"roles": {}, "zones": []},
    {"roles": {"human": "person"}, "zones": []},
    {"roles": {"human": ["person"]}, "zones": [{"role": "bed", "points": [0, 0, 1, 1]}]},
    {"roles": {"human": ["person"]}, "zones": [{"role": "human", "points": [0, 0, 1]}]},
    {"roles": {"human": ["person"]}, "zones": [{"role": "human", "points": [0, 0, 1, 1.5]}]},
    {"roles": {"human": ["person"]}},
])
def test_validate_config_rejects_malformed_data(bad):
    with pytest.raises(ValueError):
        cs._validate_config(bad)


def test_load_config_returns_default_when_file_is_missing(tmp_path):
    assert cs._load_config(tmp_path / "missing.json") == cs._DEFAULT_CONFIG


def test_load_config_returns_default_when_file_is_corrupt(tmp_path):
    path = tmp_path / "admin_config.json"
    path.write_text("not json", encoding="utf-8")
    assert cs._load_config(path) == cs._DEFAULT_CONFIG


def test_save_and_load_config_round_trips(tmp_path):
    path = tmp_path / "admin_config.json"
    config = {"roles": {"human": ["person"]}, "zones": []}
    cs._save_config(path, config)
    assert cs._load_config(path) == config


def test_save_config_rejects_invalid_config_without_writing(tmp_path):
    path = tmp_path / "admin_config.json"
    with pytest.raises(ValueError):
        cs._save_config(path, {"roles": {}, "zones": []})
    assert not path.exists()
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pytest tests/test_camera_server.py -v`
Expected: `ImportError`/`AttributeError` — `_validate_config` etc. don't exist yet.

- [ ] **Step 3: Implement the helpers**

In `cactus/playground/camera_server.py`, replace:

```python
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

_DIR = Path(__file__).parent
_STATIC = {"/": "camera.html", "/camera.html": "camera.html",
           "/camera.js": "camera.js", "/camera.css": "camera.css", "/style.css": "style.css"}
_CTYPE = {".html": "text/html; charset=utf-8",
          ".js": "application/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8"}
```

with:

```python
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

_DIR = Path(__file__).parent
_CONFIG_PATH = _DIR / "admin_config.json"
_STATIC = {"/": "camera.html", "/camera.html": "camera.html",
           "/camera.js": "camera.js", "/camera.css": "camera.css", "/style.css": "style.css"}
_CTYPE = {".html": "text/html; charset=utf-8",
          ".js": "application/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8"}

_DEFAULT_CONFIG = {
    "roles": {
        "human": ["person", "human", "man", "woman", "boy", "girl", "child", "face", "people"],
        "bed": ["bed"],
        "knife": ["knife"],
    },
    "zones": [],
}


def _validate_config(data):
    if not isinstance(data, dict) or set(data) != {"roles", "zones"}:
        raise ValueError("config must have exactly 'roles' and 'zones' keys")
    roles = data["roles"]
    if not isinstance(roles, dict) or not roles:
        raise ValueError("roles must be a nonempty dict")
    for role, keywords in roles.items():
        if not isinstance(role, str) or not role:
            raise ValueError("each role name must be a nonempty string")
        if not isinstance(keywords, list) or not all(isinstance(k, str) for k in keywords):
            raise ValueError(f"keywords for role {role!r} must be a list of strings")
    zones = data["zones"]
    if not isinstance(zones, list):
        raise ValueError("zones must be a list")
    for zone in zones:
        if not isinstance(zone, dict) or set(zone) != {"role", "points"}:
            raise ValueError("each zone must have exactly 'role' and 'points' keys")
        if zone["role"] not in roles:
            raise ValueError(f"zone role {zone['role']!r} is not a configured role")
        points = zone["points"]
        if (not isinstance(points, list) or len(points) != 4
                or not all(isinstance(p, (int, float)) and 0 <= p <= 1 for p in points)):
            raise ValueError("zone points must be 4 numbers between 0 and 1")
    return {"roles": roles, "zones": zones}


def _load_config(path):
    try:
        with open(path, encoding="utf-8") as source:
            return _validate_config(json.load(source))
    except (OSError, ValueError):
        return json.loads(json.dumps(_DEFAULT_CONFIG))


def _save_config(path, config):
    validated = _validate_config(config)
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(validated, indent=2), encoding="utf-8")
    tmp.replace(path)
    return validated
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_camera_server.py -v`
Expected: all 9 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add cactus/playground/camera_server.py tests/test_camera_server.py
git commit -m "Add config persistence helpers for admin tagging"
```

---

### Task 2: Wire config into Engine and HTTP routes

**Files:**
- Modify: `cactus/playground/camera_server.py`
- Modify: `tests/test_camera_server.py`

**Interfaces:**
- Consumes: `_DEFAULT_CONFIG`, `_load_config`, `_save_config` from Task 1.
- Produces: `Engine(weights=None, config_path=_CONFIG_PATH)` with `.config` (dict, loaded at construction) and `.save_config(data) -> dict`. `GET /config` and `POST /config` routes on `_Handler`. Static map serves `admin.html`, `admin.js`, `admin.css`, `detect.js` (files created in later tasks — serving a 404 for them until then is fine and not tested here).

- [ ] **Step 1: Write the failing tests**

Append to `tests/test_camera_server.py`:

```python
import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer


@pytest.fixture
def server(tmp_path):
    engine = cs.Engine(config_path=tmp_path / "admin_config.json")
    handler = type("Handler", (cs._Handler,), {"engine": engine})
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_port}"
    finally:
        httpd.shutdown()
        thread.join()


def _get(url):
    with urllib.request.urlopen(url) as response:
        return response.status, json.loads(response.read())


def _post(url, body):
    request = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST")
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read())


def test_get_config_returns_default_when_no_file_saved(server):
    assert _get(f"{server}/config") == (200, cs._DEFAULT_CONFIG)


def test_post_config_persists_and_get_reflects_it(server):
    config = {"roles": {"human": ["person"], "bed": ["bed"]}, "zones": []}
    assert _post(f"{server}/config", config) == (200, config)
    assert _get(f"{server}/config") == (200, config)


def test_post_config_rejects_invalid_body_and_keeps_previous(server):
    good = {"roles": {"human": ["person"]}, "zones": []}
    _post(f"{server}/config", good)
    status, body = _post(f"{server}/config", {"roles": {}, "zones": []})
    assert status == 400 and "error" in body
    assert _get(f"{server}/config") == (200, good)


def test_engine_falls_back_to_default_when_config_file_is_corrupt(tmp_path):
    path = tmp_path / "admin_config.json"
    path.write_text("not json", encoding="utf-8")
    assert cs.Engine(config_path=path).config == cs._DEFAULT_CONFIG
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pytest tests/test_camera_server.py -v`
Expected: `TypeError: Engine.__init__() got an unexpected keyword argument 'config_path'`.

- [ ] **Step 3: Implement Engine config + routes**

In `cactus/playground/camera_server.py`, replace:

```python
class Engine:
    def __init__(self, weights=None):
        self.weights = weights
        self.name = "mirage (base)"
        self.model = None

    def load(self):
        from .. import Mirage
        self.model = Mirage(weights=self.weights)
        if self.weights:
            import os
            self.name = os.path.basename(self.weights)

    def describe(self, jpeg_bytes):
        return self.model.describe(jpeg_bytes, fields=["bbox"])
```

with:

```python
class Engine:
    def __init__(self, weights=None, config_path=_CONFIG_PATH):
        self.weights = weights
        self.name = "mirage (base)"
        self.model = None
        self.config_path = Path(config_path)
        self.config = _load_config(self.config_path)

    def load(self):
        from .. import Mirage
        self.model = Mirage(weights=self.weights)
        if self.weights:
            import os
            self.name = os.path.basename(self.weights)

    def describe(self, jpeg_bytes):
        return self.model.describe(jpeg_bytes, fields=["bbox"])

    def save_config(self, config):
        self.config = _save_config(self.config_path, config)
        return self.config
```

Replace the `_STATIC` dict (defined earlier in the same edit block) with:

```python
_STATIC = {"/": "camera.html", "/camera.html": "camera.html",
           "/camera.js": "camera.js", "/camera.css": "camera.css", "/style.css": "style.css",
           "/detect.js": "detect.js",
           "/admin": "admin.html", "/admin.html": "admin.html",
           "/admin.js": "admin.js", "/admin.css": "admin.css"}
```

Replace:

```python
    def do_GET(self):
        path = self.path.split("?")[0]
        if path in _STATIC:
            f = _DIR / _STATIC[path]
            self._send(200, f.read_bytes(), _CTYPE[f.suffix])
        elif path == "/model":
            self._send(200, json.dumps({"name": self.engine.name}))
        else:
            self._send(404, b"not found", "text/plain")

    def do_POST(self):
        if self.path != "/describe":
            self._send(404, b"not found", "text/plain")
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            frame = self.rfile.read(length)
            self._send(200, json.dumps(self.engine.describe(frame)))
        except Exception as exc:
            self._send(200, json.dumps({"error": str(exc)}))
```

with:

```python
    def do_GET(self):
        path = self.path.split("?")[0]
        if path in _STATIC:
            f = _DIR / _STATIC[path]
            self._send(200, f.read_bytes(), _CTYPE[f.suffix])
        elif path == "/model":
            self._send(200, json.dumps({"name": self.engine.name}))
        elif path == "/config":
            self._send(200, json.dumps(self.engine.config))
        else:
            self._send(404, b"not found", "text/plain")

    def do_POST(self):
        if self.path == "/config":
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length))
                self._send(200, json.dumps(self.engine.save_config(data)))
            except Exception as exc:
                self._send(400, json.dumps({"error": str(exc)}))
            return
        if self.path != "/describe":
            self._send(404, b"not found", "text/plain")
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            frame = self.rfile.read(length)
            self._send(200, json.dumps(self.engine.describe(frame)))
        except Exception as exc:
            self._send(200, json.dumps({"error": str(exc)}))
```

Note: `admin.html`, `admin.js`, `admin.css`, `detect.js` don't exist on disk yet — `GET /admin` etc. will raise `FileNotFoundError` (uncaught, 500) until Tasks 3–5 create them. That's fine; nothing in this task's tests touches those routes.

- [ ] **Step 4: Run tests to verify they pass**

Run: `pytest tests/test_camera_server.py -v`
Expected: all tests PASS (13 total).

- [ ] **Step 5: Commit**

```bash
git add cactus/playground/camera_server.py tests/test_camera_server.py
git commit -m "Add /config routes and wire config into Engine"
```

---

### Task 3: Shared detect.js + camera.js reads config instead of hardcoded regex

**Files:**
- Create: `cactus/playground/detect.js`
- Modify: `cactus/playground/camera.js`
- Modify: `cactus/playground/camera.html`
- Modify: `cactus/playground/camera.css`
- Modify: `cactus/playground/style.css`

**Interfaces:**
- Produces (in `detect.js`, consumed by `camera.js` now and `admin.js` in Task 4): `toFraction(bbox, frameWidth, frameHeight)`, `videoRect(video)`, `el(tag, className, text)`, `roleFor(name, config) -> roleString|null`.

- [ ] **Step 1: Create `cactus/playground/detect.js`**

```javascript
// Shared between camera.html and admin.html.

// bbox arrives either as fractions of the frame (0..1) or raw pixel
// coordinates - the native model doesn't document which, so detect by
// magnitude. Adjust here if real footage proves this guess wrong.
function toFraction(bbox, frameWidth, frameHeight) {
  var maxVal = Math.max(bbox[0], bbox[1], bbox[2], bbox[3]);
  if (maxVal <= 1.5 || !frameWidth || !frameHeight) return bbox;
  return [bbox[0] / frameWidth, bbox[1] / frameHeight, bbox[2] / frameWidth, bbox[3] / frameHeight];
}

// video uses object-fit:contain, so the rendered image is letterboxed
// inside the element - map an overlay to the actual visible image rect.
function videoRect(video) {
  var cw = video.clientWidth, ch = video.clientHeight;
  var vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return { left: 0, top: 0, width: cw, height: ch };
  var scale = Math.min(cw / vw, ch / vh);
  var w = vw * scale, h = vh * scale;
  return { left: (cw - w) / 2, top: (ch - h) / 2, width: w, height: h };
}

function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Returns the first role in config.roles whose keyword list matches name
// (case-insensitive substring), or null if nothing matches.
function roleFor(name, config) {
  if (!name || !config || !config.roles) return null;
  var lower = name.toLowerCase();
  var roles = config.roles;
  for (var role in roles) {
    if (!roles.hasOwnProperty(role)) continue;
    var keywords = roles[role];
    for (var i = 0; i < keywords.length; i++) {
      if (lower.indexOf(keywords[i].toLowerCase()) !== -1) return role;
    }
  }
  return null;
}
```

- [ ] **Step 2: Verify syntax**

Run: `node --check cactus/playground/detect.js`
Expected: no output (success).

- [ ] **Step 3: Rewrite `cactus/playground/camera.js`**

Replace the entire file with:

```javascript
var video = document.getElementById("video");
var canvas = document.getElementById("canvas");
var startBtn = document.getElementById("startBtn");
var stopBtn = document.getElementById("stopBtn");
var hint = document.getElementById("hint");
var overlay = document.getElementById("overlay");
var zoneOverlay = document.getElementById("zoneOverlay");
var leftList = document.getElementById("leftList");
var rightList = document.getElementById("rightList");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var prevIds = new Set();
var config = { roles: {}, zones: [] };

fetch("/model").then(function (r) { return r.json(); })
  .then(function (data) { document.getElementById("modelName").textContent = data.name; })
  .catch(function () {});

fetch("/config").then(function (r) { return r.json(); })
  .then(function (data) { config = data; renderZones(); })
  .catch(function () {});

window.addEventListener("resize", renderZones);

function renderZones() {
  var rect = videoRect(video);
  zoneOverlay.style.left = rect.left + "px";
  zoneOverlay.style.top = rect.top + "px";
  zoneOverlay.style.width = rect.width + "px";
  zoneOverlay.style.height = rect.height + "px";
  zoneOverlay.innerHTML = "";
  (config.zones || []).forEach(function (zone) {
    var div = el("div", "zone-box zone-" + zone.role);
    div.style.left = (zone.points[0] * 100) + "%";
    div.style.top = (zone.points[1] * 100) + "%";
    div.style.width = ((zone.points[2] - zone.points[0]) * 100) + "%";
    div.style.height = ((zone.points[3] - zone.points[1]) * 100) + "%";
    div.appendChild(el("span", "zone-tag", zone.role));
    zoneOverlay.appendChild(div);
  });
}

// Best-effort name: use what the model gave it; otherwise fall back to a
// per-frame ordinal so every box still gets a stable-looking label.
function labelFor(o, role, ordinal) {
  if (o.name) return role === "human" ? "Human: " + o.name : o.name;
  return (role === "human" ? "Human " : "Object ") + ordinal;
}

function updateOverlay(objects) {
  var rect = videoRect(video);
  overlay.style.left = rect.left + "px";
  overlay.style.top = rect.top + "px";
  overlay.style.width = rect.width + "px";
  overlay.style.height = rect.height + "px";
  overlay.innerHTML = "";
  leftList.innerHTML = "";
  rightList.innerHTML = "";

  var currentIds = new Set();
  var humanCount = 0, objectCount = 0;
  objects.forEach(function (o) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    var human = role === "human";
    var label = labelFor(o, role, human ? ++humanCount : ++objectCount);

    var identity = o.id != null ? o.id : label;
    currentIds.add(identity);
    var isNew = !prevIds.has(identity);
    var box = toFraction(o.bbox, frameWidth, frameHeight);
    var centerX = (box[0] + box[2]) / 2;

    var className = (human ? "human" : "object") + (isNew ? " new" : "");

    var div = el("div", "obj-box " + className);
    div.style.left = (box[0] * 100) + "%";
    div.style.top = (box[1] * 100) + "%";
    div.style.width = ((box[2] - box[0]) * 100) + "%";
    div.style.height = ((box[3] - box[1]) * 100) + "%";
    div.appendChild(el("span", "obj-tag", label));
    overlay.appendChild(div);

    var item = el("div", "side-item " + className, label);
    (centerX < 0.5 ? leftList : rightList).appendChild(item);
  });
  prevIds = currentIds;
}

function captureFrame() {
  var scale = Math.min(1, 640 / video.videoWidth);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  frameWidth = canvas.width;
  frameHeight = canvas.height;
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.7); });
}

function renderFrame(result, elapsedMs) {
  updateOverlay(result.objects || []);
  var lines = (result.text || []).map(function (t) { return typeof t === "string" ? t : t.string; });
  hint.textContent = Math.round(elapsedMs) + "ms" + (lines.length ? " - " + lines.join(" / ") : "");
}

async function loop() {
  while (running) {
    var started = performance.now();
    var blob = await captureFrame();
    try {
      var response = await fetch("/describe", { method: "POST", body: blob });
      var result = await response.json();
      if (result.error) {
        hint.textContent = result.error;
      } else {
        renderFrame(result, performance.now() - started);
      }
    } catch (err) {
      hint.textContent = String(err);
    }
  }
}

startBtn.addEventListener("click", async function () {
  try {
    var stream = await navigator.mediaDevices.getUserMedia({ video: true });
    video.srcObject = stream;
    await video.play();
    running = true;
    startBtn.disabled = true;
    stopBtn.disabled = false;
    hint.textContent = "Reading what the camera sees, frame by frame...";
    renderZones();
    loop();
  } catch (err) {
    hint.textContent = "Could not open the camera: " + err.message;
  }
});

stopBtn.addEventListener("click", function () {
  running = false;
  var stream = video.srcObject;
  if (stream) {
    stream.getTracks().forEach(function (track) { track.stop(); });
  }
  video.srcObject = null;
  startBtn.disabled = false;
  stopBtn.disabled = true;
  hint.textContent = "Grabs a frame, describes it, then grabs the next - as fast as the model runs.";
  overlay.innerHTML = "";
  leftList.innerHTML = "";
  rightList.innerHTML = "";
  prevIds = new Set();
});
```

- [ ] **Step 4: Verify syntax**

Run: `node --check cactus/playground/camera.js`
Expected: no output (success).

- [ ] **Step 5: Modify `cactus/playground/camera.html`**

Replace:

```html
        <nav class="header-nav">
          <span class="nav-current">Mirage Camera</span>
        </nav>
```

with:

```html
        <nav class="header-nav">
          <span class="nav-current">Mirage Camera</span>
          <a class="nav-current" href="/admin">Admin</a>
        </nav>
```

Replace:

```html
        <video id="video" autoplay playsinline muted></video>
        <canvas id="canvas" hidden></canvas>
        <div class="camera-overlay" id="overlay"></div>
```

with:

```html
        <video id="video" autoplay playsinline muted></video>
        <canvas id="canvas" hidden></canvas>
        <div class="camera-overlay" id="zoneOverlay"></div>
        <div class="camera-overlay" id="overlay"></div>
```

Replace:

```html
  <script src="/camera.js"></script>
```

with:

```html
  <script src="/detect.js"></script>
  <script src="/camera.js"></script>
```

- [ ] **Step 6: Add zone styles to `cactus/playground/camera.css`**

Append:

```css
.zone-box {
  position: absolute;
  border: 2px dashed #a371f7;
  border-radius: 4px;
  background: rgba(163, 113, 247, 0.08);
}
.zone-tag {
  position: absolute;
  top: -20px;
  left: -2px;
  padding: 1px 6px;
  font-size: 11px;
  color: #0d1117;
  background: #a371f7;
  border-radius: 4px;
  white-space: nowrap;
}
```

- [ ] **Step 7: Make the header nav support a link in `cactus/playground/style.css`**

Replace:

```css
.header-nav {
  display: flex;
  align-items: center;
  margin-left: 12px;
  padding-left: 12px;
  border-left: 1px solid var(--border);
}

.nav-current { color: var(--muted-foreground); font-size: 14px; }
```

with:

```css
.header-nav {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: 12px;
  padding-left: 12px;
  border-left: 1px solid var(--border);
}

.nav-current { color: var(--muted-foreground); font-size: 14px; }
a.nav-current { text-decoration: none; transition: color 150ms; }
a.nav-current:hover { color: var(--foreground); }
```

- [ ] **Step 8: Manual verification**

1. Run `cactus mirage camera` from the repo root.
2. Open `http://127.0.0.1:7861`, click Start camera.
3. Confirm boxes and left/right name lists still render exactly as before (the seeded default config has the same keyword list the old hardcoded regex had, so behavior must be unchanged).
4. Confirm an "Admin" link appears in the header. Clicking it will currently show a server error (500) — expected until Task 4 creates `admin.html`.
5. Open browser devtools console — confirm no JS errors.

- [ ] **Step 9: Commit**

```bash
git add cactus/playground/detect.js cactus/playground/camera.js cactus/playground/camera.html cactus/playground/camera.css cactus/playground/style.css
git commit -m "Read role config from the server instead of a hardcoded human regex"
```

---

### Task 4: Admin page — role editor with live detections

**Files:**
- Create: `cactus/playground/admin.html`
- Create: `cactus/playground/admin.css`
- Create: `cactus/playground/admin.js`

**Interfaces:**
- Consumes: `toFraction`, `videoRect`, `el`, `roleFor` from `detect.js` (Task 3). `GET /config`, `POST /config`, `GET /model`, `POST /describe` from the server (Tasks 1–2).
- Produces (consumed by Task 5, same files): global `config` object in `admin.js`; `zoneOverlay`, `video` DOM elements already present in `admin.html` for Task 5 to attach zone-drawing behavior to.

- [ ] **Step 1: Create `cactus/playground/admin.html`**

```html
<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Admin | Cactus</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/style.css">
  <link rel="stylesheet" href="/camera.css">
  <link rel="stylesheet" href="/admin.css">
</head>
<body>
  <header>
    <div class="header-border">
      <div class="header-inner">
        <a class="header-logo" href="https://cactuscompute.com">
          <img src="https://cactuscompute.com/assets/cactus_white.png" alt="Cactus" width="32" height="32">
          <span>Cactus</span>
        </a>
        <nav class="header-nav">
          <span class="nav-current">Admin</span>
          <a class="nav-current" href="/">Camera</a>
        </nav>
        <div class="header-spacer"></div>
        <span class="model-name" id="modelName"></span>
      </div>
    </div>
  </header>
  <main class="camera-main">
    <section class="camera-video-section">
      <div class="camera-video-wrap">
        <video id="video" autoplay playsinline muted></video>
        <canvas id="canvas" hidden></canvas>
        <div class="camera-overlay" id="zoneOverlay"></div>
        <div class="camera-overlay" id="overlay"></div>
      </div>
      <div class="input-row">
        <button class="btn-primary" id="startBtn">Start camera</button>
        <button class="btn-ghost" id="stopBtn" disabled>Stop</button>
      </div>
      <p class="hint" id="hint">Start the camera to tag roles against live detections.</p>
    </section>
    <section class="side-pane admin-panel">
      <label class="panel-label">Roles</label>
      <div class="role-list" id="roleList"></div>
      <button class="btn-ghost" id="addRoleBtn">+ Add role</button>
      <button class="btn-primary" id="saveBtn">Save</button>
      <p class="hint" id="saveHint"></p>
    </section>
  </main>
  <script src="/detect.js"></script>
  <script src="/admin.js"></script>
</body>
</html>
```

- [ ] **Step 2: Create `cactus/playground/admin.css`**

```css
.admin-panel { width: 360px; display: flex; flex-direction: column; gap: 10px; }

.role-list { display: flex; flex-direction: column; gap: 6px; }
.role-row { display: flex; gap: 6px; align-items: center; }

.role-name-input, .role-keywords-input {
  height: 32px;
  padding: 0 8px;
  background: var(--input);
  color: var(--foreground);
  border: 1px solid var(--border);
  border-radius: calc(var(--radius) - 2px);
  font-family: inherit;
  font-size: 12px;
}
.role-name-input { width: 90px; flex-shrink: 0; }
.role-keywords-input { flex: 1; min-width: 0; }
.role-remove { height: 32px; padding: 0 10px; font-size: 12px; }
```

- [ ] **Step 3: Create `cactus/playground/admin.js`**

```javascript
var video = document.getElementById("video");
var canvas = document.getElementById("canvas");
var startBtn = document.getElementById("startBtn");
var stopBtn = document.getElementById("stopBtn");
var hint = document.getElementById("hint");
var overlay = document.getElementById("overlay");
var roleList = document.getElementById("roleList");
var addRoleBtn = document.getElementById("addRoleBtn");
var saveBtn = document.getElementById("saveBtn");
var saveHint = document.getElementById("saveHint");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var config = { roles: {}, zones: [] };

fetch("/model").then(function (r) { return r.json(); })
  .then(function (data) { document.getElementById("modelName").textContent = data.name; })
  .catch(function () {});

fetch("/config").then(function (r) { return r.json(); })
  .then(function (data) { config = data; renderRoles(); })
  .catch(function () {});

function renderRoles() {
  roleList.innerHTML = "";
  Object.keys(config.roles).forEach(function (role) {
    var row = el("div", "role-row");
    var nameInput = el("input", "role-name-input");
    nameInput.value = role;
    var keywordsInput = el("input", "role-keywords-input");
    keywordsInput.value = config.roles[role].join(", ");
    var removeBtn = el("button", "btn-ghost role-remove", "Remove");
    removeBtn.addEventListener("click", function () {
      delete config.roles[role];
      renderRoles();
    });
    nameInput.addEventListener("change", function () {
      var newName = nameInput.value.trim();
      if (!newName || newName === role) { nameInput.value = role; return; }
      config.roles[newName] = config.roles[role];
      delete config.roles[role];
      renderRoles();
    });
    keywordsInput.addEventListener("change", function () {
      config.roles[role] = keywordsInput.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    });
    row.appendChild(nameInput);
    row.appendChild(keywordsInput);
    row.appendChild(removeBtn);
    roleList.appendChild(row);
  });
}

addRoleBtn.addEventListener("click", function () {
  var name = "role" + (Object.keys(config.roles).length + 1);
  config.roles[name] = [];
  renderRoles();
});

saveBtn.addEventListener("click", async function () {
  try {
    var response = await fetch("/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    var body = await response.json();
    if (!response.ok) throw new Error(body.error || "save failed");
    config = body;
    renderRoles();
    saveHint.textContent = "Saved.";
  } catch (err) {
    saveHint.textContent = "Error: " + err.message;
  }
});

function captureFrame() {
  var scale = Math.min(1, 640 / video.videoWidth);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  frameWidth = canvas.width;
  frameHeight = canvas.height;
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.7); });
}

function updateOverlay(objects) {
  var rect = videoRect(video);
  overlay.style.left = rect.left + "px";
  overlay.style.top = rect.top + "px";
  overlay.style.width = rect.width + "px";
  overlay.style.height = rect.height + "px";
  overlay.innerHTML = "";

  var humanCount = 0, objectCount = 0;
  objects.forEach(function (o) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    var human = role === "human";
    var label = o.name || ((human ? "Human " : "Object ") + (human ? ++humanCount : ++objectCount));
    var box = toFraction(o.bbox, frameWidth, frameHeight);

    var div = el("div", "obj-box " + (human ? "human" : "object"));
    div.style.left = (box[0] * 100) + "%";
    div.style.top = (box[1] * 100) + "%";
    div.style.width = ((box[2] - box[0]) * 100) + "%";
    div.style.height = ((box[3] - box[1]) * 100) + "%";
    div.appendChild(el("span", "obj-tag", label));
    overlay.appendChild(div);
  });
}

async function loop() {
  while (running) {
    var blob = await captureFrame();
    try {
      var response = await fetch("/describe", { method: "POST", body: blob });
      var result = await response.json();
      if (!result.error) updateOverlay(result.objects || []);
    } catch (err) {
      hint.textContent = String(err);
    }
  }
}

startBtn.addEventListener("click", async function () {
  try {
    var stream = await navigator.mediaDevices.getUserMedia({ video: true });
    video.srcObject = stream;
    await video.play();
    running = true;
    startBtn.disabled = true;
    stopBtn.disabled = false;
    hint.textContent = "Tagging live detections...";
    loop();
  } catch (err) {
    hint.textContent = "Could not open the camera: " + err.message;
  }
});

stopBtn.addEventListener("click", function () {
  running = false;
  var stream = video.srcObject;
  if (stream) stream.getTracks().forEach(function (track) { track.stop(); });
  video.srcObject = null;
  startBtn.disabled = false;
  stopBtn.disabled = true;
  hint.textContent = "Start the camera to tag roles against live detections.";
  overlay.innerHTML = "";
});
```

- [ ] **Step 4: Verify syntax**

Run: `node --check cactus/playground/admin.js`
Expected: no output (success).

- [ ] **Step 5: Manual verification**

1. Restart `cactus mirage camera`.
2. Open `http://127.0.0.1:7861/admin` — confirm it loads (no more 500).
3. Confirm the role table shows the seeded `human`/`bed`/`knife` rows with their default keywords.
4. Click Start camera — confirm boxes render on detected objects, same as the camera page.
5. Edit the `human` row's keywords to remove `"person"`, click Save, confirm `saveHint` shows "Saved."
6. Reload the page — confirm the edited keywords persisted.
7. Open `http://127.0.0.1:7861/` (camera page) and reload — confirm its labeling now reflects the edited keyword list (proves both pages read the same config).
8. Click "Camera" link on the admin page — confirm it navigates back to `/`.

- [ ] **Step 6: Commit**

```bash
git add cactus/playground/admin.html cactus/playground/admin.css cactus/playground/admin.js
git commit -m "Add admin page with live role tagging"
```

---

### Task 5: Zone drawing tool and live "currently tagged" readout

**Files:**
- Modify: `cactus/playground/admin.html`
- Modify: `cactus/playground/admin.css`
- Modify: `cactus/playground/admin.js`

**Interfaces:**
- Consumes: `videoRect`, `el`, `toFraction`, `roleFor` from `detect.js`; `zone-box`/`zone-tag` CSS classes already defined in `camera.css` (Task 3), linked into `admin.html` since Task 4.
- Produces: nothing further consumed by later tasks — this completes sub-project A.

- [ ] **Step 1: Add zone-tool controls and the tagged/zones panels to `cactus/playground/admin.html`**

Replace:

```html
      <div class="input-row">
        <button class="btn-primary" id="startBtn">Start camera</button>
        <button class="btn-ghost" id="stopBtn" disabled>Stop</button>
      </div>
```

with:

```html
      <div class="input-row">
        <button class="btn-primary" id="startBtn">Start camera</button>
        <button class="btn-ghost" id="stopBtn" disabled>Stop</button>
      </div>
      <div class="input-row">
        <select class="role-name-input" id="zoneRoleSelect"></select>
        <button class="btn-ghost" id="drawZoneBtn">Draw zone</button>
      </div>
```

Replace:

```html
      <button class="btn-ghost" id="addRoleBtn">+ Add role</button>
      <button class="btn-primary" id="saveBtn">Save</button>
      <p class="hint" id="saveHint"></p>
```

with:

```html
      <button class="btn-ghost" id="addRoleBtn">+ Add role</button>
      <label class="panel-label">Zones</label>
      <div class="zone-list" id="zoneListUI"></div>
      <label class="panel-label">Currently tagged</label>
      <div class="side-list" id="taggedList"></div>
      <button class="btn-primary" id="saveBtn">Save</button>
      <p class="hint" id="saveHint"></p>
```

- [ ] **Step 2: Add zone-row styling to `cactus/playground/admin.css`**

Append:

```css
.zone-list { display: flex; flex-direction: column; gap: 6px; }
.zone-row { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
.zone-row-label { font-size: 13px; text-transform: capitalize; }
```

- [ ] **Step 3: Add zone drawing and tagged-readout logic to `cactus/playground/admin.js`**

Replace:

```javascript
var video = document.getElementById("video");
var canvas = document.getElementById("canvas");
var startBtn = document.getElementById("startBtn");
var stopBtn = document.getElementById("stopBtn");
var hint = document.getElementById("hint");
var overlay = document.getElementById("overlay");
var roleList = document.getElementById("roleList");
var addRoleBtn = document.getElementById("addRoleBtn");
var saveBtn = document.getElementById("saveBtn");
var saveHint = document.getElementById("saveHint");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var config = { roles: {}, zones: [] };

fetch("/model").then(function (r) { return r.json(); })
  .then(function (data) { document.getElementById("modelName").textContent = data.name; })
  .catch(function () {});

fetch("/config").then(function (r) { return r.json(); })
  .then(function (data) { config = data; renderRoles(); })
  .catch(function () {});
```

with:

```javascript
var video = document.getElementById("video");
var canvas = document.getElementById("canvas");
var startBtn = document.getElementById("startBtn");
var stopBtn = document.getElementById("stopBtn");
var hint = document.getElementById("hint");
var overlay = document.getElementById("overlay");
var zoneOverlay = document.getElementById("zoneOverlay");
var roleList = document.getElementById("roleList");
var addRoleBtn = document.getElementById("addRoleBtn");
var zoneRoleSelect = document.getElementById("zoneRoleSelect");
var drawZoneBtn = document.getElementById("drawZoneBtn");
var zoneListUI = document.getElementById("zoneListUI");
var taggedList = document.getElementById("taggedList");
var saveBtn = document.getElementById("saveBtn");
var saveHint = document.getElementById("saveHint");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var drawingZone = false;
var dragStart = null;
var config = { roles: {}, zones: [] };

fetch("/model").then(function (r) { return r.json(); })
  .then(function (data) { document.getElementById("modelName").textContent = data.name; })
  .catch(function () {});

fetch("/config").then(function (r) { return r.json(); })
  .then(function (data) {
    config = data;
    renderRoles();
    renderZoneRoleOptions();
    renderZones();
    renderZoneList();
  })
  .catch(function () {});

window.addEventListener("resize", renderZones);

function renderZoneRoleOptions() {
  zoneRoleSelect.innerHTML = "";
  Object.keys(config.roles).forEach(function (role) {
    var opt = document.createElement("option");
    opt.value = role;
    opt.textContent = role;
    zoneRoleSelect.appendChild(opt);
  });
}

function renderZones() {
  var rect = videoRect(video);
  zoneOverlay.style.left = rect.left + "px";
  zoneOverlay.style.top = rect.top + "px";
  zoneOverlay.style.width = rect.width + "px";
  zoneOverlay.style.height = rect.height + "px";
  zoneOverlay.innerHTML = "";
  config.zones.forEach(function (zone) {
    var div = el("div", "zone-box zone-" + zone.role);
    div.style.left = (zone.points[0] * 100) + "%";
    div.style.top = (zone.points[1] * 100) + "%";
    div.style.width = ((zone.points[2] - zone.points[0]) * 100) + "%";
    div.style.height = ((zone.points[3] - zone.points[1]) * 100) + "%";
    div.appendChild(el("span", "zone-tag", zone.role));
    zoneOverlay.appendChild(div);
  });
}

function renderZoneList() {
  zoneListUI.innerHTML = "";
  config.zones.forEach(function (zone, index) {
    var row = el("div", "zone-row");
    row.appendChild(el("span", "zone-row-label", zone.role));
    var removeBtn = el("button", "btn-ghost role-remove", "Remove");
    removeBtn.addEventListener("click", function () {
      config.zones.splice(index, 1);
      renderZones();
      renderZoneList();
    });
    row.appendChild(removeBtn);
    zoneListUI.appendChild(row);
  });
}

drawZoneBtn.addEventListener("click", function () {
  drawingZone = !drawingZone;
  drawZoneBtn.textContent = drawingZone ? "Click-drag on the video..." : "Draw zone";
});

video.parentElement.addEventListener("mousedown", function (e) {
  if (!drawingZone) return;
  var wrapRect = video.parentElement.getBoundingClientRect();
  dragStart = { x: e.clientX - wrapRect.left, y: e.clientY - wrapRect.top };
});

video.parentElement.addEventListener("mouseup", function (e) {
  if (!drawingZone || !dragStart) return;
  var rect = videoRect(video);
  var wrapRect = video.parentElement.getBoundingClientRect();
  var endX = e.clientX - wrapRect.left, endY = e.clientY - wrapRect.top;
  var x1 = (Math.min(dragStart.x, endX) - rect.left) / rect.width;
  var y1 = (Math.min(dragStart.y, endY) - rect.top) / rect.height;
  var x2 = (Math.max(dragStart.x, endX) - rect.left) / rect.width;
  var y2 = (Math.max(dragStart.y, endY) - rect.top) / rect.height;
  dragStart = null;
  drawingZone = false;
  drawZoneBtn.textContent = "Draw zone";
  if (x2 - x1 < 0.02 || y2 - y1 < 0.02) return;
  var clamp = function (v) { return Math.min(1, Math.max(0, v)); };
  config.zones.push({
    role: zoneRoleSelect.value,
    points: [clamp(x1), clamp(y1), clamp(x2), clamp(y2)],
  });
  renderZones();
  renderZoneList();
});

function updateTaggedList(objects) {
  taggedList.innerHTML = "";
  var presentRoles = {};
  objects.forEach(function (o) {
    var role = roleFor(o.name, config);
    if (role) presentRoles[role] = true;
  });
  Object.keys(presentRoles).forEach(function (role) {
    taggedList.appendChild(el("div", "side-item", capitalize(role) + " - detected"));
  });
  config.zones.forEach(function (zone) {
    taggedList.appendChild(el("div", "side-item", capitalize(zone.role) + " zone - configured"));
  });
  objects.forEach(function (o) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    if (!role) return;
    var box = toFraction(o.bbox, frameWidth, frameHeight);
    var cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
    config.zones.forEach(function (zone) {
      if (zone.role === role) return;
      var p = zone.points;
      if (cx >= p[0] && cx <= p[2] && cy >= p[1] && cy <= p[3]) {
        taggedList.appendChild(el("div", "side-item new", capitalize(role) + " inside " + zone.role + " zone"));
      }
    });
  });
}

function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
```

Replace:

```javascript
addRoleBtn.addEventListener("click", function () {
  var name = "role" + (Object.keys(config.roles).length + 1);
  config.roles[name] = [];
  renderRoles();
});
```

with:

```javascript
addRoleBtn.addEventListener("click", function () {
  var name = "role" + (Object.keys(config.roles).length + 1);
  config.roles[name] = [];
  renderRoles();
  renderZoneRoleOptions();
});
```

Replace:

```javascript
    removeBtn.addEventListener("click", function () {
      delete config.roles[role];
      renderRoles();
    });
```

with:

```javascript
    removeBtn.addEventListener("click", function () {
      delete config.roles[role];
      renderRoles();
      renderZoneRoleOptions();
    });
```

Replace:

```javascript
function updateOverlay(objects) {
  var rect = videoRect(video);
  overlay.style.left = rect.left + "px";
  overlay.style.top = rect.top + "px";
  overlay.style.width = rect.width + "px";
  overlay.style.height = rect.height + "px";
  overlay.innerHTML = "";

  var humanCount = 0, objectCount = 0;
  objects.forEach(function (o) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    var human = role === "human";
    var label = o.name || ((human ? "Human " : "Object ") + (human ? ++humanCount : ++objectCount));
    var box = toFraction(o.bbox, frameWidth, frameHeight);

    var div = el("div", "obj-box " + (human ? "human" : "object"));
    div.style.left = (box[0] * 100) + "%";
    div.style.top = (box[1] * 100) + "%";
    div.style.width = ((box[2] - box[0]) * 100) + "%";
    div.style.height = ((box[3] - box[1]) * 100) + "%";
    div.appendChild(el("span", "obj-tag", label));
    overlay.appendChild(div);
  });
}
```

with:

```javascript
function updateOverlay(objects) {
  var rect = videoRect(video);
  overlay.style.left = rect.left + "px";
  overlay.style.top = rect.top + "px";
  overlay.style.width = rect.width + "px";
  overlay.style.height = rect.height + "px";
  overlay.innerHTML = "";

  var humanCount = 0, objectCount = 0;
  objects.forEach(function (o) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    var human = role === "human";
    var label = o.name || ((human ? "Human " : "Object ") + (human ? ++humanCount : ++objectCount));
    var box = toFraction(o.bbox, frameWidth, frameHeight);

    var div = el("div", "obj-box " + (human ? "human" : "object"));
    div.style.left = (box[0] * 100) + "%";
    div.style.top = (box[1] * 100) + "%";
    div.style.width = ((box[2] - box[0]) * 100) + "%";
    div.style.height = ((box[3] - box[1]) * 100) + "%";
    div.appendChild(el("span", "obj-tag", label));
    overlay.appendChild(div);
  });
  updateTaggedList(objects);
}
```

Replace:

```javascript
    running = true;
    startBtn.disabled = true;
    stopBtn.disabled = false;
    hint.textContent = "Tagging live detections...";
    loop();
```

with:

```javascript
    running = true;
    startBtn.disabled = true;
    stopBtn.disabled = false;
    hint.textContent = "Tagging live detections...";
    renderZones();
    loop();
```

- [ ] **Step 4: Verify syntax**

Run: `node --check cactus/playground/admin.js`
Expected: no output (success).

- [ ] **Step 5: Manual verification**

1. Restart `cactus mirage camera`, open `http://127.0.0.1:7861/admin`.
2. Confirm the role dropdown next to "Draw zone" lists `human`, `bed`, `knife`.
3. Select `bed`, click "Draw zone", click-drag a rectangle over part of the video, release.
4. Confirm a dashed purple box labeled "bed" appears, and it's listed under "Zones" with a Remove button.
5. Click Save, reload the page — confirm the zone persisted.
6. Open `http://127.0.0.1:7861/` (camera page), reload — confirm the same bed zone renders there as a read-only overlay.
7. Back on the admin page, start the camera, stand so you're inside the drawn zone — confirm "Currently tagged" shows "Human - detected", "Bed zone - configured", and "Human inside bed zone".
8. Remove the zone via its Remove button, click Save — confirm it disappears from both pages after reload.

- [ ] **Step 6: Commit**

```bash
git add cactus/playground/admin.html cactus/playground/admin.css cactus/playground/admin.js
git commit -m "Add zone drawing tool and currently-tagged readout to admin page"
```
