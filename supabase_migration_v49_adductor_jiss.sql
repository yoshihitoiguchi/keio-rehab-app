-- ============================================================
-- RE:SPRINT - v49 短内転筋肉離れを「いまの怪我」に追加（JISS 分類）
--
--   作者の依頼（2026-12-12）：
--     ・選手登録の「いまの怪我」に、ハムストリング肉離れに加えて「短内転筋肉離れ」を出す。
--     ・プロトコルの中身（PHASE・条件・種目・PHASE別メニュー）はハムストリング肉離れと同じものを使う。
--     ・分類は BAMIC（ハムストリング専用）ではなく JISS 分類（I型・II型・III型）。
--
--   ① players.jiss_grade / injuries.jiss_grade（'I' / 'II' / 'III'。空でもよい）を足す。
--      いまの怪我へ写すトリガー（sync_current_injury）も jiss_grade を写す。
--   ② 各組織のハムストリング肉離れのプロトコル（classification_scheme = 'hamstring'）を、
--      「短内転筋肉離れ」（classification_scheme = 'jiss'）としてそのままコピーする。
--      ID は元の ID の hamstring を adductor-brevis に置き換えたもの（例 proto-adductor-brevis-10）。
--      種目・種目の段階・PHASE別メニューもコピー。すでにあれば何もしない。default にも入るので、新しい組織にもコピーされる。
--      コピーした後は別のプロトコル（ハムストリング側を直しても、短内転筋側は変わらない）。
--   ③ 同じ受傷の比較（same_injury_phase_compare / same_injury_return_days / same_injury_remaining_days）は、
--      これまでの「プロトコル・BAMIC・損傷筋・部位」に加えて JISS 分類の一致も条件にする。
--      プロトコルが違うので、短内転筋とハムストリングの選手が比べられることはない。
--      player_return_days ビューの最後に jiss_grade 列を足す。
--
--   追加と関数の置き換えだけ。公開中のアプリ（v15.42）はそのまま動く（jiss_grade は使わないので空のまま一致する）。
--   戻し方：delete from public.protocols where id like '%proto-adductor-brevis-10'（その前に、短内転筋の選手がいないことを確かめる。
--           種目・メニューは外部キーで消えない場合は exercises / phase_menus から protocol_id で消す）；
--           関数3つとビューは v40 / v41 / v43 の定義、sync_current_injury は v47 の定義で作り直す；
--           alter table public.players drop column jiss_grade; alter table public.injuries drop column jiss_grade;
--   冪等：何度実行しても同じ状態になります。
-- ============================================================

-- ---------- ① 列 ----------
alter table public.players add column if not exists jiss_grade text;
alter table public.injuries add column if not exists jiss_grade text;
do $ck$
begin
  if not exists (select 1 from pg_constraint where conname = 'players_jiss_grade_check') then
    alter table public.players add constraint players_jiss_grade_check check (jiss_grade is null or jiss_grade in ('I', 'II', 'III'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'injuries_jiss_grade_check') then
    alter table public.injuries add constraint injuries_jiss_grade_check check (jiss_grade is null or jiss_grade in ('I', 'II', 'III'));
  end if;
end
$ck$;

-- players に写っている値から、いまの怪我の行を作る／更新する（v47 に jiss_grade を足したもの）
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
           jiss_grade = new.jiss_grade,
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
         or i.jiss_grade is distinct from new.jiss_grade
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
                               bamic_grade, jiss_grade, hamstring_muscle, hamstring_location, imaging_findings,
                               status, completed_at, returned_at, created_at)
  values (new.id, new.org_id, new.protocol_id, new.injury_date, new.reinjury_date, coalesce(new.current_phase, 1),
          new.bamic_grade, new.jiss_grade, new.hamstring_muscle, new.hamstring_location, new.imaging_findings,
          v_status, new.completed_at, coalesce(new.completed_at, new.moved_to_returned_at), coalesce(new.created_at, now()))
  returning id into v_id;
  update public.players set current_injury_id = v_id where id = new.id;
  -- まだ怪我の番号のない記録をこの怪我にひもづける
  update public.phase_history set injury_id = v_id where player_id = new.id and injury_id is null;
  return new;
end
$fn$;
revoke all on function resprint_private.sync_current_injury() from public;

drop trigger if exists resprint_injury_sync on public.players;
create trigger resprint_injury_sync after update of protocol_id, current_phase, injury_date, reinjury_date, completed_at,
  moved_to_returned_at, bamic_grade, jiss_grade, hamstring_muscle, hamstring_location, imaging_findings, current_injury_id on public.players
  for each row execute function resprint_private.sync_current_injury();

