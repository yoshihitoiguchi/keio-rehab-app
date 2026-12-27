/** @type {import('tailwindcss').Config} */

// 色・角丸・影・書体はここでまとめて決める（v15.68〜）。クラス名は変えず、値だけを差し替えている。
//   orange-500＝トラックの赤茶（このアプリの色。画面の上の帯と、いまの PHASE）／blue-600・slate-900＝墨（文字と、押すところ）／
//   red＝痛み・SOS・削除（トラックの色と見分けられる深い紅）／amber・yellow＝まだ済んでいないこと／green・emerald＝できた・送信済み
const green = { 50: "#e9f3ec", 100: "#d2e7d8", 200: "#a5cfb2", 300: "#74b288", 400: "#3f9460", 500: "#1d7d49", 600: "#14693b", 700: "#11572f", 800: "#0e4727", 900: "#0b361e" };
const amber = { 50: "#fdf6dc", 100: "#fbeab0", 200: "#f3d877", 300: "#eac443", 400: "#dfae17", 500: "#b98a05", 600: "#8c6803", 700: "#6f5203", 800: "#584103", 900: "#3f2f02" };

export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        slate: { 50: "#f3f4f7", 100: "#e9ebf0", 200: "#d9dce4", 300: "#b4b9c6", 400: "#6a7184", 500: "#565d70", 600: "#434a5d", 700: "#2f364a", 800: "#1c2439", 900: "#141b30" },
        blue: { 50: "#eceef4", 100: "#dfe2eb", 200: "#c3c8d6", 300: "#949cb1", 400: "#5f6881", 500: "#2c3550", 600: "#141b30", 700: "#141b30", 800: "#0d1222", 900: "#090d19" },
        orange: { 50: "#fdece7", 400: "#ec6a4b", 500: "#d6421f", 600: "#b83415" },
        red: { 50: "#fcebf0", 100: "#f8d3de", 200: "#efa9bc", 300: "#e07c97", 400: "#cc3f66", 500: "#bd1846", 600: "#a81039", 700: "#8c0b2e", 800: "#700824" },
        green,
        emerald: green,
        amber,
        yellow: amber,
      },
      // 主なボタンは rounded-full。入力欄や小さなボタンは 10px
      borderRadius: { sm: "3px", md: "10px", lg: "10px", xl: "12px", "2xl": "16px" },
      fontWeight: { semibold: "800", bold: "800", extrabold: "800" },
      // 影は、画面の上に重なるもの（お知らせ・確認の小窓）だけ
      boxShadow: { sm: "none", DEFAULT: "none", md: "none", lg: "0 6px 24px rgb(11 24 48 / 0.18)" },
      fontFamily: {
        sans: ['"Hiragino Sans"', '"Hiragino Kaku Gothic ProN"', '"Noto Sans JP"', '"Noto Sans CJK JP"', '"Yu Gothic UI"', "Meiryo", "system-ui", "sans-serif"],
        // 太字（見出し・ボタン・名前）。src/index.css で font-bold に当てている
        head: ['"LINE Seed JP"', '"Hiragino Sans"', '"Noto Sans JP"', "sans-serif"],
        // 数字とロゴ
        num: ['"Sofia Sans Extra Condensed"', '"Arial Narrow"', "sans-serif"],
      },
    },
  },
  plugins: [],
};
