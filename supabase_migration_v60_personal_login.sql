-- ============================================================
-- RE:SPRINT - v60 選手と指導者の専用ログイン（作者の依頼 2026-12-26）
--
--   選手：名前の一覧から選ぶ代わりに、自分の名前と暗証番号でログインする。照合はサーバーの中（player_login）。
--     登録済みの選手は、今の名前と暗証番号がそのまま使える（登録し直しは不要）。
--   指導者：1人ずつ、名前・役職・自分のパスワードを登録する（staff_register。最初の1回だけ、共通の指導者パスワードが要る）。
--     ログインした端末は、次からアプリを開くだけで自分の役職の画面になる（staff_me が端末ごとに確かめる）。
--   ・指導者の登録は resprint_private.staff_accounts、ログイン中の端末は staff_devices（どちらも API 非公開）。
--   ・端末の記録は組織のメンバー記録とひもづき、組織から抜ける・組織パスワードが変わると一緒に消える。
--   ・共通の指導者パスワードを変えると、変えた本人以外の指導者の登録は消える（新しい共通パスワードで登録し直し）。
--   ・引き継ぎコード（v28）は、指導者のログインも引き継ぐ。
--
--   追加と関数の置き換えだけ（transfer_create / transfer_redeem / exercise_video_set。引数は同じ）。
--   公開中のアプリ（v15.62）はそのまま動く（coach_check も残す）。
--   戻し方：drop trigger if exists resprint_staff_reset on public.app_settings;
--           transfer_create・transfer_redeem は v28、exercise_video_set は v59 のファイルを流し直す。
--           （staff_* の関数と2つの表は残しても害はない）
--   冪等：何度実行しても同じ状態になる。
-- ============================================================

create table if not exists resprint_private.staff_accounts (
  id uuid primary key default gen_random_uuid(),
  org_id text not null references public.organizations(id) on delete cascade,
  name text not null,
  name_key text not null,
  role text not null check (role in ('coach', 'student_trainer', 'trainer', 'doctor')),
  password_hash text not null,
  created_at timestamptz not null default now(),
  unique (org_id, name_key)
);

create table if not exists resprint_private.staff_devices (
  user_id uuid not null,
  org_id text not null,
  account_id uuid not null references resprint_private.staff_accounts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, org_id),
  foreign key (user_id, org_id) references public.org_memberships(user_id, org_id) on delete cascade
);
create index if not exists staff_devices_account_idx on resprint_private.staff_devices (account_id);

alter table resprint_private.transfer_codes
  add column if not exists staff_account_id uuid references resprint_private.staff_accounts(id) on delete cascade;

-- 名前の比べ方：空白（全角も）・全角半角・大文字小文字の違いは無視する
create or replace function resprint_private.name_key(p_name text)
returns text
language sql immutable set search_path = ''
as $fn$
  select lower(regexp_replace(normalize(coalesce(p_name, ''), NFKC), '\s', '', 'g'));
$fn$;

-- この端末でログインしている指導者（いなければ null）
create or replace function resprint_private.staff_of(p_org_id text)
returns uuid
language sql stable security definer set search_path = ''
as $fn$
  select d.account_id from resprint_private.staff_devices d
   where d.user_id = auth.uid() and d.org_id = p_org_id and public.resprint_is_member(p_org_id);
$fn$;

-- 総当たりを止める：同じ利用者は15分に10回、同じ名前は15分に30回まで
create or replace function resprint_private.login_guard(p_key text)
returns void
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  if (select count(*) from public.org_login_failures f
       where f.user_id = auth.uid() and f.created_at > now() - interval '15 minutes'
         and (f.org_id like 'player:%' or f.org_id like 'staff:%')) >= 10
     or (select count(*) from public.org_login_failures f
          where f.org_id = p_key and f.created_at > now() - interval '15 minutes') >= 30 then
    raise exception 'ログインの間違いが続いたため、15分ほど待ってからお試しください' using errcode = 'P0001';
  end if;
end
$fn$;

