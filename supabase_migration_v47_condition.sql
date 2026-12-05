-- ============================================================
-- RE:SPRINT - v47 怪我をしていない選手の毎日のコンディション管理（2026-12-05 作者の依頼）
--
--   ① injuries：怪我を選手とは別の記録にする（1人が時期を変えて何回でも怪我を持てる）。
--      players.current_injury_id がいま追っている怪我。今いる選手（プロトコルのある選手）の分は1人1件ずつコピーする。
--      移行期間は players の列（protocol_id・current_phase・injury_date など）をこれまでどおり使う。
--      players が変わると、トリガーがいまの怪我の行にも同じ値を写す（更新前の画面・今ある集計の関数はそのまま動く）。
--      怪我ごとの記録（PHASE の履歴・GATE のチェック・治療など）には injury_id を足し、空なら いまの怪我 を入れる。
--   ② reports（日報）に全員向けの項目を足す：睡眠時間・練習時間・練習のきつさ（session_rpe 0〜10）・体調（良い／悪い）・
--      スタンプ・誰が入力したか。既存の rpe（0〜100 の主観的努力度。PHASE 7 以降の怪我用）とは別の列にする（尺度が違うため）。
--      report_pain_sites：痛みの部位と強さ（日報1件に複数）。
--   ③ org_condition_settings：組織ごとの設定（記録する項目のオン・オフ、基準の値、復帰後の見守りの日数）。
--      基準の値はここに置き、コードには書かない。今ある組織には初期値の行を作る。新しい組織にも自動で作る。
--   ④ condition_alerts：日報が基準に当たったときの記録（当たった項目と事実）。当たったら指導者に通知する
--      （文面「基準に当たる記録があります」。名前・数値は入れない）。選手の画面には出さない（作者の指示 2026-12-05）。
--   ⑤ injury_start()：怪我を登録する（いまの怪我を閉じ、新しい怪我を PHASE 1 から始める）。
--
--   足すだけ。既存の列・行の値は書き換えない（新しく足した列に値を入れるだけ）。公開中のアプリ（v15.39）はそのまま動く。
--   戻し方（この順に）：
--     drop trigger if exists resprint_condition_eval on public.reports;
--     drop trigger if exists resprint_injury_sync on public.players;
--     drop trigger if exists resprint_injury_sync_ins on public.players;
--     drop trigger if exists resprint_org_condition_settings on public.organizations;
--     （各表の resprint_fill_injury_id トリガーも drop）
--     drop function if exists public.injury_start(text, text, date, text, text, text, text);
--     drop table if exists public.condition_alerts, public.report_pain_sites, public.org_condition_settings;
--     alter table … drop column injury_id / current_injury_id、reports の新しい列；drop table public.injuries;
--   冪等：何度実行しても同じ状態になります。
-- ============================================================

