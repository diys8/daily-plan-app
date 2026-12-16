-- Tables for the separate "Blocks" app (blocks/). Nothing here touches the
-- Daily Plan tables; person is only referenced so both apps share one identity.

create table blocks_block (
  id          bigint generated always as identity primary key,
  person_id   bigint not null references person(id) on delete cascade,
  template    text   not null check (template in ('weekday','weekend')),
  start_time  text   not null check (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time    text   not null check (end_time   ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  title       text   not null default '',
  items       jsonb  not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  -- zero-padded HH:MM strings compare correctly as text
  check (end_time > start_time)
);
create index on blocks_block (person_id, template);

create table blocks_log (
  id           bigint generated always as identity primary key,
  person_id    bigint not null references person(id) on delete cascade,
  block_id     bigint not null references blocks_block(id) on delete cascade,
  on_date      date   not null,
  started_at   timestamptz,
  answer       text check (answer in ('yes','partly','no')),
  checked      jsonb  not null default '[]'::jsonb,
  updated_at   timestamptz not null default now(),
  unique (person_id, block_id, on_date)
);
create index on blocks_log (person_id, on_date);

-- Each device keeps its own timezone so pushes fire at local time even when travelling.
create table blocks_push (
  id          bigint generated always as identity primary key,
  person_id   bigint not null references person(id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  timezone    text not null default 'UTC',
  created_at  timestamptz not null default now()
);

-- Server-only ledger so a push is never sent twice, even if cron overlaps.
create table blocks_sent (
  person_id  bigint not null,
  on_date    date   not null,
  event_key  text   not null,
  sent_at    timestamptz not null default now(),
  primary key (person_id, on_date, event_key)
);

alter table blocks_block enable row level security;
alter table blocks_log   enable row level security;
alter table blocks_push  enable row level security;
alter table blocks_sent  enable row level security;  -- no anon policy: service role only

-- Same private-link trust model as Daily Plan until real auth lands (Migration B).
create policy anon_select on blocks_block for select to anon using (true);
create policy anon_insert on blocks_block for insert to anon with check (true);
create policy anon_update on blocks_block for update to anon using (true) with check (true);
create policy anon_delete on blocks_block for delete to anon using (true);

create policy anon_select on blocks_log for select to anon using (true);
create policy anon_insert on blocks_log for insert to anon with check (true);
create policy anon_update on blocks_log for update to anon using (true) with check (true);

create policy anon_select on blocks_push for select to anon using (true);
create policy anon_insert on blocks_push for insert to anon with check (true);
create policy anon_update on blocks_push for update to anon using (true) with check (true);
