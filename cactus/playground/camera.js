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
var confirmList = document.getElementById("confirmList");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var prevIds = new Set();
var config = { roles: {}, zones: [] };
var eventState = { humans: [] };
var gateState = { tracks: [] };
var activePulses = {};

fetch("/model").then(function (r) { return r.json(); })
  .then(function (data) { document.getElementById("modelName").textContent = data.name; })
  .catch(function () {});

fetch("/config").then(function (r) { return r.json(); })
  .then(function (data) { config = data; renderZones(); })
  .catch(function () {});

window.addEventListener("resize", renderZones);

function renderZones() {
  var rect = videoRect(video);
  zoneOverlay.style.left = rect.left + "px";
  zoneOverlay.style.top = rect.top + "px";
  zoneOverlay.style.width = rect.width + "px";
  zoneOverlay.style.height = rect.height + "px";
  zoneOverlay.innerHTML = "";
  (config.zones || []).forEach(function (zone) {
    var div = el("div", "zone-box zone-" + zone.role);
    div.style.left = (zone.points[0] * 100) + "%";
    div.style.top = (zone.points[1] * 100) + "%";
    div.style.width = ((zone.points[2] - zone.points[0]) * 100) + "%";
    div.style.height = ((zone.points[3] - zone.points[1]) * 100) + "%";
    div.appendChild(el("span", "zone-tag", zone.role));
    zoneOverlay.appendChild(div);
  });
}

function renderAlert(evt) {
  var row = el("div", "side-item alert-" + evt.type, new Date().toLocaleTimeString() + " - " + evt.message);
  alertList.insertBefore(row, alertList.firstChild);
  return row;
}

function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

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

function appendEmailStatus(row, status) {
  var text = status === "sent" ? "email sent"
    : status === "queued" ? "email queued"
    : status === "offline" ? "email queued (offline)"
    : "email not configured";
  row.appendChild(el("span", "alert-email-status", " · " + text));
}

function sendAlert(evt) {
  var row = renderAlert(evt);
  fetch("/alert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(evt) })
    .then(function (r) { return r.json(); })
    .then(function (result) { appendEmailStatus(row, result.email.status); })
    .catch(function () { appendEmailStatus(row, "offline"); });
}

// Best-effort name: use what the model gave it; otherwise fall back to a
// per-frame ordinal so every box still gets a stable-looking label.
function labelFor(o, role, ordinal) {
  if (o.name) return role === "human" ? "Human: " + o.name : o.name;
  return (role === "human" ? "Human " : "Object ") + ordinal;
}

function updateOverlay(objects) {
  var rect = videoRect(video);
  overlay.style.left = rect.left + "px";
  overlay.style.top = rect.top + "px";
  overlay.style.width = rect.width + "px";
  overlay.style.height = rect.height + "px";
  overlay.innerHTML = "";
  leftList.innerHTML = "";
  rightList.innerHTML = "";

  var gated = gateObjects(objects, config, gateState);
  gateState = gated.gateState;
  renderConfirmRows(gated.pending);
  gated.events.forEach(function (e) { e.type === "identified" ? renderAlert(e) : sendAlert(e); });

  var tracked = trackEvents(gated.objectsForEvents, config, eventState);
  eventState = tracked.state;
  var now = performance.now();
  tracked.events.forEach(sendAlert);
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
    var gateEntry = gated.byIndex[i];
    var category = gateEntry && gateEntry.status === "confirmed" ? categoryForRole(gateEntry.role) : null;
    var categoryClass = category ? " role-" + category : "";
    var className = (human ? "human" : "object") + (isNew ? " new" : "") + pulseClass + categoryClass;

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

function captureFrame() {
  var scale = Math.min(1, 640 / video.videoWidth);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  frameWidth = canvas.width;
  frameHeight = canvas.height;
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.7); });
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
    renderZones();
    loop();
    window.dispatchEvent(new Event("cactus:camera-started"));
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
  eventState = { humans: [] };
  gateState = { tracks: [] };
  activePulses = {};
  window.dispatchEvent(new Event("cactus:camera-stopped"));
});
