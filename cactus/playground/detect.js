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

// --- Event detection (sub-project B) ---
// Calibration knobs, tuned by eye rather than measured against real
// footage. Distances are fractions of the frame diagonal (max value
// sqrt(2) in normalized 0..1 space), so every threshold shares one unit.
var TRACK_MATCH_THRESHOLD = 0.2;
var MOVEMENT_THRESHOLD = 0.03;
var FALL_RATIO_THRESHOLD = 1.0;
var UPRIGHT_RATIO_THRESHOLD = 1.3;
var FALL_STREAK_FRAMES = 3;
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

// Nearest-centroid match against `unclaimed` (mutated: the matched entry
// is removed). `predicate`, if given, restricts eligible candidates (e.g.
// same role) - both the sole-candidate shortcut below and the distance
// search only ever consider entries predicate accepts.
// If exactly one eligible candidate exists, it's matched unconditionally
// - there's no ambiguity to resolve, so a big frame-to-frame jump (the
// camera itself moved, not just the subject) doesn't lose the identity.
// Otherwise, nearest-within-TRACK_MATCH_THRESHOLD as before.
function _matchNearest(unclaimed, centroid, predicate) {
  var eligible = predicate ? unclaimed.filter(predicate) : unclaimed;
  if (eligible.length === 1) {
    var only = eligible[0];
    unclaimed.splice(unclaimed.indexOf(only), 1);
    return only;
  }
  var bestIndex = -1, bestDist = Infinity;
  unclaimed.forEach(function (prev, i) {
    if (predicate && !predicate(prev)) return;
    var d = _dist(centroid, prev.centroid);
    if (d < bestDist) { bestDist = d; bestIndex = i; }
  });
  if (bestIndex === -1 || bestDist > TRACK_MATCH_THRESHOLD) return null;
  return unclaimed.splice(bestIndex, 1)[0];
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
    var prev = _matchNearest(unclaimed, centroid);
    var trackId = prev ? prev.trackId : _nextTrackId++;

    var wasMoving = prev ? prev.wasMoving : false;
    var movingNow = (trackHuman && prev) ? (_dist(centroid, prev.centroid) > MOVEMENT_THRESHOLD) : false;

    var wasFallen = prev ? prev.wasFallen : false;
    var fallenStreak = prev ? prev.fallenStreak : 0;
    var ratio = _aspectRatio(box);
    var fallenNow = wasFallen;
    if (trackHuman) {
      if (ratio < FALL_RATIO_THRESHOLD) {
        fallenStreak += 1;
        if (fallenStreak >= FALL_STREAK_FRAMES) fallenNow = true;
      } else if (ratio > UPRIGHT_RATIO_THRESHOLD) {
        fallenStreak = 0;
        fallenNow = false;
      }
    } else {
      fallenStreak = 0;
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
      fallenStreak: trackHuman ? fallenStreak : 0,
      wasInBed: trackBed ? inBedNow : false,
      wasNearKnife: trackKnife ? nearKnifeNow : false,
    });
  });

  return { state: { humans: updatedHumans }, events: events, byIndex: byIndex };
}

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

// Roles with a built-in safety category, shown with distinct styling and
// (for "danger") an immediate alert on confirmation rather than a plain
// "identified" log line. Anything not listed here (including custom
// roles) has no category - categoryForRole returns null for them.
var _ROLE_CATEGORY = { knife: "danger", pen: "safe", mobile: "safe", bottle: "safe" };

function categoryForRole(role) { return _ROLE_CATEGORY[role] || null; }

// objects: this frame's detected objects (same shape passed to trackEvents).
// config: {roles, zones} as already used elsewhere.
// gateState: the previous call's returned `gateState`, or {tracks: []} to start.
// Returns {gateState, objectsForEvents, pending, events, byIndex}:
//   objectsForEvents - same length/order as `objects`; pending/rejected
//     role matches have their name blanked so trackEvents never sees them.
//   pending  - [{trackId, role}] for tracks awaiting a Yes/No answer now.
//   events   - fires once per track the frame it's first seen confirmed:
//     {type: "danger", message: "Holding a knife detected"} for role
//     "knife" (confirming it is itself the danger signal - no human
//     proximity required); {type: "identified", message: "<Role>
//     identified"} for every other role.
//   byIndex  - one entry per `objects` item: null, or {trackId, role, status}.
function gateObjects(objects, config, gateState) {
  var prevTracks = (gateState && gateState.tracks) || [];
  var unclaimed = prevTracks.slice();
  var updatedTracks = [];
  var pending = [];
  var events = [];
  var objectsForEvents = objects.slice();
  var byIndex = objects.map(function () { return null; });

  objects.forEach(function (o, i) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    if (!role) return;

    var centroid = _centroid(o.bbox);
    var prev = _matchNearest(unclaimed, centroid, function (t) { return t.role === role; });
    var trackId = prev ? prev.trackId : _nextGateTrackId++;
    var status = prev ? prev.status : "pending";
    var announced = prev ? prev.announced : false;

    if (status === "confirmed" && !announced) {
      events.push(role === "knife"
        ? { type: "danger", message: "Holding a knife detected" }
        : { type: "identified", message: _capitalize(role) + " identified" });
      announced = true;
    }
    if (status !== "confirmed") {
      objectsForEvents[i] = _blankName(o);
    }
    if (status === "pending") {
      pending.push({ trackId: trackId, role: role });
    }
    byIndex[i] = { trackId: trackId, role: role, status: status };
    updatedTracks.push({ trackId: trackId, role: role, centroid: centroid, status: status, announced: announced });
  });

  return { gateState: { tracks: updatedTracks }, objectsForEvents: objectsForEvents, pending: pending, events: events, byIndex: byIndex };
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
    gateObjects: gateObjects,
    confirmTrack: confirmTrack,
    rejectTrack: rejectTrack,
    categoryForRole: categoryForRole,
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
