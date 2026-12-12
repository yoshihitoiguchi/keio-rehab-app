-- ============================================================
-- RE:SPRINT - v50 JISS 分類に「度」を足す（II型・III型は 1〜3度）
--
--   作者の指摘（2026-12-12）：JISS 分類の II型は1つではない。
--   JISS 分類は、部位（I型＝筋線維部、II型＝筋腱移行部（腱膜）、III型＝筋腱付着部）と、
--   腱膜・腱の損傷の度（1度＝輪郭が保たれる軽い損傷、2度＝部分断裂、3度＝完全断裂）の組み合わせ。I型には度を付けない。
--   保存する値：'I' / 'II-1' / 'II-2' / 'II-3' / 'III-1' / 'III-2' / 'III-3'。
--   v49 の 'II' / 'III'（度なし）は、公開中の v15.43 の画面が書けるので、当面は残して受け付ける（2026-12-12 時点で使用 0 件）。
--   同じ受傷の比較は値の完全一致なので、度が違う選手とは比べない（関数の変更なし）。
--
--   制約の付け替えだけ。戻し方：v49 の制約（'I','II','III'）に付け替える（度つきの値が入っていたら先に直す）。
--   冪等：何度実行しても同じ状態になります。
-- ============================================================

alter table public.players drop constraint if exists players_jiss_grade_check;
alter table public.players add constraint players_jiss_grade_check
  check (jiss_grade is null or jiss_grade in ('I', 'II-1', 'II-2', 'II-3', 'III-1', 'III-2', 'III-3', 'II', 'III'));
alter table public.injuries drop constraint if exists injuries_jiss_grade_check;
alter table public.injuries add constraint injuries_jiss_grade_check
  check (jiss_grade is null or jiss_grade in ('I', 'II-1', 'II-2', 'II-3', 'III-1', 'III-2', 'III-3', 'II', 'III'));

notify pgrst, 'reload schema';

-- 確認用
select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid) as def
  from pg_constraint where conname in ('players_jiss_grade_check', 'injuries_jiss_grade_check');
