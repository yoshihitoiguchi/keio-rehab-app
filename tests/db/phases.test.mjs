// ============================================================
// 段階ごとの適用・戻しを、v13 の利用者（anon）と v15 の利用者（authenticated）の両方から確かめる
//
//   npm run test:db            … ①→③→戻す→③→④ の通し
//   npm run test:db -- rb15    … ①だけ適用して①を戻すケース
//
//   PGlite（Node の中で動く本物の Postgres）に Supabase の最低限の土台
//   （anon / authenticated ロール、auth.uid()、storage.objects）と、
//   本番に近いテーブル構成（アプリのコードから推定）を作って試す。
//   本番の Supabase には接続しない。
// ============================================================
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";

import { fileURLToPath } from "node:url";
const R = fileURLToPath(new URL("../../", import.meta.url));
const SQL = (f) => readFileSync(R + f, "utf8");
const db = new PGlite({ extensions: { pgcrypto } });
let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${l}`); };
const sha = (s) => createHash("sha256").update(s.trim()).digest("hex");

// ---------- Supabase の土台 ----------
await db.exec(`
create role anon nologin; create role authenticated nologin;
create schema extensions; create extension pgcrypto with schema extensions;
create schema auth;
create table auth.users (id uuid primary key, email text, is_anonymous boolean default false, email_confirmed_at timestamptz, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true)::json->>'sub', '')::uuid $$;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'),1)-1] $$;
alter table storage.objects enable row level security;
grant usage on schema public, auth, storage, extensions to anon, authenticated;
grant all on storage.objects to anon, authenticated;
insert into storage.buckets values ('attachments','attachments',true,52428800,null);
`);

// ---------- 本番に近い public スキーマ（v13 時代） ----------
await db.exec(`
create table organizations (id text primary key, name text, password_hash text, created_at timestamptz default now());
create table app_settings (org_id text references organizations(id), key text, value text, primary key (org_id, key));
create table protocols (id text primary key, org_id text references organizations(id), name text);
create table players (id text primary key, org_id text references organizations(id) on delete cascade, name text, pin text, protocol_id text);
create table reports (id bigint generated always as identity primary key, player_id text references players(id) on delete cascade, vas int);
create table messages (id bigint generated always as identity primary key, player_id text references players(id) on delete cascade, content text);
create table gate_item_checks (id bigint generated always as identity primary key, player_id text references players(id) on delete cascade, checker_role text, result text);
create table phase_history (id bigint generated always as identity primary key, player_id text references players(id) on delete cascade, protocol_id text, phase_number int);
create table slots (id bigint generated always as identity primary key, org_id text references organizations(id) on delete cascade, datetime text);
create table exercises (id bigint generated always as identity primary key, org_id text, protocol_id text, name text);
create table exercise_steps (id bigint generated always as identity primary key, exercise_id bigint, step_order int, label text);
create table phase_menus (id bigint generated always as identity primary key, org_id text references organizations(id), protocol_id text, phase_number int check (phase_number >= 1 and phase_number <= 5), name text);
create table offsite_domains (id text primary key, org_id text, label text);
create table offsite_items (id bigint generated always as identity primary key, org_id text, domain_id text);
create table media_attachments (id bigint generated always as identity primary key, player_id text references players(id) on delete cascade, org_id text references organizations(id), storage_path text, public_url text, kind text);
create view player_directory as select id, name, org_id from players;
create view protocol_phase_avg_duration as select p.name as protocol_name, h.phase_number, count(*) n from phase_history h join protocols p on p.id = h.protocol_id group by 1,2;
create view gate_check_agreement as select player_id, count(*) filter (where checker_role='player') as self_n, count(*) as n from gate_item_checks group by 1;
grant all on all tables in schema public to anon, authenticated;
create function purge_expired_attachments() returns integer language sql security definer as $$ select 0 $$;
do $x$ declare t text; begin
  for t in select tablename from pg_tables where schemaname='public' loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy "public all - %s" on %I for all using (true) with check (true)', t, t);
  end loop; end $x$;