-- ---------- ① 怪我の記録 ----------
create table if not exists public.injuries (
  id bigint generated always as identity primary key,
  player_id text not null references public.players(id) on delete cascade,
  org_id text references public.organizations(id) on delete cascade,
  protocol_id text references public.protocols(id) on delete set null,
  label text check (label is null or length(label) <= 100),
  injury_date date,
  reinjury_date date,
  current_phase integer not null default 1,
  bamic_grade text,
  hamstring_muscle text,
  hamstring_location text,
  imaging_findings text,
  status text not null default 'active' check (status in ('active', 'completed', 'closed')),
  completed_at timestamptz,
  returned_at timestamptz,
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists injuries_player_idx on public.injuries (player_id, created_at);

alter table public.players add column if not exists current_injury_id bigint;

do $v47inj$
declare
  t text;
begin
  alter table public.injuries enable row level security;
  drop policy if exists "resprint org read" on public.injuries;
  drop policy if exists "resprint org insert" on public.injuries;
  drop policy if exists "resprint org update" on public.injuries;
  create policy "resprint org read" on public.injuries for select to authenticated
    using (public.resprint_can_access_player(player_id::text));
  create policy "resprint org insert" on public.injuries for insert to authenticated
    with check (public.resprint_can_access_player(player_id::text));
  create policy "resprint org update" on public.injuries for update to authenticated
    using (public.resprint_can_access_player(player_id::text))
    with check (public.resprint_can_access_player(player_id::text));
  revoke all on public.injuries from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.injuries from anon;
  end if;
  revoke all on public.injuries from authenticated;
  grant select, insert, update on public.injuries to authenticated;

  -- 怪我ごとの記録に injury_id（空でもよい）
  foreach t in array array['phase_history', 'phase_advances', 'gate_item_checks', 'player_exercise_progress',
                           'treatments', 'player_reinjuries', 'player_offsite_selections', 'player_offsite_custom_items']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I add column if not exists injury_id bigint references public.injuries(id) on delete set null', t);
      execute format('create index if not exists %I on public.%I (injury_id)', t || '_injury_idx', t);
    end if;
  end loop;
end
$v47inj$;

-- players に写っている値から、いまの怪我の行を作る／更新する（players の変更から呼ぶ）
create or replace function resprint_private.sync_current_injury()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_id bigint;
  v_status text;
begin
  if new.protocol_id is null then
    return new;
  end if;
  v_status := case when new.completed_at is not null or new.moved_to_returned_at is not null then 'completed' else 'active' end;
  v_id := new.current_injury_id;
  if v_id is not null and exists (select 1 from public.injuries i where i.id = v_id and i.player_id = new.id) then
    update public.injuries i
       set protocol_id = new.protocol_id,
           current_phase = coalesce(new.current_phase, 1),
           injury_date = new.injury_date,
           reinjury_date = new.reinjury_date,
           bamic_grade = new.bamic_grade,
           hamstring_muscle = new.hamstring_muscle,
           hamstring_location = new.hamstring_location,
           imaging_findings = new.imaging_findings,
           completed_at = new.completed_at,
           returned_at = coalesce(new.completed_at, new.moved_to_returned_at),
           status = case when i.status = 'closed' then 'closed' else v_status end
     where i.id = v_id
       and (i.protocol_id is distinct from new.protocol_id
         or i.current_phase is distinct from coalesce(new.current_phase, 1)
         or i.injury_date is distinct from new.injury_date
         or i.reinjury_date is distinct from new.reinjury_date
         or i.bamic_grade is distinct from new.bamic_grade
         or i.hamstring_muscle is distinct from new.hamstring_muscle
         or i.hamstring_location is distinct from new.hamstring_location
         or i.imaging_findings is distinct from new.imaging_findings
         or i.completed_at is distinct from new.completed_at
         or i.returned_at is distinct from coalesce(new.completed_at, new.moved_to_returned_at)
         or (i.status <> 'closed' and i.status <> v_status));
    return new;
  end if;
  -- いまの怪我がまだない（更新前の画面で登録した選手など）：作ってひもづける
  insert into public.injuries (player_id, org_id, protocol_id, injury_date, reinjury_date, current_phase,
                               bamic_grade, hamstring_muscle, hamstring_location, imaging_findings,
                               status, completed_at, returned_at, created_at)
  values (new.id, new.org_id, new.protocol_id, new.injury_date, new.reinjury_date, coalesce(new.current_phase, 1),
          new.bamic_grade, new.hamstring_muscle, new.hamstring_location, new.imaging_findings,
          v_status, new.completed_at, coalesce(new.completed_at, new.moved_to_returned_at), coalesce(new.created_at, now()))
  returning id into v_id;
  update public.players set current_injury_id = v_id where id = new.id;
  -- まだ怪我の番号のない記録をこの怪我にひもづける
  update public.phase_history set injury_id = v_id where player_id = new.id and injury_id is null;
  return new;
end
$fn$;
revoke all on function resprint_private.sync_current_injury() from public;

drop trigger if exists resprint_injury_sync_ins on public.players;
create trigger resprint_injury_sync_ins after insert on public.players
  for each row execute function resprint_private.sync_current_injury();
drop trigger if exists resprint_injury_sync on public.players;
create trigger resprint_injury_sync after update of protocol_id, current_phase, injury_date, reinjury_date, completed_at,
  moved_to_returned_at, bamic_grade, hamstring_muscle, hamstring_location, imaging_findings, current_injury_id on public.players
  for each row execute function resprint_private.sync_current_injury();

-- 怪我ごとの記録：injury_id が空なら、その選手のいまの怪我を入れる
create or replace function resprint_private.fill_injury_id()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  if new.injury_id is null and new.player_id is not null then
    select p.current_injury_id into new.injury_id from public.players p where p.id = new.player_id;
  end if;
  return new;
end
$fn$;
revoke all on function resprint_private.fill_injury_id() from public;

do $v47fill$
declare
  t text;
begin
  foreach t in array array['phase_history', 'phase_advances', 'gate_item_checks', 'player_exercise_progress',
                           'treatments', 'player_reinjuries', 'player_offsite_selections', 'player_offsite_custom_items']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists resprint_fill_injury_id on public.%I', t);
      execute format('create trigger resprint_fill_injury_id before insert on public.%I for each row execute function resprint_private.fill_injury_id()', t);
    end if;
  end loop;
end
$v47fill$;

-- 今いる選手の分を1人1件ずつ作り、記録をひもづける（まだのものだけ）
do $v47backfill$
declare
  r record;
  v_id bigint;
  t text;
begin
  for r in select * from public.players where protocol_id is not null and current_injury_id is null loop
    insert into public.injuries (player_id, org_id, protocol_id, injury_date, reinjury_date, current_phase,
                                 bamic_grade, hamstring_muscle, hamstring_location, imaging_findings,
                                 status, completed_at, returned_at, created_at)
    values (r.id, r.org_id, r.protocol_id, r.injury_date, r.reinjury_date, coalesce(r.current_phase, 1),
            r.bamic_grade, r.hamstring_muscle, r.hamstring_location, r.imaging_findings,
            case when r.completed_at is not null or r.moved_to_returned_at is not null then 'completed' else 'active' end,
            r.completed_at, coalesce(r.completed_at, r.moved_to_returned_at), coalesce(r.created_at, now()))
    returning id into v_id;
    update public.players set current_injury_id = v_id where id = r.id;
  end loop;
  foreach t in array array['phase_history', 'phase_advances', 'gate_item_checks', 'player_exercise_progress',
                           'treatments', 'player_reinjuries', 'player_offsite_selections', 'player_offsite_custom_items']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('update public.%I x set injury_id = p.current_injury_id from public.players p
                       where p.id = x.player_id and x.injury_id is null and p.current_injury_id is not null', t);
    end if;
  end loop;
end
$v47backfill$;

-- ⑤ 怪我を登録する（いまの怪我を閉じ、新しい怪我を PHASE 1 から）。見る人の権限で動く（自分の組織の選手だけ）
create or replace function public.injury_start(
  p_player_id text, p_protocol_id text, p_injury_date date,
  p_label text default null, p_bamic text default null, p_muscle text default null, p_location text default null)
returns bigint
language plpgsql volatile security invoker set search_path = ''
as $fn$
declare
  v_player public.players%rowtype;
  v_count integer;
  v_id bigint;
begin
  select * into v_player from public.players where id = p_player_id;
  if not found then
    raise exception '選手が見つかりません';
  end if;
  if not exists (select 1 from public.protocols pr where pr.id = p_protocol_id and pr.org_id = v_player.org_id) then
    raise exception 'プロトコルが見つかりません';
  end if;
  if v_player.current_injury_id is not null then
    update public.injuries set status = case when status = 'active' then 'closed' else status end,
                               ended_at = coalesce(ended_at, now())
     where id = v_player.current_injury_id;
  end if;
  insert into public.injuries (player_id, org_id, protocol_id, label, injury_date, current_phase,
                               bamic_grade, hamstring_muscle, hamstring_location, status)
  values (p_player_id, v_player.org_id, p_protocol_id, nullif(btrim(coalesce(p_label, '')), ''), p_injury_date, 1,
          p_bamic, p_muscle, p_location, 'active')
  returning id into v_id;
  select coalesce(jsonb_array_length(pr.phases -> 0 -> 'conditions'), 0) into v_count
    from public.protocols pr where pr.id = p_protocol_id;
  update public.players
     set current_injury_id = v_id,
         protocol_id = p_protocol_id,
         current_phase = 1,
         checklist = coalesce((select jsonb_agg(false) from generate_series(1, v_count)), '[]'::jsonb),
         injury_date = p_injury_date,
         reinjury_date = null,
         completed_at = null,
         moved_to_returned_at = null,
         bamic_grade = p_bamic,
         hamstring_muscle = p_muscle,
         hamstring_location = p_location,
         imaging_findings = null,
         support_status = 'unresolved',
         support_assignee_role = null
   where id = p_player_id;
  insert into public.phase_history (player_id, protocol_id, phase_number, entered_at, injury_id)
  values (p_player_id, p_protocol_id, 1, now(), v_id);
  return v_id;
end
$fn$;
revoke all on function public.injury_start(text, text, date, text, text, text, text) from public;
do $v47g$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.injury_start(text, text, date, text, text, text, text) from anon;
  end if;
end $v47g$;
grant execute on function public.injury_start(text, text, date, text, text, text, text) to authenticated;

-- ---------- ② 毎日の記録 ----------
alter table public.reports add column if not exists sleep_hours numeric(3,1);
alter table public.reports add column if not exists practice_minutes integer;
alter table public.reports add column if not exists condition text;
alter table public.reports add column if not exists stamp text;
alter table public.reports add column if not exists session_rpe integer;
alter table public.reports add column if not exists entered_by text;
alter table public.reports add column if not exists entered_by_role text;
do $v47rc$ begin
  alter table public.reports drop constraint if exists reports_sleep_hours_check;
  alter table public.reports add constraint reports_sleep_hours_check check (sleep_hours is null or (sleep_hours >= 0 and sleep_hours <= 24));
  alter table public.reports drop constraint if exists reports_practice_minutes_check;
  alter table public.reports add constraint reports_practice_minutes_check check (practice_minutes is null or (practice_minutes >= 0 and practice_minutes <= 1440));
  alter table public.reports drop constraint if exists reports_condition_check;
  alter table public.reports add constraint reports_condition_check check (condition is null or condition in ('good', 'bad'));
  alter table public.reports drop constraint if exists reports_session_rpe_check;
  alter table public.reports add constraint reports_session_rpe_check check (session_rpe is null or (session_rpe >= 0 and session_rpe <= 10));
  alter table public.reports drop constraint if exists reports_stamp_check;
  alter table public.reports add constraint reports_stamp_check check (stamp is null or length(stamp) <= 20);
  alter table public.reports drop constraint if exists reports_entered_by_check;
  alter table public.reports add constraint reports_entered_by_check check (entered_by is null or entered_by in ('self', 'staff'));
  alter table public.reports drop constraint if exists reports_entered_by_role_check;
  alter table public.reports add constraint reports_entered_by_role_check
    check (entered_by_role is null or entered_by_role in ('coach', 'student_trainer', 'trainer', 'doctor'));
end $v47rc$;

create table if not exists public.report_pain_sites (
  id bigint generated always as identity primary key,
  report_id bigint not null references public.reports(id) on delete cascade,
  player_id text not null references public.players(id) on delete cascade,
  site text not null check (length(site) between 1 and 40),
  intensity integer not null check (intensity between 1 and 10),
  created_at timestamptz not null default now(),
  unique (report_id, site)
);
create index if not exists report_pain_sites_player_idx on public.report_pain_sites (player_id, report_id);

do $v47ps$
begin
  alter table public.report_pain_sites enable row level security;
  drop policy if exists "resprint org read" on public.report_pain_sites;
  drop policy if exists "resprint org insert" on public.report_pain_sites;
  drop policy if exists "resprint org delete" on public.report_pain_sites;
  create policy "resprint org read" on public.report_pain_sites for select to authenticated
    using (public.resprint_can_access_player(player_id::text));
  create policy "resprint org insert" on public.report_pain_sites for insert to authenticated
    with check (public.resprint_can_access_player(player_id::text)
                and exists (select 1 from public.reports r where r.id = report_id and r.player_id = report_pain_sites.player_id));
  create policy "resprint org delete" on public.report_pain_sites for delete to authenticated
    using (public.resprint_can_access_player(player_id::text));
  revoke all on public.report_pain_sites from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.report_pain_sites from anon;
  end if;
  revoke all on public.report_pain_sites from authenticated;
  grant select, insert, delete on public.report_pain_sites to authenticated;
end
$v47ps$;

-- ---------- ③ 組織ごとの設定 ----------
-- 初期値（仮の値。作者が決めるまでの置き値）。指導者の「その他」→「コンディションの設定」で組織ごとに変える。
create or replace function public.resprint_default_condition_items()
returns jsonb language sql immutable set search_path = '' as $d$
  select '{"condition": true, "fatigue": true, "sleep_quality": true, "sleep_hours": true, "mental": true,
           "rpe": true, "practice_minutes": true, "pain": true, "honne": true}'::jsonb
$d$;
create or replace function public.resprint_default_condition_criteria()
returns jsonb language sql immutable set search_path = '' as $d$
  select '{"pain_min": {"on": true, "value": 5},
           "pain_days": {"on": true, "days": 3, "min": 1},
           "sleep_short": {"on": true, "hours": 6, "days": 3},
           "condition_bad": {"on": true},
           "sos": {"on": true}}'::jsonb
