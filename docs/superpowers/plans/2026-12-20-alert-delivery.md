# Alert Delivery (Email) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send an email for every event the camera demo's event-detection engine fires, with an offline queue/retry so a server with no internet degrades gracefully instead of losing the alert. WhatsApp is explicitly out of scope — see the spec's "Out of scope" section.

**Architecture:** A new stdlib-only `cactus/playground/mailer.py` handles sending (`smtplib`) and queuing (a flat JSON file, same atomic-write pattern as `admin_config.json`). `camera_server.py`'s `Engine` loads SMTP settings from environment variables at startup (never from `admin_config.json`, never exposed via `GET /config`) and flushes the queue once at construction. A new `POST /alert` route lets the client report each fired event; `camera.js`/`admin.js` call it alongside the existing on-screen alert rendering, fire-and-forget, and annotate the alert row with whatever status comes back.

**Tech Stack:** Python stdlib `smtplib`/`email.message.EmailMessage`/`json`/`pathlib` (no new dependency), vanilla ES5 JS matching the existing `camera.js`/`admin.js` style, pytest with `monkeypatch` (existing repo convention).

Spec: `docs/superpowers/specs/2026-12-20-alert-delivery-design.md`

## Global Constraints

- Six required environment variables, all-or-nothing: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM`, `ALERT_EMAIL_TO`. Missing any one → `load_smtp_config()` returns `None` → every send attempt reports `"not_configured"` and nothing is queued.
- Port `465` → `smtplib.SMTP_SSL`. Any other port → `smtplib.SMTP` + `.starttls()`.
- `send_or_queue(path, subject, body, config)` returns exactly one of `"sent"`, `"queued"`, `"not_configured"`.
- `flush_queue` attempts queued items in order and **stops at the first failure**, leaving it and everything after it queued.
- SMTP credentials and the queue file are never exposed through `GET /config` — that endpoint is unchanged by this work.
- `POST /alert` body: `{"type": ..., "message": ...}`. Subject line is exactly `"Cactus Camera Alert: " + type.capitalize()`; body is exactly `message`.
- No new JS test — client wiring is DOM-bound, verified by `node --check` plus a manual/HTTP-level checklist, same as every prior client-side task in this project. `mailer.py` gets full pytest coverage (it's pure Python, no DOM).
- The client's alert rendering already happens synchronously before any network call starts — nothing in this plan may make the on-screen alert wait on `/alert`'s response.

---

### Task 1: `mailer.py` — sending, queuing, and the send-or-queue entry point

**Files:**
- Create: `cactus/playground/mailer.py`
- Create: `tests/test_mailer.py`

**Interfaces:**
- Produces (consumed by Task 2): `load_smtp_config() -> dict | None`, `send_email(subject, body, config)` (raises on any failure), `queue_email(path, subject, body)`, `flush_queue(path, config)`, `send_or_queue(path, subject, body, config) -> "sent" | "queued" | "not_configured"`.

- [ ] **Step 1: Write the failing tests**

Create `tests/test_mailer.py`:

```python
import json

import pytest

from cactus.playground import mailer


def _set_env(monkeypatch, **overrides):
    values = {
        "SMTP_HOST": "smtp.example.com",
        "SMTP_PORT": "587",
        "SMTP_USERNAME": "user@example.com",
        "SMTP_PASSWORD": "secret",
        "SMTP_FROM": "user@example.com",
        "ALERT_EMAIL_TO": "alerts@example.com",
    }
    values.update(overrides)
    for key, value in values.items():
        monkeypatch.setenv(key, value)


