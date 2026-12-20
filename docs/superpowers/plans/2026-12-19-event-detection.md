# Event Detection Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Detect four events (movement, getting up from bed, falling down, holding a knife) from the box/role/zone data the admin-tagging feature already produces, and show them as on-screen alerts on both `camera.html` and `admin.html` — no new model, no new dependency.

**Architecture:** All tracking and rule logic lives in the shared `cactus/playground/detect.js` as pure functions (`trackEvents`, `pulseSeverity`, `applyPulseUpdates`, `pulseClassFor` — no DOM, no fetch). `camera.js` and `admin.js` each keep their own per-page state, call this shared logic every frame, and render whatever it returns using their own small page-local DOM code (same shared-logic/page-local-rendering split sub-project A used for zones).

**Tech Stack:** Vanilla ES5 `var`-based JS (existing pattern, no build step), Node's built-in `assert` module for the one piece of pure logic worth testing (no test framework added), plain CSS reusing sub-project A's existing `.obj-box`/`.side-item`/`obj-box-pulse` patterns.

Spec: `docs/superpowers/specs/2026-12-19-event-detection-design.md`

## Global Constraints

- All distances in `trackEvents` are fractions of the frame diagonal (max value √2 in normalized 0–1 space) — one shared unit for every threshold.
- Calibration constants (exact values, defined in `detect.js`): `TRACK_MATCH_THRESHOLD = 0.2`, `MOVEMENT_THRESHOLD = 0.03`, `FALL_RATIO_THRESHOLD = 1.0`, `UPRIGHT_RATIO_THRESHOLD = 1.3`, `KNIFE_PROXIMITY_THRESHOLD = 0.15`, `PULSE_DURATION_MS = 3000`.
- Each event only evaluates if its required role(s) exist in `config.roles`: movement → `human`; falling → `human`; getting up from bed → `human` + `bed` + at least one zone with `role: "bed"`; holding a knife → `human` + `knife`. A role disappearing mid-session resets that event's flags to `false` for every tracked human on the next call, rather than leaving stale state.
- All four events are edge-triggered (fire once per transition, quiet while the condition holds, re-arm once it clears). Three fire false→true (movement, falling, knife); "getting up from bed" fires true→false (leaving the zone).
- Alert `type` values and exact `message` strings (used verbatim, both in the alert list and as the CSS class suffix `alert-<type>`):
  - `{"type": "movement", "message": "Movement detected"}`
  - `{"type": "movement", "message": "Getting up from bed detected"}`
  - `{"type": "falling", "message": "Falling down detected"}`
  - `{"type": "danger", "message": "Holding a knife detected"}`
- `detect.js`'s tracking/event logic must stay pure (no DOM, no fetch) — this is what makes it testable without a browser. All DOM work (alert list rows, pulse CSS classes, HTML/CSS) stays page-local in `camera.js`/`admin.js`, same division sub-project A used for zone rendering.
- No JS test framework is added. The new pure logic in `detect.js` gets exactly one plain Node script using the built-in `assert` module (`cactus/playground/detect.test.js`, run via `node cactus/playground/detect.test.js`). DOM-bound code (`camera.js`/`admin.js`/the two HTML files) has no automated test, same as sub-project A — verified by `node --check` plus a manual/HTTP-level checklist.
- Alerts appear on both `camera.html` and `admin.html`, each with its own capped alert list (`MAX_ALERTS = 10`, newest first) — reusing the existing `.side-item`/`panel-label` CSS classes, not a new component.

---

### Task 1: Core event-tracking logic in `detect.js`

**Files:**
- Modify: `cactus/playground/detect.js`
- Create: `cactus/playground/detect.test.js`

**Interfaces:**
- Consumes: `roleFor(name, config)` (already in `detect.js` from sub-project A).
- Produces (consumed by Tasks 2–3): `trackEvents(objects, config, state)` → `{state, events, byIndex}`; `pulseSeverity(type)` → number; `applyPulseUpdates(activePulses, byIndex, now)` (mutates `activePulses` in place); `pulseClassFor(activePulses, trackId, now)` → `""` or `" alert-<type>"`. Also exports the six constants listed in Global Constraints, via `module.exports`, guarded so it's a no-op in the browser.

