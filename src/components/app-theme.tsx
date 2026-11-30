"use client";

import { useLayoutEffect, type ReactNode } from "react";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { useThemeMode } from "./theme-mode-provider";

/** Astryx's theme for one page, in the mode kept by ThemeModeProvider. Pages without Astryx do not load it. */
export function AppTheme({ children }: { children: ReactNode }) {
  const { mode, reapply } = useThemeMode();
  // On unmount, whichever order React runs the clean-ups in, the provider sets <html> again before the next paint.
  useLayoutEffect(() => reapply, [reapply]);
  return (
    <Theme theme={neutralTheme} mode={mode}>
      {children}
    </Theme>
  );
}
