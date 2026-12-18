-- ============================================================
-- RE:SPRINT - v54 育成年代（小・中学生）への対応
--
--   作者の指示書（2026-12-18「育成年代（小・中学生）への対応」）。
--   ・チームの種類：organizations.team_type（'general' 一般＝今のまま／'youth' 育成）と guardian_enabled（保護者を使う）。
--     既存の組織はすべて 'general'・false。切り替えは管理者だけ（admin_set_org_kind）。
--   ・練習ノート：reports.practice_places（school / club / other）・reports.practice_content（練習の内容）。
--     痛み・疲れ・気分・痛いところ・動画は既存の列（vas / fatigue / mental / report_pain_sites / attachment_id）を使う。
--   ・保護者の同意：youth_consents（アプリで／紙で、誰が・いつ・どの版）。文面の版は resprint_private.youth_consent_texts。
--     育成チームの子は、同意の記録がないと日報を保存できない（トリガー。一般チームには効かない）。
--   ・保護者：組織のメンバーにはしない（メンバーは組織の全員の記録が読めるため）。
--     招待コード（指導者が子どもごとに発行）で「その子とだけ」結びつく（guardian_links）。
--     保護者が読むのは、自分の子かを必ず確かめる関数（guardian_*）と、自分の子のフォルダの写真・動画だけ。
--   ・保護者とのやり取り：guardian_messages（選手のチャット messages とは別。子どもの画面には出さない）。
--     未対応／解決済みは players.guardian_support_status。
--   ・個別相談：consultation_requests の相談先に nutritionist（栄養士）・physical_trainer（フィジカルトレーナー）を足し、
--     申し込んだ人（requested_by）・希望の日時（preferred_time）の列を足す。
--
--   追加だけ（既存の列・行は消さない・書き換えない）。consultation_requests の kind の制約は、今の値をすべて含む形に付け替える。
--   戻し方（逆順）：
--     drop trigger if exists resprint_youth_consent_gate on public.reports;
--     drop function if exists resprint_private.youth_consent_gate();
--     drop policy if exists "resprint guardian attachments read" on storage.objects;
--     drop table if exists public.guardian_messages, public.youth_consents, public.guardian_links cascade;
--     drop table if exists resprint_private.guardian_invites, resprint_private.youth_consent_texts;
--     （列は残しても害はない。消すなら organizations.team_type / guardian_enabled、reports.practice_places / practice_content、
--       players.guardian_support_status、consultation_requests.requested_by / preferred_time / guardian_name）
--     consultation_requests の kind の制約は ('coach','trainer','doctor','video_review') に戻す。
--   冪等：何度実行しても同じ状態になります。
-- ============================================================

create schema if not exists resprint_private;
revoke all on schema resprint_private from public;

-- ---------- 1. チームの種類 ----------
alter table public.organizations add column if not exists team_type text not null default 'general';
alter table public.organizations add column if not exists guardian_enabled boolean not null default false;
do $v54org$
begin
  if not exists (select 1 from pg_constraint where conname = 'organizations_team_type_check') then
    alter table public.organizations add constraint organizations_team_type_check check (team_type in ('general', 'youth'));
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant select (team_type, guardian_enabled) on public.organizations to authenticated';
  end if;
end
$v54org$;

-- 管理者がチームの種類を切り替える（育成にすると保護者も使う）
create or replace function public.admin_set_org_kind(p_org_id text, p_team_type text, p_guardian_enabled boolean default null)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_type text := coalesce(nullif(btrim(p_team_type), ''), 'general');
  v_row record;
begin
  if not public.resprint_is_admin() then
    raise exception '管理者だけが変更できます' using errcode = '42501';
  end if;
  if v_type not in ('general', 'youth') then
    raise exception 'チームの種類が正しくありません' using errcode = '22023';
  end if;
  update public.organizations o
     set team_type = v_type,
         guardian_enabled = coalesce(p_guardian_enabled, v_type = 'youth')
   where o.id = p_org_id
  returning o.id, o.team_type, o.guardian_enabled into v_row;
  if not found then
    raise exception '組織が見つかりません' using errcode = '22023';
  end if;
  return json_build_object('id', v_row.id, 'team_type', v_row.team_type, 'guardian_enabled', v_row.guardian_enabled);