- [ ] **Step 1: Write the failing test**

Create `cactus/playground/detect.test.js`:

```js
// Plain Node script (no test framework) verifying detect.js's pure
// event-tracking logic. Run: node cactus/playground/detect.test.js
var assert = require("assert");
var detect = require("./detect.js");
var trackEvents = detect.trackEvents;

function human(box) { return { name: "person", bbox: box }; }
function knife(box) { return { name: "knife", bbox: box }; }

function testMovementFiresOnceAndRearms() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var state = { humans: [] };

  // Each jump is 0.1: comfortably above MOVEMENT_THRESHOLD (0.03) so it
  // registers as movement, and comfortably below TRACK_MATCH_THRESHOLD
  // (0.2) so it's still recognized as the same tracked person rather
  // than starting a brand-new (never-fires-on-its-first-frame) track.
  var r1 = trackEvents([human([0.1, 0.1, 0.2, 0.4])], config, state);
  assert.deepStrictEqual(r1.events, [], "no movement on first sighting");
  state = r1.state;

  var r2 = trackEvents([human([0.1, 0.1, 0.2, 0.4])], config, state);
  assert.deepStrictEqual(r2.events, [], "no movement while staying still");
  state = r2.state;

  var r3 = trackEvents([human([0.2, 0.1, 0.3, 0.4])], config, state);
  assert.deepStrictEqual(r3.events, [{ type: "movement", message: "Movement detected" }], "fires on the transition to moving");
  state = r3.state;

  var r4 = trackEvents([human([0.3, 0.1, 0.4, 0.4])], config, state);
  assert.deepStrictEqual(r4.events, [], "must not re-fire while continuously moving");
  state = r4.state;

  var r5 = trackEvents([human([0.3, 0.1, 0.4, 0.4])], config, state);
  assert.deepStrictEqual(r5.events, [], "stopping clears the moving flag without an event");
  state = r5.state;

  var r6 = trackEvents([human([0.4, 0.1, 0.5, 0.4])], config, state);
  assert.deepStrictEqual(r6.events, [{ type: "movement", message: "Movement detected" }], "re-arms after stillness");

  console.log("testMovementFiresOnceAndRearms passed");
}

function testFallingHysteresis() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var state = { humans: [] };

  // All three boxes share the exact same centroid (0.5, 0.5) - only
  // width/height (and so aspect ratio) changes between them. This keeps
  // the movement delta at exactly 0 across every transition, so a shape
  // change can never also spuriously fire "movement" alongside
  // "falling" regardless of MOVEMENT_THRESHOLD's exact value.
  var upright = [0.45, 0.3, 0.55, 0.7];     // w=0.1 h=0.4 ratio=4.0
  var fallen = [0.3, 0.45, 0.7, 0.55];      // w=0.4 h=0.1 ratio=0.25
  var deadZone = [0.4, 0.385, 0.6, 0.615];  // w=0.2 h=0.23 ratio=1.15

  var r1 = trackEvents([human(upright)], config, state);
  assert.deepStrictEqual(r1.events, []);
  state = r1.state;

  var r2 = trackEvents([human(fallen)], config, state);
  assert.deepStrictEqual(r2.events, [{ type: "falling", message: "Falling down detected" }], "fires crossing below the fall threshold");
  state = r2.state;

  var r3 = trackEvents([human(fallen)], config, state);
  assert.deepStrictEqual(r3.events, [], "stays quiet while still down");
  state = r3.state;

  var r4 = trackEvents([human(deadZone)], config, state);
  assert.deepStrictEqual(r4.events, [], "hysteresis band holds the prior (fallen) state, no flicker");
  state = r4.state;

  var r5 = trackEvents([human(upright)], config, state);
  assert.deepStrictEqual(r5.events, [], "recovering to upright re-arms silently, no alert on clearing");
  state = r5.state;

  var r6 = trackEvents([human(fallen)], config, state);
  assert.deepStrictEqual(r6.events, [{ type: "falling", message: "Falling down detected" }], "fires again once re-armed");

  console.log("testFallingHysteresis passed");
}

function testGettingUpFromBed() {
  var config = { roles: { human: ["person"], bed: ["bed"] }, zones: [{ role: "bed", points: [0.1, 0.1, 0.6, 0.6] }] };
  var state = { humans: [] };

  // inBed and outOfBed centroids are only 0.01 apart - comfortably
  // under TRACK_MATCH_THRESHOLD (so crossing the zone edge is still the
  // same tracked person) AND under MOVEMENT_THRESHOLD (so crossing the
  // edge can never also spuriously fire a plain "movement" event
  // alongside "getting up from bed"). Point-in-rect is exact, so a thin
  // margin still crosses the boundary unambiguously.
  var inBed = [0.585, 0.29, 0.605, 0.31];    // centroid (0.595, 0.3) - inside, just left of the zone's right edge (x=0.6)
  var outOfBed = [0.595, 0.29, 0.615, 0.31]; // centroid (0.605, 0.3) - just across the edge, outside

  var r1 = trackEvents([human(inBed)], config, state);
  assert.deepStrictEqual(r1.events, [], "no event while first seen in bed");
  state = r1.state;

  var r2 = trackEvents([human(inBed)], config, state);
  assert.deepStrictEqual(r2.events, [], "staying in bed is not an event");
  state = r2.state;

  var r3 = trackEvents([human(outOfBed)], config, state);
  assert.deepStrictEqual(r3.events, [{ type: "movement", message: "Getting up from bed detected" }], "fires on leaving the zone");
  state = r3.state;

  var r4 = trackEvents([human(outOfBed)], config, state);
  assert.deepStrictEqual(r4.events, [], "staying out of bed is quiet");
  state = r4.state;

  var r5 = trackEvents([human(inBed)], config, state);
  assert.deepStrictEqual(r5.events, [], "re-entering the zone does not fire (only leaving does)");
  state = r5.state;

  var r6 = trackEvents([human(outOfBed)], config, state);
  assert.deepStrictEqual(r6.events, [{ type: "movement", message: "Getting up from bed detected" }], "fires again after re-entering and leaving again");

  console.log("testGettingUpFromBed passed");
}

function testGettingUpFromBedRequiresBothRolesAndAZone() {
  var inBed = [0.585, 0.29, 0.605, 0.31];
  var outOfBed = [0.595, 0.29, 0.615, 0.31];

  var noZone = { roles: { human: ["person"], bed: ["bed"] }, zones: [] };
  var s1 = trackEvents([human(inBed)], noZone, { humans: [] }).state;
  var r1 = trackEvents([human(outOfBed)], noZone, s1);
  assert.deepStrictEqual(r1.events, [], "no bed zone configured means the event never fires");

  var noBedRole = { roles: { human: ["person"] }, zones: [{ role: "bed", points: [0.1, 0.1, 0.6, 0.6] }] };
  var s2 = trackEvents([human(inBed)], noBedRole, { humans: [] }).state;
  var r2 = trackEvents([human(outOfBed)], noBedRole, s2);
  assert.deepStrictEqual(r2.events, [], "no bed role tagged means the event never fires even with a zone present");

  console.log("testGettingUpFromBedRequiresBothRolesAndAZone passed");
}

function testKnifeProximity() {
  var config = { roles: { human: ["person"], knife: ["knife"] }, zones: [] };
  var state = { humans: [] };
  var personBox = [0.45, 0.45, 0.55, 0.55]; // centroid (0.5, 0.5)
  var farKnife = [0.85, 0.85, 0.95, 0.95];
  var closeKnife = [0.5, 0.5, 0.6, 0.6]; // centroid (0.55, 0.55), dist ~0.0707 from (0.5,0.5)

  var r1 = trackEvents([human(personBox), knife(farKnife)], config, state);
  assert.deepStrictEqual(r1.events, [], "no event while the knife is far away");
  state = r1.state;

  var r2 = trackEvents([human(personBox), knife(closeKnife)], config, state);
  assert.deepStrictEqual(r2.events, [{ type: "danger", message: "Holding a knife detected" }], "fires once the knife comes within range");
  state = r2.state;

  var r3 = trackEvents([human(personBox), knife(closeKnife)], config, state);
  assert.deepStrictEqual(r3.events, [], "stays quiet while still close");
  state = r3.state;

  var r4 = trackEvents([human(personBox), knife(farKnife)], config, state);
  assert.deepStrictEqual(r4.events, [], "moving away re-arms silently");
  state = r4.state;

  var r5 = trackEvents([human(personBox), knife(closeKnife)], config, state);
  assert.deepStrictEqual(r5.events, [{ type: "danger", message: "Holding a knife detected" }], "fires again once back in range");

  console.log("testKnifeProximity passed");
}

function testRoleRemovalResetsFlagsInsteadOfMisfiring() {
  var withKnife = { roles: { human: ["person"], knife: ["knife"] }, zones: [] };
  var withoutKnifeRole = { roles: { human: ["person"] }, zones: [] };
  var personBox = [0.45, 0.45, 0.55, 0.55];
  var closeKnife = [0.5, 0.5, 0.6, 0.6];

  var r1 = trackEvents([human(personBox), knife(closeKnife)], withKnife, { humans: [] });
  assert.deepStrictEqual(r1.events, [{ type: "danger", message: "Holding a knife detected" }]);

  var r2 = trackEvents([human(personBox), knife(closeKnife)], withoutKnifeRole, r1.state);
  assert.deepStrictEqual(r2.events, [], "removing the knife role stops the event and resets its flag");

  var r3 = trackEvents([human(personBox), knife(closeKnife)], withKnife, r2.state);
  assert.deepStrictEqual(r3.events, [{ type: "danger", message: "Holding a knife detected" }], "re-adding the role with the reset flag fires fresh, not stuck quiet");

  console.log("testRoleRemovalResetsFlagsInsteadOfMisfiring passed");
}

function testTrackIdentityAcrossFramesAndGaps() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var boxA = [0.1, 0.1, 0.2, 0.3];
  var boxB = [0.7, 0.7, 0.8, 0.9];

  var r1 = trackEvents([human(boxA)], config, { humans: [] });
  var idA = r1.byIndex[0].trackId;

  var r2 = trackEvents([], config, r1.state);
  assert.deepStrictEqual(r2.state.humans, [], "a person leaving frame is dropped, not kept indefinitely");

  var r3 = trackEvents([human(boxB)], config, r2.state);
  var idB = r3.byIndex[0].trackId;
  assert.notStrictEqual(idA, idB, "a new sighting after a gap gets a new track, not the old identity");

  var boxA2 = [0.1, 0.11, 0.2, 0.31];
  var boxB2 = [0.7, 0.71, 0.8, 0.91];
  var r4 = trackEvents([human(boxA), human(boxB)], config, { humans: [] });
  var trackA = r4.byIndex[0].trackId, trackB = r4.byIndex[1].trackId;
  assert.notStrictEqual(trackA, trackB, "two people in one frame get distinct tracks");
  var r5 = trackEvents([human(boxA2), human(boxB2)], config, r4.state);
  assert.strictEqual(r5.byIndex[0].trackId, trackA, "a small move keeps the same track for the nearer match");
  assert.strictEqual(r5.byIndex[1].trackId, trackB, "and likewise for the other person");

  console.log("testTrackIdentityAcrossFramesAndGaps passed");
}

testMovementFiresOnceAndRearms();
testFallingHysteresis();
testGettingUpFromBed();
testGettingUpFromBedRequiresBothRolesAndAZone();
testKnifeProximity();
testRoleRemovalResetsFlagsInsteadOfMisfiring();
testTrackIdentityAcrossFramesAndGaps();
console.log("All detect.test.js checks passed");
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node cactus/playground/detect.test.js`
Expected: throws, e.g. `TypeError: trackEvents is not a function` — `detect.js` doesn't export anything yet.

