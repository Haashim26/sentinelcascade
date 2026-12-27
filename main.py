"""SentinelCascade decision engine service (Part B).
Receives POST /ingest from the ingestion service, runs the staged and baseline engines,
exposes /zones /events /override /ws and calls the alert service on Stage 2 and 3."""
import os, time, asyncio, threading, logging, hmac, json
from contextlib import asynccontextmanager
from typing import Literal

import requests
from fastapi import FastAPI, Header, WebSocket, WebSocketDisconnect, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from dotenv import load_dotenv

from engine import Engine

load_dotenv()
log = logging.getLogger("engine")
logging.basicConfig(level=logging.INFO)

ALERT_URL = os.getenv("ALERT_URL", "").rstrip("/")          # e.g. https://sential-alert-service.onrender.com
DATABASE_URL = os.getenv("DATABASE_URL", "")                # optional: Supabase Postgres for the events table
ALERT_API_KEY = os.getenv("ALERT_API_KEY", "")              # sent to the alert service
OFFICER_KEY = os.getenv("OFFICER_KEY", "")                  # if set, /override requires it
REDIS_URL = os.getenv("REDIS_URL", "")                      # optional: Upstash Redis, keeps state over restarts
STATE_KEY = "sentinelcascade:state"

engine = Engine()
lock = threading.Lock()
clients = set()
status = {"redis": None, "db": None}      # None = not used yet, True = last call worked
dirty = threading.Event()                 # something changed since the last save


def state_of(url, key):
    return "off" if not url else {None: "unused", True: "ok", False: "error"}[status[key]]


# ---------- live state in Redis (optional) ----------
def redis_client():
    import redis
    return redis.Redis.from_url(REDIS_URL, socket_timeout=3, socket_connect_timeout=3)


def load_state():
    if not REDIS_URL:
        return
    try:
        raw = redis_client().get(STATE_KEY)
        if raw:
            with lock:
                engine.load(json.loads(raw), int(time.time()))
        status["redis"] = True
    except Exception as e:
        status["redis"] = False
        log.warning("could not load state: %s", type(e).__name__)


def save_state():
    if not REDIS_URL:
        return
    with lock:
        data = json.dumps(engine.dump(int(time.time())))
    try:
        redis_client().set(STATE_KEY, data)
        status["redis"] = True
    except Exception as e:
        status["redis"] = False
        log.warning("could not save state: %s", type(e).__name__)


async def save_loop():
    # at most one save every 5 s keeps well inside the free Redis limit
    while True:
        await asyncio.sleep(5)
        if dirty.is_set():
            dirty.clear()
            await asyncio.to_thread(save_state)


# ---------- side effects (never allowed to crash the engine) ----------
def send_alert(ev):
    if not ALERT_URL:
        log.info("ALERT_URL not set, skipping alert for %s stage %s", ev["zone"], ev["to_stage"])
        return
    text = ("SentinelCascade FULL ALERT in %s: take protective action." if ev["to_stage"] == 3
            else "SentinelCascade WARNING in %s: officials please verify.") % ev["zone"]
    body = {"zone": ev["zone"], "stage": ev["to_stage"], "message": text, "ts": ev["ts"]}
    headers = {"X-API-Key": ALERT_API_KEY} if ALERT_API_KEY else {}
    # a sleeping free Render service needs up to a minute to wake, so retry with a long timeout
    # (runs in its own thread; the alert service ignores repeats of the same zone/stage/ts)
    for attempt, pause in enumerate((2, 10, 0), 1):
        try:
            requests.post(ALERT_URL + "/alert", json=body, headers=headers, timeout=30).raise_for_status()
            return
        except Exception as e:
            log.warning("alert call %d failed: %s", attempt, e)
            time.sleep(pause)


def store_event(ev):
    """Optional: insert into Supabase table events (see schema.sql)."""
    if not DATABASE_URL:
        return
    try:
        import psycopg2
        conn = psycopg2.connect(DATABASE_URL, connect_timeout=5)
        try:
            with conn, conn.cursor() as cur:
                cur.execute("insert into events (ts,zone,engine,from_stage,to_stage,reason,scenario,label,scenario_start_ts)"
                            " values (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                            (ev["ts"], ev["zone"], ev["engine"], ev["from_stage"], ev["to_stage"], ev["reason"],
                             ev["scenario"], ev["label"], ev["scenario_start_ts"]))
        finally:
            conn.close()
        status["db"] = True
    except Exception as e:
        status["db"] = False
        log.warning("store_event failed: %s", type(e).__name__)


def side_effects(events):
    for ev in events:
        threading.Thread(target=store_event, args=(ev,), daemon=True).start()
        if ev["engine"] == "staged" and ev["to_stage"] > ev["from_stage"] and ev["to_stage"] in (2, 3):
            threading.Thread(target=send_alert, args=(ev,), daemon=True).start()


async def broadcast():
    with lock:
        data = engine.snapshot()
    for ws in list(clients):
        try:
            await ws.send_json(data)
        except Exception:
            clients.discard(ws)


async def tick_loop():
    while True:
        await asyncio.sleep(1)
        with lock:
            evs = engine.tick(int(time.time()))
        if evs:
            dirty.set()
            side_effects(evs)
            await broadcast()


@asynccontextmanager
async def lifespan(app):
    await asyncio.to_thread(load_state)
    tasks = [asyncio.create_task(tick_loop()), asyncio.create_task(save_loop())]
    yield
    for task in tasks:
        task.cancel()
    await asyncio.to_thread(save_state)


app = FastAPI(title="SentinelCascade Decision Engine", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


class Override(BaseModel):
    zone: str
    action: Literal["escalate", "suppress", "clear"]


@app.get("/health")
@app.get("/info")  # same answer; some browser blockers block the path /health
def health():
    return {"status": "running", "service": "SentinelCascade Decision Engine", "zones": len(engine.zones),
            "alerts": bool(ALERT_URL), "events_db": state_of(DATABASE_URL, "db"),
            "redis": state_of(REDIS_URL, "redis")}


@app.post("/ingest")
async def ingest(msg: dict):
    try:
        with lock:
            evs = engine.process(msg)
    except Exception as e:                      # bad message must not kill the service
        log.warning("bad message: %s", e)
        raise HTTPException(status_code=422, detail="message does not match the contract")
    dirty.set()
    if evs:
        side_effects(evs)
    await broadcast()
    return {"ok": True}


@app.get("/zones")
def zones():
    with lock:
        return engine.snapshot()


@app.get("/events")
def events(limit: int = 100):
    with lock:
        return list(reversed(engine.events[-max(1, min(limit, 5000)):]))


@app.post("/override")
async def override(o: Override, x_officer_key: str = Header(default="")):
    if OFFICER_KEY and not hmac.compare_digest(x_officer_key.encode(), OFFICER_KEY.encode()):
        raise HTTPException(status_code=401, detail="wrong or missing officer key")
    with lock:
        evs = engine.set_override(o.zone, o.action, int(time.time()))
    dirty.set()
    side_effects(evs)
    await broadcast()
    return {"ok": True, "zone": o.zone, "action": o.action}


@app.websocket("/ws")
async def ws(websocket: WebSocket):
    await websocket.accept()
    clients.add(websocket)
    try:
        await websocket.send_json(engine.snapshot())
        while True:
            await websocket.receive_text()      # keep the connection open
    except WebSocketDisconnect:
        clients.discard(websocket)
