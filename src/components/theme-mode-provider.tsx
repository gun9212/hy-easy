"use client";

import { createContext, use, useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type { ThemeMode } from "@/lib/theme-mode";

type ThemeModeState = {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  /** Puts the chosen theme back on <html> after an Astryx <Theme> has removed it. */
  reapply: () => void;
};

const ThemeModeContext = createContext<ThemeModeState | null>(null);

/**
 * Holds the chosen theme in the root layout, so it outlives every page. Astryx's <Theme> removes data-theme from
 * <html> when its page unmounts; pages without one (/privacy, /admin, the error page) then followed the device.
 */
export function ThemeModeProvider({ initialMode, children }: { initialMode: ThemeMode; children: ReactNode }) {
  const [mode, setMode] = useState(initialMode);
  const [removals, setRemovals] = useState(0);
  const reapply = useCallback(() => setRemovals(n => n + 1), []);
  // A layout effect runs before the browser paints, so the other theme never flashes.
  useLayoutEffect(() => {
    if (mode === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = mode;
  }, [mode, removals]);
  const value = useMemo(() => ({ mode, setMode, reapply }), [mode, reapply]);
  return <ThemeModeContext value={value}>{children}</ThemeModeContext>;
}

export function useThemeMode(): ThemeModeState {
  const state = use(ThemeModeContext);
  if (!state) throw new Error("useThemeMode needs ThemeModeProvider");
  return state;
}
