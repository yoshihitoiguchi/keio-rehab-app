// ============================================================
// 毎日のコンディション記録（v15.40〜。2026-12-05 作者の依頼）
//   ・怪我をしていない選手も毎日記録する。怪我をしている選手には、これまでの怪我用の項目も出す。
//   ・記録する項目・基準の値・復帰後の見守りの日数は、組織ごとの設定（DB の org_condition_settings）に持つ。
//     ここにある DEFAULT_* は、設定がまだ読めないとき（DB の更新前など）の控え。DB の初期値と同じにしておく。
//   ・基準に当たったかどうかは DB（resprint_private.evaluate_condition）が日報ごとに記録する（condition_alerts）。
//     画面はそれを指導者に並べて見せるだけ。選手の画面には出さない（作者の指示 2026-12-05）。
// ============================================================

// 記録する項目（組織ごとにオン・オフ）。順番は入力画面の順。
export const CONDITION_ITEMS = [
  { key: "condition", label: "体調（良い／悪い）" },
  { key: "fatigue", label: "疲労" },
  { key: "sleep_quality", label: "睡眠の質" },
  { key: "sleep_hours", label: "睡眠時間" },
  { key: "mental", label: "気分" },
  { key: "practice_minutes", label: "練習時間" },
  { key: "rpe", label: "練習のきつさ（RPE）" },
  { key: "pain", label: "痛み（部位と強さ）" },
  { key: "honne", label: "本音・スタンプ" },
];

export const DEFAULT_CONDITION_ITEMS = {
  condition: true,
  fatigue: true,
  sleep_quality: true,
  sleep_hours: true,
  mental: true,
  rpe: true,
  practice_minutes: true,
  pain: true,
  honne: true,
};

// 基準（仮の値。作者が決めるまでの置き値。指導者の「その他」→「コンディションの設定」で組織ごとに変える）
export const DEFAULT_CONDITION_CRITERIA = {
  pain_min: { on: true, value: 5 },
  pain_days: { on: true, days: 3, min: 1 },
  sleep_short: { on: true, hours: 6, days: 3 },
  condition_bad: { on: true },
  sos: { on: true },
};
export const DEFAULT_MONITORING_DAYS = 28;

// 基準の文面（指導者の画面に「基準」として出す。行動は指示しない）
export function criteriaTexts(c) {
  const v = { ...DEFAULT_CONDITION_CRITERIA, ...(c || {}) };
  const out = [];
  if (v.pain_min?.on) out.push({ key: "pain_min", text: `痛みが ${v.pain_min.value} 以上` });
  if (v.pain_days?.on) out.push({ key: "pain_days", text: `痛み（${v.pain_days.min} 以上）が ${v.pain_days.days} 日続く` });
  if (v.sleep_short?.on) out.push({ key: "sleep_short", text: `睡眠 ${v.sleep_short.hours} 時間未満が ${v.sleep_short.days} 日続く` });
  if (v.condition_bad?.on) out.push({ key: "condition_bad", text: "体調「悪い」" });
  if (v.sos?.on) out.push({ key: "sos", text: "SOS" });
  return out;
}

// DB の行 → 画面で使う形（列がない・行がないときは控えの値）
export function normalizeConditionSettings(row) {
  const items = { ...DEFAULT_CONDITION_ITEMS, ...((row && typeof row.items === "object" && row.items) || {}) };
  const criteria = { ...DEFAULT_CONDITION_CRITERIA };
  const rc = (row && typeof row.criteria === "object" && row.criteria) || null;
  if (rc) {
    for (const k of Object.keys(DEFAULT_CONDITION_CRITERIA)) {
      criteria[k] = rc[k] && typeof rc[k] === "object" ? { ...DEFAULT_CONDITION_CRITERIA[k], ...rc[k] } : { ...DEFAULT_CONDITION_CRITERIA[k], on: false };
    }
  }
  const md = Number(row?.monitoring_days);
  return {
    loaded: Boolean(row),
    items,
    criteria,
    monitoringDays: Number.isFinite(md) && md >= 1 ? md : DEFAULT_MONITORING_DAYS,
    // v48：記録がまだの選手へのお知らせの時刻（日本時間の「時」）。列がない DB では設定を出さない
    hasReminderHour: Boolean(row) && Object.prototype.hasOwnProperty.call(row, "reminder_hour"),
    reminderHour: Number.isInteger(Number(row?.reminder_hour)) && row?.reminder_hour !== null ? Number(row.reminder_hour) : 20,
  };
}

