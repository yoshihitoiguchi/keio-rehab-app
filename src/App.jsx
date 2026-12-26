import React, { useState, useEffect, useMemo } from "react";
import {
  Activity,
  Lock,
  ClipboardList,
  Users,
  AlertTriangle,
  CheckCircle2,
  Circle,
  PlusCircle,
  Send,
  CalendarClock,
  CalendarDays,
  ArrowRight,
  ArrowLeft,
  Flame,
  ShieldCheck,
  Trash2,
  LogOut,
  Loader2,
  MessageCircle,
  KeyRound,
  UserRound,
  TrendingUp,
  Settings,
  History,
  CalendarRange,
  Video,
  Youtube,
  Building2,
  Trophy,
  Undo2,
  Link as LinkIcon,
  FlaskConical,
  Printer,
  Dumbbell,
  ScanLine,
  Stethoscope,
  Layers,
  Ban,
  Scale,
  Gauge,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Smartphone,
  X,
  Home,
  MoreHorizontal,
  BookOpen,
  Bell,
  Repeat,
  Megaphone,
  HelpCircle,
  Download,
  Pencil,
  Save,
  CheckCheck,
  ThumbsUp,
  ThumbsDown,
  Moon,
  Clock,
  Minus,
  Plus,
  Zap,
  SlidersHorizontal,
  HeartPulse,
} from "lucide-react";
import {
  SUPABASE_URL,
  AUTH_LOST_EVENT,
  apiHeaders,
  currentAuth,
  hasAuthSession,
  ensureAnonymousSession,
  signInWithPassword,
  signOut,
} from "./lib/auth.js";
import { pushState, enablePush, disablePush, refreshPush } from "./lib/push.js";
import { parseAvailabilityText, slotLabel } from "./lib/availabilityText.js";
import {
  CONDITION_ITEMS,
  normalizeConditionSettings,
  criteriaTexts,
  isInjured,
  returnedAtOf,
  conditionStatusOf,
  BODY_SITES,
  siteLabel,
  painMaxOf,
  sessionLoadOf,
  STAMPS,
  stampLabel,
  activeAlertsOf,
  healthyRank,
  teamWeekSummary,
  DEFAULT_CONDITION_CRITERIA,
} from "./lib/condition.js";

// 組織ごとのコンディションの設定（記録する項目・基準・見守りの日数）。v15.40〜
const ConditionSettingsContext = React.createContext(normalizeConditionSettings(null));
const useConditionSettings = () => React.useContext(ConditionSettingsContext);

// ============================================================
// Supabase 接続設定とログイン状態は src/lib/auth.js にまとめてある。
// REST・Storage には、ログイン中の利用者のトークンを付けて送る
// （RLS が「自分の組織のデータだけ」に絞る）。
// ============================================================
async function sb(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: options.method || "GET",
    body: options.body,
    headers: await apiHeaders({
      "Content-Type": "application/json",
      Prefer: options.prefer || "return=representation",
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let serverMessage = null;
    try {
      serverMessage = JSON.parse(text).message || null;
    } catch {
      serverMessage = null;
    }
    // 画面に出す文は日本語にする。DB の関数が出した日本語の文があれば、それを使う
    const jp = serverMessage && /[ぁ-んァ-ン一-龥]/.test(serverMessage) ? serverMessage : null;
    const err = new Error(
      jp ||
        (res.status === 401 || res.status === 403
          ? "この操作はできません。ログインし直してからお試しください。"
          : res.status >= 500
          ? "サーバーが混み合っています。少し待ってからお試しください。"
          : `うまくいきませんでした（${res.status}）。もう一度お試しください。`)
    );
    err.status = res.status;
    err.serverMessage = serverMessage;
    err.detail = text || res.statusText; // 調査用（画面には出さない）
    throw err;
  }
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// DB の関数（RPC）を呼ぶ。関数が出した日本語のエラー文をそのまま画面に出せるようにする。
async function sbRpc(name, args = {}) {
  try {
    return await sb(`rpc/${name}`, { method: "POST", body: JSON.stringify(args) });
  } catch (err) {
    if (err.status === 404) {
      throw new Error("サーバー側の準備（データベースの更新 v15）がまだ済んでいません。");
    }
    throw new Error(err.serverMessage || err.message);
  }
}

const sbSelect = (table, query = "") => sb(`${table}${query}`);
const sbInsert = (table, body) => sb(table, { method: "POST", body: JSON.stringify(body) });
const sbUpdate = (table, id, body) =>
  sb(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
const sbDelete = (table, id) =>
  sb(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE", prefer: "return=minimal" });
const sbUpsert = (table, body, onConflictColumns) =>
  sb(`${table}?on_conflict=${encodeURIComponent(onConflictColumns)}`, {
    method: "POST",
    body: JSON.stringify(body),
    prefer: "resolution=merge-duplicates,return=representation",
  });

// ============================================================
// 写真・動画のアップロード（Supabase Storage）
//   スマホのカメラロールやカメラから直接送れるようにする。
//   動画は1本50MBまで、保存は90日（サーバー側で削除）。
// ============================================================
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50MB
const ATTACHMENT_BUCKET = "attachments";

function formatBytes(n) {
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}KB`;
  return `${Math.round((n / 1024 / 1024) * 10) / 10}MB`;
}

async function uploadAttachment(file, { playerId, orgId, context, contextId }) {
  const isVideo = file.type.startsWith("video/");
  const kind = isVideo ? "video" : "image";
  const limit = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;

  if (file.size > limit) {
    throw new Error(
      `${isVideo ? "動画" : "写真"}は${formatBytes(limit)}までです（選んだファイルは${formatBytes(file.size)}）`
    );
  }

  const ext = (file.name.split(".").pop() || (isVideo ? "mp4" : "jpg")).toLowerCase();
  const path = `${playerId}/${context}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

  const res = await fetch(
    `${SUPABASE_URL}/storage/v1/object/${ATTACHMENT_BUCKET}/${encodeURI(path)}`,
    {
      method: "POST",
      headers: await apiHeaders({
        "Content-Type": file.type || "application/octet-stream",
      }),
      body: file,
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`アップロードに失敗しました: ${text || res.statusText}`);
  }

  const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${ATTACHMENT_BUCKET}/${encodeURI(path)}`;

  const [row] = await sbInsert("media_attachments", {
    player_id: playerId,
    org_id: orgId || null,
    storage_path: path,
    public_url: publicUrl,
    mime_type: file.type || null,
    byte_size: file.size,
    kind,
    context,
    context_id: contextId != null ? String(contextId) : null,
  });

  return { id: row?.id ?? null, url: publicUrl, kind, size: file.size };
}

// 写真・動画を選んで送るボタン（スマホではカメラ／ライブラリが開く）
function MediaUploadButton({ playerId, orgId, context, contextId, onUploaded, label }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = React.useRef(null);

  const handleChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const result = await uploadAttachment(file, { playerId, orgId, context, contextId });
      onUploaded?.(result);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <span className="inline-flex flex-col">
      <input
        ref={inputRef}
        type="file"
        accept="image/*,video/*"
        onChange={handleChange}
        className="hidden"
      />
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        className="inline-flex items-center justify-center gap-1 min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-600 hover:text-blue-600 hover:border-blue-300 disabled:opacity-40"
      >
        {busy ? "アップロード中..." : label || "写真・動画を追加"}
      </button>
      {error && <span className="text-xs text-red-500 mt-1">{error}</span>}
    </span>
  );
}

// v52：attachments バケットは非公開。保存してある URL（…/object/public/attachments/パス）から、
//   ログイン中の利用者の権限（同じ組織の人だけ）で期限つきの URL をもらって表示する
const ATTACHMENT_PUBLIC_PREFIX = `${SUPABASE_URL}/storage/v1/object/public/${ATTACHMENT_BUCKET}/`;
const SIGNED_URL_SECONDS = 60 * 60 * 6;
const signedUrlCache = new Map(); // 保存してある URL → { url, until } または Promise
function attachmentPath(url) {
  const text = String(url || "");
  if (!text.startsWith(ATTACHMENT_PUBLIC_PREFIX)) return null;
  try {
    return decodeURI(text.slice(ATTACHMENT_PUBLIC_PREFIX.length).split("?")[0]);
  } catch {
    return null;
  }
}
async function signedAttachmentUrl(url) {
  const path = attachmentPath(url);
  if (!path) return url;
  const hit = signedUrlCache.get(url);
  if (hit && !(hit instanceof Promise) && hit.until > Date.now()) return hit.url;
  if (hit instanceof Promise) return hit;
  const job = (async () => {
    const res = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${ATTACHMENT_BUCKET}/${encodeURI(path)}`, {
      method: "POST",
      headers: await apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ expiresIn: SIGNED_URL_SECONDS }),
    });
    if (!res.ok) throw new Error("添付を開けませんでした");
    const body = await res.json();
    const signed = body?.signedURL || body?.signedUrl;
    if (!signed) throw new Error("添付を開けませんでした");
    const full = /^https?:/.test(signed) ? signed : `${SUPABASE_URL}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
    signedUrlCache.set(url, { url: full, until: Date.now() + (SIGNED_URL_SECONDS - 600) * 1000 });
    return full;
  })();
  signedUrlCache.set(url, job);
  try {
    return await job;
  } catch (err) {
    signedUrlCache.delete(url);
    throw err;
  }
}
function useAttachmentUrl(url) {
  const needsSign = !!attachmentPath(url);
  const [state, setState] = useState(() => ({ src: needsSign ? null : url, failed: false }));
  useEffect(() => {
    if (!needsSign) {
      setState({ src: url, failed: false });
      return undefined;
    }
    let active = true;
    setState({ src: null, failed: false });
    signedAttachmentUrl(url)
      .then((u) => active && setState({ src: u, failed: false }))
      .catch(() => active && setState({ src: null, failed: true }));
    return () => {
      active = false;
    };
  }, [url, needsSign]);
  return state;
}

// 添付のプレビュー（画像はそのまま、動画は再生できる形で出す）
function AttachmentPreview({ url, kind }) {
  const { src, failed } = useAttachmentUrl(url);
  if (!url) return null;
  if (failed) return <p className="text-[11px] text-slate-400 mt-1.5">添付を開けませんでした</p>;
  if (!src) return <div className="w-full max-w-xs h-24 rounded-lg mt-1.5 bg-slate-100 animate-pulse" aria-label="読み込み中" />;
  if (kind === "video") {
    return (
      <video src={src} controls playsInline className="w-full max-w-xs rounded-lg mt-1.5 bg-black" />
    );
  }
  return <img src={src} alt="添付" className="w-full max-w-xs rounded-lg mt-1.5" />;
}

// 画面に出すリンクは http / https だけにする（javascript: などを埋め込まれても実行させない）
function safeHref(url) {
  const text = String(url || "").trim();
  if (!text) return undefined; // 空のときは「リンクなし」（以前は、いまのページの URL を返していた）
  try {
    const u = new URL(text); // http(s) で始まる完全な URL だけ
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

// 画面に出すエラー文。日本語の文（DB の関数や自分で書いたもの）はそのまま、それ以外は日本語の定型文にする
// （英語のエラー文をそのまま見せない）
function errText(err) {
  const m = String(err?.message || "");
  if (/[ぁ-んァ-ン一-龥]/.test(m)) return m;
  if (err instanceof TypeError && /fetch|load|network/i.test(m)) {
    return "通信できませんでした。電波のよいところで、もう一度お試しください。";
  }
  return "うまくいきませんでした。もう一度お試しください。";
}

// 画面右上に表示するビルド識別子。
// デプロイが反映されているかを一目で確認するためのもの。
const APP_BUILD = "v15.64";
// 種目の動画の「共通の動画」を書き換えられる組織（v51。ほかの組織の指導者が登録した動画は、その組織にだけ出る）
const VIDEO_MASTER_ORG = "keiotf";

// ==================================================================
// ログイン状態をこの端末に保存する（ホーム画面アプリ用）
//   毎回パスワードと暗証番号を入れ直さずに済むようにする。
//   保存先はこの端末のブラウザの中だけで、サーバーには送りません。
//   ・組織ログイン ... 30日間
//   ・選手ログイン ... 「自分の端末として記憶する」を選んだときだけ 30日間
//   共用端末ではチェックを外してください。ログアウトすると消えます。
// ==================================================================
const SESSION_DAYS = 30;
const ORG_SESSION_KEY = "resprint.org";
const PLAYER_SESSION_KEY = "resprint.player";
// この端末で開いたときに、だれの画面から始めるか（v15.64）。"staff" なら指導者、なければ選手
const LOGIN_KIND_KEY = "resprint.loginKind";
const readLoginKind = () => (readDraft(LOGIN_KIND_KEY) === "staff" ? "staff" : "player");
const writeLoginKind = (kind) => writeDraft(LOGIN_KIND_KEY, kind);
// 名前の比べ方。空白・全角半角・大文字小文字の違いは無視する（DB の resprint_private.name_key と同じ）
const nameKey = (name) => String(name ?? "").normalize("NFKC").replace(/\s/g, "").toLowerCase();

function readSession(key) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved || !saved.expiresAt || Date.now() > saved.expiresAt) {
      window.localStorage.removeItem(key);
      return null;
    }
    return saved.value ?? null;
  } catch {
    // プライベートブラウズなどで localStorage が使えないことがある。
    // その場合は「保存されていない」として通常どおり動かす。
    return null;
  }
}

// ------------------------------------------------------------------
// 確認・入力・お知らせのダイアログ（ブラウザ標準の confirm / prompt / alert の代わり）
//   どこからでも await askConfirm(...) のように呼べる。表示は DialogHost（App の一番外）が行う。
// ------------------------------------------------------------------
let dialogOpener = null;
function openDialog(spec) {
  return new Promise((resolve) => {
    if (!dialogOpener) {
      resolve(spec.kind === "confirm" ? false : null);
      return;
    }
    dialogOpener({ ...spec, resolve });
  });
}
const askConfirm = (title, opts = {}) => openDialog({ kind: "confirm", title, ...opts }); // → true / false
const askText = (title, opts = {}) => openDialog({ kind: "text", title, ...opts }); // → 文字列 / null（やめる）
const showMessage = (title, opts = {}) => openDialog({ kind: "message", title, ...opts });

function DialogHost() {
  const [spec, setSpec] = useState(null);
  const [value, setValue] = useState("");
  useEffect(() => {
    dialogOpener = (next) => {
      setValue(next.initial || "");
      setSpec(next);
    };
    return () => {
      dialogOpener = null;
    };
  }, []);
  if (!spec) return null;
  const close = (result) => {
    spec.resolve(result);
    setSpec(null);
  };
  const cancel = () => close(spec.kind === "confirm" ? false : null);
  const submit = () => close(spec.kind === "confirm" ? true : spec.kind === "text" ? value : null);
  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-900/50 flex items-end sm:items-center justify-center print:hidden"
      role="dialog"
      aria-modal="true"
      onClick={(e) => e.target === e.currentTarget && cancel()}
    >
      <div className="bg-white w-full sm:max-w-sm rounded-t-2xl sm:rounded-2xl p-5 safe-bottom">
        <p className="text-base font-bold text-slate-800">{spec.title}</p>
        {spec.body && <p className="text-sm text-slate-500 mt-2 leading-relaxed whitespace-pre-wrap">{spec.body}</p>}
        {spec.kind === "text" && spec.multiline && (
          <textarea
            autoFocus
            rows={4}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={spec.placeholder || ""}
            className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-3"
          />
        )}
        {spec.kind === "text" && !spec.multiline && (
          <input
            autoFocus
            inputMode={spec.inputMode}
            maxLength={spec.maxLength}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => isEnterKey(e) && submit()}
            placeholder={spec.placeholder || ""}
            readOnly={spec.readOnly}
            onFocus={(e) => spec.readOnly && e.target.select()}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-3"
          />
        )}
        <div className="flex gap-2 mt-5">
          {spec.kind !== "message" && !spec.readOnly && (
            <button onClick={cancel} className="flex-1 py-3 rounded-lg border border-slate-300 text-slate-600 text-sm">
              やめる
            </button>
          )}
          <button
            onClick={spec.readOnly ? cancel : submit}
            className={`flex-1 py-3 rounded-lg text-white text-sm font-bold ${spec.danger ? "bg-red-600" : "bg-blue-600"}`}
          >
            {spec.okLabel || (spec.kind === "message" || spec.readOnly ? "閉じる" : "OK")}
          </button>
        </div>
      </div>
    </div>
  );
}

// Enter で送信する入力欄用。日本語入力の変換確定の Enter では送信しない
function isEnterKey(e) {
  return e.key === "Enter" && !e.nativeEvent?.isComposing && e.keyCode !== 229;
}

// ------------------------------------------------------------------
// 入力途中の下書き（日報・チャット）
//   アプリの更新や電池切れで画面が読み込み直されても、書きかけが消えないようにする。
//   この端末の中だけに保存し、送信したら消す。
// ------------------------------------------------------------------
function readDraft(key) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writeDraft(key, value) {
  try {
    if (value === null || value === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 保存できなくても入力は続けられる
  }
}

function writeSession(key, value) {
  try {
    if (value === null || value === undefined) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(
      key,
      JSON.stringify({ value, expiresAt: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000 })
    );
  } catch {
    // 保存できなくても動作は続ける
  }
}

// ==================================================================
// 端末の見分け（ホーム画面への追加の案内に使う）
// ==================================================================
function isStandaloneApp() {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

// iPadOS 13 以降の Safari は Mac と名乗るので、タッチ対応かどうかで見分ける
function isIOSDevice() {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

function isAndroidDevice() {
  return typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
}

// LINE・Instagram などのアプリの中のブラウザ（ここからはホーム画面に追加できない）
function inAppBrowserName() {
  if (typeof navigator === "undefined") return null;
  const ua = navigator.userAgent;
  if (/\bLine\//i.test(ua)) return "LINE";
  if (/Instagram/i.test(ua)) return "Instagram";
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return "Facebook";
  if (/MicroMessenger/i.test(ua)) return "WeChat";
  if (/KAKAOTALK/i.test(ua)) return "KakaoTalk";
  return null;
}

// Android の「アプリとして追加」の合図は、画面が出る前に来ることがあるので、ここで受け取っておく
let deferredInstallPrompt = null;
const INSTALLABLE_EVENT = "resprint:installable";
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    window.dispatchEvent(new Event(INSTALLABLE_EVENT));
  });
}

function useInstallPrompt() {
  const [prompt, setPrompt] = useState(() => deferredInstallPrompt);
  useEffect(() => {
    const on = () => setPrompt(deferredInstallPrompt);
    window.addEventListener(INSTALLABLE_EVENT, on);
    return () => window.removeEventListener(INSTALLABLE_EVENT, on);
  }, []);
  const install = async () => {
    const p = prompt || deferredInstallPrompt;
    if (!p) return false;
    p.prompt();
    const choice = await p.userChoice.catch(() => null);
    deferredInstallPrompt = null;
    setPrompt(null);
    return choice?.outcome === "accepted";
  };
  return { canInstall: Boolean(prompt), install };
}

// ==================================================================
// 招待リンク
//   管理者が組織ごとに発行し、LINE などでメンバーに送る。
//   開くだけで組織ログインが済む（組織ID とパスワードを URL の # 以降に入れる）。
//   # 以降はサーバーに送られない。読み取ったらすぐアドレス欄から消す。
//   iPhone はホーム画面のアプリと Safari でログインが別なので、
//   ホーム画面のアプリではリンクを「貼り付けて」入れるようにしている。
// ==================================================================
function toBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(token) {
  const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function makeInviteLink(orgId, password) {
  const token = toBase64Url(JSON.stringify({ o: orgId, p: password }));
  return `${window.location.origin}/#join=${token}`;
}

// 招待リンク（またはその一部）から { o: 組織ID, p: パスワード } を取り出す。読めなければ null
function parseInvite(text) {
  const m = String(text || "").match(/join=([A-Za-z0-9_-]+)/);
  if (!m) return null;
  try {
    const v = JSON.parse(fromBase64Url(m[1]));
    return v && typeof v.o === "string" && typeof v.p === "string" ? v : null;
  } catch {
    return null;
  }
}

// ページを開いたときの URL に招待が入っていれば取り出す（読むだけ。消すのは clearInviteFromUrl）
function readInviteFromUrl() {
  if (typeof window === "undefined") return null;
  return parseInvite(window.location.hash);
}

// アドレス欄から招待の情報（パスワードを含む）を消す
function clearInviteFromUrl() {
  if (typeof window === "undefined" || !window.location.hash.includes("join=")) return;
  // LINE などの中で開いたときは残す（「Safari で開く」を押したときに招待がそのまま引き継がれるように）
  if (inAppBrowserName()) return;
  try {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  } catch {
    window.location.hash = "";
  }
}

// v53：組織作成用リンク（管理者が発行し、外部のチームが自分で組織を作る。1回だけ・期限つき）
function makeSignupLink(code) {
  return `${window.location.origin}/#signup=${code}`;
}
function readSignupCodeFromUrl() {
  if (typeof window === "undefined") return null;
  const m = window.location.hash.match(/signup=([0-9a-fA-F]{32})/);
  return m ? m[1].toLowerCase() : null;
}
function clearSignupFromUrl() {
  if (typeof window === "undefined" || !window.location.hash.includes("signup=")) return;
  try {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  } catch {
    window.location.hash = "";
  }
}

// ---- DBの行(snake_case) <-> アプリ内部表現(camelCase) の変換 ----
function normalizeProtocol(row) {
  return {
    id: row.id,
    name: row.name,
    totalWeeks: row.total_weeks,
    phases: row.phases || [],
    videoUrl: row.video_url || null,
    // PHASE数はプロトコルごとに可変（ハムストリングは10 PHASE）
    phaseCount: (row.phases || []).length || 5,
    classificationScheme: row.classification_scheme || null,
    // よくある質問（プロトコルごと。指導者が編集する）
    faq: (Array.isArray(row.faq) ? row.faq : []).filter((f) => f && typeof f.q === "string" && typeof f.a === "string"),
    // 「続ける種目」の案内（設定のあるプロトコルだけ。なければ null）
    continueRule: normalizeContinueRule(row.continue_rule),
  };
}
function normalizeMessage(row) {
  return {
    id: row.id,
    sender: row.sender,
    staffRole: row.staff_role,
    isRead: row.is_read,
    content: row.content,
    createdAt: row.created_at,
    painType: row.pain_type || null,
    videoUrl: row.video_url || null,
    timestampNote: row.timestamp_note || null,
  };
}
function normalizeTreatment(row) {
  return {
    id: row.id,
    type: row.type,
    note: row.note,
    treatedDate: row.treated_date,
    createdAt: row.created_at,
  };
}
function normalizePhaseHistoryEntry(row) {
  return {
    id: row.id,
    phaseNumber: row.phase_number,
    enteredAt: row.entered_at,
    leftAt: row.left_at,
    // どの怪我の記録か（v47。列がない DB では null）
    injuryId: row.injury_id ?? null,
  };
}
function normalizeMenu(row) {
  return {
    id: row.id,
    protocolId: row.protocol_id,
    phaseNumber: row.phase_number,
    name: row.name,
    youtubeUrl: row.youtube_url || null,
    ngCompensation: row.ng_compensation || null,
    alternativeMenu: row.alternative_menu || null,
  };
}
// 要件①②⑥⑦：種目マスター（導入フェーズ〜終了フェーズ・進行ステップ・GATE対象可否）
function normalizeExercise(row) {
  return {
    id: row.id,
    protocolId: row.protocol_id,
    name: row.name,
    introducedPhase: row.introduced_phase,
    endPhase: row.end_phase, // null = 終了しない（継続）
    isGateExercise: row.is_gate_exercise,
    youtubeUrl: row.youtube_url || null,
    ngCompensation: row.ng_compensation || null,
    sessionNote: row.session_note || null,
    steps: row.steps || [], // [{label}] 順序=進行順
  };
}
function normalizeForbidden(row) {
  return { id: row.id, protocolId: row.protocol_id, phaseNumber: row.phase_number, name: row.name };
}
function normalizeExerciseProgress(row) {
  return { exerciseId: row.exercise_id, currentStep: row.current_step };
}
function normalizePlayer(row) {
  return {
    id: row.id,
    name: row.name,
    protocolId: row.protocol_id,
    currentPhase: row.current_phase,
    // いま追っている怪我（v47。列がない DB では null）
    currentInjuryId: row.current_injury_id ?? null,
    checklist: row.checklist || [],
    sos: row.sos,
    bookedSlotId: row.booked_slot_id,
    injuryDate: row.injury_date,
    reinjuryDate: row.reinjury_date || null,
    completedAt: row.completed_at,
    movedToReturnedAt: row.moved_to_returned_at || null,
    // デモの選手（v40。集計に含めない）。列がない DB では null＝切り替えを出さない
    isDemo: row.is_demo === undefined ? null : Boolean(row.is_demo),
    imagingFindings: row.imaging_findings || "",
    bamicGrade: row.bamic_grade || null,
    // JISS 分類（v49。短内転筋肉離れなど classificationScheme === "jiss" のプロトコル）
    jissGrade: row.jiss_grade || null,
    hamstringMuscle: row.hamstring_muscle || null,
    hamstringLocation: row.hamstring_location || null,
    bodyWeightKg: row.body_weight_kg ?? null,
    baselineTimeSec: row.baseline_time_sec ?? null,
    baselineDistanceM: row.baseline_distance_m ?? null,
    supportStatus: row.support_status || "unresolved",
    supportAssigneeRole: row.support_assignee_role || null,
    // v54：保護者とのやり取りの未対応／解決済み（null＝まだやり取りがない）
    guardianSupportStatus: row.guardian_support_status || null,
    reports: (row.reports || [])
      .slice()
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      .map((r) => ({
        id: r.id,
        date: r.date,
        createdAt: r.created_at || null,
        vas: r.vas,
        mental: r.mental,
        honne: r.honne,
        fatigue: r.fatigue ?? null,
        sleepQuality: r.sleep_quality ?? null,
        tenderness: r.tenderness ?? null,
        compensation: r.compensation ?? null,
        severeSymptom: r.severe_symptom ?? null,
        fear: r.fear_level ?? null,
        slippingContact: r.slipping_contact ?? null,
        rpe: r.rpe ?? null,
        selfCompensation: r.self_compensation ?? null,
        selfSevereSymptom: r.self_severe_symptom ?? null,
        observedBy: r.observed_by ?? null,
        // v47：全員向けの毎日の記録
        condition: r.condition ?? null,
        sleepHours: r.sleep_hours === null || r.sleep_hours === undefined ? null : Number(r.sleep_hours),
        practiceMinutes: r.practice_minutes ?? null,
        sessionRpe: r.session_rpe ?? null,
        stamp: r.stamp ?? null,
        enteredBy: r.entered_by ?? null,
        enteredByRole: r.entered_by_role ?? null,
        painSites: Object.fromEntries((r.report_pain_sites || []).map((x) => [x.site, x.intensity])),
        // v54：育成の練習ノート（練習した場所・内容）と添付（動画）
        practicePlaces: Array.isArray(r.practice_places) ? r.practice_places : [],
        practiceContent: r.practice_content ?? "",
        attachmentId: r.attachment_id ?? null,
      })),
    messages: (row.messages || [])
      .slice()
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      .map(normalizeMessage),
    treatments: (row.treatments || [])
      .slice()
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      .map(normalizeTreatment),
    phaseHistory: (row.phase_history || [])
      .slice()
      .sort((a, b) => new Date(a.entered_at) - new Date(b.entered_at))
      .map(normalizePhaseHistoryEntry),
    exerciseProgress: (row.player_exercise_progress || []).map(normalizeExerciseProgress),
    reportComments: row.report_comments || [],
    consultations: (row.consultation_requests || [])
      .slice()
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      .map(normalizeConsultation),
  };
}
// 面談の申し込み。status：requested（未対応）→ closed（対応済み）
function normalizeConsultation(row) {
  return { id: row.id, note: row.note || "", status: row.status || "requested", createdAt: row.created_at };
}
function pendingConsultations(player) {
  return (player?.consultations || []).filter((c) => c.status !== "closed");
}
function normalizeSlot(row) {
  return {
    id: row.id,
    datetime: row.datetime,
    bookedBy: row.booked_by,
    matchedRoles: row.matched_roles || [],
    zoomUrl: row.zoom_url || null,
  };
}

// 痛みの目盛りの説明（医師とコーチが定めた目安の言葉。値によって文面を変えるものではない）
const VAS_ANCHORS = [
  { v: 0, label: "完全に無痛・全く気にならない" },
  { v: 3, label: "痛みはあるが、練習には集中できる（許容範囲）" },
  { v: 5, label: "痛みが気になって思い通りの動きができない（代償動作が出る）" },
  { v: 8, label: "これ以上やると確実に悪化する・かばうことすらできない" },
  { v: 10, label: "これまで経験した最大の痛み・激痛" },
];
const MENTAL_FACES = ["😞", "😕", "😐", "🙂", "😄"];
const PLAYER_FIELDS =
  "*,reports(*,report_pain_sites(site,intensity)),messages(*),treatments(*),phase_history(*),player_exercise_progress(*),consultation_requests(*),report_comments(*)";
const PLAYER_EMBED_ORDER =
  "&reports.order=created_at.asc&messages.order=created_at.asc&treatments.order=created_at.asc&phase_history.order=entered_at.asc";

const TREATMENT_TYPES = [
  { value: "shockwave", label: "体外衝撃波" },
  { value: "lipus", label: "超音波(LIPUS)" },
  { value: "prp", label: "PRP療法" },
  { value: "hydrorelease", label: "エコー下ハイドロリリース" },
  { value: "insole", label: "インソール作成" },
  { value: "other", label: "その他" },
];
const TREATMENT_LABELS = Object.fromEntries(TREATMENT_TYPES.map((t) => [t.value, t.label]));

const PAIN_TYPES = [
  { value: "sharp", label: "鋭い痛み（ズキッ）" },
  { value: "dull", label: "鈍い痛み（重だるい）" },
  { value: "tightness", label: "つっぱり感" },
  { value: "numbness", label: "しびれ" },
  { value: "other", label: "その他" },
];
const PAIN_TYPE_LABELS = Object.fromEntries(PAIN_TYPES.map((p) => [p.value, p.label]));

// ============================================================
// アプリは判定しない。入力と、それに当てはまるプロトコルの基準を並べて示す。
// 文言は医師・コーチが定めた原文のまま使う（言い換えない）。
// ============================================================
const STOP_CRITERIA = [
  {
    id: "vas7",
    text: "痛みが7以上の日は、その日のメニューを中止する",
    match: (r) => r.vas >= 7,
    fact: (r) => `痛み ${r.vas}`,
  },
  {
    id: "vas_jump",
    text: "痛みが前日から3以上増えた日は、その日のメニューを中止する",
    match: (r) => r.prevVas !== null && r.prevVas !== undefined && r.vas - r.prevVas >= 3,
    fact: (r) => `前日 ${r.prevVas} → 今日 ${r.vas}`,
  },
  {
    id: "severe",
    text: "歩行が困難な鋭い痛みがある日は、その日のメニューを中止する",
    match: (r) => Boolean(r.severeSymptom),
    fact: () => "歩行が困難な鋭い痛み あり",
  },
];
const REDUCE_CRITERIA = [
  {
    id: "vas46",
    text: "痛みが4〜6の日は、負荷・メニューを下げる",
    match: (r) => r.vas >= 4 && r.vas <= 6,
    fact: (r) => `痛み ${r.vas}`,
  },
  {
    id: "comp",
    text: "代償動作がある日は、負荷・メニューを下げる",
    match: (r) => Boolean(r.compensation),
    fact: () => "代償動作 あり",
  },
];
// 痛みが前の日報から急に上がった日報の目印（指導者の画面だけ）。
// 幅は上の基準「前日から3以上」と同じ。印は「前回 → 今回」の事実を示すだけで、行動は決めない。
const PAIN_JUMP_MIN = 3;
function painJumpOf(player, report) {
  const list = player?.reports || [];
  const i = list.findIndex((x) => String(x.id) === String(report?.id));
  if (i <= 0) return null;
  const prev = list[i - 1].vas;
  if (prev == null || report.vas == null) return null;
  const diff = report.vas - prev;
  return diff >= PAIN_JUMP_MIN ? { prev, now: report.vas, diff } : null;
}
function PainJumpBadge({ jump }) {
  return (
    <span
      className="inline-flex items-center gap-0.5 text-xs font-bold px-2 py-0.5 rounded-full bg-red-600 text-white"
      title={`前回 ${jump.prev} → 今回 ${jump.now}`}
      data-testid="pain-jump"
    >
      <TrendingUp size={12} /> 痛み {jump.now}（+{jump.diff}）
    </span>
  );
}

// 中止の基準を先に置く
function matchedCriteria(r) {
  return [...STOP_CRITERIA, ...REDUCE_CRITERIA]
    .filter((c) => c.match(r))
    .map((c) => ({ id: c.id, text: c.text, fact: c.fact(r) }));
}

// 入力内容に関係なく常に出す注記（出し分けない）
const DISCLAIMER_MAIN =
  "このアプリは診断を行いません。表示される基準は、医師とコーチが定めた目安です。診断と治療方針は診断した医師に従ってください。";
const DISCLAIMER_SYMPTOM =
  "しびれ、安静時や夜間の痛み、練習中の急な強い痛みなど、気になる症状があるときは医療機関に相談してください。";

function StandingNotice() {
  return (
    <div className="bg-slate-100 border border-slate-200 rounded-xl p-3 space-y-1">
      <p className="text-[11px] text-slate-600 leading-relaxed">{DISCLAIMER_MAIN}</p>
      <p className="text-[11px] text-slate-600 leading-relaxed">{DISCLAIMER_SYMPTOM}</p>
    </div>
  );
}

// 「今日の入力に当てはまる基準」を並べて示すだけのコンポーネント
function CriteriaResult({ report, staffView }) {
  const matched = matchedCriteria(report);
  return (
    <div className="space-y-2">
      {!staffView && (
        <div className="bg-blue-50 border border-blue-100 rounded-lg px-3 py-2">
          <p className="text-xs text-blue-700 font-bold">指導者に送信しました</p>
        </div>
      )}
      <div>
        {!staffView && <p className="text-xs font-bold text-slate-700 mb-1.5">今日の入力に当てはまる基準</p>}
        {matched.length === 0 ? (
          <div className="border border-slate-200 rounded-lg px-3 py-2">
            <p className="text-sm text-slate-700">継続</p>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {matched.map((c) => (
              <li key={c.id} className="border border-slate-200 rounded-lg px-3 py-2">
                <p className="text-sm text-slate-800">{c.text}</p>
                <p className="text-[11px] text-slate-500 mt-0.5">— {c.fact}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
      {/* 基準を出す場所には、入力内容にかかわらず同じ注記を添える */}
      <p className="text-[11px] text-slate-500 leading-relaxed">{DISCLAIMER_MAIN}</p>
    </div>
  );
}


const SCHEDULING_ROLES = [
  { value: "coach", label: "コーチ" },
  { value: "trainer", label: "トレーナー" },
  { value: "doctor", label: "ドクター" },
];
const SCHEDULING_ROLE_LABELS = { coach: "コーチ", trainer: "トレーナー", doctor: "ドクター" };

const CHAT_STAFF_ROLES = [
  { value: "coach", label: "コーチ" },
  { value: "student_trainer", label: "学生トレーナー" },
  { value: "trainer", label: "トレーナー" },
  { value: "doctor", label: "医師" },
];
const CHAT_STAFF_ROLE_LABELS = {
  coach: "コーチ",
  student_trainer: "学生トレーナー",
  trainer: "トレーナー",
  doctor: "医師",
};

// 指導者モードの「自分の立場」（v15.30）。指導者ログインのときに選び、この端末に覚える。
// リアクション・コメント・チャット・メモは、すべてこの立場で記録する（画面ごとに選ばない）。
const STAFF_ROLE_KEY = "resprint.staffRole";
let staffRoleValue = (() => {
  try {
    const v = localStorage.getItem(STAFF_ROLE_KEY);
    return CHAT_STAFF_ROLE_LABELS[v] ? v : null;
  } catch {
    return null;
  }
})();
const staffRoleSubs = new Set();
function setStaffRole(v) {
  if (!CHAT_STAFF_ROLE_LABELS[v]) return;
  staffRoleValue = v;
  try {
    localStorage.setItem(STAFF_ROLE_KEY, v);
  } catch {
    // 保存できなくても、この画面を開いている間は使える
  }
  staffRoleSubs.forEach((f) => f(v));
}
// 立場が決まっていないとき（古い画面から続けて使っている場合など）はコーチとして扱う
function useStaffRole() {
  const [role, setRole] = useState(staffRoleValue);
  useEffect(() => {
    staffRoleSubs.add(setRole);
    setRole(staffRoleValue);
    return () => staffRoleSubs.delete(setRole);
  }, []);
  return role || CHAT_STAFF_ROLES[0].value;
}

// フェーズごとの色分け（赤→オレンジ→黄→黄緑→青→紫、最大10フェーズまで対応）
const PHASE_TEXT_COLORS = {
  1: "text-red-600",
  2: "text-orange-500",
  3: "text-amber-500",
  4: "text-yellow-600",
  5: "text-lime-600",
  6: "text-green-600",
  7: "text-teal-600",
  8: "text-cyan-600",
  9: "text-blue-600",
  10: "text-indigo-600",
};
const PHASE_BG_COLORS = {
  1: "bg-red-500",
  2: "bg-orange-500",
  3: "bg-amber-500",
  4: "bg-yellow-500",
  5: "bg-lime-500",
  6: "bg-green-500",
  7: "bg-teal-500",
  8: "bg-cyan-500",
  9: "bg-blue-500",
  10: "bg-indigo-500",
};

function localDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
// 今日の日付（端末の時刻）。以前は UTC で作っていて、朝9時までは前日の日付になっていた
function todayStr() {
  return localDateStr(new Date());
}
function reportedToday(player) {
  return (player?.reports || []).some((r) => r.date === todayStr());
}
// 日報を何日続けて送っているか（今日まだなら、昨日までの連続）
function reportStreak(reports) {
  const days = new Set((reports || []).map((r) => r.date).filter(Boolean));
  const d = new Date();
  if (!days.has(localDateStr(d))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (days.has(localDateStr(d))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}
function latestReport(player) {
  if (!player.reports.length) return null;
  return player.reports[player.reports.length - 1];
}
// SOSは「選手からスタッフへの連絡」。判定ではない。
function isAlert(player) {
  return Boolean(player.sos);
}
// 分類バリアントの短縮ラベル（例：BAMIC 2b / 大腿二頭筋 / 近位）
// JISS 分類（v49。作者の依頼 2026-12-12：短内転筋肉離れは BAMIC ではなく JISS 分類）
function jissLabel(player) {
  return player?.jissGrade ? `JISS ${JISS_LABELS[player.jissGrade] ?? player.jissGrade}` : null;
}
// プロトコルの分類の分岐に応じて、その選手の分類がそろっているか（そろわない間は同じ受傷の比較を出さない）
function classificationReady(player, protocol) {
  if (protocol?.classificationScheme === "hamstring") return Boolean(classificationLabel(player));
  if (protocol?.classificationScheme === "jiss") return Boolean(player?.jissGrade);
  return true;
}
function classificationLabel(player) {
  if (!player?.bamicGrade || !player?.hamstringMuscle || !player?.hamstringLocation) return null;
  const m = { semimembranosus: "半膜様筋", semitendinosus: "半腱様筋", biceps_femoris: "大腿二頭筋" };
  const l = { proximal: "近位", mid_distal: "中間位〜遠位" };
  return `BAMIC ${player.bamicGrade} / ${m[player.hamstringMuscle] ?? player.hamstringMuscle} / ${l[player.hamstringLocation] ?? player.hamstringLocation}`;
}
function phaseCountOf(protocol) {
  return protocol?.phaseCount || 5;
}
function phaseRange(protocol) {
  return Array.from({ length: phaseCountOf(protocol) }, (_, i) => i + 1);
}
function daysSince(dateStr) {
  if (!dateStr) return null;
  const diff = Date.now() - new Date(dateStr).getTime();
  return Math.max(0, Math.floor(diff / 86400000));
}
function parseDatetime(str) {
  return new Date(str.replace(" ", "T"));
}
// 日時（"YYYY-MM-DD HH:MM"）がまだ来ていないか
function isUpcomingDatetime(str) {
  const d = parseDatetime(String(str || ""));
  return !Number.isNaN(d.getTime()) && d > new Date();
}
// 面談の枠：時間が過ぎた空き枠（予約なし）は出さない。予約の入った枠は面談履歴として残す
// （DB からも毎時消している：v42 purge_past_schedule）
function liveSlots(rows) {
  return rows.map(normalizeSlot).filter((s) => s.bookedBy || isUpcomingDatetime(s.datetime));
}
function diffDaysBetween(dateStr, datetimeStr) {
  return Math.floor((parseDatetime(datetimeStr) - new Date(dateStr)) / 86400000);
}
// 要件④：面談未定の黄色アラートのみ残す（3週間超の赤アラートはSOSと被るため廃止）
// 面談の枠を公開する条件：コーチ・トレーナー・ドクターのうち、この人数以上の空きが一致した日時
const MEETING_MIN_STAFF = 2;
function matchedStaffCount(roleSet) {
  return ["coach", "trainer", "doctor"].filter((r) => roleSet.has(r)).length;
}
// 受傷からこの日数を過ぎても面談をしていない選手に、面談の案内を出す（チームの決まり。症状の入力とは関係しない）
const MEETING_REMINDER_DAYS = 14;
// いまの受傷の起点。再受傷を記録していれば、その日から数え直す（面談の目安もここから）
function episodeStartDate(player) {
  return player?.reinjuryDate || player?.injuryDate || null;
}
function meetingAlertLevel(player, slots) {
  const start = episodeStartDate(player);
  if (!start || player.completedAt) return null;
  const startAt = parseDatetime(`${start} 00:00`);
  const now = new Date();
  // 起点より後に行った面談があれば案内は出さない（再受傷の前の面談は数えない）
  const held = slots.some((s) => {
    if (s.bookedBy !== player.id) return false;
    const at = parseDatetime(s.datetime);
    return at >= startAt && at <= now;
  });
  if (held) return null;
  const elapsed = daysSince(start);
  if (elapsed >= MEETING_REMINDER_DAYS) return "yellow";
  return null;
}
// 面談の日が、受傷（または再受傷）から何日後か
function meetingDaysLabel(player, datetime) {
  if (!player) return null;
  const re = player.reinjuryDate;
  if (re && parseDatetime(datetime) >= parseDatetime(`${re} 00:00`)) return `再受傷後${diffDaysBetween(re, datetime)}日`;
  if (player.injuryDate) return `受傷後${diffDaysBetween(player.injuryDate, datetime)}日`;
  return null;
}
// これからの面談の予約（あれば、その枠）
function upcomingMeeting(player, slots) {
  return (
    slots
      .filter((s) => s.bookedBy === player.id && parseDatetime(s.datetime) > new Date())
      .sort((a, b) => a.datetime.localeCompare(b.datetime))[0] || null
  );
}
// 復帰者リストに入る選手：指導者が移した選手（v37）と、復帰の記録から14日を過ぎた選手（自動）
function isGraduatedOut(player) {
  if (player.movedToReturnedAt) return true;
  if (!player.completedAt) return false;
  return daysSince(player.completedAt) > 14;
}
// 復帰の日数（v15.29〜。作者の指示）：最後の PHASE（ハムストリングは PHASE 10）に入った日を「復帰」として数える。
//   受傷日から数える。その日より前に再受傷していれば再受傷日から。復帰者リストへの移動（手動）とは関係しない。
function finalPhaseReachedAt(player, protocol) {
  const last = phaseCountOf(protocol);
  let at = null;
  (player.phaseHistory || []).forEach((h) => {
    if (h.phaseNumber === last && h.enteredAt && (!at || new Date(h.enteredAt) > new Date(at))) at = h.enteredAt;
  });
  return at;
}
function returnDaysOf(player, protocol) {
  const at = finalPhaseReachedAt(player, protocol);
  if (!at) return null;
  const reached = toLocalDate(new Date(at));
  const re = player.reinjuryDate ? String(player.reinjuryDate).slice(0, 10) : null;
  const base = re && re <= reached ? re : player.injuryDate;
  if (!base) return null;
  const days = dayDiff(base, at);
  return days >= 0 ? days : null;
}
// 同じ受傷（同じプロトコル・BAMIC分類・損傷筋・部位、JISS 分類がすべて一致）のほかの選手の復帰日数の平均。
// 本人・デモの選手は数えない（一覧から削除した選手は読み込まれない）。指導者が読み込んでいる同じ組織の選手から計算する。
function computeAvgRecoveryFromPlayers(players, player, protocol) {
  if (!protocol || !player) return null;
  if (!classificationReady(player, protocol)) return null;
  const days = players
    .filter(
      (p) =>
        p.id !== player.id &&
        !p.isDemo &&
        p.protocolId === player.protocolId &&
        (p.bamicGrade || null) === (player.bamicGrade || null) &&
        (p.jissGrade || null) === (player.jissGrade || null) &&
        (p.hamstringMuscle || null) === (player.hamstringMuscle || null) &&
        (p.hamstringLocation || null) === (player.hamstringLocation || null)
    )
    .map((p) => returnDaysOf(p, protocol))
    .filter((d) => d !== null);
  if (days.length === 0) return null;
  return {
    avgDays: Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10,
    sampleSize: days.length,
  };
}
// 怪我（プロトコル）ごと・重症度ごとの復帰日数（v15.60）。数え方は returnDaysOf と同じ。
//   重症度は、BAMIC は数字（0〜4）、JISS は度（I型は度がないので「I型」）でまとめ、その中を細かい分類で分ける。
//   怪我をし直した選手の前の怪我（injuries の行）も1件として数える。デモの選手は数えない。
function severityOf({ bamicGrade, jissGrade }, scheme) {
  if (scheme === "hamstring" && bamicGrade) {
    const g = String(bamicGrade);
    return { key: g[0], label: `グレード${g[0]}`, subKey: g, sub: g };
  }
  if (scheme === "jiss" && jissGrade) {
    const [type, degree] = String(jissGrade).split("-");
    const sub = JISS_LABELS[jissGrade] ?? jissGrade;
    if (degree) return { key: degree, label: `${degree}度`, subKey: jissGrade, sub };
    return { key: type === "I" ? "0" : `9${type}`, label: sub, subKey: jissGrade, sub };
  }
  return { key: "99", label: "分類なし", subKey: "", sub: "分類なし" };
}
function daysSummary(days) {
  return {
    n: days.length,
    avg: Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10,
    min: Math.min(...days),
    max: Math.max(...days),
  };
}
function returnDaysByInjury(players, protocols, injuries) {
  const episodes = players.filter((p) => !p.isDemo).flatMap((p) => {
    const cur = p.currentInjuryId;
    const past = (cur === null ? [] : injuries || [])
      .filter((i) => i.player_id === p.id && i.id !== cur)
      .map((i) => ({
        protocolId: i.protocol_id,
        injuryDate: i.injury_date,
        reinjuryDate: i.reinjury_date,
        bamicGrade: i.bamic_grade,
        jissGrade: i.jiss_grade,
        phaseHistory: p.phaseHistory.filter((h) => h.injuryId === i.id),
      }));
    const now = { ...p, phaseHistory: p.phaseHistory.filter((h) => cur === null || h.injuryId === null || h.injuryId === cur) };
    return [now, ...past];
  });
  return protocols
    .map((protocol) => {
      const rows = episodes
        .filter((e) => e.protocolId === protocol.id)
        .map((e) => ({ days: returnDaysOf(e, protocol), sev: severityOf(e, protocol.classificationScheme) }))
        .filter((e) => e.days !== null);
      if (rows.length === 0) return null;
      const group = (list, keyOf, labelOf) =>
        [...new Set(list.map(keyOf))].sort().map((key) => {
          const items = list.filter((x) => keyOf(x) === key);
          return { key, label: labelOf(items[0]), items, ...daysSummary(items.map((x) => x.days)) };
        });
      const grades = group(rows, (x) => x.sev.key, (x) => x.sev.label).map((g) => ({
        ...g,
        subs: group(g.items, (x) => x.sev.subKey, (x) => x.sev.sub),
      }));
      return { protocol, grades, ...daysSummary(rows.map((x) => x.days)) };
    })
    .filter(Boolean);
}
// 要件②：選手自身のフェーズ滞在履歴から、各Phaseに何日いたか（現在進行中のPhaseは今日まで）を算出
function computeOwnPhaseDurations(phaseHistory) {
  const map = {};
  (phaseHistory || []).forEach((entry) => {
    const start = new Date(entry.enteredAt);
    const end = entry.leftAt ? new Date(entry.leftAt) : new Date();
    map[entry.phaseNumber] = Math.max(0, Math.round((end - start) / 86400000));
  });
  return map;
}
function getYouTubeEmbedUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    let videoId = null;
    if (u.hostname.includes("youtu.be")) {
      videoId = u.pathname.slice(1);
    } else if (u.hostname.includes("youtube.com")) {
      videoId = u.searchParams.get("v");
      if (!videoId && (u.pathname.startsWith("/embed/") || u.pathname.startsWith("/shorts/"))) videoId = u.pathname.split("/")[2];
    }
    return videoId ? `https://www.youtube.com/embed/${videoId}` : null;
  } catch {
    return null;
  }
}

// ==================================================================
// ==================================================================
// 新しいバージョンのお知らせ
//   公開のたびに画面を勝手に読み込み直すと、日報やチャットを書いている途中の選手が困る。
//   そこで、新しい版が出たら「更新する」ボタンを出し、押したときだけ読み込み直す。
//   ・アプリを30分以上使っていなかった（裏に回っていた）ときは、戻ってきたときに自動で更新する
//     （書きかけの日報・チャットは端末に下書きとして残るので消えない）
//   ・確認は /version.json（ビルドごとに変わる）を見るだけ。開発サーバーでは行わない。
// ==================================================================
const COACH_REFRESH_INTERVAL = 60 * 1000;
const UPDATE_CHECK_INTERVAL = 30 * 60 * 1000;

// ホーム画面のアイコンに、未読・要対応の数を付ける（対応している端末だけ。アプリが動いている間に更新される）
function setIconBadge(count) {
  try {
    if (count > 0) navigator.setAppBadge?.(count);
    else navigator.clearAppBadge?.();
  } catch {
    // 対応していない端末では何もしない
  }
}
const AUTO_RELOAD_AFTER_HIDDEN = 30 * 60 * 1000;

async function fetchLatestBuild() {
  const res = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) return null;
  const data = await res.json();
  return typeof data?.build === "string" ? data.build : null;
}

function UpdateNotice() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!import.meta.env.PROD) return undefined;
    let hiddenAt = null;
    let latestKnown = false;
    const check = async () => {
      try {
        const latest = await fetchLatestBuild();
        latestKnown = Boolean(latest && latest !== __BUILD_ID__);
        if (latestKnown) setAvailable(true);
      } catch {
        // 圏外などでは何もしない
      }
      return latestKnown;
    };
    const onVisibility = async () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      const longAway = hiddenAt && Date.now() - hiddenAt >= AUTO_RELOAD_AFTER_HIDDEN;
      hiddenAt = null;
      if ((await check()) && longAway) window.location.reload();
    };
    check();
    const timer = setInterval(check, UPDATE_CHECK_INTERVAL);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  if (!available) return null;
  return (
    <div
      role="status"
      className="fixed z-40 left-3 right-3 bottom-[calc(72px+env(safe-area-inset-bottom,0px))] lg:bottom-4 sm:left-auto sm:right-4 sm:w-80 bg-slate-900 text-white rounded-xl shadow-lg px-4 py-3 flex items-center gap-3 print:hidden"
    >
      <p className="text-xs flex-1 leading-snug">
        新しいバージョンがあります。日報・チャットの書きかけは消えません。
      </p>
      <button
        onClick={() => window.location.reload()}
        className="shrink-0 px-3 py-2 rounded-lg bg-blue-500 text-white text-xs font-bold"
      >
        更新する
      </button>
    </div>
  );
}

export default function App() {
  return (
    <>
      <RehabApp />
      <UpdateNotice />
      <DialogHost />
    </>
  );
}

function RehabApp() {
  // この端末に保存された組織ログインがあれば、それで始める。
  // v14 以前に保存されたもの（サーバー側のログイン状態がない）は使わず、ログインし直してもらう。
  const [org, setOrgState] = useState(() =>
    hasAuthSession() && currentAuth()?.isAnonymous ? readSession(ORG_SESSION_KEY) : null
  ); // { id, name, asAdmin? } | null。asAdmin：管理者画面から入った（v15.62）。端末には保存しない
  const setOrg = (next) => {
    writeSession(ORG_SESSION_KEY, next && !next.asAdmin ? { id: next.id, name: next.name } : null);
    setOrgState(next);
  };

  // 最初の描画で登録した処理（ログイン切れの検知）からも、いまの状態を見られるように
  const asAdminRef = React.useRef(false);
  asAdminRef.current = Boolean(org?.asAdmin);

  // 招待リンクで開かれたとき（読み取ったらアドレス欄からは消える）
  const [invite, setInvite] = useState(() => readInviteFromUrl());
  // v53：組織作成用リンクで開かれたとき
  const [signupCode, setSignupCode] = useState(() => readSignupCodeFromUrl());
  useEffect(() => {
    clearInviteFromUrl();
  }, []);

  // 'player' | 'coach' | 'coach-login' | 'coach-restoring'（指導者の端末で、ログイン中かをサーバーに確かめている間）
  const [mode, setMode] = useState(() => (readLoginKind() === "staff" ? "coach-restoring" : "player"));
  const [staffMe, setStaffMe] = useState(null); // ログイン中の指導者 { id, name, role }
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [coachAuthed, setCoachAuthed] = useState(false);

  const [masterProtocols, setMasterProtocols] = useState([]);
  const [slots, setSlots] = useState([]);
  const [playerDirectory, setPlayerDirectory] = useState([]);
  const [phaseMenus, setPhaseMenus] = useState([]);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);

  const [coachPlayers, setCoachPlayers] = useState([]);
  const [coachLoading, setCoachLoading] = useState(false);

  const [myPlayer, setMyPlayer] = useState(null);
  // v54：チームの種類（育成／一般）。列がない DB・読めないときは一般
  const [teamKind, setTeamKind] = useState({ teamType: "general", guardianEnabled: false });
  const loadTeamKind = async (orgId) => {
    try {
      const rows = await sbSelect("organizations", `?id=eq.${encodeURIComponent(orgId)}&select=team_type,guardian_enabled`);
      const r = rows?.[0];
      setTeamKind({ teamType: r?.team_type === "youth" ? "youth" : "general", guardianEnabled: Boolean(r?.guardian_enabled) });
    } catch {
      setTeamKind({ teamType: "general", guardianEnabled: false });
    }
  };
  // v54：保護者の画面（招待リンク #family=… で開かれたとき、または保護者として登録済みの端末）
  const [familyCode, setFamilyCode] = useState(() => readFamilyCodeFromUrl());
  const [guardianMode, setGuardianMode] = useState(() => Boolean(readFamilyCodeFromUrl()) || (!readSession(ORG_SESSION_KEY) && hasGuardianSession()));
  useEffect(() => {
    clearFamilyFromUrl();
  }, []);
  // コンディションの設定（v47。表がない DB・読めないときは控えの値）
  const [conditionRow, setConditionRow] = useState(null);
  const conditionSettings = useMemo(() => normalizeConditionSettings(conditionRow), [conditionRow]);
  const loadConditionSettings = async (orgId) => {
    try {
      const rows = await sbSelect("org_condition_settings", `?org_id=eq.${encodeURIComponent(orgId)}&select=*`);
      setConditionRow(rows?.[0] || null);
    } catch {
      setConditionRow(null);
    }
  };

  const loadPublicData = async (orgId) => {
    setLoading(true);
    setLoadError(null);
    try {
      const [orgRows, protocolRows, slotRows, dirRows, menuRows] = await Promise.all([
        sbSelect("organizations", `?id=eq.${encodeURIComponent(orgId)}&select=id,name`),
        sbSelect("protocols", `?org_id=eq.${encodeURIComponent(orgId)}&select=*&order=name.asc`),
        sbSelect("slots", `?org_id=eq.${encodeURIComponent(orgId)}&select=*&order=datetime.asc`),
        sbSelect(
          "player_directory",
          `?org_id=eq.${encodeURIComponent(orgId)}&select=id,name&order=name.asc`
        ),
        sbSelect(
          "phase_menus",
          `?org_id=eq.${encodeURIComponent(orgId)}&select=*&order=phase_number.asc`
        ),
      ]);
      // この端末に保存されていた組織が、管理者によって削除されている場合は
      // 保存を消してログイン画面に戻す
      // （パスワードの変更で入り直しになった場合も、RLS により空になるのでここに来る）
      // （この端末の匿名ユーザーは、どの組織のメンバーでもなくなっているので、そのまま使い回す）
      if (!orgRows.length) {
        handleSwitchOrg({ skipServer: true });
        return;
      }
      setMasterProtocols(protocolRows.map(normalizeProtocol));
      setSlots(liveSlots(slotRows));
      setPlayerDirectory(dirRows);
      setPhaseMenus(menuRows.map(normalizeMenu));
      loadConditionSettings(orgId);
      loadTeamKind(orgId);
    } catch (err) {
      setLoadError(errText(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (org) loadPublicData(org.id);
  }, [org?.id]);

  // 開くたびにログインの期限（30日）を延ばす。使い続けている限りログインし直しは不要
  useEffect(() => {
    if (!org || org.asAdmin) return;
    sbRpc("org_renew", { p_org_id: org.id })
      .then((ok) => {
        if (ok === false) handleSwitchOrg({ skipServer: true }); // 期限切れ・パスワード変更
        else writeSession(ORG_SESSION_KEY, { id: org.id, name: org.name });
      })
      .catch(() => {
        // 通信できないときなどは、そのまま使う
      });
  }, [org?.id]);

  // 管理者として入っているとき（v15.62）：選手の一覧を読み、開いている間だけ期限（12時間）を延ばす。
  // 期限切れ・別のタブでほかの組織に入ったときは、組織の一覧に戻す（空の一覧を見せない）
  useEffect(() => {
    if (!org?.asAdmin) return undefined;
    loadCoachPlayers();
    const renew = () => {
      if (document.visibilityState !== "visible") return;
      sbRpc("org_renew", { p_org_id: org.id })
        .then((ok) => {
          if (ok === false) handleSwitchOrg({ skipServer: true });
        })
        .catch(() => {});
    };
    const timer = setInterval(renew, 10 * 60 * 1000);
    document.addEventListener("visibilitychange", renew);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", renew);
    };
  }, [org?.id, org?.asAdmin]);

  // 別の組織の招待リンクで開かれたら、いまの組織から抜けて招待先に入る
  useEffect(() => {
    if (!invite || !org) return;
    if (org.id === invite.o) setInvite(null);
    else handleSwitchOrg();
  }, [invite, org?.id]);

  // ログインの有効期限が切れて更新もできなかったら、ログイン画面に戻す
  useEffect(() => {
    const onLost = () => handleSwitchOrg({ skipServer: true });
    window.addEventListener(AUTH_LOST_EVENT, onLost);
    return () => window.removeEventListener(AUTH_LOST_EVENT, onLost);
  }, []);

  // silent：画面を切り替えずに、裏で最新の状態に更新する（新着のチャット・面談の申し込み・予約を拾う）
  const loadCoachPlayers = async ({ silent = false } = {}) => {
    if (!org) return;
    if (!silent) setCoachLoading(true);
    try {
      const rows = await sbSelect(
        "players",
        `?org_id=eq.${encodeURIComponent(org.id)}&select=${PLAYER_FIELDS}${PLAYER_EMBED_ORDER}&order=name.asc`
      );
      let alertRows = [];
      try {
        const since = new Date(Date.now() - 21 * 86400000).toISOString();
        alertRows = await sbSelect("condition_alerts", `?created_at=gte.${encodeURIComponent(since)}&select=*&order=created_at.asc`);
      } catch {
        alertRows = []; // 表がない DB では基準の印を出さない
      }
      setCoachPlayers(rows.map((r) => ({ ...normalizePlayer(r), alerts: alertRows.filter((a) => a.player_id === r.id) })));
      if (silent) {
        const slotRows = await sbSelect("slots", `?org_id=eq.${encodeURIComponent(org.id)}&select=*&order=datetime.asc`);
        setSlots(liveSlots(slotRows));
      }
    } catch (err) {
      if (!silent) setLoadError(errText(err));
    } finally {
      if (!silent) setCoachLoading(false);
    }
  };

  // 指導者モードを開いている間は、1分ごと（と、画面に戻ったとき）に新着を確認する
  useEffect(() => {
    if (mode !== "coach" || !coachAuthed || !org) return undefined;
    const refresh = () => {
      if (document.visibilityState === "visible") loadCoachPlayers({ silent: true });
    };
    const timer = setInterval(refresh, COACH_REFRESH_INTERVAL);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [mode, coachAuthed, org?.id]);

  const handleSwitchMode = (target) => {
    if (target === "coach" && !coachAuthed) {
      setMode(readLoginKind() === "staff" ? "coach-restoring" : "coach-login");
      return;
    }
    setMode(target);
  };

  const handleCoachAuthed = async (me) => {
    setStaffMe(me);
    setStaffRole(me.role);
    setCoachAuthed(true);
    setMode("coach");
    await loadCoachPlayers();
  };

  // 指導者の端末：開いたら、サーバーでログイン中かを確かめて、そのまま自分の役職の画面にする（v15.64）
  useEffect(() => {
    if (mode !== "coach-restoring" || !org || restoreFailed) return undefined;
    let active = true;
    sbRpc("staff_me", { p_org_id: org.id })
      .then((me) => {
        if (!active) return;
        if (me?.id) handleCoachAuthed(me);
        else {
          writeLoginKind(null); // ログアウト済み・登録が消された・共通パスワードが変わった
          setMode("coach-login");
        }
      })
      .catch(() => active && setRestoreFailed(true)); // 通信できないだけなら、ログインの記憶は消さない
    return () => {
      active = false;
    };
  }, [mode, org?.id, restoreFailed]);

  const handleStaffLogout = async () => {
    disablePush(sbRpc, "coach").catch(() => {});
    try {
      await sbRpc("staff_logout", { p_org_id: org.id });
    } catch (err) {
      showMessage("ログアウトできませんでした", { body: errText(err) });
      return;
    }
    writeLoginKind(null);
    setStaffMe(null);
    setCoachAuthed(false);
    setCoachPlayers([]);
    setMode("coach-login");
  };

  // 組織から抜ける。
  //   ・サーバー側のメンバー記録を消す。この端末の匿名ユーザーは次のログインで使い回す
  //     （匿名サインインは同じ回線から1時間30回までなので、作り直しを減らす）
  //   ・メンバー記録を消せなかったときは、匿名ユーザーごと破棄する
  //     （共用端末で、次に使う人に前の組織の権限が残らないように）
  const handleSwitchOrg = ({ skipServer = false } = {}) => {
    if (asAdminRef.current) {
      // 管理者のログインと、この端末の通知の登録には触らない（leaveAdminOrg が組織から抜ける）
    } else if (!skipServer && org) {
      // この端末の通知の登録を消してから、組織を抜ける（別の組織に入り直した端末へ通知が行かないように）
      disablePush(sbRpc)
        .catch(() => {})
        .then(() => sbRpc("org_leave", { p_org_id: org.id }))
        .catch(() => signOut());
    } else {
      disablePush(sbRpc).catch(() => {});
    }
    setOrg(null);
    writeSession(PLAYER_SESSION_KEY, null); // 端末に保存した選手ログインも消す
    writeLoginKind(null);
    setMode("player");
    setStaffMe(null);
    setRestoreFailed(false);
    setCoachAuthed(false);
    setCoachPlayers([]);
    setMyPlayer(null);
    setMasterProtocols([]);
    setSlots([]);
    setPlayerDirectory([]);
    setPhaseMenus([]);
    setTeamKind({ teamType: "general", guardianEnabled: false });
  };

  // 管理者画面の組織一覧から、その組織の指導者画面に入る（v15.62）
  const enterOrgAsAdmin = (next) => {
    setInvite(null);
    setCoachAuthed(true);
    setMode("coach");
    setOrg({ id: next.id, name: next.name, asAdmin: true });
  };
  // 組織から抜けて、管理者画面に戻る（管理者のログインはそのまま）
  const leaveAdminOrg = async () => {
    // 抜けられなくても、12時間で切れる・ほかの組織に入ると消える
    await sbRpc("org_leave", { p_org_id: org.id }).catch(() => {});
    handleSwitchOrg({ skipServer: true });
  };

  if (guardianMode) {
    return (
      <GuardianApp
        initialCode={familyCode}
        onExit={() => {
          setFamilyCode(null);
          setGuardianMode(false);
        }}
      />
    );
  }

  if (signupCode) {
    return (
      <OrgSignup
        code={signupCode}
        onCancel={() => {
          clearSignupFromUrl();
          setSignupCode(null);
        }}
        onDone={(next) => {
          clearSignupFromUrl();
          setSignupCode(null);
          if (org) handleSwitchOrg({ skipServer: true });
          setInvite(null);
          setOrg(next);
        }}
      />
    );
  }

  if (!org) {
    return (
      <OrgLogin
        invite={invite}
        onAuthed={(next) => {
          setInvite(null);
          setMode(readLoginKind() === "staff" ? "coach-restoring" : "player"); // 引き継ぎコードで指導者として入ったとき
          setOrg(next);
        }}
        onEnterOrg={enterOrgAsAdmin}
        onGuardian={() => setGuardianMode(true)}
      />
    );
  }

  return (
    <ConditionSettingsContext.Provider value={{ ...conditionSettings, reload: () => loadConditionSettings(org.id), setRow: setConditionRow }}>
    <TeamKindContext.Provider value={teamKind}>
    <div className="min-h-screen bg-slate-100 flex flex-col print:bg-white print:block">
      <header className="bg-slate-900 text-white sticky top-0 z-20 shadow-md print:hidden safe-top safe-x">
        <div className="max-w-6xl lg:max-w-none mx-auto flex items-center justify-between gap-2 px-3 sm:px-4 lg:px-6 pb-3">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <Flame className="text-orange-400 shrink-0" size={22} />
            <span className="font-bold tracking-tight text-lg whitespace-nowrap">
              RE:SPRINT{" "}
              <span className="hidden sm:inline text-slate-400 font-normal text-sm">Rehab Progress</span>
            </span>
            <span className="hidden sm:flex items-center gap-1 ml-2 text-xs text-slate-400 border-l border-slate-700 pl-3">
              <Building2 size={12} /> {org.name}
            </span>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            {loadError && (
              <span className="hidden sm:inline text-xs text-red-300 max-w-[160px] truncate" title={loadError}>
                同期エラー
              </span>
            )}
            {loading && <Loader2 size={16} className="animate-spin text-slate-400" />}
            {org.asAdmin ? (
              <button
                onClick={leaveAdminOrg}
                className="px-3 min-h-[36px] py-1.5 rounded-full bg-slate-800 text-slate-200 hover:text-white text-xs sm:text-sm font-medium whitespace-nowrap flex items-center gap-1.5"
                data-testid="admin-back"
              >
                <Settings size={14} /> 組織の一覧に戻る
              </button>
            ) : (
              <>
                <div className="flex bg-slate-800 rounded-full p-1 gap-1">
                  <button
                    onClick={() => handleSwitchMode("player")}
                    className={`px-3 sm:px-4 min-h-[36px] py-1.5 rounded-full text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
                      mode === "player" ? "bg-blue-600 text-white" : "text-slate-300 hover:text-white"
                    }`}
                  >
                    選手
                  </button>
                  <button
                    onClick={() => handleSwitchMode("coach")}
                    className={`px-3 sm:px-4 min-h-[36px] py-1.5 rounded-full text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
                      mode !== "player"
                        ? "bg-blue-600 text-white"
                        : "text-slate-300 hover:text-white"
                    }`}
                  >
                    指導者
                  </button>
                </div>
                <button
                  onClick={() => handleSwitchOrg()}
                  className="p-2.5 -mr-2 rounded-full text-slate-400 hover:text-white hover:bg-slate-800 flex items-center"
                  title="別の組織に切り替える"
                  aria-label="ログアウトして別の組織に切り替える"
                >
                  <LogOut size={16} />
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {loadError && (
        <div className="bg-red-50 border-b border-red-200 text-red-600 text-xs px-4 py-2 flex items-center justify-between print:hidden">
          <span>データの取得に失敗しました: {loadError}</span>
          <button onClick={() => loadPublicData(org.id)} className="font-bold underline shrink-0 ml-3">
            再試行
          </button>
        </div>
      )}

      <main className="flex-1 safe-bottom safe-x">
        {loading && (
          <div className="flex flex-col items-center justify-center py-24 text-slate-400 gap-2">
            <Loader2 className="animate-spin" size={24} />
            <p className="text-sm">読み込み中</p>
          </div>
        )}

        {!loading && mode === "coach-login" && (
          <StaffLogin orgId={org.id} onAuthed={handleCoachAuthed} onCancel={() => setMode("player")} />
        )}

        {!loading && mode === "coach-restoring" && (
          <div className="max-w-sm mx-auto mt-24 px-4 text-center">
            {restoreFailed ? (
              <>
                <p className="text-sm text-slate-600">通信できませんでした。電波のよいところで、もう一度お試しください。</p>
                <button
                  onClick={() => setRestoreFailed(false)}
                  className="mt-4 w-full py-3 rounded-lg bg-blue-600 text-white font-bold text-sm"
                >
                  もう一度試す
                </button>
              </>
            ) : (
              <Loader2 className="animate-spin text-slate-400 mx-auto" size={24} />
            )}
          </div>
        )}

        {!loading && mode === "coach" && coachAuthed && <StaffRoleBar orgId={org.id} me={staffMe} adminOrgName={org.asAdmin ? org.name : null} />}
        {!loading && mode === "coach" && coachAuthed && (
          <CoachDashboard
            orgId={org.id}
            asAdmin={Boolean(org.asAdmin)}
            onStaffLogout={handleStaffLogout}
            masterProtocols={masterProtocols}
            setMasterProtocols={setMasterProtocols}
            coachPlayers={coachPlayers}
            setCoachPlayers={setCoachPlayers}
            coachLoading={coachLoading}
            slots={slots}
            setSlots={setSlots}
            phaseMenus={phaseMenus}
            setPhaseMenus={setPhaseMenus}
          />
        )}

        {!loading && mode === "player" && (
          <PlayerMode
            orgId={org.id}
            masterProtocols={masterProtocols}
            playerDirectory={playerDirectory}
            setPlayerDirectory={setPlayerDirectory}
            slots={slots}
            setSlots={setSlots}
            phaseMenus={phaseMenus}
            myPlayer={myPlayer}
            setMyPlayer={setMyPlayer}
          />
        )}
      </main>
    </div>
    </TeamKindContext.Provider>
    </ConditionSettingsContext.Provider>
  );
}

// ==================================================================
// 組織（テナント）ログインと管理者
//
//   どちらも権限の確認はサーバー（DB の関数と RLS）で行う。
//   画面側のチェックは入力ミスを早めに知らせるためだけのもの。
//
//   ・組織ログイン：org_login(組織ID, パスワード) が照合し、
//     成功するとこの端末の利用者が組織のメンバーになる。
//   ・管理者：Supabase Auth のメールアドレスとパスワードでログインし、
//     所有者が app_admins に登録した人だけが組織を追加・管理できる。
//     画面から自分を管理者にする手段はない（supabase_setup_admin.sql を参照）。
// ==================================================================
const ORG_ID_PATTERN = /^[A-Za-z0-9_-]{2,40}$/;
const ORG_PASSWORD_MIN = 8;

// 組織パスワードは、v13 と同じく JavaScript の trim() で前後の空白を除いてから送る。
// （DB の trim() は半角スペースしか除かないため、全角スペースや改行が残ると
//   v13 で設定したパスワードと一致しなくなる）
const normalizeOrgPassword = (pw) => String(pw ?? "").trim();

// 管理者ログインは隠し入口にする（管理者は所有者1人だけのため）。
//   ・ログイン画面のアイコンを5回続けてタップする
//   ・または、アドレスの末尾に #admin を付けて開く
//   権限の確認はサーバー側（admin_whoami）なので、入口を隠すのは画面を簡単にするためだけ。
const ADMIN_TAPS = 5;
function isAdminHash() {
  return typeof window !== "undefined" && window.location.hash === "#admin";
}

// ログイン画面の外枠（組織ログインと管理者で共通）。
// 中で定義すると入力のたびにフォーカスが外れるので、モジュールレベルに置く。
function LoginShell({ mode, onChangeMode, children }) {
  const taps = React.useRef({ n: 0, t: 0 });
  const handleLogoTap = () => {
    if (mode === "admin") return;
    const now = Date.now();
    taps.current = now - taps.current.t < 800 ? { n: taps.current.n + 1, t: now } : { n: 1, t: now };
    if (taps.current.n >= ADMIN_TAPS) {
      taps.current = { n: 0, t: 0 };
      onChangeMode("admin");
    }
  };
  return (
    <div className="min-h-screen bg-slate-100 flex items-center justify-center px-4 py-8 safe-top safe-bottom safe-x">
      <div className="max-w-sm w-full bg-white rounded-2xl shadow-lg p-6 sm:p-8 border border-slate-200">
        <div className="flex flex-col items-center gap-3 mb-5">
          <div
            onClick={handleLogoTap}
            className={`w-14 h-14 rounded-full flex items-center justify-center select-none ${
              mode === "admin" ? "bg-slate-800" : "bg-blue-50"
            }`}
          >
            {mode === "admin" ? (
              <Settings className="text-white" size={24} />
            ) : (
              <Building2 className="text-blue-600" size={26} />
            )}
          </div>
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-1.5">
            <Flame className="text-orange-400" size={18} /> RE:SPRINT
          </h2>
          {mode === "admin" && <p className="text-xs font-bold text-slate-500">管理者ログイン</p>}
        </div>
        {children}
        {mode === "admin" && (
          <button
            type="button"
            onClick={() => onChangeMode("org")}
            className="w-full mt-3 py-2 text-xs text-slate-400 hover:text-slate-600 underline"
          >
            組織ログインに戻る
          </button>
        )}
      </div>
    </div>
  );
}

function AdminLogin({ onChangeMode, onAuthed }) {
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const handleLogin = async () => {
    setError(null);
    if (!email.trim() || !pw) {
      setError("メールアドレスとパスワードを入力してください。");
      return;
    }
    setBusy(true);
    try {
      await signInWithPassword(email, pw);
      const isAdmin = await sbRpc("admin_whoami");
      if (isAdmin !== true) {
        await signOut();
        setError("このアカウントは管理者として登録されていません。");
        return;
      }
      setPw("");
      onAuthed();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <LoginShell mode="admin" onChangeMode={onChangeMode}>
      <label className="text-xs text-slate-500">メールアドレス</label>
      <input
        type="email"
        autoComplete="username"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className="w-full border border-slate-300 rounded-lg px-4 py-2.5 mt-1 mb-3 focus:outline-none focus:ring-2 focus:ring-slate-500"
        autoFocus
      />
      <label className="text-xs text-slate-500">パスワード</label>
      <input
        type="password"
        autoComplete="current-password"
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        onKeyDown={(e) => isEnterKey(e) && handleLogin()}
        className="w-full border border-slate-300 rounded-lg px-4 py-2.5 mt-1 mb-3 focus:outline-none focus:ring-2 focus:ring-slate-500"
      />
      {error && <p className="text-red-500 text-sm mb-2 text-center">{error}</p>}
      <button
        onClick={handleLogin}
        disabled={busy}
        className="w-full py-2.5 rounded-lg bg-slate-800 text-white text-sm font-bold hover:bg-slate-700 disabled:bg-slate-300 flex items-center justify-center gap-2"
      >
        {busy && <Loader2 size={14} className="animate-spin" />}
        {busy ? "確認中..." : "管理者としてログイン"}
      </button>
    </LoginShell>
  );
}

// 招待リンクの表示（コピー・共有）
function InviteLinkCard({ invite, onClose, title, note, shareText }) {
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const message = shareText || `RE:SPRINT「${invite.name}」への招待です。\nこのリンクを開くとログインできます。\n${invite.link}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(invite.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      askText("このリンクをコピーしてください", { initial: invite.link, readOnly: true });
    }
  };

  const share = async () => {
    try {
      await navigator.share({ title: `RE:SPRINT ${invite.name}`, text: message });
    } catch {
      // 共有をやめたときなど
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-blue-200 p-5 shadow-sm">
      <div className="flex items-start justify-between gap-2 mb-2">
        <p className="text-sm font-bold text-slate-700 flex items-center gap-1.5">
          <LinkIcon size={16} className="text-blue-600" /> {title || `「${invite.name}」の招待リンク`}
        </p>
        {onClose && (
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 p-2.5 -m-2" aria-label="閉じる">
            <X size={16} />
          </button>
        )}
      </div>
      <p className="text-[11px] text-slate-500 leading-relaxed mb-2">
        {note || (
          <>
            このリンクを LINE などでメンバーに送ってください。開くだけでこの組織にログインできます。
            リンクにはパスワードが含まれるので、メンバー以外には渡さないでください。
            パスワードを変更すると、このリンクは使えなくなります。
          </>
        )}
      </p>
      <p className="text-[11px] font-mono break-all bg-slate-50 border border-slate-200 rounded-lg p-2 mb-3 select-all">
        {invite.link}
      </p>
      <div className="flex gap-2">
        <button
          onClick={copy}
          className="flex-1 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700"
        >
          {copied ? "コピーしました" : "リンクをコピー"}
        </button>
        {canShare && (
          <button
            onClick={share}
            className="flex-1 py-2 rounded-lg border border-blue-600 text-blue-700 text-sm font-medium hover:bg-blue-50"
          >
            LINE などで送る
          </button>
        )}
      </div>
    </div>
  );
}

// v53：組織作成用リンク（管理者画面）。発行・一覧・取り消し
const SIGNUP_LINK_DAYS = 7;
function signupLinkShareText(link) {
  return `RE:SPRINT の組織作成用リンクです。\nこのリンクを開いて、チーム名とパスワードを決めると、チームの組織ができます（1回だけ使えます）。\n${link}`;
}
function SignupLinksCard({ onChanged }) {
  const [links, setLinks] = useState(null);
  const [created, setCreated] = useState(null); // { link, note }
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [showAll, setShowAll] = useState(false);

  const load = async () => {
    try {
      const rows = await sbRpc("admin_signup_link_list");
      setLinks(Array.isArray(rows) ? rows : []);
    } catch {
      setLinks(null); // 関数がない DB では出さない
    }
  };
  useEffect(() => {
    load();
  }, []);

  const issue = async () => {
    setError(null);
    setBusy(true);
    try {
      const r = await sbRpc("admin_signup_link_create", { p_note: note.trim() || null, p_days: SIGNUP_LINK_DAYS });
      setCreated({ link: makeSignupLink(r.code), note: r.note || "" });
      setNote("");
      await load();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (row) => {
    const sure = await askConfirm("このリンクを取り消しますか？", {
      body: "取り消すと、このリンクからは組織を作れなくなります。",
      okLabel: "取り消す",
      danger: true,
    });
    if (!sure) return;
    try {
      await sbRpc("admin_signup_link_revoke", { p_code: row.code });
      if (created?.link === makeSignupLink(row.code)) setCreated(null);
      await load();
    } catch (err) {
      setError(errText(err));
    }
  };

  if (links === null) return null;
  const now = Date.now();
  const statusOf = (l) =>
    l.used_at ? "used" : new Date(l.expires_at).getTime() < now ? "expired" : "open";
  const visible = showAll ? links : links.filter((l) => statusOf(l) === "open" || (l.used_at && now - new Date(l.used_at).getTime() < 30 * 86400000));

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm" data-testid="signup-links">
      <p className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
        <LinkIcon size={16} className="text-blue-600" /> 組織作成用リンク
      </p>
      {created && (
        <div className="mb-3">
          <InviteLinkCard
            invite={{ name: created.note || "組織作成", link: created.link }}
            title={created.note ? `「${created.note}」用の組織作成用リンク` : "組織作成用リンク"}
            note={`チームの代表の方に送ってください。開くとチーム名・組織ID・パスワードを決めて組織を作れます。1回だけ・${SIGNUP_LINK_DAYS}日間使えます。`}
            shareText={signupLinkShareText(created.link)}
            onClose={() => setCreated(null)}
          />
        </div>
      )}
      <label className="text-xs text-slate-500">メモ（どのチーム向けか）</label>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="例：〇〇FC"
        maxLength={100}
        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
      />
      {error && <p className="text-xs text-red-600 mb-2">{error}</p>}
      <button
        onClick={issue}
        disabled={busy}
        className="w-full py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 disabled:bg-slate-300 flex items-center justify-center gap-2"
      >
        {busy && <Loader2 size={14} className="animate-spin" />}
        リンクを発行する
      </button>
      {links.length > 0 && (
        <ul className="mt-4 divide-y divide-slate-100">
          {visible.map((l) => {
            const st = statusOf(l);
            return (
              <li key={l.code} className="py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-700 break-words">{l.note || "メモなし"}</p>
                  <p className="text-[10px] text-slate-400">
                    {st === "used"
                      ? `${formatDateTimeJa(l.used_at)}に「${l.used_org_name || l.used_org_id || "削除された組織"}」が作成`
                      : st === "expired"
                        ? `期限切れ（${formatDateTimeJa(l.expires_at)}まで）`
                        : `${formatDateTimeJa(l.expires_at)}まで使えます`}
                  </p>
                </div>
                {st === "open" && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => setCreated({ link: makeSignupLink(l.code), note: l.note || "" })}
                      className="text-xs text-blue-700 border border-blue-200 rounded-lg px-2.5 py-2 bg-white"
                    >
                      リンク
                    </button>
                    <button
                      onClick={() => revoke(l)}
                      className="text-xs text-slate-500 border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
                    >
                      取り消す
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {links.length > visible.length && (
        <button onClick={() => setShowAll(true)} className="mt-2 text-xs text-slate-500 underline">
          期限切れも表示する
        </button>
      )}
    </div>
  );
}

// v53：組織作成用リンクを開いたときの画面（チームが自分で組織を作る）
function OrgSignup({ code, onDone, onCancel }) {
  const [check, setCheck] = useState(null); // null=確認中 / { ok, reason }
  const [orgName, setOrgName] = useState("");
  const [orgId, setOrgId] = useState("");
  const [orgPw, setOrgPw] = useState("");
  const [orgPwConfirm, setOrgPwConfirm] = useState("");
  const [coachPw, setCoachPw] = useState("");
  const [coachPwConfirm, setCoachPwConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [made, setMade] = useState(null); // { id, name, link }

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await ensureAnonymousSession();
        const r = await sbRpc("signup_check", { p_code: code });
        if (active) setCheck(r || { ok: false, reason: "not_found" });
      } catch (err) {
        if (active) setCheck({ ok: false, reason: "error", message: errText(err) });
      }
    })();
    return () => {
      active = false;
    };
  }, [code]);

  const submit = async () => {
    setError(null);
    const id = orgId.trim();
    if (!orgName.trim()) return setError("チーム名を入力してください。");
    if (!/^[A-Za-z0-9_-]{2,40}$/.test(id)) return setError("組織IDは半角英数字・ハイフン・アンダースコアで2〜40文字にしてください。");
    if (normalizeOrgPassword(orgPw).length < ORG_PASSWORD_MIN) return setError(`組織パスワードは${ORG_PASSWORD_MIN}文字以上にしてください。`);
    if (orgPw !== orgPwConfirm) return setError("組織パスワード（確認）が一致しません。");
    if (normalizeOrgPassword(coachPw).length < 4) return setError("指導者パスワードは4文字以上にしてください。");
    if (coachPw !== coachPwConfirm) return setError("指導者パスワード（確認）が一致しません。");
    if (normalizeOrgPassword(coachPw) === normalizeOrgPassword(orgPw)) return setError("指導者パスワードは、組織パスワードと別のものにしてください。");
    setBusy(true);
    try {
      const r = await sbRpc("signup_create_org", {
        p_code: code,
        p_id: id,
        p_name: orgName.trim(),
        p_password: normalizeOrgPassword(orgPw),
        p_coach_password: normalizeOrgPassword(coachPw),
      });
      setMade({ id: r.id, name: r.name, link: makeInviteLink(r.id, normalizeOrgPassword(orgPw)) });
      setOrgPw("");
      setOrgPwConfirm("");
      setCoachPw("");
      setCoachPwConfirm("");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const input = "w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-1 mb-3";

  if (made) {
    return (
      <div className="min-h-screen bg-slate-100 px-4 py-8 safe-top safe-bottom safe-x">
        <div className="max-w-sm mx-auto space-y-4" data-testid="signup-done">
          <div className="bg-white rounded-2xl border border-green-200 p-5 shadow-sm text-center">
            <CheckCircle2 size={36} className="text-green-600 mx-auto" />
            <p className="text-base font-bold text-slate-800 mt-2">「{made.name}」を作りました</p>
            <p className="text-xs text-slate-500 mt-1">
              組織ID <span className="font-mono">{made.id}</span>
            </p>
          </div>
          <InviteLinkCard invite={{ name: made.name, link: made.link }} />
          <p className="text-[11px] text-slate-500 leading-relaxed px-1">
            指導者パスワードは指導者にだけ伝えてください。パスワードは忘れないよう控えておいてください。
          </p>
          <button
            onClick={() => onDone({ id: made.id, name: made.name })}
            className="w-full py-3 rounded-xl bg-blue-600 text-white text-base font-bold hover:bg-blue-700"
          >
            アプリを始める
          </button>
        </div>
      </div>
    );
  }

  return (
    <LoginShell mode="org" onChangeMode={() => {}}>
      <div data-testid="org-signup">
        <p className="text-sm font-bold text-slate-700 text-center mb-4">チームの組織を作る</p>
        {check === null && (
          <p className="text-sm text-slate-400 flex items-center justify-center gap-2 py-6">
            <Loader2 size={14} className="animate-spin" /> 確認中...
          </p>
        )}
        {check && !check.ok && (
          <div className="text-center py-2">
            <p className="text-sm text-red-600 mb-4">
              {check.reason === "used"
                ? "このリンクはすでに使われています。"
                : check.reason === "expired"
                  ? "このリンクは期限が切れています。"
                  : check.message || "このリンクは使えません。"}
              発行した人に新しいリンクをもらってください。
            </p>
            <button onClick={onCancel} className="text-xs text-slate-500 underline py-2">
              ログイン画面へ
            </button>
          </div>
        )}
        {check?.ok && (
          <>
            <label className="text-xs text-slate-500">チーム名（画面に表示されます）</label>
            <input value={orgName} onChange={(e) => setOrgName(e.target.value)} maxLength={100} placeholder="例：〇〇FC" className={input} />
            <label className="text-xs text-slate-500">組織ID（ログインに使います・あとから変更できません）</label>
            <input
              value={orgId}
              onChange={(e) => setOrgId(e.target.value)}
              placeholder="例：maru-fc"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={40}
              className={`${input} font-mono`}
            />
            <label className="text-xs text-slate-500">組織パスワード（メンバー全員が使います）</label>
            <input type="password" autoComplete="new-password" value={orgPw} onChange={(e) => setOrgPw(e.target.value)} placeholder={`${ORG_PASSWORD_MIN}文字以上`} className={input} />
            <input type="password" autoComplete="new-password" value={orgPwConfirm} onChange={(e) => setOrgPwConfirm(e.target.value)} placeholder="もう一度入力" className={`${input} -mt-1`} />
            <label className="text-xs text-slate-500">指導者パスワード（指導者だけが使います）</label>
            <input type="password" autoComplete="new-password" value={coachPw} onChange={(e) => setCoachPw(e.target.value)} placeholder="4文字以上" className={input} />
            <input type="password" autoComplete="new-password" value={coachPwConfirm} onChange={(e) => setCoachPwConfirm(e.target.value)} placeholder="もう一度入力" className={`${input} -mt-1`} />
            {error && <p className="text-red-500 text-sm mb-2 text-center">{error}</p>}
            <button
              onClick={submit}
              disabled={busy}
              className="w-full py-3 rounded-lg bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 disabled:bg-slate-300 flex items-center justify-center gap-2"
            >
              {busy && <Loader2 size={14} className="animate-spin" />}
              {busy ? "作成中..." : "組織を作る"}
            </button>
          </>
        )}
      </div>
    </LoginShell>
  );
}

// 組織の追加・一覧（管理者としてログインしているときだけ表示される）
// 管理者用：組織のID・パスワードの控えを表示する（v24）
//   控えは、v24 以降に設定・変更されたパスワードだけ。それ以前のものは「未記録」になる。
function SecretRow({ label, value, at, mono = true, emptyNote }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // コピーできない環境では、長押しで選択してもらう
    }
  };
  return (
    <div className="flex items-center justify-between gap-2 py-1.5">
      <div className="min-w-0">
        <p className="text-[11px] text-slate-500">
          {label}
          {value && at ? `（${formatDateTimeJa(at)} 設定）` : ""}
        </p>
        {value ? (
          <p className={`text-sm text-slate-800 break-all select-all ${mono ? "font-mono" : ""}`}>{value}</p>
        ) : (
          <p className="text-xs text-orange-600">{emptyNote}</p>
        )}
      </div>
      {value && (
        <button
          onClick={copy}
          className="shrink-0 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-600 hover:bg-slate-50"
        >
          {copied ? "コピーしました" : "コピー"}
        </button>
      )}
    </div>
  );
}

function OrgSecretsPanel({ org, data }) {
  return (
    <div className="mt-2 rounded-lg border border-blue-200 bg-blue-50/50 px-3 py-2 divide-y divide-blue-100">
      <SecretRow label="組織ID" value={org.id} />
      <SecretRow
        label="組織パスワード"
        value={data.password}
        at={data.password_at}
        emptyNote="未記録です。「パスワード変更」で設定し直すと、以後ここに表示されます。"
      />
      <SecretRow
        label="指導者パスワード"
        value={data.coach_password}
        at={data.coach_password_at}
        emptyNote={
          org.has_coach_password
            ? "未記録です。「指導者パスワードをリセット」で設定し直すと、以後ここに表示されます。"
            : "まだ設定されていません。"
        }
      />
      <p className="text-[10px] text-slate-400 pt-1.5">
        管理者だけに表示されます。
      </p>
    </div>
  );
}

function OrgManager({ onBack, onEnterOrg }) {
  const [orgs, setOrgs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [orgId, setOrgId] = useState("");
  const [orgName, setOrgName] = useState("");
  const [orgPw, setOrgPw] = useState("");
  const [orgPwConfirm, setOrgPwConfirm] = useState("");
  const [coachPw, setCoachPw] = useState("");
  const [coachPwConfirm, setCoachPwConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const [invite, setInvite] = useState(null); // { name, link }
  // 組織ごとの「ID・パスワードを確認」の表示（開いたものだけ読み込む。画面を離れると消える）
  const [secrets, setSecrets] = useState({}); // { [orgId]: { password, coach_password, ... } | "loading" }

  const fetchSecrets = (id) => sbRpc("admin_get_org_secrets", { p_id: id });
  const toggleSecrets = async (org) => {
    if (secrets[org.id]) {
      setSecrets((prev) => ({ ...prev, [org.id]: undefined }));
      return;
    }
    setError(null);
    setSecrets((prev) => ({ ...prev, [org.id]: "loading" }));
    try {
      const data = await fetchSecrets(org.id);
      setSecrets((prev) => ({ ...prev, [org.id]: data || {} }));
    } catch (err) {
      setSecrets((prev) => ({ ...prev, [org.id]: undefined }));
      setError(errText(err));
    }
  };
  // パスワードを変えたあとは、開いている表示を閉じる（古い値を見せない）
  const clearSecrets = (id) => setSecrets((prev) => ({ ...prev, [id]: undefined }));

  const load = async () => {
    setLoading(true);
    try {
      const rows = await sbRpc("admin_list_orgs");
      // v54：チームの種類（関数がない DB では出さない）
      let kinds = null;
      try {
        kinds = await sbRpc("admin_org_kinds");
      } catch {
        kinds = null;
      }
      const byId = Object.fromEntries((kinds || []).map((k) => [k.id, k]));
      setOrgs((rows || []).map((o) => (kinds ? { ...o, team_type: byId[o.id]?.team_type || "general", guardian_enabled: Boolean(byId[o.id]?.guardian_enabled) } : o)));
    } catch (err) {
      setError(errText(err));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  // v54：チームの種類（一般 ⇔ 育成）。育成にすると保護者も使う
  const toggleTeamType = async (o) => {
    const next = o.team_type === "youth" ? "general" : "youth";
    const ok = await askConfirm(`${o.name} を「${next === "youth" ? "育成（小・中）" : "一般"}」にしますか？`, {
      body: next === "youth" ? "練習ノート・保護者の画面に切り替わります。" : "今までの画面に戻ります。記録は消えません。",
      okLabel: "切り替える",
    });
    if (!ok) return;
    try {
      const res = await sbRpc("admin_set_org_kind", { p_org_id: o.id, p_team_type: next, p_guardian_enabled: null });
      setOrgs((prev) => prev.map((x) => (x.id === o.id ? { ...x, team_type: res.team_type, guardian_enabled: res.guardian_enabled } : x)));
    } catch (err) {
      setError(errText(err));
    }
  };

  const handleCreate = async () => {
    setError(null);
    setDone(null);
    const id = orgId.trim();
    if (!ORG_ID_PATTERN.test(id)) {
      setError("組織IDは半角英数字・ハイフン・アンダースコアで2〜40文字にしてください。");
      return;
    }
    if (!orgName.trim()) {
      setError("組織名を入力してください。");
      return;
    }
    if (orgPw.trim().length < ORG_PASSWORD_MIN) {
      setError(`組織パスワードは${ORG_PASSWORD_MIN}文字以上にしてください。`);
      return;
    }
    if (orgPw !== orgPwConfirm) {
      setError("組織パスワード（確認）が一致しません。");
      return;
    }
    if (coachPw.trim().length < 4) {
      setError("指導者パスワードは4文字以上にしてください（選手が指導者モードに入れないようにするため）。");
      return;
    }
    if (coachPw !== coachPwConfirm) {
      setError("指導者パスワード（確認）が一致しません。");
      return;
    }
    if (normalizeOrgPassword(coachPw) === normalizeOrgPassword(orgPw)) {
      setError("指導者パスワードは、組織パスワードと別のものにしてください。");
      return;
    }
    // 重複の最終確認はサーバー側で行う（ここは早めに知らせるためだけ）
    if (orgs.some((o) => o.id.toLowerCase() === id.toLowerCase())) {
      setError(`組織ID「${id}」はすでに使われています。`);
      return;
    }
    setSaving(true);
    try {
      const row = await sbRpc("admin_create_org", {
        p_id: id,
        p_name: orgName.trim(),
        p_password: normalizeOrgPassword(orgPw),
        p_coach_password: normalizeOrgPassword(coachPw),
      });
      const c = row.copied || {};
      setDone(
        `組織「${row.name}」を追加しました。` +
          (c.protocols
            ? `プロトコル${c.protocols}件・種目メニュー${c.exercises}件を慶應からコピーしました。`
            : "") +
          "下の招待リンクをメンバーに送ってください。指導者パスワードは指導者にだけ伝えてください。"
      );
      setInvite({ name: row.name, link: makeInviteLink(row.id, normalizeOrgPassword(orgPw)) });
      setOrgId("");
      setOrgName("");
      setOrgPw("");
      setOrgPwConfirm("");
      setCoachPw("");
      setCoachPwConfirm("");
      await load();
    } catch (err) {
      setError(`追加できませんでした: ${errText(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleResetPassword = async (org) => {
    setError(null);
    setDone(null);
    const next = await askText(`「${org.name}」の組織パスワードを変更`, {
      body: `${ORG_PASSWORD_MIN}文字以上。変更すると、この組織でログイン中の端末はすべて入り直しになります。`,
      placeholder: "新しい組織パスワード",
      okLabel: "変更する",
    });
    if (next === null) return;
    if (next.trim().length < ORG_PASSWORD_MIN) {
      setError(`パスワードは${ORG_PASSWORD_MIN}文字以上にしてください。`);
      return;
    }
    try {
      await sbRpc("admin_set_org_password", { p_id: org.id, p_password: normalizeOrgPassword(next) });
      setDone(`「${org.name}」のパスワードを変更しました。新しい招待リンクを送ってください。`);
      clearSecrets(org.id);
      setInvite({ name: org.name, link: makeInviteLink(org.id, normalizeOrgPassword(next)) });
      await load();
    } catch (err) {
      setError(errText(err));
    }
  };

  // 指導者パスワードの設定・変更（管理者だけができる）
  const handleSetCoachPassword = async (org) => {
    setError(null);
    setDone(null);
    const next = await askText(`「${org.name}」の指導者パスワード`, {
      body: "4文字以上。今のパスワードが分からなくても上書きできます。指導者にだけ伝えてください。",
      placeholder: "新しい指導者パスワード",
      okLabel: "設定する",
    });
    if (next === null) return;
    if (normalizeOrgPassword(next).length < 4) {
      setError("指導者パスワードは4文字以上にしてください。");
      return;
    }
    try {
      await sbRpc("admin_set_coach_password", { p_id: org.id, p_password: normalizeOrgPassword(next) });
      setDone(`「${org.name}」の指導者パスワードを設定しました。`);
      clearSecrets(org.id);
      await load();
    } catch (err) {
      setError(errText(err));
    }
  };

  // 既存の組織の招待リンクを作る。パスワードの控え（v24）があればそれを使い、なければ入力してもらう
  const handleMakeInvite = async (org) => {
    setError(null);
    try {
      const saved = await fetchSecrets(org.id);
      if (saved?.password) {
        setInvite({ name: org.name, link: makeInviteLink(org.id, saved.password) });
        return;
      }
    } catch {
      // 控えを読めないときは、入力してもらう
    }
    const pw = await askText(`「${org.name}」の組織パスワード`, {
      body: "招待リンクを作るために使います。",
      placeholder: "組織パスワード",
      okLabel: "リンクを作る",
    });
    if (!pw || !normalizeOrgPassword(pw)) return;
    setInvite({ name: org.name, link: makeInviteLink(org.id, normalizeOrgPassword(pw)) });
  };

  // v52：慶應にあって、この組織にまだないプロトコルを追加する（すでにあるプロトコルは書き換えない）
  const handleImportProtocols = async (org) => {
    setError(null);
    setDone(null);
    const sure = await askConfirm(`「${org.name}」に慶應の新しいプロトコルを取り込みますか？`, {
      body: "この組織にまだないプロトコルだけを追加します。すでにあるプロトコルは変わりません。",
      okLabel: "取り込む",
    });
    if (!sure) return;
    try {
      const r = await sbRpc("admin_import_protocols", { p_id: org.id });
      setDone(
        r?.protocols
          ? `「${org.name}」にプロトコル${r.protocols}件・種目メニュー${r.exercises}件を追加しました。`
          : `「${org.name}」には、慶應のプロトコルがすべてそろっています。`
      );
    } catch (err) {
      setError(`取り込めませんでした: ${errText(err)}`);
    }
  };

  // v59：パスワードなしで、その組織の指導者画面に入る
  const [entering, setEntering] = useState(null);
  const handleEnter = async (org) => {
    setError(null);
    setDone(null);
    setEntering(org.id);
    try {
      onEnterOrg(await sbRpc("admin_enter_org", { p_id: org.id }));
    } catch (err) {
      setEntering(null);
      setError(`開けませんでした: ${errText(err)}`);
      window.scrollTo(0, 0);
    }
  };

  const handleDelete = async (org) => {
    setError(null);
    setDone(null);
    const n = org.player_count ?? 0;
    const warn =
      n > 0
        ? `\n\n注意：この組織には ${n}名 の選手が登録されています。削除すると選手データも一緒に消えます。`
        : "";
    const sure = await askConfirm(`組織「${org.name}」を削除しますか？`, {
      body: `${warn.trim() ? warn.trim() + "\n" : ""}この操作は取り消せません。`,
      okLabel: "削除する",
      danger: true,
    });
    if (!sure) return;
    try {
      await sbRpc("admin_delete_org", { p_id: org.id });
      setDone(`組織「${org.name}」を削除しました。`);
      await load();
    } catch (err) {
      setError(`削除できませんでした: ${errText(err)}`);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-8 safe-top safe-bottom safe-x">
      <div className="max-w-2xl mx-auto space-y-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
            <Settings size={20} className="text-slate-600" /> 組織の管理
          </h2>
          <button
            onClick={onBack}
            className="text-xs text-slate-500 hover:text-slate-700 underline flex items-center gap-1 shrink-0"
          >
            <LogOut size={12} /> 管理者をログアウト
          </button>
        </div>

        {error && (
          <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            {error}
          </p>
        )}
        {done && (
          <p className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-lg px-3 py-2">
            {done}
          </p>
        )}
        {invite && <InviteLinkCard invite={invite} onClose={() => setInvite(null)} />}

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <p className="text-sm font-bold text-slate-700 mb-3">
            登録済みの組織（{orgs.length}）
          </p>
          {loading ? (
            <p className="text-sm text-slate-400 flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" /> 読み込み中...
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {orgs.map((o) => (
                <li key={o.id} className="py-3">
                 <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-800 break-words">{o.name}</p>
                    <p className="text-[11px] text-slate-400 font-mono break-all">{o.id}</p>
                    <p className="text-[10px] text-slate-400">選手 {o.player_count ?? 0}名</p>
                    {!o.has_password && (
                      <p className="text-[10px] text-orange-600">パスワード未設定（ログインできません）</p>
                    )}
                    {o.has_coach_password === false && (
                      <p className="text-[10px] text-orange-600">指導者パスワード未設定（指導者モードに入れません）</p>
                    )}
                    {o.has_coach_password && o.coach_password_updated_at && (
                      <p
                        className={`text-[10px] ${
                          o.coach_password_changed_by === "coach" ? "text-orange-600 font-bold" : "text-slate-400"
                        }`}
                      >
                        指導者パスワード：{formatDateTimeJa(o.coach_password_updated_at)}に
                        {o.coach_password_changed_by === "coach" ? "指導者が変更" : o.coach_password_changed_by === "admin" ? "管理者が設定" : "設定"}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 sm:justify-end sm:max-w-[60%]">
                    {o.team_type && (
                      <button
                        onClick={() => toggleTeamType(o)}
                        className={`text-xs font-bold rounded-lg px-2.5 py-2 border ${
                          o.team_type === "youth" ? "border-green-300 bg-green-50 text-green-700" : "border-slate-200 bg-white text-slate-600"
                        }`}
                        data-testid={`org-kind-${o.id}`}
                      >
                        {o.team_type === "youth" ? "育成（小・中）" : "一般"}
                      </button>
                    )}
                    <button
                      onClick={() => toggleSecrets(o)}
                      className="text-xs font-bold text-blue-700 border border-blue-200 rounded-lg px-2.5 py-2 bg-blue-50"
                    >
                      {secrets[o.id] ? "確認を閉じる" : "ID・パスワードを確認"}
                    </button>
                    <button
                      onClick={() => handleMakeInvite(o)}
                      className="text-xs text-blue-700 border border-blue-200 rounded-lg px-2.5 py-2 bg-white"
                    >
                      招待リンク
                    </button>
                    <button
                      onClick={() => handleResetPassword(o)}
                      className="text-xs text-slate-600 border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
                    >
                      パスワード変更
                    </button>
                    <button
                      onClick={() => handleSetCoachPassword(o)}
                      className="text-xs text-slate-600 border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
                    >
                      {o.has_coach_password ? "指導者パスワードをリセット" : "指導者パスワードを設定"}
                    </button>
                    {o.id !== "default" && o.id !== VIDEO_MASTER_ORG && (
                      <button
                        onClick={() => handleImportProtocols(o)}
                        className="text-xs text-slate-600 border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
                      >
                        慶應の新しいプロトコルを取り込む
                      </button>
                    )}
                    {o.id !== "default" && (
                      <button
                        onClick={() => handleDelete(o)}
                        className="text-slate-400 hover:text-red-500 p-2"
                        title="この組織を削除"
                        aria-label={`${o.name}を削除`}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                 </div>
                  <button
                    onClick={() => handleEnter(o)}
                    disabled={Boolean(entering)}
                    className="mt-2 w-full min-h-[44px] rounded-lg bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 disabled:bg-slate-300 flex items-center justify-center gap-2"
                    aria-label={`${o.name}の指導者画面を開く`}
                    data-testid={`org-enter-${o.id}`}
                  >
                    {entering === o.id && <Loader2 size={14} className="animate-spin" />}
                    指導者画面を開く
                  </button>
                  {secrets[o.id] === "loading" && (
                    <p className="mt-2 text-xs text-slate-400 flex items-center gap-2">
                      <Loader2 size={12} className="animate-spin" /> 読み込み中...
                    </p>
                  )}
                  {secrets[o.id] && secrets[o.id] !== "loading" && <OrgSecretsPanel org={o} data={secrets[o.id]} />}
                </li>
              ))}
              {orgs.length === 0 && (
                <li className="py-3 text-sm text-slate-400">まだ組織がありません。</li>
              )}
            </ul>
          )}
        </div>

        <SignupLinksCard onChanged={load} />

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <p className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
            <PlusCircle size={16} className="text-blue-600" /> 組織を追加する
          </p>

          <label className="text-xs text-slate-500">組織ID（ログインに使います）</label>
          <input
            value={orgId}
            onChange={(e) => setOrgId(e.target.value)}
            placeholder="例：keio-track"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={40}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-1 font-mono"
          />
          <p className="text-[10px] text-slate-400 mb-3">
            半角英数字・ハイフン・アンダースコアで2〜40文字。あとから変更できません。
          </p>

          <label className="text-xs text-slate-500">組織名（画面に表示されます）</label>
          <input
            value={orgName}
            onChange={(e) => setOrgName(e.target.value)}
            placeholder="例：慶應義塾大学競走部"
            maxLength={100}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
          />

          <label className="text-xs text-slate-500">組織パスワード</label>
          <input
            type="password"
            autoComplete="new-password"
            value={orgPw}
            onChange={(e) => setOrgPw(e.target.value)}
            placeholder={`${ORG_PASSWORD_MIN}文字以上`}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
          />

          <label className="text-xs text-slate-500">組織パスワード（確認）</label>
          <input
            type="password"
            autoComplete="new-password"
            value={orgPwConfirm}
            onChange={(e) => setOrgPwConfirm(e.target.value)}
            placeholder="もう一度入力"
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-4"
          />

          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 mb-4">
            <p className="text-xs font-bold text-amber-800 mb-1">指導者パスワード</p>
            <p className="text-[11px] text-amber-800/80 leading-relaxed mb-2">
              指導者モード（選手の医療情報を含む画面）に入るためのパスワードです。組織パスワードとは別のものにして、指導者にだけ伝えてください。
            </p>
            <input
              type="password"
              autoComplete="new-password"
              value={coachPw}
              onChange={(e) => setCoachPw(e.target.value)}
              placeholder="4文字以上"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mb-2 bg-white"
            />
            <input
              type="password"
              autoComplete="new-password"
              value={coachPwConfirm}
              onChange={(e) => setCoachPwConfirm(e.target.value)}
              onKeyDown={(e) => isEnterKey(e) && handleCreate()}
              placeholder="もう一度入力"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
            />
          </div>

          <button
            onClick={handleCreate}
            disabled={saving}
            className="w-full py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 disabled:bg-slate-300 flex items-center justify-center gap-2"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            {saving ? "追加中..." : "組織を追加する"}
          </button>
        </div>

        <TermsEditor />
        <p className="text-center text-[11px] text-slate-400">{APP_BUILD}</p>
      </div>
    </div>
  );
}

// ==================================================================
// ホーム画面への追加をすすめる案内
//   iPhone は「共有 → ホーム画面に追加」しかないので、その手順を出す。
//   Android・PCのChromeは、ボタン一つで追加できる。
//   すでにホーム画面から開いているときは表示しない。
// ==================================================================
const INSTALL_HINT_KEY = "resprint.installHintClosed";

function InstallHint({ className = "mt-5" }) {
  const { canInstall, install } = useInstallPrompt();
  const [closed, setClosed] = useState(() => {
    try {
      return window.localStorage.getItem(INSTALL_HINT_KEY) === "1";
    } catch {
      return false;
    }
  });

  const standalone = isStandaloneApp();
  const isIOS = isIOSDevice();

  const handleClose = () => {
    try {
      window.localStorage.setItem(INSTALL_HINT_KEY, "1");
    } catch {
      // 保存できなくても閉じられる
    }
    setClosed(true);
  };

  if (standalone || closed) return null;
  if (!isIOS && !canInstall) return null; // 追加できない環境では出さない

  return (
    <div className={`${className} rounded-xl border border-slate-200 bg-slate-50 p-3 text-left`}>
      <div className="flex items-start gap-2">
        <Smartphone size={16} className="text-blue-600 mt-0.5 shrink-0" />
        <div className="flex-1">
          <p className="text-xs font-bold text-slate-700">ホーム画面に追加できます</p>
          {isIOS ? (
            <>
              <ol className="text-[11px] text-slate-500 leading-relaxed mt-1 list-decimal list-inside space-y-0.5">
                <li>
                  Safari の<span className="font-medium text-slate-600">共有ボタン</span>
                  （□に↑。iPhone は画面下、iPad は画面上）を押す
                </li>
                <li>
                  <span className="font-medium text-slate-600">「ホーム画面に追加」</span>
                  を選ぶ（見当たらなければ一覧を下にスクロール）
                </li>
                <li>右上の「追加」を押す</li>
              </ol>
              <p className="text-[11px] text-slate-500 leading-relaxed mt-1">
                ホーム画面の RE:SPRINT アイコンから、アプリのように全画面で開けます。
              </p>
              <p className="text-[11px] text-slate-500 leading-relaxed mt-1">
                ※ iPhone はホーム画面のアプリと Safari でログインが別です。アイコンから初めて開いたときは、
                招待リンク（または引き継ぎコード）をコピーして「貼り付けて入る」を押してください（最初の1回だけ）。
              </p>
            </>
          ) : (
            <>
              <p className="text-[11px] text-slate-500 leading-relaxed mt-1">
                アプリとして追加すると、次からURLを開かずに使えます。
              </p>
              <button
                onClick={install}
                className="mt-2 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
              >
                ホーム画面に追加
              </button>
            </>
          )}
        </div>
        <button
          onClick={handleClose}
          className="text-slate-300 hover:text-slate-500 shrink-0 p-2.5 -m-2"
          title="今後表示しない"
          aria-label="この案内を今後表示しない"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

// ==================================================================
// 「ホーム画面に追加」の全画面案内（InstallGate）で使う部品
//   iPhone：引き継ぎコードをコピー → 共有 →「ホーム画面に追加」→ アイコンから開いて貼り付け
//   Android：追加できるならボタン1つで追加。できなければメニューからの手順
//   LINE などの中のブラウザ：先に Safari／Chrome で開き直してもらう
// ==================================================================
function GuideStep({ n, title, children }) {
  return (
    <li className="flex gap-3">
      <span className="shrink-0 w-8 h-8 rounded-full bg-blue-600 text-white font-bold flex items-center justify-center">
        {n}
      </span>
      <div className="flex-1 pt-1">
        <p className="text-sm font-bold text-slate-800">{title}</p>
        {children && <div className="text-xs text-slate-500 leading-relaxed mt-1">{children}</div>}
      </div>
    </li>
  );
}

function ShareIconMark() {
  // iPhone の共有ボタン（□に↑）の見た目
  return (
    <span className="inline-flex items-center justify-center w-5 h-5 align-middle border border-blue-500 rounded-sm mx-0.5 relative">
      <ArrowRight size={11} className="text-blue-500 -rotate-90" />
    </span>
  );
}

// 引き継ぎコード（8桁）。貼り付けた文字の中から探す（「1234 5678」のように空白が入っていてもよい）
function parseTransferCode(text) {
  const t = String(text || "");
  if (t.includes("join=")) return null; // 招待リンクは別扱い
  const m = t.match(/(?:^|\D)(\d{4})[\s-]?(\d{4})(?:\D|$)/);
  return m ? m[1] + m[2] : null;
}
const formatTransferCode = (code) => `${code.slice(0, 4)} ${code.slice(4)}`;

// スマホのブラウザで開いている選手に出す、全画面の「ホーム画面に追加」（v15.11）
//   使い方を最後まで読んだあと（2回目以降は開いたとき）に出る。追加するまで先へ進めない。
//   ただし、追加できない端末のために、下に小さく「今回だけブラウザで使う」を置く（作者の判断）。
//   iPhone は Safari とホーム画面のアプリでログインが別なので、引き継ぎコードでそのまま引き継ぐ。
const INSTALL_SKIP_KEY = "resprint.installSkip";
function needsInstall() {
  return (isIOSDevice() || isAndroidDevice()) && !isStandaloneApp();
}
function installSkipped() {
  try {
    return window.sessionStorage.getItem(INSTALL_SKIP_KEY) === "1";
  } catch {
    return false;
  }
}
function InstallGate({ orgId, player, onSkip }) {
  const { canInstall, install } = useInstallPrompt();
  const [installed, setInstalled] = useState(false);
  const [code, setCode] = useState(null);
  const [codeError, setCodeError] = useState(null);
  const [copied, setCopied] = useState(false);
  const ios = isIOSDevice();
  const inApp = inAppBrowserName();
  const needsCode = ios || Boolean(inApp); // Android のホーム画面アプリはログインがそのまま残る
  const requested = React.useRef(false);

  const makeCode = async () => {
    setCodeError(null);
    setCopied(false);
    try {
      const r = await sbRpc("transfer_create", { p_org_id: orgId, p_player_id: player?.id ?? null });
      setCode(r?.code || null);
    } catch (err) {
      setCodeError(errText(err));
    }
  };
  useEffect(() => {
    if (!needsCode || requested.current) return;
    requested.current = true; // 二重に作ると先のコードが無効になるので、1回だけ
    makeCode();
  }, [needsCode]);

  const copyText = code ? `RE:SPRINT 引き継ぎコード：${formatTransferCode(code)}` : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyText);
    } catch {
      await askText("このコードをコピーしてください", { initial: copyText, readOnly: true });
    }
    setCopied(true);
  };
  const doInstall = async () => {
    const ok = await install();
    if (ok) setInstalled(true);
  };
  const skip = () => {
    try {
      window.sessionStorage.setItem(INSTALL_SKIP_KEY, "1");
    } catch {
      // 覚えられなくても、この画面は閉じる
    }
    onSkip();
  };

  const codeBox = (
    <div className="mt-2">
      {code ? (
        <>
          <p className="text-2xl font-mono font-bold tracking-widest text-slate-800 text-center bg-slate-100 rounded-xl py-3 select-all">
            {formatTransferCode(code)}
          </p>
          <button
            onClick={copy}
            className={`mt-2 w-full py-3 rounded-xl text-sm font-bold ${
              copied ? "bg-green-600 text-white" : "bg-blue-600 text-white hover:bg-blue-700"
            }`}
          >
            {copied ? "コピーしました" : "引き継ぎコードをコピーする"}
          </button>
          <p className="text-[11px] text-slate-400 mt-1.5">
            30分だけ有効です。
            <button onClick={makeCode} className="underline ml-1">
              作り直す
            </button>
          </p>
        </>
      ) : codeError ? (
        <p className="text-xs text-red-500">
          コードを作れませんでした：{codeError}
          <button onClick={makeCode} className="underline ml-1">
            もう一度
          </button>
        </p>
      ) : (
        <p className="text-xs text-slate-400 flex items-center gap-2">
          <Loader2 size={12} className="animate-spin" /> コードを用意しています...
        </p>
      )}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 bg-white overflow-y-auto print:hidden" role="dialog" aria-modal="true">
      <div className="max-w-md mx-auto px-6 pt-10 pb-10 safe-top safe-bottom">
        <div className="flex flex-col items-center text-center mb-6">
          <img src="/apple-touch-icon.png" alt="" className="w-20 h-20 rounded-2xl shadow mb-4" />
          <h2 className="text-xl font-bold text-slate-800">ホーム画面に追加してください</h2>
          <p className="text-sm text-slate-500 mt-2 leading-relaxed">
            RE:SPRINT は、ホーム画面のアイコンから開いて使います。
            アイコンを押すだけで開け、通知も受け取れるようになります（1分で終わります）。
          </p>
        </div>

        {inApp ? (
          <ol className="space-y-5">
            <GuideStep n={1} title={`${inApp} の中では追加できません`}>
              {ios ? (
                <>画面の右下（または右上）の「…」や共有ボタンから、<b>「Safari で開く」</b>を選んでください。</>
              ) : (
                <>画面の右上の「︙」から、<b>「他のアプリで開く」→ Chrome</b> を選んでください。</>
              )}
            </GuideStep>
            <GuideStep n={2} title="開き直した画面で、引き継ぎコードを貼り付ける">
              下のコードをコピーしておき、開き直したログイン画面の<b>「貼り付けて入る」</b>を押すと、そのまま続きから使えます。
              {codeBox}
            </GuideStep>
          </ol>
        ) : ios ? (
          <ol className="space-y-5">
            <GuideStep n={1} title="引き継ぎコードをコピーする">
              ホーム画面のアプリで最初に1回だけ使います（パスワードや暗証番号の入れ直しは要りません）。
              {codeBox}
            </GuideStep>
            <GuideStep n={2} title="共有ボタンから「ホーム画面に追加」">
              Safari の画面の下（iPad は上）にある共有ボタン
              <ShareIconMark />
              を押し、一覧から<b>「ホーム画面に追加」</b>を選んで、右上の<b>「追加」</b>を押します。
              見当たらないときは一覧を下にスクロールしてください。
            </GuideStep>
            <GuideStep n={3} title="ホーム画面のアイコンから開いて、貼り付ける">
              RE:SPRINT のアイコンを開き、<b>「貼り付けて入る」</b>を押します。
              ログインしたまま、続きから使えます。
            </GuideStep>
          </ol>
        ) : canInstall && !installed ? (
          <ol className="space-y-5">
            <GuideStep n={1} title="下のボタンを押して「インストール」を選ぶ">
              <button
                onClick={doInstall}
                className="mt-2 w-full py-3.5 rounded-xl bg-blue-600 text-white text-base font-bold hover:bg-blue-700"
              >
                ホーム画面に追加する
              </button>
            </GuideStep>
            <GuideStep n={2} title="ホーム画面の RE:SPRINT アイコンから開く">
              ログインしたままなので、アイコンを押すだけで続きから使えます。
            </GuideStep>
          </ol>
        ) : installed ? (
          <div className="text-center py-6">
            <CheckCircle2 size={40} className="text-green-600 mx-auto" />
            <p className="text-base font-bold text-green-700 mt-3">追加しました</p>
            <p className="text-sm text-slate-500 mt-1">
              このページを閉じて、ホーム画面の RE:SPRINT アイコンから開いてください。
            </p>
          </div>
        ) : (
          <ol className="space-y-5">
            <GuideStep n={1} title="ブラウザの右上「︙」を押す" />
            <GuideStep n={2} title="「ホーム画面に追加」（または「アプリをインストール」）を選ぶ" />
            <GuideStep n={3} title="ホーム画面の RE:SPRINT アイコンから開く">
              ログインしたままなので、アイコンを押すだけで続きから使えます。
            </GuideStep>
          </ol>
        )}

        <div className="mt-10 pt-4 border-t border-slate-100 text-center">
          <button onClick={skip} className="text-xs text-slate-400 underline py-2 px-3">
            今回だけブラウザで使う
          </button>
          <p className="text-[10px] text-slate-300 mt-1">
            追加できない端末のための入口です。次に開いたときは、またこの画面が出ます。
          </p>
        </div>
      </div>
    </div>
  );
}

function OrgLogin({ onAuthed, invite, onGuardian, onEnterOrg }) {
  // 'org' | 'admin' | 'admin-panel'。#admin で開いたときは管理者ログインから
  // 管理者のログイン（メモリだけ）が残っているとき＝組織の指導者画面から戻ったときは、管理者画面から
  const [screen, setScreen] = useState(() => {
    const auth = currentAuth();
    return auth && !auth.isAnonymous ? "admin-panel" : isAdminHash() ? "admin" : "org";
  });
  const [orgCode, setOrgCode] = useState("");
  const [password, setPassword] = useState("");
  const [inviteText, setInviteText] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const loginWith = async (id, pw, { fromInvite = false } = {}) => {
    setError(null);
    if (!String(id || "").trim() || !pw) {
      setError("組織IDとパスワードを入力してください。");
      return;
    }
    setBusy(true);
    try {
      await ensureAnonymousSession();
      const org = await sbRpc("org_login", {
        p_org_id: String(id).trim(),
        p_password: normalizeOrgPassword(pw),
      });
      if (!org || !org.id) {
        setError(
          fromInvite
            ? "この招待リンクは使えません（組織のパスワードが変更された可能性があります）。管理者に新しいリンクをもらってください。"
            : "組織IDまたはパスワードが違います。"
        );
        return;
      }
      setPassword("");
      setInviteText("");
      onAuthed({ id: org.id, name: org.name });
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = () => loginWith(orgCode, password);

  // 引き継ぎコード（ブラウザ側で作った8桁）で入る：組織と選手のログインがそのまま引き継がれる
  const loginWithTransfer = async (code) => {
    setError(null);
    setBusy(true);
    try {
      await ensureAnonymousSession();
      const r = await sbRpc("transfer_redeem", { p_code: code });
      if (!r || !r.org) {
        setError("引き継ぎコードが違うか、期限（30分）が切れています。ブラウザ側の画面で作り直してください。");
        return;
      }
      if (r.player) {
        // 選手のログインも引き継ぐ（暗証番号の入れ直しは不要）
        writeSession(PLAYER_SESSION_KEY, { orgId: r.org.id, id: r.player.id, name: r.player.name });
      }
      writeLoginKind(r.staff ? "staff" : null); // 指導者のログインも引き継ぐ（v60）
      setInviteText("");
      onAuthed({ id: r.org.id, name: r.org.name });
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInvite = (text) => {
    const inv = parseInvite(text);
    if (inv) {
      loginWith(inv.o, inv.p, { fromInvite: true });
      return;
    }
    const code = parseTransferCode(text);
    if (code) {
      loginWithTransfer(code);
      return;
    }
    setError("招待リンク・引き継ぎコードを読み取れませんでした。コピーしたものをそのまま貼り付けてください。");
  };

  const pasteInvite = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setInviteText(text);
      handleInvite(text);
    } catch {
      setError("貼り付けできませんでした。下の欄に長押しで貼り付けてください。");
    }
  };

  // 招待リンクで開かれたら、そのままログインする
  useEffect(() => {
    if (invite) loginWith(invite.o, invite.p, { fromInvite: true });
  }, [invite]);

  // 管理者をログアウトして組織ログインに戻る
  const leaveAdmin = async () => {
    await signOut();
    if (isAdminHash()) window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setScreen("org");
  };

  if (screen === "admin-panel") {
    return <OrgManager onBack={leaveAdmin} onEnterOrg={onEnterOrg} />;
  }

  if (screen === "admin") {
    return (
      <AdminLogin
        onChangeMode={(m) => {
          if (m !== "admin" && isAdminHash()) {
            window.history.replaceState(null, "", window.location.pathname + window.location.search);
          }
          setScreen(m === "admin" ? "admin" : "org");
        }}
        onAuthed={() => setScreen("admin-panel")}
      />
    );
  }

  return (
    <LoginShell mode="org" onChangeMode={(m) => setScreen(m)}>
      {busy && invite && (
        <p className="text-sm text-blue-600 text-center mb-3 flex items-center justify-center gap-2">
          <Loader2 size={14} className="animate-spin" /> 招待リンクでログインしています...
        </p>
      )}
      <div className="rounded-xl border border-blue-100 bg-blue-50 p-3 mb-5">
        <p className="text-xs font-bold text-blue-700 mb-2">招待リンク・引き継ぎコードで入る</p>
        <button
          type="button"
          onClick={pasteInvite}
          disabled={busy}
          className="w-full py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:bg-slate-300 mb-2"
        >
          貼り付けて入る
        </button>
        <input
          value={inviteText}
          onChange={(e) => {
            setInviteText(e.target.value);
            if (parseInvite(e.target.value) || parseTransferCode(e.target.value)) handleInvite(e.target.value);
          }}
          placeholder="ここに長押しで貼り付け"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="w-full border border-blue-200 rounded-lg px-3 py-2 text-xs bg-white"
        />
      </div>

      <p className="text-xs text-slate-400 text-center mb-3">または</p>

      <label className="text-xs text-slate-500">組織ID</label>
      <input
        value={orgCode}
        onChange={(e) => setOrgCode(e.target.value)}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        autoComplete="username"
        className="w-full border border-slate-300 rounded-lg px-4 py-2.5 mt-1 mb-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
      <label className="text-xs text-slate-500">パスワード</label>
      <input
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        onKeyDown={(e) => isEnterKey(e) && handleLogin()}
        placeholder="組織パスワード"
        className="w-full border border-slate-300 rounded-lg px-4 py-2.5 mt-1 mb-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
      {error && <p className="text-red-500 text-sm mb-2 text-center">{error}</p>}
      <button
        onClick={handleLogin}
        disabled={busy}
        className="w-full py-2.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 text-sm font-medium disabled:bg-slate-300 flex items-center justify-center gap-2"
      >
        {busy && <Loader2 size={14} className="animate-spin" />}
        ログイン
      </button>
      {onGuardian && (
        <button
          type="button"
          onClick={onGuardian}
          className="w-full mt-4 min-h-[44px] text-sm text-slate-600 underline"
          data-testid="guardian-entry"
        >
          保護者の方はこちら（招待コード）
        </button>
      )}
    </LoginShell>
  );
}

// 指導者モードの上部：いまの立場と、その変更
function StaffRoleBar({ orgId, me, adminOrgName }) {
  const role = useStaffRole();
  const changeRole = async (next) => {
    const prev = role;
    setStaffRole(next);
    if (!me) return; // 管理者として入っているときは、この画面の中だけ
    try {
      await sbRpc("staff_set_role", { p_org_id: orgId, p_role: next });
    } catch (err) {
      setStaffRole(prev);
      showMessage("立場を変更できませんでした", { body: errText(err) });
    }
  };
  return (
    <div className="bg-white border-b border-slate-200 print:hidden">
      <div className="max-w-6xl lg:max-w-none mx-auto px-3 sm:px-4 lg:px-6 py-1.5 flex items-center justify-end gap-2">
        {adminOrgName && (
          <p className="mr-auto min-w-0 text-sm font-bold text-slate-800 truncate flex items-center gap-1.5" data-testid="admin-org-name">
            <Building2 size={14} className="shrink-0 text-slate-500" />
            <span className="truncate">{adminOrgName}</span>
          </p>
        )}
        {me && (
          <p className="mr-auto min-w-0 text-sm font-bold text-slate-800 truncate" data-testid="staff-name">
            {me.name}
          </p>
        )}
        <span className="text-xs text-slate-500 shrink-0">立場</span>
        <select
          value={role}
          onChange={(e) => changeRole(e.target.value)}
          aria-label="あなたの立場"
          className="border border-slate-300 rounded-lg px-2 py-1.5 text-sm font-bold text-slate-700 bg-white"
        >
          {CHAT_STAFF_ROLES.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

// ==================================================================
// 専用ログイン（v15.64・v60）
//   選手は名前と暗証番号、指導者は名前と自分のパスワード。一覧からは選ばない。
//   覚えた端末では、次からアプリを開くだけで自分の画面になる。
// ==================================================================
const LOGIN_INPUT =
  "w-full border border-slate-300 rounded-lg px-3 py-2.5 mt-1 mb-4 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500";

function RememberCheck({ checked, onChange }) {
  return (
    <label className="flex items-start gap-2 mb-5 cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 w-4 h-4 accent-blue-600"
      />
      <span className="text-xs text-slate-600 leading-relaxed">
        次から、開くだけで自分の画面にする
        <span className="block text-slate-400">共用の端末ではチェックを外してください。</span>
      </span>
    </label>
  );
}

function LoginSubmit({ busy, onClick, children }) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      className="w-full py-3 rounded-lg bg-blue-600 text-white hover:bg-blue-700 text-sm font-bold disabled:bg-slate-300 flex items-center justify-center gap-2"
    >
      {busy && <Loader2 size={14} className="animate-spin" />}
      {children}
    </button>
  );
}

function StaffLogin({ orgId, onAuthed, onCancel }) {
  // これまで共通のパスワードで使っていた端末（立場を覚えている）では、登録の画面から始める
  const [screen, setScreen] = useState(staffRoleValue ? "register" : "login"); // 'login' | 'register'
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [coachPassword, setCoachPassword] = useState("");
  const [role, setRole] = useState(staffRoleValue);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const change = (next) => {
    setScreen(next);
    setPassword("");
    setError(null);
  };
  const finish = (me) => {
    if (remember) writeLoginKind("staff");
    onAuthed({ id: me.id, name: me.name, role: me.role });
  };

  const login = async () => {
    if (!nameKey(name) || !password) {
      setError("名前とパスワードを入力してください。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const me = await sbRpc("staff_login", { p_org_id: orgId, p_name: name, p_password: password });
      if (me?.id) finish(me);
      else setError("名前かパスワードが違います。まだ登録していない方は「はじめて使う方」へ進んでください。");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const register = async () => {
    if (!coachPassword || !nameKey(name)) {
      setError("チームの指導者パスワードと、自分の名前を入力してください。");
      return;
    }
    if (!role) {
      setError("立場を選んでください。");
      return;
    }
    if (password.length < 8) {
      setError("自分のパスワードは8文字以上にしてください。");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const send = (replace) =>
        sbRpc("staff_register", {
          p_org_id: orgId,
          p_coach_password: coachPassword,
          p_name: name,
          p_role: role,
          p_password: password,
          p_replace: replace,
        });
      let res = await send(false);
      if (res?.exists) {
        const yes = await askConfirm("同じ名前の指導者が登録されています", {
          body: "本人なら、いま入力したパスワードに変更します。別の人なら、名前を変えて登録してください。",
          okLabel: "本人なので変更する",
        });
        if (!yes) return;
        res = await send(true);
      }
      if (res?.ok) finish(res);
      else if (res?.reason === "unset") setError("指導者パスワードが未設定です。管理者に設定を依頼してください。");
      else setError("チームの指導者パスワードが違います。");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const isRegister = screen === "register";
  const submit = isRegister ? register : login;
  return (
    <div className="max-w-md mx-auto px-4 py-8">
      <div className="bg-white rounded-2xl border border-slate-200 p-6">
        <h2 className="font-bold text-lg text-slate-800 mb-5">{isRegister ? "指導者の登録" : "指導者のログイン"}</h2>
        {isRegister && (
          <label className="block text-xs text-slate-500">
            チームの指導者パスワード（登録のときだけ）
            <input
              type="password"
              autoComplete="off"
              value={coachPassword}
              onChange={(e) => setCoachPassword(e.target.value)}
              className={LOGIN_INPUT}
              data-testid="staff-coach-password"
            />
          </label>
        )}
        <label className="block text-xs text-slate-500">
          名前
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="username"
            maxLength={50}
            className={LOGIN_INPUT}
            data-testid="staff-login-name"
          />
        </label>
        {isRegister && (
          <div className="mb-4">
            <p className="text-xs text-slate-500 mb-1">あなたの立場</p>
            <div className="grid grid-cols-2 gap-2">
              {CHAT_STAFF_ROLES.map((o) => (
                <button
                  key={o.value}
                  onClick={() => setRole(o.value)}
                  aria-pressed={role === o.value}
                  className={`min-h-[44px] rounded-lg border text-sm font-bold ${
                    role === o.value ? "border-blue-600 bg-blue-50 text-blue-700" : "border-slate-300 bg-white text-slate-700"
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <label className="block text-xs text-slate-500">
          {isRegister ? "自分のパスワードを決める（8文字以上）" : "自分のパスワード"}
          <input
            type="password"
            autoComplete={isRegister ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => isEnterKey(e) && !busy && submit()}
            className={LOGIN_INPUT}
            data-testid="staff-login-password"
          />
        </label>
        <RememberCheck checked={remember} onChange={setRemember} />
        {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
        <LoginSubmit busy={busy} onClick={submit}>
          {isRegister ? "登録して始める" : "ログイン"}
        </LoginSubmit>
        <button onClick={() => change(isRegister ? "login" : "register")} className="w-full mt-3 min-h-[44px] text-sm text-blue-700 underline">
          {isRegister ? "登録済みの方はこちら" : "はじめて使う方・パスワードを忘れた方"}
        </button>
        <button onClick={onCancel} className="w-full min-h-[44px] text-sm text-slate-500 underline">
          選手の画面に戻る
        </button>
      </div>
    </div>
  );
}

// 指導者の「その他」：登録している指導者の一覧。離れた人の登録を消せる
function StaffAccountsCard({ orgId, onLogout }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const load = () =>
    sbRpc("staff_list", { p_org_id: orgId })
      .then((rows) => setList(Array.isArray(rows) ? rows : []))
      .catch((err) => setError(errText(err)));
  useEffect(() => {
    load();
  }, [orgId]);
  const remove = async (a) => {
    const yes = await askConfirm(`${a.name} さんの登録を消しますか`, {
      body: "この人は、指導者の画面に入れなくなります。",
      okLabel: "消す",
      danger: true,
    });
    if (!yes) return;
    setError(null);
    try {
      await sbRpc("staff_remove", { p_org_id: orgId, p_id: a.id });
      await load();
    } catch (err) {
      setError(errText(err));
    }
  };
  if (!onLogout && !error && !list?.length) return null; // 管理者で、まだだれも登録していないとき
  return (
    <div className="max-w-md lg:max-w-none bg-white rounded-xl border border-slate-200 p-6" data-testid="staff-accounts">
      <h3 className="font-bold text-slate-700 text-sm mb-2">指導者のログイン</h3>
      <ul className="divide-y divide-slate-100">
        {(list || []).map((a) => (
          <li key={a.id} className="flex items-center gap-2 min-h-[44px] text-sm">
            <span className="min-w-0 truncate text-slate-800">{a.name}</span>
            <span className="shrink-0 text-xs text-slate-500">{CHAT_STAFF_ROLE_LABELS[a.role]}</span>
            {a.me ? (
              <span className="ml-auto shrink-0 text-xs text-slate-500">自分</span>
            ) : (
              <button onClick={() => remove(a)} className="ml-auto shrink-0 min-h-[36px] px-2 text-xs text-red-600 underline">
                登録を消す
              </button>
            )}
          </li>
        ))}
      </ul>
      {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
      {onLogout && (
        <button onClick={onLogout} className="mt-3 w-full py-2.5 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium">
          ログアウト
        </button>
      )}
    </div>
  );
}

// ==================================================================
// チャットパネル（選手⇔スタッフ 共通コンポーネント）
// ==================================================================
// アプリから送った写真・動画（attachments バケット）かどうか。そうならチャット内にそのまま表示する
function uploadedMediaKind(url) {
  if (!url || !String(url).includes(`/storage/v1/object/public/${ATTACHMENT_BUCKET}/`)) return null;
  return /\.(mp4|mov|webm|m4v|qt)(\?|$)/i.test(url) ? "video" : "image";
}

// v15.39：よく使う返事（指導者用）。組織ごとに app_settings の key='quick_replies' に JSON で保存し、
//   チャットと日報のコメントの入力欄の上に出す。押すと入力欄に入る（そのまま送られはしない）
const QUICK_REPLIES_KEY = "quick_replies";
const QUICK_REPLIES_MAX = 20;
const quickReplyStore = { orgId: null, list: null, loading: null, subs: new Set() };
function loadQuickReplies(orgId) {
  if (quickReplyStore.orgId === orgId && (quickReplyStore.list || quickReplyStore.loading)) {
    return quickReplyStore.loading || Promise.resolve(quickReplyStore.list);
  }
  quickReplyStore.orgId = orgId;
  quickReplyStore.list = null;
  quickReplyStore.loading = sbSelect(
    "app_settings",
    `?org_id=eq.${encodeURIComponent(orgId)}&key=eq.${QUICK_REPLIES_KEY}&select=value`
  )
    .then((rows) => {
      let list = [];
      try {
        const v = JSON.parse(rows?.[0]?.value || "[]");
        if (Array.isArray(v)) list = v.filter((x) => typeof x === "string" && x.trim());
      } catch {
        list = [];
      }
      quickReplyStore.list = list;
      return list;
    })
    .catch(() => {
      quickReplyStore.list = [];
      return [];
    })
    .finally(() => {
      quickReplyStore.loading = null;
    });
  return quickReplyStore.loading;
}
async function saveQuickReplies(orgId, list) {
  await sbUpsert("app_settings", { org_id: orgId, key: QUICK_REPLIES_KEY, value: JSON.stringify(list) }, "key,org_id");
  quickReplyStore.orgId = orgId;
  quickReplyStore.list = list;
  quickReplyStore.subs.forEach((fn) => fn(list));
}
function QuickReplies({ orgId, onPick }) {
  const [list, setList] = useState(() => (quickReplyStore.orgId === orgId ? quickReplyStore.list : null));
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!orgId) return undefined;
    let active = true;
    loadQuickReplies(orgId).then((l) => active && setList(l));
    const sub = (l) => active && setList(l);
    quickReplyStore.subs.add(sub);
    return () => {
      active = false;
      quickReplyStore.subs.delete(sub);
    };
  }, [orgId]);
  if (!orgId || !list) return null;

  const add = async () => {
    const t = await askText("よく使う返事を登録", { multiline: true, placeholder: "例：確認しました。無理せず続けましょう。", okLabel: "登録する" });
    const v = (t || "").trim();
    if (!v) return;
    setError(null);
    try {
      await saveQuickReplies(orgId, [...list.filter((x) => x !== v), v].slice(-QUICK_REPLIES_MAX));
    } catch (err) {
      setError(errText(err));
    }
  };
  const remove = async (v) => {
    setError(null);
    try {
      await saveQuickReplies(orgId, list.filter((x) => x !== v));
    } catch (err) {
      setError(errText(err));
    }
  };

  return (
    <div className="mb-2" data-testid="quick-replies">
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {list.map((v) => (
          <span key={v} className="shrink-0 flex items-center rounded-full border border-blue-200 bg-blue-50 text-xs text-blue-800">
            <button
              type="button"
              onClick={() => (editing ? null : onPick(v))}
              className="px-3 py-1.5 max-w-[14rem] truncate text-left"
              title={v}
            >
              {v}
            </button>
            {editing && (
              <button type="button" onClick={() => remove(v)} className="pr-2 pl-0.5 py-1.5 text-blue-400 hover:text-red-500" aria-label={`「${v}」を消す`}>
                <X size={12} />
              </button>
            )}
          </span>
        ))}
        {(editing || list.length === 0) && list.length < QUICK_REPLIES_MAX && (
          <button type="button" onClick={add} className="shrink-0 px-3 py-1.5 rounded-full border border-dashed border-slate-300 text-xs text-slate-500">
            ＋ よく使う返事を登録
          </button>
        )}
        {list.length > 0 && (
          <button type="button" onClick={() => setEditing((e) => !e)} className="shrink-0 px-3 py-1.5 rounded-full text-xs text-slate-500 underline">
            {editing ? "完了" : "編集"}
          </button>
        )}
      </div>
      {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
    </div>
  );
}

function ChatPanel({ messages, myRole, title, onSend, roleOptions, hideHeader, playerId, orgId, draftKey, tall }) {
  const [text, setText] = useState(() => (draftKey && readDraft(draftKey)?.text) || "");
  const listRef = React.useRef(null);
  // 書きかけのメッセージは端末に残す（更新・再読み込みで消えないように）
  useEffect(() => {
    if (draftKey) writeDraft(draftKey, text.trim() ? { text } : null);
  }, [draftKey, text]);
  // 新しいメッセージが来たら一番下（最新）を表示する
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);
  const [attachment, setAttachment] = useState(null); // { url, kind } 送信前の写真・動画
  const staffRole = useStaffRole();
  const role = roleOptions ? staffRole : null;
  const [sending, setSending] = useState(false);
  const [showExtra, setShowExtra] = useState(false);
  const [painType, setPainType] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [timestampNote, setTimestampNote] = useState("");

  const handleSend = async () => {
    if (!text.trim() && !attachment) return;
    setSending(true);
    try {
      const body = text.trim() || (attachment?.kind === "video" ? "（動画）" : "（写真）");
      await onSend(body, role, {
        painType: painType || null,
        videoUrl: attachment?.url || videoUrl.trim() || null,
        timestampNote: timestampNote.trim() || null,
      });
      setText("");
      setAttachment(null);
      setPainType("");
      setVideoUrl("");
      setTimestampNote("");
      setShowExtra(false);
    } catch (err) {
      showMessage("送信できませんでした", { body: errText(err) });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className={hideHeader ? "" : "bg-white rounded-2xl border border-slate-200 p-5 shadow-sm"}>
      {!hideHeader && (
        <p className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
          <MessageCircle size={16} className="text-blue-600" /> {title}
        </p>
      )}
      <div ref={listRef} className={`${tall ? "max-h-[55vh]" : "max-h-64"} overflow-y-auto overscroll-contain space-y-2 mb-3 pr-1`}>
        {messages.length === 0 && (
          <p className="text-xs text-slate-400">まだメッセージはありません。</p>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.sender === myRole ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[75%] rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap break-words ${
                m.sender === myRole ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700"
              }`}
            >
              {m.sender === "staff" && m.staffRole && (
                <p
                  className={`text-[10px] font-bold mb-0.5 ${
                    m.sender === myRole ? "text-blue-100" : "text-slate-500"
                  }`}
                >
                  {CHAT_STAFF_ROLE_LABELS[m.staffRole] || "指導者"}
                </p>
              )}
              {m.content}
              {(m.painType || m.videoUrl || m.timestampNote) && (
                <div
                  className={`mt-1.5 pt-1.5 border-t text-[11px] space-y-0.5 ${
                    m.sender === myRole ? "border-blue-400 text-blue-100" : "border-slate-300 text-slate-500"
                  }`}
                >
                  {m.painType && <p>痛みの種類：{PAIN_TYPE_LABELS[m.painType] || m.painType}</p>}
                  {m.timestampNote && <p>該当箇所：{m.timestampNote}</p>}
                  {m.videoUrl && uploadedMediaKind(m.videoUrl) && (
                    <AttachmentPreview url={m.videoUrl} kind={uploadedMediaKind(m.videoUrl)} />
                  )}
                  {m.videoUrl && !uploadedMediaKind(m.videoUrl) && (
                    <a
                      href={safeHref(m.videoUrl)}
                      target="_blank"
                      rel="noreferrer"
                      className={`flex items-center gap-1 underline ${
                        m.sender === myRole ? "text-white" : "text-blue-600"
                      }`}
                    >
                      <Video size={11} /> 動画を見る
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>

      <button
        onClick={() => setShowExtra((v) => !v)}
        className="text-xs text-blue-600 hover:underline mb-1 py-2"
      >
        {showExtra ? "詳細入力を閉じる" : "＋ 痛みの種類・動画リンクなど詳細を追加"}
      </button>
      {showExtra && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-2">
          <select
            value={painType}
            onChange={(e) => setPainType(e.target.value)}
            className="border border-slate-300 rounded-lg px-2 py-2.5 text-sm bg-white"
          >
            <option value="">痛みの種類（任意）</option>
            {PAIN_TYPES.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          <input
            value={timestampNote}
            onChange={(e) => setTimestampNote(e.target.value)}
            placeholder="例：0:30の動きを見てほしい"
            className="border border-slate-300 rounded-lg px-3 py-2.5 text-sm"
          />
          <input
            value={videoUrl}
            onChange={(e) => setVideoUrl(e.target.value)}
            placeholder="動画リンク（URL）"
            className="col-span-1 sm:col-span-2 border border-slate-300 rounded-lg px-3 py-2.5 text-sm"
          />
        </div>
      )}

      {attachment && (
        <div className="mb-2 flex items-start gap-2">
          <div className="flex-1">
            <AttachmentPreview url={attachment.url} kind={attachment.kind} />
          </div>
          <button
            type="button"
            onClick={() => setAttachment(null)}
            className="text-slate-400 hover:text-red-500 p-2.5 -m-1"
            aria-label="添付を取り消す"
          >
            <X size={16} />
          </button>
        </div>
      )}
      {playerId && (
        <div className="mb-2">
          <MediaUploadButton
            playerId={playerId}
            orgId={orgId}
            context="message"
            label={attachment ? "別の写真・動画に差し替える" : "写真・動画を添付"}
            onUploaded={(r) => setAttachment({ url: r.url, kind: r.kind })}
          />
        </div>
      )}
      {roleOptions && <QuickReplies orgId={orgId} onPick={(v) => setText((t) => (t.trim() ? `${t} ${v}` : v))} />}
      <div className="flex flex-wrap gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => isEnterKey(e) && handleSend()}
          placeholder="メッセージを入力"
          className="flex-1 min-w-0 border border-slate-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          onClick={handleSend}
          disabled={sending}
          className="px-4 py-2.5 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:bg-slate-300"
        >
          送信
        </button>
      </div>
    </div>
  );
}

// ==================================================================
// 指導者モード
// ==================================================================
function CoachDashboard({
  orgId,
  asAdmin = false,
  onStaffLogout,
  masterProtocols,
  setMasterProtocols,
  coachPlayers,
  setCoachPlayers,
  coachLoading,
  slots,
  setSlots,
  phaseMenus,
  setPhaseMenus,
}) {
  const [installSkip, setInstallSkip] = useState(() => installSkipped());
  const isYouth = useIsYouth();
  const [guideSeen, markYouthGuideSeen] = useYouthGuideSeen("staff");
  const youthGuideSeen = guideSeen || asAdmin;
  const [youthGuideOpen, setYouthGuideOpen] = useState(false);
  // 画面下のタブ（選手画面と同じ形）。読み込み直しても同じタブに戻る
  const COACH_TAB_KEY = "resprint.coachTab";
  const [subTab, setSubTabState] = useState(() => {
    try {
      const t = window.sessionStorage.getItem(COACH_TAB_KEY);
      return ["players", "protocols", "menus", "scheduling", "settings"].includes(t) ? t : "players";
    } catch {
      return "players";
    }
  });
  const setSubTab = (t) => {
    setSubTabState(t);
    try {
      window.sessionStorage.setItem(COACH_TAB_KEY, t);
    } catch {
      // 覚えられなくても動く
    }
    window.scrollTo(0, 0);
  };

  // 対応が必要な選手の数（SOS・面談の申し込み・未読のチャット）
  const attention = coachPlayers.filter(
    (p) =>
      !p.completedAt &&
      (p.sos ||
        pendingConsultations(p).length > 0 ||
        p.messages.some((m) => m.sender === "player" && !m.isRead) ||
        (meetingAlertLevel(p, slots) === "yellow" && !upcomingMeeting(p, slots)) ||
        p.guardianSupportStatus === "unresolved")
  ).length;
  useEffect(() => {
    setIconBadge(attention);
    return () => setIconBadge(0);
  }, [attention]);
  // 通知をオンにしてある端末は、開くたびに登録を最新にする
  // （管理者として入っているときは、この端末の登録をほかの組織に付け替えないよう触らない）
  useEffect(() => {
    if (!asAdmin) refreshPush(sbRpc, { orgId, role: "coach" });
  }, [orgId, asAdmin]);

  const tabs = [
    { key: "players", label: "選手", icon: Users, badge: attention },
    { key: "protocols", label: "プロトコル", icon: ClipboardList },
    { key: "menus", label: "補助トレ", icon: Dumbbell },
    { key: "scheduling", label: "日程調整", icon: CalendarRange },
    { key: "settings", label: "その他", icon: MoreHorizontal },
  ];

  return (
    <div className="max-w-6xl mx-auto px-4 pt-4 sm:pt-6 pb-28 lg:max-w-none lg:pl-60 lg:pr-8 lg:pb-10">
      <nav
        className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 print:hidden safe-nav lg:inset-x-auto lg:left-0 lg:top-0 lg:w-52 lg:z-10 lg:bg-white lg:border-t-0 lg:border-r lg:pt-[88px]"
        aria-label="指導者メニュー"
      >
        <BottomTabs tabs={tabs} active={subTab} onChange={setSubTab} />
      </nav>

      {isYouth && (!youthGuideSeen || youthGuideOpen) && (
        <YouthGuide
          role="staff"
          first={!youthGuideSeen}
          onClose={() => {
            markYouthGuideSeen();
            setYouthGuideOpen(false);
          }}
        />
      )}
      {/* スマホのブラウザで開いているとき：指導者も、まずホーム画面への追加（最優先）。通知の案内はそのあと */}
      {asAdmin ? null : needsInstall() && !installSkip ? (
        <InstallGate orgId={orgId} player={null} onSkip={() => setInstallSkip(true)} />
      ) : (
        <NotifyPrompt orgId={orgId} role="coach" />
      )}

      {subTab === "protocols" && (
        <ProtocolManagement orgId={orgId} masterProtocols={masterProtocols} setMasterProtocols={setMasterProtocols} />
      )}
      {subTab === "menus" && (
        <MenuLibraryManagement
          orgId={orgId}
          masterProtocols={masterProtocols}
          phaseMenus={phaseMenus}
          setPhaseMenus={setPhaseMenus}
        />
      )}
      {subTab === "scheduling" && (
        <div className="space-y-6">
          <MeetingsBoard
            orgId={orgId}
            slots={slots}
            setSlots={setSlots}
            coachPlayers={coachPlayers}
            setCoachPlayers={setCoachPlayers}
            onOpenPlayers={() => setSubTab("players")}
          />
          <CoachScheduling orgId={orgId} slots={slots} setSlots={setSlots} />
        </div>
      )}
      {subTab === "settings" && (
        <div className="max-w-md mx-auto space-y-5 lg:max-w-none lg:space-y-0 lg:grid lg:grid-cols-2 lg:gap-5 lg:items-start">
          {!asAdmin && <NotifyToggle orgId={orgId} role="coach" />}
          <MeetingUrlSetting orgId={orgId} />
          <ConditionSettingsCard orgId={orgId} />
          {isYouth && <YouthGuideButton onClick={() => setYouthGuideOpen(true)} />}
          {isYouth && <NutritionVideosSetting orgId={orgId} />}
          {!coachLoading && <ReturnDaysByInjuryCard orgId={orgId} players={coachPlayers} protocols={masterProtocols} />}
          <ExportCard players={coachPlayers} protocols={masterProtocols} loading={coachLoading} />
          <StaffAccountsCard orgId={orgId} onLogout={asAdmin ? null : onStaffLogout} />
          <CoachSettings orgId={orgId} />
          {/* 免責文は「その他」の一番下に、常に同じ文面で出す */}
          <div className="space-y-5 lg:col-span-2">
            <StandingNotice />
            <p className="text-center text-[11px] text-slate-400">{APP_BUILD}</p>
          </div>
        </div>
      )}
      {subTab === "players" &&
        (coachLoading ? (
          <div className="flex items-center justify-center py-16 text-slate-400 gap-2">
            <Loader2 className="animate-spin" size={20} /> 選手データを読み込み中...
          </div>
        ) : (
          <PlayerManagement
            orgId={orgId}
            masterProtocols={masterProtocols}
            coachPlayers={coachPlayers}
            setCoachPlayers={setCoachPlayers}
            slots={slots}
            setSlots={setSlots}
            phaseMenus={phaseMenus}
          />
        ))}
    </div>
  );
}

// ---------- 設定：指導者パスワードの変更 ----------
// v15.40：コンディションの設定（組織ごと）。記録する項目・基準の値・復帰後の見守りの日数
//   基準の値は作者・指導者が決めるまでの仮の値。ここで組織ごとに変えられる
function ConditionSettingsCard({ orgId }) {
  const ctx = useConditionSettings();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(ctx.items);
  const [criteria, setCriteria] = useState(ctx.criteria);
  const [days, setDays] = useState(ctx.monitoringDays);
  const [hour, setHour] = useState(ctx.reminderHour);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => {
    if (!open) {
      setItems(ctx.items);
      setCriteria(ctx.criteria);
      setDays(ctx.monitoringDays);
      setHour(ctx.reminderHour);
    }
  }, [ctx, open]);
  const setC = (key, patch) => setCriteria((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));
  const num = (v, min, max) => Math.min(max, Math.max(min, Number(v) || min));
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const rows = await sbUpsert(
        "org_condition_settings",
        {
          org_id: orgId,
          items,
          criteria,
          monitoring_days: num(days, 1, 365),
          // 列がない DB（v48 の前）には送らない
          ...(ctx.hasReminderHour ? { reminder_hour: Math.min(23, Math.max(0, Number(hour) || 0)) } : {}),
          updated_at: new Date().toISOString(),
        },
        "org_id"
      );
      if (rows?.[0]) ctx.setRow?.(rows[0]);
      setMsg("保存しました");
    } catch (err) {
      setMsg(errText(err));
    } finally {
      setBusy(false);
    }
  };
  const numInput = (value, onChange, label, step = 1) => (
    <input
      type="number"
      inputMode="decimal"
      step={step}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      className="w-16 border border-slate-300 rounded-md px-2 py-1 text-sm text-center"
    />
  );
  const crit = [
    ["pain_min", <>痛みが {numInput(criteria.pain_min.value, (v) => setC("pain_min", { value: num(v, 1, 10) }), "痛みの値")} 以上</>],
    ["pain_days", <>痛み {numInput(criteria.pain_days.min, (v) => setC("pain_days", { min: num(v, 1, 10) }), "痛みの下限")} 以上が {numInput(criteria.pain_days.days, (v) => setC("pain_days", { days: num(v, 2, 14) }), "痛みの日数")} 日続く</>],
    ["sleep_short", <>睡眠 {numInput(criteria.sleep_short.hours, (v) => setC("sleep_short", { hours: num(v, 1, 12) }), "睡眠時間", 0.5)} 時間未満が {numInput(criteria.sleep_short.days, (v) => setC("sleep_short", { days: num(v, 1, 14) }), "睡眠の日数")} 日続く</>],
    ["condition_bad", <>体調「悪い」</>],
    ["sos", <>SOS</>],
  ];
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5" data-testid="condition-settings">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between text-sm font-bold text-slate-700">
        <span className="flex items-center gap-1.5">
          <SlidersHorizontal size={16} className="text-blue-600" /> コンディションの設定
        </span>
        {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      {open && (
        <div className="mt-4 space-y-4">
          <div>
            <p className="text-xs font-bold text-slate-600 mb-1">記録する項目</p>
            {CONDITION_ITEMS.map((it) => (
              <label key={it.key} className="flex items-center gap-3 text-sm text-slate-700 py-1.5">
                <input
                  type="checkbox"
                  checked={!!items[it.key]}
                  onChange={(e) => setItems((prev) => ({ ...prev, [it.key]: e.target.checked }))}
                  className="w-5 h-5 accent-blue-600"
                />
                {it.label}
              </label>
            ))}
          </div>
          <div>
            <p className="text-xs font-bold text-slate-600 mb-1">指導者に知らせる基準</p>
            {crit.map(([key, body]) => (
              <label key={key} className="flex items-center gap-3 text-sm text-slate-700 py-1.5 flex-wrap">
                <input
                  type="checkbox"
                  checked={!!criteria[key]?.on}
                  onChange={(e) => setC(key, { on: e.target.checked })}
                  className="w-5 h-5 accent-blue-600"
                />
                <span className="flex items-center gap-1 flex-wrap">{body}</span>
              </label>
            ))}
          </div>
          <div className="flex items-center gap-2 text-sm text-slate-700">
            <span>復帰後の見守り</span>
            {numInput(days, setDays, "見守りの日数")}
            <span>日</span>
          </div>
          {ctx.hasReminderHour && (
            <div className="flex items-center gap-2 text-sm text-slate-700">
              <span>記録がまだの選手へのお知らせ</span>
              <select
                value={hour}
                onChange={(e) => setHour(Number(e.target.value))}
                aria-label="お知らせの時刻"
                data-testid="reminder-hour"
                className="border border-slate-300 rounded-md px-2 py-1 text-sm"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {h}時
                  </option>
                ))}
              </select>
            </div>
          )}
          <p className="text-[10px] text-slate-400">{DISCLAIMER_MAIN}</p>
          {msg && <p className="text-xs text-slate-500">{msg}</p>}
          <button onClick={save} disabled={busy} className="w-full py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:bg-slate-300">
            {busy ? "保存中..." : "保存する"}
          </button>
        </div>
      )}
    </div>
  );
}

function CoachSettings({ orgId }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);

  const handleChange = async () => {
    setError(null);
    setSuccess(false);
    if (next.length < 4) {
      setError("新しいパスワードは4文字以上にしてください");
      return;
    }
    if (next !== confirm) {
      setError("新しいパスワード（確認）が一致しません");
      return;
    }
    setSaving(true);
    try {
      // 今のパスワードの確認と変更は、サーバーの中で行う（v21）
      const changed = await sbRpc("coach_change_password", {
        p_org_id: orgId,
        p_current: current,
        p_new: next,
      });
      if (!changed) {
        setError("現在のパスワードが違います。");
        return;
      }
      setSuccess(true);
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-md lg:max-w-none bg-white rounded-xl border border-slate-200 p-6">
      <h3 className="font-bold text-slate-700 text-sm mb-4 flex items-center gap-1.5">
        <KeyRound size={16} className="text-blue-600" /> チームの指導者パスワードの変更
      </h3>
      <p className="text-xs text-slate-500 mb-3">変更すると、自分以外の指導者は登録し直しになります。</p>
      <label className="text-xs text-slate-500">現在のパスワード</label>
      <input
        type="password"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
      <label className="text-xs text-slate-500">新しいパスワード</label>
      <input
        type="password"
        value={next}
        onChange={(e) => setNext(e.target.value)}
        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
      <label className="text-xs text-slate-500">新しいパスワード（確認）</label>
      <input
        type="password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-4 focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
      {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
      {success && <p className="text-xs text-green-600 mb-2">パスワードを変更しました。</p>}
      <button
        onClick={handleChange}
        disabled={saving}
        className="w-full py-2.5 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:bg-slate-300 flex items-center justify-center gap-2"
      >
        {saving && <Loader2 size={14} className="animate-spin" />}
        {saving ? "変更中..." : "パスワードを変更する"}
      </button>
    </div>
  );
}

// ---------- 日程調整：3者の空き時間登録 → 自動照合 → 公開 ----------
// ---------- 面談で使うオンライン会議の URL（組織ごとの設定） ----------
//   指導者が「いつも使う URL」（Zoom のパーソナルミーティングなど）を1つ登録しておくと、
//   選手が面談の枠を予約したときに、その URL が面談に自動で付く（v15.13）。
//   保存先は app_settings の key = 'meeting_url'。同じ組織の人（選手を含む）は読める（参加に必要なため）。
const MEETING_URL_KEY = "meeting_url";
async function fetchMeetingUrl(orgId) {
  const rows = await sbSelect(
    "app_settings",
    `?org_id=eq.${encodeURIComponent(orgId)}&key=eq.${MEETING_URL_KEY}&select=value`
  );
  const value = rows?.[0]?.value || "";
  return safeHref(value) ? value : "";
}

function MeetingUrlSetting({ orgId }) {
  const [url, setUrl] = useState("");
  const [savedUrl, setSavedUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let active = true;
    fetchMeetingUrl(orgId)
      .then((v) => {
        if (!active) return;
        setUrl(v);
        setSavedUrl(v);
      })
      .catch((err) => active && setError(errText(err)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [orgId]);

  const save = async () => {
    const value = url.trim();
    setError(null);
    setDone(false);
    if (value && !safeHref(value)) {
      setError("https:// で始まる URL を貼り付けてください。");
      return;
    }
    setSaving(true);
    try {
      await sbUpsert("app_settings", { org_id: orgId, key: MEETING_URL_KEY, value }, "key,org_id");
      setSavedUrl(value);
      setDone(true);
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <Video size={16} className="text-blue-600" /> 面談で使うオンライン会議の URL
        {savedUrl && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-green-100 text-green-700">登録済み</span>
        )}
      </p>
      <p className="text-xs text-slate-400 mb-3 leading-relaxed">
        登録しておくと、選手が面談を予約したときに自動で付きます。
      </p>
      <input
        value={url}
        onChange={(e) => {
          setUrl(e.target.value);
          setDone(false);
        }}
        placeholder={loading ? "読み込み中..." : "https://zoom.us/j/..."}
        disabled={loading}
        inputMode="url"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm"
      />
      {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
      {done && (
        <p className="text-xs text-green-600 mt-2">
          {savedUrl ? "保存しました。これから予約される面談に自動で付きます。" : "登録を消しました。"}
        </p>
      )}
      <button
        onClick={save}
        disabled={saving || loading || url.trim() === savedUrl}
        className="mt-3 w-full py-3 rounded-lg bg-slate-800 text-white text-sm font-bold disabled:bg-slate-300"
      >
        {saving ? "保存中..." : "保存する"}
      </button>
      <p className="text-[11px] text-slate-400 mt-2 leading-relaxed">
        予約済みの面談には反映されません。Zoom は待機室をオンにしておくと安心です。
      </p>
    </div>
  );
}

// ---------- 日程調整：決まった面談・公開中の枠の一覧 ----------
//   ・これからの面談：選手名・日時・参加できるスタッフ・オンライン会議URL・予約の取り消し
//   ・公開中の枠：まだ予約のない枠（公開をやめられる）
//   ・終わった面談：日時を過ぎたもの
function MeetingsBoard({ orgId, slots, setSlots, coachPlayers, setCoachPlayers, onOpenPlayers }) {
  const [error, setError] = useState(null);
  // 組織に登録してある「いつもの URL」（未入力の面談に、ボタン1つで入れられるように）
  const [defaultUrl, setDefaultUrl] = useState("");
  useEffect(() => {
    let active = true;
    fetchMeetingUrl(orgId)
      .then((v) => active && setDefaultUrl(v))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [orgId]);
  const [busyId, setBusyId] = useState(null);
  const [showPast, setShowPast] = useState(false);
  const now = new Date();
  const byTime = (a, b) => a.datetime.localeCompare(b.datetime);
  const isFuture = (s) => parseDatetime(s.datetime) > now;
  const upcoming = slots.filter((s) => s.bookedBy && isFuture(s)).sort(byTime);
  const open = slots.filter((s) => !s.bookedBy && isFuture(s)).sort(byTime);
  const past = slots.filter((s) => s.bookedBy && !isFuture(s)).sort(byTime).reverse();
  const playerOf = (id) => coachPlayers.find((p) => p.id === id) || null;
  const rolesOf = (s) => (s.matchedRoles || []).map((r) => SCHEDULING_ROLE_LABELS[r] || r).join("・");

  const saveZoomUrl = async (slotId, url) => {
    setError(null);
    try {
      await sbUpdate("slots", slotId, { zoom_url: url.trim() || null });
      setSlots((prev) => prev.map((s) => (s.id === slotId ? { ...s, zoomUrl: url.trim() || null } : s)));
    } catch (err) {
      setError(errText(err));
    }
  };

  // 予約の取り消し：枠を空きに戻し、選手にチャットで知らせる（通知も届く）
  const cancelBooking = async (slot) => {
    const player = playerOf(slot.bookedBy);
    const name = player?.name ?? "この選手";
    const sure = await askConfirm("面談の予約を取り消しますか？", {
      body: `${name}・${slot.datetime}\n枠は空きに戻り、選手にはチャットで知らせます。`,
      okLabel: "取り消す",
      danger: true,
    });
    if (!sure) return;
    setBusyId(slot.id);
    setError(null);
    try {
      await sbUpdate("slots", slot.id, { booked_by: null });
      if (player) {
        await sbUpdate("players", player.id, { booked_slot_id: null });
        const [msg] = await sbInsert("messages", {
          player_id: player.id,
          sender: "staff",
          staff_role: "coach",
          content: `【面談の取り消し】${slot.datetime} の面談の予約を取り消しました。あらためて日程を相談させてください。`,
        });
        setCoachPlayers((prev) =>
          prev.map((p) =>
            p.id === player.id
              ? { ...p, bookedSlotId: null, messages: msg ? [...p.messages, normalizeMessage(msg)] : p.messages }
              : p
          )
        );
      }
      setSlots((prev) => prev.map((s) => (s.id === slot.id ? { ...s, bookedBy: null } : s)));
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusyId(null);
    }
  };

  // 公開をやめる（まだ予約のない枠だけ）
  const removeOpenSlot = async (slot) => {
    if (!(await askConfirm("この枠の公開をやめますか？", { body: slot.datetime, okLabel: "公開をやめる" }))) return;
    setBusyId(slot.id);
    setError(null);
    try {
      await sbDelete("slots", slot.id);
      setSlots((prev) => prev.filter((s) => s.id !== slot.id));
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5">
      <h3 className="font-bold text-slate-700 text-sm mb-1 flex items-center gap-1.5">
        <CalendarClock size={16} className="text-blue-600" /> 決まった面談
        <span className="text-xs font-normal text-slate-400">これから {upcoming.length}件</span>
      </h3>
      {error && <p className="text-xs text-red-500 mb-2">{error}</p>}

      {upcoming.length === 0 ? (
        <p className="text-sm text-slate-400 py-2">これからの面談の予約はありません。</p>
      ) : (
        <ul className="space-y-2 mt-2">
          {upcoming.map((s) => {
            const player = playerOf(s.bookedBy);
            return (
              <li key={s.id} className="border border-blue-200 bg-blue-50/50 rounded-lg p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-800">{s.datetime}</p>
                    <p className="text-sm text-slate-700 break-words">{player?.name ?? "（選手が見つかりません）"}</p>
                    <p className="text-[11px] text-slate-500">
                      {rolesOf(s) || "参加者未設定"}
                      {meetingDaysLabel(player, s.datetime) ? `・${meetingDaysLabel(player, s.datetime)}` : ""}
                    </p>
                  </div>
                  <button
                    onClick={() => cancelBooking(s)}
                    disabled={busyId === s.id}
                    className="shrink-0 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-600 hover:text-red-600 hover:border-red-300 disabled:opacity-40"
                  >
                    予約を取り消す
                  </button>
                </div>
                <MeetingUrlField key={`${s.id}:${s.zoomUrl || ""}`} slot={s} onSave={saveZoomUrl} defaultUrl={defaultUrl} />
              </li>
            );
          })}
        </ul>
      )}

      <h4 className="font-bold text-slate-600 text-xs mt-5 mb-1">公開中の枠（まだ予約なし）{open.length}件</h4>
      {open.length === 0 ? (
        <p className="text-xs text-slate-400">公開中の枠はありません。</p>
      ) : (
        <ul className="space-y-1.5">
          {open.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-2 border border-slate-200 rounded-lg px-3 py-2">
              <span className="text-sm text-slate-700">
                {s.datetime}
                <span className="block text-[11px] text-slate-400">{rolesOf(s)}</span>
              </span>
              <button
                onClick={() => removeOpenSlot(s)}
                disabled={busyId === s.id}
                className="shrink-0 px-3 py-2 rounded-lg text-xs text-slate-500 border border-slate-200 hover:text-red-600 hover:border-red-300 disabled:opacity-40"
              >
                公開をやめる
              </button>
            </li>
          ))}
        </ul>
      )}

      {past.length > 0 && (
        <div className="mt-5">
          <button onClick={() => setShowPast((v) => !v)} className="text-xs text-blue-600 underline py-2">
            終わった面談 {past.length}件を{showPast ? "閉じる" : "見る"}
          </button>
          {showPast && (
            <ul className="space-y-1 mt-1">
              {past.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 bg-slate-50 rounded-lg px-3 py-2 text-xs">
                  <span className="text-slate-600">
                    {s.datetime}・{playerOf(s.bookedBy)?.name ?? "（選手が見つかりません）"}
                  </span>
                  <span className="font-bold text-green-600 shrink-0">実施済み</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// オンライン会議URLの入力（面談1件ごと）
function MeetingUrlField({ slot, onSave, defaultUrl }) {
  const [url, setUrl] = useState(slot.zoomUrl || "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
   <div className="mt-2">
    {!slot.zoomUrl && defaultUrl && (
      <button
        onClick={() => onSave(slot.id, defaultUrl)}
        className="mb-2 w-full py-2 rounded-lg border border-blue-200 bg-white text-xs font-bold text-blue-700"
      >
        登録してあるいつもの URL を入れる
      </button>
    )}
    <div className="flex items-center gap-2">
      <Video size={14} className="text-slate-400 shrink-0" />
      <input
        value={url}
        onChange={(e) => {
          setUrl(e.target.value);
          setSaved(false);
        }}
        placeholder="オンライン会議URL（Zoomなど・任意）"
        className="flex-1 min-w-0 border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
      />
      <button
        onClick={async () => {
          setSaving(true);
          await onSave(slot.id, url);
          setSaving(false);
          setSaved(true);
        }}
        disabled={saving}
        className="shrink-0 px-3 py-2 rounded-lg bg-slate-800 text-white text-xs font-medium disabled:bg-slate-300"
      >
        {saved ? "保存済み" : "保存"}
      </button>
    </div>
   </div>
  );
}

function CoachScheduling({ orgId, slots, setSlots }) {
  const [availability, setAvailability] = useState([]);
  const [loading, setLoading] = useState(true);
  // 空き日程は、ログインした立場で登録する（v15.30）。面談の枠はコーチ・トレーナー・ドクターで数えるので、学生トレーナーはトレーナーとして扱う
  const staffRole = useStaffRole();
  const role = staffRole === "student_trainer" ? "trainer" : staffRole;
  // 空き日程は自由に書く（例「11月5日 13時〜17時 OK」）。1時間ごとの枠に直して登録する
  const [freeText, setFreeText] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState(null);
  const [error, setError] = useState(null);
  const parsed = useMemo(() => parseAvailabilityText(freeText), [freeText]);
  const alreadyMine = new Set(availability.filter((a) => a.role === role).map((a) => a.datetime));
  const newSlots = parsed.slots.filter((dt) => !alreadyMine.has(dt));

  const loadAvailability = async () => {
    setLoading(true);
    try {
      const rows = await sbSelect(
        "staff_availability",
        `?org_id=eq.${encodeURIComponent(orgId)}&select=*&order=datetime.asc`
      );
      // 時間が過ぎた空き時間は出さない
      setAvailability(rows.filter((a) => isUpcomingDatetime(a.datetime)));
    } catch (err) {
      setError(errText(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAvailability();
  }, [orgId]);

  const handleAddAvailability = async () => {
    if (!newSlots.length) return;
    setSaving(true);
    setError(null);
    setSavedCount(null);
    try {
      const inserted = await sbInsert(
        "staff_availability",
        newSlots.map((datetime) => ({ role, datetime, org_id: orgId }))
      );
      setAvailability((prev) => [...prev, ...inserted].sort((a, b) => a.datetime.localeCompare(b.datetime)));
      setSavedCount(inserted.length);
      setFreeText("");
      await refreshSlots();
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAvailability = async (id) => {
    try {
      await sbDelete("staff_availability", id);
      setAvailability((prev) => prev.filter((a) => a.id !== id));
      await refreshSlots();
    } catch (err) {
      setError(errText(err));
    }
  };

  const grouped = {};
  availability.forEach((a) => {
    if (!grouped[a.datetime]) grouped[a.datetime] = new Set();
    grouped[a.datetime].add(a.role);
  });

  // 2人以上そろった日時は DB が自動で公開する（v42 のトリガー）。登録・削除のあとに、公開中の枠を読み直す
  const refreshSlots = async () => {
    try {
      const rows = await sbSelect("slots", `?org_id=eq.${encodeURIComponent(orgId)}&select=*&order=datetime.asc`);
      setSlots(liveSlots(rows));
    } catch {
      // 読み直せなくても、登録そのものは済んでいる
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="bg-white rounded-xl border border-slate-200 p-5 h-fit">
        <h3 className="font-bold text-slate-700 text-sm mb-4">空いている日時を登録</h3>
        <label className="text-xs text-slate-500">空いている日時（{CHAT_STAFF_ROLE_LABELS[staffRole]}）</label>
        <textarea
          value={freeText}
          onChange={(e) => {
            setFreeText(e.target.value);
            setSavedCount(null);
          }}
          rows={4}
          placeholder={"11月5日 13時〜17時 OK\n11/6, 11/7 10時〜12時"}
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-2 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        {freeText.trim() && (
          <div className="mb-3">
            <p className="text-xs text-slate-500 mb-1">
              1時間ごとの枠 {newSlots.length}件
              {parsed.slots.length > newSlots.length && `（登録済み ${parsed.slots.length - newSlots.length}件は除く）`}
            </p>
            {newSlots.length > 0 && (
              <ul className="flex flex-wrap gap-1.5">
                {newSlots.map((dt) => (
                  <li key={dt} className="text-[11px] px-2 py-1 rounded-md bg-blue-50 text-blue-700 border border-blue-100">
                    {slotLabel(dt)}
                  </li>
                ))}
              </ul>
            )}
            {parsed.problems.map((msg) => (
              <p key={msg} className="text-[11px] text-amber-600 mt-1">
                {msg}
              </p>
            ))}
          </div>
        )}
        {savedCount != null && <p className="text-xs text-green-600 mb-2">{savedCount}件の枠を登録しました。</p>}
        {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
        <button
          onClick={handleAddAvailability}
          disabled={saving || newSlots.length === 0}
          className="w-full py-2.5 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:bg-slate-300 flex items-center justify-center gap-2"
        >
          {saving && <Loader2 size={14} className="animate-spin" />}
          {saving ? "登録中..." : newSlots.length ? `${newSlots.length}件を登録する` : "登録する"}
        </button>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-5">
        <h3 className="font-bold text-slate-700 text-sm mb-2">登録済みの日時</h3>
        <p className="text-xs text-slate-400 mb-3">
          コーチ・トレーナー・ドクターのうち <span className="font-bold text-slate-600">2人以上</span>
          そろった日時は、自動で選手に公開されます。
        </p>
        {loading ? (
          <p className="text-sm text-slate-400">読み込み中...</p>
        ) : (
          <ul className="space-y-2 max-h-72 overflow-y-auto">
            {Object.entries(grouped)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([datetime, roleSet]) => {
                const roles = Array.from(roleSet);
                const qualifies = matchedStaffCount(roleSet) >= MEETING_MIN_STAFF;
                return (
                  <li
                    key={datetime}
                    className={`rounded-lg px-3 py-2 text-xs border ${
                      qualifies ? "border-green-200 bg-green-50" : "border-slate-200 bg-slate-50"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-700">{datetime}</span>
                      {qualifies && <span className="text-green-600 font-bold">公開中</span>}
                    </div>
                    <p className="text-slate-500 mt-1">
                      {roles.map((r) => SCHEDULING_ROLE_LABELS[r]).join(" / ")}
                    </p>
                  </li>
                );
              })}
            {availability.length === 0 && <p className="text-sm text-slate-400">まだ登録がありません。</p>}
          </ul>
        )}
        <div className="mt-4 pt-4 border-t border-slate-100">
          <p className="text-xs text-slate-400 mb-2">個別の空き時間を削除</p>
          <ul className="space-y-1 max-h-40 overflow-y-auto">
            {availability.map((a) => (
              <li
                key={a.id}
                className="flex items-center justify-between text-xs bg-slate-50 rounded-lg px-3 py-1.5"
              >
                <span>
                  {SCHEDULING_ROLE_LABELS[a.role]} ・ {a.datetime}
                </span>
                <button onClick={() => handleDeleteAvailability(a.id)} className="text-slate-400 hover:text-red-500">
                  <Trash2 size={12} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

// ---------- メニューライブラリ：Phaseごとの推奨メニュー・NG代償動作・代替メニュー ----------
function MenuLibraryManagement({ orgId, masterProtocols, phaseMenus, setPhaseMenus }) {
  const [protocolId, setProtocolId] = useState(masterProtocols[0]?.id ?? "");
  const [phaseNumber, setPhaseNumber] = useState(1);
  const [name, setName] = useState("");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [ngCompensation, setNgCompensation] = useState("");
  const [alternativeMenu, setAlternativeMenu] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!protocolId && masterProtocols[0]) setProtocolId(masterProtocols[0].id);
  }, [masterProtocols, protocolId]);

  const handleAdd = async () => {
    if (!protocolId || !name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const payload = {
        org_id: orgId,
        protocol_id: protocolId,
        phase_number: phaseNumber,
        name: name.trim(),
        youtube_url: youtubeUrl.trim() || null,
        ng_compensation: ngCompensation.trim() || null,
        alternative_menu: alternativeMenu.trim() || null,
      };
      const [inserted] = await sbInsert("phase_menus", payload);
      setPhaseMenus((prev) => [...prev, normalizeMenu(inserted)]);
      setName("");
      setYoutubeUrl("");
      setNgCompensation("");
      setAlternativeMenu("");
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await sbDelete("phase_menus", id);
      setPhaseMenus((prev) => prev.filter((m) => m.id !== id));
    } catch (err) {
      setError(errText(err));
    }
  };

  const protocolName = (id) => masterProtocols.find((p) => p.id === id)?.name ?? "不明";

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="space-y-3">
        <h3 className="font-bold text-slate-700 text-sm">登録済みの補助トレーニング ({phaseMenus.length})</h3>
        {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => {
          const menusForPhase = phaseMenus.filter((m) => m.phaseNumber === n);
          if (menusForPhase.length === 0) return null;
          return (
            <div key={n} className="bg-white rounded-xl border border-slate-200 p-4">
              <p className={`text-xs font-bold mb-2 ${PHASE_TEXT_COLORS[n]}`}>PHASE {n}</p>
              <div className="space-y-2">
                {menusForPhase.map((m) => (
                  <div key={m.id} className="bg-slate-50 rounded-lg p-3 text-xs">
                    <div className="flex items-start justify-between">
                      <div>
                        <p className="font-bold text-slate-700">{m.name}</p>
                        <p className="text-slate-400">{protocolName(m.protocolId)}</p>
                      </div>
                      <button onClick={() => handleDelete(m.id)} className="text-slate-400 hover:text-red-500">
                        <Trash2 size={13} />
                      </button>
                    </div>
                    {m.youtubeUrl && (
                      <p className="mt-1 text-blue-600 flex items-center gap-1">
                        <Youtube size={12} /> {m.youtubeUrl}
                      </p>
                    )}
                    {m.ngCompensation && (
                      <p className="mt-1 text-red-500">NG代償動作：{m.ngCompensation}</p>
                    )}
                    {m.alternativeMenu && (
                      <p className="mt-1 text-slate-500">代替コソ練：{m.alternativeMenu}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
        {phaseMenus.length === 0 && <p className="text-sm text-slate-400">補助トレーニングは、まだ登録されていません。</p>}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-5 h-fit">
        <h3 className="font-bold text-slate-700 text-sm mb-4 flex items-center gap-1.5">
          <Dumbbell size={16} className="text-blue-600" /> 補助トレーニングを追加
        </h3>
        <label className="text-xs text-slate-500">対象プロトコル</label>
        <select
          value={protocolId}
          onChange={(e) => setProtocolId(e.target.value)}
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3 bg-white"
        >
          {masterProtocols.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}（全{p.phaseCount}段階）
            </option>
          ))}
          {masterProtocols.length === 0 && <option value="">プロトコル未登録</option>}
        </select>
        <label className="text-xs text-slate-500">対象の PHASE</label>
        <select
          value={phaseNumber}
          onChange={(e) => setPhaseNumber(Number(e.target.value))}
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3 bg-white"
        >
          {phaseRange(masterProtocols.find((p) => p.id === protocolId)).map((n) => (
            <option key={n} value={n}>
              PHASE {n}
            </option>
          ))}
        </select>
        <label className="text-xs text-slate-500">種目名</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例：チューブを使ったヒップヒンジ"
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
        />
        <label className="text-xs text-slate-500 flex items-center gap-1">
          <Youtube size={12} className="text-red-500" /> YouTubeリンク（任意）
        </label>
        <input
          value={youtubeUrl}
          onChange={(e) => setYoutubeUrl(e.target.value)}
          placeholder="https://www.youtube.com/watch?v=..."
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
        />
        <label className="text-xs text-slate-500">注意すべきNG代償動作</label>
        <textarea
          value={ngCompensation}
          onChange={(e) => setNgCompensation(e.target.value)}
          rows={2}
          placeholder="例：骨盤が後傾して腰が丸まる代償動作に注意"
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
        />
        <label className="text-xs text-slate-500">患部外でできる代わりのメニュー</label>
        <textarea
          value={alternativeMenu}
          onChange={(e) => setAlternativeMenu(e.target.value)}
          rows={2}
          placeholder="例：プランク、上半身の自重トレーニング"
          className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-3"
        />
        {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
        <button
          onClick={handleAdd}
          disabled={!protocolId || !name.trim() || saving}
          className="w-full py-2.5 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:bg-slate-300 flex items-center justify-center gap-2"
        >
          {saving && <Loader2 size={14} className="animate-spin" />}
          {saving ? "保存中..." : "追加する"}
        </button>
      </div>
    </div>
  );
}

// ---------- 選手・トレーナー共通：いまの PHASE のメニューカタログ表示 ----------
function PhaseMenuCatalog({ menus, protocolId, phaseNumber }) {
  const relevant = menus.filter((m) => m.protocolId === protocolId && m.phaseNumber === phaseNumber);
  if (relevant.length === 0) {
    return <p className="text-sm text-slate-400">この PHASE の補助トレーニングは、まだありません。</p>;
  }
  return (
    <div className="space-y-3">
      {relevant.map((m) => (
        <div key={m.id} className="bg-slate-50 rounded-lg p-3 text-sm">
          <p className="font-bold text-slate-700">{m.name}</p>
          {m.youtubeUrl && (
            <a
              href={safeHref(m.youtubeUrl)}
              target="_blank"
              rel="noreferrer"
              className="mt-1 flex items-center gap-1 text-blue-600 text-xs hover:underline"
            >
              <Youtube size={13} /> 動画を見る
            </a>
          )}
          {m.ngCompensation && (
            <p className="mt-1 text-xs text-red-500">NG代償動作：{m.ngCompensation}</p>
          )}
          {m.alternativeMenu && (
            <p className="mt-1 text-xs text-slate-500">患部外の代替コソ練：{m.alternativeMenu}</p>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------- プロトコル管理(CMS) ----------
function ProtocolManagement({ orgId, masterProtocols, setMasterProtocols }) {
  // フェーズ数はプロトコルごとに自由（5段階でも10段階でもよい）
  const makePhase = (i) => ({ title: "", conditionsText: "" });
  const blankPhases = (n = 5) => Array.from({ length: n }, (_, i) => makePhase(i));

  const [name, setName] = useState("");
  const [totalWeeks, setTotalWeeks] = useState(8);
  const [videoUrl, setVideoUrl] = useState("");
  const [scheme, setScheme] = useState("");
  const [phaseForms, setPhaseForms] = useState(blankPhases(5));
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const updatePhaseForm = (idx, field, value) => {
    setPhaseForms((prev) => prev.map((p, i) => (i === idx ? { ...p, [field]: value } : p)));
  };
  const addPhase = () => setPhaseForms((prev) => [...prev, makePhase(prev.length)]);
  const removePhase = (idx) =>
    setPhaseForms((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));

  const handleAddProtocol = async () => {
    if (!name.trim()) return;
    const phases = phaseForms.map((p) => ({
      title: p.title.trim() || "（名称なし）",
      conditions: p.conditionsText.split("\n").map((c) => c.trim()).filter(Boolean),
    }));
    const payload = {
      id: `proto-${Date.now()}`,
      org_id: orgId,
      name: name.trim(),
      total_weeks: Number(totalWeeks) || 8,
      video_url: videoUrl.trim() || null,
      classification_scheme: scheme || null,
      phases,
    };
    setSaving(true);
    setError(null);
    try {
      const [inserted] = await sbInsert("protocols", payload);
      setMasterProtocols((prev) => [...prev, normalizeProtocol(inserted)]);
      setName("");
      setTotalWeeks(8);
      setVideoUrl("");
      setScheme("");
      setPhaseForms(blankPhases(5));
      setShowAdd(false);
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProtocol = async (id, protoName) => {
    setError(null);
    try {
      const users = await sbSelect(
        "players",
        `?protocol_id=eq.${encodeURIComponent(id)}&org_id=eq.${encodeURIComponent(orgId)}&select=id,name`
      );
      const n = users?.length ?? 0;
      const warn =
        n > 0
          ? `\n\n注意：このプロトコルは現在 ${n}名 の選手が使用中です（${users
              .slice(0, 5)
              .map((u) => u.name)
              .join("、")}${n > 5 ? " ほか" : ""}）。\n削除すると、その選手のプロトコルは未設定になります。`
          : "";
      const sure = await askConfirm(`プロトコル「${protoName}」を削除しますか？`, {
        body: `${warn.trim() ? warn.trim() + "\n" : ""}この操作は取り消せません。`,
        okLabel: "削除する",
        danger: true,
      });
      if (!sure) return;
      await sbDelete("protocols", id);
      setMasterProtocols((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      setError(`削除できませんでした: ${errText(err)}`);
    }
  };

  const handleUpdateScheme = async (id, value) => {
    setError(null);
    try {
      await sbUpdate("protocols", id, { classification_scheme: value || null });
      setMasterProtocols((prev) =>
        prev.map((p) => (p.id === id ? { ...p, classificationScheme: value || null } : p))
      );
    } catch (err) {
      setError(errText(err));
    }
  };

  // 登録済みのプロトコルの中身（標準復帰期間・各フェーズの名称と条件）を書き換える。
  // フェーズの数は変えない（選手の現在の PHASE や記録とずれないように）。
  const handleUpdateContent = async (id, totalWeeks, phases) => {
    setError(null);
    await sbUpdate("protocols", id, { total_weeks: totalWeeks, phases });
    setMasterProtocols((prev) =>
      prev.map((p) => (p.id === id ? { ...p, totalWeeks, phases, phaseCount: phases.length || p.phaseCount } : p))
    );
  };

  // よくある質問の保存（失敗は呼び出し側で表示する）
  const handleUpdateFaq = async (id, faq) => {
    await sbUpdate("protocols", id, { faq });
    setMasterProtocols((prev) => prev.map((p) => (p.id === id ? { ...p, faq } : p)));
  };

  const handleUpdateVideoUrl = async (id, url) => {
    try {
      await sbUpdate("protocols", id, { video_url: url.trim() || null });
      setMasterProtocols((prev) =>
        prev.map((p) => (p.id === id ? { ...p, videoUrl: url.trim() || null } : p))
      );
    } catch (err) {
      setError(errText(err));
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="space-y-4">
        <h3 className="font-bold text-slate-700 text-sm">
          プロトコル {masterProtocols.length}件
        </h3>
        {masterProtocols.map((p) => (
          <ProtocolCard
            key={p.id}
            protocol={p}
            onDelete={handleDeleteProtocol}
            onSaveVideo={handleUpdateVideoUrl}
            onSaveScheme={handleUpdateScheme}
            onSaveContent={handleUpdateContent}
            onSaveFaq={handleUpdateFaq}
          />
        ))}
        {masterProtocols.length === 0 && (
          <p className="text-sm text-slate-400">まだプロトコルが登録されていません。</p>
        )}
        {error && <p className="text-xs text-red-500">{error}</p>}
      </div>

      {!showAdd && (
        <button
          onClick={() => setShowAdd(true)}
          className="h-fit w-full py-3 rounded-xl border border-dashed border-slate-300 text-sm font-bold text-slate-600 flex items-center justify-center gap-1.5"
        >
          <PlusCircle size={16} className="text-blue-600" /> プロトコルを追加
        </button>
      )}
      <div className={`bg-white rounded-xl border border-slate-200 p-5 h-fit ${showAdd ? "" : "hidden"}`}>
        <h3 className="font-bold text-slate-700 text-sm mb-4 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <PlusCircle size={16} className="text-blue-600" /> プロトコルを追加
          </span>
          <button onClick={() => setShowAdd(false)} className="text-slate-400 p-2 -m-2" aria-label="閉じる">
            <X size={16} />
          </button>
        </h3>
        <div className="space-y-3">
          <div>
            <label className="text-xs text-slate-500">怪我の名称</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例：前十字靭帯損傷"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="text-xs text-slate-500">全体復帰までの期間（週）</label>
            <input
              type="number"
              value={totalWeeks}
              onChange={(e) => setTotalWeeks(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="text-xs text-slate-500 flex items-center gap-1">
              <Youtube size={12} className="text-red-500" /> 参考動画URL（YouTube・任意）
            </label>
            <input
              value={videoUrl}
              onChange={(e) => setVideoUrl(e.target.value)}
              placeholder="https://www.youtube.com/watch?v=..."
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="text-xs text-slate-500">分類の分岐（任意）</label>
            <select
              value={scheme}
              onChange={(e) => setScheme(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 bg-white"
            >
              <option value="">なし</option>
              <option value="hamstring">ハムストリング（BAMIC × 損傷筋 × 部位）</option>
              <option value="jiss">JISS分類（I型・II型・III型）</option>
            </select>
          </div>

          <div className="flex items-center justify-between">
            <label className="text-xs text-slate-500">
              PHASE の構成（全 {phaseForms.length} 段階）
            </label>
            <button
              onClick={addPhase}
              className="text-[11px] px-2.5 py-1 rounded-full border border-blue-200 text-blue-600 hover:bg-blue-50"
            >
              PHASE を追加
            </button>
          </div>

          <div className="max-h-72 overflow-y-auto space-y-3 pr-1">
            {phaseForms.map((p, idx) => (
              <div key={idx} className="border border-slate-200 rounded-lg p-3">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs text-slate-500">PHASE {idx + 1} 名称</label>
                  {phaseForms.length > 1 && (
                    <button
                      onClick={() => removePhase(idx)}
                      className="text-slate-400 hover:text-red-500"
                      title="この PHASE を削除"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
                <input
                  value={p.title}
                  onChange={(e) => updatePhaseForm(idx, "title", e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-1 mb-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <label className="text-xs text-slate-500">クリア条件（1行に1つ）</label>
                <textarea
                  value={p.conditionsText}
                  onChange={(e) => updatePhaseForm(idx, "conditionsText", e.target.value)}
                  rows={3}
                  placeholder={"例：\n他動ROMが健側90%以上\n軽いジョグで痛みなし"}
                  className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            ))}
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <button
            onClick={handleAddProtocol}
            disabled={!name.trim() || saving}
            className="w-full py-2.5 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:bg-slate-300 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            {saving ? "保存中..." : "プロトコルを追加する"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ProtocolCard({ protocol, onDelete, onSaveVideo, onSaveScheme, onSaveContent, onSaveFaq }) {
  const [videoUrl, setVideoUrl] = useState(protocol.videoUrl || "");
  const [savingVideo, setSavingVideo] = useState(false);
  // 中身の編集（フェーズの数は変えない）
  const [editing, setEditing] = useState(false);
  const [showPhases, setShowPhases] = useState(false);
  const [weeksDraft, setWeeksDraft] = useState(String(protocol.totalWeeks ?? 8));
  const [phaseDrafts, setPhaseDrafts] = useState([]);
  const [savingContent, setSavingContent] = useState(false);
  const [contentError, setContentError] = useState(null);

  const startEdit = () => {
    setWeeksDraft(String(protocol.totalWeeks ?? 8));
    setPhaseDrafts(
      protocol.phases.map((ph) => ({ title: ph.title || "", conditionsText: (ph.conditions || []).join("\n") }))
    );
    setContentError(null);
    setEditing(true);
  };
  const updateDraft = (idx, field, value) =>
    setPhaseDrafts((prev) => prev.map((p, i) => (i === idx ? { ...p, [field]: value } : p)));

  const saveContent = async () => {
    const weeks = Number(weeksDraft);
    if (!Number.isFinite(weeks) || weeks < 1 || weeks > 104) {
      setContentError("標準復帰期間は1〜104週で入力してください。");
      return;
    }
    // 元のフェーズの情報（他の項目があれば）を残したまま、名称と条件だけ差し替える
    const phases = protocol.phases.map((ph, i) => ({
      ...ph,
      title: phaseDrafts[i]?.title.trim() || ph.title || "（名称なし）",
      conditions: (phaseDrafts[i]?.conditionsText || "").split("\n").map((c) => c.trim()).filter(Boolean),
    }));
    setSavingContent(true);
    setContentError(null);
    try {
      await onSaveContent(protocol.id, Math.round(weeks), phases);
      setEditing(false);
    } catch (err) {
      setContentError(`保存できませんでした: ${errText(err)}`);
    } finally {
      setSavingContent(false);
    }
  };

  const handleSave = async () => {
    setSavingVideo(true);
    await onSaveVideo(protocol.id, videoUrl);
    setSavingVideo(false);
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4">
      <div className="flex items-start justify-between">
        <div>
          <p className="font-bold text-slate-800">{protocol.name}</p>
          <p className="text-xs text-slate-400">全体復帰までの期間: 約{protocol.totalWeeks}週間</p>
          <div className="flex items-center gap-1.5 mt-1">
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600">
              全 {protocol.phaseCount} 段階
            </span>
            {(protocol.classificationScheme === "hamstring" || protocol.classificationScheme === "jiss") && (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700">
                分類分岐あり
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {!editing && (
            <button
              onClick={startEdit}
              className="flex items-center gap-1 px-3 py-2 rounded-lg border border-blue-200 text-blue-600 text-xs font-bold hover:bg-blue-50"
            >
              <Pencil size={13} /> 編集
            </button>
          )}
          <button
            onClick={() => onDelete(protocol.id, protocol.name)}
            className="text-slate-400 hover:text-red-500 p-2.5"
            title="このプロトコルを削除"
            aria-label="このプロトコルを削除"
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
      {editing && (
        <div className="mt-3 space-y-3 border border-blue-200 bg-blue-50/40 rounded-lg p-3">
          <div>
            <label className="text-xs font-bold text-slate-600">全体復帰までの期間（週）</label>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={104}
              value={weeksDraft}
              onChange={(e) => setWeeksDraft(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-1 bg-white"
            />
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            PHASE の数（{protocol.phases.length}）は変わりません。条件の順番を入れ替えると、記録済みの「できた」とずれます。
          </p>
          {phaseDrafts.map((p, idx) => (
            <div key={idx} className="bg-white border border-slate-200 rounded-lg p-3">
              <label className="text-xs text-slate-500">PHASE {idx + 1} 名称</label>
              <input
                value={p.title}
                onChange={(e) => updateDraft(idx, "title", e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 mb-2"
              />
              <label className="text-xs text-slate-500">条件（1行に1つ）</label>
              <textarea
                value={p.conditionsText}
                onChange={(e) => updateDraft(idx, "conditionsText", e.target.value)}
                rows={Math.max(3, p.conditionsText.split("\n").length + 1)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1"
              />
            </div>
          ))}
          {contentError && <p className="text-xs text-red-500">{contentError}</p>}
          <div className="flex gap-2 sticky bottom-20 lg:bottom-4">
            <button
              onClick={() => setEditing(false)}
              disabled={savingContent}
              className="flex-1 py-3 rounded-lg border border-slate-300 bg-white text-slate-600 text-sm"
            >
              やめる
            </button>
            <button
              onClick={saveContent}
              disabled={savingContent}
              className="flex-1 py-3 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:bg-slate-300 flex items-center justify-center gap-1.5"
            >
              {savingContent ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              {savingContent ? "保存中..." : "保存する"}
            </button>
          </div>
        </div>
      )}
      {!editing && (
        <button
          onClick={() => setShowPhases((v) => !v)}
          className="mt-3 w-full flex items-center justify-between px-3 py-2.5 rounded-lg bg-slate-50 text-sm text-slate-600"
        >
          PHASE と条件
          {showPhases ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      )}
      <div className={`mt-2 space-y-2 ${editing || !showPhases ? "hidden" : ""}`}>
        {protocol.phases.map((ph, i) => (
          <div key={i} className="text-xs bg-slate-50 rounded-lg px-3 py-2">
            <p className="font-semibold text-slate-600">
              PHASE {i + 1}: {ph.title}
            </p>
            <ul className="mt-1 list-disc list-inside text-slate-500">
              {ph.conditions.map((c, j) => (
                <li key={j}>{c}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <FaqEditor protocol={protocol} onSave={onSaveFaq} />
      <div className="mt-3 pt-3 border-t border-slate-100">
        <label className="text-xs text-slate-500">分類の分岐</label>
        <select
          value={protocol.classificationScheme || ""}
          onChange={(e) => onSaveScheme(protocol.id, e.target.value)}
          className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-xs mt-1 bg-white"
        >
          <option value="">なし</option>
          <option value="hamstring">ハムストリング（BAMIC × 損傷筋 × 部位）</option>
          <option value="jiss">JISS分類（I型・II型・III型）</option>
        </select>
      </div>

      <div className="mt-3 pt-3 border-t border-slate-100">
        <label className="text-xs text-slate-500 flex items-center gap-1">
          <Youtube size={12} className="text-red-500" /> 参考動画URL
        </label>
        <div className="flex gap-2 mt-1">
          <input
            value={videoUrl}
            onChange={(e) => setVideoUrl(e.target.value)}
            placeholder="https://www.youtube.com/watch?v=..."
            className="flex-1 border border-slate-300 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            onClick={handleSave}
            disabled={savingVideo}
            className="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-medium hover:bg-slate-700 disabled:bg-slate-300"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- 選手管理（2ペイン） ----------
// v15.37：指導者の選手一覧の並び順。どれも同じ順位のときは PHASE 順→名前順
const PLAYER_SORTS = [
  { key: "phase", label: "PHASE順" },
  { key: "pain", label: "痛みが高い順" },
  { key: "noReport", label: "日報なしを上に" },
  { key: "attention", label: "新着・未対応を上に" },
  { key: "name", label: "名前順" },
];
function playerNeedsAttention(p) {
  const unread = (p.messages || []).filter((m) => m.sender === "player" && !m.isRead).length;
  return Boolean(p.sos || (unread > 0 && p.supportStatus !== "in_progress" && p.supportStatus !== "resolved"));
}
function sortPlayersBy(players, key) {
  const byName = (a, b) => (a.name || "").localeCompare(b.name || "", "ja");
  const base = (a, b) => a.currentPhase - b.currentPhase || byName(a, b);
  const vasOf = (p) => {
    const r = latestReport(p);
    return r && r.vas !== null && r.vas !== undefined ? Number(r.vas) : -1;
  };
  const cmp = {
    phase: base,
    name: byName,
    pain: (a, b) => vasOf(b) - vasOf(a) || base(a, b),
    noReport: (a, b) => {
      const na = !a.completedAt && !reportedToday(a) ? 1 : 0;
      const nb = !b.completedAt && !reportedToday(b) ? 1 : 0;
      return nb - na || base(a, b);
    },
    attention: (a, b) => {
      const sa = (playerNeedsAttention(a) ? 2 : 0) + (pendingConsultations(a).length ? 1 : 0);
      const sb = (playerNeedsAttention(b) ? 2 : 0) + (pendingConsultations(b).length ? 1 : 0);
      return sb - sa || base(a, b);
    },
  }[key] || base;
  return [...players].sort(cmp);
}

// v15.40：「怪我をしていない人」の一覧の1行。基準に当たった事実・見守り中・未入力・今日の記録を並べるだけ
function HealthyPlayerRow({ player: p, info, selected, onSelect }) {
  const settings = useConditionSettings();
  const crit = settings.criteria;
  const r = latestReport(p);
  const todays = r && r.date === todayStr() ? r : null;
  const unread = p.messages.filter((m) => m.sender === "player" && !m.isRead).length;
  const hasAlert = info.alerts.length > 0;
  const week = weekWindow(0);
  const days7 = new Set((p.reports || []).filter((x) => x.date >= week.from && x.date <= week.to).map((x) => x.date)).size;
  return (
    <button
      onClick={onSelect}
      className={`w-full text-left px-4 py-3 hover:bg-slate-50 ${hasAlert ? "bg-red-50" : selected ? "bg-blue-50" : ""}`}
      data-testid="healthy-row"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-baseline gap-2 min-w-0">
          <p className={`text-sm font-semibold ${hasAlert ? "text-red-700" : "text-slate-800"}`}>{p.name}</p>
          <span className="text-[11px] text-slate-400 shrink-0" data-testid="days7">
            7日中{days7}日
          </span>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
          {info.status.kind === "monitoring" && (
            <span className="bg-amber-100 text-amber-800 text-[10px] font-bold px-2 py-0.5 rounded-full">
              復帰後{info.status.days}日
            </span>
          )}
          {unread > 0 && (
            <span className="flex items-center gap-0.5 bg-blue-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">
              <MessageCircle size={10} /> {unread}
            </span>
          )}
          {!info.reported && (
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border border-slate-300 text-slate-500">未入力</span>
          )}
        </div>
      </div>
      {hasAlert && (
        <div className="flex flex-wrap gap-1 mt-1" data-testid="alert-facts">
          {info.alerts.map((a) => (
            <span key={a.rule} className="bg-red-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
              {a.fact}
            </span>
          ))}
        </div>
      )}
      {todays && (
        <div className="flex flex-wrap gap-1 mt-1.5" data-testid="today-values">
          {[
            todays.condition
              ? { k: "c", t: `体調 ${todays.condition === "good" ? "良い" : "悪い"}`, hit: todays.condition === "bad" && crit.condition_bad?.on }
              : null,
            todays.sleepHours !== null && todays.sleepHours !== undefined
              ? { k: "s", t: `睡眠 ${todays.sleepHours}時間`, hit: crit.sleep_short?.on && Number(todays.sleepHours) < Number(crit.sleep_short.hours) }
              : null,
            todays.practiceMinutes !== null && todays.practiceMinutes !== undefined
              ? { k: "p", t: todays.practiceMinutes === 0 ? "練習 休み" : `練習 ${todays.practiceMinutes}分` }
              : null,
            sessionLoadOf(todays) !== null ? { k: "l", t: `負荷 ${sessionLoadOf(todays)}` } : null,
            todays.vas ? { k: "v", t: `痛み ${todays.vas}`, hit: crit.pain_min?.on && Number(todays.vas) >= Number(crit.pain_min.value) } : null,
          ]
            .filter(Boolean)
            .map((x) => (
              <span
                key={x.k}
                className={`text-[11px] px-1.5 py-0.5 rounded ${x.hit ? "bg-red-100 text-red-700 font-bold" : "bg-slate-100 text-slate-600"}`}
              >
                {x.t}
              </span>
            ))}
        </div>
      )}
    </button>
  );
}

// 週のまとめ（怪我をしていない人の一覧の下）。数字を並べるだけ
function TeamWeekSummaryCard({ players }) {
  const settings = useConditionSettings();
  const alerts = players.flatMap((p) => p.alerts || []);
  const sum = teamWeekSummary(players, alerts);
  if (!players.length) return null;
  const row = (label, a, b) => (
    <tr className="border-t border-slate-100">
      <td className="py-1.5 text-slate-500">{label}</td>
      <td className="py-1.5 text-right font-bold text-slate-700">{a}</td>
      <td className="py-1.5 text-right text-slate-400">{b}</td>
    </tr>
  );
  const pct = (w) => (w.possible ? `${Math.round((w.days / w.possible) * 100)}%` : "-");
  return (
    <div className="px-4 py-3 border-t border-slate-200" data-testid="team-week-summary">
      <p className="text-xs font-bold text-slate-600 mb-1">今週のまとめ</p>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-[10px] text-slate-400">
            <th />
            <th className="text-right font-normal">直近7日</th>
            <th className="text-right font-normal">その前</th>
          </tr>
        </thead>
        <tbody>
          {row("入力した人", `${sum.thisWeek.players}名`, `${sum.lastWeek.players}名`)}
          {row("入力率", pct(sum.thisWeek), pct(sum.lastWeek))}
          {row("基準に当たった日報", `${sum.thisWeek.alertReports}件`, `${sum.lastWeek.alertReports}件`)}
          {row("負荷の平均", sum.thisWeek.avgLoad ?? "-", sum.lastWeek.avgLoad ?? "-")}
        </tbody>
      </table>
      <p className="text-[10px] text-slate-400 mt-2">基準：{criteriaTexts(settings.criteria).map((t) => t.text).join("／") || "なし"}</p>
      <p className="text-[10px] text-slate-400 mt-1">{DISCLAIMER_MAIN}</p>
    </div>
  );
}

function PlayerManagement({ orgId, masterProtocols, coachPlayers, setCoachPlayers, slots, setSlots, phaseMenus }) {
  const [selectedId, setSelectedId] = useState(null);
  const [focus, setFocus] = useState(null); // 「まだ返事していない日報」から開いた日報
  const detailRef = React.useRef(null);
  // v15.40：一覧は「怪我人」と「怪我をしていない人（復帰者を含む）」の2つ（作者の指示 2026-12-05）
  //   怪我人＝プロトコルを進めている選手（復帰の記録も、復帰者リストへの移動もまだ）
  const [listViewState, setListView] = useState(null); // null（自動） | 'injured' | 'healthy'
  const [error, setError] = useState(null);
  const conditionSettings = useConditionSettings();

  const isYouth = useIsYouth();
  const injuredPlayers = coachPlayers.filter((p) => isInjured(p));
  const healthyPlayers = coachPlayers.filter((p) => !isInjured(p));
  // 怪我人がいない組織（コンディション管理だけのチーム）では、最初から「怪我をしていない人」を開く
  const listView = listViewState || (injuredPlayers.length === 0 && healthyPlayers.length > 0 ? "healthy" : "injured");
  // 育成チーム：怪我の有無に関係なく、全員を1つの一覧に（v54）
  const visiblePlayers = isYouth ? coachPlayers : listView === "injured" ? injuredPlayers : healthyPlayers;
  const today = todayStr();
  const healthyInfo = (p) => {
    const status = conditionStatusOf(p, conditionSettings.monitoringDays);
    const alerts = activeAlertsOf(p, p.alerts, conditionSettings.criteria, today);
    const reported = reportedToday(p);
    return { status, alerts, reported };
  };
  const [healthyFilter, setHealthyFilter] = useState("all"); // all | returned | noReport | alert

  useEffect(() => {
    if ((!selectedId || !visiblePlayers.some((p) => p.id === selectedId)) && visiblePlayers.length > 0) {
      setSelectedId(visiblePlayers[0].id);
    }
  }, [visiblePlayers, selectedId]);

  // v15.37：名前で探す・並び替える（並び順はこの端末に覚えておく）
  const [query, setQuery] = useState("");
  const [sortKey, setSortKeyState] = useState(() => readDraft("resprint.playerSort") || "phase");
  const setSortKey = (k) => {
    setSortKeyState(k);
    writeDraft("resprint.playerSort", k);
  };
  const q = query.trim().toLowerCase();
  const healthyFilters = {
    all: () => true,
    returned: (p) => Boolean(returnedAtOf(p)),
    noReport: (p) => !reportedToday(p),
    alert: (p) => healthyInfo(p).alerts.length > 0,
  };
  const filteredPlayers = visiblePlayers
    .filter((p) => !q || (p.name || "").toLowerCase().includes(q))
    .filter((p) => listView !== "healthy" || (healthyFilters[healthyFilter] || healthyFilters.all)(p));
  const byName = (a, b) => (a.name || "").localeCompare(b.name || "", "ja");
  const sortedPlayers =
    listView === "healthy"
      ? [...filteredPlayers].sort((a, b) => healthyRank(healthyInfo(a)) - healthyRank(healthyInfo(b)) || byName(a, b))
      : sortPlayersBy(filteredPlayers, sortKey);
  const selectedPlayer = coachPlayers.find((p) => p.id === selectedId) || null;
  const protocolOf = (p) => masterProtocols.find((mp) => mp.id === p.protocolId);

  const toggleChecklist = async (playerId, idx) => {
    const player = coachPlayers.find((p) => p.id === playerId);
    if (!player) return;
    const nextChecklist = [...player.checklist];
    nextChecklist[idx] = !nextChecklist[idx];
    setCoachPlayers((prev) =>
      prev.map((p) => (p.id === playerId ? { ...p, checklist: nextChecklist } : p))
    );
    try {
      await sbUpdate("players", playerId, { checklist: nextChecklist });
    } catch (err) {
      setError(errText(err));
    }
  };

  // 自動では進めない。人が確認したときだけ呼ばれ、確認者と日時を残す。
  // PHASEを進める／復帰を記録するのは選手本人だけにした（指導者側からは行わない）。
  // スタッフはGATE項目のチェックと観察の記録を担当する。

  // 選手が暗証番号を忘れたとき：指導者が新しい4桁を決めて、本人に伝える
  const resetPin = async (target) => {
    const next = await askText(`${target.name} の暗証番号を再設定`, {
      body: "新しい暗証番号（数字4桁）を決めて、本人に伝えてください。",
      placeholder: "数字4桁",
      inputMode: "numeric",
      maxLength: 4,
      okLabel: "再設定する",
    });
    if (next === null) return;
    if (!/^\d{4}$/.test(next.trim())) {
      setError("暗証番号は数字4桁で入力してください。");
      return;
    }
    try {
      await sbUpdate("players", target.id, { pin: next.trim() });
      setError(null);
      showMessage("暗証番号を再設定しました", { body: `${target.name} に新しい暗証番号を伝えてください。` });
    } catch (err) {
      setError(errText(err));
    }
  };

  const deletePlayer = async (playerId, playerName) => {
    const confirmed = await askConfirm(`「${playerName}」のデータを削除しますか？`, {
      body: "日報・チャットなどの記録もすべて消えます。この操作は取り消せません。",
      okLabel: "削除する",
      danger: true,
    });
    if (!confirmed) return;
    try {
      await sbDelete("players", playerId);
      setCoachPlayers((prev) => prev.filter((p) => p.id !== playerId));
      if (selectedId === playerId) setSelectedId(null);
    } catch (err) {
      setError(errText(err));
    }
  };

  const sendCoachMessage = async (playerId, content, staffRole, extra = {}) => {
    const [inserted] = await sbInsert("messages", {
      player_id: playerId,
      sender: "staff",
      staff_role: staffRole,
      content,
      pain_type: extra.painType || null,
      video_url: extra.videoUrl || null,
      timestamp_note: extra.timestampNote || null,
    });
    // 要件⑤：誰かが返信したら自動で「〇〇（役職）が対応中」を全スタッフに共有する
    await sbUpdate("players", playerId, { support_status: "in_progress", support_assignee_role: staffRole });
    setCoachPlayers((prev) =>
      prev.map((p) =>
        p.id === playerId
          ? {
              ...p,
              messages: [...p.messages, normalizeMessage(inserted)],
              supportStatus: "in_progress",
              supportAssigneeRole: staffRole,
            }
          : p
      )
    );
  };

  const resolveChatStatus = async (playerId) => {
    await sbUpdate("players", playerId, { support_status: "resolved", support_assignee_role: null });
    setCoachPlayers((prev) =>
      prev.map((p) => (p.id === playerId ? { ...p, supportStatus: "resolved", supportAssigneeRole: null } : p))
    );
  };

  const closeConsultation = async (playerId, requestId) => {
    await sbUpdate("consultation_requests", requestId, { status: "closed" });
    setCoachPlayers((prev) =>
      prev.map((p) =>
        p.id === playerId
          ? { ...p, consultations: (p.consultations || []).map((c) => (c.id === requestId ? { ...c, status: "closed" } : c)) }
          : p
      )
    );
  };

  // 最後の PHASE まで来た選手を、指導者が選んで復帰者リストへ移す（戻すこともできる）
  const moveToReturned = async (target) => {
    const ok = await askConfirm(`${target.name} を「怪我をしていない人」へ移しますか？`, { okLabel: "移す" });
    if (!ok) return;
    const now = new Date().toISOString();
    try {
      await sbUpdate("players", target.id, { moved_to_returned_at: now });
      setCoachPlayers((prev) => prev.map((p) => (p.id === target.id ? { ...p, movedToReturnedAt: now } : p)));
      setListView("graduated");
      setError(null);
    } catch (err) {
      setError(errText(err));
    }
  };

  const moveBackToActive = async (target) => {
    const ok = await askConfirm(`${target.name} を怪我人に戻しますか？`, { okLabel: "戻す" });
    if (!ok) return;
    try {
      await sbUpdate("players", target.id, { moved_to_returned_at: null });
      setCoachPlayers((prev) => prev.map((p) => (p.id === target.id ? { ...p, movedToReturnedAt: null } : p)));
      setListView("active");
      setError(null);
    } catch (err) {
      setError(errText(err));
    }
  };

  const resolveSos = async (playerId) => {
    await sbUpdate("players", playerId, { sos: false });
    setCoachPlayers((prev) => prev.map((p) => (p.id === playerId ? { ...p, sos: false } : p)));
  };

  const saveImagingFindings = async (playerId, text) => {
    await sbUpdate("players", playerId, { imaging_findings: text });
    setCoachPlayers((prev) => prev.map((p) => (p.id === playerId ? { ...p, imagingFindings: text } : p)));
  };

  // 判定はしない。観察した事実だけを記録する。
  const assessReport = async (playerId, reportId, compensation, severeSymptom, observerName) => {
    await sbUpdate("reports", reportId, {
      compensation,
      severe_symptom: severeSymptom,
      observed_by: observerName || null,
    });
    setCoachPlayers((prev) =>
      prev.map((p) =>
        p.id === playerId
          ? {
              ...p,
              reports: p.reports.map((r) =>
                r.id === reportId
                  ? { ...r, compensation, severeSymptom, observedBy: observerName || null }
                  : r
              ),
            }
          : p
      )
    );
  };

  const saveZoomUrl = async (slotId, url) => {
    await sbUpdate("slots", slotId, { zoom_url: url.trim() || null });
    setSlots((prev) => prev.map((s) => (s.id === slotId ? { ...s, zoomUrl: url.trim() || null } : s)));
  };

  // 指導者が面談を追加する（受傷・再受傷から2週間の面談は1回。ほかは必要なときに指導者が足す）
  //   公開中の空き枠と同じ日時ならその枠を使い、なければその日時の枠を作って予約する
  const addMeeting = async (player, datetime) => {
    const existing = slots.find((s) => s.datetime === datetime);
    if (existing?.bookedBy) throw new Error(existing.bookedBy === player.id ? "この日時の面談はもう入っています" : "この日時には別の選手の面談が入っています");
    let autoUrl = null;
    if (!existing?.zoomUrl) {
      try {
        autoUrl = (await fetchMeetingUrl(orgId)) || null;
      } catch {
        autoUrl = null;
      }
    }
    let slot;
    if (existing) {
      await sbUpdate("slots", existing.id, autoUrl ? { booked_by: player.id, zoom_url: autoUrl } : { booked_by: player.id });
      slot = { ...existing, bookedBy: player.id, zoomUrl: existing.zoomUrl || autoUrl };
      setSlots((prev) => prev.map((s) => (s.id === existing.id ? slot : s)));
    } else {
      const [row] = await sbInsert("slots", {
        org_id: orgId,
        datetime,
        booked_by: player.id,
        matched_roles: [],
        zoom_url: autoUrl,
      });
      slot = normalizeSlot(row);
      setSlots((prev) => [...prev, slot].sort((a, b) => a.datetime.localeCompare(b.datetime)));
    }
    await sbUpdate("players", player.id, { booked_slot_id: slot.id });
    setCoachPlayers((prev) => prev.map((p) => (p.id === player.id ? { ...p, bookedSlotId: slot.id } : p)));
    try {
      await sendCoachMessage(player.id, `【面談の追加】${datetime} に面談を入れました。`, "coach");
    } catch {
      // チャットに残せなくても、面談そのものは入っている
    }
  };

  const addTreatments = async (playerId, types, note, treatedDate) => {
    const payload = types.map((type) => ({
      player_id: playerId,
      org_id: orgId,
      type,
      note: note || null,
      treated_date: treatedDate || null,
    }));
    const inserted = await sbInsert("treatments", payload);
    setCoachPlayers((prev) =>
      prev.map((p) =>
        p.id === playerId
          ? { ...p, treatments: [...p.treatments, ...inserted.map(normalizeTreatment)] }
          : p
      )
    );
  };

  const deleteTreatment = async (playerId, treatmentId) => {
    await sbDelete("treatments", treatmentId);
    setCoachPlayers((prev) =>
      prev.map((p) =>
        p.id === playerId ? { ...p, treatments: p.treatments.filter((t) => t.id !== treatmentId) } : p
      )
    );
  };

  const openUnreplied = (playerId, reportId) => {
    setListView("injured");
    setSelectedId(playerId);
    setFocus({ playerId, reportId, at: Date.now() });
  };

  return (
    <div className="space-y-4 print:block">
    <TodayMeetings
      slots={slots}
      players={coachPlayers}
      onOpen={(playerId) => {
        const target = coachPlayers.find((x) => x.id === playerId);
        setListView(target && !isInjured(target) ? "healthy" : "injured");
        setSelectedId(playerId);
        setFocus(null);
        if (window.matchMedia("(max-width: 1023px)").matches) {
          setTimeout(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
        }
      }}
    />
    <UnrepliedReports players={coachPlayers} onOpen={openUnreplied} />
    <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] 2xl:grid-cols-[400px_1fr] gap-6 print:block">
      {isYouth ? (
        <YouthTeamList
          players={coachPlayers}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectedId(id);
            setFocus(null);
            if (window.matchMedia("(max-width: 1023px)").matches) {
              setTimeout(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
            }
          }}
        />
      ) : (
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden h-fit print:hidden">
        <div className="flex border-b border-slate-200">
          <button
            onClick={() => setListView("injured")}
            className={`flex-1 text-xs font-bold py-2.5 ${
              listView === "injured" ? "text-blue-700 border-b-2 border-blue-600" : "text-slate-400"
            }`}
            data-testid="list-injured"
          >
            怪我人 ({injuredPlayers.length})
          </button>
          <button
            onClick={() => setListView("healthy")}
            className={`flex-1 text-xs font-bold py-2.5 ${
              listView === "healthy" ? "text-blue-700 border-b-2 border-blue-600" : "text-slate-400"
            }`}
            data-testid="list-healthy"
          >
            怪我をしていない人 ({healthyPlayers.length})
          </button>
        </div>
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
          <p className="text-sm font-bold text-slate-700">
            {listView === "injured" ? "怪我人" : "復帰者を含む"} {visiblePlayers.length}名
            {visiblePlayers.length > 0 && (
              <span className="font-normal text-slate-500 ml-2">
                今日の日報 {visiblePlayers.filter((p) => reportedToday(p)).length}/{visiblePlayers.length}
              </span>
            )}
          </p>
        </div>
        {listView === "healthy" && visiblePlayers.length > 0 && (
          <div className="px-4 py-2 border-b border-slate-200 flex flex-wrap gap-1.5" data-testid="healthy-filters">
            {[
              ["all", "すべて"],
              ["returned", "復帰者だけ"],
              ["noReport", "未入力だけ"],
              ["alert", "基準該当だけ"],
            ].map(([k, label]) => (
              <button
                key={k}
                onClick={() => setHealthyFilter(k)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold border ${
                  healthyFilter === k ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 text-slate-500"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {visiblePlayers.length > 0 && (
          <div className="px-4 py-2 border-b border-slate-200 flex gap-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="名前で探す"
              aria-label="名前で探す"
              className="flex-1 min-w-0 border border-slate-300 rounded-lg px-3 py-1.5 text-sm"
            />
            {listView === "injured" && <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value)}
              aria-label="並び順"
              className="shrink-0 border border-slate-300 rounded-lg px-2 py-1.5 text-sm bg-white"
            >
              {PLAYER_SORTS.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>}
          </div>
        )}
        {q && sortedPlayers.length === 0 && (
          <p className="px-4 py-3 text-sm text-slate-400">「{query.trim()}」に当てはまる選手はいません。</p>
        )}
        {!q && listView === "healthy" && visiblePlayers.length > 0 && sortedPlayers.length === 0 && (
          <p className="px-4 py-3 text-sm text-slate-400">当てはまる選手はいません。</p>
        )}
        <ul className="divide-y divide-slate-100 max-h-[70vh] overflow-y-auto">
          {listView === "healthy" &&
            sortedPlayers.map((p) => (
              <li key={p.id}>
                <HealthyPlayerRow
                  player={p}
                  info={healthyInfo(p)}
                  selected={selectedId === p.id}
                  onSelect={() => {
                    setSelectedId(p.id);
                    setFocus(null);
                    if (window.matchMedia("(max-width: 1023px)").matches) {
                      setTimeout(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
                    }
                  }}
                />
              </li>
            ))}
          {listView === "injured" && sortedPlayers.map((p) => {
            const alert = isAlert(p);
            const r = latestReport(p);
            const unread = p.messages.filter((m) => m.sender === "player" && !m.isRead).length;
            const meetingLevel = meetingAlertLevel(p, slots);
            const isCompleted = Boolean(p.completedAt);
            const rowBg = alert
              ? "bg-red-50"
              : isCompleted
              ? "bg-green-50"
              : meetingLevel === "yellow"
              ? "bg-yellow-50"
              : selectedId === p.id
              ? "bg-blue-50"
              : "";
            const nameColor = alert ? "text-red-700" : isCompleted ? "text-green-700" : "text-slate-800";
            // 要件③：未対応のSOS・新着チャットを一目でわかるようにする
            const needsAttention = p.sos || (unread > 0 && p.supportStatus !== "in_progress" && p.supportStatus !== "resolved");
            return (
              <li key={p.id}>
                <button
                  onClick={() => {
                    setSelectedId(p.id);
                    setFocus(null);
                    // スマホ（1列表示）では、選んだ選手の詳細まで画面を送る
                    if (window.matchMedia("(max-width: 1023px)").matches) {
                      setTimeout(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
                    }
                  }}
                  className={`w-full text-left px-4 py-3 flex items-center justify-between hover:bg-slate-50 transition-colors ${rowBg}`}
                >
                  <div>
                    <p className={`text-sm font-semibold ${nameColor}`}>{p.name}</p>
                    <p className="text-xs text-slate-400">
                      {protocolOf(p)?.name ?? "未設定"} ・{" "}
                      <span className={`font-bold ${PHASE_TEXT_COLORS[p.currentPhase]}`}>
                        PHASE {p.currentPhase}/{phaseCountOf(protocolOf(p))}
                      </span>
                    </p>
                    {(classificationLabel(p) || jissLabel(p)) && (
                      <p className="text-[10px] text-blue-600 mt-0.5">{classificationLabel(p) || jissLabel(p)}</p>
                    )}
                    {p.supportStatus && p.supportStatus !== "unresolved" && (
                      <p
                        className={`text-[10px] font-bold mt-0.5 ${
                          p.supportStatus === "resolved" ? "text-green-600" : "text-blue-600"
                        }`}
                      >
                        {p.supportStatus === "resolved"
                          ? "解決済み"
                          : `対応中：${CHAT_STAFF_ROLE_LABELS[p.supportAssigneeRole] || "指導者"}`}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1 shrink-0 max-w-[55%]">
                    {needsAttention && (
                      <span className="bg-red-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
                        新着/未対応
                      </span>
                    )}
                    {pendingConsultations(p).length > 0 && (
                      <span className="bg-amber-500 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
                        面談希望
                      </span>
                    )}
                    {meetingLevel === "yellow" &&
                      (upcomingMeeting(p, slots) ? (
                        <span className="bg-blue-100 text-blue-700 text-[10px] font-bold px-2 py-0.5 rounded-full">
                          面談予定
                        </span>
                      ) : (
                        <span className="bg-yellow-400 text-yellow-900 text-[10px] font-bold px-2 py-0.5 rounded-full">
                          面談未実施
                        </span>
                      ))}
                    {unread > 0 && (
                      <span className="flex items-center gap-0.5 bg-blue-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">
                        <MessageCircle size={10} /> {unread}
                      </span>
                    )}
                    {!isCompleted && !reportedToday(p) && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border border-slate-300 text-slate-500">
                        日報なし
                      </span>
                    )}
                    {r &&
                      (painJumpOf(p, r) ? (
                        <PainJumpBadge jump={painJumpOf(p, r)} />
                      ) : (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                          痛み {r.vas}
                        </span>
                      ))}
                  </div>
                </button>
              </li>
            );
          })}
          {visiblePlayers.length === 0 && (
            <li className="px-4 py-6 text-sm text-slate-400 text-center">
              {listView === "injured" ? "怪我人はいません" : "選手が登録されていません"}
            </li>
          )}
        </ul>
        {listView === "healthy" ? (
          <BroadcastBox
            key={healthyFilter}
            players={healthyFilter === "noReport" ? sortedPlayers : healthyPlayers}
            setCoachPlayers={setCoachPlayers}
            includeReturned
            label={healthyFilter === "noReport" ? "未入力の人に連絡" : "全員に連絡"}
            preset={healthyFilter === "noReport" ? "今日のコンディションの記録をお願いします。" : ""}
          />
        ) : (
          <BroadcastBox players={visiblePlayers} setCoachPlayers={setCoachPlayers} />
        )}
        {listView === "healthy" && <TeamWeekSummaryCard players={healthyPlayers} />}
      </div>
      )}

      <div ref={detailRef} className="scroll-mt-20">
        {selectedPlayer && (
          <button
            onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
            className="lg:hidden mb-3 flex items-center gap-1 text-sm text-blue-600 py-2 print:hidden"
          >
            <ChevronUp size={16} /> 選手一覧に戻る
          </button>
        )}
        {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
        {!selectedPlayer && (
          <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-400 text-sm">
            リストから選手を選択してください
          </div>
        )}
        {selectedPlayer && (
          <PlayerDetailPanel
            orgId={orgId}
            player={selectedPlayer}
            protocol={protocolOf(selectedPlayer)}
            protocols={masterProtocols}
            allPlayers={coachPlayers}
            slots={slots}
            phaseMenus={phaseMenus}
            toggleChecklist={toggleChecklist}
            onDelete={() => deletePlayer(selectedPlayer.id, selectedPlayer.name)}
            onResetPin={() => resetPin(selectedPlayer)}
            onMoveToReturned={() => moveToReturned(selectedPlayer)}
            onMoveBackToActive={() => moveBackToActive(selectedPlayer)}
            onSendMessage={(content, role, extra) => sendCoachMessage(selectedPlayer.id, content, role, extra)}
            onSaveZoomUrl={saveZoomUrl}
            onAddMeeting={(datetime) => addMeeting(selectedPlayer, datetime)}
            onAddTreatments={(types, note, date) => addTreatments(selectedPlayer.id, types, note, date)}
            onDeleteTreatment={(id) => deleteTreatment(selectedPlayer.id, id)}
            onSaveImagingFindings={(text) => saveImagingFindings(selectedPlayer.id, text)}
            onAssessReport={(reportId, compensation, severeSymptom, observerName) =>
              assessReport(selectedPlayer.id, reportId, compensation, severeSymptom, observerName)
            }
            onResolveSos={() => resolveSos(selectedPlayer.id)}
            onCloseConsultation={(requestId) => closeConsultation(selectedPlayer.id, requestId)}
            onResolveChatStatus={() => resolveChatStatus(selectedPlayer.id)}
            setCoachPlayers={setCoachPlayers}
            focus={focus}
          />
        )}
      </div>
    </div>
    </div>
  );
}

// ---------- v15.40：毎日のコンディションの記録（グラフ・指導者の表示・怪我の登録） ----------
// グラフの目盛り。最大値が収まるように、きりのよい幅で 0 から並べる（steps を渡すとその中から選ぶ）
function axisTicks(maxValue, steps) {
  const m = Math.max(1, maxValue);
  const pow = 10 ** Math.floor(Math.log10(m));
  const candidates = steps || [0.1, 0.2, 0.5, 1, 2, 5].map((k) => k * pow).filter((x) => x >= 1);
  const step = candidates.find((x) => m / x <= 4) || candidates[candidates.length - 1];
  return Array.from({ length: Math.ceil(m / step) + 1 }, (_, i) => i * step);
}

// 直近の日ごとの棒グラフ（1日1本。その日の最後の記録を使う）。数字を並べるだけで、良い・悪いは書かない
// v15.63：左に目盛り、棒の上にその日の値、下に1日おきの日付を出す。右上はいちばん新しい記録の日付と値
function DailyBars({ reports, valueOf, max, tickSteps, label, unit = "", color = "#1d4a8a", days = 14, testId }) {
  const byDate = new Map();
  for (const r of reports || []) if (r.date) byDate.set(r.date, r);
  const list = [];
  const end = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(d.getDate() - i);
    const key = localDateStr(d);
    const r = byDate.get(key);
    const v = r ? valueOf(r) : null;
    list.push({ key, v: v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v) });
  }
  const vals = list.filter((x) => x.v !== null);
  if (!vals.length) return null;
  const ticks = axisTicks(Math.max(max || 0, ...vals.map((x) => x.v)), tickSteps);
  const top = ticks[ticks.length - 1];
  const w = 340;
  const left = 32;
  const right = 6;
  const head = 14;
  const plotH = 96;
  const base = head + plotH;
  const bw = (w - left - right) / days;
  const toY = (v) => base - (v / top) * plotH;
  const latest = vals[vals.length - 1];
  return (
    <div data-testid={testId}>
      <p className="text-xs text-slate-500 flex justify-between gap-2">
        <span>{label}</span>
        <span className="shrink-0">
          {shortDateJa(latest.key)}{" "}
          <span className="font-bold text-slate-700">
            {latest.v}
            {unit}
          </span>
        </span>
      </p>
      <svg viewBox={`0 0 ${w} ${base + 18}`} className="w-full max-w-xl mt-1" role="img" aria-label={label}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={left} y1={toY(v)} x2={w} y2={toY(v)} stroke={v === 0 ? "#cbd5e1" : "#dcdcd9"} strokeWidth="1" />
            <text data-tick x={left - 5} y={toY(v) + 3.5} fontSize="11" textAnchor="end" fill="#62625e">
              {v}
            </text>
          </g>
        ))}
        {list.map((x, i) => {
          const cx = left + i * bw + bw / 2;
          return (
            <g key={x.key}>
              {x.v !== null && (
                <>
                  <rect x={cx - bw / 2 + 3} y={Math.min(toY(x.v), base - 1)} width={bw - 6} height={Math.max(1, base - toY(x.v))} rx="2" fill={color} />
                  <text
                    data-value
                    x={cx}
                    y={toY(x.v) - 3}
                    fontSize={String(x.v).length > 3 ? 9 : 11}
                    fontWeight="bold"
                    textAnchor="middle"
                    fill="#334155"
                    stroke="#fff"
                    strokeWidth="2.5"
                    style={{ paintOrder: "stroke" }}
                  >
                    {x.v}
                  </text>
                </>
              )}
              {(days - 1 - i) % 2 === 0 && (
                <text data-date x={cx} y={base + 13} fontSize="11" textAnchor="middle" fill="#62625e">
                  {shortDateJa(x.key)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// 直近14日の体調（良い・悪い）を1日1つの丸で並べる
function ConditionDots({ reports, days = 14 }) {
  const byDate = new Map();
  for (const r of reports || []) if (r.date && r.condition) byDate.set(r.date, r.condition);
  const list = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = localDateStr(d);
    list.push({ key, c: byDate.get(key) || null });
  }
  const bad = list.filter((x) => x.c === "bad").length;
  return (
    <div data-testid="chart-condition">
      <p className="text-xs text-slate-500 flex justify-between">
        <span>体調</span>
        <span className="text-slate-600">
          悪い <span className="font-bold text-slate-700">{bad}</span> 日／{days}日
        </span>
      </p>
      <div className="mt-1.5 flex max-w-xl">
        {list.map((x, i) => (
          <span key={x.key} title={x.key} className="flex-1 min-w-0 flex flex-col items-center gap-1">
            <span className={`w-4 h-4 rounded-full ${x.c === "good" ? "bg-green-500" : x.c === "bad" ? "bg-amber-500" : "bg-slate-200"}`} />
            <span className="h-3 text-[11px] leading-3 text-slate-500 whitespace-nowrap">{(days - 1 - i) % 2 === 0 ? shortDateJa(x.key) : ""}</span>
          </span>
        ))}
      </div>
      <p className="mt-1 text-[10px] text-slate-400 flex gap-3">
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-green-500" />良い</span>
        <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-500" />悪い</span>
      </p>
    </div>
  );
}

// 練習の負荷の合計（直近7日）と、その前の3週間の1週間あたりの平均。数字を並べるだけ
function loadWeeks(reports, now = new Date()) {
  const dayKey = (off) => {
    const d = new Date(now);
    d.setDate(d.getDate() - off);
    return localDateStr(d);
  };
  const sumRange = (from, to) =>
    (reports || []).reduce((s, r) => {
      const l = sessionLoadOf(r);
      return r.date && r.date >= from && r.date <= to && l !== null ? s + l : s;
    }, 0);
  const recent = sumRange(dayKey(6), dayKey(0));
  const before = sumRange(dayKey(27), dayKey(7));
  return { recent, beforeAvg: Math.round(before / 3) };
}

const TREND_CHIPS = [
  { key: "sleep", label: "睡眠" },
  { key: "load", label: "負荷" },
  { key: "practice", label: "練習時間" },
  { key: "pain", label: "痛み" },
  { key: "condition", label: "体調" },
];

function ConditionTrends({ reports }) {
  const has = (k) => (reports || []).some((r) => r[k] !== null && r[k] !== undefined);
  const anyLoad = (reports || []).some((r) => sessionLoadOf(r) !== null);
  const avail = {
    sleep: has("sleepHours"),
    load: anyLoad,
    practice: has("practiceMinutes"),
    pain: (reports || []).length > 0,
    condition: has("condition"),
  };
  const [shown, setShown] = useState({ sleep: true, load: true, condition: true });
  if (!avail.sleep && !avail.load && !avail.condition) return null;
  const on = (k) => avail[k] && shown[k];
  const lw = anyLoad ? loadWeeks(reports) : null;
  return (
    <div className="space-y-3" data-testid="condition-trends">
      <div className="flex flex-wrap gap-1.5">
        {TREND_CHIPS.filter((c) => avail[c.key]).map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setShown((prev) => ({ ...prev, [c.key]: !prev[c.key] }))}
            aria-pressed={!!shown[c.key]}
            className={`px-3 py-1.5 rounded-full text-xs font-bold border ${
              shown[c.key] ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 text-slate-500"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      {on("condition") && <ConditionDots reports={reports} />}
      {on("sleep") && <DailyBars reports={reports} valueOf={(r) => r.sleepHours} max={10} label="睡眠時間" unit="時間" color="#1d4a8a" testId="chart-sleep" />}
      {on("load") && (
        <div>
          <DailyBars reports={reports} valueOf={(r) => sessionLoadOf(r)} label="練習の負荷（きつさ×練習時間）" color="#1d4a8a" testId="chart-load" />
          <p className="text-[11px] text-slate-500 mt-1" data-testid="load-weeks">
            直近7日の合計 <span className="font-bold text-slate-700">{lw.recent}</span>
            ・その前の3週間の週平均 <span className="font-bold text-slate-700">{lw.beforeAvg}</span>
          </p>
        </div>
      )}
      {on("practice") && <DailyBars reports={reports} valueOf={(r) => r.practiceMinutes} label="練習時間" unit="分" tickSteps={[15, 30, 60, 120]} color="#1d4a8a" testId="chart-practice" />}
      {on("pain") && <DailyBars reports={reports} valueOf={(r) => r.vas} max={10} label="痛み" color="#c62f2f" testId="chart-pain" />}
    </div>
  );
}

// 指導者：最新の毎日の記録（体調・睡眠・練習・痛みの部位・スタンプ）と、当てはまった基準
function ConditionLatestCard({ player, setCoachPlayers, protocol, orgId }) {
  const settings = useConditionSettings();
  const r = latestReport(player);
  const alerts = activeAlertsOf(player, player.alerts, settings.criteria, todayStr());
  const [proxyOpen, setProxyOpen] = useState(false);
  const status = conditionStatusOf(player, settings.monitoringDays);
  const tiles = [];
  if (r) {
    if (r.condition) tiles.push(["体調", r.condition === "good" ? "良い" : "悪い"]);
    if (r.sleepHours !== null && r.sleepHours !== undefined) tiles.push(["睡眠時間", `${r.sleepHours}時間`]);
    if (r.practiceMinutes !== null && r.practiceMinutes !== undefined) tiles.push(["練習時間", r.practiceMinutes === 0 ? "休み" : `${r.practiceMinutes}分`]);
    if (r.sessionRpe !== null && r.sessionRpe !== undefined) tiles.push(["きつさ", r.sessionRpe]);
    if (sessionLoadOf(r) !== null) tiles.push(["負荷", sessionLoadOf(r)]);
    if (r.stamp) tiles.push(["スタンプ", stampLabel(r.stamp)]);
  }
  const sites = Object.entries(r?.painSites || {});
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3" data-testid="condition-latest">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-slate-700 flex items-center gap-1.5">
          <HeartPulse size={16} className="text-blue-600" /> 毎日のコンディション
        </h4>
        {status.kind === "monitoring" && (
          <span className="bg-amber-100 text-amber-800 text-[11px] font-bold px-2 py-0.5 rounded-full">復帰後{status.days}日（見守り中）</span>
        )}
      </div>
      {r && (
        <p className="text-[11px] text-slate-400">
          {r.date}
          {r.enteredBy === "staff" ? `・${CHAT_STAFF_ROLE_LABELS[r.enteredByRole] || "指導者"}が代わりに入力` : ""}
        </p>
      )}
      {alerts.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3" data-testid="condition-alerts">
          <p className="text-xs font-bold text-red-700 mb-1">該当する基準</p>
          <div className="flex flex-wrap gap-1">
            {alerts.map((a) => (
              <span key={a.rule} className="bg-red-600 text-white text-[11px] font-bold px-2 py-0.5 rounded-full">
                {a.fact}
              </span>
            ))}
          </div>
          <p className="text-[10px] text-red-700/80 mt-2">{DISCLAIMER_MAIN}</p>
        </div>
      )}
      {tiles.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {tiles.map(([k, v]) => (
            <div key={k} className="bg-slate-50 rounded-lg p-2 text-center">
              <p className="text-[10px] text-slate-400">{k}</p>
              <p className="text-sm font-bold text-slate-700">{v}</p>
            </div>
          ))}
        </div>
      )}
      {sites.length > 0 && (
        <p className="text-xs text-slate-600" data-testid="pain-sites">
          痛みの部位：{sites.map(([site, n]) => `${siteLabel(site)} ${n}`).join("・")}
        </p>
      )}
      <ConditionTrends reports={player.reports} />
      {proxyOpen ? (
        <DailyRecordForm
          orgId={orgId}
          player={player}
          protocol={protocol}
          mode="staff"
          onSaved={(rep) =>
            setCoachPlayers((prev) => prev.map((p) => (p.id === player.id ? { ...p, reports: [...p.reports, rep] } : p)))
          }
        />
      ) : (
        <button
          onClick={() => setProxyOpen(true)}
          className="w-full py-2.5 rounded-lg border border-slate-200 text-sm text-blue-600 font-bold hover:bg-slate-50"
          data-testid="proxy-open"
        >
          代わりに記録する
        </button>
      )}
    </div>
  );
}

// 指導者：怪我を登録する（怪我人ではない選手だけ）。登録するとプロトコルの PHASE 1 から始まる
function InjuryStartCard({ player, protocols, setCoachPlayers }) {
  const isYouth = useIsYouth();
  // 育成チーム：主治医の診断と運動療法の許可を確かめてから登録する（9月の指示書の開始条件。v54）
  const [doctorOk, setDoctorOk] = useState(false);
  const [exerciseOk, setExerciseOk] = useState(false);
  const [open, setOpen] = useState(false);
  const [protocolId, setProtocolId] = useState("");
  const [injuryDate, setInjuryDate] = useState(todayStr());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const list = (protocols || []).filter((p) => p && p.id);
  const submit = async () => {
    setError(null);
    if (!protocolId) {
      setError("プロトコルを選んでください");
      return;
    }
    if (isYouth && !(doctorOk && exerciseOk)) {
      setError("主治医の診断と、運動療法の許可を確かめてから登録してください");
      return;
    }
    const name = list.find((p) => p.id === protocolId)?.name || "";
    const ok = await askConfirm(`${player.name} を怪我人として登録しますか？`, {
      body: `${name}・受傷日 ${injuryDate}。PHASE 1 から始まります。`,
      okLabel: "登録する",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await sbRpc("injury_start", { p_player_id: player.id, p_protocol_id: protocolId, p_injury_date: injuryDate });
      const rows = await sbSelect(
        "players",
        `?id=eq.${encodeURIComponent(player.id)}&select=${PLAYER_FIELDS}${PLAYER_EMBED_ORDER}`
      );
      if (rows[0]) {
        setCoachPlayers((prev) => prev.map((p) => (p.id === player.id ? { ...normalizePlayer(rows[0]), alerts: p.alerts } : p)));
      }
      setOpen(false);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5" data-testid="injury-start">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between text-sm font-bold text-slate-700">
        <span className="flex items-center gap-1.5">
          <Plus size={16} className="text-blue-600" /> {isYouth ? "怪我として登録する" : "怪我を登録する"}
        </span>
        {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      {open && (
        <div className="mt-3 space-y-2">
          <select
            value={protocolId}
            onChange={(e) => setProtocolId(e.target.value)}
            aria-label="プロトコル"
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
          >
            <option value="">プロトコルを選ぶ</option>
            {list.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <label className="block text-xs text-slate-500">
            受傷日
            <input
              type="date"
              value={injuryDate}
              max={todayStr()}
              onChange={(e) => setInjuryDate(e.target.value)}
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
            />
          </label>
          {isYouth && (
            <div className="space-y-1.5" data-testid="injury-doctor-checks">
              <label className="flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={doctorOk} onChange={(e) => setDoctorOk(e.target.checked)} className="mt-0.5 w-5 h-5" />
                主治医の診断を受けている
              </label>
              <label className="flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={exerciseOk} onChange={(e) => setExerciseOk(e.target.checked)} className="mt-0.5 w-5 h-5" />
                主治医から運動療法の許可が出ている
              </label>
            </div>
          )}
          {error && <p className="text-xs text-red-500">{error}</p>}
          <button
            onClick={submit}
            disabled={busy || (isYouth && !(doctorOk && exerciseOk))}
            className="w-full py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:bg-slate-300"
          >
            {busy ? "登録中..." : "登録する"}
          </button>
        </div>
      )}
    </div>
  );
}

const DETAIL_TABS = [
  { key: "report", label: "日報" },
  { key: "gate", label: "GATE" },
  { key: "menu", label: "補助トレ" },
  { key: "record", label: "記録" },
  { key: "chat", label: "チャット" },
];

function PlayerDetailPanel({
  orgId,
  player,
  protocol,
  allPlayers,
  slots,
  phaseMenus,
  toggleChecklist,
  onDelete,
  onSendMessage,
  onSaveZoomUrl,
  onAddMeeting,
  onAddTreatments,
  onDeleteTreatment,
  onSaveImagingFindings,
  onAssessReport,
  onResolveSos,
  onResolveChatStatus,
  onCloseConsultation,
  onResetPin,
  onMoveToReturned,
  onMoveBackToActive,
  setCoachPlayers,
  focus = null,
  protocols = [],
}) {
  const report = latestReport(player);
  const hasProtocol = !!(player.protocolId && protocol);
  const injuredNow = isInjured(player);
  const isYouth = useIsYouth();
  const detailTabs = isYouth
    ? [
        { key: "note", label: "練習ノート" },
        { key: "family", label: "保護者" },
        ...DETAIL_TABS.filter((t) => t.key !== "report" && (hasProtocol || (t.key !== "gate" && t.key !== "menu"))),
      ]
    : DETAIL_TABS.filter((t) => hasProtocol || (t.key !== "gate" && t.key !== "menu"));
  const firstTab = isYouth ? "note" : "report";
  const focusReportId = focus && focus.playerId === player.id ? focus.reportId : null;
  const phaseInfo = protocol?.phases[player.currentPhase - 1];

  // 要件⑤：同一組織内の実データ（injury_date・completed_at）から直接JavaScriptで算出。
  // モックではなく、指導者が読み込んでいる実際の選手一覧が計算元になる。
  const avg = protocol ? computeAvgRecoveryFromPlayers(allPlayers, player, protocol) : null;

  // 詳細の中のタブ。選手を切り替えたら「日報」に戻す
  const [dtab, setDtab] = useState(firstTab);
  useEffect(() => setDtab(firstTab), [player.id, firstTab]);
  useEffect(() => {
    if (focus) setDtab(firstTab);
  }, [focus]);
  const unreadChat = player.messages.filter((m) => m.sender === "player" && !m.isRead).length;

  // チャットのタブを開いたときに、選手からのメッセージを既読にする
  useEffect(() => {
    if (dtab !== "chat" || unreadChat === 0) return;
    const markRead = async () => {
      try {
        await sb(
          `messages?player_id=eq.${encodeURIComponent(player.id)}&sender=eq.player&is_read=eq.false`,
          { method: "PATCH", body: JSON.stringify({ is_read: true }), prefer: "return=minimal" }
        );
        setCoachPlayers((prev) =>
          prev.map((p) =>
            p.id === player.id
              ? { ...p, messages: p.messages.map((m) => (m.sender === "player" ? { ...m, isRead: true } : m)) }
              : p
          )
        );
      } catch {
        // 既読反映の失敗は致命的ではないため無視
      }
    };
    markRead();
  }, [player.id, dtab, unreadChat]);

  useEffect(() => {
    const interval = setInterval(async () => {
      try {
        const rows = await sbSelect(
          "messages",
          `?player_id=eq.${encodeURIComponent(player.id)}&order=created_at.asc`
        );
        const normalized = rows.map(normalizeMessage);
        setCoachPlayers((prev) =>
          prev.map((p) => (p.id === player.id ? { ...p, messages: normalized } : p))
        );
      } catch {
        // ポーリング失敗は無視
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [player.id, setCoachPlayers]);

  const myMeetings = slots
    .filter((s) => s.bookedBy === player.id)
    .slice()
    .sort((a, b) => a.datetime.localeCompare(b.datetime));

  return (
    <>
      <div className="space-y-5 print:hidden">
        <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-bold text-lg text-slate-800">{player.name}</h3>
            {hasProtocol ? (
            <p className="text-sm text-slate-400">
              {protocol?.name ?? "未設定"} ・ 現在{" "}
              <span className={`font-bold ${PHASE_TEXT_COLORS[player.currentPhase]}`}>
                PHASE {player.currentPhase}/{phaseCountOf(protocol)}
              </span>
              ：{phaseInfo?.title}
            </p>
            ) : (
              <p className="text-sm text-slate-400">怪我なし</p>
            )}
            {player.injuryDate && (
              <p className="text-xs text-slate-400 mt-1">
                受傷日：{player.injuryDate}（受傷から{daysSince(player.injuryDate)}日経過）
                {player.reinjuryDate && (
                  <span className="text-amber-600">
                    {" "}・ 再受傷日：{player.reinjuryDate}（{daysSince(player.reinjuryDate)}日経過）
                  </span>
                )}
                {avg && (
                  <span className="text-blue-500"> ・ 同じ受傷{avg.sampleSize}人の平均復帰日数：{avg.avgDays}日</span>
                )}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {player.completedAt ? (
              <span className="bg-green-100 text-green-700 text-xs font-bold px-3 py-1.5 rounded-full">
                完全復帰
              </span>
            ) : (
              isAlert(player) && (
                <span className="flex items-center gap-2 bg-red-100 text-red-700 text-xs font-bold px-3 py-1.5 rounded-full">
                  要確認（SOS）
                  {player.sos && (
                    <button
                      onClick={onResolveSos}
                      className="underline hover:no-underline text-red-800"
                      title="SOSを対応済みにする"
                    >
                      対応済みにする
                    </button>
                  )}
                </span>
              )
            )}
            <button
              onClick={() => window.print()}
              className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 border border-blue-200 hover:border-blue-300 rounded-full px-3 py-2"
              title="レポートを印刷 / PDF出力"
            >
              <Printer size={14} /> レポート出力
            </button>
            {injuredNow && protocol && player.currentPhase >= phaseCountOf(protocol) && (
              <button
                onClick={onMoveToReturned}
                className="flex items-center gap-1 text-xs text-green-700 border border-green-300 hover:border-green-400 rounded-full px-3 py-2"
              >
                <Trophy size={14} /> 怪我をしていない人へ移す
              </button>
            )}
            {player.movedToReturnedAt && !player.completedAt && (
              <button
                onClick={onMoveBackToActive}
                className="flex items-center gap-1 text-xs text-slate-600 border border-slate-200 rounded-full px-3 py-2"
              >
                <Undo2 size={14} /> 怪我人に戻す
              </button>
            )}
            <button
              onClick={onResetPin}
              className="flex items-center gap-1 text-xs text-slate-600 border border-slate-200 rounded-full px-3 py-2"
            >
              <KeyRound size={14} /> 暗証番号を再設定
            </button>
            <button
              onClick={onDelete}
              className="flex items-center gap-1 text-xs text-slate-400 hover:text-red-500 border border-slate-200 hover:border-red-300 rounded-full px-3 py-2"
              title="選手をデータベースから完全に削除する"
            >
              <Trash2 size={14} /> 削除
            </button>
          </div>
        </div>

        {/* 詳細は5つに分けて表示する（1ページに並べると長く、チャットが一番下になってしまうため） */}
        <div className="flex gap-1 bg-slate-200 rounded-full p-1 sticky top-[60px] z-10 overflow-x-auto no-scrollbar">
          {detailTabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setDtab(t.key)}
              className={`flex-1 min-w-[56px] py-2 rounded-full text-sm font-bold whitespace-nowrap flex items-center justify-center gap-1 ${
                dtab === t.key ? "bg-white text-blue-700 shadow-sm" : "text-slate-500"
              }`}
            >
              {t.label}
              {t.key === "chat" && unreadChat > 0 && (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] leading-[18px] text-center">
                  {unreadChat > 9 ? "9+" : unreadChat}
                </span>
              )}
            </button>
          ))}
        </div>

        {dtab === "note" && isYouth && <YouthNotesPanel player={player} />}
        {dtab === "family" && isYouth && <YouthFamilyPanel orgId={orgId} player={player} setCoachPlayers={setCoachPlayers} />}
        {dtab === "report" && !isYouth && (
          <>
          {hasProtocol && <MeetingReminder player={player} slots={slots} viewer="staff" />}

          <ConsultationInbox player={player} onClose={onCloseConsultation} />

          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <h4 className="text-sm font-bold text-slate-700 mb-3">本日の日報</h4>
            {!report && <p className="text-sm text-slate-400">まだ報告がありません。</p>}
            {report && (
              <div className="grid grid-cols-3 gap-3">
                {painJumpOf(player, report) ? (
                  <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-center" data-testid="pain-jump-tile">
                    <p className="text-xs text-red-600 mb-1">痛み(VAS)</p>
                    <p className="text-2xl font-bold text-red-600">{report.vas}</p>
                    <p className="text-[11px] font-bold text-red-600 mt-0.5">
                      前回 {painJumpOf(player, report).prev} から +{painJumpOf(player, report).diff}
                    </p>
                  </div>
                ) : (
                  <div className="bg-slate-50 rounded-lg p-3 text-center">
                    <p className="text-xs text-slate-400 mb-1">痛み(VAS)</p>
                    <p className="text-2xl font-bold text-slate-800">{report.vas}</p>
                  </div>
                )}
                <div className="bg-slate-50 rounded-lg p-3 text-center">
                  <p className="text-xs text-slate-400 mb-1">メンタル</p>
                  <p className="text-2xl">{MENTAL_FACES[report.mental - 1]}</p>
                </div>
                <div className="bg-slate-50 rounded-lg p-3 text-center flex flex-col justify-center">
                  <p className="text-xs text-slate-400 mb-1">SOS</p>
                  <p className={`text-sm font-bold ${player.sos ? "text-red-500" : "text-slate-400"}`}>
                    {player.sos ? "あり" : "なし"}
                  </p>
                </div>
                <div className="bg-slate-50 rounded-lg p-3 text-center">
                  <p className="text-xs text-slate-400 mb-1">疲労度</p>
                  <p className="text-2xl font-bold text-orange-500">{report.fatigue ?? "-"}</p>
                </div>
                <div className="bg-slate-50 rounded-lg p-3 text-center">
                  <p className="text-xs text-slate-400 mb-1">睡眠の質</p>
                  <p className="text-2xl font-bold text-blue-500">{report.sleepQuality ?? "-"}</p>
                </div>
                {report.rpe != null && (
                  <div className="bg-slate-50 rounded-lg p-3 text-center">
                    <p className="text-xs text-slate-400 mb-1">RPE</p>
                    <p className="text-2xl font-bold text-slate-800">{report.rpe}</p>
                  </div>
                )}
                {report.fear != null && (
                  <div className="bg-slate-50 rounded-lg p-3 text-center">
                    <p className="text-xs text-slate-400 mb-1">恐怖心</p>
                    <p className="text-2xl font-bold text-slate-800">{report.fear}</p>
                  </div>
                )}
                {report.slippingContact != null && (
                  <div className="bg-slate-50 rounded-lg p-3 text-center flex flex-col justify-center">
                    <p className="text-xs text-slate-400 mb-1">抜ける接地</p>
                    <p className="text-sm font-bold text-slate-700">{report.slippingContact ? "あり" : "なし"}</p>
                  </div>
                )}
              </div>
            )}
            {report && <ReportThread player={player} viewer="staff" focusReportId={focusReportId} focusAt={focus?.at ?? null} />}
            {report && (
              <ObservationRecord
                key={report.id}
                report={{
                  ...report,
                  prevVas:
                    player.reports.length > 1 ? player.reports[player.reports.length - 2].vas : null,
                }}
                onAssess={onAssessReport}
              />
            )}
            {player.reports.length > 1 && (
              <div className="mt-4 pt-4 border-t border-slate-100">
                <p className="text-xs font-bold text-slate-600 mb-2">コンディション推移（直近14件）</p>
                <SimpleTrendChart reports={player.reports} />
              </div>
            )}
          </div>

          <ConditionLatestCard player={player} protocol={protocol} orgId={orgId} setCoachPlayers={setCoachPlayers} />
          </>
        )}

        {dtab === "gate" && hasProtocol && (
          <>
          <GatePanel
            orgId={orgId}
            player={player}
            protocol={protocol}
            phaseInfo={phaseInfo}
            viewerRole="staff"
          />
          </>
        )}

        {dtab === "menu" && hasProtocol && (
          <>
          <AthleteMetricsCard
            player={player}
            onSaved={(patch) =>
              setCoachPlayers((prev) => prev.map((p) => (p.id === player.id ? { ...p, ...patch } : p)))
            }
          />

          <CumulativeMenuPanel player={player} protocol={protocol} />

          <OffsiteTrainingPanel orgId={orgId} player={player} />

          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <h4 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
              <Dumbbell size={16} className="text-blue-600" /> いまの PHASE の補助トレーニング
            </h4>
            <PhaseMenuCatalog menus={phaseMenus} protocolId={player.protocolId} phaseNumber={player.currentPhase} />
          </div>
          </>
        )}

        {dtab === "record" && (
          <>
          {!injuredNow && <InjuryStartCard player={player} protocols={protocols} setCoachPlayers={setCoachPlayers} />}

          {hasProtocol && <ReturnDateCard player={player} protocol={protocol} setCoachPlayers={setCoachPlayers} />}

          {hasProtocol && <ReinjuryCard player={player} protocol={protocol} setCoachPlayers={setCoachPlayers} />}

          <DemoPlayerToggle player={player} setCoachPlayers={setCoachPlayers} />

          <MeetingNotes player={player} viewer="staff" />

          <StaffNotes player={player} />

          {hasProtocol && (
            <>
          <ImagingFindingsCard player={player} onSave={onSaveImagingFindings} />

          <HamstringClassificationCard
            orgId={orgId}
            player={player}
            protocol={protocol}
            onSaved={(patch) =>
              setCoachPlayers((prev) => prev.map((p) => (p.id === player.id ? { ...p, ...patch } : p)))
            }
          />

          <JissClassificationCard
            player={player}
            protocol={protocol}
            onSaved={(patch) =>
              setCoachPlayers((prev) => prev.map((p) => (p.id === player.id ? { ...p, ...patch } : p)))
            }
          />

          <SameInjuryPhaseComparison player={player} protocol={protocol} />
            </>
          )}

          <TreatmentCard player={player} onAddTreatments={onAddTreatments} onDeleteTreatment={onDeleteTreatment} />

          <div className="bg-white rounded-xl border border-slate-200 p-5">
            <h4 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
              <History size={16} className="text-blue-600" /> 面談履歴（{myMeetings.length}件）
            </h4>
            {myMeetings.length === 0 && (
              <p className="text-sm text-slate-400">まだ面談の予約・実施履歴がありません。</p>
            )}
            {onAddMeeting && <AddMeetingForm slots={slots} onAdd={onAddMeeting} />}
            <ul className="space-y-2">
              {myMeetings.map((s) => {
                const held = parseDatetime(s.datetime) <= new Date();
                return (
                  <MeetingRow
                    key={s.id}
                    slot={s}
                    held={held}
                    daysLabel={meetingDaysLabel(player, s.datetime)}
                    onSaveZoomUrl={onSaveZoomUrl}
                  />
                );
              })}
            </ul>
          </div>
          </>
        )}

        {dtab === "chat" && (
          <>
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
            <div className="flex items-center justify-between gap-2 mb-3">
              <p className="text-sm font-bold text-slate-700 flex items-center gap-1.5">
                <MessageCircle size={16} className="text-blue-600" /> チャット
              </p>
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                    player.supportStatus === "resolved"
                      ? "bg-green-100 text-green-700"
                      : player.supportStatus === "in_progress"
                      ? "bg-blue-100 text-blue-700"
                      : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {player.supportStatus === "resolved"
                    ? "解決済み"
                    : player.supportStatus === "in_progress"
                    ? `対応中：${CHAT_STAFF_ROLE_LABELS[player.supportAssigneeRole] || "指導者"}`
                    : "未対応"}
                </span>
                {player.supportStatus !== "resolved" && (
                  <button
                    onClick={onResolveChatStatus}
                    className="text-xs text-slate-500 border border-slate-200 rounded-full px-2.5 py-1"
                  >
                    解決済みにする
                  </button>
                )}
              </div>
            </div>
            <ChatPanel
              playerId={player.id}
              orgId={orgId}
              messages={player.messages}
              myRole="staff"
              title=""
              roleOptions={CHAT_STAFF_ROLES}
              onSend={onSendMessage}
              hideHeader
            />
          </div>
          </>
        )}
      </div>

      <PrintSummary player={player} protocol={protocol} phaseInfo={phaseInfo} avg={avg} myMeetings={myMeetings} />
    </>
  );
}

// ---------- コンディション推移の折れ線グラフ（外部ライブラリ不使用） ----------
// v15.36：スマホで読みやすいように、目盛り（0・5・10）と日付を入れ、線ごとに表示を切り替えられるようにした。
//   最初は痛みだけを出す（3本重なると読みにくいため）。
const TREND_SERIES = [
  { key: "vas", color: "#c62f2f", label: "痛み" },
  { key: "fatigue", color: "#d9772b", label: "疲労度" },
  { key: "sleepQuality", color: "#1d4a8a", label: "睡眠の質" },
];

function shortDateJa(d) {
  if (!d) return "";
  const m = String(d).match(/^\d{4}-(\d{2})-(\d{2})/);
  return m ? `${Number(m[1])}/${Number(m[2])}` : String(d);
}

// v15.63：数字が読めるように、14件までは全部の値を出す（1項目なら点の上、2項目以上なら日付の下に表で並べる）。
//   それより長い期間は、グラフを触るか ‹ › で選んだ日の値を下に出す。
function SimpleTrendChart({ reports, limit = 14 }) {
  const [shown, setShown] = useState({ vas: true, fatigue: false, sleepQuality: false });
  const [picked, setPicked] = useState(null);
  const recent = limit ? reports.slice(-limit) : reports;
  if (recent.length < 2) return <p className="text-xs text-slate-400">記録が2件になるとグラフが出ます。</p>;

  const active = TREND_SERIES.filter((s) => shown[s.key]);
  const showAll = recent.length <= 14;
  const rows = showAll && active.length > 1 ? active : [];
  const width = 340;
  const left = rows.length ? 66 : 26;
  const right = 16;
  const top = 20;
  const plotH = 150;
  const base = top + plotH;
  const rowH = 17;
  const height = base + 24 + rows.length * rowH;
  const plotW = width - left - right;
  const lastIdx = recent.length - 1;
  const toX = (i) => left + (i * plotW) / lastIdx;
  const toY = (v) => base - (Math.max(0, Math.min(10, v)) / 10) * plotH;
  const has = (v) => v !== null && v !== undefined && v !== "" && !Number.isNaN(Number(v));

  // 日付のラベル：いちばん新しい日から、重ならない間隔で並べる
  const every = Math.max(1, Math.ceil(32 / (plotW / lastIdx)));
  const showDots = recent.length <= 31;
  const sel = Math.min(picked ?? lastIdx, lastIdx);
  const pick = (e) => {
    const box = e.currentTarget.ownerSVGElement.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * width;
    setPicked(Math.max(0, Math.min(lastIdx, Math.round(((x - left) / plotW) * lastIdx))));
  };

  return (
    <div>
      <div className="flex gap-2 mb-2 flex-wrap">
        {TREND_SERIES.map((s) => {
          const on = shown[s.key];
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => setShown((prev) => ({ ...prev, [s.key]: !prev[s.key] }))}
              aria-pressed={on}
              className={`flex items-center gap-1.5 text-xs font-bold rounded-full px-3 py-1.5 border ${
                on ? "bg-white border-slate-300 text-slate-700" : "bg-slate-50 border-slate-200 text-slate-400"
              }`}
            >
              <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: on ? s.color : "#cbd5e1" }} />
              {s.label}
            </button>
          );
        })}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full max-w-xl h-auto" role="img" aria-label="コンディションの推移">
        {[0, 2, 4, 6, 8, 10].map((v) => (
          <g key={v}>
            <line x1={left} y1={toY(v)} x2={width - right} y2={toY(v)} stroke={v === 0 ? "#cbd5e1" : "#dcdcd9"} strokeWidth="1" />
            <text data-tick x={left - 9} y={toY(v) + 4} textAnchor="end" fontSize="11" fill="#62625e">
              {v}
            </text>
          </g>
        ))}
        {recent.map((r, i) =>
          (lastIdx - i) % every === 0 ? (
            <text key={`d${i}`} data-date x={toX(i)} y={base + 17} textAnchor="middle" fontSize="11" fill="#62625e">
              {shortDateJa(r.date)}
            </text>
          ) : null
        )}
        {!showAll && <line x1={toX(sel)} y1={top} x2={toX(sel)} y2={base} stroke="#94a3b8" strokeWidth="1" />}
        {active.map((s) => {
          const pts = recent
            .map((r, i) => (has(r[s.key]) ? { i, x: toX(i), y: toY(Number(r[s.key])), v: Number(r[s.key]) } : null))
            .filter(Boolean);
          if (pts.length === 0) return null;
          const d = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
          return (
            <g key={s.key}>
              <path d={d} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
              {pts
                .filter((p) => showDots || p.i === sel)
                .map((p) => (
                  <circle key={p.i} cx={p.x} cy={p.y} r="3" fill={!showAll && p.i === sel ? s.color : "#fff"} stroke={s.color} strokeWidth="2" />
                ))}
              {showAll &&
                active.length === 1 &&
                pts.map((p) => (
                  <text
                    key={`v${p.i}`}
                    data-value
                    x={p.x}
                    y={p.y - 7}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="bold"
                    fill="#334155"
                    stroke="#fff"
                    strokeWidth="3"
                    style={{ paintOrder: "stroke" }}
                  >
                    {p.v}
                  </text>
                ))}
            </g>
          );
        })}
        {rows.map((s, k) => {
          const y = base + 24 + (k + 1) * rowH - 5;
          return (
            <g key={`r${s.key}`}>
              <circle cx="4" cy={y - 3.5} r="3" fill={s.color} />
              <text x="10" y={y} fontSize="11" fill="#62625e">
                {s.label}
              </text>
              {recent.map((r, i) => (
                <text key={i} data-value x={toX(i)} y={y} textAnchor="middle" fontSize="11" fontWeight="bold" fill="#334155">
                  {has(r[s.key]) ? Number(r[s.key]) : "-"}
                </text>
              ))}
            </g>
          );
        })}
        {!showAll && (
          <rect
            data-testid="trend-hit"
            x="0"
            y="0"
            width={width}
            height={base}
            fill="transparent"
            style={{ touchAction: "pan-y", cursor: "pointer" }}
            onPointerDown={pick}
            onPointerMove={pick}
          />
        )}
      </svg>
      {!showAll && active.length > 0 && (
        <div className="max-w-xl flex items-center justify-between gap-2 mt-1" data-testid="trend-picked">
          <button type="button" aria-label="前の記録" disabled={sel === 0} onClick={() => setPicked(sel - 1)} className="p-2 text-slate-500 disabled:opacity-30">
            <ChevronLeft size={18} />
          </button>
          <p className="text-xs text-slate-600 text-center">
            {shortDateJa(recent[sel].date)}
            {active.map((s) => (
              <span key={s.key} className="ml-3 whitespace-nowrap">
                {s.label} <span className="font-bold text-slate-800">{has(recent[sel][s.key]) ? Number(recent[sel][s.key]) : "-"}</span>
              </span>
            ))}
          </p>
          <button type="button" aria-label="次の記録" disabled={sel === lastIdx} onClick={() => setPicked(sel + 1)} className="p-2 text-slate-500 disabled:opacity-30">
            <ChevronRight size={18} />
          </button>
        </div>
      )}
      {active.length === 0 && <p className="text-xs text-slate-400 mt-1">上のボタンで表示する項目を選んでください。</p>}
    </div>
  );
}

// ---------- 治療介入の記録 ----------
// ---------- 観察の記録（代償動作・歩行が困難な鋭い痛み） ----------
// ============================================================
// GATE：項目ごとに「できた／できていない」を本人・スタッフが記録する。
//   ・文言は原案のまま表示する（言い換えない・条件を足さない）
//   ・誰か一人が「できた」とチェックすれば満たしたものとして扱う
//   ・「できていない」の記録も消さずに残して見えるようにする
//   ・「実施後〜翌日に症状増悪なし」は翌日の日報から自動で見る
//   ・フェーズは自動で進めない。条件がそろったら人が確認して進める
// ============================================================
// 選手の声（2026-12-22）：補助トレーニングを全部やらないと進めないと思われていた。入力に関係なく同じ文を出す
const GATE_ONLY_TEXT = "進む条件は GATE だけです。補助トレーニングを全部やり終えていなくても進めます。";
function isNextDayItem(text) {
  return text.includes("実施後") && text.includes("翌日");
}

// 面談の申し込み（選手 → 指導者）
//   申し込みは種類を分けない（誰と話すかは指導者側で決める。動画はチャットで送れる）。
//   DB の kind 列には、既存の制約に合う 'coach' を入れる。
//   医師との相談（kind: 'doctor'）は、公開範囲（健康医療相談／オンライン診療）が決まるまで出さない。
const CONSULTATION_KIND_DEFAULT = "coach";

function formatDateTimeJa(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function ConsultationRequestCard({ orgId, player, setMyPlayer }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const pending = pendingConsultations(player);

  const submit = async () => {
    setSending(true);
    setError(null);
    try {
      const [row] = await sbInsert("consultation_requests", {
        player_id: player.id,
        org_id: orgId,
        kind: CONSULTATION_KIND_DEFAULT,
        note: note.trim() || null,
      });
      if (row && setMyPlayer) {
        setMyPlayer((prev) => ({ ...prev, consultations: [...(prev.consultations || []), normalizeConsultation(row)] }));
      }
      setNote("");
      setOpen(false);
    } catch (err) {
      setError(errText(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <MessageCircle size={16} className="text-blue-600" /> 面談を申し込む
      </p>
      <p className="text-xs text-slate-400 mb-3">
        指導者に通知が届きます。
      </p>
      {pending.length > 0 && (
        <div className="mb-3 space-y-1.5">
          {pending.map((c) => (
            <div key={c.id} className="bg-blue-50 rounded-lg px-3 py-2">
              <p className="text-xs font-bold text-blue-700">申し込み済み（{formatDateTimeJa(c.createdAt)}）・指導者からの連絡待ち</p>
              {c.note && <p className="text-xs text-blue-700/80 mt-0.5 whitespace-pre-wrap">{c.note}</p>}
            </div>
          ))}
        </div>
      )}
      {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
      {!open ? (
        <button
          onClick={() => setOpen(true)}
          className="w-full py-3 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
        >
          {pending.length ? "もう一度申し込む" : "面談を申し込む"}
        </button>
      ) : (
        <div className="space-y-2">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            placeholder="話したいこと・都合のよい日時など（任意）"
            className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm"
          />
          <div className="flex gap-2">
            <button
              onClick={() => setOpen(false)}
              className="flex-1 py-3 rounded-lg border border-slate-300 text-slate-600 text-sm"
            >
              やめる
            </button>
            <button
              onClick={submit}
              disabled={sending}
              className="flex-1 py-3 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:bg-slate-300"
            >
              {sending ? "送信中..." : "申し込む"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// 選手ホームの一番上：今日やること（日報がまだなら送る／済みなら済みと分かる）と、連続記録
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
function TodayCard({ player, onReport, onMenu, onGate }) {
  const done = reportedToday(player);
  const streak = reportStreak(player.reports);
  const now = new Date();
  return (
    <div className="bg-slate-900 text-white rounded-2xl p-5">
      <div className="flex items-baseline justify-between">
        <p className="text-sm text-slate-300">
          {now.getMonth() + 1}月{now.getDate()}日（{WEEKDAYS[now.getDay()]}）
        </p>
        {streak >= 2 && <p className="text-xs font-bold text-amber-300">日報 {streak}日連続</p>}
      </div>
      {done ? (
        <p className="mt-3 text-base font-bold flex items-center gap-2">
          <CheckCircle2 size={20} className="text-green-400" /> 今日の日報は送信済み
        </p>
      ) : (
        <button
          onClick={onReport}
          className="mt-3 w-full py-3.5 rounded-xl bg-white text-slate-900 font-bold text-base flex items-center justify-center gap-2"
        >
          <Send size={18} /> 今日の日報を送る
        </button>
      )}
      {(onGate || onMenu) && (
        <div className="mt-3 flex gap-2">
          {onGate && (
            <button onClick={onGate} className="flex-1 py-2.5 rounded-xl bg-blue-600 text-sm font-bold text-white">
              PHASE を進める
            </button>
          )}
          {onMenu && (
            <button onClick={onMenu} className="flex-1 py-2.5 rounded-xl border border-slate-600 text-sm text-slate-200">
              補助トレーニング
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// v15.37：選手ホームの「今週のふり返り」。直近7日とその前の7日の数字を並べるだけ（良い・悪いは書かない）。
//   日報を送った日数・メニューで「やった」を押した回数・痛み/疲労度/睡眠の質の平均。
function weekWindow(offsetDays) {
  // offsetDays=0 → 今日を含む直近7日、7 → その前の7日
  const end = new Date();
  end.setDate(end.getDate() - offsetDays);
  const start = new Date(end);
  start.setDate(start.getDate() - 6);
  return { from: localDateStr(start), to: localDateStr(end) };
}
function weekStats(reports, logs, { from, to }) {
  const inRange = (d) => d && d >= from && d <= to;
  const rs = (reports || []).filter((r) => inRange(r.date));
  const avg = (key) => {
    const vals = rs.map((r) => r[key]).filter((v) => v !== null && v !== undefined && v !== "" && !Number.isNaN(Number(v)));
    if (!vals.length) return null;
    return Math.round((vals.reduce((a, b) => a + Number(b), 0) / vals.length) * 10) / 10;
  };
  return {
    reportDays: new Set(rs.map((r) => r.date)).size,
    doneCount: (logs || []).filter((l) => inRange(l.done_on)).length,
    vas: avg("vas"),
    fatigue: avg("fatigue"),
    sleepQuality: avg("sleepQuality"),
    sleepHours: avg("sleepHours"),
    load: (() => {
      const ls = rs.map((r) => sessionLoadOf(r)).filter((v) => v !== null);
      return ls.length ? ls.reduce((a, b) => a + b, 0) : null;
    })(),
    badDays: rs.some((r) => r.condition) ? new Set(rs.filter((r) => r.condition === "bad").map((r) => r.date)).size : null,
  };
}
function WeeklyReview({ player }) {
  const [logs, setLogs] = useState([]);
  useEffect(() => {
    let active = true;
    sbSelect(
      "exercise_logs",
      `?player_id=eq.${encodeURIComponent(player.id)}&done_on=gte.${weekWindow(7).from}&select=exercise_id,done_on`
    )
      .then((l) => active && setLogs(l || []))
      .catch(() => {}); // 読めなくても日報の数字は出す
    return () => {
      active = false;
    };
  }, [player.id]);

  const thisW = weekWindow(0);
  const lastW = weekWindow(7);
  const cur = weekStats(player.reports, logs, thisW);
  const prev = weekStats(player.reports, logs, lastW);
  if (!cur.reportDays && !prev.reportDays && !cur.doneCount && !prev.doneCount) return null;

  const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
  const fmt = (v, unit = "") => (v === null || v === undefined ? "—" : `${v}${unit}`);
  const has = (k) => (cur[k] !== null && cur[k] !== undefined) || (prev[k] !== null && prev[k] !== undefined);
  const rows = [
    { label: "記録した日", c: fmt(cur.reportDays, "日"), p: fmt(prev.reportDays, "日") },
    // メニューのない選手（怪我をしていない人）には出さない
    player.protocolId ? { label: "補助トレの「やった」", c: fmt(cur.doneCount, "回"), p: fmt(prev.doneCount, "回") } : null,
    has("badDays") ? { label: "体調「悪い」の日", c: fmt(cur.badDays, "日"), p: fmt(prev.badDays, "日") } : null,
    has("sleepHours") ? { label: "睡眠時間の平均", c: fmt(cur.sleepHours, "時間"), p: fmt(prev.sleepHours, "時間") } : null,
    has("load") ? { label: "練習の負荷の合計", c: fmt(cur.load), p: fmt(prev.load) } : null,
    { label: "痛みの平均", c: fmt(cur.vas), p: fmt(prev.vas) },
    has("fatigue") ? { label: "疲労度の平均", c: fmt(cur.fatigue), p: fmt(prev.fatigue) } : null,
    has("sleepQuality") ? { label: "睡眠の質の平均", c: fmt(cur.sleepQuality), p: fmt(prev.sleepQuality) } : null,
  ].filter(Boolean);
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4" data-testid="weekly-review">
      <p className="text-sm font-bold text-slate-800">今週のふり返り</p>
      <p className="text-[11px] text-slate-400 mt-0.5">直近7日と、その前の7日の記録を並べています。</p>
      <table className="w-full mt-3 text-sm">
        <thead>
          <tr className="text-[11px] text-slate-400">
            <th className="text-left font-normal pb-1"></th>
            <th className="text-right font-normal pb-1">
              この7日
              <br />
              {md(thisW.from)}〜{md(thisW.to)}
            </th>
            <th className="text-right font-normal pb-1">
              その前の7日
              <br />
              {md(lastW.from)}〜{md(lastW.to)}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r.label}>
              <td className="py-1.5 text-slate-600">{r.label}</td>
              <td className="py-1.5 text-right font-bold text-slate-800">{r.c}</td>
              <td className="py-1.5 text-right text-slate-500">{r.p}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-[11px] text-slate-400 mt-2">痛み・疲労度・睡眠の質は 0〜10{has("load") ? "、負荷は練習時間×きつさ" : ""}です。</p>
    </div>
  );
}

// v15.39：予約した面談をスマホのカレンダーに入れる。面談の日時は日本時間・約40分
const MEETING_MINUTES = 40;
function meetingTimes(datetime) {
  const start = new Date(`${String(datetime).replace(" ", "T")}:00+09:00`);
  if (Number.isNaN(start.getTime())) return null;
  return { start, end: new Date(start.getTime() + MEETING_MINUTES * 60000) };
}
function icsStamp(d) {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}
function meetingIcs(slot) {
  const t = meetingTimes(slot.datetime);
  if (!t) return null;
  const url = safeHref(slot.zoomUrl || "") ? slot.zoomUrl : "";
  const esc = (v) => String(v).replace(/[\\;,]/g, (c) => "\\" + c);
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//RE:SPRINT//JA",
    "BEGIN:VEVENT",
    `UID:resprint-${esc(slot.id)}@keio-rehab-app`,
    `DTSTAMP:${icsStamp(new Date())}`,
    `DTSTART:${icsStamp(t.start)}`,
    `DTEND:${icsStamp(t.end)}`,
    "SUMMARY:RE:SPRINT 面談",
    ...(url ? [`URL:${esc(url)}`, `DESCRIPTION:${esc(url)}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}
function googleCalendarUrl(slot) {
  const t = meetingTimes(slot.datetime);
  if (!t) return null;
  const q = new URLSearchParams({ action: "TEMPLATE", text: "RE:SPRINT 面談", dates: `${icsStamp(t.start)}/${icsStamp(t.end)}` });
  if (safeHref(slot.zoomUrl || "")) q.set("details", slot.zoomUrl);
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}
function AddToCalendar({ slot }) {
  const ics = meetingIcs(slot);
  const gUrl = googleCalendarUrl(slot);
  if (!ics || !gUrl) return null;
  const href = `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`;
  return (
    <div className="flex gap-2" data-testid="add-to-calendar">
      <a
        href={href}
        download="resprint-meeting.ics"
        className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border border-blue-200 bg-white text-blue-700 text-xs font-bold"
      >
        <CalendarClock size={14} /> iPhone のカレンダー
      </a>
      <a
        href={gUrl}
        target="_blank"
        rel="noreferrer"
        className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border border-blue-200 bg-white text-blue-700 text-xs font-bold"
      >
        <CalendarClock size={14} /> Google カレンダー
      </a>
    </div>
  );
}

// 受傷から2週間を過ぎて、まだ面談をしていない選手への案内（選手・指導者の両方に出す）
//   受傷日からの日数だけで出す。日報の内容（痛みなど）とは関係しない。
function MeetingReminder({ player, slots, viewer, hasOpenSlots, onGoBooking, onGoRequest }) {
  if (meetingAlertLevel(player, slots) !== "yellow") return null;
  const upcoming = upcomingMeeting(player, slots);
  const days = daysSince(episodeStartDate(player));
  const since = player.reinjuryDate ? "再受傷から" : "受傷から";
  if (upcoming) {
    return (
      <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 flex items-start gap-2">
        <CalendarClock size={18} className="text-blue-600 shrink-0 mt-0.5" />
        <p className="text-sm text-blue-800">
          <span className="font-bold">面談の予定：{upcoming.datetime}</span>
          <span className="block text-xs text-blue-700 mt-0.5">
            {since}{days}日。{player.reinjuryDate ? "再受傷後" : "初回"}の面談はこの日時に行います。
          </span>
        </p>
      </div>
    );
  }
  return (
    <div className="bg-yellow-50 border-2 border-yellow-300 rounded-2xl p-4" role="alert">
      <p className="text-sm font-bold text-yellow-900 flex items-center gap-1.5">
        <Bell size={18} className="shrink-0" />
        {viewer === "self" ? "面談をしましょう" : "面談がまだ行われていません"}
      </p>
      <p className="text-xs text-yellow-900/80 mt-1 leading-relaxed">
        {since}{days}日がたちました。チームでは、{since}{MEETING_REMINDER_DAYS}日を目安に、
        {viewer === "self" ? "指導者との面談を行うことにしています。" : "選手との面談を行うことにしています。日程調整で枠を公開するか、チャットで日時を相談してください。"}
      </p>
      {viewer === "self" && (
        <div className="flex gap-2 mt-3">
          {hasOpenSlots && (
            <button onClick={onGoBooking} className="flex-1 py-2.5 rounded-lg bg-yellow-500 text-white text-sm font-bold">
              面談の枠を選ぶ
            </button>
          )}
          <button
            onClick={onGoRequest}
            className={`flex-1 py-2.5 rounded-lg text-sm font-bold ${
              hasOpenSlots ? "border border-yellow-400 text-yellow-900 bg-white" : "bg-yellow-500 text-white"
            }`}
          >
            面談を申し込む
          </button>
        </div>
      )}
    </div>
  );
}

// 指導者側：選手からの面談の申し込み（未対応のものを上に出す）
function ConsultationInbox({ player, onClose }) {
  const pending = pendingConsultations(player);
  const [busy, setBusy] = useState(null);
  if (pending.length === 0) return null;
  return (
    <div className="bg-amber-50 border border-amber-200 rounded-xl p-5">
      <p className="text-sm font-bold text-amber-800 flex items-center gap-1.5 mb-2">
        <CalendarClock size={16} /> 面談の申し込み（{pending.length}件）
      </p>
      <div className="space-y-2">
        {pending.map((c) => (
          <div key={c.id} className="bg-white rounded-lg border border-amber-200 px-3 py-2.5">
            <p className="text-xs text-slate-500">{formatDateTimeJa(c.createdAt)} に申し込み</p>
            <p className="text-sm text-slate-800 whitespace-pre-wrap mt-0.5">{c.note || "（メモなし）"}</p>
            <button
              onClick={async () => {
                setBusy(c.id);
                try {
                  await onClose(c.id);
                } finally {
                  setBusy(null);
                }
              }}
              disabled={busy === c.id}
              className="mt-2 px-3 py-2 rounded-lg bg-slate-800 text-white text-xs font-bold disabled:bg-slate-300"
            >
              対応済みにする
            </button>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-amber-700/80 mt-2">日程はチャットや「日程調整」で相談してください。</p>
    </div>
  );
}

function GatePanel({
  orgId,
  player,
  protocol,
  phaseInfo,
  viewerRole, // 'self' | 'staff'
  onAdvance,
  onComplete,
  ackText, // 進む前に本人に確かめてもらう一文（あれば、チェックするまで進めない）
}) {
  const [ack, setAck] = useState(false);
  useEffect(() => setAck(false), [player.currentPhase]);
  const [checks, setChecks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyIdx, setBusyIdx] = useState(null);
  // 項目ごとに、次のチェックへ添付する写真・動画を持つ
  const [pendingMedia, setPendingMedia] = useState({});
  const [checkerName, setCheckerName] = useState("");
  const [error, setError] = useState(null);

  const items = phaseInfo?.conditions ?? [];
  const phase = player.currentPhase;

  const load = async () => {
    setLoading(true);
    try {
      const rows = await sbSelect(
        "gate_item_checks",
        `?player_id=eq.${encodeURIComponent(player.id)}&phase_number=eq.${phase}` +
          // v15.40：2回目以降の怪我では、いまの怪我のチェックだけを出す（前の怪我の同じ PHASE のチェックを混ぜない）
          (player.currentInjuryId ? `&injury_id=eq.${encodeURIComponent(player.currentInjuryId)}` : "") +
          `&select=*&order=created_at.desc`
      );
      setChecks(rows || []);
    } catch (err) {
      setError(errText(err));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, [player.id, phase]);

  const latestFor = (idx, role) =>
    checks.find((c) => c.item_index === idx && c.checker_role === role) || null;

  // 翌日の日報：このフェーズで最初にチェックした日より後の日報を探す
  const firstCheckDate = checks.length
    ? checks.map((c) => c.created_at).sort()[0].slice(0, 10)
    : null;
  const nextDayReport = firstCheckDate
    ? player.reports.slice().reverse().find((r) => r.date > firstCheckDate) || null
    : null;
  const nextDayStop = nextDayReport
    ? matchedCriteria({
        vas: nextDayReport.vas,
        prevVas: null,
        compensation: nextDayReport.compensation || nextDayReport.selfCompensation,
        severeSymptom: nextDayReport.severeSymptom || nextDayReport.selfSevereSymptom,
      }).filter((c) => STOP_CRITERIA.some((sc) => sc.id === c.id))
    : [];

  const itemState = (idx, text) => {
    if (isNextDayItem(text)) {
      if (!nextDayReport) return { ok: false, note: "翌日の日報を待っています", auto: true };
      if (nextDayStop.length > 0)
        return {
          ok: false,
          note: `翌日の日報が中止の基準に当てはまりました（${nextDayStop[0].fact}）`,
          auto: true,
        };
      return { ok: true, note: `翌日の日報（${nextDayReport.date}）を確認`, auto: true };
    }
    const self = latestFor(idx, "self");
    const staff = latestFor(idx, "staff");
    const ok = self?.result === true || staff?.result === true;
    const notes = [];
    if (self) notes.push(`本人：${self.result ? "できた" : "できていない"}`);
    if (staff)
      notes.push(`指導者：${staff.result ? "できた" : "できていない"}${staff.checker_name ? `（${staff.checker_name}）` : ""}`);
    return { ok, note: notes.join(" / "), auto: false, self, staff };
  };

  const states = items.map((t, i) => itemState(i, t));
  const satisfied = states.filter((st) => st.ok).length;
  const allOk = items.length > 0 && states.every((st) => st.ok);
  const missing = states
    .map((st, i) => (st.ok ? null : st.auto ? st.note : items[i]))
    .filter(Boolean);

  const record = async (idx, result) => {
    setBusyIdx(idx);
    setError(null);
    const media = pendingMedia[idx] || null;
    try {
      const [row] = await sbInsert("gate_item_checks", {
        player_id: player.id,
        phase_number: phase,
        item_index: idx,
        checker_role: viewerRole,
        checker_name: checkerName.trim() || null,
        result,
        video_url: media?.url || null,
        attachment_id: media?.id || null,
      });
      setChecks((prev) => [row, ...prev]);
      setPendingMedia((prev) => {
        const next = { ...prev };
        delete next[idx];
        return next;
      });
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusyIdx(null);
    }
  };

  const isLastPhase = phase >= phaseCountOf(protocol);

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5">
      <h4 className="text-sm font-bold text-slate-700 mb-1">
        {viewerRole === "self" && !isLastPhase ? `PHASE ${phase + 1} に進む条件：GATE` : `PHASE ${phase} の GATE`}（{satisfied}/{items.length}）
      </h4>
      {viewerRole === "self" && !isLastPhase && <p className="text-xs text-slate-500 mb-3">{GATE_ONLY_TEXT}</p>}

      {loading && <p className="text-xs text-slate-400">読み込み中...</p>}
      {error && <p className="text-xs text-red-500 mb-2">{error}</p>}

      <div className="space-y-2">
        {items.map((text, idx) => {
          const st = states[idx];
          return (
            <div
              key={idx}
              className={`rounded-lg border px-3 py-2.5 ${
                st.ok ? "border-green-200 bg-green-50" : "border-slate-200"
              }`}
            >
              <div className="flex items-start gap-2">
                {st.ok ? (
                  <CheckCircle2 size={18} className="text-green-600 shrink-0 mt-0.5" />
                ) : (
                  <Circle size={18} className="text-slate-300 shrink-0 mt-0.5" />
                )}
                <div className="flex-1">
                  {/* 原案の文言をそのまま表示する */}
                  <p className="text-sm text-slate-800">{text}</p>
                  {st.note && <p className="text-[11px] text-slate-500 mt-0.5">{st.note}</p>}
                  {(st.self?.video_url || st.staff?.video_url) && (
                    <AttachmentPreview
                      url={st.self?.video_url || st.staff?.video_url}
                      kind={
                        (st.self?.video_url || st.staff?.video_url || "").match(
                          /\.(mp4|mov|webm)$/i
                        )
                          ? "video"
                          : "image"
                      }
                    />
                  )}
                </div>
              </div>

              {!st.auto && (
                <div className="mt-2 ml-6">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => record(idx, true)}
                      disabled={busyIdx === idx}
                      className="text-sm min-h-[36px] px-4 py-1.5 rounded-full border border-green-300 text-green-700 hover:bg-green-50 disabled:opacity-40"
                    >
                      できた
                    </button>
                    <button
                      onClick={() => record(idx, false)}
                      disabled={busyIdx === idx}
                      className="text-sm min-h-[36px] px-4 py-1.5 rounded-full border border-slate-300 text-slate-500 hover:bg-slate-50 disabled:opacity-40"
                    >
                      できていない
                    </button>
                    <MediaUploadButton
                      playerId={player.id}
                      orgId={orgId}
                      context="gate_check"
                      contextId={`${phase}-${idx}`}
                      label="写真・動画を追加（任意）"
                      onUploaded={(m) => setPendingMedia((prev) => ({ ...prev, [idx]: m }))}
                    />
                  </div>
                  {pendingMedia[idx] && (
                    <div className="mt-1.5">
                      <p className="text-[10px] text-green-600">
                        添付を用意しました（{formatBytes(pendingMedia[idx].size)}）。
                        「できた」「できていない」を押すと一緒に記録されます。
                      </p>
                      <AttachmentPreview url={pendingMedia[idx].url} kind={pendingMedia[idx].kind} />
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {items.length === 0 && (
          <p className="text-sm text-slate-400">この PHASE に条件はありません。</p>
        )}
      </div>

      {/* 確認した人の名前は、スタッフが記録するときだけ（選手本人は、ログインしている本人なので不要） */}
      {viewerRole === "staff" && (
        <input
          value={checkerName}
          onChange={(e) => setCheckerName(e.target.value)}
          placeholder="確認した人（任意）"
          className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-3"
        />
      )}

      {viewerRole === "staff" && !allOk && missing.length > 0 && (
        <div className="mt-3 bg-slate-50 rounded-lg px-3 py-2">
          <p className="text-xs font-bold text-slate-600 mb-1">足りないもの</p>
          <ul className="text-xs text-slate-500 list-disc list-inside space-y-0.5">
            {missing.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      )}

      {/* PHASEを進めるのは選手本人だけ。スタッフは項目のチェックと観察の記録を行う。 */}
      {viewerRole === "self" && !isLastPhase && ackText && (
        <label className="mt-4 flex items-start gap-3 border-2 border-emerald-300 bg-emerald-50 rounded-lg p-3 text-sm text-emerald-900">
          <input
            type="checkbox"
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            className="mt-0.5 w-5 h-5 shrink-0 accent-emerald-600"
          />
          <span className="leading-snug">{ackText}</span>
        </label>
      )}
      {viewerRole === "self" && !isLastPhase && (
        <button
          onClick={() => onAdvance("self", checkerName.trim())}
          disabled={!allOk || (Boolean(ackText) && !ack)}
          className="mt-4 w-full flex items-center justify-center gap-2 py-3 rounded-lg bg-blue-600 text-white font-bold text-sm hover:bg-blue-700 disabled:bg-slate-300 disabled:cursor-not-allowed"
        >
          確認して次のPHASEへ進む <ArrowRight size={16} />
        </button>
      )}
      {viewerRole === "self" && isLastPhase && !player.completedAt && onComplete && (
        <button
          onClick={() => onComplete()}
          disabled={!allOk}
          className="mt-4 w-full flex items-center justify-center gap-2 py-3 rounded-lg bg-green-600 text-white font-bold text-sm hover:bg-green-700 disabled:bg-slate-300 disabled:cursor-not-allowed"
        >
          <ShieldCheck size={16} /> 確認して復帰を記録する
        </button>
      )}
      {viewerRole === "staff" && !player.completedAt && (
        <p className="mt-4 text-[11px] text-slate-400 text-center">
          {allOk
            ? "条件はそろっています。次のPHASEへ進むのは選手本人の操作です。"
            : "PHASEを進めるのは選手本人の操作です。"}
        </p>
      )}
      {player.completedAt && (
        <div className="mt-4 w-full flex items-center justify-center gap-2 py-3 rounded-lg bg-green-50 text-green-700 font-bold text-sm">
          <Trophy size={16} /> 復帰 記録済み（{new Date(player.completedAt).toLocaleDateString("ja-JP")}）
        </div>
      )}
    </div>
  );
}

function ObservationRecord({ report, onAssess }) {
  const [compensation, setCompensation] = useState(Boolean(report.compensation));
  const [severeSymptom, setSevereSymptom] = useState(Boolean(report.severeSymptom));
  const [observer, setObserver] = useState(report.observedBy || "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onAssess(report.id, compensation, severeSymptom, observer.trim());
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-3 pt-3 border-t border-slate-100">
      <p className="text-xs font-bold text-slate-600 mb-1 flex items-center gap-1.5">
        <Stethoscope size={14} className="text-blue-600" /> 基準チェック（観察の記録）
      </p>
      <p className="text-[10px] text-slate-400 mb-2">
        選手本人の申告とは別に保存されます。
      </p>
      <div className="flex flex-wrap items-center gap-3 mb-2">
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={compensation} onChange={(e) => setCompensation(e.target.checked)} />
          代償動作あり
        </label>
        <label className="flex items-center gap-1.5 text-xs text-slate-600">
          <input type="checkbox" checked={severeSymptom} onChange={(e) => setSevereSymptom(e.target.checked)} />
          歩行が困難な鋭い痛みあり
        </label>
      </div>
      <div className="flex items-center gap-2">
        <input
          value={observer}
          onChange={(e) => setObserver(e.target.value)}
          placeholder="観察した人（任意）"
          className="flex-1 border border-slate-300 rounded-lg px-2 py-1.5 text-xs"
        />
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-medium hover:bg-slate-700 disabled:bg-slate-300 shrink-0"
        >
          {saving ? "記録中..." : "観察を記録"}
        </button>
        {saved && <span className="text-xs text-green-600 shrink-0">記録しました</span>}
      </div>

      <div className="mt-3">
        <p className="text-[10px] text-slate-400 mb-1">この日の入力に当てはまる基準</p>
        <CriteriaResult
          staffView
          report={{
            vas: report.vas,
            prevVas: report.prevVas ?? null,
            compensation: compensation || report.selfCompensation,
            severeSymptom: severeSymptom || report.selfSevereSymptom,
          }}
        />
      </div>
    </div>
  );
}

// ---------- 画像診断所見（MRI・エコー等）の記述フィールド ----------
function ImagingFindingsCard({ player, onSave }) {
  const [text, setText] = useState(player.imagingFindings || "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(text);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5">
      <h4 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
        <ScanLine size={16} className="text-blue-600" /> 画像診断所見（MRI・エコー等）
      </h4>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        placeholder="例：MRIにて大腿二頭筋長頭近位部に軽度の腱付着部損傷を認める。腱実質内の高信号変化は軽微。"
        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
      />
      <div className="flex items-center gap-2 mt-2">
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 rounded-lg bg-slate-800 text-white text-xs font-medium hover:bg-slate-700 disabled:bg-slate-300"
        >
          {saving ? "保存中..." : "保存"}
        </button>
        {saved && <span className="text-xs text-green-600">保存しました</span>}
      </div>
    </div>
  );
}

function TreatmentCard({ player, onAddTreatments, onDeleteTreatment }) {
  const [selected, setSelected] = useState([]);
  const [note, setNote] = useState("");
  const [date, setDate] = useState(todayStr());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const toggle = (val) => setSelected((prev) => (prev.includes(val) ? prev.filter((v) => v !== val) : [...prev, val]));

  const handleSubmit = async () => {
    if (selected.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      await onAddTreatments(selected, note.trim(), date);
      setSelected([]);
      setNote("");
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await onDeleteTreatment(id);
    } catch (err) {
      setError(errText(err));
    }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5">
      <h4 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
        <FlaskConical size={16} className="text-blue-600" /> 治療介入の記録
      </h4>
      <div className="grid grid-cols-2 gap-2 mb-3">
        {TREATMENT_TYPES.map((t) => (
          <button
            key={t.value}
            onClick={() => toggle(t.value)}
            className={`flex items-center gap-2 text-left px-3 py-2 rounded-lg border text-xs transition-colors ${
              selected.includes(t.value)
                ? "border-blue-500 bg-blue-50 text-blue-700 font-bold"
                : "border-slate-200 text-slate-600 hover:bg-slate-50"
            }`}
          >
            {selected.includes(t.value) ? (
              <CheckCircle2 size={14} className="shrink-0" />
            ) : (
              <Circle size={14} className="shrink-0 text-slate-300" />
            )}
            {t.label}
          </button>
        ))}
      </div>
      <div className="flex gap-2 mb-2">
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="border border-slate-300 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="メモ（任意）"
          className="flex-1 border border-slate-300 rounded-lg px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>
      {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
      <button
        onClick={handleSubmit}
        disabled={selected.length === 0 || saving}
        className="w-full py-2 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 disabled:bg-slate-300"
      >
        {saving ? "記録中..." : "選択した処置を記録する"}
      </button>

      {player.treatments.length > 0 && (
        <div className="mt-4 pt-4 border-t border-slate-100 space-y-1.5">
          <p className="text-xs text-slate-400 mb-1">介入履歴（{player.treatments.length}件）</p>
          {player.treatments
            .slice()
            .reverse()
            .map((t) => (
              <div key={t.id} className="flex items-center justify-between text-xs bg-slate-50 rounded-lg px-3 py-1.5">
                <span>
                  {t.treatedDate || "日付未記録"} ・{" "}
                  <span className="font-bold text-blue-600">{TREATMENT_LABELS[t.type] || t.type}</span>
                  {t.note ? ` ・ ${t.note}` : ""}
                </span>
                <button onClick={() => handleDelete(t.id)} className="text-slate-400 hover:text-red-500 shrink-0 ml-2">
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}

// ---------- 印刷/PDF出力用サマリー（画面には表示されず、印刷時のみ表示） ----------
function PrintSummary({ player, protocol, phaseInfo, avg, myMeetings }) {
  const recentReports = player.reports.slice(-10);
  return (
    <div className="hidden print:block p-6 text-black text-sm">
      <style>{"@media print { @page { size: A4; margin: 14mm; } }"}</style>
      <div className="flex items-center justify-between border-b-2 border-black pb-2 mb-4">
        <h1 className="text-xl font-bold">リハビリ進捗レポート</h1>
        <p className="text-xs">出力日: {new Date().toLocaleDateString("ja-JP")}</p>
      </div>

      <div className="grid grid-cols-2 gap-4 mb-4 text-xs">
        <div className="space-y-1">
          <p>
            <span className="font-bold">氏名：</span>
            {player.name}
          </p>
          <p>
            <span className="font-bold">プロトコル：</span>
            {protocol?.name ?? "未設定"}
          </p>
          <p>
            <span className="font-bold">いまの PHASE：</span>
            PHASE {player.currentPhase}/{phaseCountOf(protocol)}（{phaseInfo?.title}）
          </p>
        </div>
        <div className="space-y-1">
          <p>
            <span className="font-bold">受傷日：</span>
            {player.injuryDate || "未登録"}
          </p>
          <p>
            <span className="font-bold">完全復帰：</span>
            {player.completedAt ? new Date(player.completedAt).toLocaleDateString("ja-JP") : "未完遂"}
          </p>
          {avg && (
            <p>
              <span className="font-bold">同じ受傷の平均復帰日数：</span>
              {avg.avgDays}日（サンプル{avg.sampleSize}人）
            </p>
          )}
        </div>
      </div>

      <h2 className="font-bold border-b border-black mb-1 mt-3 text-sm">治療介入歴</h2>
      {player.treatments.length === 0 ? (
        <p className="text-xs mb-2">記録なし</p>
      ) : (
        <table className="w-full text-xs mb-2 border-collapse">
          <thead>
            <tr className="text-left border-b border-slate-400">
              <th className="py-0.5 pr-2">日付</th>
              <th className="py-0.5 pr-2">種別</th>
              <th className="py-0.5">メモ</th>
            </tr>
          </thead>
          <tbody>
            {player.treatments.map((t) => (
              <tr key={t.id} className="border-b border-slate-200">
                <td className="py-0.5 pr-2">{t.treatedDate || "-"}</td>
                <td className="py-0.5 pr-2">{TREATMENT_LABELS[t.type] || t.type}</td>
                <td className="py-0.5">{t.note || ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2 className="font-bold border-b border-black mb-1 mt-3 text-sm">最近のコンディション推移</h2>
      {recentReports.length === 0 ? (
        <p className="text-xs mb-2">記録なし</p>
      ) : (
        <table className="w-full text-xs mb-2 border-collapse">
          <thead>
            <tr className="text-left border-b border-slate-400">
              <th className="py-0.5 pr-2">日付</th>
              <th className="py-0.5 pr-2">VAS</th>
              <th className="py-0.5 pr-2">疲労度</th>
              <th className="py-0.5">睡眠の質</th>
            </tr>
          </thead>
          <tbody>
            {recentReports.map((r, i) => (
              <tr key={i} className="border-b border-slate-200">
                <td className="py-0.5 pr-2">{r.date}</td>
                <td className="py-0.5 pr-2">{r.vas}</td>
                <td className="py-0.5 pr-2">{r.fatigue ?? "-"}</td>
                <td className="py-0.5">{r.sleepQuality ?? "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2 className="font-bold border-b border-black mb-1 mt-3 text-sm">面談履歴</h2>
      {myMeetings.length === 0 ? (
        <p className="text-xs">記録なし</p>
      ) : (
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="text-left border-b border-slate-400">
              <th className="py-0.5 pr-2">日時</th>
              <th className="py-0.5">状態</th>
            </tr>
          </thead>
          <tbody>
            {myMeetings.map((s) => (
              <tr key={s.id} className="border-b border-slate-200">
                <td className="py-0.5 pr-2">{s.datetime}</td>
                <td className="py-0.5">{parseDatetime(s.datetime) <= new Date() ? "実施済み" : "予定"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// 指導者が面談を追加する（2週間の面談のあとも、必要なときに何回でも）
function AddMeetingForm({ slots, onAdd }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const openSlots = slots
    .filter((s) => !s.bookedBy && parseDatetime(s.datetime) > new Date())
    .sort((a, b) => a.datetime.localeCompare(b.datetime));
  const parsed = useMemo(() => parseAvailabilityText(text), [text]);
  const typed = parsed.slots.length === 1 ? parsed.slots[0] : null;

  const add = async (datetime) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await onAdd(datetime);
      setDone(datetime);
      setText("");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="mt-3 w-full py-2 rounded-lg border border-blue-200 text-blue-600 text-sm font-medium flex items-center justify-center gap-1.5"
      >
        <PlusCircle size={14} /> 面談を追加
      </button>
    );
  }
  return (
    <div className="mt-3 border border-blue-100 bg-blue-50/40 rounded-lg p-3 space-y-2">
      {openSlots.length > 0 && (
        <>
          <p className="text-xs text-slate-500">公開中の枠から選ぶ</p>
          <div className="flex flex-wrap gap-1.5">
            {openSlots.slice(0, 8).map((s) => (
              <button
                key={s.id}
                onClick={() => add(s.datetime)}
                disabled={busy}
                className="text-[11px] px-2 py-1.5 rounded-md bg-white border border-slate-200 text-slate-700 hover:border-blue-400 disabled:opacity-40"
              >
                {slotLabel(s.datetime)}
              </button>
            ))}
          </div>
        </>
      )}
      <p className="text-xs text-slate-500">日時を書いて入れる</p>
      <div className="flex gap-2">
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setDone(null);
          }}
          placeholder="11月12日 13時"
          className="flex-1 min-w-0 border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
        />
        <button
          onClick={() => typed && add(typed)}
          disabled={busy || !typed}
          className="shrink-0 px-3 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium disabled:bg-slate-300"
        >
          入れる
        </button>
      </div>
      {text.trim() && typed && <p className="text-[11px] text-blue-700">{slotLabel(typed)}</p>}
      {text.trim() && !typed && (
        <p className="text-[11px] text-amber-600">
          {parsed.slots.length > 1 ? "日時を1つだけ書いてください" : parsed.problems[0] || "日時として読めません"}
        </p>
      )}
      {done && <p className="text-xs text-green-600">{done} に面談を入れました。選手にはチャットで知らせました。</p>}
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}

function MeetingRow({ slot, held, daysLabel, onSaveZoomUrl }) {
  const [zoomUrl, setZoomUrl] = useState(slot.zoomUrl || "");
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveZoomUrl(slot.id, zoomUrl);
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="bg-slate-50 rounded-lg px-3 py-2 text-xs space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-slate-600">{slot.datetime}</span>
        <span className="flex items-center gap-2">
          {daysLabel && <span className="text-slate-400">{daysLabel}</span>}
          <span className={`font-bold ${held ? "text-green-600" : "text-blue-500"}`}>
            {held ? "実施済み" : "予定"}
          </span>
        </span>
      </div>
      <div className="flex items-center gap-2">
        <Video size={12} className="text-slate-400 shrink-0" />
        <input
          value={zoomUrl}
          onChange={(e) => setZoomUrl(e.target.value)}
          placeholder="オンライン会議URL（Zoomなど）"
          className="flex-1 border border-slate-200 rounded-lg px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-blue-400"
        />
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-2.5 py-1 rounded-lg bg-slate-800 text-white text-[11px] font-medium hover:bg-slate-700 disabled:bg-slate-300 shrink-0"
        >
          保存
        </button>
      </div>
    </li>
  );
}

// ==================================================================
// 選手モード（PIN認証つき）
// ==================================================================
function PlayerMode({
  orgId,
  masterProtocols,
  playerDirectory,
  setPlayerDirectory,
  slots,
  setSlots,
  phaseMenus,
  myPlayer,
  setMyPlayer,
}) {
  const isYouth = useIsYouth();
  if (!myPlayer) {
    return (
      <PlayerLogin
        orgId={orgId}
        masterProtocols={masterProtocols}
        playerDirectory={playerDirectory}
        setPlayerDirectory={setPlayerDirectory}
        setMyPlayer={setMyPlayer}
      />
    );
  }

  const logout = () => {
    disablePush(sbRpc, "player").catch(() => {});
    writeSession(PLAYER_SESSION_KEY, null);
    setMyPlayer(null);
  };
  if (isYouth) {
    return <YouthPlayerHome orgId={orgId} player={myPlayer} setMyPlayer={setMyPlayer} onLogout={logout} />;
  }

  return (
    <PlayerPersonalDashboard
      orgId={orgId}
      player={myPlayer}
      protocol={masterProtocols.find((mp) => mp.id === myPlayer.protocolId)}
      setMyPlayer={setMyPlayer}
      slots={slots}
      setSlots={setSlots}
      phaseMenus={phaseMenus}
      onLogout={() => {
        disablePush(sbRpc, "player").catch(() => {}); // この選手あての通知を、この端末では止める
        writeSession(PLAYER_SESSION_KEY, null); // 端末の記憶も消す
        setMyPlayer(null);
      }}
    />
  );
}

function PlayerLogin({ orgId, masterProtocols, playerDirectory, setPlayerDirectory, setMyPlayer }) {
  const [screen, setScreen] = useState("login"); // 'login' | 'register'
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState(null);
  const [checking, setChecking] = useState(false);
  // 自分の端末なら、次回から名前と暗証番号の入力を省く
  const [remember, setRemember] = useState(true);

  // この端末に保存された選手ログインがあれば、それで復帰する
  const savedLogin = readSession(PLAYER_SESSION_KEY);
  const hasSavedLogin = Boolean(savedLogin && savedLogin.orgId === orgId && savedLogin.id);
  const [restoring, setRestoring] = useState(hasSavedLogin);
  // 通信できずに復帰できなかったとき（保存は消さずに、もう一度試せるようにする）
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [restoreTry, setRestoreTry] = useState(0);

  useEffect(() => {
    const saved = readSession(PLAYER_SESSION_KEY);
    if (!saved || saved.orgId !== orgId || !saved.id) {
      setRestoring(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const rows = await sbSelect(
          "players",
          `?id=eq.${encodeURIComponent(saved.id)}&org_id=eq.${encodeURIComponent(orgId)}&select=${PLAYER_FIELDS}${PLAYER_EMBED_ORDER}`
        );
        if (cancelled) return;
        if (rows[0]) {
          writeSession(PLAYER_SESSION_KEY, saved); // 使うたびに保存期限を延ばす
          setMyPlayer(normalizePlayer(rows[0]));
          return; // この画面は閉じられる
        }
        writeSession(PLAYER_SESSION_KEY, null); // 選手が削除されている
      } catch {
        // 通信できないとき：ログインの保存は消さず、「もう一度試す」を出す
        if (!cancelled) setRestoreFailed(true);
        return;
      }
      if (!cancelled) setRestoring(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [orgId, restoreTry]);

  const handleForgetDevice = () => {
    writeSession(PLAYER_SESSION_KEY, null);
    setRestoreFailed(false);
    setRestoring(false);
  };

  const handleLogin = async () => {
    if (!nameKey(name) || pin.length !== 4) {
      setError("名前と、4桁の暗証番号を入力してください。");
      return;
    }
    setChecking(true);
    setError(null);
    try {
      // 照合はサーバーの中で行う（v60）
      const me = await sbRpc("player_login", { p_org_id: orgId, p_name: name, p_pin: pin });
      if (!me?.id) {
        setError("名前か暗証番号が違います。名前は、登録したときのものを入れてください。分からないときは指導者に聞いてください。");
        return;
      }
      const rows = await sbSelect(
        "players",
        `?id=eq.${encodeURIComponent(me.id)}&org_id=eq.${encodeURIComponent(orgId)}&select=${PLAYER_FIELDS}${PLAYER_EMBED_ORDER}`
      );
      rememberPlayer(orgId, me, remember);
      setMyPlayer(normalizePlayer(rows[0]));
    } catch (err) {
      setError(errText(err));
    } finally {
      setChecking(false);
    }
  };

  if (restoring) {
    return (
      <div className="max-w-sm mx-auto mt-16 bg-white rounded-2xl shadow-lg p-8 border border-slate-200 text-center">
        {restoreFailed ? (
          <>
            <p className="text-sm text-slate-600">
              通信できませんでした。電波のよいところで、もう一度お試しください。
            </p>
            <button
              onClick={() => {
                setRestoreFailed(false);
                setRestoreTry((n) => n + 1);
              }}
              className="mt-4 w-full py-3 rounded-lg bg-blue-600 text-white font-bold text-sm"
            >
              もう一度試す
            </button>
          </>
        ) : (
          <>
            <Loader2 className="animate-spin text-blue-600 mx-auto" size={26} />
            <p className="mt-4 text-sm text-slate-600">
              <span className="font-bold text-slate-800">{savedLogin?.name}</span> さんとして開いています
            </p>
          </>
        )}
        <button
          onClick={handleForgetDevice}
          className="mt-4 px-3 py-2 text-xs text-slate-400 hover:text-slate-600 underline"
        >
          別の人でログインする
        </button>
      </div>
    );
  }

  if (screen === "register") {
    return (
      <PlayerRegisterForm
        orgId={orgId}
        masterProtocols={masterProtocols}
        playerDirectory={playerDirectory}
        setPlayerDirectory={setPlayerDirectory}
        setMyPlayer={setMyPlayer}
        onCancel={() => setScreen("login")}
      />
    );
  }

  return (
    <div className="max-w-md mx-auto px-4 py-8">
      <div className="bg-white rounded-2xl border border-slate-200 p-6">
        <h2 className="font-bold text-lg text-slate-800 mb-5">選手のログイン</h2>
        <label className="block text-xs text-slate-500">
          名前
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="username"
            className={LOGIN_INPUT}
            data-testid="player-login-name"
          />
        </label>
        <label className="block text-xs text-slate-500">
          暗証番号（数字4桁）
          <input
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={4}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
            onKeyDown={(e) => isEnterKey(e) && !checking && handleLogin()}
            className={`${LOGIN_INPUT} tracking-[0.4em]`}
          />
        </label>
        <RememberCheck checked={remember} onChange={setRemember} />
        {error && <p className="text-red-600 text-sm mb-3">{error}</p>}
        <LoginSubmit busy={checking} onClick={handleLogin}>
          ログイン
        </LoginSubmit>
        <button onClick={() => setScreen("register")} className="w-full mt-3 min-h-[44px] text-sm text-blue-700 underline">
          はじめて使う方はこちら（新規登録）
        </button>
      </div>
    </div>
  );
}

// 選手のログインをこの端末に覚える（覚えないときは、前の人の記憶も消す）
function rememberPlayer(orgId, player, remember) {
  writeSession(PLAYER_SESSION_KEY, remember ? { orgId, id: player.id, name: player.name } : null);
  if (remember) writeLoginKind("player");
}

function PlayerRegisterForm({ orgId, masterProtocols, playerDirectory, setPlayerDirectory, setMyPlayer, onCancel }) {
  const [name, setName] = useState("");
  // v15.40：怪我をしていない選手も登録できる（"none"＝怪我なし。プロトコルなしで登録）
  const [protocolId, setProtocolId] = useState("");
  const [injuryDate, setInjuryDate] = useState("");
  const [pin, setPin] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  // 分類の分岐（プロトコル選択に応じて出す）
  const [bamic, setBamic] = useState("");
  const [muscle, setMuscle] = useState("");
  const [location, setLocation] = useState("");
  const [jiss, setJiss] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const selectedProtocol = masterProtocols.find((p) => p.id === protocolId) ?? null;
  const needsHamstring = selectedProtocol?.classificationScheme === "hamstring";
  const needsJiss = selectedProtocol?.classificationScheme === "jiss";

  // プロトコルを変えたら分類をリセット（前の選択が残らないように）
  useEffect(() => {
    setBamic("");
    setMuscle("");
    setLocation("");
    setJiss("");
  }, [protocolId]);

  const [remember, setRemember] = useState(true);
  const noInjury = protocolId === "none";
  const handleRegister = async () => {
    if (!name.trim()) return;
    if (playerDirectory.some((d) => nameKey(d.name) === nameKey(name))) {
      setError("この名前はもう登録されています。本人なら「戻る」からログインしてください。別の人なら、名前に学年などを付けてください。");
      return;
    }
    if (!protocolId) {
      setError("怪我の有無を選んでください");
      return;
    }
    if (needsHamstring && (!bamic || !muscle || !location)) {
      setError("BAMIC分類・損傷筋・部位をすべて選択してください");
      return;
    }
    if (pin.length !== 4) {
      setError("暗証番号は4桁の数字で設定してください");
      return;
    }
    if (pin !== pinConfirm) {
      setError("暗証番号（確認）が一致しません");
      return;
    }
    const initialChecklist = Array(
      noInjury ? 0 : masterProtocols.find((p) => p.id === protocolId)?.phases[0]?.conditions.length ?? 0
    ).fill(false);
    const payload = {
      id: `player-${Date.now()}`,
      org_id: orgId,
      name: name.trim(),
      protocol_id: noInjury ? null : protocolId,
      current_phase: 1,
      checklist: initialChecklist,
      sos: false,
      booked_slot_id: null,
      injury_date: noInjury ? null : injuryDate || null,
      bamic_grade: needsHamstring ? bamic : null,
      hamstring_muscle: needsHamstring ? muscle : null,
      hamstring_location: needsHamstring ? location : null,
      pin,
    };
    // JISS 分類（v49）。列がない DB に送らないよう、選んだときだけ入れる
    if (needsJiss && jiss) payload.jiss_grade = jiss;
    setSaving(true);
    setError(null);
    try {
      const [inserted] = await sbInsert("players", payload);
      // 要件②：フェーズ滞在履歴の記録を開始（Phase1に入った日時）
      if (!noInjury) {
        await sbInsert("phase_history", {
          player_id: inserted.id,
          protocol_id: protocolId,
          phase_number: 1,
          entered_at: new Date().toISOString(),
        });
      }
      setPlayerDirectory((prev) => [...prev, { id: inserted.id, name: inserted.name }]);
      rememberPlayer(orgId, inserted, remember);
      setMyPlayer(normalizePlayer({ ...inserted, reports: [], messages: [], treatments: [], phase_history: [] }));
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-md mx-auto px-4 py-8">
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
        <div className="flex items-center gap-2 mb-5">
          <Activity className="text-blue-600" size={22} />
          <h2 className="font-bold text-lg text-slate-800">はじめての登録</h2>
        </div>

        <label className="text-xs text-slate-500">名前</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例：鈴木 颯太"
          className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-1 mb-4 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />

        <label className="text-xs text-slate-500">いまの怪我</label>
        <select
          value={protocolId}
          onChange={(e) => setProtocolId(e.target.value)}
          className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-1 mb-4 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="">選んでください</option>
          <option value="none">怪我なし</option>
          {masterProtocols.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}（全{p.phaseCount}段階）
            </option>
          ))}
        </select>

        {needsHamstring && (
          <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 mb-4">
            <p className="text-xs font-bold text-blue-700 mb-1">損傷の分類</p>
            <p className="text-[10px] text-blue-600 mb-2">
              わかる範囲で。あとで指導者が入力できます。
            </p>
            <label className="text-[10px] text-slate-600">BAMIC分類</label>
            <select
              value={bamic}
              onChange={(e) => setBamic(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5 mb-2 bg-white"
            >
              <option value="">選択してください</option>
              {BAMIC_GRADES.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
            <label className="text-[10px] text-slate-600">損傷筋</label>
            <select
              value={muscle}
              onChange={(e) => setMuscle(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5 mb-2 bg-white"
            >
              <option value="">選択してください</option>
              {HAMSTRING_MUSCLES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
            <label className="text-[10px] text-slate-600">部位</label>
            <select
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5 bg-white"
            >
              <option value="">選択してください</option>
              {HAMSTRING_LOCATIONS.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
            <p className="text-[10px] text-slate-500 mt-2">
              {BAMIC_NOTES.a}／{BAMIC_NOTES.b}／{BAMIC_NOTES.c}
            </p>
          </div>
        )}

        {needsJiss && (
          <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 mb-4">
            <p className="text-xs font-bold text-blue-700 mb-1">損傷の分類</p>
            <p className="text-[10px] text-blue-600 mb-2">
              わかる範囲で。あとで指導者が入力できます。
            </p>
            <label className="text-[10px] text-slate-600">JISS分類</label>
            <select
              value={jiss}
              onChange={(e) => setJiss(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5 bg-white"
            >
              <option value="">選択してください</option>
              {JISS_GRADES.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
            </select>
            <p className="text-[10px] text-slate-500 mt-2">{JISS_NOTES.join("／")}</p>
          </div>
        )}

        {protocolId && !noInjury && (
          <>
            <label className="text-xs text-slate-500">受傷日</label>
            <input
              type="date"
              value={injuryDate}
              onChange={(e) => setInjuryDate(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-1 mb-4 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </>
        )}

        <label className="text-xs text-slate-500">暗証番号（数字4桁）</label>
        <input
          type="password"
          inputMode="numeric"
          maxLength={4}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
          placeholder="••••"
          className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-1 mb-3 tracking-[0.4em] text-center focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <label className="text-xs text-slate-500">暗証番号（確認）</label>
        <input
          type="password"
          inputMode="numeric"
          maxLength={4}
          value={pinConfirm}
          onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, "").slice(0, 4))}
          placeholder="••••"
          className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm mt-1 mb-5 tracking-[0.4em] text-center focus:outline-none focus:ring-2 focus:ring-blue-500"
        />

        <RememberCheck checked={remember} onChange={setRemember} />
        {error && <p className="text-xs text-red-500 mb-3">{error}</p>}

        <div className="flex gap-2">
          <button
            onClick={onCancel}
            className="flex-1 py-3 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 text-sm font-medium"
          >
            戻る
          </button>
          <button
            onClick={handleRegister}
            disabled={!name.trim() || saving}
            className="flex-1 py-3 rounded-lg bg-blue-600 text-white font-bold text-sm hover:bg-blue-700 disabled:bg-slate-300 flex items-center justify-center gap-2"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            {saving ? "登録中..." : "登録する"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------
// 選手の「使い方」タブ（イラスト付き）
//   初めてログインした端末では、最初にこのタブを開く。
//   イラストは画面の一部を簡略化して描いたもの（画像ファイルは使わない）。
// ------------------------------------------------------------------
const PLAYER_TAB_DEFS = [
  { key: "home", label: "ホーム", icon: Home },
  { key: "menu", label: "補助トレ", icon: Dumbbell },
  { key: "report", label: "日報", icon: Send },
  { key: "chat", label: "連絡・面談", icon: MessageCircle }, // チャットと、面談の申し込み
  { key: "guide", label: "使い方", icon: BookOpen },
  { key: "more", label: "その他", icon: MoreHorizontal },
];

// 画面下のタブを小さく描き、押す場所を示す
function GuideMiniNav({ active }) {
  return (
    <div className="grid grid-cols-6 bg-white rounded-lg border border-slate-200 mt-3" aria-hidden="true">
      {PLAYER_TAB_DEFS.map((t) => {
        const Icon = t.icon;
        const on = t.key === active;
        return (
          <div
            key={t.key}
            className={`relative flex flex-col items-center py-1.5 text-[9px] font-bold ${on ? "text-blue-600" : "text-slate-300"}`}
          >
            <Icon size={14} />
            {t.label}
            {on && <span className="absolute -top-1 left-1/2 -translate-x-1/2 w-2 h-2 rounded-full bg-orange-400 animate-ping" />}
          </div>
        );
      })}
    </div>
  );
}

function GuideCard({ n, title, tab, onGo, goLabel, children, art }) {
  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="bg-gradient-to-br from-blue-50 to-slate-50 px-5 pt-4 pb-3">{art}</div>
      <div className="p-5 pt-4">
        <p className="text-base font-bold text-slate-800 flex items-center gap-2">
          <span className="w-6 h-6 rounded-full bg-blue-600 text-white text-xs flex items-center justify-center shrink-0">
            {n}
          </span>
          {title}
        </p>
        <div className="text-sm text-slate-600 leading-relaxed mt-2 space-y-1">{children}</div>
        {tab && <GuideMiniNav active={tab} />}
        {onGo && (
          <button
            onClick={onGo}
            className="mt-3 w-full py-2.5 rounded-lg border border-blue-200 text-blue-700 text-sm font-bold hover:bg-blue-50 flex items-center justify-center gap-1"
          >
            {goLabel} <ArrowRight size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

function UsageGuideTab({ onGoTab, protocol, onReachEnd }) {
  // 一番下まで読んだら知らせる
  const endRef = React.useRef(null);
  useEffect(() => {
    const el = endRef.current;
    if (!el || !onReachEnd || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) onReachEnd();
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  // 「続ける種目」の説明は、その設定を持つプロトコルの選手にだけ出す
  const rule = protocol?.continueRule ?? null;
  const total = protocol ? phaseCountOf(protocol) : 0;
  let no = 0;
  return (
    <>
      <div className="bg-blue-600 text-white rounded-2xl p-5 shadow-sm">
        <p className="text-lg font-bold flex items-center gap-2">
          <BookOpen size={20} /> 使い方
        </p>
        <p className="text-sm text-blue-100 mt-1 leading-relaxed">
          毎日の日報と、段階ごとのチェックで、復帰までの道のりを指導者と共有します。
          画面の下のタブで切り替えます。
        </p>
      </div>

      <GuideCard
        n={++no}
        title="毎日、日報を送る"
        tab="report"
        onGo={() => onGoTab("report")}
        goLabel="日報を書く"
        art={
          <div className="space-y-2" aria-hidden="true">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>痛みの強さ</span>
              <span className="font-bold text-blue-600">3</span>
            </div>
            <div className="h-2 rounded-full bg-slate-200 relative">
              <div className="absolute inset-y-0 left-0 w-[30%] rounded-full bg-blue-500" />
              <div className="absolute top-1/2 left-[30%] -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-white border-2 border-blue-500" />
            </div>
            <div className="flex justify-between pt-1 text-lg">
              {MENTAL_FACES.map((f, i) => (
                <span key={i} className={i === 2 ? "rounded-full bg-blue-100 ring-2 ring-blue-400" : "opacity-50"}>
                  {f}
                </span>
              ))}
            </div>
            <div className="rounded-lg bg-blue-600 text-white text-[11px] font-bold text-center py-1.5 flex items-center justify-center gap-1">
              <Send size={11} /> 指導者に送信する
            </div>
          </div>
        }
      >
        <p>痛み・疲労・睡眠・気分を、スライダーと顔のボタンで選んで送信します。1分ほどで終わります。</p>
        <p>書きかけでアプリを閉じても、その日のうちなら続きから書けます。</p>
      </GuideCard>

      <GuideCard
        n={++no}
        title="困ったときは SOS"
        tab="report"
        art={
          <div className="rounded-lg border-2 border-red-400 bg-red-50 text-red-600 text-xs font-bold text-center py-2 flex items-center justify-center gap-1.5" aria-hidden="true">
            <AlertTriangle size={14} /> 指導者に連絡します
          </div>
        }
      >
        <p>強い不安や痛みがあるときは、日報の「指導者に連絡する（SOS）」をオンにして送信します。</p>
      </GuideCard>

      <GuideCard
        n={++no}
        title="GATE で段階を進める"
        tab="home"
        onGo={() => onGoTab("home")}
        goLabel="ホームを見る"
        art={
          <div className="space-y-1.5" aria-hidden="true">
            {["条件 1", "条件 2"].map((c, i) => (
              <div key={c} className="flex items-center gap-2 bg-white rounded-lg border border-slate-200 px-2.5 py-1.5">
                {i === 0 ? <CheckCircle2 size={14} className="text-green-600" /> : <Circle size={14} className="text-slate-300" />}
                <span className="text-[11px] text-slate-600 flex-1">{c}</span>
                <span className={`text-[10px] px-2 py-0.5 rounded-full border ${i === 0 ? "border-green-300 text-green-700 bg-green-50" : "border-green-300 text-green-700"}`}>
                  できた
                </span>
              </div>
            ))}
            <div className="rounded-lg bg-slate-800 text-white text-[11px] font-bold text-center py-1.5">
              確認して次のPHASEへ進む →
            </div>
          </div>
        }
      >
        <p>ホームには、いまの PHASE の条件（GATE）が並びます。できた項目は「できた」を押して記録します。</p>
        <p>全部そろったら、自分で「次のPHASEへ進む」を押します。自動では進みません。</p>
        <p>{GATE_ONLY_TEXT}</p>
      </GuideCard>

      <GuideCard
        n={++no}
        title="補助トレーニングを見る"
        tab="menu"
        onGo={() => onGoTab("menu")}
        goLabel="補助トレーニングを見る"
        art={
          <div className="space-y-1.5" aria-hidden="true">
            {["Heel Dig ISO", "Double-leg Hip Lift"].map((m) => (
              <div key={m} className="bg-white rounded-lg border border-slate-200 px-2.5 py-1.5">
                <p className="text-[11px] font-bold text-slate-700">{m}</p>
                <p className="text-[10px] text-slate-400">ステップ 1/3 ・ 10回×2set</p>
              </div>
            ))}
          </div>
        }
      >
        <p>いまの PHASE までに始まった種目が、全部表示されます（前の PHASE の種目も続けます）。</p>
        <p>体重や基準タイムを入れると、「+10%BW」「@82%」などが実際の重さ・タイムに換算されます。</p>
      </GuideCard>

      {rule && (
        <GuideCard
          n={++no}
          title={rule.title}
          tab="menu"
          art={
            <div aria-hidden="true">
              <div className="flex h-3 gap-px">
                {Array.from({ length: total }, (_, i) => (
                  <span key={i} className={`flex-1 bg-slate-300 ${i === 0 ? "rounded-l-full" : ""} ${i === total - 1 ? "rounded-r-full" : ""}`} />
                ))}
              </div>
              <p className="text-[10px] text-slate-500 mt-0.5 mb-1.5">PHASE 1 → {total}</p>
              <div className="flex h-3 gap-px">
                {Array.from({ length: total }, (_, i) => (
                  <span
                    key={i}
                    className={`flex-1 ${i + 1 < rule.fromPhase ? "bg-transparent" : "bg-emerald-500"} ${
                      i + 1 === rule.fromPhase ? "rounded-l-full" : ""
                    } ${i === total - 1 ? "rounded-r-full" : ""}`}
                  />
                ))}
              </div>
              <p className="text-[10px] font-bold text-emerald-700 mt-0.5">
                {rule.label}（PHASE {rule.fromPhase} から最後まで）
              </p>
            </div>
          }
        >
          <p>{rule.text}</p>
          <p>PHASE {rule.fromPhase} 以降、「補助トレ」の一番上に緑の枠でいつも表示されます。種目ごとの「ステップ」が、負荷を上げていく段階です。</p>
        </GuideCard>
      )}

      <GuideCard
        n={++no}
        title="指導者と連絡をとる"
        tab="chat"
        onGo={() => onGoTab("chat")}
        goLabel="連絡・面談を開く"
        art={
          <div className="space-y-1.5" aria-hidden="true">
            <div className="flex justify-end">
              <span className="bg-blue-600 text-white text-[11px] rounded-2xl px-3 py-1.5">フォームを見てください</span>
            </div>
            <div className="flex">
              <span className="bg-white border border-slate-200 text-slate-700 text-[11px] rounded-2xl px-3 py-1.5">
                <span className="block text-[9px] text-slate-400 font-bold">トレーナー</span>
                確認しました！
              </span>
            </div>
          </div>
        }
      >
        <p>「連絡・面談」タブのチャットで、メッセージや写真・動画を送れます。指導者から返信があると、タブに赤い数字が付きます。</p>
      </GuideCard>

      <GuideCard
        n={++no}
        title="面談の申し込み・予約"
        tab="chat"
        onGo={() => onGoTab("chat")}
        goLabel="連絡・面談を開く"
        art={
          <div className="bg-white rounded-lg border border-slate-200 px-3 py-2 flex items-center justify-between" aria-hidden="true">
            <span className="text-[11px] text-slate-600 flex items-center gap-1">
              <CalendarClock size={12} className="text-blue-600" /> 10/3（金）18:00
            </span>
            <span className="text-[10px] font-bold text-blue-600">この枠で予約</span>
          </div>
        }
      >
        <p>話を聞いてほしいときは「連絡・面談」タブの「面談を申し込む」から。指導者に通知が届きます。</p>
        <p>公開されている面談の枠があれば、ホームの「面談予約」から選べます。受傷から2週間たっても面談がまだのときは、ホームに案内が出ます。</p>
      </GuideCard>

      <GuideCard
        n={++no}
        title="通知をオンにする"
        tab="more"
        art={
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm px-3 py-2 flex items-center gap-2" aria-hidden="true">
            <img src="/icon-192.png" alt="" className="w-7 h-7 rounded-md" />
            <div>
              <p className="text-[11px] font-bold text-slate-700">RE:SPRINT</p>
              <p className="text-[11px] text-slate-500">指導者から新しいメッセージがあります</p>
            </div>
          </div>
        }
      >
        <p>指導者から返信が来たとき・面談が決まったときに、スマホに通知が届きます。最初に出る画面で「通知を受け取る」を押してください。</p>
        <p>通知には内容は表示されません。あとから「その他」タブで切り替えられます。</p>
      </GuideCard>

      <GuideCard
        n={++no}
        title="受傷日を登録する"
        tab="more"
        art={
          <div className="bg-white rounded-lg border border-slate-200 px-3 py-2 text-[11px] text-slate-600 flex items-center gap-1.5" aria-hidden="true">
            <CalendarDays size={12} className="text-blue-600" /> 受傷日 2026-09-10 ・ 受傷から19日
          </div>
        }
      >
        <p>「その他」で受傷日を登録すると、同じ受傷の先輩たちが最後の PHASE に入るまでの平均期間が表示されます。</p>
      </GuideCard>

      {/* ここまで読んだことを知るための目印。スマホのブラウザでは、ここで「ホーム画面に追加」の画面に切り替わる */}
      <div ref={endRef} className="h-px" aria-hidden="true" />
    </>
  );
}

function InjuryDateCard({ orgId, player, protocol, setMyPlayer }) {
  const [date, setDate] = useState(player.injuryDate || "");
  const [saving, setSaving] = useState(false);
  const [avg, setAvg] = useState(null);

  // 同じ受傷（プロトコル・BAMIC分類・損傷筋・部位が一致）のほかの選手が、最後の PHASE に入るまでの日数（v41）
  useEffect(() => {
    let active = true;
    setAvg(null);
    if (protocol) {
      sbRpc("same_injury_return_days", { p_player_id: player.id })
        .then((rows) => {
          if (active) setAvg((Array.isArray(rows) ? rows[0] : rows) || null);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [protocol?.id, orgId, player.id, player.bamicGrade, player.jissGrade, player.hamstringMuscle, player.hamstringLocation]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await sbUpdate("players", player.id, { injury_date: date || null });
      setMyPlayer((prev) => ({ ...prev, injuryDate: date || null }));
    } catch (err) {
      showMessage("保存できませんでした", { body: errText(err) });
    } finally {
      setSaving(false);
    }
  };

  const elapsed = daysSince(date);

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
        <CalendarDays size={16} className="text-blue-600" /> 受傷日
      </p>
      <div className="flex gap-2 mb-2">
        <input
          type="date"
          value={date || ""}
          onChange={(e) => setDate(e.target.value)}
          className="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 rounded-lg bg-slate-800 text-white text-sm font-medium hover:bg-slate-700 disabled:bg-slate-300"
        >
          {saving ? "保存中..." : "保存"}
        </button>
      </div>
      {elapsed !== null && <p className="text-xs text-slate-500">受傷から {elapsed} 日経過しています。</p>}
      {player.reinjuryDate && (
        <p className="text-xs text-amber-700 mt-1">
          再受傷日：{player.reinjuryDate}（再受傷から {daysSince(player.reinjuryDate)} 日）
        </p>
      )}
      {avg && avg.sample_size > 0 ? (
        <p className="text-xs text-blue-600 mt-2 flex items-start gap-1">
          <TrendingUp size={14} className="shrink-0 mt-0.5" />
          {avg.sample_size < 3 && "（件数が少ないため参考値）"}
          同じ受傷{(classificationLabel(player) || jissLabel(player)) ? `（${classificationLabel(player) || jissLabel(player)}）` : ""}の{avg.sample_size}人が PHASE {phaseCountOf(protocol)} に入るまでの平均は、受傷から約
          {Math.round((Number(avg.avg_days) / 7) * 10) / 10}週間（{Number(avg.avg_days)}日・{avg.min_days}〜{avg.max_days}日）でした。
        </p>
      ) : (
        <p className="text-xs text-slate-400 mt-2">
          同じ受傷の選手の記録は、まだありません。
        </p>
      )}
    </div>
  );
}

// ---------- 同じ受傷の選手と PHASE ごとの比較（v40） ----------
//   同じ受傷＝同じプロトコル（疾患名）・BAMIC分類・損傷筋・部位。本人・デモの選手は数えない（DB の関数 same_injury_phase_compare）。
//   PHASE ごとの日数と、各基準を最初に満たした日（受傷から何日目か）を、事実として並べるだけ。
//   関数がない DB・比べる記録がないときはカードを出さない。
function latestStaysByPhase(phaseHistory) {
  const map = {};
  (phaseHistory || []).forEach((h) => {
    if (!h.enteredAt) return;
    const cur = map[h.phaseNumber];
    if (!cur || new Date(h.enteredAt) > new Date(cur.enteredAt)) map[h.phaseNumber] = h;
  });
  return map;
}
function dayDiff(fromDate, toDate) {
  // 日付どうしの差（日）。時刻は見ない
  const a = new Date(`${String(fromDate).slice(0, 10)}T00:00:00`);
  const b = new Date(toDate);
  const bd = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((bd - a) / 86400000);
}
function stayBaseDate(player, stay) {
  const re = player.reinjuryDate;
  if (re && stay?.enteredAt && String(re).slice(0, 10) <= toLocalDate(new Date(stay.enteredAt))) return re;
  return player.injuryDate || null;
}
function toLocalDate(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function peerText(s, verb = "") {
  if (!s) return null;
  const few = s.sample_size < 3 ? "・参考値" : "";
  if (s.injury_sample_size > 0 && s.avg_from_injury !== null) {
    return `平均 受傷${Number(s.avg_from_injury)}日目${verb}（${s.min_from_injury}〜${s.max_from_injury}・${s.injury_sample_size}人${few}）`;
  }
  return `平均 PHASE開始から${Number(s.avg_days)}日（${s.min_days}〜${s.max_days}・${s.sample_size}人${few}）`;
}

function SameInjuryPhaseComparison({ player, protocol }) {
  const [rows, setRows] = useState(null); // null＝読み込み中または使えない
  const [ownChecks, setOwnChecks] = useState([]);
  const [open, setOpen] = useState(null); // 開いている PHASE

  const classLabel = classificationLabel(player) || jissLabel(player);
  const ready = Boolean(protocol) && classificationReady(player, protocol);

  useEffect(() => {
    let active = true;
    setRows(null);
    if (!ready) return;
    sbRpc("same_injury_phase_compare", { p_player_id: player.id })
      .then((r) => {
        if (active) setRows(Array.isArray(r) ? r : []);
      })
      .catch(() => {
        if (active) setRows([]);
      });
    sbSelect(
      "gate_item_checks",
      `?player_id=eq.${encodeURIComponent(player.id)}&result=eq.true&select=phase_number,item_index,created_at&order=created_at.asc`
    )
      .then((r) => {
        if (active) setOwnChecks(r || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [player.id, ready, player.bamicGrade, player.jissGrade, player.hamstringMuscle, player.hamstringLocation, player.protocolId]);

  if (!ready || !rows || rows.length === 0) return null;

  const stays = latestStaysByPhase(player.phaseHistory);
  const phaseStat = (n) => rows.find((r) => r.phase_number === n && r.item_index === null);
  const itemStat = (n, i) => rows.find((r) => r.phase_number === n && r.item_index === i);
  const shownPhases = phaseRange(protocol).filter((n) => rows.some((r) => r.phase_number === n));
  const maxDays = Math.max(
    1,
    ...shownPhases.map((n) => {
      const st = stays[n];
      const own = st ? Math.max(0, Math.round(((st.leftAt ? new Date(st.leftAt) : new Date()) - new Date(st.enteredAt)) / 86400000)) : 0;
      return Math.max(own, Number(phaseStat(n)?.avg_days || 0));
    })
  );

  // 自分がその滞在の中で最初に満たした日（受傷から何日目か）
  const ownItemDay = (n, i) => {
    const st = stays[n];
    if (!st) return null;
    const hit = ownChecks.find(
      (c) =>
        c.phase_number === n &&
        c.item_index === i &&
        new Date(c.created_at) >= new Date(st.enteredAt) &&
        (!st.leftAt || new Date(c.created_at) <= new Date(st.leftAt))
    );
    if (!hit) return null;
    const base = stayBaseDate(player, st);
    return base ? `受傷${dayDiff(base, hit.created_at)}日目` : "記録あり";
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 flex items-center gap-1.5">
        <Layers size={16} className="text-blue-600" /> 同じ受傷の選手と PHASE ごとの比較
      </p>
      <p className="text-[11px] text-slate-500 mt-0.5 mb-3">
        {protocol.name}
        {classLabel ? `／${classLabel}` : ""}
      </p>
      <div className="space-y-2">
        {shownPhases.map((n) => {
          const st = stays[n];
          const s = phaseStat(n);
          const ownDays = st
            ? Math.max(0, Math.round(((st.leftAt ? new Date(st.leftAt) : new Date()) - new Date(st.enteredAt)) / 86400000))
            : null;
          const base = st ? stayBaseDate(player, st) : null;
          const ownText = !st
            ? "まだ"
            : st.leftAt
            ? `${base ? `受傷${dayDiff(base, st.leftAt)}日目に通過` : "通過"}（${ownDays}日）`
            : `いまの PHASE（${ownDays}日目）`;
          const conditions = protocol.phases?.[n - 1]?.conditions || [];
          const isOpen = open === n;
          return (
            <div key={n} className="border border-slate-100 rounded-xl">
              <button
                onClick={() => setOpen(isOpen ? null : n)}
                className="w-full text-left px-3 py-2"
                aria-expanded={isOpen}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={`text-xs font-bold ${PHASE_TEXT_COLORS[n]}`}>
                    PHASE {n}
                    {protocol.phases?.[n - 1]?.title ? `：${protocol.phases[n - 1].title}` : ""}
                  </span>
                  {isOpen ? (
                    <ChevronUp size={14} className="text-slate-400 shrink-0" />
                  ) : (
                    <ChevronDown size={14} className="text-slate-400 shrink-0" />
                  )}
                </div>
                <p className="text-[11px] text-slate-600 mt-1">あなた：{ownText}</p>
                <p className="text-[11px] text-slate-500">同じ受傷：{s ? peerText(s, "に通過") : "まだ通過した選手はいません"}</p>
                <div className="space-y-1 mt-1.5">
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full ${PHASE_BG_COLORS[n]}`}
                      style={{ width: `${ownDays !== null ? Math.min(100, (ownDays / maxDays) * 100) : 0}%` }}
                    />
                  </div>
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-slate-400"
                      style={{ width: `${s ? Math.min(100, (Number(s.avg_days) / maxDays) * 100) : 0}%` }}
                    />
                  </div>
                </div>
              </button>
              {isOpen && conditions.length > 0 && (
                <ul className="px-3 pb-3 space-y-2 border-t border-slate-100 pt-2">
                  {conditions.map((c, i) => {
                    const is = itemStat(n, i);
                    const mine = ownItemDay(n, i);
                    return (
                      <li key={i} className="text-[11px]">
                        <p className="text-slate-700">{c}</p>
                        <p className="text-slate-600">あなた：{mine ?? "まだ"}</p>
                        <p className="text-slate-500">同じ受傷：{is ? peerText(is) : "記録なし"}</p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex gap-4 mt-3 text-[10px] text-slate-400">
        <span className="flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-blue-500 inline-block" /> あなたの日数（上段）
        </span>
        <span className="flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-slate-400 inline-block" /> 同じ受傷の平均（下段）
        </span>
      </div>
      <p className="text-[10px] text-slate-400 mt-2 leading-relaxed">{DISCLAIMER_MAIN}</p>
    </div>
  );
}

// 「全体復帰まであと」（v15.32〜。作者の指示）：同じ受傷（プロトコル・BAMIC分類・損傷筋・部位が一致）のほかの選手が、
//   いまの PHASE に入ってから最後の PHASE に入るまでにかかった日数の平均から、いまの PHASE にいる日数を引く（DB の same_injury_remaining_days）。
//   同じ受傷の記録がなければ数字は出さない（プロトコルの週数を割った数字は使わない）。
function RemainingToReturn({ player, protocol }) {
  const [stat, setStat] = useState(undefined); // undefined＝読み込み中、null＝記録なし
  const last = phaseCountOf(protocol);
  const atLast = player.currentPhase >= last;
  useEffect(() => {
    let active = true;
    setStat(undefined);
    if (!protocol || atLast) return;
    sbRpc("same_injury_remaining_days", { p_player_id: player.id })
      .then((rows) => {
        const r = Array.isArray(rows) ? rows[0] : rows;
        if (active) setStat(r && r.sample_size > 0 && r.phase_number === player.currentPhase ? r : null);
      })
      .catch(() => {
        if (active) setStat(null);
      });
    return () => {
      active = false;
    };
  }, [player.id, player.currentPhase, protocol?.id, atLast, player.bamicGrade, player.jissGrade, player.hamstringMuscle, player.hamstringLocation]);

  if (atLast) return <p className="text-2xl font-extrabold text-slate-800 mb-1">PHASE {last} に到達しています</p>;
  if (stat === undefined) return <p className="text-sm text-slate-400 mb-1">読み込み中...</p>;
  if (!stat) {
    return (
      <p className="text-sm text-slate-500 mb-1">
        同じ受傷の選手の記録がまだないため、PHASE {last} までの目安は出せません。
      </p>
    );
  }
  // いまの PHASE に入ってからの日数（いちばん新しい滞在）
  const stay = latestStaysByPhase(player.phaseHistory)[player.currentPhase];
  const inPhase = stay ? Math.max(0, dayDiff(toLocalDate(new Date(stay.enteredAt)), new Date())) : 0;
  const avg = Number(stat.avg_days);
  const rest = Math.max(0, Math.round(avg - inPhase));
  return (
    <>
      <p className="text-2xl font-extrabold text-slate-800 mb-1">
        全体復帰（PHASE {last}）まであと約 {rest} 日
        {rest >= 14 && <span className="text-sm font-bold text-slate-500 ml-1">（約{Math.round(rest / 7)}週間）</span>}
      </p>
      <p className="text-[11px] text-slate-500 mb-1">
        同じ受傷{(classificationLabel(player) || jissLabel(player)) ? `（${classificationLabel(player) || jissLabel(player)}）` : ""}の{stat.sample_size}人は、PHASE{" "}
        {player.currentPhase} から PHASE {last} まで平均 {avg}日（{stat.min_days}〜{stat.max_days}日）
        {stat.sample_size < 3 ? "・件数が少ないため参考値" : ""}
      </p>
    </>
  );
}

// ============================================================
// 毎日のコンディション記録（v15.40〜。2026-12-05 作者の依頼）
//   全員が1画面・30秒で出せるように、ボタンと短いスライダーだけにする。
//   怪我をしている選手には、これまでの怪我用の項目（患部の痛み・今日の状態・恐怖心など）を同じ画面の下に出す。
//   指導者が代わりに入力するときは mode="staff"（誰が入力したかを日報に残す）。
//   基準に当たったかどうかは DB が記録し、指導者にだけ見せる（選手の画面には出さない）。
// ============================================================
function Stepper({ value, onChange, step, min, max, format, label, testId }) {
  const clamp = (v) => Math.min(max, Math.max(min, Math.round(v * 10) / 10));
  return (
    <div className="flex items-center gap-1" data-testid={testId}>
      <button
        type="button"
        onClick={() => onChange(clamp((value ?? min) - step))}
        className="w-10 h-10 rounded-full border border-slate-300 flex items-center justify-center text-slate-600 active:bg-slate-100"
        aria-label={`${label}を減らす`}
      >
        <Minus size={16} />
      </button>
      <span className="min-w-[64px] text-center text-sm font-bold text-slate-800">{value === null || value === undefined ? "—" : format(value)}</span>
      <button
        type="button"
        onClick={() => onChange(clamp((value ?? min) + step))}
        className="w-10 h-10 rounded-full border border-slate-300 flex items-center justify-center text-slate-600 active:bg-slate-100"
        aria-label={`${label}を増やす`}
      >
        <Plus size={16} />
      </button>
    </div>
  );
}

function MiniSlider({ label, value, onChange, max = 10, testId }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-20 shrink-0 text-xs text-slate-500">{label}</span>
      <input
        type="range"
        min={0}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="flex-1 accent-blue-600"
        aria-label={label}
        data-testid={testId}
      />
      <span className="w-6 text-right text-sm font-bold text-blue-600">{value}</span>
    </div>
  );
}

// 体の図：部位をタップして選ぶ（複数可）。選んだ部位ごとに強さ（1〜10）
function BodyMap({ sites, onChange }) {
  const [view, setView] = useState("front");
  const toggle = (id) => {
    const next = { ...sites };
    if (next[id]) delete next[id];
    else next[id] = 3;
    onChange(next);
  };
  const chosen = Object.keys(sites);
  return (
    <div data-testid="body-map">
      <div className="flex gap-1 bg-slate-100 rounded-full p-1 w-fit mx-auto mb-2">
        {[
          ["front", "正面"],
          ["back", "背面"],
        ].map(([k, l]) => (
          <button
            key={k}
            type="button"
            onClick={() => setView(k)}
            className={`px-4 py-1.5 rounded-full text-xs font-bold ${view === k ? "bg-white text-blue-700 shadow-sm" : "text-slate-500"}`}
          >
            {l}
          </button>
        ))}
      </div>
      <svg viewBox="0 0 200 364" className="w-40 mx-auto block select-none" role="group" aria-label={view === "front" ? "体の図（正面）" : "体の図（背面）"}>
        {BODY_SITES.filter((s) => s.view === view).map((s) => {
          const v = sites[s.id];
          return (
            <rect
              key={`${view}-${s.id}`}
              x={s.x}
              y={s.y}
              width={s.w}
              height={s.h}
              rx={s.id === "head" ? 18 : 6}
              onClick={() => toggle(s.id)}
              className="cursor-pointer"
              fill={v ? `rgba(220, 38, 38, ${0.25 + v * 0.07})` : "#e2e8f0"}
              stroke={v ? "#b91c1c" : "#94a3b8"}
              strokeWidth="1"
              data-site={s.id}
            >
              <title>{s.label}</title>
            </rect>
          );
        })}
        <text x="10" y="356" fontSize="10" fill="#94a3b8">{view === "front" ? "右" : "左"}</text>
        <text x="182" y="356" fontSize="10" fill="#94a3b8">{view === "front" ? "左" : "右"}</text>
      </svg>
      {chosen.length > 0 && (
        <div className="mt-2 space-y-1.5">
          {chosen.map((id) => (
            <div key={id} className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-xs font-bold text-red-700">{siteLabel(id)}</span>
              <input
                type="range"
                min={1}
                max={10}
                value={sites[id]}
                onChange={(e) => onChange({ ...sites, [id]: Number(e.target.value) })}
                className="flex-1 accent-red-600"
                aria-label={`${siteLabel(id)}の痛みの強さ`}
              />
              <span className="w-5 text-right text-sm font-bold text-red-600">{sites[id]}</span>
              <button type="button" onClick={() => toggle(id)} className="p-1.5 text-slate-400" aria-label={`${siteLabel(id)}を外す`}>
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DailyRecordForm({ orgId, player, protocol, mode = "self", onSaved, onSos }) {
  const settings = useConditionSettings();
  const items = settings.items;
  const injured = isInjured(player);
  const staffRole = useStaffRole();
  const isSelf = mode === "self";
  // 書きかけ（本人の入力だけ。その日のうちなら読み込み直しても残す）。形は v15.39 までと同じ名前を使う
  const draftKey = isSelf ? `resprint.draft.report.${player.id}` : null;
  const [draft0] = useState(() => {
    if (!draftKey) return {};
    const d = readDraft(draftKey);
    return d && d.date === todayStr() ? d : {};
  });
  // 書きかけがなければ、前回送った日報の値から始める（v15.38〜）
  const [prev0] = useState(() => {
    const r = latestReport(player);
    if (!r || draft0.date) return null;
    const num = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? undefined : Number(v));
    return {
      date: r.date,
      vas: num(r.vas),
      fatigue: num(r.fatigue),
      sleepQuality: num(r.sleepQuality),
      mental: num(r.mental),
      fearLevel: num(r.fear),
      rpe: num(r.rpe),
      sleepHours: num(r.sleepHours),
      practiceMinutes: num(r.practiceMinutes),
      sessionRpe: num(r.sessionRpe),
    };
  });
  const start = { ...(prev0 || {}), ...draft0 };
  const [condition, setCondition] = useState(draft0.condition ?? null);
  const [vas, setVas] = useState(start.vas ?? 3);
  const [fatigue, setFatigue] = useState(start.fatigue ?? 3);
  const [sleepQuality, setSleepQuality] = useState(start.sleepQuality ?? 7);
  const [sleepHours, setSleepHours] = useState(start.sleepHours ?? 7);
  const [mental, setMental] = useState(start.mental ?? 3);
  const [practiceMinutes, setPracticeMinutes] = useState(start.practiceMinutes ?? 90);
  const [sessionRpe, setSessionRpe] = useState(start.sessionRpe ?? 5);
  const [painSites, setPainSites] = useState(draft0.painSites ?? {});
  const [painOpen, setPainOpen] = useState(draft0.painOpen ?? Object.keys(draft0.painSites || {}).length > 0);
  const [honne, setHonne] = useState(draft0.honne ?? "");
  const [stamp, setStamp] = useState(draft0.stamp ?? null);
  // 怪我用（これまでと同じ）
  const [selfCompensation, setSelfCompensation] = useState(draft0.selfCompensation ?? false);
  const [selfSevereSymptom, setSelfSevereSymptom] = useState(draft0.selfSevereSymptom ?? false);
  const [fearLevel, setFearLevel] = useState(start.fearLevel ?? 0);
  const [slippingContact, setSlippingContact] = useState(draft0.slippingContact ?? false);
  const [rpe, setRpe] = useState(start.rpe ?? 70);
  const [reportMedia, setReportMedia] = useState(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [submitted, setSubmitted] = useState(null);
  const touched = React.useRef(false);
  useEffect(() => {
    if (!draftKey) return;
    if (!touched.current) {
      touched.current = true;
      return;
    }
    writeDraft(draftKey, {
      date: todayStr(),
      condition, vas, fatigue, sleepQuality, sleepHours, mental, practiceMinutes, sessionRpe,
      painSites, painOpen, honne, stamp, selfCompensation, selfSevereSymptom, fearLevel, slippingContact, rpe,
    });
  }, [condition, vas, fatigue, sleepQuality, sleepHours, mental, practiceMinutes, sessionRpe, painSites, painOpen, honne, stamp,
      selfCompensation, selfSevereSymptom, fearLevel, slippingContact, rpe]);

  const handleSubmit = async () => {
    setError(null);
    if (items.condition && !condition) {
      setError("体調の「良い」か「悪い」を選んでください");
      return;
    }
    setSending(true);
    const prevVas = player.reports.length ? player.reports[player.reports.length - 1].vas : null;
    const sitesToSave = items.pain && painOpen ? painSites : {};
    const vasValue = injured ? vas : items.pain ? painMaxOf(sitesToSave) : 0;
    const practicing = items.practice_minutes && practiceMinutes > 0;
    const row = {
      player_id: player.id,
      date: todayStr(),
      vas: vasValue,
      mental: items.mental ? mental : 3,
      honne: items.honne ? honne.trim() : "",
      fatigue: items.fatigue ? fatigue : null,
      sleep_quality: items.sleep_quality ? sleepQuality : null,
      sleep_hours: items.sleep_hours ? sleepHours : null,
      practice_minutes: items.practice_minutes ? practiceMinutes : null,
      session_rpe: items.rpe && (practicing || !items.practice_minutes) ? sessionRpe : null,
      condition: items.condition ? condition : null,
      stamp: items.honne ? stamp : null,
      entered_by: isSelf ? "self" : "staff",
      entered_by_role: isSelf ? null : staffRole,
      self_compensation: injured ? selfCompensation : null,
      self_severe_symptom: injured ? selfSevereSymptom : null,
      fear_level: injured && player.currentPhase >= 5 ? fearLevel : null,
      slipping_contact: injured && player.currentPhase >= 6 ? slippingContact : null,
      rpe: injured && player.currentPhase >= 7 ? rpe : null,
      attachment_id: reportMedia?.id ?? null,
    };
    try {
      const [inserted] = await sbInsert("reports", row);
      const entries = Object.entries(sitesToSave);
      if (inserted?.id && entries.length) {
        await sbInsert(
          "report_pain_sites",
          entries.map(([site, intensity]) => ({ report_id: inserted.id, player_id: player.id, site, intensity }))
        );
      }
      const newReport = {
        ...normalizePlayer({ id: player.id, reports: [{ ...row, ...(inserted || {}), report_pain_sites: entries.map(([site, intensity]) => ({ site, intensity })) }] }).reports[0],
      };
      onSaved?.(newReport);
      if (injured && isSelf) {
        setSubmitted({ vas: vasValue, prevVas, compensation: selfCompensation, severeSymptom: selfSevereSymptom });
      } else {
        setSubmitted({ done: true });
      }
      if (draftKey) writeDraft(draftKey, null);
      setHonne("");
      setStamp(null);
      setSelfCompensation(false);
      setSelfSevereSymptom(false);
      setReportMedia(null);
    } catch (err) {
      setError(errText(err));
    } finally {
      setSending(false);
    }
  };

  const sectionCls = "py-3 border-t border-slate-100";
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm" data-testid="daily-record-form">
      <div className="flex items-center justify-between gap-2 mb-1">
        <p className="text-sm font-bold text-slate-700">{isSelf ? "今日のコンディション" : `${player.name} の今日の記録（代わりに入力）`}</p>
        {isSelf && onSos && (
          <button
            type="button"
            onClick={onSos}
            className={`shrink-0 flex items-center gap-1 px-3 py-2 rounded-full text-xs font-bold border-2 ${
              player.sos ? "border-red-500 bg-red-50 text-red-600" : "border-red-300 text-red-600"
            }`}
            data-testid="sos-button"
          >
            <AlertTriangle size={14} /> {player.sos ? "SOS 送信済み" : "SOS"}
          </button>
        )}
      </div>
      {prev0 && prev0.date && (
        <p className="text-[11px] text-slate-500 mb-1" data-testid="report-prefill-note">
          前回（{Number(prev0.date.slice(5, 7))}/{Number(prev0.date.slice(8, 10))}）の値から始めています。
        </p>
      )}

      {items.condition && (
        <div className="py-2 grid grid-cols-2 gap-2" data-testid="condition-buttons">
          <button
            type="button"
            onClick={() => setCondition("good")}
            className={`py-3 rounded-xl text-sm font-bold border-2 flex items-center justify-center gap-1.5 ${
              condition === "good" ? "border-green-500 bg-green-50 text-green-700" : "border-slate-200 text-slate-500"
            }`}
          >
            <ThumbsUp size={16} /> 体調 良い
          </button>
          <button
            type="button"
            onClick={() => setCondition("bad")}
            className={`py-3 rounded-xl text-sm font-bold border-2 flex items-center justify-center gap-1.5 ${
              condition === "bad" ? "border-amber-500 bg-amber-50 text-amber-700" : "border-slate-200 text-slate-500"
            }`}
          >
            <ThumbsDown size={16} /> 体調 悪い
          </button>
        </div>
      )}

      {(items.fatigue || items.sleep_quality || items.sleep_hours) && (
        <div className={`${sectionCls} space-y-2.5`}>
          {items.fatigue && <MiniSlider label="疲労" value={fatigue} onChange={setFatigue} testId="fatigue" />}
          {items.sleep_hours && (
            <div className="flex items-center gap-3">
              <span className="w-20 shrink-0 text-xs text-slate-500 flex items-center gap-1"><Moon size={12} /> 睡眠時間</span>
              <Stepper value={sleepHours} onChange={setSleepHours} step={0.5} min={0} max={14} format={(v) => `${v} 時間`} label="睡眠時間" testId="sleep-hours" />
            </div>
          )}
          {items.sleep_quality && <MiniSlider label="睡眠の質" value={sleepQuality} onChange={setSleepQuality} testId="sleep-quality" />}
        </div>
      )}

      {items.mental && (
        <div className={sectionCls}>
          <div className="flex items-center gap-3">
            <span className="w-20 shrink-0 text-xs text-slate-500">気分</span>
            <div className="flex-1 flex justify-between">
              {MENTAL_FACES.map((face, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setMental(i + 1)}
                  className={`w-10 h-10 rounded-full text-xl flex items-center justify-center border-2 ${
                    mental === i + 1 ? "border-blue-500 bg-blue-50" : "border-transparent bg-slate-50"
                  }`}
                  aria-label={`気分 ${i + 1}`}
                >
                  {face}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {(items.practice_minutes || items.rpe) && (
        <div className={`${sectionCls} space-y-2.5`}>
          {items.practice_minutes && (
            <div className="flex items-center gap-3">
              <span className="w-20 shrink-0 text-xs text-slate-500 flex items-center gap-1"><Clock size={12} /> 練習時間</span>
              <Stepper value={practiceMinutes} onChange={setPracticeMinutes} step={15} min={0} max={480}
                format={(v) => (v === 0 ? "休み" : `${v} 分`)} label="練習時間" testId="practice-minutes" />
            </div>
          )}
          {items.rpe && (!items.practice_minutes || practiceMinutes > 0) && (
            <MiniSlider label="きつさ(RPE)" value={sessionRpe} onChange={setSessionRpe} testId="session-rpe" />
          )}
        </div>
      )}

      {injured && (
        <div className={sectionCls}>
          <MiniSlider label="患部の痛み" value={vas} onChange={setVas} testId="vas" />
          <p className="text-[11px] text-slate-500 mt-1 ml-[92px]">
            {VAS_ANCHORS.filter((a) => a.v <= vas).slice(-1)[0]?.label}
          </p>
        </div>
      )}

      {items.pain && (
        <div className={sectionCls} data-testid="pain-section">
          <div className="flex items-center gap-3">
            <span className="w-20 shrink-0 text-xs text-slate-500">{injured ? "ほかの痛み" : "痛み"}</span>
            <div className="flex-1 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPainOpen(false)}
                className={`py-2 rounded-lg text-xs font-bold border-2 ${!painOpen ? "border-blue-500 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-500"}`}
              >
                なし
              </button>
              <button
                type="button"
                onClick={() => setPainOpen(true)}
                className={`py-2 rounded-lg text-xs font-bold border-2 ${painOpen ? "border-red-500 bg-red-50 text-red-700" : "border-slate-200 text-slate-500"}`}
              >
                あり
              </button>
            </div>
          </div>
          {painOpen && (
            <div className="mt-3">
              <BodyMap sites={painSites} onChange={setPainSites} />
            </div>
          )}
        </div>
      )}

      {injured && (
        <div className={`${sectionCls} space-y-1`}>
          <label className="flex items-start gap-3 text-sm text-slate-700 py-1.5">
            <input type="checkbox" checked={selfSevereSymptom} onChange={(e) => setSelfSevereSymptom(e.target.checked)} className="mt-0.5 w-5 h-5 shrink-0 accent-blue-600" />
            歩行が困難な鋭い痛みがある
          </label>
          <label className="flex items-start gap-3 text-sm text-slate-700 py-1.5">
            <input type="checkbox" checked={selfCompensation} onChange={(e) => setSelfCompensation(e.target.checked)} className="mt-0.5 w-5 h-5 shrink-0 accent-blue-600" />
            かばう動き（代償動作）が出ている
          </label>
          {player.currentPhase >= 5 && <MiniSlider label="恐怖心" value={fearLevel} onChange={setFearLevel} />}
          {player.currentPhase >= 6 && (
            <label className="flex items-start gap-3 text-sm text-slate-700 py-1.5">
              <input type="checkbox" checked={slippingContact} onChange={(e) => setSlippingContact(e.target.checked)} className="mt-0.5 w-5 h-5 shrink-0 accent-blue-600" />
              抜ける接地が出た
            </label>
          )}
          {player.currentPhase >= 7 && (
            <div className="flex items-center gap-3">
              <span className="w-20 shrink-0 text-xs text-slate-500">主観的努力度</span>
              <input type="range" min={0} max={100} step={5} value={rpe} onChange={(e) => setRpe(Number(e.target.value))} className="flex-1 accent-blue-600" aria-label="主観的努力度" />
              <span className="w-8 text-right text-sm font-bold text-blue-600">{rpe}</span>
            </div>
          )}
        </div>
      )}

      {items.honne && (
        <div className={sectionCls}>
          <textarea
            value={honne}
            onChange={(e) => setHonne(e.target.value)}
            rows={2}
            placeholder={isSelf ? "練習日誌：やったこと・感じたこと（なくても送れます）" : "メモ"}
            aria-label="練習日誌"
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <div className="flex flex-wrap gap-1.5 mt-2" data-testid="stamps">
            {STAMPS.map((st) => (
              <button
                key={st.key}
                type="button"
                onClick={() => setStamp(stamp === st.key ? null : st.key)}
                className={`px-3 py-1.5 rounded-full text-xs font-bold border ${
                  stamp === st.key ? "border-blue-500 bg-blue-600 text-white" : "border-slate-200 text-slate-500"
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {isSelf && injured && (
        <div className="py-2 border-t border-slate-100 flex items-center justify-between">
          <p className="text-xs text-slate-500">写真・動画</p>
          <MediaUploadButton playerId={player.id} orgId={orgId} context="report" contextId={todayStr()} onUploaded={(m) => setReportMedia(m)} />
        </div>
      )}
      {reportMedia && (
        <div className="mb-2">
          <AttachmentPreview url={reportMedia.url} kind={reportMedia.kind} />
          <button onClick={() => setReportMedia(null)} className="text-xs text-slate-400 underline mt-1 py-2">取り消す</button>
        </div>
      )}

      {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
      <div className={isSelf ? "sticky bottom-[76px] lg:bottom-0 z-10 -mx-5 px-5 pt-2 pb-1 bg-white/95" : ""}>
      <button
        onClick={handleSubmit}
        disabled={sending}
        className="w-full mt-2 flex items-center justify-center gap-2 py-3 rounded-lg bg-blue-600 text-white font-bold text-sm hover:bg-blue-700 disabled:bg-slate-300"
        data-testid="daily-submit"
      >
        {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
        {sending ? "送信中..." : isSelf ? "送信する" : "代わりに記録する"}
      </button>
      </div>
      {submitted && (
        <div className="mt-4 pt-4 border-t border-slate-200">
          {submitted.done ? (
            <p className="text-sm font-bold text-green-700 flex items-center gap-1.5" data-testid="daily-sent">
              <CheckCircle2 size={16} /> {isSelf ? "送信しました" : "記録しました"}
            </p>
          ) : (
            <CriteriaResult report={submitted} />
          )}
        </div>
      )}
    </div>
  );
}

function PlayerPersonalDashboard({ orgId, player, protocol, setMyPlayer, slots, setSlots, phaseMenus, onLogout }) {
  // 画面下のタブ：'home' | 'menu' | 'report' | 'chat' | 'guide' | 'more'
  // 更新などで読み込み直しても同じタブに戻れるよう、このタブの間だけ覚えておく
  // この端末で初めてこの選手としてログインしたときは「使い方」を開く
  const TAB_KEY = "resprint.playerTab";
  const guideSeenKey = `resprint.guideSeen.${player.id}`;
  // 初めてこの選手として開いたか（この画面を開いている間は変わらない）
  const [firstVisit] = useState(() => readDraft(guideSeenKey) === null);
  // 使い方を一番下まで読んだか／「今回だけブラウザで使う」を選んだか
  const [guideRead, setGuideRead] = useState(false);
  const [installSkip, setInstallSkip] = useState(() => installSkipped());
  useEffect(() => {
    if (firstVisit) writeDraft(guideSeenKey, 1);
  }, []);
  // 怪我の記録（プロトコル）がない選手：メニュー・PHASE・GATE は出さず、毎日の記録が中心
  const hasProtocol = !!(player.protocolId && protocol);
  const [tab, setTab] = useState(() => {
    if (firstVisit) return "guide";
    try {
      const t = window.sessionStorage.getItem(TAB_KEY);
      return PLAYER_TAB_DEFS.some((d) => d.key === t) && (hasProtocol || t !== "menu") ? t : "home";
    } catch {
      return "home";
    }
  });
  const changeTab = (t) => {
    setTab(t);
    try {
      window.sessionStorage.setItem(TAB_KEY, t);
    } catch {
      // 覚えられなくても動く
    }
    window.scrollTo(0, 0);
  };

  // チャット：スタッフからの未読（この端末で最後に見たメッセージより新しいもの）
  const seenKey = `resprint.chatSeen.${player.id}`;
  const lastStaffId = Math.max(0, ...player.messages.filter((m) => m.sender === "staff").map((m) => Number(m.id) || 0));
  const [seenId, setSeenId] = useState(() => {
    const saved = readDraft(seenKey);
    if (saved !== null) return Number(saved) || 0;
    // この端末で初めて開いたとき（v15.6 に更新した直後など）は、それまでのメッセージを既読として扱う
    writeDraft(seenKey, lastStaffId);
    return lastStaffId;
  });
  const unreadStaff = tab === "chat" ? 0 : player.messages.filter((m) => m.sender === "staff" && Number(m.id) > seenId).length;
  // 日報へのコメント：指導者からの未読（この端末で最後に見たコメントより新しいもの）
  const commentSeenKey = `resprint.reportSeen.${player.id}`;
  const staffComments = (player.reportComments || []).filter((c) => c.sender !== "player");
  const lastCommentId = Math.max(0, ...staffComments.map((c) => Number(c.id) || 0));
  const [seenCommentId, setSeenCommentId] = useState(() => Number(readDraft(commentSeenKey)) || 0);
  const unreadComments = tab === "report" ? 0 : staffComments.filter((c) => Number(c.id) > seenCommentId).length;
  useEffect(() => {
    if (tab === "report" && lastCommentId > seenCommentId) {
      setSeenCommentId(lastCommentId);
      writeDraft(commentSeenKey, lastCommentId);
    }
  }, [tab, lastCommentId]);
  useEffect(() => {
    setIconBadge(unreadStaff + unreadComments);
    return () => setIconBadge(0);
  }, [unreadStaff, unreadComments]);
  // 通知をオンにしてある端末は、開くたびに登録を最新にする
  useEffect(() => {
    refreshPush(sbRpc, { orgId, role: "player", playerId: player.id });
  }, [orgId, player.id]);
  useEffect(() => {
    if (tab === "chat" && lastStaffId > seenId) {
      setSeenId(lastStaffId);
      writeDraft(seenKey, lastStaffId);
    }
  }, [tab, lastStaffId]);

  const [error, setError] = useState(null);
  // 面談を予約した直後のお知らせ（日時）
  const [bookedNotice, setBookedNotice] = useState(null);

  const phaseInfo = protocol?.phases[player.currentPhase - 1];
  const continueRule = activeContinueRule(protocol, player.currentPhase);
  const progressPct = ((player.currentPhase - 1) / phaseCountOf(protocol)) * 100;
  // 予約済みとして出すのは「これからの面談」だけ。日が過ぎたら、また別の日の枠を選べる
  const bookedSlot = upcomingMeeting(player, slots);
  const availableSlots = slots.filter((s) => !s.bookedBy && parseDatetime(s.datetime) > new Date());
  const embedUrl = getYouTubeEmbedUrl(protocol?.videoUrl);

  useEffect(() => {
    const interval = setInterval(async () => {
      try {
        const rows = await sbSelect(
          "messages",
          `?player_id=eq.${encodeURIComponent(player.id)}&order=created_at.asc`
        );
        const normalized = rows.map(normalizeMessage);
        setMyPlayer((prev) => (prev ? { ...prev, messages: normalized } : prev));
      } catch {
        // ポーリング失敗は無視
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [player.id, setMyPlayer]);

  // SOS は送信を待たずに、押したときに知らせる（確認してから）
  const handleSos = async () => {
    const ok = await askConfirm("SOS を送りますか？", { body: "指導者に、すぐに連絡がほしいことが伝わります。", okLabel: "送る" });
    if (!ok) return;
    setError(null);
    try {
      await sbUpdate("players", player.id, { sos: true });
      setMyPlayer((prev) => ({ ...prev, sos: true }));
      showMessage("SOS を送りました", { body: "指導者から連絡があります。" });
    } catch (err) {
      setError(errText(err));
    }
  };

  const handleBookSlot = async (slotId) => {
    setError(null);
    try {
      // 組織に「いつもの URL」が登録してあり、この枠にまだ URL がなければ、予約と同時に付ける
      const current = slots.find((s) => s.id === slotId);
      let autoUrl = null;
      if (current && !current.zoomUrl) {
        try {
          autoUrl = (await fetchMeetingUrl(orgId)) || null;
        } catch {
          autoUrl = null; // 読めなくても、予約はそのまま進める
        }
      }
      await sbUpdate("slots", slotId, autoUrl ? { booked_by: player.id, zoom_url: autoUrl } : { booked_by: player.id });
      await sbUpdate("players", player.id, { booked_slot_id: slotId });
      setSlots((prev) =>
        prev.map((s) => (s.id === slotId ? { ...s, bookedBy: player.id, zoomUrl: autoUrl || s.zoomUrl } : s))
      );
      setMyPlayer((prev) => ({ ...prev, bookedSlotId: slotId }));
      // 面談が決まったことを、チャットにも残す（指導者には未読として届き、双方があとから見返せる）
      const slot = slots.find((s) => s.id === slotId);
      if (slot) {
        try {
          await sendPlayerMessage(`【面談の予約】${slot.datetime} の面談を予約しました。`);
        } catch {
          // チャットに残せなくても、予約そのものは完了している
        }
      }
      setBookedNotice(slot ? slot.datetime : null);
    } catch (err) {
      setError(errText(err));
    }
  };

  // 本人が確認してフェーズを進める（自動では進めない）
  const advanceOwnPhase = async (role, nm) => {
    const nextPhase = Math.min(phaseCountOf(protocol), player.currentPhase + 1);
    const nextCount = protocol?.phases[nextPhase - 1]?.conditions.length ?? 0;
    const now = new Date().toISOString();
    try {
      await sbUpdate("players", player.id, {
        current_phase: nextPhase,
        checklist: Array(nextCount).fill(false),
      });
      await sb(
        `phase_history?player_id=eq.${encodeURIComponent(player.id)}&phase_number=eq.${player.currentPhase}&left_at=is.null`,
        { method: "PATCH", body: JSON.stringify({ left_at: now }), prefer: "return=minimal" }
      );
      await sbInsert("phase_history", {
        player_id: player.id,
        protocol_id: player.protocolId,
        phase_number: nextPhase,
        entered_at: now,
      });
      await sbInsert("phase_advances", {
        player_id: player.id,
        from_phase: player.currentPhase,
        to_phase: nextPhase,
        confirmed_by_role: role,
        confirmed_by_name: nm || null,
        confirmed_at: now,
      });
      setMyPlayer((prev) => ({ ...prev, currentPhase: nextPhase, checklist: Array(nextCount).fill(false) }));
    } catch (err) {
      setError(errText(err));
    }
  };

  const completeOwn = async () => {
    const now = new Date().toISOString();
    try {
      await sbUpdate("players", player.id, { completed_at: now });
      setMyPlayer((prev) => ({ ...prev, completedAt: now }));
    } catch (err) {
      setError(errText(err));
    }
  };

  const sendPlayerMessage = async (content, _role, extra = {}) => {
    const [inserted] = await sbInsert("messages", {
      player_id: player.id,
      sender: "player",
      content,
      pain_type: extra.painType || null,
      video_url: extra.videoUrl || null,
      timestamp_note: extra.timestampNote || null,
    });
    setMyPlayer((prev) => ({ ...prev, messages: [...prev.messages, normalizeMessage(inserted)] }));
    // 要件⑤：解決済みだった会話に新しいメッセージが来たら「未対応」に戻す
    if (player.supportStatus === "resolved") {
      await sbUpdate("players", player.id, { support_status: "unresolved", support_assignee_role: null });
      setMyPlayer((prev) => ({ ...prev, supportStatus: "unresolved", supportAssigneeRole: null }));
    }
  };

  const addPlayerTreatments = async (types, note, treatedDate) => {
    const payload = types.map((type) => ({
      player_id: player.id,
      org_id: orgId,
      type,
      note: note || null,
      treated_date: treatedDate || null,
    }));
    const inserted = await sbInsert("treatments", payload);
    setMyPlayer((prev) => ({ ...prev, treatments: [...prev.treatments, ...inserted.map(normalizeTreatment)] }));
  };

  const deletePlayerTreatment = async (id) => {
    await sbDelete("treatments", id);
    setMyPlayer((prev) => ({ ...prev, treatments: prev.treatments.filter((t) => t.id !== id) }));
  };

  const TABS = PLAYER_TAB_DEFS.filter((t) => hasProtocol || t.key !== "menu").map((t) =>
    t.key === "chat" ? { ...t, badge: unreadStaff } : t.key === "report" ? { ...t, badge: unreadComments } : t
  );

  return (
    <div className="max-w-md mx-auto px-4 pt-5 pb-28 space-y-5 lg:max-w-none lg:pl-60 lg:pr-8 lg:pb-10 lg:[&>*]:max-w-4xl lg:[&>*]:mx-auto">
      <div className="flex items-center justify-between">
        <div className="min-w-0">
          <h2 className="font-bold text-xl text-slate-800 truncate">{player.name}</h2>
        </div>
        {hasProtocol && (
          <span className={`shrink-0 text-xs font-bold px-2.5 py-1 rounded-full bg-white border border-slate-200 ${PHASE_TEXT_COLORS[player.currentPhase]}`}>
            PHASE {player.currentPhase}/{phaseCountOf(protocol)}
          </span>
        )}
      </div>

      {tab === "home" && (
        <>
          <TodayCard
            player={player}
            onReport={() => changeTab("report")}
            onMenu={hasProtocol ? () => changeTab("menu") : null}
            onGate={
              hasProtocol && !player.completedAt
                ? () => document.getElementById("gate-panel")?.scrollIntoView({ behavior: "smooth", block: "start" })
                : null
            }
          />

          {bookedNotice && (
            <div className="bg-green-50 border border-green-200 rounded-2xl p-4 flex items-start gap-2">
              <CheckCircle2 size={18} className="text-green-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="text-sm font-bold text-green-800">面談が決まりました：{bookedNotice}</p>
                <p className="text-xs text-green-700 mt-0.5">指導者にも通知しました（チャットにも記録が残ります）。</p>
              </div>
              <button onClick={() => setBookedNotice(null)} className="text-green-600 p-2 -m-2" aria-label="閉じる">
                <X size={16} />
              </button>
            </div>
          )}

          {hasProtocol && (
          <>
          <MeetingReminder
            player={player}
            slots={slots}
            viewer="self"
            hasOpenSlots={availableSlots.length > 0}
            onGoBooking={() => document.getElementById("meeting-booking")?.scrollIntoView({ behavior: "smooth", block: "center" })}
            onGoRequest={() => changeTab("chat")}
          />

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
            <p className="text-sm font-bold text-slate-700 mb-2">復帰ロードマップ</p>
            <RemainingToReturn player={player} protocol={protocol} />
            <p className="text-xs text-slate-400 mb-3">{protocol?.name}</p>

            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex">
              {phaseRange(protocol).map((n) => (
                <div
                  key={n}
                  className={`h-full flex-1 ${n <= player.currentPhase ? PHASE_BG_COLORS[n] : "bg-transparent"}`}
                />
              ))}
            </div>
            <div className="flex justify-between mt-2">
              {phaseRange(protocol).map((n) => (
                <span
                  key={n}
                  className={`text-[10px] font-bold ${n <= player.currentPhase ? PHASE_TEXT_COLORS[n] : "text-slate-300"}`}
                >
                  P{n}
                </span>
              ))}
            </div>

            <ContinuingLane protocol={protocol} currentPhase={player.currentPhase} />

            <p className="mt-4 text-sm font-bold text-slate-700">
              <span className={PHASE_TEXT_COLORS[player.currentPhase]}>PHASE {player.currentPhase}</span>　{phaseInfo?.title}
            </p>
          </div>

          <div id="gate-panel" className="scroll-mt-24">
            <GatePanel
              orgId={orgId}
              player={player}
              protocol={protocol}
              phaseInfo={phaseInfo}
              viewerRole="self"
              onAdvance={(role, nm) => advanceOwnPhase(role, nm)}
              onComplete={completeOwn}
              ackText={
                // このプロトコルに「続ける種目」の設定があり、次の PHASE がその対象になるとき：確かめてから進む
                protocol?.continueRule && player.currentPhase + 1 >= protocol.continueRule.fromPhase
                  ? protocol.continueRule.ack
                  : null
              }
            />
          </div>

          {continueRule && (
            <button
              onClick={() => changeTab("menu")}
              className="block w-full text-left border-2 border-emerald-300 bg-emerald-50 rounded-2xl p-4"
            >
              <p className="text-sm font-bold text-emerald-800 flex items-center gap-1.5">
                <Repeat size={16} /> {continueRule.title}
              </p>
              <p className="text-xs text-emerald-800/90 leading-relaxed mt-1">{continueRule.text}</p>
              <p className="text-xs font-bold text-emerald-700 mt-2 flex items-center gap-1">
                補助トレーニングで種目と負荷のステップを見る <ArrowRight size={13} />
              </p>
            </button>
          )}
          </>
          )}

          <WeeklyReview player={player} />

          {(hasProtocol || bookedSlot || availableSlots.length > 0) && (
          <div id="meeting-booking" className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm scroll-mt-24">
            <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
              <CalendarClock size={16} className="text-blue-600" />
              面談予約
            </p>
            <p className="text-xs text-slate-400 mb-3">
              枠を選ぶと面談が決まります。
            </p>

            {bookedSlot ? (
              <div className="bg-blue-50 rounded-lg px-4 py-3 space-y-2">
                <p className="text-sm text-blue-700 font-bold">予約済み：{bookedSlot.datetime}</p>
                {bookedSlot.zoomUrl ? (
                  <a
                    href={safeHref(bookedSlot.zoomUrl)}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-center gap-2 py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold hover:bg-blue-700"
                  >
                    <Video size={16} /> 面談に参加
                  </a>
                ) : (
                  <p className="text-xs text-blue-500">オンライン会議URLは指導者側で準備中です。</p>
                )}
                <AddToCalendar slot={bookedSlot} />
              </div>
            ) : (
              <div className="space-y-2">
                {availableSlots.length === 0 && (
                  <p className="text-xs text-slate-400">現在予約可能な枠がありません。</p>
                )}
                {availableSlots.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => handleBookSlot(s.id)}
                    className="w-full flex items-center justify-between px-4 py-2.5 rounded-lg border border-slate-200 hover:border-blue-400 hover:bg-blue-50 text-sm"
                  >
                    <span className="text-left">
                      <span className="block text-slate-600">{s.datetime}</span>
                      <span className="block text-[10px] text-slate-400">
                        {(s.matchedRoles || []).map((r) => SCHEDULING_ROLE_LABELS[r]).join("・")}
                      </span>
                    </span>
                    <span className="text-blue-600 font-bold text-xs shrink-0">この枠で予約</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          )}
        </>
      )}

      {tab === "menu" && hasProtocol && (
        <>
          <CumulativeMenuPanel player={player} protocol={protocol} readOnly />

          {protocol?.videoUrl && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
              <p className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
                <Youtube size={16} className="text-red-500" /> リハビリ参考動画
              </p>
              {embedUrl ? (
                <div className="aspect-video w-full rounded-lg overflow-hidden bg-slate-100">
                  <iframe
                    src={embedUrl}
                    title="リハビリ参考動画"
                    className="w-full h-full"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                  />
                </div>
              ) : (
                <a
                  href={safeHref(protocol.videoUrl)}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center justify-center gap-2 py-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-sm text-blue-600 font-medium"
                >
                  <LinkIcon size={14} /> 動画リンクを開く
                </a>
              )}
            </div>
          )}

          <AthleteMetricsCard
            player={player}
            onSaved={(patch) => setMyPlayer((prev) => ({ ...prev, ...patch }))}
          />

          <OffsiteTrainingPanel orgId={orgId} player={player} readOnly />

          {phaseMenus.some((m) => m.protocolId === player.protocolId && m.phaseNumber === player.currentPhase) && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
              <p className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
                <Dumbbell size={16} className="text-blue-600" /> いまの PHASE の補助トレーニング
              </p>
              <PhaseMenuCatalog menus={phaseMenus} protocolId={player.protocolId} phaseNumber={player.currentPhase} />
            </div>
          )}

          <FaqList faq={protocol?.faq} />
        </>
      )}

      {tab === "report" && (
        <>
          <DailyRecordForm
            orgId={orgId}
            player={player}
            protocol={protocol}
            onSaved={(r) => setMyPlayer((prev) => ({ ...prev, reports: [...prev.reports, r] }))}
            onSos={handleSos}
          />
          {error && <p className="text-xs text-red-500">{error}</p>}

          <ReportThread player={player} viewer="self" />

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
            <p className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
              <TrendingUp size={16} className="text-blue-600" /> これまでの記録
            </p>
            <SimpleTrendChart reports={player.reports} />
            <div className="mt-4">
              <ConditionTrends reports={player.reports} />
            </div>
          </div>

        </>
      )}

      {tab === "chat" && (
        <>
          <ChatPanel
            playerId={player.id}
            orgId={orgId}
            messages={player.messages}
            myRole="player"
            title="指導者とのチャット"
            draftKey={`resprint.draft.chat.${player.id}`}
            tall
            onSend={sendPlayerMessage}
          />

          <ConsultationRequestCard orgId={orgId} player={player} setMyPlayer={setMyPlayer} />

          <MeetingNotes player={player} viewer="self" />
        </>
      )}

      {tab === "more" && (
        <>
          {hasProtocol && (
            <>
              <RecoverySummary player={player} protocol={protocol} />

              <InjuryDateCard orgId={orgId} player={player} protocol={protocol} setMyPlayer={setMyPlayer} />

              <SameInjuryPhaseComparison player={player} protocol={protocol} />

              <HamstringClassificationCard orgId={orgId} player={player} protocol={protocol} readOnly />

              <JissClassificationCard player={player} protocol={protocol} readOnly />
            </>
          )}

          <TreatmentCard player={player} onAddTreatments={addPlayerTreatments} onDeleteTreatment={deletePlayerTreatment} />

          <NotifyToggle orgId={orgId} role="player" playerId={player.id} />

          <button
            onClick={onLogout}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-600 hover:bg-slate-50"
          >
            <LogOut size={16} /> この端末から選手ログアウト
          </button>

          {/* 免責文は「その他」の一番下に、入力内容にかかわらず常に同じ文面で出す */}
          <StandingNotice />
          <p className="text-center text-[11px] text-slate-400">{APP_BUILD}</p>
        </>
      )}

      {/* 利用規約への同意（文面が登録されていて、まだ同意していないときだけ） */}
      <TermsGate playerId={player.id} />

      {tab === "guide" && (
        <UsageGuideTab onGoTab={changeTab} protocol={protocol} onReachEnd={() => setGuideRead(true)} />
      )}

      {/* スマホのブラウザで開いているとき：ホーム画面に追加するまで、この画面で止める
          （初めての選手は、使い方を最後まで読むまでは出さない） */}
      {needsInstall() && !installSkip && !(firstVisit && tab === "guide" && !guideRead) && (
        <InstallGate orgId={orgId} player={player} onSkip={() => setInstallSkip(true)} />
      )}

      {/* 通知の案内：ホーム画面への追加が済んでいる（または対象外の）端末で、使い方を読んだあとに出す */}
      {!(needsInstall() && !installSkip) && !(firstVisit && tab === "guide" && !guideRead) && (
        <NotifyPrompt orgId={orgId} role="player" playerId={player.id} />
      )}

      {/* 画面下のタブ（親指で届く位置） */}
      <nav
        className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 print:hidden safe-nav lg:inset-x-auto lg:left-0 lg:top-0 lg:w-52 lg:z-10 lg:bg-white lg:border-t-0 lg:border-r lg:pt-[88px]"
        aria-label="選手メニュー"
      >
        <BottomTabs tabs={TABS} active={tab} onChange={changeTab} />
      </nav>
    </div>
  );
}

// 「通知を受け取る」の切り替え（選手・指導者の「その他」タブ）
//   アプリを閉じていても、端末に通知が届くようにする。端末ごとに本人が許可する必要がある。
//   通知の文面は短い定型文だけ（選手名・メッセージの本文は出さない）。
const NOTIFY_EVENTS = {
  player: "指導者からメッセージ・日報へのコメントが届いたとき、面談が決まったとき・近づいたとき、夜8時に日報がまだのとき",
  coach: "選手からメッセージ・日報への返信・面談の申し込み・面談の予約・SOS があったとき、面談が近づいたとき",
};
function NotifyToggle({ orgId, role, playerId }) {
  const [state, setState] = useState("loading"); // loading | unsupported | denied | on | off
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    pushState(role).then((st) => active && setState(st));
    return () => {
      active = false;
    };
  }, [role]);

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await enablePush(sbRpc, { orgId, role, playerId });
      setState("on");
    } catch (err) {
      setError(errText(err));
      setState(await pushState(role));
    } finally {
      setBusy(false);
    }
  };
  const turnOff = async () => {
    setBusy(true);
    setError(null);
    await disablePush(sbRpc, role);
    setState(await pushState(role));
    setBusy(false);
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <Bell size={16} className="text-blue-600" /> 通知
        {state === "on" && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-green-100 text-green-700">オン</span>
        )}
      </p>
      <p className="text-xs text-slate-400 mb-3 leading-relaxed">
        {NOTIFY_EVENTS[role]}に通知します。内容は表示されません。
      </p>
      {state === "loading" && <p className="text-xs text-slate-400">確認中...</p>}
      {state === "unsupported" && (
        <p className="text-xs text-slate-500 leading-relaxed bg-slate-50 rounded-lg px-3 py-2">
          {isIOSDevice() && !isStandaloneApp()
            ? "iPhone・iPad では、ホーム画面に追加したアプリから開くと通知を受け取れます（「使い方」タブに追加の手順があります）。"
            : "この端末・ブラウザでは通知を使えません。"}
        </p>
      )}
      {state === "denied" && (
        <p className="text-xs text-orange-600 leading-relaxed bg-orange-50 rounded-lg px-3 py-2">
          この端末の設定で、通知が許可されていません。端末の「設定」→「通知」から RE:SPRINT の通知を許可してから、もう一度お試しください。
        </p>
      )}
      {state === "off" && (
        <button
          onClick={turnOn}
          disabled={busy}
          className="w-full py-3 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:bg-slate-300 flex items-center justify-center gap-2"
        >
          {busy && <Loader2 size={14} className="animate-spin" />} 通知を受け取る
        </button>
      )}
      {state === "on" && (
        <button
          onClick={turnOff}
          disabled={busy}
          className="w-full py-3 rounded-lg border border-slate-300 text-slate-600 text-sm disabled:opacity-50"
        >
          通知をやめる
        </button>
      )}
      {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
    </div>
  );
}

// 通知の案内（全画面）。通知をまだオンにしていない端末で、最初に大きく出す（v15.12）
//   ・通知を使える端末だけ（iPhone はホーム画面のアプリ。端末の設定で拒否されているときは出さない）
//   ・「あとで」で閉じられる（そのタブを閉じるまで出ない）。次に開いたときは、オンにするまでまた出る
//   ・あとから「その他」タブでも切り替えられる（NotifyToggle）
const NOTIFY_SKIP_KEY = "resprint.notifySkip";
function NotifyPrompt({ orgId, role, playerId }) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let active = true;
    let skipped = false;
    try {
      skipped = window.sessionStorage.getItem(`${NOTIFY_SKIP_KEY}.${role}`) === "1";
    } catch {
      skipped = false;
    }
    if (!skipped) pushState(role).then((st) => active && setShow(st === "off"));
    return () => {
      active = false;
    };
  }, [role]);

  const close = () => {
    try {
      window.sessionStorage.setItem(`${NOTIFY_SKIP_KEY}.${role}`, "1");
    } catch {
      // 覚えられなくても、この画面は閉じる
    }
    setShow(false);
  };
  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await enablePush(sbRpc, { orgId, role, playerId });
      setDone(true);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  if (!show) return null;
  return (
    <div className="fixed inset-0 z-40 bg-white overflow-y-auto print:hidden" role="dialog" aria-modal="true">
      <div className="max-w-md mx-auto px-6 pt-14 pb-10 safe-top safe-bottom text-center">
        <div className="w-20 h-20 rounded-full bg-blue-50 flex items-center justify-center mx-auto mb-5">
          <Bell size={36} className="text-blue-600" />
        </div>
        {done ? (
          <>
            <h2 className="text-xl font-bold text-slate-800">通知をオンにしました</h2>
            <p className="text-sm text-slate-500 mt-2">この端末に通知が届くようになりました。</p>
            <button onClick={() => setShow(false)} className="mt-8 w-full py-3.5 rounded-xl bg-blue-600 text-white font-bold">
              はじめる
            </button>
          </>
        ) : (
          <>
            <h2 className="text-xl font-bold text-slate-800">通知をオンにしてください</h2>
            <p className="text-sm text-slate-500 mt-2 leading-relaxed">
              {NOTIFY_EVENTS[role]}に、この端末へお知らせします。大事な連絡を見逃さないために、オンにしておいてください。
            </p>
            <div className="mt-5 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex items-center gap-3 text-left" aria-hidden="true">
              <img src="/icon-192.png" alt="" className="w-9 h-9 rounded-lg" />
              <div>
                <p className="text-xs font-bold text-slate-700">RE:SPRINT</p>
                <p className="text-xs text-slate-500">
                  {role === "coach" ? "選手から新しいメッセージがあります" : "指導者から新しいメッセージがあります"}
                </p>
              </div>
            </div>
            <p className="text-[11px] text-slate-400 mt-2">
              通知には、名前やメッセージの内容は表示されません。
            </p>
            <button
              onClick={turnOn}
              disabled={busy}
              className="mt-7 w-full py-3.5 rounded-xl bg-blue-600 text-white font-bold disabled:bg-slate-300 flex items-center justify-center gap-2"
            >
              {busy && <Loader2 size={16} className="animate-spin" />} 通知を受け取る
            </button>
            <p className="text-xs text-slate-400 mt-2">次に出る確認で「許可」を押してください。</p>
            {error && <p className="text-xs text-red-500 mt-3">{error}</p>}
            <button onClick={close} className="mt-8 text-xs text-slate-400 underline py-2 px-3">
              あとで
            </button>
            <p className="text-[10px] text-slate-300 mt-1">「その他」タブから、いつでも切り替えられます。</p>
          </>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------
// 利用規約・個人情報の取り扱いへの同意（選手。v30）
//   文面は管理者が登録する。登録がなければ何も出ない。文面が変わると、もう一度出る。
// ------------------------------------------------------------------
function TermsGate({ playerId }) {
  const [terms, setTerms] = useState(null); // { version, body } | null
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let active = true;
    sbRpc("terms_status", { p_player_id: playerId })
      .then((r) => active && setTerms(r && typeof r.body === "string" && r.body && r.accepted === false ? r : null))
      .catch(() => {}); // 読めないときは出さない（アプリは使える）
    return () => {
      active = false;
    };
  }, [playerId]);
  if (!terms) return null;
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await sbRpc("terms_accept", { p_player_id: playerId, p_version: terms.version });
      setTerms(null);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fixed inset-0 z-[55] bg-white flex flex-col print:hidden" role="dialog" aria-modal="true">
      <div className="max-w-md w-full mx-auto flex-1 min-h-0 flex flex-col px-5 safe-top">
        <h2 className="text-lg font-bold text-slate-800 pt-6 pb-3">利用規約・個人情報の取り扱い</h2>
        <div className="flex-1 min-h-0 overflow-y-auto border border-slate-200 rounded-xl p-4 text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">
          {terms.body}
        </div>
        {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
        <div className="py-4 safe-bottom">
          <button
            onClick={accept}
            disabled={busy}
            className="w-full py-3.5 rounded-xl bg-blue-600 text-white font-bold disabled:bg-slate-300"
          >
            同意して使う
          </button>
        </div>
      </div>
    </div>
  );
}

// 管理者：規約の文面の登録
function TermsEditor() {
  const [body, setBody] = useState("");
  const [info, setInfo] = useState(null); // { version, accepted_count }
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);
  const load = () =>
    sbRpc("admin_get_terms")
      .then((r) => {
        setBody(r?.body || "");
        setInfo(r || null);
      })
      .catch((err) => setError(errText(err)))
      .finally(() => setLoading(false));
  useEffect(() => {
    load();
  }, []);
  const save = async () => {
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      const r = await sbRpc("admin_set_terms", { p_body: body });
      setMsg(r?.changed ? "保存しました。選手には次に開いたときに表示されます。" : "変更はありません。");
      await load();
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <h3 className="font-bold text-slate-700 text-sm mb-1">利用規約・個人情報の取り扱い</h3>
      <p className="text-xs text-slate-400 mb-3">
        {info?.body
          ? `第${info.version}版・同意済み ${info.accepted_count}名。文面を変えると、全員にもう一度表示されます。`
          : "文面を登録すると、選手に最初の1回だけ表示して同意を記録します。空のままなら何も出ません。"}
      </p>
      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={8}
        disabled={loading}
        placeholder="ここに文面を貼り付け"
        className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm"
      />
      {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
      {msg && <p className="text-xs text-green-600 mt-2">{msg}</p>}
      <button
        onClick={save}
        disabled={saving || loading}
        className="mt-3 px-4 py-2.5 rounded-lg bg-slate-800 text-white text-sm font-bold disabled:bg-slate-300"
      >
        {saving ? "保存中..." : "保存する"}
      </button>
    </div>
  );
}

// 指導者：組織の選手全員へのお知らせ（各選手のチャットに同じ文を入れる。通知も届く）
function BroadcastBox({ players, setCoachPlayers, label = "全員に連絡", includeReturned = false, preset = "" }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const role = useStaffRole();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const targets = includeReturned ? players : players.filter((p) => !p.completedAt);
  if (targets.length === 0) return null;
  const send = async () => {
    const content = text.trim();
    if (!content) return;
    const sure = await askConfirm(`${targets.length}名に送りますか？`, { body: content, okLabel: "送る" });
    if (!sure) return;
    setSending(true);
    setError(null);
    try {
      const rows = await sbInsert(
        "messages",
        targets.map((p) => ({ player_id: p.id, sender: "staff", staff_role: role, content }))
      );
      const byPlayer = {};
      (rows || []).forEach((r) => {
        (byPlayer[r.player_id] = byPlayer[r.player_id] || []).push(normalizeMessage(r));
      });
      setCoachPlayers((prev) =>
        prev.map((p) => (byPlayer[p.id] ? { ...p, messages: [...p.messages, ...byPlayer[p.id]] } : p))
      );
      setText("");
      setOpen(false);
    } catch (err) {
      setError(errText(err));
    } finally {
      setSending(false);
    }
  };
  if (!open) {
    return (
      <button
        onClick={() => {
          if (!text && preset) setText(preset);
          setOpen(true);
        }}
        className="w-full py-2.5 text-sm font-bold text-blue-700 border-t border-slate-200 flex items-center justify-center gap-1.5"
      >
        <Megaphone size={15} /> {label}
      </button>
    );
  }
  return (
    <div className="border-t border-slate-200 p-3 space-y-2 bg-slate-50">
      <p className="text-xs font-bold text-slate-600">{includeReturned ? "" : "現役の"}選手 {targets.length}名のチャットに送ります</p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        placeholder="お知らせの内容"
        className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm"
      />
      {error && <p className="text-xs text-red-500">{error}</p>}
      <div className="flex gap-2">
        <button onClick={() => setOpen(false)} className="flex-1 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-600">
          やめる
        </button>
        <button
          onClick={send}
          disabled={sending || !text.trim()}
          className="flex-1 py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:bg-slate-300"
        >
          {sending ? "送信中..." : "送る"}
        </button>
      </div>
    </div>
  );
}

// 指導者どうしの申し送りメモ（選手の画面には出さない）
// 再受傷の記録（指導者）。同じ選手のカルテ（日報・チャット・治療の記録など）はそのまま残し、
// 指定した PHASE から伴走し直す。復帰を記録したあとでも、復帰の途中でも使える。
// 面談の目安（14日）は再受傷日から数え直す（episodeStartDate）。
// デモの選手（v40）：集計（同じ受傷の比較・平均日数）に含めない
function DemoPlayerToggle({ player, setCoachPlayers }) {
  const [saving, setSaving] = useState(false);
  if (player.isDemo === null || player.isDemo === undefined) return null;
  const toggle = async () => {
    const next = !player.isDemo;
    setSaving(true);
    try {
      await sbUpdate("players", player.id, { is_demo: next });
      setCoachPlayers((prev) => prev.map((p) => (p.id === player.id ? { ...p, isDemo: next } : p)));
    } catch (err) {
      showMessage("保存できませんでした", { body: errText(err) });
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between gap-3">
      <div>
        <p className="text-sm font-bold text-slate-700">デモの選手</p>
        <p className="text-[11px] text-slate-500">{player.isDemo ? "集計に含めない" : "集計に含める"}</p>
      </div>
      <button
        onClick={toggle}
        disabled={saving}
        role="switch"
        aria-checked={player.isDemo}
        aria-label="デモの選手"
        className={`relative w-11 h-6 rounded-full transition-colors ${player.isDemo ? "bg-blue-600" : "bg-slate-300"} disabled:opacity-50`}
      >
        <span
          className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${player.isDemo ? "translate-x-5" : ""}`}
        />
      </button>
    </div>
  );
}

// 完全復帰の日を後から入れる（v15.58。作者の依頼 2026-12-21）
//   指導者が日付を選び、「最後の PHASE の GATE を終えて完全復帰した日」として記録する。
//   最後の PHASE にまだ入っていなければ、その日に最後の PHASE に入ったことにする（復帰の日数はこの日から数える）。
//   すでに最後の PHASE にいれば、復帰の記録（completed_at）だけをその日にする。記録したあとも日付を直せる。
function returnDateIso(date) {
  return new Date(`${date}T12:00:00`).toISOString();
}
function ReturnDateCard({ player, protocol, setCoachPlayers }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(todayStr());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const role = useStaffRole();
  const last = phaseCountOf(protocol);
  const history = player.phaseHistory || [];
  const completed = Boolean(player.completedAt);
  // このカードで入れた最後の PHASE の行（入った日時が復帰の日時と同じ）。日付を直すときは一緒に動かす
  const lastEntry = [...history].reverse().find((h) => h.phaseNumber === last) || null;
  const linkedEntry = completed && lastEntry && lastEntry.enteredAt === player.completedAt ? lastEntry : null;

  useEffect(() => {
    setOpen(false);
    setError(null);
  }, [player.id]);

  const startForm = () => {
    setDate(completed ? toLocalDate(new Date(player.completedAt)) : todayStr());
    setError(null);
    setOpen(true);
  };

  // 日付に制限は設けない（作者の指示 2026-12-24）。アプリ上でその日より後に PHASE を進めていても記録できる。
  //   PHASE の履歴が前後しないよう、その日より後に入った PHASE の終わりは、その PHASE に入った日時にそろえる（0日とする）。
  const leftAtFor = (entry, at) => (entry?.enteredAt && new Date(entry.enteredAt) > new Date(at) ? entry.enteredAt : at);

  const save = async () => {
    if (!date) return;
    const at = returnDateIso(date);
    const willEnterLast = !completed && player.currentPhase < last;
    const sure = await askConfirm(
      completed ? "完全復帰の日を直しますか？" : `${player.name}の完全復帰を記録しますか？`,
      {
        body: willEnterLast
          ? `${date} に PHASE ${last} の GATE を終えて完全復帰した日として記録します。PHASE ${player.currentPhase} から PHASE ${last} に進めます。`
          : `${date} を PHASE ${last} の GATE を終えて完全復帰した日として記録します。`,
        okLabel: "記録する",
      }
    );
    if (!sure) return;
    setSaving(true);
    setError(null);
    const patchHistory = (id, body) =>
      sb(`phase_history?id=eq.${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
        prefer: "return=minimal",
      });
    try {
      let historyNext = history;
      if (willEnterLast) {
        // いまの PHASE をその日で閉じ、最後の PHASE をその日から始める
        const opens = history.filter((h) => !h.leftAt);
        const closed = new Map();
        for (const h of opens) {
          const left = leftAtFor(h, at);
          if (h.id != null) await patchHistory(h.id, { left_at: left });
          closed.set(h, left);
        }
        if (opens.length === 0 || opens.some((h) => h.id == null)) {
          await sb(`phase_history?player_id=eq.${encodeURIComponent(player.id)}&left_at=is.null`, {
            method: "PATCH",
            body: JSON.stringify({ left_at: at }),
            prefer: "return=minimal",
          });
        }
        const [hist] = await sbInsert("phase_history", {
          player_id: player.id,
          protocol_id: player.protocolId,
          phase_number: last,
          entered_at: at,
        });
        historyNext = [
          ...history.map((h) => (closed.has(h) ? { ...h, leftAt: closed.get(h) } : h)),
          ...(hist ? [normalizePhaseHistoryEntry(hist)] : []),
        ];
      } else if (lastEntry && (linkedEntry || new Date(lastEntry.enteredAt) > new Date(at))) {
        // 最後の PHASE に入った日も同じ日にする（このカードで入れた日を直すとき、またはその日より後に入っていたとき）。
        // その前の PHASE の終わりも合わせる
        const idx = history.indexOf(lastEntry);
        const prev = idx > 0 ? history[idx - 1] : null;
        const movePrev = prev && prev.leftAt && prev.leftAt === lastEntry.enteredAt;
        const prevLeft = movePrev ? leftAtFor(prev, at) : null;
        await patchHistory(lastEntry.id, { entered_at: at });
        if (movePrev) await patchHistory(prev.id, { left_at: prevLeft });
        historyNext = history.map((h) =>
          h === lastEntry ? { ...h, enteredAt: at } : movePrev && h === prev ? { ...h, leftAt: prevLeft } : h
        );
      }
      const count = protocol?.phases?.[last - 1]?.conditions?.length ?? 0;
      const patch = { completed_at: at };
      if (willEnterLast) {
        patch.current_phase = last;
        patch.checklist = Array(count).fill(true);
      }
      await sbUpdate("players", player.id, patch);
      let msg = null;
      if (!completed) {
        try {
          [msg] = await sbInsert("messages", {
            player_id: player.id,
            sender: "staff",
            staff_role: role,
            content: `【復帰の記録】${date} を PHASE ${last} の GATE を終えて完全復帰した日として記録しました。`,
          });
        } catch {
          // 知らせられなくても、記録そのものは終わっている
        }
      }
      setCoachPlayers((prev) =>
        prev.map((p) =>
          p.id === player.id
            ? {
                ...p,
                completedAt: at,
                ...(willEnterLast ? { currentPhase: last, checklist: patch.checklist } : {}),
                phaseHistory: historyNext,
                messages: msg ? [...p.messages, normalizeMessage(msg)] : p.messages,
              }
            : p
        )
      );
      setOpen(false);
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-slate-700 flex items-center gap-1.5">
          <Trophy size={16} className="text-green-600" /> 完全復帰
        </h4>
        {!open && (
          <button
            onClick={startForm}
            className="text-xs font-bold text-blue-600 border border-blue-200 rounded-full px-3 py-1.5"
          >
            {completed ? "日付を直す" : "完全復帰の日を入れる"}
          </button>
        )}
      </div>
      {completed && !open && (
        <p className="mt-2 text-sm text-slate-700">
          PHASE {last} の GATE を終えて完全復帰：
          <span className="font-bold">{toLocalDate(new Date(player.completedAt))}</span>
        </p>
      )}
      {open && (
        <div className="mt-3 space-y-3">
          <label className="block">
            <span className="text-xs font-bold text-slate-600">PHASE {last} の GATE を終えて完全復帰した日</span>
            <input
              type="date"
              value={date}
              aria-label="完全復帰の日"
              onChange={(e) => setDate(e.target.value)}
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
            />
          </label>
          {!completed && player.currentPhase < last && (
            <p className="text-xs text-slate-500">PHASE {player.currentPhase} から PHASE {last} に進め、この日を最後の PHASE に入った日にします。</p>
          )}
          <div className="flex gap-2">
            <button
              onClick={() => setOpen(false)}
              disabled={saving}
              className="ml-auto px-4 py-2.5 rounded-lg border border-slate-200 text-sm text-slate-600"
            >
              やめる
            </button>
            <button
              onClick={save}
              disabled={saving || !date}
              className="px-4 py-2.5 rounded-lg bg-slate-800 text-white text-sm font-bold disabled:bg-slate-300"
            >
              {saving ? "記録中..." : "記録する"}
            </button>
          </div>
        </div>
      )}
      {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
    </div>
  );
}

function ReinjuryCard({ player, protocol, setCoachPlayers }) {
  const [history, setHistory] = useState([]);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(todayStr());
  const [phase, setPhase] = useState(1);
  const [note, setNote] = useState("");
  const role = useStaffRole();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    setHistory([]);
    setOpen(false);
    setError(null);
    sbSelect("player_reinjuries", `?player_id=eq.${encodeURIComponent(player.id)}&select=*&order=reinjured_on.desc,id.desc`)
      .then((rows) => active && setHistory(rows || []))
      .catch(() => {}); // 表がまだない（v36 の前）ときは、記録の一覧を出さないだけ
    return () => {
      active = false;
    };
  }, [player.id]);

  const startForm = () => {
    setDate(todayStr());
    setPhase(1);
    setNote("");
    setError(null);
    setOpen(true);
  };

  const save = async () => {
    if (!date) return;
    if (date > todayStr()) {
      setError("今日より後の日付は選べません。");
      return;
    }
    const sure = await askConfirm(`${player.name}の再受傷を記録しますか？`, {
      body: `再受傷日：${date}\nPHASE ${phase} から再開します。これまでの記録はそのまま残ります。`,
      okLabel: "記録する",
    });
    if (!sure) return;
    setSaving(true);
    setError(null);
    const now = new Date().toISOString();
    const count = protocol?.phases?.[phase - 1]?.conditions?.length ?? 0;
    const checklist = Array(count).fill(false);
    try {
      // 1. 再受傷の記録（以前の PHASE と復帰日も残す）
      const [row] = await sbInsert("player_reinjuries", {
        player_id: player.id,
        reinjured_on: date,
        phase_before: player.currentPhase,
        completed_before: player.completedAt || null,
        restart_phase: phase,
        note: note.trim() || null,
      });
      // 2. 選手を指定の PHASE に戻し、復帰の記録を外して現役に戻す
      await sbUpdate("players", player.id, {
        reinjury_date: date,
        completed_at: null,
        current_phase: phase,
        checklist,
      });
      // 復帰者リストへ移した印（v37 の列）があれば外す。列がまだない DB では何もしない
      try {
        await sbUpdate("players", player.id, { moved_to_returned_at: null });
      } catch {
        // v37 の前は列がないので無視する
      }
      // 3. PHASE の滞在履歴：いまの PHASE を閉じて、再開する PHASE を始める
      const leftAt = player.completedAt || now;
      await sb(`phase_history?player_id=eq.${encodeURIComponent(player.id)}&left_at=is.null`, {
        method: "PATCH",
        body: JSON.stringify({ left_at: leftAt }),
        prefer: "return=minimal",
      });
      const [hist] = await sbInsert("phase_history", {
        player_id: player.id,
        protocol_id: player.protocolId,
        phase_number: phase,
        entered_at: now,
      });
      // 4. 選手に知らせる（チャットに残り、通知も届く）
      let msg = null;
      try {
        [msg] = await sbInsert("messages", {
          player_id: player.id,
          sender: "staff",
          staff_role: role,
          content: `【再受傷の記録】再受傷日 ${date}。PHASE ${phase} からもう一度一緒に進めます。面談の日程もあらためて決めましょう。`,
        });
      } catch {
        // 知らせられなくても、記録そのものは終わっている
      }
      setCoachPlayers((prev) =>
        prev.map((p) =>
          p.id === player.id
            ? {
                ...p,
                reinjuryDate: date,
                completedAt: null,
                movedToReturnedAt: null,
                currentPhase: phase,
                checklist,
                phaseHistory: [
                  ...p.phaseHistory.map((h) => (h.leftAt ? h : { ...h, leftAt })),
                  ...(hist ? [normalizePhaseHistoryEntry(hist)] : []),
                ],
                messages: msg ? [...p.messages, normalizeMessage(msg)] : p.messages,
              }
            : p
        )
      );
      if (row) setHistory((prev) => [row, ...prev]);
      setOpen(false);
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-slate-700 flex items-center gap-1.5">
          <Repeat size={16} className="text-blue-600" /> 再受傷
        </h4>
        {!open && (
          <button
            onClick={startForm}
            className="text-xs font-bold text-blue-600 border border-blue-200 rounded-full px-3 py-1.5"
          >
            再受傷を記録する
          </button>
        )}
      </div>

      {open && (
        <div className="mt-3 space-y-3">
          <label className="block">
            <span className="text-xs font-bold text-slate-600">再受傷日</span>
            <input
              type="date"
              value={date}
              max={todayStr()}
              aria-label="再受傷日"
              onChange={(e) => setDate(e.target.value)}
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-xs font-bold text-slate-600">再開する PHASE</span>
            <select
              value={phase}
              aria-label="再開する PHASE"
              onChange={(e) => setPhase(Number(e.target.value))}
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white"
            >
              {phaseRange(protocol).map((n) => (
                <option key={n} value={n}>
                  PHASE {n}
                  {protocol?.phases?.[n - 1]?.title ? `：${protocol.phases[n - 1].title}` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-bold text-slate-600">メモ</span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder="受傷の状況など"
              className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
            />
          </label>
          <div className="flex gap-2">
            <button
              onClick={() => setOpen(false)}
              disabled={saving}
              className="ml-auto px-4 py-2.5 rounded-lg border border-slate-200 text-sm text-slate-600"
            >
              やめる
            </button>
            <button
              onClick={save}
              disabled={saving || !date}
              className="px-4 py-2.5 rounded-lg bg-slate-800 text-white text-sm font-bold disabled:bg-slate-300"
            >
              {saving ? "記録中..." : "記録する"}
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-xs text-red-500 mt-2">{error}</p>}

      {history.length > 0 && (
        <ul className="mt-3 space-y-2">
          {history.map((h) => (
            <li key={h.id} className="bg-slate-50 rounded-lg px-3 py-2 text-xs text-slate-600">
              <span className="font-bold text-slate-800">{h.reinjured_on}</span>
              {h.completed_before
                ? `・復帰後（${new Date(h.completed_before).toLocaleDateString("ja-JP")} 復帰）`
                : h.phase_before
                ? `・PHASE ${h.phase_before} で`
                : ""}
              {h.restart_phase ? ` → PHASE ${h.restart_phase} から再開` : ""}
              {h.note && <span className="block text-slate-500 whitespace-pre-wrap mt-0.5">{h.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StaffNotes({ player }) {
  const [notes, setNotes] = useState([]);
  const [text, setText] = useState("");
  const role = useStaffRole();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let active = true;
    setNotes([]);
    sbSelect("staff_notes", `?player_id=eq.${encodeURIComponent(player.id)}&select=*&order=created_at.desc`)
      .then((rows) => active && setNotes(rows || []))
      .catch((err) => active && setError(errText(err)));
    return () => {
      active = false;
    };
  }, [player.id]);
  const add = async () => {
    const body = text.trim();
    if (!body) return;
    setSaving(true);
    setError(null);
    try {
      const [row] = await sbInsert("staff_notes", { player_id: player.id, author_role: role, body });
      setNotes((prev) => [row, ...prev]);
      setText("");
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };
  const remove = async (id) => {
    if (!(await askConfirm("このメモを削除しますか？", { okLabel: "削除する", danger: true }))) return;
    try {
      await sbDelete("staff_notes", id);
      setNotes((prev) => prev.filter((n) => n.id !== id));
    } catch (err) {
      setError(errText(err));
    }
  };
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5">
      <h4 className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <ClipboardList size={16} className="text-blue-600" /> 申し送りメモ
      </h4>
      <p className="text-xs text-slate-400 mb-3">指導者どうしの引き継ぎ用です。選手の画面には出ません。</p>
      <div className="flex gap-2 mb-2">
        <button
          onClick={add}
          disabled={saving || !text.trim()}
          className="ml-auto px-4 py-2.5 rounded-lg bg-slate-800 text-white text-sm font-bold disabled:bg-slate-300"
        >
          残す
        </button>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        placeholder="例：左ハムの張りが残る。次回は RDL の負荷を据え置き"
        className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm"
      />
      {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
      <ul className="mt-3 space-y-2">
        {notes.map((n) => (
          <li key={n.id} className="bg-slate-50 rounded-lg px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] text-slate-500">
                {CHAT_STAFF_ROLE_LABELS[n.author_role] || "指導者"}・{formatDateTimeJa(n.created_at)}
              </p>
              <button onClick={() => remove(n.id)} className="text-slate-300 hover:text-red-500 p-2 -m-2" aria-label="このメモを削除">
                <Trash2 size={14} />
              </button>
            </div>
            <p className="text-sm text-slate-800 whitespace-pre-wrap mt-0.5">{n.body}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

// 記録の書き出し（CSV）。表計算ソフトでそのまま開ける形（先頭に BOM）
function downloadCsv(filename, header, rows) {
  const esc = (v) => {
    const t = v === null || v === undefined ? "" : String(v);
    return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const text = [header, ...rows].map((r) => r.map(esc).join(",")).join("\r\n");
  const blob = new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function buildExports(players, protocols, anonymous) {
  const nameOf = (p, i) => (anonymous ? `選手${String(i + 1).padStart(3, "0")}` : p.name);
  const protoOf = (p) => protocols.find((m) => m.id === p.protocolId)?.name || "";
  const dateOnly = (iso) => (iso ? String(iso).slice(0, 10) : "");
  const daysBetween = (a, b) => (a && b ? Math.round((new Date(b) - new Date(a)) / 86400000) : "");
  return {
    players: {
      file: "選手一覧.csv",
      header: ["選手", "プロトコル", "PHASE", "受傷日", "復帰日", "受傷から最後の PHASE までの日数", "BAMIC", "損傷筋", "部位", "JISS分類"],
      rows: players.map((p, i) => [
        nameOf(p, i), protoOf(p), p.currentPhase, p.injuryDate || "", dateOnly(p.completedAt),
        returnDaysOf(p, protocols.find((m) => m.id === p.protocolId)) ?? "", p.bamicGrade || "",
        MUSCLE_LABELS[p.hamstringMuscle] || p.hamstringMuscle || "", LOCATION_LABELS[p.hamstringLocation] || p.hamstringLocation || "",
        JISS_LABELS[p.jissGrade] || p.jissGrade || "",
      ]),
    },
    reports: {
      file: "日報.csv",
      // v15.40：毎日のコンディションの列を後ろに足した（前の列の並びは変えない）
      header: ["選手", "日付", "痛み", "疲労度", "睡眠の質", "気分", "恐怖心", "抜ける接地", "RPE", "練習日誌",
        "体調", "睡眠時間", "練習時間（分）", "きつさ（0〜10）", "負荷", "痛みの部位", "スタンプ", "入力"],
      rows: players.flatMap((p, i) =>
        p.reports.map((r) => [nameOf(p, i), r.date || "", r.vas ?? "", r.fatigue ?? "", r.sleepQuality ?? "", r.mental ?? "", r.fear ?? "", r.slippingContact == null ? "" : r.slippingContact ? "あり" : "なし", r.rpe ?? "", anonymous ? "" : r.honne || "",
          r.condition === "good" ? "良い" : r.condition === "bad" ? "悪い" : "", r.sleepHours ?? "", r.practiceMinutes ?? "", r.sessionRpe ?? "",
          sessionLoadOf(r) ?? "", Object.entries(r.painSites || {}).map(([k, n]) => `${siteLabel(k)} ${n}`).join(" / "),
          r.stamp ? stampLabel(r.stamp) : "", r.enteredBy === "staff" ? "指導者" : r.enteredBy === "self" ? "本人" : ""])
      ),
    },
    phases: {
      file: "PHASEの日数.csv",
      header: ["選手", "PHASE", "開始日", "終了日", "日数"],
      rows: players.flatMap((p, i) =>
        p.phaseHistory.map((h) => [nameOf(p, i), h.phaseNumber, dateOnly(h.enteredAt), dateOnly(h.leftAt), daysBetween(h.enteredAt, h.leftAt)])
      ),
    },
    treatments: {
      file: "治療の記録.csv",
      header: ["選手", "日付", "処置", "メモ"],
      rows: players.flatMap((p, i) =>
        p.treatments.map((t) => [nameOf(p, i), t.treatedDate || dateOnly(t.createdAt), TREATMENT_LABELS[t.type] || t.type, anonymous ? "" : t.note || ""])
      ),
    },
  };
}
function ExportCard({ players, protocols, loading }) {
  const [anonymous, setAnonymous] = useState(true);
  const data = buildExports(players, protocols, anonymous);
  const items = [
    ["players", "選手一覧"],
    ["reports", "日報"],
    ["phases", "PHASE の日数"],
    ["treatments", "治療の記録"],
  ];
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
        <Download size={16} className="text-blue-600" /> 記録の書き出し
      </p>
      <label className="flex items-start gap-3 text-sm text-slate-700 mb-3">
        <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} className="mt-0.5 w-5 h-5 shrink-0 accent-blue-600" />
        名前を番号に置き換える（自由記述も外す）
      </label>
      <div className="grid grid-cols-2 gap-2">
        {items.map(([key, label]) => (
          <button
            key={key}
            disabled={loading || data[key].rows.length === 0}
            onClick={() => downloadCsv(data[key].file, data[key].header, data[key].rows)}
            className="py-2.5 rounded-lg border border-slate-300 text-sm text-slate-700 disabled:opacity-40"
          >
            {label}
            <span className="block text-[11px] text-slate-400">{data[key].rows.length}件</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// 指導者「その他」：怪我・重症度ごとの復帰日数（v15.60）。復帰の記録がなければカードを出さない
function ReturnDaysByInjuryCard({ orgId, players, protocols }) {
  const [injuries, setInjuries] = useState([]);
  useEffect(() => {
    let active = true;
    sbSelect(
      "injuries",
      `?org_id=eq.${encodeURIComponent(orgId)}&select=id,player_id,protocol_id,injury_date,reinjury_date,bamic_grade,jiss_grade`
    )
      .then((rows) => active && setInjuries(rows || []))
      .catch(() => {}); // 前の怪我を読めないときは、いまの怪我だけで数える
    return () => {
      active = false;
    };
  }, [orgId]);
  const groups = returnDaysByInjury(players, protocols, injuries);
  if (groups.length === 0) return null;
  const cells = (x) => (
    <>
      <td className="py-2 text-right whitespace-nowrap">{x.avg}日</td>
      <td className="py-2 text-right whitespace-nowrap">{x.min === x.max ? "—" : `${x.min}〜${x.max}日`}</td>
      <td className="py-2 text-right whitespace-nowrap">{x.n}件</td>
    </>
  );
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <TrendingUp size={16} className="text-blue-600" /> 怪我・重症度ごとの復帰日数
      </p>
      <p className="text-xs text-slate-500">受傷（再受傷）から最後の PHASE に入るまでの日数です。</p>
      {groups.map((g) => (
        <table key={g.protocol.id} className="w-full text-sm mt-4" aria-label={`${g.protocol.name}の復帰日数`}>
          <thead>
            <tr className="text-xs text-slate-500 border-b border-slate-200">
              <th className="py-1.5 text-left font-bold text-slate-700">{g.protocol.name}</th>
              <th className="py-1.5 text-right font-normal">平均</th>
              <th className="py-1.5 text-right font-normal">範囲</th>
              <th className="py-1.5 text-right font-normal">件数</th>
            </tr>
          </thead>
          <tbody>
            {g.grades.map((s) => (
              <React.Fragment key={s.key}>
                <tr className="border-b border-slate-100 font-bold text-slate-800">
                  <td className="py-2">
                    {s.label}{" "}
                    {s.subs.length === 1 && s.subs[0].label !== s.label && (
                      <span className="font-normal text-slate-500 ml-0.5">{s.subs[0].label}</span>
                    )}
                  </td>
                  {cells(s)}
                </tr>
                {s.subs.length > 1 &&
                  s.subs.map((x) => (
                    <tr key={x.key} className="border-b border-slate-100 text-slate-500">
                      <td className="py-2 pl-4">{x.label}</td>
                      {cells(x)}
                    </tr>
                  ))}
              </React.Fragment>
            ))}
            <tr className="font-bold text-slate-800 bg-slate-50">
              <td className="py-2">全体</td>
              {cells(g)}
            </tr>
          </tbody>
        </table>
      ))}
      <p className="text-xs text-slate-500 mt-3">3件未満の平均は参考値です。</p>
    </div>
  );
}

// 復帰した選手：復帰までの記録（PHASE ごとの日数と、日報の推移）
function RecoverySummary({ player, protocol }) {
  if (!player.completedAt) return null;
  const durations = computeOwnPhaseDurations(player.phaseHistory);
  // 受傷から最後の PHASE に入った日まで（復帰の日数の数え方。v15.29）
  const total = returnDaysOf(player, protocol);
  const phases = phaseRange(protocol).filter((n) => durations[n] !== undefined);
  const max = Math.max(1, ...phases.map((n) => durations[n]));
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <Trophy size={16} className="text-amber-500" /> 復帰までの記録
      </p>
      {total !== null && (
        <p className="text-2xl font-extrabold text-slate-800">
          {total}
          <span className="text-sm font-bold text-slate-500 ml-1">日（受傷から復帰まで）</span>
        </p>
      )}
      <div className="space-y-2 mt-3">
        {phases.map((n) => (
          <div key={n}>
            <div className="flex items-center justify-between text-xs mb-1">
              <span className={`font-bold ${PHASE_TEXT_COLORS[n]}`}>PHASE {n}</span>
              <span className="text-slate-500">{durations[n]}日</span>
            </div>
            <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
              <div className={`h-full ${PHASE_BG_COLORS[n]}`} style={{ width: `${Math.max(4, (durations[n] / max) * 100)}%` }} />
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs font-bold text-slate-600 mt-4 mb-2">日報の推移（全期間）</p>
      <SimpleTrendChart reports={player.reports} limit={null} />
    </div>
  );
}

// ------------------------------------------------------------------
// 種目の動きを確認する（v32）
//   指導者が種目ごとに動画の URL を登録できる。登録があればその動画を、なければ種目名で YouTube を検索した結果を開く。
// ------------------------------------------------------------------
function exerciseSearchUrl(name) {
  // 「Jump Lv3｜SL Hop 前後・左右」→「SL Hop 前後・左右」のように、種目名の部分だけで探す
  const q = String(name || "").split("｜").pop().replace(/[（(].*?[）)]/g, " ").replace(/\s+/g, " ").trim();
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q + " exercise")}`;
}

function ExerciseVideo({ exercise, videoUrl, canEdit, onSaved }) {
  const [open, setOpen] = useState(false);
  const url = safeHref(videoUrl);
  const embed = getYouTubeEmbedUrl(url);
  const linkClass = "inline-flex items-center gap-1 min-h-[36px] px-3 rounded-full border border-red-200 bg-white text-xs font-bold text-red-600";

  const edit = async () => {
    const next = await askText(`${exercise.name} の動画`, {
      body:
        exercise.org_id === VIDEO_MASTER_ORG
          ? "YouTube などの URL を貼り付けてください。すべての組織の同じ種目に出ます。空にすると、種目名での検索に戻ります。"
          : "YouTube などの URL を貼り付けてください。この組織の同じ種目に出ます。空にすると、共通の動画に戻ります。",
      initial: videoUrl || "",
      placeholder: "https://www.youtube.com/watch?v=...",
      okLabel: "保存する",
    });
    if (next === null) return;
    const value = next.trim();
    if (value && !safeHref(value)) {
      showMessage("保存できませんでした", { body: "https:// で始まる URL を貼り付けてください。" });
      return;
    }
    try {
      await sbRpc("exercise_video_set", { p_org_id: exercise.org_id, p_coach_password: "", p_name: exercise.name, p_url: value });
      onSaved?.(exercise.name, value || null);
    } catch (err) {
      showMessage("保存できませんでした", { body: errText(err) });
    }
  };

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2">
        {embed ? (
          <button onClick={() => setOpen((v) => !v)} className={linkClass} aria-expanded={open}>
            <Youtube size={14} /> {open ? "動画を閉じる" : "動きを見る"}
          </button>
        ) : (
          <a href={url || exerciseSearchUrl(exercise.name)} target="_blank" rel="noreferrer" className={linkClass}>
            <Youtube size={14} /> 動きを見る
          </a>
        )}
        {canEdit && (
          <button onClick={edit} className="min-h-[36px] px-3 rounded-full border border-slate-200 bg-white text-xs text-slate-500">
            {url ? "動画を変更" : "動画を登録"}
          </button>
        )}
      </div>
      {open && embed && (
        <div className="mt-2 aspect-video w-full rounded-lg overflow-hidden bg-black">
          <iframe
            src={embed}
            title={`${exercise.name} の動画`}
            className="w-full h-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------
// 面談メモ（v32）：面談の内容を指導者が書き、選手本人と指導者が読む
// ------------------------------------------------------------------
function MeetingNotes({ player, viewer }) {
  const [notes, setNotes] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(todayStr());
  const role = useStaffRole();
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const staff = viewer === "staff";

  useEffect(() => {
    let active = true;
    setNotes([]);
    setLoaded(false);
    sbSelect("meeting_notes", `?player_id=eq.${encodeURIComponent(player.id)}&select=*&order=held_on.desc.nullslast,created_at.desc`)
      .then((rows) => active && setNotes(rows || []))
      .catch((err) => active && staff && setError(errText(err)))
      .finally(() => active && setLoaded(true));
    return () => {
      active = false;
    };
  }, [player.id]);

  const add = async () => {
    const body = text.trim();
    if (!body) return;
    setSaving(true);
    setError(null);
    try {
      const [row] = await sbInsert("meeting_notes", { player_id: player.id, held_on: date || null, author_role: role, body });
      setNotes((prev) => [row, ...prev]);
      setText("");
      setOpen(false);
      // 選手に知らせる（チャットに1行残す。通知も届く）
      try {
        await sbInsert("messages", {
          player_id: player.id,
          sender: "staff",
          staff_role: role,
          content: `【面談の記録】${date ? date + " の" : ""}面談のメモを追加しました。「連絡・面談」で読めます。`,
        });
      } catch {
        // 知らせられなくても、メモは保存できている
      }
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };
  const remove = async (id) => {
    if (!(await askConfirm("この面談メモを削除しますか？", { body: "選手の画面からも消えます。", okLabel: "削除する", danger: true }))) return;
    try {
      await sbDelete("meeting_notes", id);
      setNotes((prev) => prev.filter((n) => n.id !== id));
    } catch (err) {
      setError(errText(err));
    }
  };

  // 選手側：メモがまだなければカードごと出さない
  if (!staff && (!loaded || notes.length === 0)) return null;

  return (
    <div className={`bg-white border border-slate-200 p-5 ${staff ? "rounded-xl" : "rounded-2xl shadow-sm"}`}>
      <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <History size={16} className="text-blue-600" /> 面談メモ
      </p>
      {staff && <p className="text-xs text-slate-400 mb-3">選手本人も読めます。</p>}
      {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
      {staff &&
        (open ? (
          <div className="space-y-2 mb-3">
            <div className="flex gap-2">
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="面談の日" className="flex-1 min-w-0 border border-slate-300 rounded-lg px-3 py-2.5 text-sm bg-white" />
            </div>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={6}
              placeholder="面談の内容を貼り付け"
              className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm"
            />
            <div className="flex gap-2">
              <button onClick={() => setOpen(false)} className="flex-1 py-2.5 rounded-lg border border-slate-300 text-sm text-slate-600">
                やめる
              </button>
              <button onClick={add} disabled={saving || !text.trim()} className="flex-1 py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:bg-slate-300">
                {saving ? "保存中..." : "保存して選手に知らせる"}
              </button>
            </div>
          </div>
        ) : (
          <button onClick={() => setOpen(true)} className="w-full mb-3 py-2.5 rounded-lg border border-dashed border-slate-300 text-sm font-bold text-slate-600">
            面談メモを追加
          </button>
        ))}
      <ul className="space-y-2">
        {notes.map((n) => (
          <li key={n.id} className="bg-slate-50 rounded-lg px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-600">
                {n.held_on || formatDateTimeJa(n.created_at)}
                <span className="font-normal text-slate-400 ml-1.5">{CHAT_STAFF_ROLE_LABELS[n.author_role] || "指導者"}</span>
              </p>
              {staff && (
                <button onClick={() => remove(n.id)} className="text-slate-300 hover:text-red-500 p-2 -m-2" aria-label="この面談メモを削除">
                  <Trash2 size={14} />
                </button>
              )}
            </div>
            <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed mt-1">{n.body}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------
// よくある質問（v32）：プロトコルごと。指導者がプロトコルの画面で編集し、選手はメニューで読む
// ------------------------------------------------------------------
function FaqList({ faq }) {
  const [openIdx, setOpenIdx] = useState(null);
  if (!faq || faq.length === 0) return null;
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-2 flex items-center gap-1.5">
        <HelpCircle size={16} className="text-blue-600" /> よくある質問
      </p>
      <ul className="divide-y divide-slate-100">
        {faq.map((f, i) => (
          <li key={i}>
            <button
              onClick={() => setOpenIdx(openIdx === i ? null : i)}
              aria-expanded={openIdx === i}
              className="w-full flex items-center justify-between gap-2 py-3 text-left text-sm font-bold text-slate-700"
            >
              {f.q}
              {openIdx === i ? <ChevronUp size={16} className="shrink-0 text-slate-400" /> : <ChevronDown size={16} className="shrink-0 text-slate-400" />}
            </button>
            {openIdx === i && <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-wrap pb-3">{f.a}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FaqEditor({ protocol, onSave }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [a, setA] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const faq = protocol.faq || [];
  const save = async (next) => {
    setSaving(true);
    setError(null);
    try {
      await onSave(protocol.id, next);
      return true;
    } catch (err) {
      setError(errText(err));
      return false;
    } finally {
      setSaving(false);
    }
  };
  const add = async () => {
    if (!q.trim() || !a.trim()) return;
    if (await save([...faq, { q: q.trim(), a: a.trim() }])) {
      setQ("");
      setA("");
    }
  };
  const remove = async (idx) => {
    if (!(await askConfirm("この質問を削除しますか？", { body: faq[idx].q, okLabel: "削除する", danger: true }))) return;
    save(faq.filter((_, i) => i !== idx));
  };
  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="mt-2 w-full flex items-center justify-between px-3 py-2.5 rounded-lg bg-slate-50 text-sm text-slate-600"
      >
        よくある質問 {faq.length}件
        <ChevronDown size={16} />
      </button>
    );
  }
  return (
    <div className="mt-2 rounded-lg bg-slate-50/60 border border-slate-100 p-3">
      <button onClick={() => setOpen(false)} className="w-full flex items-center justify-between text-xs font-bold text-slate-600 mb-2">
        よくある質問（選手の「補助トレ」に出ます）
        <ChevronUp size={16} />
      </button>
      <ul className="space-y-1.5 mb-2">
        {faq.map((f, i) => (
          <li key={i} className="bg-white border border-slate-100 rounded-lg px-3 py-2 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-bold text-slate-700">{f.q}</p>
              <p className="text-xs text-slate-500 whitespace-pre-wrap mt-0.5">{f.a}</p>
            </div>
            <button onClick={() => remove(i)} disabled={saving} className="text-slate-300 hover:text-red-500 p-2 -m-1 shrink-0" aria-label="この質問を削除">
              <Trash2 size={14} />
            </button>
          </li>
        ))}
      </ul>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="質問" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mb-1.5" />
      <textarea value={a} onChange={(e) => setA(e.target.value)} rows={2} placeholder="答え" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
      {error && <p className="text-xs text-red-500 mt-1">{error}</p>}
      <button onClick={add} disabled={saving || !q.trim() || !a.trim()} className="mt-1.5 px-4 py-2 rounded-lg bg-slate-800 text-white text-xs font-bold disabled:bg-slate-300">
        質問を追加
      </button>
    </div>
  );
}

// ------------------------------------------------------------------
// 日報の「本音」へのコメント・返信（v35）：チャットとは別に、日報1件ごとに残す
// ------------------------------------------------------------------
// 日報へのリアクション（v39）：返事を書かなくても、立場ごとに反応を返せる
const REPORT_REACTIONS = [
  { kind: "seen", label: "確認しました", icon: CheckCheck },
  { kind: "good", label: "いいね", icon: ThumbsUp },
  { kind: "cheer", label: "がんばろう", icon: Flame },
];
const roleOrder = (role) => CHAT_STAFF_ROLES.findIndex((o) => o.value === role);

function ReportReactions({ reactions, staff, role, busy, onToggle }) {
  const kinds = staff ? REPORT_REACTIONS : REPORT_REACTIONS.filter((k) => reactions.some((x) => x.kind === k.kind));
  if (kinds.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {kinds.map((k) => {
        const Icon = k.icon;
        const rows = reactions.filter((x) => x.kind === k.kind).sort((a, b) => roleOrder(a.author_role) - roleOrder(b.author_role));
        const roles = rows.map((x) => CHAT_STAFF_ROLE_LABELS[x.author_role] || "指導者").join("・");
        const mine = staff && rows.some((x) => x.author_role === role);
        const cls = `inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-full border text-[11px] font-bold ${
          mine ? "bg-blue-600 border-blue-600 text-white" : rows.length ? "bg-blue-50 border-blue-200 text-blue-700" : "bg-white border-slate-300 text-slate-500"
        }`;
        const inner = (
          <>
            <Icon size={13} />
            {k.label}
            {roles && <span className={`font-normal ${mine ? "text-blue-100" : "text-slate-500"}`}>{roles}</span>}
          </>
        );
        return staff ? (
          <button key={k.kind} onClick={() => onToggle(k.kind)} disabled={busy} aria-pressed={mine} className={`${cls} disabled:opacity-60`}>
            {inner}
          </button>
        ) : (
          <span key={k.kind} className={cls}>
            {inner}
          </span>
        );
      })}
    </div>
  );
}

// 選手が見返すときの、その日の記録（数字だけ並べる）
function ReportSummaryLine({ r }) {
  const items = [
    ["痛み", r.vas],
    ["疲労", r.fatigue],
    ["睡眠", r.sleepQuality],
    ["RPE", r.rpe],
    ["恐怖心", r.fear],
  ].filter(([, v]) => v !== null && v !== undefined);
  return (
    <p className="text-xs text-slate-600 mt-0.5 flex flex-wrap gap-x-2.5 gap-y-0.5 items-center">
      {items.map(([k, v]) => (
        <span key={k}>
          {k} <span className="font-bold text-slate-800">{v}</span>
        </span>
      ))}
      {r.mental ? <span className="text-base leading-none">{MENTAL_FACES[r.mental - 1]}</span> : null}
      {r.slippingContact ? <span>抜ける接地あり</span> : null}
    </p>
  );
}

// 日報に返事（リアクション・コメント）が付いた・消えたことを、指導者トップの「まだ返事していない日報」に知らせる
const reportReplySubs = new Set();
function notifyReportReplied() {
  reportReplySubs.forEach((f) => f());
}
// 指導者トップ：リアクションも指導者のコメントもまだ付いていない日報（送信から24時間以内・デモの選手と復帰者リストの選手は除く。作者の指示 2026-10-31）
const UNREPLIED_HOURS = 24;
function isRecentReport(r, nowMs) {
  const t = r.createdAt ? Date.parse(r.createdAt) : NaN;
  if (!Number.isNaN(t)) return nowMs - t <= UNREPLIED_HOURS * 3600000;
  // 送信時刻がないときは日付で（今日と昨日）
  return Boolean(r.date) && r.date >= localDateStr(new Date(nowMs - 86400000));
}
function formatReportDate(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  if (!m) return date || "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）`;
}
// v15.38：指導者の選手タブの一番上に、今日・明日の面談を出す（日程調整タブを開かなくても分かるように）
//   今日の面談は、始まって1時間たつまで出す。押すとその選手の詳細を開く
function TodayMeetings({ slots, players, onOpen }) {
  const now = new Date();
  const today = localDateStr(now);
  const t = new Date(now);
  t.setDate(t.getDate() + 1);
  const tomorrow = localDateStr(t);
  const list = (slots || [])
    .filter((s) => s.bookedBy && s.datetime)
    .filter((s) => {
      const day = s.datetime.slice(0, 10);
      if (day === tomorrow) return true;
      if (day !== today) return false;
      return parseDatetime(s.datetime).getTime() > now.getTime() - 3600000;
    })
    .map((s) => ({ slot: s, player: players.find((p) => p.id === s.bookedBy) || null }))
    .filter((x) => x.player)
    .sort((a, b) => a.slot.datetime.localeCompare(b.slot.datetime));
  if (list.length === 0) return null;
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 print:hidden" data-testid="today-meetings">
      <p className="text-sm font-bold text-slate-700 flex items-center gap-1.5 mb-2">
        <CalendarRange size={16} className="text-blue-600" /> 今日・明日の面談
        <span className="bg-blue-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">{list.length}</span>
      </p>
      <ul className="divide-y divide-slate-100">
        {list.map(({ slot, player }) => (
          <li key={slot.id} className="flex items-center justify-between gap-2 py-2.5">
            <button onClick={() => onOpen(player.id)} className="min-w-0 flex-1 text-left hover:bg-slate-50 flex items-center gap-2">
              <span
                className={`shrink-0 text-[11px] font-bold px-2 py-0.5 rounded-full ${
                  slot.datetime.slice(0, 10) === today ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600"
                }`}
              >
                {slot.datetime.slice(0, 10) === today ? "今日" : "明日"} {slot.datetime.slice(11, 16)}
              </span>
              <span className="text-sm font-semibold text-slate-800 truncate">{player.name}</span>
            </button>
            {slot.zoomUrl ? (
              <a href={slot.zoomUrl} target="_blank" rel="noreferrer" className="shrink-0 text-xs font-bold text-blue-600 underline">
                URLを開く
              </a>
            ) : (
              <span className="shrink-0 text-[11px] text-slate-400">URL未登録</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function UnrepliedReports({ players, onOpen }) {
  const nowMin = Math.floor(Date.now() / 60000); // 1分ごとに対象を見直す
  const candidates = useMemo(
    () =>
      players
        // 怪我人と、復帰して間もない（復帰者リストに移る前の）選手だけ。怪我をしていない人の毎日の記録は含めない
        .filter((p) => !p.isDemo && (isInjured(p) || (p.protocolId && !isGraduatedOut(p))))
        .flatMap((p) => p.reports.filter((r) => isRecentReport(r, nowMin * 60000)).map((r) => ({ player: p, report: r })))
        .sort((a, b) => b.report.date.localeCompare(a.report.date) || Number(b.report.id) - Number(a.report.id)),
    [players, nowMin]
  );
  const ids = candidates.map((c) => c.report.id).join(",");
  const [replied, setReplied] = useState(null); // 返事の付いた日報の ID。読めないとき（DB の更新前など）は null でカードを出さない
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!ids) {
      setReplied(new Set());
      return undefined;
    }
    let active = true;
    const load = () =>
      Promise.all([
        sbSelect("report_reactions", `?report_id=in.(${ids})&select=report_id`),
        sbSelect("report_comments", `?report_id=in.(${ids})&sender=eq.staff&select=report_id,sender`),
      ])
        .then(([reactions, comments]) => {
          if (!active) return;
          const done = new Set((reactions || []).map((x) => String(x.report_id)));
          (comments || []).filter((c) => c.sender === "staff").forEach((c) => done.add(String(c.report_id)));
          setReplied(done);
        })
        .catch(() => active && setReplied(null));
    load();
    reportReplySubs.add(load);
    const timer = setInterval(load, 60000);
    return () => {
      active = false;
      reportReplySubs.delete(load);
      clearInterval(timer);
    };
  }, [ids]);

  if (!replied) return null;
  const list = candidates.filter((c) => !replied.has(String(c.report.id)));
  if (list.length === 0) return null;
  const shown = showAll ? list : list.slice(0, 3);

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-4 print:hidden" data-testid="unreplied-reports">
      <p className="text-sm font-bold text-slate-700 flex items-center gap-1.5 mb-2">
        <MessageCircle size={16} className="text-blue-600" /> まだ返事していない日報
        <span className="bg-blue-600 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">{list.length}</span>
      </p>
      <ul className="divide-y divide-slate-100">
        {shown.map(({ player, report }) => (
          <li key={report.id}>
            <button
              onClick={() => onOpen(player.id, report.id)}
              className="w-full flex items-center justify-between gap-2 py-2.5 text-left hover:bg-slate-50"
            >
              <span className="min-w-0">
                <span className="text-sm font-semibold text-slate-800">{player.name}</span>
                <span className="text-xs text-slate-500 ml-2">{formatReportDate(report.date)}</span>
                {(report.honne || "").trim() && (
                  <span className="block text-xs text-slate-500 truncate mt-0.5">{report.honne.trim()}</span>
                )}
              </span>
              <span className="flex items-center gap-1 shrink-0">
                {painJumpOf(player, report) ? (
                  <PainJumpBadge jump={painJumpOf(player, report)} />
                ) : (
                  <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">痛み {report.vas}</span>
                )}
                <ChevronRight size={16} className="text-slate-400" />
              </span>
            </button>
          </li>
        ))}
      </ul>
      {list.length > 3 && (
        <button onClick={() => setShowAll((v) => !v)} className="w-full text-xs text-blue-600 font-bold pt-2">
          {showAll ? "閉じる" : `すべて表示（${list.length}件）`}
        </button>
      )}
    </div>
  );
}

function ReportThread({ player, viewer, focusReportId = null, focusAt = null }) {
  const staff = viewer === "staff";
  const [comments, setComments] = useState([]);
  const [reactions, setReactions] = useState([]);
  const [reactionsReady, setReactionsReady] = useState(false); // DB の更新（v39）前は出さない
  const [openId, setOpenId] = useState(null); // 入力欄を開いている日報
  const [showAll, setShowAll] = useState(false);
  const [text, setText] = useState("");
  const role = useStaffRole();
  const [saving, setSaving] = useState(false);
  const [reacting, setReacting] = useState(false);
  const [error, setError] = useState(null);

  const loadReactions = () =>
    sbSelect("report_reactions", `?player_id=eq.${encodeURIComponent(player.id)}&select=*&order=created_at.asc`)
      .then((rows) => {
        setReactions(rows || []);
        setReactionsReady(true);
      })
      .catch(() => setReactionsReady(false));

  useEffect(() => {
    let active = true;
    setComments([]);
    setReactions([]);
    setOpenId(null);
    sbSelect("report_comments", `?player_id=eq.${encodeURIComponent(player.id)}&select=*&order=created_at.asc`)
      .then((rows) => active && setComments(rows || []))
      .catch((err) => active && staff && setError(errText(err)));
    sbSelect("report_reactions", `?player_id=eq.${encodeURIComponent(player.id)}&select=*&order=created_at.asc`)
      .then((rows) => {
        if (!active) return;
        setReactions(rows || []);
        setReactionsReady(true);
      })
      .catch(() => active && setReactionsReady(false));
    return () => {
      active = false;
    };
  }, [player.id]);

  const of = (reportId) => comments.filter((c) => String(c.report_id) === String(reportId));
  const reactionsOf = (reportId) => reactions.filter((x) => String(x.report_id) === String(reportId));
  const all = player.reports.slice().reverse(); // 新しい順
  // 指導者：本音・コメント・リアクションのある日報（最新の日報は必ず）。選手：自分の日報すべて（返事がなくても見返せる）
  const isFocus = (r) => focusReportId !== null && String(r.id) === String(focusReportId);
  const list = staff
    ? all.filter((r, i) => i === 0 || isFocus(r) || of(r.id).length > 0 || reactionsOf(r.id).length > 0 || (r.honne || "").trim())
    : all;
  const shown = showAll ? list.slice(0, 30) : list.slice(0, 3);

  // 「まだ返事していない日報」から開いたとき：その日報まで画面を送り、すぐ返事できるようにする
  useEffect(() => {
    if (focusReportId === null) return undefined;
    const idx = list.findIndex(isFocus);
    if (idx >= 3) setShowAll(true);
    const timer = setTimeout(() => {
      document.getElementById(`report-${focusReportId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 120);
    return () => clearTimeout(timer);
  }, [focusReportId, focusAt]);

  const toggleReaction = async (report, kind) => {
    const mine = reactions.find((x) => String(x.report_id) === String(report.id) && x.kind === kind && x.author_role === role);
    setReacting(true);
    setError(null);
    try {
      if (mine) {
        await sbDelete("report_reactions", mine.id);
        setReactions((prev) => prev.filter((x) => x.id !== mine.id));
      } else {
        const [row] = await sbInsert("report_reactions", { report_id: report.id, player_id: player.id, author_role: role, kind });
        setReactions((prev) => [...prev, row]);
      }
      notifyReportReplied();
    } catch (err) {
      // 同じ立場のほかの人が先に付けていた場合など。最新の状態を読み直す
      if (err.status === 409) await loadReactions();
      else setError(errText(err));
    } finally {
      setReacting(false);
    }
  };

  const send = async (report) => {
    const body = text.trim();
    if (!body) return;
    setSaving(true);
    setError(null);
    try {
      const [row] = await sbInsert("report_comments", {
        report_id: report.id,
        player_id: player.id,
        sender: staff ? "staff" : "player",
        author_role: staff ? role : null,
        author_name: null,
        body,
      });
      setComments((prev) => [...prev, row]);
      setText("");
      setOpenId(null);
      if (staff) notifyReportReplied();
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };
  const remove = async (id) => {
    if (!(await askConfirm("このコメントを削除しますか？", { body: "選手の画面からも消えます。", okLabel: "削除する", danger: true }))) return;
    try {
      await sbDelete("report_comments", id);
      setComments((prev) => prev.filter((c) => c.id !== id));
      notifyReportReplied();
    } catch (err) {
      setError(errText(err));
    }
  };

  if (list.length === 0) return null;

  return (
    <div className={staff ? "mt-3" : "bg-white rounded-2xl border border-slate-200 p-5 shadow-sm"}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className={`font-bold text-slate-700 flex items-center gap-1.5 ${staff ? "text-xs" : "text-sm"}`}>
          <MessageCircle size={staff ? 14 : 16} className="text-blue-600" /> {staff ? "練習日誌とコメント" : "これまでの日報"}
        </p>
      </div>
      {error && <p className="text-xs text-red-500 mb-2">{error}</p>}
      <ul className="space-y-2">
        {shown.map((r) => (
          <li key={r.id} id={`report-${r.id}`} className={`bg-slate-50 rounded-lg p-3 scroll-mt-24 ${isFocus(r) ? "ring-2 ring-blue-400" : ""}`}>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold text-slate-500">{r.date}</p>
              {staff && painJumpOf(player, r) && <PainJumpBadge jump={painJumpOf(player, r)} />}
            </div>
            {!staff && <ReportSummaryLine r={r} />}
            {staff || (r.honne || "").trim() ? (
              <p className={`text-sm whitespace-pre-wrap leading-relaxed mt-0.5 ${(r.honne || "").trim() ? "text-slate-800" : "text-slate-400"}`}>
                {(r.honne || "").trim() || "練習日誌の記入なし"}
              </p>
            ) : null}
            {reactionsReady && (
              <ReportReactions reactions={reactionsOf(r.id)} staff={staff} role={role} busy={reacting} onToggle={(kind) => toggleReaction(r, kind)} />
            )}
            {of(r.id).map((c) => (
              <div key={c.id} className={`mt-2 rounded-lg px-3 py-2 border ${c.sender === "player" ? "bg-white border-slate-200 ml-6" : "bg-blue-50 border-blue-100 mr-6"}`}>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] text-slate-500">
                    <span className="font-bold text-slate-700">
                      {c.sender === "player" ? (staff ? player.name : "自分") : CHAT_STAFF_ROLE_LABELS[c.author_role] || "指導者"}
                    </span>
                    {c.sender !== "player" && c.author_name && <span className="ml-1">{c.author_name}</span>}
                    <span className="ml-1.5">{formatDateTimeJa(c.created_at)}</span>
                  </p>
                  {staff && c.sender !== "player" && (
                    <button onClick={() => remove(c.id)} className="text-slate-300 hover:text-red-500 p-2 -m-2" aria-label="このコメントを削除">
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
                <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed mt-0.5">{c.body}</p>
              </div>
            ))}
            {openId === r.id ? (
              <div className="mt-2 space-y-2">
                {staff && (
                  <QuickReplies
                    orgId={player.orgId || readSession(ORG_SESSION_KEY)?.id}
                    onPick={(v) => setText((t) => (t.trim() ? `${t}\n${v}` : v))}
                  />
                )}
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  rows={3}
                  maxLength={2000}
                  placeholder={staff ? "コメント" : "返信"}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2.5 text-sm bg-white"
                />
                <div className="flex gap-2">
                  <button onClick={() => { setOpenId(null); setError(null); }} className="flex-1 py-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-600">
                    やめる
                  </button>
                  <button onClick={() => send(r)} disabled={saving || !text.trim()} className="flex-1 py-2.5 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:bg-slate-300">
                    {saving ? "送信中..." : "送る"}
                  </button>
                </div>
              </div>
            ) : (
              (staff || of(r.id).length > 0) && (
                <button
                  onClick={() => { setOpenId(r.id); setText(""); setError(null); }}
                  className="mt-2 min-h-[36px] px-3 rounded-full border border-slate-300 bg-white text-xs font-bold text-slate-600"
                >
                  {staff ? "コメントする" : "返信する"}
                </button>
              )
            )}
          </li>
        ))}
      </ul>
      {!showAll && list.length > 3 && (
        <button onClick={() => setShowAll(true)} className="mt-2 w-full py-2.5 rounded-lg bg-slate-50 text-xs font-bold text-slate-600">
          以前の日報を見る
        </button>
      )}
    </div>
  );
}

// 画面下のタブの中身（選手・指導者で共通）
function BottomTabs({ tabs, active, onChange }) {
  return (
    <div className="max-w-md mx-auto grid lg:flex lg:flex-col lg:max-w-none lg:gap-1 lg:px-3" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
      {tabs.map((t) => {
        const Icon = t.icon;
        const on = active === t.key;
        return (
          <button
            key={t.key}
            onClick={() => onChange(t.key)}
            aria-current={on ? "page" : undefined}
            className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[56px] text-[11px] font-bold whitespace-nowrap lg:flex-row lg:justify-start lg:gap-3 lg:min-h-[44px] lg:px-3 lg:rounded-lg lg:text-sm ${
              on ? "text-blue-600 lg:bg-blue-50" : "text-slate-400 lg:text-slate-500 lg:hover:bg-slate-50"
            }`}
          >
            <Icon size={22} strokeWidth={on ? 2.4 : 2} />
            {t.label}
            {t.badge > 0 && (
              <span className="absolute top-1.5 left-1/2 ml-2 lg:static lg:ml-auto min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] leading-[18px] text-center">
                {t.badge > 9 ? "9+" : t.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ============================================================
// 患部外トレーニング / ハムストリング分類 / 累積メニュー
// （元 RehabModules.jsx。単一ファイルで動かすため統合）
// ============================================================
// ============================================================
// 定数
// ============================================================
const LOAD_LABELS = {
  unloaded: "免荷で可",
  partial: "部分荷重",
  full: "全荷重",
};
const LOAD_BADGE = {
  unloaded: "bg-green-100 text-green-700",
  partial: "bg-amber-100 text-amber-700",
  full: "bg-red-100 text-red-700",
};
const REGION_LABELS = {
  whole_body: "全身",
  upper_body: "上半身",
  hip: "股関節",
  trunk: "体幹",
  spine: "脊柱・骨盤",
  thorax: "胸椎・胸郭",
  knee: "膝",
  foot_ankle: "足部・足関節",
  calf: "下腿・ふくらはぎ",
  single_leg: "片脚支持",
  sprint: "スプリント",
};

// 傷害別プリセット（高野さんの「疲労骨折は免荷だけ、ふくらはぎはカーフ系」という運用をそのまま形に）
const OFFSITE_PRESETS = [
  { key: "all", label: "すべて表示", load: "all", region: "all" },
  { key: "stress_fracture", label: "疲労骨折（免荷のみ）", load: "unloaded", region: "all" },
  { key: "calf", label: "下腿・ふくらはぎ", load: "all", region: "calf" },
  { key: "foot_ankle", label: "足部・足関節", load: "all", region: "foot_ankle" },
  { key: "knee", label: "膝", load: "all", region: "knee" },
  { key: "hamstring", label: "ハムストリング（患部ライン優先）", load: "all", region: "all" },
];

const BAMIC_GRADES = ["0a", "0b", "1a", "1b", "1c", "2a", "2b", "2c", "3a", "3b", "3c", "4"];
const BAMIC_NOTES = {
  a: "a：筋膜／筋周膜",
  b: "b：筋腱移行部",
  c: "c：腱内（intratendinous）",
};
const HAMSTRING_MUSCLES = [
  { value: "semimembranosus", label: "半膜様筋" },
  { value: "semitendinosus", label: "半腱様筋" },
  { value: "biceps_femoris", label: "大腿二頭筋" },
];
const HAMSTRING_LOCATIONS = [
  { value: "proximal", label: "近位" },
  { value: "mid_distal", label: "中間位〜遠位" },
];
// JISS 分類（筋損傷の MRI 分類）：部位（I型＝筋線維部、II型＝筋腱移行部（腱膜）、III型＝筋腱付着部）×
//   腱膜・腱の損傷の度（1度＝輪郭が保たれる軽い損傷、2度＝部分断裂、3度＝完全断裂）。I型には度を付けない（v50。作者の指摘 2026-12-12）
const JISS_GRADES = [
  { value: "I", label: "I型" },
  { value: "II-1", label: "II型 1度" },
  { value: "II-2", label: "II型 2度" },
  { value: "II-3", label: "II型 3度" },
  { value: "III-1", label: "III型 1度" },
  { value: "III-2", label: "III型 2度" },
  { value: "III-3", label: "III型 3度" },
];
const JISS_NOTES = ["I型：筋線維部", "II型：筋腱移行部（腱膜）", "III型：筋腱付着部", "1度：軽い損傷", "2度：部分断裂", "3度：完全断裂"];
// v49 の度なしの値（II / III）も読めるようにしておく
const JISS_LABELS = { II: "II型", III: "III型", ...Object.fromEntries(JISS_GRADES.map((g) => [g.value, g.label])) };
const MUSCLE_LABELS = Object.fromEntries(HAMSTRING_MUSCLES.map((m) => [m.value, m.label]));
const LOCATION_LABELS = Object.fromEntries(HAMSTRING_LOCATIONS.map((l) => [l.value, l.label]));

// ============================================================
// 換算ヘルパー（DBに換算結果は持たず、表示のたびに計算する）
// ============================================================
function toActualLoadKg(percentBw, bodyWeightKg) {
  if (!percentBw || !bodyWeightKg) return null;
  return Math.round(((Number(bodyWeightKg) * Number(percentBw)) / 100) * 10) / 10;
}
function toActualTimeSec(percentSpeed, baselineTimeSec) {
  if (!percentSpeed || !baselineTimeSec) return null;
  return Math.round((Number(baselineTimeSec) / (Number(percentSpeed) / 100)) * 100) / 100;
}

// ============================================================
// 選手の基準値（体重・基準タイム）— 本人も指導者も編集できる
// ============================================================
function AthleteMetricsCard({ player, onSaved }) {
  const [weight, setWeight] = useState(player.bodyWeightKg ?? "");
  const [time, setTime] = useState(player.baselineTimeSec ?? "");
  const [dist, setDist] = useState(player.baselineDistanceM ?? 100);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      const patch = {
        body_weight_kg: weight === "" ? null : Number(weight),
        baseline_time_sec: time === "" ? null : Number(time),
        baseline_distance_m: dist === "" ? null : Number(dist),
      };
      await sbUpdate("players", player.id, patch);
      // 変更の履歴を残す
      await sbInsert("player_metric_history", {
        player_id: player.id,
        body_weight_kg: patch.body_weight_kg,
        baseline_time_sec: patch.baseline_time_sec,
        baseline_distance_m: patch.baseline_distance_m,
      });
      onSaved?.({
        bodyWeightKg: patch.body_weight_kg,
        baselineTimeSec: patch.baseline_time_sec,
        baselineDistanceM: patch.baseline_distance_m,
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      showMessage("保存できませんでした", { body: errText(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <Scale size={16} className="text-blue-600" /> 基準値（%BW・走速度%の換算に使用）
      </p>
      <p className="text-[11px] text-slate-400 mb-3">
        補助トレーニングの「+10%BW」「@82%」を、実際の重さ・タイムに換算します。
      </p>
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="text-[10px] text-slate-500">体重 (kg)</label>
          <input
            type="number"
            step="0.1"
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
            className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5"
          />
        </div>
        <div>
          <label className="text-[10px] text-slate-500">基準タイム (秒)</label>
          <input
            type="number"
            step="0.01"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5"
          />
        </div>
        <div>
          <label className="text-[10px] text-slate-500">その距離 (m)</label>
          <input
            type="number"
            value={dist}
            onChange={(e) => setDist(e.target.value)}
            className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5"
          />
        </div>
      </div>
      <div className="flex items-center gap-2 mt-3">
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 rounded-lg bg-slate-800 text-white text-xs font-medium hover:bg-slate-700 disabled:bg-slate-300"
        >
          {saving ? "保存中..." : "保存"}
        </button>
        {saved && <span className="text-xs text-green-600">保存しました</span>}
      </div>
    </div>
  );
}

// ============================================================
// JISS 分類（v49。短内転筋肉離れなど classificationScheme === "jiss" のプロトコル）
//   同じ病名（プロトコル）・同じ JISS 分類の選手とだけ比べる（DB の same_injury_* 関数）
// ============================================================
function JissClassificationCard({ player, protocol, readOnly, onSaved }) {
  const [grade, setGrade] = useState(player.jissGrade ?? "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setGrade(player.jissGrade ?? "");
  }, [player.id, player.jissGrade]);

  if (protocol?.classificationScheme !== "jiss") return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      await sbUpdate("players", player.id, { jiss_grade: grade || null });
      onSaved?.({ jissGrade: grade || null });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      showMessage("保存できませんでした", { body: errText(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <Activity size={16} className="text-blue-600" /> {protocol.name}の分類
      </p>
      {readOnly ? (
        <p className="text-sm text-slate-700">{jissLabel(player) ?? "未登録（指導者が入力します）"}</p>
      ) : (
        <>
          <label className="text-[10px] text-slate-500">JISS分類</label>
          <select
            value={grade}
            onChange={(e) => setGrade(e.target.value)}
            className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5 bg-white"
          >
            <option value="">未選択</option>
            {JISS_GRADES.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
          </select>
          <p className="text-[10px] text-slate-400 mt-2">{JISS_NOTES.join("／")}</p>
          <div className="flex items-center gap-2 mt-3">
            <button
              onClick={handleSave}
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-slate-800 text-white text-xs font-medium hover:bg-slate-700 disabled:bg-slate-300"
            >
              {saving ? "保存中..." : "分類を保存"}
            </button>
            {saved && <span className="text-xs text-green-600">保存しました</span>}
          </div>
        </>
      )}
    </div>
  );
}

// ============================================================
// ハムストリング分類の分岐（BAMIC × 筋 × 部位）
//   プロトコル一覧は増やさず、ハムストリングを選んだ選手にだけ出す
// ============================================================
function HamstringClassificationCard({ orgId, player, protocol, readOnly, onSaved }) {
  const [grade, setGrade] = useState(player.bamicGrade ?? "");
  const [muscle, setMuscle] = useState(player.hamstringMuscle ?? "");
  const [location, setLocation] = useState(player.hamstringLocation ?? "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [stats, setStats] = useState(null);

  const isHamstring = protocol?.classificationScheme === "hamstring";

  const [cohorts, setCohorts] = useState([]);
  const [showCohorts, setShowCohorts] = useState(false);

  // 組織内の全分類バリアントの実績（比較用）
  useEffect(() => {
    let active = true;
    if (!isHamstring) {
      setCohorts([]);
      return;
    }
    sbSelect(
      "hamstring_recovery_by_classification",
      `?org_id=eq.${encodeURIComponent(orgId)}&select=*&order=avg_days.asc`
    )
      .then((rows) => {
        if (active) setCohorts(rows || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [orgId, isHamstring, player.completedAt]);

  useEffect(() => {
    let active = true;
    if (!isHamstring || !player.bamicGrade || !player.hamstringMuscle || !player.hamstringLocation) {
      setStats(null);
      return;
    }
    sbSelect(
      "hamstring_recovery_by_classification",
      `?org_id=eq.${encodeURIComponent(orgId)}` +
        `&bamic_grade=eq.${encodeURIComponent(player.bamicGrade)}` +
        `&hamstring_muscle=eq.${encodeURIComponent(player.hamstringMuscle)}` +
        `&hamstring_location=eq.${encodeURIComponent(player.hamstringLocation)}&select=*`
    )
      .then((rows) => {
        if (active) setStats(rows?.[0] ?? null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [orgId, isHamstring, player.bamicGrade, player.jissGrade, player.hamstringMuscle, player.hamstringLocation]);

  if (!isHamstring) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      const patch = {
        bamic_grade: grade || null,
        hamstring_muscle: muscle || null,
        hamstring_location: location || null,
      };
      await sbUpdate("players", player.id, patch);
      onSaved?.({
        bamicGrade: patch.bamic_grade,
        hamstringMuscle: patch.hamstring_muscle,
        hamstringLocation: patch.hamstring_location,
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      showMessage("保存できませんでした", { body: errText(err) });
    } finally {
      setSaving(false);
    }
  };

  const summary =
    player.bamicGrade && player.hamstringMuscle && player.hamstringLocation
      ? `BAMIC ${player.bamicGrade}／${MUSCLE_LABELS[player.hamstringMuscle] ?? player.hamstringMuscle ?? "—"}／${
          LOCATION_LABELS[player.hamstringLocation] ?? player.hamstringLocation ?? "—"
        }`
      : null;

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
        <Activity size={16} className="text-blue-600" /> ハムストリング損傷の分類
      </p>

      {readOnly ? (
        <p className="text-sm text-slate-700">{summary ?? "未登録（指導者が入力します）"}</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="text-[10px] text-slate-500">BAMIC</label>
              <select
                value={grade}
                onChange={(e) => setGrade(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5 bg-white"
              >
                <option value="">未選択</option>
                {BAMIC_GRADES.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[10px] text-slate-500">損傷筋</label>
              <select
                value={muscle}
                onChange={(e) => setMuscle(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5 bg-white"
              >
                <option value="">未選択</option>
                {HAMSTRING_MUSCLES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[10px] text-slate-500">部位</label>
              <select
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm mt-0.5 bg-white"
              >
                <option value="">未選択</option>
                {HAMSTRING_LOCATIONS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-[10px] text-slate-400 mt-2">
            {BAMIC_NOTES.a}／{BAMIC_NOTES.b}／{BAMIC_NOTES.c}
          </p>
          <div className="flex items-center gap-2 mt-3">
            <button
              onClick={handleSave}
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-slate-800 text-white text-xs font-medium hover:bg-slate-700 disabled:bg-slate-300"
            >
              {saving ? "保存中..." : "分類を保存"}
            </button>
            {saved && <span className="text-xs text-green-600">保存しました</span>}
          </div>
        </>
      )}

      {stats && stats.sample_size > 0 && (
        <div className="mt-3 pt-3 border-t border-slate-100">
          <p className="text-xs text-blue-600 flex items-start gap-1">
            <TrendingUp size={14} className="shrink-0 mt-0.5" />
            同じ分類（{summary}）で PHASE {phaseCountOf(protocol)} に入った{stats.sample_size}人の、受傷からの日数は
            平均 {stats.avg_days}日（最短 {stats.min_days}日 / 最長 {stats.max_days}日）でした。
            {stats.sample_size < 3 && "件数が少ないため参考値です。"}
          </p>
        </div>
      )}
      {summary && (!stats || stats.sample_size === 0) && (
        <p className="text-[11px] text-slate-400 mt-3 pt-3 border-t border-slate-100">
          この分類で PHASE {phaseCountOf(protocol)} に入った選手の記録は、まだありません。
        </p>
      )}

      {cohorts.length > 0 && (
        <div className="mt-3 pt-3 border-t border-slate-100">
          <button
            onClick={() => setShowCohorts((v) => !v)}
            className="text-[11px] text-blue-600 hover:underline"
          >
            {showCohorts ? "分類別の比較を閉じる" : `分類別の比較を見る（${cohorts.length}分類）`}
          </button>
          {showCohorts && (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-[10px] border-collapse">
                <thead>
                  <tr className="text-left border-b border-slate-200 text-slate-500">
                    <th className="py-1 pr-2">BAMIC</th>
                    <th className="py-1 pr-2">損傷筋</th>
                    <th className="py-1 pr-2">部位</th>
                    <th className="py-1 pr-2 text-right">平均</th>
                    <th className="py-1 pr-2 text-right">範囲</th>
                    <th className="py-1 text-right">n</th>
                  </tr>
                </thead>
                <tbody>
                  {cohorts.map((c, i) => {
                    const isMine =
                      c.bamic_grade === player.bamicGrade &&
                      c.hamstring_muscle === player.hamstringMuscle &&
                      c.hamstring_location === player.hamstringLocation;
                    return (
                      <tr
                        key={i}
                        className={`border-b border-slate-100 ${
                          isMine ? "bg-blue-50 font-bold text-blue-700" : "text-slate-600"
                        }`}
                      >
                        <td className="py-1 pr-2">{c.bamic_grade ?? "—"}</td>
                        <td className="py-1 pr-2">{MUSCLE_LABELS[c.hamstring_muscle] ?? "—"}</td>
                        <td className="py-1 pr-2">{LOCATION_LABELS[c.hamstring_location] ?? "—"}</td>
                        <td className="py-1 pr-2 text-right">{c.avg_days}日</td>
                        <td className="py-1 pr-2 text-right">
                          {c.min_days}〜{c.max_days}
                        </td>
                        <td className="py-1 text-right">
                          {c.sample_size}
                          {c.sample_size < 3 && (
                            <span className="block text-[9px] text-slate-400">参考値</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="text-[10px] text-slate-400 mt-1">
                PHASE {phaseCountOf(protocol)} に入った選手のみ集計。青がこの選手の分類。
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================
// 患部外トレーニング（11領域）
//   coach: 共通リストから選ぶ＋リストにない種目を個別に追加（v38） / player: 選ばれたものを閲覧
// ============================================================
function OffsiteTrainingPanel({ orgId, player, readOnly, onChanged }) {
  const [domains, setDomains] = useState([]);
  const [items, setItems] = useState([]);
  const [selected, setSelected] = useState([]); // item_id の配列
  // 個別に足した種目（v38 の表）。表がまだない DB では null のまま＝欄を出さない
  const [custom, setCustom] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadFilter, setLoadFilter] = useState("all");
  const [regionFilter, setRegionFilter] = useState("all");
  const [showList, setShowList] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState("");
  const [newLoad, setNewLoad] = useState("full");
  const [newNote, setNewNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      sbSelect(
        "offsite_domains",
        `?or=(org_id.is.null,org_id.eq.${encodeURIComponent(orgId)})&select=*&order=sort_order.asc`
      ),
      sbSelect("offsite_items", `?select=*&order=sort_order.asc`),
      sbSelect(
        "player_offsite_selections",
        `?player_id=eq.${encodeURIComponent(player.id)}&select=item_id`
      ),
      sbSelect(
        "player_offsite_custom_items",
        `?player_id=eq.${encodeURIComponent(player.id)}&select=*&order=created_at.asc`
      ).catch(() => null),
    ])
      .then(([d, i, s, c]) => {
        if (!active) return;
        setDomains(d || []);
        setItems(i || []);
        setSelected((s || []).map((r) => r.item_id));
        setCustom(Array.isArray(c) ? c : null);
      })
      .catch((err) => active && setError(errText(err)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [orgId, player.id]);

  const applyPreset = (preset) => {
    setLoadFilter(preset.load);
    setRegionFilter(preset.region);
  };

  const toggle = async (itemId) => {
    const isSelected = selected.includes(itemId);
    setSelected((prev) => (isSelected ? prev.filter((x) => x !== itemId) : [...prev, itemId]));
    try {
      if (isSelected) {
        await sb_deleteSelection(player.id, itemId);
      } else {
        await sbInsert("player_offsite_selections", { player_id: player.id, item_id: itemId });
      }
      onChanged?.();
    } catch (err) {
      setError(errText(err));
    }
  };

  const addCustom = async () => {
    const name = newName.trim();
    if (!name) {
      setError("種目名を入れてください。");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const [row] = await sbInsert("player_offsite_custom_items", {
        player_id: player.id,
        name,
        load_type: newLoad,
        note: newNote.trim() || null,
      });
      setCustom((prev) => [...(prev || []), row]);
      setNewName("");
      setNewNote("");
      setNewLoad("full");
      setShowAdd(false);
      onChanged?.();
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  };

  const removeCustom = async (row) => {
    const sure = await askConfirm(`「${row.name}」を外しますか？`, { okLabel: "外す", danger: true });
    if (!sure) return;
    try {
      await sbDelete("player_offsite_custom_items", row.id);
      setCustom((prev) => (prev || []).filter((x) => x.id !== row.id));
      onChanged?.();
    } catch (err) {
      setError(errText(err));
    }
  };

  const visibleItems = (domainId) =>
    items.filter((it) => {
      if (it.domain_id !== domainId) return false;
      if (loadFilter === "unloaded" && it.load_type !== "unloaded") return false;
      if (loadFilter === "unloaded_partial" && it.load_type === "full") return false;
      if (regionFilter !== "all" && it.region !== regionFilter) return false;
      return true;
    });

  const regionsInUse = Array.from(new Set(items.map((i) => i.region).filter(Boolean)));
  const selectedItems = items.filter((it) => selected.includes(it.id));
  const customList = custom || [];
  const total = selectedItems.length + customList.length;

  if (loading) {
    if (readOnly) return null;
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex items-center gap-2 text-slate-400 text-sm">
        <Loader2 size={16} className="animate-spin" /> 読み込み中
      </div>
    );
  }

  // 選手側：まだ何も選ばれていなければ、カードごと出さない
  if (readOnly && total === 0) return null;

  const loadBadge = (loadType) =>
    LOAD_LABELS[loadType] ? (
      <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${LOAD_BADGE[loadType]}`}>
        {LOAD_LABELS[loadType]}
      </span>
    ) : null;

  const itemText = (it) => (
    <span className="flex-1 text-left">
      <span className="text-xs text-slate-700">
        {it.category ? `${it.category} ` : ""}
        {it.name}
      </span>
      {it.examples && <span className="block text-[10px] text-slate-400">{it.examples}</span>}
      {it.notes && <span className="block text-[10px] text-amber-600">※{it.notes}</span>}
    </span>
  );

  // この選手に出しているもの（選手側はこれだけ。指導者側は一番上にまとめて出す）
  const chosen = (
    <div className="space-y-3">
      {domains.map((d) => {
        const list = selectedItems.filter((it) => it.domain_id === d.id);
        if (list.length === 0) return null;
        return (
          <div key={d.id} className="border border-slate-200 rounded-lg p-3">
            <p className="text-xs font-bold text-slate-700">
              {d.code}｜{d.title}
            </p>
            {d.purpose && <p className="text-[10px] text-slate-400 mt-0.5">{d.purpose}</p>}
            <div className="mt-2 space-y-1">
              {list.map((it) => (
                <div key={it.id} className="flex items-start gap-2 px-2 py-1.5 rounded bg-slate-50">
                  {itemText(it)}
                  {loadBadge(it.load_type)}
                  {!readOnly && (
                    <button
                      onClick={() => toggle(it.id)}
                      className="text-slate-400 hover:text-red-500 p-1 -m-1 shrink-0"
                      aria-label={`${it.name}を外す`}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        );
      })}
      {customList.length > 0 && (
        <div className="border border-slate-200 rounded-lg p-3" data-testid="offsite-custom">
          <p className="text-xs font-bold text-slate-700">個別のメニュー</p>
          <div className="mt-2 space-y-1">
            {customList.map((row) => (
              <div key={row.id} className="flex items-start gap-2 px-2 py-1.5 rounded bg-slate-50">
                <span className="flex-1 text-left">
                  <span className="text-xs text-slate-700">{row.name}</span>
                  {row.note && <span className="block text-[10px] text-slate-500">{row.note}</span>}
                </span>
                {loadBadge(row.load_type)}
                {!readOnly && (
                  <button
                    onClick={() => removeCustom(row)}
                    className="text-slate-400 hover:text-red-500 p-1 -m-1 shrink-0"
                    aria-label={`${row.name}を外す`}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
      <p className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-1.5">
        <Dumbbell size={16} className="text-blue-600" /> 患部外トレーニング
        {!readOnly && total > 0 && (
          <span className="ml-auto text-[11px] font-normal text-slate-400">{total}項目</span>
        )}
      </p>

      {error && <p className="text-xs text-red-500 mb-2">{error}</p>}

      {readOnly ? (
        chosen
      ) : (
        <>
          {total > 0 ? chosen : <p className="text-xs text-slate-400">まだ選んでいません。</p>}

          <div className="grid grid-cols-2 gap-2 mt-3">
            <button
              onClick={() => setShowList((v) => !v)}
              className={`py-2 rounded-lg border text-xs font-bold flex items-center justify-center gap-1 ${
                showList ? "border-blue-500 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-600"
              }`}
            >
              {showList ? <ChevronUp size={14} /> : <ChevronDown size={14} />} リストから選ぶ
            </button>
            {custom !== null && (
              <button
                onClick={() => setShowAdd((v) => !v)}
                className={`py-2 rounded-lg border text-xs font-bold flex items-center justify-center gap-1 ${
                  showAdd ? "border-blue-500 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-600"
                }`}
              >
                <PlusCircle size={14} /> 個別に追加
              </button>
            )}
          </div>

          {showAdd && custom !== null && (
            <div className="mt-3 border border-slate-200 rounded-lg p-3 space-y-2">
              <div>
                <label className="text-xs text-slate-500">種目名</label>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  maxLength={100}
                  placeholder="例：チューブ外旋"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="text-xs text-slate-500">荷重</label>
                <select
                  value={newLoad}
                  onChange={(e) => setNewLoad(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 bg-white"
                >
                  <option value="unloaded">{LOAD_LABELS.unloaded}</option>
                  <option value="partial">{LOAD_LABELS.partial}</option>
                  <option value="full">{LOAD_LABELS.full}</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-slate-500">回数・メモ</label>
                <input
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  maxLength={500}
                  placeholder="例：15回×3set"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <button
                onClick={addCustom}
                disabled={saving}
                className="w-full py-2 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:opacity-50"
              >
                {saving ? "追加中" : "この選手に追加する"}
              </button>
            </div>
          )}

          {showList && (
            <div className="mt-3">
              <div className="flex flex-wrap gap-1.5 mb-3">
                {OFFSITE_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    onClick={() => applyPreset(p)}
                    className={`text-[11px] px-2.5 py-1 rounded-full border transition-colors ${
                      loadFilter === p.load && regionFilter === p.region
                        ? "border-blue-500 bg-blue-50 text-blue-700 font-bold"
                        : "border-slate-200 text-slate-500 hover:bg-slate-50"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 mb-4">
                <select
                  value={loadFilter}
                  onChange={(e) => setLoadFilter(e.target.value)}
                  className="border border-slate-300 rounded-lg px-2 py-1.5 text-xs bg-white"
                >
                  <option value="all">荷重：すべて</option>
                  <option value="unloaded">免荷で可能なものだけ</option>
                  <option value="unloaded_partial">免荷＋部分荷重まで</option>
                </select>
                <select
                  value={regionFilter}
                  onChange={(e) => setRegionFilter(e.target.value)}
                  className="border border-slate-300 rounded-lg px-2 py-1.5 text-xs bg-white"
                >
                  <option value="all">部位：すべて</option>
                  {regionsInUse.map((r) => (
                    <option key={r} value={r}>
                      {REGION_LABELS[r] ?? r}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-3">
                {domains.map((d) => {
                  const list = visibleItems(d.id);
                  if (list.length === 0) return null;
                  return (
                    <div key={d.id} className="border border-slate-200 rounded-lg p-3">
                      <p className="text-xs font-bold text-slate-700">
                        {d.code}｜{d.title}
                      </p>
                      <div className="mt-2 space-y-1">
                        {list.map((it) => {
                          const isOn = selected.includes(it.id);
                          return (
                            <button
                              key={it.id}
                              onClick={() => toggle(it.id)}
                              className={`w-full flex items-start gap-2 px-2 py-1.5 rounded border transition-colors ${
                                isOn ? "border-blue-400 bg-blue-50" : "border-transparent hover:bg-slate-50"
                              }`}
                            >
                              {isOn ? (
                                <CheckCircle2 size={14} className="text-blue-600 shrink-0 mt-0.5" />
                              ) : (
                                <Circle size={14} className="text-slate-300 shrink-0 mt-0.5" />
                              )}
                              {itemText(it)}
                              {loadBadge(it.load_type)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
                {domains.every((d) => visibleItems(d.id).length === 0) && (
                  <p className="text-xs text-slate-400">この条件に合う項目はありません。</p>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// player_offsite_selections は複合キーなので id 指定の sbDelete が使えない
async function sb_deleteSelection(playerId, itemId) {
  return sb(
    `player_offsite_selections?player_id=eq.${encodeURIComponent(playerId)}&item_id=eq.${itemId}`,
    { method: "DELETE", prefer: "return=minimal" }
  );
}

// ============================================================
// 累積メニュー
//   「PHASEが進んでも前PHASEのTrainingを終了するわけではない」
//   補助トレーニング = intro_phase <= 現在PHASE かつ 未終了 の和集合
// ============================================================
// ------------------------------------------------------------------
// 「続ける種目」の案内（プロトコルごとの設定）
//   例：ハムストリング肉離れのプロトコルでは、PHASE 4 以降の Strength / Eccentric を、
//       Jump・Jog・Running を始めたあとも続け、負荷を少しずつ上げていく。
//   この案内は **プロトコル自身の設定（protocols.continue_rule）** に書いてあるときだけ出す。
//   設定のないプロトコル（ほかの怪我のプロトコル）では、どの画面にも何も出ない。
//   文面も設定に入っているものをそのまま表示する（入力内容によって変えない）。
//     continue_rule = { from_phase, categories: [種目のカテゴリ], label, title, text, ack }
// ------------------------------------------------------------------
function normalizeContinueRule(raw) {
  if (!raw || typeof raw !== "object") return null;
  const fromPhase = Number(raw.from_phase);
  const categories = Array.isArray(raw.categories) ? raw.categories.filter((c) => typeof c === "string") : [];
  if (!Number.isFinite(fromPhase) || fromPhase < 1 || categories.length === 0 || !raw.text) return null;
  const label = String(raw.label || categories.map((c) => CATEGORY_LABELS[c] ?? c).join(" / "));
  return {
    fromPhase,
    categories,
    label,
    title: String(raw.title || `${label} は続ける`),
    text: String(raw.text),
    ack: String(raw.ack || `次のPHASEに進んでも、${label} は続けることを確認しました`),
  };
}
// この選手のいまの PHASE で、案内を出すか
function activeContinueRule(protocol, currentPhase) {
  const rule = protocol?.continueRule;
  return rule && currentPhase >= rule.fromPhase ? rule : null;
}

// ロードマップの下に出す2本目の線：PHASE 4 から最後まで続くことを絵で見せる
function ContinuingLane({ protocol, currentPhase }) {
  const rule = protocol?.continueRule;
  if (!rule) return null;
  const n = phaseCountOf(protocol);
  if (n <= rule.fromPhase) return null;
  const active = currentPhase >= rule.fromPhase;
  return (
    <div className="mt-3">
      <div className="flex w-full h-5 gap-px">
        {phaseRange(protocol).map((ph) => (
          <div
            key={ph}
            className={`flex-1 ${ph === n ? "rounded-r-full" : ""} ${ph === rule.fromPhase ? "rounded-l-full" : ""} ${
              ph < rule.fromPhase ? "bg-transparent" : ph <= currentPhase ? "bg-emerald-500" : "bg-emerald-200"
            }`}
          />
        ))}
      </div>
      <p className={`text-xs font-bold mt-1 flex items-center gap-1 ${active ? "text-emerald-700" : "text-slate-400"}`}>
        <Repeat size={13} className="shrink-0" /> {rule.label}：PHASE {rule.fromPhase} から最後まで続ける
      </p>
    </div>
  );
}

const CATEGORY_LABELS = {
  isometric: "等尺性収縮",
  strength: "Strength",
  eccentric: "Eccentric",
  jump: "Jump / Hop",
  sprint_drill: "Sprint Drill",
  running: "Running",
};

// PHASE 10 では37種目になるため、カテゴリでまとめる。
// その段階で追加された種目は開き、継続中のものは畳む。
function MenuByCategory({ exercises, currentPhase, renderExercise, continueRule }) {
  const [openKeys, setOpenKeys] = useState(null);

  const groups = {};
  exercises.forEach((e) => {
    const key = e.category || "other";
    (groups[key] = groups[key] || []).push(e);
  });
  // 「続ける種目」は上に固定して、いつも開いたままにする（畳めない）
  const pinnedKeys = continueRule ? continueRule.categories.filter((k) => groups[k]) : [];
  const keys = Object.keys(groups).filter((k) => !pinnedKeys.includes(k));

  // 初期状態：今のPHASEで追加された種目を含むカテゴリだけ開く
  const defaultOpen = keys.filter((k) => groups[k].some((e) => e.intro_phase === currentPhase));
  const open = openKeys ?? defaultOpen;
  const toggle = (k) =>
    setOpenKeys(open.includes(k) ? open.filter((x) => x !== k) : [...open, k]);

  return (
    <div className="space-y-2">
      {pinnedKeys.length > 0 && (
        <div className="border-2 border-emerald-300 bg-emerald-50/60 rounded-xl p-3">
          <p className="text-sm font-bold text-emerald-800 flex items-center gap-1.5">
            <Repeat size={15} /> {continueRule.title}
          </p>
          <p className="text-xs text-emerald-800/90 leading-relaxed mt-1 mb-2">{continueRule.text}</p>
          {pinnedKeys.map((k) => (
            <div key={k} className="mt-2">
              <p className="text-xs font-bold text-emerald-900 mb-1.5">
                {CATEGORY_LABELS[k] ?? k}
                <span className="font-normal text-emerald-700 ml-1.5">{groups[k].length}種目</span>
                <span className="ml-1.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-600 text-white">継続</span>
              </p>
              <div className="space-y-2">{groups[k].map(renderExercise)}</div>
            </div>
          ))}
        </div>
      )}
      {pinnedKeys.length > 0 && keys.length > 0 && (
        <p className="text-xs font-bold text-slate-500 pt-2">そのほかの種目</p>
      )}
      {keys.map((k) => {
        const list = groups[k];
        const newCount = list.filter((e) => e.intro_phase === currentPhase).length;
        const isOpen = open.includes(k);
        return (
          <div key={k} className="border border-slate-200 rounded-lg">
            <button
              onClick={() => toggle(k)}
              className="w-full flex items-center justify-between px-3 py-2 text-left"
            >
              <span className="text-xs font-bold text-slate-700">
                {CATEGORY_LABELS[k] ?? "その他"}
                <span className="font-normal text-slate-400 ml-1.5">{list.length}種目</span>
                {newCount > 0 && (
                  <span className="ml-1.5 text-[10px] font-bold text-blue-600">
                    今回追加 {newCount}
                  </span>
                )}
              </span>
              <span className="text-[10px] text-slate-400">{isOpen ? "畳む" : "開く"}</span>
            </button>
            {isOpen && <div className="px-3 pb-3 space-y-2">{list.map(renderExercise)}</div>}
          </div>
        );
      })}
    </div>
  );
}

function CumulativeMenuPanel({ player, protocol, readOnly, onChanged }) {
  const [exercises, setExercises] = useState([]);
  const [steps, setSteps] = useState([]);
  const [progress, setProgress] = useState([]);
  const [logs, setLogs] = useState([]);
  const [videos, setVideos] = useState({}); // 種目名 → 動画の URL（自分の組織の動画があればそちら、なければ共通の動画）
  const [sharedVideos, setSharedVideos] = useState({}); // 種目名 → 共通の動画の URL（v51）
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    if (!protocol?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    Promise.all([
      sbSelect(
        "exercises",
        `?protocol_id=eq.${encodeURIComponent(protocol.id)}&select=*&order=sort_order.asc`
      ),
      sbSelect("exercise_steps", `?select=*&order=step_order.asc`),
      sbSelect(
        "player_exercise_progress",
        `?player_id=eq.${encodeURIComponent(player.id)}&select=*`
      ),
      // 「今日やった」の記録（直近7日分）。読めなくてもメニューは出す
      sbSelect(
        "exercise_logs",
        `?player_id=eq.${encodeURIComponent(player.id)}&done_on=gte.${localDateStr(new Date(Date.now() - 6 * 86400000))}&select=exercise_id,done_on`
      ).catch(() => []),
      // 種目の動画（読めなくてもメニューは出す）
      sbSelect("exercise_videos", "?select=*").catch(() => []),
    ])
      .then(([e, s, p, l, v]) => {
        if (!active) return;
        // org_id が空＝共通の動画。組織の動画（読めるのは自分の組織の分だけ）を上に重ねる（v51）
        const shared = Object.fromEntries((v || []).filter((x) => !x.org_id).map((x) => [x.name, x.video_url]));
        setSharedVideos(shared);
        setVideos({ ...shared, ...Object.fromEntries((v || []).filter((x) => x.org_id).map((x) => [x.name, x.video_url])) });
        setExercises(e || []);
        setSteps(s || []);
        setProgress(p || []);
        setLogs(l || []);
      })
      .catch((err) => active && setError(errText(err)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [protocol?.id, player.id]);

  const progressOf = (exId) => progress.find((p) => p.exercise_id === exId);
  // 「今日やった」：選手が自分で付ける。指導者は、今日と直近7日の回数を見られる
  const today = todayStr();
  const doneToday = (exId) => logs.some((l) => l.exercise_id === exId && l.done_on === today);
  const doneCount = (exId) => logs.filter((l) => l.exercise_id === exId).length;
  const toggleDone = async (exId) => {
    const was = doneToday(exId);
    // 先に画面を変えて、失敗したら戻す
    setLogs((prev) =>
      was ? prev.filter((l) => !(l.exercise_id === exId && l.done_on === today)) : [...prev, { exercise_id: exId, done_on: today }]
    );
    try {
      if (was) {
        await sb(
          `exercise_logs?player_id=eq.${encodeURIComponent(player.id)}&exercise_id=eq.${exId}&done_on=eq.${today}`,
          { method: "DELETE", prefer: "return=minimal" }
        );
      } else {
        await sbUpsert("exercise_logs", { player_id: player.id, exercise_id: exId, done_on: today }, "player_id,exercise_id,done_on");
      }
    } catch (err) {
      setLogs((prev) =>
        was ? [...prev, { exercise_id: exId, done_on: today }] : prev.filter((l) => !(l.exercise_id === exId && l.done_on === today))
      );
      setError(errText(err));
    }
  };
  const stepsOf = (exId) => steps.filter((s) => s.exercise_id === exId);
  // v15.39：補助トレーニングのうち、まだ「やった」を付けていない種目をまとめて記録する
  const [allBusy, setAllBusy] = useState(false);
  const markAllDone = async (ids) => {
    const rest = ids.filter((id) => !doneToday(id));
    if (rest.length === 0) return;
    setAllBusy(true);
    setLogs((prev) => [...prev, ...rest.map((id) => ({ exercise_id: id, done_on: today }))]);
    try {
      await sbUpsert(
        "exercise_logs",
        rest.map((id) => ({ player_id: player.id, exercise_id: id, done_on: today })),
        "player_id,exercise_id,done_on"
      );
    } catch (err) {
      setLogs((prev) => prev.filter((l) => !(l.done_on === today && rest.includes(l.exercise_id))));
      setError(errText(err));
    } finally {
      setAllBusy(false);
    }
  };

  const saveProgress = async (exId, patch) => {
    const existing = progressOf(exId);
    try {
      const row = {
        player_id: player.id,
        exercise_id: exId,
        current_step: patch.current_step ?? existing?.current_step ?? 1,
        terminated: patch.terminated ?? existing?.terminated ?? false,
        updated_at: new Date().toISOString(),
      };
      const [saved] = await sbUpsert("player_exercise_progress", row, "player_id,exercise_id");
      setProgress((prev) => {
        const others = prev.filter((p) => p.exercise_id !== exId);
        return [...others, saved];
      });
      onChanged?.();
    } catch (err) {
      setError(errText(err));
    }
  };

  const current = exercises.filter(
    (e) => e.intro_phase <= player.currentPhase && !progressOf(e.id)?.terminated
  );
  const upcoming = exercises.filter((e) => e.intro_phase > player.currentPhase);
  const terminated = exercises.filter((e) => progressOf(e.id)?.terminated);

  if (loading) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex items-center gap-2 text-slate-400 text-sm">
        <Loader2 size={16} className="animate-spin" /> 補助トレーニングを読み込み中...
      </div>
    );
  }
  if (exercises.length === 0) return null;

  const renderExercise = (e) => {
    const prog = progressOf(e.id);
    const exSteps = stepsOf(e.id);
    const stepIdx = (prog?.current_step ?? 1) - 1;
    const step = exSteps[stepIdx] ?? null;
    const loadKg = toActualLoadKg(step?.load_percent_bw, player.bodyWeightKg);
    const timeSec = toActualTimeSec(step?.speed_percent, player.baselineTimeSec);

    return (
      <div key={e.id} className="border border-slate-200 bg-white rounded-lg p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1">
            <p className="text-xs font-bold text-slate-700">{e.name}</p>
            <p className="text-[10px] text-slate-400">
              PHASE {e.intro_phase} 導入
              {e.continues ? "・以降も継続" : ""}
              {e.prescription ? `・${e.prescription}` : ""}
              {!readOnly && !e.is_gate_exercise ? "・GATE種目外" : ""}
            </p>
          </div>
          {readOnly ? (
            <button
              onClick={() => toggleDone(e.id)}
              aria-pressed={doneToday(e.id)}
              className={`shrink-0 min-h-[36px] px-3 rounded-full text-xs font-bold border flex items-center gap-1 ${
                doneToday(e.id) ? "bg-emerald-600 border-emerald-600 text-white" : "bg-white border-slate-300 text-slate-500"
              }`}
            >
              {doneToday(e.id) && <CheckCircle2 size={14} />}
              {doneToday(e.id) ? "今日やった" : "やった"}
            </button>
          ) : (
            <span
              className={`shrink-0 text-[11px] font-bold px-2 py-1 rounded-full ${
                doneToday(e.id) ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"
              }`}
            >
              {doneToday(e.id) ? "今日 実施" : "今日 未実施"}・7日で{doneCount(e.id)}回
            </span>
          )}
        </div>

        {e.notes && <p className="text-[11px] text-amber-700 mt-1 leading-relaxed">※{e.notes}</p>}

        <ExerciseVideo
          exercise={e}
          videoUrl={videos[e.name] || null}
          canEdit={!readOnly}
          onSaved={(name, url) => {
            // 慶應の指導者は共通の動画を変える。ほかの組織は自分の組織の分だけで、空にすると共通の動画に戻る
            const isShared = e.org_id === VIDEO_MASTER_ORG;
            if (isShared) setSharedVideos((prev) => ({ ...prev, [name]: url }));
            setVideos((prev) => ({ ...prev, [name]: url || (isShared ? null : sharedVideos[name] || null) }));
          }}
        />

        {exSteps.length > 0 && (
          <div className="mt-2 bg-slate-50 rounded px-2 py-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex-1">
                <p className="text-[10px] text-slate-400">
                  ステップ {stepIdx + 1}/{exSteps.length}
                </p>
                {/* 負荷の段階：いまどこまで上げたかを目で見えるようにする */}
                <div className="flex gap-0.5 my-1" aria-hidden="true">
                  {exSteps.map((st, i) => (
                    <span
                      key={st.id ?? i}
                      className={`h-1.5 flex-1 rounded-full ${i <= stepIdx ? "bg-emerald-500" : "bg-slate-200"}`}
                    />
                  ))}
                </div>
                <p className="text-xs text-slate-700">{step?.label ?? "—"}</p>
                {step?.target && <p className="text-[10px] text-slate-500">{step.target}</p>}
                {step?.load_percent_bw != null && (
                  <p className="text-[10px] text-blue-600">
                    {loadKg !== null
                      ? `${step.load_percent_bw}%BW（${loadKg}kg）`
                      : `${step.load_percent_bw}%BW`}
                  </p>
                )}
                {step?.speed_percent != null && (
                  <p className="text-[10px] text-blue-600">
                    {timeSec !== null
                      ? `${step.speed_percent}%（${player.baselineDistanceM ?? 100}m ${timeSec}秒）`
                      : `${step.speed_percent}%`}
                  </p>
                )}
                {exSteps[stepIdx + 1] && (
                  <p className="text-[10px] text-emerald-700 mt-0.5">
                    次のステップ：{exSteps[stepIdx + 1].label}
                    {exSteps[stepIdx + 1].target ? `（${exSteps[stepIdx + 1].target}）` : ""}
                  </p>
                )}
                {((step?.load_percent_bw != null && !player.bodyWeightKg) ||
                  (step?.speed_percent != null && !player.baselineTimeSec)) && (
                  <p className="text-[10px] text-slate-400">
                    体重・基準タイムを入れると実数で表示
                  </p>
                )}
              </div>
              {!readOnly && (
                <div className="flex gap-1 shrink-0">
                  <button
                    onClick={() => saveProgress(e.id, { current_step: Math.max(1, stepIdx) })}
                    disabled={stepIdx <= 0}
                    className="w-9 h-9 flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 disabled:opacity-30"
                    title="前のステップへ"
                  >
                    <ArrowLeft size={16} />
                  </button>
                  <button
                    onClick={() =>
                      saveProgress(e.id, { current_step: Math.min(exSteps.length, stepIdx + 2) })
                    }
                    disabled={stepIdx >= exSteps.length - 1}
                    className="w-9 h-9 flex items-center justify-center rounded-lg border border-slate-200 bg-white text-blue-600 disabled:opacity-30"
                    title="次のステップへ"
                  >
                    <ArrowRight size={16} />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {!readOnly && (
          <button
            onClick={() => saveProgress(e.id, { terminated: !prog?.terminated })}
            className="text-[10px] text-slate-400 hover:text-red-500 underline mt-1.5"
          >
            {prog?.terminated ? "種目を戻す" : "この種目を終了する"}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
        <p className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
          <Dumbbell size={16} className="text-blue-600" /> 補助トレーニング（PHASE {player.currentPhase}時点）
        </p>
        <p className="text-xs text-slate-500 mb-3">
          前の PHASE の種目も続けます。PHASE を進める条件は GATE だけです。
        </p>
        <MenuByCategory
          exercises={current}
          currentPhase={player.currentPhase}
          renderExercise={renderExercise}
          continueRule={activeContinueRule(protocol, player.currentPhase)}
        />
        {readOnly && current.length > 1 && (
          current.every((e) => doneToday(e.id)) ? (
            <p className="mt-3 text-sm font-bold text-emerald-700 flex items-center justify-center gap-1.5" data-testid="all-done">
              <CheckCircle2 size={16} /> 今日はすべての種目を記録しました
            </p>
          ) : (
            <button
              onClick={() => markAllDone(current.map((e) => e.id))}
              disabled={allBusy}
              className="mt-3 w-full py-3 rounded-xl bg-emerald-600 text-white text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <CheckCircle2 size={16} /> 全種目をまとめて「やった」にする
            </button>
          )
        )}
      </div>

      {upcoming.length > 0 && (
        <div className="bg-white rounded-2xl border border-red-100 p-5 shadow-sm">
          <p className="text-sm font-bold text-red-600 mb-1 flex items-center gap-1.5">
            <Ban size={16} /> まだ行わない種目
          </p>
          <ul className="space-y-1 mt-3">
            {upcoming.map((e) => (
              <li key={e.id} className="text-xs text-slate-600 flex items-center justify-between bg-red-50 rounded px-2 py-1.5">
                <span>{e.name}</span>
                <span className="text-[10px] text-red-500 font-bold shrink-0 ml-2">
                  PHASE {e.intro_phase} で解禁
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!readOnly && terminated.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <p className="text-xs font-bold text-slate-500 mb-2">終了した種目（{terminated.length}）</p>
          <div className="space-y-2">{terminated.map(renderExercise)}</div>
        </div>
      )}

      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}

// ==================================================================
// 育成年代（小・中学生）（v15.49・v54。作者の指示書 2026-12-18）
//   ・チームの種類（organizations.team_type）が 'youth' のときだけ、ここの画面を出す。一般チームは今のまま。
//   ・アプリは判定しない。痛みは一覧で行の色を変えて目立たせるだけ。注記は入力に関係なく常に出す。
//   ・保護者は組織のメンバーにしない。招待コードでその子とだけ結びつき、読むのは guardian_* の関数だけ。
//   ・未確定（作者に確認）：目立たせる条件・痛いところの選択肢・動画の上限・通知の方法・子どもが保護者のやり取りを見るか・
//     相談の有料化と医師への相談の公開。下の YOUTH_* は仮の値。
// ==================================================================
const TeamKindContext = React.createContext({ teamType: "general", guardianEnabled: false });
function useTeamKind() {
  return React.useContext(TeamKindContext);
}
function useIsYouth() {
  return useTeamKind().teamType === "youth";
}

const YOUTH_PLACES = [
  { key: "school", label: "学校" },
  { key: "club", label: "クラブ" },
  { key: "other", label: "そのほか" },
];
// 痛いところ（作者の指示 2026-12-20 で かかと・足の裏・肩・ひじ と左右を追加）
// 左右のある部位は「キー_l」「キー_r」で保存する（例 y_knee_l）。v15.49〜v15.52 の左右なしのキーもそのまま読める
const YOUTH_PAIN_SITES = [
  { key: "y_sole", label: "足の裏", sided: true },
  { key: "y_heel", label: "かかと", sided: true },
  { key: "y_ankle", label: "足首", sided: true },
  { key: "y_shin", label: "すね", sided: true },
  { key: "y_knee", label: "ひざ", sided: true },
  { key: "y_thigh_front", label: "もも（前）", sided: true },
  { key: "y_thigh_back", label: "もも（裏）", sided: true },
  { key: "y_hip_back", label: "腰・おしり", sided: false },
  { key: "y_shoulder_elbow", label: "肩・ひじ", sided: true },
  { key: "y_other", label: "そのほか", sided: false },
];
const YOUTH_PAIN_LABELS = Object.fromEntries(YOUTH_PAIN_SITES.map((s) => [s.key, s.label]));
const youthSiteLabel = (k) => {
  const m = /^(.*)_(l|r)$/.exec(String(k || ""));
  if (m && YOUTH_PAIN_LABELS[m[1]]) return `${YOUTH_PAIN_LABELS[m[1]]}（${m[2] === "l" ? "左" : "右"}）`;
  return YOUTH_PAIN_LABELS[k] || k;
};
// 今日の気分（顔のボタンは絵文字を使ってよい例外）
const YOUTH_MOODS = [
  { value: 1, face: "😣", label: "つらい" },
  { value: 2, face: "😟", label: "いまいち" },
  { value: 3, face: "😐", label: "ふつう" },
  { value: 4, face: "🙂", label: "いい感じ" },
  { value: 5, face: "😄", label: "にっこり" },
];
// 動画の上限（仮。作者に確認する）。保存期間は今の添付と同じ90日
const YOUTH_VIDEO_MAX_SECONDS = 60;
const YOUTH_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
// 常に出す注記（入力に関係なく出す）
const YOUTH_NOTICE_CHILD = "痛みが強いときや続くときは、練習を休んで、おうちの人や指導者に伝えよう。";
const YOUTH_NOTICE_GUARDIAN =
  "アプリは診断をしません。医師への相談でも、診断や薬の処方は行いません。痛みが強いとき・続くときは練習を休み、医療機関を受診してください。";
const YOUTH_NOTICE_VIDEO = "自分だけが映るように撮ろう。学校で撮るときは、学校の決まりを守ろう。";
const YOUTH_NOTICE_DOCTOR = "医師への相談でも、診断や薬の処方は行いません。";
const CONSULT_TARGETS = [
  // 育成チームの個別相談は医師とフィジカルトレーナー（作者の指示 2026-12-20：栄養士ではなく医師に）
  { key: "doctor", label: "医師" },
  { key: "physical_trainer", label: "フィジカルトレーナー" },
];
const CONSULT_LABELS = { nutritionist: "栄養士", physical_trainer: "フィジカルトレーナー", doctor: "医師", coach: "コーチ", trainer: "トレーナー", video_review: "動画評価" };

// 痛さ・疲れは3つから選ぶ（保存は今までの 0〜10 の列。値は各段階の代表値）
const YOUTH_PAIN_LEVELS = [
  { value: 2, label: "すこし" },
  { value: 5, label: "けっこう" },
  { value: 8, label: "とても" },
];
const YOUTH_FATIGUE_LEVELS = [
  { value: 2, label: "元気" },
  { value: 5, label: "ふつう" },
  { value: 8, label: "つかれた" },
];
// 0〜10 の値を3段階に（v15.49 の 0〜10 の記録も同じ見方で出す）
const youthLevelOf = (levels, v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return n <= 3 ? levels[0] : n <= 6 ? levels[1] : levels[2];
};
const youthPainText = (v) => (Number(v) > 0 ? `痛み ${youthLevelOf(YOUTH_PAIN_LEVELS, v).label}` : v === null || v === undefined ? "痛み -" : "痛みなし");
// 目立たせる条件（0〜10 の値）を、子どもが選んだ段階のことばで出す
const youthPainRuleText = (min, days = false) => {
  const lv = YOUTH_PAIN_LEVELS.find((l) => l.value >= Number(min));
  if (!lv) return "痛み「とても」より上";
  if (lv === YOUTH_PAIN_LEVELS[0]) return days ? "痛みがある日" : "痛みがある";
  return `痛み「${lv.label}」以上`;
};
const youthFatigueText = (v) => youthLevelOf(YOUTH_FATIGUE_LEVELS, v)?.label || "-";
const placesText = (places) =>
  places && !places.length
    ? "休み"
    : (places || []).map((k) => YOUTH_PLACES.find((p) => p.key === k)?.label || k).join("・");
const painSitesText = (sites) => (sites || []).map(youthSiteLabel).join("・");
const moodOf = (v) => YOUTH_MOODS.find((m) => m.value === Number(v)) || null;
const shortDate = (d) => (d ? `${Number(String(d).slice(5, 7))}/${Number(String(d).slice(8, 10))}` : "");

// 一覧で目立たせる条件（組織のコンディションの設定の「痛み」の値をそのまま使う。行の色を変えるだけ）
function youthPainFlag(player, criteria, today = todayStr()) {
  const reports = player.reports || [];
  const todays = reports.filter((r) => r.date === today);
  const t = todays[todays.length - 1] || null;
  const c = criteria || DEFAULT_CONDITION_CRITERIA;
  let hit = false;
  if (t && c.pain_min?.on && Number(t.vas) >= Number(c.pain_min.value)) hit = true;
  if (c.pain_days?.on) {
    const byDate = new Map(reports.map((r) => [r.date, r]));
    let n = 0;
    const d = new Date();
    for (let i = 0; i < 60; i++) {
      const r = byDate.get(localDateStr(d));
      if (!r || Number(r.vas) < Number(c.pain_days.min)) break;
      n++;
      d.setDate(d.getDate() - 1);
    }
    if (n >= Number(c.pain_days.days)) hit = true;
  }
  return { today: t, hit };
}

// 動画の長さを確かめる（読めない端末では確かめずに通す）
function videoDurationOf(file) {
  return new Promise((resolve) => {
    try {
      const v = document.createElement("video");
      v.preload = "metadata";
      const url = URL.createObjectURL(file);
      const done = (val) => {
        URL.revokeObjectURL(url);
        resolve(val);
      };
      v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
      v.onerror = () => done(null);
      setTimeout(() => done(null), 5000);
      v.src = url;
    } catch {
      resolve(null);
    }
  });
}

function YouthVideoPicker({ playerId, orgId, value, onChange }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const inputRef = React.useRef(null);
  const pick = async (e) => {
    const file = e.target.files?.[0];
    if (inputRef.current) inputRef.current.value = "";
    if (!file) return;
    setError(null);
    if (!file.type.startsWith("video/")) {
      setError("動画を選んでください");
      return;
    }
    if (file.size > YOUTH_VIDEO_MAX_BYTES) {
      setError(`動画は${formatBytes(YOUTH_VIDEO_MAX_BYTES)}までです`);
      return;
    }
    const sec = await videoDurationOf(file);
    if (sec && sec > YOUTH_VIDEO_MAX_SECONDS + 0.5) {
      setError(`動画は${YOUTH_VIDEO_MAX_SECONDS}秒までにしよう`);
      return;
    }
    setBusy(true);
    try {
      const res = await uploadAttachment(file, { playerId, orgId, context: "report" });
      onChange(res);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2" data-testid="youth-video">
      <p className="text-[11px] text-slate-500 leading-relaxed" data-testid="youth-video-notice">{YOUTH_NOTICE_VIDEO}</p>
      <input ref={inputRef} type="file" accept="video/*" onChange={pick} className="hidden" />
      {value ? (
        <div className="space-y-1">
          <AttachmentPreview url={value.url} kind="video" />
          <button type="button" onClick={() => onChange(null)} className="text-xs text-slate-500 underline min-h-[36px]">
            動画をはずす
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className="w-full min-h-[44px] rounded-xl border-2 border-dashed border-slate-300 text-sm text-slate-500 flex items-center justify-center gap-1.5 disabled:opacity-40"
        >
          <Video size={16} /> {busy ? "アップロード中..." : "動画をつける（なくてもいい）"}
        </button>
      )}
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}

function ChoiceChip({ on, onClick, children, testId }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      data-testid={testId}
      className={`min-h-[44px] px-4 rounded-full text-sm font-bold border-2 ${
        on ? "border-blue-600 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-500 bg-white"
      }`}
    >
      {children}
    </button>
  );
}

function ScaleButtons({ value, onChange, testId, label }) {
  return (
    <div className="grid grid-cols-11 gap-1" role="group" aria-label={label} data-testid={testId}>
      {Array.from({ length: 11 }, (_, i) => (
        <button
          key={i}
          type="button"
          onClick={() => onChange(i)}
          aria-pressed={value === i}
          className={`h-10 rounded-lg text-sm font-bold border ${
            value === i ? "bg-blue-600 text-white border-blue-600" : "bg-white text-slate-600 border-slate-200"
          }`}
        >
          {i}
        </button>
      ))}
    </div>
  );
}

// 子どもの練習ノート（1人1日1件。その日のうちは直せる）
// できるだけ少ないタップで：場所 → 痛いところ（ない／ある）→ 疲れ → 気分。ひとこと・動画はなくてもいい
function YouthNoteForm({ orgId, player, onSaved, guardianCount }) {
  const today = todayStr();
  const existing = (player.reports || []).filter((r) => r.date === today).slice(-1)[0] || null;
  const [places, setPlaces] = useState(existing ? existing.practicePlaces || [] : null);
  const [content, setContent] = useState(existing?.practiceContent || "");
  const [hasPain, setHasPain] = useState(existing ? Number(existing.vas ?? 0) > 0 : null);
  const [pain, setPain] = useState(existing && Number(existing.vas) > 0 ? youthLevelOf(YOUTH_PAIN_LEVELS, existing.vas).value : null);
  const [sites, setSites] = useState(existing ? Object.keys(existing.painSites || {}) : []);
  const [fatigue, setFatigue] = useState(existing ? youthLevelOf(YOUTH_FATIGUE_LEVELS, existing.fatigue)?.value ?? null : null);
  const [mood, setMood] = useState(existing ? existing.mental ?? null : null);
  const [video, setVideo] = useState(null);
  const [keepVideo, setKeepVideo] = useState(Boolean(existing?.attachmentId));
  const [showVideo, setShowVideo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);

  const rest = Array.isArray(places) && places.length === 0;
  const togglePlace = (k) =>
    setPlaces((p) => {
      const cur = p || [];
      return cur.includes(k) ? (cur.length === 1 ? null : cur.filter((x) => x !== k)) : [...cur, k];
    });
  const toggleSite = (k) => setSites((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  const missing = [];
  if (places === null) missing.push("練習した場所");
  if (hasPain === null) missing.push("痛いところ");
  if (hasPain && !sites.length) missing.push("痛いところ");
  if (hasPain && pain === null) missing.push("痛さ");
  if (fatigue === null) missing.push("疲れ");
  if (!mood) missing.push("今日の気分");

  const submit = async () => {
    setError(null);
    if (missing.length) {
      setError(`${[...new Set(missing)].join("・")}をえらんでね`);
      return;
    }
    setBusy(true);
    try {
      const vas = hasPain ? pain : 0;
      const row = {
        player_id: player.id,
        date: today,
        practice_places: places,
        practice_content: content.trim() || null,
        vas,
        fatigue,
        mental: mood,
        entered_by: "self",
        ...(video ? { attachment_id: video.id } : keepVideo ? {} : { attachment_id: null }),
      };
      let saved;
      if (existing?.id) {
        [saved] = await sbUpdate("reports", existing.id, row);
        await sb(`report_pain_sites?report_id=eq.${encodeURIComponent(existing.id)}`, { method: "DELETE", prefer: "return=minimal" });
      } else {
        [saved] = await sbInsert("reports", row);
      }
      const siteRows = hasPain ? sites : [];
      if (saved?.id && siteRows.length) {
        await sbInsert(
          "report_pain_sites",
          siteRows.map((site) => ({ report_id: saved.id, player_id: player.id, site, intensity: vas }))
        );
      }
      const normalized = normalizePlayer({
        id: player.id,
        reports: [{ ...row, ...(saved || {}), report_pain_sites: siteRows.map((site) => ({ site, intensity: vas })) }],
      }).reports[0];
      onSaved?.(normalized, existing?.id || null);
      setSent(true);
      setVideo(null);
      setShowVideo(false);
      setKeepVideo(Boolean(normalized.attachmentId));
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const section = "py-3 border-t border-slate-100 space-y-2";
  const title = "text-sm font-bold text-slate-700";
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm" data-testid="youth-note-form">
      <p className="text-base font-bold text-slate-800 mb-2">今日の練習ノート</p>
      {sent && (
        <div className="bg-green-50 border border-green-200 rounded-xl px-4 py-3 mb-3 space-y-0.5" data-testid="youth-sent">
          <p className="text-sm font-bold text-green-700 flex items-center gap-1.5">
            <CheckCircle2 size={16} /> 指導者に届きました
          </p>
          {guardianCount > 0 && <p className="text-xs text-green-700">おうちの人も見られます</p>}
        </div>
      )}
      {existing && !sent && <p className="text-[11px] text-slate-500 mb-2">今日の分は送ってあります。直して送りなおせます。</p>}

      <div className={section}>
        <p className={title}>どこで練習した？</p>
        <div className="flex flex-wrap gap-2">
          {YOUTH_PLACES.map((p) => (
            <ChoiceChip key={p.key} on={(places || []).includes(p.key)} onClick={() => togglePlace(p.key)} testId={`youth-place-${p.key}`}>
              {p.label}
            </ChoiceChip>
          ))}
          <ChoiceChip on={rest} onClick={() => setPlaces(rest ? null : [])} testId="youth-place-rest">
            休み
          </ChoiceChip>
        </div>
      </div>
      <div className={section}>
        <p className={title}>痛いところはある？</p>
        <div className="grid grid-cols-2 gap-2" data-testid="youth-pain">
          <ChoiceChip on={hasPain === false} onClick={() => setHasPain(false)} testId="youth-pain-no">ない</ChoiceChip>
          <ChoiceChip on={hasPain === true} onClick={() => setHasPain(true)} testId="youth-pain-yes">ある</ChoiceChip>
        </div>
        {hasPain && (
          <div className="pt-1 space-y-3">
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-xl" data-testid="youth-sites">
              {YOUTH_PAIN_SITES.map((s) => (
                <li key={s.key} className="flex items-center justify-between gap-2 px-3 py-1.5">
                  <span className="text-sm text-slate-700">{s.label}</span>
                  {s.sided ? (
                    <span className="flex gap-1.5">
                      {[["l", "左"], ["r", "右"]].map(([side, lb]) => (
                        <ChoiceChip key={side} on={sites.includes(`${s.key}_${side}`)} onClick={() => toggleSite(`${s.key}_${side}`)} testId={`youth-site-${s.key}_${side}`}>
                          {lb}
                        </ChoiceChip>
                      ))}
                    </span>
                  ) : (
                    <ChoiceChip on={sites.includes(s.key)} onClick={() => toggleSite(s.key)} testId={`youth-site-${s.key}`}>
                      ここ
                    </ChoiceChip>
                  )}
                </li>
              ))}
            </ul>
            <div className="space-y-1.5">
              <p className={title}>どのくらい痛い？</p>
              <div className="grid grid-cols-3 gap-2" data-testid="youth-pain-level">
                {YOUTH_PAIN_LEVELS.map((l) => (
                  <ChoiceChip key={l.value} on={pain === l.value} onClick={() => setPain(l.value)} testId={`youth-pain-${l.value}`}>
                    {l.label}
                  </ChoiceChip>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
      <div className={section}>
        <p className={title}>体の疲れは？</p>
        <div className="grid grid-cols-3 gap-2" data-testid="youth-fatigue">
          {YOUTH_FATIGUE_LEVELS.map((l) => (
            <ChoiceChip key={l.value} on={fatigue === l.value} onClick={() => setFatigue(l.value)} testId={`youth-fatigue-${l.value}`}>
              {l.label}
            </ChoiceChip>
          ))}
        </div>
      </div>
      <div className={section}>
        <p className={title}>今日の気分</p>
        <div className="grid grid-cols-5 gap-1.5" data-testid="youth-mood">
          {YOUTH_MOODS.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => setMood(m.value)}
              aria-pressed={mood === m.value}
              aria-label={m.label}
              className={`h-14 rounded-xl text-2xl border-2 ${mood === m.value ? "border-blue-600 bg-blue-50" : "border-slate-200 bg-white"}`}
            >
              {m.face}
            </button>
          ))}
        </div>
      </div>
      <div className={section}>
        <p className={title}>ひとこと <span className="text-xs font-normal text-slate-500">なくてもいい</span></p>
        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value.slice(0, 500))}
          rows={1}
          placeholder="ダッシュ、スタート練習"
          className="w-full border border-slate-300 rounded-xl px-3 py-2 text-sm"
          data-testid="youth-content"
        />
        {keepVideo && !video ? (
          <div className="flex items-center gap-3 text-xs text-slate-600">
            <span className="flex items-center gap-1"><Video size={14} /> 動画をつけてあります</span>
            <button type="button" onClick={() => { setKeepVideo(false); setShowVideo(true); }} className="underline min-h-[36px]">
              はずす・とりなおす
            </button>
          </div>
        ) : showVideo || video ? (
          <YouthVideoPicker playerId={player.id} orgId={orgId} value={video} onChange={setVideo} />
        ) : (
          <button
            type="button"
            onClick={() => setShowVideo(true)}
            className="text-xs text-slate-500 flex items-center gap-1 min-h-[36px]"
            data-testid="youth-video-open"
          >
            <Video size={14} /> 動画をつける
          </button>
        )}
      </div>
      <p className="text-xs text-slate-600 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-1 mb-2" data-testid="youth-child-notice">
        {YOUTH_NOTICE_CHILD}
      </p>
      {error && <p className="text-sm text-red-600 mb-2" data-testid="youth-error">{error}</p>}
      <button
        type="button"
        onClick={submit}
        disabled={busy}
        className="w-full min-h-[52px] rounded-xl bg-blue-600 text-white text-base font-bold disabled:opacity-40"
        data-testid="youth-submit"
      >
        {busy ? "送っています..." : "送る"}
      </button>
    </div>
  );
}

// 練習ノートの1件（子ども・指導者・保護者で共通。読むだけ）
function YouthNoteRow({ report, attachmentUrl, attachmentKind, stamps }) {
  const mood = moodOf(report.mental);
  const sites = Array.isArray(report.painSites) ? report.painSites : Object.keys(report.painSites || {});
  return (
    <li className="px-4 py-3 space-y-1" data-testid="youth-note-row">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold text-slate-700">{shortDate(report.date)}</p>
        <p className="text-xs text-slate-500">{placesText(report.practicePlaces)}</p>
      </div>
      {report.practiceContent && <p className="text-sm text-slate-700 whitespace-pre-wrap break-words">{report.practiceContent}</p>}
      <p className="text-xs text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
        <span>{youthPainText(report.vas)}{sites.length ? `（${painSitesText(sites)}）` : ""}</span>
        <span>疲れ {youthFatigueText(report.fatigue)}</span>
        {mood && <span>気分 {mood.face}</span>}
      </p>
      {attachmentUrl && <AttachmentPreview url={attachmentUrl} kind={attachmentKind || "video"} />}
      {stamps && (
        <ReportReactions
          reactions={stamps.of(report.id)}
          staff={stamps.staff}
          role={stamps.role}
          busy={stamps.busy}
          onToggle={(kind) => stamps.toggle(report, kind)}
        />
      )}
    </li>
  );
}

// 練習ノートへのスタンプ（report_reactions。v39 と同じ表）。指導者は押せる、子どもは見るだけ
function useYouthNoteStamps(playerId, staff) {
  const role = useStaffRole();
  const [rows, setRows] = useState([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () =>
    sbSelect("report_reactions", `?player_id=eq.${encodeURIComponent(playerId)}&select=*&order=created_at.asc`)
      .then((r) => {
        setRows(r || []);
        setReady(true);
      })
      .catch(() => setReady(false));
  useEffect(() => {
    setRows([]);
    if (playerId) load();
  }, [playerId]);
  const toggle = async (report, kind) => {
    if (!staff || !role) return;
    const mine = rows.find((x) => String(x.report_id) === String(report.id) && x.kind === kind && x.author_role === role);
    setBusy(true);
    try {
      if (mine) {
        await sbDelete("report_reactions", mine.id);
        setRows((prev) => prev.filter((x) => x.id !== mine.id));
      } else {
        const [row] = await sbInsert("report_reactions", { report_id: report.id, player_id: playerId, author_role: role, kind });
        setRows((prev) => [...prev, row]);
      }
    } catch {
      await load();
    } finally {
      setBusy(false);
    }
  };
  if (!ready) return null;
  return { staff, role, busy, toggle, of: (id) => rows.filter((x) => String(x.report_id) === String(id)) };
}

// 添付の URL（media_attachments）をまとめて読む（指導者・子ども。保護者は guardian_reports が返す）
function useAttachmentMap(ids) {
  const key = (ids || []).filter(Boolean).sort().join(",");
  const [map, setMap] = useState({});
  useEffect(() => {
    if (!key) {
      setMap({});
      return;
    }
    let active = true;
    sbSelect("media_attachments", `?id=in.(${key})&select=id,public_url,kind`)
      .then((rows) => active && setMap(Object.fromEntries((rows || []).map((r) => [r.id, r]))))
      .catch(() => active && setMap({}));
    return () => {
      active = false;
    };
  }, [key]);
  return map;
}

function YouthNotesList({ reports, emptyText = "まだ記録がありません", limit = 30, stamps = null }) {
  const list = (reports || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.id || 0) - (a.id || 0)).slice(0, limit);
  const atts = useAttachmentMap(list.map((r) => r.attachmentId));
  if (!list.length) return <p className="text-sm text-slate-400 text-center py-6">{emptyText}</p>;
  return (
    <ul className="divide-y divide-slate-100" data-testid="youth-notes">
      {list.map((r) => (
        <YouthNoteRow key={r.id || r.date} report={r} attachmentUrl={atts[r.attachmentId]?.public_url} attachmentKind={atts[r.attachmentId]?.kind} stamps={stamps} />
      ))}
    </ul>
  );
}

function NutritionVideoList({ videos }) {
  const list = (videos || []).filter((v) => v && safeHref(v.url));
  if (!list.length) return <p className="text-sm text-slate-400 text-center py-6">栄養の動画は準備中です</p>;
  return (
    <ul className="space-y-3" data-testid="nutrition-videos">
      {list.map((v, i) => {
        const url = safeHref(v.url);
        const embed = getYouTubeEmbedUrl(url);
        return (
          <li key={i} className="bg-white rounded-xl border border-slate-200 p-3 space-y-2">
            <p className="text-sm font-bold text-slate-700">{v.title || "動画"}</p>
            {embed ? (
              <div className="aspect-video rounded-lg overflow-hidden bg-black">
                <iframe src={embed} title={v.title || "動画"} className="w-full h-full" allowFullScreen />
              </div>
            ) : (
              <a href={url} target="_blank" rel="noreferrer" className="text-sm text-blue-600 underline break-all">
                動画を開く
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}
function parseNutritionVideos(text) {
  try {
    const v = JSON.parse(text || "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.url === "string") : [];
  } catch {
    return [];
  }
}
function useOrgNutritionVideos(orgId) {
  const [videos, setVideos] = useState([]);
  const load = async () => {
    try {
      const rows = await sbSelect("app_settings", `?org_id=eq.${encodeURIComponent(orgId)}&key=eq.nutrition_videos&select=value`);
      setVideos(parseNutritionVideos(rows?.[0]?.value));
    } catch {
      setVideos([]);
    }
  };
  useEffect(() => {
    if (orgId) load();
  }, [orgId]);
  return { videos, setVideos, reload: load };
}

// ---------- 使い方（育成チーム。子ども・保護者・指導者が最初に1回見る。「その他」からいつでも開ける） ----------
const YOUTH_GUIDES = {
  child: {
    title: "練習ノートの使い方",
    steps: [
      { icon: Pencil, head: "練習ノートを書こう", text: "練習のあとに、場所 → 痛いところ → 体の疲れ → 気分 をえらんで「送る」。" },
      { icon: CalendarDays, head: "休みの日は書かなくていい", text: "練習がない日は書かなくてもだいじょうぶ。書いた日は、その日のうちなら何回でも直せる。" },
      { icon: History, head: "きろく", text: "これまでの練習ノートが見られる。指導者からのスタンプもここに出る。" },
      { icon: Youtube, head: "栄養", text: "栄養の動画は準備中です。" },
      { icon: Bell, head: "その他", text: "通知をオンにすると、お知らせが届く。" },
    ],
    notice: YOUTH_NOTICE_CHILD,
  },
  guardian: {
    title: "保護者の方へ：使い方",
    steps: [
      { icon: BookOpen, head: "練習ノート", text: "お子さんの練習ノート・動画と、指導者のスタンプを見られます。" },
      { icon: MessageCircle, head: "やり取り", text: "指導者とメッセージをやり取りできます。お子さんの画面には出ません。" },
      { icon: Youtube, head: "栄養", text: "栄養の動画は準備中です。" },
      { icon: Stethoscope, head: "相談", text: "医師・フィジカルトレーナーへの個別相談を申し込めます。" },
      { icon: MoreHorizontal, head: "その他", text: "きょうだいの追加、ログアウト、この使い方。" },
    ],
    notice: YOUTH_NOTICE_GUARDIAN,
  },
  staff: {
    title: "指導者の使い方（育成チーム）",
    steps: [
      { icon: Users, head: "選手タブ", text: "今日の練習ノートの一覧。痛みが続いている子の行は色が変わります。" },
      { icon: Pencil, head: "練習ノートにスタンプ", text: "子どもを選ぶと練習ノート。確認しました・いいね・がんばろう を押せます。" },
      { icon: UserRound, head: "保護者タブ", text: "招待コードを出して保護者に送ります。保護者とのやり取り（スタンプ・未対応／解決済み）と個別相談の申し込みもここ。" },
      { icon: Megaphone, head: "一斉の声かけ", text: "選手タブの下から、すべての家庭に同じ文を送れます。" },
      { icon: MoreHorizontal, head: "その他", text: "栄養の動画の登録、通知、この使い方。" },
    ],
    notice: null,
  },
};
const youthGuideKey = (role) => `resprint.youthGuideSeen.${role}`;
function useYouthGuideSeen(role) {
  const [seen, setSeen] = useState(() => {
    try {
      return window.localStorage.getItem(youthGuideKey(role)) === "1";
    } catch {
      return true;
    }
  });
  const markSeen = () => {
    try {
      window.localStorage.setItem(youthGuideKey(role), "1");
    } catch {
      // 覚えられなくても動く（次に開いたときにもう一度出る）
    }
    setSeen(true);
  };
  return [seen, markSeen];
}
function YouthGuide({ role, onClose, first = false }) {
  const g = YOUTH_GUIDES[role];
  return (
    <div className="fixed inset-0 z-[70] bg-slate-50 overflow-y-auto safe-top" data-testid={`youth-guide-${role}`}>
      <div className="max-w-md mx-auto px-5 py-8 space-y-4">
        <p className="text-lg font-black text-slate-800">{g.title}</p>
        <ol className="space-y-3">
          {g.steps.map((st, i) => {
            const Icon = st.icon;
            return (
              <li key={i} className="bg-white rounded-2xl border border-slate-200 p-4 flex gap-3">
                <span className="shrink-0 w-9 h-9 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center">
                  <Icon size={18} />
                </span>
                <div>
                  <p className="text-sm font-bold text-slate-800">
                    {i + 1}. {st.head}
                  </p>
                  <p className="text-sm text-slate-600 mt-0.5">{st.text}</p>
                </div>
              </li>
            );
          })}
        </ol>
        {g.notice && <p className="text-xs text-slate-500 bg-white rounded-xl border border-slate-200 p-3">{g.notice}</p>}
        <button onClick={onClose} className="w-full min-h-[52px] rounded-xl bg-blue-600 text-white text-base font-bold" data-testid="youth-guide-close">
          {first ? "はじめる" : "閉じる"}
        </button>
      </div>
    </div>
  );
}
function YouthGuideButton({ onClick }) {
  return (
    <button onClick={onClick} className="w-full min-h-[48px] rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-600 flex items-center justify-center gap-1.5" data-testid="youth-guide-open">
      <HelpCircle size={16} /> 使い方
    </button>
  );
}

// 子どもの画面（育成チーム）。PHASE・GATE・プロトコルは出さない
function YouthPlayerHome({ orgId, player, setMyPlayer, onLogout }) {
  const [tab, setTab] = useState("note");
  const { videos } = useOrgNutritionVideos(orgId);
  const [guardianCount, setGuardianCount] = useState(0);
  const childStamps = useYouthNoteStamps(player.id, false);
  const [guideSeen, markGuideSeen] = useYouthGuideSeen("child");
  const [guideOpen, setGuideOpen] = useState(false);
  useEffect(() => {
    sbSelect("guardian_links", `?player_id=eq.${encodeURIComponent(player.id)}&select=id`)
      .then((rows) => setGuardianCount((rows || []).length))
      .catch(() => setGuardianCount(0));
  }, [player.id]);
  useEffect(() => {
    refreshPush(sbRpc, { orgId, role: "player", playerId: player.id });
  }, [orgId, player.id]);
  const onSaved = (report, replacedId) => {
    setMyPlayer((prev) =>
      prev
        ? {
            ...prev,
            reports: replacedId ? prev.reports.map((r) => (r.id === replacedId ? report : r)) : [...prev.reports, report],
          }
        : prev
    );
  };
  const tabs = [
    { key: "note", label: "練習ノート", icon: Pencil },
    { key: "history", label: "きろく", icon: History },
    { key: "food", label: "栄養", icon: Youtube },
    { key: "more", label: "その他", icon: MoreHorizontal },
  ];
  return (
    <div className="max-w-md mx-auto px-4 pt-4 pb-28 lg:max-w-4xl lg:pl-60 lg:pb-10" data-testid="youth-player-home">
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 safe-nav lg:inset-x-auto lg:left-0 lg:top-0 lg:w-52 lg:z-10 lg:bg-white lg:border-t-0 lg:border-r lg:pt-[88px]">
        <BottomTabs tabs={tabs} active={tab} onChange={(t) => { setTab(t); window.scrollTo(0, 0); }} />
      </nav>
      {(!guideSeen || guideOpen) && (
        <YouthGuide
          role="child"
          first={!guideSeen}
          onClose={() => {
            markGuideSeen();
            setGuideOpen(false);
          }}
        />
      )}
      <p className="text-sm font-bold text-slate-600 mb-3">{player.name} さん</p>
      {tab === "note" && <YouthNoteForm key={player.id} orgId={orgId} player={player} onSaved={onSaved} guardianCount={guardianCount} />}
      {tab === "history" && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <p className="px-4 pt-4 pb-2 text-sm font-bold text-slate-700">これまでの練習ノート</p>
          <YouthNotesList reports={player.reports} stamps={childStamps} />
        </div>
      )}
      {tab === "food" && (
        <div className="space-y-3">
          <p className="text-sm font-bold text-slate-700">栄養の動画</p>
          <NutritionVideoList videos={videos} />
        </div>
      )}
      {tab === "more" && (
        <div className="space-y-4">
          <NotifyToggle orgId={orgId} role="player" playerId={player.id} />
          <YouthGuideButton onClick={() => setGuideOpen(true)} />
          <button onClick={onLogout} className="w-full min-h-[48px] rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-600 flex items-center justify-center gap-1.5">
            <LogOut size={16} /> ログアウト
          </button>
          <p className="text-center text-[11px] text-slate-400">{APP_BUILD}</p>
        </div>
      )}
    </div>
  );
}

// ---------- 指導者：育成チームの一覧 ----------
function YouthTeamList({ players, selectedId, onSelect }) {
  const settings = useConditionSettings();
  const today = todayStr();
  // 怪我人／怪我をしていない人（一般チームと同じ分け方。怪我の登録・復帰の記録で移る。作者の指示 2026-12-20）
  const injured = players.filter((p) => isInjured(p));
  const healthy = players.filter((p) => !isInjured(p));
  const [viewState, setView] = useState(null);
  const view = viewState || (injured.length === 0 && healthy.length > 0 ? "healthy" : "injured");
  const shown = view === "injured" ? injured : healthy;
  const rows = shown
    .map((p) => {
      const f = youthPainFlag(p, settings.criteria, today);
      // 休みの日は書かなくてよいので、記録のない子を上に寄せたり目立たせたりしない（作者の指示 2026-12-20）
      return { p, ...f, group: f.hit ? 0 : 1 };
    })
    .sort((a, b) => a.group - b.group || a.p.name.localeCompare(b.p.name, "ja"));
  const recorded = rows.filter((r) => r.today).length;
  const c = settings.criteria || {};
  return (
    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden h-fit print:hidden" data-testid="youth-team-list">
      <div className="flex border-b border-slate-200">
        {[
          ["injured", "怪我人", injured.length],
          ["healthy", "怪我をしていない人", healthy.length],
        ].map(([k, label, n]) => (
          <button
            key={k}
            onClick={() => setView(k)}
            className={`flex-1 text-xs font-bold py-2.5 ${view === k ? "text-blue-700 border-b-2 border-blue-600" : "text-slate-400"}`}
            data-testid={`youth-list-${k}`}
          >
            {label} ({n})
          </button>
        ))}
      </div>
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
        <p className="text-sm font-bold text-slate-700">{view === "injured" ? "怪我人" : "復帰者を含む"} {shown.length}名</p>
        <p className="text-xs text-slate-500">今日の記録 {recorded}/{shown.length}</p>
      </div>
      <ul className="divide-y divide-slate-100">
        {rows.map(({ p, today: t, hit }) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => onSelect(p.id)}
              data-testid={`youth-row-${p.id}`}
              data-flag={hit ? "1" : "0"}
              className={`w-full text-left px-4 py-3 flex items-start justify-between gap-2 ${
                hit ? "bg-red-50 border-l-4 border-red-400" : selectedId === p.id ? "bg-blue-50" : "hover:bg-slate-50"
              }`}
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-800">{p.name}</p>
                {t ? (
                  <p className="text-xs text-slate-500 truncate">
                    {placesText(t.practicePlaces)}
                    {t.practiceContent ? `　${t.practiceContent.slice(0, 24)}${t.practiceContent.length > 24 ? "…" : ""}` : ""}
                  </p>
                ) : null}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {p.guardianSupportStatus === "unresolved" && (
                  <span className="bg-red-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full">保護者 未対応</span>
                )}
                {t?.attachmentId && <Video size={14} className="text-slate-500" aria-label="動画あり" />}
                {t && <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">{youthPainText(t.vas)}</span>}
              </div>
            </button>
          </li>
        ))}
        {!rows.length && (
          <li className="px-4 py-6 text-sm text-slate-400 text-center">{view === "injured" ? "怪我人はいません" : "子どもが登録されていません"}</li>
        )}
      </ul>
      <div className="px-4 py-3 border-t border-slate-100 space-y-1">
        <p className="text-[11px] text-slate-500">
          赤い行：
          {[c.pain_min?.on && youthPainRuleText(c.pain_min.value), c.pain_days?.on && `${youthPainRuleText(c.pain_days.min, true)}が ${c.pain_days.days} 日続く`]
            .filter(Boolean)
            .join("／") || "目安なし"}
        </p>
        <p className="text-[11px] text-slate-500 leading-relaxed">{DISCLAIMER_MAIN}</p>
      </div>
      <GuardianBroadcastBox players={players} />
    </div>
  );
}

// 指導者：保護者への一斉の声かけ（家庭ごとに別々に届く）
function GuardianBroadcastBox({ players }) {
  const staffRole = useStaffRole();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("最近、何か気になることはありますか？");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const send = async () => {
    setMsg(null);
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    try {
      const ids = players.map((p) => p.id);
      const links = ids.length
        ? await sbSelect("guardian_links", `?player_id=in.(${ids.map(encodeURIComponent).join(",")})&select=player_id`)
        : [];
      const targets = [...new Set((links || []).map((l) => l.player_id))];
      if (!targets.length) {
        setMsg("保護者が登録されている子どもがいません");
        return;
      }
      const ok = await askConfirm(`${targets.length} 家庭に送りますか？`, { body: "家庭ごとに別々に届きます。", okLabel: "送る" });
      if (!ok) return;
      await sbInsert(
        "guardian_messages",
        targets.map((pid) => ({ player_id: pid, sender: "staff", staff_role: staffRole || null, content: body, broadcast: true }))
      );
      setMsg(`${targets.length} 家庭に送りました`);
    } catch (err) {
      setMsg(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="border-t border-slate-200 px-4 py-3" data-testid="guardian-broadcast">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between text-sm font-bold text-slate-700 min-h-[36px]">
        <span className="flex items-center gap-1.5"><Megaphone size={15} className="text-blue-600" /> 保護者に一斉に声をかける</span>
        {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          <button onClick={send} disabled={busy} className="w-full min-h-[44px] rounded-lg bg-blue-600 text-white text-sm font-bold disabled:opacity-40">
            {busy ? "送っています..." : "送る"}
          </button>
          {msg && <p className="text-xs text-slate-600">{msg}</p>}
        </div>
      )}
    </div>
  );
}

// 指導者：子どもの練習ノート（選手詳細の「練習ノート」タブ）
function YouthNotesPanel({ player }) {
  const stamps = useYouthNoteStamps(player.id, true);
  return (
    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden" data-testid="youth-notes-panel">
      <p className="px-4 pt-4 pb-2 text-sm font-bold text-slate-700">練習ノート</p>
      <YouthNotesList reports={player.reports} limit={60} stamps={stamps} />
    </div>
  );
}

// 指導者：保護者・保護者とのやり取り・相談（選手詳細の「保護者」タブ）
function YouthFamilyPanel({ orgId, player, setCoachPlayers }) {
  const staffRole = useStaffRole();
  const [links, setLinks] = useState([]);
  const [invite, setInvite] = useState(null);
  const [messages, setMessages] = useState([]);
  const [stampRows, setStampRows] = useState(null); // null＝表がない DB（スタンプを出さない）
  const [stampBusy, setStampBusy] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const load = async () => {
    try {
      const [l, m] = await Promise.all([
        sbSelect("guardian_links", `?player_id=eq.${encodeURIComponent(player.id)}&select=id,display_name,created_at&order=created_at.asc`),
        sbSelect("guardian_messages", `?player_id=eq.${encodeURIComponent(player.id)}&select=*&order=created_at.asc`),
      ]);
      sbSelect("guardian_message_reactions", `?player_id=eq.${encodeURIComponent(player.id)}&select=*&order=created_at.asc`)
        .then((r) => setStampRows(r || []))
        .catch(() => setStampRows(null));
      setLinks(l || []);
      setMessages(m || []);
    } catch (err) {
      setError(errText(err));
    }
  };
  useEffect(() => {
    setInvite(null);
    setError(null);
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [player.id]);

  const makeInvite = async () => {
    try {
      setInvite(await sbRpc("guardian_invite_create", { p_player_id: player.id }));
    } catch (err) {
      setError(errText(err));
    }
  };
  const unlink = async (l) => {
    const ok = await askConfirm(`${l.display_name} の登録を外しますか？`, { body: "外すと、この子の記録を見られなくなります。", okLabel: "外す" });
    if (!ok) return;
    try {
      await sbDelete("guardian_links", l.id);
      load();
    } catch (err) {
      setError(errText(err));
    }
  };
  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    try {
      await sbInsert("guardian_messages", { player_id: player.id, sender: "staff", staff_role: staffRole || null, content: body });
      setText("");
      load();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  const toggleStamp = async (msg, kind) => {
    if (!staffRole || !stampRows) return;
    const mine = stampRows.find((x) => String(x.message_id) === String(msg.id) && x.kind === kind && x.author_role === staffRole);
    setStampBusy(true);
    try {
      if (mine) {
        await sbDelete("guardian_message_reactions", mine.id);
        setStampRows((prev) => prev.filter((x) => x.id !== mine.id));
      } else {
        const [row] = await sbInsert("guardian_message_reactions", { message_id: msg.id, player_id: player.id, author_role: staffRole, kind });
        setStampRows((prev) => [...prev, row]);
      }
    } catch (err) {
      setError(errText(err));
    } finally {
      setStampBusy(false);
    }
  };
  const setStatus = async (status) => {
    try {
      await sbUpdate("players", player.id, { guardian_support_status: status });
      setCoachPlayers((prev) => prev.map((p) => (p.id === player.id ? { ...p, guardianSupportStatus: status } : p)));
    } catch (err) {
      setError(errText(err));
    }
  };
  const inviteUrl = invite ? `${window.location.origin}/#family=${invite.code}` : "";
  const card = "bg-white rounded-xl border border-slate-200 p-5 space-y-3";
  return (
    <div className="space-y-4" data-testid="youth-family-panel">
      {error && <p className="text-xs text-red-500">{error}</p>}
      <div className={card}>
        <p className="text-sm font-bold text-slate-700">保護者</p>
        {links.length ? (
          <ul className="space-y-1">
            {links.map((l) => (
              <li key={l.id} className="flex items-center justify-between text-sm">
                <span>{l.display_name}</span>
                <button onClick={() => unlink(l)} className="text-xs text-slate-500 underline min-h-[36px]">登録を外す</button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-slate-500">まだ登録がありません</p>
        )}
        {invite ? (
          <div className="bg-slate-50 rounded-lg p-3 space-y-1" data-testid="guardian-invite">
            <p className="text-xs text-slate-500">招待コード（14日間）</p>
            <p className="text-xl font-mono font-bold tracking-widest text-slate-800">{invite.code}</p>
            <p className="text-[11px] text-slate-500 break-all">{inviteUrl}</p>
            <button
              onClick={() => navigator.clipboard?.writeText(`${player.name} さんの保護者の方へ\nRE:SPRINT の登録はこちらから：${inviteUrl}\n招待コード：${invite.code}`).catch(() => {})}
              className="min-h-[36px] px-3 rounded-lg border border-slate-300 text-xs font-bold text-slate-600"
            >
              案内の文をコピー
            </button>
          </div>
        ) : (
          <button onClick={makeInvite} className="min-h-[40px] px-4 rounded-lg bg-blue-600 text-white text-sm font-bold" data-testid="guardian-invite-create">
            保護者の招待コードを出す
          </button>
        )}
      </div>

      <div className={card}>
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-bold text-slate-700">保護者とのやり取り</p>
          {player.guardianSupportStatus && (
            <div className="flex gap-1">
              {["unresolved", "resolved"].map((s) => (
                <button
                  key={s}
                  onClick={() => setStatus(s)}
                  className={`min-h-[32px] px-2.5 rounded-full text-[11px] font-bold border ${
                    player.guardianSupportStatus === s
                      ? s === "resolved" ? "bg-green-600 text-white border-green-600" : "bg-red-600 text-white border-red-600"
                      : "border-slate-300 text-slate-500"
                  }`}
                  data-testid={`guardian-status-${s}`}
                >
                  {s === "resolved" ? "解決済み" : "未対応"}
                </button>
              ))}
            </div>
          )}
        </div>
        <ul className="space-y-2 max-h-80 overflow-y-auto" data-testid="guardian-thread">
          {messages.map((m) => (
            <li key={m.id} className={`flex ${m.sender === "staff" ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${m.sender === "staff" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-800"}`}>
                <p className="whitespace-pre-wrap break-words">{m.content}</p>
                <p className={`text-[10px] mt-0.5 ${m.sender === "staff" ? "text-blue-100" : "text-slate-400"}`}>
                  {m.sender === "staff" ? CHAT_STAFF_ROLE_LABELS[m.staff_role] || "指導者" : m.guardian_name || "保護者"}{" "}
                  {new Date(m.created_at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                </p>
                {m.sender === "guardian" && stampRows && (
                  <div data-testid="guardian-message-stamp-buttons">
                    <ReportReactions
                      reactions={stampRows.filter((x) => String(x.message_id) === String(m.id))}
                      staff
                      role={staffRole}
                      busy={stampBusy}
                      onToggle={(kind) => toggleStamp(m, kind)}
                    />
                  </div>
                )}
              </div>
            </li>
          ))}
          {!messages.length && <li className="text-xs text-slate-400">まだやり取りはありません</li>}
        </ul>
        <div className="flex gap-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} className="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-sm" aria-label="保護者へのメッセージ" />
          <button onClick={send} disabled={busy || !text.trim()} className="shrink-0 min-h-[44px] px-4 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:opacity-40">
            送る
          </button>
        </div>
      </div>

      <ConsultRequestForm
        title="個別相談を申し込む"
        onSubmit={async ({ kind, note, preferred }) => {
          await sbInsert("consultation_requests", {
            org_id: orgId,
            player_id: player.id,
            kind,
            note,
            status: "requested",
            requested_by: "staff",
            preferred_time: preferred || null,
          });
        }}
      />
    </div>
  );
}

function ConsultRequestForm({ title, onSubmit, polite = true }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("doctor");
  const [note, setNote] = useState("");
  const [preferred, setPreferred] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const submit = async () => {
    setMsg(null);
    if (!note.trim()) {
      setMsg("相談したいことを入力してください");
      return;
    }
    setBusy(true);
    try {
      await onSubmit({ kind, note: note.trim(), preferred: preferred.trim() });
      setNote("");
      setPreferred("");
      setMsg("申し込みました。日程は担当から連絡します。");
    } catch (err) {
      setMsg(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5" data-testid="consult-request">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between text-sm font-bold text-slate-700 min-h-[36px]">
        <span className="flex items-center gap-1.5"><Stethoscope size={15} className="text-blue-600" /> {title}</span>
        {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      {open && (
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap gap-2">
            {CONSULT_TARGETS.map((t) => (
              <ChoiceChip key={t.key} on={kind === t.key} onClick={() => setKind(t.key)} testId={`consult-${t.key}`}>
                {t.label}
              </ChoiceChip>
            ))}
          </div>
          <p className="text-xs text-slate-500" data-testid="consult-doctor-notice">{YOUTH_NOTICE_DOCTOR}</p>
          <textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, 1000))} rows={3} placeholder="相談したいこと" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          <input value={preferred} onChange={(e) => setPreferred(e.target.value.slice(0, 200))} placeholder="希望の日時（なくてもかまいません）" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          <button onClick={submit} disabled={busy} className="w-full min-h-[44px] rounded-lg bg-blue-600 text-white text-sm font-bold disabled:opacity-40">
            {busy ? "送っています..." : "申し込む"}
          </button>
          {msg && <p className="text-xs text-slate-600">{msg}</p>}
        </div>
      )}
    </div>
  );
}

// 指導者の「その他」：栄養の動画の一覧（app_settings の nutrition_videos。育成チームだけ）
function NutritionVideosSetting({ orgId }) {
  const { videos, setVideos } = useOrgNutritionVideos(orgId);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [msg, setMsg] = useState(null);
  const save = async (next) => {
    setMsg(null);
    try {
      await sbUpsert("app_settings", { org_id: orgId, key: "nutrition_videos", value: JSON.stringify(next) }, "org_id,key");
      setVideos(next);
    } catch (err) {
      setMsg(errText(err));
    }
  };
  const add = async () => {
    if (!safeHref(url.trim())) {
      setMsg("https:// で始まる URL を貼り付けてください");
      return;
    }
    await save([...videos, { title: title.trim() || "栄養の動画", url: url.trim() }]);
    setTitle("");
    setUrl("");
  };
  return (
    <div className="bg-white rounded-xl border border-slate-200 p-5" data-testid="nutrition-setting">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between text-sm font-bold text-slate-700 min-h-[36px]">
        <span className="flex items-center gap-1.5"><Youtube size={15} className="text-red-600" /> 栄養の動画（{videos.length}）</span>
        {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      {open && (
        <div className="mt-3 space-y-2">
          <ul className="space-y-1">
            {videos.map((v, i) => (
              <li key={i} className="flex items-center justify-between gap-2 text-sm">
                <span className="truncate">{v.title}</span>
                <button onClick={() => save(videos.filter((_, j) => j !== i))} className="text-xs text-slate-500 underline min-h-[36px] shrink-0">削除</button>
              </li>
            ))}
          </ul>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="題名" className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=..." className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" />
          <button onClick={add} className="w-full min-h-[40px] rounded-lg bg-blue-600 text-white text-sm font-bold">追加する</button>
          {msg && <p className="text-xs text-red-500">{msg}</p>}
        </div>
      )}
    </div>
  );
}

// ==================================================================
// 保護者の画面（組織のメンバーにはならない。読むのは guardian_* の関数だけ）
// ==================================================================
const GUARDIAN_SESSION_KEY = "resprint.guardian";
function readFamilyCodeFromUrl() {
  if (typeof window === "undefined") return null;
  const m = window.location.hash.match(/^#family=([a-z2-9]{6,20})$/i);
  return m ? m[1].toLowerCase() : null;
}
function clearFamilyFromUrl() {
  try {
    if (/^#family=/.test(window.location.hash)) window.history.replaceState(null, "", window.location.pathname + window.location.search);
  } catch {
    // そのままでも動く
  }
}
function hasGuardianSession() {
  try {
    return window.localStorage.getItem(GUARDIAN_SESSION_KEY) === "1" && hasAuthSession();
  } catch {
    return false;
  }
}
function setGuardianSession(on) {
  try {
    if (on) window.localStorage.setItem(GUARDIAN_SESSION_KEY, "1");
    else window.localStorage.removeItem(GUARDIAN_SESSION_KEY);
  } catch {
    // 覚えられなくても、その場は使える
  }
}

function GuardianShell({ children, onExit }) {
  return (
    <div className="min-h-screen bg-slate-100 flex flex-col" data-testid="guardian-app">
      <header className="bg-slate-900 text-white sticky top-0 z-20 shadow-md safe-top safe-x">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-2 px-4 pb-3">
          <span className="flex items-center gap-2 font-bold tracking-tight text-lg">
            <Flame className="text-orange-400" size={22} /> RE:SPRINT
            <span className="text-slate-400 font-normal text-xs">保護者</span>
          </span>
          {onExit && (
            <button onClick={onExit} className="p-2.5 -mr-2 rounded-full text-slate-400 hover:text-white" aria-label="ログアウト">
              <LogOut size={16} />
            </button>
          )}
        </div>
      </header>
      <main className="flex-1 safe-bottom safe-x">{children}</main>
    </div>
  );
}

function GuardianNotice() {
  return (
    <p className="text-[11px] text-slate-600 leading-relaxed bg-slate-100 border border-slate-200 rounded-xl p-3" data-testid="guardian-notice">
      {YOUTH_NOTICE_GUARDIAN}
    </p>
  );
}

// 招待コードで登録（その子と結びつく）
function GuardianJoin({ initialCode, onJoined, onCancel }) {
  const [code, setCode] = useState(initialCode || "");
  const [checked, setChecked] = useState(null); // { player_name, org_name }
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const check = async (c = code) => {
    setError(null);
    const v = String(c || "").trim().toLowerCase();
    if (!v) {
      setError("招待コードを入力してください");
      return;
    }
    setBusy(true);
    try {
      await ensureAnonymousSession();
      const res = await sbRpc("guardian_invite_check", { p_code: v });
      if (!res?.ok) {
        setError(res?.reason === "expired" ? "この招待コードは期限が切れています。指導者に新しいコードをもらってください。" : "この招待コードは使えません。");
        return;
      }
      setChecked(res);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (initialCode) check(initialCode);
  }, []);
  const join = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await sbRpc("guardian_redeem", {
        p_code: code.trim().toLowerCase(),
        p_name: name.trim() || null,
        p_consent_version: null,
      });
      setGuardianSession(true);
      onJoined(res?.player_id);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="max-w-md mx-auto px-4 py-6 space-y-4" data-testid="guardian-join">
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
        <p className="text-base font-bold text-slate-800">保護者の登録</p>
        {!checked ? (
          <>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="招待コード"
              autoCapitalize="none"
              className="w-full border border-slate-300 rounded-lg px-3 py-3 text-lg font-mono tracking-widest"
              data-testid="guardian-code"
            />
            <button onClick={() => check()} disabled={busy} className="w-full min-h-[48px] rounded-xl bg-blue-600 text-white font-bold disabled:opacity-40">
              {busy ? "確認しています..." : "次へ"}
            </button>
          </>
        ) : (
          <>
            <p className="text-sm text-slate-700">
              {checked.org_name} の <span className="font-bold">{checked.player_name}</span> さんの保護者として登録します。
            </p>
            <input
              value={name}
              onChange={(e) => setName(e.target.value.slice(0, 40))}
              placeholder="お名前（例：母）"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
              data-testid="guardian-name"
            />
            <button onClick={join} disabled={busy} className="w-full min-h-[48px] rounded-xl bg-blue-600 text-white font-bold disabled:opacity-40" data-testid="guardian-join-submit">
              {busy ? "登録しています..." : "登録する"}
            </button>
          </>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
        {onCancel && (
          <button onClick={onCancel} className="w-full text-sm text-slate-500 underline min-h-[40px]">
            もどる
          </button>
        )}
      </div>
      <GuardianNotice />
    </div>
  );
}

function GuardianHome({ onAddChild, onExit }) {
  const [children, setChildren] = useState(null);
  const [guideSeen, markGuideSeen] = useYouthGuideSeen("guardian");
  const [guideOpen, setGuideOpen] = useState(false);
  const [childId, setChildId] = useState(null);
  const [tab, setTab] = useState("notes");
  const [reports, setReports] = useState([]);
  const [messages, setMessages] = useState([]);
  const [videos, setVideos] = useState([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    sbRpc("guardian_children")
      .then((rows) => {
        setChildren(rows || []);
        if (rows?.length) setChildId((cur) => cur || rows[0].player_id);
      })
      .catch((err) => setError(errText(err)));
  }, []);
  const loadChild = async (id) => {
    try {
      const [r, m, v] = await Promise.all([
        sbRpc("guardian_reports", { p_player_id: id, p_days: 60 }),
        sbRpc("guardian_messages_list", { p_player_id: id }),
        sbRpc("guardian_nutrition_videos", { p_player_id: id }).catch(() => null),
      ]);
      setReports(r || []);
      setMessages(m || []);
      setVideos(parseNutritionVideos(v));
    } catch (err) {
      setError(errText(err));
    }
  };
  useEffect(() => {
    if (!childId) return undefined;
    loadChild(childId);
    const t = setInterval(() => document.visibilityState === "visible" && loadChild(childId), 30000);
    return () => clearInterval(t);
  }, [childId]);
  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    try {
      await sbRpc("guardian_send", { p_player_id: childId, p_content: body });
      setText("");
      loadChild(childId);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };
  if (children === null) {
    return (
      <div className="flex justify-center py-24 text-slate-400">
        <Loader2 className="animate-spin" size={24} />
      </div>
    );
  }
  if (!children.length) {
    return <GuardianJoin onJoined={() => window.location.reload()} />;
  }
  const child = children.find((c) => c.player_id === childId) || children[0];
  const notes = reports.map((r) => ({
    id: r.id,
    date: r.date,
    practicePlaces: r.practice_places || [],
    practiceContent: r.practice_content || "",
    vas: r.vas,
    fatigue: r.fatigue,
    mental: r.mental,
    painSites: r.pain_sites || [],
    attachment: r.attachment,
    reactions: Array.isArray(r.reactions) ? r.reactions : [],
  }));
  const tabs = [
    { key: "notes", label: "練習ノート", icon: BookOpen },
    { key: "chat", label: "やり取り", icon: MessageCircle },
    { key: "food", label: "栄養", icon: Youtube },
    { key: "consult", label: "相談", icon: Stethoscope },
    { key: "more", label: "その他", icon: MoreHorizontal },
  ];
  return (
    <div className="max-w-2xl mx-auto px-4 pt-4 pb-28 space-y-4" data-testid="guardian-home">
      {(!guideSeen || guideOpen) && (
        <YouthGuide
          role="guardian"
          first={!guideSeen}
          onClose={() => {
            markGuideSeen();
            setGuideOpen(false);
          }}
        />
      )}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 safe-nav">
        <BottomTabs tabs={tabs} active={tab} onChange={(t) => { setTab(t); window.scrollTo(0, 0); }} />
      </nav>
      {children.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {children.map((c) => (
            <ChoiceChip key={c.player_id} on={c.player_id === child.player_id} onClick={() => setChildId(c.player_id)}>
              {c.name}
            </ChoiceChip>
          ))}
        </div>
      ) : (
        <p className="text-sm font-bold text-slate-700">{child.name} さん</p>
      )}
      {error && <p className="text-xs text-red-500">{error}</p>}
      {tab === "notes" && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <p className="px-4 pt-4 pb-2 text-sm font-bold text-slate-700">練習ノート</p>
          {notes.length ? (
            <ul className="divide-y divide-slate-100" data-testid="guardian-notes">
              {notes.map((r) => (
                <YouthNoteRow
                  key={r.id}
                  report={r}
                  attachmentUrl={r.attachment?.public_url}
                  attachmentKind={r.attachment?.kind}
                  stamps={{ staff: false, of: () => r.reactions || [] }}
                />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-slate-400 text-center py-6">まだ記録がありません</p>
          )}
        </div>
      )}
      {tab === "chat" && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3" data-testid="guardian-chat">
          <p className="text-sm font-bold text-slate-700">指導者とのやり取り</p>
          <ul className="space-y-2">
            {messages.map((m) => (
              <li key={m.id} className={`flex ${m.sender === "guardian" ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${m.sender === "guardian" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-800"}`}>
                  <p className="whitespace-pre-wrap break-words">{m.content}</p>
                  <p className={`text-[10px] mt-0.5 ${m.sender === "guardian" ? "text-blue-100" : "text-slate-400"}`}>
                    {m.sender === "guardian" ? m.guardian_name || "保護者" : CHAT_STAFF_ROLE_LABELS[m.staff_role] || "指導者"}{" "}
                    {new Date(m.created_at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </p>
                  {Array.isArray(m.reactions) && m.reactions.length > 0 && (
                    <div className="bg-white rounded-xl px-1.5 pb-1.5 -mx-1 mt-1" data-testid="guardian-message-stamps">
                      <ReportReactions reactions={m.reactions} staff={false} />
                    </div>
                  )}
                </div>
              </li>
            ))}
            {!messages.length && <li className="text-xs text-slate-400">まだやり取りはありません</li>}
          </ul>
          <div className="flex gap-2">
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} className="flex-1 border border-slate-300 rounded-lg px-3 py-2 text-sm" aria-label="指導者へのメッセージ" />
            <button onClick={send} disabled={busy || !text.trim()} className="shrink-0 min-h-[44px] px-4 rounded-lg bg-blue-600 text-white text-sm font-bold disabled:opacity-40">
              送信
            </button>
          </div>
        </div>
      )}
      {tab === "food" && (
        <div className="space-y-3">
          <p className="text-sm font-bold text-slate-700">栄養の動画</p>
          <NutritionVideoList videos={videos} />
        </div>
      )}
      {tab === "consult" && (
        <ConsultRequestForm
          title="個別相談を申し込む"
          onSubmit={({ kind, note, preferred }) =>
            sbRpc("guardian_consult_request", { p_player_id: child.player_id, p_kind: kind, p_note: note, p_preferred_time: preferred || null })
          }
        />
      )}
      {tab === "more" && (
        <div className="space-y-3">
          <YouthGuideButton onClick={() => setGuideOpen(true)} />
          <button onClick={onAddChild} className="w-full min-h-[48px] rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-600">
            きょうだいを追加する（招待コード）
          </button>
          <button onClick={onExit} className="w-full min-h-[48px] rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-600 flex items-center justify-center gap-1.5">
            <LogOut size={16} /> ログアウト
          </button>
          <p className="text-center text-[11px] text-slate-400">{APP_BUILD}</p>
        </div>
      )}
      <GuardianNotice />
    </div>
  );
}

function GuardianApp({ initialCode, onExit }) {
  const [adding, setAdding] = useState(Boolean(initialCode) || !hasGuardianSession());
  const [nonce, setNonce] = useState(0);
  const exit = async () => {
    const ok = await askConfirm("ログアウトしますか？", { body: "もう一度入るには、新しい招待コードが必要です。", okLabel: "ログアウト" });
    if (!ok) return;
    setGuardianSession(false);
    if (!readSession(ORG_SESSION_KEY)) await signOut().catch(() => {});
    onExit();
  };
  return (
    <GuardianShell onExit={hasGuardianSession() ? exit : null}>
      {adding ? (
        <GuardianJoin
          initialCode={initialCode}
          onJoined={() => {
            setAdding(false);
            setNonce((n) => n + 1);
          }}
          onCancel={hasGuardianSession() ? () => setAdding(false) : onExit}
        />
      ) : (
        <GuardianHome key={nonce} onAddChild={() => setAdding(true)} onExit={exit} />
      )}
    </GuardianShell>
  );
}
