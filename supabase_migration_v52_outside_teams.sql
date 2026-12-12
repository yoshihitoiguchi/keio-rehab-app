-- ============================================================
-- RE:SPRINT - v52 外部チームを迎えるための準備
--
--   作者の依頼（2026-12-12）：慶應以外の組織（外部のサッカーチーム）を、中身は慶應と全く同じで作る。ほかに入れたほうがよい機能も入れる。
--
--   (1) 写真・動画（attachments バケット）を非公開にする。
--       これまでは URL を知っていれば誰でも開けた。これからは、同じ組織にログイン中の人だけが、
--       期限つきの URL（アプリが自動でもらう）で開ける。読む権限は v16 の storage ポリシー（resprint_can_access_player）のまま。
--       保存してある URL（media_attachments.public_url など）は書き換えない（アプリが URL からファイルの場所を読み取る）。
--   (2) 新しい組織は、慶應（keiotf）のプロトコル・種目・ステップからコピーする（keiotf がなければ default）。
--       resprint_clone_template は、元の組織の接頭辞（keiotf-）を外した ID でコピーする（default からのときは今までと同じ ID）。
--   (3) admin_import_protocols(組織ID)：慶應にあって、その組織にまだないプロトコルを追加する（管理者だけ）。
--       すでにあるプロトコルは書き換えない（その組織で直した内容を消さないため）。
--
--   追加と置き換えだけ。記録には触らない。
--   戻し方：update storage.buckets set public = true where id = 'attachments';
--           admin_create_org のコピー元を 'default' に戻し、resprint_clone_template を v20 のものに戻し、
--           drop function public.admin_import_protocols(text); drop function public.resprint_template_org();
--   冪等：何度実行しても同じ状態になります。
-- ============================================================

-- (1) 写真・動画を非公開に
update storage.buckets set public = false where id = 'attachments';

-- (2) コピー元の組織：keiotf があればそれ、なければ default
create or replace function public.resprint_template_org()
returns text
language sql stable security definer set search_path = ''
as $fn$
  select case when exists (select 1 from public.organizations where id = 'keiotf') then 'keiotf' else 'default' end
$fn$;
revoke all on function public.resprint_template_org() from public, anon, authenticated;

create or replace function public.resprint_clone_template(p_src text, p_dst text)
returns json
language plpgsql volatile security definer set search_path = ''
as $fn$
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
  n_pr int := 0;
  n_ex int := 0;
  n_st int := 0;
  n_pm int := 0;
begin
  if p_src is null or p_dst is null or p_src = p_dst then
    return json_build_object('protocols', 0, 'exercises', 0, 'steps', 0, 'menus', 0);
  end if;

  -- 自動採番（identity）の列は除く
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols_pr
    from information_schema.columns
   where table_schema = 'public' and table_name = 'protocols' and is_identity = 'NO';
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols_ex
    from information_schema.columns
   where table_schema = 'public' and table_name = 'exercises' and is_identity = 'NO';
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols_st
    from information_schema.columns
   where table_schema = 'public' and table_name = 'exercise_steps' and is_identity = 'NO';
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols_pm
    from information_schema.columns
   where table_schema = 'public' and table_name = 'phase_menus' and is_identity = 'NO';

  for pr in select p.id, to_jsonb(p) as j from public.protocols p where p.org_id = p_src order by p.id loop
    -- v52：元の組織の接頭辞（keiotf- など）は外す。default から作っても keiotf から作っても、同じ ID（新しい組織-proto-…）になる
    new_pid := left(p_dst || '-' || regexp_replace(pr.id, '^' || p_src || '-', ''), 200);
    if exists (select 1 from public.protocols where id = new_pid) then
      continue;  -- すでにコピー済み
    end if;
    execute format('insert into public.protocols (%s) select %s from jsonb_populate_record(null::public.protocols, $1)',
                   cols_pr, cols_pr)
      using pr.j || jsonb_build_object('id', new_pid, 'org_id', p_dst, 'created_at', now());
    n_pr := n_pr + 1;

    for ex in select e.id, to_jsonb(e) as j from public.exercises e where e.protocol_id = pr.id order by e.id loop
      execute format('insert into public.exercises (%s) select %s from jsonb_populate_record(null::public.exercises, $1) returning id',
                     cols_ex, cols_ex)
        using ex.j || jsonb_build_object('protocol_id', new_pid, 'org_id', p_dst)
        into new_eid;
      n_ex := n_ex + 1;

      if cols_st is not null then
        for st in select to_jsonb(s) as j from public.exercise_steps s where s.exercise_id = ex.id loop
          execute format('insert into public.exercise_steps (%s) select %s from jsonb_populate_record(null::public.exercise_steps, $1)',
                         cols_st, cols_st)
            using st.j || jsonb_build_object('exercise_id', new_eid);
          n_st := n_st + 1;
        end loop;
      end if;
    end loop;

    if cols_pm is not null then
      for pm in select to_jsonb(m) as j from public.phase_menus m where m.protocol_id = pr.id loop
        execute format('insert into public.phase_menus (%s) select %s from jsonb_populate_record(null::public.phase_menus, $1)',
                       cols_pm, cols_pm)
          using pm.j || jsonb_build_object('protocol_id', new_pid, 'org_id', p_dst);
        n_pm := n_pm + 1;
      end loop;
    end if;
  end loop;

  return json_build_object('protocols', n_pr, 'exercises', n_ex, 'steps', n_st, 'menus', n_pm);
end
$fn$;

revoke all on function public.resprint_clone_template(text, text) from public, anon, authenticated;

create or replace function public.admin_create_org(p_id text, p_name text, p_password text, p_coach_password text default null)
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
  if not public.resprint_is_admin() then
    raise exception '管理者の権限がありません' using errcode = '42501';
  end if;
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
revoke all on function public.admin_create_org(text, text, text, text) from public, anon;
grant execute on function public.admin_create_org(text, text, text, text) to authenticated;

-- (3) 慶應にあって、その組織にまだないプロトコルを追加する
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
  if p_id = v_src or p_id = 'default' then
    raise exception 'この組織には取り込めません' using errcode = '22023';
  end if;
  return public.resprint_clone_template(v_src, p_id);
end
$fn$;
revoke all on function public.admin_import_protocols(text) from public, anon;
grant execute on function public.admin_import_protocols(text) to authenticated;

notify pgrst, 'reload schema';

-- 確認用
select 'attachments は公開' as item, (select public::text from storage.buckets where id = 'attachments') as value
union all
select 'コピー元の組織', public.resprint_template_org()
union all
select 'admin_import_protocols()', (to_regprocedure('public.admin_import_protocols(text)') is not null)::text;
