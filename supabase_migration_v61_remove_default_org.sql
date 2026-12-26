-- ============================================================
-- RE:SPRINT - v61 「デフォルト組織」（default）を削除する（作者の依頼 2026-12-26）
--
--   (1) 新しい組織のひな形は keiotf（慶應）だけにする（v52 から実際のコピー元は keiotf。default は予備だった）
--   (2) ひな形の keiotf を、管理者画面から削除できないようにする（今まで守っていたのは default だけ）
--   (3) org_id の既定値 'default' を外す（アプリはどの表にも org_id を付けて保存している）
--   (4) default 組織と、その中のデモの選手・プロトコルなどを消す
--
--   安全装置：keiotf がないとき、default にデモ以外の選手がいるとき、ほかの組織の選手が default の
--   プロトコル・種目を使っているときは、何も変えずに止まる。
--   戻し方：データは控え「v61 の前」から戻す（organizations → protocols → exercises → exercise_steps → players → 記録の順）。
--           関数は resprint_template_org・admin_import_protocols が v52、admin_delete_org が v24 のファイルを流し直す。
--   冪等：何度実行しても同じ状態になる。
-- ============================================================

begin;

do $v61$
begin
  if not exists (select 1 from public.organizations where id = 'keiotf') then
    raise exception 'v61: ひな形の keiotf がないため、止めました';
  end if;
  if exists (select 1 from public.players where org_id = 'default' and not coalesce(is_demo, false)) then
    raise exception 'v61: default にデモ以外の選手がいるため、止めました';
  end if;
  if exists (select 1 from public.players p join public.protocols q on q.id = p.protocol_id
              where q.org_id = 'default' and p.org_id is distinct from 'default')
     or exists (select 1 from public.player_exercise_progress x
                  join public.exercises e on e.id = x.exercise_id join public.players p on p.id = x.player_id
                 where e.org_id = 'default' and p.org_id is distinct from 'default')
     or exists (select 1 from public.exercise_logs x
                  join public.exercises e on e.id = x.exercise_id join public.players p on p.id = x.player_id
                 where e.org_id = 'default' and p.org_id is distinct from 'default') then
    raise exception 'v61: ほかの組織の選手が default のプロトコル・種目を使っているため、止めました';
  end if;
end
$v61$;

-- (1) ひな形
create or replace function public.resprint_template_org()
returns text
language sql stable security definer set search_path = ''
as $fn$ select 'keiotf'::text $fn$;
revoke all on function public.resprint_template_org() from public, anon, authenticated;

create or replace function public.admin_import_protocols(p_id text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_src text := public.resprint_template_org();
begin
  if not public.resprint_is_admin() then
    raise exception '管理者の権限がありません' using errcode = '42501';
  end if;
  if not exists (select 1 from public.organizations where id = p_id) then
    raise exception '組織が見つかりません' using errcode = '22023';
  end if;
  if p_id = v_src then
    raise exception 'この組織には取り込めません' using errcode = '22023';
  end if;
  return public.resprint_clone_template(v_src, p_id);
end
$fn$;
revoke all on function public.admin_import_protocols(text) from public, anon;
grant execute on function public.admin_import_protocols(text) to authenticated;

-- (2) 組織の削除：ひな形は消せない
create or replace function public.admin_delete_org(p_id text)
returns void
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  t record;
begin
  if not public.resprint_is_admin() then
    raise exception '管理者の権限がありません' using errcode = '42501';
  end if;
  if p_id = public.resprint_template_org() then
    raise exception '「%」は新しい組織のテンプレートの元になっているため、削除できません', p_id using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations where id = p_id) then
    raise exception '組織が見つかりません' using errcode = 'P0002';
  end if;
  delete from public.org_memberships where org_id = p_id;
  delete from public.players where org_id::text = p_id;
  for t in
    select c.conrelid::regclass as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'public.organizations'::regclass
       and c.connamespace = 'public'::regnamespace and array_length(c.conkey, 1) = 1
  loop
    execute format('delete from %s where %I::text = $1', t.tbl, t.col) using p_id;
  end loop;
  delete from public.organizations where id = p_id;
end
$fn$;
revoke all on function public.admin_delete_org(text) from public, anon;
grant execute on function public.admin_delete_org(text) to authenticated;

-- (3) org_id の既定値
alter table public.players alter column org_id drop default;
alter table public.protocols alter column org_id drop default;
alter table public.slots alter column org_id drop default;
alter table public.staff_availability alter column org_id drop default;
alter table public.app_settings alter column org_id drop default;

-- (4) default 組織を消す（消す順番は admin_delete_org と同じ）
do $v61$
declare
  t record;
begin
  delete from public.org_memberships where org_id = 'default';
  delete from public.players where org_id = 'default';
  for t in
    select c.conrelid::regclass as tbl, a.attname as col
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'public.organizations'::regclass
       and c.connamespace = 'public'::regnamespace and array_length(c.conkey, 1) = 1
  loop
    execute format('delete from %s where %I::text = $1', t.tbl, t.col) using 'default';
  end loop;
  delete from public.organizations where id = 'default';
end
$v61$;

commit;

-- 確認：すべて 0 / keiotf になる
select 'default 組織' as item, count(*)::text as value from public.organizations where id = 'default'
union all select 'default の選手', count(*)::text from public.players where org_id = 'default'
union all select 'default のプロトコル', count(*)::text from public.protocols where org_id = 'default'
union all select 'ひな形', public.resprint_template_org();