$d$;

create table if not exists public.org_condition_settings (
  org_id text primary key references public.organizations(id) on delete cascade,
  items jsonb not null default public.resprint_default_condition_items(),
  criteria jsonb not null default public.resprint_default_condition_criteria(),
  monitoring_days integer not null default 28 check (monitoring_days between 1 and 365),
  updated_at timestamptz not null default now()
);

do $v47set$
begin
  alter table public.org_condition_settings enable row level security;
  drop policy if exists "resprint org read" on public.org_condition_settings;
  drop policy if exists "resprint org insert" on public.org_condition_settings;
  drop policy if exists "resprint org update" on public.org_condition_settings;
  create policy "resprint org read" on public.org_condition_settings for select to authenticated
    using (public.resprint_is_member(org_id));
  create policy "resprint org insert" on public.org_condition_settings for insert to authenticated
    with check (public.resprint_is_member(org_id));
  create policy "resprint org update" on public.org_condition_settings for update to authenticated
    using (public.resprint_is_member(org_id)) with check (public.resprint_is_member(org_id));
  revoke all on public.org_condition_settings from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.org_condition_settings from anon;
  end if;
  revoke all on public.org_condition_settings from authenticated;
  grant select, insert, update on public.org_condition_settings to authenticated;
end
$v47set$;

