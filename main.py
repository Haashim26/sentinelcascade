"""SentinelCascade alert service (Part C).
POST /alert  - called by the decision engine on entry into Stage 2 or 3
GET  /alerts - newest alerts first (phone numbers are never returned in full)
Stage 2 goes to officials only; Stage 3 goes to officials and residents."""
import hmac, logging, os, threading, time
from typing import Literal

from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

import senders
from store import Store

load_dotenv()
logging.basicConfig(level=logging.INFO)
log = logging.getLogger("alerts")


def env_list(name):
    return [v.strip() for v in os.getenv(name, "").split(",") if v.strip()]


DRY_RUN = os.getenv("DRY_RUN", "true").strip().lower() != "false"   # safe by default
ALERT_API_KEY = os.getenv("ALERT_API_KEY", "")
store = Store(os.getenv("DATABASE_URL", ""))
seen = {}                      # (zone, stage, ts) -> alert id, so a retried call never sends twice
seen_lock = threading.Lock()


def recipients(stage):
    """List of (channel, address). Read at call time so tests and restarts pick up changes."""
    groups = ["OFFICIAL"] if stage == 2 else ["OFFICIAL", "RESIDENT"]
    out = []
    for g in groups:
        out += [("email", a) for a in env_list(g + "_EMAILS")] if senders.email_ready() else []
        out += [("sms", n) for n in env_list(g + "_NUMBERS")] if senders.sms_ready() else []
        out += [("telegram", c) for c in env_list("TELEGRAM_%s_CHAT_IDS" % g)] if senders.telegram_ready() else []
    return list(dict.fromkeys(out))          # a person in both groups gets one message


def deliver(alert_id, stage, message):
    targets = recipients(stage)
    if DRY_RUN:
        # in dry run, show who *would* get it even if no provider is configured yet
        groups = ["OFFICIAL"] if stage == 2 else ["OFFICIAL", "RESIDENT"]
        count = len({n for g in groups for n in env_list(g + "_NUMBERS") + env_list(g + "_EMAILS") + env_list("TELEGRAM_%s_CHAT_IDS" % g)})
        log.info("DRY RUN alert %s (stage %s) to %d recipients: %s", alert_id, stage, count, message)
        store.finish(alert_id, "dry_run", count, 0, "")
        return
    if not targets:
        store.finish(alert_id, "no_recipients", 0, 0, "no provider or recipients configured")
        return
    sent, errors = 0, []
    for channel, address in targets:
        try:
            senders.send(channel, address, message)
            sent += 1
        except Exception as e:                 # one bad number must not stop the others
            errors.append("%s %s: %s" % (channel, senders.mask(address), e))
            log.warning(errors[-1])
    status = "sent" if not errors else ("partial" if sent else "failed")
    store.finish(alert_id, status, len(targets), sent, "; ".join(errors)[:500])


app = FastAPI(title="SentinelCascade Alert Service")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET"], allow_headers=["*"])


class Alert(BaseModel):
    zone: str = Field(min_length=1, max_length=40)
    stage: Literal[2, 3]
    message: str = Field(min_length=1, max_length=320)
    ts: int = Field(ge=0)


@app.get("/")
@app.get("/health")
@app.get("/info")  # same answer; some browser blockers block the path /health
def health():
    return {"status": "running", "service": "SentinelCascade Alert Service", "dry_run": DRY_RUN,
            "database": store.status(), "email": senders.email_ready(), "sms": senders.sms_ready(), "telegram": senders.telegram_ready(),
            "protected": bool(ALERT_API_KEY)}


@app.post("/alert")
def alert(a: Alert, tasks: BackgroundTasks, x_api_key: str = Header(default="")):
    if ALERT_API_KEY and not hmac.compare_digest(x_api_key.encode(), ALERT_API_KEY.encode()):
        raise HTTPException(401, "bad or missing X-API-Key")
    key = (a.zone, a.stage, a.ts)
    with seen_lock:
        if key in seen:
            return {"ok": True, "id": seen[key], "duplicate": True}
        alert_id = store.add({"zone": a.zone, "stage": a.stage, "message": a.message,
                              "ts": a.ts, "created_ts": int(time.time())})
        seen[key] = alert_id
    tasks.add_task(deliver, alert_id, a.stage, a.message)   # answer fast, send afterwards
    return {"ok": True, "id": alert_id, "duplicate": False}


@app.get("/alerts")
def alerts(limit: int = 50):
    return store.latest(max(1, min(limit, 500)))