- [ ] **Step 3: Implement in `detect.js`**

Append to the end of `cactus/playground/detect.js` (after the existing `roleFor` function):

```js

// --- Event detection (sub-project B) ---
// Calibration knobs, tuned by eye rather than measured against real
// footage. Distances are fractions of the frame diagonal (max value
// sqrt(2) in normalized 0..1 space), so every threshold shares one unit.
var TRACK_MATCH_THRESHOLD = 0.2;
var MOVEMENT_THRESHOLD = 0.03;
var FALL_RATIO_THRESHOLD = 1.0;
var UPRIGHT_RATIO_THRESHOLD = 1.3;
var KNIFE_PROXIMITY_THRESHOLD = 0.15;
var PULSE_DURATION_MS = 3000;

var _nextTrackId = 1;

function _centroid(box) {
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
}

function _aspectRatio(box) {
  var w = box[2] - box[0], h = box[3] - box[1];
  return w > 0 ? h / w : 0;
}

function _dist(a, b) {
  var dx = a[0] - b[0], dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy);
}

function _insideAnyZone(centroid, zones, role) {
  for (var i = 0; i < zones.length; i++) {
    var z = zones[i];
    if (z.role !== role) continue;
    var p = z.points;
    if (centroid[0] >= p[0] && centroid[0] <= p[2] && centroid[1] >= p[1] && centroid[1] <= p[3]) return true;
  }
  return false;
}

// objects: this frame's detected objects (same shape passed to
// updateOverlay elsewhere - each has .name and .bbox).
// config: {roles, zones} as already used elsewhere.
// state: the previous call's returned `state`, or {humans: []} to start.
// Returns {state, events, byIndex}:
//   events  - [{type, message}] fired this call, zero or more.
//   byIndex - one entry per `objects` item: null, or {trackId, firedTypes}.
function trackEvents(objects, config, state) {
  var roles = (config && config.roles) || {};
  var zones = (config && config.zones) || [];
  var hasRole = function (r) { return Object.prototype.hasOwnProperty.call(roles, r); };
  var trackHuman = hasRole("human");
  var trackBed = trackHuman && hasRole("bed") && zones.some(function (z) { return z.role === "bed"; });
  var trackKnife = trackHuman && hasRole("knife");

  var byIndex = objects.map(function () { return null; });
  var humanEntries = [];
  var knifeBoxes = [];
  objects.forEach(function (o, i) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    if (role === "human") humanEntries.push({ index: i, box: o.bbox });
    else if (role === "knife") knifeBoxes.push(o.bbox);
  });

  var prevHumans = (state && state.humans) || [];
  var unclaimed = prevHumans.slice();
  var events = [];
  var updatedHumans = [];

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

    var wasMoving = prev ? prev.wasMoving : false;
    var movingNow = (trackHuman && prev) ? (_dist(centroid, prev.centroid) > MOVEMENT_THRESHOLD) : false;

    var wasFallen = prev ? prev.wasFallen : false;
    var ratio = _aspectRatio(box);
    var fallenNow = wasFallen;
    if (trackHuman) {
      if (ratio < FALL_RATIO_THRESHOLD) fallenNow = true;
      else if (ratio > UPRIGHT_RATIO_THRESHOLD) fallenNow = false;
    } else {
      fallenNow = false;
    }

    var wasInBed = prev ? prev.wasInBed : false;
    var inBedNow = trackBed ? _insideAnyZone(centroid, zones, "bed") : false;

    var wasNearKnife = prev ? prev.wasNearKnife : false;
    var nearKnifeNow = trackKnife ? knifeBoxes.some(function (kb) {
      return _dist(centroid, _centroid(kb)) <= KNIFE_PROXIMITY_THRESHOLD;
    }) : false;

    var fired = [];
    if (trackHuman && movingNow && !wasMoving) fired.push({ type: "movement", message: "Movement detected" });
    if (trackHuman && fallenNow && !wasFallen) fired.push({ type: "falling", message: "Falling down detected" });
    if (trackBed && wasInBed && !inBedNow) fired.push({ type: "movement", message: "Getting up from bed detected" });
    if (trackKnife && nearKnifeNow && !wasNearKnife) fired.push({ type: "danger", message: "Holding a knife detected" });
    fired.forEach(function (e) { events.push(e); });

    byIndex[entry.index] = { trackId: trackId, firedTypes: fired.map(function (e) { return e.type; }) };

    updatedHumans.push({
      trackId: trackId,
      centroid: centroid,
      wasMoving: trackHuman ? movingNow : false,
      wasFallen: trackHuman ? fallenNow : false,
      wasInBed: trackBed ? inBedNow : false,
      wasNearKnife: trackKnife ? nearKnifeNow : false,
    });
  });

  return { state: { humans: updatedHumans }, events: events, byIndex: byIndex };
}

function pulseSeverity(type) { return { danger: 3, falling: 2, movement: 1 }[type] || 0; }

// Mutates activePulses ({trackId: {type, expiresAt}}) in place.
function applyPulseUpdates(activePulses, byIndex, now) {
  byIndex.forEach(function (entry) {
    if (!entry || !entry.firedTypes.length) return;
    var best = entry.firedTypes.reduce(function (a, b) {
      return pulseSeverity(b) > pulseSeverity(a) ? b : a;
    });
    activePulses[entry.trackId] = { type: best, expiresAt: now + PULSE_DURATION_MS };
  });
}

// Returns "" or " alert-<type>" for the CSS class to apply to this
// track's box right now, pruning the entry once its window has passed.
function pulseClassFor(activePulses, trackId, now) {
  var p = activePulses[trackId];
  if (!p) return "";
  if (p.expiresAt <= now) { delete activePulses[trackId]; return ""; }
  return " alert-" + p.type;
}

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

- [ ] **Step 4: Run it to verify it passes**

Run: `node cactus/playground/detect.test.js`
Expected: 7 "... passed" lines, then `All detect.test.js checks passed`, exit code 0.

- [ ] **Step 5: Verify syntax from a browser's perspective too**

Run: `node --check cactus/playground/detect.js`
Expected: no output (success) — confirms the `module.exports` guard doesn't break parsing when loaded as a plain `<script>`.

- [ ] **Step 6: Commit**

```bash
git add cactus/playground/detect.js cactus/playground/detect.test.js
git commit -m "Add pure event-tracking logic for movement/fall/bed/knife detection"
```

---

### Task 2: Wire event detection + alerts into `camera.js`

**Files:**
- Modify: `cactus/playground/camera.js`
- Modify: `cactus/playground/camera.html`
- Modify: `cactus/playground/camera.css`

**Interfaces:**
- Consumes: `trackEvents`, `applyPulseUpdates`, `pulseClassFor` from `detect.js` (Task 1, loaded as a global via the existing `<script src="/detect.js">` tag — no import needed).
- Produces: nothing new consumed elsewhere — this is this page's complete, self-contained alert integration.

- [ ] **Step 1: Add new state and the alert-list DOM reference**

In `cactus/playground/camera.js`, replace:

```js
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
```

with:

```js
var video = document.getElementById("video");
var canvas = document.getElementById("canvas");
var startBtn = document.getElementById("startBtn");
var stopBtn = document.getElementById("stopBtn");
var hint = document.getElementById("hint");
var overlay = document.getElementById("overlay");
var zoneOverlay = document.getElementById("zoneOverlay");
var leftList = document.getElementById("leftList");
var rightList = document.getElementById("rightList");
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

