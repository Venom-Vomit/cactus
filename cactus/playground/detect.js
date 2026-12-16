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
