-- =====================================================================
-- v48：記録のお知らせの時刻を組織ごとに（2026-12-07 作者の依頼：ONE TAP スポーツと比べた見直し）
--
--   ① org_condition_settings.reminder_hour（日本時間の「時」。0〜23。初期値 20 ＝これまでと同じ 20 時）
--   ② 「今日の記録がまだです」のお知らせを、毎時ちょうどに動かし、その組織の時刻になった組織にだけ送る。
--      同じ選手に同じ日に二度は送らない（これまでどおり reminder_log で確かめる）。
--   ③ お知らせの相手を、復帰した選手・怪我をしていない選手にも広げる（毎日のコンディションは全員が記録するため）。
--      デモの選手には送らない。文面はこれまでどおり「今日の日報がまだです」（名前・数値は入れない）。
--
-- 追加と関数の置き換えだけ。表・列は消さない。公開中の画面（v15.41）はそのまま動く。
--
-- 戻し方（SQL Editor で）：
--   select cron.unschedule(jobid) from cron.job where jobname = 'resprint-report-reminders';
--   select cron.schedule('resprint-report-reminders', '0 11 * * *', 'select resprint_private.run_report_reminders()');
--   そのあと supabase_migration_v30_operations.sql の run_report_reminders() の定義だけを流し直す。
--   列 reminder_hour は残してかまわない（使われないだけ）。
-- =====================================================================

alter table public.org_condition_settings add column if not exists reminder_hour integer not null default 20;

do $v48chk$
begin
  if not exists (select 1 from pg_constraint where conname = 'org_condition_settings_reminder_hour_check') then
    alter table public.org_condition_settings
      add constraint org_condition_settings_reminder_hour_check check (reminder_hour between 0 and 23);
  end if;
end
$v48chk$;

-- p_now の時刻（日本時間）に当たる組織の選手へ送る。テストで時刻を指定できるように分けている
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
     where coalesce(s.reminder_hour, 20) = v_hour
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

create or replace function resprint_private.run_report_reminders()
returns integer
language sql volatile security definer set search_path = ''
as $fn$
  select resprint_private.run_report_reminders_at(now());
$fn$;

revoke all on function resprint_private.run_report_reminders_at(timestamptz) from public;
revoke all on function resprint_private.run_report_reminders() from public;

-- 定期実行を「毎日 20 時」から「毎時ちょうど」に
do $v48cron$
begin
  if to_regnamespace('cron') is null then
    return;
  end if;
  perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'resprint-report-reminders';
  perform cron.schedule('resprint-report-reminders', '0 * * * *', 'select resprint_private.run_report_reminders()');
end
$v48cron$;

notify pgrst, 'reload schema';

-- 確認用
select 'reminder_hour' as item,
       (select count(*) from information_schema.columns
         where table_schema = 'public' and table_name = 'org_condition_settings' and column_name = 'reminder_hour')::text as value
union all select 'run_report_reminders_at()', (to_regprocedure('resprint_private.run_report_reminders_at(timestamptz)') is not null)::text;
