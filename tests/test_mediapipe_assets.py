import hashlib

import pytest

from cactus.playground import mediapipe_assets


def _sha256_hex(data):
    return hashlib.sha256(data).hexdigest()


def test_ensure_assets_downloads_and_verifies_wasm_files(tmp_path, monkeypatch):
    monkeypatch.setattr(mediapipe_assets, "cache_dir", lambda: tmp_path)
    content = b"fake-wasm-bytes"
    monkeypatch.setattr(mediapipe_assets, "_FILES", {
        "wasm/vision_wasm_internal.wasm": ("wasm/vision_wasm_internal.wasm", _sha256_hex(content)),
    })

    def fake_urlretrieve(url, dest):
        from pathlib import Path
        Path(dest).write_bytes(content)

    monkeypatch.setattr(mediapipe_assets.urllib.request, "urlretrieve", fake_urlretrieve)
    monkeypatch.setattr("huggingface_hub.hf_hub_download", lambda **kwargs: str(_write_model(tmp_path)))
    monkeypatch.setattr(mediapipe_assets, "_MODEL_SHA256", _sha256_hex(b"fake-model-bytes"))

    mediapipe_assets.ensure_assets()

    dest = tmp_path / "wasm" / "vision_wasm_internal.wasm"
    assert dest.read_bytes() == content


def _write_model(tmp_path):
    path = tmp_path / "_hf_cache_model.task"
    path.write_bytes(b"fake-model-bytes")
    return path


def test_ensure_assets_raises_on_wasm_checksum_mismatch(tmp_path, monkeypatch):
    monkeypatch.setattr(mediapipe_assets, "cache_dir", lambda: tmp_path)
    monkeypatch.setattr(mediapipe_assets, "_FILES", {
        "wasm/vision_wasm_internal.wasm": ("wasm/vision_wasm_internal.wasm", _sha256_hex(b"expected")),
    })

    def fake_urlretrieve(url, dest):
        from pathlib import Path
        Path(dest).write_bytes(b"corrupted")

    monkeypatch.setattr(mediapipe_assets.urllib.request, "urlretrieve", fake_urlretrieve)

    with pytest.raises(RuntimeError):
        mediapipe_assets.ensure_assets()
    assert not (tmp_path / "wasm" / "vision_wasm_internal.wasm").exists()
    assert not (tmp_path / "wasm" / "vision_wasm_internal.wasm.tmp").exists()


def test_ensure_assets_skips_download_when_already_cached_and_verified(tmp_path, monkeypatch):
    monkeypatch.setattr(mediapipe_assets, "cache_dir", lambda: tmp_path)
    content = b"already-here"
    monkeypatch.setattr(mediapipe_assets, "_FILES", {
        "vision_bundle.mjs": ("vision_bundle.mjs", _sha256_hex(content)),
    })
    (tmp_path / "vision_bundle.mjs").write_bytes(content)

    def fail_if_called(url, dest):
        raise AssertionError("must not re-download an already-verified file")

    monkeypatch.setattr(mediapipe_assets.urllib.request, "urlretrieve", fail_if_called)
    monkeypatch.setattr("huggingface_hub.hf_hub_download", lambda **kwargs: str(_write_model(tmp_path)))
    monkeypatch.setattr(mediapipe_assets, "_MODEL_SHA256", _sha256_hex(b"fake-model-bytes"))

    mediapipe_assets.ensure_assets()


def test_ensure_assets_raises_on_model_checksum_mismatch(tmp_path, monkeypatch):
    monkeypatch.setattr(mediapipe_assets, "cache_dir", lambda: tmp_path)
    monkeypatch.setattr(mediapipe_assets, "_FILES", {})
    monkeypatch.setattr("huggingface_hub.hf_hub_download", lambda **kwargs: str(_write_model(tmp_path)))
    monkeypatch.setattr(mediapipe_assets, "_MODEL_SHA256", _sha256_hex(b"not-the-right-bytes"))

    with pytest.raises(RuntimeError):
        mediapipe_assets.ensure_assets()


def test_ensure_assets_reverifies_and_repairs_a_corrupted_cached_model_file(tmp_path, monkeypatch):
    monkeypatch.setattr(mediapipe_assets, "cache_dir", lambda: tmp_path)
    monkeypatch.setattr(mediapipe_assets, "_FILES", {})

    correct_content = b"fake-model-bytes"
    monkeypatch.setattr(mediapipe_assets, "_MODEL_SHA256", _sha256_hex(correct_content))
    monkeypatch.setattr("huggingface_hub.hf_hub_download", lambda **kwargs: str(_write_model(tmp_path)))

    # Pre-populate the destination with a corrupted file
    model_dest = tmp_path / mediapipe_assets._MODEL_FILENAME
    model_dest.parent.mkdir(parents=True, exist_ok=True)
    corrupted_content = b"corrupted-model-data"
    model_dest.write_bytes(corrupted_content)

    # Verify the corrupted file is there before calling ensure_assets
    assert model_dest.exists()
    assert model_dest.read_bytes() == corrupted_content

    # Call ensure_assets; it should detect the checksum mismatch and repair it
    mediapipe_assets.ensure_assets()

    # Verify the corrupted file was replaced with the correct one
    assert model_dest.read_bytes() == correct_content
    # Verify no temporary file was left behind
    tmp_file = model_dest.with_suffix(model_dest.suffix + ".tmp")
    assert not tmp_file.exists()