-- 選手：名前と暗証番号でログイン。合わなければ null（名前があるかどうかも返さない）
create or replace function public.player_login(p_org_id text, p_name text, p_pin text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_name text := resprint_private.name_key(p_name);
  v_key text := 'player:' || md5(p_org_id || '/' || v_name);
  v_ids text[];
begin
  if not public.resprint_is_member(p_org_id) then
    raise exception 'この組織にログインしていません' using errcode = '42501';
  end if;
  perform resprint_private.login_guard(v_key);
  select array_agg(pl.id::text) into v_ids
    from public.players pl
   where pl.org_id::text = p_org_id and v_name <> ''
     and resprint_private.name_key(pl.name) = v_name and pl.pin = p_pin;
  if v_ids is null then
    insert into public.org_login_failures (user_id, org_id) values (auth.uid(), v_key);
    return null;
  end if;
  if array_length(v_ids, 1) > 1 then
    raise exception '同じ名前と暗証番号の選手が2人います。指導者に暗証番号の再設定を頼んでください' using errcode = 'P0001';
  end if;
  return (select json_build_object('id', pl.id, 'name', pl.name) from public.players pl where pl.id::text = v_ids[1]);
end
$fn$;

-- 指導者：登録。同じ名前が登録済みなら { exists: true } を返し、p_replace のときだけ上書きする（パスワードを忘れたとき）
create or replace function public.staff_register(
  p_org_id text, p_coach_password text, p_name text, p_role text, p_password text, p_replace boolean default false)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_check json;
  v_id uuid;
begin
  v_check := public.coach_check(p_org_id, p_coach_password); -- メンバーかどうか・間違いの回数もここで確かめる
  if not (v_check->>'set')::boolean then return json_build_object('ok', false, 'reason', 'unset'); end if;
  if not (v_check->>'ok')::boolean then return json_build_object('ok', false, 'reason', 'coach'); end if;
  if resprint_private.name_key(v_name) = '' or length(v_name) > 50 then
    raise exception '名前は1〜50文字で入力してください' using errcode = '22023';
  end if;
  if p_role is null or p_role not in ('coach', 'student_trainer', 'trainer', 'doctor') then
    raise exception '役職を選んでください' using errcode = '22023';
  end if;
  if length(coalesce(p_password, '')) < 8 or octet_length(p_password) > 72 then
    raise exception '自分のパスワードは8文字以上（長すぎないもの）にしてください' using errcode = '22023';
  end if;

  select a.id into v_id from resprint_private.staff_accounts a
   where a.org_id = p_org_id and a.name_key = resprint_private.name_key(v_name);
  if v_id is not null and not coalesce(p_replace, false) then
    return json_build_object('ok', false, 'exists', true);
  end if;
  insert into resprint_private.staff_accounts (org_id, name, name_key, role, password_hash)
  values (p_org_id, v_name, resprint_private.name_key(v_name), p_role,
          extensions.crypt(p_password, extensions.gen_salt('bf', 10)))
  on conflict (org_id, name_key) do update
    set name = excluded.name, role = excluded.role, password_hash = excluded.password_hash
  returning id into v_id;
  -- パスワードを決め直したら、ほかの端末は入り直し
  delete from resprint_private.staff_devices d where d.account_id = v_id;
  insert into resprint_private.staff_devices (user_id, org_id, account_id) values (auth.uid(), p_org_id, v_id)
  on conflict (user_id, org_id) do update set account_id = excluded.account_id, created_at = now();
  return json_build_object('ok', true, 'id', v_id, 'name', v_name, 'role', p_role);
end
$fn$;

-- 指導者：名前と自分のパスワードでログイン。合わなければ null
create or replace function public.staff_login(p_org_id text, p_name text, p_password text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_key text := 'staff:' || md5(p_org_id || '/' || resprint_private.name_key(p_name));
  a record;
begin
  if not public.resprint_is_member(p_org_id) then
    raise exception 'この組織にログインしていません' using errcode = '42501';
  end if;
  perform resprint_private.login_guard(v_key);
  select * into a from resprint_private.staff_accounts s
   where s.org_id = p_org_id and s.name_key = resprint_private.name_key(p_name);
  if not found or a.password_hash <> extensions.crypt(coalesce(p_password, ''), a.password_hash) then
    insert into public.org_login_failures (user_id, org_id) values (auth.uid(), v_key);
    return null;
  end if;
  insert into resprint_private.staff_devices (user_id, org_id, account_id) values (auth.uid(), p_org_id, a.id)
  on conflict (user_id, org_id) do update set account_id = excluded.account_id, created_at = now();
  return json_build_object('id', a.id, 'name', a.name, 'role', a.role);
end
$fn$;

-- 指導者：この端末でログインしている自分（いなければ null）
create or replace function public.staff_me(p_org_id text)
returns json
language sql stable security definer set search_path = ''
as $fn$
  select json_build_object('id', a.id, 'name', a.name, 'role', a.role)
    from resprint_private.staff_accounts a where a.id = resprint_private.staff_of(p_org_id);
$fn$;

create or replace function public.staff_logout(p_org_id text)
returns void
language sql volatile security definer set search_path = ''
as $fn$
  delete from resprint_private.staff_devices where user_id = auth.uid() and org_id = p_org_id;
$fn$;

create or replace function public.staff_set_role(p_org_id text, p_role text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  update resprint_private.staff_accounts set role = p_role where id = resprint_private.staff_of(p_org_id);
  return found;
end
$fn$;

-- 登録済みの指導者の一覧と削除（ログイン中の指導者か、組織に入っている管理者だけ）
create or replace function public.staff_list(p_org_id text)
returns json
language plpgsql stable security definer set search_path = ''
as $fn$
declare v_me uuid := resprint_private.staff_of(p_org_id);
begin
  if v_me is null and not public.resprint_is_admin() then
    raise exception '指導者としてログインしていません' using errcode = '42501';
  end if;
  return (select coalesce(json_agg(json_build_object('id', a.id, 'name', a.name, 'role', a.role, 'me', a.id is not distinct from v_me)
                                   order by a.created_at), '[]'::json)
            from resprint_private.staff_accounts a where a.org_id = p_org_id);
end
$fn$;

create or replace function public.staff_remove(p_org_id text, p_id uuid)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  if resprint_private.staff_of(p_org_id) is null and not public.resprint_is_admin() then
    raise exception '指導者としてログインしていません' using errcode = '42501';
  end if;
  -- 消した人の端末には、指導者あての通知も送らない
  delete from resprint_private.push_subscriptions s
   where s.org_id = p_org_id and s.role = 'coach'
     and s.user_id in (select d.user_id from resprint_private.staff_devices d where d.account_id = p_id and d.org_id = p_org_id);
  delete from resprint_private.staff_accounts a where a.id = p_id and a.org_id = p_org_id;
  return found;
end
$fn$;

-- 共通の指導者パスワードが変わったら、変えた本人以外の登録を消す（知っている人を入れ替えるための変更なので）
create or replace function resprint_private.staff_reset()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  if tg_op = 'UPDATE' and new.value is not distinct from old.value then return new; end if;
  delete from resprint_private.staff_accounts a
   where a.org_id = new.org_id::text
     and a.id is distinct from (select d.account_id from resprint_private.staff_devices d
                                 where d.user_id = auth.uid() and d.org_id = new.org_id::text);
  return new;
end
$fn$;
drop trigger if exists resprint_staff_reset on public.app_settings;
create trigger resprint_staff_reset after insert or update on public.app_settings
  for each row when (new.key = 'coach_password_hash') execute function resprint_private.staff_reset();

-- 引き継ぎコード（v28）：選手を指定しないとき、指導者としてログイン中なら、そのログインも引き継ぐ
create or replace function public.transfer_create(p_org_id text, p_player_id text default null)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_code text;
  v_expires timestamptz := now() + interval '30 minutes';
begin
  if v_uid is null or not public.resprint_is_member(p_org_id) then
    raise exception 'この組織にログインしていません' using errcode = '42501';
  end if;
  if p_player_id is not null and not exists (
       select 1 from public.players pl where pl.id = p_player_id and pl.org_id::text = p_org_id) then
    raise exception '選手が見つかりません' using errcode = 'P0002';
  end if;

  -- 期限切れと、この端末が前に作ったコードは消す
  delete from resprint_private.transfer_codes t where t.expires_at < now() or t.created_by = v_uid;

  loop
    -- 8桁の数字（先頭が 0 にならないようにする）
    v_code := (10000000 + (('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 90000000))::text;
    begin
      insert into resprint_private.transfer_codes (code, org_id, player_id, staff_account_id, created_by, expires_at)
      values (v_code, p_org_id, p_player_id,
              case when p_player_id is null then resprint_private.staff_of(p_org_id) end, v_uid, v_expires);
      exit;
    exception when unique_violation then
      -- まれに重なったら作り直す
      null;
    end;
  end loop;

  return json_build_object('code', v_code, 'expires_at', v_expires);
end
$fn$;

create or replace function public.transfer_redeem(p_code text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_code text := regexp_replace(coalesce(p_code, ''), '\D', '', 'g');
  t record;
begin
  if v_uid is null then
    raise exception 'サインインしていません' using errcode = '28000';
  end if;
  if (select count(*) from public.org_login_failures f
       where f.user_id = v_uid and f.created_at > now() - interval '15 minutes') >= 10 then
    raise exception '間違いが続いたため、15分ほど待ってからお試しください' using errcode = 'P0001';
  end if;
  if (select count(*) from public.org_login_failures f
       where f.org_id = 'transfer' and f.created_at > now() - interval '15 minutes') >= 200 then
    raise exception '引き継ぎコードの間違いが続いているため、15分ほど待ってからお試しください' using errcode = 'P0001';
  end if;

  select c.org_id, c.player_id, c.staff_account_id into t
    from resprint_private.transfer_codes c
   where c.code = v_code and c.expires_at > now();
  if not found then
    insert into public.org_login_failures (user_id, org_id) values (v_uid, 'transfer');
    return null;
  end if;

  insert into public.org_memberships (user_id, org_id, expires_at)
  values (v_uid, t.org_id, now() + interval '30 days')
  on conflict (user_id, org_id) do update set expires_at = excluded.expires_at;
  if t.staff_account_id is not null then
    insert into resprint_private.staff_devices (user_id, org_id, account_id) values (v_uid, t.org_id, t.staff_account_id)
    on conflict (user_id, org_id) do update set account_id = excluded.account_id, created_at = now();
  end if;

  return json_build_object(
    'org', (select json_build_object('id', o.id, 'name', o.name) from public.organizations o where o.id = t.org_id),
    'player', (select json_build_object('id', pl.id, 'name', pl.name) from public.players pl where pl.id = t.player_id),
    'staff', (select json_build_object('name', a.name, 'role', a.role) from resprint_private.staff_accounts a where a.id = t.staff_account_id)
  );
end
$fn$;

-- 種目の動画：専用ログイン中の指導者は、共通の指導者パスワードなしで登録できる（ほかは v59 と同じ）
create or replace function public.exercise_video_set(p_org_id text, p_coach_password text, p_name text, p_url text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_url text := btrim(coalesce(p_url, ''));
  v_shared boolean;
begin
  if not public.resprint_is_admin() then
    if not public.resprint_is_member(p_org_id) then
      raise exception 'この組織にログインしていません' using errcode = '42501';
    end if;
    if resprint_private.staff_of(p_org_id) is null
       and not coalesce((public.coach_check(p_org_id, p_coach_password)->>'ok')::boolean, false) then
      raise exception '指導者パスワードを確認できませんでした。指導者モードに入り直してからお試しください' using errcode = '42501';
    end if;
  end if;
  -- 共通の動画を書き換えられるのは、慶應（keiotf）の指導者と、組織に入っていない管理者だけ。
  -- 管理者がほかの組織の指導者画面で登録した動画は、その組織だけの動画にする（v59）
  v_shared := p_org_id is not distinct from 'keiotf'
    or (public.resprint_is_admin() and not public.resprint_is_member(p_org_id));
  if v_name = '' or length(v_name) > 200 then
    raise exception '種目名が正しくありません' using errcode = '22023';
  end if;
  if v_url = '' then
    if v_shared then
      delete from public.exercise_videos where name = v_name and org_id is null;
    else
      delete from public.exercise_videos where name = v_name and org_id = p_org_id;
    end if;
    return true;
  end if;
  if v_url !~ '^https?://' or length(v_url) > 1000 then
    raise exception 'https:// で始まる URL を貼り付けてください' using errcode = '22023';
  end if;
  if v_shared then
    insert into public.exercise_videos (name, video_url, org_id) values (v_name, v_url, null)
    on conflict (name) where org_id is null do update set video_url = excluded.video_url, updated_at = now();
  else
    insert into public.exercise_videos (name, video_url, org_id) values (v_name, v_url, p_org_id)
    on conflict (org_id, name) where org_id is not null do update set video_url = excluded.video_url, updated_at = now();
  end if;
  return true;
end
$fn$;
revoke all on function public.exercise_video_set(text, text, text, text) from public;
do $v60vgrant$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.exercise_video_set(text, text, text, text) from anon;
  end if;
  grant execute on function public.exercise_video_set(text, text, text, text) to authenticated;
end
$v60vgrant$;

-- 権限：API から呼べるのはログイン済みの利用者だけ。resprint_private の中身は、アプリからは関数経由でしか触れない
revoke all on all tables in schema resprint_private from public;
revoke all on function resprint_private.name_key(text), resprint_private.staff_of(text),
  resprint_private.login_guard(text), resprint_private.staff_reset() from public;
do $v60grant$
declare r text; f text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema resprint_private from %I', r);
    end if;
  end loop;
  foreach f in array array['player_login(text,text,text)', 'staff_register(text,text,text,text,text,boolean)',
    'staff_login(text,text,text)', 'staff_me(text)', 'staff_logout(text)', 'staff_set_role(text,text)',
    'staff_list(text)', 'staff_remove(text,uuid)', 'transfer_create(text,text)', 'transfer_redeem(text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end
$v60grant$;

notify pgrst, 'reload schema';

-- 確認用（件数だけ。名前と暗証番号が両方同じ選手がいると、その2人は専用ログインができない）
select 'player_login()' as item, (to_regprocedure('public.player_login(text,text,text)') is not null)::text as value
union all select 'staff_register()', (to_regprocedure('public.staff_register(text,text,text,text,text,boolean)') is not null)::text
union all select 'staff_me()', (to_regprocedure('public.staff_me(text)') is not null)::text
union all select '共通パスワード変更のトリガー', (select count(*)::text from pg_trigger where tgname = 'resprint_staff_reset')
union all select '名前と暗証番号が両方同じ選手の組', (select count(*)::text from (
  select 1 from public.players group by org_id, resprint_private.name_key(name), pin having count(*) > 1) d);
