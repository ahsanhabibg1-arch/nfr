'use client';

import React from 'react';
import { useTheme } from '../ThemeProvider';
import { THEME_PREFERENCES, type ThemePreference } from '../../lib/theme/themeShared';

const LABELS: Record<ThemePreference, string> = { light: 'Light', dark: 'Dark', system: 'System' };

const ICONS: Record<ThemePreference, React.ReactNode> = {
  light: (
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.8}
      d="M12 3v1.5m0 15V21m9-9h-1.5M4.5 12H3m15.4 6.4-1-1M6.6 6.6l-1-1m12.8 0-1 1M6.6 17.4l-1 1M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z"
    />
  ),
  dark: (
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.8}
      d="M20.4 15.4A8.6 8.6 0 0 1 8.6 3.6a8.6 8.6 0 1 0 11.8 11.8Z"
    />
  ),
  system: (
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.8}
      d="M9.8 20.5h4.4M12 17.5v3M4.5 4.5h15a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"
    />
  ),
};

/**
 * The CMS theme control — a three-way segmented control, not a native select.
 *
 * Sun, moon and monitor, with the active one filled. A segment shows what the
 * options ARE at a glance, which a collapsed `<select>` does not, and an editor
 * sets this once and wants to see the state afterwards.
 *
 * It is a `radiogroup` rather than three buttons: these are three values of one
 * setting, and that is what a screen reader should be told. Arrow keys move
 * between them for free because the radios are real inputs underneath.
 *
 * Its preference is stored separately from the public site's, so choosing a
 * dark CMS does not darken the publication. No bull here — this is a tool.
 */
export const AdminThemeSelector: React.FC<{ className?: string }> = ({ className = '' }) => {
  const ctx = useTheme();

  // Hidden, not absent, until storage has been read: a control that appears
  // late shifts the toolbar it sits in.
  if (!ctx || !ctx.ready) {
    return <span className={`inline-block h-8 w-[90px] ${className}`} aria-hidden="true" />;
  }

  return (
    <div
      role="radiogroup"
      aria-label="Interface theme"
      className={`inline-flex items-center gap-0.5 rounded-sm border border-stone-300 bg-stone-50 p-0.5 ${className}`}
    >
      {THEME_PREFERENCES.map((p) => {
        const active = ctx.preference === p;
        return (
          <label
            key={p}
            title={`${LABELS[p]} theme`}
            className={`relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-xs transition-colors
              ${active ? 'bg-[#0F1115] text-[#D4A757]' : 'text-ink-muted hover:bg-stone-200 hover:text-stone-900'}`}
          >
            {/* A real radio, visually hidden: it carries the role, the checked
                state, the arrow-key behaviour and the focus ring. */}
            <input
              type="radio"
              name="admin-theme"
              value={p}
              checked={active}
              onChange={() => ctx.setPreference(p)}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
            <svg className="pointer-events-none h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              {ICONS[p]}
            </svg>
            <span className="sr-only">{LABELS[p]}</span>
          </label>
        );
      })}
    </div>
  );
};

export default AdminThemeSelector;