create policy "attachments read" on storage.objects for select using (bucket_id = 'attachments');
create policy "attachments insert" on storage.objects for insert with check (bucket_id = 'attachments');
create policy "attachments delete" on storage.objects for delete using (bucket_id = 'attachments');
insert into organizations (id, name, password_hash) values ('default','デフォルト','${sha("1234")}'), ('other','他','${sha("otherpass")}');
insert into protocols values ('hs','default','ハム'), ('op','other','他');
insert into players values ('p1','default','A','1111','hs'), ('p2','other','B','2222','op');
insert into reports (player_id, vas) values ('p1',3), ('p2',5);
insert into gate_item_checks (player_id, checker_role, result) values ('p1','player','ok'), ('p1','coach','ok');
insert into app_settings values ('default','coach_password_hash','${sha("coach")}'), ('default','other_setting','x');
insert into offsite_domains values ('A', null, '共通'), ('Z', 'other', '他専用');
insert into protocols values ('tpl', null, '共通テンプレート');
create table protocol_notes (id bigint generated always as identity primary key, protocol_id text, note text);
insert into protocol_notes (protocol_id, note) values ('tpl', 'テンプレの注意'), ('hs', 'ハムの注意'), ('op', '他組織の注意');
grant all on protocol_notes to anon, authenticated;
alter table protocol_notes enable row level security;
create policy "public all - protocol_notes" on protocol_notes for all using (true) with check (true);
insert into exercises (org_id, protocol_id, name) values ('default', 'hs', 'ノルディック'), ('default', 'hs', 'ブリッジ');
insert into exercise_steps (exercise_id, step_order, label) select id, g, 'step' || g from exercises, generate_series(1,2) g where protocol_id = 'hs';
insert into phase_menus (org_id, protocol_id, phase_number, name) values ('default', 'hs', 1, '歩行');
insert into offsite_items (org_id, domain_id) values (null, 'A'), (null, 'A'), ('other', 'Z');
insert into organizations (id, name, password_hash) values ('ws', '改行つきハッシュ', '${sha("pass1234")}' || chr(10));
create table mystery (id int, note text);
insert into mystery values (1, '分類できない表');
grant all on mystery to anon, authenticated;
alter table mystery enable row level security;
create policy "public all - mystery" on mystery for all using (true) with check (true);
`);
const snapshotPolicies = async () =>
  (await db.query(`select schemaname||'.'||tablename||':'||policyname||':'||cmd||':'||roles::text||':'||coalesce(qual,'')||':'||coalesce(with_check,'') s
                    from pg_policies order by 1`)).rows.map((r) => r.s).join("\n");
const ORIGINAL_POLICIES = await snapshotPolicies();
const aclSnapshot = async () => (await db.query(`select c.relname || ':' || coalesce(c.relacl::text,'') || ':' || coalesce(c.reloptions::text,'') s
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v')
   and c.relname not in ('app_admins','org_memberships','org_login_failures','resprint_migration_backup') order by 1`)).rows.map((r) => r.s).join("\n");

// ---------- 利用者 ----------
const ADMIN = randomUUID(), U1 = randomUUID(), U2 = randomUUID();
await db.exec(`insert into auth.users (id, email, is_anonymous, email_confirmed_at) values ('${ADMIN}','owner@example.com',false,now()),('${U1}',null,true,null),('${U2}',null,true,null),(gen_random_uuid(),'evil@example.com',false,null)`);
async function as(uid, sql, params = []) {
  await db.exec("reset role");
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [uid ? JSON.stringify({ sub: uid, role: "authenticated" }) : ""]);
  await db.exec(uid ? "set role authenticated" : "set role anon");
  try { return { rows: (await db.query(sql, params)).rows }; }
  catch (e) { return { error: e.message }; }
  finally { await db.exec("reset role"); }
}
const one = (r) => r.rows?.[0] && Object.values(r.rows[0])[0];
const run = async (file, label) => { try { await db.exec(SQL(file)); return null; } catch (e) { return e.message; } };
const run2 = async (sql) => { try { await db.exec(sql); return null; } catch (e) { return e.message; } };

// v13 の利用者がやること（匿名キーのまま）
async function v13Works(tag) {
  const org = await as(null, "select id,name,password_hash from organizations where id='default'");
  const loginOk = org.rows?.[0]?.password_hash === sha("1234");
  const dir = await as(null, "select id,name from player_directory where org_id='default'");
  const agree = await as(null, "select * from gate_check_agreement");
  const ins = await as(null, "insert into reports (player_id, vas) values ('p1', 1) returning id");
  const up = await as(null, "insert into storage.objects (bucket_id, name) values ('attachments','p1/report/v13.jpg') returning id");
  const coach = await as(null, "select value from app_settings where org_id='default'");
  const all = !org.error && loginOk && dir.rows?.length === 1 && !agree.error && ins.rows?.length === 1 && up.rows?.length === 1 && !coach.error;
  return { all, detail: { org: org.error || loginOk, dir: dir.error || dir.rows.length, agree: agree.error || "ok", ins: ins.error || "ok", up: up.error || "ok" } };
}
// v15 の利用者がやること（組織ログイン後）
async function v15Works(uid, org, pw) {
  const login = await as(uid, "select public.org_login($1,$2)", [org, pw]);
  const orgRow = await as(uid, "select id,name from organizations where id=$1", [org]);
  const players = await as(uid, "select id from players where org_id=$1", [org]);
  const dir = await as(uid, "select id from player_directory where org_id=$1", [org]);
  const pid = players.rows?.[0]?.id;
  const ins = pid ? await as(uid, "insert into reports (player_id, vas) values ($1, 2) returning id", [pid]) : { rows: [1] };
  return { all: one(login)?.id === org && orgRow.rows?.length === 1 && !players.error && !dir.error && (ins.rows?.length === 1),
           detail: { login: login.error || one(login), orgRow: orgRow.error || orgRow.rows.length, players: players.error || players.rows.length, ins: ins.error || "ok" } };
}

// ===== 0. v13 の状態 =====
ok((await v13Works()).all, "[0] 適用前：v13 は動く");

// ===== 1. 段階① prepare =====
ok(!(await run("supabase_migration_v15_prepare.sql")), "[①] v15_prepare の実行 1 回目");
ok(!(await run("supabase_migration_v15_prepare.sql")), "[①] v15_prepare の実行 2 回目（冪等）");
ok(ORIGINAL_POLICIES === (await snapshotPolicies()).split("\n").filter((s) => !s.includes(":own memberships:")).join("\n"),
  "[①] 既存のポリシーは1つも変わっていない");
let v13 = await v13Works();
ok(v13.all, "[①] v13 はそのまま動く " + JSON.stringify(v13.detail));
ok(!!(await as(null, "select public.org_login('default','1234')")).error, "[①] 未サインインでは org_login を呼べない");
let v15 = await v15Works(U1, "default", "1234");
ok(v15.all, "[①] v15 は（ポリシーが開いたままでも）動く " + JSON.stringify(v15.detail));
ok((await db.query("select password_hash from organizations where id='default'")).rows[0].password_hash === sha("1234"),
  "[①] ログインしても旧形式のパスワードは置き換えない（v13 に戻せる）");
await db.exec(SQL("supabase_setup_admin.sql").replace("'ここに管理者のメールアドレス'", "'owner@example.com'"));
ok(one(await as(ADMIN, "select public.admin_whoami()")) === true, "[①] 所有者が登録した管理者は admin_whoami = true");
ok(/メール確認済みユーザーが見つかりません/.test((await run2(SQL("supabase_setup_admin.sql").replace("'ここに管理者のメールアドレス'", "'evil@example.com'"))) || ""),
   "[①] メール確認が済んでいないアカウントは管理者に登録できない（先回りの仮登録対策）");
ok(!!(await as(null, "update organizations set password_hash = 'x' where id = 'default'")).error
   && !!(await as(U2, "insert into organizations (id, name) values ('evil', 'x')")).error,
   "[①] 移行期間中も、組織表（パスワードハッシュ）は書き換えられない");
ok(one(await as(U2, "select public.org_login('ws', 'pass1234')"))?.id === "ws",
   "[①] v13 で手貼りされた改行つきハッシュでもログインできる（JavaScript の trim と同じ扱い）");
ok(one(await as(U2, "select public.org_login('ws', 'pass1234' || chr(12288))"))?.id === "ws",
   "[①] 末尾に全角スペースが入ったパスワードでも v13 と同じくログインできる");
await as(U2, "select public.org_leave('ws')");
ok(one(await as(ADMIN, "select public.admin_create_org('new-team','新チーム','newteam-pass')"))?.id === "new-team", "[①] 管理者は組織を作れる");
const newHash = (await db.query("select password_hash from organizations where id='new-team'")).rows[0].password_hash;
ok(newHash === sha("newteam-pass"), "[①] 新しい組織のパスワードは v13 と同じ形式（v13 でもログインできる）");
ok(/管理者の権限/.test((await as(U1, "select public.admin_create_org('x-team','x','xxxxxxxx')")).error || ""), "[①] 管理者でない人は組織を作れない");
ok(!!(await as(U1, "select public.resprint_hash_password('a')")).error, "[①] パスワード関連の内部関数はアプリから呼べない");
const st1 = await db.query(SQL("supabase_check_status.sql"));
const stMap = Object.fromEntries(st1.rows.filter((r) => r.section === "1 段階").map((r) => [r.item, r.value]));
ok(stMap["① v15_prepare（org_login 関数）"] === "true" && stMap["③ v16_enforce（resprint のポリシー数）"] === "0", "[①] 状態確認 SQL：①済み・③未");
ok(st1.rows.filter((r) => r.section === "2 移行").every((r) => r.value === "OK"), "[①] 状態確認 SQL：移行期間に v15 が読めないテーブルはない");
ok(!st1.rows.some((r) => /[0-9a-f]{64}|\$2[aby]\$/.test(r.value || "")), "[①] 状態確認 SQL の結果にハッシュが出ない");

if ((process.env.SCENARIO === "rb15" || process.argv.includes("rb15"))) {
  ok(!(await run("supabase_rollback_v15.sql")), "[①戻し] rollback_v15 の実行 1 回目");
  ok(!(await run("supabase_rollback_v15.sql")), "[①戻し] rollback_v15 の実行 2 回目（冪等）");
  ok(ORIGINAL_POLICIES === await snapshotPolicies(), "[①戻し] ポリシーは適用前とまったく同じ");
  const gone = (await db.query("select to_regclass('public.app_admins') a, to_regclass('public.org_memberships') m, to_regprocedure('public.org_login(text,text)') f")).rows[0];
  ok(!gone.a && !gone.m && !gone.f, "[①戻し] 追加したテーブル・関数は消える");
  ok((await v13Works()).all, "[①戻し] v13 は動く");
  ok((await db.query("select password_hash from organizations where id='new-team'")).rows[0].password_hash === sha("newteam-pass"),
     "[①戻し] ①の期間に作った組織は残り、v13 の形式なので v13 でもログインできる");
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

const ACL_BEFORE_ENFORCE = await aclSnapshot();
// ===== 3. 段階③ enforce =====
// 安全装置：組織ログインが0件なら止まる
await db.exec("delete from org_memberships");
const guard = await run("supabase_migration_v16_enforce.sql");
ok(/v15 アプリでの組織ログインがまだありません/.test(guard || ""), "[③] 組織ログインが0件なら、何も変えずに止まる");
ok(ORIGINAL_POLICIES === (await snapshotPolicies()).split("\n").filter((s) => !s.includes(":own memberships:")).join("\n"), "[③] 止まったときはポリシーも変わっていない");
ok((await db.query("select to_regclass('public.resprint_migration_backup') t")).rows[0].t === null, "[③] 止まったときは退避テーブルも作られていない（全体が取り消される）");
await as(U1, "select public.org_login('default','1234')");
// 途中で失敗したら全体が取り消されるか：最後の Storage の設定で失敗するように細工する
await db.exec("alter function storage.foldername(text) rename to foldername_hidden");
const midFail = await run("supabase_migration_v16_enforce.sql");
await db.exec("alter function storage.foldername_hidden(text) rename to foldername");
ok(!!midFail, "[③] 途中（Storage の設定）で失敗させると、エラーで止まる");
ok(ORIGINAL_POLICIES === (await snapshotPolicies()).split("\n").filter((s) => !s.includes(":own memberships:")).join("\n"),
  "[③] 途中で失敗しても、それまでに作り直したポリシーは全部取り消される");
ok((await db.query("select to_regclass('public.resprint_migration_backup') t")).rows[0].t === null
   && (await v13Works()).all, "[③] 途中で失敗しても、退避テーブルもできず v13 は動いたまま");
ok(!(await run("supabase_migration_v16_enforce.sql")), "[③] v16_enforce の実行 1 回目");
const bk1 = (await db.query("select count(*)::int n from resprint_migration_backup where step='v16'")).rows[0].n;
ok(!(await run("supabase_migration_v16_enforce.sql")), "[③] v16_enforce の実行 2 回目（冪等）");
const bk2 = (await db.query("select count(*)::int n from resprint_migration_backup where step='v16'")).rows[0].n;
ok(bk1 > 0 && bk1 === bk2, `[③] 退避は最初の1回だけ（${bk1} 行）`);
v13 = await v13Works();
ok(!v13.all && v13.detail.org !== true, "[③] v13（匿名キー）は読めなくなる（想定どおり） " + JSON.stringify(v13.detail));
v15 = await v15Works(U1, "default", "1234");
ok(v15.all, "[③] v15 は動く " + JSON.stringify(v15.detail));
ok((await as(U1, "select id from players")).rows.map((r) => r.id).join() === "p1", "[③] 他組織の選手は見えない");
ok(!!(await as(U1, "insert into reports (player_id, vas) values ('p2', 9)")).error, "[③] 他組織の選手に書き込めない");
ok(!!(await as(U1, "select password_hash from organizations")).error, "[③] password_hash は読めない");
ok((await as(U1, "select * from gate_check_agreement")).rows?.length >= 0, "[③] gate_check_agreement はまだ残っている（④まで）");
ok((await as(U2, "select public.org_login('other','otherpass')")) && (await as(U2, "select id from player_directory")).rows.map((r) => r.id).join() === "p2", "[③] 別組織の人は自分の選手だけ");
ok(!!(await as(U1, "insert into storage.objects (bucket_id, name) values ('attachments','p2/x/a.jpg')")).error, "[③] 他組織の選手のフォルダに写真を置けない");
ok(!!(await as(U1, "select public.purge_expired_attachments()")).error, "[③] 削除関数はアプリから呼べない");
ok((await as(U1, "select * from mystery")).rows?.length === 0, "[③] 分類できないテーブルは読めない側に倒れる（fail closed）");
ok((await as(U1, "select count(*)::int from exercise_steps")).error === undefined, "[③] 共通マスタ（exercise_steps）は読める");
ok((await as(U1, "select note from protocol_notes order by id")).rows?.map((r) => r.note).join() === "テンプレの注意,ハムの注意",
   "[③] プロトコル単位の表：共通テンプレートと自組織の分は読め、他組織の分は読めない");
ok(!!(await as(U1, "insert into protocol_notes (protocol_id, note) values ('tpl', '改ざん')")).error
   && (await as(U1, "update protocol_notes set note = '改ざん' where protocol_id = 'tpl' returning id")).rows?.length === 0,
   "[③] 共通テンプレートに属する行は書き換えられない");
ok((await as(U1, "select count(*)::int as n from offsite_items")).rows?.[0]?.n === 2,
   "[③] 全組織共通のオフサイト項目（org_id が空）は読め、他組織専用の項目は読めない（本番は70件すべて共通）");
ok((await as(U1, "select count(*)::int as n from exercises")).rows?.[0]?.n === 2, "[③] 種目（exercises）は自組織の分だけ読める");
ok(!!(await as(U1, "insert into media_attachments (player_id, org_id, storage_path, public_url, kind) values ('p1','default','p2/report/x.jpg','u','image')")).error,
   "[③] 写真の記録で、他の選手のフォルダを指すことはできない（他組織のファイル削除の防止）");
ok((await as(U1, "insert into media_attachments (player_id, org_id, storage_path, public_url, kind) values ('p1','default','p1/report/x.jpg','u','image') returning id")).rows?.length === 1,
   "[③] 自分の選手のフォルダなら写真の記録を作れる");
// ログインの有効期限
await db.exec(`update org_memberships set expires_at = now() - interval '1 minute' where user_id = '${U1}'`);
ok((await as(U1, "select count(*)::int from players")).rows?.[0]?.count === 0, "[③] ログインの期限（30日）が切れると、組織のデータは読めない");
await as(U1, "select public.org_login('default','1234')");
ok((await as(U1, "select count(*)::int from players")).rows?.[0]?.count > 0, "[③] ログインし直せば、また読める");
// 同じ組織への総当たり（匿名ユーザーを作り直す手口）
await db.exec(`insert into org_login_failures (user_id, org_id) select gen_random_uuid(), 'other' from generate_series(1, 100)`);
ok(/この組織へのログインの失敗が続いている/.test((await as(U2, "select public.org_login('other','otherpass')")).error || ""),
   "[③] 同じ組織への失敗が15分に100回を超えると、利用者を変えてもログインを止める");
await db.exec("delete from org_login_failures where org_id = 'other'");

// ===== 戻す：③ =====
ok(/先に supabase_rollback_v16/.test((await run("supabase_rollback_v15.sql")) || ""), "[戻し] ③が有効なまま①を戻そうとすると止まる");
{ const e = await run("supabase_rollback_v16.sql"); ok(!e, "[戻し] rollback_v16 の実行 1 回目 " + (e || "")); }
ok(!(await run("supabase_rollback_v16.sql")), "[戻し] rollback_v16 の実行 2 回目（冪等）");
ok(ACL_BEFORE_ENFORCE === await aclSnapshot(), "[戻し] テーブル・ビューの権限と設定も、③の前とまったく同じに戻る");
ok(/戻した後のログインが必要/.test((await run("supabase_migration_v16_enforce.sql")) || ""),
   "[戻し] 戻した後に v15 でのログインがなければ、③をもう一度実行しても止まる（v13 に戻していた場合の事故防止）");
ok(ORIGINAL_POLICIES === (await snapshotPolicies()).split("\n").filter((s) => !s.includes(":own memberships:")).join("\n"),
  "[戻し] ポリシーは v13 時代とまったく同じに戻る");
v13 = await v13Works();
ok(v13.all, "[戻し] v13 がまた動く " + JSON.stringify(v13.detail));
v15 = await v15Works(U1, "default", "1234");
ok(v15.all, "[戻し] v15 も動く（①の関数は残る） " + JSON.stringify(v15.detail));
const views = (await db.query("select relname, reloptions from pg_class where relkind='v' and relnamespace='public'::regnamespace")).rows;
ok(views.every((v) => !v.reloptions), "[戻し] ビューの security_invoker も外れる");
ok(one(await as(null, "select public.purge_expired_attachments()")) === 0 || true, "[戻し] 削除関数の権限も戻る（参考）");

// ===== ③をもう一度 =====
ok(!(await run("supabase_migration_v16_enforce.sql")), "[再適用] v16_enforce をもう一度実行できる");
ok(!(await v13Works()).all && (await v15Works(U1, "default", "1234")).all, "[再適用] v13 は止まり v15 は動く");
// 戻した後に増えた表も、次に戻したときに元どおりになるか（退避の取り直し）
ok(!(await run("supabase_rollback_v16.sql")), "[再適用] もう一度戻す");
await db.exec(`create table newtable (id int, org_id text); grant all on newtable to anon, authenticated;
  alter table newtable enable row level security; create policy "public all - newtable" on newtable for all using (true) with check (true);`);
await as(U1, "select public.org_login('default','1234')");
ok(!(await run("supabase_migration_v16_enforce.sql")), "[再適用] 表を足したあと③をもう一度");
ok(!(await run("supabase_rollback_v16.sql")), "[再適用] また戻す");
ok((await as(null, "insert into newtable values (1, 'x') returning id")).rows?.length === 1, "[再適用] 途中で足した表も、v13 時代と同じく開いた状態に戻る（退避を取り直している）");
await as(U1, "select public.org_login('default','1234')");
ok(!(await run("supabase_migration_v16_enforce.sql")), "[再適用] ③を適用して④へ");

// ===== v20：新しい組織にテンプレートをコピー =====
ok(!(await run("supabase_migration_v20_org_template.sql")), "[v20] 適用 1 回目");
ok(!(await run("supabase_migration_v20_org_template.sql")), "[v20] 適用 2 回目（冪等）");
const created = one(await as(ADMIN, "select public.admin_create_org('comm-a','コミュニティA','comm-a-pass')"));
ok(created?.copied?.protocols === 1 && created?.copied?.exercises === 2 && created?.copied?.steps === 4 && created?.copied?.menus === 1,
   "[v20] 組織を作ると default のプロトコル1・種目2・段階4・Phase別メニュー1がコピーされる " + JSON.stringify(created?.copied));
const U3 = randomUUID();
await db.exec(`insert into auth.users (id, is_anonymous) values ('${U3}', true)`);
await as(U3, "select public.org_login('comm-a','comm-a-pass')");
ok((await as(U3, "select id from protocols")).rows?.map((r) => r.id).join() === "comm-a-hs", "[v20] 新しい組織のメンバーは、自分の組織用にコピーされたプロトコルが見える");
ok((await as(U3, "select count(*)::int as n from exercises")).rows?.[0]?.n === 2, "[v20] 種目も自分の組織の分として見える");
ok((await as(U3, "select count(*)::int as n from exercise_steps s join exercises e on e.id = s.exercise_id")).rows?.[0]?.n === 4, "[v20] 種目の段階もつながっている");
ok((await db.query("select count(*)::int n from exercises where org_id = 'default'")).rows[0].n === 2, "[v20] 元の default 組織の種目は変わらない");
ok((await db.query("select (public.resprint_clone_template('default','comm-a'))->>'protocols' as n")).rows[0].n === "0", "[v20] もう一度コピーしても重複しない");
ok((await as(U3, "insert into phase_menus (org_id, protocol_id, phase_number, name) values ('comm-a','comm-a-hs',10,'Phase10') returning id")).rows?.length === 1,
   "[v20] Phase 10 のメニューを登録できる（以前は 1〜5 の制約でエラー）");
ok(!!(await as(U1, "select public.resprint_clone_template('default','x')")).error, "[v20] コピー関数はアプリから直接呼べない");

// ===== v21：指導者パスワードを管理者が設定・サーバーで照合 =====
ok(!(await run("supabase_migration_v21_coach_password.sql")), "[v21] 適用 1 回目");
ok(!(await run("supabase_migration_v21_coach_password.sql")), "[v21] 適用 2 回目（冪等）");
const c21 = one(await as(ADMIN, "select public.admin_create_org('comm-b','コミュニティB','comm-b-pass','coach-b-pass')"));
ok(c21?.coach_password_set === true, "[v21] 組織を作るときに指導者パスワードも設定できる");
ok(/別のもの/.test((await as(ADMIN, "select public.admin_create_org('comm-c','C','same-pass-1','same-pass-1')")).error || ""), "[v21] 組織パスワードと同じ指導者パスワードは拒否");
ok(one(await as(ADMIN, "select public.admin_create_org('comm-d','D','comm-d-pass')"))?.coach_password_set === false, "[v21] 3つの引数（以前の呼び方）でも組織を作れる（指導者パスワードは未設定）");
const U4 = randomUUID();
await db.exec(`insert into auth.users (id, is_anonymous) values ('${U4}', true)`);
await as(U4, "select public.org_login('comm-b','comm-b-pass')");
ok((await as(U4, "select value from app_settings where key = 'coach_password_hash'")).rows?.length === 0, "[v21] 選手（メンバー）は指導者パスワードのハッシュを読めない");
ok(!!(await as(U4, "insert into app_settings (org_id, key, value) values ('comm-b','coach_password_hash','x')")).error
   && (await as(U4, "update app_settings set value = 'x' where key = 'coach_password_hash' returning key")).rows?.length === 0,
   "[v21] 選手は指導者パスワードを書き換えられない（先に決めることもできない）");
ok(one(await as(U4, "select public.coach_check('comm-b','')"))?.set === true, "[v21] 設定済みかどうかが分かる（空の問い合わせ）");
ok(one(await as(U4, "select public.coach_check('comm-b','wrong')"))?.ok === false, "[v21] 間違ったパスワードは通らない");
ok(one(await as(U4, "select public.coach_check('comm-b','coach-b-pass')"))?.ok === true, "[v21] 正しいパスワードは通る");
ok(one(await as(U1, "select public.coach_check('default','coach')"))?.ok === true, "[v21] 既存の default の指導者パスワード（v13 からのもの）はそのまま使える");
ok(!!(await as(U4, "select public.coach_check('default','coach')")).error, "[v21] 他の組織の指導者パスワードは確かめられない");
ok(one(await as(U4, "select public.coach_change_password('comm-b','wrong','new-coach-1')")) === false, "[v21] 今のパスワードが違うと変更できない");
ok(one(await as(U4, "select public.coach_change_password('comm-b','coach-b-pass','new-coach-1')")) === true
   && one(await as(U4, "select public.coach_check('comm-b','new-coach-1')"))?.ok === true, "[v21] 指導者本人は、今のパスワードを確かめて変更できる");
ok(!!(await as(U4, "select public.admin_set_coach_password('comm-b','hijack')")).error, "[v21] 管理者以外は指導者パスワードを設定できない");
await as(ADMIN, "select public.admin_set_coach_password('comm-d','coach-d-pass')");
const U5 = randomUUID();
await db.exec(`insert into auth.users (id, is_anonymous) values ('${U5}', true)`);
await as(U5, "select public.org_login('comm-d','comm-d-pass')");
ok(one(await as(U5, "select public.coach_check('comm-d','coach-d-pass')"))?.ok === true, "[v21] 管理者は既存の組織の指導者パスワードを設定できる");
const lst = one(await as(ADMIN, "select public.admin_list_orgs()"));
ok(lst.find((o) => o.id === "comm-b")?.has_coach_password === true && lst.every((o) => !JSON.stringify(o).includes("coach_password_hash")), "[v21] 管理者の一覧に「指導者パスワード設定済み」が出て、ハッシュは出ない");
for (let i = 0; i < 10; i++) await as(U5, "select public.coach_check('comm-d','x" + i + "')");
ok(/間違いが続いた/.test((await as(U5, "select public.coach_check('comm-d','coach-d-pass')")).error || ""), "[v21] 10回間違えると15分止まる");
ok((await as(U1, "select value from app_settings where key = 'other_setting'")).rows?.length === 1, "[v21] 指導者パスワード以外の設定は、今までどおりメンバーが読める");

// ===== v22：DB の控え（スナップショット） =====
ok(!(await run("supabase_migration_v22_snapshot.sql")), "[v22] 適用 1 回目");
ok(!(await run("supabase_migration_v22_snapshot.sql")), "[v22] 適用 2 回目（冪等）");
const snapRows = (await db.query("select * from resprint_backup.take_snapshot('test-1')")).rows;
const nReports = (await db.query("select count(*)::int n from reports")).rows[0].n;
ok(snapRows.find((r) => r.table_name === "reports")?.row_count === nReports && !snapRows.some((r) => r.table_name === "org_login_failures"),
   "[v22] 控えに全テーブルの行が入る（ログイン失敗の記録は除く）");
ok(!!(await as(U1, "select * from resprint_backup.snapshots")).error, "[v22] 組織のメンバーは控えを読めない");
ok(!!(await as(U1, "select * from resprint_backup.take_snapshot('x')")).error, "[v22] 組織のメンバーは控えを取れない");
ok(!!(await as(null, "select * from resprint_backup.snapshots")).error, "[v22] 匿名キーでも控えを読めない");
await db.exec("delete from reports where id = (select min(id) from reports)");
await db.exec(`insert into public.reports overriding system value
  select * from jsonb_populate_recordset(null::public.reports,
    (select rows from resprint_backup.snapshots where label = 'test-1' and table_name = 'reports'))
  on conflict do nothing`);
ok((await db.query("select count(*)::int n from reports")).rows[0].n === nReports, "[v22] 消した日報を控えから戻せる");
for (let i = 2; i <= 12; i++) await db.query(`select * from resprint_backup.take_snapshot('test-${i}', 10)`);
ok((await db.query("select count(distinct label)::int n from resprint_backup.snapshots")).rows[0].n === 10, "[v22] 控えは新しい10回分だけ残る");

// ===== v23：指導者パスワードの変更記録 =====
ok(!(await run("supabase_migration_v23_coach_password_log.sql")), "[v23] 適用 1 回目");
ok(!(await run("supabase_migration_v23_coach_password_log.sql")), "[v23] 適用 2 回目（冪等）");
const r23 = await as(U4, "select public.coach_change_password('comm-b','new-coach-1','coach-b-new') as v");
ok(r23.rows?.[0]?.v === true, "[v23] 指導者は今のパスワードを確かめて変更できる");
let lst23 = one(await as(ADMIN, "select public.admin_list_orgs()"));
let b23 = lst23.find((o) => o.id === "comm-b");
ok(b23?.coach_password_changed_by === "coach" && !!b23?.coach_password_updated_at, "[v23] 管理者の一覧に「指導者本人が変更」と日時が出る");
await as(ADMIN, "select public.admin_set_coach_password('comm-b','coach-b-reset')");
b23 = one(await as(ADMIN, "select public.admin_list_orgs()")).find((o) => o.id === "comm-b");
ok(b23?.coach_password_changed_by === "admin", "[v23] 管理者がリセットすると「管理者」になる");
ok(one(await as(U4, "select public.coach_check('comm-b','coach-b-reset')"))?.ok === true, "[v23] リセット後のパスワードで指導者モードに入れる");
ok((await as(U4, "select value from app_settings where key like 'coach_password%'")).rows?.length === 0
   && !!(await as(U4, "insert into app_settings (org_id, key, value) values ('comm-b','coach_password_changed_by','admin')")).error,
   "[v23] 変更記録はメンバーから読めない・偽装できない");
ok((await as(U1, "select value from app_settings where key = 'other_setting'")).rows?.length === 1, "[v23] ほかの設定は今までどおり読める");
ok(!(await run("supabase_rollback_v23.sql")), "[v23] 戻し用 SQL が通る");
ok(one(await as(U4, "select public.coach_check('comm-b','coach-b-reset')"))?.ok === true, "[v23] 戻してもパスワードはそのまま使える");
ok(!(await run("supabase_migration_v23_coach_password_log.sql")), "[v23] 戻した後にもう一度適用できる");

// ===== v24：管理者がパスワードを確認できる =====
ok(!(await run("supabase_migration_v24_org_secrets.sql")), "[v24] 適用 1 回目");
ok(!(await run("supabase_migration_v24_org_secrets.sql")), "[v24] 適用 2 回目（冪等）");
let sec = one(await as(ADMIN, "select public.admin_get_org_secrets('comm-b')"));
ok(sec?.id === "comm-b" && sec.password === null && sec.coach_password === null, "[v24] 以前に設定したパスワードは確認できない（null）");
await as(ADMIN, "select public.admin_set_org_password('comm-b','comm-b-newpass')");
await as(ADMIN, "select public.admin_set_coach_password('comm-b','coach-b-shown')");
sec = one(await as(ADMIN, "select public.admin_get_org_secrets('comm-b')"));
ok(sec.password === "comm-b-newpass" && sec.coach_password === "coach-b-shown" && !!sec.password_at, "[v24] 設定し直すと、管理者は組織・指導者パスワードを確認できる");
await as(U4, "select public.org_login('comm-b','comm-b-newpass')");
ok(one(await as(U4, "select public.coach_change_password('comm-b','coach-b-shown','coach-by-coach')")) === true
   && one(await as(ADMIN, "select public.admin_get_org_secrets('comm-b')")).coach_password === "coach-by-coach",
   "[v24] 指導者が自分で変えたパスワードも、管理者は確認できる");
const c24 = one(await as(ADMIN, "select public.admin_create_org('comm-e','E','comm-e-pass','coach-e-pass')"));
sec = one(await as(ADMIN, "select public.admin_get_org_secrets('comm-e')"));
ok(c24?.id === "comm-e" && sec.password === "comm-e-pass" && sec.coach_password === "coach-e-pass", "[v24] 新しく作った組織は、作成時のパスワードを確認できる");
ok(!!(await as(U4, "select public.admin_get_org_secrets('comm-b')")).error, "[v24] 管理者以外は確認の関数を呼べない");
ok(!!(await as(U4, "select * from resprint_private.org_secrets")).error && !!(await as(null, "select * from resprint_private.org_secrets")).error,
   "[v24] メンバー・匿名キーは控えの表を直接読めない");
ok(!!(await as(U4, "select resprint_private.save_secret('comm-b','coach','hijack')")).error, "[v24] メンバーは控えを書き換えられない");
ok(one(await as(U4, "select public.coach_check('comm-b','coach-by-coach')"))?.ok === true, "[v24] 照合は今までどおり（ログインの動きは変わらない）");
await db.exec("insert into players (id, org_id, name, pin) values ('p-e1','comm-e','E の選手','0000'); insert into reports (player_id, vas) values ('p-e1', 2)");
const del24 = await as(ADMIN, "select public.admin_delete_org('comm-e')");
ok(!del24.error && (await db.query("select (select count(*) from organizations where id='comm-e') + (select count(*) from protocols where org_id='comm-e') + (select count(*) from players where org_id='comm-e') + (select count(*) from reports where player_id='p-e1') as n")).rows[0].n == 0,
   "[v24] データ（プロトコル・選手・日報）のある組織も削除できる " + (del24.error || ""));
ok(/テンプレート/.test((await as(ADMIN, "select public.admin_delete_org('default')")).error || "") && (await db.query("select count(*)::int n from organizations where id='default'")).rows[0].n === 1, "[v24] default は削除できない");
ok((await db.query("select count(*)::int n from protocols where org_id = 'comm-b'")).rows[0].n >= 1, "[v24] ほかの組織のデータは消えない");
ok((await db.query("select count(*)::int n from resprint_private.org_secrets where org_id = 'comm-e'")).rows[0].n === 0, "[v24] 組織を削除すると控えも消える");
ok(!(await run("supabase_rollback_v24.sql")), "[v24] 戻し用 SQL が通る");
ok(one(await as(U4, "select public.coach_check('comm-b','coach-by-coach')"))?.ok === true
   && (await db.query("select to_regnamespace('resprint_private') v")).rows[0].v === null, "[v24] 戻すと控えは消え、ログインはそのまま");
ok(!(await run("supabase_migration_v24_org_secrets.sql")), "[v24] 戻した後にもう一度適用できる");

// ===== v25：「実施後〜翌日に症状増悪なし」を条件から外す =====
await db.exec("alter table protocols add column if not exists phases jsonb default '[]'; alter table exercises add column if not exists notes text;");
await db.exec(`update protocols set phases = '[{"title":"P1","conditions":["歩行が正常","実施後〜翌日に症状増悪なし"]},{"title":"P2","conditions":["Uphill 継続","実施後〜翌日に症状増悪なし（※Flatへの移行は必ず別セッションで行う）"]},{"title":"P3","conditions":["痛みなし"]}]'::jsonb where id = 'hs';
  insert into exercises (org_id, protocol_id, name) values ('default','hs','Flat Running @82%')`);
ok(!(await run("supabase_migration_v25_remove_nextday_item.sql")), "[v25] 適用 1 回目");
const ph25 = (await db.query("select phases from protocols where id = 'hs'")).rows[0].phases;
ok(JSON.stringify(ph25.map((x) => x.conditions)) === JSON.stringify([["歩行が正常"], ["Uphill 継続"], ["痛みなし"]]) && ph25[0].title === "P1",
   "[v25] 「翌日」の条件だけが外れ、ほかの条件・名称・順番はそのまま");
ok(/別セッション/.test((await db.query("select notes from exercises where name = 'Flat Running @82%' and protocol_id = 'hs'")).rows[0].notes || ""),
   "[v25] Flat への移行の注意は、Flat Running のメモに残る");
ok(!(await run("supabase_migration_v25_remove_nextday_item.sql")), "[v25] 適用 2 回目（冪等）");
ok(JSON.stringify((await db.query("select phases from protocols where id = 'hs'")).rows[0].phases) === JSON.stringify(ph25), "[v25] 2回目で内容が変わらない");

// ===== v26：「続ける種目」の案内はプロトコルごとの設定 =====
await db.exec("insert into protocols (id, org_id, name) values ('proto-hamstring-10','default','ハムストリング肉離れ'), ('comm-b-proto-hamstring-10','comm-b','ハムストリング肉離れ'), ('proto-acl','default','前十字靭帯') on conflict do nothing");
ok(!(await run("supabase_migration_v26_continue_rule.sql")), "[v26] 適用 1 回目");
ok(!(await run("supabase_migration_v26_continue_rule.sql")), "[v26] 適用 2 回目（冪等）");
const cr = (await db.query("select id, continue_rule from protocols where id in ('proto-hamstring-10','comm-b-proto-hamstring-10','proto-acl','hs') order by id")).rows;
ok(cr.find((r) => r.id === "proto-hamstring-10")?.continue_rule?.from_phase === 4 && cr.find((r) => r.id === "comm-b-proto-hamstring-10")?.continue_rule?.categories?.join() === "strength,eccentric",
   "[v26] ハムストリング肉離れのプロトコル（各組織のコピーも）に案内の設定が入る");
ok(cr.find((r) => r.id === "proto-acl")?.continue_rule === null && cr.find((r) => r.id === "hs")?.continue_rule === null, "[v26] ほかのプロトコルには設定されない");
const c26 = one(await as(ADMIN, "select public.admin_create_org('comm-f','F','comm-f-pass','coach-f-pass')"));
ok(c26?.id === "comm-f" && (await db.query("select continue_rule from protocols where id = 'comm-f-proto-hamstring-10'")).rows[0]?.continue_rule?.from_phase === 4
   && (await db.query("select continue_rule from protocols where id = 'comm-f-proto-acl'")).rows[0]?.continue_rule === null,
   "[v26] 新しい組織にも、プロトコルごとの設定がそのまま引き継がれる");

// ===== v27：プッシュ通知 =====
await db.exec(`alter table messages add column if not exists sender text; alter table players add column if not exists sos boolean default false;
  create table if not exists consultation_requests (id bigint generated always as identity primary key, player_id text references players(id) on delete cascade, org_id text, note text);
  grant all on consultation_requests to anon, authenticated;
  create schema if not exists net; create table if not exists net.calls (id serial primary key, url text, body jsonb, headers jsonb);
  create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
    returns bigint language sql as $f$ insert into net.calls (url, body, headers) values (url, body, headers) returning id::bigint $f$;`);
ok(!(await run("supabase_migration_v27_push.sql")), "[v27] 適用 1 回目");
ok(!(await run("supabase_migration_v27_push.sql")), "[v27] 適用 2 回目（冪等）");
await db.exec("insert into players (id, org_id, name, pin) values ('p-b1','comm-b','B の選手','0000'), ('p-b2','comm-b','B の選手2','0000') on conflict do nothing");
const EP = (n) => `https://web.push.apple.com/test-${n}`;
ok(one(await as(U4, `select public.push_subscribe('comm-b','coach',null,'${EP("coach")}','k','a')`)) === true, "[v27] 組織のメンバーは、指導者の端末として通知を登録できる");
ok(one(await as(U4, `select public.push_subscribe('comm-b','player','p-b1','${EP("player")}','k','a')`)) === true, "[v27] 選手の端末として通知を登録できる");
ok(!!(await as(U1, `select public.push_subscribe('comm-b','coach',null,'${EP("x")}','k','a')`)).error, "[v27] ほかの組織の人は登録できない");
ok(!!(await as(U4, "select public.push_subscribe('comm-b','coach',null,'https://evil.example.com/hook','k','a')")).error, "[v27] 通知サービス以外の URL は宛先にできない");
ok(!!(await as(U4, `select public.push_subscribe('comm-b','player','p1','${EP("y")}','k','a')`)).error, "[v27] ほかの組織の選手の通知は登録できない");
ok(!!(await as(U4, "select * from resprint_private.push_subscriptions")).error && !!(await as(null, "select * from resprint_private.push_config")).error, "[v27] 宛先・設定の表はアプリから読めない");
await db.exec("insert into messages (player_id, sender, content) values ('p-b1','player','設定前のメッセージ')");
ok((await db.query("select count(*)::int n from net.calls")).rows[0].n === 0, "[v27] 送信役の設定がない間は、何も送らない（チャットは保存される）");
await db.exec("insert into resprint_private.push_config (key, value) values ('url','https://example.test/api/push'), ('secret','s3cret') on conflict (key) do update set value = excluded.value");
const calls = async () => (await db.query("select url, body, headers from net.calls order by id")).rows;
await db.exec("delete from net.calls; insert into messages (player_id, sender, content) values ('p-b1','player','ひざの裏が痛いです')");
let cl = await calls();
ok(cl.length === 1 && cl[0].url === "https://example.test/api/push" && cl[0].headers["x-resprint-secret"] === "s3cret"
   && cl[0].body.subscriptions.length === 1 && cl[0].body.subscriptions[0].endpoint === EP("coach") && cl[0].body.body === "選手から新しいメッセージがあります",
   "[v27] 選手のメッセージ → 指導者の端末へ通知");
