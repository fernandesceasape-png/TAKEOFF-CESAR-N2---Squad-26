import type { Config } from "tailwindcss";
import colors from "tailwindcss/colors";
import plugin from "tailwindcss/plugin";

// ── Modo escuro ─────────────────────────────────────────────────────────────
// Os tons usados como fundo claro, texto e borda viram variáveis CSS que mudam
// com a classe "dark" no <html>. Assim `bg-slate-50` ou `text-red-800` já valem
// para os dois temas, sem repetir `dark:` em cada componente. Tons fora das
// tabelas abaixo (botões, marcadores, cabeçalhos azuis) são iguais nos dois.
// Para fundo de cartão, use `bg-surface` em vez de `bg-white`.

type Shades = Record<string, string>;
type Usage = "bg" | "text" | "border";

const darkSlate: Record<Usage, Shades> = {
  bg:     { 50: "#1c2b47", 100: "#243452", 200: "#334566", 300: "#475a7d" },
  text:   { 300: "#94a3b8", 400: "#a3b1c6", 500: "#b0bccd", 600: "#c3cddb", 700: "#d7dfe9", 800: "#e6ebf2", 900: "#f8fafc" },
  border: { 50: "#1e2d49", 100: "#243452", 200: "#2d3f60", 300: "#475a7d", 400: "#64789b" },
};

// Tom claro → tom da mesma cor no escuro.
const darkShade: Record<Usage, Shades> = {
  bg:     { 50: "950", 100: "900" },
  text:   { 600: "400", 700: "300", 800: "200", 900: "100" },
  border: { 100: "900", 200: "800", 300: "700", 400: "600" },
};

const tints = ["red", "orange", "amber", "green", "emerald", "teal", "sky", "blue"] as const;

const channels = (hex: string) =>
  [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16)).join(" ");

const lightVars: Shades = { "--surface": channels("#ffffff") };
const darkVars: Shades = { "--surface": channels("#16233b") };

function themed(usage: Usage) {
  const result: Record<string, Shades> = {};
  function add(name: string, shade: string, light: string, dark: string) {
    const variable = `--${usage}-${name}-${shade}`;
    lightVars[variable] = channels(light);
    darkVars[variable] = channels(dark);
    (result[name] ??= {})[shade] = `rgb(var(${variable}) / <alpha-value>)`;
  }
  for (const [shade, dark] of Object.entries(darkSlate[usage])) {
    add("slate", shade, (colors.slate as Shades)[shade], dark);
  }
  for (const name of tints) {
    const palette = colors[name] as Shades;
    for (const [shade, dark] of Object.entries(darkShade[usage])) add(name, shade, palette[shade], palette[dark]);
  }
  return result;
}

const background = themed("bg");
const text = themed("text");
const border = themed("border");

const config: Config = {
  darkMode: "class",
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ["DM Sans", "system-ui", "sans-serif"],
        mono: ["DM Mono", "Fira Code", "monospace"],
      },
      colors: {
        navy: {
          950: "#08101e",
          900: "#0d1a2e",
          800: "#122040",
          700: "#1a2d52",
          600: "#243d6e",
          500: "#2f4f8a",
        },
      },
      backgroundColor: { ...background, surface: "rgb(var(--surface) / <alpha-value>)" },
      textColor: text,
      borderColor: { ...border, DEFAULT: "rgb(var(--border-slate-200) / 1)" },
      ringColor: { blue: { 100: background.blue[100] } },
      ringOffsetColor: { surface: "rgb(var(--surface) / <alpha-value>)" },
      animation: {
        "pulse-slow": "pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite",
      },
    },
  },
  plugins: [
    plugin(({ addBase }) => addBase({
      ":root": lightVars,
      ".dark": { ...darkVars, "color-scheme": "dark" },
    })),
  ],
};

export default config;
