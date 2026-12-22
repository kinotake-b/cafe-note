-- Cafe Note の利用ログ(操作の種類と時刻だけ)。Supabase の SQL Editor に全部貼って Run する。
-- 何度 Run しても壊れない作り。アプリからは「足す」だけで、読み出し・変更・削除はできない。
create table if not exists public.app_events (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  device     text not null check (device ~ '^[a-f0-9]{16}$'),
  name       text not null check (name in ('open','tab','intro','add','auth','map_pop','find','link','photo','fail','group')),
  val        text check (val ~ '^[A-Za-z0-9_]{1,40}$'),
  ver        text check (char_length(ver) <= 10),
  os         text check (os in ('ios','android','other')),
  standalone boolean not null default false
);
-- 前に作った表にも、あとから足した名前(group)が入るようにする
alter table public.app_events drop constraint if exists app_events_name_check;
alter table public.app_events add constraint app_events_name_check
  check (name in ('open','tab','intro','add','auth','map_pop','find','link','photo','fail','group'));
create index if not exists app_events_at on public.app_events (at);

alter table public.app_events enable row level security;
revoke all on public.app_events from anon, authenticated, public;
-- at(時刻)と id はアプリから指定できないよう、列を絞って「足す」だけを許す
grant insert (device, name, val, ver, os, standalone) on public.app_events to anon, authenticated;

drop policy if exists "app can add events" on public.app_events;
create policy "app can add events" on public.app_events
  for insert to anon, authenticated with check (true);