end
$fn$;

-- 管理者の一覧に出すための、全組織の種類
create or replace function public.admin_org_kinds()
returns json
language plpgsql stable security definer set search_path = ''
as $fn$
begin
  if not public.resprint_is_admin() then
    raise exception '管理者だけが見られます' using errcode = '42501';
  end if;
  return coalesce((select json_agg(json_build_object('id', o.id, 'team_type', o.team_type, 'guardian_enabled', o.guardian_enabled))
                     from public.organizations o), '[]'::json);
end
$fn$;

-- ---------- 2. 練習ノートの列 ----------
alter table public.reports add column if not exists practice_places text[];
alter table public.reports add column if not exists practice_content text;
do $v54rep$
begin
  if not exists (select 1 from pg_constraint where conname = 'reports_practice_places_check') then
    alter table public.reports add constraint reports_practice_places_check
      check (practice_places is null or practice_places <@ array['school', 'club', 'other']::text[]);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_practice_content_check') then
    alter table public.reports add constraint reports_practice_content_check
      check (practice_content is null or length(practice_content) <= 500);
  end if;
end
$v54rep$;

-- ---------- 3. 保護者の結びつき ----------
create table if not exists public.guardian_links (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  player_id text not null references public.players(id) on delete cascade,
  display_name text not null default '保護者',
  created_at timestamptz not null default now(),
  unique (user_id, player_id)
);
create index if not exists guardian_links_player_idx on public.guardian_links (player_id);
alter table public.guardian_links enable row level security;
drop policy if exists "resprint guardian links read" on public.guardian_links;
create policy "resprint guardian links read" on public.guardian_links for select to authenticated
  using (user_id = auth.uid() or public.resprint_can_access_player(player_id));
drop policy if exists "resprint guardian links delete" on public.guardian_links;
create policy "resprint guardian links delete" on public.guardian_links for delete to authenticated
  using (public.resprint_can_access_player(player_id));

-- 自分（ログイン中の利用者）がその子の保護者か
create or replace function public.resprint_is_guardian_of(p_player text)
returns boolean
language sql stable security definer set search_path = ''
as $fn$
  select p_player is not null and auth.uid() is not null and exists (
    select 1 from public.guardian_links g where g.user_id = auth.uid() and g.player_id = p_player
  );
$fn$;

