import React, { useEffect, useRef, useState } from "react";

// ============================================================
// 見た目の核になる部品（v15.68〜）
//   陸上のトラックを主役にする。PHASE は「復帰までの1周」として、トラックの上に描く。
//   アイコンと顔は、よくあるアイコン集・絵文字ではなく、ここで描いたものを使う。
// ============================================================

const TRACK = { x: 14, y: 6, w: 362, h: 232, lane: 9, lanes: 5 };

// トラックの形。スタート（ゴール）は手前の直線の中央で、反時計回り
function ovalPath(inset) {
  const x = TRACK.x + inset;
  const y = TRACK.y + inset;
  const w = TRACK.w - inset * 2;
  const h = TRACK.h - inset * 2;
  const r = h / 2;
  return `M${x + w / 2} ${y + h} H${x + w - r} A${r} ${r} 0 0 0 ${x + w - r} ${y} H${x + r} A${r} ${r} 0 0 0 ${x + r} ${y + h} H${x + w / 2}`;
}

// 1周のうち ratio（0〜1）の位置にある点と、内側から外側へ向かう向き
function ovalPoint(inset, ratio) {
  const w = TRACK.w - inset * 2;
  const r = (TRACK.h - inset * 2) / 2;
  const cx = TRACK.x + TRACK.w / 2;
  const cy = TRACK.y + TRACK.h / 2;
  const half = w / 2 - r; // 直線の半分
  const arc = Math.PI * r;
  let d = ratio * (half * 4 + arc * 2);
  if (d <= half) return [cx + d, cy + r, 0, 1];
  d -= half;
  if (d <= arc) {
    const a = Math.PI / 2 - d / r;
    return [cx + half + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a)];
  }
  d -= arc;
  if (d <= half * 2) return [cx + half - d, cy - r, 0, -1];
  d -= half * 2;
  if (d <= arc) {
    const a = -Math.PI / 2 - d / r;
    return [cx - half + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a)];
  }
  d -= arc;
  return [cx - half + d, cy + r, 0, 1];
}

