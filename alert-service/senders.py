"""Delivery channels: Twilio SMS and Telegram. Both use plain HTTPS, no SDK needed."""
import os
import requests


def sms_ready():
    return all(os.getenv(k) for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"))


def telegram_ready():
    return bool(os.getenv("TELEGRAM_BOT_TOKEN"))


def mask(address):
    return "***" + str(address)[-4:]


def send(channel, address, text):
    """Send one message. Raises RuntimeError with the provider's reason (never the token)."""
    try:
        if channel == "sms":
            sid = os.getenv("TWILIO_ACCOUNT_SID")
            r = requests.post("https://api.twilio.com/2010-04-01/Accounts/%s/Messages.json" % sid,
                              auth=(sid, os.getenv("TWILIO_AUTH_TOKEN")), timeout=15,
                              data={"To": address, "From": os.getenv("TWILIO_FROM_NUMBER"), "Body": text})
        else:
            r = requests.post("https://api.telegram.org/bot%s/sendMessage" % os.getenv("TELEGRAM_BOT_TOKEN"),
                              timeout=15, json={"chat_id": address, "text": text})
    except requests.RequestException as e:
        raise RuntimeError("network error (%s)" % type(e).__name__)   # the URL holds the token
    if not r.ok:
        try:
            body = r.json()
            reason = body.get("message") or body.get("description")
        except ValueError:
            reason = None
        raise RuntimeError("HTTP %s %s" % (r.status_code, reason or ""))
