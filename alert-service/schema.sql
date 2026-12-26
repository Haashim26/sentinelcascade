-- Supabase SQL editor: run once
create table if not exists alerts (
  id bigint generated always as identity primary key,
  zone text not null,
  stage int not null,
  message text not null,
  ts bigint not null,
  created_ts bigint not null,
  status text not null,
  recipients int not null default 0,
  sent int not null default 0,
  error text not null default ''
);
-- keep the table private from Supabase's public REST API; the service connects with DATABASE_URL
alter table alerts enable row level security;
