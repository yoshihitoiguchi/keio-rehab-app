-- v63：練習日誌に「痛みの種類」と「動画のリンク」を付けられるようにする
--   （作者の依頼 2026-12-27「写真・動画、痛みの種類・動画リンクなどの連絡機能を練習日誌に統合する」）
--   reports に列を2つ足すだけ。どちらも空でよい。今までの日誌・チャット（messages）・公開中のアプリには影響しない。
--   権限とポリシーは reports の今のもの（組織ごと）がそのまま効く。
--   戻し方：alter table public.reports drop column if exists pain_type, drop column if exists video_url; notify pgrst, 'reload schema';

alter table public.reports add column if not exists pain_type text;
alter table public.reports add column if not exists video_url text;

do $ck$
begin
  alter table public.reports drop constraint if exists reports_pain_type_check;
  alter table public.reports add constraint reports_pain_type_check
    check (pain_type is null or pain_type in ('sharp', 'dull', 'tightness', 'numbness', 'other'));
  alter table public.reports drop constraint if exists reports_video_url_check;
  alter table public.reports add constraint reports_video_url_check
    check (video_url is null or (video_url ~* '^https?://' and length(video_url) <= 2000));
end
$ck$;

notify pgrst, 'reload schema';

select column_name, data_type from information_schema.columns
 where table_schema = 'public' and table_name = 'reports' and column_name in ('pain_type', 'video_url')
 order by column_name;