- [ ] **Step 2: Add `renderAlert`**

Replace:

```js
// Best-effort name: use what the model gave it; otherwise fall back to a
// per-frame ordinal so every box still gets a stable-looking label.
function labelFor(o, role, ordinal) {
```

with:

```js
function renderAlert(evt) {
  var row = el("div", "side-item alert-" + evt.type, new Date().toLocaleTimeString() + " - " + evt.message);
  alertList.insertBefore(row, alertList.firstChild);
  while (alertList.children.length > MAX_ALERTS) {
    alertList.removeChild(alertList.lastChild);
  }
}

// Best-effort name: use what the model gave it; otherwise fall back to a
// per-frame ordinal so every box still gets a stable-looking label.
function labelFor(o, role, ordinal) {
```

- [ ] **Step 3: Call `trackEvents` from `updateOverlay` and apply pulse classes**

Replace:

```js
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
```

with:

```js
function updateOverlay(objects) {
  var rect = videoRect(video);
  overlay.style.left = rect.left + "px";
  overlay.style.top = rect.top + "px";
  overlay.style.width = rect.width + "px";
  overlay.style.height = rect.height + "px";
  overlay.innerHTML = "";
  leftList.innerHTML = "";
  rightList.innerHTML = "";

  var tracked = trackEvents(objects, config, eventState);
  eventState = tracked.state;
  var now = performance.now();
  tracked.events.forEach(renderAlert);
  applyPulseUpdates(activePulses, tracked.byIndex, now);

  var currentIds = new Set();
  var humanCount = 0, objectCount = 0;
  objects.forEach(function (o, i) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    var human = role === "human";
    var label = labelFor(o, role, human ? ++humanCount : ++objectCount);

    var identity = o.id != null ? o.id : label;
    currentIds.add(identity);
    var isNew = !prevIds.has(identity);
    var box = toFraction(o.bbox, frameWidth, frameHeight);
    var centerX = (box[0] + box[2]) / 2;

    var trackedEntry = tracked.byIndex[i];
    var pulseClass = trackedEntry ? pulseClassFor(activePulses, trackedEntry.trackId, now) : "";
    var className = (human ? "human" : "object") + (isNew ? " new" : "") + pulseClass;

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
```

