'use client';

import { normalizeSameSiteCanonical } from '@/lib/seo/canonical';

import React, { useMemo, useState } from 'react';
import { WorkflowStatus } from '@prisma/client';
import { AdminModal } from '@/components/admin/AdminModal';
import { MediaField, EMPTY_MEDIA, type MediaFieldValue } from '@/components/admin/editor/MediaField';
import { AuthorByline } from '@/components/editorial/AuthorByline';
import { AuthorBio } from '@/components/editorial/AuthorBio';
import { AuthorProfileHeader } from '@/components/editorial/AuthorProfileHeader';
import { AuthorIdentityCard } from '@/components/editorial/AuthorIdentityCard';
import {
  DEFAULT_AUTHOR_PRESENTATION, MONOGRAM_RE, RESERVED_AUTHOR_SLUGS,
  authorProfilePath, authorVocabulary, resolveMonogram, isProfileSubstantive,
  type AuthorPresentation,
} from '@/lib/cms/authorProfile';
import { normalizeSlug, slugShapeError } from '@/lib/cms/slugRules';
import { searchAuthorArticlesAction } from '@/app/admin/taxonomy-actions';
import {
  searchAssignableArticlesAction, listAuthorAssignedArticlesAction,
  getAssignmentFiltersAction, assignArticlesToAuthorAction,
} from '@/app/admin/taxonomy-actions';
import type { AuthorRow, AssignableArticle } from '@/lib/cms/taxonomyService';

/** Serialised across the server-action boundary, so dates arrive as strings. */
export type AssignableArticleRow = Omit<AssignableArticle, 'publishedAt'> & { publishedAt: string | Date | null };
import type { Author } from '@/types';
import { SeoIndexingControl } from '@/components/admin/SeoIndexingControl';
import type { IndexingPreference, FollowingPreference } from '@/lib/seo/policy';
import { SITE_URL } from '@/lib/seo';

/**
 * AUTH-01B — the author management WORKSPACE.
 *
 * WHY THIS IS A LAYOUT CHANGE AND NOT A SECOND AUTHOR MODULE. §4 says "do not
 * create another independent author management module", and this creates none:
 * every control writes a field of the SAME `AuthorInput` the existing
 * `createAuthorAction` / `updateAuthorAction` accept, validated by the same
 * zod schema on the same service. What changed is that there are now about
 * forty controls instead of five, and five of them in a `max-w-xl` modal was
 * already the upper bound of what one scroll can carry.
 *
 * SO IT FOLLOWS THE CORRECTED GLOBAL BLOCK WORKSPACE PRINCIPLES (§4 asks for
 * exactly that, "without unnecessarily coupling the two systems" — hence a
 * separate file that imports nothing from it):
 *
 *   - SEVEN NAMED GROUPS in a left-hand list, so a field has an address an
 *     operator can be told ("Media & Avatar → Cover image");
 *   - INDEPENDENT SCROLL AREAS, so reaching the last field does not scroll the
 *     preview away;
 *   - A STICKY ACTION BAR, so Save and the publish control are reachable from
 *     every group rather than from the bottom of the longest one;
 *   - LIVE PREVIEW THROUGH THE REAL PUBLIC COMPONENTS — the same
 *     `AuthorByline`, `AuthorBio` and `AuthorProfileHeader` the site renders,
 *     at a chosen device width and in either theme, so what the operator
 *     approves is what readers get;
 *   - AN UNSAVED-CHANGES INDICATOR and a confirmation before discarding;
 *   - PER-GROUP VALIDATION BADGES computed from the SAME functions the service
 *     validates with (`slugShapeError`, `MONOGRAM_RE`, `RESERVED_AUTHOR_SLUGS`),
 *     so the badge and the server's refusal cannot drift apart.
 *
 * NO CONTROL APPEARS TWICE. The groups are a partition of the fields, not a set
 * of views over them — a field rendered by two groups would be two inputs
 * writing one key with their own local state.
 *
 * USABLE AT 1366×768, which §4 makes mandatory. Three columns do not fit in
 * 1366 CSS pixels once the admin sidebar is accounted for, so the preview moves
 * BELOW the settings panel under `2xl` and the group list collapses to a chip
 * strip under `lg`. The settings column is never squeezed by the preview:
 * `min-w-0` plus a grid whose preview track only exists at `2xl` is what
 * enforces §4's "preview content cannot dictate the width of the settings
 * panel".
 *
 * ADVISORY VALIDATION, NOT A CLIENT-SIDE GATE. Save always calls the server and
 * the server always decides. A disabled Save button would be a second authority
 * on what is valid, and the first time the two disagreed the operator would be
 * unable to save something perfectly legal.
 */

/* ── Form state ────────────────────────────────────────────────────────── */

export interface AuthorFormState {
  /* Identity */
  name: string;
  slug: string;
  /** Whether the operator has taken manual control of the slug. */
  slugManual: boolean;
  entityType: 'ORGANIZATION' | 'PERSON';
  role: string;
  monogram: string;
  /* Editorial profile */
  profileIntro: string;
  bio: string;
  credentials: string;
  editorialBeat: string;
  profileBody: string;
  /* Media */
  avatar: MediaFieldValue;
  cover: MediaFieldValue;
  /* Coverage & articles */
  featuredArticleIds: string[];
  /* Presentation */
  presentation: AuthorPresentation;
  /* SEO */
  seoTitle: string;
  metaDescription: string;
  canonicalOverride: string;
  noindex: boolean;
  /** SEO-INT-02 — the unified preferences; `noindex` stays as the mirror. */
  indexing: IndexingPreference;
  following: FollowingPreference;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  sameAs: string[];
  /* Publishing */
  profileStatus: WorkflowStatus;
  archived: boolean;
}

export interface AuthorSeoValues {
  seoTitle: string | null;
  metaDescription: string | null;
  canonicalOverride: string | null;
  ogImage: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  noindex: boolean;
  /** SEO-INT-02 — absent (an older caller) falls back to the legacy boolean. */
  indexPolicy?: IndexingPreference | null;
  followPolicy?: FollowingPreference | null;
}

export function authorFormFrom(row: AuthorRow | null, seo: AuthorSeoValues | null): AuthorFormState {
  return {
    name: row?.name ?? '',
    slug: row?.slug ?? '',
    slugManual: !!row,
    entityType: row?.entityType ?? 'ORGANIZATION',
    role: row?.role ?? '',
    monogram: row?.monogram ?? '',
    profileIntro: row?.profileIntro ?? '',
    bio: row?.bio ?? '',
    credentials: row?.credentials ?? '',
    editorialBeat: row?.editorialBeat ?? '',
    profileBody: row?.profileBody ?? '',
    avatar: row?.avatar ? { url: row.avatar, alt: row.avatarAlt ?? '' } : EMPTY_MEDIA,
    cover: row?.coverImage ? { url: row.coverImage, alt: row.coverImageAlt ?? '' } : EMPTY_MEDIA,
    featuredArticleIds: row?.featuredArticleIds ?? [],
    presentation: row?.presentation ?? DEFAULT_AUTHOR_PRESENTATION,
    seoTitle: seo?.seoTitle ?? '',
    metaDescription: seo?.metaDescription ?? '',
    canonicalOverride: seo?.canonicalOverride ?? '',
    noindex: seo?.noindex ?? false,
    indexing: seo?.indexPolicy ?? (seo?.noindex ? 'NOINDEX' : 'AUTO'),
    following: seo?.followPolicy ?? 'AUTO',
    ogTitle: seo?.ogTitle ?? '',
    ogDescription: seo?.ogDescription ?? '',
    ogImage: seo?.ogImage ?? '',
    sameAs: row?.sameAs ?? [],
    profileStatus: row?.profileStatus ?? 'DRAFT',
    archived: !!row?.archivedAt,
  };
}

/**
 * FIX-01 Task 03 — one word per publication state, used by the workspace
 * subtitle and the admin table so the two cannot describe the same row
 * differently.
 */
