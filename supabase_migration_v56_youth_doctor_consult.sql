-- v56：育成チームの個別相談の相手を「医師」と「フィジカルトレーナー」に（作者の指示 2026-12-20：栄養士ではなく医師に個別相談できる形に）
--   保護者が呼ぶ guardian_consult_request() が 'doctor' を受け付けるよう置き換えるだけ。
--   'nutritionist' も、1つ前の版の画面のために当面は受け付ける（画面からは出さない）。
--   consultation_requests の kind の制約は v54 から doctor を含むので変えない。
--   戻し方：v54 の guardian_consult_request() の定義を流し直す。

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
  if p_kind not in ('doctor', 'physical_trainer', 'nutritionist') then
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

do $v56grant$
begin
  revoke all on function public.guardian_consult_request(text, text, text, text) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.guardian_consult_request(text, text, text, text) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.guardian_consult_request(text, text, text, text) to authenticated;
  end if;
end
$v56grant$;

notify pgrst, 'reload schema';

select '保護者の相談で医師を受け付ける' as item,
  (select (pg_get_functiondef('public.guardian_consult_request(text, text, text, text)'::regprocedure) like '%''doctor''%')::text) as value;