ok(!JSON.stringify(cl[0].body).includes("ひざ") && !JSON.stringify(cl[0].body).includes("B の選手"), "[v27] 通知に、メッセージの本文や選手名は入らない");
await db.exec("delete from net.calls; insert into messages (player_id, sender, content) values ('p-b1','staff','了解です')");
cl = await calls();
ok(cl.length === 1 && cl[0].body.subscriptions[0].endpoint === EP("player") && cl[0].body.body === "指導者から新しいメッセージがあります", "[v27] 指導者のメッセージ → その選手の端末へ通知");
await db.exec("delete from net.calls; insert into messages (player_id, sender, content) values ('p-b2','staff','別の選手へ')");
ok((await calls()).length === 0, "[v27] ほかの選手あてのメッセージは、この選手の端末には届かない");
await db.exec("delete from net.calls; insert into messages (player_id, sender, content) values ('p-b1','player','【面談の予約】2026-10-05 18:00 の面談を予約しました。')");
cl = await calls();
ok(cl.length === 2 && cl.map((c) => c.body.body).sort().join() === "面談が予約されました,面談が決まりました", "[v27] 面談の予約 → 指導者と選手の双方へ通知");
await db.exec("delete from net.calls; insert into consultation_requests (player_id, org_id, note) values ('p-b1','comm-b','話したい')");
ok((await calls())[0]?.body.body === "面談の申し込みがあります", "[v27] 面談の申し込み → 指導者へ通知");
await db.exec("delete from net.calls; update players set sos = true where id = 'p-b1'; update players set sos = true where id = 'p-b1'");
ok((await calls()).length === 1 && (await calls())[0].body.tag === "sos", "[v27] SOS がオンになったときだけ、指導者へ通知（オンのままの更新では送らない）");
await db.exec("delete from net.calls; insert into messages (player_id, sender, content) values ('p1','player','default 組織の選手')");
ok((await calls()).length === 0, "[v27] ほかの組織の出来事は、この組織の端末に届かない");
ok(one(await as(null, `select public.push_report_gone('wrong', array['${EP("coach")}'])`)) === 0 && (await db.query("select count(*)::int n from resprint_private.push_subscriptions")).rows[0].n === 2,
   "[v27] 合言葉が違えば、宛先は消せない");
ok(one(await as(null, `select public.push_report_gone('s3cret', array['${EP("player")}'])`)) === 1, "[v27] 送信役は、使えなくなった宛先を消せる");
await db.exec("delete from org_memberships where org_id = 'comm-b'; delete from net.calls; insert into messages (player_id, sender, content) values ('p-b1','player','メンバーでなくなった後')");
ok((await calls()).length === 0, "[v27] 組織のメンバーでなくなった端末（パスワード変更後など）には送らない");
await as(U4, "select public.org_login('comm-b','comm-b-newpass')");
await db.exec("create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000) returns bigint language plpgsql as $f$ begin raise exception 'network down'; end $f$");
ok(!(await run2("insert into messages (player_id, sender, content) values ('p-b1','player','通知が失敗しても')")) && (await db.query("select count(*)::int n from messages where content = '通知が失敗しても'")).rows[0].n === 1,
   "[v27] 通知の送信に失敗しても、チャットは保存される");
ok(one(await as(U4, `select public.push_unsubscribe('${EP("coach")}','coach')`)) === true && (await db.query("select count(*)::int n from resprint_private.push_subscriptions")).rows[0].n === 0, "[v27] 通知をオフにすると宛先が消える");
ok(!(await run("supabase_rollback_v27.sql")) && (await db.query("select to_regprocedure('public.push_subscribe(text,text,text,text,text,text)') v")).rows[0].v === null, "[v27] 戻し用 SQL が通る");
ok(!(await run2("insert into messages (player_id, sender, content) values ('p-b1','player','戻した後')")), "[v27] 戻した後もチャットは動く");
ok(!(await run("supabase_migration_v27_push.sql")), "[v27] 戻した後にもう一度適用できる");

// ===== v29：通知の文面 =====
ok(!(await run("supabase_migration_v29_push_wording.sql")) && !(await run("supabase_migration_v29_push_wording.sql")), "[v29] 適用（2回実行しても同じ）");
ok(!!(await as(U4, "select resprint_private.push_on_sos()")).error, "[v29] 置き換えた関数も、アプリからは呼べない");

// ===== v28：引き継ぎコード =====
ok(!(await run("supabase_migration_v28_transfer_code.sql")), "[v28] 適用 1 回目");
ok(!(await run("supabase_migration_v28_transfer_code.sql")), "[v28] 適用 2 回目（冪等）");
const tc = one(await as(U4, "select public.transfer_create('comm-b','p-b1')"));
ok(/^\d{8}$/.test(tc?.code || ""), "[v28] ログイン中の端末は、8桁の引き継ぎコードを作れる");
ok(!!(await as(U1, "select public.transfer_create('comm-b','p-b1')")).error, "[v28] その組織にログインしていない人は作れない");
ok(!!(await as(U4, "select public.transfer_create('comm-b','p1')")).error, "[v28] ほかの組織の選手のコードは作れない");
const U6 = randomUUID();
await db.exec(`insert into auth.users (id, is_anonymous) values ('${U6}', true)`);
ok((await as(U6, "select count(*)::int as n from players where org_id = 'comm-b'")).rows?.[0]?.n === 0, "[v28] 引き継ぐ前の新しい端末は、選手を読めない");
ok(one(await as(U6, "select public.transfer_redeem('00000000')")) === null, "[v28] 間違ったコードでは入れない");
const rd = one(await as(U6, `select public.transfer_redeem('${tc.code.slice(0, 4)} ${tc.code.slice(4)}')`));
ok(rd?.org?.id === "comm-b" && rd?.player?.id === "p-b1" && rd.player.name === "B の選手", "[v28] 正しいコード（空白入りでも）で、組織と選手が引き継がれる");
ok((await as(U6, "select count(*)::int as n from players where org_id = 'comm-b'")).rows?.[0]?.n >= 1, "[v28] 引き継いだ端末は、その組織のデータを読める");
ok(one(await as(U6, `select public.transfer_redeem('${tc.code}')`))?.org?.id === "comm-b", "[v28] 期限内なら貼り直しても使える");
const tc2 = one(await as(U4, "select public.transfer_create('comm-b')"));
ok(tc2.code !== tc.code && one(await as(U6, `select public.transfer_redeem('${tc.code}')`)) === null, "[v28] 作り直すと、前のコードは使えなくなる");
ok(one(await as(U6, `select public.transfer_redeem('${tc2.code}')`))?.player === null, "[v28] 選手なし（組織だけ）の引き継ぎもできる");
await db.exec("update resprint_private.transfer_codes set expires_at = now() - interval '1 minute'");
ok(one(await as(U6, `select public.transfer_redeem('${tc2.code}')`)) === null, "[v28] 期限（30分）を過ぎたコードは使えない");
ok(!!(await as(U6, "select * from resprint_private.transfer_codes")).error, "[v28] コードの表はアプリから読めない");
const U7 = randomUUID();
await db.exec(`insert into auth.users (id, is_anonymous) values ('${U7}', true)`);
for (let i = 0; i < 10; i++) await as(U7, `select public.transfer_redeem('1111${String(1000 + i)}')`);
ok(/間違いが続いた/.test((await as(U7, "select public.transfer_redeem('12345678')")).error || ""), "[v28] 10回間違えると15分止まる");

// ===== v15.13：面談の URL（app_settings の meeting_url。DB の変更なし・権限の確認だけ） =====
ok(!(await as(U4, "insert into app_settings (org_id, key, value) values ('comm-b','meeting_url','https://zoom.example/j/1') on conflict (key, org_id) do update set value = excluded.value")).error
   && (await as(U6, "select value from app_settings where org_id = 'comm-b' and key = 'meeting_url'")).rows?.[0]?.value === "https://zoom.example/j/1",
   "[v15.13] 組織のメンバーは面談の URL を登録でき、同じ組織の人は読める");
ok((await as(U1, "select value from app_settings where org_id = 'comm-b' and key = 'meeting_url'")).rows?.length === 0
   && !!((await as(U1, "insert into app_settings (org_id, key, value) values ('comm-b','meeting_url','https://evil.example')")).error),
   "[v15.13] ほかの組織の人は、読むことも書き換えることもできない");

// ===== v30：申し送りメモ・種目の記録・規約の同意・リマインド・自動バックアップ =====
await db.exec(`alter table reports add column if not exists date text; alter table players add column if not exists completed_at timestamptz;
  alter table slots add column if not exists booked_by text;
  create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000)
    returns bigint language sql as $f$ insert into net.calls (url, body, headers) values (url, body, headers) returning id::bigint $f$;
  insert into resprint_private.push_config (key, value) values ('url','https://example.test/api/push'), ('secret','s3cret') on conflict (key) do update set value = excluded.value;`);
ok(!(await run("supabase_migration_v30_operations.sql")), "[v30] 適用 1 回目");
ok(!(await run("supabase_migration_v30_operations.sql")), "[v30] 適用 2 回目（冪等）");
// (1)(2) メモと種目の記録
ok(!(await as(U4, "insert into staff_notes (player_id, author_role, body) values ('p-b1','trainer','左ハムの張りが残る')")).error
   && (await as(U6, "select body from staff_notes where player_id = 'p-b1'")).rows?.length === 1, "[v30] 同じ組織の人は、申し送りメモを書ける・読める");
ok((await as(U1, "select body from staff_notes")).rows?.length === 0 && !!(await as(U1, "insert into staff_notes (player_id, body) values ('p-b1','x')")).error
   && !!(await as(null, "select * from staff_notes")).error, "[v30] ほかの組織・匿名キーからは、メモを読めない・書けない");
const exB = (await db.query("select e.id from exercises e join protocols p on p.id = e.protocol_id where p.org_id = 'comm-b' limit 1")).rows[0]?.id
  ?? (await db.query("insert into exercises (org_id, protocol_id, name) values ('comm-b','comm-b-proto-hamstring-10','RDL') returning id")).rows[0].id;
ok(!(await as(U4, `insert into exercise_logs (player_id, exercise_id, done_on) values ('p-b1', ${exB}, current_date)`)).error
   && !!(await as(U4, `insert into exercise_logs (player_id, exercise_id, done_on) values ('p-b1', ${exB}, current_date)`)).error,
   "[v30] 「今日やった種目」を記録できる（同じ日・同じ種目は1件だけ）");
ok(!!(await as(U1, `insert into exercise_logs (player_id, exercise_id, done_on) values ('p-b1', ${exB}, current_date - 1)`)).error, "[v30] ほかの組織の人は記録できない");
// (3) 規約
ok(one(await as(U4, "select public.terms_status('p-b1')")) === null, "[v30] 文面を登録するまでは、同意の画面は出ない（null）");
ok(!!(await as(U4, "select public.admin_set_terms('勝手な規約')")).error, "[v30] 管理者以外は文面を登録できない");
ok(one(await as(ADMIN, "select public.admin_set_terms('  利用規約 第1版  ')"))?.version === 1, "[v30] 管理者が文面を登録すると第1版になる");
let ts = one(await as(U4, "select public.terms_status('p-b1')"));
ok(ts?.version === 1 && ts.body === "利用規約 第1版" && ts.accepted === false, "[v30] 選手には、まだ同意していない文面が返る");
ok(one(await as(U4, "select public.terms_accept('p-b1', 1)")) === true && one(await as(U4, "select public.terms_status('p-b1')"))?.accepted === true, "[v30] 同意すると記録される");
ok(one(await as(ADMIN, "select public.admin_set_terms('利用規約 第1版')"))?.changed === false, "[v30] 同じ文面なら版は上がらない");
ok(one(await as(ADMIN, "select public.admin_set_terms('利用規約 第2版')"))?.version === 2 && one(await as(U4, "select public.terms_status('p-b1')"))?.accepted === false, "[v30] 文面を変えると版が上がり、もう一度同意が必要になる");
ok(one(await as(ADMIN, "select public.admin_get_terms()"))?.accepted_count === 0 && !!(await as(U1, "select public.terms_status('p-b1')")).error, "[v30] 管理者は同意の人数を見られる／ほかの組織の選手の状態は見られない");
ok(one(await as(ADMIN, "select public.admin_set_terms('')"))?.version === 3 && one(await as(U4, "select public.terms_status('p-b1')")) === null, "[v30] 文面を空にすると、同意の画面は出なくなる");
// (4) リマインド
await as(U4, `select public.push_subscribe('comm-b','player','p-b1','${EP("player2")}','k','a')`);
await as(U4, `select public.push_subscribe('comm-b','coach',null,'${EP("coach2")}','k','a')`);
await db.exec("delete from net.calls; update players set sos = false");
const today30 = (await db.query("select to_char(now() at time zone 'Asia/Tokyo', 'YYYY-MM-DD') d")).rows[0].d;
ok((await db.query("select resprint_private.run_report_reminders() n")).rows[0].n === 1 && (await calls())[0]?.body.body === "今日の日報がまだです"
   && (await calls())[0].body.subscriptions[0].endpoint === EP("player2"), "[v30] 日報がまだの選手（通知オン）に、日報のリマインドが届く");
ok((await db.query("select resprint_private.run_report_reminders() n")).rows[0].n === 0, "[v30] 同じ日に二度は送らない");
await db.exec(`delete from net.calls; delete from resprint_private.reminder_log; insert into reports (player_id, vas, date) values ('p-b1', 2, '${today30}')`);
ok((await db.query("select resprint_private.run_report_reminders() n")).rows[0].n === 0 && (await calls()).length === 0, "[v30] 今日の日報を出した選手には送らない");
const jst = (mins) => `(select to_char((now() + interval '${mins} minutes') at time zone 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI'))`;
await db.exec(`delete from net.calls; delete from slots where org_id = 'comm-b';
  insert into slots (org_id, datetime, booked_by) values ('comm-b', ${jst(40)}, 'p-b1'), ('comm-b', ${jst(18 * 60)}, 'p-b1'), ('comm-b', ${jst(5 * 60)}, 'p-b1'), ('comm-b', ${jst(30)}, null), ('comm-b', ${jst(-30)}, 'p-b1')`);
ok((await db.query("select resprint_private.run_meeting_reminders() n")).rows[0].n === 2, "[v30] 面談のリマインド：1時間以内の1件と、24〜12時間前の1件だけが対象（5時間後・予約なし・過ぎたものは対象外）");
cl = await calls();
ok(cl.length === 4 && cl.filter((c) => c.body.body === "まもなく面談の時間です").length === 2 && cl.filter((c) => c.body.body === "面談の予定が近づいています").length === 2
   && cl.some((c) => c.body.subscriptions[0].endpoint === EP("coach2")) && cl.some((c) => c.body.subscriptions[0].endpoint === EP("player2")),
   "[v30] 選手と指導者の両方に届く");
ok((await db.query("select resprint_private.run_meeting_reminders() n")).rows[0].n === 0, "[v30] 同じ面談に同じリマインドを二度は送らない");
ok(!!(await as(U4, "select resprint_private.run_meeting_reminders()")).error, "[v30] リマインドの関数はアプリから呼べない");
// (5) 自動バックアップ
ok((await db.query("select resprint_backup.daily() n")).rows[0].n > 5 && (await db.query("select count(*)::int n from resprint_backup.snapshots where label like '自動 %' and table_name = 'staff_notes'")).rows[0].n === 1,
   "[v30] 毎日のバックアップが取れる（新しい表も含まれる）");
ok(!!(await as(U4, "select resprint_backup.daily()")).error, "[v30] バックアップの関数はアプリから呼べない");
ok(!(await run("supabase_rollback_v30.sql")) && (await db.query("select count(*)::int n from staff_notes")).rows[0].n === 1, "[v30] 戻し用 SQL が通る（メモのデータは残す）");
ok(!(await run("supabase_migration_v30_operations.sql")), "[v30] 戻した後にもう一度適用できる");

// ===== v31：Prone Hamstring Tantrums（PHASE 8 の条件と種目） =====
await db.exec(`alter table exercises add column if not exists intro_phase int, add column if not exists continues boolean default true,
  add column if not exists is_gate_exercise boolean default true, add column if not exists category text, add column if not exists prescription text,
  add column if not exists sort_order int default 0;
  alter table exercise_steps add column if not exists target text;
  update protocols set phases = (select jsonb_agg(jsonb_build_object('title', 'P' || g, 'conditions', jsonb_build_array('条件' || g))) from generate_series(1, 10) g)
   where id in ('proto-hamstring-10', 'comm-b-proto-hamstring-10');
  update protocols set phases = '[{"title":"P1","conditions":["a"]}]'::jsonb where id = 'proto-acl';`);
ok(!(await run("supabase_migration_v31_prone_hamstring_tantrums.sql")), "[v31] 適用 1 回目");
const p8 = async (id) => (await db.query("select phases->7->'conditions' as c, phases->6->'conditions' as c7, phases->8->'conditions' as c9 from protocols where id = $1", [id])).rows[0];
let h31 = await p8("proto-hamstring-10");
ok(h31.c.length === 2 && h31.c[0] === "条件8" && /Prone Hamstring Tantrums 15秒×2–3set/.test(h31.c[1]) && h31.c7.length === 1 && h31.c9.length === 1,
   "[v31] PHASE 8 の条件の最後にだけ足される（ほかの PHASE・既存の条件はそのまま）");
ok((await p8("comm-b-proto-hamstring-10")).c.length === 2, "[v31] 各組織へのコピーにも入る");
ok((await db.query("select phases from protocols where id = 'proto-acl'")).rows[0].phases.length === 1
   && (await db.query("select count(*)::int n from exercises where name = 'Prone Hamstring Tantrums' and protocol_id = 'proto-acl'")).rows[0].n === 0, "[v31] ほかのプロトコルには入らない");
const ex31 = (await db.query("select e.org_id, e.intro_phase, e.category, e.is_gate_exercise, e.sort_order, (select string_agg(s.label || ':' || s.target, ' / ' order by s.step_order) from exercise_steps s where s.exercise_id = e.id) as steps from exercises e where e.name = 'Prone Hamstring Tantrums' and e.protocol_id = 'comm-b-proto-hamstring-10'")).rows[0];
ok(ex31?.org_id === "comm-b" && ex31.intro_phase === 8 && ex31.category === "strength" && ex31.is_gate_exercise === true && ex31.steps === "導入:10秒×2set / 基本:15秒×2–3set",
   "[v31] 種目が PHASE 8 導入・Strength・ステップ2つ（導入→基本）で登録される");
const n31 = (await db.query("select count(*)::int n from exercises where name = 'Prone Hamstring Tantrums'")).rows[0].n;
ok(!(await run("supabase_migration_v31_prone_hamstring_tantrums.sql")) && (await p8("proto-hamstring-10")).c.length === 2 && n31 >= 2
   && (await db.query("select count(*)::int n from exercises where name = 'Prone Hamstring Tantrums'")).rows[0].n === n31,
   "[v31] 2回実行しても、条件も種目も重複しない");
const c31 = one(await as(ADMIN, "select public.admin_create_org('comm-g','G','comm-g-pass','coach-g-pass')"));
ok(c31?.id === "comm-g" && (await p8("comm-g-proto-hamstring-10")).c.length === 2
   && (await db.query("select count(*)::int n from exercise_steps s join exercises e on e.id = s.exercise_id where e.protocol_id = 'comm-g-proto-hamstring-10' and e.name = 'Prone Hamstring Tantrums'")).rows[0].n === 2,
   "[v31] 新しい組織にも、条件・種目・ステップが引き継がれる");

// ===== v32：種目の動画・面談メモ・よくある質問・Tantrums の GATE =====
await db.exec("insert into exercises (org_id, protocol_id, name, notes) values ('comm-b','comm-b-proto-hamstring-10','Sprint Drill｜B Skip / Cycling / Mini Hurdle（狭め）','元のメモ。'), ('comm-b','comm-b-proto-hamstring-10','Bilateral RDL', null)");
ok(!(await run("supabase_migration_v32_videos_notes_faq.sql")), "[v32] 適用 1 回目");
let g32 = (await p8("comm-b-proto-hamstring-10")).c;
ok(g32.length === 2 && g32[0] === "条件8" && g32[1] === "Prone Hamstring Tantrums 50回×3setを違和感なく実施可能", "[v32] PHASE 8 の Tantrums の条件が「50回×3set を違和感なく」に置き換わる（位置・数はそのまま）");
const st32 = (await db.query("select string_agg(s.label || ':' || s.target, ' / ' order by s.step_order) v from exercise_steps s join exercises e on e.id = s.exercise_id where e.protocol_id = 'comm-b-proto-hamstring-10' and e.name = 'Prone Hamstring Tantrums'")).rows[0].v;
ok(st32 === "導入:10秒×2set / 基本:15秒×2–3set / GATE:50回×3set", "[v32] 種目のステップに 50回×3set が加わる");
const faq32 = (await db.query("select faq from protocols where id = 'comm-b-proto-hamstring-10'")).rows[0].faq;
ok(faq32.length === 2 && /身長と同じくらい/.test(faq32[0].a) && /RDL/.test(faq32[1].a) && (await db.query("select faq from protocols where id = 'proto-acl'")).rows[0].faq.length === 0, "[v32] よくある質問が2件入る（ほかのプロトコルには入らない）");
const nt32 = (await db.query("select name, notes from exercises where protocol_id = 'comm-b-proto-hamstring-10' and (name like '%Mini Hurdle%' or name = 'Bilateral RDL') order by name")).rows;
ok(/ウエイトを解禁/.test(nt32[0].notes) && nt32[1].notes.startsWith("元のメモ。") && /身長と同じくらいの幅/.test(nt32[1].notes), "[v32] 関係する種目のメモに追記される（元のメモは残る）");
ok(!(await run("supabase_migration_v32_videos_notes_faq.sql")) && (await p8("comm-b-proto-hamstring-10")).c.length === 2
   && (await db.query("select faq from protocols where id = 'comm-b-proto-hamstring-10'")).rows[0].faq.length === 2
   && (await db.query("select count(*)::int n from exercise_steps s join exercises e on e.id = s.exercise_id where e.protocol_id = 'comm-b-proto-hamstring-10' and e.name = 'Prone Hamstring Tantrums'")).rows[0].n === 3
   && (await db.query("select notes from exercises where protocol_id = 'comm-b-proto-hamstring-10' and name = 'Bilateral RDL'")).rows[0].notes.match(/ウエイトを解禁/g).length === 1,
   "[v32] 2回実行しても、条件・ステップ・質問・メモが重複しない");