// 復帰までの1周。current / count まで白く塗る。続ける種目がある PHASE には内側に点線を引く
// from を渡すと、その PHASE の位置から走り出す（PHASE が進んだとき）
export function TrackLap({ current, count, continueFrom, from = 0, children }) {
  const { lane, lanes } = TRACK;
  const full = lane * lanes;
  const target = Math.min(100, Math.max(0, (current / count) * 100));
  const [done, setDone] = useState((from / count) * 100);
  const first = useRef(true);
  useEffect(() => {
    // 途中から走り出すときは、いまいた場所を見せてから動かす
    const t = setTimeout(() => setDone(target), first.current && from ? 450 : 30);
    first.current = false;
    return () => clearTimeout(t);
  }, [target, from]);
  const run = { strokeDasharray: `${done} 100` };
  const marks = Array.from({ length: count }, (_, i) => i + 1);
  return (
    <div className="relative" data-testid="phase-track" aria-label={`PHASE ${count} のうち ${current}`} role="img">
      <svg viewBox="0 0 390 244" className="block w-full" aria-hidden="true">
        {Array.from({ length: lanes + 1 }, (_, i) => (
          <path key={i} d={ovalPath(lane * i)} fill="none" stroke="#fff" strokeOpacity="0.7" strokeWidth="1.2" />
        ))}
        <path className="lap-run" style={run} pathLength="100" d={ovalPath(full / 2)} fill="none" stroke="#fff" strokeWidth={full} />
        {Array.from({ length: lanes - 1 }, (_, i) => (
          <path
            key={i}
            className="lap-run stroke-orange-500"
            style={run}
            pathLength="100"
            d={ovalPath(lane * (i + 1))}
            fill="none"
            strokeWidth="1.2"
          />
        ))}
        {marks.map((n) => {
          const [x, y, nx, ny] = ovalPoint(full / 2, (n - 0.5) / count);
          const [bx, by, mx, my] = ovalPoint(full / 2, n / count);
          const passed = n <= current;
          return (
            <g key={n}>
              {n !== current && (
                <line
                  x1={bx - (mx * full) / 2}
                  y1={by - (my * full) / 2}
                  x2={bx + (mx * full) / 2}
                  y2={by + (my * full) / 2}
                  strokeWidth="1.6"
                  className={passed ? "stroke-orange-500" : "stroke-white"}
                />
              )}
              <circle cx={x} cy={y} r="11" className={passed ? "fill-white" : "fill-orange-500"} />
              <text
                x={x + nx * 0}
                y={y + ny * 0 + 6.5}
                textAnchor="middle"
                className={`font-num ${passed ? "fill-orange-500" : "fill-white"}`}
                fontSize="19"
              >
                {n}
              </text>
            </g>
          );
        })}
        {continueFrom && (
          <path
            d={ovalPath(full + 7)}
            pathLength="100"
            fill="none"
            stroke="#fff"
            strokeWidth="2.5"
            strokeDasharray={`${100 - ((continueFrom - 1) / count) * 100} 100`}
            strokeDashoffset={-((continueFrom - 1) / count) * 100}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
    </div>
  );
}

// ログイン画面などの地に敷く、画面からはみ出すトラックのコーナー
// 指導者用：怪我をしている選手が、復帰までの1周のどこにいるか。
//   members は [{ id, name, phase, count }]。同じ場所の選手は1つの札にまとめ、押すと中央に名前を並べる
export function TeamLap({ members, onSelect, children }) {
  const { lane, lanes } = TRACK;
  const full = lane * lanes;
  const [openSlot, setOpenSlot] = useState(null);
  const SLOTS = 10;
  const groups = new Map();
  members.forEach((m) => {
    // PHASE の数はプロトコルごとに違うので、1周を10に分けた場所にそろえる
    const slot = Math.min(SLOTS - 1, Math.max(0, Math.floor((((m.phase || 1) - 0.5) / (m.count || SLOTS)) * SLOTS)));
    groups.set(slot, [...(groups.get(slot) || []), m]);
  });
  const shortName = (name) => {
    const first = String(name).trim().split(/[\s\u3000]+/)[0];
    return first.length > 4 ? `${first.slice(0, 4)}…` : first;
  };
  const opened = openSlot !== null ? groups.get(openSlot) : null;
  return (
    <div className="relative text-white" data-testid="team-lap">
      <svg viewBox="0 0 390 244" className="block w-full" aria-hidden="true">
        {Array.from({ length: lanes + 1 }, (_, i) => (
          <path key={i} d={ovalPath(lane * i)} fill="none" stroke="#fff" strokeOpacity="0.55" strokeWidth="1.2" />
        ))}
        <line x1={195} y1={TRACK.y + TRACK.h - full} x2={195} y2={TRACK.y + TRACK.h} stroke="#fff" strokeWidth="4" />
      </svg>
      {[...groups.entries()].map(([slot, list]) => {
        const [x, y] = ovalPoint(full / 2, (slot + 0.5) / SLOTS);
        return (
          <button
            key={slot}
            type="button"
            onClick={() => (list.length === 1 ? onSelect(list[0].id) : setOpenSlot(openSlot === slot ? null : slot))}
            aria-expanded={list.length > 1 ? openSlot === slot : undefined}
            className="absolute flex min-h-[40px] -translate-x-1/2 -translate-y-1/2 items-center"
            style={{ left: `${(x / 390) * 100}%`, top: `${(y / 244) * 100}%` }}
          >
            <span className={`flex items-baseline gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-bold leading-tight ${openSlot === slot ? "bg-slate-900 text-white" : "bg-white text-slate-900"}`}>
              {shortName(list[0].name)}
              {list.length > 1 && <span className="font-num text-[17px] leading-none">+{list.length - 1}</span>}
            </span>
          </button>
        );
      })}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-[24%] text-center">
        {opened ? (
          <div className="pointer-events-auto flex max-h-[110px] flex-wrap justify-center gap-x-3 overflow-y-auto">
            {opened.map((m) => (
              <button key={m.id} type="button" onClick={() => onSelect(m.id)} className="min-h-[36px] text-sm font-bold underline underline-offset-4">
                {m.name}
              </button>
            ))}
          </div>
        ) : (
          children
        )}
      </div>
    </div>
  );
}

// 練習日誌を記録したあとに押される判子
export function SentStamp({ date = new Date(), label = "記録済み", size = 92 }) {
  return (
    <span className="stamp-in inline-flex shrink-0 flex-col items-center justify-center rounded-full border-[3px] border-green-600 text-green-600" style={{ width: size, height: size }}>
      <span className="font-num leading-none" style={{ fontSize: size * 0.34 }}>
        {date.getMonth() + 1}/{date.getDate()}
      </span>
      <span className="mt-1 font-bold leading-none" style={{ fontSize: Math.max(11, size * 0.14) }}>
        {label}
      </span>
    </span>
  );
}

export function TrackCorner({ className = "" }) {
  return (
    <svg viewBox="0 0 400 400" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <circle key={i} cx="60" cy="430" r={150 + i * 38} fill="none" stroke="#fff" strokeOpacity="0.75" strokeWidth="2.5" />
      ))}
      <path d="M342.9 209.0 A359 359 0 0 1 405.9 335" fill="none" stroke="#fff" strokeWidth="38" />
    </svg>
  );
}

