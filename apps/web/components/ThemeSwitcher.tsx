'use client';

import React from 'react';
import { useTheme } from './ThemeProvider';
import { THEME_PREFERENCES, type ThemePreference } from '../lib/theme/themeShared';

const LABELS: Record<ThemePreference, string> = {
  light: 'Light',
  dark: 'Dark',
  system: 'System',
};

/**
 * TH-02 INTEGRATION POINT.
 *
 * The animated bull switcher replaces the BUTTON below and nothing else: it
 * reads `preference`/`resolved` and calls `setPreference`, exactly as this
 * does. Keeping the cycle, the accessible name and the persistence here means
 * TH-02 is a presentation change, not a behaviour change — and that the site
 * is never left without a working switcher while that work is in progress.
 */
const ORDER: ThemePreference[] = THEME_PREFERENCES;

function nextPreference(current: ThemePreference): ThemePreference {
  const i = ORDER.indexOf(current);
  return ORDER[(i + 1) % ORDER.length] ?? 'light';
}

function Glyph({ theme }: { theme: ThemePreference }) {
  const common = { className: 'w-4 h-4 shrink-0', fill: 'none', viewBox: '0 0 24 24', stroke: 'currentColor', 'aria-hidden': true } as const;
  if (theme === 'dark') {
    return (
      <svg {...common}>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
      </svg>
    );
  }
  if (theme === 'system') {
    return (
      <svg {...common}>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
    </svg>
  );
}

/**
 * The public site's theme control — deliberately plain until TH-02.
 *
 * One button that cycles Light → Dark → System. A cycle rather than a menu
 * because it has to sit in a masthead that is already tight at xl, and because
 * three states are few enough to step through.
 *
 * It renders a stable placeholder until the provider has read storage, so the
 * server markup and the first client render agree and the control never shows
 * a state that is about to change under the reader.
 */
export const ThemeSwitcher: React.FC<{ className?: string }> = ({ className = '' }) => {
  const ctx = useTheme();

  const base =
    'inline-flex items-center justify-center gap-1.5 h-8 px-2 rounded-sm text-[11px] font-sans font-semibold ' +
    'text-stone-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0';

  if (!ctx || !ctx.ready) {
    return <span className={`${base} opacity-0 pointer-events-none ${className}`} aria-hidden="true"><Glyph theme="light" /></span>;
  }

  const { preference, setPreference } = ctx;
  const next = nextPreference(preference);

  return (
    <button
      type="button"
      onClick={() => setPreference(next)}
      // The accessible name states BOTH the current value and what pressing
      // does, because an icon-only toggle otherwise announces neither.
      aria-label={`Theme: ${LABELS[preference]}. Switch to ${LABELS[next]}.`}
      title={`Theme: ${LABELS[preference]} — switch to ${LABELS[next]}`}
      className={`${base} ${className}`}
    >
      <Glyph theme={preference} />
      <span className="sr-only">{LABELS[preference]}</span>
    </button>
  );
};

export default ThemeSwitcher;
