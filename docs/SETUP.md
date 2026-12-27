# Finishing setup: deploy and demo without hardware

Order matters: alert service, engine, ingestion, dashboard. Never commit keys; type them into Render and Vercel.

## 0. Push the code
Unzip the delivered project over your clone, check `git status`, then commit and push.

## 1. Alert messages (email, free)
1. Create a free account at brevo.com (300 emails a day).
2. Add and verify a sender address (Senders, domains, IPs).
3. SMTP & API > API keys > Generate. Give it Transactional email = All. Keep the key private.
Telegram and Twilio SMS also work if their variables are set (see `alert-service/.env.example`).
Twilio's free trial cannot send custom text.

## 2. Alert service (Render, New > Web Service)
- Root Directory `alert-service`
- Build `pip install -r requirements.txt`
- Start `uvicorn main:app --host 0.0.0.0 --port $PORT`
- Environment: `ALERT_API_KEY=<long random text>`, `BREVO_API_KEY`, `EMAIL_FROM` (the verified sender),
  `OFFICIAL_EMAILS`, `RESIDENT_EMAILS` (comma separated), `DRY_RUN` (`false` to really send)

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

## 6. History that survives restarts (free)
1. Supabase > SQL Editor: run `docs/supabase.sql`.
2. Supabase > Connect > **Session pooler**: copy the connection string and put your database password in it.
   Set it as `DATABASE_URL` on both the alert service and the decision engine.
3. upstash.com > create a free Redis database > copy the `rediss://` URL.
   Set it as `REDIS_URL` on the decision engine. This keeps zone stages and the timeline.
4. Check `/info` on both: `database`, `events_db` and `redis` should not say `off` or `error`.

If the engine was down for 90 seconds or more, it keeps the history but starts every zone at Normal,
so old readings cannot raise a new alert.

Free Render services sleep when idle: open the dashboard a few minutes before a demo.

## 7. Demo without the ESP32
    cd simulator
    pip install -r ../backend/requirements.txt
    python simulator.py --mode mqtt --n 9 --seed 5 --gap 30
Watch the dashboard. With `DRY_RUN=false` the alerts arrive by email.
zone1 is the real node's slot, so it stays empty; the Escalate button on it shows an officer override.

## Run everything on your laptop
In separate terminals:

    cd alert-service     && uvicorn main:app --port 8001
    cd backend           && uvicorn main:app --port 9000      # .env: ALERT_URL=http://localhost:8001
    cd ingestion-service && uvicorn main:app --port 8002      # .env: ENGINE_URL=http://localhost:9000/ingest
    cd dashboard         && npm install && npm run dev        # .env: copy from .env.example
    cd simulator         && python simulator.py --mode mqtt --n 9 --seed 5

Tests: `python -m pytest -q` inside `alert-service` and inside `backend`.
