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

fetch("/model").then(function (r) { return r.json(); })
  .then(function (data) { document.getElementById("modelName").textContent = data.name; })
  .catch(function () {});

fetch("/config").then(function (r) { return r.json(); })
  .then(function (data) {
    config = data;
    renderRoles();
    renderZoneRoleOptions();
    renderZones();
    renderZoneList();
  })
  .catch(function () {});

window.addEventListener("resize", renderZones);

function renderZoneRoleOptions() {
  zoneRoleSelect.innerHTML = "";
  Object.keys(config.roles).forEach(function (role) {
    var opt = document.createElement("option");
    opt.value = role;
    opt.textContent = role;
    zoneRoleSelect.appendChild(opt);
  });
}

function renderZones() {
  var rect = videoRect(video);
  zoneOverlay.style.left = rect.left + "px";
  zoneOverlay.style.top = rect.top + "px";
  zoneOverlay.style.width = rect.width + "px";
  zoneOverlay.style.height = rect.height + "px";
  zoneOverlay.innerHTML = "";
  config.zones.forEach(function (zone) {
    var div = el("div", "zone-box zone-" + zone.role);
    div.style.left = (zone.points[0] * 100) + "%";
    div.style.top = (zone.points[1] * 100) + "%";
    div.style.width = ((zone.points[2] - zone.points[0]) * 100) + "%";
    div.style.height = ((zone.points[3] - zone.points[1]) * 100) + "%";
    div.appendChild(el("span", "zone-tag", zone.role));
    zoneOverlay.appendChild(div);
  });
}

function renderZoneList() {
  zoneListUI.innerHTML = "";
  config.zones.forEach(function (zone, index) {
    var row = el("div", "zone-row");
    row.appendChild(el("span", "zone-row-label", zone.role));
    var removeBtn = el("button", "btn-ghost role-remove", "Remove");
    removeBtn.addEventListener("click", function () {
      config.zones.splice(index, 1);
      renderZones();
      renderZoneList();
    });
    row.appendChild(removeBtn);
    zoneListUI.appendChild(row);
  });
}

drawZoneBtn.addEventListener("click", function () {
  drawingZone = !drawingZone;
  drawZoneBtn.textContent = drawingZone ? "Click-drag on the video..." : "Draw zone";
});

video.parentElement.addEventListener("mousedown", function (e) {
  if (!drawingZone) return;
  var wrapRect = video.parentElement.getBoundingClientRect();
  dragStart = { x: e.clientX - wrapRect.left, y: e.clientY - wrapRect.top };
});

video.parentElement.addEventListener("mouseup", function (e) {
  if (!drawingZone || !dragStart) return;
  var rect = videoRect(video);
  var wrapRect = video.parentElement.getBoundingClientRect();
  var endX = e.clientX - wrapRect.left, endY = e.clientY - wrapRect.top;
  var x1 = (Math.min(dragStart.x, endX) - rect.left) / rect.width;
  var y1 = (Math.min(dragStart.y, endY) - rect.top) / rect.height;
  var x2 = (Math.max(dragStart.x, endX) - rect.left) / rect.width;
  var y2 = (Math.max(dragStart.y, endY) - rect.top) / rect.height;
  dragStart = null;
  drawingZone = false;
  drawZoneBtn.textContent = "Draw zone";
  if (x2 - x1 < 0.02 || y2 - y1 < 0.02) return;
  var clamp = function (v) { return Math.min(1, Math.max(0, v)); };
  config.zones.push({
    role: zoneRoleSelect.value,
    points: [clamp(x1), clamp(y1), clamp(x2), clamp(y2)],
  });
  renderZones();
  renderZoneList();
});

function updateTaggedList(objects) {
  taggedList.innerHTML = "";
  var presentRoles = {};
  objects.forEach(function (o) {
    var role = roleFor(o.name, config);
    if (role) presentRoles[role] = true;
  });
  Object.keys(presentRoles).forEach(function (role) {
    taggedList.appendChild(el("div", "side-item", capitalize(role) + " - detected"));
  });
  config.zones.forEach(function (zone) {
    taggedList.appendChild(el("div", "side-item", capitalize(zone.role) + " zone - configured"));
  });
  objects.forEach(function (o) {
    if (!o.bbox || o.bbox.length !== 4) return;
    var role = roleFor(o.name, config);
    if (!role) return;
    var box = toFraction(o.bbox, frameWidth, frameHeight);
    var cx = (box[0] + box[2]) / 2, cy = (box[1] + box[3]) / 2;
    config.zones.forEach(function (zone) {
      if (zone.role === role) return;
      var p = zone.points;
      if (cx >= p[0] && cx <= p[2] && cy >= p[1] && cy <= p[3]) {
        taggedList.appendChild(el("div", "side-item new", capitalize(role) + " inside " + zone.role + " zone"));
      }
    });
  });
}

