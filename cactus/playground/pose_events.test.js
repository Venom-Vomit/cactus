// Plain Node script (no test framework) verifying pose_events.js's pure
// logic. Run: node cactus/playground/pose_events.test.js
var assert = require("assert");
var poseEvents = require("./pose_events.js");
var trackPoseEvents = poseEvents.trackPoseEvents;
var torsoAngleDegrees = poseEvents.torsoAngleDegrees;
var handRaised = poseEvents.handRaised;

// Landmark indices, matching MediaPipe Pose's fixed layout.
var L_SHOULDER = 11, R_SHOULDER = 12, L_HIP = 23, R_HIP = 24, L_WRIST = 15, R_WRIST = 16;

function lm(x, y) { return { x: x, y: y, z: 0, visibility: 1, presence: 1 }; }

// Builds a full 33-point landmark array with only the points this logic
// reads set meaningfully; everything else is a harmless placeholder.
function pose(overrides) {
  var points = [];
  for (var i = 0; i < 33; i++) points.push(lm(0.5, 0.5));
  Object.keys(overrides).forEach(function (index) { points[index] = overrides[index]; });
  return points;
}

function uprightPose(hipY, shoulderY) {
  var o = {};
  o[L_HIP] = lm(0.5, hipY); o[R_HIP] = lm(0.5, hipY);
  o[L_SHOULDER] = lm(0.5, shoulderY); o[R_SHOULDER] = lm(0.5, shoulderY);
  o[L_WRIST] = lm(0.4, hipY); o[R_WRIST] = lm(0.6, hipY);
  return pose(o);
}

function fallenPose(hipY, shoulderY, hipX, shoulderX) {
  var o = {};
  o[L_HIP] = lm(hipX, hipY); o[R_HIP] = lm(hipX, hipY);
  o[L_SHOULDER] = lm(shoulderX, shoulderY); o[R_SHOULDER] = lm(shoulderX, shoulderY);
  o[L_WRIST] = lm(hipX, hipY); o[R_WRIST] = lm(hipX, hipY);
  return pose(o);
}

function testTorsoAngleDegrees() {
  var upright = uprightPose(0.7, 0.3); // hip below shoulder, same x -> perfectly vertical
  assert.ok(torsoAngleDegrees(upright) < 1, "perfectly vertical torso is ~0 degrees");

  var flat = fallenPose(0.5, 0.5, 0.3, 0.7); // hip and shoulder at same y, different x -> perfectly horizontal
  assert.ok(torsoAngleDegrees(flat) > 89, "perfectly horizontal torso is ~90 degrees");

  console.log("testTorsoAngleDegrees passed");
}

function testHandRaised() {
  var neither = uprightPose(0.7, 0.3); // wrists at hip height, well below shoulder
  assert.strictEqual(handRaised(neither), false);

  var oneRaised = uprightPose(0.7, 0.3);
  oneRaised[L_WRIST] = lm(0.4, 0.1); // above the shoulder (smaller y)
  assert.strictEqual(handRaised(oneRaised), true, "either wrist above its shoulder counts");

  console.log("testHandRaised passed");
}

function testMovementFiresOnceAndRearms() {
  var state = {};
  var still = uprightPose(0.7, 0.3);

  var r1 = trackPoseEvents(still, state);
  assert.deepStrictEqual(r1.events, [], "no movement on first sighting");
  state = r1.state;

  var r2 = trackPoseEvents(still, state);
  assert.deepStrictEqual(r2.events, [], "no movement while staying still");
  state = r2.state;

  var moved = uprightPose(0.7, 0.3);
  moved[L_HIP] = lm(0.9, 0.7); moved[R_HIP] = lm(0.9, 0.7);
  var r3 = trackPoseEvents(moved, state);
  assert.deepStrictEqual(r3.events, [{ type: "movement", message: "Movement detected (pose)" }]);
  state = r3.state;

  var r4 = trackPoseEvents(moved, state);
  assert.deepStrictEqual(r4.events, [], "must not re-fire while continuously still at the new position");
  state = r4.state;

  var movedAgain = uprightPose(0.7, 0.3);
  movedAgain[L_HIP] = lm(0.1, 0.1); movedAgain[R_HIP] = lm(0.1, 0.1);
  var r5 = trackPoseEvents(movedAgain, state);
  assert.deepStrictEqual(r5.events, [{ type: "movement", message: "Movement detected (pose)" }], "re-arms after stillness");

  console.log("testMovementFiresOnceAndRearms passed");
}

function testFallingRequiresConsecutiveFrames() {
  var state = {};
  var upright = uprightPose(0.7, 0.3);
  var fallen = fallenPose(0.7, 0.5, 0.5, 0.1);

  state = trackPoseEvents(upright, state).state;

  var r2 = trackPoseEvents(fallen, state);
  assert.deepStrictEqual(r2.events, [], "one above-threshold frame alone must not fire");
  state = r2.state;

  var r3 = trackPoseEvents(fallen, state);
  assert.deepStrictEqual(r3.events, [], "still only two consecutive frames");
  state = r3.state;

  var r4 = trackPoseEvents(fallen, state);
  assert.deepStrictEqual(r4.events, [{ type: "falling", message: "Falling down detected (pose)" }],
    "fires once three consecutive frames confirm it");
  state = r4.state;

  var r5 = trackPoseEvents(fallen, state);
  assert.deepStrictEqual(r5.events, [], "stays quiet while still down");
  state = r5.state;

  var r6 = trackPoseEvents(upright, state);
  assert.deepStrictEqual(r6.events, [], "recovering to upright re-arms silently");

  console.log("testFallingRequiresConsecutiveFrames passed");
}

function testHandRaiseFiresOnceAndRearms() {
  var state = {};
  var down = uprightPose(0.7, 0.3);

  state = trackPoseEvents(down, state).state;

  var raised = uprightPose(0.7, 0.3);
  raised[L_WRIST] = lm(0.4, 0.1);
  var r2 = trackPoseEvents(raised, state);
  assert.deepStrictEqual(r2.events, [{ type: "gesture", message: "Hand raised (pose)" }]);
  state = r2.state;

  var r3 = trackPoseEvents(raised, state);
  assert.deepStrictEqual(r3.events, [], "must not re-fire while continuously raised");
  state = r3.state;

  var r4 = trackPoseEvents(down, state);
  assert.deepStrictEqual(r4.events, [], "lowering the hand fires nothing");
  state = r4.state;

  var r5 = trackPoseEvents(raised, state);
  assert.deepStrictEqual(r5.events, [{ type: "gesture", message: "Hand raised (pose)" }], "re-arms after lowering");

  console.log("testHandRaiseFiresOnceAndRearms passed");
}

function testLosingThePoseDropsContinuity() {
  var state = {};
  var upright = uprightPose(0.7, 0.3);
  state = trackPoseEvents(upright, state).state;

  var r2 = trackPoseEvents(null, state);
  assert.deepStrictEqual(r2, { state: {}, events: [] }, "no pose this frame resets state cleanly");

  console.log("testLosingThePoseDropsContinuity passed");
}

testTorsoAngleDegrees();
testHandRaised();
testMovementFiresOnceAndRearms();
testFallingRequiresConsecutiveFrames();
testHandRaiseFiresOnceAndRearms();
testLosingThePoseDropsContinuity();
console.log("All pose_events.test.js checks passed");
