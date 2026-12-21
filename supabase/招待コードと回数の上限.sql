-- 招待コードで登録できるようにする + 中継(read-photo / find-links)の1日の回数の上限
-- Supabase の SQL Editor に全部貼って Run する(レシピ帳と Cafe Note で同じプロジェクトなので、1回だけ)。
-- 何度 Run しても壊れない作りにしてある。
-- ★ 招待コードの値は、このファイルには書かない(公開リポジトリに載るため)。
--    コードは、手順書(手順-招待コード.md)の手順で、本人が SQL Editor に直接打って入れる。

/* =========================================================
   1. 招待コードを入れる表(1行だけ)
   ========================================================= */
create table if not exists public.app_invite (
  id   int  primary key default 1 check (id = 1),   -- 1行しか作れない
  code text not null check (length(btrim(code)) >= 6)
);
alter table public.app_invite enable row level security;
-- アプリ(anon / authenticated)からは読めない・書けない。ポリシーを作らない=だれにも見せない
revoke all on public.app_invite from anon, authenticated, public;
-- 登録の門番(supabase_auth_admin)だけが、この表を読める
grant select on public.app_invite to supabase_auth_admin;
drop policy if exists "auth admin reads invite" on public.app_invite;
create policy "auth admin reads invite" on public.app_invite
  for select to supabase_auth_admin using (true);

/* =========================================================
   2. 登録の門番(Before User Created フック用の関数)
      送られた user_metadata の invite が、表のコードと同じときだけ通す
   ========================================================= */
create or replace function public.hook_check_invite(event jsonb)
returns jsonb
language plpgsql
as $$
declare
  sent_code text := btrim(coalesce(event->'user'->'user_metadata'->>'invite', ''));
  real_code text;
begin
  select btrim(code) into real_code from public.app_invite where id = 1;
  if real_code is null or real_code = '' then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403, 'message', '招待コードがまだ設定されていません(管理者の設定待ちです)'));
  end if;
  if sent_code = '' or sent_code <> real_code then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 403, 'message', '招待コードが違います'));
  end if;
  return '{}'::jsonb;
end;
$$;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_check_invite(jsonb) to supabase_auth_admin;
revoke execute on function public.hook_check_invite(jsonb) from authenticated, anon, public;

/* =========================================================
   3. 1日の回数を数える表
   ========================================================= */
create table if not exists public.api_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  fn      text not null,                 -- 'read-photo' / 'find-links'
  day     date not null,                 -- 日本時間の日付
  n       int  not null default 0,
  primary key (user_id, fn, day)
);
alter table public.api_usage enable row level security;
revoke all on public.api_usage from anon, authenticated, public;   -- 直接は触れない(下の関数だけが数える)

/* =========================================================
   4. 回数を1つ使う関数(RPC)
      ログイン中の本人の権限で呼ばれ、中で数える。
      返す: {"ok":true} または {"ok":false,"reason":"user"|"all","limit":数}
      ★ 本人(ALLOWED_EMAILS の人)は、中継がこの関数を呼ばないので、数えない・止まらない。
   ========================================================= */
create or replace function public.use_quota(p_fn text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid         uuid := auth.uid();
  today       date := (now() at time zone 'Asia/Tokyo')::date;
  per_user    int;
  all_users   int;                       -- 友達全員の合計の上限(null=なし)
  mine        int;
  everyone    int;
begin
  if uid is null then
    raise exception 'ログインが必要です' using errcode = '28000';
  end if;
  if p_fn = 'read-photo' then per_user := 10; all_users := 200;
  elsif p_fn = 'find-links' then per_user := 20; all_users := null;
  else
    raise exception '知らない機能です' using errcode = '22023';
  end if;

  -- 同じ機能の数え間違いを防ぐため、機能ごとに順番待ちにする
  perform pg_advisory_xact_lock(hashtext('use_quota:' || p_fn));

  select coalesce(sum(n), 0) into mine
    from public.api_usage where user_id = uid and fn = p_fn and day = today;
  if mine >= per_user then
    return jsonb_build_object('ok', false, 'reason', 'user', 'limit', per_user);
  end if;

  if all_users is not null then
    select coalesce(sum(n), 0) into everyone
      from public.api_usage where fn = p_fn and day = today;
    if everyone >= all_users then
      return jsonb_build_object('ok', false, 'reason', 'all', 'limit', all_users);
    end if;
  end if;

  insert into public.api_usage (user_id, fn, day, n) values (uid, p_fn, today, 1)
    on conflict (user_id, fn, day) do update set n = public.api_usage.n + 1;
  return jsonb_build_object('ok', true);
end;
$$;
revoke execute on function public.use_quota(text) from anon, public;
grant execute on function public.use_quota(text) to authenticated;

-- 古い日の行は要らない(14日より前を消す。使うたびではなく、必要なときに手で Run してよい)
-- delete from public.api_usage where day < (now() at time zone 'Asia/Tokyo')::date - 14;