insert into public.org_condition_settings (org_id)
select o.id from public.organizations o
on conflict (org_id) do nothing;

create or replace function resprint_private.create_condition_settings()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  insert into public.org_condition_settings (org_id) values (new.id) on conflict (org_id) do nothing;
  return new;
exception when others then
  return new;
end
$fn$;
revoke all on function resprint_private.create_condition_settings() from public;
drop trigger if exists resprint_org_condition_settings on public.organizations;
create trigger resprint_org_condition_settings after insert on public.organizations
  for each row execute function resprint_private.create_condition_settings();

-- ---------- ④ 基準に当たった記録と通知 ----------
create table if not exists public.condition_alerts (
  id bigint generated always as identity primary key,
  report_id bigint not null references public.reports(id) on delete cascade,
  player_id text not null references public.players(id) on delete cascade,
  rule text not null,
  fact text not null,
  report_date text,
  created_at timestamptz not null default now(),
  unique (report_id, rule)
);
create index if not exists condition_alerts_player_idx on public.condition_alerts (player_id, created_at);

do $v47al$
begin
  alter table public.condition_alerts enable row level security;
  drop policy if exists "resprint org read" on public.condition_alerts;
  create policy "resprint org read" on public.condition_alerts for select to authenticated
    using (public.resprint_can_access_player(player_id::text));
  revoke all on public.condition_alerts from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.condition_alerts from anon;
  end if;
  revoke all on public.condition_alerts from authenticated;
  grant select on public.condition_alerts to authenticated;
