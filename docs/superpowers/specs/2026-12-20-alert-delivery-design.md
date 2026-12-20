# Alert Delivery (Email) — Design

Sub-project C of a three-part surveillance-alert feature (sub-project A,
admin tagging, and sub-project B, event detection, are already shipped
on `main`). This part delivers the "next step" tier from the original
request — sending an email for every fired event — with a queue so it
degrades gracefully when the server has no internet.

**WhatsApp is explicitly out of scope for this round.** It needs a real
provider account (Twilio or Meta) that doesn't exist yet. It will be its
own follow-up spec once a provider is chosen; nothing in this design
should make that harder to add later (the event already carries
everything a WhatsApp sender would need — `type` and `message` — so
adding it later is a new sender function and a parallel queue, not a
rework of this one).

## Goal

For every event sub-project B fires (movement, getting up from bed,
falling down, holding a knife), in addition to the on-screen alert that
already happens synchronously and unconditionally:

1. Attempt to send an email immediately.
2. If the attempt fails (most likely: no internet), queue it and report
   that back to the UI rather than silently dropping it.
3. Retry whatever is queued the next time there's an opportunity to
   (the next event, or server startup) — no background timer thread.

The on-screen alert is never affected by any of this — it already
happens before the network call even starts, and the network call is
fire-and-forget from the client's perspective.

## Credentials: environment variables only

SMTP settings are secrets. They do not go in `admin_config.json` and are
never served by `GET /config` (that endpoint is unauthenticated and
already publicly reachable by anything that can hit the server — admin
role/zone config is fine to expose that way, credentials are not).
They're read from environment variables at server startup:

- `SMTP_HOST`
- `SMTP_PORT`
- `SMTP_USERNAME`
- `SMTP_PASSWORD`
- `SMTP_FROM`
- `ALERT_EMAIL_TO`

All six must be set for email to be considered "configured." If any are
missing, every send attempt reports `not_configured` and nothing is
queued (there's nothing a retry could accomplish without credentials).

Port `465` connects via implicit SSL (`smtplib.SMTP_SSL`); any other
port uses plain SMTP with `STARTTLS` — the standard convention, and
enough to cover Gmail (`587`) and most other providers without asking
which provider is in use.

## New module: `cactus/playground/mailer.py`

Stdlib only (`smtplib`, `email.message.EmailMessage`, `json`, `os`,
`pathlib`) — no new dependency.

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

## `camera_server.py` changes

- Add `_QUEUE_PATH = _DIR / "alert_queue.json"`.
- `Engine.__init__` gains `queue_path=_QUEUE_PATH`, stores
  `self.queue_path = Path(queue_path)`, loads
  `self.smtp_config = mailer.load_smtp_config()`, and calls
  `mailer.flush_queue(self.queue_path, self.smtp_config)` once at
  construction (covers "retry on server startup").
- `_Handler.do_POST` gains a branch for `/alert`, checked before the
  existing `/config` and `/describe` branches:

  ```python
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
  ```

  `data.get(..., default)` means a missing `type`/`message` degrades to
  a generic subject/empty body rather than erroring — only a genuinely
  malformed body (unparseable JSON) reaches the `except` and gets a 400.

## Client changes (`camera.js` and `admin.js`, identical pattern in both)

`renderAlert` now returns the row it created, and a new `sendAlert`
wraps it with the network call and a status update:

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

Both `camera.js` and `admin.js` replace their existing
`tracked.events.forEach(renderAlert);` with
`tracked.events.forEach(sendAlert);`. The `fetch` call is not awaited by
the per-frame loop — a slow or failed network call never delays the
next captured frame, and the `.catch` means a client-side network
failure (server unreachable at all, not just SMTP being unreachable)
still leaves the on-screen alert exactly as it was, just labeled
"queued (offline)" instead of silently nothing.

## CSS

Added once to `camera.css` (already linked from `admin.html`, same
reuse pattern as the zone and alert-pulse styles):

```css
.alert-email-status { color: var(--muted-foreground); font-size: 11px; }
```

## Error handling

- Any of the six env vars missing → `not_configured`, nothing queued.
- `send_email` raising for any reason (connection refused, timeout,
  auth failure, DNS failure) is treated uniformly as "try again later" —
  no attempt to distinguish failure types for this demo.
- A corrupt or missing queue file is treated as an empty queue (same
  resilience pattern sub-project A's `_load_config` already uses), never
  crashes the server.
- A malformed `/alert` body (unparseable JSON) gets a 400 with a JSON
  error; a body missing `type`/`message` degrades gracefully instead of
  erroring.
- `GET /config` is unchanged by this work — `smtp_config` and the queue
  are never exposed through it.

## Housekeeping

Add to `.gitignore`: `cactus/playground/admin_config.json` (a gap from
sub-project A — it's already shown up twice as a stray untracked file
during review) and `cactus/playground/alert_queue.json` (same pattern,
new file).

## Testing

`mailer.py` is pure enough (file I/O plus `smtplib` calls, no DOM) to
get real pytest coverage, same as sub-project A's `camera_server.py`
config helpers. `smtplib.SMTP`/`SMTP_SSL` are monkeypatched with fake
classes that record calls, consistent with this repo's existing
monkeypatching style (`tests/test_fetch.py`). `tests/test_mailer.py`
covers:

- `load_smtp_config` returns `None` when any of the six vars is missing,
  and the full dict (with `SMTP_PORT` as `int`) when all are present.
- `send_email` uses `SMTP_SSL` for port `465` and `SMTP` + `starttls()`
  for any other port.
- `queue_email` appends to and persists the queue file (`tmp_path`).
- `flush_queue` sends every item and empties the file when all succeed;
  stops at the first failure and leaves it and everything after it
  queued; is a no-op when `config` is `None`.
- `send_or_queue` returns `"not_configured"` when `config` is `None`
  (without touching the queue), `"sent"` on a successful send, and
  `"queued"` (with the item appended to the queue file) when the send
  raises.

`tests/test_camera_server.py` gets a few additional cases for the
`/alert` route itself (route wiring and response shape — the send/queue
logic itself is already covered above):

- `POST /alert` with no SMTP env vars set returns
  `{"email": {"status": "not_configured"}}`.
- `POST /alert` with `mailer.send_email` monkeypatched to succeed
  returns `{"email": {"status": "sent"}}`.
- `POST /alert` with `mailer.send_email` monkeypatched to raise returns
  `{"email": {"status": "queued"}}`, and the queue file contains the
  event's subject/body afterward.

## Out of scope (future specs)

- WhatsApp delivery (its own follow-up, once a provider is chosen).
- Any UI to inspect or manually clear the pending queue.
- Retrying on a timer independent of new events.
- Distinguishing *why* a send failed (auth vs. connectivity vs.
  anything else) — every failure is handled identically.