export const STATE_LABEL: Record<string, string> = {
  draft: 'Draft — not public',
  live: 'Live',
  hidden: 'Hidden — published but withdrawn',
  unpublished: 'Unpublished',
  archived: 'Archived',
};

/* ── Groups ────────────────────────────────────────────────────────────── */

type GroupKey = 'identity' | 'profile' | 'media' | 'coverage' | 'presentation' | 'seo' | 'publishing';

const GROUPS: { key: GroupKey; n: string; label: string; hint: string }[] = [
  { key: 'identity', n: '01', label: 'Identity', hint: 'Name, slug, type, title' },
  { key: 'profile', n: '02', label: 'Editorial Profile', hint: 'Intro, about, expertise, beat' },
  { key: 'media', n: '03', label: 'Media & Avatar', hint: 'Monogram, image, cover' },
  { key: 'coverage', n: '04', label: 'Coverage & Articles', hint: 'Counts and featured work' },
  { key: 'presentation', n: '05', label: 'Presentation', hint: 'Layout and visibility' },
  { key: 'seo', n: '06', label: 'SEO & Schema', hint: 'Title, meta, index, Open Graph' },
  { key: 'publishing', n: '07', label: 'Publishing & Preview', hint: 'Status and public URL' },
];

/**
 * Problems the form has, grouped by the tab they live in.
 *
 * Every rule here is the CLIENT-SIDE MIRROR of a server rule, computed from the
 * very same exported function where one exists. The budgets repeat the zod
 * `.max()` values, which is why they are stated as constants beside the inputs
 * that enforce them with `maxLength`.
 */
function groupIssues(f: AuthorFormState): Partial<Record<GroupKey, string[]>> {
  const out: Partial<Record<GroupKey, string[]>> = {};
  const add = (g: GroupKey, text: string) => { (out[g] ??= []).push(text); };

  if (!f.name.trim()) add('identity', 'Author name is required.');
  if (!f.role.trim()) add('identity', 'Editorial title is required.');
  const slug = normalizeSlug(f.slug.trim() || f.name);
  if (!slug) add('identity', 'A slug could not be generated from this name.');
  else {
    const shape = slugShapeError(slug);
    if (shape) add('identity', shape);
    else if (RESERVED_AUTHOR_SLUGS.has(slug)) add('identity', `"${slug}" is reserved inside /authors/.`);
  }
  const mono = f.monogram.trim().toUpperCase();
  if (mono && !MONOGRAM_RE.test(mono)) add('media', 'A monogram must be one to three letters.');
  if (f.avatar.url && !f.avatar.alt.trim()) add('media', 'Add alt text describing the author image.');
  if (f.cover.url && !f.cover.alt.trim()) add('media', 'Add alt text describing the cover image.');

  for (const url of f.sameAs) {
    if (!url.trim()) continue;
    try {
      const u = new URL(url.trim());
      if (u.protocol !== 'https:' && u.protocol !== 'http:') add('seo', `"${url}" must start with http:// or https://`);
    } catch { add('seo', `"${url}" is not a valid URL.`); }
  }
  if (f.canonicalOverride.trim() && !/^(\/|https?:\/\/)/.test(f.canonicalOverride.trim())) {
    add('seo', 'A canonical override must be a path or a URL on this site.');
  }

  if (f.profileStatus === 'PUBLISHED' && !f.bio.trim() && !f.profileBody.trim() && !f.credentials.trim() && !f.editorialBeat.trim()) {
    add('publishing', 'This profile has no biography, expertise or beat, so it will publish but stay out of the search index until it does.');
  }
  return out;
}

/* ── Small shared controls ─────────────────────────────────────────────── */

const inp = 'w-full p-2 bg-stone-50 border border-stone-200 rounded text-xs';
const lbl = 'block text-[10px] font-mono uppercase text-stone-500 mb-1';
const help = 'mt-1 text-[10px] leading-snug text-stone-400';
const card = 'rounded border border-stone-200 bg-stone-50/60 p-3 space-y-3';

const Field: React.FC<{
  id: string; label: string; hint?: string; count?: [number, number]; children: React.ReactNode;
}> = ({ id, label, hint, count, children }) => (
  <div>
    <label className={lbl} htmlFor={id}>
      {label}
      {count && (
        <span className={`normal-case ${count[0] > count[1] ? 'text-rose-600' : 'text-stone-400'}`}>
          {' '}({count[0]}/{count[1]})
        </span>
      )}
    </label>
    {children}
    {hint && <p className={help}>{hint}</p>}
  </div>
);

const Check: React.FC<{ id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }> = ({
  id, label, hint, checked, onChange, disabled,
}) => (
  <div>
    <label htmlFor={id} className="flex items-start gap-2 text-xs text-stone-700">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5"
      />
      <span>{label}</span>
    </label>
    {hint && <p className={`${help} ml-5`}>{hint}</p>}
  </div>
);

const Radio2: React.FC<{
  name: string; value: string; options: { value: string; label: string; hint?: string }[]; onChange: (v: string) => void; disabled?: boolean;
}> = ({ name, value, options, onChange, disabled }) => (
  <div className="grid gap-2 sm:grid-cols-2">
    {options.map((o) => (
      <label
        key={o.value}
        htmlFor={`${name}-${o.value}`}
        className={`cursor-pointer rounded border p-2.5 text-xs ${value === o.value ? 'border-[#8B5E3C] bg-[#D4A757]/10' : 'border-stone-200 bg-white'}`}
      >
        <span className="flex items-center gap-2 font-semibold text-stone-800">
          <input
            id={`${name}-${o.value}`}
            type="radio"
            name={name}
            value={o.value}
            checked={value === o.value}
            disabled={disabled}
            onChange={() => onChange(o.value)}
          />
          {o.label}
        </span>
        {o.hint && <span className="mt-1 block pl-5 text-[10px] leading-snug text-stone-500">{o.hint}</span>}
      </label>
    ))}
  </div>
);

/* ── Preview ───────────────────────────────────────────────────────────── */

const DEVICES = { desktop: 980, tablet: 760, mobile: 390 } as const;
type DeviceKey = keyof typeof DEVICES;
type PreviewKind = 'byline' | 'card' | 'profile' | 'directory';

/** Build the public `Author` shape from the form, exactly as the mapper would. */
function previewAuthor(f: AuthorFormState): Author {
  const slug = normalizeSlug(f.slug.trim() || f.name) || 'author';
  const published = f.profileStatus === 'PUBLISHED' && !f.archived;
  return {
    slug,
    name: f.name.trim() || 'Untitled author',
    role: f.role.trim(),
    entityType: f.entityType,
    monogram: resolveMonogram({ name: f.name.trim() || 'Untitled author', monogram: f.monogram.trim() }),
    avatar: f.avatar.url || undefined,
    avatarAlt: f.avatar.alt || undefined,
    coverImage: f.cover.url || undefined,
    coverImageAlt: f.cover.alt || undefined,
    profileIntro: f.profileIntro.trim() || undefined,
    bio: f.bio.trim() || undefined,
    credentials: f.credentials.trim() || undefined,
    editorialBeat: f.editorialBeat.trim() || undefined,
    sameAs: f.sameAs.filter((u) => u.trim()),
    presentation: f.presentation,
    // The preview must show the byline exactly as readers will see it, which
    // includes whether the name is a link at all.
    profilePath: published ? authorProfilePath(slug) : undefined,
  };
}

