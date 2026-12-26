# Finishing setup: deploy and demo without hardware

Order matters: alert service, engine, ingestion, dashboard. Never commit keys; type them into Render and Vercel.

## 0. Push the code
Unzip the delivered project over your clone, check `git status`, then commit and push.

## 1. Alert messages (Telegram, free)
Twilio's free trial only sends its own pre-written SMS templates, so it cannot send this project's alert text.
Telegram can.
1. In Telegram, message @BotFather, send `/newbot`, and keep the token private.
2. Each official and resident opens your bot and presses **Start**.
3. Open `https://api.telegram.org/bot<TOKEN>/getUpdates` yourself and note each `chat.id`.

For real SMS you need an upgraded (paid) Twilio account; fill the TWILIO_ and *_NUMBERS variables instead.

## 2. Alert service (Render, New > Web Service)
- Root Directory `alert-service`
- Build `pip install -r requirements.txt`
- Start `uvicorn main:app --host 0.0.0.0 --port $PORT`
- Environment: `DRY_RUN=true`, `ALERT_API_KEY=<long random text>`, `TELEGRAM_BOT_TOKEN`,
  `TELEGRAM_OFFICIAL_CHAT_IDS`, `TELEGRAM_RESIDENT_CHAT_IDS` (comma separated)
- Optional log that survives restarts: run `alert-service/schema.sql` in Supabase, set `DATABASE_URL`
  to the **Session pooler** connection string.

## 3. Decision engine (Render)
If it is on your teammate's Render account, create your own: Root Directory `backend`, same build and start commands.
Environment: `ALERT_URL=<alert service URL>`, `ALERT_API_KEY=<same as above>`, `OFFICER_KEY=<a password for officers>`.
Optional: run `backend/schema.sql` in Supabase and set `DATABASE_URL`.

## 4. Ingestion service (your existing Render service)
Set `ENGINE_URL=<engine URL>/ingest` (the `/ingest` is needed) and redeploy so the dashboard can read `/stats`.

## 5. Dashboard (Vercel, Add New > Project)
- Root Directory `dashboard`, framework preset Vite
- Environment: `VITE_ENGINE_URL`, `VITE_INGESTION_URL`, `VITE_ALERT_URL` (the three Render URLs)
- Redeploy after changing any of them: they are fixed at build time.

## 6. Keep free services awake
Add an UptimeRobot monitor on `/health` for all three Render services. A restart clears the engine's zones and events.

## 7. Demo without the ESP32
    cd simulator
    pip install -r ../backend/requirements.txt
    python simulator.py --mode mqtt --n 9 --seed 5 --gap 30
Watch the dashboard. When the dry-run entries look right, set `DRY_RUN=false` on the alert service.
zone1 is the real node's slot, so it stays empty; the Escalate button on it shows an officer override.

## Run everything on your laptop
In separate terminals:

    cd alert-service     && uvicorn main:app --port 8001
    cd backend           && uvicorn main:app --port 9000      # .env: ALERT_URL=http://localhost:8001
    cd ingestion-service && uvicorn main:app --port 8002      # .env: ENGINE_URL=http://localhost:9000/ingest
    cd dashboard         && npm install && npm run dev        # .env: copy from .env.example
    cd simulator         && python simulator.py --mode mqtt --n 9 --seed 5

Tests: `python -m pytest -q` inside `alert-service` and inside `backend`.
