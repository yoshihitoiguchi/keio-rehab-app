-- ============================================================
-- RE:SPRINT - v53 組織作成用リンク（外部のチームが自分で組織を作る）
--
--   作者の依頼（2026-12-13）：「組織の追加用のリンクをそのまま発行したい」。
--   管理者が管理者画面でリンクを発行して送る → 受け取ったチームがリンクを開き、組織ID・チーム名・
--   組織パスワード・指導者パスワードを自分で決めて組織を作る。中身（プロトコルなど）は慶應からコピー（v52 と同じ）。
--
--   ・リンクは1回だけ使える・期限つき（初期7日）。コードは resprint_private（API 非公開）に置く。
--   ・admin_signup_link_create(メモ, 日数) / admin_signup_link_list() / admin_signup_link_revoke(コード)：管理者だけ
--   ・signup_check(コード)：リンクがまだ使えるか（ログイン中の利用者。匿名サインインを含む）
--   ・signup_create_org(コード, 組織ID, チーム名, 組織パスワード, 指導者パスワード)：組織を作り、
--     作った端末をその組織のメンバーにする。コードは使用済みになる。
--   ・間違ったコードは同じ利用者で15分に10回まで、全体で15分に200回まで（組織ログインと同じ表で数える）。
--   ・組織を作る処理は resprint_private.create_org にまとめ、admin_create_org もこれを使う（中身は v52 と同じ）。
--
--   追加と置き換えだけ。戻し方：drop function public.signup_create_org(text, text, text, text, text);
--     drop function public.signup_check(text); drop function public.admin_signup_link_create(text, integer);
--     drop function public.admin_signup_link_list(); drop function public.admin_signup_link_revoke(text);
--     drop table resprint_private.org_signup_links; admin_create_org は v52 のものに戻す。
--   冪等：何度実行しても同じ状態になります。
-- ============================================================

create schema if not exists resprint_private;
revoke all on schema resprint_private from public;

create table if not exists resprint_private.org_signup_links (
  code text primary key,
  note text,
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_org_id text references public.organizations(id) on delete set null,
  used_by uuid
);

-- 組織を作る処理（管理者の追加と、組織作成用リンクの両方から使う）
create or replace function resprint_private.create_org(p_id text, p_name text, p_password text, p_coach_password text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_id text := trim(coalesce(p_id, ''));
  v_name text := trim(coalesce(p_name, ''));
  v_pw text := public.resprint_js_trim(coalesce(p_password, ''));
  v_coach text := public.resprint_js_trim(coalesce(p_coach_password, ''));
  v_copied json;
begin
  if v_id !~ '^[A-Za-z0-9_-]{2,40}$' then
    raise exception '組織IDは半角英数字・ハイフン・アンダースコアで2〜40文字にしてください' using errcode = '22023';
  end if;
  if v_name = '' or length(v_name) > 100 then
    raise exception '組織名は1〜100文字で入力してください' using errcode = '22023';
  end if;
  if length(v_pw) < 8 then
    raise exception '組織パスワードは8文字以上にしてください' using errcode = '22023';
  end if;
  if v_coach <> '' and length(v_coach) < 4 then
    raise exception '指導者パスワードは4文字以上にしてください' using errcode = '22023';
  end if;
  if v_coach <> '' and v_coach = v_pw then
    raise exception '指導者パスワードは、組織パスワードと別のものにしてください' using errcode = '22023';
  end if;
  if exists (select 1 from public.organizations o where lower(o.id) = lower(v_id)) then
    raise exception '組織ID「%」はすでに使われています', v_id using errcode = '23505';
  end if;

  begin
    insert into public.organizations (id, name, password_hash)
    values (v_id, v_name, public.resprint_hash_password(v_pw));
  exception when unique_violation then
    raise exception '組織ID「%」はすでに使われています', v_id using errcode = '23505';
  end;

  perform resprint_private.save_secret(v_id, 'org', v_pw);

  if v_coach <> '' then
    perform public.resprint_set_coach_hash(v_id, v_coach);
  end if;

  v_copied := public.resprint_clone_template(public.resprint_template_org(), v_id);

  return json_build_object('id', v_id, 'name', v_name, 'copied', v_copied, 'coach_password_set', v_coach <> '');
end
$fn$;
revoke all on function resprint_private.create_org(text, text, text, text) from public;

create or replace function public.admin_create_org(p_id text, p_name text, p_password text, p_coach_password text default null)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  if not public.resprint_is_admin() then
    raise exception '管理者の権限がありません' using errcode = '42501';
  end if;
  return resprint_private.create_org(p_id, p_name, p_password, p_coach_password);
end
$fn$;
revoke all on function public.admin_create_org(text, text, text, text) from public, anon;
grant execute on function public.admin_create_org(text, text, text, text) to authenticated;

-- 管理者：リンクを発行する
create or replace function public.admin_signup_link_create(p_note text default null, p_days integer default 7)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_code text;
  v_days integer := least(greatest(coalesce(p_days, 7), 1), 30);
  v_expires timestamptz := now() + make_interval(days => least(greatest(coalesce(p_days, 7), 1), 30));
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 100), '');
begin
  if not public.resprint_is_admin() then
    raise exception '管理者の権限がありません' using errcode = '42501';
  end if;
  -- 期限が切れて30日たった未使用のリンクは消す
  delete from resprint_private.org_signup_links l where l.used_at is null and l.expires_at < now() - interval '30 days';
  v_code := encode(extensions.gen_random_bytes(16), 'hex');
  insert into resprint_private.org_signup_links (code, note, created_by, expires_at)
  values (v_code, v_note, auth.uid(), v_expires);
  return json_build_object('code', v_code, 'note', v_note, 'expires_at', v_expires, 'days', v_days);