const PreviewPane: React.FC<{ form: AuthorFormState; articleCount: number }> = ({ form, articleCount }) => {
  const [device, setDevice] = useState<DeviceKey>('desktop');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [kind, setKind] = useState<PreviewKind>('card');
  const a = useMemo(() => previewAuthor(form), [form]);
  const v = authorVocabulary(form.entityType);

  const tab = (active: boolean) =>
    `px-2 py-1 text-[10px] font-mono uppercase rounded ${active ? 'bg-[#0F1115] text-[#D4A757]' : 'bg-stone-100 text-stone-600'}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-stone-200 pb-2">
        {(['byline', 'card', 'profile', 'directory'] as PreviewKind[]).map((k) => (
          <button key={k} type="button" onClick={() => setKind(k)} className={tab(kind === k)}>
            {k}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-stone-200" aria-hidden="true" />
        {(Object.keys(DEVICES) as DeviceKey[]).map((d) => (
          <button key={d} type="button" onClick={() => setDevice(d)} className={tab(device === d)}>
            {d}
          </button>
        ))}
        <span className="mx-1 h-4 w-px bg-stone-200" aria-hidden="true" />
        {(['light', 'dark'] as const).map((t) => (
          <button key={t} type="button" onClick={() => setTheme(t)} className={tab(theme === t)}>
            {t}
          </button>
        ))}
      </div>

      {/*
        THE REAL COMPONENTS, under a real `data-nfr-theme` attribute — which is
        the same hook `app/globals.css` keys the dark palette off, so the dark
        preview is the dark site rather than an approximation of it.

        `overflow-x-auto` on the wrapper and a fixed `width` on the stage: the
        preview is allowed to be wider than its column and scroll, and is never
        allowed to widen the column. That is the §4 rule that the preview must
        not dictate the settings panel's width.
      */}
      <div className="min-h-0 flex-1 overflow-auto bg-stone-100 p-3">
        <div
          data-nfr-theme={theme}
          style={{ width: DEVICES[device], maxWidth: '100%' }}
          className="mx-auto bg-surface p-4 text-content"
        >
          {kind === 'byline' && (
            <AuthorByline
              author={a}
              publishedAt="December 5, 2026"
              updatedAt="December 5, 2026"
              reviewedAt="December 5, 2026"
              readTime="6 min read"
            />
          )}
          {kind === 'card' && <AuthorBio author={a} />}
          {kind === 'profile' && (
            <AuthorProfileHeader
              author={a}
              publishedArticleCount={articleCount}
              identityDescriptor={v.identityDescriptor}
            />
          )}
          {kind === 'directory' && (
            <div className="max-w-sm">
              <AuthorIdentityCard author={a} publishedArticleCount={articleCount} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ── Panels ────────────────────────────────────────────────────────────── */

interface PanelProps {
  form: AuthorFormState;
  set: (next: Partial<AuthorFormState>) => void;
  disabled: boolean;
  row: AuthorRow | null;
}

const IdentityPanel: React.FC<PanelProps> = ({ form, set, disabled, row }) => {
  const autoSlug = normalizeSlug(form.name);
  const effective = normalizeSlug(form.slug.trim() || form.name);
  return (
    <div className="space-y-4">
      <Field id="a-name" label="Author name" count={[form.name.length, 120]}>
        <input
          id="a-name"
          className={inp}
          maxLength={120}
          value={form.name}
          disabled={disabled}
          onChange={(e) => {
            const name = e.target.value;
            // SLUG FOLLOWS THE NAME ONLY WHILE IT IS AUTOMATIC. Once the
            // operator edits the slug — or on any existing author — renaming
            // never moves the public URL (§3).
            set(form.slugManual ? { name } : { name, slug: normalizeSlug(name) });
          }}
        />
      </Field>

      <div className={card}>
        <Field
          id="a-slug"
          label="Author slug"
          hint={`Public profile URL: /authors/${effective || '…'}/`}
          count={[form.slug.length, 80]}
        >
          <input
            id="a-slug"
            className={`${inp} font-mono`}
            maxLength={80}
            value={form.slug}
            disabled={disabled}
            onChange={(e) => set({ slug: e.target.value, slugManual: true })}
          />
        </Field>
        {!form.slugManual && (
          <p className="text-[10px] text-stone-500">
            Generated from the name. Edit it to take manual control.
          </p>
        )}
        {row && form.slugManual && effective !== row.slug && (
          <p className="rounded border border-amber-300 bg-amber-50 p-2 text-[10px] leading-snug text-amber-900">
            <strong>This changes the public URL.</strong> It moves from{' '}
            <span className="font-mono">{authorProfilePath(row.slug)}</span> to{' '}
            <span className="font-mono">{authorProfilePath(effective)}</span>.
            {row.profilePath
              ? ' A permanent redirect from the old address will be recorded automatically.'
              : ' No redirect is written, because this profile has never been public — there is no old address to preserve.'}
          </p>
        )}
        {row && form.slugManual && effective === row.slug && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => set({ slug: autoSlug, slugManual: false })}
            className="text-[10px] text-[#8B5E3C] hover:underline"
          >
            Return to the automatic slug ({autoSlug || '—'})
          </button>
        )}
      </div>

      <div>
        <p className={lbl}>Author entity type</p>
        <Radio2
          name="a-entity"
          value={form.entityType}
          disabled={disabled}
          onChange={(v) => set({ entityType: v as 'ORGANIZATION' | 'PERSON' })}
          options={[
            {
              value: 'ORGANIZATION',
              label: 'Organization',
              hint: 'An editorial desk. Published as schema.org Organization and labelled "About the Editorial Desk".',
            },
            {
              value: 'PERSON',
              label: 'Person',
              hint: 'A named individual contributor. Published as schema.org Person and labelled "About the Author".',
            },
          ]}
        />
        <p className={help}>
          This one setting drives both the CMS labels and the structured-data author type, so the
          two can never disagree.
        </p>
      </div>

      <Field
        id="a-role"
        label="Editorial title"
        hint="Shown under the name on the byline, the card and the profile."
        count={[form.role.length, 120]}
      >
        <input id="a-role" className={inp} maxLength={120} value={form.role} disabled={disabled} onChange={(e) => set({ role: e.target.value })} />
      </Field>
    </div>
  );
};

const ProfilePanel: React.FC<PanelProps> = ({ form, set, disabled }) => {
  const v = authorVocabulary(form.entityType);
  return (
    <div className="space-y-4">
      <Field
        id="a-intro"
        label="Short introduction"
        hint="One or two sentences. Used on the directory card, the profile hero and as the default meta description."
        count={[form.profileIntro.length, 400]}
      >
        <textarea id="a-intro" rows={3} maxLength={400} className={inp} value={form.profileIntro} disabled={disabled} onChange={(e) => set({ profileIntro: e.target.value })} />
      </Field>

      <Field
        id="a-bio"
        label={v.aboutHeading}
        hint="The biography shown on the article author card and at the top of the profile's About section."
        count={[form.bio.length, 1000]}
      >
        <textarea id="a-bio" rows={7} maxLength={1000} className={`${inp} leading-relaxed`} value={form.bio} disabled={disabled} onChange={(e) => set({ bio: e.target.value })} />
      </Field>

      <Field
        id="a-credentials"
        label="Editorial expertise"
        hint="What this desk is qualified to cover. Do not enter awards, affiliations or qualifications that cannot be substantiated."
        count={[form.credentials.length, 300]}
      >
        <input id="a-credentials" className={inp} maxLength={300} value={form.credentials} disabled={disabled} onChange={(e) => set({ credentials: e.target.value })} />
      </Field>

      <Field
        id="a-beat"
        label="Editorial beat"
        hint="The subject area itself, e.g. Spectator Logistics, Television Rights & Arena Operations."
        count={[form.editorialBeat.length, 200]}
      >
        <input id="a-beat" className={inp} maxLength={200} value={form.editorialBeat} disabled={disabled} onChange={(e) => set({ editorialBeat: e.target.value })} />
      </Field>

      <Field
        id="a-body"
        label="Full profile biography"
        hint="Profile page only — editorial responsibilities and research approach. Separate from the biography above, which the article card also uses."
        count={[form.profileBody.length, 6000]}
      >
        <textarea id="a-body" rows={10} maxLength={6000} className={`${inp} leading-relaxed`} value={form.profileBody} disabled={disabled} onChange={(e) => set({ profileBody: e.target.value })} />
      </Field>
    </div>
  );
};

const MediaPanel: React.FC<PanelProps> = ({ form, set, disabled }) => {
  const derived = resolveMonogram({ name: form.name || 'Untitled author', monogram: '' });
  return (
    <div className="space-y-4">
      <div className={card}>
        <Field
          id="a-monogram"
          label="Monogram"
          hint={`One to three letters for the branded avatar. Leave empty to derive it from the name (currently "${derived}"). No image asset is required.`}
          count={[form.monogram.length, 3]}
        >
          <input
            id="a-monogram"
            className={`${inp} w-24 font-serif uppercase tracking-widest`}
            maxLength={3}
            value={form.monogram}
            disabled={disabled}
            onChange={(e) => set({ monogram: e.target.value.toUpperCase() })}
          />
        </Field>
        <div className="flex items-center gap-3">
          <span
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#0F1115] text-lg font-serif font-bold tracking-wide text-[#D4A757]"
            aria-hidden="true"
          >
            {form.monogram.trim() || derived}
          </span>
          <p className="text-[10px] leading-snug text-stone-500">
            The branded plate readers see when no author image is set. Charcoal and gold in both
            light and dark themes, because it is a brand surface rather than a page surface.
          </p>
        </div>
      </div>

      <MediaField
        idPrefix="a-avatar"
        label="Author image (optional)"
        altLabel="Author image alt text"
        helpText="Square, at least 256×256. Replaces the monogram everywhere the avatar appears."
        value={form.avatar}
        disabled={disabled}
        onChange={(avatar) => set({ avatar })}
      />

      <MediaField
        idPrefix="a-cover"
        label="Profile cover image (optional)"
        altLabel="Cover image alt text"
        helpText="Wide 3:1 band at the top of the profile page only. At least 1600×533. Hidden when Presentation turns the cover off."
        value={form.cover}
        disabled={disabled}
        onChange={(cover) => set({ cover })}
      />
    </div>
  );
};

/**
 * FIX-01 Task 04 — Coverage & Articles, in the five sections §4 specifies.
 *
 * THE DEFECT THIS FIXES. The only article control here was the Featured
 * picker, which searches published articles ALREADY ASSIGNED to this author.
 * For a new author that set is empty, so the picker returned nothing with no
 * explanation and there was no way, anywhere in the workspace, to assign an
 * article in the first place. §4 diagnoses exactly this.
 *
 * The restriction was not wrong — it is right for Featured — so it is kept and
 * a SECOND, wider picker is added beside it for assignment. The two are
 * deliberately different: Assign searches every article including other
 * authors'; Featured searches only this author's published work. Each says so.
 */
const CoveragePanel: React.FC<PanelProps & {
  featuredOptions: { id: string; title: string; slug: string; publishedAt: string | null }[];
  onSearchFeatured: (q: string) => void;
  searchingFeatured: boolean;
  assigned: AssignableArticleRow[];
  assignResults: AssignableArticleRow[];
  assignFilters: { categories: { slug: string; name: string }[]; types: string[] };
  onSearchAssign: (q: string, category: string, type: string) => void;
  onAssign: (items: AssignableArticleRow[]) => void;
  searchingAssign: boolean;
  assignNotice: string | null;
  onGoToAssign: () => void;
}> = ({
  form, set, disabled, row, featuredOptions, onSearchFeatured, searchingFeatured,
  assigned, assignResults, assignFilters, onSearchAssign, onAssign, searchingAssign,
  assignNotice, onGoToAssign,
}) => {
  const [fq, setFq] = useState('');
  const [aq, setAq] = useState('');
  const [aCat, setACat] = useState('');
  const [aType, setAType] = useState('');
  const [picked, setPicked] = useState<Record<string, boolean>>({});

  const chosen = form.featuredArticleIds;
  const byId = new Map([...featuredOptions.map((o) => [o.id, o] as const)]);
  const assignedById = new Map(assigned.map((a) => [a.id, a] as const));
  const pickedRows = assignResults.filter((r) => picked[r.id]);
  const movingFrom = pickedRows.filter((r) => r.currentAuthorId !== row?.id);

  const move = (i: number, delta: number) => {
    const next = [...chosen];
    const j = i + delta;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    set({ featuredArticleIds: next });
  };

  const publishedAssigned = assigned.filter((a) => a.workflowStatus === 'PUBLISHED');

  if (!row) {
    return (
      <p className="rounded border border-stone-200 bg-stone-50 p-3 text-[11px] text-stone-600">
        Save this byline first. Article statistics, assignment and featured work all need an author
        record to attach to.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {/* 1 — Article statistics. */}
      <div className="grid gap-2 sm:grid-cols-3">
        {[
          ['Assigned', row.articleCount],
          ['Published', row.publishedArticleCount],
          ['Drafts & other', row.articleCount - row.publishedArticleCount],
        ].map(([label, n]) => (
          <div key={String(label)} className="rounded border border-stone-200 bg-white p-3">
            <p className="font-mono text-[10px] uppercase tracking-wider text-stone-400">{label}</p>
            <p className="text-lg font-semibold text-stone-900">{n}</p>
          </div>
        ))}
      </div>

      {/* 2 — Assigned Articles. */}
      <div className={card}>
        <p className={lbl}>Assigned articles ({assigned.length})</p>
        {assigned.length === 0 ? (
          <p className="text-[11px] text-stone-500">
            Nothing is assigned to this byline yet. Use <strong>Search &amp; assign</strong> below.
          </p>
        ) : (
          <ul className="max-h-64 list-none space-y-1 overflow-y-auto p-0">
            {assigned.map((a) => (
              <li key={a.id} className="flex items-start gap-2 rounded border border-stone-200 bg-white p-2 text-[11px]">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold text-stone-800">{a.title}</span>
                  <span className="block text-[10px] text-stone-500">
                    {a.categoryName} · {a.articleType} ·{' '}
                    <span className={a.workflowStatus === 'PUBLISHED' ? 'text-emerald-700' : 'text-stone-500'}>
                      {a.workflowStatus}
                    </span>
                  </span>
                </span>
                <a
                  href={`/admin/articles/${a.id}/edit/`}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 text-[#8B5E3C] hover:underline"
                >
                  Edit article ↗
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 3 — Search & Assign. */}
      <div className={card}>
        <p className={lbl}>Search &amp; assign articles</p>
        <p className="text-[10px] leading-snug text-stone-500">
          Searches <strong>every</strong> article, including those written by other desks.
          Reassignment is explicit: you will be shown the current author and asked to confirm before
          anything moves.
        </p>

        <div className="flex flex-wrap gap-2">
          <input
            className={`${inp} min-w-[12rem] flex-1`}
            placeholder="Article title or slug…"
            value={aq}
            disabled={disabled}
            onChange={(e) => setAq(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSearchAssign(aq, aCat, aType); } }}
            aria-label="Search articles to assign"
          />
          <select className={`${inp} w-auto`} value={aCat} disabled={disabled} onChange={(e) => setACat(e.target.value)} aria-label="Filter by category">
            <option value="">All sections</option>
            {assignFilters.categories.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
          </select>
          <select className={`${inp} w-auto`} value={aType} disabled={disabled} onChange={(e) => setAType(e.target.value)} aria-label="Filter by article type">
            <option value="">All types</option>
            {assignFilters.types.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <button
            type="button"
            className="shrink-0 rounded bg-stone-800 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            disabled={disabled || searchingAssign}
            onClick={() => onSearchAssign(aq, aCat, aType)}
          >
            {searchingAssign ? 'Searching…' : 'Search'}
          </button>
        </div>

        {assignNotice && (
          <p className="rounded border border-stone-300 bg-white p-2 text-[11px] text-stone-700">{assignNotice}</p>
        )}

        {assignResults.length > 0 && (
          <>
            <ul className="max-h-56 list-none space-y-1 overflow-y-auto p-0">
              {assignResults.map((r) => {
                const mine = r.currentAuthorId === row.id;
                return (
                  <li key={r.id} className={`rounded border p-2 text-[11px] ${picked[r.id] ? 'border-[#8B5E3C] bg-[#D4A757]/10' : 'border-stone-200 bg-white'}`}>
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={!!picked[r.id]}
                        disabled={disabled || mine}
                        onChange={(e) => setPicked((p) => ({ ...p, [r.id]: e.target.checked }))}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold text-stone-800">{r.title}</span>
                        <span className="block text-[10px] text-stone-500">
                          {r.categoryName} · {r.articleType} · {r.workflowStatus}
                        </span>
                        <span className={`block text-[10px] ${mine ? 'text-emerald-700' : 'text-amber-800'}`}>
                          {mine ? 'Already assigned to this byline' : `Currently by ${r.currentAuthorName}`}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>

            {pickedRows.length > 0 && (
              <div className="rounded border border-amber-300 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                {/*
                  §4 — "When an article already belongs to another author,
                  clearly show the existing author and proposed replacement
                  before confirmation. Never silently overwrite an article's
                  author."
                */}
                <p className="font-semibold">
                  Assign {pickedRows.length} article{pickedRows.length === 1 ? '' : 's'} to {form.name || 'this byline'}?
                </p>
                {movingFrom.length > 0 && (
                  <ul className="mt-1 list-none space-y-0.5 p-0">
                    {movingFrom.map((r) => (
                      <li key={r.id}>
                        <span className="font-mono">{r.title}</span>: {r.currentAuthorName} → {form.name || 'this byline'}
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  type="button"
                  className="mt-2 rounded bg-[#0F1115] px-3 py-1.5 text-xs font-semibold text-[#D4A757] disabled:opacity-50"
                  disabled={disabled}
                  onClick={() => { onAssign(pickedRows); setPicked({}); }}
                >
                  Confirm assignment
                </button>
              </div>
            )}
          </>
        )}

        {!searchingAssign && assignResults.length === 0 && aq.trim() !== '' && (
          <p className="text-[11px] text-stone-500">No article matches that search and those filters.</p>
        )}
      </div>

      {/* 4 — Featured Articles. */}
      <div className={card}>
        <p className={lbl}>Featured articles (optional)</p>
        <p className="text-[10px] leading-snug text-stone-500">
          Pinned to the top of the public profile, in this order. Only <strong>published</strong>{' '}
          articles <strong>already assigned to this byline</strong> are eligible — that is a
          narrower set than the assignment search above.
        </p>

        {publishedAssigned.length === 0 ? (
          /*
            §4 — "When no eligible articles exist, show a clear explanation and
            a shortcut to Assign Articles. Do not leave the user with an
            unexplained empty search result." This is the message that was
            missing, and the reason the owner saw a dead search box.
          */
          <div className="rounded border border-stone-300 bg-white p-2.5 text-[11px] text-stone-700">
            <p className="font-semibold">Nothing is eligible to feature yet.</p>
            <p className="mt-0.5">
              {assigned.length === 0
                ? 'This byline has no assigned articles.'
                : `This byline has ${assigned.length} assigned article(s), but none are published yet.`}
            </p>
            <button type="button" onClick={onGoToAssign} className="mt-1.5 text-[#8B5E3C] hover:underline">
              Go to Search &amp; assign articles →
            </button>
          </div>
        ) : (
          <>
            <div className="flex gap-2">
              <input
                className={inp}
                placeholder="Search this byline's published articles…"
                value={fq}
                disabled={disabled}
                onChange={(e) => setFq(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSearchFeatured(fq); } }}
                aria-label="Search eligible featured articles"
              />
              <button
                type="button"
                className="shrink-0 rounded bg-stone-800 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                disabled={disabled || searchingFeatured}
                onClick={() => onSearchFeatured(fq)}
              >
                {searchingFeatured ? 'Searching…' : 'Search'}
              </button>
            </div>

            {chosen.length > 0 && (
              <ol className="list-none space-y-1.5 p-0">
                {chosen.map((id, i) => {
                  const known = byId.get(id) ?? assignedById.get(id);
                  // §4 — eligibility revalidation: a pin whose article has left
                  // this byline or been unpublished is flagged, not hidden.
                  const stillEligible = publishedAssigned.some((a) => a.id === id) || !!byId.get(id);
                  return (
                    <li key={id} className={`flex items-center gap-2 rounded border p-2 text-[11px] ${stillEligible ? 'border-stone-200 bg-white' : 'border-rose-300 bg-rose-50'}`}>
                      <span className="w-5 shrink-0 font-mono text-stone-400">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-stone-800">
                        {known?.title ?? id}
                        {!stillEligible && <span className="ml-1 text-rose-700">— no longer eligible</span>}
                      </span>
                      <button type="button" disabled={disabled || i === 0} onClick={() => move(i, -1)} aria-label="Move up" className="px-1 text-stone-500 disabled:opacity-30">↑</button>
                      <button type="button" disabled={disabled || i === chosen.length - 1} onClick={() => move(i, 1)} aria-label="Move down" className="px-1 text-stone-500 disabled:opacity-30">↓</button>
                      <button type="button" disabled={disabled} onClick={() => set({ featuredArticleIds: chosen.filter((x) => x !== id) })} className="px-1 text-rose-600">Remove</button>
                    </li>
                  );
                })}
              </ol>
            )}

            {featuredOptions.length > 0 && (
              <ul className="max-h-48 list-none overflow-y-auto rounded border border-stone-200 bg-white p-0 text-[11px]">
                {featuredOptions.filter((o) => !chosen.includes(o.id)).map((o) => (
                  <li key={o.id} className="border-b border-stone-100 last:border-0">
                    <button
                      type="button"
                      disabled={disabled || chosen.length >= 6}
                      onClick={() => set({ featuredArticleIds: [...chosen, o.id] })}
                      className="w-full px-2 py-1.5 text-left hover:bg-stone-50 disabled:opacity-40"
                    >
                      <span className="block truncate text-stone-800">{o.title}</span>
                      <span className="block font-mono text-[10px] text-stone-400">{o.slug}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {chosen.length >= 6 && <p className={help}>Six is the maximum.</p>}
          </>
        )}
      </div>

      {/* 5 — Derived coverage areas. */}
      <div className={card}>
        <p className={lbl}>Coverage areas</p>
        <p className="text-[11px] leading-relaxed text-stone-600">
          Derived automatically from the sections, subcategories and disciplines of this byline&rsquo;s
          published articles. There is nothing to set here, and nothing can be claimed that the work
          does not support.
        </p>
      </div>
    </div>
  );
};

const PresentationPanel: React.FC<PanelProps> = ({ form, set, disabled }) => {
  const p = form.presentation;
  const setP = (patch: Partial<AuthorPresentation>) => set({ presentation: { ...p, ...patch } });
  return (
    <div className="space-y-4">
      <div>
        <p className={lbl}>Profile page layout</p>
        <Radio2
          name="a-layout"
          value={p.profileLayout}
          disabled={disabled}
          onChange={(v) => setP({ profileLayout: v as AuthorPresentation['profileLayout'] })}
          options={[
            { value: 'standard', label: 'Standard', hint: 'Identity row, then the sections.' },
            { value: 'feature', label: 'Feature', hint: 'Gives the cover image more prominence.' },
          ]}
        />
      </div>
      <div>
        <p className={lbl}>Author card layout</p>
        <Radio2
          name="a-card"
          value={p.cardLayout}
          disabled={disabled}
          onChange={(v) => setP({ cardLayout: v as AuthorPresentation['cardLayout'] })}
          options={[
            { value: 'columns', label: 'Balanced columns', hint: 'Expertise and beat side by side on desktop.' },
            { value: 'stacked', label: 'Stacked', hint: 'One under the other at every width.' },
          ]}
        />
      </div>
      <div>
        <p className={lbl}>Avatar shape</p>
        <Radio2
          name="a-shape"
          value={p.avatarShape}
          disabled={disabled}
          onChange={(v) => setP({ avatarShape: v as AuthorPresentation['avatarShape'] })}
          options={[
            { value: 'circle', label: 'Circle' },
            { value: 'square', label: 'Rounded square' },
          ]}
        />
      </div>

      <div className={card}>
        <p className={lbl}>Visible sections</p>
        <Check id="p-byline-title" label="Editorial title under the name in the compact byline" checked={p.bylineShowTitle} disabled={disabled} onChange={(v) => setP({ bylineShowTitle: v })} />
        <Check id="p-cover" label="Cover image on the profile page" checked={p.showCoverImage} disabled={disabled} onChange={(v) => setP({ showCoverImage: v })} />
        <Check id="p-expertise" label="Editorial expertise" checked={p.showExpertise} disabled={disabled} onChange={(v) => setP({ showExpertise: v })} />
        <Check id="p-beat" label="Editorial beat" checked={p.showEditorialBeat} disabled={disabled} onChange={(v) => setP({ showEditorialBeat: v })} />
        <Check id="p-featured" label="Featured articles" checked={p.showFeaturedArticles} disabled={disabled} onChange={(v) => setP({ showFeaturedArticles: v })} />
        <Check
          id="p-commitment"
          label="Editorial commitment statement"
          hint="Turning this off removes the three-point commitment copy only. The Editorial Policy and Corrections Policy links are mandatory disclosures and are always shown."
          checked={p.showEditorialCommitment}
          disabled={disabled}
          onChange={(v) => setP({ showEditorialCommitment: v })}
        />
      </div>
      <p className={help}>
        These are the supported presentation choices. There is deliberately no colour, spacing or
        custom CSS here: the profile inherits the website theme, so it stays consistent with every
        other page and keeps working when the theme changes.
      </p>
    </div>
  );
};

const SeoPanel: React.FC<PanelProps> = ({ form, set, disabled, row }) => {
  const slug = normalizeSlug(form.slug.trim() || form.name) || '…';
  const derivedTitle = `${form.name.trim() || 'Author'}${form.role.trim() ? ` — ${form.role.trim()}` : ''}`;
  const derivedDesc = form.profileIntro.trim() || form.bio.trim() || '';
  const effectiveTitle = form.seoTitle.trim() || derivedTitle;
  const effectiveDesc = form.metaDescription.trim() || derivedDesc;
  const published = row?.publicationState === 'live';
  const thin = !isProfileSubstantive({ ...form, publishedArticleCount: row?.publishedArticleCount ?? 0 });

  const setSameAs = (i: number, v: string) => {
    const next = [...form.sameAs];
    next[i] = v;
    set({ sameAs: next });
  };

  return (
    <div className="space-y-4">
      <Field id="a-seotitle" label="SEO title" hint={`Blank uses "${derivedTitle}".`} count={[form.seoTitle.length, 160]}>
        <input id="a-seotitle" className={inp} maxLength={160} value={form.seoTitle} disabled={disabled} onChange={(e) => set({ seoTitle: e.target.value })} />
      </Field>
      <Field id="a-metadesc" label="Meta description" hint="Blank uses the short introduction, then the biography." count={[form.metaDescription.length, 320]}>
        <textarea id="a-metadesc" rows={3} maxLength={320} className={inp} value={form.metaDescription} disabled={disabled} onChange={(e) => set({ metaDescription: e.target.value })} />
      </Field>

      <div className={card}>
        <p className={lbl}>Search result preview</p>
        <p className="truncate font-mono text-[10px] text-emerald-800">{`nfrguide.com/authors/${slug}/`}</p>
        <p className="truncate text-sm text-blue-800">{effectiveTitle.includes('NFRGuide') ? effectiveTitle : `${effectiveTitle} — NFRGuide`}</p>
        <p className="text-[11px] leading-snug text-stone-600">{effectiveDesc || <em className="text-stone-400">No description yet.</em>}</p>
      </div>

      <div className={card}>
        <p className={lbl}>Canonical profile URL</p>
        <p className="font-mono text-[11px] text-stone-700">{`/authors/${slug}/`}</p>
        <p className={help}>
          Set automatically from the slug, and self-referencing on every filtered and paginated view
          of the archive — page two canonicalises to page two, not to page one.
        </p>
        <Field
          id="a-canonical"
          label="Canonical override (rarely needed)"
          hint="A path or a URL on this site only. Leave empty unless this profile genuinely duplicates another page."
          count={[form.canonicalOverride.length, 500]}
        >
          <input id="a-canonical" className={`${inp} font-mono`} maxLength={500} value={form.canonicalOverride} disabled={disabled} onChange={(e) => set({ canonicalOverride: e.target.value })} />
        </Field>
      </div>

      {/*
        SEO-INT-02 §4 — the shared control replaces the single checkbox here
        too. The profile's PUBLICATION STATE is passed as a mandatory
        protection, so an INDEX preference can lift the thin-profile
        restriction and can never index a draft or archived profile. The
        profile content still follows its publication workflow.
      */}
      <div className={card}>
        <SeoIndexingControl
          idPrefix="a-policy"
          indexing={form.indexing}
          following={form.following}
          disabled={disabled}
          onChange={(next) => set({ indexing: next.indexing, following: next.following, noindex: next.indexing === 'NOINDEX' })}
          context={{
            path: authorProfilePath(slug),
            canonical: normalizeSameSiteCanonical(form.canonicalOverride, SITE_URL),
            siteUrl: SITE_URL,
            protection: !published ? (form.archived ? 'archived' : 'draft') : null,
            contentEligible: !thin,
            contentEligibleKeepsFollow: true,
          }}
          workflowNotice={
            published
              ? undefined
              : 'This profile is not public yet. The preference is saved with the draft and takes effect when the profile is published.'
          }
        />
        <p className="rounded border border-stone-200 bg-white p-2 text-[10px] leading-snug text-stone-600">
          Automatic eligibility requires a published article and a biography, profile body, credentials, or editorial beat.
        </p>
      </div>

      <div className={card}>
        <p className={lbl}>Open Graph (social sharing)</p>
        <Field id="a-ogtitle" label="OG title" hint="Blank uses the SEO title." count={[form.ogTitle.length, 160]}>
          <input id="a-ogtitle" className={inp} maxLength={160} value={form.ogTitle} disabled={disabled} onChange={(e) => set({ ogTitle: e.target.value })} />
        </Field>
        <Field id="a-ogdesc" label="OG description" hint="Blank uses the meta description." count={[form.ogDescription.length, 320]}>
          <textarea id="a-ogdesc" rows={2} maxLength={320} className={inp} value={form.ogDescription} disabled={disabled} onChange={(e) => set({ ogDescription: e.target.value })} />
        </Field>
        <Field id="a-ogimage" label="OG image path" hint="Blank uses the cover image, then the author image." count={[form.ogImage.length, 500]}>
          <input id="a-ogimage" className={`${inp} font-mono`} maxLength={500} value={form.ogImage} disabled={disabled} onChange={(e) => set({ ogImage: e.target.value })} />
        </Field>
      </div>

      <div className={card}>
        <p className={lbl}>Author schema entity type</p>
        <p className="text-[11px] text-stone-700">
          <span className="font-mono">{form.entityType === 'PERSON' ? 'Person' : 'Organization'}</span>{' '}
          — set in <strong>Identity</strong>, and shared by this profile&rsquo;s markup and every
          article byline, so the two cannot contradict each other.
        </p>
        <p className="font-mono text-[10px] text-stone-500">
          @id {published ? `nfrguide.com/authors/${slug}/#identity` : `nfrguide.com/#author-${slug}`}
        </p>
        <p className={help}>
          {published
            ? 'The profile URL is published as the author entity’s url.'
            : 'No url is published while the profile is not public, so no markup points at a page that does not exist.'}
        </p>
      </div>

      <div className={card}>
        <p className={lbl}>Verified external profiles (optional)</p>
        <p className="text-[10px] leading-snug text-stone-500">
          Published as schema.org <span className="font-mono">sameAs</span>. Enter only profiles you
          have verified belong to this author. Never add a speculative or placeholder account.
        </p>
        {form.sameAs.map((url, i) => (
          <div key={i} className="flex gap-2">
            <input
              className={`${inp} font-mono`}
              value={url}
              placeholder="https://…"
              disabled={disabled}
              onChange={(e) => setSameAs(i, e.target.value)}
              aria-label={`External profile URL ${i + 1}`}
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => set({ sameAs: form.sameAs.filter((_, j) => j !== i) })}
              className="shrink-0 text-[11px] text-rose-600"
            >
              Remove
            </button>
          </div>
        ))}
        {form.sameAs.length < 8 && (
          <button type="button" disabled={disabled} onClick={() => set({ sameAs: [...form.sameAs, ''] })} className="text-[11px] text-[#8B5E3C] hover:underline">
            + Add a verified profile URL
          </button>
        )}
      </div>

      {!row && <p className={help}>SEO is saved alongside the byline once it exists.</p>}
    </div>
  );
};

