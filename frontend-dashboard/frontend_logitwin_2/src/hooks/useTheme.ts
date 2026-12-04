"use client";

import { useEffect, useSyncExternalStore } from "react";
import { darkQuery, resolveTheme, themeStorageKey, type Theme } from "@/lib/theme";

// A classe "dark" no <html> é a fonte única do tema: o script do layout a define antes do React.
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["class"] });
  return () => observer.disconnect();
}

function currentTheme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme, () => "light");
}

export function useThemeToggle() {
  const theme = useTheme();

  // Sem escolha salva, acompanha a mudança do sistema com a página aberta.
  useEffect(() => {
    const media = window.matchMedia(darkQuery);
    function followSystem() {
      let saved: string | null = null;
      try {
        saved = localStorage.getItem(themeStorageKey);
      } catch {
        // O navegador pode restringir o armazenamento local.
      }
      // Com o armazenamento restrito, a escolha desta página não é lembrada.
      applyTheme(resolveTheme(saved, media.matches));
    }
    media.addEventListener("change", followSystem);
    return () => media.removeEventListener("change", followSystem);
  }, []);

  function toggleTheme() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    applyTheme(next);
    try {
      localStorage.setItem(themeStorageKey, next);
    } catch {
      // A escolha continua valendo nesta página.
    }
  }

  return { theme, toggleTheme };
}