@pytest.mark.parametrize("missing_key", ["SMTP_HOST", "SMTP_PORT", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_FROM", "ALERT_EMAIL_TO"])
def test_load_smtp_config_returns_none_when_a_var_is_missing(monkeypatch, missing_key):
    _set_env(monkeypatch)
    monkeypatch.delenv(missing_key, raising=False)
    assert mailer.load_smtp_config() is None


def test_load_smtp_config_returns_dict_when_complete(monkeypatch):
    _set_env(monkeypatch)
    assert mailer.load_smtp_config() == {
        "SMTP_HOST": "smtp.example.com",
        "SMTP_PORT": 587,
        "SMTP_USERNAME": "user@example.com",
        "SMTP_PASSWORD": "secret",
        "SMTP_FROM": "user@example.com",
        "ALERT_EMAIL_TO": "alerts@example.com",
    }


class _FakeServer:
    instances = []

    def __init__(self, host, port, timeout=None):
        self.host = host
        self.port = port
        self.timeout = timeout
        self.started_tls = False
        self.logged_in = None
        self.sent = None
        _FakeServer.instances.append(self)

    def starttls(self):
        self.started_tls = True

    def login(self, username, password):
        self.logged_in = (username, password)

    def send_message(self, message):
        self.sent = message

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False


def test_send_email_uses_ssl_for_port_465(monkeypatch):
    _FakeServer.instances = []
    monkeypatch.setattr(mailer.smtplib, "SMTP_SSL", _FakeServer)
    config = {"SMTP_HOST": "h", "SMTP_PORT": 465, "SMTP_USERNAME": "u", "SMTP_PASSWORD": "p",
              "SMTP_FROM": "f@x.com", "ALERT_EMAIL_TO": "t@x.com"}
    mailer.send_email("subject", "body", config)
    assert len(_FakeServer.instances) == 1
    instance = _FakeServer.instances[0]
    assert instance.started_tls is False
    assert instance.logged_in == ("u", "p")
    assert instance.sent["Subject"] == "subject"
    assert instance.sent["From"] == "f@x.com"
    assert instance.sent["To"] == "t@x.com"


def test_send_email_uses_starttls_for_other_ports(monkeypatch):
    _FakeServer.instances = []
    monkeypatch.setattr(mailer.smtplib, "SMTP", _FakeServer)
    config = {"SMTP_HOST": "h", "SMTP_PORT": 587, "SMTP_USERNAME": "u", "SMTP_PASSWORD": "p",
              "SMTP_FROM": "f@x.com", "ALERT_EMAIL_TO": "t@x.com"}
    mailer.send_email("subject", "body", config)
    assert len(_FakeServer.instances) == 1
    instance = _FakeServer.instances[0]
    assert instance.started_tls is True
    assert instance.logged_in == ("u", "p")


def test_queue_email_appends_and_persists(tmp_path):
    path = tmp_path / "alert_queue.json"
    mailer.queue_email(path, "subject one", "body one")
    mailer.queue_email(path, "subject two", "body two")
    assert json.loads(path.read_text()) == [
        {"subject": "subject one", "body": "body one"},
        {"subject": "subject two", "body": "body two"},
    ]


def test_flush_queue_sends_everything_when_all_succeed(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"
    mailer.queue_email(path, "s1", "b1")
    mailer.queue_email(path, "s2", "b2")
    sent = []
    monkeypatch.setattr(mailer, "send_email", lambda subject, body, config: sent.append((subject, body)))
    mailer.flush_queue(path, {"fake": "config"})
    assert sent == [("s1", "b1"), ("s2", "b2")]
    assert json.loads(path.read_text()) == []


def test_flush_queue_stops_at_first_failure_and_keeps_the_rest(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"
    mailer.queue_email(path, "s1", "b1")
    mailer.queue_email(path, "s2", "b2")
    attempts = []

    def fake_send(subject, body, config):
        attempts.append(subject)
        raise RuntimeError("no internet")

    monkeypatch.setattr(mailer, "send_email", fake_send)
    mailer.flush_queue(path, {"fake": "config"})
    assert attempts == ["s1"], "must not attempt s2 once s1 fails"
    assert json.loads(path.read_text()) == [{"subject": "s1", "body": "b1"}, {"subject": "s2", "body": "b2"}]


def test_flush_queue_is_a_noop_when_config_is_none(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"
    mailer.queue_email(path, "s1", "b1")

    def _unexpected_send(*args, **kwargs):
        raise AssertionError("send_email should not be called when config is None")

    monkeypatch.setattr(mailer, "send_email", _unexpected_send)
    mailer.flush_queue(path, None)
    assert json.loads(path.read_text()) == [{"subject": "s1", "body": "b1"}]


def test_send_or_queue_returns_not_configured_when_config_is_none(tmp_path):
    path = tmp_path / "alert_queue.json"
    assert mailer.send_or_queue(path, "s", "b", None) == "not_configured"
    assert not path.exists()


def test_send_or_queue_returns_sent_on_success(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"
    monkeypatch.setattr(mailer, "send_email", lambda subject, body, config: None)
    assert mailer.send_or_queue(path, "s", "b", {"fake": "config"}) == "sent"


def test_send_or_queue_returns_queued_on_failure(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"

    def fake_send(subject, body, config):
        raise RuntimeError("no internet")

    monkeypatch.setattr(mailer, "send_email", fake_send)
    assert mailer.send_or_queue(path, "s", "b", {"fake": "config"}) == "queued"
    assert json.loads(path.read_text()) == [{"subject": "s", "body": "b"}]
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pytest tests/test_mailer.py -v`
Expected: `ModuleNotFoundError: No module named 'cactus.playground.mailer'` — the module doesn't exist yet.

- [ ] **Step 3: Create `cactus/playground/mailer.py`**

```python
import json
import os
import smtplib
from email.message import EmailMessage
from pathlib import Path

SMTP_TIMEOUT_SECONDS = 5


def load_smtp_config():
    """Returns a dict of the six required settings from the environment,
    or None if any are missing."""
    keys = ["SMTP_HOST", "SMTP_PORT", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_FROM", "ALERT_EMAIL_TO"]
    values = {key: os.environ.get(key) for key in keys}
    if not all(values.values()):
        return None
    values["SMTP_PORT"] = int(values["SMTP_PORT"])
    return values


def send_email(subject, body, config):
    """Sends one email over SMTP. Raises on any failure (connection,
    auth, timeout) - the caller decides what to do about it."""
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = config["SMTP_FROM"]
    message["To"] = config["ALERT_EMAIL_TO"]
    message.set_content(body)
    if config["SMTP_PORT"] == 465:
        with smtplib.SMTP_SSL(config["SMTP_HOST"], config["SMTP_PORT"], timeout=SMTP_TIMEOUT_SECONDS) as server:
            server.login(config["SMTP_USERNAME"], config["SMTP_PASSWORD"])
            server.send_message(message)
    else:
        with smtplib.SMTP(config["SMTP_HOST"], config["SMTP_PORT"], timeout=SMTP_TIMEOUT_SECONDS) as server:
            server.starttls()
            server.login(config["SMTP_USERNAME"], config["SMTP_PASSWORD"])
            server.send_message(message)


def _load_queue(path):
    try:
        with open(path, encoding="utf-8") as source:
            return json.load(source)
    except (OSError, ValueError):
        return []


def _save_queue(path, queue):
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(queue, indent=2), encoding="utf-8")
    tmp.replace(path)


def queue_email(path, subject, body):
    queue = _load_queue(path)
    queue.append({"subject": subject, "body": body})
    _save_queue(path, queue)


def flush_queue(path, config):
    """Attempts every queued email in order; stops at the first failure
    (if one fails because the server is offline, the rest almost
    certainly would too - no point burning a timeout on each)."""
    if config is None:
        return
    queue = _load_queue(path)
    remaining = list(queue)
    while remaining:
        item = remaining[0]
        try:
            send_email(item["subject"], item["body"], config)
        except Exception:
            break
        remaining.pop(0)
    if len(remaining) != len(queue):
        _save_queue(path, remaining)


def send_or_queue(path, subject, body, config):
    """Returns "sent", "queued", or "not_configured". First flushes
    whatever's already queued, then attempts this new email."""
    if config is None:
        return "not_configured"
    flush_queue(path, config)
    try:
        send_email(subject, body, config)
        return "sent"
    except Exception:
        queue_email(path, subject, body)
        return "queued"
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pytest tests/test_mailer.py -v`
Expected: all 13 tests PASS (6 parametrized `missing_key` cases + 7 others).

- [ ] **Step 5: Commit**

```bash
git add cactus/playground/mailer.py tests/test_mailer.py
git commit -m "Add email sending and offline queue/retry for alert delivery"
```

---

### Task 2: Wire `/alert` into `camera_server.py`

**Files:**
- Modify: `cactus/playground/camera_server.py`
- Modify: `tests/test_camera_server.py`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: `mailer.load_smtp_config`, `mailer.flush_queue`, `mailer.send_or_queue` from Task 1.
- Produces: `Engine(weights=None, config_path=_CONFIG_PATH, queue_path=_QUEUE_PATH)` gains `.queue_path` and `.smtp_config`, and flushes the queue once at construction. `POST /alert` route on `_Handler`.

- [ ] **Step 1: Write the failing tests**

Replace, in `tests/test_camera_server.py`:

```python
from cactus.playground import camera_server as cs
```

with:

```python
from cactus.playground import camera_server as cs
from cactus.playground import mailer
```

Append to the end of `tests/test_camera_server.py`:

```python


def _start_server(engine):
    handler = type("Handler", (cs._Handler,), {"engine": engine})
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, thread


def test_post_alert_returns_not_configured_when_smtp_env_missing(tmp_path, monkeypatch):
    for key in ["SMTP_HOST", "SMTP_PORT", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_FROM", "ALERT_EMAIL_TO"]:
        monkeypatch.delenv(key, raising=False)
    engine = cs.Engine(config_path=tmp_path / "admin_config.json", queue_path=tmp_path / "alert_queue.json")
    httpd, thread = _start_server(engine)
    try:
        status, body = _post(f"http://127.0.0.1:{httpd.server_port}/alert",
                              {"type": "movement", "message": "Movement detected"})
        assert status == 200 and body == {"email": {"status": "not_configured"}}
    finally:
        httpd.shutdown()
        thread.join()


def test_post_alert_returns_sent_when_send_succeeds(tmp_path, monkeypatch):
    monkeypatch.setenv("SMTP_HOST", "h")
    monkeypatch.setenv("SMTP_PORT", "587")
    monkeypatch.setenv("SMTP_USERNAME", "u")
    monkeypatch.setenv("SMTP_PASSWORD", "p")
    monkeypatch.setenv("SMTP_FROM", "f@x.com")
    monkeypatch.setenv("ALERT_EMAIL_TO", "t@x.com")
    monkeypatch.setattr(mailer, "send_email", lambda subject, body, config: None)
    engine = cs.Engine(config_path=tmp_path / "admin_config.json", queue_path=tmp_path / "alert_queue.json")
    httpd, thread = _start_server(engine)
    try:
        status, body = _post(f"http://127.0.0.1:{httpd.server_port}/alert",
                              {"type": "danger", "message": "Holding a knife detected"})
        assert status == 200 and body == {"email": {"status": "sent"}}
    finally:
        httpd.shutdown()
        thread.join()


def test_post_alert_returns_queued_when_send_fails(tmp_path, monkeypatch):
    monkeypatch.setenv("SMTP_HOST", "h")
    monkeypatch.setenv("SMTP_PORT", "587")
    monkeypatch.setenv("SMTP_USERNAME", "u")
    monkeypatch.setenv("SMTP_PASSWORD", "p")
    monkeypatch.setenv("SMTP_FROM", "f@x.com")
    monkeypatch.setenv("ALERT_EMAIL_TO", "t@x.com")

    def fake_send(subject, body, config):
        raise RuntimeError("no internet")

    monkeypatch.setattr(mailer, "send_email", fake_send)
    queue_path = tmp_path / "alert_queue.json"
    engine = cs.Engine(config_path=tmp_path / "admin_config.json", queue_path=queue_path)
    httpd, thread = _start_server(engine)
    try:
        status, body = _post(f"http://127.0.0.1:{httpd.server_port}/alert",
                              {"type": "falling", "message": "Falling down detected"})
        assert status == 200 and body == {"email": {"status": "queued"}}
        assert json.loads(queue_path.read_text()) == [
            {"subject": "Cactus Camera Alert: Falling", "body": "Falling down detected"}
        ]
    finally:
        httpd.shutdown()
        thread.join()
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pytest tests/test_camera_server.py -v`
Expected: the three new `test_post_alert_*` tests fail — `Engine.__init__() got an unexpected keyword argument 'queue_path'`. All pre-existing tests still pass unaffected.

- [ ] **Step 3: Wire `mailer` into `camera_server.py`**

Replace:

```python
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

_DIR = Path(__file__).parent
_CONFIG_PATH = _DIR / "admin_config.json"
_STATIC = {"/": "camera.html", "/camera.html": "camera.html",
           "/camera.js": "camera.js", "/camera.css": "camera.css", "/style.css": "style.css",
           "/detect.js": "detect.js",
           "/admin": "admin.html", "/admin.html": "admin.html",
           "/admin.js": "admin.js", "/admin.css": "admin.css"}
```

with:

```python
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import mailer

_DIR = Path(__file__).parent
_CONFIG_PATH = _DIR / "admin_config.json"
_QUEUE_PATH = _DIR / "alert_queue.json"
_STATIC = {"/": "camera.html", "/camera.html": "camera.html",
           "/camera.js": "camera.js", "/camera.css": "camera.css", "/style.css": "style.css",
           "/detect.js": "detect.js",
           "/admin": "admin.html", "/admin.html": "admin.html",
           "/admin.js": "admin.js", "/admin.css": "admin.css"}
```

Replace:

```python
class Engine:
    def __init__(self, weights=None, config_path=_CONFIG_PATH):
        self.weights = weights
        self.name = "mirage (base)"
        self.model = None
        self.config_path = Path(config_path)
        self.config = _load_config(self.config_path)
```

with:

```python
class Engine:
    def __init__(self, weights=None, config_path=_CONFIG_PATH, queue_path=_QUEUE_PATH):
        self.weights = weights
        self.name = "mirage (base)"
        self.model = None
        self.config_path = Path(config_path)
        self.config = _load_config(self.config_path)
        self.queue_path = Path(queue_path)
        self.smtp_config = mailer.load_smtp_config()
        mailer.flush_queue(self.queue_path, self.smtp_config)
```

Replace:

```python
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
```

with:

```python
    def do_POST(self):
        if self.path == "/config":
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length))
                self._send(200, json.dumps(self.engine.save_config(data)))
            except Exception as exc:
                self._send(400, json.dumps({"error": str(exc)}))
            return
        if self.path == "/alert":
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length))
                subject = "Cactus Camera Alert: " + data.get("type", "alert").capitalize()
                body = data.get("message", "")
                status = mailer.send_or_queue(self.engine.queue_path, subject, body, self.engine.smtp_config)
                self._send(200, json.dumps({"email": {"status": status}}))
            except Exception as exc:
                self._send(400, json.dumps({"error": str(exc)}))
            return
        if self.path != "/describe":
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pytest tests/test_camera_server.py -v`
Expected: all tests PASS (the 11 pre-existing plus the 3 new `/alert` tests, 14 total).

- [ ] **Step 5: Add the housekeeping `.gitignore` entries**

Replace:

```
*.cact
.worktrees/
```

with:

```
*.cact
.worktrees/
cactus/playground/admin_config.json
cactus/playground/alert_queue.json
```

- [ ] **Step 6: Commit**

```bash
git add cactus/playground/camera_server.py tests/test_camera_server.py .gitignore
git commit -m "Add POST /alert route with email send-or-queue"
```

---

### Task 3: Wire `/alert` into `camera.js` and `admin.js`

**Files:**
- Modify: `cactus/playground/camera.js`
- Modify: `cactus/playground/admin.js`
- Modify: `cactus/playground/camera.css`

**Interfaces:**
- Consumes: `POST /alert` from Task 2 (via `fetch`, same pattern already used for `/config`/`/describe`).
- Produces: nothing consumed elsewhere — this completes sub-project C.

No `admin.css` changes are needed — `.alert-email-status` lives in `camera.css`, already linked from `admin.html`, same reuse pattern every prior alert/zone style used.

- [ ] **Step 1: Add `appendEmailStatus` and `sendAlert`, and make `renderAlert` return its row — in `camera.js`**

Replace:

```js
function renderAlert(evt) {
  var row = el("div", "side-item alert-" + evt.type, new Date().toLocaleTimeString() + " - " + evt.message);
  alertList.insertBefore(row, alertList.firstChild);
  while (alertList.children.length > MAX_ALERTS) {
    alertList.removeChild(alertList.lastChild);
  }
}
```

with:

```js
function renderAlert(evt) {
  var row = el("div", "side-item alert-" + evt.type, new Date().toLocaleTimeString() + " - " + evt.message);
  alertList.insertBefore(row, alertList.firstChild);
  while (alertList.children.length > MAX_ALERTS) {
    alertList.removeChild(alertList.lastChild);
  }
  return row;
}

function appendEmailStatus(row, status) {
  var text = status === "sent" ? "email sent"
    : status === "queued" ? "email queued"
    : status === "offline" ? "email queued (offline)"
    : "email not configured";
  row.appendChild(el("span", "alert-email-status", " · " + text));
}

function sendAlert(evt) {
  var row = renderAlert(evt);
  fetch("/alert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(evt) })
    .then(function (r) { return r.json(); })
    .then(function (result) { appendEmailStatus(row, result.email.status); })
    .catch(function () { appendEmailStatus(row, "offline"); });
}
```

- [ ] **Step 2: Send each fired event in `camera.js`**

Replace:

```js
  tracked.events.forEach(renderAlert);
```

with:

```js
  tracked.events.forEach(sendAlert);
```

- [ ] **Step 3: Repeat Steps 1-2 identically in `admin.js`**

Apply the exact same two replacements (the `renderAlert`/`appendEmailStatus`/`sendAlert` block, and the `forEach` line) to `cactus/playground/admin.js` — both appear verbatim in that file too.

- [ ] **Step 4: Add the status-text style to `camera.css`**

Append:

```css

.alert-email-status { color: var(--muted-foreground); font-size: 11px; }
```

- [ ] **Step 5: Verify syntax**

Run: `node --check cactus/playground/camera.js`
Run: `node --check cactus/playground/admin.js`
Expected: no output (success) for both.

- [ ] **Step 6: Manual verification**

1. In a shell, set the six env vars from Task 1/2 to deliberately-wrong values that will fail to connect (e.g. `SMTP_HOST=localhost SMTP_PORT=1 SMTP_USERNAME=x SMTP_PASSWORD=x SMTP_FROM=a@example.com ALERT_EMAIL_TO=b@example.com`) so you can observe the "queued" path without needing a real mailbox, then run `cactus mirage camera` from that shell.
2. Open `http://127.0.0.1:7861`, start the camera, and trigger a movement event (wave your hand, walk across frame).
3. Confirm the alert row shows the usual on-screen text immediately, and shortly after gains a trailing " · email queued" (since the deliberately-bad SMTP settings will fail to connect).
4. Confirm `cactus/playground/alert_queue.json` now exists and contains one entry.
5. Stop the server, unset the env vars entirely, restart it, open the page again and trigger another event — confirm the row now shows " · email not configured" and the queue file is untouched (nothing to flush without configuration).
6. Open `http://127.0.0.1:7861/admin` and repeat steps 2-3 there — confirm identical behavior.

- [ ] **Step 7: Commit**

```bash
git add cactus/playground/camera.js cactus/playground/admin.js cactus/playground/camera.css
git commit -m "Report email delivery status on each on-screen alert"
```