export function Wordmark({ className = "" }) {
  return <span className={`font-num whitespace-nowrap ${className}`}>RE:SPRINT</span>;
}

// ---------- 下のタブのアイコン（塗りつぶしの形。24×24） ----------
const icon = (children) =>
  function TabIcon({ size = 24 }) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        {children}
      </svg>
    );
  };
export const TrackIcon = icon(
  <path fillRule="evenodd" d="M8 4.5h8a7.5 7.5 0 0 1 0 15H8a7.5 7.5 0 0 1 0-15Zm0 2.2a5.3 5.3 0 0 0 0 10.6h8a5.3 5.3 0 0 0 0-10.6H8Zm.3 2.3h7.4a3 3 0 0 1 0 6H8.300a3 3 0 0 1 0-6Z" />
);
export const BarbellIcon = icon(<path d="M5 5h3.200v5.700h7.600V5H19v2.500h2.500v3.200H23v2.600h-1.500v3.200H19V19h-3.200v-5.700H8.200V19H5v-2.500H2.500v-3.200H1v-2.600h1.500V7.500H5V5Z" />);
export const NoteIcon = icon(
  <path fillRule="evenodd" d="M4 2.500h16v19H4v-19ZM7 7v2h10V7H7Zm0 4v2h10v-2H7Zm0 4v2h6v-2H7Z" />
);
export const TalkIcon = icon(<path d="M2 3.500h20v13.500H12.500L7 21.500V17H2V3.500Z" />);
export const WhistleIcon = icon(
  <path fillRule="evenodd" d="M2 7h20v4.500h-6.200A7 7 0 1 1 2 13.500V7Zm7 4.200a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.600Z" />
);
export const MoreIcon = icon(<path d="M3 5h18v3H3V5Zm0 5.500h18v3H3v-3ZM3 16h18v3H3v-3Z" />);
export const BibIcon = icon(
  <path fillRule="evenodd" d="M2.5 4h19v16h-19V4Zm2.3 2.100v1.500h1.500V6.100H4.800Zm12.9 0v1.500h1.500V6.100h-1.500ZM11 7.8 8.3 9.300v2.300l2-1v6.500h2.600V7.800H11Z" />
);
export const StepsIcon = icon(<path d="M2 16h5v5H2v-5Zm7.5-5.500h5V21h-5V10.500ZM17 4h5v17h-5V4Z" />);
export const DateIcon = icon(<path fillRule="evenodd" d="M6 2h2.500v2h7V2H18v2h4v17H2V4h4V2ZM4.5 9.500v9h15v-9h-15Zm7.5 2h5V16h-5v-4.500Z" />);
export const PlateIcon = icon(
  <path fillRule="evenodd" d="M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Zm0 3.200a5.8 5.8 0 1 0 0 11.6 5.8 5.8 0 0 0 0-11.600Zm0 2.300a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z" />
);

// ---------- 気分の顔（1＝つらい 〜 5＝とてもいい） ----------
const FACES = [
  <>
    <path d="M9 13.500l5 2.500M27 13.500l-5 2.5" />
    <path d="M11 27.500q7-8 14 0" />
  </>,
  <>
    <path d="M12.5 14v3M23.5 14v3" />
    <path d="M12 26q6-4.5 12 0" />
  </>,
  <>
    <path d="M12.5 13.500v3.500M23.5 13.500v3.5" />
    <path d="M12 24.500h12" />
  </>,
  <>
    <path d="M12.5 13.500v3.500M23.5 13.500v3.5" />
    <path d="M11.5 22.500q6.5 6 13 0" />
  </>,
  <>
    <path d="M9.5 16q3-4.5 6 0M20.5 16q3-4.5 6 0" />
    <path d="M10 21.500h16q-1.5 8-8 8t-8-8Z" fill="currentColor" />
  </>,
];
export function MoodFace({ value, size = 36, ring = false }) {
  const face = FACES[value - 1];
  if (!face) return null;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="inline-block align-middle"
      role="img"
      aria-label={`気分 ${value}`}
    >
      {ring && <circle cx="18" cy="18" r="16" />}
      {face}
    </svg>
  );
}
