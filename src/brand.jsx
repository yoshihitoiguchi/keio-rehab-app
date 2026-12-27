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

// ログイン画面などの地に敷く、画面からはみ出すトラックのコーナー
export function TrackCorner({ className = "" }) {
  return (
    <svg viewBox="0 0 400 400" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => (
        <circle key={i} cx="470" cy="420" r={140 + i * 38} fill="none" stroke="#fff" strokeOpacity="0.75" strokeWidth="2.5" />
      ))}
      <path d="M261.0 313.3 A235 235 0 0 1 345.5 220.7" fill="none" stroke="#fff" strokeWidth="38" />
    </svg>
  );
}

// ---------- ロゴ ----------
// マーク：頭文字の R。上の丸みがトラックのカーブ（レーン）、下の2本が踏み出す脚。
// 小さく出すとき（32px 以下）は simple でレーンを2本に減らす（線がつぶれないように）。
export function LogoMark({ simple = false, className = "", ...rest }) {
  const lane = simple ? 49 : 30;   // レーンの幅
  const gap = simple ? 14 : 11;    // レーンの間
  const lanes = Array.from({ length: simple ? 2 : 3 }, (_, i) => lane / 2 + i * (lane + gap));
  const top = 324 + gap;           // 脚の上端
  return (
    <svg viewBox="47 76 387 366" className={className} aria-hidden="true" {...rest}>
      <g transform="translate(256 256) skewX(-11) translate(-256 -256)">
        {lanes.map((d) => (
          <path key={d} d={`M84 ${76 + d}H296A${124 - d} ${124 - d} 0 0 1 296 ${324 - d}H84`} fill="none" stroke="currentColor" strokeWidth={lane} />
        ))}
        <path fill="currentColor" d={`M84 ${top}H188V442H84ZM234 ${top}H364L436 442H306Z`} />
      </g>
    </svg>
  );
}

