// ============================================================
// 画面テスト（スマホ幅 390px）  npm run test:ui
//
//   本物の DB の代わりに、ブラウザの中で決まった応答を返して画面の動きを確かめる。
//   ・本番にも、ネットワークにも触れない（Supabase への通信はすべてこの中で横取りする）
//   ・自分でテスト用にビルドし（.test-dist/）、vite preview で配信してから Chrome で開く
//   ・Chrome は Mac に入っているものを使う（CHROME_PATH で変更可）
// ============================================================
import puppeteer from "puppeteer-core";
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("../../", import.meta.url).pathname;
const OUT = join(ROOT, ".test-dist");
const API = "http://127.0.0.1:59999";
const PORT = 5179;
const BASE = `http://localhost:${PORT}/`;
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${l}`); };

execSync(`npx vite build --outDir ${JSON.stringify(OUT)} --emptyOutDir`, {
  cwd: ROOT, stdio: "ignore", env: { ...process.env, VITE_SUPABASE_URL: API, VITE_SUPABASE_ANON_KEY: "sb_publishable_test" },
});
const preview = spawn("npx", ["vite", "preview", "--outDir", OUT, "--port", String(PORT), "--strictPort"], { cwd: ROOT, stdio: "ignore" });
// Chrome のプロファイルはこのフォルダの中に作る（終わったら消す）
const profile = mkdtempSync(join(ROOT, ".test-profile-"));
let browser;
const cleanup = () => { try { preview.kill(); } catch {} try { rmSync(profile, { recursive: true, force: true }); } catch {} try { rmSync(OUT, { recursive: true, force: true }); } catch {} };
for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE)).ok) break; } catch {} await sleep(250); }

// ---- 決まった応答（テスト用のデータ） ----
const now = new Date();
const iso = (d) => d.toISOString();
const dayStr = (offset) => new Date(now.getTime() + offset * 86400000).toISOString().slice(0, 10);
const phases = Array.from({ length: 10 }, (_, i) => ({ title: `段階${i + 1}の名前`, conditions: [`条件A-${i + 1}`, `条件B-${i + 1}`] }));
const CONTINUE_RULE = { from_phase: 4, categories: ["strength", "eccentric"], label: "Strength / Eccentric", title: "Strength / Eccentric は続ける",
  text: "PHASE 4 以降の Strength / Eccentric は、Jump・Jog・Running を始めたあとも続けます。負荷は少しずつ上げていきます。",
  ack: "次のPHASEに進んでも、Strength / Eccentric は続け、負荷を少しずつ上げていくことを確認しました" };
const protocol = { id: "hs", org_id: "default", name: "ハムストリング肉離れ", total_weeks: 8, phases, video_url: null, classification_scheme: "hamstring", continue_rule: CONTINUE_RULE,
  faq: [{ q: "Mini Hurdle の「狭め」はどのくらい？", a: "身長と同じくらいの幅です。" }] };
// 「続ける種目」の設定がないプロトコル（ほかの怪我）。分類はハムストリングと同じでも、案内は出ないこと
const otherProtocol = { ...protocol, id: "other", name: "前十字靭帯損傷", continue_rule: null };
// 短内転筋肉離れ（v49。ハムストリングと同じ中身で、分類は JISS）
const adductorProtocol = { ...protocol, id: "ad", name: "短内転筋肉離れ", classification_scheme: "jiss" };
const exercises = [
  { id: 1, protocol_id: "hs", name: "Heel Dig ISO", intro_phase: 1, category: "isometric", continues: true, is_gate_exercise: true, sort_order: 10 },
  { id: 5, protocol_id: "hs", name: "Bilateral RDL", intro_phase: 3, category: "strength", continues: true, is_gate_exercise: true, sort_order: 50, prescription: "6〜10回×3set" },
  { id: 9, protocol_id: "hs", name: "Nordic Hamstring", intro_phase: 4, category: "eccentric", continues: true, is_gate_exercise: false, sort_order: 90 },
  { id: 10, protocol_id: "hs", name: "Jump Lv1", intro_phase: 5, category: "jump", continues: true, is_gate_exercise: false, sort_order: 100 },
];
const steps = [
  { id: 14, exercise_id: 5, step_order: 1, label: "Hip Hinge確認・軽負荷", target: "6〜10回×3set" },
  { id: 15, exercise_id: 5, step_order: 2, label: "高い努力度で実施", target: "6〜10回×3set" },
  { id: 16, exercise_id: 5, step_order: 3, label: "通常Strength水準の高負荷", target: "通常設定" },
];
function makeState({ phase = 5, injuryDaysAgo = 20, booked = false, checks = [], protocolId = "hs" } = {}) {
  const st = {
    phase, checks, protocolId, messages: [{ id: 5, player_id: "p-1", sender: "player", content: "よろしくお願いします", is_read: true, created_at: iso(now) }],
    consult: [], slots: [
      { id: "slot-1", org_id: "default", datetime: `${dayStr(3)} 18:00`, booked_by: booked ? "p-1" : null, matched_roles: ["coach", "doctor"], zoom_url: null },
      // 時間が過ぎた空き枠：どの画面にも出さない
      { id: "slot-past", org_id: "default", datetime: `${dayStr(-2)} 10:00`, booked_by: null, matched_roles: ["coach", "doctor"], zoom_url: null },
    ],
    availability: [
      { id: 1, org_id: "default", role: "coach", datetime: `${dayStr(5)} 18:00` },
      { id: 2, org_id: "default", role: "doctor", datetime: `${dayStr(5)} 18:00` },
      { id: 3, org_id: "default", role: "trainer", datetime: `${dayStr(6)} 18:00` },
      // 時間が過ぎた空き時間（2人そろっていても公開の対象にしない・一覧に出さない）
      { id: 4, org_id: "default", role: "coach", datetime: `${dayStr(-2)} 10:00` },
      { id: 5, org_id: "default", role: "doctor", datetime: `${dayStr(-2)} 10:00` },
    ],
    injury: dayStr(-injuryDaysAgo), posts: [], patches: [],
  };
  st.player = () => ({ id: "p-1", org_id: "default", name: "山田 太郎", pin: "1111", protocol_id: st.protocolId, current_phase: st.phase, checklist: [], sos: false,
    injury_date: st.injury, booked_slot_id: st.slots.find((s) => s.booked_by === "p-1")?.id ?? null,
    reinjury_date: st.reinjury || null,
    bamic_grade: "1b", hamstring_muscle: "biceps_femoris", hamstring_location: "mid_distal", is_demo: Boolean(st.isDemo),
    completed_at: st.completedAt || null, moved_to_returned_at: st.movedAt || null, reports: st.reports || [], messages: st.messages, treatments: [], phase_history: st.phaseHistory || [], player_exercise_progress: [], report_comments: st.reportComments || [], consultation_requests: st.consult });
  return st;
}
function respond(st, url, method, body) {
  const u = new URL(url); const p = u.pathname;
  let json = null;
  try { json = body ? JSON.parse(body) : null; } catch { json = null; } // 写真・動画の本体は JSON ではない
  if (method !== "GET" && !p.startsWith("/auth/") && !p.includes("/rpc/")) (method === "POST" ? st.posts : st.patches).push({ p, q: u.search, b: json });
  if (p === "/auth/v1/signup") return { access_token: "t", refresh_token: "r", expires_in: 3600, user: { id: "00000000-0000-0000-0000-000000000001", is_anonymous: true } };
  if (p === "/auth/v1/token" && u.search.includes("password")) return { access_token: "adm", refresh_token: "radm", expires_in: 3600, user: { id: "00000000-0000-0000-0000-0000000000ad", is_anonymous: false } };
  if (p.startsWith("/auth/v1/")) { if (p.endsWith("/logout")) st.logouts = (st.logouts || 0) + 1; return {}; }
  // v59：管理者
  if (p === "/rest/v1/rpc/admin_whoami") return true;
  if (p === "/rest/v1/rpc/admin_list_orgs") return [{ id: "default", name: "テスト組織", player_count: 1, has_password: true, has_coach_password: true }, { id: "fc-b", name: "とても長い名前のサッカークラブ・ジュニアユース・アカデミー", player_count: 2, has_password: true, has_coach_password: false }, { id: "keiotf", name: "慶應", player_count: 9, has_password: true, has_coach_password: true }];
  if (p === "/rest/v1/rpc/admin_org_kinds") return [];
  if (p === "/rest/v1/rpc/admin_signup_link_list") return [];
  if (p === "/rest/v1/rpc/admin_enter_org") { st.entered = [...(st.entered || []), json.p_id]; return st.enterFails ? { __status: 403 } : { id: json.p_id, name: json.p_id === "default" ? "テスト組織" : "とても長い名前のサッカークラブ・ジュニアユース・アカデミー" }; }
  if (p === "/rest/v1/rpc/org_leave") { st.left = [...(st.left || []), json.p_org_id]; return null; }
  if (p === "/rest/v1/rpc/org_login") return { id: "default", name: "テスト組織" };
  if (p === "/rest/v1/rpc/org_renew") return st.renewFails ? false : true;
  if (p === "/rest/v1/rpc/signup_check") return st.signupCheck || { ok: true, expires_at: iso(new Date(Date.now() + 86400000)) };
  if (p === "/rest/v1/rpc/signup_create_org") { st.signupArgs = json; return { id: json.p_id, name: json.p_name, copied: { protocols: 2, exercises: 62 }, coach_password_set: true }; }
  if (p.startsWith("/storage/v1/object/sign/attachments/")) return { signedURL: "/object/sign/attachments/" + p.split("/sign/attachments/")[1] + "?token=t" };
  if (p === "/rest/v1/rpc/coach_check") return { set: true, ok: json?.p_password === "coach" };
  // v60：専用ログイン（st.staffMe：この端末でログイン中の指導者）
  if (p === "/rest/v1/rpc/player_login") return json?.p_name?.replace(/\s/g, "") === "山田太郎" && json?.p_pin === "1111" ? { id: "p-1", name: "山田 太郎" } : null;
  if (p === "/rest/v1/rpc/staff_me") return st.staffMeFails ? { __status: 500 } : st.staffMe || null;
  if (p === "/rest/v1/rpc/staff_login") { if (json?.p_name !== "井口" || json?.p_password !== "my-password") return null; return (st.staffMe = { id: "s-1", name: "井口", role: "doctor" }); }
  if (p === "/rest/v1/rpc/staff_register") {
    st.staffRegs = [...(st.staffRegs || []), json];
    if (json.p_coach_password !== "coach") return { ok: false, reason: "coach" };
    if (st.staffExists && !json.p_replace) return { ok: false, exists: true };
    st.staffMe = { id: "s-1", name: json.p_name, role: json.p_role };
    return { ok: true, ...st.staffMe };
  }
  if (p === "/rest/v1/rpc/staff_logout") { st.staffMe = null; return null; }
  if (p === "/rest/v1/rpc/staff_set_role") { st.staffMe = { ...st.staffMe, role: json.p_role }; return true; }
  if (p === "/rest/v1/rpc/staff_list") return [...(st.staffMe ? [{ ...st.staffMe, me: true }] : []), ...(st.otherStaff || [])];
  if (p === "/rest/v1/rpc/staff_remove") { st.otherStaff = (st.otherStaff || []).filter((x) => x.id !== json.p_id); return true; }
  if (p === "/rest/v1/rpc/terms_status") return st.terms ? { version: st.terms.version, body: st.terms.body, accepted: Boolean(st.termsAccepted) } : null;
  if (p === "/rest/v1/rpc/terms_accept") { st.termsAccepted = json.p_version; return true; }
  if (p === "/rest/v1/staff_notes") {
    if (method === "POST") { const row = { id: 50 + (st.notes || []).length, created_at: iso(new Date()), ...json }; st.notes = [row, ...(st.notes || [])]; return [row]; }
    if (method === "DELETE") { st.notes = []; return null; }
    return st.notes || [];
  }
  if (p === "/rest/v1/exercise_logs") {
    if (method === "POST") { st.logs = [...(st.logs || []), json]; return [json]; }
    if (method === "DELETE") { st.logs = []; return null; }
    return st.logs || [];
  }
  if (p === "/rest/v1/rpc/transfer_create") { st.transferCreated = (st.transferCreated || 0) + 1; return { code: "48151623", expires_at: iso(new Date(Date.now() + 1800000)) }; }
  if (p === "/rest/v1/rpc/transfer_redeem") return json?.p_code === "48151623" ? { org: { id: "default", name: "テスト組織" }, player: { id: "p-1", name: "山田 太郎" } } : null;
  // v54：育成チーム（st.youth のときだけ）・保護者
  if (p === "/rest/v1/organizations") return [{ id: "default", name: "テスト組織", ...(st.youth ? { team_type: "youth", guardian_enabled: true } : {}) }];
  if (p === "/rest/v1/youth_consents") return st.consents || [];
  if (p === "/rest/v1/rpc/youth_consent_record_paper") { const row = { id: 1, method: "paper", version: null, created_at: iso(new Date()) }; st.consents = [row, ...(st.consents || [])]; return row; }
  if (p === "/rest/v1/guardian_links") {
    if (method === "DELETE") { st.glinks = []; return null; }
    const pid = /player_id=eq\.([^&]+)/.exec(decodeURIComponent(u.search))?.[1];
    return (st.glinks || []).filter((l) => !pid || l.player_id === pid);
  }
  if (p === "/rest/v1/guardian_messages") {
    if (method === "POST") { const rows = (Array.isArray(json) ? json : [json]).map((j, i) => ({ id: 700 + (st.gmsgs || []).length + i, created_at: iso(new Date()), ...j })); st.gmsgs = [...(st.gmsgs || []), ...rows]; return rows; }
    const pid = /player_id=eq\.([^&]+)/.exec(decodeURIComponent(u.search))?.[1];
    return (st.gmsgs || []).filter((m) => !pid || m.player_id === pid);
  }
  if (p === "/rest/v1/guardian_message_reactions") {
    if (method === "POST") { const row = { id: 500 + (st.gsid = (st.gsid || 0) + 1), created_at: iso(new Date()), ...json }; st.gstamps = [...(st.gstamps || []), row]; return [row]; }
    if (method === "DELETE") { const id = Number(/id=eq\.(\d+)/.exec(u.search)?.[1]); st.gstamps = (st.gstamps || []).filter((x) => x.id !== id); return null; }
    return st.gstamps || [];
  }
  if (p === "/rest/v1/media_attachments") {
    if (method === "POST") { const row = { id: 880, ...json }; st.media = [...(st.media || []), row]; return [row]; }
    return st.media || [];
  }
  if (p.startsWith("/storage/v1/object/attachments/") && method === "POST") return { Key: p };
  if (p === "/rest/v1/reports" && method === "PATCH") { st.reportPatch = json; return [{ id: Number(/id=eq\.(\d+)/.exec(u.search)?.[1]), ...json }]; }
  if (p === "/rest/v1/report_pain_sites" && method === "DELETE") return null;
  if (p === "/rest/v1/consultation_requests" && method === "POST") { st.consultPosts = [...(st.consultPosts || []), json]; return [json]; }
  if (p === "/rest/v1/rpc/guardian_invite_create") return { code: "abcd2345ef", expires_at: iso(new Date(Date.now() + 14 * 86400000)) };
  if (p === "/rest/v1/rpc/guardian_invite_check") return json?.p_code === "abcd2345ef" ? { ok: true, player_name: "山田 太郎", org_name: "テスト組織" } : { ok: false, reason: "not_found" };
  if (p === "/rest/v1/rpc/youth_consent_current") return { version: 1, body: "同意の文面（仮）" };
  if (p === "/rest/v1/rpc/guardian_redeem") { st.redeem = json; st.gchildren = [{ player_id: "p-1", name: "山田 太郎", org_name: "テスト組織", team_type: "youth" }]; return { ok: true, player_id: "p-1" }; }
  if (p === "/rest/v1/rpc/guardian_children") return st.gchildren || [];
  if (p === "/rest/v1/rpc/guardian_reports") { st.grArgs = json; return json?.p_player_id === "p-1" ? st.greports || [] : { __status: 403 }; }
  if (p === "/rest/v1/rpc/guardian_messages_list") return st.gmsgs || [];
  if (p === "/rest/v1/rpc/guardian_nutrition_videos") return JSON.stringify([{ title: "朝ごはん", url: "https://www.youtube.com/watch?v=abc" }]);
  if (p === "/rest/v1/rpc/guardian_send") { st.gmsgs = [...(st.gmsgs || []), { id: 800, sender: "guardian", guardian_name: "母", content: json.p_content, created_at: iso(new Date()) }]; return { id: 800 }; }
  if (p === "/rest/v1/rpc/guardian_consult_request") { st.gconsult = json; return { id: 1 }; }
  if (p === "/rest/v1/protocols") return st.protocolRows || [protocol, otherProtocol, adductorProtocol];
  if (p === "/rest/v1/player_directory") return [{ id: "p-1", name: "山田 太郎" }];
  if (p === "/rest/v1/exercises") return (st.exerciseRows || exercises).map((e) => ({ ...e, org_id: "default", protocol_id: st.protocolId }));
  if (p === "/rest/v1/exercise_videos") return Object.entries(st.videos || {}).map(([name, video_url]) => ({ name, video_url }));
  if (p === "/rest/v1/rpc/same_injury_remaining_days") { st.remainArgs = json; return st.remaining === undefined ? { __status: 404 } : st.remaining; }
  if (p === "/rest/v1/rpc/same_injury_return_days") { st.returnArgs = json; return st.returnDays === undefined ? { __status: 404 } : st.returnDays; }
  if (p === "/rest/v1/rpc/same_injury_phase_compare") { st.compareArgs = json; return st.compare === undefined ? { __status: 404 } : st.compare; }
  if (p === "/rest/v1/rpc/exercise_video_set") { st.videoSets = [...(st.videoSets || []), json]; return true; }
  if (p === "/rest/v1/report_comments") {
    if (method === "POST") { const row = { id: 90 + (st.reportComments || []).length, created_at: iso(new Date()), ...json }; st.reportComments = [...(st.reportComments || []), row]; return [row]; }
    return st.reportComments || [];
  }
  if (p === "/rest/v1/report_reactions") {
    if (st.noReactionTable) return { __status: 404 };
    if (method === "POST") { const row = { id: 60 + (st.rid = (st.rid || 0) + 1), created_at: iso(new Date()), ...json }; st.reactions = [...(st.reactions || []), row]; return [row]; }
    if (method === "DELETE") { const id = Number(/id=eq\.(\d+)/.exec(u.search)?.[1]); st.reactions = (st.reactions || []).filter((x) => x.id !== id); return null; }
    return st.reactions || [];
  }
  if (p === "/rest/v1/meeting_notes") {
    if (method === "POST") { const row = { id: 70 + (st.meetingNotes || []).length, created_at: iso(new Date()), ...json }; st.meetingNotes = [row, ...(st.meetingNotes || [])]; return [row]; }
    return st.meetingNotes || [];
  }
  if (p === "/rest/v1/offsite_domains") return [{ id: "A", code: "A", title: "上半身", purpose: null, sort_order: 1 }];
  if (p === "/rest/v1/offsite_items") return [
    { id: 1, domain_id: "A", name: "ベンチプレス", load_type: "unloaded", region: "upper_body", sort_order: 1 },
    { id: 2, domain_id: "A", name: "懸垂", load_type: "partial", region: "upper_body", sort_order: 2 },
  ];
  if (p === "/rest/v1/player_offsite_selections") {
    if (method === "POST") { st.offsiteSel = [...(st.offsiteSel || []), json.item_id]; return [json]; }
    if (method === "DELETE") { const id = Number(/item_id=eq\.(\d+)/.exec(u.search)?.[1]); st.offsiteSel = (st.offsiteSel || []).filter((x) => x !== id); return null; }
    return (st.offsiteSel || []).map((item_id) => ({ item_id }));
  }
  if (p === "/rest/v1/player_offsite_custom_items") {
    if (st.noCustomTable) return { __status: 404 };
    if (method === "POST") { const row = { id: 40 + (st.offsiteCustom || []).length, created_at: iso(new Date()), ...json }; st.offsiteCustom = [...(st.offsiteCustom || []), row]; return [row]; }
    if (method === "DELETE") { const id = Number(/id=eq\.(\d+)/.exec(u.search)?.[1]); st.offsiteCustom = (st.offsiteCustom || []).filter((x) => x.id !== id); return null; }
    return st.offsiteCustom || [];
  }
  if (p === "/rest/v1/player_reinjuries") {
    if (method === "POST") { const row = { id: 40 + (st.reinjuries || []).length, created_at: iso(new Date()), ...json }; st.reinjuries = [row, ...(st.reinjuries || [])]; return [row]; }
    return st.reinjuries || [];
  }
  if (p === "/rest/v1/exercise_steps") return steps;
  if (p === "/rest/v1/gate_item_checks" && method === "GET") return st.checks;
  if (p === "/rest/v1/app_settings") {
    const key = method === "POST" ? json.key : (u.searchParams.get("key") || "").replace(/^eq\./, "");
    if (key === "quick_replies") {
      if (method === "POST") { st.quickReplies = json.value; return [json]; }
      return st.quickReplies ? [{ value: st.quickReplies }] : [];
    }
    if (method === "POST") { st.meetingUrl = json.value; return [json]; }
    return st.meetingUrl ? [{ value: st.meetingUrl }] : [];
  }
  if (p === "/rest/v1/staff_availability" && method === "GET") return st.availability;
  if (p === "/rest/v1/staff_availability" && method === "POST") {
    const rows = (Array.isArray(json) ? json : [json]).map((r, i) => ({ id: 500 + st.availability.length + i, ...r }));
    st.availability.push(...rows);
    // DB のトリガー（v42）の代わり：2人以上そろった日時を公開する
    for (const r of rows) {
      const roles = [...new Set(st.availability.filter((a) => a.datetime === r.datetime).map((a) => a.role))];
      if (roles.length >= 2 && !st.slots.some((x) => x.datetime === r.datetime)) st.slots.push({ id: `slot-auto-${st.slots.length + 1}`, org_id: "default", datetime: r.datetime, booked_by: null, matched_roles: roles, zoom_url: null });
    }
    return rows;
  }
  if (p === "/rest/v1/slots") {
    if (st.noOpenSlots) return [];
    if (method === "PATCH") { const id = /id=eq\.([^&]+)/.exec(u.search)?.[1]; const s = st.slots.find((x) => x.id === id); if (s) Object.assign(s, json); return s ? [s] : []; }
    if (method === "POST") { const added = (Array.isArray(json) ? json : [json]).map((r, i) => ({ id: `slot-${st.slots.length + 1 + i}`, booked_by: null, zoom_url: null, ...r })); st.slots.push(...added); return added; }
    return st.slots;
  }
  if (p === "/rest/v1/reports" && method === "POST") { const row = { id: 900 + (st.reports || []).length, created_at: iso(new Date()), ...json }; st.reports = [...(st.reports || []), row]; return [row]; }
  // v15.40：毎日のコンディション（v47）
  if (p === "/rest/v1/org_condition_settings") {
    if (method === "POST") { st.condSettings = json; return [json]; }
    return st.condSettings ? [st.condSettings] : [];
  }
  if (p === "/rest/v1/condition_alerts") return st.alerts || [];
  if (p === "/rest/v1/report_pain_sites" && method === "POST") { st.painSites = [...(st.painSites || []), ...json]; return json; }
  if (p === "/rest/v1/rpc/injury_start") { st.injuryStart = json; return 77; }
  if (p === "/rest/v1/messages") {
    if (method === "POST" && Array.isArray(json)) { const rows = json.map((j, i) => ({ id: 300 + i, is_read: false, created_at: iso(new Date()), ...j })); st.messages.push(...rows); return rows; }
    if (method === "POST") { const row = { id: 100 + st.messages.length, is_read: false, created_at: iso(new Date()), ...json }; st.messages.push(row); return [row]; }
    return st.messages;
  }
  if (p === "/rest/v1/players") {
    if (u.searchParams.get("select") === "pin") return [{ pin: "1111" }];
    if (method === "PATCH" && json?.current_phase) st.phase = json.current_phase;
    if (method === "PATCH" && json && "completed_at" in json) st.completedAt = json.completed_at;
    if (method === "PATCH" && json?.reinjury_date) st.reinjury = json.reinjury_date;
    if (method === "PATCH" && json && "moved_to_returned_at" in json) st.movedAt = json.moved_to_returned_at;
    if (method === "PATCH" && json && "is_demo" in json) st.isDemo = json.is_demo;
    return st.playerRows || [st.player(), ...(st.extraPlayers || [])];
  }
  if (p === "/rest/v1/injuries" && method === "GET") return st.injuries || [];
  if (method !== "GET") return [Array.isArray(json) ? json[0] : json || {}];
  return [];
}
// skipInstall：スマホのブラウザで出る「ホーム画面に追加」の全画面を、あらかじめ「今回だけブラウザで使う」にしておく
// skipNotify：通知の案内（全画面）を、あらかじめ「あとで」にしておく
async function newPage(st, { seenGuide = true, skipInstall = true, skipNotify = true } = {}) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.emulate({ viewport: { width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" });
  p.errs = []; p.on("pageerror", (e) => p.errs.push(String(e)));
  await p.setRequestInterception(true);
  p.on("request", (r) => {
    if (!r.url().startsWith(API)) return r.continue();
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" };
    if (r.method() === "OPTIONS") return r.respond({ status: 204, headers: cors });
    const out = respond(st, r.url(), r.method(), r.postData());
    if (out && out.__status) return r.respond({ status: out.__status, contentType: "application/json", headers: cors, body: JSON.stringify({ message: "relation does not exist" }) });
    r.respond({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify(out) });
  });
  await p.evaluateOnNewDocument((seen, skip, skipN) => { try {
    if (seen) { localStorage.setItem("resprint.guideSeen.p-1", "1"); ["child", "guardian", "staff"].forEach((r) => localStorage.setItem("resprint.youthGuideSeen." + r, "1")); }
    if (skip) sessionStorage.setItem("resprint.installSkip", "1");
    if (skipN) { sessionStorage.setItem("resprint.notifySkip.player", "1"); sessionStorage.setItem("resprint.notifySkip.coach", "1"); }
  } catch {} }, seenGuide, skipInstall, skipNotify);
  return p;
}
const text = (p) => p.evaluate(() => document.body.innerText);
async function clickText(p, label, sel = "button") {
  for (const e of await p.$$(sel)) {
    const t = await e.evaluate((n) => (n.offsetParent !== null ? n.innerText.trim() : ""));
    // 画面下の固定タブに重なる位置でも押せるよう、要素を画面の中ほどへ送ってから押す
    if (t && t.includes(label)) { await e.evaluate((n) => n.scrollIntoView({ block: "center" })); await e.click(); return; }
  }
  throw new Error("ボタンが見つからない: " + label);
}
async function orgLogin(p) {
  await p.goto(BASE, { waitUntil: "networkidle0" });
  await p.type('input[autocomplete="username"]', "default"); await p.type('input[type="password"]', "org-pass-1234");
  await p.keyboard.press("Enter"); await sleep(1200);
}
async function playerLogin(p) {
  await orgLogin(p);
  await p.type('[data-testid="player-login-name"]', "山田太郎");
  await p.type('input[maxlength="4"]', "1111"); await p.keyboard.press("Enter"); await sleep(1500);
}
// 指導者の登録（v15.64）。role は画面の表示名
async function staffRegister(p, { role = "コーチ", name = "井口", coach = "coach", password = "my-password" } = {}) {
  await p.type('[data-testid="staff-coach-password"]', coach);
  await p.type('[data-testid="staff-login-name"]', name);
  for (const e of await p.$$("button")) { if ((await e.evaluate((n) => n.innerText.trim())) === role) { await e.click(); break; } }
  await p.type('[data-testid="staff-login-password"]', password);
  await clickText(p, "登録して始める"); await sleep(1500);
}
async function coachLogin(p, role = "コーチ") {
  await orgLogin(p);
  await clickText(p, "指導者"); await sleep(500);
  await clickText(p, "はじめて使う方"); await sleep(300);
  await staffRegister(p, { role });
}
// 使い方を上から下までスクロールする（スクロールで出てくる写真・説明を全部出す）。start：最後に「はじめる」を押す
async function readGuide(p, { start = true } = {}) {
  const h = await p.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= h; y += 500) { await p.evaluate((v) => window.scrollTo(0, v), y); await sleep(90); }
  await sleep(700);
  if (start) await finishGuide(p);
}
async function finishGuide(p) { await clickText(p, "はじめる"); await sleep(900); }
const noOverflow = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
// STEP="…" を付けると、名前にその文字を含む確認だけを動かす（失敗した分の再確認用）
async function step(name, fn) { if (process.env.STEP && !name.includes(process.env.STEP)) return; try { await fn(); } catch (e) { ok(false, `${name}: ${e.message}`); } }

try {
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, userDataDir: profile, timeout: 180000, protocolTimeout: 180000,
    args: process.getuid?.() === 0 ? ["--no-sandbox"] : [] });  // クラウドの環境（root）でも動かすため

  await step("ログイン画面", async () => {
    const p = await newPage(makeState());
    await p.goto(BASE, { waitUntil: "networkidle0" });
    const btns = await p.$$eval("button", (a) => a.map((n) => n.innerText.trim()));
    ok(!btns.some((x) => x.includes("管理者")), "ログイン画面に「管理者」の切り替えが出ない");
    ok(await p.$eval('[data-testid="login-logo"] [aria-label="RE:SPRINT"]', (n) => n.getBoundingClientRect().width > 150), "ログイン画面にロゴが出る");
    for (let i = 0; i < 5; i++) { await p.click('[data-testid="login-logo"]'); await sleep(80); }
    await sleep(300);
    ok((await text(p)).includes("管理者ログイン"), "アイコンを5回タップすると管理者ログインが出る");
  });

  await step("選手：タブ・免責文・使い方", async () => {
    const p = await newPage(makeState({ injuryDaysAgo: 3 }), { seenGuide: false });
    await playerLogin(p);
    ok((await p.$('[data-testid="usage-guide"]')) && !(await p.$("nav")), "初めての選手は使い方から始まり、見終わるまで下のタブは出ない");
    await p.reload({ waitUntil: "networkidle0" }); await sleep(900);
    ok((await p.$('[data-testid="guide-start"]')) && !(await p.$("nav")), "途中で閉じても、次に開くとまた使い方から始まる");
    ok((await p.$$eval('[data-testid="usage-guide"] .reveal', (a) => a.filter((n) => !n.classList.contains("reveal-in")).length)) > 5, "下のほうの写真と説明は、まだ出ていない");
    await readGuide(p, { start: false });
    ok((await p.$$(".reveal:not(.reveal-in)")).length === 0, "スクロールすると、写真と説明が全部出てくる");
    ok(await noOverflow(p), "使い方：横にはみ出さない");
    await finishGuide(p);
    ok((await p.$("#gate-panel")) && !(await p.$('[data-testid="usage-guide"]')), "「はじめる」を押すとホームに移る");
    await p.reload({ waitUntil: "networkidle0" }); await sleep(900);
    ok((await p.$("nav")) && !(await p.$('[data-testid="usage-guide"]')), "見終わった選手には、次からは出ない");
    await clickText(p, "使い方", "nav button"); await sleep(400);
    ok((await p.$('[data-testid="usage-guide"]')) && !(await p.$('[data-testid="guide-start"]')), "使い方は「使い方」のタブからいつでも見返せる");
    const tabs = await p.$$eval("nav button", (a) => a.map((n) => n.innerText.replace(/\d+/g, "").trim()));
    ok(tabs.join("/") === "ホーム/補助トレ/練習日誌/面談/使い方/その他", "選手の下タブが6つ（チャットは「練習日誌」の中）");
    let t = await text(p);
    ok(t.includes("練習日誌を記録する") && !t.includes("Strength / Eccentric") && !t.includes("書きかけでアプリを閉じても") && !t.includes("通知を受け取る"), "使い方に、続ける種目・書きかけ・通知の説明は出ない（v15.84）");
    for (const [label, want] of [["ホーム", false], ["補助トレ", false], ["練習日誌", false], ["面談", false], ["その他", true]]) {
      await clickText(p, label, "nav button"); await sleep(400);
      ok((await text(p)).includes("このアプリは診断を行いません") === want && (await noOverflow(p)), `「${label}」：免責文は${want ? "出る" : "出ない"}・横にはみ出さない`);
    }
    await clickText(p, "ホーム", "nav button"); await sleep(300);
    ok(!(await text(p)).includes("面談をしましょう"), "受傷から2週間たっていない選手には、面談の案内は出ない");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));
  });

  await step("選手：GATE と補助トレーニングの違い（v15.59）", async () => {
    const st = makeState({ phase: 5, injuryDaysAgo: 3 });
    const p = await newPage(st);
    const shot = async (n) => { if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/" + n + ".png", fullPage: true }); };
    await playerLogin(p);
    await clickText(p, "ホーム", "nav button"); await sleep(600);
    let t = await text(p);
    ok(t.includes("PHASE 6 に進む条件：GATE（0/2）") && t.includes("補助トレーニングを全部やり終えていなくても進めます"), "GATE の見出しと、進む条件は GATE だけという文が出る");
    ok(t.indexOf("に進む条件：GATE") < t.indexOf("Strength / Eccentric は続ける"), "GATE が続ける種目の案内より上に出る");
    await shot("gate-home");
    await clickText(p, "PHASE を進める", "button"); await sleep(1000);
    const top = await p.evaluate(() => document.getElementById("gate-panel").getBoundingClientRect().top);
    ok(top >= 0 && top < 400, "「PHASE を進める」で GATE まで送る " + top);
    // 補助トレーニングを1つも記録しなくても、GATE がそろえば進める
    st.checks = [0, 1].map((i) => ({ id: i + 1, player_id: "p-1", phase_number: 5, item_index: i, checker_role: "self", result: true, created_at: iso(now) }));
    await p.reload({ waitUntil: "networkidle0" }); await sleep(800);
    await clickText(p, "ホーム", "nav button"); await sleep(600);
    await p.click('#gate-panel input[type="checkbox"]'); await sleep(200);
    ok(await p.$$eval("#gate-panel button", (a) => a.some((n) => n.innerText.includes("次のPHASEへ進む") && !n.disabled)) && !(st.logs || []).length, "補助トレーニングの記録がなくても、次の PHASE へ進むボタンが押せる");
    await clickText(p, "補助トレ", "nav button"); await sleep(900);
    t = await text(p);
    ok(t.includes("補助トレーニング（PHASE 5時点）") && t.includes("何をやればいいかわからない日に取り組むトレーニングです") && !t.includes("GATE種目外"), "補助トレーニングの画面に、どんな日に取り組むかが出る");
    ok(await noOverflow(p), "横にはみ出さない");
    await shot("gate-hojo");
    await clickText(p, "練習日誌", "nav button"); await sleep(600);
    ok((await p.$('#diary-text')) && (await text(p)).includes("今日のメニューと気づき") && !(await text(p)).includes("本音"), "自由記述の欄は「今日のメニューと気づき」");
    await shot("gate-report");
    await clickText(p, "使い方", "nav button"); await sleep(500);
    t = await text(p);
    ok(t.includes("PHASE は、復帰までの段階") && t.includes("PHASE 1 から PHASE 10") && t.includes("GATE は、次の PHASE に進む条件") && t.includes("何をやればいいかわからない日に取り組むトレーニングです") && !t.includes("補助トレーニングも休みます"), "使い方に、PHASE・GATE・補助トレーニングの説明が1つずつ出る");
    ok(["困ったときは SOS", "全体復帰までの日数の目安", "これまでの PHASE でやってきた種目", "実際の重さ・タイムに換算"].every((x) => t.includes(x)), "使い方に、SOS・復帰の目安・種目の並び・重さの換算の説明がある");
    const shots = await p.$$eval('[data-testid="guide-shot"]', (a) => a.map((n) => n.complete && n.naturalWidth > 0));
    ok(shots.length === (await p.$$('[data-testid="guide-title"]')).length && shots.every(Boolean), "使い方のどの項目にも、実際の画面の写真が出る " + shots.length);
    await readGuide(p, { start: false });
    await shot("gate-guide");
    await p.setViewport({ width: 1280, height: 800 }); await sleep(900);
    await readGuide(p, { start: false });
    ok(await p.$$eval('[data-testid="guide-shot"]', (a) => a.every((n) => { const s = n.closest("section").getBoundingClientRect(), r = n.getBoundingClientRect(); return r.height > r.width * 1.5 && r.left > s.left + s.width / 2; })) && (await noOverflow(p)), "パソコンの幅では、縦長の写真の横に見出しと説明が並ぶ");
    await shot("gate-guide-pc");
    await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));
  });

  await step("選手：ホーム画面への追加（全画面）と引き継ぎコード", async () => {
    const st = makeState({ injuryDaysAgo: 3 });
    const p = await newPage(st, { seenGuide: false, skipInstall: false });
    await playerLogin(p);
    let t = await text(p);
    ok(t.includes("練習日誌を記録する") && !t.includes("ホーム画面に追加してください"), "初めての選手：使い方を読んでいる間は、追加の画面は出ない");
    await readGuide(p, { start: false });
    ok(!(await text(p)).includes("ホーム画面に追加してください"), "一番下までスクロールしても、「はじめる」を押すまでは切り替わらない");
    await finishGuide(p);
    t = await text(p);
    ok(t.includes("ホーム画面に追加してください") && t.includes("引き継ぎコードをコピーする"), "使い方の「はじめる」を押すと、全画面の「ホーム画面に追加してください」に切り替わる");
    ok(t.includes("4815 1623") && st.transferCreated === 1, "iPhone では引き継ぎコードが1回だけ作られて表示される");
    ok(await p.evaluate(() => !document.elementFromPoint(195, 820).closest("nav")), "追加の画面が全体を覆い、下のタブは押せない");
    ok(await noOverflow(p), "横にはみ出さない");
    await clickText(p, "今回だけブラウザで使う"); await sleep(500);
    t = await text(p);
    ok(!t.includes("ホーム画面に追加してください") && !!(await p.$("#gate-panel")), "「今回だけブラウザで使う」で先へ進める");
    await clickText(p, "ホーム", "nav button"); await sleep(400);
    ok(!(await text(p)).includes("あなたの名前") && !(await p.$('input[placeholder^="あなたの名前"]')), "GATE に「あなたの名前」の入力欄は出ない");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));

    // 2回目以降（使い方は既読）：開いたらすぐ追加の画面
    const p2 = await newPage(makeState({ injuryDaysAgo: 3 }), { seenGuide: true, skipInstall: false });
    await playerLogin(p2);
    ok((await text(p2)).includes("ホーム画面に追加してください"), "登録済みの選手がスマホのブラウザで開くと、すぐ追加の画面になる");

    // ホーム画面のアプリ側：引き継ぎコードを貼ると、組織・選手のログインがそのまま引き継がれる
    const p3 = await newPage(makeState({ injuryDaysAgo: 3 }), { seenGuide: false });
    await p3.goto(BASE, { waitUntil: "networkidle0" });
    t = await text(p3);
    ok(t.includes("招待リンク・引き継ぎコードで入る") && t.includes("貼り付けて入る"), "ログイン画面に、引き継ぎコードの貼り付け口がある");
    const box = 'input[placeholder^="ここに長押し"]';
    await p3.type(box, "RE:SPRINT 引き継ぎコード：9999 9999"); await sleep(1200);
    ok((await text(p3)).includes("引き継ぎコードが違うか"), "違うコードでは入れず、案内が出る");
    await p3.click(box, { clickCount: 3 }); await p3.keyboard.press("Backspace");
    await p3.type(box, "RE:SPRINT 引き継ぎコード：4815 1623"); await sleep(2500);
    t = await text(p3);
    ok(t.includes("山田 太郎") && t.includes("今日の練習日誌を記録する") && !t.includes("選手のログイン"), "正しいコードを貼ると、暗証番号なしでその選手の画面が開く");
    ok(p3.errs.length === 0, "例外なし " + p3.errs.join("|"));
  });

  await step("選手：面談の案内と予約", async () => {
    const st = makeState({ injuryDaysAgo: 20 });
    const p = await newPage(st);
    await playerLogin(p);
    let t = await text(p);
    ok(t.includes("面談をしましょう") && t.includes("受傷から20日"), "受傷から2週間を過ぎて面談がまだの選手に「面談をしましょう」が出る");
    ok(t.includes("面談の枠を選ぶ") && !t.includes("面談を申し込む"), "公開中の枠があれば「面談の枠を選ぶ」だけが出る");
    ok(!t.includes("翌日の練習日誌を待っています"), "「翌日」の自動項目は出ない");
    await clickText(p, "この枠で予約"); await sleep(1200);
    t = await text(p);
    ok(t.includes("面談が決まりました") && t.includes("面談の予定："), "予約すると「面談が決まりました」と予定が出て、案内は予定の表示に変わる");
    ok(!t.includes("面談をしましょう"), "予約後は「面談をしましょう」が消える");
    const msg = st.posts.find((x) => x.p === "/rest/v1/messages");
    ok(msg?.b?.sender === "player" && msg.b.content.includes("【面談の予約】"), "予約はチャットにも記録され、指導者に未読として届く");
    ok(await noOverflow(p), "横にはみ出さない");
  });

  await step("選手：Strength / Eccentric を続ける", async () => {
    const st = makeState({ phase: 5, injuryDaysAgo: 3, checks: [
      { id: 1, player_id: "p-1", phase_number: 5, item_index: 0, checker_role: "self", result: true, created_at: iso(now) },
      { id: 2, player_id: "p-1", phase_number: 5, item_index: 1, checker_role: "self", result: true, created_at: iso(now) },
    ] });
    const p = await newPage(st);
    await playerLogin(p);
    let t = await text(p);
    ok(t.includes("Strength / Eccentric は続ける") && t.includes("PHASE 4 から最後まで続ける"), "ホームに「続ける」の案内と、ロードマップの2本目の線が出る");
    const adv = async () => p.$$eval("button", (a) => a.find((n) => n.innerText.includes("次のPHASEへ進む"))?.disabled);
    ok((await adv()) === true, "条件がそろっても、確認のチェックを入れるまで次のPHASEへ進めない");
    await p.evaluate(() => [...document.querySelectorAll("label")].find((l) => l.innerText.includes("Strength / Eccentric は続け")).querySelector("input").click());
    await sleep(200);
    ok((await adv()) === false, "チェックを入れると進める");
    await clickText(p, "補助トレ", "nav button"); await sleep(900);
    t = await text(p);
    const order = [t.indexOf("Strength / Eccentric は続ける"), t.indexOf("Bilateral RDL"), t.indexOf("Nordic Hamstring"), t.indexOf("そのほかの種目"), t.indexOf("Jump / Hop")];
    ok(order.every((x) => x > 0) && order[0] < order[1] && order[2] < order[3] && order[3] < order[4], "メニューの一番上に Strength / Eccentric が固定で開いて出る " + order.join(","));
    ok(t.includes("次のステップ：高い努力度で実施"), "負荷の次のステップが見える");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
  });

  await step("ボタンの整理（v15.70）", async () => {
    const p = await newPage(makeState({ injuryDaysAgo: 3 }));
    await playerLogin(p);
    const head = () => p.$$eval("header button", (b) => b.length);
    ok((await head()) === 0, "ログインしたあとは、画面の上に切り替えのボタンを出さない");
    await clickText(p, "その他", "nav button"); await sleep(600);
    const saves = () => p.$$eval("button", (b) => b.filter((n) => n.innerText.trim() === "保存").length);
    ok((await saves()) === 0, "受傷日を変えるまで「保存」は出ない");
    await p.$eval('main input[type="date"]', (i) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "2026-01-02"); i.dispatchEvent(new Event("input", { bubbles: true })); }); await sleep(200);
    ok((await saves()) === 1, "変えると「保存」が出る");
    ok(!(await text(p)).includes("選択した処置を記録する"), "処置を選ぶまで、記録のボタンは出ない");
    await clickText(p, "別のチームに切り替える"); await sleep(300);
    ok(!!(await p.$('[role="dialog"]')), "チームからのログアウトは、確かめてから行う");
    await clickText(p, "やめる", '[role="dialog"] button'); await sleep(300);
    await clickText(p, "指導者の画面へ"); await sleep(500);
    ok(!!(await p.$('[data-testid="staff-login-name"]')) && (await head()) === 3, "「その他」から指導者のログインへ移れる");
    await clickText(p, "選手", "header button"); await sleep(500);
    ok((await text(p)).includes("山田 太郎") && p.errs.length === 0, "選手の画面に戻れる・例外なし " + p.errs.join("|"));
  });

  await step("PHASE が進んだときの画面と、指導者の怪我人の一覧（v15.69・v15.71）", async () => {
    const st = makeState({ phase: 2, injuryDaysAgo: 3, checks: [0, 1].map((i) => (
      { id: i + 1, player_id: "p-1", phase_number: 2, item_index: i, checker_role: "self", result: true, created_at: iso(now) }
    )) });
    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "次のPHASEへ進む", "#gate-panel button"); await sleep(1800);
    const moved = await p.$eval('[data-testid="phase-moved"]', (n) => n.innerText).catch(() => "");
    ok(moved.includes("PHASE 3 に進みました") && moved.includes("段階3の名前"), "進んだ直後に、次の PHASE と名前を全画面で見せる");
    await clickText(p, "PHASE 3 の条件を見る"); await sleep(400);
    ok(!(await p.$('[data-testid="phase-moved"]')) && (await text(p)).includes("PHASE 4 に進む条件：GATE"), "ボタンで閉じて、次の条件が出る");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));

    const st2 = makeState({ phase: 3, injuryDaysAgo: 3 });
    const base = st2.player();
    st2.extraPlayers = [["佐藤 健", 3], ["鈴木 蓮", 3], ["長宗我部 元親", 1], ["高橋 翼", 5], ["田中 一", 6], ["伊藤 涼", 8], ["渡辺 大", 10], ["中村 光", 10]].map(([name, phase], i) => (
      { ...base, id: "p-" + (i + 2), name, current_phase: phase, booked_slot_id: null, messages: [], reports: [] }
    ));
    const c = await newPage(st2);
    await coachLogin(c);
    const list = await text(c);
    ok(/怪我人\s*9\s*名/.test(list) && list.includes("長宗我部 元親"), "怪我人の人数と、省略しない名前が一覧に出る");
    ok(!(await c.$('[data-testid="team-lap"]')) && !list.includes("+2"), "一覧の上に、選手が並ぶトラックを出さない");
    await clickText(c, "鈴木 蓮", "li button"); await sleep(700);
    ok((await c.$$eval("h3", (hs) => hs.map((h) => h.innerText))).includes("鈴木 蓮"), "一覧の名前を押すと、その選手の詳細が開く");
    ok((await noOverflow(c)) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
  });

  await step("選手：PHASE 2 では案内を出さない", async () => {
    const p = await newPage(makeState({ phase: 2, injuryDaysAgo: 3 }));
    await playerLogin(p);
    const t = await text(p);
    ok(!t.includes("Strength / Eccentric は続ける") && t.includes("PHASE 4 から最後まで続ける"), "PHASE 3 までは案内を出さず、ロードマップの線だけ見せる");
    ok(!t.includes("ことを確認しました"), "PHASE 2→3 では確認のチェックは求めない");
  });

  await step("選手：ほかのプロトコルには「続ける種目」の案内を出さない", async () => {
    const st = makeState({ phase: 5, injuryDaysAgo: 3, protocolId: "other", checks: [
      { id: 1, player_id: "p-1", phase_number: 5, item_index: 0, checker_role: "self", result: true, created_at: iso(now) },
      { id: 2, player_id: "p-1", phase_number: 5, item_index: 1, checker_role: "self", result: true, created_at: iso(now) },
    ] });
    const p = await newPage(st, { seenGuide: false });
    await playerLogin(p);
    let t = await text(p);
    ok(t.includes("練習日誌を記録する") && !t.includes("Strength / Eccentric") && !t.includes("続ける"), "使い方タブ：設定のないプロトコルの選手には、続ける種目の説明が出ない");
    await finishGuide(p);
    await clickText(p, "ホーム", "nav button"); await sleep(500);
    t = await text(p);
    ok(!t.includes("Strength / Eccentric") && !t.includes("から最後まで続ける") && !t.includes("ことを確認しました"), "ホーム：案内・ロードマップの2本目の線・確認のチェックが出ない");
    ok((await p.$$eval("button", (a) => a.find((n) => n.innerText.includes("次のPHASEへ進む"))?.disabled)) === false, "条件がそろえば、チェックなしでそのまま進める");
    await clickText(p, "補助トレ", "nav button"); await sleep(900);
    t = await text(p);
    ok(t.includes("Bilateral RDL") === false || !t.includes("そのほかの種目"), "メニュー：緑の固定枠は出ず、今までどおりのカテゴリ表示");
    ok(!t.includes("は続ける") && p.errs.length === 0, "メニューに案内の文が出ない・例外なし " + p.errs.join("|"));
  });

  await step("通知の案内（最初に全画面）と、連絡・面談タブ", async () => {
    // 初めての選手：使い方を読んでいる間は出ない → 読み終えて追加の画面を抜けると、通知の案内が出る
    const st = makeState({ injuryDaysAgo: 3 });
    const p = await newPage(st, { seenGuide: false, skipInstall: false, skipNotify: false });
    await playerLogin(p);
    ok(!(await text(p)).includes("通知をオンにしてください"), "使い方を読んでいる間は、通知の案内は出ない");
    await finishGuide(p);
    let t = await text(p);
    ok(t.includes("ホーム画面に追加してください") && !t.includes("通知をオンにしてください"), "先に「ホーム画面に追加」の画面が出る（通知の案内はまだ）");
    await clickText(p, "今回だけブラウザで使う"); await sleep(900);
    t = await text(p);
    ok(t.includes("通知をオンにしてください") && t.includes("通知を受け取る") && t.includes("名前やメッセージの内容は表示されません"), "そのあと、全画面で通知の案内が出る");
    ok(await p.evaluate(() => !document.elementFromPoint(195, 820).closest("nav")) && (await noOverflow(p)), "通知の案内が全体を覆う・横にはみ出さない");
    await clickText(p, "あとで"); await sleep(400);
    ok(!(await text(p)).includes("通知をオンにしてください"), "「あとで」で閉じられる");
    // 連絡・面談タブ：チャットと面談の申し込み
    await clickText(p, "面談", "nav button"); await sleep(600);
    t = await text(p);
    ok(!t.includes("指導者とのチャット") && t.includes("面談を申し込む") && t.includes("面談予約"), "「面談」タブに、面談の枠と申し込みがある（チャットは練習日誌の中）");
    await clickText(p, "面談を申し込む"); await sleep(300);
    await p.type('textarea[placeholder^="話したいこと"]', "来週話したい");
    for (const e of await p.$$("button")) if ((await e.evaluate((n) => n.innerText.trim())) === "申し込む") { await e.click(); break; }
    await sleep(800);
    ok(st.posts.some((x) => x.p === "/rest/v1/consultation_requests" && x.b.note === "来週話したい") && (await text(p)).includes("申し込み済み"), "このタブから面談を申し込める");
    await clickText(p, "その他", "nav button"); await sleep(500);
    ok(!(await text(p)).includes("面談を申し込む"), "「その他」からは面談の申し込みがなくなった（移動）");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));

    // 登録済みの選手（追加は済み扱い）：開いたらすぐ通知の案内
    const p2 = await newPage(makeState({ injuryDaysAgo: 3 }), { skipNotify: false });
    await playerLogin(p2);
    ok((await text(p2)).includes("通知をオンにしてください"), "通知がまだオフの選手には、開いたときに通知の案内が出る");
    // 指導者：スマホのブラウザでは、まずホーム画面への追加（通知の案内は、そのあと）
    const p4 = await newPage(makeState({ injuryDaysAgo: 3 }), { skipInstall: false, skipNotify: false });
    await coachLogin(p4);
    t = await text(p4);
    ok(t.includes("ホーム画面に追加してください") && !t.includes("通知をオンにしてください") && t.includes("4815 1623"), "指導者モードでも、スマホのブラウザでは先に「ホーム画面に追加」が出る");
    await clickText(p4, "今回だけブラウザで使う"); await sleep(900);
    ok((await text(p4)).includes("通知をオンにしてください"), "追加の画面を抜けると、通知の案内が出る");
    // 指導者にも出る
    const p3 = await newPage(makeState({ injuryDaysAgo: 3 }), { skipNotify: false });
    await coachLogin(p3);
    t = await text(p3);
    ok(t.includes("通知をオンにしてください") && t.includes("選手から新しいメッセージがあります"), "指導者モードでも、最初に通知の案内が出る");
  });

  await step("面談の URL を自動で付ける", async () => {
    // 指導者が「いつもの URL」を登録する
    const st = makeState({ injuryDaysAgo: 20 });
    const c = await newPage(st);
    await coachLogin(c);
    await clickText(c, "その他", "nav button"); await sleep(900);
    ok((await text(c)).includes("面談で使うオンライン会議の URL"), "指導者の「その他」に、面談の URL の登録欄がある");
    ok(!/[A-Za-z]{4,} [a-z]{3,} [a-z]{3,}/.test((await text(c)).replace(/RE:SPRINT|Zoom|https?:\S+/g, "")), "URL が未登録でも、英語のエラー文は出ない");
    await c.type('input[placeholder^="https://zoom.us"]', "javascript:alert(1)");
    await clickText(c, "保存する"); await sleep(400);
    ok((await text(c)).includes("https:// で始まる URL") && !st.meetingUrl, "URL でないものは保存できない");
    await c.click('input[placeholder^="https://zoom.us"]', { clickCount: 3 }); await c.keyboard.press("Backspace");
    await c.type('input[placeholder^="https://zoom.us"]', "https://zoom.example/j/123?pwd=abc");
    await clickText(c, "保存する"); await sleep(700);
    const saved = st.posts.find((x) => x.p === "/rest/v1/app_settings");
    ok(saved?.b?.key === "meeting_url" && saved.b.value === "https://zoom.example/j/123?pwd=abc" && saved.q.includes("on_conflict=key%2Corg_id") && (await text(c)).includes("登録済み"),
       "URL を登録できる（組織ごとの設定として保存）");
    ok(c.errs.length === 0, "例外なし " + c.errs.join("|"));

    // 選手が予約すると、その URL が面談に付く
    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "この枠で予約"); await sleep(1500);
    const patch = st.patches.find((x) => x.p === "/rest/v1/slots" && x.b.booked_by === "p-1");
    ok(patch?.b?.zoom_url === "https://zoom.example/j/123?pwd=abc", "選手が予約すると、登録してある URL が面談に自動で付く");
    const href = await p.$$eval("a", (a) => a.find((n) => n.innerText.includes("面談に参加"))?.href);
    ok(href === "https://zoom.example/j/123?pwd=abc", "選手のホームに「面談に参加」ボタンが出る");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));

    // 登録がない組織では、今までどおり URL なしで予約される
    const st2 = makeState({ injuryDaysAgo: 20 });
    const p2 = await newPage(st2);
    await playerLogin(p2);
    await clickText(p2, "この枠で予約"); await sleep(1500);
    const patch2 = st2.patches.find((x) => x.p === "/rest/v1/slots" && x.b.booked_by === "p-1");
    ok(patch2 && !("zoom_url" in patch2.b) && (await text(p2)).includes("オンライン会議URLは指導者側で準備中です"), "登録がなければ、今までどおり（URL は指導者があとで入れる）");

    // すでに予約済みで URL のない面談：指導者がボタン1つで入れられる
    const st3 = makeState({ injuryDaysAgo: 20, booked: true });
    st3.meetingUrl = "https://zoom.example/j/999";
    const c3 = await newPage(st3);
    await coachLogin(c3);
    await clickText(c3, "日程調整", "nav button"); await sleep(1000);
    await clickText(c3, "登録してあるいつもの URL を入れる"); await sleep(700);
    ok(st3.patches.some((x) => x.p === "/rest/v1/slots" && x.b.zoom_url === "https://zoom.example/j/999")
       && (await c3.$eval('input[placeholder^="オンライン会議URL"]', (i) => i.value)) === "https://zoom.example/j/999", "予約済みの面談にも、ボタン1つでいつもの URL を入れられる");
  });

  await step("今日やること・連続記録・記録のグラフ", async () => {
    const st = makeState({ injuryDaysAgo: 3 });
    const day = (off) => { const d = new Date(Date.now() + off * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    st.reports = [-3, -2, -1].map((o, i) => ({ id: i + 1, player_id: "p-1", date: day(o), vas: 4 - i, mental: 3, fatigue: 3, sleep_quality: 7, created_at: new Date(Date.now() + o * 86400000).toISOString() }));
    const p = await newPage(st);
    await playerLogin(p);
    let t = await text(p);
    ok(t.includes("今日の練習日誌を記録する") && t.includes("練習日誌 3日連続") && !t.includes("おかえりなさい"), "ホームの一番上に「今日の練習日誌を記録する」と連続記録が出る");
    const firstCard = await p.evaluate(() => document.querySelector('[data-testid="today-card"] button.bg-blue-600')?.innerText.includes("今日の練習日誌を記録する"));
    ok(firstCard === true, "「今日やること」でいちばん目立つボタンは、練習日誌を送る");
    await clickText(p, "今日の練習日誌を記録する"); await sleep(500);
    t = await text(p);
    ok(t.includes("今日のメニューと気づき") && t.includes("これまでの記録") && (await p.$$("svg polyline, svg path")).length > 0, "練習日誌タブに移動し、これまでの記録のグラフがある");
    {
      const svgText = await p.$eval('svg[aria-label="コンディションの推移"]', (s) => s.textContent);
      ok(["0", "5", "10"].every((v) => svgText.includes(v)) && svgText.includes(`${Number(day(-3).slice(5, 7))}/${Number(day(-3).slice(8, 10))}`), "グラフに目盛り（0・5・10）と日付が出る");
      const lines = async () => p.$$eval('svg[aria-label="コンディションの推移"] path', (ps) => ps.length);
      ok((await lines()) === 1, "最初は痛みの線だけを出す");
      const values = () => p.$$eval('svg[aria-label="コンディションの推移"] [data-value]', (ns) => ns.map((n) => n.textContent).join());
      ok((await values()) === "4,3,2", "痛みのすべての点に数字が出る " + (await values()));
      await clickText(p, "疲労度", "button"); await sleep(200);
      ok((await lines()) === 2, "ボタンで疲労度の線を足せる");
      ok((await values()) === "4,3,2,3,3,3", "2項目のときは、日付の下に項目ごとの数字が並ぶ " + (await values()));
      if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/trend-player.png", fullPage: true });
      await clickText(p, "疲労度", "button"); await sleep(200);
    }
    await clickText(p, "記録する"); await sleep(1200);
    await clickText(p, "ホーム", "nav button"); await sleep(500);
    t = await text(p);
    ok(t.includes("今日の練習日誌は記録済み") && t.includes("練習日誌 4日連続") && !t.includes("今日の練習日誌を記録する"), "記録すると「記録済み」に変わり、連続記録が伸びる");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));

    // 指導者：今日まだ練習日誌がない選手が分かる
    const st2 = makeState({ injuryDaysAgo: 3 });
    const c = await newPage(st2);
    await coachLogin(c);
    t = await text(c);
    ok(t.includes("今日の練習日誌 0/1") && t.includes("練習日誌なし"), "指導者の一覧に「今日の練習日誌 0/1」と「練習日誌なし」が出る");
  });

  await step("指導者：選手の詳細をタブで分ける", async () => {
    const st = makeState({ injuryDaysAgo: 3 });
    st.messages.push({ id: 6, player_id: "p-1", sender: "player", content: "質問があります", is_read: false, created_at: iso(now) });
    const c = await newPage(st);
    await coachLogin(c);
    let t = await text(c);
    const chips = await c.$$eval("button", (a) => a.map((n) => n.innerText.replace(/\d+/g, "").trim()).filter((x) => ["練習日誌", "GATE", "補助トレ", "記録", "チャット"].includes(x)));
    ok(["練習日誌", "GATE", "記録", "チャット"].every((x) => chips.includes(x)), "選手の詳細に「練習日誌／GATE／メニュー／記録／チャット」の切り替えがある");
    ok(t.includes("本日の練習日誌") && !t.includes("治療介入の記録") && !t.includes("さんとのチャット"), "最初は練習日誌だけが出る（1ページに全部は並べない）");
    ok(!st.patches.some((x) => x.p === "/rest/v1/messages"), "選手を開いただけでは、チャットを既読にしない");
    const h1 = await c.evaluate(() => document.documentElement.scrollHeight);
    ok(h1 < 2600, "詳細の長さが短くなった（" + h1 + "px。以前は約4,700px）");
    await clickText(c, "チャット"); await sleep(900);
    t = await text(c);
    ok(t.includes("質問があります") && st.patches.some((x) => x.p === "/rest/v1/messages" && x.b.is_read === true), "チャットのタブを開くと、メッセージが見えて既読になる");
    await clickText(c, "記録"); await sleep(500);
    ok((await text(c)).includes("治療介入の記録"), "記録のタブに、治療の記録などがある");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));

    // 選手側：重複していた表示・空のカードが出ない
    const p = await newPage(makeState({ injuryDaysAgo: 3 }));
    await playerLogin(p);
    t = await text(p);
    ok(!t.includes("足りないもの") && !t.includes("現在のステップ"), "選手ホーム：条件の繰り返し表示をやめた");
    await clickText(p, "補助トレ", "nav button"); await sleep(900);
    t = await text(p);
    ok(!t.includes("患部外トレーニング") && !t.includes("いまの PHASE の補助トレーニング"), "メニュー：中身のないカードは出さない");
    await clickText(p, "その他", "nav button"); await sleep(900);
    ok(!(await text(p)).includes("未到達"), "その他：記録のない PHASE の空の棒を並べない");
  });

  await step("指導者：プロトコルと日程調整の画面", async () => {
    const cst = makeState({ injuryDaysAgo: 3 });
    const c = await newPage(cst); c.st = cst;
    await coachLogin(c);
    await clickText(c, "プロトコル", "nav button"); await sleep(800);
    let t = await text(c);
    ok(!t.includes("条件A-1") && t.includes("PHASE と設定") && !t.includes("怪我の名称"), "プロトコル：PHASE の一覧と追加フォームは、最初は畳んである");
    const h = await c.evaluate(() => document.documentElement.scrollHeight);
    ok(h < 1700, "プロトコルの画面が短くなった（" + h + "px。プロトコル3つ。以前は2つで約3,000px）");
    await clickText(c, "PHASE と設定"); await sleep(300);
    ok((await text(c)).includes("条件A-1"), "押すと PHASE と条件が開く");
    await clickText(c, "プロトコルを追加"); await sleep(300);
    ok((await text(c)).includes("怪我の名称"), "「プロトコルを追加」で追加フォームが開く");
    await clickText(c, "日程調整", "nav button"); await sleep(800);
    ok((await c.$$('input[type="date"]')).length === 0 && (await c.$$("select")).length === 1, "日程調整：日付・時刻のプルダウンはなく、空き日程は文で書く");
    const y = new Date().getFullYear() + 1; // 来年の日付なら、いつテストしても未来になる
    await c.type('textarea[placeholder^="11月5日"]', `${y}年1月14日 13時〜17時 OK\n${y}/1/15, ${y}/1/16 9時半-12時\n1時間`);
    await sleep(300);
    let t2 = await text(c);
    ok(t2.includes("1時間ごとの枠 8件") && t2.includes("1/14(木) 13:00〜14:00") && t2.includes("1/14(木) 16:00〜17:00") && !t2.includes("17:00〜18:00")
       && t2.includes("1/15(金) 10:00〜11:00") && !t2.includes("09:30"), "書いた空き日程が、1時間ごとの枠としてプレビューされる（9時半〜は10時から）");
    ok(t2.includes("8件を登録する"), "登録ボタンに件数が出る");
    await clickText(c, "8件を登録する"); await sleep(800);
    const avPost = c.st.posts.find((x) => x.p === "/rest/v1/staff_availability");
    ok(Array.isArray(avPost?.b) && avPost.b.length === 8 && avPost.b.every((r) => r.role === "coach" && /:00$/.test(r.datetime)) && avPost.b[0].datetime === `${y}-01-14 13:00`,
       "まとめて登録される（コーチ・毎時ちょうど）");
    ok((await text(c)).includes("8件の枠を登録しました"), "登録したことが分かる");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
  });

  await step("運用の機能（v15.18）", async () => {
    // 規約の同意
    const st = makeState({ injuryDaysAgo: 3 });
    st.terms = { version: 2, body: "これはテスト用の規約の文面です。" };
    const p = await newPage(st);
    await playerLogin(p);
    let t = await text(p);
    ok(t.includes("利用規約・個人情報の取り扱い") && t.includes("これはテスト用の規約の文面です。") && t.includes("同意して使う"), "規約の文面が登録されていると、選手に同意の画面が出る");
    await clickText(p, "同意して使う"); await sleep(700);
    ok(st.termsAccepted === 2 && !(await text(p)).includes("同意して使う"), "同意すると記録され、画面が閉じる");
    await p.reload({ waitUntil: "networkidle0" }); await sleep(1500);
    ok(!(await text(p)).includes("同意して使う"), "同意済みなら、次からは出ない");
    // 今日やった種目
    await clickText(p, "補助トレ", "nav button"); await sleep(900);
    await clickText(p, "やった"); await sleep(600);
    ok(st.logs?.length === 1 && st.logs[0].player_id === "p-1" && /^\d{4}-\d{2}-\d{2}$/.test(st.logs[0].done_on) && (await text(p)).includes("今日やった"), "メニューの種目に「やった」を記録できる");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));

    // 復帰した選手：復帰までの記録
    const stR = makeState({ injuryDaysAgo: 40, phase: 10 });
    stR.completedAt = iso(now);
    stR.phaseHistory = [{ id: 1, phase_number: 1, entered_at: iso(new Date(Date.now() - 40 * 86400000)), left_at: iso(new Date(Date.now() - 30 * 86400000)) },
      { id: 2, phase_number: 10, entered_at: iso(new Date(Date.now() - 5 * 86400000)), left_at: null }];
    const pr = await newPage(stR);
    await playerLogin(pr);
    await clickText(pr, "その他", "nav button"); await sleep(700);
    t = await text(pr);
    ok(t.includes("復帰までの記録") && t.includes("35日（受傷から復帰まで）") && t.includes("受傷から復帰まで"), "復帰した選手に、復帰までの記録が出る（受傷から PHASE 10 に入った日まで）");
    // 14件より長いグラフは、選んだ日の値を下に出す
    stR.reports = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, player_id: "p-1", date: dayStr(i - 20), vas: i % 10, mental: 3, fatigue: 3, sleep_quality: 7, created_at: iso(new Date(Date.now() + (i - 20) * 86400000)) }));
    const pl = await newPage(stR);
    await playerLogin(pl);
    await clickText(pl, "その他", "nav button"); await sleep(700);
    const picked = () => pl.$eval('[data-testid="trend-picked"]', (n) => n.innerText.replace(/\s+/g, " "));
    ok(/痛み 9/.test(await picked()), "全期間のグラフは、いちばん新しい日の値を下に出す " + (await picked()));
    await pl.click('[aria-label="前の記録"]'); await sleep(100);
    ok(/痛み 8/.test(await picked()), "前の日に移ると、その日の値に変わる " + (await picked()));
    ok(await noOverflow(pl) && pl.errs.length === 0, "全期間のグラフ：横にはみ出さない・例外なし " + pl.errs.join("|"));
    await pl.close();

    // 指導者：暗証番号の再設定・申し送りメモ・全員に連絡・書き出し
    const st2 = makeState({ injuryDaysAgo: 3 });
    st2.logs = [{ exercise_id: 5, done_on: (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })() }];
    const c = await newPage(st2);
    await coachLogin(c);
    ok(!(await text(c)).includes("暗証番号を再設定") && !(await text(c)).includes("この選手を削除"), "選手の見出しに、暗証番号と削除のボタンは出さない（v15.70）");
    await clickText(c, "記録", "button"); await sleep(500);
    ok((await text(c)).includes("この選手を削除"), "削除は「記録」の一番下にある");
    await clickText(c, "暗証番号を再設定"); await sleep(400);
    await c.type('[role="dialog"] input', "12a4");
    await clickText(c, "再設定する", '[role="dialog"] button'); await sleep(500);
    ok(!st2.patches.some((x) => x.b && x.b.pin) && (await text(c)).includes("数字4桁で入力"), "数字4桁でない暗証番号は受け付けない");
    await clickText(c, "暗証番号を再設定"); await sleep(400);
    await c.type('[role="dialog"] input', "4826");
    await clickText(c, "再設定する", '[role="dialog"] button'); await sleep(700);
    ok(st2.patches.some((x) => x.p === "/rest/v1/players" && x.b.pin === "4826") && (await text(c)).includes("暗証番号を再設定しました"), "指導者が選手の暗証番号を再設定できる");
    await clickText(c, "閉じる", '[role="dialog"] button'); await sleep(300);
    await clickText(c, "全員に連絡"); await sleep(300);
    await c.type('textarea[placeholder="お知らせの内容"]', "明日の練習は15時からです");
    for (const e of await c.$$("button")) if ((await e.evaluate((n) => n.innerText.trim())) === "送る") { await e.click(); break; }
    await sleep(400);
    ok((await text(c)).includes("1名に送りますか？"), "全員への連絡は、送る前に人数を確かめる");
    await clickText(c, "送る", '[role="dialog"] button'); await sleep(800);
    const bc = st2.posts.find((x) => x.p === "/rest/v1/messages" && Array.isArray(x.b));
    ok(bc?.b?.length === 1 && bc.b[0].sender === "staff" && bc.b[0].content === "明日の練習は15時からです", "現役の選手全員のチャットに同じ文が入る");
    for (const e of await c.$$("button")) { const tt = await e.evaluate((x) => x.innerText.trim()); const inNav = await e.evaluate((x) => !!x.closest("nav")); if (tt === "記録" && !inNav) { await e.click(); break; } }
    await sleep(700);
    await c.type('textarea[placeholder^="例：左ハム"]', "張りが残る");
    await clickText(c, "残す"); await sleep(600);
    ok(st2.notes?.[0]?.body === "張りが残る" && st2.notes[0].player_id === "p-1" && (await text(c)).includes("選手の画面には出ません"), "申し送りメモを残せる");
    for (const e of await c.$$("button")) { const tt = await e.evaluate((x) => x.innerText.trim()); const inNav = await e.evaluate((x) => !!x.closest("nav")); if (tt === "補助トレ" && !inNav) { await e.click(); break; } }
    await sleep(900);
    ok((await text(c)).includes("今日 実施・7日で1回") && (await text(c)).includes("今日 未実施"), "指導者は、種目ごとの実施状況を見られる");
    await clickText(c, "その他", "nav button"); await sleep(700);
    t = await text(c);
    ok(t.includes("記録の書き出し") && t.includes("名前を番号に置き換える"), "指導者の「その他」に、記録の書き出しがある");
    const csv = await c.evaluate(async () => {
      let captured = null;
      const orig = URL.createObjectURL;
      URL.createObjectURL = (blob) => { captured = blob; return orig.call(URL, blob); };
      [...document.querySelectorAll("button")].find((b) => b.innerText.includes("選手一覧")).click();
      await new Promise((r) => setTimeout(r, 200));
      URL.createObjectURL = orig;
      return captured ? await captured.text() : null;
    });
    ok(csv && csv.includes("選手,プロトコル,PHASE") && csv.includes("選手001") && !csv.includes("山田"), "書き出した CSV は、名前が番号に置き換わっている");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
  });

  await step("種目の動画・面談メモ・よくある質問（v15.19）", async () => {
    // 選手：動きを見る・よくある質問・面談メモ
    const st = makeState({ injuryDaysAgo: 3, phase: 5 });
    st.videos = { "Nordic Hamstring": "https://www.youtube.com/watch?v=abc123XYZ" };
    st.meetingNotes = [{ id: 1, player_id: "p-1", held_on: "2026-10-05", author_role: "doctor", body: "次回は2週間後。RDL の負荷は据え置き。", created_at: iso(now) }];
    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "補助トレ", "nav button"); await sleep(1000);
    const links = await p.$$eval("a", (a) => a.filter((n) => n.innerText.includes("動きを見る")).map((n) => n.href));
    ok(links.length >= 1 && links.some((h) => h.startsWith("https://www.youtube.com/results?search_query=Bilateral%20RDL")), "動画が未登録の種目は、「動きを見る」で種目名の YouTube 検索が開く");
    ok(links.every((h) => !h.includes("Jump%20Lv1%EF%BD%9C")) , "検索には、種目名の部分だけを使う");
    await clickText(p, "動きを見る"); await sleep(600);
    ok((await p.$$eval("iframe", (f) => f.map((x) => x.src))).some((x) => x === "https://www.youtube.com/embed/abc123XYZ"), "動画が登録された種目は、その場で動画が開く");
    ok(!(await text(p)).includes("動画を登録"), "選手には「動画を登録」は出ない");
    let t = await text(p);
    ok(t.includes("よくある質問") && t.includes("Mini Hurdle の「狭め」はどのくらい？") && !t.includes("身長と同じくらいの幅です。"), "メニューに「よくある質問」が出る（答えは畳んである）");
    await clickText(p, "Mini Hurdle の「狭め」はどのくらい？"); await sleep(300);
    ok((await text(p)).includes("身長と同じくらいの幅です。"), "質問を押すと答えが開く");
    await clickText(p, "面談", "nav button"); await sleep(800);
    t = await text(p);
    ok(t.includes("面談メモ") && t.includes("次回は2週間後。RDL の負荷は据え置き。") && t.includes("2026-10-05") && !t.includes("面談メモを追加"), "選手は「面談」で面談メモを読める（書き込みはできない）");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));

    // 指導者：動画の登録・面談メモの追加・よくある質問の編集
    const st2 = makeState({ injuryDaysAgo: 3, phase: 5 });
    const c = await newPage(st2);
    await coachLogin(c);
    const inDetail = async (label) => { for (const e of await c.$$("button")) { const tt = await e.evaluate((x) => x.innerText.trim()); const inNav = await e.evaluate((x) => !!x.closest("nav")); if (tt === label && !inNav) { await e.evaluate((n) => n.scrollIntoView({ block: "center" })); await e.click(); return; } } throw new Error("no " + label); };
    await inDetail("補助トレ"); await sleep(1000);
    await clickText(c, "動画を登録"); await sleep(400);
    await c.type('[role="dialog"] input', "https://youtu.be/QQQ111");
    await clickText(c, "保存する", '[role="dialog"] button'); await sleep(700);
    const vs = st2.videoSets?.[0];
    ok(vs?.p_url === "https://youtu.be/QQQ111" && vs.p_org_id === "default" && vs.p_coach_password === "" && typeof vs.p_name === "string" && vs.p_name.length > 0
       && !st2.patches.some((x) => x.p === "/rest/v1/exercises") && (await text(c)).includes("動画を変更"),
       "指導者は動画の URL を登録できる（種目名ごと・全組織で共通。指導者パスワードをサーバーが確かめる）");
    // 練習日誌の恐怖心・抜ける接地が、指導者の画面に出る（v15.20 で修正）
    st2.reports = [{ id: 1, player_id: "p-1", date: ((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date()), vas: 2, mental: 3, fatigue: 3, sleep_quality: 7, fear_level: 4, slipping_contact: true, rpe: 60, created_at: iso(new Date()) }];
    const c2 = await newPage(st2);
    await coachLogin(c2);
    const t2 = await text(c2);
    ok(/恐怖心\s*4/.test(t2) && /抜ける接地\s*あり/.test(t2) && /RPE\s*60/.test(t2), "指導者の練習日誌に、恐怖心・抜ける接地・RPE が出る");
    await c2.close();
    await inDetail("記録"); await sleep(800);
    await clickText(c, "面談メモを追加"); await sleep(300);
    await c.type('textarea[placeholder="面談の内容を貼り付け"]', "痛みは落ち着いている。来週から Jog。");
    await clickText(c, "保存して選手に知らせる"); await sleep(1000);
    ok(st2.meetingNotes?.[0]?.body === "痛みは落ち着いている。来週から Jog。" && st2.meetingNotes[0].player_id === "p-1" && /^\d{4}-\d{2}-\d{2}$/.test(st2.meetingNotes[0].held_on), "指導者が面談メモを貼り付けて保存できる");
    ok(st2.posts.some((x) => x.p === "/rest/v1/messages" && !Array.isArray(x.b) && x.b.sender === "staff" && x.b.content.startsWith("【面談の記録】")) && (await text(c)).includes("選手本人も読めます"), "保存すると、選手にチャット（と通知）で知らされる");
    await clickText(c, "プロトコル", "nav button"); await sleep(800);
    await clickText(c, "PHASE と設定"); await sleep(300);
    await clickText(c, "よくある質問 1件"); await sleep(300);
    t = await text(c);
    ok(t.includes("よくある質問（選手の「補助トレ」に出ます）") && t.includes("Mini Hurdle の「狭め」はどのくらい？"), "プロトコルの画面で、よくある質問を開いて見られる");
    await c.type('input[placeholder="質問"]', "ウエイトはいつから解禁？");
    await c.type('textarea[placeholder="答え"]', "両脚の RDL ができるようになったら解禁です。");
    await clickText(c, "質問を追加"); await sleep(700);
    const fq = st2.patches.find((x) => x.p === "/rest/v1/protocols" && x.b.faq);
    ok(fq?.b?.faq?.length === 2 && fq.b.faq[1].q === "ウエイトはいつから解禁？", "よくある質問を追加できる");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
  });

  await step("練習日誌の本音へのコメント・返信（v15.21）", async () => {
    const today = ((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date());
    const st = makeState({ injuryDaysAgo: 3, phase: 5 });
    st.reports = [{ id: 1, player_id: "p-1", date: today, vas: 2, mental: 3, fatigue: 3, sleep_quality: 7, honne: "正直、走るのが少し怖いです", created_at: iso(new Date()) }];
    // 指導者：本音にコメントする（立場と名前つき）
    const c = await newPage(st);
    await coachLogin(c);
    let t = await text(c);
    ok(t.includes("練習日誌とコメント") && t.includes("正直、走るのが少し怖いです"), "指導者の練習日誌に、練習日誌とコメントの欄が出る");
    await clickText(c, "コメント", "li button"); await sleep(300);
    await c.type('textarea[placeholder="コメント"]', "怖さがあるのは自然です。");
    ok(!(await c.$('input[aria-label="書く人の名前"]')), "名前の入力欄はない（チャットと同じく立場を選ぶ）");
    await c.select('select[aria-label="あなたの立場"]', "doctor");
    await clickText(c, "送る"); await sleep(800);
    const rc = st.reportComments?.[0];
    ok(rc?.report_id === 1 && rc.player_id === "p-1" && rc.sender === "staff" && rc.author_role === "doctor" && !rc.author_name && rc.body === "怖さがあるのは自然です。", "コメントが、立場つきで練習日誌に残る");
    t = await text(c);
    ok(/医師\s*\d+\/\d+/.test(t) && t.includes("怖さがあるのは自然です。") && !st.posts.some((x) => x.p === "/rest/v1/messages"), "誰のコメントかが表示される（チャットには入らない）");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();
    // 選手：練習日誌タブで読んで、返信する
    const p = await newPage(st);
    await playerLogin(p);
    const badge = () => p.$$eval("nav button", (bs) => { const b = bs.find((x) => x.innerText.includes("練習日誌")); return b?.querySelector("span.bg-red-500")?.innerText || ""; });
    ok((await badge()) === "1", "選手の「練習日誌」タブに、未読のコメントの数が出る");
    await clickText(p, "練習日誌", "nav button"); await sleep(800);
    await clickText(p, "ホーム", "nav button"); await sleep(400);
    ok((await badge()) === "", "練習日誌タブを開くと、未読の数が消える");
    await clickText(p, "練習日誌", "nav button"); await sleep(800);
    t = await text(p);
    ok(t.includes("これまでの練習日誌") && /医師\s*\d+\/\d+/.test(t) && t.includes("怖さがあるのは自然です。") && t.includes("正直、走るのが少し怖いです"), "選手は練習日誌タブで、誰からのコメントかと内容を読める");
    await clickText(p, "返信する"); await sleep(300);
    await p.type('textarea[placeholder="返信"]', "ありがとうございます。");
    await clickText(p, "送る"); await sleep(800);
    const rp = st.reportComments?.[1];
    ok(rp?.sender === "player" && rp.report_id === 1 && rp.body === "ありがとうございます。" && !rp.author_name && (await text(p)).includes("ありがとうございます。"), "選手は返信できる");
    ok(!(await p.$('button[aria-label="このコメントを削除"]')), "選手には削除のボタンは出ない");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();
    // 返事がまだない練習日誌も、選手は見返せる
    const st0 = makeState({ injuryDaysAgo: 3, phase: 5 });
    st0.reports = [
      { id: 2, player_id: "p-1", date: "2026-10-01", vas: 4, mental: 2, fatigue: 5, sleep_quality: 6, honne: "", created_at: iso(new Date(Date.now() - 86400000)) },
      ...st.reports,
    ];
    const p0 = await newPage(st0);
    await playerLogin(p0);
    await clickText(p0, "練習日誌", "nav button"); await sleep(800);
    t = await text(p0);
    ok(t.includes("これまでの練習日誌") && t.includes("2026-10-01") && t.includes("正直、走るのが少し怖いです") && /痛み\s*4/.test(t) && /睡眠\s*6/.test(t),
       "返事がない練習日誌も、選手は日付・数字・本音を見返せる");
    ok(!t.includes("返信する") && !t.includes("確認しました"), "返事・リアクションのない練習日誌には、返信ボタンもリアクションも出ない");
    ok(await noOverflow(p0) && p0.errs.length === 0, "横にはみ出さない・例外なし " + p0.errs.join("|"));
    await p0.close();
    // 練習日誌がない選手には、カードを出さない
    const p00 = await newPage(makeState({ injuryDaysAgo: 3, phase: 5 }));
    await playerLogin(p00);
    await clickText(p00, "練習日誌", "nav button"); await sleep(800);
    ok(!(await text(p00)).includes("これまでの練習日誌"), "練習日誌がまだない選手には、カードを出さない");
    await p00.close();
  });

  await step("専用ログイン（v15.64）", async () => {
    const shot = async (p, n) => { if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/" + n + ".png" }); };
    // 選手：一覧は出さない。次からは開くだけ
    const st = makeState({ injuryDaysAgo: 3 });
    const p = await newPage(st);
    await orgLogin(p);
    let t = await text(p);
    ok(t.includes("選手のログイン") && !t.includes("山田 太郎"), "選手のログイン画面に、名前の一覧は出ない");
    await shot(p, "login-player");
    await p.type('[data-testid="player-login-name"]', "山田太郎"); await p.type('input[maxlength="4"]', "9999"); await p.keyboard.press("Enter"); await sleep(600);
    ok((await text(p)).includes("名前か暗証番号が違います"), "暗証番号が違うと入れない");
    await p.click('input[maxlength="4"]', { clickCount: 3 }); await p.keyboard.type("1111"); await p.keyboard.press("Enter"); await sleep(1200);
    ok((await text(p)).includes("今日の練習日誌を記録する"), "名前と暗証番号で自分の画面が開く");
    await p.reload({ waitUntil: "networkidle0" }); await sleep(800);
    ok((await text(p)).includes("今日の練習日誌を記録する"), "開き直すと、そのまま自分の画面");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));

    // 新規登録：同じ名前は止める。登録したら次からは開くだけ
    const r1State = makeState();
    const r1 = await newPage(r1State);
    await orgLogin(r1);
    await clickText(r1, "はじめて使う方はこちら"); await sleep(300);
    await r1.type('input[placeholder="例：鈴木 颯太"]', "山田太郎"); await r1.select("select", "none");
    const pins = await r1.$$('input[maxlength="4"]'); await pins[0].type("2222"); await pins[1].type("2222");
    await clickText(r1, "登録する"); await sleep(500);
    ok((await text(r1)).includes("この名前はもう登録されています"), "登録済みの名前では、二重に登録できない");
    await r1.click('input[placeholder="例：鈴木 颯太"]', { clickCount: 3 }); await r1.keyboard.type("佐々木 花");
    await clickText(r1, "登録する"); await sleep(1000);
    const r1Saved = await r1.evaluate(() => JSON.parse(localStorage.getItem("resprint.player"))?.value?.id);
    ok(!!r1Saved && r1State.posts.some((x) => x.p === "/rest/v1/players" && x.b.name === "佐々木 花"), "登録した選手も、この端末に覚える");

    // 指導者：登録 → 開き直すと自分の立場の画面
    const s2 = makeState({ injuryDaysAgo: 3 }); s2.otherStaff = [{ id: "s-2", name: "佐藤", role: "trainer", me: false }];
    const c = await newPage(s2);
    await orgLogin(c);
    await clickText(c, "指導者"); await sleep(300);
    await shot(c, "login-staff");
    await clickText(c, "はじめて使う方"); await sleep(300);
    await staffRegister(c, { role: "医師", coach: "bad" });
    ok((await text(c)).includes("チームの指導者パスワードが違います"), "チームの指導者パスワードが違うと登録できない");
    await shot(c, "login-staff-register");
    ok(await noOverflow(c), "横にはみ出さない");
    await c.click('[data-testid="staff-coach-password"]', { clickCount: 3 }); await c.keyboard.type("coach");
    s2.staffExists = true;
    await clickText(c, "登録して始める"); await sleep(500);
    ok((await text(c)).includes("同じ名前の指導者が登録されています"), "同じ名前があるときは確かめる");
    await clickText(c, "本人なので変更する"); await sleep(1500);
    ok(s2.staffRegs.at(-1).p_replace === true && (await c.$eval('[data-testid="staff-name"]', (n) => n.innerText)) === "井口", "登録すると指導者の画面が開き、名前が出る");
    const role = () => c.$eval('select[aria-label="あなたの立場"]', (n) => n.value);
    await c.reload({ waitUntil: "networkidle0" }); await sleep(1200);
    ok((await role()) === "doctor" && (await text(c)).includes("山田 太郎"), "開き直すと、パスワードなしで自分の立場の画面");
    await c.select('select[aria-label="あなたの立場"]', "trainer"); await sleep(400);
    await c.reload({ waitUntil: "networkidle0" }); await sleep(1200);
    ok((await role()) === "trainer", "変えた立場は、次に開いたときも同じ");
    s2.staffMeFails = true;
    await c.reload({ waitUntil: "networkidle0" }); await sleep(1000);
    ok((await text(c)).includes("もう一度試す"), "通信できないときは、ログインを消さずにもう一度試せる");
    s2.staffMeFails = false;
    await clickText(c, "もう一度試す"); await sleep(1200);
    ok((await role()) === "trainer", "もう一度試すと入れる");
    await clickText(c, "その他", "nav button"); await sleep(600);
    ok((await c.$eval('[data-testid="staff-accounts"]', (n) => n.innerText)).includes("佐藤"), "その他に、登録している指導者の一覧が出る");
    if (process.env.SHOT_DIR) await (await c.$('[data-testid="staff-accounts"]')).screenshot({ path: process.env.SHOT_DIR + "/staff-accounts.png" });
    await clickText(c, "登録を消す"); await sleep(300); await clickText(c, "消す", '[role="dialog"] button'); await sleep(600);
    ok(!s2.otherStaff.length && !(await c.$eval('[data-testid="staff-accounts"]', (n) => n.innerText)).includes("佐藤"), "離れた指導者の登録を消せる");
    await clickText(c, "ログアウト", '[data-testid="staff-accounts"] button'); await sleep(600);
    ok((await text(c)).includes("登録済みの方はこちら"), "ログアウトするとログインの画面に戻る");
    await clickText(c, "登録済みの方はこちら"); await sleep(300);
    await c.type('[data-testid="staff-login-name"]', "井口"); await c.type('[data-testid="staff-login-password"]', "my-password"); await c.keyboard.press("Enter"); await sleep(1200);
    ok((await role()) === "doctor", "名前と自分のパスワードでログインできる");
    s2.staffMe = null; // 登録が消された・共通パスワードが変わった
    await c.reload({ waitUntil: "networkidle0" }); await sleep(1000);
    ok(!(await c.$('select[aria-label="あなたの立場"]')) && (await text(c)).includes("指導者の登録"), "サーバー側でログインが切れていれば、指導者の画面は開かない");
    ok(c.errs.length === 0, "例外なし " + c.errs.join("|"));

    // 「開くだけ」にしない（共用の端末）
    const c2 = await newPage(makeState());
    await orgLogin(c2); await clickText(c2, "指導者"); await sleep(300);
    await c2.click('input[type="checkbox"]');
    await c2.type('[data-testid="staff-login-name"]', "井口"); await c2.type('[data-testid="staff-login-password"]', "my-password"); await c2.keyboard.press("Enter"); await sleep(1200);
    ok(await c2.$('select[aria-label="あなたの立場"]'), "覚えない設定でもログインできる");
    await c2.reload({ waitUntil: "networkidle0" }); await sleep(800);
    ok((await text(c2)).includes("選手のログイン"), "共用の端末では、開き直すと指導者の画面は開かない");
  });

  await step("指導者ログインで立場を選ぶ（v15.30）", async () => {
    const today = ((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date());
    const st = makeState({ injuryDaysAgo: 3, phase: 5 });
    st.reports = [{ id: 1, player_id: "p-1", date: today, vas: 2, mental: 3, fatigue: 3, sleep_quality: 7, honne: "", created_at: iso(new Date()) }];
    const c = await newPage(st);
    await orgLogin(c);
    await clickText(c, "指導者"); await sleep(500);
    await clickText(c, "はじめて使う方"); await sleep(300);
    let t = await text(c);
    ok(t.includes("あなたの立場") && ["医師", "学生トレーナー", "トレーナー", "コーチ"].every((x) => t.includes(x)), "登録のときに、立場を選ぶ");
    await staffRegister(c, { role: "医師" });
    ok((await c.$eval('select[aria-label="あなたの立場"]', (n) => n.value)) === "doctor", "画面の上に、選んだ立場が出る");
    ok(!(await c.$('select[aria-label="書く人の立場"]')) && !(await c.$('select[aria-label="送信者の立場"]')), "画面ごとの立場の選択はない");
    await clickText(c, "いいね", "button"); await sleep(600);
    ok(st.reactions?.[0]?.author_role === "doctor", "リアクションは、ログインした立場で記録される");
    await clickText(c, "チャット", "button"); await sleep(500);
    await c.type('input[placeholder="メッセージを入力"]', "様子はどうですか");
    await c.keyboard.press("Enter"); await sleep(800);
    const msg = st.posts.find((x) => x.p === "/rest/v1/messages");
    ok(msg?.b?.staff_role === "doctor", "チャットも、ログインした立場で送られる " + JSON.stringify(msg?.b?.staff_role));
    await clickText(c, "日程調整", "nav button"); await sleep(800);
    t = await text(c);
    ok(t.includes("空いている日時（医師）") && !t.includes("だれの予定か"), "面談の空き日程は、立場を選ばずに登録する");
    const y = new Date().getFullYear() + 1;
    await c.type('textarea[placeholder^="11月5日"]', `${y}年2月3日 13時〜14時`); await sleep(300);
    await clickText(c, "1件を登録する"); await sleep(800);
    const av = st.posts.find((x) => x.p === "/rest/v1/staff_availability");
    ok(av?.b?.[0]?.role === "doctor", "空き日程は、ログインした立場（医師）で登録される");
    // 立場を変えると、その後の記録に使われる。学生トレーナーの空き日程はトレーナーとして数える
    await c.select('select[aria-label="あなたの立場"]', "student_trainer"); await sleep(300);
    t = await text(c);
    ok(t.includes("空いている日時（学生トレーナー）"), "上の立場から変更できる");
    await c.type('textarea[placeholder^="11月5日"]', `${y}年2月4日 13時〜14時`); await sleep(300);
    await clickText(c, "1件を登録する"); await sleep(800);
    const av2 = st.posts.filter((x) => x.p === "/rest/v1/staff_availability").pop();
    ok(av2?.b?.[0]?.role === "trainer", "学生トレーナーの空き日程は、トレーナーの枠として登録される");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();
  });

  await step("練習日誌へのリアクション（v15.26）", async () => {
    const today = ((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date());
    const st = makeState({ injuryDaysAgo: 3, phase: 5 });
    st.reports = [{ id: 1, player_id: "p-1", date: today, vas: 2, mental: 3, fatigue: 3, sleep_quality: 7, honne: "", created_at: iso(new Date()) }];
    const c = await newPage(st);
    await coachLogin(c);
    let t = await text(c);
    ok(t.includes("確認しました") && t.includes("いいね") && t.includes("がんばろう"), "指導者の練習日誌に、リアクションのボタンが出る");
    await c.select('select[aria-label="あなたの立場"]', "doctor");
    await clickText(c, "いいね", "button"); await sleep(600);
    await c.select('select[aria-label="あなたの立場"]', "student_trainer");
    await clickText(c, "いいね", "button"); await sleep(600);
    await clickText(c, "確認しました", "button"); await sleep(600);
    ok(st.reactions?.length === 3 && st.reactions.every((x) => x.report_id === 1 && x.player_id === "p-1")
       && st.reactions.filter((x) => x.kind === "good").map((x) => x.author_role).sort().join(",") === "doctor,student_trainer",
       "リアクションが、立場つきで練習日誌に残る");
    t = await text(c);
    ok(/いいね\s*学生トレーナー・医師/.test(t), "誰がリアクションしたかが出る " + (/いいね[^\n]*/.exec(t) || [""])[0]);
    await clickText(c, "確認しました", "button"); await sleep(600);
    ok(st.reactions.length === 2 && !st.reactions.some((x) => x.kind === "seen"), "もう一度押すと取り消せる");
    ok(!st.posts.some((x) => x.p === "/rest/v1/report_comments" || x.p === "/rest/v1/messages"), "コメントやチャットは送られない");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();
    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "練習日誌", "nav button"); await sleep(800);
    t = await text(p);
    ok(/いいね\s*学生トレーナー・医師/.test(t) && !t.includes("確認しました") && !t.includes("がんばろう"), "選手には、付いたリアクションと誰からかだけが出る");
    ok(!(await p.$('li[id^="report-"] button[aria-pressed]')), "選手はリアクションを押せない");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();
    // DB の更新（v39）前は、リアクションを出さない（コメントはそのまま）
    const st2 = makeState({ injuryDaysAgo: 3, phase: 5 });
    st2.reports = st.reports; st2.noReactionTable = true;
    const c2 = await newPage(st2);
    await coachLogin(c2);
    t = await text(c2);
    ok(!t.includes("がんばろう") && (await c2.$$eval("li button", (bs) => bs.some((b) => b.innerText.trim() === "コメント"))) && c2.errs.length === 0, "DB の更新（v39）前は、リアクションを出さない");
    await c2.close();
  });

  await step("まだ返事していない練習日誌（v15.33）", async () => {
    const ld = (off) => ((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date(Date.now() + off * 86400000));
    const rep = (id, hoursAgo, honne = "") => { const d = new Date(Date.now() - hoursAgo * 3600000); return { id, player_id: "p-1", date: ld(-hoursAgo / 24), vas: 2, mental: 3, fatigue: 3, sleep_quality: 7, honne, created_at: iso(d) }; };
    const st = makeState({ injuryDaysAgo: 20, phase: 5 });
    st.reports = [rep(1, 30), rep(2, 20), rep(3, 10, "張りがある"), rep(5, 5, "少し不安"), rep(4, 1)];
    st.reportComments = [
      { id: 91, report_id: 3, player_id: "p-1", sender: "staff", author_role: "coach", body: "了解です", created_at: iso(now) },
      { id: 92, report_id: 5, player_id: "p-1", sender: "player", author_role: null, body: "追記です", created_at: iso(now) },
    ];
    const c = await newPage(st);
    await coachLogin(c);
    let t = await text(c);
    const card = async () => c.evaluate(() => document.querySelector('[data-testid="unreplied-reports"]')?.innerText || "");
    let k = await card();
    ok(t.includes("まだ返事していない練習日誌") && /まだ返事していない練習日誌\s*3/.test(k), "返事のない、送信から24時間以内の練習日誌が3件並ぶ " + JSON.stringify(k));
    ok(k.includes("山田 太郎") && k.includes("少し不安"), "選手名と日付・本音が出る");
    ok(!k.includes("張りがある"), "指導者がコメントした練習日誌は出ない");
    if (process.env.SHOT_DIR) await c.screenshot({ path: process.env.SHOT_DIR + "/unreplied-list.png" });
    const rows = await c.$$('[data-testid="unreplied-reports"] li button');
    await rows[rows.length - 1].evaluate((n) => n.scrollIntoView({ block: "center" })); await rows[rows.length - 1].click(); await sleep(900);
    const focused = await c.evaluate(() => document.querySelector("#report-2")?.className || "");
    ok(focused.includes("ring-2"), "押すと、その練習日誌が選手の練習日誌タブに開く");
    const btn = await c.$("#report-2 button[aria-pressed]");
    await btn.click(); await sleep(900);
    ok(st.reactions?.some((x) => x.report_id === 2), "その場でリアクションできる");
    k = await card();
    ok(/まだ返事していない練習日誌\s*2/.test(k) && (await c.$$('[data-testid="unreplied-reports"] li')).length === 2, "返事した練習日誌は一覧から消える " + JSON.stringify(k));
    if (process.env.SHOT_DIR) await c.screenshot({ path: process.env.SHOT_DIR + "/unreplied-coach.png" });
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();
    const st2 = makeState({ injuryDaysAgo: 20, phase: 5 });
    st2.reports = st.reports; st2.isDemo = true;
    const c2 = await newPage(st2);
    await coachLogin(c2);
    ok(!(await text(c2)).includes("まだ返事していない練習日誌"), "デモの選手の練習日誌は出さない");
    await c2.close();
  });

  await step("今週のふり返り・選手一覧の検索と並び替え（v15.37）", async () => {
    const ld = (off) => ((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date(Date.now() + off * 86400000));
    const st = makeState({ injuryDaysAgo: 20 });
    st.reports = [
      { id: 1, player_id: "p-1", date: ld(-10), vas: 6, mental: 3, fatigue: 5, sleep_quality: 6, created_at: iso(new Date(Date.now() - 10 * 86400000)) },
      { id: 2, player_id: "p-1", date: ld(-8), vas: 4, mental: 3, fatigue: 3, sleep_quality: 8, created_at: iso(new Date(Date.now() - 8 * 86400000)) },
      { id: 3, player_id: "p-1", date: ld(-2), vas: 3, mental: 3, fatigue: 2, sleep_quality: 7, sleep_hours: 7, created_at: iso(new Date(Date.now() - 2 * 86400000)) },
      { id: 4, player_id: "p-1", date: ld(-1), vas: 2, mental: 3, fatigue: 4, sleep_quality: 8, sleep_hours: 6, created_at: iso(new Date(Date.now() - 1 * 86400000)) },
    ];
    st.logs = [{ exercise_id: 1, done_on: ld(-1) }, { exercise_id: 2, done_on: ld(-1) }, { exercise_id: 1, done_on: ld(-2) }, { exercise_id: 1, done_on: ld(-9) }];
    const p = await newPage(st);
    await playerLogin(p);
    await sleep(500);
    const card = await p.evaluate(() => document.querySelector('[data-testid="weekly-review"]')?.innerText || "");
    const row = (label) => card.split("\n").find((l) => l.startsWith(label)) || "";
    ok(card.includes("今週のふり返り") && card.includes("この7日") && card.includes("その前の7日"), "選手ホームに「今週のふり返り」が出る");
    ok(/2日\s+2日/.test(row("記録した日")) && /3回\s+1回/.test(row("補助トレの「やった」")), "練習日誌の日数と「やった」の回数を2週で並べる " + JSON.stringify(card));
    ok(/2\.5\s+5/.test(row("痛みの平均")) && /3\s+4/.test(row("疲労度の平均")) && /7\.5\s+7/.test(row("睡眠の質の平均")), "痛み・疲労度・睡眠の質の平均を並べる");
    ok(/6\.5時間\s+—/.test(row("睡眠時間の平均")) && !row("練習の負荷の合計") && !row("体調「悪い」の日"), "睡眠時間の平均を並べる。記録のない項目の行は出さない " + JSON.stringify(row("睡眠時間の平均")));
    ok(!/良く|悪く|改善|悪化/.test(card), "良い・悪いは書かない");
    if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/weekly-review.png", fullPage: true });
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();

    const st0 = makeState({ injuryDaysAgo: 3 });
    const p0 = await newPage(st0);
    await playerLogin(p0); await sleep(400);
    ok(!(await p0.$('[data-testid="weekly-review"]')), "記録がまだない選手には出さない");
    await p0.close();

    // 指導者：名前で探す・並び替え
    const st2 = makeState({ injuryDaysAgo: 20, phase: 5 });
    st2.reports = [{ id: 1, player_id: "p-1", date: ld(0), vas: 2, mental: 3, fatigue: 3, sleep_quality: 7, created_at: iso(now) }];
    const base = st2.player();
    const other = (id, name, phase, vas, today) => ({ ...base, id, name, current_phase: phase, booked_slot_id: null, messages: [], report_comments: [],
      reports: vas === null ? [] : [{ id: Number(id.slice(2)) * 10, player_id: id, date: today ? ld(0) : ld(-1), vas, mental: 3, fatigue: 3, sleep_quality: 7, created_at: iso(now) }] });
    st2.extraPlayers = [other("p-2", "佐藤 花子", 2, 6, true), other("p-3", "鈴木 一郎", 8, 4, false)];
    const c = await newPage(st2);
    await coachLogin(c); await sleep(500);
    const names = () => c.$$eval('ul li button [data-testid="player-name"]', (ns) => ns.map((n) => n.innerText).filter((n) => ["山田 太郎", "佐藤 花子", "鈴木 一郎"].includes(n)));
    ok((await names()).join() === "佐藤 花子,山田 太郎,鈴木 一郎", "最初は PHASE 順 " + (await names()).join());
    await c.select('select[aria-label="並び順"]', "pain"); await sleep(200);
    ok((await names()).join() === "佐藤 花子,鈴木 一郎,山田 太郎", "痛みが高い順に並べ替えられる " + (await names()).join());
    await c.select('select[aria-label="並び順"]', "noReport"); await sleep(200);
    ok((await names())[0] === "鈴木 一郎", "練習日誌なしの選手を上に出せる " + (await names()).join());
    ok((await c.evaluate(() => localStorage.getItem("resprint.playerSort"))) === '"noReport"', "並び順はこの端末に覚えておく");
    await c.type('input[aria-label="名前で探す"]', "佐藤"); await sleep(200);
    ok((await names()).join() === "佐藤 花子", "名前で探せる");
    await c.click('input[aria-label="名前で探す"]', { clickCount: 3 }); await c.type('input[aria-label="名前で探す"]', "高橋"); await sleep(200);
    ok((await text(c)).includes("「高橋」に当てはまる選手はいません"), "見つからないときは案内が出る");
    if (process.env.SHOT_DIR) { await c.click('input[aria-label="名前で探す"]', { clickCount: 3 }); await c.keyboard.press("Backspace"); await sleep(200); await c.screenshot({ path: process.env.SHOT_DIR + "/player-sort.png" }); }
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();
  });

  await step("練習日誌を前回の値から始める・今日明日の面談（v15.38）", async () => {
    const ldt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const ld = (off) => ldt(new Date(Date.now() + off * 86400000));
    const st = makeState({ injuryDaysAgo: 20 });
    st.reports = [
      { id: 1, player_id: "p-1", date: ld(-2), vas: 1, mental: 3, fatigue: 2, sleep_quality: 6, created_at: iso(new Date(Date.now() - 2 * 86400000)) },
      { id: 2, player_id: "p-1", date: ld(-1), vas: 5, mental: 4, fatigue: 6, sleep_quality: 8, created_at: iso(new Date(Date.now() - 86400000)) },
    ];
    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "練習日誌", "nav button"); await sleep(500);
    const vals = async () => p.$$eval('input[type="range"]', (rs) => rs.map((r) => r.value));
    const v = await vals();
    const named = async (tid) => p.$eval(`input[data-testid="${tid}"]`, (r) => r.value);
    const note = await p.evaluate(() => document.querySelector('[data-testid="report-prefill-note"]')?.innerText || "");
    ok((await named("vas")) === "5" && (await named("fatigue")) === "6" && (await named("sleep-quality")) === "8", "スライダーは前回の練習日誌の値（痛み5・疲労度6・睡眠8）から始まる " + v.join(","));
    ok(note.includes(`前回（${Number(ld(-1).slice(5, 7))}/${Number(ld(-1).slice(8, 10))}）の値から始めています`), "前回の値から始めていることが書いてある");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));
    await p.close();

    const st0 = makeState({ injuryDaysAgo: 3 });
    const p0 = await newPage(st0);
    await playerLogin(p0);
    await clickText(p0, "練習日誌", "nav button"); await sleep(500);
    ok((await p0.$$eval('input[type="range"]', (rs) => rs[0]?.value)) === "3" && !(await p0.$('[data-testid="report-prefill-note"]')), "初めての練習日誌はこれまでどおり痛み3から（案内なし）");
    await p0.close();

    // 指導者：今日・明日の面談
    const st2 = makeState({ injuryDaysAgo: 20 });
    const soon = new Date(Date.now() + 5 * 60000);
    const hm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    st2.slots = [
      { id: "slot-today", org_id: "default", datetime: `${ldt(soon)} ${hm(soon)}`, booked_by: "p-1", matched_roles: ["coach", "doctor"], zoom_url: "https://zoom.example/abc" },
      { id: "slot-later", org_id: "default", datetime: `${ld(2)} 18:00`, booked_by: "p-1", matched_roles: ["coach", "doctor"], zoom_url: null },
    ];
    const c = await newPage(st2);
    await coachLogin(c); await sleep(500);
    let card = await c.evaluate(() => document.querySelector('[data-testid="today-meetings"]')?.innerText || "");
    ok(card.includes("今日・明日の面談") && card.includes("山田 太郎") && card.includes(hm(soon)) && card.includes("URLを開く"), "選手タブの上に今日の面談と URL が出る " + JSON.stringify(card));
    ok(!card.includes("18:00") || ldt(soon) === ld(2), "あさって以降の面談は出さない");
    if (process.env.SHOT_DIR) await c.screenshot({ path: process.env.SHOT_DIR + "/today-meetings.png" });
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();
    const st3 = makeState({ injuryDaysAgo: 20 });
    st3.slots = [{ id: "slot-x", org_id: "default", datetime: `${ld(5)} 18:00`, booked_by: "p-1", matched_roles: ["coach"], zoom_url: null }];
    const c3 = await newPage(st3);
    await coachLogin(c3); await sleep(400);
    ok(!(await c3.$('[data-testid="today-meetings"]')), "今日・明日の面談がなければ出さない");
    await c3.close();
  });

  await step("カレンダーに追加・全部やった・よく使う返事（v15.39）", async () => {
    // 選手：予約済みの面談をカレンダーに
    const st = makeState({ injuryDaysAgo: 20, booked: true });
    st.slots[0].zoom_url = "https://zoom.example/xyz";
    const p = await newPage(st);
    await playerLogin(p); await sleep(400);
    const cal = await p.evaluate(() => {
      const box = document.querySelector('[data-testid="add-to-calendar"]');
      if (!box) return null;
      const [a, g] = box.querySelectorAll("a");
      return { text: box.innerText, ics: decodeURIComponent(a.getAttribute("href").split(",").slice(1).join(",")), g: g.href };
    });
    ok(cal && cal.text.includes("iPhone のカレンダー") && cal.text.includes("Google カレンダー"), "予約済みの面談に「カレンダーに追加」のボタンが2つ出る");
    const startUtc = new Date(`${st.slots[0].datetime.replace(" ", "T")}:00+09:00`).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    ok(cal && cal.ics.includes("BEGIN:VEVENT") && cal.ics.includes(`DTSTART:${startUtc}`) && cal.ics.includes("SUMMARY:RE:SPRINT 面談") && cal.ics.includes("zoom.example/xyz"), "カレンダーの予定は日本時間の面談の時刻・URL つき " + (cal?.ics || "").slice(0, 200));
    ok(cal && cal.g.startsWith("https://calendar.google.com/calendar/render?") && cal.g.includes(startUtc), "Google カレンダーのリンクも同じ時刻");
    ok(!(await p.evaluate(() => document.body.innerText)).includes("山田 太郎の面談"), "予定に選手名は入れない");
    // 選手：全部やった
    await clickText(p, "補助トレ", "nav button"); await sleep(800);
    let t = await text(p);
    ok(t.includes("全種目をまとめて「やった」にする"), "メニューに「全種目をまとめて「やった」にする」が出る");
    await clickText(p, "全種目をまとめて「やった」にする", "button"); await sleep(600);
    t = await text(p);
    const posted = st.posts.filter((x) => x.p === "/rest/v1/exercise_logs");
    ok(posted.length === 1 && Array.isArray(posted[0].b) && posted[0].b.length >= 2 && posted[0].b.every((r) => r.player_id === "p-1"), "まだの種目をまとめて1回で記録する " + JSON.stringify(posted.map((x) => x.b?.length)));
    ok(t.includes("今日はすべての種目を記録しました") && !t.includes("全種目をまとめて「やった」にする"), "記録したら「すべて記録しました」に変わる");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();

    // 指導者：よく使う返事
    const st2 = makeState({ injuryDaysAgo: 20 });
    const c = await newPage(st2);
    await coachLogin(c); await sleep(400);
    await clickText(c, "チャット", "button"); await sleep(500);
    ok((await text(c)).includes("よく使う返事を登録"), "チャットの入力欄の上に「よく使う返事を登録」が出る");
    await clickText(c, "よく使う返事を登録", "button"); await sleep(300);
    await c.type('[role="dialog"] textarea', "確認しました。無理せず続けましょう。");
    await clickText(c, "登録する", '[role="dialog"] button'); await sleep(500);
    ok(JSON.parse(st2.quickReplies || "[]")[0] === "確認しました。無理せず続けましょう。", "登録した返事は組織ごとに保存される");
    await clickText(c, "確認しました。無理せず続けましょう。", '[data-testid="quick-replies"] button'); await sleep(200);
    ok((await c.$eval('input[placeholder="メッセージを入力"]', (i) => i.value)) === "確認しました。無理せず続けましょう。", "押すと入力欄に入る（すぐには送らない）");
    ok(!st2.posts.some((x) => x.p === "/rest/v1/messages"), "押しただけでは送信しない");
    if (process.env.SHOT_DIR) await c.screenshot({ path: process.env.SHOT_DIR + "/quick-replies.png" });
    await clickText(c, "練習日誌", "button"); await sleep(500);
    const hasThread = await c.$$eval("button", (bs) => bs.some((b) => b.innerText.trim() === "コメント"));
    if (hasThread) {
      await clickText(c, "コメント", "li button"); await sleep(300);
      ok(await c.$$eval('[data-testid="quick-replies"] button', (bs) => bs.some((b) => b.innerText.includes("確認しました。無理せず続けましょう。"))), "練習日誌のコメントでも同じ返事が使える");
    }
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();

    // 選手のチャットには出さない
    const p2 = await newPage(makeState({ injuryDaysAgo: 20 }));
    await playerLogin(p2);
    await clickText(p2, "練習日誌", "nav button"); await sleep(400);
    await clickText(p2, "連絡", '[data-testid="diary-switch"] button'); await sleep(500);
    ok((await text(p2)).includes("指導者とのチャット"), "練習日誌の「連絡」にチャットがある");
    ok(!(await p2.$('[data-testid="quick-replies"]')), "選手のチャットには、よく使う返事は出さない");
    await p2.close();
  });

  await step("痛みが急に上がった練習日誌の目印（v15.35）", async () => {
    const ld = (off) => ((d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`)(new Date(Date.now() + off * 86400000));
    const rep = (id, hoursAgo, vas, honne = "") => { const d = new Date(Date.now() - hoursAgo * 3600000); return { id, player_id: "p-1", date: ld(-hoursAgo / 24), vas, mental: 3, fatigue: 3, sleep_quality: 7, honne, created_at: iso(d) }; };
    const st = makeState({ injuryDaysAgo: 20, phase: 5 });
    st.reports = [rep(1, 50, 2, "いつもどおり"), rep(2, 26, 3, "少し張る"), rep(3, 2, 6, "急に痛い")];
    const c = await newPage(st);
    await coachLogin(c);
    const k = await c.evaluate(() => document.querySelector('[data-testid="unreplied-reports"]')?.innerText || "");
    ok(/痛み 6（\+3）/.test(k), "まだ返事していない練習日誌に、前回からの上がり幅の印が出る " + JSON.stringify(k));
    const tile = await c.evaluate(() => document.querySelector('[data-testid="pain-jump-tile"]')?.innerText || "");
    ok(tile.includes("前回 3 から +3"), "本日の練習日誌の痛みに、前回の値と上がり幅が出る " + JSON.stringify(tile));
    const marks = await c.$$eval('[data-testid="pain-jump"]', (n) => n.map((x) => x.textContent));
    ok(marks.length >= 3 && marks.every((m) => m.includes("+3")), "選手一覧・練習日誌一覧にも印が出る（+2 の練習日誌には出ない） " + JSON.stringify(marks));
    if (process.env.SHOT_DIR) await c.screenshot({ path: process.env.SHOT_DIR + "/pain-jump-coach.png" });
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();
    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "練習日誌", "nav button"); await sleep(800);
    ok(!(await p.$('[data-testid="pain-jump"]')), "選手の画面には印を出さない");
    await p.close();
    const st2 = makeState({ injuryDaysAgo: 20, phase: 5 });
    st2.reports = [rep(1, 26, 3), rep(2, 2, 5)];
    const c2 = await newPage(st2);
    await coachLogin(c2);
    ok(!(await c2.$('[data-testid="pain-jump"]')) && !(await c2.$('[data-testid="pain-jump-tile"]')), "上がり幅が2までなら印は出ない");
    await c2.close();
  });

  await step("組織作成用リンク（v53）", async () => {
    const st = makeState({ injuryDaysAgo: 20 });
    const p = await newPage(st);
    await p.goto(BASE + "/#signup=0123456789abcdef0123456789abcdef", { waitUntil: "networkidle0" }); await sleep(800);
    ok(!!(await p.$('[data-testid="org-signup"]')) && (await text(p)).includes("チームの組織を作る"), "リンクを開くと組織作成の画面が出る");
    const inputs = await p.$$('[data-testid="org-signup"] input');
    const vals = ["テストFC", "test-fc", "fc-pass-1234", "fc-pass-1234", "coach99", "coach99"];
    for (let i = 0; i < vals.length; i++) await inputs[i].type(vals[i]);
    await clickText(p, "組織を作る", "button"); await sleep(1200);
    ok(st.signupArgs?.p_code === "0123456789abcdef0123456789abcdef" && st.signupArgs?.p_id === "test-fc" && st.signupArgs?.p_coach_password === "coach99", "入力した内容とリンクのコードで組織を作る " + JSON.stringify(st.signupArgs));
    ok(!!(await p.$('[data-testid="signup-done"]')) && (await text(p)).includes("#join="), "作ったあと、メンバーに送る招待リンクが出る");
    await clickText(p, "アプリを始める", "button"); await sleep(1500);
    ok(!(await p.$('[data-testid="signup-done"]')) && (await text(p)).includes("選手のログイン") && !(await p.evaluate(() => location.hash.includes("signup="))), "「アプリを始める」で、作った組織に入った状態になる");
    await p.close();
    const st2 = makeState({ injuryDaysAgo: 20 });
    st2.signupCheck = { ok: false, reason: "used" };
    const p2 = await newPage(st2);
    await p2.goto(BASE + "/#signup=0123456789abcdef0123456789abcdef", { waitUntil: "networkidle0" }); await sleep(800);
    ok((await text(p2)).includes("このリンクはすでに使われています"), "使用済みのリンクはその旨が出る");
    await p2.close();
  });

  await step("管理者：組織の一覧から指導者画面に入る（v59）", async () => {
    const st = makeState({ injuryDaysAgo: 20 });
    // ホーム画面への追加・通知の案内を飛ばさない設定でも、管理者には出ない
    const p = await newPage(st, { skipInstall: false, skipNotify: false });
    const shot = async (n) => { if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/" + n + ".png" }); };
    await p.goto(BASE + "#admin", { waitUntil: "networkidle0" });
    await p.type('input[type="email"]', "admin@example.com"); await p.type('input[type="password"]', "pw"); await p.keyboard.press("Enter"); await sleep(1000);
    ok((await p.$$('[data-testid^="org-enter-"]')).length === 3 && (await noOverflow(p)), "すべての組織に「指導者画面を開く」が出る");
    ok(!(await p.$('button[aria-label="慶應を削除"]')) && !!(await p.$('button[aria-label^="とても長い名前"][aria-label$="を削除"]')), "ひな形の慶應には削除のボタンを出さない（v61）");
    await shot("admin-orgs");
    await p.click('[data-testid="org-enter-fc-b"]'); await sleep(1500);
    const t = await text(p);
    ok(st.entered?.join() === "fc-b" && t.includes("山田 太郎") && !(await p.$('input[type="password"]')), "1回押すだけで、パスワードなしで指導者画面が開く");
    ok((await p.$eval('[data-testid="admin-org-name"]', (e) => e.innerText)).includes("サッカークラブ") && (await noOverflow(p)), "どの組織を開いているかが出て、横にはみ出さない");
    ok(!t.includes("ホーム画面に追加してください") && !t.includes("通知をオンにしてください"), "管理者にはホーム画面への追加・通知の案内を出さない");
    ok((await p.evaluate(() => localStorage.getItem("resprint.org") + "/" + localStorage.getItem("resprint.auth"))) === "null/null", "組織・管理者のログインを端末に保存しない");
    await shot("admin-in-org");
    await p.click('[data-testid="admin-back"]'); await sleep(1000);
    ok(st.left?.join() === "fc-b" && !st.logouts && !!(await p.$('[data-testid="org-enter-default"]')), "「組織の一覧に戻る」で、ログインし直さずに一覧へ戻る");
    await p.click('[data-testid="org-enter-default"]'); await sleep(1500);
    ok(st.entered.join() === "fc-b,default" && (await text(p)).includes("テスト組織"), "続けて別の組織を開ける");
    st.renewFails = true;
    await p.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await sleep(800);
    ok(!!(await p.$('[data-testid="org-enter-default"]')), "期限が切れていたら、組織の一覧に戻る");
    st.enterFails = true;
    await p.click('[data-testid="org-enter-default"]'); await sleep(800);
    ok((await text(p)).includes("開けませんでした") && !!(await p.$('[data-testid="org-enter-default"]')), "入れなかったときは一覧のまま理由が出る");
    await clickText(p, "管理者をログアウト"); await sleep(800);
    ok(!!(await p.$('input[autocomplete="username"]')) && !(await p.$('[data-testid="org-enter-default"]')), "管理者をログアウトするとログイン画面に戻る");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));
    await p.close();
  });

  await step("表記の統一", async () => {
    const bad = /Phase |フェーズ|スタッフ|日報|Supabase|おかえりなさい|🏃|📋|📎|⚠️|v15\./;
    const p = await newPage(makeState({ injuryDaysAgo: 20 }));
    await p.goto(BASE, { waitUntil: "networkidle0" });
    ok(!bad.test(await text(p)), "ログイン画面に、古い表記・絵文字・ビルド番号が出ない");
    ok(!(await text(p)).includes("ホーム画面に追加できます") && (await p.evaluate(() => document.documentElement.scrollHeight)) <= 844, "ログイン画面が1画面に収まる（長い案内の箱をなくした）");
    await p.type('input[autocomplete="username"]', "default"); await p.type('input[type="password"]', "org-pass-1234");
    await p.keyboard.press("Enter"); await sleep(1200);
    await p.type('[data-testid="player-login-name"]', "山田 太郎");
    await p.type('input[maxlength="4"]', "1111"); await p.keyboard.press("Enter"); await sleep(1500);
    for (const label of ["ホーム", "補助トレ", "練習日誌", "面談", "使い方"]) {
      await clickText(p, label, "nav button"); await sleep(500);
      const m = (await text(p)).match(bad);
      ok(!m, `選手「${label}」：表記がそろっている ${m ? "→ " + m[0] : ""}`);
    }
    const c = await newPage(makeState({ injuryDaysAgo: 20 }));
    await coachLogin(c);
    for (const label of ["選手", "プロトコル", "補助トレ", "日程調整"]) {
      await clickText(c, label, "nav button"); await sleep(700);
      const m = (await text(c)).match(bad);
      ok(!m, `指導者「${label}」：表記がそろっている ${m ? "→ " + m[0] : ""}`);
    }
  });

  await step("面談の案内から申し込みへ", async () => {
    const st0 = makeState({ injuryDaysAgo: 20 });
    st0.noOpenSlots = true;
    const p = await newPage(st0);
    p.on("dialog", (d) => d.dismiss());
    await playerLogin(p);
    for (const e of await p.$$("button")) if ((await e.evaluate((n) => n.innerText.trim())) === "面談を申し込む") { await e.click(); break; }
    await sleep(600);
    ok((await text(p)).includes("面談予約") && !(await text(p)).includes("今週のふり返り"), "ホームの「面談を申し込む」で、面談タブへ移動する");
  });

  await step("通知のボタン", async () => {
    const p = await newPage(makeState({ injuryDaysAgo: 3 }));
    await playerLogin(p);
    await clickText(p, "その他", "nav button"); await sleep(1200);
    let t = await text(p);
    ok(t.includes("通知") && (t.includes("通知を受け取る") || t.includes("通知を使えません") || t.includes("通知が許可されていません")), "選手の「その他」に通知の設定が出る");
    ok(t.includes("内容は表示されません"), "通知に内容が出ないことを説明している");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
  });

  await step("指導者", async () => {
    const st = makeState({ injuryDaysAgo: 20 });
    st.messages.push({ id: 6, player_id: "p-1", sender: "player", content: "【面談の予約】テスト", is_read: false, created_at: iso(now) });
    const p = await newPage(st);
    await coachLogin(p);
    const ctabs = await p.$$eval("nav button", (a) => a.map((n) => n.innerText.replace(/\d+/g, "").trim()));
    ok(ctabs.join("/") === "選手/プロトコル/補助トレ/日程調整/その他", "指導者の下タブ");
    let t = await text(p);
    ok(t.includes("面談未実施") && t.includes("面談がまだ行われていません"), "受傷2週間・面談未実施の選手が、一覧と詳細で分かる");
    ok((await p.$$eval("nav button", (a) => a[0].innerText.replace(/\D/g, ""))) === "1", "対応が必要な人数がタブに出る");
    await clickText(p, "その他", "nav button"); await sleep(1000);
    ok((await text(p)).includes("選手からメッセージ・練習日誌への返信・面談の申し込み・面談の予約・SOS"), "指導者の「その他」に通知の設定が出る");
    await clickText(p, "日程調整", "nav button"); await sleep(900);
    t = await text(p);
    ok(t.includes("2人以上") && (t.match(/公開中(?!の枠)/g) || []).length === 1, "コーチ＋ドクターの2人が一致した日時だけが公開中（1人だけの日時は対象外）");
    ok(t.includes("決まった面談") && t.includes("公開中の枠（まだ予約なし）1件"), "日程調整に、決まった面談と公開中の枠の一覧がある");
    ok(!t.includes(`${dayStr(-2)} 10:00`), "時間が過ぎた空き枠・空き時間は、日程調整のどこにも出ない");
    ok(!t.includes("そろった日時を公開する"), "「そろった日時を公開する」のボタンはない（自動で公開）");
    // トレーナーだけが空いている日時に、コーチが空きを登録 → 2人そろうので自動で公開される
    const [, m6, d6] = dayStr(6).split("-").map(Number);
    await p.type('textarea[placeholder^="11月5日"]', `${m6}月${d6}日 18時〜19時`); await sleep(300);
    await clickText(p, "1件を登録する"); await sleep(1200);
    t = await text(p);
    ok(t.includes("公開中の枠（まだ予約なし）2件") && (t.match(/公開中(?!の枠)/g) || []).length === 2, "2人そろった日時は、登録しただけで公開中の枠に加わる");
    ok(!st.posts.some((x) => x.p === "/rest/v1/slots"), "公開は DB が行う（アプリから枠を書き込まない）");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
  });

  await step("指導者：最後の PHASE の選手を復帰者リストへ移す", async () => {
    const st5 = makeState({ phase: 5 });
    const p5 = await newPage(st5);
    await coachLogin(p5);
    ok(!(await text(p5)).includes("怪我をしていない人へ移す"), "最後の PHASE より前の選手には「怪我をしていない人へ移す」が出ない");
    await p5.close();
    const st = makeState({ phase: 10 });
    const p = await newPage(st);
    await coachLogin(p);
    ok((await text(p)).includes("怪我をしていない人 (0)"), "移す前は「怪我をしていない人」が0名");
    await clickText(p, "怪我をしていない人へ移す"); await sleep(400);
    await clickText(p, "移す", "div[role=dialog] button, .fixed button"); await sleep(800);
    ok(typeof st.movedAt === "string", "移した日時が保存される");
    let t = await text(p);
    ok(t.includes("怪我をしていない人 (1)") && t.includes("怪我人 (0)") && t.includes("怪我人に戻す"), "「怪我をしていない人」に移り、戻すボタンが出る");
    await clickText(p, "怪我人に戻す"); await sleep(400);
    await clickText(p, "戻す", "div[role=dialog] button, .fixed button"); await sleep(800);
    t = await text(p);
    ok(st.movedAt === null && t.includes("怪我人 (1)") && t.includes("怪我をしていない人へ移す"), "怪我人に戻せる");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
  });

  await step("指導者：決まった面談の管理", async () => {
    const st = makeState({ injuryDaysAgo: 20, booked: true });
    const p = await newPage(st);
    const native = []; p.on("dialog", async (d) => { native.push(d.message()); await d.accept(); });
    await coachLogin(p);
    await clickText(p, "日程調整", "nav button"); await sleep(900);
    let t = await text(p);
    ok(t.includes("これから 1件") && t.includes("山田 太郎") && t.includes("コーチ・ドクター") && t.includes("受傷後23日"), "決まった面談に、日時・選手名・参加スタッフ・受傷後の日数が出る");
    await p.type('input[placeholder^="オンライン会議URL"]', "https://zoom.example/j/1");
    await clickText(p, "保存"); await sleep(600);
    ok(st.patches.some((x) => x.p === "/rest/v1/slots" && x.b.zoom_url === "https://zoom.example/j/1"), "オンライン会議URLを保存できる");
    await clickText(p, "予約を取り消す"); await sleep(400);
    t = await text(p);
    ok(native.length === 0 && t.includes("面談の予約を取り消しますか？") && !!(await p.$('[role="dialog"]')), "確認は、ブラウザ標準ではなくアプリの中の画面で出る");
    await clickText(p, "取り消す", '[role="dialog"] button'); await sleep(1200);
    t = await text(p);
    ok(st.patches.some((x) => x.p === "/rest/v1/slots" && x.b.booked_by === null)
       && st.patches.some((x) => x.p === "/rest/v1/players" && x.b.booked_slot_id === null), "予約を取り消すと、枠が空きに戻る（確認つき）");
    ok(st.posts.some((x) => x.p === "/rest/v1/messages" && x.b.sender === "staff" && x.b.content.includes("【面談の取り消し】")), "取り消しは選手にチャットで知らされる");
    ok(t.includes("これから 0件") && t.includes("公開中の枠（まだ予約なし）1件"), "一覧がすぐ更新される（枠は公開中に戻る）");
    await clickText(p, "公開をやめる"); await sleep(400);
    await clickText(p, "公開をやめる", '[role="dialog"] button'); await sleep(800);
    ok((await text(p)).includes("公開中の枠（まだ予約なし）0件"), "予約のない枠は、公開をやめられる");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
  });
  await step("患部外トレーニング：選手ごとに個別に追加", async () => {
    const st = makeState({ injuryDaysAgo: 3 });
    const c = await newPage(st);
    await coachLogin(c);
    for (const e of await c.$$("button")) if ((await e.evaluate((n) => n.innerText.trim())) === "補助トレ" && !(await e.evaluate((n) => !!n.closest("nav")))) { await e.click(); break; }
    await sleep(900);
    let t = await text(c);
    ok(t.includes("患部外トレーニング") && t.includes("まだ選んでいません") && !t.includes("ベンチプレス"), "指導者：リストは最初は畳んである");
    await clickText(c, "リストから選ぶ"); await sleep(300);
    await clickText(c, "ベンチプレス"); await sleep(500);
    ok((st.offsiteSel || []).includes(1), "リストから選ぶと、その選手に追加される");
    await clickText(c, "リストから選ぶ"); await sleep(300);
    await clickText(c, "個別に追加"); await sleep(300);
    await c.type('input[placeholder="例：チューブ外旋"]', "チューブ外旋");
    await c.select("select", "unloaded").catch(() => {});
    for (const s of await c.$$("select")) { const opts = await s.evaluate((n) => [...n.options].map((o) => o.value)); if (opts.join() === "unloaded,partial,full") { await s.select("unloaded"); break; } }
    await c.type('input[placeholder="例：15回×3set"]', "15回×3set");
    await clickText(c, "この選手に追加する"); await sleep(700);
    const posted = st.posts.find((x) => x.p === "/rest/v1/player_offsite_custom_items");
    ok(posted?.b?.player_id === "p-1" && posted.b.name === "チューブ外旋" && posted.b.load_type === "unloaded" && posted.b.note === "15回×3set", "リストにない種目を、荷重・回数つきで個別に追加できる");
    t = await text(c);
    ok(t.includes("個別のメニュー") && t.includes("チューブ外旋") && t.includes("15回×3set") && t.includes("2項目"), "追加した種目が、選んだ項目と一緒に上に並ぶ");
    if (process.env.SHOT_DIR) await c.screenshot({ path: process.env.SHOT_DIR + "/offsite-coach.png", fullPage: true });
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));

    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "補助トレ", "nav button"); await sleep(900);
    t = await text(p);
    ok(t.includes("患部外トレーニング") && t.includes("ベンチプレス") && t.includes("チューブ外旋") && t.includes("15回×3set") && !t.includes("懸垂") && !t.includes("個別に追加"),
       "選手：選ばれた項目と個別に足した種目だけが見える（追加のボタンはない）");
    if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/offsite-player.png", fullPage: true });

    const st2 = makeState({ injuryDaysAgo: 3 }); st2.noCustomTable = true;
    const c2 = await newPage(st2);
    await coachLogin(c2);
    for (const e of await c2.$$("button")) if ((await e.evaluate((n) => n.innerText.trim())) === "補助トレ" && !(await e.evaluate((n) => !!n.closest("nav")))) { await e.click(); break; }
    await sleep(900);
    t = await text(c2);
    ok(t.includes("リストから選ぶ") && !t.includes("個別に追加") && c2.errs.length === 0, "DB の更新（v38）前は「個別に追加」を出さず、リストからの選択はそのまま使える");
  });
  await step("同じ受傷の選手と PHASE ごとの比較（v40）", async () => {
    const st = makeState({ phase: 2, injuryDaysAgo: 10 });
    st.phaseHistory = [
      { id: 1, player_id: "p-1", protocol_id: "hs", phase_number: 1, entered_at: iso(new Date(now.getTime() - 9 * 86400000)), left_at: iso(new Date(now.getTime() - 4 * 86400000)) },
      { id: 2, player_id: "p-1", protocol_id: "hs", phase_number: 2, entered_at: iso(new Date(now.getTime() - 4 * 86400000)), left_at: null },
    ];
    st.checks = [{ phase_number: 1, item_index: 0, created_at: iso(new Date(now.getTime() - 7 * 86400000)), result: true }];
    st.compare = [
      { phase_number: 1, item_index: null, sample_size: 3, avg_days: "4.0", min_days: 3, max_days: 5, injury_sample_size: 3, avg_from_injury: "7.3", min_from_injury: 6, max_from_injury: 9 },
      { phase_number: 1, item_index: 0, sample_size: 3, avg_days: "2.0", min_days: 1, max_days: 3, injury_sample_size: 3, avg_from_injury: "5.0", min_from_injury: 4, max_from_injury: 6 },
      { phase_number: 2, item_index: 0, sample_size: 1, avg_days: "1.0", min_days: 1, max_days: 1, injury_sample_size: 1, avg_from_injury: "9.0", min_from_injury: 9, max_from_injury: 9 },
    ];
    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "その他", "nav button"); await sleep(900);
    let t = await text(p);
    ok(st.compareArgs?.p_player_id === "p-1", "選手の画面から、自分の選手IDで比較を読み込む");
    ok(t.includes("同じ受傷の選手と PHASE ごとの比較") && t.includes("BAMIC 1b / 大腿二頭筋 / 中間位〜遠位"), "選手：同じ受傷（疾患名・BAMIC・損傷筋・部位）の比較カードが見える");
    ok(t.includes("受傷6日目に通過（5日）") && t.includes("平均 受傷7.3日目に通過（6〜9・3人）"), "PHASE ごとに、自分と同じ受傷の選手の通過日が並ぶ");
    ok(t.includes("いまの PHASE（4日目）") && t.includes("まだ通過した選手はいません"), "いまの PHASE と、まだ誰も通過していない PHASE");
    ok(!t.includes("条件A-1"), "基準の一覧は最初は畳んである");
    await clickText(p, "PHASE 1：段階1の名前"); await sleep(400);
    t = await text(p);
    ok(t.includes("条件A-1") && t.includes("あなた：受傷3日目") && t.includes("平均 受傷5日目（4〜6・3人）"), "PHASE を開くと、基準ごとに自分と同じ受傷の選手の日が並ぶ");
    ok(t.includes("このアプリは診断を行いません"), "基準を出すカードには注記が付く");
    for (const w of ["判定", "練習可", "問題ありません"]) ok(!t.includes(w), `使わない言葉「${w}」が出ない`);
    if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/same-injury-player.png", fullPage: true });
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));

    // DB の更新（v40）前・比べる記録がないときはカードを出さない
    for (const [label, cmp] of [["v40 の前", undefined], ["記録なし", []]]) {
      const s2 = makeState({ phase: 2 }); s2.compare = cmp;
      const p2 = await newPage(s2);
      await playerLogin(p2);
      await clickText(p2, "その他", "nav button"); await sleep(800);
      ok(!(await text(p2)).includes("同じ受傷の選手と") && p2.errs.length === 0, `${label}はカードを出さない`);
    }

    // 指導者：デモの選手を集計から外せる
    const c = await newPage(st);
    await coachLogin(c);
    for (const e of await c.$$("button")) { const tt = await e.evaluate((x) => x.innerText.trim()); const inNav = await e.evaluate((x) => !!x.closest("nav")); if (tt === "記録" && !inNav) { await e.click(); break; } }
    await sleep(900);
    t = await text(c);
    ok(t.includes("デモの選手") && t.includes("集計に含める") && t.includes("同じ受傷の選手と PHASE ごとの比較"), "指導者の記録タブに、デモの切り替えと比較カードが出る");
    await c.$eval('button[aria-label="デモの選手"]', (n) => { n.scrollIntoView({ block: "center" }); n.click(); }); await sleep(800);
    ok(st.patches.some((x) => x.p === "/rest/v1/players" && x.b?.is_demo === true) && (await text(c)).includes("集計に含めない"), "デモの選手にすると、集計に含めない");
    ok(c.errs.length === 0, "例外なし " + c.errs.join("|"));
  });

  await step("復帰の目安：同じ受傷の選手が最後の PHASE に入るまでの日数（v41）", async () => {
    const st = makeState({ phase: 3, injuryDaysAgo: 10 });
    st.returnDays = [{ sample_size: 2, avg_days: "24.0", min_days: 20, max_days: 28 }];
    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "その他", "nav button"); await sleep(900);
    let t = await text(p);
    ok(st.returnArgs?.p_player_id === "p-1", "自分の選手IDで、同じ受傷の選手の日数を読み込む");
    ok(t.includes("同じ受傷（BAMIC 1b / 大腿二頭筋 / 中間位〜遠位）の2人が PHASE 10 に入るまでの平均は") && t.includes("24日・20〜28日"),
       "選手：同じ受傷の選手が PHASE 10 に入るまでの平均・範囲が出る");
    ok(!t.includes("完遂"), "「完遂」の言い方は使わない");
    const s2 = makeState({ phase: 3 }); s2.returnDays = [];
    const p2 = await newPage(s2);
    await playerLogin(p2);
    await clickText(p2, "その他", "nav button"); await sleep(800);
    ok((await text(p2)).includes("同じ受傷の選手の記録は、まだありません。") && p2.errs.length === 0, "同じ受傷の記録がなければ、ないと出る");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));
  });

  await step("全体復帰まであと：同じ受傷の選手の、いまの PHASE から PHASE 10 までの日数（v43）", async () => {
    const st = makeState({ phase: 3, injuryDaysAgo: 10 });
    st.phaseHistory = [{ id: 1, player_id: "p-1", protocol_id: "hs", phase_number: 3, entered_at: iso(new Date(now.getTime() - 4 * 86400000)), left_at: null }];
    st.remaining = [{ phase_number: 3, sample_size: 2, avg_days: "24.0", min_days: 20, max_days: 28 }];
    const p = await newPage(st);
    await playerLogin(p);
    await sleep(800);
    let t = await text(p);
    ok(st.remainArgs?.p_player_id === "p-1", "自分の選手IDで読み込む");
    ok(t.includes("全体復帰（PHASE 10）まであと約 20 日") && t.includes("2人は、PHASE 3 から PHASE 10 まで平均 24日（20〜28日）"),
       "平均日数から、いまの PHASE にいる日数を引いた日数と、根拠（人数・平均・範囲）が出る");
    ok(!t.includes("週間") || t.includes("約3週間"), "プロトコルの週数を割った数字は出さない");
    for (const [label, rem] of [["記録なし", []], ["DB 更新前", undefined]]) {
      const s2 = makeState({ phase: 3 }); s2.remaining = rem;
      const p2 = await newPage(s2);
      await playerLogin(p2);
      await sleep(800);
      const t2 = await text(p2);
      ok(t2.includes("同じ受傷の選手の記録がまだないため、PHASE 10 までの目安は出せません。") && !t2.includes("全体復帰まであと") && p2.errs.length === 0, `${label}は数字を出さない`);
    }
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));
  });

  await step("選手：面談の日が過ぎたら、別の日の面談を取り直せる", async () => {
    const st = makeState({ injuryDaysAgo: 30 });
    // 以前に予約して、もう日が過ぎた面談（players.booked_slot_id もこの枠を指したまま）
    st.slots.unshift({ id: "slot-0", org_id: "default", datetime: `${dayStr(-5)} 18:00`, booked_by: "p-1", matched_roles: ["coach", "doctor"], zoom_url: null });
    // 日が過ぎた空き枠（選べないこと）
    st.slots.push({ id: "slot-old", org_id: "default", datetime: `${dayStr(-1)} 09:00`, booked_by: null, matched_roles: ["coach", "doctor"], zoom_url: null });
    const p = await newPage(st);
    await playerLogin(p);
    let t = await text(p);
    ok(!t.includes(`予約済み：${dayStr(-5)}`) && t.includes("この枠で予約"), "面談の日が過ぎたら「予約済み」のままにならず、別の枠を選べる");
    ok(!t.includes(`${dayStr(-1)} 09:00`) && (await p.$$eval("button", (a) => a.filter((n) => n.innerText.includes("この枠で予約")).length)) === 1, "日が過ぎた空き枠は出ない");
    ok(!t.includes("面談をしましょう"), "受傷後に面談をしていれば、面談の案内は出ない");
    await clickText(p, "この枠で予約"); await sleep(1000);
    t = await text(p);
    ok(st.patches.some((x) => x.p === "/rest/v1/slots" && x.q.includes("slot-1") && x.b.booked_by === "p-1") && t.includes(`予約済み：${dayStr(3)} 18:00`), "2回目の面談を予約できる");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
  });

  await step("再受傷：同じカルテで伴走し直し、面談の目安を再受傷日から数え直す", async () => {
    const st = makeState({ injuryDaysAgo: 60, phase: 10 });
    st.completedAt = iso(new Date(now.getTime() - 3 * 86400000));
    st.slots.unshift({ id: "slot-0", org_id: "default", datetime: `${dayStr(-40)} 18:00`, booked_by: "p-1", matched_roles: ["coach", "doctor"], zoom_url: null });
    const c = await newPage(st);
    await coachLogin(c);
    const inDetail = async (label) => { for (const e of await c.$$("button")) { const tt = await e.evaluate((x) => x.innerText.trim()); const inNav = await e.evaluate((x) => !!x.closest("nav")); if (tt === label && !inNav) { await e.evaluate((n) => n.scrollIntoView({ block: "center" })); await e.click(); return; } } throw new Error("no " + label); };
    ok(!(await text(c)).includes("面談がまだ行われていません"), "復帰を記録した選手には、面談の案内は出ない");
    await inDetail("記録"); await sleep(800);
    await clickText(c, "再受傷を記録する"); await sleep(300);
    await c.evaluate((v) => {
      const i = document.querySelector('input[aria-label="再受傷日"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, v);
      i.dispatchEvent(new Event("input", { bubbles: true }));
    }, dayStr(-15));
    await c.select('select[aria-label="再開する PHASE"]', "3");
    await c.type('textarea[placeholder="受傷の状況など"]', "流しの最中に再受傷");
    for (const e of await c.$$("button")) if ((await e.evaluate((n) => n.innerText.trim())) === "記録する") { await e.click(); break; }
    await sleep(400);
    ok((await text(c)).includes("再受傷を記録しますか？"), "記録の前に確認が出る");
    await clickText(c, "記録する", '[role="dialog"] button'); await sleep(1500);
    const rec = st.posts.find((x) => x.p === "/rest/v1/player_reinjuries")?.b;
    ok(rec?.reinjured_on === dayStr(-15) && rec.phase_before === 10 && rec.restart_phase === 3 && !!rec.completed_before && rec.note === "流しの最中に再受傷", "再受傷の記録に、再受傷日・以前の PHASE・復帰日・再開する PHASE が残る");
    const pp = st.patches.find((x) => x.p === "/rest/v1/players" && x.b.reinjury_date)?.b;
    ok(pp?.reinjury_date === dayStr(-15) && pp.completed_at === null && pp.current_phase === 3 && pp.checklist?.length === 2, "選手は PHASE 3 に戻り、復帰の記録が外れる（選手は同じまま）");
    ok(st.patches.some((x) => x.p === "/rest/v1/players" && x.b && "moved_to_returned_at" in x.b && x.b.moved_to_returned_at === null), "復帰者リストへ移した印も外す");
    ok(st.posts.some((x) => x.p === "/rest/v1/phase_history" && x.b.phase_number === 3), "PHASE の履歴に、再開した PHASE が加わる");
    ok(st.posts.some((x) => x.p === "/rest/v1/messages" && x.b.sender === "staff" && x.b.content.startsWith("【再受傷の記録】")), "選手にチャット（と通知）で知らされる");
    let t = await text(c);
    ok(t.includes(`再受傷日：${dayStr(-15)}`) && t.includes("PHASE 3 から再開") && t.includes("PHASE 3/10"), "詳細に再受傷日と記録が出る");
    ok(t.includes("受傷後20日"), "面談履歴は、再受傷の前の面談を「受傷後」で表示する");
    await inDetail("練習日誌"); await sleep(500);
    t = await text(c);
    ok(t.includes("面談がまだ行われていません") && t.includes("再受傷から15日"), "再受傷から2週間たって面談がまだなら、面談の案内がまた出る（再受傷の前の面談は数えない）");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));

    // 選手の画面：再受傷日から数えた面談の案内と、枠の予約
    const p = await newPage(st);
    await playerLogin(p);
    t = await text(p);
    ok(t.includes("面談をしましょう") && t.includes("再受傷から15日") && t.includes("この枠で予約"), "選手にも、再受傷日から数えた面談の案内が出て、枠を選べる");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));
  });

  await step("指導者：完全復帰の日を後から入れる（PHASE 10 の GATE を終えた日）", async () => {
    const st = makeState({ injuryDaysAgo: 60, phase: 7 });
    st.phaseHistory = [{ id: 71, player_id: "p-1", protocol_id: "hs", phase_number: 7, entered_at: iso(new Date(now.getTime() - 20 * 86400000)), left_at: null }];
    const c = await newPage(st);
    await coachLogin(c);
    const inDetail = async (label) => { for (const e of await c.$$("button")) { const tt = await e.evaluate((x) => x.innerText.trim()); const inNav = await e.evaluate((x) => !!x.closest("nav")); if (tt === label && !inNav) { await e.evaluate((n) => n.scrollIntoView({ block: "center" })); await e.click(); return; } } throw new Error("no " + label); };
    const setDate = (v) => c.evaluate((v) => {
      const i = document.querySelector('input[aria-label="完全復帰の日"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, v);
      i.dispatchEvent(new Event("input", { bubbles: true }));
    }, v);
    const pressSave = async () => { for (const e of await c.$$("button")) if ((await e.evaluate((n) => n.innerText.trim())) === "記録する") { await e.click(); break; } await sleep(400); };
    await inDetail("記録"); await sleep(800);
    await clickText(c, "完全復帰の日を入れる"); await sleep(300);
    await setDate(dayStr(-10)); await pressSave();
    ok((await text(c)).includes("完全復帰を記録しますか？"), "記録の前に確認が出る");
    await clickText(c, "記録する", '[role="dialog"] button'); await sleep(1500);
    const pp = st.patches.find((x) => x.p === "/rest/v1/players" && x.b.completed_at)?.b;
    ok(pp && pp.current_phase === 10 && pp.completed_at.startsWith(dayStr(-10).slice(0, 4)) && new Date(pp.completed_at).getDate() === Number(dayStr(-10).slice(8)), "選んだ日で復帰が記録され、PHASE 10 に進む");
    const ph = st.posts.find((x) => x.p === "/rest/v1/phase_history")?.b;
    ok(ph?.phase_number === 10 && ph.entered_at === pp.completed_at, "PHASE 10 に入った日も同じ日になる（復帰の日数はこの日から）");
    ok(st.patches.some((x) => x.p === "/rest/v1/phase_history" && x.b.left_at === pp.completed_at), "PHASE 7 はその日で閉じる");
    ok(st.posts.some((x) => x.p === "/rest/v1/messages" && x.b.content.startsWith("【復帰の記録】")), "選手にチャットで知らせる");
    let t = await text(c);
    ok(t.includes(`完全復帰：${dayStr(-10)}`) && t.includes("日付を直す"), "記録した日が出て、あとから直せる");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
  });

  await step("指導者：怪我・重症度ごとの復帰日数（v15.60）", async () => {
    const st = makeState({ injuryDaysAgo: 60, phase: 10 });
    const at = (d) => iso(new Date(now.getTime() + d * 86400000));
    const base = st.player();
    // days 日で最後の PHASE に入った選手
    const mk = (id, days, extra = {}) => ({ ...base, id, name: `選手 ${id}`, current_injury_id: Number(id.slice(2)), injury_date: dayStr(-60),
      phase_history: [{ id: Number(id.slice(2)) * 10, player_id: id, phase_number: 10, entered_at: at(-60 + days), left_at: null, injury_id: Number(id.slice(2)) }], ...extra });
    st.playerRows = [
      mk("p-1", 30, { bamic_grade: "1b" }), mk("p-2", 46, { bamic_grade: "1a" }), mk("p-3", 38, { bamic_grade: "1a" }), mk("p-4", 28, { bamic_grade: "0a" }),
      mk("p-5", 5, { bamic_grade: "3c", is_demo: true }),
      mk("p-6", 20, { protocol_id: "ad", bamic_grade: null, jiss_grade: "II-1" }), mk("p-7", 24, { protocol_id: "ad", bamic_grade: null, jiss_grade: "III-1" }),
      // いまは別の怪我の途中。前の怪我（ハムストリング 2b・50日）も1件に数える
      mk("p-8", 0, { protocol_id: "ad", bamic_grade: null, jiss_grade: "I", injury_date: dayStr(-3), current_phase: 1, phase_history: [
        { id: 801, player_id: "p-8", phase_number: 10, entered_at: at(-50), left_at: at(-20), injury_id: 80 },
        { id: 802, player_id: "p-8", phase_number: 1, entered_at: at(-3), left_at: null, injury_id: 8 }] }),
    ];
    st.injuries = [{ id: 80, player_id: "p-8", protocol_id: "hs", injury_date: dayStr(-100), reinjury_date: null, bamic_grade: "2b", jiss_grade: null }];
    const c = await newPage(st);
    await coachLogin(c);
    await clickText(c, "その他", "nav button"); await sleep(900);
    const rows = (name) => c.$$eval(`table[aria-label="${name}の復帰日数"] tr`, (a) => a.map((r) => [...r.children].map((x) => x.innerText.trim().replace(/\s+/g, " ")).join("|")));
    const hs = await rows("ハムストリング肉離れ"), ad = await rows("短内転筋肉離れ");
    ok(JSON.stringify(hs.slice(1)) === JSON.stringify(["グレード0 0a|28日|—|1件", "グレード1|38日|30〜46日|3件", "1a|42日|38〜46日|2件", "1b|30日|—|1件", "グレード2 2b|50日|—|1件", "全体|38.4日|28〜50日|5件"]),
       "BAMIC の重症度ごとの平均・範囲・件数。デモは除き、前の怪我も数える " + JSON.stringify(hs));
    ok(JSON.stringify(ad.slice(1)) === JSON.stringify(["1度|22日|20〜24日|2件", "II型 1度|20日|—|1件", "III型 1度|24日|—|1件", "全体|22日|20〜24日|2件"]),
       "短内転筋は JISS の度ごと。途中の怪我は数えない " + JSON.stringify(ad));
    if (process.env.SHOT_DIR) { const h = await c.evaluateHandle(() => document.querySelector('table[aria-label$="の復帰日数"]').parentElement); await h.screenshot({ path: process.env.SHOT_DIR + "/return-days.png" }); }
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    const c2 = await newPage(makeState({ phase: 3 }));
    await coachLogin(c2);
    await clickText(c2, "その他", "nav button"); await sleep(700);
    ok(!(await text(c2)).includes("怪我・重症度ごとの復帰日数") && c2.errs.length === 0, "復帰の記録がなければカードを出さない");
  });

  await step("指導者：完全復帰の日は、アプリで PHASE を進めた日より前でも入れられる", async () => {
    const st = makeState({ injuryDaysAgo: 60, phase: 10 });
    const p9 = iso(new Date(now.getTime() - 12 * 86400000)), p10 = iso(new Date(now.getTime() - 5 * 86400000));
    st.phaseHistory = [
      { id: 91, player_id: "p-1", protocol_id: "hs", phase_number: 9, entered_at: p9, left_at: p10 },
      { id: 92, player_id: "p-1", protocol_id: "hs", phase_number: 10, entered_at: p10, left_at: null },
    ];
    const c = await newPage(st);
    await coachLogin(c);
    for (const e of await c.$$("button")) { const tt = await e.evaluate((x) => x.innerText.trim()); const inNav = await e.evaluate((x) => !!x.closest("nav")); if (tt === "記録" && !inNav) { await e.evaluate((n) => n.scrollIntoView({ block: "center" })); await e.click(); break; } }
    await sleep(800);
    await clickText(c, "完全復帰の日を入れる"); await sleep(300);
    await c.evaluate((v) => {
      const i = document.querySelector('input[aria-label="完全復帰の日"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, v);
      i.dispatchEvent(new Event("input", { bubbles: true }));
    }, dayStr(-20));
    for (const e of await c.$$("button")) if ((await e.evaluate((n) => n.innerText.trim())) === "記録する") { await e.click(); break; }
    await sleep(400);
    ok((await text(c)).includes("完全復帰を記録しますか？") && !(await text(c)).includes("選べません"), "PHASE 9・10 に入った日より前の日付でも、制限なく記録に進める");
    await clickText(c, "記録する", '[role="dialog"] button'); await sleep(1500);
    const pp = st.patches.find((x) => x.p === "/rest/v1/players" && x.b.completed_at)?.b;
    ok(!!pp, "選んだ日で復帰が記録される");
    ok(st.patches.some((x) => x.p === "/rest/v1/phase_history" && x.q.includes("92") && x.b.entered_at === pp?.completed_at), "PHASE 10 に入った日もその日にそろう（復帰の日数はこの日から）");
    ok(st.patches.some((x) => x.p === "/rest/v1/phase_history" && x.q.includes("91") && x.b.left_at === p9), "PHASE 9 の終わりは入った日にそろえ、履歴が前後しない");
    ok((await text(c)).includes(`完全復帰：${dayStr(-20)}`) && c.errs.length === 0, "記録した日が出る・例外なし " + c.errs.join("|"));
  });

  await step("指導者：面談を追加する（2週間の面談のあとも必要なときに）", async () => {
    const st = makeState({ injuryDaysAgo: 20 });
    st.slots.unshift({ id: "slot-0", org_id: "default", datetime: `${dayStr(-4)} 18:00`, booked_by: "p-1", matched_roles: ["coach", "doctor"], zoom_url: null });
    const c = await newPage(st);
    await coachLogin(c);
    const inDetail = async (label) => { for (const e of await c.$$("button")) { const tt = await e.evaluate((x) => x.innerText.trim()); const inNav = await e.evaluate((x) => !!x.closest("nav")); if (tt === label && !inNav) { await e.evaluate((n) => n.scrollIntoView({ block: "center" })); await e.click(); return; } } throw new Error("no " + label); };
    ok(!(await text(c)).includes("面談がまだ行われていません"), "2週間の面談が済んでいれば、面談の案内は出ない（2週間の面談は1回だけ）");
    await inDetail("記録"); await sleep(800);
    await clickText(c, "面談を追加"); await sleep(300);
    // 公開中の枠を選ぶ
    const [, mm, dd] = dayStr(3).split("-").map(Number);
    await clickText(c, `${mm}/${dd}(`); await sleep(1000);
    ok(st.patches.some((x) => x.p === "/rest/v1/slots" && x.q.includes("slot-1") && x.b.booked_by === "p-1"), "公開中の枠を選んで、選手の面談を入れられる");
    ok(st.posts.some((x) => x.p === "/rest/v1/messages" && x.b.sender === "staff" && x.b.content.startsWith("【面談の追加】")), "面談を入れると、選手にチャットで知らせる");
    // 日時を書いて入れる（枠がない日時）
    const y = new Date().getFullYear() + 1;
    await c.type('input[placeholder="11月12日 13時"]', `${y}年2月3日 13時〜17時`); await sleep(200);
    ok((await text(c)).includes("日時を1つだけ書いてください"), "範囲を書いたら、1つにするよう出る");
    await c.evaluate(() => { const i = document.querySelector('input[placeholder="11月12日 13時"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, ""); i.dispatchEvent(new Event("input", { bubbles: true })); });
    await c.type('input[placeholder="11月12日 13時"]', `${y}年2月3日 13時`); await sleep(200);
    for (const e of await c.$$("button")) if ((await e.evaluate((n) => n.innerText.trim())) === "入れる") { await e.click(); break; }
    await sleep(1000);
    const made = st.posts.find((x) => x.p === "/rest/v1/slots" && !Array.isArray(x.b))?.b;
    ok(made?.datetime === `${y}-02-03 13:00` && made.booked_by === "p-1", "書いた日時で面談の枠を作って入れられる");
    const t = await text(c);
    ok(t.includes("面談履歴（3件）"), "面談履歴に追加した面談が並ぶ");
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
  });
  await step("過去の日の練習日誌をあとから書く（v15.73）", async () => {
    const ldt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return ldt(d); };
    const at = (n) => iso(new Date(Date.now() - n * 86400000));
    const st = makeState({ injuryDaysAgo: 20 });
    st.reports = [
      { id: 1, player_id: "p-1", date: ago(4), vas: 6, mental: 3, fatigue: 2, sleep_quality: 6, created_at: at(4) },
      { id: 2, player_id: "p-1", date: ago(1), vas: 2, mental: 4, fatigue: 5, sleep_quality: 8, created_at: at(1) },
    ];
    const p = await newPage(st);
    await playerLogin(p);
    // 2日前の書きかけが残っている端末
    await p.evaluate((d) => localStorage.setItem("resprint.draft.report.p-1", JSON.stringify({ date: d, condition: "good", vas: 4, honne: "途中まで" })), ago(2));
    const tabName = async () => p.$$eval("nav button", (bs) => { const b = bs.find((n) => /日報|練習日誌/.test(n.innerText)); b.click(); return b.innerText; });
    await tabName(); await sleep(500);
    const pick = async (n) => { await p.click(`[data-testid="diary-dates"] [data-date="${ago(n)}"]`); await sleep(300); };
    const val = (tid) => p.$eval(`input[data-testid="${tid}"]`, (r) => r.value);
    ok((await p.$$('[data-testid="diary-dates"] [data-date]')).length === 7 && (await val("vas")) === "2", "直近7日の日付が並び、最初は今日（前回の値から）");
    ok((await p.$eval(`[data-date="${ago(2)}"]`, (n) => n.innerText)).includes("途中"), "日をまたいだ書きかけの日に「途中」と出る");
    await pick(2);
    ok((await p.$eval('#diary-text', (n) => n.value)) === "途中まで" && (await val("vas")) === "4", "その日を選ぶと、書きかけの続きから書ける");
    await pick(1);
    ok(!!(await p.$('[data-testid="past-recorded"]')) && !(await p.$('[data-testid="daily-submit"]')), "記録済みの過去の日は「記録済み」と出て、二重に書けない");
    await pick(3);
    ok((await val("vas")) === "6" && (await p.$eval('[data-testid="report-prefill-note"]', (n) => n.innerText)).includes(`${Number(ago(4).slice(8, 10))}）`), "過去の日は、その日より前の記録の値から始まる");
    if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/past-diary.png" });
    ok(await noOverflow(p), "横にはみ出さない");
    await p.type('#diary-text', "あとから書いた");
    await p.click('[data-testid="daily-submit"]'); await sleep(1200);
    const sent = st.posts.filter((x) => x.p === "/rest/v1/reports").map((x) => x.b);
    ok(sent.length === 1 && sent[0].date === ago(3) && sent[0].honne === "あとから書いた", "選んだ日付で保存する " + JSON.stringify(sent[0]?.date));
    ok(!!(await p.$('[data-testid="past-recorded"]')) && (await p.evaluate(() => window.scrollY)) === 0, "記録すると「記録済み」に変わる");
    if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/past-diary-done.png" });
    await pick(2);
    ok((await p.$eval('#diary-text', (n) => n.value)) !== "あとから書いた", "ほかの日に、書いた内容が残らない");
    await pick(0);
    ok((await val("vas")) === "2", "今日に戻ると、いちばん新しい日の値から（あとから書いた分は最新にならない）");
    await clickText(p, "もっと前の日"); await sleep(200);
    await p.$eval('input[aria-label="練習日誌を書く日"]', (n, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(n, v); n.dispatchEvent(new Event("input", { bubbles: true })); }, ago(30)); await sleep(300);
    ok(!(await p.$('input[data-testid="vas"]')) && !!(await p.$('[data-testid="daily-submit"]')), "7日より前も選べる。受傷日より前の日には患部の痛みを出さない");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));
    await p.close();

    const st2 = makeState({ injuryDaysAgo: 20, phase: 3 });
    st2.reports = [
      { id: 2, player_id: "p-1", date: ago(0), vas: 2, mental: 4, fatigue: 5, sleep_quality: 8, honne: "今日の分", created_at: at(0) },
      { id: 3, player_id: "p-1", date: ago(3), vas: 7, mental: 4, fatigue: 5, sleep_quality: 8, honne: "あとから", created_at: at(0) },
    ];
    const c = await newPage(st2);
    await coachLogin(c); await sleep(500);
    await clickText(c, "山田 太郎", "ul li button"); await sleep(600);
    const late = await c.$$eval('[data-testid="late-report"]', (ns) => ns.map((n) => n.closest("li").innerText));
    ok(late.length === 1 && late[0].includes("あとから") && late[0].includes("に記録"), "指導者には、あとから書いた分に記録した日が出る " + late.length);
    ok(c.errs.length === 0, "例外なし " + c.errs.join("|"));
    await c.close();
  });
  await step("練習日誌に写真・動画・連絡をまとめる（v15.76）", async () => {
    const ldt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const media = [{ id: 77, public_url: `${API}/storage/v1/object/public/attachments/p-1/report/1.mp4`, kind: "video" }];
    const shot = async (pg, n, full = false) => { if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + "/" + n + ".png", fullPage: full }); };
    const st = makeState({ injuryDaysAgo: 20, phase: 3 });
    st.media = media;
    const p = await newPage(st);
    await playerLogin(p);
    await clickText(p, "練習日誌", "nav button"); await sleep(600);
    await shot(p, "diary-top"); await shot(p, "diary-full", true);
    const order = await p.evaluate(() => ["sos-button", "diary-write", "vas"].map((k) => document.querySelector(`[data-testid="${k}"]`).getBoundingClientRect().top));
    ok(order[0] < order[1] && order[1] < order[2], "SOS → 書く欄 → 数字の順に並ぶ " + order.map(Math.round));
    ok((await p.$eval("#diary-text", (n) => n.placeholder)).startsWith("例）"), "書く欄に灰色の例が出る");
    ok((await p.$$('input[type="file"]')).length === 1, "写真・動画を付ける所は1つだけ");
    ok((await p.$eval("#diary-text", (n) => n.placeholder)).includes("スプリントドリル\nSled 30m 5本 bw30%\nshuttle100 3本"), "例は作者の文面");
    ok(await p.$eval("#diary-text", (n) => { const c = n.cloneNode(); c.value = n.placeholder; c.style.width = n.offsetWidth + "px"; n.after(c); const fits = c.scrollHeight <= c.clientHeight; c.remove(); return fits; }), "例の全文が欄に収まる");
    ok(!(await text(p)).includes("リンクで付ける"), "リンクの入力欄はない");
    await p.type("#diary-text", "ジョグ20分 https://youtu.be/abc");
    await clickText(p, "つっぱり感");
    await p.click('[data-testid="daily-submit"]'); await sleep(1200);
    const sent = st.posts.find((x) => x.p === "/rest/v1/reports")?.b;
    ok(sent && sent.honne === "ジョグ20分 https://youtu.be/abc" && !("video_url" in sent) && sent.pain_type === "tightness", "リンクは本文のまま、痛みの種類と一緒に入る " + JSON.stringify(sent));
    ok(!!(await p.$('a[href="https://youtu.be/abc"]')), "日誌の本文の URL が押せるリンクになる");
    await clickText(p, "連絡", '[data-testid="diary-switch"] button'); await sleep(500);
    let t = await text(p);
    ok(t.includes("指導者とのチャット") && !t.includes("痛みの種類・動画リンク") && (await p.$$('input[type="file"]')).length === 1 && !(await p.$('[data-testid="daily-record-form"]')), "連絡にも写真・動画を付ける所が1つある");
    await shot(p, "diary-talk0");
    const file = await p.$('input[type="file"]');
    await file.uploadFile(new URL("../../public/icon-192.png", import.meta.url).pathname); await sleep(1500);
    ok(!!(await p.$('button[aria-label="添付を取り消す"]')), "写真を選ぶと、送る前に確かめられる");
    await p.type('input[placeholder="メッセージを入力"]', "見てください https://youtu.be/xyz、javascript:alert(1)");
    await clickText(p, "送信"); await sleep(1000);
    const msg = st.posts.find((x) => x.p === "/rest/v1/messages")?.b;
    ok(msg && msg.sender === "player" && String(msg.video_url || "").includes("/attachments/p-1/message/"), "選手の連絡に写真が付いて送られる " + JSON.stringify(msg));
    ok(!!(await p.$('a[href="https://youtu.be/xyz"]')) && !(await p.$('a[href^="javascript"]')), "連絡の URL は押せる（http(s) だけ・後ろの「、」は含めない）");
    await shot(p, "diary-talk");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();

    const st2 = makeState({ injuryDaysAgo: 20, phase: 3 });
    st2.media = media;
    const row = { player_id: "p-1", vas: 2, mental: 4, fatigue: 5, sleep_quality: 8, honne: "" };
    const yest = new Date(Date.now() - 86400000);
    st2.reports = [
      { ...row, id: 31, date: ldt(new Date()), pain_type: "tightness", attachment_id: 77, created_at: iso(new Date()) },
      { ...row, id: 30, date: ldt(yest), video_url: "https://youtu.be/abc", created_at: iso(yest) },
    ];
    const c = await newPage(st2);
    await coachLogin(c); await sleep(500);
    await clickText(c, "山田 太郎"); await sleep(1200);
    t = await text(c);
    ok(t.includes("痛みの種類：") && t.includes("つっぱり感") && !!(await c.$("#report-31 video")) && !!(await c.$('#report-30 a[href="https://youtu.be/abc"]')), "指導者の練習日誌に、動画・リンク・痛みの種類が出る");
    await shot(c, "diary-coach", true);
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();
  });
  await step("怪我をしていない選手の毎日の記録（v15.40）", async () => {
    const ldt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const ld = (off) => ldt(new Date(Date.now() + off * 86400000));
    // 選手：プロトコルなし（怪我なし）
    const st = makeState({ injuryDaysAgo: 3 });
    st.protocolId = null;
    const p = await newPage(st);
    await playerLogin(p);
    const navs = await p.$$eval("nav button", (bs) => bs.map((b) => b.innerText.trim()));
    let t = await text(p);
    ok(!navs.some((x) => x.includes("補助トレ")) && !t.includes("PHASE") && !t.includes("復帰ロードマップ") && !t.includes("補助トレーニング"), "怪我なしの選手にはメニュー・PHASE・ロードマップを出さない " + navs.join(","));
    await clickText(p, "練習日誌", "nav button"); await sleep(500);
    ok(!!(await p.$('[data-testid="daily-record-form"]')) && !(await p.$('input[data-testid="vas"]')), "毎日の記録が1つのカードに出る（患部の痛みは出さない）");
    ok(!(await text(p)).includes("体調") && !(await p.$('[data-testid="stamps"]')) && !(await p.$('[data-testid="pain-type"]')), "体調のボタン・スタンプは出さない。痛みがなければ痛みの種類も出さない");
    await clickText(p, "あり"); await sleep(200);
    await p.click('[data-testid="body-map"] [data-site="thigh_front_r"]'); await sleep(200);
    await clickText(p, "鈍い痛み"); await sleep(100);
    await clickText(p, "記録する"); await sleep(1200);
    const sent = st.posts.find((x) => x.p === "/rest/v1/reports")?.b;
    ok(sent && !("condition" in sent) && sent.pain_type === "dull" && !("video_url" in sent) && sent.sleep_hours === 7 && sent.practice_minutes === 90 && sent.session_rpe === 5 && sent.entered_by === "self" && sent.stamp === null && sent.vas === 3 && sent.fear_level === null,
      "睡眠時間・練習時間・きつさ・痛みの種類を送り、痛みは部位の強さの最大 " + JSON.stringify(sent));
    ok((st.painSites || []).some((x) => x.site === "thigh_front_r" && x.intensity === 3 && x.report_id), "痛みの部位と強さを練習日誌に結びつけて保存する");
    ok((await text(p)).includes("記録しました"), "送ると「記録しました」と出る");
    await clickText(p, "SOS"); await sleep(300);
    await clickText(p, "送る", "div[role=dialog] button, .fixed button"); await sleep(800);
    ok(st.patches.some((x) => x.p === "/rest/v1/players" && x.b && x.b.sos === true), "SOS は押したときに知らせる（確認のあと）");
    if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/daily-record.png", fullPage: true });
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();

    // 指導者：怪我人と、怪我をしていない人（復帰者を含む）
    const st2 = makeState({ injuryDaysAgo: 20, phase: 3 });
    const base = st2.player();
    const healthy = (id, name, extra = {}) => ({ ...base, id, name, protocol_id: null, current_phase: 1, injury_date: null, booked_slot_id: null, messages: [], report_comments: [], reports: [], ...extra });
    st2.extraPlayers = [
      healthy("p-2", "佐藤 花子", { reports: [{ id: 21, player_id: "p-2", date: ld(0), vas: 6, mental: 3, fatigue: 3, sleep_quality: 7, sleep_hours: 5.5, practice_minutes: 120, session_rpe: 6, condition: "bad", created_at: iso(new Date()), report_pain_sites: [{ site: "knee_l", intensity: 6 }] }] }),
      healthy("p-3", "鈴木 一郎", { protocol_id: st2.protocolId, current_phase: 10, completed_at: iso(new Date(Date.now() - 5 * 86400000)) }),
      healthy("p-4", "高橋 次郎", { reports: [{ id: 41, player_id: "p-4", date: ld(0), vas: 0, mental: 4, fatigue: 2, sleep_quality: 8, sleep_hours: 8, practice_minutes: 60, session_rpe: 3, condition: "good", created_at: iso(new Date()) }] }),
    ];
    st2.alerts = [{ id: 1, report_id: 21, player_id: "p-2", rule: "pain_min", fact: "痛み 6", report_date: ld(0), created_at: iso(new Date()) }];
    const c = await newPage(st2);
    await coachLogin(c); await sleep(500);
    t = await text(c);
    ok(t.includes("怪我人 (1)") && t.includes("怪我をしていない人 (3)"), "一覧は「怪我人」と「怪我をしていない人」の2つ");
    await c.click('[data-testid="list-healthy"]'); await sleep(400);
    const rowNames = () => c.$$eval('[data-testid="healthy-row"] p.text-sm', (ns) => ns.map((n) => n.innerText));
    ok((await rowNames()).join() === "佐藤 花子,鈴木 一郎,高橋 次郎", "基準に当たった選手 → 見守り中 → 未入力 → それ以外の順 " + (await rowNames()).join());
    t = await text(c);
    ok(t.includes("痛み 6") && t.includes("復帰後5日") && t.includes("未入力") && t.includes("睡眠 5.5時間") && t.includes("練習 120分") && t.includes("負荷 720"), "該当した事実・復帰後の日数・未入力・今日の記録が一目で分かる");
    {
      const red = await c.$$eval('[data-testid="today-values"] span.text-red-700', (ns) => ns.map((n) => n.innerText));
      ok(red.includes("睡眠 5.5時間") && red.includes("体調 悪い") && red.includes("痛み 6") && !red.includes("練習 120分"), "基準の値に当たった項目だけ赤くする " + red.join(","));
    }
    {
      const d7 = await c.$$eval('[data-testid="days7"]', (ns) => ns.map((n) => n.innerText));
      ok(d7.length === (await c.$$('[data-testid="healthy-row"]')).length && d7.every((x) => /^7日中[0-7]日$/.test(x)), "一覧に直近7日の記録した日数を出す " + d7.join(","));
    }
    ok(!!(await c.$('[data-testid="team-week-summary"]')) && t.includes("今週のまとめ") && t.includes("このアプリは診断を行いません"), "週のまとめと免責文が出る");
    await clickText(c, "基準該当だけ"); await sleep(200);
    ok((await c.$$('[data-testid="healthy-row"]')).length === 1, "基準該当だけに絞れる");
    await clickText(c, "復帰者だけ"); await sleep(200);
    ok((await rowNames()).join() === "鈴木 一郎", "復帰者だけに絞れる");
    await clickText(c, "未入力だけ"); await sleep(200);
    ok((await rowNames()).join() === "鈴木 一郎", "未入力だけに絞れる");
    await clickText(c, "未入力の人に連絡"); await sleep(200);
    ok((await text(c)).includes("選手 1名のチャットに送ります") && (await c.$eval("textarea", (x) => x.value)).includes("コンディションの記録"), "未入力の人だけに、記録のお願いを送れる");
    await clickText(c, "送る", "div.bg-slate-50 button"); await sleep(300);
    await clickText(c, "送る", "div[role=dialog] button, .fixed button"); await sleep(800);
    ok(st2.posts.some((x) => x.p === "/rest/v1/messages" && Array.isArray(x.b) && x.b.length === 1 && x.b[0].player_id === "p-3"), "未入力の選手のチャットにだけ入る");
    await clickText(c, "すべて"); await sleep(200);
    await clickText(c, "佐藤 花子"); await sleep(500);
    const tabs = await c.$$eval("div.sticky button", (bs) => bs.map((b) => b.innerText.trim()));
    ok(!tabs.some((x) => x.startsWith("GATE") || x.startsWith("補助トレ")), "怪我なしの選手の詳細には GATE・メニューを出さない " + tabs.join(","));
    t = await text(c);
    ok(t.includes("毎日のコンディション") && t.includes("該当する基準") && !!(await c.$('[data-testid="pain-sites"]')), "詳細に今日の記録・該当する基準・痛みの部位が出る");
    ok(!!(await c.$('[data-testid="chart-load"]')) && !!(await c.$('[data-testid="chart-sleep"]')) && !!(await c.$('[data-testid="chart-condition"]')), "睡眠時間・負荷（きつさ×練習時間）・体調のグラフ");
    {
      const sleepChart = await c.$eval('[data-testid="chart-sleep"]', (n) => ({ ticks: [...n.querySelectorAll("[data-tick]")].map((x) => x.textContent).join(), values: [...n.querySelectorAll("[data-value]")].map((x) => x.textContent).join(), dates: n.querySelectorAll("[data-date]").length }));
      ok(sleepChart.ticks === "0,5,10" && sleepChart.values === "5.5" && sleepChart.dates === 7, "睡眠時間のグラフに目盛り・棒ごとの数字・日付が出る " + JSON.stringify(sleepChart));
    }
    ok((await c.$eval('[data-testid="load-weeks"]', (x) => x.innerText)).includes("直近7日の合計 720"), "負荷の直近7日の合計と、その前の週平均を数字で出す");
    await clickText(c, "痛み", '[data-testid="condition-trends"] button'); await sleep(200);
    ok(!!(await c.$('[data-testid="chart-pain"]')), "ボタンで痛みのグラフを足せる");
    await c.click('[data-testid="proxy-open"]'); await sleep(300);
    // 画面下のタブの下に隠れていると、タブを押してしまうため、画面の中央まで送ってから押す
    await c.$eval('[data-testid="daily-submit"]', (n) => n.scrollIntoView({ block: "center" })); await sleep(200);
    await c.click('[data-testid="daily-submit"]'); await sleep(1000);
    const proxy = st2.posts.filter((x) => x.p === "/rest/v1/reports").pop()?.b;
    ok(proxy && proxy.player_id === "p-2" && proxy.entered_by === "staff" && proxy.entered_by_role === "coach", "指導者が代わりに記録すると、入力した人が残る " + JSON.stringify(proxy && { by: proxy.entered_by, role: proxy.entered_by_role }));
    // 怪我の登録
    for (const e of await c.$$("div.sticky button")) if ((await e.evaluate((n) => n.innerText.trim())) === "記録") { await e.click(); break; }
    await sleep(400);
    await clickText(c, "怪我を登録する"); await sleep(200);
    await c.select('select[aria-label="プロトコル"]', st2.protocolId);
    await c.click('[data-testid="injury-start"] button.bg-blue-600'); await sleep(300);
    await clickText(c, "登録する", "div[role=dialog] button, .fixed button"); await sleep(1000);
    ok(st2.injuryStart && st2.injuryStart.p_player_id === "p-2" && st2.injuryStart.p_protocol_id === st2.protocolId && st2.injuryStart.p_injury_date === ld(0), "怪我を登録すると、プロトコルの PHASE 1 から始める " + JSON.stringify(st2.injuryStart));
    if (process.env.SHOT_DIR) await c.screenshot({ path: process.env.SHOT_DIR + "/coach-healthy.png", fullPage: true });
    ok(await noOverflow(c) && c.errs.length === 0, "横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();

    // 指導者：コンディションの設定
    const st3 = makeState({ injuryDaysAgo: 3 });
    st3.condSettings = { org_id: "default", monitoring_days: 28, reminder_hour: 20 };
    const s3 = await newPage(st3);
    await coachLogin(s3);
    await clickText(s3, "その他", "nav button"); await sleep(500);
    await clickText(s3, "コンディションの設定"); await sleep(300);
    await s3.click('input[aria-label="見守りの日数"]', { clickCount: 3 }); await s3.type('input[aria-label="見守りの日数"]', "14");
    ok((await s3.$eval('[data-testid="reminder-hour"]', (x) => x.value)) === "20", "記録のお知らせの時刻は、いまの設定（20時）から始まる");
    await s3.select('[data-testid="reminder-hour"]', "7");
    await clickText(s3, "保存する", '[data-testid="condition-settings"] button'); await sleep(800);
    ok(st3.condSettings && st3.condSettings.org_id === "default" && st3.condSettings.monitoring_days === 14 && st3.condSettings.criteria.pain_min.value === 5 && st3.condSettings.reminder_hour === 7, "項目・基準・見守りの日数・お知らせの時刻を組織ごとに保存する " + JSON.stringify(st3.condSettings?.reminder_hour));
    ok(s3.errs.length === 0, "例外なし " + s3.errs.join("|"));
    await s3.close();

    // 選手の登録：怪我なしでも登録できる
    const st4 = makeState();
    const r4 = await newPage(st4);
    await orgLogin(r4);
    await clickText(r4, "はじめて使う方はこちら"); await sleep(400);
    await r4.type('input[placeholder="例：鈴木 颯太"]', "新井 一");
    await r4.select("select", "none"); await sleep(200);
    ok(!(await text(r4)).includes("受傷日"), "怪我なしを選ぶと受傷日は出さない");
    const pins = await r4.$$('input[maxlength="4"]');
    await pins[0].type("2222"); await pins[1].type("2222");
    await clickText(r4, "登録する"); await sleep(1200);
    const reg = st4.posts.find((x) => x.p === "/rest/v1/players")?.b;
    ok(reg && reg.protocol_id === null && reg.injury_date === null && !st4.posts.some((x) => x.p === "/rest/v1/phase_history"), "怪我なしで登録すると、プロトコルなし・PHASE の履歴なし");
    ok(r4.errs.length === 0, "例外なし " + r4.errs.join("|"));
    await r4.close();

    // 選手の登録：短内転筋肉離れは JISS 分類（BAMIC は出さない）
    const st5 = makeState();
    const r5 = await newPage(st5);
    await orgLogin(r5);
    await clickText(r5, "はじめて使う方はこちら"); await sleep(400);
    await r5.type('input[placeholder="例：鈴木 颯太"]', "内田 二");
    ok((await text(r5)).includes("短内転筋肉離れ"), "いまの怪我に短内転筋肉離れがある");
    await r5.select("select", "ad"); await sleep(200);
    const t5 = await text(r5);
    ok(t5.includes("JISS分類") && t5.includes("II型 2度") && t5.includes("III型 3度") && !t5.includes("BAMIC") && !t5.includes("損傷筋"), "短内転筋肉離れでは JISS 分類（II型・III型は度つき）だけを出す");
    const sels5 = await r5.$$("select");
    await sels5[1].select("II-2");
    await r5.type('input[type="date"]', "2026-12-01").catch(() => {});
    const pins5 = await r5.$$('input[maxlength="4"]');
    await pins5[0].type("3333"); await pins5[1].type("3333");
    if (process.env.SHOT_DIR) await r5.screenshot({ path: process.env.SHOT_DIR + "/register-adductor.png", fullPage: true });
    await clickText(r5, "登録する"); await sleep(1200);
    const reg5 = st5.posts.find((x) => x.p === "/rest/v1/players")?.b;
    ok(reg5 && reg5.protocol_id === "ad" && reg5.jiss_grade === "II-2" && reg5.bamic_grade === null, "短内転筋肉離れで登録すると JISS 分類を保存し、BAMIC は空 " + JSON.stringify(reg5 && { p: reg5.protocol_id, j: reg5.jiss_grade }));
    ok(r5.errs.length === 0, "例外なし " + r5.errs.join("|"));
    await r5.close();
  });

  await step("パソコンの広い画面：横いっぱいに使う（v15.48）", async () => {
    const desk = async (st) => {
      const p = await newPage(st);
      await p.emulate({ viewport: { width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" });
      return p;
    };
    const navBox = (p, label) => p.evaluate((l) => { const n = document.querySelector(`nav[aria-label="${l}"]`); const r = n.getBoundingClientRect(); return { x: r.left, w: r.width, h: r.height }; }, label);
    const c = await desk(makeState({ injuryDaysAgo: 20 }));
    await coachLogin(c); await sleep(500);
    const cn = await navBox(c, "指導者メニュー");
    ok(cn.x === 0 && cn.w < 260 && cn.h > 600, "指導者：タブは画面の左に縦に並ぶ " + JSON.stringify(cn));
    const cw = await c.evaluate(() => document.querySelector('[class*="lg:grid-cols-[340px_1fr]"]')?.getBoundingClientRect().width ?? 0);
    ok(cw > 1000, "指導者：中身が横に広がる " + cw);
    if (process.env.SHOT_DIR) await c.screenshot({ path: process.env.SHOT_DIR + "/desktop-coach.png" });
    ok(await noOverflow(c) && c.errs.length === 0, "指導者：横にはみ出さない・例外なし " + c.errs.join("|"));
    await c.close();
    const p = await desk(makeState({ injuryDaysAgo: 20 }));
    await playerLogin(p); await sleep(500);
    const pn = await navBox(p, "選手メニュー");
    ok(pn.x === 0 && pn.w < 260 && pn.h > 600, "選手：タブは画面の左に縦に並ぶ " + JSON.stringify(pn));
    const pw = await p.evaluate(() => document.querySelector("h2")?.parentElement?.parentElement?.getBoundingClientRect().width ?? 0);
    ok(pw > 700, "選手：スマホ幅より広く表示する " + pw);
    if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + "/desktop-player.png" });
    ok(await noOverflow(p) && p.errs.length === 0, "選手：横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();
    // スマホ幅では今までどおり画面の下にタブ
    const m = await newPage(makeState({ injuryDaysAgo: 20 }));
    await playerLogin(m); await sleep(400);
    const mn = await m.evaluate(() => { const r = document.querySelector('nav[aria-label="選手メニュー"]').getBoundingClientRect(); return { top: r.top, w: r.width }; });
    ok(mn.w === 390 && mn.top > 700, "スマホ幅では今までどおり画面の下にタブ " + JSON.stringify(mn));
    await m.close();
  });

  // ===== v15.49・v54：育成年代（小・中学生）=====
  const youthState = (extra = {}) => {
    const st = makeState({ injuryDaysAgo: 20 });
    st.youth = true; st.protocolId = null; st.injury = null;
    const base = st.player;
    st.player = () => ({ ...base(), protocol_id: null, current_phase: null, injury_date: null, bamic_grade: null, hamstring_muscle: null, hamstring_location: null });
    Object.assign(st, extra);
    return st;
  };
  const SHOTS = process.env.SHOT_DIR;
  const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };
  const BANNED_CHILD = ["VAS", "PHASE", "GATE", "プロトコル", "判定", "トリアージ", "診断します", "診断結果", "問題ありません", "練習してOK", "練習可"];

  await step("育成：同意がなくても練習ノートを送れる（v15.51）", async () => {
    const st = youthState();
    const p = await newPage(st);
    await playerLogin(p); await sleep(600);
    const t = await text(p);
    ok(!!(await p.$('[data-testid="youth-note-form"]')), "育成チームの子には練習ノートが出る");
    ok(!t.includes("おうちの人の同意がまだです") && !(await p.$eval('[data-testid="youth-submit"]', (b) => b.disabled)), "同意がなくても送れる（v15.51）");
    ok(t.includes("痛みが強いときや続くときは、練習を休んで、おうちの人や指導者に伝えよう。"), "注記が入力に関係なく出ている");
    ok(BANNED_CHILD.every((w) => !t.includes(w)), "子どもの画面に VAS・PHASE・判定 などが出ない " + BANNED_CHILD.filter((w) => t.includes(w)).join(","));
    await shot(p, "youth-child-no-consent");
    await p.close();
  });

  await step("育成：A が練習ノートを送る（v54）", async () => {
    const st = youthState({ consents: [{ id: 1, method: "app", version: 1, guardian_name: "母", created_at: iso(now) }], glinks: [{ id: 1, player_id: "p-1", display_name: "母" }] });
    const p = await newPage(st);
    await playerLogin(p); await sleep(600);
    const t0 = Date.now();
    await p.click('[data-testid="youth-place-school"]'); await p.click('[data-testid="youth-place-club"]');
    await p.type('[data-testid="youth-content"]', "ダッシュ 30m×5");
    ok(!(await p.$('[data-testid="youth-site-y_thigh_back_r"]')) && !(await p.$('[data-testid="youth-video"]')), "はじめは 痛いところ・動画 の欄は畳んである");
    await p.click('[data-testid="youth-pain-yes"]'); await sleep(150);
    ok(!!(await p.$('[data-testid="youth-site-y_thigh_back_r"]')), "「ある」を押したときだけ「痛いところ」が出る");
    const siteText = await p.$eval('[data-testid="youth-sites"]', (e) => e.innerText);
    ok(["足の裏", "かかと", "肩・ひじ"].every((w) => siteText.includes(w)) && !!(await p.$('[data-testid="youth-site-y_knee_l"]')), "かかと・足の裏・肩・ひじ があり、左右を選べる");
    await p.click('[data-testid="youth-site-y_thigh_back_r"]');
    await p.click('[data-testid="youth-pain-5"]');
    await p.click('[data-testid="youth-fatigue-8"]');
    await p.evaluate(() => document.querySelector('[data-testid="youth-mood"]').children[4].click());
    await p.click('[data-testid="youth-video-open"]'); await sleep(150);
    ok((await text(p)).includes("自分だけが映るように撮ろう。学校で撮るときは、学校の決まりを守ろう。"), "動画を付ける所に注記が出ている");
    const input = await p.$('[data-testid="youth-video"] input[type="file"]');
    await input.uploadFile(new URL("../../public/icon-192.png", import.meta.url).pathname).catch(() => {});
    await sleep(300);
    // 画像は受け付けない（動画だけ）
    ok((await text(p)).includes("動画を選んでください"), "動画以外のファイルは付けられない");
    await shot(p, "youth-child-form");
    await p.click('[data-testid="youth-submit"]'); await sleep(800);
    const secs = (Date.now() - t0) / 1000;
    const t = await text(p);
    ok(t.includes("指導者に届きました") && t.includes("おうちの人も見られます"), "送ると「指導者に届きました」「おうちの人も見られます」");
    ok(BANNED_CHILD.every((w) => !t.includes(w)), "送ったあとも判定の言葉は出ない");
    const post = st.posts.find((x) => x.p === "/rest/v1/reports");
    ok(post && JSON.stringify(post.b.practice_places) === '["school","club"]' && post.b.vas === 5 && post.b.fatigue === 8 && post.b.mental === 5 && post.b.practice_content === "ダッシュ 30m×5",
      "練習日誌に 場所・内容・痛み・疲れ・気分 が入る " + JSON.stringify(post?.b));
    ok(st.painSites?.[0]?.site === "y_thigh_back_r" && st.painSites[0].intensity === 5, "痛いところ（もも（裏）・右）が記録される");
    ok(secs < 60, `操作は1分以内に終わる（${secs.toFixed(1)} 秒）`);
    await shot(p, "youth-child-sent");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();
  });

  await step("育成：休みの日・痛みなしは4タップで送れる（v15.50）", async () => {
    const st = youthState({ consents: [{ id: 1, method: "app", version: 1, guardian_name: "母", created_at: iso(now) }] });
    const p = await newPage(st);
    await playerLogin(p); await sleep(600);
    await sleep(400);
    await p.click('[data-testid="youth-place-rest"]');
    await p.click('[data-testid="youth-pain-no"]');
    await p.click('[data-testid="youth-fatigue-2"]');
    await p.evaluate(() => document.querySelector('[data-testid="youth-mood"]').children[3].click());
    await shot(p, "youth-child-simple");
    await p.$eval('[data-testid="youth-submit"]', (b) => b.scrollIntoView({ block: "center" }));
    await p.click('[data-testid="youth-submit"]'); await sleep(800);
    const post = st.posts.find((x) => x.p === "/rest/v1/reports");
    ok(post && JSON.stringify(post.b.practice_places) === "[]" && post.b.vas === 0 && post.b.fatigue === 2 && post.b.mental === 4 && post.b.practice_content === null,
      "休み・痛みなし・元気・気分 だけで送れる " + JSON.stringify(post?.b) + p.errs.join("|"));
    ok(!(st.painSites || []).length, "痛いところは記録しない");
    const t = await text(p);
    ok(t.includes("指導者に届きました"), "送れた");
    await p.close();
  });

  await step("育成：指導者の一覧・記録・保護者（v54）", async () => {
    const today = dayStr(0);
    const st = youthState({
      consents: [],
      glinks: [{ id: 1, player_id: "p-1", display_name: "Aの母" }],
      gmsgs: [{ id: 650, player_id: "p-1", sender: "guardian", guardian_name: "Aの母", content: "よろしくお願いします", created_at: iso(now) }],
      media: [{ id: 55, public_url: `${API}/storage/v1/object/public/attachments/p-1/report/1.mp4`, kind: "video" }],
      reports: [{ id: 901, player_id: "p-1", date: today, created_at: iso(now), vas: 6, fatigue: 4, mental: 5, practice_places: ["school", "club"], practice_content: "ダッシュ 30m×5", attachment_id: 55, report_pain_sites: [{ site: "y_thigh_back", intensity: 6 }] }],
    });
    st.extraPlayers = [
      { id: "p-2", org_id: "default", name: "B", reports: [{ id: 902, player_id: "p-2", date: today, created_at: iso(now), vas: 0, fatigue: 2, mental: 4, practice_places: ["club"], practice_content: "スタート練習" }], messages: [], treatments: [], phase_history: [], player_exercise_progress: [], report_comments: [], consultation_requests: [] },
      { id: "p-3", org_id: "default", name: "C", reports: [], messages: [], treatments: [], phase_history: [], player_exercise_progress: [], report_comments: [], consultation_requests: [] },
    ];
    const p = await newPage(st);
    await coachLogin(p); await sleep(600);
    ok(!!(await p.$('[data-testid="youth-team-list"]')) && (await p.$eval('[data-testid="youth-list-healthy"]', (e) => e.innerText)).includes("(3)"), "育成チームも 怪我人／怪我をしていない人 のタブ（怪我人がいなければ 怪我をしていない人 を開く）");
    await p.click('[data-testid="youth-list-injured"]'); await sleep(200);
    ok((await p.$eval('[data-testid="youth-team-list"]', (e) => e.innerText)).includes("怪我人はいません"), "怪我人タブに切り替えられる");
    await p.click('[data-testid="youth-list-healthy"]'); await sleep(200);
    const order = await p.$$eval('[data-testid^="youth-row-"]', (els) => els.map((e) => [e.dataset.testid.replace("youth-row-", ""), e.dataset.flag]));
    ok(order[0]?.[0] === "p-1" && order[0][1] === "1" && order[1]?.[0] === "p-2" && order[2]?.[0] === "p-3", "目立つ子（A）が上、ほかは名前の順（記録のない子を上に寄せない） " + JSON.stringify(order));
    const rowC = await p.$eval('[data-testid="youth-row-p-3"]', (e) => e.innerText);
    ok(!rowC.includes("記録なし"), "休みの日は書かなくてよいので、C に「記録なし」を出さない");
    const rowA = await p.$eval('[data-testid="youth-row-p-1"]', (e) => e.innerText);
    ok(rowA.includes("学校・クラブ") && rowA.includes("痛み けっこう"), "A の行に 場所・内容・痛み が出る " + rowA.replace(/\n/g, " "));
    ok(!(await text(p)).includes("判定"), "一覧に判定の言葉は出ない");
    await shot(p, "youth-coach-list");
    await p.click('[data-testid="youth-row-p-1"]'); await sleep(800);
    ok(!!(await p.$('[data-testid="youth-notes-panel"] video')), "A の行から練習ノートと動画を開ける");
    await clickText(p, "いいね", '[data-testid="youth-notes-panel"] button'); await sleep(400);
    ok((st.reactions || []).some((x) => x.report_id === 901 && x.kind === "good"), "練習ノートにスタンプ（いいね）を押せる");
    const clickExact = async (label) => { for (const e of await p.$$("button")) { if ((await e.evaluate((n) => n.innerText.trim())) === label) { await e.evaluate((n) => n.scrollIntoView({ block: "center" })); await e.click(); return; } } throw new Error("ボタンが見つからない: " + label); };
    await clickExact("保護者"); await sleep(600);
    ok(!(await text(p)).includes("同意"), "保護者タブに同意の項目は出ない");
    await p.click('[data-testid="guardian-invite-create"]'); await sleep(500);
    ok((await p.$eval('[data-testid="guardian-invite"]', (e) => e.innerText)).includes("abcd2345ef"), "保護者の招待コードを出せる");
    await p.type('textarea[aria-label="保護者へのメッセージ"]', "最近どうですか");
    await clickText(p, "送る", '[data-testid="youth-family-panel"] button'); await sleep(600);
    ok((st.gmsgs || []).some((m) => m.player_id === "p-1" && m.sender === "staff" && m.content === "最近どうですか"), "指導者から保護者へ送れる");
    await clickText(p, "確認しました", '[data-testid="guardian-message-stamp-buttons"] button'); await sleep(400);
    ok((st.gstamps || []).some((x) => x.message_id === 650 && x.kind === "seen"), "保護者のメッセージにスタンプ（確認しました）を押せる");
    await shot(p, "youth-coach-family");
    // 怪我として登録：主治医の診断と許可を確かめるまで登録できない
    await clickExact("記録"); await sleep(500);
    await clickText(p, "怪我として登録する"); await sleep(300);
    ok(await p.$eval('[data-testid="injury-start"] button.btn-main', (b) => b.disabled).catch(() => null) === true, "主治医の診断と許可を確かめるまで「登録する」は押せない");
    ok(!!(await p.$('[data-testid="injury-doctor-checks"]')), "主治医の診断・運動療法の許可の確認が出る");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();
  });

  await step("育成：保護者の登録と画面（v54）", async () => {
    const st = youthState({ greports: [{ id: 901, date: dayStr(0), practice_places: ["school"], practice_content: "ダッシュ", vas: 6, fatigue: 4, mental: 5, pain_sites: ["y_thigh_back_l"], attachment: { id: 55, kind: "video", public_url: `${API}/storage/v1/object/public/attachments/p-1/report/1.mp4` } }] });
    const p = await newPage(st);
    await p.goto(BASE + "#family=abcd2345ef", { waitUntil: "networkidle0" }); await sleep(800);
    let t = await text(p);
    ok(t.includes("山田 太郎") && !t.includes("同意"), "招待リンクを開くと、だれの保護者かが出る・同意の項目はない");
    ok(t.includes("アプリは診断をしません。医師への相談でも、診断や薬の処方は行いません。"), "保護者の注記が出ている");
    await p.type('[data-testid="guardian-name"]', "母");
    await p.click('[data-testid="guardian-join-submit"]'); await sleep(1000);
    ok(st.redeem?.p_name === "母", "名前を付けて登録する");
    t = await text(p);
    ok(!!(await p.$('[data-testid="guardian-home"]')) && t.includes("ダッシュ") && t.includes("もも（裏）（左）") && !!(await p.$('[data-testid="guardian-notes"] video')), "保護者は子どもの練習ノートと動画を見られる");
    ok(st.grArgs?.p_player_id === "p-1", "保護者が読むのは自分の子の記録だけ（関数に子どものIDを渡す）");
    ok(!t.includes("チームの子ども") && !t.includes("選手一覧"), "保護者にチームの一覧は出ない");
    await shot(p, "youth-guardian-notes");
    await clickText(p, "やり取り"); await sleep(400);
    await p.type('textarea[aria-label="指導者へのメッセージ"]', "相談したいことがあります");
    await clickText(p, "送信"); await sleep(600);
    ok((await text(p)).includes("相談したいことがあります"), "保護者から指導者に送れる");
    await clickText(p, "相談"); await sleep(300);
    await clickText(p, "個別相談を申し込む"); await sleep(300);
    t = await text(p);
    ok(t.includes("医師") && t.includes("フィジカルトレーナー") && !t.includes("栄養士") && !!(await p.$('[data-testid="consult-doctor-notice"]')), "相談先は医師・フィジカルトレーナー（栄養士は出さない）。医師への相談の注記が出る");
    await p.type('[data-testid="consult-request"] textarea', "ひざが痛い");
    await p.evaluate(() => [...document.querySelectorAll('[data-testid="consult-request"] button')].find((b) => b.textContent.trim() === "申し込む")?.click()); await sleep(500);
    ok(st.gconsult?.p_kind === "doctor", "初めは医師が選ばれていて、医師への相談として申し込める");
    await clickText(p, "栄養"); await sleep(300);
    ok((await text(p)).includes("朝ごはん"), "栄養の動画の一覧が見られる");
    ok((await text(p)).includes("アプリは診断をしません"), "どのタブでも保護者の注記が出ている");
    await shot(p, "youth-guardian-food");
    ok(await noOverflow(p) && p.errs.length === 0, "横にはみ出さない・例外なし " + p.errs.join("|"));
    await p.close();
  });

  await step("育成：使い方を最初に見せる・スタンプが子どもと保護者に見える（v15.55）", async () => {
    // 子ども
    let st = youthState({ reports: [{ id: 901, player_id: "p-1", date: dayStr(-1), created_at: iso(now), vas: 0, fatigue: 2, mental: 4, practice_places: ["club"], practice_content: "スタート練習" }],
                          reactions: [{ id: 61, report_id: 901, player_id: "p-1", author_role: "coach", kind: "good" }] });
    let p = await newPage(st, { seenGuide: false });
    await playerLogin(p); await sleep(600);
    ok(!!(await p.$('[data-testid="youth-guide-child"]')), "子どもは最初に使い方を見る");
    { const g = await p.$eval('[data-testid="youth-guide-child"]', (e) => e.innerText); ok(g.includes("休みの日は書かなくていい") && g.includes("栄養の動画は準備中です"), "使い方：休みの日は書かなくていい・栄養の動画は準備中"); }
    await shot(p, "youth-guide-child");
    await p.click('[data-testid="youth-guide-close"]'); await sleep(300);
    ok(!(await p.$('[data-testid="youth-guide-child"]')) && (await p.evaluate(() => localStorage.getItem("resprint.youthGuideSeen.child"))) === "1", "「はじめる」で閉じて、次からは出ない");
    await clickText(p, "きろく"); await sleep(400);
    ok((await text(p)).includes("いいね") && !(await p.$('[data-testid="youth-notes"] button[aria-pressed]')), "子どもは指導者のスタンプを見られる（押せない）");
    await clickText(p, "その他"); await sleep(300);
    await p.click('[data-testid="youth-guide-open"]'); await sleep(300);
    ok(!!(await p.$('[data-testid="youth-guide-child"]')), "その他からいつでも使い方を開ける");
    ok(p.errs.length === 0, "例外なし " + p.errs.join("|"));
    await p.close();
    // 保護者
    st = youthState({ greports: [{ id: 901, date: dayStr(0), practice_places: ["school"], practice_content: "ダッシュ", vas: 0, fatigue: 2, mental: 4, pain_sites: [], reactions: [{ kind: "cheer", author_role: "coach" }] }],
                      gmsgs: [{ id: 650, sender: "guardian", guardian_name: "母", content: "よろしくお願いします", created_at: iso(now), reactions: [{ kind: "seen", author_role: "coach" }] }] });
    p = await newPage(st, { seenGuide: false });
    await p.goto(BASE + "#family=abcd2345ef", { waitUntil: "networkidle0" }); await sleep(800);
    await p.type('[data-testid="guardian-name"]', "母");
    await p.click('[data-testid="guardian-join-submit"]'); await sleep(1000);
    if (await p.$('[data-testid="guardian-home"]')) {
      ok(!!(await p.$('[data-testid="youth-guide-guardian"]')), "保護者は最初に使い方を見る");
      await shot(p, "youth-guide-guardian");
      await p.click('[data-testid="youth-guide-close"]'); await sleep(300);
      ok((await p.$eval('[data-testid="guardian-notes"]', (e) => e.innerText)).includes("がんばろう"), "保護者は練習ノートのスタンプを見られる");
      await clickText(p, "やり取り"); await sleep(300);
      ok(!!(await p.$('[data-testid="guardian-message-stamps"]')) && (await text(p)).includes("確認しました"), "保護者は自分のメッセージに付いたスタンプを見られる");
      await shot(p, "youth-guardian-stamps");
    } else {
      ok(false, "保護者の画面を開けなかった");
    }
    await p.close();
    // 指導者
    st = youthState();
    p = await newPage(st, { seenGuide: false });
    await coachLogin(p); await sleep(600);
    ok(!!(await p.$('[data-testid="youth-guide-staff"]')), "育成チームの指導者は最初に使い方を見る");
    await shot(p, "youth-guide-staff");
    await p.close();
  });

  await step("一般チームの練習日誌・一覧は変わらない（v54）", async () => {
    const st = makeState({ injuryDaysAgo: 20 });
    const p = await newPage(st);
    await playerLogin(p); await sleep(400);
    ok(!(await p.$('[data-testid="youth-note-form"]')) && !(await p.$('[data-testid="youth-player-home"]')), "一般チームの選手には練習ノートを出さない");
    await p.close();
    const c = await newPage(makeState({ injuryDaysAgo: 20 }));
    await coachLogin(c); await sleep(400);
    ok(!(await c.$('[data-testid="youth-team-list"]')) && !!(await c.$('[data-testid="list-injured"]')), "一般チームの指導者の一覧は今まで（怪我人／怪我をしていない人）のまま");
    await c.close();
  });

  // 使い方タブの写真を撮り直す（npm run guide:shots。ふだんのテストでは動かさない）
  if (process.env.GUIDE_DIR) await step("使い方の写真", async () => {
    const conditions = ["Double-leg Roman Chair Full ROM・+10%BW 8〜10回×3set", "Bilateral RDL 6〜10回×3setを高い努力度で実施可能（できたらウエイト解禁）"];
    const rows = [{ ...protocol, phases: phases.map((x, i) => (i === 2 ? { title: "両脚Strength", conditions } : { ...x, title: "" })) }];
    const extra = [{ id: 2, protocol_id: "hs", name: "Double-leg Hip Lift", intro_phase: 1, category: "strength", continues: true, sort_order: 20, prescription: "10回×2→3set" }];
    const open = async (phase, opt, prepare) => {
      const st = makeState({ phase, injuryDaysAgo: 20 });
      st.protocolRows = rows; st.exerciseRows = [...exercises, ...extra].sort((a, b) => a.sort_order - b.sort_order);
      st.checks = conditions.map((_, i) => ({ id: i + 1, player_id: "p-1", phase_number: phase, item_index: i, checker_role: "self", result: true, created_at: iso(now) }));
      st.messages = [
        { id: 5, player_id: "p-1", sender: "player", content: "フォームを見てください", is_read: true, created_at: iso(now) },
        { id: 6, player_id: "p-1", sender: "staff", staff_role: "trainer", content: "確認しました！", is_read: true, created_at: iso(now) },
      ];
      prepare?.(st);
      const p = await newPage(st, opt);
      await p.setViewport({ width: 390, height: 720, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
      await playerLogin(p);
      return p;
    };
    const tab = async (p, label) => { await clickText(p, label, "nav button"); await sleep(900); };
    // スマホの画面をそのまま撮る（縦長。使い方では、どの写真も同じ形で並べる）。from が画面の上から top の所に来るように送ってから撮る
    const take = async (p, name, from, top) => {
      const at = await p.evaluate((q, top) => {
        const all = q.startsWith("text:")
          ? [...document.querySelectorAll("body *")].filter((n) => n.innerText?.includes(q.slice(5)) && ![...n.children].some((c) => c.innerText?.includes(q.slice(5))))
          : [...document.querySelectorAll(q)];
        if (!all[0]) throw new Error("写真に写すものが見つからない: " + q);
        window.scrollTo(0, all[0].getBoundingClientRect().top + window.scrollY - top);
        return all[0].getBoundingClientRect().top;
      }, from, top);
      await sleep(400);
      await p.screenshot({ path: `${process.env.GUIDE_DIR}/${name}.webp`, type: "webp", quality: 82 });
      ok(at >= 0 && at < 720, `写真 ${name}（画面の上から ${Math.round(at)}）`);
    };
    // PHASE の写真：復帰までの目安が出ている画面。名前と「続ける種目」の行は写さない（作者の指示 2026-12-27）
    const h = await open(3, undefined, (st) => {
      st.protocolRows = rows.map((x) => ({ ...x, continue_rule: null }));
      st.remaining = [{ phase_number: 3, sample_size: 5, avg_days: "48.0", min_days: 41, max_days: 56 }];
      st.phaseHistory = [{ id: 1, player_id: "p-1", phase_number: 3, entered_at: iso(new Date(now.getTime() - 6 * 86400000)), left_at: null }];
      st.reports = [4, 4, 3, 3, 2, 2].map((vas, i) => ({ id: i + 1, player_id: "p-1", date: dayStr(i - 6), vas, fatigue: 3, sleep: 7, mental: 3, created_at: iso(new Date(now.getTime() - (6 - i) * 86400000)) }));
    });
    await tab(h, "ホーム");
    await h.evaluate(() => { const n = [...document.querySelectorAll("h2")].find((x) => x.innerText.includes("山田")); n.parentElement.style.cssText = "visibility:hidden;height:4px;padding:0;overflow:hidden"; });
    await take(h, "phase", "body", 0);
    const p = await open(3);
    await tab(p, "ホーム");
    await p.evaluate(() => document.querySelector("#gate-panel label input[type=checkbox]")?.click());
    await sleep(300);
    await take(p, "gate", "#gate-panel h4", 80);
    await tab(p, "練習日誌");
    await p.evaluate(() => {
      const el = document.querySelector("#diary-text");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, el.placeholder.replace(/^例）\s*/, ""));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      document.activeElement?.blur();
    });
    await sleep(300);
    await take(p, "sos", "body", 0);
    await take(p, "diary", "text:今日のメニューと気づき", 70);
    await clickText(p, "連絡", '[data-testid="diary-switch"] button'); await sleep(600);
    await take(p, "chat", "body", 0);
    const q = await open(4);
    await tab(q, "補助トレ");
    await take(q, "support", "text:Bilateral RDL", 84);
  });
} finally {
  try { await browser?.close(); } catch {}
  cleanup();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
