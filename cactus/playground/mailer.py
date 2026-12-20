import json
import os
import smtplib
from email.message import EmailMessage
from pathlib import Path

SMTP_TIMEOUT_SECONDS = 5


def load_smtp_config():
    """Returns a dict of the six required settings from the environment,
    or None if any are missing."""
    keys = ["SMTP_HOST", "SMTP_PORT", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_FROM", "ALERT_EMAIL_TO"]
    values = {key: os.environ.get(key) for key in keys}
    if not all(values.values()):
        return None
    values["SMTP_PORT"] = int(values["SMTP_PORT"])
    return values


def send_email(subject, body, config):
    """Sends one email over SMTP. Raises on any failure (connection,
    auth, timeout) - the caller decides what to do about it."""
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = config["SMTP_FROM"]
    message["To"] = config["ALERT_EMAIL_TO"]
    message.set_content(body)
    if config["SMTP_PORT"] == 465:
        with smtplib.SMTP_SSL(config["SMTP_HOST"], config["SMTP_PORT"], timeout=SMTP_TIMEOUT_SECONDS) as server:
            server.login(config["SMTP_USERNAME"], config["SMTP_PASSWORD"])
            server.send_message(message)
    else:
        with smtplib.SMTP(config["SMTP_HOST"], config["SMTP_PORT"], timeout=SMTP_TIMEOUT_SECONDS) as server:
            server.starttls()
            server.login(config["SMTP_USERNAME"], config["SMTP_PASSWORD"])
            server.send_message(message)


def _load_queue(path):
    try:
        with open(path, encoding="utf-8") as source:
            return json.load(source)
    except (OSError, ValueError):
        return []


def _save_queue(path, queue):
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(queue, indent=2), encoding="utf-8")
    tmp.replace(path)


def queue_email(path, subject, body):
    queue = _load_queue(path)
    queue.append({"subject": subject, "body": body})
    _save_queue(path, queue)


def flush_queue(path, config):
    """Attempts every queued email in order; stops at the first failure
    (if one fails because the server is offline, the rest almost
    certainly would too - no point burning a timeout on each)."""
    if config is None:
        return
    queue = _load_queue(path)
    remaining = list(queue)
    while remaining:
        item = remaining[0]
        try:
            send_email(item["subject"], item["body"], config)
        except Exception:
            break
        remaining.pop(0)
    if len(remaining) != len(queue):
        _save_queue(path, remaining)


def send_or_queue(path, subject, body, config):
    """Returns "sent", "queued", or "not_configured". First flushes
    whatever's already queued, then attempts this new email."""
    if config is None:
        return "not_configured"
    flush_queue(path, config)
    try:
        send_email(subject, body, config)
        return "sent"
    except Exception:
        queue_email(path, subject, body)
        return "queued"