const PublishingPanel: React.FC<PanelProps & { articleCount: number }> = ({ form, set, disabled, row, articleCount }) => {
  const slug = normalizeSlug(form.slug.trim() || form.name) || '…';
  const published = row?.publicationState === 'live';
  return (
    <div className="space-y-4">
      {/*
        FIX-01 Task 03 — the state is REPORTED here, not edited here.

        A status dropdown inside a form made publication a side effect of
        pressing Save, which is exactly what §3 separates. Publishing is the
        footer button; hiding, unpublishing and archiving are actions on the
        list, where they can carry their own confirmation. This panel explains
        which of the three gates is currently saying no.
      */}
      <div className={card}>
        <p className={lbl}>Publication state</p>
        <p className="text-sm font-semibold text-stone-900">{STATE_LABEL[row?.publicationState ?? 'draft']}</p>
        <dl className="grid gap-2 text-[11px] sm:grid-cols-3">
          <div>
            <dt className="font-mono uppercase text-stone-400">Published version</dt>
            <dd className="text-stone-700">{row?.hasPublishedVersion ? 'yes' : 'none yet'}</dd>
          </div>
          <div>
            <dt className="font-mono uppercase text-stone-400">Visible</dt>
            <dd className="text-stone-700">{row?.profileHidden ? 'hidden' : row?.hasPublishedVersion ? 'yes' : '—'}</dd>
          </div>
          <div>
            <dt className="font-mono uppercase text-stone-400">Draft differs</dt>
            <dd className="text-stone-700">{row?.hasUnpublishedChanges ? 'yes — press Publish Changes' : 'no'}</dd>
          </div>
        </dl>
        <p className={help}>
          Save Draft never changes what the public sees. Hide, Unpublish, Archive and Delete are on
          the Author Bylines list, beside the byline they act on.
        </p>
      </div>

      <div className={card}>
        <p className={lbl}>Public profile URL</p>
        {published ? (
          <a href={authorProfilePath(slug)} target="_blank" rel="noreferrer" className="font-mono text-[11px] text-[#8B5E3C] hover:underline">
            {authorProfilePath(slug)} ↗
          </a>
        ) : (
          <p className="font-mono text-[11px] text-stone-500">{authorProfilePath(slug)} — not public</p>
        )}
        <dl className="grid grid-cols-2 gap-2 text-[10px]">
          <div><dt className="font-mono uppercase text-stone-400">Published articles</dt><dd className="font-mono text-stone-700">{articleCount}</dd></div>
          <div><dt className="font-mono uppercase text-stone-400">First published</dt><dd className="text-stone-700">{row?.profilePublishedAt ? new Date(row.profilePublishedAt).toLocaleDateString() : '—'}</dd></div>
        </dl>
      </div>

      <p className={help}>
        Use the preview beside this panel to check the compact byline, the author card, the profile
        hero and the directory card at desktop, tablet and phone widths, in both the light and dark
        themes, before publishing.
      </p>
    </div>
  );
};

