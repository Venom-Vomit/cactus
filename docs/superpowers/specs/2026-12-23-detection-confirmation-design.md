# Detection Confirmation Gate — Design

Sub-project D, building on sub-project B
(`docs/superpowers/specs/2026-12-19-event-detection-design.md`, the
`trackEvents` engine) and reusing sub-project A/B's shared-logic-plus-
page-local-rendering split. Separately, that engine's falling-detection
heuristic was hardened (commit `bb985a2`, requiring 3 consecutive
low-aspect-ratio frames instead of one) after it fired on a single noisy
frame — unrelated bugfix, already shipped before this spec, but this gate
sits directly in front of that fixed behavior and must not regress it
(see Testing).

## Goal

Today, any object whose model-given name matches a configured role
(human, bed, knife, or a custom role) is instantly treated as a real
detection — fed straight into `trackEvents`, eligible to fire
movement/falling/bed/knife events and trigger alerts/email. A keyword
match (`roleFor`'s case-insensitive substring match) can be wrong — e.g.
the model calls something "woman" when the role list only meant to
catch "human", or misnames an object as "knife". This sub-project adds a
confirmation step: a newly-detected instance of *any* role must be
explicitly confirmed by the admin, on either page, before it's allowed
to participate in event detection or alerting. Until confirmed (or if
rejected), it's still visible on screen as a normal box — just inert for
alerting purposes.

Confirming a detection is itself worth a visible record: the moment a
track is confirmed, an `"<Role> identified"` entry (e.g. "Human
identified") appears in the same on-screen alert list the existing
movement/falling/bed/knife alerts already use, on both pages — so the
admin has one place showing everything that's happened: identifications
alongside the events those identified objects later trigger. This entry
is purely visible — it does not send an email (unlike movement/falling/
danger), since confirming happens routinely and would otherwise spam
the inbox on every new person or object.

## Where this runs

Same split as sub-project B: the gate itself is a pure function living in
the already-shared `cactus/playground/detect.js`, next to `trackEvents`
(not a new file — this project keeps all shared pure tracking logic in
one place; `detect.test.js` already loads from it). `camera.js` and
`admin.js` each keep a page-local `gateState` variable and a small
page-local "Needs confirmation" list, the same division of labor as the
alert list and pulse bookkeeping in sub-project B.

## Approach: a filter in front of `trackEvents`, not a change to it

Two ways to add this were considered (see Alternatives Considered for
the rejected one). The chosen approach adds a new filtering stage that
runs *before* `trackEvents`, and changes nothing inside `trackEvents`
itself:

```text
objects (raw, from /describe)
    |
    v
gateObjects(objects, config, gateState)   <- new
    |
    v
objectsForEvents (same array, pending/rejected entries' .name blanked)
    |
    v
trackEvents(objectsForEvents, config, eventState)   <- unchanged
```

`trackEvents` has no idea the gate exists. It receives an object list
where unconfirmed detections simply don't carry a name that matches any
role — indistinguishable, from its point of view, from an object the
model didn't recognize at all. This means every existing `trackEvents`
test and behavior (edge-triggering, the falling hysteresis + 3-frame
streak, bed zone exit, knife proximity, role-removal reset, track
identity) is exercised exactly as before and needs zero changes.

The box overlay (the actual `<div class="obj-box">` drawn per frame)
keeps using the original, unfiltered `objects` — a pending or rejected
object still looks normal on screen, boxed and labeled. Only its
eligibility to generate events is gated.

## Tracking approach

The gate needs its own notion of "the same object across frames,"
independent of (and simpler than) `trackEvents`'s human-only tracking,
because it has to cover every role, not just human:

- Every object whose name matches *any* configured role (via the
  existing `roleFor`) is matched to the closest previous-frame gate
  track by centroid distance, within `TRACK_MATCH_THRESHOLD` — the same
  constant and nearest-first greedy matching `trackEvents` already uses
  for humans, reused rather than re-tuned.
- No match within the threshold → a new gate track starts, status
  `"pending"`, a fresh `trackId` (its own counter, a separate ID space
  from `trackEvents`'s human `trackId`s — the two layers don't need to
  agree on numbering, they're independent).
- A previous gate track with no current-frame match is dropped — same
  "leaving frame drops identity" rule as sub-project B's human tracking.
  A rejected object leaving and a same-role object later entering is a
  brand new track, status `"pending"` again, not tainted by the old
  rejection.

Each gate track carries:

```js
{
  trackId: 3,
  role: "human",
  centroid: [cx, cy],
  status: "pending",   // "pending" | "confirmed" | "rejected"
  announced: false,    // has its "<Role> identified" event already fired?
}
```

## `gateObjects` — the pure function

```js
// objects: this frame's detected objects (same shape passed to trackEvents)
// config: {roles, zones} as already used elsewhere
// gateState: the previous call's returned `gateState`, or {tracks: []} to start
// returns: { gateState, objectsForEvents, pending, events }
function gateObjects(objects, config, gateState) { ... }
```

- `gateState` — pass straight back in as the next call's `gateState`.
  Shape: `{tracks: [...]}` as above.
- `objectsForEvents` — same length and order as `objects`. Any entry
  whose current gate track status is `"pending"` or `"rejected"` has its
  `.name` replaced with `""` (so `roleFor` can't match it downstream);
  everything else (no role match at all, or status `"confirmed"`) passes
  through unchanged.
- `pending` — array of `{trackId, role}`, one entry per gate track
  currently `"pending"` and visible this frame — what the UI needs to
  render "Needs confirmation" rows right now. A track that's `"pending"`
  but didn't appear this frame (temporarily undetected) is omitted, same
  logic as a dropped track — it'll either reappear and show up again, or
  get dropped from `gateState` entirely next frame.
- `events` — array of `{type: "identified", message: "<Role> identified"}`
  (role capitalized, e.g. `"Human identified"`), one entry per gate track
  that is `"confirmed"` this frame but whose `announced` flag wasn't set
  yet. Edge-triggered the same way every `trackEvents` event is: fires
  once, on the first `gateObjects` call after `confirmTrack` flips the
  status (confirmation happens asynchronously, outside any frame loop, in
  response to a UI click — the next frame is what notices the change and
  reports it). `gateObjects` sets `announced = true` on that track the
  same call it fires the event, so it never repeats.

## `confirmTrack` / `rejectTrack`

```js
function confirmTrack(gateState, trackId) { ... }  // -> gateState, that track's status -> "confirmed"
function rejectTrack(gateState, trackId) { ... }    // -> gateState, that track's status -> "rejected"
```

Both are simple, pure state updates: find the track by `trackId`, set its
`status`, return a new `gateState`. A `trackId` that no longer exists
(the object left frame between the prompt rendering and the click) is a
no-op — nothing to update, nothing to throw.

## Rendering (page-local, in `camera.js` and `admin.js`)

Each page:

- Keeps a `gateState` variable alongside the existing `eventState`,
  reset to `{tracks: []}` on camera stop (same lifecycle as `eventState`
  and `prevIds`).
- Calls `gateObjects(objects, config, gateState)` once per frame, before
  `trackEvents`, and passes `objectsForEvents` (not the raw `objects`)
  into `trackEvents`.
- Renders `pending` into the `#confirmList` panel by a full redraw each
  frame: exactly one row per currently-pending `trackId`, e.g. "Human
  detected" with inline **Confirm** and **Reject** buttons (reusing the
  existing `side-item` row style). Unlike `#alertList` (an append-only,
  capped history of past events), this list always reflects the current
  set of open prompts — a still-unanswered track keeps showing its one
  row, frame after frame, until confirmed or rejected; it never
  duplicates or stacks.
- The box-drawing loop is untouched — it still iterates the original
  `objects`.
- Feeds `gated.events` into the same `#alertList` the existing
  movement/falling/bed/knife alerts use, via the existing `renderAlert`
  helper — but calls it directly, not through `sendAlert`, since
  `sendAlert` is what posts to `/alert` and triggers email. An
  `"identified"` entry is on-screen only, same row style and position as
  every other alert type (reusing `renderAlert`'s existing type-colored
  `alert-<type>` class — `alert-identified` needs one new CSS rule,
  since `alert-movement`/`alert-falling`/`alert-danger` already exist but
  nothing does yet for a type that isn't movement/falling/danger).

## File structure

- Modify `cactus/playground/detect.js`: add `gateObjects`, `confirmTrack`,
  `rejectTrack`, and their shared private matching helper (extracted
  from the inline matching code `trackEvents` already has, so both use
  one implementation instead of two copies of the same nearest-centroid
  logic).
- Modify `cactus/playground/detect.test.js`: see Testing.
- Modify `cactus/playground/camera.js`: `gateState`, per-frame
  `gateObjects` call ahead of `trackEvents`, `#confirmList` rendering,
  reset on stop.
- Modify `cactus/playground/camera.html`: add the `#confirmList`
  container, labeled "Needs confirmation", placed above the existing
  `#alertList`.
- Modify `cactus/playground/admin.js`: same integration as `camera.js`.
- Modify `cactus/playground/admin.html`: add the `#confirmList`
  container in the admin panel, above the existing `#alertList`.
- Modify `cactus/playground/camera.css`: `.confirm-row` button styling
  and `.side-item.alert-identified` border color (shared, same reuse
  pattern as `.alert-email-status` living in `camera.css` and being
  linked from `admin.html` too).

## Error handling

- `confirmTrack`/`rejectTrack` on an unknown `trackId`: no-op, returns
  `gateState` unchanged — never throws (the object may have left frame
  between render and click, an expected race, not an error).
- A role disappearing from `config.roles` mid-session: objects of that
  role stop matching in `roleFor` and so stop appearing in `gateObjects`
  at all (same as any unrecognized object) — their gate tracks get
  dropped like any other out-of-frame object. No special-case needed
  beyond what "stops matching" already causes.
- Malformed objects (no `bbox` or wrong length): `roleFor` only needs
  `.name`, so a malformed-but-named object can still get a gate track;
  it's `trackEvents` that already skips bbox-less entries safely
  downstream (unchanged, existing behavior).

## Testing

`gateObjects`/`confirmTrack`/`rejectTrack` are pure, so they get
`assert`-based tests in `detect.test.js`, same style and file as the
existing `trackEvents` tests:

- A new role-matched object starts `"pending"`; feeding it through
  `trackEvents` (via `objectsForEvents`) across several frames of real
  movement never produces a `movement` event.
- Same setup, but held at a low aspect ratio for 3+ frames: no `falling`
  event either, proving the gate blocks the already-fixed streak logic
  too, not just the simple cases.
- After `confirmTrack`, the next frame's movement fires `movement`
  through `trackEvents` exactly as sub-project B's own
  `testMovementFiresOnceAndRearms` proves for the un-gated engine —
  confirming composition, not just isolated gate behavior.
- After `confirmTrack`, 3 consecutive low-ratio frames fire `falling`,
  matching `testFallingRequiresConsecutiveFrames`'s contract.
- After `rejectTrack`, movement and falling conditions across many
  frames never fire anything.
- A bed-zone exit and a knife-proximity event each stay silent while
  pending and fire normally once confirmed — proving the gate isn't
  human-only.
- A rejected track leaving frame and a new same-role object appearing
  later gets its own fresh `"pending"` entry, independent of the old
  rejection.
- Two simultaneous new detections of different roles in the same frame
  each get their own independent pending entry with distinct `trackId`s.
- `confirmTrack` on a pending human track produces no `events` on the
  same call (pure state update only); the *next* `gateObjects` call for
  that track fires exactly one `{type: "identified", message: "Human
  identified"}`, and the call after that fires nothing more for it
  (the `announced` flag holds).
- `rejectTrack` never produces an `"identified"` event, no matter how
  many subsequent frames that track is visible.
- Confirming a bed or knife track produces `"Bed identified"` /
  `"Knife identified"` respectively — proving the message isn't
  hardcoded to "Human".

All existing `trackEvents` tests continue to pass unmodified — nothing
about this sub-project should require touching them, since `trackEvents`
itself doesn't change (see Approach).

DOM-bound rendering (`#confirmList`, the Confirm/Reject buttons, HTML/CSS
wiring) has no automated test, same as every prior sub-project —
verified by `node --check` plus a manual/HTTP-level checklist.

## Alternatives considered

**Generalize `trackEvents` itself to carry confirmation status inside its
own state**, rather than a separate filtering stage. Rejected: it would
mean rewriting the core of a module that's already working and already
tested, mixing "is this a real detection" bookkeeping into the same
state machine as "has this already fired," for no behavioral gain over
keeping them as two small, independently testable pieces. The chosen
filter-in-front approach gets the same end result with zero risk to
`trackEvents`'s existing, proven logic.

## Out of scope (future work)

- Persisting a track's confirmed/rejected status across it leaving and
  re-entering frame (today: leaving frame always drops the gate track,
  so a re-entry always re-prompts, even for something confirmed moments
  ago). Acceptable for a single-room demo; would need real
  re-identification to do better, which sub-project B already punted on
  for the same reason.
- Any UI for bulk-confirming or auto-confirming after N sightings —
  every new track prompts individually, no auto-approval shortcut.
- Confirmation state surviving a server/page restart (both `gateState`
  and `eventState` are in-memory only, same lifecycle as everything else
  `camera.js`/`admin.js` already keep client-side).