-- ---------- ② 短内転筋肉離れのプロトコル（ハムストリング肉離れのコピー） ----------
do $clone$
declare
  pr record;
  ex record;
  st record;
  pm record;
  new_pid text;
  new_eid bigint;
  cols_pr text;
  cols_ex text;
  cols_st text;
  cols_pm text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols_pr
    from information_schema.columns where table_schema = 'public' and table_name = 'protocols' and is_identity = 'NO';
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols_ex
    from information_schema.columns where table_schema = 'public' and table_name = 'exercises' and is_identity = 'NO';
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols_st
    from information_schema.columns where table_schema = 'public' and table_name = 'exercise_steps' and is_identity = 'NO';
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols_pm
    from information_schema.columns where table_schema = 'public' and table_name = 'phase_menus' and is_identity = 'NO';

  for pr in select p.id, p.org_id, to_jsonb(p) as j from public.protocols p
             where p.classification_scheme = 'hamstring' and p.id like '%hamstring%' order by p.id loop
    new_pid := replace(pr.id, 'hamstring', 'adductor-brevis');
    -- この組織にすでに短内転筋のプロトコルがあれば何もしない
    if exists (select 1 from public.protocols where id = new_pid)
       or exists (select 1 from public.protocols where org_id is not distinct from pr.org_id and name = '短内転筋肉離れ') then
      continue;
    end if;
    execute format('insert into public.protocols (%s) select %s from jsonb_populate_record(null::public.protocols, $1)', cols_pr, cols_pr)
      using pr.j || jsonb_build_object('id', new_pid, 'name', '短内転筋肉離れ', 'classification_scheme', 'jiss', 'created_at', now());

    for ex in select e.id, to_jsonb(e) as j from public.exercises e where e.protocol_id = pr.id order by e.id loop
      execute format('insert into public.exercises (%s) select %s from jsonb_populate_record(null::public.exercises, $1) returning id', cols_ex, cols_ex)
        using ex.j || jsonb_build_object('protocol_id', new_pid)
        into new_eid;
      if cols_st is not null then
        for st in select to_jsonb(s) as j from public.exercise_steps s where s.exercise_id = ex.id loop
          execute format('insert into public.exercise_steps (%s) select %s from jsonb_populate_record(null::public.exercise_steps, $1)', cols_st, cols_st)
            using st.j || jsonb_build_object('exercise_id', new_eid);
        end loop;
      end if;
    end loop;

    if cols_pm is not null then
      for pm in select to_jsonb(m) as j from public.phase_menus m where m.protocol_id = pr.id loop
        execute format('insert into public.phase_menus (%s) select %s from jsonb_populate_record(null::public.phase_menus, $1)', cols_pm, cols_pm)
          using pm.j || jsonb_build_object('protocol_id', new_pid);
      end loop;
    end if;
  end loop;
end
$clone$;

-- ---------- ③ 同じ受傷の比較に JISS 分類を足す ----------
create or replace view public.player_return_days with (security_invoker = true) as
with fin as (
  select h.player_id, max(h.entered_at) as reached_at
    from public.phase_history h
    join public.players pl on pl.id = h.player_id
    join public.protocols p on p.id = pl.protocol_id
   where h.protocol_id = pl.protocol_id
     and h.entered_at is not null
     and h.phase_number = jsonb_array_length(p.phases::jsonb)
   group by h.player_id
)
select pl.id as player_id,
       pl.org_id,
       pl.protocol_id,
       pl.bamic_grade,
       pl.hamstring_muscle,
       pl.hamstring_location,
       pl.is_demo,
       f.reached_at,
       ((f.reached_at at time zone 'Asia/Tokyo')::date
         - case when pl.reinjury_date is not null
                     and pl.reinjury_date <= (f.reached_at at time zone 'Asia/Tokyo')::date
                then pl.reinjury_date else pl.injury_date end)::int as days,
       pl.jiss_grade
  from public.players pl
  join fin f on f.player_id = pl.id
 where pl.injury_date is not null;

create or replace function public.same_injury_return_days(p_player_id text)
returns table (sample_size int, avg_days numeric, min_days int, max_days int)
language sql stable security invoker set search_path = ''
as $fn$
  select count(*)::int, round(avg(r.days), 1), min(r.days)::int, max(r.days)::int
    from public.player_return_days r
    join public.players me on me.id = p_player_id
   where r.player_id <> me.id
     and not r.is_demo
     and r.days >= 0
     and r.protocol_id = me.protocol_id
     and r.bamic_grade is not distinct from me.bamic_grade
     and r.jiss_grade is not distinct from me.jiss_grade
     and r.hamstring_muscle is not distinct from me.hamstring_muscle
     and r.hamstring_location is not distinct from me.hamstring_location
  having count(*) > 0;
$fn$;