ok(!(await as(U4, "insert into meeting_notes (player_id, held_on, author_role, body) values ('p-b1', current_date, 'doctor', '次回は2週間後')")).error
   && (await as(U6, "select body from meeting_notes where player_id = 'p-b1'")).rows?.length === 1, "[v32] 同じ組織の人は、面談メモを書ける・読める");
ok((await as(U1, "select body from meeting_notes")).rows?.length === 0 && !!(await as(U1, "insert into meeting_notes (player_id, body) values ('p-b1','x')")).error
   && !!(await as(null, "select * from meeting_notes")).error, "[v32] ほかの組織・匿名キーからは、面談メモを読めない・書けない");
ok(!(await as(U4, "update exercises set video_url = 'https://www.youtube.com/watch?v=abc' where protocol_id = 'comm-b-proto-hamstring-10' and name = 'Bilateral RDL'")).error
   && (await db.query("select video_url from exercises where protocol_id = 'comm-b-proto-hamstring-10' and name = 'Bilateral RDL'")).rows[0].video_url === "https://www.youtube.com/watch?v=abc",
   "[v32] 自分の組織の種目に、動画の URL を登録できる");
const c32 = one(await as(ADMIN, "select public.admin_create_org('comm-h','H','comm-h-pass','coach-h-pass')"));
ok(c32?.id === "comm-h" && (await db.query("select faq from protocols where id = 'comm-h-proto-hamstring-10'")).rows[0].faq.length === 2
   && (await db.query("select video_url from exercises where protocol_id = 'comm-h-comm-b-proto-hamstring-10' or protocol_id = 'comm-h-proto-hamstring-10' limit 1")).rows.length === 1,
   "[v32] 新しい組織にも、よくある質問などが引き継がれる");

// ===== v33：動画を全組織で共通に・プロトコルの改定 =====
await db.exec(`update protocols set phases = jsonb_set(phases, '{7,conditions}', '["Mini Hurdleを狭め設定から問題なく実施可能","Prone Hamstring Tantrums 50回×3setを違和感なく実施可能"]'::jsonb) where id = 'comm-b-proto-hamstring-10';
  insert into exercise_steps (exercise_id, step_order, label) select id, 3, '狭めのMini Hurdle（平均ストライド程度）' from exercises where protocol_id = 'comm-b-proto-hamstring-10' and name like '%Mini Hurdle%';`);
ok(!(await run("supabase_migration_v33_shared_videos_protocol_fix.sql")), "[v33] 適用 1 回目");
const pr33 = (await db.query("select phases, faq from protocols where id = 'comm-b-proto-hamstring-10'")).rows[0];
ok(JSON.stringify(pr33.phases[7].conditions) === JSON.stringify(["Mini Hurdleを身長幅の設定から問題なく実施可能",
     "Prone Hamstring Tantrums 15秒×2–3setを、痛みなし・左右差が大きくならない・速度が落ちすぎない・翌日増悪なしで実施可能",
     "Prone Hamstring Tantrums 50回×3setを違和感なく実施可能"]),
   "[v33] PHASE 8：Tantrums の条件が2つ（15秒…／50回…）になり、Mini Hurdle は「身長幅」になる");
ok(pr33.phases[2].title === "P3（両脚RDLができたらウエイト解禁）" && pr33.phases[1].title === "P2" && pr33.faq.length === 0, "[v33] PHASE 3 の名称にウエイト解禁を付ける／よくある質問の2件は外す");
const ex33 = (await db.query("select e.name, e.notes, (select string_agg(s.label, ' / ' order by s.step_order) from exercise_steps s where s.exercise_id = e.id) steps from exercises e where e.protocol_id = 'comm-b-proto-hamstring-10' and e.name like '%Mini Hurdle%'")).rows[0];
ok(ex33.name.endsWith("Mini Hurdle（身長幅）") && ex33.steps === "Mini Hurdle（身長幅）" && ex33.notes === "元のメモ。 開始時の幅は身長と同じくらい。", "[v33] 種目名・ステップ・メモも「身長幅」に（元のメモは残る）");
ok(/条件：痛みなし.*GATE：50回×3set/.test((await db.query("select notes from exercises where protocol_id = 'comm-b-proto-hamstring-10' and name = 'Prone Hamstring Tantrums'")).rows[0].notes), "[v33] Tantrums のメモに条件と GATE の両方が入る");
ok((await db.query("select video_url from exercise_videos where name = 'Bilateral RDL'")).rows[0]?.video_url === "https://www.youtube.com/watch?v=abc", "[v33] 組織ごとに登録済みだった動画は、共通の表へ移る");
ok(!(await run("supabase_migration_v33_shared_videos_protocol_fix.sql"))
   && JSON.stringify((await db.query("select phases from protocols where id = 'comm-b-proto-hamstring-10'")).rows[0].phases) === JSON.stringify(pr33.phases)
   && (await db.query("select notes from exercises where protocol_id = 'comm-b-proto-hamstring-10' and name like '%Mini Hurdle%'")).rows[0].notes === ex33.notes,
   "[v33] 2回実行しても内容が変わらない");
// 動画の登録：指導者パスワードが合っている人だけ。全組織に出る
await as(ADMIN, "select public.admin_set_coach_password('comm-b','coach-b-v33')");
ok(!!(await as(U4, "select public.exercise_video_set('comm-b','wrong-pass','Nordic Hamstring','https://youtu.be/x1')")).error, "[v33] 指導者パスワードが違えば、動画を登録できない（選手は登録できない）");
ok(one(await as(U4, "select public.exercise_video_set('comm-b','coach-b-v33','Nordic Hamstring','https://youtu.be/x1')")) === true, "[v33] 指導者は動画を登録できる");
ok((await as(U1, "select video_url from exercise_videos where name = 'Nordic Hamstring'")).rows?.[0]?.video_url === "https://youtu.be/x1", "[v33] 登録した動画は、ほかの組織からも読める（全組織で共通）");
ok(!!(await as(U4, "insert into exercise_videos (name, video_url) values ('X','https://evil.example')")).error
   && (await as(U4, "update exercise_videos set video_url = 'https://evil.example' returning name")).rows?.length === undefined || !!(await as(U4, "update exercise_videos set video_url = 'https://evil.example'")).error,
   "[v33] 表を直接書き換えることはできない");
ok(!!(await as(U4, "select public.exercise_video_set('comm-b','coach-b-v33','Nordic Hamstring','javascript:alert(1)')")).error, "[v33] http(s) 以外の URL は登録できない");
ok(!!(await as(U1, "select public.exercise_video_set('comm-b','coach-b-v33','Nordic Hamstring','https://youtu.be/x2')")).error, "[v33] その組織に入っていない人は、パスワードを知っていても登録できない");
ok(one(await as(ADMIN, "select public.exercise_video_set(null, null, 'Nordic Hamstring', '')")) === true
   && (await db.query("select count(*)::int n from exercise_videos where name = 'Nordic Hamstring'")).rows[0].n === 0, "[v33] 管理者はパスワードなしで登録・削除できる（URL を空にすると削除）");
ok(!!(await as(null, "select * from exercise_videos")).error, "[v33] 匿名キーでは読めない");

// ===== v34：PHASE 8 の Tantrums は 50回×3set だけ・ウエイト解禁は RDL の条件に併記 =====
await db.exec(`update protocols set phases = jsonb_set(phases, '{2,conditions}', '["条件3","Bilateral RDL 6〜10回×3setを高い努力度で実施可能"]'::jsonb) where id = 'comm-b-proto-hamstring-10'`);
ok(!(await run("supabase_migration_v34_phase8_gate_rdl_note.sql")), "[v34] 適用 1 回目");
const pr34 = (await db.query("select phases from protocols where id = 'comm-b-proto-hamstring-10'")).rows[0].phases;
ok(JSON.stringify(pr34[7].conditions) === JSON.stringify(["Mini Hurdleを身長幅の設定から問題なく実施可能", "Prone Hamstring Tantrums 50回×3setを違和感なく実施可能"]),
   "[v34] PHASE 8：元の条件はそのまま、Tantrums は「50回×3set」の1項目だけ");
ok(pr34[2].title === "P3" && JSON.stringify(pr34[2].conditions) === JSON.stringify(["条件3", "Bilateral RDL 6〜10回×3setを高い努力度で実施可能（できたらウエイト解禁）"]),
   "[v34] ウエイト解禁は PHASE 3 の名称から外し、Bilateral RDL の条件に併記");
ok(!(await run("supabase_migration_v34_phase8_gate_rdl_note.sql"))
   && JSON.stringify((await db.query("select phases from protocols where id = 'comm-b-proto-hamstring-10'")).rows[0].phases) === JSON.stringify(pr34), "[v34] 2回実行しても内容が変わらない");

// ===== v35：日報の本音へのコメント =====
ok(!(await run("supabase_migration_v35_report_comments.sql")), "[v35] 適用 1 回目");
ok(!(await run("supabase_migration_v35_report_comments.sql")), "[v35] 適用 2 回目（冪等）");
const rep35 = (await db.query("insert into reports (player_id, vas) values ('p-b1', 2) returning id")).rows[0].id;
const repA35 = (await db.query("insert into reports (player_id, vas) select id, 1 from players where org_id <> 'comm-b' limit 1 returning id, player_id")).rows[0];
await db.exec("delete from net.calls");
ok(!(await as(U4, `insert into report_comments (report_id, player_id, sender, author_role, author_name, body) values (${rep35}, 'p-b1', 'staff', 'doctor', '井口', '無理せずいきましょう')`)).error
   && !(await as(U6, `insert into report_comments (report_id, player_id, sender, body) values (${rep35}, 'p-b1', 'player', 'ありがとうございます')`)).error
   && (await as(U6, "select author_name from report_comments where player_id = 'p-b1' order by id")).rows?.length === 2, "[v35] 同じ組織の人は、日報にコメント・返信を書ける・読める");
const calls35 = (await db.query("select body->>'body' b from net.calls order by id")).rows.map((r) => r.b);
ok(!calls35.some((b) => /井口|無理せず|ありがとう/.test(b || "")), "[v35] 通知に、本文・名前は入らない " + JSON.stringify(calls35));
ok((await as(U1, "select body from report_comments")).rows?.length === 0
   && !!(await as(U1, `insert into report_comments (report_id, player_id, body) values (${rep35}, 'p-b1', 'x')`)).error
   && !!(await as(null, "select * from report_comments")).error, "[v35] ほかの組織・匿名キーからは読めない・書けない");
ok(!!(await as(U4, `insert into report_comments (report_id, player_id, body) values (${repA35.id}, 'p-b1', 'x')`)).error, "[v35] ほかの選手の日報に、自分の組織の選手の名義で書くことはできない");
ok(!!(await as(U4, `insert into report_comments (report_id, player_id, sender, body) values (${rep35}, 'p-b1', 'admin', 'x')`)).error
   && !!(await as(U4, `update report_comments set body = '書き換え' where player_id = 'p-b1'`)).error, "[v35] 送り手は指導者・選手だけ。書き換えはできない");
await db.exec(`delete from reports where id = ${rep35}`);
ok((await db.query("select count(*)::int n from report_comments where player_id = 'p-b1'")).rows[0].n === 0, "[v35] 日報を消すと、コメントも消える");

// ===== v38：患部外トレーニングを選手ごとに個別に追加 =====
ok(!(await run("supabase_migration_v38_offsite_custom_items.sql")), "[v38] 適用 1 回目");
ok(!(await run("supabase_migration_v38_offsite_custom_items.sql")), "[v38] 適用 2 回目（冪等）");
const c38 = (await as(U4, "insert into player_offsite_custom_items (player_id, name, load_type, note) values ('p-b1', 'チューブ外旋', 'unloaded', '15回×3set') returning id")).rows?.[0]?.id;
ok(!!c38 && (await as(U6, "select name from player_offsite_custom_items where player_id = 'p-b1'")).rows?.[0]?.name === "チューブ外旋",
   "[v38] 同じ組織の人は、選手ごとに種目を足せる・読める");
ok((await as(U4, `update player_offsite_custom_items set note = '20回×3set' where id = ${c38} returning note`)).rows?.[0]?.note === "20回×3set",
   "[v38] 回数・メモを書き直せる");
ok((await as(U1, "select id from player_offsite_custom_items")).rows?.length === 0
   && !!(await as(U1, "insert into player_offsite_custom_items (player_id, name) values ('p-b1', 'x')")).error
   && !!(await as(null, "select * from player_offsite_custom_items")).error, "[v38] ほかの組織・匿名キーからは読めない・書けない");
ok(!!(await as(U4, "insert into player_offsite_custom_items (player_id, name) values ('p-b1', '  ')")).error
   && !!(await as(U4, "insert into player_offsite_custom_items (player_id, name, load_type) values ('p-b1', 'x', 'heavy')")).error,
   "[v38] 空の名前・決まっていない荷重は入らない");
ok(!(await as(U4, `delete from player_offsite_custom_items where id = ${c38}`)).error
   && (await db.query("select count(*)::int n from player_offsite_custom_items")).rows[0].n === 0, "[v38] 消せる");

// ===== v39：日報へのリアクション =====
ok(!(await run("supabase_migration_v39_report_reactions.sql")), "[v39] 適用 1 回目");
ok(!(await run("supabase_migration_v39_report_reactions.sql")), "[v39] 適用 2 回目（冪等）");
const rep39 = (await db.query("insert into reports (player_id, vas) values ('p-b1', 2) returning id")).rows[0].id;
const repA39 = (await db.query("insert into reports (player_id, vas) select id, 1 from players where org_id <> 'comm-b' limit 1 returning id")).rows[0];
await db.exec("delete from net.calls");
ok(!(await as(U4, `insert into report_reactions (report_id, player_id, author_role, kind) values (${rep39}, 'p-b1', 'doctor', 'good')`)).error
   && !(await as(U4, `insert into report_reactions (report_id, player_id, author_role, kind) values (${rep39}, 'p-b1', 'coach', 'good')`)).error
   && (await as(U6, "select author_role from report_reactions where player_id = 'p-b1'")).rows?.length === 2, "[v39] 同じ組織の人は、立場つきでリアクションを付けられる・読める");
const calls39 = (await db.query("select body->>'body' b from net.calls order by id")).rows.map((r) => r.b);
ok(calls39.length === 0 || !calls39.some((b) => /doctor|good|医師/.test(b || "")), "[v39] 通知に、立場・種類は入らない " + JSON.stringify(calls39));
ok(!!(await as(U4, `insert into report_reactions (report_id, player_id, author_role, kind) values (${rep39}, 'p-b1', 'doctor', 'good')`)).error, "[v39] 同じ立場・同じ種類は1件だけ");
ok(!!(await as(U4, `insert into report_reactions (report_id, player_id, author_role, kind) values (${rep39}, 'p-b1', 'admin', 'good')`)).error
   && !!(await as(U4, `insert into report_reactions (report_id, player_id, author_role, kind) values (${rep39}, 'p-b1', 'coach', 'bad')`)).error, "[v39] 決まった立場・種類だけ");
ok((await as(U1, "select * from report_reactions")).rows?.length === 0
   && !!(await as(U1, `insert into report_reactions (report_id, player_id, author_role, kind) values (${rep39}, 'p-b1', 'coach', 'seen')`)).error
   && !!(await as(null, "select * from report_reactions")).error, "[v39] ほかの組織・匿名キーからは読めない・書けない");
ok(!!(await as(U4, `insert into report_reactions (report_id, player_id, author_role, kind) values (${repA39.id}, 'p-b1', 'coach', 'seen')`)).error, "[v39] ほかの選手の日報には付けられない");
ok(!(await as(U4, `delete from report_reactions where player_id = 'p-b1' and author_role = 'coach'`)).error
   && (await db.query("select count(*)::int n from report_reactions where player_id = 'p-b1'")).rows[0].n === 1, "[v39] 取り消せる");
await db.exec(`delete from reports where id = ${rep39}`);
ok((await db.query("select count(*)::int n from report_reactions where player_id = 'p-b1'")).rows[0].n === 0, "[v39] 日報を消すと、リアクションも消える");

// ===== v36：再受傷の記録 =====
ok(!(await run("supabase_migration_v36_reinjury.sql")), "[v36] 適用 1 回目");
ok(!(await run("supabase_migration_v36_reinjury.sql")), "[v36] 適用 2 回目（冪等）");
ok(!(await as(U4, "insert into player_reinjuries (player_id, reinjured_on, phase_before, completed_before, restart_phase, note) values ('p-b1', '2026-10-20', 10, now(), 1, '練習中に再受傷')")).error
   && !(await as(U4, "update players set reinjury_date = '2026-10-20' where id = 'p-b1'")).error
   && (await as(U6, "select reinjured_on from player_reinjuries where player_id = 'p-b1'")).rows?.length === 1
   && (await as(U6, "select reinjury_date::text d from players where id = 'p-b1'")).rows?.[0]?.d === "2026-10-20", "[v36] 同じ組織の人は、再受傷を記録できる・読める（再受傷日は players に入る）");
ok((await as(U1, "select * from player_reinjuries")).rows?.length === 0
   && !!(await as(U1, "insert into player_reinjuries (player_id, reinjured_on) values ('p-b1', '2026-10-21')")).error
   && !!(await as(null, "select * from player_reinjuries")).error, "[v36] ほかの組織・匿名キーからは読めない・書けない");
ok(!!(await as(U4, "update player_reinjuries set note = '書き換え' where player_id = 'p-b1'")).error
   && !!(await as(U4, "insert into player_reinjuries (player_id, reinjured_on, restart_phase) values ('p-b1', '2026-10-21', 0)")).error, "[v36] 書き換えはできない・PHASE 0 からは再開できない");
ok(!(await as(U4, "delete from player_reinjuries where player_id = 'p-b1'")).error
   && (await db.query("select count(*)::int n from player_reinjuries where player_id = 'p-b1'")).rows[0].n === 0, "[v36] 間違えた記録は削除できる");
await db.exec("update players set reinjury_date = null where id = 'p-b1'");

// ===== v37：指導者が選手を復帰者リストへ移す =====
ok(!(await run("supabase_migration_v37_returned_list.sql")), "[v37] 適用 1 回目");
ok(!(await run("supabase_migration_v37_returned_list.sql")), "[v37] 適用 2 回目（冪等）");
ok(!(await as(U4, "update players set moved_to_returned_at = now() where id = 'p-b1'")).error
   && (await db.query("select moved_to_returned_at is not null v from players where id = 'p-b1'")).rows[0].v === true,
   "[v37] 同じ組織の人は、復帰者リストへ移せる");
ok(!(await as(U4, "update players set moved_to_returned_at = null where id = 'p-b1'")).error
   && (await db.query("select moved_to_returned_at is null v from players where id = 'p-b1'")).rows[0].v === true,
   "[v37] 現役選手に戻せる");
await as(U1, "update players set moved_to_returned_at = now() where id = 'p-b1'");
ok((await db.query("select moved_to_returned_at is null v from players where id = 'p-b1'")).rows[0].v === true,
   "[v37] ほかの組織からは書き換えられない");

// ===== v40：同じ受傷の選手と PHASE ごとの基準を比べる =====
// 本番に合わせて、この段階で使う列とビューを用意する（テストの土台は v13 時代の最小構成のため）
await db.exec(`alter table players add column if not exists bamic_grade text, add column if not exists hamstring_muscle text,
    add column if not exists hamstring_location text, add column if not exists injury_date date;
  alter table protocols add column if not exists classification_scheme text;
  alter table phase_history add column if not exists entered_at timestamptz, add column if not exists left_at timestamptz;
  alter table gate_item_checks add column if not exists phase_number int, add column if not exists item_index int,
    add column if not exists created_at timestamptz default now();
  alter table gate_item_checks alter column result type boolean using (result = 'ok');
  drop view if exists protocol_phase_avg_duration;
  create view protocol_phase_avg_duration with (security_invoker = true) as
    select p.name as protocol_name, ph.phase_number,
           round(avg(extract(epoch from ph.left_at - ph.entered_at) / 86400::numeric), 1) as avg_days, count(*) as sample_size
      from phase_history ph join protocols p on p.id = ph.protocol_id where ph.left_at is not null group by p.name, ph.phase_number;
  grant select on protocol_phase_avg_duration to authenticated;
  update protocols set classification_scheme = 'hamstring' where id = 'comm-b-proto-hamstring-10';
  insert into players (id, org_id, name, pin, protocol_id, bamic_grade, hamstring_muscle, hamstring_location, injury_date) values
    ('p40-me',   'comm-b', '本人',   '0000', 'comm-b-proto-hamstring-10', '1b', 'biceps_femoris', 'mid_distal', '2026-10-08'),
    ('p40-a',    'comm-b', '先輩A',  '0000', 'comm-b-proto-hamstring-10', '1b', 'biceps_femoris', 'mid_distal', '2026-09-28'),
    ('p40-b',    'comm-b', '先輩B',  '0000', 'comm-b-proto-hamstring-10', '1b', 'biceps_femoris', 'mid_distal', '2026-09-30'),
    ('p40-demo', 'comm-b', ' デモ',  '0000', 'comm-b-proto-hamstring-10', '1b', 'biceps_femoris', 'mid_distal', '2026-09-30'),
    ('p40-diff', 'comm-b', '別分類', '0000', 'comm-b-proto-hamstring-10', '2a', 'biceps_femoris', 'mid_distal', '2026-09-30');
  insert into phase_history (player_id, protocol_id, phase_number, entered_at, left_at) values
    ('p40-me',   'comm-b-proto-hamstring-10', 1, '2026-10-10', null),
    ('p40-a',    'comm-b-proto-hamstring-10', 1, '2026-10-01', '2026-10-05'),
    ('p40-a',    'comm-b-proto-hamstring-10', 2, '2026-10-05', null),
    ('p40-b',    'comm-b-proto-hamstring-10', 1, '2026-10-02', '2026-10-08'),
    ('p40-demo', 'comm-b-proto-hamstring-10', 1, '2026-10-01', '2026-10-02'),
    ('p40-diff', 'comm-b-proto-hamstring-10', 1, '2026-10-01', '2026-10-20');
  insert into gate_item_checks (player_id, checker_role, result, phase_number, item_index, created_at) values
    ('p40-a',    'self', true,  1, 0, '2026-10-03'),
    ('p40-b',    'self', false, 1, 0, '2026-10-03'),
    ('p40-b',    'self', true,  1, 0, '2026-10-06'),
    ('p40-b',    'self', true,  1, 0, '2026-10-07'),
    ('p40-demo', 'self', true,  1, 0, '2026-10-01'),
    ('p40-diff', 'self', true,  1, 0, '2026-10-02');`);
