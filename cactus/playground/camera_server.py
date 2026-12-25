import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import mailer
from . import mediapipe_assets

_DIR = Path(__file__).parent
_CONFIG_PATH = _DIR / "admin_config.json"
_QUEUE_PATH = _DIR / "alert_queue.json"
_STATIC = {"/": "camera.html", "/camera.html": "camera.html",
           "/camera.js": "camera.js", "/camera.css": "camera.css", "/style.css": "style.css",
           "/detect.js": "detect.js",
           "/pose_events.js": "pose_events.js", "/pose.js": "pose.js",
           "/admin": "admin.html", "/admin.html": "admin.html",
           "/admin.js": "admin.js", "/admin.css": "admin.css"}
_CTYPE = {".html": "text/html; charset=utf-8",
          ".js": "application/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8"}
_MEDIAPIPE_CTYPE = {".mjs": "text/javascript; charset=utf-8",
                    ".js": "application/javascript; charset=utf-8",
                    ".wasm": "application/wasm",
                    ".task": "application/octet-stream"}


def _resolve_mediapipe_path(path):
    base = mediapipe_assets.cache_dir().resolve()
    candidate = (base / path[len("/mediapipe/"):]).resolve()
    if candidate != base and base not in candidate.parents:
        return None
    if not candidate.is_file():
        return None
    return candidate

_DEFAULT_CONFIG = {
    "roles": {
        "human": ["person", "human", "man", "woman", "boy", "girl", "child", "face", "people"],
        "bed": ["bed"],
        "knife": ["knife"],
        "pen": ["pen"],
        "mobile": ["mobile", "phone", "cell phone", "smartphone"],
        "bottle": ["bottle"],
    },
    "zones": [],
}


def _validate_config(data):
    if not isinstance(data, dict) or set(data) != {"roles", "zones"}:
        raise ValueError("config must have exactly 'roles' and 'zones' keys")
    roles = data["roles"]
    if not isinstance(roles, dict) or not roles:
        raise ValueError("roles must be a nonempty dict")
    for role, keywords in roles.items():
        if not isinstance(role, str) or not role:
            raise ValueError("each role name must be a nonempty string")
        if not isinstance(keywords, list) or not all(isinstance(k, str) for k in keywords):
            raise ValueError(f"keywords for role {role!r} must be a list of strings")
    zones = data["zones"]
    if not isinstance(zones, list):
        raise ValueError("zones must be a list")
    for zone in zones:
        if not isinstance(zone, dict) or set(zone) != {"role", "points"}:
            raise ValueError("each zone must have exactly 'role' and 'points' keys")
        if zone["role"] not in roles:
            raise ValueError(f"zone role {zone['role']!r} is not a configured role")
        points = zone["points"]
        if (not isinstance(points, list) or len(points) != 4
                or not all(isinstance(p, (int, float)) and 0 <= p <= 1 for p in points)):
            raise ValueError("zone points must be 4 numbers between 0 and 1")
    return {"roles": roles, "zones": zones}


def _load_config(path):
    try:
        with open(path, encoding="utf-8") as source:
            return _validate_config(json.load(source))
    except (OSError, ValueError):
        return json.loads(json.dumps(_DEFAULT_CONFIG))


def _save_config(path, config):
    validated = _validate_config(config)
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(validated, indent=2), encoding="utf-8")
    tmp.replace(path)
    return validated


class Engine:
    def __init__(self, weights=None, config_path=_CONFIG_PATH, queue_path=_QUEUE_PATH):
        self.weights = weights
        self.name = "mirage (base)"
        self.model = None
        self.config_path = Path(config_path)
        self.config = _load_config(self.config_path)
        self.queue_path = Path(queue_path)
        self.smtp_config = mailer.load_smtp_config()
        mailer.flush_queue(self.queue_path, self.smtp_config)

    def load(self):
        from .. import Mirage
        self.model = Mirage(weights=self.weights)
        if self.weights:
            import os
            self.name = os.path.basename(self.weights)

    def describe(self, jpeg_bytes):
        return self.model.describe(jpeg_bytes, fields=["bbox"])

    def save_config(self, config):
        self.config = _save_config(self.config_path, config)
        return self.config


class _Handler(BaseHTTPRequestHandler):
    engine = None

    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, (bytes, bytearray)) else body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in _STATIC:
            f = _DIR / _STATIC[path]
            self._send(200, f.read_bytes(), _CTYPE[f.suffix])
        elif path.startswith("/mediapipe/"):
            f = _resolve_mediapipe_path(path)
            if f is None:
                self._send(404, b"not found", "text/plain")
                return
            self._send(200, f.read_bytes(), _MEDIAPIPE_CTYPE.get(f.suffix, "application/octet-stream"))
        elif path == "/model":
            self._send(200, json.dumps({"name": self.engine.name}))
        elif path == "/config":
            self._send(200, json.dumps(self.engine.config))
        else:
            self._send(404, b"not found", "text/plain")

    def do_POST(self):
        if self.path == "/config":
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length))
                self._send(200, json.dumps(self.engine.save_config(data)))
            except Exception as exc:
                self._send(400, json.dumps({"error": str(exc)}))
            return
        if self.path == "/alert":
            try:
                length = int(self.headers.get("Content-Length", 0))
                data = json.loads(self.rfile.read(length))
                subject = "Cactus Camera Alert: " + data.get("type", "alert").capitalize()
                body = data.get("message", "")
                status = mailer.send_or_queue(self.engine.queue_path, subject, body, self.engine.smtp_config)
                self._send(200, json.dumps({"email": {"status": status}}))
            except Exception as exc:
                self._send(400, json.dumps({"error": str(exc)}))
            return
        if self.path != "/describe":
            self._send(404, b"not found", "text/plain")
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            frame = self.rfile.read(length)
            self._send(200, json.dumps(self.engine.describe(frame)))
        except Exception as exc:
            self._send(200, json.dumps({"error": str(exc)}))

    def log_message(self, *args):
        pass


def main(args):
    engine = Engine(weights=getattr(args, "weights", None))
    print("cactus mirage camera: downloading and initializing the model and pose assets...", flush=True)
    engine.load()
    mediapipe_assets.ensure_assets()
    _Handler.engine = engine
    server = ThreadingHTTPServer((args.host, args.port), _Handler)
    print(f"cactus mirage camera ready: http://{args.host}:{args.port}  ({engine.name})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.shutdown()