end
$v47al$;

-- 日報1件を、その組織の基準と照らす。当たった項目と事実を condition_alerts に入れ直し、新しく当たった項目があれば通知する。
-- 判断はしない：どの基準に当たったか（事実）を残すだけ。
create or replace function resprint_private.evaluate_condition(p_report_id bigint)
returns integer
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_r public.reports%rowtype;
  v_org text;
  v_c jsonb;
  v_date date;
  v_days integer;
  v_min numeric;
  v_n integer;
  v_before text[];
  v_new integer := 0;
begin
  select * into v_r from public.reports where id = p_report_id;
  if not found or v_r.player_id is null then
    return 0;
  end if;
  select pl.org_id::text into v_org from public.players pl where pl.id = v_r.player_id;
  select coalesce(s.criteria, public.resprint_default_condition_criteria()) into v_c
    from public.org_condition_settings s where s.org_id = v_org;
  if v_c is null then
    v_c := public.resprint_default_condition_criteria();
  end if;
  begin
    v_date := v_r.date::date;
  exception when others then
    v_date := null;
  end;

  select coalesce(array_agg(rule), '{}') into v_before from public.condition_alerts where report_id = p_report_id;
  delete from public.condition_alerts where report_id = p_report_id;

  -- 痛みが一定以上
  if coalesce((v_c -> 'pain_min' ->> 'on')::boolean, false) and v_r.vas is not null
     and v_r.vas >= coalesce((v_c -> 'pain_min' ->> 'value')::numeric, 999) then
    insert into public.condition_alerts (report_id, player_id, rule, fact, report_date)
    values (p_report_id, v_r.player_id, 'pain_min', '痛み ' || v_r.vas, v_r.date);
  end if;

  -- 痛みが数日続く（その日まで、毎日の日報で痛みが一定以上）
  if v_date is not null and coalesce((v_c -> 'pain_days' ->> 'on')::boolean, false) then
    v_days := greatest(coalesce((v_c -> 'pain_days' ->> 'days')::integer, 3), 2);
    v_min := coalesce((v_c -> 'pain_days' ->> 'min')::numeric, 1);
    select count(distinct r.date) into v_n
      from public.reports r
     where r.player_id = v_r.player_id
       and r.date ~ '^\d{4}-\d{2}-\d{2}$'
       and r.date::date between v_date - (v_days - 1) and v_date
       and r.vas >= v_min;
    if v_n >= v_days then
      insert into public.condition_alerts (report_id, player_id, rule, fact, report_date)
      values (p_report_id, v_r.player_id, 'pain_days', '痛み ' || v_days || '日続く', v_r.date);
    end if;
  end if;

  -- 睡眠時間が一定未満の日が続く
  if v_date is not null and coalesce((v_c -> 'sleep_short' ->> 'on')::boolean, false) and v_r.sleep_hours is not null then
    v_days := greatest(coalesce((v_c -> 'sleep_short' ->> 'days')::integer, 3), 1);
    v_min := coalesce((v_c -> 'sleep_short' ->> 'hours')::numeric, 0);
    select count(distinct r.date) into v_n
      from public.reports r
     where r.player_id = v_r.player_id
       and r.date ~ '^\d{4}-\d{2}-\d{2}$'
       and r.date::date between v_date - (v_days - 1) and v_date
       and r.sleep_hours is not null and r.sleep_hours < v_min;
    if v_n >= v_days then
      insert into public.condition_alerts (report_id, player_id, rule, fact, report_date)
      values (p_report_id, v_r.player_id, 'sleep_short',
              '睡眠 ' || (case when v_min = trunc(v_min) then trunc(v_min)::text else v_min::text end) || '時間未満 ' || v_days || '日', v_r.date);
    end if;
  end if;

  -- 体調「悪い」
  if coalesce((v_c -> 'condition_bad' ->> 'on')::boolean, false) and v_r.condition = 'bad' then
    insert into public.condition_alerts (report_id, player_id, rule, fact, report_date)
    values (p_report_id, v_r.player_id, 'condition_bad', '体調 悪い', v_r.date);
  end if;

  select count(*) into v_new from public.condition_alerts a
   where a.report_id = p_report_id and not (a.rule = any (v_before));
  if v_new > 0 and v_org is not null and to_regprocedure('resprint_private.push_send(text, text, text, text, text)') is not null then
    begin
      perform resprint_private.push_send(v_org, 'coach', v_r.player_id, '基準に当たる記録があります', 'condition-alert');
    exception when others then
      null;
    end;
  end if;
  return v_new;