create or replace function public.same_injury_remaining_days(p_player_id text)
returns table (phase_number int, sample_size int, avg_days numeric, min_days int, max_days int)
language sql stable security invoker set search_path = ''
as $fn$
  with me as (
    select pl.id, pl.protocol_id, pl.current_phase, pl.bamic_grade, pl.jiss_grade, pl.hamstring_muscle, pl.hamstring_location
      from public.players pl
     where pl.id = p_player_id
  ),
  peers as (
    select r.player_id, r.reached_at
      from public.player_return_days r, me
     where r.player_id <> me.id
       and not r.is_demo
       and r.protocol_id = me.protocol_id
       and r.bamic_grade is not distinct from me.bamic_grade
       and r.jiss_grade is not distinct from me.jiss_grade
       and r.hamstring_muscle is not distinct from me.hamstring_muscle
       and r.hamstring_location is not distinct from me.hamstring_location
  ),
  spans as (
    select p.player_id,
           ((p.reached_at at time zone 'Asia/Tokyo')::date
             - (max(h.entered_at) at time zone 'Asia/Tokyo')::date)::int as days
      from peers p
      join me on true
      join public.phase_history h
        on h.player_id = p.player_id
       and h.protocol_id = me.protocol_id
       and h.phase_number = me.current_phase
       and h.entered_at is not null
       and h.entered_at <= p.reached_at
     group by p.player_id, p.reached_at
  )
  select (select current_phase from me)::int, count(*)::int, round(avg(s.days), 1), min(s.days)::int, max(s.days)::int
    from spans s
   where s.days >= 0
  having count(*) > 0;
$fn$;

create or replace function public.same_injury_phase_compare(p_player_id text)
returns table (phase_number int, item_index int, sample_size int,
               avg_days numeric, min_days int, max_days int,
               injury_sample_size int, avg_from_injury numeric, min_from_injury int, max_from_injury int)
language sql stable security invoker set search_path = ''
as $fn$
  with me as (
    select pl.id, pl.protocol_id, pl.bamic_grade, pl.jiss_grade, pl.hamstring_muscle, pl.hamstring_location
      from public.players pl
     where pl.id = p_player_id
  ),
  peers as (
    select o.id, o.injury_date, o.reinjury_date
      from public.players o, me
     where o.id <> me.id
       and not o.is_demo
       and o.protocol_id = me.protocol_id
       and o.bamic_grade is not distinct from me.bamic_grade
       and o.jiss_grade is not distinct from me.jiss_grade
       and o.hamstring_muscle is not distinct from me.hamstring_muscle
       and o.hamstring_location is not distinct from me.hamstring_location
  ),
  -- それぞれの選手の、PHASE ごとのいちばん新しい滞在。受傷日は、その滞在より前の再受傷があればその日
  stays as (
    select distinct on (h.player_id, h.phase_number)
           h.player_id, h.phase_number, h.entered_at, h.left_at,
           case when peers.reinjury_date is not null and peers.reinjury_date <= h.entered_at::date
                then peers.reinjury_date else peers.injury_date end as base_date
      from public.phase_history h
      join peers on peers.id = h.player_id
      join me on me.protocol_id = h.protocol_id
     where h.entered_at is not null
     order by h.player_id, h.phase_number, h.entered_at desc
  ),
  phase_days as (
    select s.phase_number, null::int as item_index,
           round(extract(epoch from s.left_at - s.entered_at) / 86400)::int as days,
           (s.left_at::date - s.base_date)::int as from_injury
      from stays s
     where s.left_at is not null
  ),
  -- 基準ごとに、その滞在の中で最初に「満たした」と記録された日
  item_days as (
    select s.phase_number, g.item_index,
           greatest(0, round(extract(epoch from min(g.created_at) - s.entered_at) / 86400))::int as days,
           (min(g.created_at)::date - s.base_date)::int as from_injury
      from stays s
      join public.gate_item_checks g
        on g.player_id = s.player_id and g.phase_number = s.phase_number and g.result
       and g.created_at >= s.entered_at
       and (s.left_at is null or g.created_at <= s.left_at)
     group by s.player_id, s.phase_number, s.entered_at, s.base_date, g.item_index
  ),
  all_days as (
    select * from phase_days
    union all
    select * from item_days
  )
  select a.phase_number, a.item_index,
         count(*)::int as sample_size,
         round(avg(a.days), 1) as avg_days,
         min(a.days)::int as min_days,
         max(a.days)::int as max_days,
         count(a.from_injury) filter (where a.from_injury >= 0)::int as injury_sample_size,
         round(avg(a.from_injury) filter (where a.from_injury >= 0), 1) as avg_from_injury,
         (min(a.from_injury) filter (where a.from_injury >= 0))::int as min_from_injury,
         (max(a.from_injury) filter (where a.from_injury >= 0))::int as max_from_injury
    from all_days a
   group by a.phase_number, a.item_index
   order by a.phase_number, a.item_index nulls first;
$fn$;

do $v49grant$
begin
  revoke all on public.player_return_days from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.player_return_days from anon;
  end if;
  grant select on public.player_return_days to authenticated;
end
$v49grant$;

notify pgrst, 'reload schema';

-- 確認用（名前は出さない）
select p.org_id, p.id, p.name, p.classification_scheme,
       jsonb_array_length(p.phases::jsonb) as phases,
       (select count(*) from public.exercises e where e.protocol_id = p.id) as exercises,
       (select count(*) from public.phase_menus m where m.protocol_id = p.id) as menus
  from public.protocols p
 order by p.org_id, p.id;
