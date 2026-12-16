var video = document.getElementById("video");
var canvas = document.getElementById("canvas");
var startBtn = document.getElementById("startBtn");
var stopBtn = document.getElementById("stopBtn");
var hint = document.getElementById("hint");
var overlay = document.getElementById("overlay");
var roleList = document.getElementById("roleList");
var addRoleBtn = document.getElementById("addRoleBtn");
var saveBtn = document.getElementById("saveBtn");
var saveHint = document.getElementById("saveHint");
var running = false;
var frameWidth = 0;
var frameHeight = 0;
var config = { roles: {}, zones: [] };

fetch("/model").then(function (r) { return r.json(); })
  .then(function (data) { document.getElementById("modelName").textContent = data.name; })
  .catch(function () {});

fetch("/config").then(function (r) { return r.json(); })
  .then(function (data) { config = data; renderRoles(); })
  .catch(function () {});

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
      renderRoles();
    });
    nameInput.addEventListener("change", function () {
      var newName = nameInput.value.trim();
      if (!newName || newName === role) { nameInput.value = role; return; }
      config.roles[newName] = config.roles[role];
      delete config.roles[role];
      renderRoles();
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
    loop();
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
});