// ---------- 選手の状態：怪我（プロトコル進行中）／復帰後の見守り中／通常 ----------
function daysFrom(dateLike, now = Date.now()) {
  if (!dateLike) return null;
  const t = new Date(dateLike).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / 86400000));
}
export function isInjured(player) {
  return Boolean(player?.protocolId) && !player?.completedAt && !player?.movedToReturnedAt;
}
export function returnedAtOf(player) {
  return player?.completedAt || player?.movedToReturnedAt || null;
}
// { kind: 'injured' | 'monitoring' | 'normal', days?: 復帰後の日数 }
export function conditionStatusOf(player, monitoringDays = DEFAULT_MONITORING_DAYS, now = Date.now()) {
  if (isInjured(player)) return { kind: "injured" };
  const ret = returnedAtOf(player);
  if (ret) {
    const d = daysFrom(ret, now);
    if (d !== null && d < monitoringDays) return { kind: "monitoring", days: d };
  }
  return { kind: "normal" };
}

// ---------- 痛みの部位（仮の一覧。作者が決めるまでの置き値） ----------
//   体の図：正面と背面。座標は viewBox 0 0 200 380。正面は向かって左が右半身、背面は向かって左が左半身。
//   同じ id は同じ部位（首・肩は両方の図に出す）。
export const BODY_SITES = [
  // 正面
  { id: "head", label: "頭", view: "front", x: 82, y: 6, w: 36, h: 38 },
  { id: "neck", label: "首", view: "front", x: 90, y: 46, w: 20, h: 14 },
  { id: "shoulder_r", label: "右肩", view: "front", x: 54, y: 62, w: 26, h: 22 },
  { id: "shoulder_l", label: "左肩", view: "front", x: 120, y: 62, w: 26, h: 22 },
  { id: "chest", label: "胸", view: "front", x: 82, y: 62, w: 36, h: 40 },
  { id: "abdomen", label: "おなか", view: "front", x: 82, y: 104, w: 36, h: 36 },
  { id: "arm_r", label: "右腕・肘", view: "front", x: 44, y: 86, w: 22, h: 56 },
  { id: "arm_l", label: "左腕・肘", view: "front", x: 134, y: 86, w: 22, h: 56 },
  { id: "hand_r", label: "右手首・手", view: "front", x: 38, y: 144, w: 24, h: 28 },
  { id: "hand_l", label: "左手首・手", view: "front", x: 138, y: 144, w: 24, h: 28 },
  { id: "groin_r", label: "右股関節", view: "front", x: 76, y: 142, w: 24, h: 22 },
  { id: "groin_l", label: "左股関節", view: "front", x: 100, y: 142, w: 24, h: 22 },
  { id: "thigh_front_r", label: "右太もも前", view: "front", x: 74, y: 166, w: 26, h: 60 },
  { id: "thigh_front_l", label: "左太もも前", view: "front", x: 100, y: 166, w: 26, h: 60 },
  { id: "knee_r", label: "右膝", view: "front", x: 76, y: 228, w: 23, h: 24 },
  { id: "knee_l", label: "左膝", view: "front", x: 101, y: 228, w: 23, h: 24 },
  { id: "shin_r", label: "右すね", view: "front", x: 76, y: 254, w: 23, h: 60 },
  { id: "shin_l", label: "左すね", view: "front", x: 101, y: 254, w: 23, h: 60 },
  { id: "ankle_r", label: "右足首", view: "front", x: 76, y: 316, w: 23, h: 20 },
  { id: "ankle_l", label: "左足首", view: "front", x: 101, y: 316, w: 23, h: 20 },
  { id: "foot_r", label: "右足", view: "front", x: 68, y: 338, w: 31, h: 22 },
  { id: "foot_l", label: "左足", view: "front", x: 101, y: 338, w: 31, h: 22 },
  // 背面
  { id: "neck", label: "首", view: "back", x: 90, y: 46, w: 20, h: 14 },
  { id: "shoulder_l", label: "左肩", view: "back", x: 54, y: 62, w: 26, h: 22 },
  { id: "shoulder_r", label: "右肩", view: "back", x: 120, y: 62, w: 26, h: 22 },
  { id: "upper_back", label: "背中", view: "back", x: 82, y: 62, w: 36, h: 40 },
  { id: "lower_back", label: "腰", view: "back", x: 82, y: 104, w: 36, h: 36 },
  { id: "buttock_l", label: "左お尻", view: "back", x: 76, y: 142, w: 24, h: 24 },
  { id: "buttock_r", label: "右お尻", view: "back", x: 100, y: 142, w: 24, h: 24 },
  { id: "hamstring_l", label: "左太もも裏", view: "back", x: 74, y: 168, w: 26, h: 58 },
  { id: "hamstring_r", label: "右太もも裏", view: "back", x: 100, y: 168, w: 26, h: 58 },
  { id: "calf_l", label: "左ふくらはぎ", view: "back", x: 76, y: 254, w: 23, h: 60 },
  { id: "calf_r", label: "右ふくらはぎ", view: "back", x: 101, y: 254, w: 23, h: 60 },
  { id: "achilles_l", label: "左アキレス腱", view: "back", x: 76, y: 316, w: 23, h: 20 },
  { id: "achilles_r", label: "右アキレス腱", view: "back", x: 101, y: 316, w: 23, h: 20 },
];
const SITE_LABELS = Object.fromEntries(BODY_SITES.map((s) => [s.id, s.label]));
// 育成チームの練習ノートの「痛いところ」（v54。仮の選択肢。App.jsx の YOUTH_PAIN_SITES と同じ）
const YOUTH_SITE_LABELS = {
  y_sole: "足の裏",
  y_heel: "かかと",
  y_shoulder_elbow: "肩・ひじ",
  y_ankle: "足首",
  y_shin: "すね",
  y_knee: "ひざ",
  y_thigh_front: "もも（前）",
  y_thigh_back: "もも（裏）",
  y_hip_back: "腰・おしり",
  y_other: "そのほか",
};
export function siteLabel(id) {
  if (SITE_LABELS[id] || YOUTH_SITE_LABELS[id]) return SITE_LABELS[id] || YOUTH_SITE_LABELS[id];
  const m = /^(y_.*)_(l|r)$/.exec(String(id || ""));
  if (m && YOUTH_SITE_LABELS[m[1]]) return `${YOUTH_SITE_LABELS[m[1]]}（${m[2] === "l" ? "左" : "右"}）`;
  return id;
}

