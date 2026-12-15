# Admin Tagging Section — Design

Sub-project A of a three-part surveillance-alert feature. This part only
covers tagging/configuration. Event detection (movement, getting up,
falling, holding a knife) and the alert pipeline (screen → WhatsApp →
email) are separate, later specs that build on this one.

## Goal

Let an admin look at the live camera feed and tell the system which
detected object names count as which role ("human", "bed", "knife", ...),
and draw a fixed zone on the video for furniture that won't always be the
clean center of its own per-frame detection box (a bed).

The camera page (`camera.html`/`camera.js`) must read this same
configuration, instead of its current hardcoded human-name regex, so the
admin's tagging decisions actually drive what gets labeled "Human" live.

## Architecture

Extends the existing `cactus/playground/camera_server.py` process — same
port, no new service.

- `GET /admin` — serves `admin.html`.
- `GET /config` — returns the current config as JSON.
- `POST /config` — validates and overwrites the config, both on disk and
  in the running server's memory.
- Config is persisted to `cactus/playground/admin_config.json`, next to
  the server, so it survives restarts and needs no database.

### Config shape

```json
{
  "roles": {
    "human": ["person", "man", "woman", "boy", "girl", "child", "face", "people"],
    "bed": ["bed"],
    "knife": ["knife"]
  },
  "zones": [
    { "role": "bed", "points": [0.1, 0.4, 0.6, 0.9] }
  ]
}
```

- `roles` is an open dict, not fixed to three entries — the admin can add
  more later (e.g. new roles part B needs) without a schema change.
- Each role's value is a list of lowercase keywords. A detected object's
  `name` matches a role if it case-insensitively contains any of that
  role's keywords (same approach as the regex it replaces).
- `zones` are axis-aligned rectangles only, `points: [x1, y1, x2, y2]`
  normalized 0–1 against the frame. Not polygons — a bed doesn't need
  more, and polygon editing is real added complexity for no benefit here.
- The seeded default (used when no config file exists yet) has the
  `human` keyword list that is currently hardcoded in `camera.js`'s
  `HUMAN_RE`, plus empty `bed` and `knife` lists, and no zones.

## Components

### Shared `cactus/playground/detect.js`

New file. Extracted from `camera.js` so both pages share one
implementation instead of copy-pasting it:

- `toFraction(bbox, frameWidth, frameHeight)` — normalizes a bbox that may
  arrive as fractions or pixel coordinates.
- `videoRect(video)` — maps a `<video>` element's letterboxed
  `object-fit: contain` rendering to the actual visible image rect.
- `el(tag, className, text)` — small DOM-node helper.
- `roleFor(name, config)` — returns the first role in `config.roles` whose
  keyword list matches `name` (case-insensitive substring), or `null`.

### `camera.html` / `camera.js` (modified)

- Includes `detect.js` before `camera.js`.
- On load, fetches `/config` once and keeps it in memory.
- Replaces the hardcoded `isHuman()`/`HUMAN_RE` check with
  `roleFor(name, config) === "human"`.
- `labelFor` keeps its current behavior but is driven by role: `"Human: " +
  name` when role is `human`, otherwise the bare name, falling back to
  `"Human N"` / `"Object N"` ordinals when the object has no name.
- Any `bed`-role zones in the config are drawn as a static, read-only
  translucent rectangle overlay on the video, for visual confirmation that
  tagging is wired up. No editing controls on this page.

### `admin.html` / `admin.js` (new)

Mirrors the structure of `camera.html`/`camera.js`:

- Same live video + capture-frame + `/describe` loop as the camera page,
  using `detect.js` for box/label rendering.
- An editable table: one row per role in the config, each row a text
  input of comma-separated keywords, plus "add role" / "remove role"
  controls.
- A "Draw zone" tool: click-drag a rectangle on the video; on release,
  prompt for which role it belongs to (a `<select>` of current roles,
  defaulting to `bed`); store it as a normalized rect. Existing zones are
  listed with a delete button each, and rendered as semi-transparent
  overlays in a color per role.
- A live "currently tagged" readout, separate from the box overlay: for
  the current frame, which roles have at least one matching detection
  (e.g. "Human — detected"), whether each configured zone is present
  (always true once drawn — it's static), and, as a sanity check only
  (not an alert), whether any detected role's box-center currently falls
  inside a zone of a different role (e.g. "Human inside bed zone: yes").
- A "Save" button that POSTs the full `{roles, zones}` state to
  `/config` and shows a saved/error confirmation.

### `camera_server.py` (modified)

- `Engine` gains `self.config`, loaded at startup from
  `admin_config.json` if present and valid, else the seeded default.
- `GET /config` returns `self.config` as JSON.
- `POST /config` parses the body, validates shape (`roles` must be a dict
  of `str -> list[str]`; `zones` must be a list of
  `{role: str, points: [4 numbers each in 0..1]}`); on success, writes to
  a temp file and renames it over `admin_config.json` (atomic — a crash
  mid-write can't corrupt the existing file), updates `self.config`, and
  returns it. On a validation failure, responds with a JSON error body
  and leaves both the in-memory config and the file untouched.
- Static-file maps (`_STATIC`, `_CTYPE`) gain `admin.html`, `admin.js`,
  `detect.js`.

## Error handling

- Missing or corrupt `admin_config.json` at startup: log nothing fatal,
  fall back to the seeded default in memory. The server must still start.
- `POST /config` with a malformed body (wrong types, out-of-range zone
  points, non-JSON): respond `{"error": "..."}" with no write performed.
- `POST /describe` behavior (the existing endpoint both pages reuse) is
  unchanged by this work.

## Testing

No JS test harness exists for this playground today, so JS stays
manually smoke-tested in-browser, consistent with the existing
`camera.js`. On the Python side, add `tests/test_camera_server.py`
covering:

- `GET /config` returns the seeded default when no file exists.
- `POST /config` with a valid body persists it, and a subsequent
  `GET /config` reflects it.
- `POST /config` with an invalid body (bad types, bad zone points) is
  rejected and leaves the previous config (file and in-memory) unchanged.
- Starting the server with a corrupt `admin_config.json` on disk falls
  back to the seeded default instead of crashing.

## Out of scope (future specs)

- Event detection (movement, getting up, falling, holding a knife) and
  any pose model (e.g. MediaPipe Pose) needed for it.
- The screen → WhatsApp → email alert pipeline and its offline queuing.
- Multiple camera feeds/rooms — this stays scoped to the single feed the
  playground already has.
