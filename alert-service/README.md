Alert service (Part C)

`POST /alert` (stage 2 = officials, stage 3 = officials and residents), `GET /alerts`, `GET /health`.
Sends through Telegram and/or Twilio SMS. `DRY_RUN=true` (the default) logs instead of sending.
The log is in memory, or in Supabase when `DATABASE_URL` is set (`schema.sql`).

Setup and deployment: `docs/SETUP.md`. Tests: `python -m pytest -q`.
