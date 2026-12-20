-- v58：育成チームの子には「今日の日報がまだです」を送らない（作者の指示 2026-12-20「休みの日は書かなくてもいい仕様に」）
--   休みの日は練習ノートを書かなくてよいので、記録がない日にお知らせを送らない。
--   run_report_reminders_at() に「organizations.team_type が youth の組織は除く」を足すだけ（一般チームは今までどおり）。
--   戻し方：v48 の run_report_reminders_at() を流し直す。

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
      perform resprint_private.push_send(r.org_id, 'player', r.id, '今日の日報がまだです', 'report');
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end
$fn$;

revoke all on function resprint_private.run_report_reminders_at(timestamptz) from public;

select '育成チームを日報のお知らせから除く' as item,
  (select (pg_get_functiondef('resprint_private.run_report_reminders_at(timestamptz)'::regprocedure) like '%youth%')::text) as value;