end
$fn$;

-- 管理者：発行したリンクの一覧（新しい順）
create or replace function public.admin_signup_link_list()
returns json
language plpgsql stable security definer set search_path = ''
as $fn$
begin
  if not public.resprint_is_admin() then
    raise exception '管理者の権限がありません' using errcode = '42501';
  end if;
  return coalesce((
    select json_agg(json_build_object(
             'code', l.code, 'note', l.note, 'created_at', l.created_at, 'expires_at', l.expires_at,
             'used_at', l.used_at, 'used_org_id', l.used_org_id, 'used_org_name', o.name)
           order by l.created_at desc)
      from resprint_private.org_signup_links l
      left join public.organizations o on o.id = l.used_org_id
  ), '[]'::json);
end
$fn$;

-- 管理者：まだ使われていないリンクを取り消す
create or replace function public.admin_signup_link_revoke(p_code text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  if not public.resprint_is_admin() then
    raise exception '管理者の権限がありません' using errcode = '42501';
  end if;
  delete from resprint_private.org_signup_links where code = p_code and used_at is null;
  return found;
end
$fn$;

-- 間違いの回数（組織ログインと同じ表）
create or replace function resprint_private.signup_guard(p_uid uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  if p_uid is null then
    raise exception 'サインインしていません' using errcode = '28000';
  end if;
  if (select count(*) from public.org_login_failures f
       where f.user_id = p_uid and f.created_at > now() - interval '15 minutes') >= 10 then
    raise exception '間違いが続いたため、15分ほど待ってからお試しください' using errcode = 'P0001';
  end if;
  if (select count(*) from public.org_login_failures f
       where f.org_id = 'signup' and f.created_at > now() - interval '15 minutes') >= 200 then
    raise exception '間違いが続いているため、15分ほど待ってからお試しください' using errcode = 'P0001';
  end if;
end
$fn$;
revoke all on function resprint_private.signup_guard(uuid) from public;

-- リンクがまだ使えるか
create or replace function public.signup_check(p_code text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  l record;
begin
  perform resprint_private.signup_guard(v_uid);
  select * into l from resprint_private.org_signup_links where code = lower(btrim(coalesce(p_code, '')));
  if not found then
    insert into public.org_login_failures (user_id, org_id) values (v_uid, 'signup');
    return json_build_object('ok', false, 'reason', 'not_found');
  end if;
  if l.used_at is not null then
    return json_build_object('ok', false, 'reason', 'used');
  end if;
  if l.expires_at < now() then
    return json_build_object('ok', false, 'reason', 'expired');
  end if;
  return json_build_object('ok', true, 'expires_at', l.expires_at);
end
$fn$;

-- リンクから組織を作る
create or replace function public.signup_create_org(p_code text, p_id text, p_name text, p_password text, p_coach_password text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_code text := lower(btrim(coalesce(p_code, '')));
  l record;
  v_res json;
begin
  perform resprint_private.signup_guard(v_uid);
  select * into l from resprint_private.org_signup_links where code = v_code for update;
  if not found then
    insert into public.org_login_failures (user_id, org_id) values (v_uid, 'signup');
    raise exception 'このリンクは使えません。発行した人に新しいリンクをもらってください' using errcode = '22023';
  end if;
  if l.used_at is not null then
    raise exception 'このリンクはすでに使われています。発行した人に新しいリンクをもらってください' using errcode = '22023';
  end if;
  if l.expires_at < now() then
    raise exception 'このリンクは期限が切れています。発行した人に新しいリンクをもらってください' using errcode = '22023';
  end if;
  if length(public.resprint_js_trim(coalesce(p_coach_password, ''))) < 4 then
    raise exception '指導者パスワードは4文字以上にしてください' using errcode = '22023';
  end if;

  v_res := resprint_private.create_org(p_id, p_name, p_password, p_coach_password);

  update resprint_private.org_signup_links
     set used_at = now(), used_org_id = v_res->>'id', used_by = v_uid
   where code = v_code;

  -- 作った端末は、そのままこの組織に入る
  insert into public.org_memberships (user_id, org_id, expires_at)
  values (v_uid, v_res->>'id', now() + interval '30 days')
  on conflict (user_id, org_id) do update set expires_at = excluded.expires_at;

  return v_res;
end
$fn$;

do $v53grant$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema resprint_private from %I', r);
      execute format('revoke all on all tables in schema resprint_private from %I', r);
    end if;
  end loop;
end
$v53grant$;
revoke all on all tables in schema resprint_private from public;
revoke all on function public.admin_signup_link_create(text, integer) from public, anon;
revoke all on function public.admin_signup_link_list() from public, anon;
revoke all on function public.admin_signup_link_revoke(text) from public, anon;
revoke all on function public.signup_check(text) from public, anon;
revoke all on function public.signup_create_org(text, text, text, text, text) from public, anon;
grant execute on function public.admin_signup_link_create(text, integer) to authenticated;
grant execute on function public.admin_signup_link_list() to authenticated;
grant execute on function public.admin_signup_link_revoke(text) to authenticated;
grant execute on function public.signup_check(text) to authenticated;
grant execute on function public.signup_create_org(text, text, text, text, text) to authenticated;

notify pgrst, 'reload schema';

-- 確認用
select 'signup_create_org()' as item, (to_regprocedure('public.signup_create_org(text,text,text,text,text)') is not null)::text as value
union all select 'admin_signup_link_create()', (to_regprocedure('public.admin_signup_link_create(text,integer)') is not null)::text
union all select '発行済みのリンク', (select count(*) from resprint_private.org_signup_links)::text;
