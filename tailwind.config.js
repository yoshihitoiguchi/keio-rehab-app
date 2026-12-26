/** @type {import('tailwindcss').Config} */

// 色・角丸・影はここでまとめて決める（v15.63〜）。Tailwind の初期値（青みの灰色 slate、明るい青 blue-600 など）は、
// どのアプリでも見る配色になるので使わない。クラス名は変えず、値だけを差し替えている。
//   slate＝色みのない灰色（900 だけはヘッダーの紺）／blue＝押すところ・選んでいるところの濃い青／
//   orange＝ロゴと「いまの PHASE」だけ／red＝痛み・SOS・削除／amber・yellow＝まだ済んでいないこと／green・emerald＝できた・送信済み
const green = { 50: "#eef5ef", 100: "#d9e9dc", 200: "#b5d2bb", 300: "#8bb795", 400: "#5b9a6a", 500: "#3f8452", 600: "#2f7043", 700: "#265b37", 800: "#1f492d", 900: "#183823" };
const amber = { 50: "#fbf5e2", 100: "#f5e8bf", 200: "#e9d594", 300: "#dfc168", 400: "#e3b23c", 500: "#b98512", 600: "#8f650b", 700: "#765309", 800: "#5c4108", 900: "#443006" };

export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        slate: { 50: "#f6f6f6", 100: "#ededed", 200: "#dcdcdc", 300: "#bbbbbb", 400: "#707070", 500: "#5c5c5c", 600: "#474747", 700: "#333333", 800: "#1f1f1f", 900: "#0b1830" },
        blue: { 50: "#edf2f8", 100: "#dae4f0", 200: "#b7cae0", 300: "#8eabce", 400: "#5f86b8", 500: "#3a6bb5", 600: "#1d4a8a", 700: "#163a6e", 800: "#102b52", 900: "#0b1f3c" },
        orange: { 50: "#fcf1e8", 400: "#ee8440", 500: "#e8742a", 600: "#b2510f" },
        red: { 50: "#fbeeec", 100: "#f6dbd7", 200: "#ebb8b1", 300: "#dc8d84", 400: "#d05f54", 500: "#c62f2f", 600: "#b32626", 700: "#931f1f", 800: "#741818" },
        green,
        emerald: green,
        amber,
        yellow: amber,
      },
      // 角丸は「押すもの」にだけ小さく付ける
      borderRadius: { sm: "2px", md: "5px", lg: "5px", xl: "6px", "2xl": "8px" },
      // 影は、画面の上に重なるもの（お知らせ・確認の小窓）だけ
      boxShadow: { sm: "none", DEFAULT: "none", md: "none", lg: "0 6px 24px rgb(11 24 48 / 0.18)" },
      fontFamily: {
        sans: ['"Hiragino Sans"', '"Hiragino Kaku Gothic ProN"', '"Noto Sans JP"', '"Noto Sans CJK JP"', '"Yu Gothic UI"', "Meiryo", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};
