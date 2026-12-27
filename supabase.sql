-- Supabase SQL Editor: paste all of this and press Run. Safe to run more than once.
create table if not exists events (
  id bigint generated always as identity primary key,
  ts bigint,
  zone text,
  engine text,
  from_stage int,
  to_stage int,
  reason text,
  scenario text,
  label text,
  scenario_start_ts bigint
);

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

-- keeps both tables private from Supabase's public REST API
alter table events enable row level security;
alter table alerts enable row level security;
