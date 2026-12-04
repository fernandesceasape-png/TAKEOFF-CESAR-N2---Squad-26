export type Theme = "light" | "dark";

export const themeStorageKey = "logitwin.tema";
export const darkQuery = "(prefers-color-scheme: dark)";

export function resolveTheme(saved: string | null, prefersDark: boolean): Theme {
  if (saved === "light" || saved === "dark") return saved;
  return prefersDark ? "dark" : "light";
}

// Roda no <head>, antes da primeira pintura, para a tela não piscar no tema errado.
export const themeScript = `(function () {
  var saved = null;
  try { saved = localStorage.getItem("${themeStorageKey}"); } catch (e) {}
  var dark = saved === "dark" || (saved !== "light" && matchMedia("${darkQuery}").matches);
  document.documentElement.classList.toggle("dark", dark);
})();`;
