# Event Detection Engine — Design

Sub-project B of a three-part surveillance-alert feature (see
`docs/superpowers/specs/2026-12-15-admin-tagging-design.md` for sub-project
A, already shipped). This part covers detecting four events from the
existing per-frame object boxes and admin-tagged roles/zones, and showing
them as on-screen alerts. The screen-alert tier is the whole of this
sub-project; WhatsApp and email escalation are sub-project C, a separate
later spec that consumes whatever this one produces.

## Goal

Watch the live feed already running on `camera.html` and `admin.html` and,
using only the object boxes and role/zone config sub-project A already
produces, detect:

1. Human movement
2. A human getting up from a bed zone
3. A human falling down
4. A human holding a knife

...and show each as an on-screen alert, without adding any new model or
dependency (MediaPipe Pose was considered and explicitly rejected — see
Alternatives Considered).

## Where this runs

All tracking and rule logic runs **client-side**, in the shared
`cactus/playground/detect.js`, as **pure functions** (no DOM, no `fetch`,
no globals beyond what's passed in). `camera.js` and `admin.js` each keep
their own frame-loop state and call into this shared logic every frame,
the same way they already call `roleFor`/`toFraction`/`videoRect`. Being
pure means this logic — unlike the rest of this repo's DOM-bound JS — can
get a real automated test (see Testing).

Each page renders whatever events come back using its own small
page-local UI code, same division of labor sub-project A used for zone
rendering (shared logic, page-local rendering, accepted duplication of a
handful of lines rather than parameterizing across two different DOM
contexts).

## Tracking approach

The vision model gives no persistent track ID across separate `/describe`
calls (an object's `id` only groups boxes belonging to one entity *within
a single frame*, per the model's own docs). So `detect.js` does its own
lightweight matching, frame to frame:

- Every `human`-role box in the current frame is matched to the closest
  previous-frame tracked human by box-center (centroid) distance, within
  `TRACK_MATCH_THRESHOLD`. Current boxes are matched in the order they
  appear in the `objects` array, each claiming the nearest still-unclaimed
  previous track (greedy nearest-first — deterministic, not globally
  optimal, acceptable for a single-room demo).
- A current box with no previous track within the threshold starts a new
  tracked human with a fresh `trackId` (a simple incrementing counter) and
  all state flags `false`.
- A previous track with no current box matching it is dropped (the person
  left frame, or was briefly undetected) — tracked state does not grow
  unbounded.

This is nearest-position matching, not re-identification. Two people
crossing paths closely can swap tracked identities. That's a documented
limitation, not a blocker, for a single-room demo with typically one or
two people in frame.

Each tracked human carries:

```js
{
  trackId: 7,
  box: [x1, y1, x2, y2],       // last-seen box, fraction space
  centroid: [cx, cy],
  aspectRatio: 1.42,           // height / width of box
  wasMoving: false,
  wasFallen: false,
  wasInBed: false,
  wasNearKnife: false,
}
```

## Constants (calibration knobs)

These are tuned-by-eye defaults, not measured against real footage —
exactly the kind of threshold ponytail's guidance calls out as needing a
visible knob rather than a buried magic number. All distances are
fractions of the frame's diagonal (max possible value √2 in normalized
0–1 space), so every threshold shares one mental unit.

```js
var TRACK_MATCH_THRESHOLD = 0.2;      // max centroid jump to still call it the same tracked human
var MOVEMENT_THRESHOLD = 0.03;        // centroid delta since last frame that counts as "moving"
var FALL_RATIO_THRESHOLD = 1.0;       // height/width below this = fallen
var UPRIGHT_RATIO_THRESHOLD = 1.3;    // height/width above this = upright (clears "fallen")
var KNIFE_PROXIMITY_THRESHOLD = 0.15; // knife-box-center-to-human-centroid distance that counts as "holding"
```

`FALL_RATIO_THRESHOLD`/`UPRIGHT_RATIO_THRESHOLD` form a hysteresis band:
between them, a human's fallen/upright state doesn't change from the
previous frame. This exists specifically for falling, the noisiest signal
(a box's aspect ratio jitters near any single cutoff); the other three
conditions (zone membership, proximity) are stable enough not to need it.

## Event rules

Each rule only runs if its required roles exist in `config.roles` (open
dict, exactly as sub-project A left it). The moment a required role is
missing — including a role that *was* present and got deleted mid-session
— every tracked human's flag for that event resets to `false` instead of
being left stale, so re-adding the role later starts clean rather than
immediately misfiring off old state.

All four are edge-triggered: they fire once on the frame where the
underlying boolean condition changes, and stay quiet while it holds,
per your "alert once, cooldown until cleared" answer. Three fire on
false→true; "getting up from bed" fires on the opposite edge
(true→false — leaving the zone), which is the whole point of that event.

| Event | Requires | Condition | Fires on |
|---|---|---|---|
| Movement | `human` | `distance(centroid, prevCentroid) > MOVEMENT_THRESHOLD` | false→true |
| Getting up from bed | `human` + `bed` + ≥1 zone with `role: "bed"` | centroid inside any bed zone | true→false (leaving) |
| Falling down | `human` | aspect ratio crosses below `FALL_RATIO_THRESHOLD` (hysteresis band holds previous state) | false→true |
| Holding a knife | `human` + `knife` | any knife-role box within `KNIFE_PROXIMITY_THRESHOLD` of centroid | false→true |

"Getting up from bed" checks membership against *any* zone tagged `bed`
if more than one exists.

A freshly created tracked human (first frame it's seen, no previous
centroid to compare against) can never fire "movement" on that first
frame — there's nothing to diff against yet. Falling, bed, and knife can
fire on a track's very first frame if the condition already holds (e.g.
a human is first detected already lying down) — the default is to
fail toward alerting rather than require a prior "normal" frame to
compare against, which fits an alert system better than silence would.

## `trackEvents` — the pure function

```js
// objects: this frame's detected objects (same shape camera.js/admin.js already get from /describe)
// config: {roles, zones} as already used elsewhere
// state: the previous call's returned `state` (or {humans: []} to start)
// returns: { state, events, byIndex }
function trackEvents(objects, config, state) { ... }
```

- `state` — pass this straight back in as the next call's `state`. Shape:
  `{humans: [...]}` as described above.
- `events` — array of `{type, message}` fired *this call*, e.g.
  `{type: "movement", message: "Movement detected"}`. Zero or more per
  call (multiple events can fire the same frame). Exact `{type, message}`
  pairs:
  - `{"movement", "Movement detected"}`
  - `{"movement", "Getting up from bed detected"}`
  - `{"falling", "Falling down detected"}`
  - `{"danger", "Holding a knife detected"}`
- `byIndex` — array the same length as `objects`; `byIndex[i]` is either
  `null` (not a tracked human — not human-role, or a malformed entry with
  no usable `bbox`) or `{trackId, firedTypes: [...]}` where `firedTypes`
  lists which event type(s) fired *for that specific human this call*
  (usually empty). This lets a renderer know, for the box it's about to
  draw for `objects[i]`, whether to show an alert treatment on it —
  without the renderer re-deriving any matching itself.

Malformed objects (missing or wrong-length `bbox`) are skipped the same
way `camera.js`/`admin.js` already skip them when drawing boxes — `null`
in `byIndex`, no effect on tracking.

## Rendering (page-local, in `camera.js` and `admin.js`)

Each page:

- Keeps its own `eventState` variable (the `state` `trackEvents` returns),
  reset to `{humans: []}` when the camera stops (same lifecycle as the
  existing `prevIds` reset on stop).
- Calls `trackEvents(objects, config, eventState)` once per frame,
  alongside the existing per-frame box-building loop, and keeps the
  returned `state`.
- For every fired event in `events`, appends one row to a capped,
  newest-first `#alertList` panel: timestamp + a type-colored label
  (movement/falling/danger) + the message. Capped at `MAX_ALERTS = 10`,
  same bounded-list pattern the old frame log used, but — thanks to the
  cooldown behavior — this won't scroll fast, because real events are
  rare once a condition has to actually change state to fire again.
- Keeps a small page-local map `activePulses: {trackId: expiresAtMs}` —
  purely a *display-persistence* detail, not logic: when `byIndex[i]`
  shows a `firedTypes` for a trackId, set
  `activePulses[trackId] = performance.now() + PULSE_DURATION_MS`
  (`PULSE_DURATION_MS = 3000`). When building each object's box div, if
  `byIndex[i].trackId` has a non-expired entry in `activePulses`, add an
  event-type-specific CSS class (`alert-movement` / `alert-falling` /
  `alert-danger`) so the box visibly pulses in a different color for a
  few seconds, reusing the existing `obj-box-pulse` keyframe animation
  sub-project A already defined — this is why the pulse needs its own
  tiny bit of persisted state: a single frame is too brief to register
  visually, and frames don't arrive on a fixed clock.

## File structure

- Modify `cactus/playground/detect.js`: add the constants, `trackEvents`,
  and its internal matching helper.
- Modify `cactus/playground/camera.js`: `eventState`, per-frame
  `trackEvents` call, alert-list rendering, `activePulses` handling,
  reset on stop.
- Modify `cactus/playground/camera.html`: add the `#alertList` container.
- Modify `cactus/playground/camera.css`: `.obj-box.alert-movement` /
  `.alert-falling` / `.alert-danger` (border colors, reusing
  `obj-box-pulse`), and `#alertList` row styles.
- Modify `cactus/playground/admin.js`: same integration as `camera.js`,
  its own `eventState`.
- Modify `cactus/playground/admin.html`: add the `#alertList` container
  (in the admin panel, alongside the existing "Currently tagged" list).
- Modify `cactus/playground/admin.css`: layout only — the color/animation
  rules live in `camera.css`, already linked from `admin.html`.
- Create `cactus/playground/detect.test.js`: see Testing.

## Error handling

- Malformed `objects` entries (no `bbox`, wrong length): skipped, as
  above — never thrown.
- A role disappearing mid-session resets that event's flags to `false`
  across all tracked humans on the very next call (see Event rules).
- Ambiguous track matches (two current boxes equally near one previous
  track) resolve by processing current boxes in array order, greedy
  first-claim — deterministic, documented as a simplification, not a bug
  to fix later.
- `trackEvents` never reads `config.zones` for a role that isn't in
  `config.roles` (defensive, but should be unreachable given sub-project
  A's own validation already rejects a zone whose role isn't configured).

## Testing

DOM-bound code (the rendering, pulse bookkeeping, HTML/CSS wiring in
`camera.js`/`admin.js`/the two HTML files) has no automated test, same as
sub-project A — verified by `node --check` plus a manual or HTTP-level
checklist.

`detect.js`'s new pure logic is different: it's real branching logic
(edge-triggers, hysteresis, matching) worth a real check, and it's pure
enough to actually get one without a framework. `detect.test.js` is a
single plain script using Node's built-in `assert` (no test runner, no
new dependency — consistent with "no JS test harness" meaning no
*framework*, not no verification), run via `node
cactus/playground/detect.test.js`, covering:

- Movement fires once on the transition to moving, stays quiet while
  continuing to move, re-arms after a frame with no significant delta.
- Falling fires once crossing below `FALL_RATIO_THRESHOLD`, stays quiet
  while down, re-arms only above `UPRIGHT_RATIO_THRESHOLD`, and a ratio
  sitting in the hysteresis band between the two holds the prior state
  (no flicker).
- Getting up from bed fires only on zone-exit, not zone-entry, and only
  when both `human` and `bed` roles and a `bed` zone exist.
- Holding a knife fires once when a knife-role box comes within
  `KNIFE_PROXIMITY_THRESHOLD`, stays quiet while it remains close, re-arms
  once it moves away.
- Each event is a no-op (never appears in `events`) when its required
  role(s) are absent from `config.roles` — and a role's disappearance
  resets that event's flags rather than leaving stale state.
- A human leaving frame and a different human later appearing gets a new
  `trackId`, not a false transition carried over from the old one.

## Alternatives considered

**MediaPipe Pose (skeleton keypoints).** Rejected for this sub-project:
it's a demo, not a safety-critical monitor, so the lower accuracy of
bbox-geometry heuristics (e.g. bending over can look like a fall) is an
acceptable trade against adding a new Python dependency, a model
download, and extra per-frame latency. Worth revisiting if this ever
needs real posture discrimination rather than "good enough for a demo."

## Out of scope (future spec)

- WhatsApp and email alert delivery (sub-project C) — this sub-project's
  `events` output is exactly what that later spec will consume.
- MediaPipe Pose or any other new model (see Alternatives Considered).
- True multi-person re-identification across occlusion/crossing paths.
- Multiple camera feeds/rooms.
