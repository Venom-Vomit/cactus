// Shared between camera.html and admin.html - the pure half of
// pose-based detection (sub-project E). pose.js (the MediaPipe wiring)
// is the only caller; this file has no DOM and no MediaPipe API calls,
// so it's unit-testable the same way detect.js is.
//
// Deliberately does not reuse any name detect.js declares globally -
// both files load as plain <script> tags sharing one `window`, so a
// repeated top-level `var`/`function` name would silently clobber
// whichever loaded first.

var _L_SHOULDER = 11, _R_SHOULDER = 12, _L_HIP = 23, _R_HIP = 24, _L_WRIST = 15, _R_WRIST = 16;

// Calibration knobs, tuned by eye - same caveat as detect.js's.
var POSE_MOVEMENT_THRESHOLD = 0.04;       // hip-midpoint delta (normalized image space) that counts as "moving"
var TORSO_FALL_ANGLE_DEGREES = 60;        // degrees from vertical above this = fallen
var TORSO_UPRIGHT_ANGLE_DEGREES = 40;     // degrees from vertical below this = upright (hysteresis band between the two)
var POSE_FALL_STREAK_FRAMES = 3;          // consecutive fallen-angle frames required, same anti-jitter fix as detect.js's bbox falling

function _midpoint(a, b) { return [(a.x + b.x) / 2, (a.y + b.y) / 2]; }

function _distance(a, b) {
  var dx = a[0] - b[0], dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy);
}

// Degrees between the hip->shoulder vector and vertical (0 = perfectly
// upright, 90 = lying flat). Image y grows downward.
function torsoAngleDegrees(landmarks) {
  var hip = _midpoint(landmarks[_L_HIP], landmarks[_R_HIP]);
  var shoulder = _midpoint(landmarks[_L_SHOULDER], landmarks[_R_SHOULDER]);
  var dx = shoulder[0] - hip[0], dy = hip[1] - shoulder[1];
  var radians = Math.atan2(Math.abs(dx), Math.abs(dy));
  return radians * 180 / Math.PI;
}

function handRaised(landmarks) {
  return landmarks[_L_WRIST].y < landmarks[_L_SHOULDER].y || landmarks[_R_WRIST].y < landmarks[_R_SHOULDER].y;
}

// landmarks: this frame's 33-point array from PoseLandmarkerResult.landmarks[0],
//   or null if no pose was detected this frame.
// state: the previous call's returned `state`, or {} to start.
// Returns {state, events}: events is [{type, message}], zero or more.
function trackPoseEvents(landmarks, state) {
  state = state || {};
  if (!landmarks) {
    return { state: {}, events: [] };
  }

  var hip = _midpoint(landmarks[_L_HIP], landmarks[_R_HIP]);
  var wasHip = state.hip;
  var movingNow = wasHip ? _distance(hip, wasHip) > POSE_MOVEMENT_THRESHOLD : false;
  var wasMoving = state.wasMoving || false;

  var angle = torsoAngleDegrees(landmarks);
  var fallenStreak = state.fallenStreak || 0;
  var wasFallen = state.wasFallen || false;
  var fallenNow = wasFallen;
  if (angle > TORSO_FALL_ANGLE_DEGREES) {
    fallenStreak += 1;
    if (fallenStreak >= POSE_FALL_STREAK_FRAMES) fallenNow = true;
  } else if (angle < TORSO_UPRIGHT_ANGLE_DEGREES) {
    fallenStreak = 0;
    fallenNow = false;
  }

  var raisedNow = handRaised(landmarks);
  var wasRaised = state.wasRaised || false;

  var events = [];
  if (movingNow && !wasMoving) events.push({ type: "movement", message: "Movement detected (pose)" });
  if (fallenNow && !wasFallen) events.push({ type: "falling", message: "Falling down detected (pose)" });
  if (raisedNow && !wasRaised) events.push({ type: "gesture", message: "Hand raised (pose)" });

  return {
    state: { hip: hip, wasMoving: movingNow, wasFallen: fallenNow, fallenStreak: fallenStreak, wasRaised: raisedNow },
    events: events,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    trackPoseEvents: trackPoseEvents,
    torsoAngleDegrees: torsoAngleDegrees,
    handRaised: handRaised,
    POSE_MOVEMENT_THRESHOLD: POSE_MOVEMENT_THRESHOLD,
    TORSO_FALL_ANGLE_DEGREES: TORSO_FALL_ANGLE_DEGREES,
    TORSO_UPRIGHT_ANGLE_DEGREES: TORSO_UPRIGHT_ANGLE_DEGREES,
    POSE_FALL_STREAK_FRAMES: POSE_FALL_STREAK_FRAMES,
  };
}
