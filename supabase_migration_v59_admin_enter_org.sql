-- ============================================================
-- RE:SPRINT - v59 管理者が、組織の一覧からそのまま各組織の指導者画面に入る（作者の依頼 2026-12-26）
--
--   admin_enter_org(組織ID)：管理者（app_admins）だけが呼べる。組織・指導者パスワードなしで、その組織のメンバーになる。
--     ・同時に入れるのは1つの組織だけ（前に入った組織の記録は消す）。RLS で見えるのは、いま入っている組織のデータだけ
--     ・期限は12時間。画面を開いている間は org_renew() が12時間ずつ延ばす。戻るときは org_leave() で消す
--   org_renew()：管理者の延長は12時間（管理者以外は今までどおり30日）
--   exercise_video_set()：管理者がほかの組織に入って登録した動画は、その組織だけの動画にする
--
--   関数の追加と置き換えだけ。表・データは変えない。公開中のアプリ（v15.61）はそのまま動く。
--   戻し方：drop function if exists public.admin_enter_org(text);
--           org_renew は v18、exercise_video_set は v51 のファイルを流し直す。
--   冪等：何度実行しても同じ状態になる。
-- ============================================================

create or replace function public.admin_enter_org(p_id text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_name text;
begin
  if not public.resprint_is_admin() then
    raise exception '管理者の権限がありません' using errcode = '42501';
  end if;
  select o.name into v_name from public.organizations o where o.id = p_id;
  if not found then
    raise exception '組織が見つかりません' using errcode = 'P0002';
  end if;
  delete from public.org_memberships where user_id = v_uid and org_id <> p_id;
  insert into public.org_memberships (user_id, org_id, expires_at)
  values (v_uid, p_id, now() + interval '12 hours')
  on conflict (user_id, org_id) do update set expires_at = excluded.expires_at;
  return json_build_object('id', p_id, 'name', v_name);
end
$fn$;
revoke all on function public.admin_enter_org(text) from public, anon, authenticated;
grant execute on function public.admin_enter_org(text) to authenticated;

create or replace function public.org_renew(p_org_id text)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  update public.org_memberships
     set expires_at = now() + case when public.resprint_is_admin() then interval '12 hours' else interval '30 days' end
   where user_id = auth.uid()
     and org_id = p_org_id
     and expires_at > now();
  return found;
end
$fn$;
revoke all on function public.org_renew(text) from public, anon, authenticated;
grant execute on function public.org_renew(text) to authenticated;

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
    if not coalesce((public.coach_check(p_org_id, p_coach_password)->>'ok')::boolean, false) then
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
do $v59grant$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.exercise_video_set(text, text, text, text) from anon;
  end if;
  grant execute on function public.exercise_video_set(text, text, text, text) to authenticated;
end
$v59grant$;

notify pgrst, 'reload schema';

-- 確認用
select 'admin_enter_org()' as item, (to_regprocedure('public.admin_enter_org(text)') is not null)::text as value
union all
select 'org_renew() の管理者は12時間', (pg_get_functiondef('public.org_renew(text)'::regprocedure) like '%12 hours%')::text
union all
select 'exercise_video_set() の置き換え', (pg_get_functiondef('public.exercise_video_set(text,text,text,text)'::regprocedure) like '%resprint_is_admin() and not%')::text;
