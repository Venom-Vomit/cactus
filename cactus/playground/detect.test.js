// Plain Node script (no test framework) verifying detect.js's pure
// event-tracking logic. Run: node cactus/playground/detect.test.js
var assert = require("assert");
var detect = require("./detect.js");
var trackEvents = detect.trackEvents;
var gateObjects = detect.gateObjects;
var confirmTrack = detect.confirmTrack;
var rejectTrack = detect.rejectTrack;
var categoryForRole = detect.categoryForRole;

function human(box) { return { name: "person", bbox: box }; }
function knife(box) { return { name: "knife", bbox: box }; }
function bed(box) { return { name: "bed", bbox: box }; }

function testMovementFiresOnceAndRearms() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var state = { humans: [] };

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

  var upright = [0.45, 0.3, 0.55, 0.7];     // w=0.1 h=0.4 ratio=4.0, centroid (0.5,0.5)
  var fallen = [0.3, 0.45, 0.7, 0.55];      // w=0.4 h=0.1 ratio=0.25, centroid (0.5,0.5)
  var deadZone = [0.4, 0.385, 0.6, 0.615];  // w=0.2 h=0.23 ratio=1.15, centroid (0.5,0.5)

  var r1 = trackEvents([human(upright)], config, state);
  assert.deepStrictEqual(r1.events, []);
  state = r1.state;

  state = trackEvents([human(fallen)], config, state).state;
  state = trackEvents([human(fallen)], config, state).state;
  var r2 = trackEvents([human(fallen)], config, state);
  assert.deepStrictEqual(r2.events, [{ type: "falling", message: "Falling down detected" }], "fires once confirmed by consecutive low-ratio frames");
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

  state = trackEvents([human(fallen)], config, state).state;
  state = trackEvents([human(fallen)], config, state).state;
  var r6 = trackEvents([human(fallen)], config, state);
  assert.deepStrictEqual(r6.events, [{ type: "falling", message: "Falling down detected" }], "fires again once re-armed and re-confirmed");

  console.log("testFallingHysteresis passed");
}

function testFallingRequiresConsecutiveFrames() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var state = { humans: [] };

  var upright = [0.45, 0.3, 0.55, 0.7];  // ratio=4.0
  var fallen = [0.3, 0.45, 0.7, 0.55];   // ratio=0.25

  var r1 = trackEvents([human(upright)], config, state);
  state = r1.state;

  var r2 = trackEvents([human(fallen)], config, state);
  assert.deepStrictEqual(r2.events, [], "one low-ratio frame alone must not fire - could be bending, not a fall");
  state = r2.state;

  var r3 = trackEvents([human(upright)], config, state);
  assert.deepStrictEqual(r3.events, [], "recovering before confirmation cancels it silently");
  state = r3.state;

  var r4 = trackEvents([human(fallen)], config, state);
  var r5 = trackEvents([human(fallen)], config, r4.state);
  assert.deepStrictEqual(r5.events, [], "still only two consecutive low-ratio frames - not confirmed yet");
  var r6 = trackEvents([human(fallen)], config, r5.state);
  assert.deepStrictEqual(r6.events, [{ type: "falling", message: "Falling down detected" }],
    "fires once three consecutive frames confirm it");

  console.log("testFallingRequiresConsecutiveFrames passed");
}

function testGettingUpFromBed() {
  var config = { roles: { human: ["person"], bed: ["bed"] }, zones: [{ role: "bed", points: [0.1, 0.1, 0.6, 0.6] }] };
  var state = { humans: [] };

  var inBed = [0.585, 0.29, 0.605, 0.31];    // centroid (0.595, 0.3) - inside, just left of edge x=0.6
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
  var personBox = [0.45, 0.45, 0.55, 0.55];
  var farKnife = [0.85, 0.85, 0.95, 0.95];
  var closeKnife = [0.5, 0.5, 0.6, 0.6];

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

function gadget(box) { return { name: "backpack", bbox: box }; }

function testIdentifiedMessageUsesTheMatchedRole() {
  var config = { roles: { human: ["person"], bed: ["bed"], backpack: ["backpack"] }, zones: [] };
  var gateState = { tracks: [] };
  var bedBox = [0.1, 0.1, 0.5, 0.5];
  var gadgetBox = [0.6, 0.6, 0.65, 0.65];

  var g1 = gateObjects([bed(bedBox), gadget(gadgetBox)], config, gateState);
  gateState = confirmTrack(g1.gateState, g1.pending[0].trackId);
  gateState = confirmTrack(gateState, g1.pending[1].trackId);

  var g2 = gateObjects([bed(bedBox), gadget(gadgetBox)], config, gateState);
  var messages = g2.events.map(function (e) { return e.message; }).sort();
  assert.deepStrictEqual(messages, ["Backpack identified", "Bed identified"]);

  console.log("testIdentifiedMessageUsesTheMatchedRole passed");
}

function testConfirmingKnifeFiresDangerImmediatelyNotIdentified() {
  var config = { roles: { knife: ["knife"] }, zones: [] };
  var gateState = { tracks: [] };
  var knifeBox = [0.6, 0.6, 0.65, 0.65];

  var g1 = gateObjects([knife(knifeBox)], config, gateState);
  gateState = confirmTrack(g1.gateState, g1.pending[0].trackId);

  var g2 = gateObjects([knife(knifeBox)], config, gateState);
  assert.deepStrictEqual(g2.events, [{ type: "danger", message: "Holding a knife detected" }],
    "confirming a knife fires danger immediately, with no human nearby required");
  gateState = g2.gateState;

  var g3 = gateObjects([knife(knifeBox)], config, gateState);
  assert.deepStrictEqual(g3.events, [], "does not repeat every frame");

  console.log("testConfirmingKnifeFiresDangerImmediatelyNotIdentified passed");
}

function testMatchingSurvivesALargeCameraPanWhenOnlyOneCandidate() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var state = { humans: [] };

  var r1 = trackEvents([human([0.05, 0.05, 0.15, 0.35])], config, state);
  var id1 = r1.byIndex[0].trackId;

  // A whole-frame jump far past TRACK_MATCH_THRESHOLD (0.2) - as if the
  // camera itself panned, not the person.
  var r2 = trackEvents([human([0.7, 0.6, 0.8, 0.9])], config, r1.state);
  assert.strictEqual(r2.byIndex[0].trackId, id1,
    "the sole candidate still matches despite a huge jump - nothing else it could be");

  console.log("testMatchingSurvivesALargeCameraPanWhenOnlyOneCandidate passed");
}