// 文字のロゴ。「:」はスターティングブロックの2枚。書体の読み込みを待たずに出るよう、輪郭で持つ。
// 大きさは text-[..px] で決める（文字の高さがその約 2/3）。
export function Wordmark({ className = "" }) {
  return (
    <span className={`inline-flex ${className}`}>
      <svg viewBox="0 -2 521 104" style={{ height: "0.68em" }} fill="currentColor" role="img" aria-label="RE:SPRINT">
        <path d="M2.9 100Q0.5 100 0.9 97.9L16.2 2.1Q16.6 0 18.3 0H39.7Q55.4 0 62.4 6.3Q69.5 12.5 69.5 26.9Q69.5 33.7 67.4 40.1Q65.3 46.4 61.5 51.1Q57.7 55.7 52.7 57.7V57.9L62 97.9Q62.3 98.8 61.7 99.4Q61.1 100 60.2 100H41.2Q39.4 100 39.1 97.9L32.1 62.3H28.4L22.7 97.9Q22.4 100 20.6 100ZM31.5 43.7H35Q38.8 43.7 41.4 41.8Q44 39.8 45.4 36.3Q46.9 32.8 46.9 28.1Q46.9 23.7 44.9 21.8Q42.9 20 38.6 20H35.3ZM70 100Q67.6 100 68 97.9L83.3 2.1Q83.8 0 85.5 0H131.1Q133.4 0 132.9 2.1L130.5 17.9Q130.2 20 128.4 20H102.4L99.3 40H122.4Q124.7 40 124.2 42.1L121.9 56.9Q121.6 59.1 119.8 59.1H96.3L93.1 80H118.4Q120.7 80 120.4 82.1L117.8 97.9Q117.5 100 115.7 100ZM185.8 100.9Q170.4 100.9 164.1 92.9Q157.9 84.9 161.1 70.2Q161.5 68.1 163.2 68.1H180.8Q182.9 68.1 182.6 70.2Q181.5 75.7 182.7 78.7Q183.8 81.7 187 81.7Q190.2 81.7 191.9 79.5Q193.6 77.3 193.6 72.8Q193.6 69.8 192.3 67.1Q191 64.4 188.1 61.5L177.3 50.8Q172.1 45.6 169.8 40.2Q167.5 34.8 167.5 27.2Q167.5 13.9 175 6.5Q182.6 -0.9 196.2 -0.9Q211 -0.9 217.5 6.9Q224 14.7 221.2 29Q220.8 31.3 219.1 31.3H201.1Q198.9 31.3 199.2 29Q200.3 23.8 199.2 21.1Q198.2 18.3 195.3 18.3Q192.7 18.3 191.3 20.1Q189.9 21.8 189.9 25.2Q189.9 28.5 191.1 30.8Q192.2 33.1 195 35.7L206.7 47.2Q211.6 51.9 213.8 57Q216 62.1 216 70.1Q216 84.6 207.9 92.7Q199.9 100.9 185.8 100.9ZM221.3 100Q218.9 100 219.4 97.9L234.6 2.1Q235.1 0 236.8 0H255.8Q270.5 0 277.8 6.4Q285 12.8 285 26Q285 38.8 280.8 48Q276.6 57.3 268.8 62.2Q261 67.2 250 67.2H246.1L241.2 97.9Q240.9 100 239 100ZM249.3 47.2H251.6Q254.9 47.2 257.4 44.8Q260 42.4 261.3 38.1Q262.7 33.7 262.7 28.2Q262.7 23.8 261 21.9Q259.2 20 255.7 20H253.7ZM283.7 100Q281.3 100 281.8 97.9L297 2.1Q297.5 0 299.2 0H320.5Q336.3 0 343.3 6.3Q350.3 12.5 350.3 26.9Q350.3 33.7 348.2 40.1Q346.2 46.4 342.4 51.1Q338.5 55.7 333.5 57.7V57.9L342.8 97.9Q343.1 98.8 342.5 99.4Q341.9 100 341 100H322.1Q320.2 100 319.9 97.9L312.9 62.3H309.2L303.6 97.9Q303.3 100 301.5 100ZM312.3 43.7H315.8Q319.6 43.7 322.2 41.8Q324.8 39.8 326.3 36.3Q327.7 32.8 327.7 28.1Q327.7 23.7 325.7 21.8Q323.7 20 319.5 20H316.1ZM350.9 100Q348.4 100 348.9 97.9L364.2 2.1Q364.6 0 366.3 0H384.2Q386.4 0 386 2.1L370.7 97.9Q370.4 100 368.6 100ZM382.3 100Q380 100 380.5 97.9L395.7 2.1Q396.2 0 397.9 0H418.6Q420.6 0 420.8 2.1L425.8 47.3Q426.3 52.4 426.7 57.4Q427.2 62.4 427.6 68.2H427.9Q428.2 63.1 428.8 56.9Q429.3 50.8 430 44.8Q430.7 38.8 431.3 34.2L436.5 2.1Q436.9 0 438.6 0H455.7Q457.9 0 457.5 2.1L442.1 97.9Q442 100 440 100H419.4Q417.4 100 417.2 97.9L413.3 66.6Q412.1 56.5 411.3 47.4Q410.5 38.3 410.2 32.7H409.9Q409.6 37.4 409.1 43.5Q408.5 49.6 407.9 55.8Q407.2 62 406.3 67.3L401.4 97.9Q401.1 100 399.2 100ZM468.2 100Q465.9 100 466.2 97.9L478.7 20H463.3Q461.2 20 461.5 17.9L464.1 2.1Q464.5 0 466.2 0H518.6Q520.9 0 520.4 2.1L518 17.9Q517.7 20 515.8 20H500.6L488 97.9Q487.9 100 486.1 100Z" />
        <path d="M127.2 100.0H152.2L156.5 73.0H131.5ZM135.1 50.0H160.1L164.4 23.0H139.4Z" />
      </svg>
    </span>
  );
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