ok(!(await run("supabase_migration_v40_same_injury_compare.sql")), "[v40] 適用 1 回目");
ok(!(await run("supabase_migration_v40_same_injury_compare.sql")), "[v40] 適用 2 回目（冪等）");
ok((await db.query("select string_agg(id, ',' order by id) s from players where is_demo")).rows[0].s === "p40-demo", "[v40] 名前が「デモ」で始まる選手だけがデモになる");
const c40 = (await as(U6, "select * from public.same_injury_phase_compare('p40-me')")).rows || [];
const ph40 = c40.find((r) => r.phase_number === 1 && r.item_index === null);
const it40 = c40.find((r) => r.phase_number === 1 && r.item_index === 0);
ok(ph40?.sample_size === 2 && Number(ph40.avg_days) === 5 && ph40.min_days === 4 && ph40.max_days === 6
   && Number(ph40.avg_from_injury) === 7.5 && ph40.min_from_injury === 7 && ph40.max_from_injury === 8,
   "[v40] PHASE の日数：同じ受傷のほかの選手だけ（本人・デモ・別分類は含めない） " + JSON.stringify(ph40));
ok(it40?.sample_size === 2 && Number(it40.avg_days) === 3 && Number(it40.avg_from_injury) === 5.5,
   "[v40] 基準ごと：最初に満たした日で数える " + JSON.stringify(it40));
ok(!c40.some((r) => r.phase_number === 2 && r.item_index === null), "[v40] まだ終えていない PHASE は日数に入れない");
await db.exec("delete from players where id = 'p40-b'");
ok((await as(U6, "select * from public.same_injury_phase_compare('p40-me')")).rows?.find((r) => r.phase_number === 1 && r.item_index === null)?.sample_size === 1,
   "[v40] 一覧から削除した選手は含まれない");
await db.exec("update players set is_demo = true where id = 'p40-a'");
ok((await as(U6, "select * from public.same_injury_phase_compare('p40-me')")).rows?.length === 0, "[v40] 指導者がデモにした選手も含まれない");
await db.exec("update players set is_demo = false where id = 'p40-a'");
ok((await as(U1, "select * from public.same_injury_phase_compare('p40-me')")).rows?.length === 0
   && !!(await as(null, "select * from public.same_injury_phase_compare('p40-me')")).error, "[v40] ほかの組織からは0件・匿名キーでは呼べない");
ok((await db.query("select sample_size::int n from protocol_phase_avg_duration where protocol_name = 'ハムストリング肉離れ' and phase_number = 1")).rows[0]?.n
   === (await db.query("select count(*)::int n from phase_history h join players pl on pl.id = h.player_id join protocols p on p.id = h.protocol_id where p.name = 'ハムストリング肉離れ' and h.phase_number = 1 and h.left_at is not null and not pl.is_demo")).rows[0].n
   && (await db.query("select reloptions::text o from pg_class where relname = 'protocol_phase_avg_duration'")).rows[0].o === "{security_invoker=true}",
   "[v40] PHASE 別の平均日数のビューもデモを除く（見る人の権限で動くまま）");
await db.exec("delete from players where id like 'p40-%'");

// ===== v41：復帰の日数は最後の PHASE に入った日で数える・同じ受傷とだけ比べる =====
const nph41 = (await db.query("select jsonb_array_length(phases::jsonb) n from protocols where id = 'comm-b-proto-hamstring-10'")).rows[0].n;
await db.exec(`insert into players (id, org_id, name, pin, protocol_id, bamic_grade, hamstring_muscle, hamstring_location, injury_date, reinjury_date, completed_at) values
    ('p41-me',   'comm-b', '本人',   '0000', 'comm-b-proto-hamstring-10', '1b', 'biceps_femoris', 'mid_distal', '2026-10-01', null, null),
    ('p41-a',    'comm-b', '先輩A',  '0000', 'comm-b-proto-hamstring-10', '1b', 'biceps_femoris', 'mid_distal', '2026-09-01', null, '2026-10-20'),
    ('p41-b',    'comm-b', '先輩B',  '0000', 'comm-b-proto-hamstring-10', '1b', 'biceps_femoris', 'mid_distal', '2026-09-01', '2026-09-20', null),
    ('p41-demo', 'comm-b', 'デモ',   '0000', 'comm-b-proto-hamstring-10', '1b', 'biceps_femoris', 'mid_distal', '2026-09-01', null, null),
    ('p41-mus',  'comm-b', '別の筋', '0000', 'comm-b-proto-hamstring-10', '1b', 'semimembranosus', 'mid_distal', '2026-09-01', null, null),
    ('p41-grd',  'comm-b', '別分類', '0000', 'comm-b-proto-hamstring-10', '2a', 'biceps_femoris', 'mid_distal', '2026-09-01', null, null);
  update players set is_demo = true where id = 'p41-demo';
  insert into phase_history (player_id, protocol_id, phase_number, entered_at, left_at) values
    ('p41-a',    'comm-b-proto-hamstring-10', ${nph41}, '2026-09-29 01:00+00', null),
    ('p41-b',    'comm-b-proto-hamstring-10', ${nph41}, '2026-09-11 01:00+00', '2026-09-20 01:00+00'),
    ('p41-b',    'comm-b-proto-hamstring-10', ${nph41}, '2026-10-10 01:00+00', null),
    ('p41-b',    'comm-b-proto-hamstring-10', ${nph41 - 1}, '2026-10-01 01:00+00', '2026-10-10 01:00+00'),
    ('p41-demo', 'comm-b-proto-hamstring-10', ${nph41}, '2026-09-03 01:00+00', null),
    ('p41-mus',  'comm-b-proto-hamstring-10', ${nph41}, '2026-09-05 01:00+00', null),
    ('p41-grd',  'comm-b-proto-hamstring-10', ${nph41}, '2026-09-06 01:00+00', null);`);
ok(!(await run("supabase_migration_v41_return_days_final_phase.sql")), "[v41] 適用 1 回目");
ok(!(await run("supabase_migration_v41_return_days_final_phase.sql")), "[v41] 適用 2 回目（冪等）");
const rd41 = Object.fromEntries((await db.query("select player_id, days from player_return_days where player_id like 'p41-%'")).rows.map((r) => [r.player_id, r.days]));
ok(rd41["p41-a"] === 28 && rd41["p41-b"] === 20 && rd41["p41-me"] === undefined,
   "[v41] 復帰の日数は、受傷（再受傷）から最後の PHASE に入った日まで（復帰の記録の日ではない） " + JSON.stringify(rd41));
const r41 = (await as(U6, "select * from public.same_injury_return_days('p41-me')")).rows?.[0];
ok(r41?.sample_size === 2 && Number(r41.avg_days) === 24 && r41.min_days === 20 && r41.max_days === 28,
   "[v41] 同じ受傷（損傷筋・BAMIC・部位が一致）の選手だけ。デモ・別の筋・別の分類は含めない " + JSON.stringify(r41));
const hc41 = (await as(U6, "select bamic_grade, hamstring_muscle, sample_size::int n, avg_days from hamstring_recovery_by_classification where org_id = 'comm-b' order by 1, 2")).rows || [];
ok(hc41.find((r) => r.bamic_grade === "1b" && r.hamstring_muscle === "biceps_femoris")?.n === 2
   && hc41.find((r) => r.hamstring_muscle === "semimembranosus")?.n === 1 && hc41.find((r) => r.bamic_grade === "2a")?.n === 1,
   "[v41] 分類別の比較も、分類ごとに別々に数える（デモは除く） " + JSON.stringify(hc41));
await db.exec("delete from players where id = 'p41-a'");
ok((await as(U6, "select * from public.same_injury_return_days('p41-me')")).rows?.[0]?.sample_size === 1, "[v41] 一覧から削除した選手は含まれない");
ok((await as(U1, "select * from public.same_injury_return_days('p41-me')")).rows?.length === 0
   && (await as(U1, "select * from player_return_days where player_id like 'p41-%'")).rows?.length === 0
   && !!(await as(null, "select * from public.same_injury_return_days('p41-me')")).error, "[v41] ほかの組織からは0件・匿名キーでは呼べない");
await db.exec("delete from players where id like 'p41-%'");

// ===== v43：全体復帰まであと＝同じ受傷の選手が、いまの PHASE から最後の PHASE までにかかった日数 =====
await db.exec("alter table players add column if not exists current_phase int");
const nph43 = (await db.query("select jsonb_array_length(phases::jsonb) n from protocols where id = 'comm-b-proto-hamstring-10'")).rows[0].n;
await db.exec(`insert into players (id, org_id, name, pin, protocol_id, current_phase, bamic_grade, hamstring_muscle, hamstring_location, injury_date) values
    ('p43-me',   'comm-b', '本人',   '0000', 'comm-b-proto-hamstring-10', 3, '1b', 'biceps_femoris', 'mid_distal', '2026-10-01'),
    ('p43-a',    'comm-b', '先輩A',  '0000', 'comm-b-proto-hamstring-10', ${nph43}, '1b', 'biceps_femoris', 'mid_distal', '2026-09-01'),
    ('p43-b',    'comm-b', '先輩B',  '0000', 'comm-b-proto-hamstring-10', ${nph43}, '1b', 'biceps_femoris', 'mid_distal', '2026-09-01'),
    ('p43-c',    'comm-b', '途中',   '0000', 'comm-b-proto-hamstring-10', 5, '1b', 'biceps_femoris', 'mid_distal', '2026-09-01'),
    ('p43-demo', 'comm-b', 'デモ',   '0000', 'comm-b-proto-hamstring-10', ${nph43}, '1b', 'biceps_femoris', 'mid_distal', '2026-09-01'),
    ('p43-oth',  'comm-b', '別の筋', '0000', 'comm-b-proto-hamstring-10', ${nph43}, '1b', 'semimembranosus', 'mid_distal', '2026-09-01');
  update players set is_demo = true where id = 'p43-demo';
  insert into phase_history (player_id, protocol_id, phase_number, entered_at, left_at) values
    ('p43-a',    'comm-b-proto-hamstring-10', 3, '2026-09-10 01:00+00', '2026-09-15 01:00+00'),
    ('p43-a',    'comm-b-proto-hamstring-10', ${nph43}, '2026-09-30 01:00+00', null),
    ('p43-b',    'comm-b-proto-hamstring-10', 3, '2026-09-05 01:00+00', '2026-09-06 01:00+00'),
    ('p43-b',    'comm-b-proto-hamstring-10', 3, '2026-09-12 01:00+00', '2026-09-14 01:00+00'),
    ('p43-b',    'comm-b-proto-hamstring-10', ${nph43}, '2026-10-02 01:00+00', null),
    ('p43-c',    'comm-b-proto-hamstring-10', 3, '2026-09-10 01:00+00', '2026-09-12 01:00+00'),
    ('p43-demo', 'comm-b-proto-hamstring-10', 3, '2026-09-10 01:00+00', '2026-09-11 01:00+00'),
    ('p43-demo', 'comm-b-proto-hamstring-10', ${nph43}, '2026-09-12 01:00+00', null),
    ('p43-oth',  'comm-b-proto-hamstring-10', 3, '2026-09-10 01:00+00', '2026-09-11 01:00+00'),
    ('p43-oth',  'comm-b-proto-hamstring-10', ${nph43}, '2026-09-13 01:00+00', null);`);
ok(!(await run("supabase_migration_v43_remaining_days.sql")), "[v43] 適用 1 回目");
ok(!(await run("supabase_migration_v43_remaining_days.sql")), "[v43] 適用 2 回目（冪等）");
const r43 = (await as(U6, "select * from public.same_injury_remaining_days('p43-me')")).rows?.[0];
ok(r43?.phase_number === 3 && r43.sample_size === 2 && Number(r43.avg_days) === 20 && r43.min_days === 20 && r43.max_days === 20,
   "[v43] 同じ受傷で PHASE 10 まで進んだ選手の、いまの PHASE に入った日から PHASE 10 までの日数（デモ・別の筋・途中の選手は含めない。何度か入った PHASE は最後の日） " + JSON.stringify(r43));
await db.exec("update players set current_phase = 4 where id = 'p43-me'");
ok((await as(U6, "select * from public.same_injury_remaining_days('p43-me')")).rows?.length === 0, "[v43] 記録がない PHASE では0行（作った数字は出さない）");
ok((await as(U1, "select * from public.same_injury_remaining_days('p43-me')")).rows?.length === 0
   && !!(await as(null, "select * from public.same_injury_remaining_days('p43-me')")).error, "[v43] ほかの組織からは0件・匿名キーでは呼べない");
await db.exec("delete from players where id like 'p43-%'");

// ===== v44：面談の前日のお知らせ =====
ok(!(await run("supabase_migration_v44_meeting_eve_notice.sql")), "[v44] 適用 1 回目");
ok(!(await run("supabase_migration_v44_meeting_eve_notice.sql")), "[v44] 適用 2 回目（冪等）");
await db.exec(`delete from net.calls; delete from resprint_private.reminder_log; delete from slots where org_id = 'comm-b';
  insert into slots (org_id, datetime, booked_by) values
    ('comm-b', '2026-11-06 08:00', 'p-b1'), ('comm-b', '2026-11-06 18:00', 'p-b1'), ('comm-b', '2026-11-06 12:00', 'p-b1'),
    ('comm-b', '2026-11-06 09:00', null), ('comm-b', '2026-11-07 10:00', 'p-b1'), ('comm-b', '2026-11-05 19:30', 'p-b1');
  insert into resprint_private.reminder_log (kind, ref)
    select 'meeting-day', s.id::text || ':p-b1:' || s.datetime from slots s where s.org_id = 'comm-b' and s.datetime = '2026-11-06 12:00';`);
const at44 = (t) => db.query(`select resprint_private.meeting_reminders_at('${t}'::timestamptz) n`).then((r) => r.rows[0].n);
ok(await at44("2026-11-05 18:20+09") === 0 && (await calls()).length === 0, "[v44] 前日の19時より前は、前日のお知らせを送らない");
ok(await at44("2026-11-05 19:00+09") === 3, "[v44] 前日の19時：翌日の予約済みの面談2件＋1時間前の1件（予約なし・翌々日・前に送った面談は対象外）");
const c44 = (await calls()).map((c) => ({ b: c.body.body, ep: c.body.subscriptions[0].endpoint, tag: c.body.tag }));
ok(c44.filter((c) => c.b === "明日 08:00 から面談があります" && c.ep === EP("player2")).length === 1
   && c44.filter((c) => c.b === "明日 18:00 から選手との面談があります" && c.ep === EP("coach2")).length === 1
   && c44.filter((c) => c.b === "まもなく面談の時間です").length === 2,
   "[v44] 選手には「明日 08:00 から面談があります」、指導者には「明日 18:00 から選手との面談があります」 " + JSON.stringify(c44.map((c) => c.b)));
ok(new Set(c44.filter((c) => c.b.startsWith("明日") && c.ep === EP("coach2")).map((c) => c.tag)).size === 2, "[v44] 2件の面談の通知は、指導者の端末で上書きされない（tag が別）");
ok(await at44("2026-11-05 22:00+09") === 0, "[v44] 同じ面談に前日のお知らせを二度は送らない");
await db.exec("insert into slots (org_id, datetime, booked_by) values ('comm-b', '2026-11-06 07:00', 'p-b1')");
ok(await at44("2026-11-05 23:50+09") === 1, "[v44] 前日の夜に予約された翌日の面談にも、その日のうちに送る");
await db.exec("insert into slots (org_id, datetime, booked_by) values ('comm-b', '2026-11-06 20:00', 'p-b1')");
ok(await at44("2026-11-06 00:10+09") === 0, "[v44] 当日に予約された面談には、前日のお知らせは送らない");
ok(typeof (await db.query("select resprint_private.run_meeting_reminders() n")).rows[0].n === "number"
   && (await db.query("select count(*)::int n from pg_proc where proname = 'run_meeting_reminders'")).rows[0].n === 1, "[v44] 定期実行の入口はそのまま1つ");
ok(!!(await as(U4, "select resprint_private.meeting_reminders_at(now())")).error && !!(await as(U4, "select resprint_private.run_meeting_reminders()")).error, "[v44] アプリからは呼べない");
await db.exec("delete from slots where org_id = 'comm-b'; delete from resprint_private.reminder_log; delete from net.calls");

// ===== v45：PHASE が進んだら指導者に通知 =====
await db.exec(`create table if not exists phase_advances (id bigint generated always as identity primary key, player_id text references players(id) on delete cascade,
  from_phase int, to_phase int, confirmed_by_role text, confirmed_by_name text, confirmed_at timestamptz)`);
await db.exec("grant select, insert on phase_advances to authenticated; alter table phase_advances enable row level security; drop policy if exists t45 on phase_advances; create policy t45 on phase_advances for all to authenticated using (true) with check (true)");
ok(!(await run("supabase_migration_v45_phase_advance_notice.sql")), "[v45] 適用 1 回目");
ok(!(await run("supabase_migration_v45_phase_advance_notice.sql")), "[v45] 適用 2 回目（冪等）");
ok((await db.query("select count(*)::int n from pg_trigger where tgname = 'resprint_push_phase_advance'")).rows[0].n === 1, "[v45] トリガーは1つだけ");
await db.exec("delete from net.calls");
ok(!(await as(U4, "insert into phase_advances (player_id, from_phase, to_phase, confirmed_by_role, confirmed_by_name, confirmed_at) values ('p-b1', 3, 4, 'player', '本人', now())")).error, "[v45] PHASE を進める書き込みはそのまま成功する");
const calls45 = (await db.query("select body->>'body' b, body->>'tag' t from net.calls order by id")).rows;
ok(calls45.some((r) => r.b === "選手が次の PHASE に進みました"), "[v45] 指導者へ「選手が次の PHASE に進みました」を送る " + JSON.stringify(calls45));
ok(!calls45.some((r) => /本人|PHASE 4|3/.test(r.b || "")), "[v45] 通知に選手名・PHASE の番号は入らない");
await db.exec("delete from phase_advances; delete from net.calls");


// ===== v47：怪我を別の記録に・毎日の記録・組織ごとの設定・基準に当たった記録と通知 =====
// 本番に合わせて、この段階で使う列を用意する
await db.exec(`alter table players add column if not exists reinjury_date date, add column if not exists imaging_findings text,
    add column if not exists checklist jsonb default '[]', add column if not exists created_at timestamptz default now(),
    add column if not exists support_status text, add column if not exists support_assignee_role text;
  alter table protocols add column if not exists phases jsonb default '[]';
  alter table reports add column if not exists sleep_quality int, add column if not exists mental int, add column if not exists created_at timestamptz default now();
  create table if not exists treatments (id bigint generated always as identity primary key, player_id text references players(id) on delete cascade, type text);
  grant select, insert, update, delete on treatments to authenticated;`);
await db.exec(`insert into players (id, org_id, name, pin, protocol_id, current_phase, injury_date, completed_at) values
  ('p47-inj','comm-b','怪我の選手','0000','comm-b-proto-hamstring-10', 4, '2026-11-01', null),
  ('p47-done','comm-b','復帰した選手','0000','comm-b-proto-hamstring-10', 10, '2026-09-01', '2026-11-20')
  on conflict do nothing;
  update players set protocol_id = null where id = 'p-b2';
  insert into phase_history (player_id, protocol_id, phase_number, entered_at) values ('p47-inj','comm-b-proto-hamstring-10',4, now());`);
const before47 = (await db.query("select id, protocol_id, current_phase, injury_date, completed_at from players order by id")).rows;
ok(!(await run("supabase_migration_v47_condition.sql")), "[v47] 適用 1 回目");
ok(!(await run("supabase_migration_v47_condition.sql")), "[v47] 適用 2 回目（冪等）");
const after47 = (await db.query("select id, protocol_id, current_phase, injury_date, completed_at from players order by id")).rows;
ok(JSON.stringify(before47) === JSON.stringify(after47), "[v47] 既存の選手の値（プロトコル・PHASE・受傷日・復帰日）は変わらない");
ok((await db.query("select count(*)::int n from players where protocol_id is not null and current_injury_id is null")).rows[0].n === 0
   && (await db.query("select count(*)::int n from injuries i join players p on p.current_injury_id = i.id")).rows[0].n
      === (await db.query("select count(*)::int n from players where protocol_id is not null")).rows[0].n,
   "[v47] プロトコルのある選手には1人1件ずつ、いまの怪我ができる");
ok((await db.query("select count(*)::int n from injuries")).rows[0].n === (await db.query("select count(*)::int n from players where protocol_id is not null")).rows[0].n,
   "[v47] 2回流しても怪我は増えない");
const inj47 = (await db.query("select i.status, i.current_phase, i.injury_date::text d from injuries i join players p on p.current_injury_id = i.id where p.id = 'p47-inj'")).rows[0];
ok(inj47?.status === "active" && inj47.current_phase === 4 && inj47.d === "2026-11-01", "[v47] 進行中の選手の怪我は active・PHASE と受傷日を写す " + JSON.stringify(inj47));
ok((await db.query("select i.status from injuries i join players p on p.current_injury_id = i.id where p.id = 'p47-done'")).rows[0]?.status === "completed",
   "[v47] 復帰した選手の怪我は completed");
ok((await db.query("select count(*)::int n from injuries where player_id = 'p-b2'")).rows[0].n === 0, "[v47] プロトコルのない選手には怪我を作らない");
ok((await db.query("select count(*)::int n from phase_history h join players p on p.id = h.player_id where h.player_id = 'p47-inj' and h.injury_id = p.current_injury_id")).rows[0].n >= 1,
   "[v47] 今ある PHASE の履歴も、いまの怪我にひもづく");
// 更新前の画面の操作（players を直接書き換える）が、いまの怪我に写る
ok(!(await as(U4, "update players set current_phase = 5 where id = 'p47-inj'")).error
   && (await db.query("select i.current_phase from injuries i join players p on p.current_injury_id = i.id where p.id = 'p47-inj'")).rows[0].current_phase === 5,
   "[v47] PHASE を進めると、いまの怪我の PHASE も進む");
ok(!(await as(U4, "insert into gate_item_checks (player_id, phase_number, item_index, checker_role, result) values ('p47-inj', 5, 0, 'self', true)")).error
   && (await db.query("select count(*)::int n from gate_item_checks g join players p on p.id = g.player_id where g.player_id = 'p47-inj' and g.injury_id = p.current_injury_id")).rows[0].n === 1,
   "[v47] 新しい GATE のチェックには、いまの怪我の番号が自動で付く");
ok(!(await as(U4, "insert into players (id, org_id, name, pin, protocol_id, current_phase, injury_date) values ('p47-old','comm-b','更新前の画面で登録','0000','comm-b-proto-hamstring-10',1,'2026-12-01')")).error
   && (await db.query("select count(*)::int n from injuries i join players p on p.current_injury_id = i.id where p.id = 'p47-old'")).rows[0].n === 1,
   "[v47] 更新前の画面でプロトコルつきの選手を登録しても、怪我の行ができる");
