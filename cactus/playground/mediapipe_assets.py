import hashlib
import os
import shutil
import urllib.request
from pathlib import Path

_PACKAGE_VERSION = "1.5.0"
_BASE_URL = f"https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@{_PACKAGE_VERSION}"
_MODEL_REPO = "litert-community/MediaPipe-PoseLandmarker-Lite"
_MODEL_FILENAME = "pose_landmarker_lite.task"

# cache-relative path -> (path under the npm package, expected sha256)
_FILES = {
    "vision_bundle.mjs": ("vision_bundle.mjs", "841243fae6e875aabc14ee1578edb8ca3eb718aaa2914685dedb9ad198a5e43e"),
    "wasm/vision_wasm_internal.js": ("wasm/vision_wasm_internal.js", "67b4ad679449712b3711f2979a580f893980e05e6ccec74c89149094387ed8b4"),
    "wasm/vision_wasm_internal.wasm": ("wasm/vision_wasm_internal.wasm", "19a52123f13011bc106556d5c40f5deda922e01220ebb9acca9b2c7292bd0122"),
    "wasm/vision_wasm_module_internal.js": ("wasm/vision_wasm_module_internal.js", "359a23ccd39f2f4184bc5938d5788c859eff7f0760c36dc29b5facc3522210c8"),
    "wasm/vision_wasm_module_internal.wasm": ("wasm/vision_wasm_module_internal.wasm", "9551169cf8ba633aef26ce709ec4fc9084540b119706440f66ce8f967418cf1a"),
}
_MODEL_SHA256 = "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a"


def cache_dir():
    root = os.environ.get("XDG_CACHE_HOME", os.path.expanduser("~/.cache"))
    return Path(root) / "cactus" / "mediapipe" / _PACKAGE_VERSION


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _download(url, dest, expected_sha256):
    if dest.exists() and _sha256(dest) == expected_sha256:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".tmp")
    try:
        urllib.request.urlretrieve(url, tmp)
        if _sha256(tmp) != expected_sha256:
            raise RuntimeError(f"checksum mismatch downloading {url}")
        tmp.replace(dest)
    finally:
        if tmp.exists():
            tmp.unlink()


def ensure_assets():
    """Downloads the WASM runtime and pose model into cache_dir() if not
    already present and verified. Safe to call every time the server
    starts - a no-op once cached."""
    base = cache_dir()
    for relative_path, (package_path, sha256) in _FILES.items():
        _download(f"{_BASE_URL}/{package_path}", base / relative_path, sha256)

    from huggingface_hub import hf_hub_download
    cached = hf_hub_download(repo_id=_MODEL_REPO, filename=_MODEL_FILENAME)
    if _sha256(cached) != _MODEL_SHA256:
        raise RuntimeError(f"checksum mismatch for {_MODEL_FILENAME}")
    model_dest = base / _MODEL_FILENAME
    if not model_dest.exists() or _sha256(model_dest) != _MODEL_SHA256:
        model_dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = model_dest.with_suffix(model_dest.suffix + ".tmp")
        try:
            shutil.copyfile(cached, tmp)
            if _sha256(tmp) != _MODEL_SHA256:
                raise RuntimeError(f"checksum mismatch for {_MODEL_FILENAME}")
            tmp.replace(model_dest)
        finally:
            if tmp.exists():
                tmp.unlink()
    return base