function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function renderAlert(evt) {
  var row = el("div", "side-item alert-" + evt.type, new Date().toLocaleTimeString() + " - " + evt.message);
  alertList.insertBefore(row, alertList.firstChild);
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

function renderRoles() {
  roleList.innerHTML = "";
  Object.keys(config.roles).forEach(function (role) {
    var row = el("div", "role-row");
    var nameInput = el("input", "role-name-input");
    nameInput.value = role;
    var keywordsInput = el("input", "role-keywords-input");
    keywordsInput.value = config.roles[role].join(", ");
    var removeBtn = el("button", "btn-ghost role-remove", "Remove");
    removeBtn.addEventListener("click", function () {
      delete config.roles[role];
      config.zones = config.zones.filter(function (zone) { return zone.role !== role; });
      renderRoles();
      renderZoneRoleOptions();
      renderZones();
      renderZoneList();
    });
    nameInput.addEventListener("change", function () {
      var newName = nameInput.value.trim();
      if (!newName || newName === role) { nameInput.value = role; return; }
      config.roles[newName] = config.roles[role];
      delete config.roles[role];
      config.zones.forEach(function (zone) {
        if (zone.role === role) zone.role = newName;
      });
      renderRoles();
      renderZones();
      renderZoneList();
    });
    keywordsInput.addEventListener("change", function () {
      config.roles[role] = keywordsInput.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    });
    row.appendChild(nameInput);
    row.appendChild(keywordsInput);
    row.appendChild(removeBtn);
    roleList.appendChild(row);
  });
}

addRoleBtn.addEventListener("click", function () {
  var name = "role" + (Object.keys(config.roles).length + 1);
  config.roles[name] = [];
  renderRoles();
  renderZoneRoleOptions();
});

saveBtn.addEventListener("click", async function () {
  try {
    var response = await fetch("/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    var body = await response.json();
    if (!response.ok) throw new Error(body.error || "save failed");
    config = body;
    renderRoles();
    saveHint.textContent = "Saved.";
  } catch (err) {
    saveHint.textContent = "Error: " + err.message;
  }
});

function captureFrame() {
  var scale = Math.min(1, 640 / video.videoWidth);
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  frameWidth = canvas.width;
  frameHeight = canvas.height;
  canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.7); });
}

function updateOverlay(objects) {
  var rect = videoRect(video);
  overlay.style.left = rect.left + "px";
  overlay.style.top = rect.top + "px";
  overlay.style.width = rect.width + "px";
  overlay.style.height = rect.height + "px";
  overlay.innerHTML = "";

  var gated = gateObjects(objects, config, gateState);
  gateState = gated.gateState;
  renderConfirmRows(gated.pending);
  gated.events.forEach(function (e) { e.type === "identified" ? renderAlert(e) : sendAlert(e); });

  var tracked = trackEvents(gated.objectsForEvents, config, eventState);
  eventState = tracked.state;
  var now = performance.now();
  tracked.events.forEach(sendAlert);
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
    var gateEntry = gated.byIndex[i];
    var category = gateEntry && gateEntry.status === "confirmed" ? categoryForRole(gateEntry.role) : null;
    var categoryClass = category ? " role-" + category : "";

    var div = el("div", "obj-box " + (human ? "human" : "object") + pulseClass + categoryClass);
    div.style.left = (box[0] * 100) + "%";
    div.style.top = (box[1] * 100) + "%";
    div.style.width = ((box[2] - box[0]) * 100) + "%";
    div.style.height = ((box[3] - box[1]) * 100) + "%";
    div.appendChild(el("span", "obj-tag", label));
    overlay.appendChild(div);
  });
  updateTaggedList(objects);
}

async function loop() {
  while (running) {
    var blob = await captureFrame();
    try {
      var response = await fetch("/describe", { method: "POST", body: blob });
      var result = await response.json();
      if (!result.error) updateOverlay(result.objects || []);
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
    hint.textContent = "Tagging live detections...";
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
  if (stream) stream.getTracks().forEach(function (track) { track.stop(); });
  video.srcObject = null;
  startBtn.disabled = false;
  stopBtn.disabled = true;
  hint.textContent = "Start the camera to tag roles against live detections.";
  overlay.innerHTML = "";
  eventState = { humans: [] };
  gateState = { tracks: [] };
  activePulses = {};
  window.dispatchEvent(new Event("cactus:camera-stopped"));
});
