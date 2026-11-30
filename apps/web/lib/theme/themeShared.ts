/**
 * Theme foundation — the parts the server, the no-flash script and the client
 * provider must all agree on (TH-01).
 *
 * No `server-only` marker: the inline boot script, the React provider and the
 * switchers all read these, and a second copy of the storage key or the
 * attribute name is exactly how a theme ends up applied under one name and
 * read under another.
 */

/** What an operator can choose. `system` follows the OS at all times. */
export type ThemePreference = 'light' | 'dark' | 'system';

/** What is actually painted. `system` has already been resolved away. */
export type ResolvedTheme = 'light' | 'dark';

/**
 * Public site and Admin CMS keep SEPARATE preferences, per TH-01 §4: an editor
 * working in a dark CMS has not asked for the public site to be dark, and the
 * reverse is just as true.
 */
export type ThemeScope = 'public' | 'admin';

export const THEME_ATTRIBUTE = 'data-nfr-theme';
export const STORAGE_KEYS: Record<ThemeScope, string> = {
  public: 'nfr-theme-public',
  admin: 'nfr-theme-admin',
};

/**
 * The default for a visitor who has never chosen.
 *
 * `light` rather than `system`, deliberately: the site is a mixed light/dark
 * editorial design that has always rendered in its light form, and TH-01 §4
 * requires existing visitors to see what they saw before. Someone who wants
 * the OS followed asks for it.
 */
export const DEFAULT_PREFERENCE: ThemePreference = 'light';

export const THEME_PREFERENCES: ThemePreference[] = ['light', 'dark', 'system'];

export function isThemePreference(v: unknown): v is ThemePreference {
  return v === 'light' || v === 'dark' || v === 'system';
}

/** Which scope a path belongs to. `/admin/...` is the CMS; everything else is public. */
export function scopeForPath(pathname: string | null | undefined): ThemeScope {
  const p = typeof pathname === 'string' ? pathname : '';
  return p === '/admin' || p.startsWith('/admin/') ? 'admin' : 'public';
}

export function resolveTheme(pref: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light';
  return pref;
}

/**
 * The boot script, inlined in <head> before any paint.
 *
 * It runs BEFORE React so the first frame is already in the right theme —
 * without it the page paints light and then flips, which TH-01 §4 forbids. It
 * is written as a string because it must not be a module: a module is deferred,
 * and deferred is after first paint.
 *
 * Totally defensive: storage can throw (Safari private mode, blocked cookies),
 * and a theme preference is never worth a blank page.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{
var p=location.pathname;
var s=(p==='/admin'||p.indexOf('/admin/')===0)?'${STORAGE_KEYS.admin}':'${STORAGE_KEYS.public}';
var v=null;try{v=localStorage.getItem(s)}catch(e){}
if(v!=='light'&&v!=='dark'&&v!=='system')v='${DEFAULT_PREFERENCE}';
var d=v==='dark'||(v==='system'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);
var r=document.documentElement;
r.setAttribute('${THEME_ATTRIBUTE}',d?'dark':'light');
r.style.colorScheme=d?'dark':'light';
}catch(e){}})();`;
