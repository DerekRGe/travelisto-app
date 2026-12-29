/**
 * Light / dark mode. Follows the system unless the viewer picks one (stored per device). The inline script in
 * index.html sets data-theme before paint, from the same storage key (the Worker names it in the page:
 * `<html data-theme-key>`; it is `<storagePrefix>:theme`). The browser-bar colour of each mode is the trip theme's paper colour.
 *
 *   const { mode, resolved, setMode, cycle } = useTheme();
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { currentTheme } from "@/lib/trip-theme";
import { tripSettings } from "@/shared/trip-settings";

export type ThemeMode = "system" | "light" | "dark";
type Resolved = "light" | "dark";
const KEY = `${tripSettings().storagePrefix}:theme`;

const Ctx = createContext<{ mode: ThemeMode; resolved: Resolved; setMode: (m: ThemeMode) => void; cycle: () => void } | null>(null);

const systemDark = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches;

function readMode(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(readMode);
  const [sysDark, setSysDark] = useState(systemDark);

  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => setSysDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const resolved: Resolved = mode === "system" ? (sysDark ? "dark" : "light") : mode;

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolved;
    document
      .querySelectorAll('meta[name="theme-color"]')
      .forEach((m) => m.setAttribute("content", currentTheme().colors[resolved]));
  }, [resolved]);

  const setMode = useCallback((m: ThemeMode) => {
    setModeState(m);
    try {
      if (m === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, m);
    } catch {
      /* ignore */
    }
  }, []);
  const cycle = useCallback(() => setMode(mode === "system" ? (sysDark ? "light" : "dark") : mode === "light" ? "dark" : "system"), [mode, sysDark, setMode]);

  const value = useMemo(() => ({ mode, resolved, setMode, cycle }), [mode, resolved, setMode, cycle]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTheme() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useTheme must be used inside <ThemeProvider>");
  return v;
}
