import { FilesetResolver, PoseLandmarker } from "/mediapipe/vision_bundle.mjs";

var poseLandmarker = null;
var poseState = {};
var poseRunning = false;

async function initPoseLandmarker() {
  var vision = await FilesetResolver.forVisionTasks("/mediapipe/wasm");
  poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: "/mediapipe/pose_landmarker_lite.task" },
    runningMode: "VIDEO",
    numPoses: 1,
  });
}

function posedEvent(evt) {
  if (evt.type === "movement" || evt.type === "falling" || evt.type === "gesture") {
    sendAlert(evt);
  } else {
    renderAlert(evt);
  }
}

function poseLoop() {
  if (!poseRunning) return;
  var result = poseLandmarker.detectForVideo(video, performance.now());
  var landmarks = result.landmarks && result.landmarks[0] ? result.landmarks[0] : null;
  var tracked = trackPoseEvents(landmarks, poseState);
  poseState = tracked.state;
  tracked.events.forEach(posedEvent);
  requestAnimationFrame(poseLoop);
}

async function startPose() {
  if (!poseLandmarker) await initPoseLandmarker();
  poseRunning = true;
  poseState = {};
  requestAnimationFrame(poseLoop);
}

function stopPose() {
  poseRunning = false;
  poseState = {};
}

window.addEventListener("cactus:camera-started", startPose);
window.addEventListener("cactus:camera-stopped", stopPose);
