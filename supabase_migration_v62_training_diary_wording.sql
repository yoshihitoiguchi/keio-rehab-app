-- v62：通知の文面の「日報」を「練習日誌」に（作者の指示 2026-12-27「日報ではなく、練習日誌という記載にして」）
--   関数3つの置き換えだけ。送る相手・時刻・条件は変えない（中身は v58・v35・v39 と同じで、文面だけが違う）。
--   表・データ・トリガーは変えない。
--   戻し方：v58 の run_report_reminders_at()、v35 の push_on_report_comment()、v39 の push_on_report_reaction() を流し直す。

create or replace function resprint_private.run_report_reminders_at(p_now timestamptz)
returns integer
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_local timestamp := p_now at time zone 'Asia/Tokyo';
  v_today text := to_char(v_local, 'YYYY-MM-DD');
  v_hour integer := extract(hour from v_local)::int;
  r record;
  v_n integer := 0;
  v_new integer;
begin
  delete from resprint_private.reminder_log where sent_at < p_now - interval '14 days';
  for r in
    select p.id, p.org_id::text as org_id
      from public.players p
      left join public.org_condition_settings s on s.org_id = p.org_id::text
      left join public.organizations o on o.id::text = p.org_id::text
     where coalesce(s.reminder_hour, 20) = v_hour
       and coalesce(o.team_type, 'general') <> 'youth'
       and coalesce(p.is_demo, false) = false
       and not exists (select 1 from public.reports rp where rp.player_id = p.id and rp.date = v_today)
       and exists (select 1 from resprint_private.push_subscriptions ps where ps.role = 'player' and ps.player_id = p.id)
  loop
    insert into resprint_private.reminder_log (kind, ref) values ('report', r.id || ':' || v_today)
    on conflict do nothing;
    get diagnostics v_new = row_count;
    if v_new > 0 then
      perform resprint_private.push_send(r.org_id, 'player', r.id, '今日の練習日誌を記録しましょう', 'report');
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end
$fn$;
revoke all on function resprint_private.run_report_reminders_at(timestamptz) from public;

create or replace function resprint_private.push_on_report_comment()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_org text;
begin
  select pl.org_id::text into v_org from public.players pl where pl.id = new.player_id;
  if v_org is null then
    return new;
  end if;
  if new.sender = 'player' then
    perform resprint_private.push_send(v_org, 'coach', new.player_id, '選手から練習日誌への返信があります', 'report-comment');
  else
    perform resprint_private.push_send(v_org, 'player', new.player_id, '練習日誌にコメントがあります', 'report-comment');
  end if;
  return new;
exception when others then
  return new;
end
$fn$;
revoke all on function resprint_private.push_on_report_comment() from public;

create or replace function resprint_private.push_on_report_reaction()
returns trigger
language plpgsql volatile security definer set search_path = ''
as $fn$
declare
  v_org text;
begin
  select pl.org_id::text into v_org from public.players pl where pl.id = new.player_id;
  if v_org is null then
    return new;
  end if;
  perform resprint_private.push_send(v_org, 'player', new.player_id, '練習日誌にリアクションがあります', 'report-reaction');
  return new;
exception when others then
  return new;
end
$fn$;
revoke all on function resprint_private.push_on_report_reaction() from public;

select p.proname as item,
       (pg_get_functiondef(p.oid) like '%練習日誌%' and pg_get_functiondef(p.oid) not like '%日報%')::text as value
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'resprint_private'
   and p.proname in ('run_report_reminders_at', 'push_on_report_comment', 'push_on_report_reaction');
