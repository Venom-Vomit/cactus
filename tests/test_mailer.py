import json

import pytest

from cactus.playground import mailer


def _set_env(monkeypatch, **overrides):
    values = {
        "SMTP_HOST": "smtp.example.com",
        "SMTP_PORT": "587",
        "SMTP_USERNAME": "user@example.com",
        "SMTP_PASSWORD": "secret",
        "SMTP_FROM": "user@example.com",
        "ALERT_EMAIL_TO": "alerts@example.com",
    }
    values.update(overrides)
    for key, value in values.items():
        monkeypatch.setenv(key, value)


@pytest.mark.parametrize("missing_key", ["SMTP_HOST", "SMTP_PORT", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_FROM", "ALERT_EMAIL_TO"])
def test_load_smtp_config_returns_none_when_a_var_is_missing(monkeypatch, missing_key):
    _set_env(monkeypatch)
    monkeypatch.delenv(missing_key, raising=False)
    assert mailer.load_smtp_config() is None


def test_load_smtp_config_returns_dict_when_complete(monkeypatch):
    _set_env(monkeypatch)
    assert mailer.load_smtp_config() == {
        "SMTP_HOST": "smtp.example.com",
        "SMTP_PORT": 587,
        "SMTP_USERNAME": "user@example.com",
        "SMTP_PASSWORD": "secret",
        "SMTP_FROM": "user@example.com",
        "ALERT_EMAIL_TO": "alerts@example.com",
    }


class _FakeServer:
    instances = []

    def __init__(self, host, port, timeout=None):
        self.host = host
        self.port = port
        self.timeout = timeout
        self.started_tls = False
        self.logged_in = None
        self.sent = None
        _FakeServer.instances.append(self)

    def starttls(self):
        self.started_tls = True

    def login(self, username, password):
        self.logged_in = (username, password)

    def send_message(self, message):
        self.sent = message

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False


def test_send_email_uses_ssl_for_port_465(monkeypatch):
    _FakeServer.instances = []
    monkeypatch.setattr(mailer.smtplib, "SMTP_SSL", _FakeServer)
    config = {"SMTP_HOST": "h", "SMTP_PORT": 465, "SMTP_USERNAME": "u", "SMTP_PASSWORD": "p",
              "SMTP_FROM": "f@x.com", "ALERT_EMAIL_TO": "t@x.com"}
    mailer.send_email("subject", "body", config)
    assert len(_FakeServer.instances) == 1
    instance = _FakeServer.instances[0]
    assert instance.started_tls is False
    assert instance.logged_in == ("u", "p")
    assert instance.sent["Subject"] == "subject"
    assert instance.sent["From"] == "f@x.com"
    assert instance.sent["To"] == "t@x.com"


def test_send_email_uses_starttls_for_other_ports(monkeypatch):
    _FakeServer.instances = []
    monkeypatch.setattr(mailer.smtplib, "SMTP", _FakeServer)
    config = {"SMTP_HOST": "h", "SMTP_PORT": 587, "SMTP_USERNAME": "u", "SMTP_PASSWORD": "p",
              "SMTP_FROM": "f@x.com", "ALERT_EMAIL_TO": "t@x.com"}
    mailer.send_email("subject", "body", config)
    assert len(_FakeServer.instances) == 1
    instance = _FakeServer.instances[0]
    assert instance.started_tls is True
    assert instance.logged_in == ("u", "p")


def test_queue_email_appends_and_persists(tmp_path):
    path = tmp_path / "alert_queue.json"
    mailer.queue_email(path, "subject one", "body one")
    mailer.queue_email(path, "subject two", "body two")
    assert json.loads(path.read_text()) == [
        {"subject": "subject one", "body": "body one"},
        {"subject": "subject two", "body": "body two"},
    ]


def test_flush_queue_sends_everything_when_all_succeed(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"
    mailer.queue_email(path, "s1", "b1")
    mailer.queue_email(path, "s2", "b2")
    sent = []
    monkeypatch.setattr(mailer, "send_email", lambda subject, body, config: sent.append((subject, body)))
    mailer.flush_queue(path, {"fake": "config"})
    assert sent == [("s1", "b1"), ("s2", "b2")]
    assert json.loads(path.read_text()) == []


def test_flush_queue_stops_at_first_failure_and_keeps_the_rest(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"
    mailer.queue_email(path, "s1", "b1")
    mailer.queue_email(path, "s2", "b2")
    attempts = []

    def fake_send(subject, body, config):
        attempts.append(subject)
        raise RuntimeError("no internet")

    monkeypatch.setattr(mailer, "send_email", fake_send)
    mailer.flush_queue(path, {"fake": "config"})
    assert attempts == ["s1"], "must not attempt s2 once s1 fails"
    assert json.loads(path.read_text()) == [{"subject": "s1", "body": "b1"}, {"subject": "s2", "body": "b2"}]


def test_flush_queue_is_a_noop_when_config_is_none(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"
    mailer.queue_email(path, "s1", "b1")

    def _unexpected_send(*args, **kwargs):
        raise AssertionError("send_email should not be called when config is None")

    monkeypatch.setattr(mailer, "send_email", _unexpected_send)
    mailer.flush_queue(path, None)
    assert json.loads(path.read_text()) == [{"subject": "s1", "body": "b1"}]


def test_send_or_queue_returns_not_configured_when_config_is_none(tmp_path):
    path = tmp_path / "alert_queue.json"
    assert mailer.send_or_queue(path, "s", "b", None) == "not_configured"
    assert not path.exists()


def test_send_or_queue_returns_sent_on_success(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"
    monkeypatch.setattr(mailer, "send_email", lambda subject, body, config: None)
    assert mailer.send_or_queue(path, "s", "b", {"fake": "config"}) == "sent"


def test_send_or_queue_returns_queued_on_failure(tmp_path, monkeypatch):
    path = tmp_path / "alert_queue.json"

    def fake_send(subject, body, config):
        raise RuntimeError("no internet")

    monkeypatch.setattr(mailer, "send_email", fake_send)
    assert mailer.send_or_queue(path, "s", "b", {"fake": "config"}) == "queued"
    assert json.loads(path.read_text()) == [{"subject": "s", "body": "b"}]
