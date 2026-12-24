import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

import pytest

from cactus.playground import camera_server as cs
from cactus.playground import mailer


def test_validate_config_accepts_well_formed_data():
    config = {"roles": {"human": ["person"]}, "zones": [{"role": "human", "points": [0.1, 0.2, 0.3, 0.4]}]}
    assert cs._validate_config(config) == config


@pytest.mark.parametrize("bad", [
    {"roles": {}, "zones": []},
    {"roles": {"human": "person"}, "zones": []},
    {"roles": {"human": ["person"]}, "zones": [{"role": "bed", "points": [0, 0, 1, 1]}]},
    {"roles": {"human": ["person"]}, "zones": [{"role": "human", "points": [0, 0, 1]}]},
    {"roles": {"human": ["person"]}, "zones": [{"role": "human", "points": [0, 0, 1, 1.5]}]},
    {"roles": {"human": ["person"]}},
])
def test_validate_config_rejects_malformed_data(bad):
    with pytest.raises(ValueError):
        cs._validate_config(bad)


def test_load_config_returns_default_when_file_is_missing(tmp_path):
    assert cs._load_config(tmp_path / "missing.json") == cs._DEFAULT_CONFIG


def test_load_config_returns_default_when_file_is_corrupt(tmp_path):
    path = tmp_path / "admin_config.json"
    path.write_text("not json", encoding="utf-8")
    assert cs._load_config(path) == cs._DEFAULT_CONFIG


def test_save_and_load_config_round_trips(tmp_path):
    path = tmp_path / "admin_config.json"
    config = {"roles": {"human": ["person"]}, "zones": []}
    cs._save_config(path, config)
    assert cs._load_config(path) == config


def test_save_config_rejects_invalid_config_without_writing(tmp_path):
    path = tmp_path / "admin_config.json"
    with pytest.raises(ValueError):
        cs._save_config(path, {"roles": {}, "zones": []})
    assert not path.exists()


@pytest.fixture
def server(tmp_path):
    engine = cs.Engine(config_path=tmp_path / "admin_config.json")
    handler = type("Handler", (cs._Handler,), {"engine": engine})
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{httpd.server_port}"
    finally:
        httpd.shutdown()
        thread.join()


def _get(url):
    with urllib.request.urlopen(url) as response:
        return response.status, json.loads(response.read())


def _post(url, body):
    request = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST")
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read())


def test_get_config_returns_default_when_no_file_saved(server):
    assert _get(f"{server}/config") == (200, cs._DEFAULT_CONFIG)


def test_post_config_persists_and_get_reflects_it(server):
    config = {"roles": {"human": ["person"], "bed": ["bed"]}, "zones": []}
    assert _post(f"{server}/config", config) == (200, config)
    assert _get(f"{server}/config") == (200, config)


def test_post_config_rejects_invalid_body_and_keeps_previous(server):
    good = {"roles": {"human": ["person"]}, "zones": []}
    _post(f"{server}/config", good)
    status, body = _post(f"{server}/config", {"roles": {}, "zones": []})
    assert status == 400 and "error" in body
    assert _get(f"{server}/config") == (200, good)


def test_engine_falls_back_to_default_when_config_file_is_corrupt(tmp_path):
    path = tmp_path / "admin_config.json"
    path.write_text("not json", encoding="utf-8")
    assert cs.Engine(config_path=path).config == cs._DEFAULT_CONFIG


def _start_server(engine):
    handler = type("Handler", (cs._Handler,), {"engine": engine})
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, thread