function testGateMatchingSurvivesALargeCameraPanWhenOnlyOneCandidate() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var gateState = { tracks: [] };

  var g1 = gateObjects([human([0.05, 0.05, 0.15, 0.35])], config, gateState);
  gateState = confirmTrack(g1.gateState, g1.pending[0].trackId);

  var g2 = gateObjects([human([0.1, 0.1, 0.2, 0.4])], config, gateState);
  assert.strictEqual(g2.events.length, 1, "confirming fires identified once, as usual");
  gateState = g2.gateState;

  var g3 = gateObjects([human([0.7, 0.6, 0.8, 0.9])], config, gateState);
  assert.strictEqual(g3.pending.length, 0, "the confirmed track is not re-prompted after a camera pan");
  assert.strictEqual(g3.events.length, 0, "and does not re-fire identified either");

  console.log("testGateMatchingSurvivesALargeCameraPanWhenOnlyOneCandidate passed");
}

function testGateNeverMatchesAcrossDifferentRoles() {
  var config = { roles: { human: ["person"], knife: ["knife"] }, zones: [] };
  var gateState = { tracks: [] };

  var g1 = gateObjects([knife([0.5, 0.5, 0.6, 0.6])], config, gateState);
  var knifeTrackId = g1.pending[0].trackId;
  gateState = confirmTrack(g1.gateState, knifeTrackId);

  // A human appearing at (almost) the exact spot the confirmed knife was at.
  var g2 = gateObjects([human([0.5, 0.5, 0.6, 0.6])], config, gateState);
  assert.strictEqual(g2.pending.length, 1, "a human must never inherit a knife's confirmed track");
  assert.notStrictEqual(g2.pending[0].trackId, knifeTrackId);
  assert.strictEqual(g2.pending[0].role, "human");

  console.log("testGateNeverMatchesAcrossDifferentRoles passed");
}

function testGateByIndexReportsStatusPerObject() {
  var config = { roles: { human: ["person"] }, zones: [] };
  var gateState = { tracks: [] };

  var g1 = gateObjects([human([0.1, 0.1, 0.2, 0.4]), { name: "wall", bbox: [0.8, 0.8, 0.9, 0.9] }], config, gateState);
  assert.strictEqual(g1.byIndex[0].status, "pending");
  assert.strictEqual(g1.byIndex[0].role, "human");
  assert.strictEqual(g1.byIndex[1], null, "an object matching no role has no gate entry");

  gateState = confirmTrack(g1.gateState, g1.byIndex[0].trackId);
  var g2 = gateObjects([human([0.1, 0.1, 0.2, 0.4])], config, gateState);
  assert.strictEqual(g2.byIndex[0].status, "confirmed");

  console.log("testGateByIndexReportsStatusPerObject passed");
}

function testCategoryForRole() {
  assert.strictEqual(categoryForRole("knife"), "danger");
  assert.strictEqual(categoryForRole("pen"), "safe");
  assert.strictEqual(categoryForRole("mobile"), "safe");
  assert.strictEqual(categoryForRole("bottle"), "safe");
  assert.strictEqual(categoryForRole("human"), null);
  assert.strictEqual(categoryForRole("bed"), null);

  console.log("testCategoryForRole passed");
}

testMovementFiresOnceAndRearms();
testFallingHysteresis();
testFallingRequiresConsecutiveFrames();
testGettingUpFromBed();
testGettingUpFromBedRequiresBothRolesAndAZone();
testKnifeProximity();
testRoleRemovalResetsFlagsInsteadOfMisfiring();
testTrackIdentityAcrossFramesAndGaps();
testGateBlocksEventsWhilePending();
testConfirmedTrackUnlocksMovementAndIdentifiedEventFiresOnce();
testConfirmedTrackUnlocksFallingWithTheStreakFix();
testRejectedTrackNeverFiresMovementFallingOrIdentified();
testRejectedTrackLeavingGetsFreshPendingOnReentry();
testSimultaneousDifferentRolesGetDistinctPendingEntries();
testIdentifiedMessageUsesTheMatchedRole();
testConfirmingKnifeFiresDangerImmediatelyNotIdentified();
testMatchingSurvivesALargeCameraPanWhenOnlyOneCandidate();
testGateMatchingSurvivesALargeCameraPanWhenOnlyOneCandidate();
testGateNeverMatchesAcrossDifferentRoles();
testGateByIndexReportsStatusPerObject();
testCategoryForRole();
console.log("All detect.test.js checks passed");