- [ ] **Step 4: Reset event state on stop**

Replace:

```js
  overlay.innerHTML = "";
  leftList.innerHTML = "";
  rightList.innerHTML = "";
  prevIds = new Set();
});
```

with:

```js
  overlay.innerHTML = "";
  leftList.innerHTML = "";
  rightList.innerHTML = "";
  prevIds = new Set();
  eventState = { humans: [] };
  activePulses = {};
});
```

- [ ] **Step 5: Add the alert panel to `camera.html`**

Replace:

```html
      <p class="hint" id="hint">Grabs a frame, describes it, then grabs the next - as fast as the model runs.</p>
    </section>
```

with:

```html
      <p class="hint" id="hint">Grabs a frame, describes it, then grabs the next - as fast as the model runs.</p>
      <label class="panel-label">Alerts</label>
      <div class="side-list" id="alertList"></div>
    </section>
```

- [ ] **Step 6: Add alert styling to `camera.css`**

Append:

```css
.side-item.alert-movement { border-left-color: #58a6ff; }
.side-item.alert-falling { border-left-color: #f0883e; }
.side-item.alert-danger { border-left-color: #f85149; }

.obj-box.alert-movement { border-color: #58a6ff; animation: obj-box-pulse 0.8s ease-in-out infinite; }
.obj-box.alert-falling { border-color: #f0883e; animation: obj-box-pulse 0.8s ease-in-out infinite; }
.obj-box.alert-danger { border-color: #f85149; animation: obj-box-pulse 0.8s ease-in-out infinite; }
.obj-box.alert-movement .obj-tag { background: #58a6ff; }
.obj-box.alert-falling .obj-tag { background: #f0883e; }
.obj-box.alert-danger .obj-tag { background: #f85149; }
```