def test_post_alert_returns_not_configured_when_smtp_env_missing(tmp_path, monkeypatch):
    for key in ["SMTP_HOST", "SMTP_PORT", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_FROM", "ALERT_EMAIL_TO"]:
        monkeypatch.delenv(key, raising=False)
    engine = cs.Engine(config_path=tmp_path / "admin_config.json", queue_path=tmp_path / "alert_queue.json")
    httpd, thread = _start_server(engine)
    try:
        status, body = _post(f"http://127.0.0.1:{httpd.server_port}/alert",
                              {"type": "movement", "message": "Movement detected"})
        assert status == 200 and body == {"email": {"status": "not_configured"}}
    finally:
        httpd.shutdown()
        thread.join()


def test_post_alert_returns_sent_when_send_succeeds(tmp_path, monkeypatch):
    monkeypatch.setenv("SMTP_HOST", "h")
    monkeypatch.setenv("SMTP_PORT", "587")
    monkeypatch.setenv("SMTP_USERNAME", "u")
    monkeypatch.setenv("SMTP_PASSWORD", "p")
    monkeypatch.setenv("SMTP_FROM", "f@x.com")
    monkeypatch.setenv("ALERT_EMAIL_TO", "t@x.com")
    monkeypatch.setattr(mailer, "send_email", lambda subject, body, config: None)
    engine = cs.Engine(config_path=tmp_path / "admin_config.json", queue_path=tmp_path / "alert_queue.json")
    httpd, thread = _start_server(engine)
    try:
        status, body = _post(f"http://127.0.0.1:{httpd.server_port}/alert",
                              {"type": "danger", "message": "Holding a knife detected"})
        assert status == 200 and body == {"email": {"status": "sent"}}
    finally:
        httpd.shutdown()
        thread.join()


def test_post_alert_returns_queued_when_send_fails(tmp_path, monkeypatch):
    monkeypatch.setenv("SMTP_HOST", "h")
    monkeypatch.setenv("SMTP_PORT", "587")
    monkeypatch.setenv("SMTP_USERNAME", "u")
    monkeypatch.setenv("SMTP_PASSWORD", "p")
    monkeypatch.setenv("SMTP_FROM", "f@x.com")
    monkeypatch.setenv("ALERT_EMAIL_TO", "t@x.com")

    def fake_send(subject, body, config):
        raise RuntimeError("no internet")

    monkeypatch.setattr(mailer, "send_email", fake_send)
    queue_path = tmp_path / "alert_queue.json"
    engine = cs.Engine(config_path=tmp_path / "admin_config.json", queue_path=queue_path)
    httpd, thread = _start_server(engine)
    try:
        status, body = _post(f"http://127.0.0.1:{httpd.server_port}/alert",
                              {"type": "falling", "message": "Falling down detected"})
        assert status == 200 and body == {"email": {"status": "queued"}}
        assert json.loads(queue_path.read_text()) == [
            {"subject": "Cactus Camera Alert: Falling", "body": "Falling down detected"}
        ]
    finally:
        httpd.shutdown()
        thread.join()


def test_resolve_mediapipe_path_serves_a_file_inside_the_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    (tmp_path / "wasm").mkdir()
    (tmp_path / "wasm" / "vision_wasm_internal.wasm").write_bytes(b"fake-wasm-bytes")
    resolved = cs._resolve_mediapipe_path("/mediapipe/wasm/vision_wasm_internal.wasm")
    assert resolved == (tmp_path / "wasm" / "vision_wasm_internal.wasm").resolve()


def test_resolve_mediapipe_path_rejects_traversal_outside_the_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    secret = tmp_path.parent / "secret.txt"
    secret.write_text("nope")
    assert cs._resolve_mediapipe_path("/mediapipe/../secret.txt") is None


def test_resolve_mediapipe_path_returns_none_for_a_missing_file(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    assert cs._resolve_mediapipe_path("/mediapipe/does-not-exist.wasm") is None


def test_get_mediapipe_route_serves_a_cached_file_with_the_right_content_type(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    (tmp_path / "wasm").mkdir()
    (tmp_path / "wasm" / "vision_wasm_internal.wasm").write_bytes(b"fake-wasm-bytes")
    engine = cs.Engine(config_path=tmp_path / "admin_config.json")
    httpd, thread = _start_server(engine)
    try:
        url = f"http://127.0.0.1:{httpd.server_port}/mediapipe/wasm/vision_wasm_internal.wasm"
        with urllib.request.urlopen(url) as response:
            assert response.status == 200
            assert response.read() == b"fake-wasm-bytes"
            assert response.headers["Content-Type"] == "application/wasm"
    finally:
        httpd.shutdown()
        thread.join()


def test_get_mediapipe_route_404s_for_a_missing_file(tmp_path, monkeypatch):
    monkeypatch.setattr(cs.mediapipe_assets, "cache_dir", lambda: tmp_path)
    engine = cs.Engine(config_path=tmp_path / "admin_config.json")
    httpd, thread = _start_server(engine)
    try:
        url = f"http://127.0.0.1:{httpd.server_port}/mediapipe/does-not-exist.wasm"
        try:
            urllib.request.urlopen(url)
            assert False, "expected an HTTPError"
        except urllib.error.HTTPError as exc:
            assert exc.code == 404
    finally:
        httpd.shutdown()
        thread.join()
