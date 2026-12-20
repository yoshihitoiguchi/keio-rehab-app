-- v55：育成チームの子は、保護者の同意がなくても練習ノート（日報）を送れるようにする（作者の指示 2026-12-20）
--   v54 のトリガー resprint_youth_consent_gate（同意がないと日報を保存させない）を外すだけ。
--   関数 resprint_youth_consent_gate()・youth_consents・保護者の登録時の同意の記録は残す。
--   戻し方：v54 の 「create trigger resprint_youth_consent_gate ...」 を流し直す。

drop trigger if exists resprint_youth_consent_gate on public.reports;

notify pgrst, 'reload schema';

select '日報の同意のトリガー' as item, (select count(*)::text from pg_trigger where tgname = 'resprint_youth_consent_gate') as value;
