'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  DEFAULT_PREFERENCE, STORAGE_KEYS, THEME_ATTRIBUTE,
  isThemePreference, resolveTheme, scopeForPath,
  type ResolvedTheme, type ThemePreference, type ThemeScope,
} from '../lib/theme/themeShared';

interface ThemeContextValue {
  /** What the operator chose for THIS scope. */
  preference: ThemePreference;
  /** What is painted right now — `system` already resolved. */
  resolved: ResolvedTheme;
  scope: ThemeScope;
  setPreference: (p: ThemePreference) => void;
  /** False until mounted; switchers use it to avoid rendering a wrong first state. */
  ready: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStored(scope: ThemeScope): ThemePreference {
  try {
    const v = window.localStorage.getItem(STORAGE_KEYS[scope]);
    return isThemePreference(v) ? v : DEFAULT_PREFERENCE;
  } catch {
    // Storage can be unavailable or throw outright; a theme is never worth an error.
    return DEFAULT_PREFERENCE;
  }
}

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

function apply(resolved: ResolvedTheme): void {
  const root = document.documentElement;
  root.setAttribute(THEME_ATTRIBUTE, resolved);
  // Tells the UA which built-in control colours to use — scrollbars, form
  // controls and the like — which CSS variables cannot reach.
  root.style.colorScheme = resolved;
}

/**
 * Applies and persists the theme for whichever scope the current path is in.
 *
 * MOUNTED ONCE, AT THE ROOT. The public site and the CMS share one root layout,
 * so a client navigation can cross from one scope to the other without the
 * boot script running again. Deriving the scope from `usePathname` means the
 * CMS's preference takes over the moment the CMS is entered, and the public
 * one the moment it is left.
 *
 * Renders nothing. The first paint is already correct because the boot script
 * in <head> set the same attribute from the same storage key before React
 * existed; this only keeps it true afterwards.
 */
export const ThemeProvider: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const pathname = usePathname();
  const scope = scopeForPath(pathname);

  // Server render and first client render must agree, so both start at the
  // default; the effect below immediately corrects it from storage. Nothing
  // here is painted, so there is no flash — the boot script already won.
  const [preference, setPreferenceState] = useState<ThemePreference>(DEFAULT_PREFERENCE);
  const [prefersDark, setPrefersDark] = useState(false);
  const [ready, setReady] = useState(false);

  // Re-read whenever the SCOPE changes, not just on mount.
  useEffect(() => {
    setPreferenceState(readStored(scope));
    setPrefersDark(systemPrefersDark());
    setReady(true);
  }, [scope]);

  // Follow the OS while — and only while — the choice is `system`.
  useEffect(() => {
    if (preference !== 'system') return;
    let mq: MediaQueryList;
    try { mq = window.matchMedia('(prefers-color-scheme: dark)'); } catch { return; }
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [preference]);

  const resolved = resolveTheme(preference, prefersDark);

  useEffect(() => {
    if (ready) apply(resolved);
  }, [resolved, ready]);

  const setPreference = useCallback((p: ThemePreference) => {
    setPreferenceState(p);
    try { window.localStorage.setItem(STORAGE_KEYS[scope], p); } catch { /* not fatal */ }
  }, [scope]);

  const value = useMemo<ThemeContextValue>(
    () => ({ preference, resolved, scope, setPreference, ready }),
    [preference, resolved, scope, setPreference, ready],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

/**
 * Read the active theme. Returns null outside a provider rather than throwing,
 * so a component rendered in isolation (a test, a preview) still works.
 */
export function useTheme(): ThemeContextValue | null {
  return useContext(ThemeContext);
}

export default ThemeProvider;
