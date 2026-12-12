-- ============================================================
-- RE:SPRINT - v51 種目の動画：共通の動画を書き換えられるのは慶應（keiotf）と管理者だけにする
--
--   作者の依頼（2026-12-12）：慶應以外のチーム（外部のサッカーチーム）用の組織を、中身・プロトコルは同じまま作る。
--   調べたところ、組織どうしの記録は RLS で分かれているが、種目の動画（exercise_videos・v33）だけは
--   全組織で1つの表を共有しており、どの組織の指導者でも慶應の動画を書き換え・削除できた。
--
--   変更：
--   (1) exercise_videos に org_id を足す。org_id が空の行＝共通の動画（これまでの行はすべてこれ）。
--       org_id が入った行＝その組織だけの動画（共通の動画より優先して出る）。
--   (2) 読めるのは「共通の動画」と「自分の組織の動画」だけ。
--   (3) exercise_video_set：
--       ・管理者と keiotf の指導者 → 共通の動画を登録・変更・削除（これまでどおり。全組織に出る）
--       ・ほかの組織の指導者 → 自分の組織だけの動画を登録・変更。空にすると自分の組織の行を消して、共通の動画に戻る
--
--   追加と置き換えだけで、これまでの動画はそのまま共通の動画として残る。
--   戻し方：org_id が入った行を消し、v33 の主キー（name）と exercise_video_set、ポリシー「resprint shared read」(using true) に戻す。
--   冪等：何度実行しても同じ状態になります。
-- ============================================================

alter table public.exercise_videos add column if not exists org_id text
  references public.organizations(id) on delete cascade;

do $v51$
begin
  -- 主キー（name）を外し、共通の動画は名前ごとに1件、組織の動画は組織×名前ごとに1件にする
  if exists (select 1 from pg_constraint where conrelid = 'public.exercise_videos'::regclass and conname = 'exercise_videos_pkey') then
    alter table public.exercise_videos drop constraint exercise_videos_pkey;
  end if;
end
$v51$;

create unique index if not exists exercise_videos_shared_name_key
  on public.exercise_videos (name) where org_id is null;
create unique index if not exists exercise_videos_org_name_key
  on public.exercise_videos (org_id, name) where org_id is not null;

drop policy if exists "resprint shared read" on public.exercise_videos;
create policy "resprint shared read" on public.exercise_videos for select to authenticated
  using (org_id is null or public.resprint_is_member(org_id));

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
  -- 共通の動画を書き換えられるのは、管理者と慶應（keiotf）の指導者だけ
  v_shared := public.resprint_is_admin() or p_org_id = 'keiotf';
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
do $v51grant$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.exercise_video_set(text, text, text, text) from anon;
  end if;
  grant execute on function public.exercise_video_set(text, text, text, text) to authenticated;
end
$v51grant$;

notify pgrst, 'reload schema';

-- 確認用
select 'exercise_videos.org_id' as item, (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'exercise_videos' and column_name = 'org_id')::text as value
union all
select '共通の動画の件数', (select count(*) from public.exercise_videos where org_id is null)::text
union all
select '組織だけの動画の件数', (select count(*) from public.exercise_videos where org_id is not null)::text;
