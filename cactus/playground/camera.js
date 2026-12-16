var video = document.getElementById("video");
var canvas = document.getElementById("canvas");
var startBtn = document.getElementById("startBtn");
var stopBtn = document.getElementById("stopBtn");
var hint = document.getElementById("hint");
var overlay = document.getElementById("overlay");
var leftList = document.getElementById("leftList");
var rightList = document.getElementById("rightList");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var prevIds = new Set();
var HUMAN_RE = /person|human|man|woman|boy|girl|child|face|people/i;

function isHuman(name) {
  return HUMAN_RE.test(name || "");
}

// bbox arrives either as fractions of the frame (0..1) or raw pixel
// coordinates - the native model doesn't document which, so detect by
// magnitude. Adjust here if real footage proves this guess wrong.
function toFraction(bbox) {
  var maxVal = Math.max(bbox[0], bbox[1], bbox[2], bbox[3]);
  if (maxVal <= 1.5 || !frameWidth || !frameHeight) return bbox;
  return [bbox[0] / frameWidth, bbox[1] / frameHeight, bbox[2] / frameWidth, bbox[3] / frameHeight];
}

// video uses object-fit:contain, so the rendered image is letterboxed
// inside the element - map the overlay to the actual visible image rect.
function videoRect() {
  var cw = video.clientWidth, ch = video.clientHeight;
  var vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return { left: 0, top: 0, width: cw, height: ch };
  var scale = Math.min(cw / vw, ch / vh);
  var w = vw * scale, h = vh * scale;
  return { left: (cw - w) / 2, top: (ch - h) / 2, width: w, height: h };
}

// Best-effort name: use what the model gave it; otherwise fall back to a
// per-frame ordinal so every box still gets a stable-looking label.
function labelFor(o, human, ordinal) {
  if (o.name) return human ? "Human: " + o.name : o.name;
  return (human ? "Human " : "Object ") + ordinal;
}

function updateOverlay(objects) {
  var rect = videoRect();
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
    var human = isHuman(o.name);
    var label = labelFor(o, human, human ? ++humanCount : ++objectCount);

    var identity = o.id != null ? o.id : label;
    currentIds.add(identity);
    var isNew = !prevIds.has(identity);
    var box = toFraction(o.bbox);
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

fetch("/model").then(function (r) { return r.json(); })
  .then(function (data) { document.getElementById("modelName").textContent = data.name; })
  .catch(function () {});

function captureFrame() {
  var scale = Math.min(1, 640 / video.videoWidth);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  frameWidth = canvas.width;
  frameHeight = canvas.height;
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.7); });
}

function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderFrame(result, elapsedMs) {
  updateOverlay(result.objects || []);
  var lines = (result.text || []).map(function (t) { return typeof t === "string" ? t : t.string; });
  hint.textContent = Math.round(elapsedMs) + "ms" + (lines.length ? " - " + lines.join(" / ") : "");
}

async function loop() {
  while (running) {
    var started = performance.now();
    var blob = await captureFrame();
    try {
      var response = await fetch("/describe", { method: "POST", body: blob });
      var result = await response.json();
      if (result.error) {
        hint.textContent = result.error;
      } else {
        renderFrame(result, performance.now() - started);
      }
    } catch (err) {
      hint.textContent = String(err);
    }
  }
}

startBtn.addEventListener("click", async function () {
  try {
    var stream = await navigator.mediaDevices.getUserMedia({ video: true });
    video.srcObject = stream;
    await video.play();
    running = true;
    startBtn.disabled = true;
    stopBtn.disabled = false;
    hint.textContent = "Reading what the camera sees, frame by frame...";
    loop();
  } catch (err) {
    hint.textContent = "Could not open the camera: " + err.message;
  }
});

stopBtn.addEventListener("click", function () {
  running = false;
  var stream = video.srcObject;
  if (stream) {
    stream.getTracks().forEach(function (track) { track.stop(); });
  }
  video.srcObject = null;
  startBtn.disabled = false;
  stopBtn.disabled = true;
  hint.textContent = "Grabs a frame, describes it, then grabs the next - as fast as the model runs.";
  overlay.innerHTML = "";
  leftList.innerHTML = "";
  rightList.innerHTML = "";
  prevIds = new Set();
});
