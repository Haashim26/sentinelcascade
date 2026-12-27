import os
os.environ.update(DRY_RUN="true", DATABASE_URL="", ALERT_API_KEY="",
                  OFFICIAL_NUMBERS="+910000000000", RESIDENT_NUMBERS="+910000000001,+910000000002")
from fastapi.testclient import TestClient
import main, senders

c = TestClient(main.app)

def post(ts, stage=2, **headers):
    return c.post("/alert", json={"zone": "zone2", "stage": stage, "message": "test", "ts": ts}, headers=headers)

def newest():
    return c.get("/alerts").json()[0]

def test_stage2_officials_only_stage3_everyone():
    post(1, 2); assert newest()["recipients"] == 1 and newest()["status"] == "dry_run"
    post(2, 3); assert newest()["recipients"] == 3

def test_retry_is_not_sent_twice():
    a = post(3).json(); b = post(3).json()
    assert b["duplicate"] and a["id"] == b["id"]

def test_stage_1_rejected():
    assert post(4, 1).status_code == 422

def test_api_key(monkeypatch):
    monkeypatch.setattr(main, "ALERT_API_KEY", "k")
    assert post(5).status_code == 401
    assert post(5, **{"X-API-Key": "k"}).status_code == 200

def test_real_send_partial_failure_masks_numbers(monkeypatch):
    monkeypatch.setattr(main, "DRY_RUN", False)
    for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"):
        monkeypatch.setenv(k, "x")
    def fake(channel, address, text):
        if address.endswith("2"): raise RuntimeError("HTTP 400")
    monkeypatch.setattr(senders, "send", fake)
    post(6, 3)
    a = newest()
    assert (a["status"], a["sent"], a["recipients"]) == ("partial", 2, 3)
    assert "+910000000002" not in a["error"] and "***0002" in a["error"]

def test_no_provider_configured(monkeypatch):
    monkeypatch.setattr(main, "DRY_RUN", False)
    for k in ("TWILIO_ACCOUNT_SID", "TELEGRAM_BOT_TOKEN"):
        monkeypatch.delenv(k, raising=False)
    post(7)
    assert newest()["status"] == "no_recipients"

def test_broken_database_still_accepts(monkeypatch):
    monkeypatch.setattr(main.store, "url", "postgresql://u:p@127.0.0.1:1/x")
    assert post(8).status_code == 200
    assert c.get("/alerts").json()[0]["ts"] == 8

def test_email_goes_through_brevo(monkeypatch):
    monkeypatch.setattr(main, "DRY_RUN", False)
    monkeypatch.setenv("BREVO_API_KEY", "bk")
    monkeypatch.setenv("EMAIL_FROM", "from@example.com")
    monkeypatch.setenv("OFFICIAL_EMAILS", "officer@example.com")
    for k in ("TWILIO_ACCOUNT_SID", "TELEGRAM_BOT_TOKEN"):
        monkeypatch.delenv(k, raising=False)
    calls = []
    class Ok: ok = True
    monkeypatch.setattr(senders.requests, "post", lambda url, **kw: calls.append((url, kw)) or Ok())
    post(9, 2)
    url, kw = calls[0]
    assert url == "https://api.brevo.com/v3/smtp/email" and kw["headers"] == {"api-key": "bk"}
    assert kw["json"]["to"] == [{"email": "officer@example.com"}] and kw["json"]["textContent"] == "test"
    assert (newest()["status"], newest()["sent"]) == ("sent", 1)

def test_email_is_masked():
    assert senders.mask("officer@example.com") == "of***@example.com"