-- 招待コード（子どもごと。14日間・何人でも使える＝両親・祖父母など）
create table if not exists resprint_private.guardian_invites (
  code text primary key,
  player_id text not null references public.players(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);

-- ---------- 4. 同意 ----------
create table if not exists resprint_private.youth_consent_texts (
  version integer primary key,
  body text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.youth_consents (
  id bigint generated always as identity primary key,
  player_id text not null references public.players(id) on delete cascade,
  method text not null check (method in ('app', 'paper')),
  version integer,
  guardian_link_id bigint references public.guardian_links(id) on delete set null,
  guardian_name text,
  recorded_by_role text,
  created_at timestamptz not null default now()
);
create index if not exists youth_consents_player_idx on public.youth_consents (player_id);
alter table public.youth_consents enable row level security;
drop policy if exists "resprint youth consents read" on public.youth_consents;
create policy "resprint youth consents read" on public.youth_consents for select to authenticated
  using (public.resprint_can_access_player(player_id) or public.resprint_is_guardian_of(player_id));

-- 管理者が同意の文面を登録する（変えると版が上がる）
create or replace function public.admin_set_youth_consent(p_body text)
returns integer
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_body text := btrim(coalesce(p_body, ''));
  v_cur record;
begin
  if not public.resprint_is_admin() then
    raise exception '管理者だけが変更できます' using errcode = '42501';
  end if;
  if v_body = '' then
    raise exception '文面を入力してください' using errcode = '22023';
  end if;
  select t.version, t.body into v_cur from resprint_private.youth_consent_texts t order by t.version desc limit 1;
  if found and v_cur.body = v_body then
    return v_cur.version;
  end if;
  insert into resprint_private.youth_consent_texts (version, body) values (coalesce(v_cur.version, 0) + 1, v_body);
  return coalesce(v_cur.version, 0) + 1;
end
$fn$;

-- いまの同意の文面（だれでも。まだなければ version は null）
create or replace function public.youth_consent_current()
returns json
language sql stable security definer set search_path = ''
as $fn$
  select coalesce(
    (select json_build_object('version', t.version, 'body', t.body)
       from resprint_private.youth_consent_texts t order by t.version desc limit 1),
    json_build_object('version', null, 'body', null));
$fn$;

-- 指導者が「紙で同意をもらった」と記録する（組織のメンバー）
create or replace function public.youth_consent_record_paper(p_player_id text, p_role text default null)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_ver integer;
  v_id bigint;
begin
  if not public.resprint_can_access_player(p_player_id) then
    raise exception 'この選手の記録は変更できません' using errcode = '42501';
  end if;
  select max(t.version) into v_ver from resprint_private.youth_consent_texts t;
  insert into public.youth_consents (player_id, method, version, recorded_by_role)
  values (p_player_id, 'paper', v_ver,
          case when p_role in ('coach', 'student_trainer', 'trainer', 'doctor') then p_role end)
  returning id into v_id;
  return json_build_object('id', v_id, 'method', 'paper', 'version', v_ver);
end
$fn$;

-- 日報の保存の前に：育成チームの子は、同意の記録がなければ保存しない
create or replace function resprint_private.youth_consent_gate()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_type text;
begin
  select o.team_type into v_type
    from public.players pl join public.organizations o on o.id = pl.org_id::text
   where pl.id = new.player_id;
  if v_type = 'youth' and not exists (select 1 from public.youth_consents c where c.player_id = new.player_id) then
    raise exception 'おうちの人の同意がまだです' using errcode = 'P0001';
  end if;
  return new;
end
$fn$;
drop trigger if exists resprint_youth_consent_gate on public.reports;
create trigger resprint_youth_consent_gate before insert on public.reports
  for each row execute function resprint_private.youth_consent_gate();

-- ---------- 5. 保護者の招待と登録 ----------
-- 指導者が招待コードを出す（組織のメンバー。その組織で保護者を使う設定のときだけ）
create or replace function public.guardian_invite_create(p_player_id text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_code text;
  v_exp timestamptz := now() + interval '14 days';
begin
  if not public.resprint_can_access_player(p_player_id) then
    raise exception 'この選手の招待コードは出せません' using errcode = '42501';
  end if;
  if not exists (select 1 from public.players pl join public.organizations o on o.id = pl.org_id::text
                  where pl.id = p_player_id and (o.guardian_enabled or o.team_type = 'youth')) then
    raise exception 'このチームでは保護者の登録を使っていません' using errcode = '22023';
  end if;
  -- 読み間違えにくい文字だけで10文字（約50ビット）
  select string_agg(substr('abcdefghjkmnpqrstuvwxyz23456789', 1 + (get_byte(b, i) % 31), 1), '' order by i)
    into v_code
    from (select extensions.gen_random_bytes(10) b) r, generate_series(0, 9) i;
  insert into resprint_private.guardian_invites (code, player_id, expires_at) values (v_code, p_player_id, v_exp);
  return json_build_object('code', v_code, 'expires_at', v_exp);
end
$fn$;

-- 間違いの回数の制限（組織ログインと同じ表で数える）
create or replace function resprint_private.guardian_guard(p_uid uuid)
returns void
language plpgsql stable security definer set search_path = ''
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
       where f.org_id = 'guardian' and f.created_at > now() - interval '15 minutes') >= 200 then
    raise exception '間違いが続いているため、15分ほど待ってからお試しください' using errcode = 'P0001';
  end if;
end
$fn$;

-- コードの確認（だれの招待か。名前だけ返す）
create or replace function public.guardian_invite_check(p_code text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  i record;
begin
  perform resprint_private.guardian_guard(v_uid);
  select gi.*, pl.name as player_name, o.name as org_name
    into i
    from resprint_private.guardian_invites gi
    join public.players pl on pl.id = gi.player_id
    join public.organizations o on o.id = pl.org_id::text
   where gi.code = lower(btrim(coalesce(p_code, '')));
  if not found or i.revoked_at is not null then
    insert into public.org_login_failures (user_id, org_id) values (v_uid, 'guardian');
    return json_build_object('ok', false, 'reason', 'not_found');
  end if;
  if i.expires_at < now() then
    return json_build_object('ok', false, 'reason', 'expired');
  end if;
  return json_build_object('ok', true, 'player_name', i.player_name, 'org_name', i.org_name);
end
$fn$;

-- 登録：同意の版を受け取り、その子と結びつけて同意を記録する
create or replace function public.guardian_redeem(p_code text, p_name text, p_consent_version integer)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_uid uuid := auth.uid();
  v_code text := lower(btrim(coalesce(p_code, '')));
  v_name text := left(nullif(btrim(coalesce(p_name, '')), ''), 40);
  v_cur integer;
  i record;
  v_link bigint;
begin
  perform resprint_private.guardian_guard(v_uid);
  select gi.* into i from resprint_private.guardian_invites gi where gi.code = v_code;
  if not found or i.revoked_at is not null then
    insert into public.org_login_failures (user_id, org_id) values (v_uid, 'guardian');
    raise exception 'この招待コードは使えません。指導者に新しいコードをもらってください' using errcode = '22023';
  end if;
  if i.expires_at < now() then
    raise exception 'この招待コードは期限が切れています。指導者に新しいコードをもらってください' using errcode = '22023';
  end if;
  select max(t.version) into v_cur from resprint_private.youth_consent_texts t;
  if v_cur is not null and p_consent_version is distinct from v_cur then
    raise exception '同意の文面が新しくなりました。もう一度読んでください' using errcode = '22023';
  end if;
  insert into public.guardian_links (user_id, player_id, display_name)
  values (v_uid, i.player_id, coalesce(v_name, '保護者'))
  on conflict (user_id, player_id) do update set display_name = excluded.display_name
  returning id into v_link;
  insert into public.youth_consents (player_id, method, version, guardian_link_id, guardian_name)
  values (i.player_id, 'app', v_cur, v_link, coalesce(v_name, '保護者'));
  return json_build_object('ok', true, 'player_id', i.player_id);
end
$fn$;

-- 自分の子の一覧
create or replace function public.guardian_children()
returns json
language sql stable security definer set search_path = ''
as $fn$
  select coalesce(json_agg(json_build_object(
           'player_id', pl.id, 'name', pl.name, 'org_name', o.name, 'team_type', o.team_type,
           'guardian_name', g.display_name) order by pl.name), '[]'::json)
    from public.guardian_links g
    join public.players pl on pl.id = g.player_id
    join public.organizations o on o.id = pl.org_id::text
   where g.user_id = auth.uid();
$fn$;

-- 自分の子の記録（読むだけ）。直近 p_days 日（最大 120 日）
create or replace function public.guardian_reports(p_player_id text, p_days integer default 60)
returns json
language plpgsql stable security definer set search_path = ''
as $fn$
begin
  if not public.resprint_is_guardian_of(p_player_id) then
    raise exception 'この記録は見られません' using errcode = '42501';
  end if;
  return coalesce((
    select json_agg(json_build_object(
             'id', r.id, 'date', r.date, 'created_at', r.created_at,
             'practice_places', r.practice_places, 'practice_content', r.practice_content,
             'vas', r.vas, 'fatigue', r.fatigue, 'mental', r.mental,
             'pain_sites', (select coalesce(json_agg(s.site order by s.id), '[]'::json) from public.report_pain_sites s where s.report_id = r.id),
             'attachment', (select json_build_object('id', m.id, 'kind', m.kind, 'storage_path', m.storage_path, 'public_url', m.public_url)
                              from public.media_attachments m where m.id = r.attachment_id))
           order by r.date desc, r.id desc)
      from public.reports r
     where r.player_id = p_player_id
       and r.date >= to_char((now() at time zone 'Asia/Tokyo')::date - least(greatest(coalesce(p_days, 60), 1), 120), 'YYYY-MM-DD')
  ), '[]'::json);
end
$fn$;

-- 栄養の動画（その子のチームの app_settings 'nutrition_videos'。JSON の配列）
create or replace function public.guardian_nutrition_videos(p_player_id text)
returns text
language plpgsql stable security definer set search_path = ''
as $fn$
begin
  if not public.resprint_is_guardian_of(p_player_id) then
    raise exception 'この情報は見られません' using errcode = '42501';
  end if;
  return (select s.value from public.app_settings s join public.players pl on pl.org_id::text = s.org_id
           where pl.id = p_player_id and s.key = 'nutrition_videos' limit 1);
end
$fn$;

-- 保護者の写真・動画：自分の子のフォルダだけ読める（v16 の読み取りの権限に足す）
do $v54st$
begin
  if to_regclass('storage.objects') is not null then
    drop policy if exists "resprint guardian attachments read" on storage.objects;
    create policy "resprint guardian attachments read" on storage.objects for select to authenticated
      using (bucket_id = 'attachments' and public.resprint_is_guardian_of((storage.foldername(name))[1]));
  end if;
end
$v54st$;

-- ---------- 6. 指導者と保護者のやり取り ----------
alter table public.players add column if not exists guardian_support_status text;

create table if not exists public.guardian_messages (
  id bigint generated always as identity primary key,
  player_id text not null references public.players(id) on delete cascade,
  sender text not null check (sender in ('staff', 'guardian')),
  staff_role text check (staff_role is null or staff_role in ('coach', 'student_trainer', 'trainer', 'doctor')),
  guardian_link_id bigint references public.guardian_links(id) on delete set null,
  guardian_name text,
  content text not null check (length(btrim(content)) between 1 and 2000),
  broadcast boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists guardian_messages_player_idx on public.guardian_messages (player_id, created_at);
alter table public.guardian_messages enable row level security;
-- 指導者（組織のメンバー）：読む・指導者として送る。保護者は関数から
drop policy if exists "resprint guardian messages read" on public.guardian_messages;
create policy "resprint guardian messages read" on public.guardian_messages for select to authenticated
  using (public.resprint_can_access_player(player_id));
drop policy if exists "resprint guardian messages insert" on public.guardian_messages;
create policy "resprint guardian messages insert" on public.guardian_messages for insert to authenticated
  with check (sender = 'staff' and guardian_link_id is null and public.resprint_can_access_player(player_id));

create or replace function public.guardian_messages_list(p_player_id text)
returns json
language plpgsql stable security definer set search_path = ''
as $fn$
begin
  if not public.resprint_is_guardian_of(p_player_id) then
    raise exception 'このやり取りは見られません' using errcode = '42501';
  end if;
  return coalesce((select json_agg(json_build_object(
                     'id', m.id, 'sender', m.sender, 'staff_role', m.staff_role, 'guardian_name', m.guardian_name,
                     'content', m.content, 'created_at', m.created_at) order by m.created_at, m.id)
                     from public.guardian_messages m where m.player_id = p_player_id), '[]'::json);
end
$fn$;

create or replace function public.guardian_send(p_player_id text, p_content text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  g record;
  v_id bigint;
begin
  select * into g from public.guardian_links l where l.user_id = auth.uid() and l.player_id = p_player_id;
  if not found then
    raise exception 'このやり取りには送れません' using errcode = '42501';
  end if;
  insert into public.guardian_messages (player_id, sender, guardian_link_id, guardian_name, content)
  values (p_player_id, 'guardian', g.id, g.display_name, btrim(coalesce(p_content, '')))
  returning id into v_id;
  update public.players set guardian_support_status = 'unresolved' where id = p_player_id;
  return json_build_object('id', v_id);
end
$fn$;

-- 保護者から届いたら、指導者へ通知（本文・名前は入れない）
create or replace function resprint_private.push_on_guardian_message()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_org text;
begin
  if new.sender = 'guardian' and to_regprocedure('resprint_private.push_send(text, text, text, text, text)') is not null then
    select pl.org_id::text into v_org from public.players pl where pl.id = new.player_id;
    if v_org is not null then
      perform resprint_private.push_send(v_org, 'coach', new.player_id, '保護者から新しいメッセージがあります', 'guardian');
    end if;
  end if;
  return new;
exception when others then
  return new;
end
$fn$;
drop trigger if exists resprint_push_guardian_message on public.guardian_messages;
create trigger resprint_push_guardian_message after insert on public.guardian_messages
  for each row execute function resprint_private.push_on_guardian_message();

-- ---------- 7. 個別相談 ----------
alter table public.consultation_requests add column if not exists requested_by text;
alter table public.consultation_requests add column if not exists preferred_time text;
alter table public.consultation_requests add column if not exists guardian_name text;
do $v54cr$
begin
  alter table public.consultation_requests drop constraint if exists consultation_requests_kind_check;
  alter table public.consultation_requests add constraint consultation_requests_kind_check
    check (kind in ('coach', 'trainer', 'doctor', 'video_review', 'nutritionist', 'physical_trainer'));
  if not exists (select 1 from pg_constraint where conname = 'consultation_requests_requested_by_check') then
    alter table public.consultation_requests add constraint consultation_requests_requested_by_check
      check (requested_by is null or requested_by in ('player', 'staff', 'guardian'));
  end if;
end
$v54cr$;

-- 保護者が相談を申し込む（医師は、作者が公開を決めるまで受け付けない）
create or replace function public.guardian_consult_request(p_player_id text, p_kind text, p_note text, p_preferred_time text default null)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  g record;
  v_org text;
  v_id bigint;
begin
  select * into g from public.guardian_links l where l.user_id = auth.uid() and l.player_id = p_player_id;
  if not found then
    raise exception '申し込めません' using errcode = '42501';
  end if;
  if p_kind not in ('nutritionist', 'physical_trainer') then
    raise exception '相談先が正しくありません' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_note, ''))) not between 1 and 1000 then
    raise exception '相談したいことを入力してください' using errcode = '22023';
  end if;
  select pl.org_id::text into v_org from public.players pl where pl.id = p_player_id;
  insert into public.consultation_requests (org_id, player_id, kind, note, status, requested_by, preferred_time, guardian_name)
  values (v_org, p_player_id, p_kind, btrim(p_note), 'requested', 'guardian', left(nullif(btrim(coalesce(p_preferred_time, '')), ''), 200), g.display_name)
  returning id into v_id;
  return json_build_object('id', v_id);
end
$fn$;

-- ---------- 権限 ----------
do $v54grant$
declare
  r text;
  f text;
begin
  foreach f in array array[
    'public.admin_set_org_kind(text, text, boolean)', 'public.admin_org_kinds()',
    'public.resprint_is_guardian_of(text)', 'public.admin_set_youth_consent(text)', 'public.youth_consent_current()',
    'public.youth_consent_record_paper(text, text)', 'public.guardian_invite_create(text)', 'public.guardian_invite_check(text)',
    'public.guardian_redeem(text, text, integer)', 'public.guardian_children()', 'public.guardian_reports(text, integer)',
    'public.guardian_nutrition_videos(text)', 'public.guardian_messages_list(text)', 'public.guardian_send(text, text)',
    'public.guardian_consult_request(text, text, text, text)'] loop
    execute format('revoke all on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', f);
    end if;
  end loop;
  foreach f in array array['resprint_private.youth_consent_gate()', 'resprint_private.guardian_guard(uuid)',
                           'resprint_private.push_on_guardian_message()'] loop
    execute format('revoke all on function %s from public', f);
  end loop;
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on public.guardian_links, public.youth_consents, public.guardian_messages from %I', r);
      execute format('revoke all on resprint_private.guardian_invites, resprint_private.youth_consent_texts from %I', r);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select, delete on public.guardian_links to authenticated;
    grant select on public.youth_consents to authenticated;
    grant select, insert on public.guardian_messages to authenticated;
  end if;
end
$v54grant$;

notify pgrst, 'reload schema';

-- 確認
select 'organizations.team_type' as item, (select count(*)::text from information_schema.columns where table_schema = 'public' and table_name = 'organizations' and column_name = 'team_type') as value
union all select '一般のままの組織', (select count(*)::text from public.organizations where team_type = 'general')
union all select '育成の組織', (select count(*)::text from public.organizations where team_type = 'youth')
union all select 'guardian_links', (to_regclass('public.guardian_links') is not null)::text
union all select 'guardian_messages', (to_regclass('public.guardian_messages') is not null)::text
union all select 'youth_consents', (to_regclass('public.youth_consents') is not null)::text
union all select '日報の同意のトリガー', (select count(*)::text from pg_trigger where tgname = 'resprint_youth_consent_gate');