- [ ] **Step 7: Verify syntax**

Run: `node --check cactus/playground/camera.js`
Expected: no output (success).

- [ ] **Step 8: Manual verification**

1. Run `cactus mirage camera` from the repo root, open `http://127.0.0.1:7861`, click Start camera.
2. Confirm the page loads with no console errors and an empty "Alerts" panel appears under the hint text.
3. Wave an object/your hand across the frame quickly — if the admin config has `human` mapped and you're detected, confirm a "Movement detected" row appears in the Alerts panel and your box pulses blue briefly, then the pulse fades after a few seconds without re-triggering every frame while you keep moving steadily.
4. If you cannot physically trigger the other three (no bed/knife props on hand), that's fine — Task 1's Node tests already cover their logic in isolation; just confirm the page doesn't error with the richer per-frame call path in place (open devtools console, watch for exceptions over ~30 seconds of running).

- [ ] **Step 9: Commit**

```bash
git add cactus/playground/camera.js cactus/playground/camera.html cactus/playground/camera.css
git commit -m "Show movement/fall/bed/knife alerts on the camera page"
```

---

### Task 3: Wire event detection + alerts into `admin.js`

**Files:**
- Modify: `cactus/playground/admin.js`
- Modify: `cactus/playground/admin.html`

**Interfaces:**
- Consumes: the same `detect.js` exports as Task 2 (already loaded via `admin.html`'s existing `<script src="/detect.js">` tag).
- Produces: nothing new consumed elsewhere.

No `admin.css` changes are needed — the alert color/animation rules added to `camera.css` in Task 2 already apply here, since `admin.html` links `camera.css` (the same reuse `zone-box`/`zone-tag` already relied on).

- [ ] **Step 1: Add new state, the alert-list DOM reference, and `renderAlert`**

In `cactus/playground/admin.js`, replace:

```js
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
```

with:

```js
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

- [ ] **Step 2: Add `renderAlert`**

Replace:

```js
function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
```

with:

```js
function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function renderAlert(evt) {
  var row = el("div", "side-item alert-" + evt.type, new Date().toLocaleTimeString() + " - " + evt.message);
  alertList.insertBefore(row, alertList.firstChild);
  while (alertList.children.length > MAX_ALERTS) {
    alertList.removeChild(alertList.lastChild);
  }
}
```

- [ ] **Step 3: Call `trackEvents` from `updateOverlay` and apply pulse classes**

Replace:

```js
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

with:

```js
function updateOverlay(objects) {
  var rect = videoRect(video);
  overlay.style.left = rect.left + "px";
  overlay.style.top = rect.top + "px";
  overlay.style.width = rect.width + "px";
  overlay.style.height = rect.height + "px";
  overlay.innerHTML = "";

  var tracked = trackEvents(objects, config, eventState);
  eventState = tracked.state;
  var now = performance.now();
  tracked.events.forEach(renderAlert);
  applyPulseUpdates(activePulses, tracked.byIndex, now);

  var humanCount = 0, objectCount = 0;
  objects.forEach(function (o, i) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    var human = role === "human";
    var label = o.name || ((human ? "Human " : "Object ") + (human ? ++humanCount : ++objectCount));
    var box = toFraction(o.bbox, frameWidth, frameHeight);

    var trackedEntry = tracked.byIndex[i];
    var pulseClass = trackedEntry ? pulseClassFor(activePulses, trackedEntry.trackId, now) : "";

    var div = el("div", "obj-box " + (human ? "human" : "object") + pulseClass);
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

- [ ] **Step 4: Reset event state on stop**

Replace:

```js
  hint.textContent = "Start the camera to tag roles against live detections.";
  overlay.innerHTML = "";
});
```

with:

```js
  hint.textContent = "Start the camera to tag roles against live detections.";
  overlay.innerHTML = "";
  eventState = { humans: [] };
  activePulses = {};
});
```

- [ ] **Step 5: Add the alert panel to `admin.html`**

Replace:

```html
      <label class="panel-label">Currently tagged</label>
      <div class="side-list" id="taggedList"></div>
      <button class="btn-primary" id="saveBtn">Save</button>
```

with:

```html
      <label class="panel-label">Currently tagged</label>
      <div class="side-list" id="taggedList"></div>
      <label class="panel-label">Alerts</label>
      <div class="side-list" id="alertList"></div>
      <button class="btn-primary" id="saveBtn">Save</button>
```

- [ ] **Step 6: Verify syntax**

Run: `node --check cactus/playground/admin.js`
Expected: no output (success).

- [ ] **Step 7: Manual verification**

1. Restart `cactus mirage camera`, open `http://127.0.0.1:7861/admin`.
2. Confirm an empty "Alerts" panel appears between "Currently tagged" and the Save button.
3. Start the camera and move around — confirm the same alert behavior as the camera page (Task 2's manual check): alerts appear once per transition, boxes pulse, no console errors over ~30 seconds.
4. Confirm role editing, zone drawing, and Save still work exactly as before (this task shouldn't have touched any of that code).

- [ ] **Step 8: Commit**

```bash
git add cactus/playground/admin.js cactus/playground/admin.html
git commit -m "Show movement/fall/bed/knife alerts on the admin page"
```