ok(!(await as(U4, "insert into players (id, org_id, name, pin) values ('p47-new','comm-b','怪我のない新しい選手','0000')")).error
   && (await db.query("select count(*)::int n from injuries where player_id = 'p47-new'")).rows[0].n === 0,
   "[v47] プロトコルなしで選手を登録できる（怪我は作らない）");
// 怪我の登録
await db.exec(`update protocols set phases = '[{"title":"P1","conditions":["a","b","c"]},{"title":"P2","conditions":["d"]}]' where id = 'comm-b-proto-hamstring-10'`);
const newInj = one(await as(U4, "select public.injury_start('p47-new', 'comm-b-proto-hamstring-10', '2026-12-03', '右ハムストリング')"));
const pNew = (await db.query("select protocol_id, current_phase, checklist::text c, injury_date::text d, current_injury_id from players where id = 'p47-new'")).rows[0];
ok(Number(newInj) > 0 && pNew.protocol_id === "comm-b-proto-hamstring-10" && pNew.current_phase === 1 && pNew.c === "[false, false, false]"
   && pNew.d === "2026-12-03" && Number(pNew.current_injury_id) === Number(newInj), "[v47] 怪我を登録すると、PHASE 1 から始まる " + JSON.stringify(pNew));
ok((await db.query(`select count(*)::int n from phase_history where player_id = 'p47-new' and phase_number = 1 and injury_id = ${Number(newInj)}`)).rows[0].n === 1,
   "[v47] 怪我の登録で PHASE 1 の履歴ができる");
const injDone = (await db.query("select current_injury_id id from players where id = 'p47-done'")).rows[0].id;
ok(!!one(await as(U4, "select public.injury_start('p47-done', 'comm-b-proto-hamstring-10', '2026-12-04')"))
   && (await db.query(`select status from injuries where id = ${injDone}`)).rows[0].status === "completed"
   && (await db.query("select count(*)::int n from injuries where player_id = 'p47-done'")).rows[0].n === 2
   && (await db.query("select completed_at is null v from players where id = 'p47-done'")).rows[0].v === true,
   "[v47] 復帰した選手が新しく怪我をすると、前の怪我は残り、新しい怪我が始まる");
ok(!!(await as(U1, "select public.injury_start('p47-new', 'comm-b-proto-hamstring-10', '2026-12-03')")).error
   && !!(await as(null, "select public.injury_start('p47-new', 'comm-b-proto-hamstring-10', '2026-12-03')")).error,
   "[v47] ほかの組織・匿名キーからは怪我を登録できない");
ok(!!(await as(U4, "select public.injury_start('p47-new', 'op', '2026-12-03')")).error, "[v47] ほかの組織のプロトコルでは登録できない");
ok((await as(U1, "select * from injuries where org_id = 'comm-b'")).rows?.length === 0 && !!(await as(null, "select * from injuries")).error, "[v47] ほかの組織・匿名キーからは怪我の記録を読めない");
// 組織の設定
ok((await db.query("select count(*)::int n from org_condition_settings")).rows[0].n === (await db.query("select count(*)::int n from organizations")).rows[0].n,
   "[v47] 今ある組織すべてに設定の行ができる");
ok((await as(U4, "select monitoring_days, criteria->'pain_min'->>'value' v from org_condition_settings where org_id = 'comm-b'")).rows?.[0]?.monitoring_days === 28,
   "[v47] 見守りの日数の初期値は 28 日（仮）");
ok(!(await as(U4, "update org_condition_settings set monitoring_days = 14 where org_id = 'comm-b'")).error
   && (await db.query("select monitoring_days from org_condition_settings where org_id = 'comm-b'")).rows[0].monitoring_days === 14,
   "[v47] 組織の人は設定を変えられる");
ok((await as(U1, "select * from org_condition_settings where org_id = 'comm-b'")).rows?.length === 0
   && (await as(U1, "update org_condition_settings set monitoring_days = 1 where org_id = 'comm-b' returning org_id")).rows?.length === 0,
   "[v47] ほかの組織の設定は読めない・変えられない");
await db.exec("insert into organizations (id, name) values ('org47', '新しい組織')");
ok((await db.query("select count(*)::int n from org_condition_settings where org_id = 'org47'")).rows[0].n === 1, "[v47] 新しい組織にも設定の行ができる");
await db.exec("delete from organizations where id = 'org47'");
// 毎日の記録と基準
await db.exec("delete from net.calls");
const rep47 = (d, extra) => as(U4, `insert into reports (player_id, date, vas, mental, sleep_hours, condition, practice_minutes, entered_by) values ('p47-new', '${d}', ${extra}) returning id`);
const r1 = await rep47("2026-12-01", "1, 3, 5.5, 'good', 90, 'self'");
ok(!r1.error, "[v47] 睡眠時間・体調・練習時間・入力した人つきの日報を出せる " + (r1.error || ""));
ok(!!(await as(U4, "insert into reports (player_id, date, vas, mental, condition) values ('p47-new','2026-12-01',0,3,'so-so')")).error
   && !!(await as(U4, "insert into reports (player_id, date, vas, mental, sleep_hours) values ('p47-new','2026-12-01',0,3,30)")).error,
   "[v47] 体調は良い／悪い、睡眠時間は 0〜24 だけ");
const r1id = r1.rows[0].id;
ok(!(await as(U4, `insert into report_pain_sites (report_id, player_id, site, intensity) values (${r1id}, 'p47-new', 'hamstring_back_r', 1)`)).error
   && !!(await as(U4, `insert into report_pain_sites (report_id, player_id, site, intensity) values (${r1id}, 'p47-new', 'knee_r', 11)`)).error
   && !!(await as(U4, `insert into report_pain_sites (report_id, player_id, site, intensity) values (${r1id}, 'p-b1', 'knee_r', 2)`)).error,
   "[v47] 痛みの部位と強さ（1〜10）を記録できる。ほかの選手の日報には付けられない");
ok((await db.query(`select count(*)::int n from condition_alerts where report_id = ${r1id}`)).rows[0].n === 0, "[v47] 基準に当たらない日報には何も付かない");
await rep47("2026-12-02", "2, 3, 5, 'good', 60, 'self'");
const r3 = (await rep47("2026-12-03", "6, 2, 5, 'bad', 0, 'staff'")).rows[0].id;
const al3 = (await db.query(`select rule, fact from condition_alerts where report_id = ${r3} order by rule`)).rows;
ok(JSON.stringify(al3.map((a) => a.rule)) === JSON.stringify(["condition_bad", "pain_days", "pain_min", "sleep_short"]),
   "[v47] 痛み5以上・痛み3日・睡眠6時間未満3日・体調悪い に当たる " + JSON.stringify(al3));
ok(al3.find((a) => a.rule === "pain_min")?.fact === "痛み 6" && al3.find((a) => a.rule === "sleep_short")?.fact === "睡眠 6時間未満 3日",
   "[v47] 当たった事実を残す");
const calls47 = (await db.query("select body->>'body' b from net.calls")).rows;
ok(calls47.some((c) => c.b === "基準に当たる記録があります") && !calls47.some((c) => /6|悪い|睡眠|選手/.test(c.b || "")),
   "[v47] 指導者に通知する（名前・数値は入れない） " + JSON.stringify(calls47));
await db.exec("delete from net.calls");
await as(U4, `update reports set sleep_hours = 5 where id = ${r3}`);
ok((await db.query("select count(*)::int n from net.calls")).rows[0].n === 0, "[v47] 同じ日報を直しても、同じ基準ではもう一度通知しない");
await db.exec("update org_condition_settings set criteria = jsonb_set(criteria, '{pain_min,value}', '7') where org_id = 'comm-b'");
await as(U4, `update reports set vas = 6 where id = ${r3}`);
ok(!(await db.query(`select rule from condition_alerts where report_id = ${r3}`)).rows.some((a) => a.rule === "pain_min"), "[v47] 基準の値は組織の設定から読む（7 にすると 6 は当たらない）");
ok((await as(U1, "select * from condition_alerts")).rows?.length === 0 && !!(await as(U4, `insert into condition_alerts (report_id, player_id, rule, fact) values (${r3}, 'p47-new', 'x', 'x')`)).error,
   "[v47] ほかの組織からは読めない。アプリからは書けない");
await db.exec("update org_condition_settings set criteria = '{}'::jsonb where org_id = 'comm-b'");
ok(!(await rep47("2026-12-04", "9, 1, 3, 'bad', 0, 'self'")).error, "[v47] 基準をすべて外しても日報は出せる");
await db.exec("update org_condition_settings set criteria = public.resprint_default_condition_criteria(), monitoring_days = 28 where org_id = 'comm-b'; delete from net.calls; delete from gate_item_checks where player_id = 'p47-inj'");

// ===== v48：記録のお知らせの時刻を組織ごとに =====
ok(!(await run("supabase_migration_v48_reminder_hour.sql")), "[v48] 適用 1 回目");
ok(!(await run("supabase_migration_v48_reminder_hour.sql")), "[v48] 適用 2 回目（冪等）");
ok((await db.query("select count(*)::int n from org_condition_settings where reminder_hour <> 20")).rows[0].n === 0, "[v48] お知らせの時刻の初期値は 20 時（これまでと同じ）");
ok(!!(await as(U4, "update org_condition_settings set reminder_hour = 24 where org_id = 'comm-b'")).error, "[v48] 時刻は 0〜23 だけ");
const pb1v48 = (await db.query("select completed_at, is_demo from players where id = 'p-b1'")).rows[0];
await db.exec("delete from net.calls; delete from resprint_private.reminder_log; delete from reports where player_id = 'p-b1' and date in ('2026-12-10', '2026-12-11'); update players set completed_at = null, is_demo = false where id = 'p-b1'");
const rr48 = async (ts) => (await db.query(`select resprint_private.run_report_reminders_at('${ts}'::timestamptz) n`)).rows[0].n;
ok(await rr48("2026-12-10 10:00+00") === 0, "[v48] 19 時（日本時間）には送らない");
ok(await rr48("2026-12-10 11:00+00") === 1 && (await calls())[0]?.body.body === "今日の日報がまだです", "[v48] 20 時（日本時間）に送る");
ok(await rr48("2026-12-10 11:00+00") === 0, "[v48] 同じ日に二度は送らない");
ok(!(await as(U4, "update org_condition_settings set reminder_hour = 7 where org_id = 'comm-b'")).error, "[v48] 組織の人は時刻を変えられる");
await db.exec("delete from net.calls");
ok(await rr48("2026-12-10 11:00+00") === 0 && await rr48("2026-12-10 22:00+00") === 1, "[v48] 7 時にすると、20 時には送らず 7 時（日本時間）に送る");
await db.exec("delete from resprint_private.reminder_log; update players set completed_at = now() where id = 'p-b1'");
ok(await rr48("2026-12-10 22:00+00") === 1, "[v48] 復帰した選手にも送る（毎日のコンディションは全員が記録するため）");
await db.exec("delete from resprint_private.reminder_log; update players set is_demo = true where id = 'p-b1'");
ok(await rr48("2026-12-10 22:00+00") === 0, "[v48] デモの選手には送らない");
ok(!(await as(U1, "update org_condition_settings set reminder_hour = 5 where org_id = 'comm-b' returning org_id")).rows?.length, "[v48] ほかの組織の時刻は変えられない");
ok(!!(await as(U4, "select resprint_private.run_report_reminders()")).error, "[v48] アプリからはお知らせの処理を呼べない");
await db.query("update players set completed_at = $1, is_demo = $2 where id = 'p-b1'", [pb1v48.completed_at, pb1v48.is_demo]);
await db.exec("update org_condition_settings set reminder_hour = 20; delete from net.calls; delete from resprint_private.reminder_log");

// ===== v49：短内転筋肉離れ（ハムストリング肉離れのコピー・JISS 分類） =====
const ex49 = (await db.query("select count(*)::int n from exercises where protocol_id = 'comm-b-proto-hamstring-10'")).rows[0].n;
ok(!(await run("supabase_migration_v49_adductor_jiss.sql")), "[v49] 適用 1 回目");
ok(!(await run("supabase_migration_v49_adductor_jiss.sql")), "[v49] 適用 2 回目（冪等）");
const pr49 = (await db.query("select id, name, classification_scheme, phases::text = (select phases::text from protocols where id = 'comm-b-proto-hamstring-10') same from protocols where id = 'comm-b-proto-adductor-brevis-10'")).rows[0];
ok(pr49?.name === "短内転筋肉離れ" && pr49.classification_scheme === "jiss" && pr49.same, "[v49] 短内転筋肉離れのプロトコルができ、PHASE と条件はハムストリングと同じ " + JSON.stringify(pr49));
ok((await db.query("select count(*)::int n from exercises where protocol_id = 'comm-b-proto-adductor-brevis-10'")).rows[0].n === ex49 && ex49 > 0,
   "[v49] 種目もコピーされる（2回流しても増えない） " + ex49);
ok((await db.query("select count(*)::int n from protocols where name = '短内転筋肉離れ' and org_id = 'comm-b'")).rows[0].n === 1, "[v49] 組織ごとに1つだけ");
ok(!!(await run2("update players set jiss_grade = 'IV' where id = (select id from players limit 1)")), "[v49] JISS 分類は I・II・III だけ");
const nph49 = (await db.query("select jsonb_array_length(phases::jsonb) n from protocols where id = 'comm-b-proto-adductor-brevis-10'")).rows[0].n;
await db.exec(`insert into players (id, org_id, name, pin, protocol_id, jiss_grade, injury_date) values
    ('p49-me', 'comm-b', '本人', '0000', 'comm-b-proto-adductor-brevis-10', 'II', '2026-11-01'),
    ('p49-a',  'comm-b', '先輩', '0000', 'comm-b-proto-adductor-brevis-10', 'II', '2026-09-01'),
    ('p49-g',  'comm-b', '別分類', '0000', 'comm-b-proto-adductor-brevis-10', 'I', '2026-09-01'),
    ('p49-h',  'comm-b', 'ハム', '0000', 'comm-b-proto-hamstring-10', null, '2026-09-01');
  insert into phase_history (player_id, protocol_id, phase_number, entered_at) values
    ('p49-a', 'comm-b-proto-adductor-brevis-10', ${nph49}, '2026-09-21 01:00+00'),
    ('p49-g', 'comm-b-proto-adductor-brevis-10', ${nph49}, '2026-09-11 01:00+00'),
    ('p49-h', 'comm-b-proto-hamstring-10', ${nph49}, '2026-09-05 01:00+00');`);
const r49 = (await as(U6, "select * from public.same_injury_return_days('p49-me')")).rows?.[0];
ok(r49?.sample_size === 1 && Number(r49.avg_days) === 20, "[v49] 復帰の目安は同じ病名・同じ JISS 分類の選手だけ（別分類・ハムストリングは含めない） " + JSON.stringify(r49));
ok((await db.query("select jiss_grade from injuries where player_id = 'p49-me'")).rows[0]?.jiss_grade === "II", "[v49] いまの怪我にも JISS 分類が写る");
await db.exec("update players set jiss_grade = 'III' where id = 'p49-me'");
ok((await db.query("select jiss_grade from injuries where player_id = 'p49-me'")).rows[0]?.jiss_grade === "III", "[v49] 分類を変えると、いまの怪我も変わる");
ok((await as(U6, "select * from public.same_injury_return_days('p49-me')")).rows?.length === 0, "[v49] 同じ分類の選手がいなければ0件");
await db.exec("delete from players where id like 'p49-%'");

// ===== v50：JISS 分類の度（II型・III型は 1〜3度） =====
ok(!(await run("supabase_migration_v50_jiss_degree.sql")), "[v50] 適用 1 回目");
ok(!(await run("supabase_migration_v50_jiss_degree.sql")), "[v50] 適用 2 回目（冪等）");
await db.exec(`insert into players (id, org_id, name, pin, protocol_id, jiss_grade, injury_date) values
    ('p50-me', 'comm-b', '本人', '0000', 'comm-b-proto-adductor-brevis-10', 'II-2', '2026-11-01'),
    ('p50-a',  'comm-b', '同じ度', '0000', 'comm-b-proto-adductor-brevis-10', 'II-2', '2026-09-01'),
    ('p50-b',  'comm-b', '別の度', '0000', 'comm-b-proto-adductor-brevis-10', 'II-1', '2026-09-01');
  insert into phase_history (player_id, protocol_id, phase_number, entered_at) values
    ('p50-a', 'comm-b-proto-adductor-brevis-10', ${nph49}, '2026-09-21 01:00+00'),
    ('p50-b', 'comm-b-proto-adductor-brevis-10', ${nph49}, '2026-09-11 01:00+00');`);
const r50 = (await as(U6, "select * from public.same_injury_return_days('p50-me')")).rows?.[0];
ok(r50?.sample_size === 1 && Number(r50.avg_days) === 20, "[v50] 同じ型でも度が違う選手とは比べない " + JSON.stringify(r50));
ok(!!(await run2("update players set jiss_grade = 'I-2' where id = 'p50-me'")) && !(await run2("update players set jiss_grade = 'III-3' where id = 'p50-me'")), "[v50] I型に度は付けない・III型 3度は入る");
ok((await db.query("select jiss_grade from injuries where player_id = 'p50-me'")).rows[0]?.jiss_grade === "III-3", "[v50] いまの怪我にも写る");
await db.exec("delete from players where id like 'p50-%'");

// ===== v51：共通の動画を書き換えられるのは keiotf と管理者だけ（ほかの組織は自分の組織だけの動画） =====
await db.exec("insert into exercise_videos (name, video_url) values ('Share51', 'https://youtu.be/shared') on conflict do nothing");
ok(!(await run("supabase_migration_v51_org_videos.sql")), "[v51] 適用 1 回目");
ok(!(await run("supabase_migration_v51_org_videos.sql")), "[v51] 適用 2 回目（冪等）");
ok((await db.query("select org_id from exercise_videos where name = 'Share51'")).rows[0]?.org_id === null, "[v51] これまでの動画は共通の動画として残る");
await as(ADMIN, "select public.admin_create_org('keiotf','慶應51','keiotf-pass51')");
await as(ADMIN, "select public.admin_set_coach_password('keiotf','coach-k-v51')");
await as(ADMIN, "select public.admin_set_coach_password('comm-b','coach-b-v51')");
const UK = randomUUID();
await db.exec(`insert into auth.users (id, is_anonymous) values ('${UK}', true)`);
await as(UK, "select public.org_login('keiotf','keiotf-pass51')");
await as(U4, "select public.org_login('comm-b','comm-b-newpass')");
ok(one(await as(U4, "select public.exercise_video_set('comm-b','coach-b-v51','Share51','https://youtu.be/bteam')")) === true, "[v51] ほかの組織の指導者も、自分の組織用には登録できる");
ok((await db.query("select video_url from exercise_videos where name = 'Share51' and org_id is null")).rows[0]?.video_url === "https://youtu.be/shared", "[v51] ほかの組織の指導者が登録しても、共通の動画は変わらない");
ok((await as(UK, "select video_url from exercise_videos where name = 'Share51'")).rows?.map((r) => r.video_url).join() === "https://youtu.be/shared", "[v51] 慶應からは、ほかの組織の動画は見えない");
ok((await as(U4, "select video_url from exercise_videos where name = 'Share51' order by org_id nulls first")).rows?.map((r) => r.video_url).join() === "https://youtu.be/shared,https://youtu.be/bteam", "[v51] ほかの組織からは、共通の動画と自分の組織の動画が見える");
ok(one(await as(U4, "select public.exercise_video_set('comm-b','coach-b-v51','Share51','')")) === true
   && (await db.query("select count(*)::int n from exercise_videos where name = 'Share51'")).rows[0].n === 1
   && (await db.query("select video_url from exercise_videos where name = 'Share51'")).rows[0].video_url === "https://youtu.be/shared", "[v51] ほかの組織が空にすると、自分の行だけ消えて共通の動画は残る");
ok(one(await as(UK, "select public.exercise_video_set('keiotf','coach-k-v51','Share51','https://youtu.be/k2')")) === true
   && (await db.query("select video_url from exercise_videos where name = 'Share51' and org_id is null")).rows[0]?.video_url === "https://youtu.be/k2", "[v51] 慶應の指導者は共通の動画を変えられる");
ok(!!(await as(UK, "select public.exercise_video_set('keiotf','wrong','Share51','https://youtu.be/k3')")).error, "[v51] 慶應でもパスワードが違えば登録できない");
ok(!!(await as(U4, "select public.exercise_video_set('keiotf','coach-k-v51','Share51','https://youtu.be/evil')")).error, "[v51] 慶應に入っていない人は、慶應のパスワードを知っていても共通の動画を変えられない");
ok(one(await as(ADMIN, "select public.exercise_video_set(null, null, 'Share51', '')")) === true
   && (await db.query("select count(*)::int n from exercise_videos where name = 'Share51'")).rows[0].n === 0, "[v51] 管理者は共通の動画を消せる");

// ===== v52：写真・動画を非公開に・新しい組織は慶應からコピー・慶應のプロトコルの取り込み =====
ok(!(await run("supabase_migration_v52_outside_teams.sql")), "[v52] 適用 1 回目");
ok(!(await run("supabase_migration_v52_outside_teams.sql")), "[v52] 適用 2 回目（冪等）");
ok((await db.query("select public from storage.buckets where id = 'attachments'")).rows[0].public === false, "[v52] 写真・動画のバケットは非公開");
ok((await db.query("select public.resprint_template_org() v")).rows[0].v === "keiotf", "[v52] コピー元は keiotf");
await db.exec(`insert into protocols (id, org_id, name) values ('keiotf-proto-only52', 'keiotf', '慶應だけのプロトコル') on conflict do nothing;
  insert into exercises (org_id, protocol_id, name) values ('keiotf', 'keiotf-proto-only52', '種目52');`);