end
$fn$;
revoke all on function resprint_private.evaluate_condition(bigint) from public;

create or replace function resprint_private.on_report_condition()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $fn$
begin
  perform resprint_private.evaluate_condition(new.id);
  return new;
exception when others then
  return new;   -- 照らし合わせに失敗しても、日報の保存は必ず成功させる
end
$fn$;
revoke all on function resprint_private.on_report_condition() from public;
drop trigger if exists resprint_condition_eval on public.reports;
create trigger resprint_condition_eval after insert or update of vas, sleep_hours, condition, date on public.reports
  for each row execute function resprint_private.on_report_condition();

notify pgrst, 'reload schema';

-- 確認用
select 'injuries' as item, (select count(*) from public.injuries)::text as value
union all
select '怪我の番号がない（プロトコルのある）選手', (select count(*) from public.players where protocol_id is not null and current_injury_id is null)::text
union all
select '組織の設定の行', (select count(*) from public.org_condition_settings)::text || ' / ' || (select count(*) from public.organizations)::text
union all
select 'report_pain_sites', (to_regclass('public.report_pain_sites') is not null)::text
union all
select 'condition_alerts', (to_regclass('public.condition_alerts') is not null)::text
union all
select '基準のトリガー', exists (select 1 from pg_trigger where tgname = 'resprint_condition_eval')::text;