/* ── The workspace ─────────────────────────────────────────────────────── */

interface AuthorWorkspaceProps {
  row: AuthorRow | null;
  initialSeo: AuthorSeoValues | null;
  saving: boolean;
  /** FIX-01 Task 03 — Save Draft. Never publishes. */
  onSave: (form: AuthorFormState) => void;
  /** FIX-01 Task 03 — Publish Profile / Publish Changes: saves the draft, then publishes it. */
  onPublish: (form: AuthorFormState) => void;
  onClose: () => void;
  canEdit: boolean;
  /** The last action's outcome, reported beside the button that produced it. */
  notice?: { tone: 'ok' | 'error'; text: string } | null;
}

export const AuthorWorkspace: React.FC<AuthorWorkspaceProps> = ({
  row, initialSeo, saving, onSave, onPublish, onClose, canEdit, notice = null,
}) => {
  const initial = useMemo(() => authorFormFrom(row, initialSeo), [row, initialSeo]);
  const [form, setForm] = useState<AuthorFormState>(initial);
  const [group, setGroup] = useState<GroupKey>('identity');
  const [featuredOptions, setFeaturedOptions] = useState<{ id: string; title: string; slug: string; publishedAt: string | null }[]>([]);
  const [searching, setSearching] = useState(false);

  /* FIX-01 Task 04 — assignment state. */
  const [assigned, setAssigned] = useState<AssignableArticleRow[]>([]);
  const [assignResults, setAssignResults] = useState<AssignableArticleRow[]>([]);
  const [assignFilters, setAssignFilters] = useState<{ categories: { slug: string; name: string }[]; types: string[] }>({ categories: [], types: [] });
  const [searchingAssign, setSearchingAssign] = useState(false);
  const [assignNotice, setAssignNotice] = useState<string | null>(null);

  /*
    Loaded when the Coverage group is first opened, not on mount: the other six
    groups do not need it, and a workspace opened to fix a typo should not pay
    for three queries it will never read.
  */
  const [coverageLoaded, setCoverageLoaded] = useState(false);
  const loadCoverage = async () => {
    if (!row || coverageLoaded) return;
    setCoverageLoaded(true);
    const [list, filters] = await Promise.all([
      listAuthorAssignedArticlesAction(row.id),
      getAssignmentFiltersAction(),
    ]);
    if (list.ok) setAssigned(list.items);
    if (filters.ok) setAssignFilters({ categories: filters.categories, types: filters.types });
  };

  const searchAssign = async (q: string, category: string, type: string) => {
    setSearchingAssign(true);
    setAssignNotice(null);
    try {
      const r = await searchAssignableArticlesAction({
        query: q, categorySlug: category || null, articleType: type || null,
      });
      if (r.ok) setAssignResults(r.items);
      else setAssignNotice(r.error);
    } finally {
      setSearchingAssign(false);
    }
  };

  const assign = async (items: AssignableArticleRow[]) => {
    if (!row) return;
    const r = await assignArticlesToAuthorAction(
      row.id,
      items.map((i) => ({ articleId: i.id, expectedAuthorId: i.currentAuthorId })),
    );
    if (!r.ok) { setAssignNotice(r.error); return; }
    const { assigned: done, skipped, unpinned } = r.outcome;
    setAssignNotice([
      done.length ? `Assigned ${done.length} article(s).` : 'No article was assigned.',
      skipped.length ? `Skipped ${skipped.length}: ${skipped.map((x) => `${x.title} — ${x.reason}`).join('; ')}` : '',
      unpinned ? `${unpinned} featured pin(s) were cleared because the article changed hands.` : '',
    ].filter(Boolean).join(' '));
    // Re-read both lists: the counts, the assigned list and featured
    // eligibility have all just moved.
    const [list] = await Promise.all([listAuthorAssignedArticlesAction(row.id)]);
    if (list.ok) setAssigned(list.items);
    setAssignResults([]);
  };

  const disabled = !canEdit || saving;
  const set = (next: Partial<AuthorFormState>) => setForm((f) => ({ ...f, ...next }));

  /*
    UNSAVED-CHANGES DETECTION by value comparison against the form the
    workspace opened with. A boolean flag set by every `onChange` drifts the
    moment one handler forgets it; this cannot.
  */
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(initial), [form, initial]);
  const issues = useMemo(() => groupIssues(form), [form]);
  const issueCount = Object.values(issues).reduce((n, list) => n + (list?.length ?? 0), 0);

  const close = () => {
    // DIRTY-STATE PROTECTION. A workspace this large is one stray click away
    // from losing an afternoon's work.
    if (dirty && !window.confirm('Discard unsaved changes to this author byline?')) return;
    onClose();
  };

  const search = async (q: string) => {
    if (!row) return;
    setSearching(true);
    try {
      const r = await searchAuthorArticlesAction(row.id, q);
      if (r.ok) setFeaturedOptions(r.items);
    } finally {
      setSearching(false);
    }
  };

  const panelProps: PanelProps = { form, set, disabled, row };
  const articleCount = row?.publishedArticleCount ?? 0;

  /*
    FIX-01 — THE SHELL IS A DIALOG, not a full-bleed page.

    It was `fixed inset-0`, which covered the browser edge to edge and read as a
    navigation rather than as an editor opened over the list. The Global Block
    workspace had already settled this question: `AdminModal` with
    `maxWidth="workspace"` and a `bodyClassName` that replaces the padded
    scrolling column, so the dialog keeps its backdrop, its Escape handling and
    its focus trap while the body owns a grid whose columns scroll
    independently. Reusing it means the two large editors in this CMS open the
    same way, and the author editor inherits the modal behaviour for free
    rather than reimplementing it.
  */
  const title = row ? `Edit author byline — ${row.name}` : 'Add author byline';
  const state = row?.publicationState ?? 'draft';
  const subtitle = row
    ? [
        authorProfilePath(row.slug),
        STATE_LABEL[state],
        dirty ? 'unsaved changes' : row.hasUnpublishedChanges ? 'unpublished draft changes' : null,
        issueCount > 0 ? `${issueCount} issue(s)` : null,
      ].filter(Boolean).join(' · ')
    : 'Draft — a new author is not public until you press Publish Profile';

  return (
    <AdminModal
      isOpen
      onClose={close}
      maxWidth="workspace"
      title={title}
      subtitle={subtitle}
      bodyClassName="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[13rem_minmax(0,1fr)] 2xl:grid-cols-[13rem_minmax(0,1fr)_30rem]"
      /*
        FIX-01 Task 03 — THE LIFECYCLE BAR.

        Five named actions instead of two, because "Save" meant two different
        things depending on whether the profile was live. Save Draft never
        changes what the public sees; Publish is the only thing that does; and
        the label says which of the two publications it is, because "Publish
        Profile" on something already live would be a lie about what is about
        to happen.

        Preview Draft is a LINK, not a button: it opens the draft preview in a
        new tab, so the workspace keeps its unsaved state.
      */
      footerActions={
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2.5">
          {notice && (
            <div
              role="status"
              aria-live="polite"
              className={`min-w-0 flex-1 rounded border px-2.5 py-1.5 text-[11px] ${
                notice.tone === 'ok'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                  : 'border-rose-300 bg-rose-50 text-rose-900'
              }`}
            >
              {notice.text}
            </div>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {row && (
              <a
                href={row.publicationState === 'live' ? authorProfilePath(row.slug) : `${authorProfilePath(row.slug)}?preview=1`}
                target="_blank"
                rel="noreferrer"
                className="rounded-xs border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-700 hover:bg-stone-50"
              >
                {row.publicationState === 'live' ? 'View public profile ↗' : 'Preview draft ↗'}
              </a>
            )}
            <button type="button" onClick={close} className="rounded-xs border border-stone-300 px-3 py-1.5 text-xs">
              Close
            </button>
            <button
              type="button"
              onClick={() => onSave(form)}
              disabled={disabled}
              className="rounded-xs border border-stone-400 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Draft'}
            </button>
            <button
              type="button"
              onClick={() => onPublish(form)}
              disabled={disabled}
              className="rounded-xs bg-[#0F1115] px-3.5 py-1.5 text-xs font-semibold text-[#D4A757] disabled:opacity-50"
            >
              {row?.hasPublishedVersion ? 'Publish Changes' : 'Publish Profile'}
            </button>
          </div>
        </div>
      }
    >
        {/* Group list — a vertical rail at lg+, a chip strip below it. */}
        <nav aria-label="Author settings groups" className="shrink-0 overflow-y-auto border-b border-stone-200 bg-white p-2 lg:border-b-0 lg:border-r">
          <ul className="flex list-none gap-1.5 overflow-x-auto p-0 lg:flex-col lg:overflow-visible">
            {GROUPS.map((g) => {
              const bad = issues[g.key]?.length ?? 0;
              const active = group === g.key;
              return (
                <li key={g.key} className="shrink-0 lg:shrink">
                  <button
                    type="button"
                    onClick={() => { setGroup(g.key); if (g.key === 'coverage') void loadCoverage(); }}
                    aria-current={active ? 'true' : undefined}
                    className={`w-full rounded px-2.5 py-2 text-left text-xs ${active ? 'bg-[#0F1115] text-white' : 'text-stone-700 hover:bg-stone-100'}`}
                  >
                    <span className="flex items-center gap-2">
                      <span className={`font-mono text-[10px] ${active ? 'text-[#D4A757]' : 'text-stone-400'}`}>{g.n}</span>
                      <span className="font-semibold">{g.label}</span>
                      {bad > 0 && (
                        <span className="ml-auto rounded-full bg-rose-600 px-1.5 text-[9px] font-bold text-white" title={`${bad} issue(s)`}>
                          {bad}
                        </span>
                      )}
                    </span>
                    <span className={`mt-0.5 hidden text-[10px] lg:block ${active ? 'text-stone-300' : 'text-stone-400'}`}>
                      {g.hint}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* Settings — its own scroll container, never widened by the preview. */}
        <div className="min-h-0 min-w-0 overflow-y-auto bg-white p-4">
          <div className="mx-auto max-w-2xl">
            {(issues[group]?.length ?? 0) > 0 && (
              <ul className="mb-4 list-none space-y-1 rounded border border-rose-200 bg-rose-50 p-2.5 text-[11px] text-rose-800">
                {issues[group]!.map((m, i) => <li key={i}>{m}</li>)}
              </ul>
            )}
            {group === 'identity' && <IdentityPanel {...panelProps} />}
            {group === 'profile' && <ProfilePanel {...panelProps} />}
            {group === 'media' && <MediaPanel {...panelProps} />}
            {group === 'coverage' && (
              <CoveragePanel
                {...panelProps}
                featuredOptions={featuredOptions}
                onSearchFeatured={search}
                searchingFeatured={searching}
                assigned={assigned}
                assignResults={assignResults}
                assignFilters={assignFilters}
                onSearchAssign={searchAssign}
                onAssign={assign}
                searchingAssign={searchingAssign}
                assignNotice={assignNotice}
                onGoToAssign={() => setGroup('coverage')}
              />
            )}
            {group === 'presentation' && <PresentationPanel {...panelProps} />}
            {group === 'seo' && <SeoPanel {...panelProps} />}
            {group === 'publishing' && <PublishingPanel {...panelProps} articleCount={articleCount} />}

            {/* The preview below the settings at every width under 2xl. */}
            <div className="mt-6 h-[28rem] rounded border border-stone-200 bg-white p-2 2xl:hidden">
              <PreviewPane form={form} articleCount={articleCount} />
            </div>
          </div>
        </div>

      {/* Preview — third track at 2xl only, its own scroll container. */}
      <div className="hidden min-h-0 min-w-0 border-l border-stone-200 bg-white p-2 2xl:block">
        <PreviewPane form={form} articleCount={articleCount} />
      </div>
    </AdminModal>
  );
};

export default AuthorWorkspace;