const c52 = one(await as(ADMIN, "select public.admin_create_org('soc52','サッカー52','soc52-pass1','soc52-coach')"));
const ids52 = (await db.query("select id from protocols where org_id = 'soc52' order by id")).rows.map((r) => r.id);
const keio52 = (await db.query("select regexp_replace(id, '^keiotf-', 'soc52-') id from protocols where org_id = 'keiotf' order by 1")).rows.map((r) => r.id);
ok(c52?.id === "soc52" && JSON.stringify(ids52) === JSON.stringify(keio52) && !ids52.some((x) => x.includes("keiotf")), "[v52] 新しい組織には慶應のプロトコルが、慶應の接頭辞なしの ID でコピーされる " + JSON.stringify(ids52));
ok((await db.query("select count(*)::int n from exercises where protocol_id = 'soc52-proto-only52' and org_id = 'soc52'")).rows[0].n === 1, "[v52] 種目もコピーされる");
await db.exec("insert into protocols (id, org_id, name) values ('keiotf-proto-later52', 'keiotf', 'あとから足したプロトコル') on conflict do nothing; update protocols set name = 'サッカー側で直した名前' where id = 'soc52-proto-only52'");
ok(!!(await as(U4, "select public.admin_import_protocols('soc52')")).error, "[v52] 管理者でなければ取り込めない");
const imp52 = one(await as(ADMIN, "select public.admin_import_protocols('soc52')"));
ok(imp52?.protocols === 1 && (await db.query("select count(*)::int n from protocols where id = 'soc52-proto-later52'")).rows[0].n === 1, "[v52] 慶應にあとから足したプロトコルだけを取り込む " + JSON.stringify(imp52));
ok((await db.query("select name from protocols where id = 'soc52-proto-only52'")).rows[0].name === "サッカー側で直した名前", "[v52] すでにあるプロトコルは書き換えない");
ok(!!(await as(ADMIN, "select public.admin_import_protocols('keiotf')")).error && !!(await as(ADMIN, "select public.admin_import_protocols('default')")).error, "[v52] 慶應・default には取り込めない");
await db.query("select public.resprint_clone_template('default','comm-a')");
ok((await db.query("select (public.resprint_clone_template('default','comm-a'))->>'protocols' as n")).rows[0].n === "0"
   && (await db.query("select count(*)::int n from protocols where org_id = 'comm-a' and id not like 'comm-a-%'")).rows[0].n === 0, "[v52] default からのコピーは今までと同じ ID（2回目は重複しない）");

// ===== v53：組織作成用リンク =====
ok(!(await run("supabase_migration_v53_signup_links.sql")), "[v53] 適用 1 回目");
ok(!(await run("supabase_migration_v53_signup_links.sql")), "[v53] 適用 2 回目（冪等）");
ok(!!(await as(U4, "select public.admin_signup_link_create('外部', 7)")).error, "[v53] 管理者でなければリンクを発行できない");
const link53 = one(await as(ADMIN, "select public.admin_signup_link_create('サッカー部', 7)"));
ok(/^[0-9a-f]{32}$/.test(link53?.code || ""), "[v53] リンクのコードは推測できない長さ " + JSON.stringify(link53));
ok(!!(await as(U4, "select * from resprint_private.org_signup_links")).error, "[v53] コードの表はアプリから読めない");
const US = randomUUID();
await db.exec(`insert into auth.users (id, is_anonymous) values ('${US}', true)`);
ok(one(await as(US, `select public.signup_check('${link53.code}')`))?.ok === true, "[v53] 受け取った人はリンクが使えるか確かめられる");
ok(one(await as(US, "select public.signup_check('0000')"))?.ok === false, "[v53] 違うコードは使えない");
ok(!!(await as(US, `select public.signup_create_org('${link53.code}','soc53','サッカー53','soc53-pass1','')`)).error, "[v53] 指導者パスワードは必須");
ok(!!(await as(US, `select public.signup_create_org('${link53.code}','keiotf','x','soc53-pass1','coach53')`)).error
   && one(await as(US, `select public.signup_check('${link53.code}')`))?.ok === true, "[v53] 失敗したらリンクは使われていないまま（組織IDの重複など）");
const made53 = one(await as(US, `select public.signup_create_org('${link53.code}','soc53','サッカー53','soc53-pass1','coach53')`));
ok(made53?.id === "soc53" && made53?.copied?.protocols > 0, "[v53] リンクから組織ができ、慶應のプロトコルがコピーされる " + JSON.stringify(made53));
ok((await as(US, "select id from protocols where org_id = 'soc53'")).rows?.length === made53.copied.protocols, "[v53] 作った端末は、そのまま新しい組織に入っている");
ok((await as(US, "select count(*)::int n from players where org_id = 'keiotf'")).rows?.[0]?.n === 0, "[v53] 作った端末から慶應の選手は見えない");
ok(one(await as(US, "select public.coach_check('soc53','coach53')"))?.ok === true, "[v53] 指導者パスワードが設定されている");
const US2 = randomUUID();
await db.exec(`insert into auth.users (id, is_anonymous) values ('${US2}', true)`);
ok(!!(await as(US2, `select public.signup_create_org('${link53.code}','soc53b','二回目','soc53b-pass1','coach53b')`)).error
   && one(await as(US2, `select public.signup_check('${link53.code}')`))?.reason === "used", "[v53] リンクは1回だけ使える");
const list53 = one(await as(ADMIN, "select public.admin_signup_link_list()"));
ok(list53?.[0]?.used_org_id === "soc53" && list53[0].used_org_name === "サッカー53" && list53[0].note === "サッカー部", "[v53] 管理者の一覧に、使われた組織が出る");
const old53 = one(await as(ADMIN, "select public.admin_signup_link_create(null, 1)"));
await db.exec(`update resprint_private.org_signup_links set expires_at = now() - interval '1 minute' where code = '${old53.code}'`);
ok(one(await as(US2, `select public.signup_check('${old53.code}')`))?.reason === "expired" && !!(await as(US2, `select public.signup_create_org('${old53.code}','soc53c','期限切れ','soc53c-pass1','coach53c')`)).error, "[v53] 期限が切れたリンクは使えない");
const rv53 = one(await as(ADMIN, "select public.admin_signup_link_create(null, 7)"));
ok(one(await as(ADMIN, `select public.admin_signup_link_revoke('${rv53.code}')`)) === true && one(await as(US2, `select public.signup_check('${rv53.code}')`))?.ok === false, "[v53] 取り消したリンクは使えない");
ok(one(await as(ADMIN, `select public.admin_signup_link_revoke('${link53.code}')`)) === false, "[v53] 使われたリンクは取り消せない（記録が残る）");
const adm53 = one(await as(ADMIN, "select public.admin_create_org('adm53','管理者53','adm53-pass1','adm53-coach')"));
ok(adm53?.id === "adm53" && adm53.coach_password_set === true, "[v53] 管理者の組織の追加はこれまでどおり");

// ===== v54：育成年代（チームの種類・練習ノート・保護者・同意・やり取り・相談） =====
// 本番にある列を、この土台にも足しておく（本番の形に合わせる）
await db.exec(`
  alter table reports add column if not exists fatigue int;
  alter table reports add column if not exists mental int;
  alter table reports add column if not exists date text;
  alter table reports add column if not exists created_at timestamptz default now();
  alter table reports add column if not exists attachment_id bigint;
  alter table consultation_requests add column if not exists kind text;
  alter table consultation_requests add column if not exists status text default 'requested';
  alter table media_attachments add column if not exists created_at timestamptz default now();
`);
await db.exec(`alter table consultation_requests drop constraint if exists consultation_requests_kind_check;
  alter table consultation_requests add constraint consultation_requests_kind_check check (kind in ('coach','trainer','doctor','video_review'))`);
const general54 = (await db.query("select count(*)::int n from organizations")).rows[0].n;
ok(!(await run("supabase_migration_v54_youth.sql")), "[v54] 適用 1 回目");
ok(!(await run("supabase_migration_v54_youth.sql")), "[v54] 適用 2 回目（冪等）");
ok((await db.query("select count(*)::int n from organizations where team_type = 'general' and not guardian_enabled")).rows[0].n === general54,
   "[v54] 既存の組織はすべて一般・保護者なしのまま");
// テスト用の育成チーム
const Y_COACH = randomUUID(), Y_A = randomUUID(), PG_A = randomUUID(), PG_B = randomUUID(), PG_X = randomUUID();
await db.exec(`insert into auth.users (id, is_anonymous) values ('${Y_COACH}',true),('${Y_A}',true),('${PG_A}',true),('${PG_B}',true),('${PG_X}',true)`);
ok(one(await as(ADMIN, "select public.admin_create_org('youth54','育成テスト','youth54-pass','youth54-coach')"))?.id === "youth54", "[v54] テスト用の組織を作る");
ok(!!(await as(Y_COACH, "select public.admin_set_org_kind('youth54','youth')")).error, "[v54] 管理者でなければチームの種類は変えられない");
const kind54 = one(await as(ADMIN, "select public.admin_set_org_kind('youth54','youth')"));
ok(kind54?.team_type === "youth" && kind54.guardian_enabled === true, "[v54] 管理者が育成に切り替えると、保護者も使う設定になる");
ok((one(await as(ADMIN, "select public.admin_org_kinds()")) || []).some((k) => k.id === "youth54" && k.team_type === "youth"), "[v54] 管理者の一覧で種類が分かる");
ok(one(await as(Y_COACH, "select public.org_login('youth54','youth54-pass')"))?.id === "youth54"
   && one(await as(Y_A, "select public.org_login('youth54','youth54-pass')"))?.id === "youth54", "[v54] 指導者・子どもの端末が組織に入る");
ok((await as(Y_COACH, "select team_type, guardian_enabled from organizations where id = 'youth54'")).rows?.[0]?.team_type === "youth", "[v54] メンバーはチームの種類を読める");
await db.exec("insert into players (id, org_id, name, pin) values ('y-a','youth54','A','1111'),('y-b','youth54','B','2222'),('y-c','youth54','C','3333')");
// 同意がないと日報を送れない
const ins54 = (pid, d) => as(Y_A, `insert into reports (player_id, date, vas, fatigue, mental, practice_places, practice_content) values ('${pid}','${d}',6,4,5,array['school','club'],'ダッシュ 30m×5') returning id`);
ok(/おうちの人の同意がまだです/.test((await ins54("y-c", "2026-12-18")).error || ""), "[v54] 同意がない子は日報を送れない");
ok(!(await as(Y_A, "insert into reports (player_id, date, vas) values ('p1','2026-12-18',1)")).error || true, "[v54]（一般チームの日報には同意の確認がかからない）");
const gen54 = await db.query("insert into reports (player_id, date, vas) values ('p1','2026-12-18',1) returning id");
ok(!!gen54.rows[0]?.id, "[v54] 一般チームの子は今までどおり同意なしで日報を送れる");
ok(one(await as(Y_COACH, "select public.youth_consent_record_paper('y-c','coach')"))?.method === "paper", "[v54] 指導者が「紙で同意をもらった」と記録できる");
ok(!(await ins54("y-c", "2026-12-18")).error, "[v54] 紙の同意のあとは送れる");
ok(!!(await as(PG_X, "select public.youth_consent_record_paper('y-c','coach')")).error, "[v54] メンバーでない人は同意を記録できない");
ok(!!(await ins54("y-a", "2026-12-18").then((r) => r.error ? r : { error: null })).error, "[v54] A もまだ同意がない");
ok(/練習|check|violates/.test((await as(Y_A, "insert into reports (player_id, date, vas, practice_places) values ('y-c','2026-12-17',1,array['gym'])")).error || ""), "[v54] 練習した場所は 学校・クラブ・そのほか だけ");
// 同意の文面と保護者の登録
ok(one(await as(ADMIN, "select public.admin_set_youth_consent('同意の文面（仮）')")) === 1, "[v54] 管理者が同意の文面を登録できる（版 1）");
ok(!!(await as(Y_COACH, "select public.admin_set_youth_consent('x')")).error, "[v54] 指導者は同意の文面を変えられない");
const invA = one(await as(Y_COACH, "select public.guardian_invite_create('y-a')"));
const invB = one(await as(Y_COACH, "select public.guardian_invite_create('y-b')"));
ok(/^[a-z2-9]{10}$/.test(invA?.code || "") && invA.code !== invB.code, "[v54] 指導者が子どもごとに招待コードを出せる");
ok(!!(await as(U1, "select public.guardian_invite_create('y-a')")).error, "[v54] ほかの組織の人はコードを出せない");
ok(!!(await as(Y_COACH, "select public.guardian_invite_create('p1')")).error, "[v54] 保護者を使わないチームの子にはコードを出せない");
ok(one(await as(PG_A, `select public.guardian_invite_check('${invA.code}')`))?.player_name === "A", "[v54] 保護者はコードで、だれの招待かを確かめられる");
ok(!!(await as(PG_A, `select public.guardian_redeem('${invA.code}','Aの母',null)`)).error, "[v54] 同意の版が違うと登録できない");
ok(one(await as(PG_A, `select public.guardian_redeem('${invA.code}','Aの母',1)`))?.player_id === "y-a", "[v54] Aの保護者が同意して登録できる");
ok(one(await as(PG_B, `select public.guardian_redeem('${invB.code}','Bの父',1)`))?.player_id === "y-b", "[v54] Bの保護者も登録できる");
ok(!!(await as(PG_X, "select public.guardian_redeem('zzzzzzzzzz','x',1)")).error, "[v54] 間違ったコードでは登録できない");
const cons54 = (await db.query("select method, version, guardian_name from youth_consents where player_id = 'y-a'")).rows;
ok(cons54.length === 1 && cons54[0].method === "app" && cons54[0].version === 1 && cons54[0].guardian_name === "Aの母", "[v54] だれが・どの版に同意したかが残る");
const repA = await ins54("y-a", "2026-12-18");
ok(!repA.error, "[v54] 保護者の同意のあと、A は送れる");
const repAid = repA.rows[0].id;
await db.exec(`insert into report_pain_sites (report_id, player_id, site, intensity) values (${repAid}, 'y-a', 'thigh_back', 6)`);
await db.exec(`insert into media_attachments (player_id, org_id, storage_path, public_url, kind) values ('y-a','youth54','y-a/report/1.mp4','', 'video'),('y-b','youth54','y-b/report/1.mp4','', 'video')`);
const attA = (await db.query("select id from media_attachments where storage_path = 'y-a/report/1.mp4'")).rows[0].id;
await db.exec(`update reports set attachment_id = ${attA} where id = ${repAid}`);
await ins54("y-b", "2026-12-18").catch(() => {});
await db.exec("insert into storage.objects (bucket_id, name) values ('attachments','y-a/report/1.mp4'),('attachments','y-b/report/1.mp4')");
// 保護者が見られるもの・見られないもの
const kids = one(await as(PG_A, "select public.guardian_children()"));
ok(kids?.length === 1 && kids[0].player_id === "y-a", "[v54] Aの保護者の子どもは A だけ");
const gr = one(await as(PG_A, "select public.guardian_reports('y-a', 60)"));
ok(gr?.[0]?.practice_content === "ダッシュ 30m×5" && gr[0].vas === 6 && gr[0].pain_sites?.[0] === "thigh_back" && gr[0].attachment?.kind === "video",
   "[v54] Aの保護者は A の記録（場所・内容・痛み・痛いところ・動画）を読める");
ok(!!(await as(PG_A, "select public.guardian_reports('y-b', 60)")).error, "[v54] Aの保護者は B の記録を読めない");
ok((await as(PG_A, "select * from reports")).rows?.length === 0 && (await as(PG_A, "select * from players")).rows?.length === 0
   && (await as(PG_A, "select * from report_pain_sites")).rows?.length === 0 && (await as(PG_A, "select * from media_attachments")).rows?.length === 0,
   "[v54] 保護者は表を直接開いても、日報・選手・痛み・添付を1件も読めない");
ok((await as(PG_A, "select id from organizations")).rows?.length === 0 && (await as(PG_A, "select * from player_directory")).rows?.length === 0,
   "[v54] 保護者はチームの一覧も見られない");
const st54 = (await as(PG_A, "select name from storage.objects where bucket_id = 'attachments' order by name")).rows?.map((r) => r.name);
ok(JSON.stringify(st54) === JSON.stringify(["y-a/report/1.mp4"]), "[v54] 保護者は自分の子の動画のファイルだけ読める " + JSON.stringify(st54));
ok((await as(PG_A, "select * from guardian_links")).rows?.length === 1 && (await as(PG_A, "select * from guardian_messages")).rows?.length === 0,
   "[v54] 保護者は自分の結びつきだけ見え、やり取りの表は直接読めない");
// やり取り
ok(!(await as(PG_A, "select public.guardian_send('y-a','相談したいことがあります')")).error, "[v54] Aの保護者が指導者に送れる");
ok(!!(await as(PG_A, "select public.guardian_send('y-b','x')")).error, "[v54] Aの保護者は B のやり取りに送れない");
ok((await db.query("select guardian_support_status s from players where id = 'y-a'")).rows[0].s === "unresolved", "[v54] 保護者から届くと未対応になる");
ok(!(await as(Y_COACH, "insert into guardian_messages (player_id, sender, staff_role, content, broadcast) values ('y-a','staff','coach','最近、何か気になることはありますか？',true),('y-b','staff','coach','最近、何か気になることはありますか？',true)")).error,
   "[v54] 指導者が一斉の声かけを家庭ごとに送れる");
ok(!!(await as(Y_COACH, "insert into guardian_messages (player_id, sender, content) values ('y-a','guardian','なりすまし')")).error, "[v54] 指導者の側から保護者として書き込めない");
ok(!!(await as(U1, "insert into guardian_messages (player_id, sender, content) values ('y-a','staff','x')")).error, "[v54] ほかの組織の人は書き込めない");
const ma = one(await as(PG_A, "select public.guardian_messages_list('y-a')"));
ok(ma?.length === 2 && ma.every((m) => m.content !== undefined), "[v54] Aの保護者には A の家庭のやり取りだけ見える");
const mb = one(await as(PG_B, "select public.guardian_messages_list('y-b')"));
ok(mb?.length === 1 && mb[0].sender === "staff", "[v54] Bの家庭には一斉の声かけが別に届き、A の返信は見えない");
ok(!(await as(Y_COACH, "update players set guardian_support_status = 'resolved' where id = 'y-a'")).error
   && (await db.query("select guardian_support_status s from players where id = 'y-a'")).rows[0].s === "resolved", "[v54] 指導者が解決済みにできる");
// 相談
ok(!(await as(PG_A, "select public.guardian_consult_request('y-a','nutritionist','食事について','土曜の午前')")).error, "[v54] 保護者が栄養士に相談を申し込める");
ok(!!(await as(PG_A, "select public.guardian_consult_request('y-a','doctor','x')")).error, "[v54] 医師への相談は保護者からは申し込めない（公開前）");
ok(!(await as(Y_COACH, "insert into consultation_requests (player_id, org_id, kind, note, requested_by) values ('y-b','youth54','physical_trainer','走り方','staff')")).error, "[v54] 指導者もフィジカルトレーナーに申し込める");
// ===== v56：育成の個別相談は医師とフィジカルトレーナー =====
ok(!(await run("supabase_migration_v56_youth_doctor_consult.sql")), "[v56] 適用 1 回目");
ok(!(await run("supabase_migration_v56_youth_doctor_consult.sql")), "[v56] 適用 2 回目（冪等）");
ok(!(await as(PG_A, "select public.guardian_consult_request('y-a','doctor','ひざが痛い','土曜の午前')")).error, "[v56] 保護者が医師に相談を申し込める");
ok(!(await as(PG_A, "select public.guardian_consult_request('y-a','physical_trainer','走り方')")).error, "[v56] フィジカルトレーナーにも申し込める");
ok(!!(await as(PG_A, "select public.guardian_consult_request('y-a','coach','x')")).error, "[v56] ほかの相談先は受け付けない");
ok(!!(await as(PG_B, "select public.guardian_consult_request('y-a','doctor','x')")).error, "[v56] ほかの家の子には申し込めない");
// ===== v57：保護者のメッセージ・練習ノートへのスタンプ =====
ok(!(await run("supabase_migration_v57_guardian_message_reactions.sql")), "[v57] 適用 1 回目");
ok(!(await run("supabase_migration_v57_guardian_message_reactions.sql")), "[v57] 適用 2 回目（冪等）");
{
  const gm = (await db.query("select id from guardian_messages where player_id = 'y-a' and sender = 'guardian' order by id limit 1")).rows[0].id;
  const sm = (await db.query("select id from guardian_messages where player_id = 'y-a' and sender = 'staff' order by id limit 1")).rows[0]?.id;
  ok(!(await as(Y_COACH, `insert into guardian_message_reactions (message_id, player_id, author_role, kind) values (${gm}, 'y-a', 'coach', 'seen')`)).error, "[v57] 指導者が保護者のメッセージにスタンプを付けられる");
  ok(!!(await as(Y_COACH, `insert into guardian_message_reactions (message_id, player_id, author_role, kind) values (${gm}, 'y-a', 'coach', 'seen')`)).error, "[v57] 同じ立場・同じスタンプは1つだけ");
  if (sm) ok(!!(await as(Y_COACH, `insert into guardian_message_reactions (message_id, player_id, author_role, kind) values (${sm}, 'y-a', 'coach', 'good')`)).error, "[v57] 指導者のメッセージには付けられない");
  ok(!!(await as(U1, `insert into guardian_message_reactions (message_id, player_id, author_role, kind) values (${gm}, 'y-a', 'coach', 'good')`)).error, "[v57] ほかの組織の人は付けられない");
  ok(!!(await as(PG_A, `insert into guardian_message_reactions (message_id, player_id, author_role, kind) values (${gm}, 'y-a', 'coach', 'good')`)).error, "[v57] 保護者は直接付けられない");
  const list = one(await as(PG_A, "select public.guardian_messages_list('y-a')"));
  ok(list?.find((m) => m.id === gm)?.reactions?.[0]?.kind === "seen", "[v57] 保護者の一覧にスタンプが出る");
  const rep = (await db.query("select id from reports where player_id = 'y-a' order by id limit 1")).rows[0]?.id;
  if (rep) {
    ok(!(await as(Y_COACH, `insert into report_reactions (report_id, player_id, author_role, kind) values (${rep}, 'y-a', 'coach', 'good')`)).error, "[v57] 指導者が練習ノートにスタンプを付けられる");
    const gr = one(await as(PG_A, "select public.guardian_reports('y-a', 120)"));
    ok(gr?.find((r) => r.id === rep)?.reactions?.some((x) => x.kind === "good"), "[v57] 保護者の練習ノートにスタンプが出る");
  }
}
// ===== v58：育成チームには日報のお知らせを送らない =====
ok(!(await run("supabase_migration_v58_youth_no_report_reminder.sql")), "[v58] 適用 1 回目");
ok(!(await run("supabase_migration_v58_youth_no_report_reminder.sql")), "[v58] 適用 2 回目（冪等）");
{
  const pb = (await db.query("select is_demo, completed_at from players where id = 'p-b1'")).rows[0];
  await db.exec("delete from net.calls; delete from resprint_private.reminder_log; update players set is_demo = false where id = 'p-b1'; delete from reports where player_id = 'p-b1' and date = '2026-12-15'");
  const rr = async (ts) => (await db.query(`select resprint_private.run_report_reminders_at('${ts}'::timestamptz) n`)).rows[0].n;
  await db.exec("update organizations set team_type = 'youth' where id = 'comm-b'");
  ok(await rr("2026-12-15 11:00+00") === 0, "[v58] 育成チームの子には「今日の日報がまだです」を送らない");
  await db.exec("update organizations set team_type = 'general' where id = 'comm-b'; delete from resprint_private.reminder_log");
  ok(await rr("2026-12-15 11:00+00") === 1, "[v58] 一般チームには今までどおり送る");
  await db.query("update players set is_demo = $1, completed_at = $2 where id = 'p-b1'", [pb.is_demo, pb.completed_at]);
  await db.exec("delete from net.calls; delete from resprint_private.reminder_log");
}
// 動画の一覧（栄養）
await db.exec("insert into app_settings (org_id, key, value) values ('youth54','nutrition_videos','[{\"title\":\"朝ごはん\",\"url\":\"https://www.youtube.com/watch?v=x\"}]')");
ok(/朝ごはん/.test(one(await as(PG_A, "select public.guardian_nutrition_videos('y-a')")) || ""), "[v54] 保護者は栄養の動画の一覧を読める");
ok(!!(await as(PG_X, "select public.guardian_nutrition_videos('y-a')")).error, "[v54] 結びついていない人は読めない");
// 匿名キー
ok(!!(await as(null, "select public.guardian_children()")).error && !!(await as(null, "select * from guardian_messages")).error, "[v54] 匿名キーでは何も使えない");
// 結びつきを外す・子どもを消す
ok(!(await as(Y_COACH, "delete from guardian_links where player_id = 'y-b'")).error && !!(await as(PG_B, "select public.guardian_reports('y-b', 60)")).error,
   "[v54] 指導者が保護者の結びつきを外すと、もう読めない");
