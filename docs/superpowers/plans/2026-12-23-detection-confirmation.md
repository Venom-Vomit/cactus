# Detection Confirmation Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Require an admin Yes/No confirmation for every newly-detected human/bed/knife/other-role object, on both camera.html and admin.html, before it can trigger movement/falling/bed/knife events or alerts — with a visible "<Role> identified" log entry the moment it's confirmed.

**Architecture:** A new pure filtering stage, `gateObjects`, lives in the already-shared `cactus/playground/detect.js` next to `trackEvents`. It does its own lightweight per-role nearest-centroid tracking (reusing a matching helper extracted from `trackEvents`'s existing human-tracking) and runs *before* `trackEvents`: unconfirmed detections have their name blanked so the existing, unmodified `trackEvents` never sees them. `camera.js`/`admin.js` each keep a `gateState` alongside their existing `eventState`, render a small "Needs confirmation" list with inline Confirm/Reject buttons, and feed "<Role> identified" events into the existing `#alertList`.

**Tech Stack:** Vanilla ES5 JS (matches `detect.js`/`camera.js`/`admin.js` style exactly — `var`, no arrow functions, no `Object.assign`), plain Node `assert` tests (no framework, matches `detect.test.js`).

Spec: `docs/superpowers/specs/2026-12-23-detection-confirmation-design.md`

## Global Constraints

- `gateObjects` reuses `TRACK_MATCH_THRESHOLD` (0.2) for its own matching — no new tunable threshold.
- `gateObjects`'s `trackId` space is independent of `trackEvents`'s human `trackId` space (separate counters).
- A gate track not seen in the current frame is dropped — same "leaving frame drops identity" rule as `trackEvents`'s human tracking. A rejected track leaving and a same-role object entering later is a brand-new track (fresh `"pending"`), never inheriting the old rejection.
- `objectsForEvents` blanks `.name` (to `""`) for any `"pending"` or `"rejected"` entry; everything else (no role match, or `"confirmed"`) passes through unchanged. `trackEvents` itself is never modified in behavior — only the matching-helper extraction touches its code, and that is behavior-preserving (covered by its own existing tests).
- `"identified"` events (`{type: "identified", message: "<Role> identified"}`, role capitalized) fire exactly once per track, on the first `gateObjects` call after `confirmTrack` — never from `confirmTrack`/`rejectTrack` themselves (those are synchronous pure state updates with no `events` output), and never for a rejected track.
- `"identified"` entries render in the same `#alertList` as movement/falling/bed/knife alerts, via `renderAlert` directly — **not** through `sendAlert`, so they never trigger an email POST to `/alert`.
- Box overlay rendering (`obj-box`/`obj-tag`) always uses the original, unfiltered `objects` — pending/rejected detections still look normal on screen.
- `confirmTrack`/`rejectTrack` on an unknown `trackId` (object left frame) is a no-op, never throws.

---

### Task 1: `detect.js` — matching-helper extraction + `gateObjects`/`confirmTrack`/`rejectTrack`

**Files:**
- Modify: `cactus/playground/detect.js`
- Modify: `cactus/playground/detect.test.js`

**Interfaces:**
- Produces (consumed by Task 2 and Task 3): `gateObjects(objects, config, gateState) -> {gateState, objectsForEvents, pending, events}`, `confirmTrack(gateState, trackId) -> gateState`, `rejectTrack(gateState, trackId) -> gateState`.

- [ ] **Step 1: Write the failing tests**

Append to `cactus/playground/detect.test.js`, right before the final `testMovementFiresOnceAndRearms();` call block (i.e. before the block of function calls at the bottom of the file):

```js
function bed(box) { return { name: "bed", bbox: box }; }

function testGateBlocksEventsWhilePending() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var gateState = { tracks: [] };
  var eventState = { humans: [] };
  var boxA = [0.1, 0.1, 0.2, 0.4];
  var boxB = [0.2, 0.1, 0.3, 0.4];

  var g1 = gateObjects([human(boxA)], config, gateState);
  assert.strictEqual(g1.pending.length, 1, "new human starts pending");
  assert.strictEqual(g1.pending[0].role, "human");
  assert.deepStrictEqual(g1.events, [], "no identified event while pending");
  gateState = g1.gateState;
  var t1 = trackEvents(g1.objectsForEvents, config, eventState);
  assert.deepStrictEqual(t1.events, [], "pending object produces no events on first sighting");
  eventState = t1.state;

  var g2 = gateObjects([human(boxB)], config, gateState);
  gateState = g2.gateState;
  var t2 = trackEvents(g2.objectsForEvents, config, eventState);
  assert.deepStrictEqual(t2.events, [], "movement while still pending must not fire");

  console.log("testGateBlocksEventsWhilePending passed");
}

function testConfirmedTrackUnlocksMovementAndIdentifiedEventFiresOnce() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var gateState = { tracks: [] };
  var eventState = { humans: [] };
  var boxA = [0.1, 0.1, 0.2, 0.4];
  var boxB = [0.2, 0.1, 0.3, 0.4];

  var g1 = gateObjects([human(boxA)], config, gateState);
  var trackId = g1.pending[0].trackId;
  gateState = confirmTrack(g1.gateState, trackId);
  eventState = trackEvents(g1.objectsForEvents, config, eventState).state;

  var g2 = gateObjects([human(boxA)], config, gateState);
  assert.deepStrictEqual(g2.events, [{ type: "identified", message: "Human identified" }],
    "fires once right after confirmation");
  assert.deepStrictEqual(g2.pending, [], "confirmed track is no longer pending");
  gateState = g2.gateState;
  eventState = trackEvents(g2.objectsForEvents, config, eventState).state;

  var g3 = gateObjects([human(boxA)], config, gateState);
  assert.deepStrictEqual(g3.events, [], "identified event does not repeat");
  gateState = g3.gateState;
  eventState = trackEvents(g3.objectsForEvents, config, eventState).state;

  var g4 = gateObjects([human(boxB)], config, gateState);
  var t4 = trackEvents(g4.objectsForEvents, config, eventState);
  assert.deepStrictEqual(t4.events, [{ type: "movement", message: "Movement detected" }],
    "movement fires once the track is confirmed");

  console.log("testConfirmedTrackUnlocksMovementAndIdentifiedEventFiresOnce passed");
}

function testConfirmedTrackUnlocksFallingWithTheStreakFix() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var gateState = { tracks: [] };
  var eventState = { humans: [] };
  var upright = [0.45, 0.3, 0.55, 0.7];
  var fallen = [0.3, 0.45, 0.7, 0.55];

  var g1 = gateObjects([human(upright)], config, gateState);
  var trackId = g1.pending[0].trackId;
  gateState = confirmTrack(g1.gateState, trackId);
  eventState = trackEvents(g1.objectsForEvents, config, eventState).state;

  var g2 = gateObjects([human(upright)], config, gateState);
  gateState = g2.gateState;
  eventState = trackEvents(g2.objectsForEvents, config, eventState).state;

  var lastEvents = null;
  [fallen, fallen, fallen].forEach(function (box) {
    var g = gateObjects([human(box)], config, gateState);
    gateState = g.gateState;
    var t = trackEvents(g.objectsForEvents, config, eventState);
    eventState = t.state;
    lastEvents = t.events;
  });
  assert.deepStrictEqual(lastEvents, [{ type: "falling", message: "Falling down detected" }],
    "falling fires once 3 consecutive confirmed low-ratio frames are seen");

  console.log("testConfirmedTrackUnlocksFallingWithTheStreakFix passed");
}

function testRejectedTrackNeverFiresMovementFallingOrIdentified() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var gateState = { tracks: [] };
  var eventState = { humans: [] };
  var boxA = [0.1, 0.1, 0.2, 0.4];
  var boxB = [0.2, 0.1, 0.3, 0.4];
  var fallen = [0.3, 0.45, 0.7, 0.55];

  var g1 = gateObjects([human(boxA)], config, gateState);
  var trackId = g1.pending[0].trackId;
  gateState = rejectTrack(g1.gateState, trackId);
  eventState = trackEvents(g1.objectsForEvents, config, eventState).state;

  var allEvents = [];
  var allGateEvents = [];
  [boxB, boxA, boxB, fallen, fallen, fallen].forEach(function (box) {
    var g = gateObjects([human(box)], config, gateState);
    gateState = g.gateState;
    allGateEvents = allGateEvents.concat(g.events);
    var t = trackEvents(g.objectsForEvents, config, eventState);
    eventState = t.state;
    allEvents = allEvents.concat(t.events);
  });
  assert.deepStrictEqual(allEvents, [], "a rejected track never fires movement or falling");
  assert.deepStrictEqual(allGateEvents, [], "a rejected track never fires an identified event");

  console.log("testRejectedTrackNeverFiresMovementFallingOrIdentified passed");
}

function testRejectedTrackLeavingGetsFreshPendingOnReentry() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var gateState = { tracks: [] };
  var box = [0.1, 0.1, 0.2, 0.4];

  var g1 = gateObjects([human(box)], config, gateState);
  var rejectedId = g1.pending[0].trackId;
  gateState = rejectTrack(g1.gateState, rejectedId);

  var g2 = gateObjects([], config, gateState);
  assert.deepStrictEqual(g2.gateState.tracks, [], "a track not seen this frame is dropped");
  gateState = g2.gateState;

  var g3 = gateObjects([human(box)], config, gateState);
  assert.strictEqual(g3.pending.length, 1, "re-entry gets a fresh pending entry");
  assert.notStrictEqual(g3.pending[0].trackId, rejectedId, "not the same identity as the rejected one");

  console.log("testRejectedTrackLeavingGetsFreshPendingOnReentry passed");
}

function testSimultaneousDifferentRolesGetDistinctPendingEntries() {
  var config = { roles: { human: ["person"], knife: ["knife"] }, zones: [] };
  var gateState = { tracks: [] };

  var g1 = gateObjects([human([0.1, 0.1, 0.2, 0.4]), knife([0.6, 0.6, 0.65, 0.65])], config, gateState);
  assert.strictEqual(g1.pending.length, 2, "both get a pending entry");
  assert.notStrictEqual(g1.pending[0].trackId, g1.pending[1].trackId, "distinct identities");
  var roles = g1.pending.map(function (p) { return p.role; }).sort();
  assert.deepStrictEqual(roles, ["human", "knife"]);

  console.log("testSimultaneousDifferentRolesGetDistinctPendingEntries passed");
}

function testIdentifiedMessageUsesTheMatchedRole() {
  var config = { roles: { human: ["person"], bed: ["bed"], knife: ["knife"] }, zones: [] };
  var gateState = { tracks: [] };
  var bedBox = [0.1, 0.1, 0.5, 0.5];
  var knifeBox = [0.6, 0.6, 0.65, 0.65];

  var g1 = gateObjects([bed(bedBox), knife(knifeBox)], config, gateState);
  gateState = confirmTrack(g1.gateState, g1.pending[0].trackId);
  gateState = confirmTrack(gateState, g1.pending[1].trackId);

  var g2 = gateObjects([bed(bedBox), knife(knifeBox)], config, gateState);
  var messages = g2.events.map(function (e) { return e.message; }).sort();
  assert.deepStrictEqual(messages, ["Bed identified", "Knife identified"]);

  console.log("testIdentifiedMessageUsesTheMatchedRole passed");
}
```

Then, in the final block of function calls at the bottom of the file, add these calls right before the closing `console.log("All detect.test.js checks passed");` line:

```js
testGateBlocksEventsWhilePending();
testConfirmedTrackUnlocksMovementAndIdentifiedEventFiresOnce();
testConfirmedTrackUnlocksFallingWithTheStreakFix();
testRejectedTrackNeverFiresMovementFallingOrIdentified();
testRejectedTrackLeavingGetsFreshPendingOnReentry();
testSimultaneousDifferentRolesGetDistinctPendingEntries();
testIdentifiedMessageUsesTheMatchedRole();
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node cactus/playground/detect.test.js`
Expected: `ReferenceError: gateObjects is not defined` (or similar) — none of the new functions exist yet. All pre-existing tests before it still print "passed".

- [ ] **Step 3: Extract the matching helper and add the gate functions**

Replace, in `cactus/playground/detect.js`:

```js
function _dist(a, b) {
  var dx = a[0] - b[0], dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy);
}
```

with:

```js
function _dist(a, b) {
  var dx = a[0] - b[0], dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy);
}

// Nearest-centroid match against `unclaimed` (mutated: the matched entry
// is removed). Returns the matched entry, or null if nothing is within
// TRACK_MATCH_THRESHOLD.
function _matchNearest(unclaimed, centroid) {
  var bestIndex = -1, bestDist = Infinity;
  unclaimed.forEach(function (prev, i) {
    var d = _dist(centroid, prev.centroid);
    if (d < bestDist) { bestDist = d; bestIndex = i; }
  });
  if (bestIndex === -1 || bestDist > TRACK_MATCH_THRESHOLD) return null;
  return unclaimed.splice(bestIndex, 1)[0];
}
```

Replace, in `cactus/playground/detect.js`:

```js
  humanEntries.forEach(function (entry) {
    var box = entry.box;
    var centroid = _centroid(box);
    var bestIndex = -1, bestDist = Infinity;
    unclaimed.forEach(function (prev, i) {
      var d = _dist(centroid, prev.centroid);
      if (d < bestDist) { bestDist = d; bestIndex = i; }
    });
    var prev = (bestIndex !== -1 && bestDist <= TRACK_MATCH_THRESHOLD) ? unclaimed.splice(bestIndex, 1)[0] : null;
    var trackId = prev ? prev.trackId : _nextTrackId++;
```

with:

```js
  humanEntries.forEach(function (entry) {
    var box = entry.box;
    var centroid = _centroid(box);
    var prev = _matchNearest(unclaimed, centroid);
    var trackId = prev ? prev.trackId : _nextTrackId++;
```

Replace, in `cactus/playground/detect.js`:

```js
function pulseSeverity(type) { return { danger: 3, falling: 2, movement: 1 }[type] || 0; }
```

with:

```js
// --- Detection confirmation gate (sub-project D) ---
// Sits in front of trackEvents: a newly-seen role match starts "pending"
// and is hidden from trackEvents (name blanked) until confirmTrack is
// called. trackEvents never knows this gate exists.
var _nextGateTrackId = 1;

function _capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function _blankName(o) {
  var copy = {};
  for (var k in o) { if (o.hasOwnProperty(k)) copy[k] = o[k]; }
  copy.name = "";
  return copy;
}

function _setGateStatus(gateState, trackId, status) {
  var tracks = ((gateState && gateState.tracks) || []).map(function (t) {
    if (t.trackId !== trackId) return t;
    return { trackId: t.trackId, role: t.role, centroid: t.centroid, status: status, announced: t.announced };
  });
  return { tracks: tracks };
}

function confirmTrack(gateState, trackId) { return _setGateStatus(gateState, trackId, "confirmed"); }
function rejectTrack(gateState, trackId) { return _setGateStatus(gateState, trackId, "rejected"); }

// objects: this frame's detected objects (same shape passed to trackEvents).
// config: {roles, zones} as already used elsewhere.
// gateState: the previous call's returned `gateState`, or {tracks: []} to start.
// Returns {gateState, objectsForEvents, pending, events}:
//   objectsForEvents - same length/order as `objects`; pending/rejected
//     role matches have their name blanked so trackEvents never sees them.
//   pending - [{trackId, role}] for tracks awaiting a Yes/No answer now.
//   events  - [{type: "identified", message}], once per track the frame
//     it's first seen as confirmed.
function gateObjects(objects, config, gateState) {
  var prevTracks = (gateState && gateState.tracks) || [];
  var unclaimed = prevTracks.slice();
  var updatedTracks = [];
  var pending = [];
  var events = [];
  var objectsForEvents = objects.slice();

  objects.forEach(function (o, i) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    if (!role) return;

    var centroid = _centroid(o.bbox);
    var prev = _matchNearest(unclaimed, centroid);
    var trackId = prev ? prev.trackId : _nextGateTrackId++;
    var status = prev ? prev.status : "pending";
    var announced = prev ? prev.announced : false;

    if (status === "confirmed" && !announced) {
      events.push({ type: "identified", message: _capitalize(role) + " identified" });
      announced = true;
    }
    if (status !== "confirmed") {
      objectsForEvents[i] = _blankName(o);
    }
    if (status === "pending") {
      pending.push({ trackId: trackId, role: role });
    }
    updatedTracks.push({ trackId: trackId, role: role, centroid: centroid, status: status, announced: announced });
  });

  return { gateState: { tracks: updatedTracks }, objectsForEvents: objectsForEvents, pending: pending, events: events };
}

function pulseSeverity(type) { return { danger: 3, falling: 2, movement: 1 }[type] || 0; }
```

Replace, in `cactus/playground/detect.js`:

```js
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    trackEvents: trackEvents,
    pulseSeverity: pulseSeverity,
    applyPulseUpdates: applyPulseUpdates,
    pulseClassFor: pulseClassFor,
    TRACK_MATCH_THRESHOLD: TRACK_MATCH_THRESHOLD,
    MOVEMENT_THRESHOLD: MOVEMENT_THRESHOLD,
    FALL_RATIO_THRESHOLD: FALL_RATIO_THRESHOLD,
    UPRIGHT_RATIO_THRESHOLD: UPRIGHT_RATIO_THRESHOLD,
    KNIFE_PROXIMITY_THRESHOLD: KNIFE_PROXIMITY_THRESHOLD,
    PULSE_DURATION_MS: PULSE_DURATION_MS,
  };
}
```

with:

```js
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    trackEvents: trackEvents,
    gateObjects: gateObjects,
    confirmTrack: confirmTrack,
    rejectTrack: rejectTrack,
    pulseSeverity: pulseSeverity,
    applyPulseUpdates: applyPulseUpdates,
    pulseClassFor: pulseClassFor,
    TRACK_MATCH_THRESHOLD: TRACK_MATCH_THRESHOLD,
    MOVEMENT_THRESHOLD: MOVEMENT_THRESHOLD,
    FALL_RATIO_THRESHOLD: FALL_RATIO_THRESHOLD,
    UPRIGHT_RATIO_THRESHOLD: UPRIGHT_RATIO_THRESHOLD,
    KNIFE_PROXIMITY_THRESHOLD: KNIFE_PROXIMITY_THRESHOLD,
    PULSE_DURATION_MS: PULSE_DURATION_MS,
  };
}
```

Also update `detect.test.js`'s destructuring at the top — replace:

```js
var detect = require("./detect.js");
var trackEvents = detect.trackEvents;
```

with:

```js
var detect = require("./detect.js");
var trackEvents = detect.trackEvents;
var gateObjects = detect.gateObjects;
var confirmTrack = detect.confirmTrack;
var rejectTrack = detect.rejectTrack;
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `node cactus/playground/detect.test.js`
Expected: every test prints "passed", ending with "All detect.test.js checks passed" — the pre-existing tests (unaffected by the matching-helper extraction) plus all 7 new ones.

- [ ] **Step 5: Syntax check**

Run: `node --check cactus/playground/detect.js`
Expected: no output (success).

- [ ] **Step 6: Commit**

```bash
git add cactus/playground/detect.js cactus/playground/detect.test.js
git commit -m "Add a confirmation gate in front of the event-detection engine"
```

---

### Task 2: Wire the gate into `camera.js` + `camera.html` + `camera.css`

**Files:**
- Modify: `cactus/playground/camera.js`
- Modify: `cactus/playground/camera.html`
- Modify: `cactus/playground/camera.css`

**Interfaces:**
- Consumes: `gateObjects`, `confirmTrack`, `rejectTrack` from Task 1.
- Produces: nothing consumed elsewhere — self-contained UI wiring for one page.

- [ ] **Step 1: Add the `#confirmList` container to `camera.html`**

Replace, in `cactus/playground/camera.html`:

```html
      <p class="hint" id="hint">Grabs a frame, describes it, then grabs the next - as fast as the model runs.</p>
      <label class="panel-label">Alerts</label>
      <div class="side-list" id="alertList"></div>
```

with:

```html
      <p class="hint" id="hint">Grabs a frame, describes it, then grabs the next - as fast as the model runs.</p>
      <label class="panel-label">Needs confirmation</label>
      <div class="side-list" id="confirmList"></div>
      <label class="panel-label">Alerts</label>
      <div class="side-list" id="alertList"></div>
```

- [ ] **Step 2: Wire the gate into `camera.js`**

Replace:

```js
var alertList = document.getElementById("alertList");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var prevIds = new Set();
var config = { roles: {}, zones: [] };
var eventState = { humans: [] };
var activePulses = {};
var MAX_ALERTS = 10;
```

with:

```js
var alertList = document.getElementById("alertList");
var confirmList = document.getElementById("confirmList");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var prevIds = new Set();
var config = { roles: {}, zones: [] };
var eventState = { humans: [] };
var gateState = { tracks: [] };
var activePulses = {};
var MAX_ALERTS = 10;
```

Replace:

```js
function renderAlert(evt) {
  var row = el("div", "side-item alert-" + evt.type, new Date().toLocaleTimeString() + " - " + evt.message);
  alertList.insertBefore(row, alertList.firstChild);
  while (alertList.children.length > MAX_ALERTS) {
    alertList.removeChild(alertList.lastChild);
  }
  return row;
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

function renderConfirmRows(pending) {
  confirmList.innerHTML = "";
  pending.forEach(function (p) {
    var row = el("div", "side-item confirm-row");
    row.appendChild(el("span", "", capitalize(p.role) + " detected"));
    var confirmBtn = el("button", "btn-primary confirm-btn", "Confirm");
    confirmBtn.addEventListener("click", function () { gateState = confirmTrack(gateState, p.trackId); });
    var rejectBtn = el("button", "btn-ghost confirm-btn", "Reject");
    rejectBtn.addEventListener("click", function () { gateState = rejectTrack(gateState, p.trackId); });
    row.appendChild(confirmBtn);
    row.appendChild(rejectBtn);
    confirmList.appendChild(row);
  });
}

function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
```

Replace:

```js
  var tracked = trackEvents(objects, config, eventState);
  eventState = tracked.state;
  var now = performance.now();
  tracked.events.forEach(sendAlert);
  applyPulseUpdates(activePulses, tracked.byIndex, now);
```

with:

```js
  var gated = gateObjects(objects, config, gateState);
  gateState = gated.gateState;
  renderConfirmRows(gated.pending);
  gated.events.forEach(renderAlert);

  var tracked = trackEvents(gated.objectsForEvents, config, eventState);
  eventState = tracked.state;
  var now = performance.now();
  tracked.events.forEach(sendAlert);
  applyPulseUpdates(activePulses, tracked.byIndex, now);
```

Replace:

```js
  prevIds = new Set();
  eventState = { humans: [] };
  activePulses = {};
});
```

with:

```js
  prevIds = new Set();
  eventState = { humans: [] };
  gateState = { tracks: [] };
  activePulses = {};
});
```

- [ ] **Step 3: Add CSS for the confirm-row buttons and the identified alert color**

Append to `cactus/playground/camera.css`:

```css

.confirm-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.confirm-btn { padding: 2px 8px; font-size: 11px; }
.side-item.alert-identified { border-left-color: #8b949e; }
```

- [ ] **Step 4: Verify syntax**

Run: `node --check cactus/playground/camera.js`
Expected: no output (success).

- [ ] **Step 5: Commit**

```bash
git add cactus/playground/camera.js cactus/playground/camera.html cactus/playground/camera.css
git commit -m "Gate camera.html detections behind an admin Confirm/Reject step"
```

---

### Task 3: Wire the gate into `admin.js` + `admin.html`

**Files:**
- Modify: `cactus/playground/admin.js`
- Modify: `cactus/playground/admin.html`

**Interfaces:**
- Consumes: `gateObjects`, `confirmTrack`, `rejectTrack` from Task 1.
- Produces: nothing consumed elsewhere — completes this feature.

No `admin.css` changes needed — `.confirm-row`/`.confirm-btn`/`.side-item.alert-identified` live in `camera.css`, already linked from `admin.html`, same reuse pattern every prior alert/zone style used.

- [ ] **Step 1: Add the `#confirmList` container to `admin.html`**

Replace, in `cactus/playground/admin.html`:

```html
      <label class="panel-label">Currently tagged</label>
      <div class="side-list" id="taggedList"></div>
      <label class="panel-label">Alerts</label>
      <div class="side-list" id="alertList"></div>
```

with:

```html
      <label class="panel-label">Currently tagged</label>
      <div class="side-list" id="taggedList"></div>
      <label class="panel-label">Needs confirmation</label>
      <div class="side-list" id="confirmList"></div>
      <label class="panel-label">Alerts</label>
      <div class="side-list" id="alertList"></div>
```

- [ ] **Step 2: Wire the gate into `admin.js`**

Replace:

```js
var taggedList = document.getElementById("taggedList");
var alertList = document.getElementById("alertList");
var saveBtn = document.getElementById("saveBtn");
var saveHint = document.getElementById("saveHint");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var drawingZone = false;
var dragStart = null;
var config = { roles: {}, zones: [] };
var eventState = { humans: [] };
var activePulses = {};
var MAX_ALERTS = 10;
```

with:

```js
var taggedList = document.getElementById("taggedList");
var confirmList = document.getElementById("confirmList");
var alertList = document.getElementById("alertList");
var saveBtn = document.getElementById("saveBtn");
var saveHint = document.getElementById("saveHint");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var drawingZone = false;
var dragStart = null;
var config = { roles: {}, zones: [] };
var eventState = { humans: [] };
var gateState = { tracks: [] };
var activePulses = {};
var MAX_ALERTS = 10;
```

Replace:

```js
function renderAlert(evt) {
  var row = el("div", "side-item alert-" + evt.type, new Date().toLocaleTimeString() + " - " + evt.message);
  alertList.insertBefore(row, alertList.firstChild);
  while (alertList.children.length > MAX_ALERTS) {
    alertList.removeChild(alertList.lastChild);
  }
  return row;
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

function renderConfirmRows(pending) {
  confirmList.innerHTML = "";
  pending.forEach(function (p) {
    var row = el("div", "side-item confirm-row");
    row.appendChild(el("span", "", capitalize(p.role) + " detected"));
    var confirmBtn = el("button", "btn-primary confirm-btn", "Confirm");
    confirmBtn.addEventListener("click", function () { gateState = confirmTrack(gateState, p.trackId); });
    var rejectBtn = el("button", "btn-ghost confirm-btn", "Reject");
    rejectBtn.addEventListener("click", function () { gateState = rejectTrack(gateState, p.trackId); });
    row.appendChild(confirmBtn);
    row.appendChild(rejectBtn);
    confirmList.appendChild(row);
  });
}
```

(`admin.js` already defines its own `capitalize(s)` function a few lines below — no need to add a second one here.)

Replace:

```js
  var tracked = trackEvents(objects, config, eventState);
  eventState = tracked.state;
  var now = performance.now();
  tracked.events.forEach(sendAlert);
  applyPulseUpdates(activePulses, tracked.byIndex, now);
```

with:

```js
  var gated = gateObjects(objects, config, gateState);
  gateState = gated.gateState;
  renderConfirmRows(gated.pending);
  gated.events.forEach(renderAlert);

  var tracked = trackEvents(gated.objectsForEvents, config, eventState);
  eventState = tracked.state;
  var now = performance.now();
  tracked.events.forEach(sendAlert);
  applyPulseUpdates(activePulses, tracked.byIndex, now);
```

Replace:

```js
  overlay.innerHTML = "";
  eventState = { humans: [] };
  activePulses = {};
});
```

with:

```js
  overlay.innerHTML = "";
  eventState = { humans: [] };
  gateState = { tracks: [] };
  activePulses = {};
});
```

- [ ] **Step 3: Verify syntax**

Run: `node --check cactus/playground/admin.js`
Expected: no output (success).

- [ ] **Step 4: Full regression check**

Run: `node cactus/playground/detect.test.js`
Expected: still "All detect.test.js checks passed" (this task touched no pure logic, but confirms nothing upstream broke).

- [ ] **Step 5: Manual verification**

1. Run `cactus mirage camera --port 7862`, open `http://127.0.0.1:7862/admin`.
2. Start the camera, let a person into frame — confirm a "Human detected" row appears under "Needs confirmation" with Confirm/Reject buttons, and the box is still drawn normally on screen.
3. Click Confirm — confirm the row disappears from "Needs confirmation" and an "... - Human identified" row appears under "Alerts".
4. Move around — confirm a "Movement detected" alert now fires (it would not have fired before confirming).
5. Open `http://127.0.0.1:7862` (camera.html) and repeat steps 2-4 there.
6. Trigger a new detection and click Reject instead — confirm no alert or identified row ever appears for it, even while it keeps moving in frame.

- [ ] **Step 6: Commit**

```bash
git add cactus/playground/admin.js cactus/playground/admin.html
git commit -m "Gate admin.html detections behind the same Confirm/Reject step"
```
