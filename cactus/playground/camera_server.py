import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

_DIR = Path(__file__).parent
_STATIC = {"/": "camera.html", "/camera.html": "camera.html",
           "/camera.js": "camera.js", "/camera.css": "camera.css", "/style.css": "style.css"}
_CTYPE = {".html": "text/html; charset=utf-8",
          ".js": "application/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8"}


class Engine:
    def __init__(self, weights=None):
        self.weights = weights
        self.name = "mirage (base)"
        self.model = None

    def load(self):
        from .. import Mirage
        self.model = Mirage(weights=self.weights)
        if self.weights:
            import os
            self.name = os.path.basename(self.weights)

    def describe(self, jpeg_bytes):
        return self.model.describe(jpeg_bytes, fields=["bbox"])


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
        elif path == "/model":
            self._send(200, json.dumps({"name": self.engine.name}))
        else:
            self._send(404, b"not found", "text/plain")

    def do_POST(self):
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
    print("cactus mirage camera: downloading and initializing the model...", flush=True)
    engine.load()
    _Handler.engine = engine
    server = ThreadingHTTPServer((args.host, args.port), _Handler)
    print(f"cactus mirage camera ready: http://{args.host}:{args.port}  ({engine.name})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.shutdown()