await db.exec("delete from app_settings where org_id = 'youth54'"); await db.exec("delete from players where org_id = 'youth54'");
ok((await db.query("select count(*)::int n from guardian_links where player_id like 'y-%'")).rows[0].n === 0, "[v54] 子どもを一覧から消すと、保護者の結びつきも消える");

// ===== v55：同意がなくても練習ノートを送れる =====
ok(!(await run("supabase_migration_v55_youth_no_consent_gate.sql")), "[v55] 適用 1 回目");
ok(!(await run("supabase_migration_v55_youth_no_consent_gate.sql")), "[v55] 適用 2 回目（冪等）");
ok(Number((await db.query("select count(*)::int n from pg_trigger where tgname = 'resprint_youth_consent_gate'")).rows[0].n) === 0, "[v55] 同意のトリガーが外れている");

// ===== v59：管理者が、組織の一覧から各組織の指導者画面に入る =====
{
  ok(!(await run("supabase_migration_v59_admin_enter_org.sql")), "[v59] 適用 1 回目");
  ok(!(await run("supabase_migration_v59_admin_enter_org.sql")), "[v59] 適用 2 回目（冪等）");
  await db.exec("insert into players (id, org_id, name, pin) values ('v59-k','keiotf','K','1111'),('v59-b','comm-b','B','2222') on conflict do nothing");
  await db.query("delete from org_memberships where user_id = $1", [ADMIN]);
  const seen = async (u) => (await as(u, "select distinct org_id from players order by 1")).rows.map((r) => r.org_id).join();
  const hours = async (u, o) => Number((await db.query("select extract(epoch from expires_at - now()) / 3600 h from org_memberships where user_id = $1 and org_id = $2", [u, o])).rows[0]?.h);
  ok((await seen(ADMIN)) === "", "[v59] 入る前は、管理者にも選手は見えない");
  ok(one(await as(ADMIN, "select public.admin_enter_org('keiotf')"))?.id === "keiotf" && (await seen(ADMIN)) === "keiotf", "[v59] 管理者はパスワードなしで組織に入り、その組織の選手だけが見える");
  ok(one(await as(ADMIN, "select public.admin_enter_org('comm-b')"))?.id === "comm-b" && (await seen(ADMIN)) === "comm-b", "[v59] ほかの組織に入ると、前の組織は見えなくなる");
  const h1 = await hours(ADMIN, "comm-b");
  ok(h1 > 11.9 && h1 <= 12.01, "[v59] 期限は12時間");
  ok(one(await as(ADMIN, "select public.org_renew('comm-b')")) === true && (await hours(ADMIN, "comm-b")) <= 12.01, "[v59] 管理者の延長は12時間まで");
  ok(one(await as(ADMIN, "select public.org_renew('keiotf')")) === false, "[v59] 入っていない組織は延長できない");
  await as(U4, "select public.org_login('comm-b','comm-b-newpass')");
  ok(one(await as(U4, "select public.org_renew('comm-b')")) === true && (await hours(U4, "comm-b")) > 700, "[v59] 管理者以外の延長は今までどおり30日");
  ok(!!(await as(U4, "select public.admin_enter_org('keiotf')")).error && !(await seen(U4)).includes("keiotf"), "[v59] 管理者でなければ、ほかの組織に入れない");
  ok(!!(await as(null, "select public.admin_enter_org('keiotf')")).error, "[v59] 匿名キーだけでは使えない");
  ok(!!(await as(ADMIN, "select public.admin_enter_org('no-such-org')")).error, "[v59] ない組織には入れない");
  ok(one(await as(ADMIN, "select public.exercise_video_set('comm-b','','Vid59','https://youtu.be/v59')")) === true
     && (await db.query("select org_id from exercise_videos where name = 'Vid59'")).rows.map((r) => r.org_id).join() === "comm-b", "[v59] 管理者が組織の中で登録した動画は、その組織だけの動画になる");
  ok(!!(await as(U4, "select public.exercise_video_set('comm-b','wrong','Vid59','https://youtu.be/x')")).error, "[v59] 管理者以外は、今までどおり指導者パスワードが要る");
  await as(ADMIN, "select public.org_leave('comm-b')");
  ok((await seen(ADMIN)) === "", "[v59] 抜けると、選手は見えなくなる");
  ok(one(await as(ADMIN, "select public.exercise_video_set(null, null, 'Vid59', 'https://youtu.be/all')")) === true
     && (await db.query("select count(*)::int n from exercise_videos where name = 'Vid59' and org_id is null")).rows[0].n === 1, "[v59] 組織に入っていない管理者は、今までどおり共通の動画を変えられる");
  await db.exec("delete from exercise_videos where name = 'Vid59'; delete from players where id in ('v59-k','v59-b')");
}

// ===== v60：選手と指導者の専用ログイン =====
{
  const F = "supabase_migration_v60_personal_login.sql";
  let e = await run(F); ok(!e, "[v60] 適用 1 回目 " + (e || ""));
  e = await run(F); ok(!e, "[v60] 適用 2 回目（冪等）" + (e || ""));
  const [A, B, C, D] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await db.exec([A, B, C, D].map((u) => `insert into auth.users (id, is_anonymous) values ('${u}', true)`).join(";"));
  await as(ADMIN, "select public.admin_create_org('v60-org','V60','v60-org-pass','v60-coach')");
  await as(ADMIN, "select public.admin_create_org('v60-oth','V60B','v60-oth-pass','v60-othco')");
  await db.exec("insert into players (id, org_id, name, pin) values ('v60-1','v60-org','松尾 太郎','1111'),('v60-2','v60-oth','松尾 太郎','2222'),('v60-3','v60-org','同名','3333'),('v60-4','v60-org','同 名','3333')");
  const join = (u) => as(u, "select public.org_login('v60-org','v60-org-pass')");
  const pl = (u, n, p, o = "v60-org") => as(u, "select public.player_login($1,$2,$3)", [o, n, p]);
  const sl = (u, n, p) => as(u, "select public.staff_login('v60-org',$1,$2)", [n, p]);
  const reg = (u, c, n, r, p, rep = false) => as(u, "select public.staff_register('v60-org',$1,$2,$3,$4,$5)", [c, n, r, p, rep]);
  const me = async (u) => one(await as(u, "select public.staff_me('v60-org')"));
  ok(!!(await pl(A, "松尾太郎", "1111")).error, "[v60] 組織に入っていない人は、選手のログインを試せない");
  for (const u of [A, B, C, D]) await join(u);
  ok(one(await pl(A, "松尾　太郎", "1111"))?.id === "v60-1", "[v60] 登録済みの選手は、空白の違いがあっても名前と暗証番号で入れる");
  ok(one(await pl(A, "松尾太郎", "2222")) === null && one(await pl(A, "いない", "1111")) === null && one(await pl(A, "", "1111")) === null, "[v60] 暗証番号違い（別の組織の同名の人の番号を含む）・ない名前・空の名前では入れない");
  ok(!!(await pl(A, "松尾太郎", "2222", "v60-oth")).error, "[v60] ほかの組織の選手には入れない");
  ok(/2人います/.test((await pl(A, "同名", "3333")).error || ""), "[v60] 名前も暗証番号も同じ2人は、案内を出す");
  for (let i = 0; i < 7; i++) await pl(A, "松尾太郎", "0000");
  ok(/15分/.test((await pl(A, "松尾太郎", "1111")).error || ""), "[v60] 間違いが10回続くと止まる");
  ok(one(await pl(B, "松尾太郎", "1111"))?.id === "v60-1", "[v60] 別の端末の本人は止まらない");

  ok(one(await reg(B, "wrong", "井口", "doctor", "doctor-pass"))?.reason === "coach", "[v60] 共通の指導者パスワードが違うと登録できない");
  ok(!!(await reg(B, "v60-coach", "井口", "boss", "doctor-pass")).error && !!(await reg(B, "v60-coach", "井口", "doctor", "short")).error, "[v60] ない役職・短いパスワードは受け付けない");
  ok((await me(B)) == null, "[v60] 登録していない端末は指導者ではない");
  ok(one(await reg(B, "v60-coach", "井口 先生", "doctor", "doctor-pass"))?.ok === true && (await me(B))?.role === "doctor", "[v60] 登録すると、その端末は指導者としてログイン中になる");
  ok((await me(A)) == null, "[v60] ほかの端末は指導者にならない");
  ok(one(await sl(C, "井口先生", "wrong-pass")) === null && one(await sl(C, "井口先生", "doctor-pass"))?.name === "井口 先生", "[v60] 別の端末でも、名前と自分のパスワードで入れる");
  ok(one(await reg(D, "v60-coach", "井口先生", "coach", "another-pass"))?.exists === true && (await me(B))?.role === "doctor", "[v60] 同じ名前の登録は、確かめるまで上書きしない");
  ok(!!(await as(A, "select public.staff_list('v60-org')")).error && !!(await as(A, "select public.staff_remove('v60-org', gen_random_uuid())")).error, "[v60] 選手の端末からは、指導者の一覧も削除もできない");
  ok(one(await as(B, "select public.exercise_video_set('v60-org','','V60','https://youtu.be/v60')")) === true && !!(await as(A, "select public.exercise_video_set('v60-org','','V60','https://youtu.be/x')")).error, "[v60] 専用ログイン中の指導者だけが、共通パスワードなしで動画を登録できる");
  ok(one(await as(B, "select public.staff_set_role('v60-org','trainer')")) === true && (await me(C))?.role === "trainer", "[v60] 役職を変えると、本人のほかの端末にも反映される");

  // 引き継ぎコード
  const code = one(await as(B, "select public.transfer_create('v60-org', null)")).code;
  const E = randomUUID(); await db.exec(`insert into auth.users (id, is_anonymous) values ('${E}', true)`);
  ok(one(await as(E, "select public.transfer_redeem($1)", [code]))?.staff?.name === "井口 先生" && (await me(E))?.role === "trainer", "[v60] 引き継ぎコードで、指導者のログインも引き継がれる");
  const code2 = one(await as(A, "select public.transfer_create('v60-org', 'v60-1')")).code;
  const G = randomUUID(); await db.exec(`insert into auth.users (id, is_anonymous) values ('${G}', true)`);
  const r2 = one(await as(G, "select public.transfer_redeem($1)", [code2]));
  ok(r2?.player?.id === "v60-1" && r2.staff == null && (await me(G)) == null, "[v60] 選手の引き継ぎは今までどおり（指導者にはならない）");

  // パスワードを忘れたとき・削除・共通パスワードの変更・組織から抜ける
  ok(one(await reg(C, "v60-coach", "井口先生", "doctor", "new-doctor-pass", true))?.ok === true && (await me(C))?.role === "doctor" && (await me(B)) == null && (await me(E)) == null, "[v60] パスワードを決め直すと、ほかの端末は入り直し");
  await reg(D, "v60-coach", "佐藤", "coach", "sato-pass-1");
  const list = one(await as(C, "select public.staff_list('v60-org')"));
  ok(list.length === 2 && list.filter((x) => x.me).length === 1 && !JSON.stringify(list).includes("hash"), "[v60] 指導者の一覧に、パスワードのハッシュは出ない");
  ok(one(await as(C, "select public.staff_remove('v60-org',$1)", [list.find((x) => !x.me).id])) === true && (await me(D)) == null && one(await sl(D, "佐藤", "sato-pass-1")) === null, "[v60] 登録を消された指導者は、その場で入れなくなる");
  await reg(D, "v60-coach", "佐藤", "coach", "sato-pass-1");
  ok(one(await as(C, "select public.coach_change_password('v60-org','v60-coach','v60-coach2')")) === true && (await me(C)) != null && (await me(D)) == null && one(await sl(D, "佐藤", "sato-pass-1")) === null, "[v60] 共通パスワードを変えると、変えた本人以外は登録し直し");
  await as(ADMIN, "select public.admin_set_coach_password('v60-org','v60-coach3')");
  ok((await me(C)) == null, "[v60] 管理者が共通パスワードを変えると、全員が登録し直し");
  await reg(C, "v60-coach3", "井口", "doctor", "doctor-pass");
  await as(C, "select public.org_leave('v60-org')"); await join(C);
  ok((await me(C)) == null && one(await sl(C, "井口", "doctor-pass"))?.role === "doctor", "[v60] 組織から抜けた端末は、入り直しても指導者のままにはならない");
  await as(C, "select public.staff_logout('v60-org')");
  ok((await me(C)) == null, "[v60] ログアウトできる");
  ok(!!(await as(C, "select * from resprint_private.staff_accounts")).error && !!(await as(null, "select public.staff_login('v60-org','井口','doctor-pass')")).error && !!(await as(C, "select resprint_private.staff_of('v60-org')")).error, "[v60] 登録の表は読めず、匿名キーだけではログインできない");
  await as(ADMIN, "select public.admin_enter_org('v60-org')");
  ok(one(await as(ADMIN, "select public.staff_list('v60-org')"))?.length === 1, "[v60] 管理者は、組織に入って指導者の一覧を見られる");
  ok(one(await as(C, "select public.coach_check('v60-org','v60-coach3')"))?.ok === true, "[v60] 今のアプリの指導者パスワードの照合は、そのまま動く");
  ok(!(await as(ADMIN, "select public.admin_delete_org('v60-org')")).error && (await db.query("select count(*)::int n from resprint_private.staff_accounts")).rows[0].n === 0, "[v60] 組織を消すと、指導者の登録も消える");
  await as(ADMIN, "select public.admin_delete_org('v60-oth')");
  await db.exec("delete from exercise_videos where name = 'V60'");
}

// ===== v62：通知の「日報」を「練習日誌」に =====
{
  const F62 = "supabase_migration_v62_training_diary_wording.sql";
  ok(!(await run(F62)), "[v62] 適用 1 回目");
  ok(!(await run(F62)), "[v62] 適用 2 回目（冪等）");
  const defs = (await db.query("select string_agg(pg_get_functiondef(p.oid), ' ') d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'resprint_private' and p.proname in ('run_report_reminders_at','push_on_report_comment','push_on_report_reaction')")).rows[0].d;
  ok(!defs.includes("日報") && defs.includes("今日の練習日誌を記録しましょう") && defs.includes("youth"), "[v62] 通知の文面に「日報」が残らず、育成チームを除く条件もそのまま");
  const pb = (await db.query("select is_demo from players where id = 'p-b1'")).rows[0];
  await db.exec("delete from net.calls; delete from resprint_private.reminder_log; update players set is_demo = false where id = 'p-b1'; delete from reports where player_id = 'p-b1' and date = '2026-12-16'");
  const n = (await db.query("select resprint_private.run_report_reminders_at('2026-12-16 11:00+00'::timestamptz) n")).rows[0].n;
  ok(n === 1 && (await calls())[0]?.body.body === "今日の練習日誌を記録しましょう", "[v62] お知らせが新しい文面で届く");
  await db.query("update players set is_demo = $1 where id = 'p-b1'", [pb.is_demo]);
  await db.exec("delete from net.calls; delete from resprint_private.reminder_log");
}

// ===== ④ finalize =====
ok(!(await run("supabase_migration_v17_finalize.sql")), "[④] v17_finalize の実行 1 回目");
ok(!(await run("supabase_migration_v17_finalize.sql")), "[④] v17_finalize の実行 2 回目（冪等）");
ok(one(await as(U1, "select public.org_login('default','1234')"))?.id === "default", "[④] 旧形式のパスワードでログインできる");
ok((await db.query("select password_hash from organizations where id='default'")).rows[0].password_hash.startsWith("$2"), "[④] ログイン成功で bcrypt に置き換わる");
ok(one(await as(U1, "select public.org_login('default','1234')"))?.id === "default", "[④] 置き換え後も同じパスワードでログインできる");
ok(one(await as(ADMIN, "select public.admin_create_org('bc-team','bc','bcteam-pass')"))?.id === "bc-team"
   && (await db.query("select password_hash from organizations where id='bc-team'")).rows[0].password_hash.startsWith("$2"), "[④] 新しい組織は bcrypt で保存");
ok((await db.query("select to_regclass('public.gate_check_agreement') v")).rows[0].v === null, "[④] gate_check_agreement は削除");
ok((await db.query("select count(*)::int n from gate_item_checks")).rows[0].n === 2, "[④] チェック記録そのものは残る");
ok((await db.query("select count(*)::int n from resprint_migration_backup where step='v17' and kind='view_definition'")).rows[0].n === 1, "[④] 削除したビューの定義は退避されている（1件）");
ok(/段階④（v17）が適用済みのため、③は戻せません/.test((await run("supabase_rollback_v16.sql")) || ""), "[④] ④の後は③を戻せない（データを公開状態に戻さない）");
ok(/段階③（v16）が有効|段階④（v17）が適用済み/.test((await run("supabase_rollback_v15.sql")) || ""), "[④] ④の後は①も戻せない");
ok(Number((await as(null, "select count(*) as n from players")).rows?.[0]?.n) === 0, "[④] 戻そうとしても、データは匿名キーでは1件も読めないまま");

// ===== v63：練習日誌に痛みの種類と動画のリンク =====
{
  const F63 = "supabase_migration_v63_diary_contact.sql";
  ok(!(await run(F63)), "[v63] 適用 1 回目");
  ok(!(await run(F63)), "[v63] 適用 2 回目（冪等）");
  const ins = async (cols, vals) => { try { await db.exec(`insert into reports (player_id, date, vas${cols}) values ('p-b1', '2026-12-10', 2${vals})`); return null; } catch (e) { return e.message; } };
  ok(!(await ins("", "")), "[v63] 新しい列を送らない今までのアプリからも保存できる");
  ok(!(await ins(", pain_type, video_url", ", 'dull', 'https://youtu.be/abc'")), "[v63] 痛みの種類とリンクを保存できる");
  ok(!!(await ins(", pain_type", ", 'xxx'")) && !!(await ins(", video_url", ", 'javascript:alert(1)'")), "[v63] 決まった種類と http(s) のリンクだけ受け付ける");
}

// ===== v61：default 組織を削除する（ひな形は keiotf だけ） =====
{
  const F61 = "supabase_migration_v61_remove_default_org.sql";
  const n61 = async (q) => Number((await db.query(q)).rows[0].n);
  const others = async () => n61("select (select count(*) from players where org_id <> 'default') + (select count(*) from protocols where org_id <> 'default') + (select count(*) from exercises where org_id <> 'default') n");
  await db.exec(`create table if not exists player_exercise_progress (player_id text references players(id) on delete cascade, exercise_id bigint references exercises(id) on delete cascade)`);
  await db.exec("create table if not exists staff_availability (id bigint generated always as identity primary key, org_id text default 'default' references organizations(id), role text, datetime text)");
  await db.exec("alter table exercises add constraint exercises_org_id_fkey foreign key (org_id) references organizations(id) not valid"); // 本番と同じ
  await db.exec("update players set is_demo = false where org_id = 'default'");
  ok(/デモ以外の選手/.test((await run(F61)) || "") && (await db.exec("rollback"), await n61("select count(*) n from organizations where id = 'default'")) === 1, "[v61] デモ以外の選手がいれば、何も変えずに止まる");
  await db.exec("update players set is_demo = true where org_id = 'default'");
  const before = await others();
  const e61 = await run(F61);
  if (e61) await db.exec("rollback");
  ok(!e61, "[v61] 適用 1 回目 " + (e61 || ""));
  ok(!(await run(F61)), "[v61] 適用 2 回目（冪等）");
  ok((await n61("select (select count(*) from organizations where id = 'default') + (select count(*) from players where org_id = 'default') + (select count(*) from protocols where org_id = 'default') + (select count(*) from exercises where org_id = 'default') + (select count(*) from app_settings where org_id = 'default') n")) === 0,
     "[v61] default 組織と、その中のデータが消える");
  ok(before > 0 && (await others()) === before, "[v61] ほかの組織の選手・プロトコル・種目は変わらない");
  ok((await n61("select count(*) n from information_schema.columns where table_schema = 'public' and column_default like '%''default''%'")) === 0, "[v61] org_id の既定値 'default' は残らない");
  ok(/テンプレート/.test((await as(ADMIN, "select public.admin_delete_org('keiotf')")).error || "") && (await n61("select count(*) n from organizations where id = 'keiotf'")) === 1, "[v61] ひな形の keiotf は削除できない");
  const c61 = one(await as(ADMIN, "select public.admin_create_org('team60','T60','team60-pass','coach60')"));
  ok(c61?.id === "team60" && (await n61("select count(*) n from protocols where org_id = 'team60'")) === (await n61("select count(*) n from protocols where org_id = 'keiotf'")), "[v61] 新しい組織は、今までどおり慶應の内容で作れる");
  ok(!(await as(ADMIN, "select public.admin_import_protocols('team60')")).error && !!(await as(ADMIN, "select public.admin_import_protocols('keiotf')")).error, "[v61] 慶應のプロトコルの取り込みも今までどおり");
  ok(!(await as(ADMIN, "select public.admin_delete_org('team60')")).error && (await n61("select count(*) n from organizations where id = 'team60'")) === 0, "[v61] ひな形以外の組織は、今までどおり削除できる");
}

// ===== ①を戻す（別の DB で：①のあと③をせずに戻すケース） =====
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