// 痛みの部位 { 部位: 強さ } → 日報の「痛み」（いちばん強いもの。なければ 0）
export function painMaxOf(sites) {
  const vals = Object.values(sites || {}).map(Number).filter((n) => Number.isFinite(n));
  return vals.length ? Math.max(...vals) : 0;
}

// ---------- 練習の負荷（RPE × 練習時間） ----------
export function sessionLoadOf(r) {
  const rpe = Number(r?.sessionRpe);
  const min = Number(r?.practiceMinutes);
  if (r?.sessionRpe === null || r?.sessionRpe === undefined || r?.practiceMinutes === null || r?.practiceMinutes === undefined) return null;
  if (!Number.isFinite(rpe) || !Number.isFinite(min)) return null;
  return rpe * min;
}

// スタンプ（文字だけ。アイコンは画面側で lucide-react を使う）
export const STAMPS = [
  { key: "did_it", label: "やりきった" },
  { key: "tired", label: "つかれた" },
  { key: "sleepy", label: "ねむい" },
  { key: "fired_up", label: "やる気" },
  { key: "talk", label: "話したい" },
];
export function stampLabel(key) {
  return STAMPS.find((s) => s.key === key)?.label || null;
}

// ---------- 指導者の「怪我なし」の一覧 ----------
// 基準に当たった項目（直近の日報＝今日か昨日の分）と SOS
export function activeAlertsOf(player, alerts, criteria, today) {
  const out = [];
  const c = { ...DEFAULT_CONDITION_CRITERIA, ...(criteria || {}) };
  if (player?.sos && c.sos?.on !== false) out.push({ rule: "sos", fact: "SOS" });
  const reports = player?.reports || [];
  const latest = reports.length ? reports[reports.length - 1] : null;
  if (!latest || !latest.id) return out;
  const y = new Date(today + "T00:00:00");
  y.setDate(y.getDate() - 1);
  const yesterday = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, "0")}-${String(y.getDate()).padStart(2, "0")}`;
  if (latest.date !== today && latest.date !== yesterday) return out;
  for (const a of alerts || []) {
    if (String(a.report_id) === String(latest.id) && a.player_id === player.id) out.push({ rule: a.rule, fact: a.fact });
  }
  return out;
}

// 並び順：基準に当たった → 見守り中 → 未入力 → それ以外（同じ中では名前順）
export function healthyRank({ alerts, status, reported }) {
  if (alerts.length) return 0;
  if (status.kind === "monitoring") return 1;
  if (!reported) return 2;
  return 3;
}

// 週のまとめ（直近7日とその前の7日）：入力した人数・のべ日数・基準に当たった日報・負荷の平均
export function teamWeekSummary(players, alerts, endDate = new Date()) {
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const range = (offset) => {
    const end = new Date(endDate);
    end.setDate(end.getDate() - offset);
    const start = new Date(end);
    start.setDate(start.getDate() - 6);
    return { from: fmt(start), to: fmt(end) };
  };
  const calc = ({ from, to }) => {
    let days = 0;
    let loadSum = 0;
    let loadN = 0;
    const who = new Set();
    const reportIds = new Set();
    for (const p of players) {
      for (const r of p.reports || []) {
        if (!r.date || r.date < from || r.date > to) continue;
        days++;
        who.add(p.id);
        if (r.id !== undefined && r.id !== null) reportIds.add(String(r.id));
        const l = sessionLoadOf(r);
        if (l !== null) {
          loadSum += l;
          loadN++;
        }
      }
    }
    const alertReports = new Set((alerts || []).filter((a) => reportIds.has(String(a.report_id))).map((a) => String(a.report_id)));
    return {
      from,
      to,
      players: who.size,
      days,
      possible: players.length * 7,
      alertReports: alertReports.size,
      avgLoad: loadN ? Math.round(loadSum / loadN) : null,
    };
  };
  return { thisWeek: calc(range(0)), lastWeek: calc(range(7)) };
}
