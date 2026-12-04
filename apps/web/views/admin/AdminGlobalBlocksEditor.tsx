'use client';

import React, { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AdminModal } from '@/components/admin/AdminModal';
import { RichTextBodyEditor } from '@/components/admin/editor/RichTextBodyEditor';
import { MediaField } from '@/components/admin/editor/MediaField';
import type { ContentBlock } from '@/types';
import type { GlobalBlockRow, GlobalBlockUsage } from '@/lib/cms/globalBlockService';
import {
  ALLOWED_PLACEMENTS, PLACEMENT_TARGETS, placementAcceptsTargets, placementLabel,
  normalizePagePath,
  type PlacementRule, type TargetEntityType,
} from '@/lib/cms/globalBlockContent';
import {
  emptyPromoBanner, findPromoBanner, promoCtas, stripBlankPromoCtas,
  PROMO_SIZES, PROMO_WIDTHS, PROMO_SURFACES, PROMO_ACCENTS, PROMO_ALIGNMENTS,
  PROMO_BUTTON_ANIMATIONS, PROMO_GRADIENTS, PROMO_INK_MODES,
  MAX_PROMO_HIGHLIGHTS, MAX_PROMO_CTAS,
  type PromoBannerBlock, type PromoCta,
} from '@/lib/content/promoBannerSchema';
import { CTA_STYLES, CTA_ICONS, CTA_RELS } from '@/lib/content/ctaSchema';
import type { LinkTargetGroup } from '@/lib/cms/linkTargets';
import {
  createGlobalBlockAction, saveGlobalBlockDraftAction, publishGlobalBlockAction,
  duplicateGlobalBlockAction, deleteGlobalBlockAction, toggleGlobalBlockAction,
  archiveGlobalBlockAction, globalBlockUsageAction,
} from '@/app/admin/global-block-actions';
import { searchPlacementTargetsAction, type PlacementTargetOption } from '@/app/admin/placement-target-actions';
import { GlobalBlockPreview } from './GlobalBlockPreview';

/**
 * GB-02.08 — the Global Blocks module, upgraded in place.
 *
 * It is the SAME module in the SAME tab (Website & Navigation → Global Blocks),
 * using the same modal, inputs and label classes as before — §12 asks for an
 * upgrade, not a second management area, and the surrounding Site Experience
 * screens are untouched.
 *
 * The five organisational areas §12 proposes map to the five sections of the
 * modal below: General, Content (with CTA groups inside the content editor),
 * Placements & targeting, Visibility & scheduling, and Usage & publication.
 */

const inp = 'w-full p-2 bg-stone-50 border border-stone-200 rounded text-xs';
const lbl = 'block text-[10px] font-mono uppercase text-stone-500 mb-1';
const btn = 'px-3 py-1.5 text-xs font-semibold rounded disabled:opacity-50';

interface Props {
  blocks: GlobalBlockRow[];
  canManage: boolean;
  /**
   * MON-01 — the real public routes a `site-promo` placement may be restricted
   * to. The SAME catalogue the navigation editor picks from, so a promotional
   * placement cannot be pinned to a path that does not exist.
   */
  linkTargets?: LinkTargetGroup[];
}

type FormState = {
  internalName: string;
  type: 'MESSAGE' | 'CTA' | 'FEATURED_STORY';
  body: ContentBlock[];
  /**
   * MON-01 — the promotional banner, when this block IS one.
   *
   * `null` means an ordinary rich-content block, which is every block that
   * existed before MON-01 and the default for a new one. The two are mutually
   * exclusive by construction: `payload()` sends either the banner node or the
   * rich body, never both, so there is no state in which a block carries two
   * competing presentations.
   */
  promo: PromoBannerBlock | null;
  placementRules: PlacementRule[];
  mediaUrl: string;
  mediaAlt: string;
  priority: number;
  startsAt: string;
  endsAt: string;
};

const empty: FormState = {
  internalName: '', type: 'MESSAGE', body: [], promo: null, placementRules: [],
  mediaUrl: '', mediaAlt: '', priority: 0, startsAt: '', endsAt: '',
};

const STATUS_STYLE: Record<string, string> = {
  published: 'bg-emerald-100 text-emerald-800',
  draft: 'bg-amber-100 text-amber-800',
  archived: 'bg-stone-200 text-stone-600',
};

export const AdminGlobalBlocksEditor: React.FC<Props> = ({ blocks, canManage, linkTargets = [] }) => {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [notice, setNotice] = useState<{ text: string; kind: 'ok' | 'error' } | null>(null);
  const flash = (text: string, kind: 'ok' | 'error' = 'ok') => {
    setNotice({ text, kind });
    setTimeout(() => setNotice(null), 8000);
  };

  /**
   * The SAME result, reported inside the editor dialog.
   *
   * `notice` above renders in the page body. The editor is an `AdminModal`:
   * `fixed inset-0 z-50` over a `bg-black/70` backdrop, with
   * `document.body.style.overflow = 'hidden'` while it is open. A failed save
   * therefore wrote its reason to a strip that is behind the backdrop, on a
   * page that cannot be scrolled — so pressing "Save Draft" and being refused
   * looked exactly like pressing it and nothing happening. That is the whole of
   * the reported "it still will not save when I add a button": the button WAS
   * being refused, and the refusal had nowhere to appear.
   *
   * An error stays until the next attempt. Something that explains why the work
   * in front of you was rejected must not time out while you are reading it.
   */
  const [editorNotice, setEditorNotice] = useState<{ text: string; kind: 'ok' | 'error' } | null>(null);
  const report = (text: string, kind: 'ok' | 'error' = 'ok') => {
    flash(text, kind);
    setEditorNotice({ text, kind });
  };

  const [modal, setModal] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(empty);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ id: string; data: GlobalBlockUsage } | null>(null);

  const editing = useMemo(() => blocks.find((b) => b.id === editId) ?? null, [blocks, editId]);
  const previewing = useMemo(() => blocks.find((b) => b.id === previewId) ?? null, [blocks, previewId]);

  const openNew = () => { setEditId(null); setForm(empty); setEditorNotice(null); setModal(true); };

  /**
   * Opening an existing block loads its DRAFT, never its published version.
   *
   * That is the whole of owner decision D05 from the editor's side: what you
   * see and change is the draft, and the live block stays as it is until you
   * press Publish. For a legacy row the service reports the published view as
   * the draft, so the first edit starts from what is actually on the site
   * rather than from an empty editor.
   */
  const openEdit = (r: GlobalBlockRow) => {
    setEditId(r.id);
    setEditorNotice(null);
    setForm({
      internalName: r.internalName,
      type: r.type,
      /*
        A promotional block opens in the banner form and a rich block opens in
        the rich editor, decided from the stored body rather than from a flag —
        so there is nothing to keep in step and no way for the two to disagree.
      */
      body: r.draftBody as ContentBlock[],
      promo: findPromoBanner(r.draftBody),
      placementRules: r.draftPlacements,
      mediaUrl: r.mediaUrl ?? '',
      mediaAlt: r.mediaAlt ?? '',
      priority: r.priority,
      startsAt: r.startsAt?.slice(0, 16) ?? '',
      endsAt: r.endsAt?.slice(0, 16) ?? '',
    });
    setModal(true);
  };

  const payload = useCallback(() => ({
    internalName: form.internalName,
    type: form.type,
    /**
     * MON-04 — an untouched button slot is not sent.
     *
     * "Add a button" creates an empty row so the operator has fields to type
     * into. Sending it would be sending a button with no label and no
     * destination, which the shared `ctaSchema` rightly refuses — and refusing
     * the whole banner because of a row nobody has filled in yet is not a
     * useful thing to do to someone mid-edit. The service strips these too, so
     * a body saved elsewhere is equally safe; this keeps the DRAFT clean.
     */
    body: form.promo ? [stripBlankPromoCtas(form.promo)] : form.body,
    placementRules: form.placementRules,
    mediaUrl: form.mediaUrl || null,
    mediaAlt: form.mediaAlt || null,
    priority: form.priority,
    startsAt: form.startsAt ? new Date(form.startsAt).toISOString() : null,
    endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : null,
  }), [form]);

  const saveDraft = () => startTransition(async () => {
    setEditorNotice(null);
    const r = editId
      ? await saveGlobalBlockDraftAction(editId, payload())
      : await createGlobalBlockAction(payload());
    if (!r.ok) { report(r.error || 'Could not save the draft.', 'error'); return; }
    if (!editId && 'id' in r && typeof r.id === 'string') setEditId(r.id);
    report('Draft saved. The published block is unchanged until you press Publish.');
    router.refresh();
  });

  const publish = (id: string) => {
    if (!window.confirm('Publish this block? Its content and placements go live immediately.')) return;
    startTransition(async () => {
      const r = await publishGlobalBlockAction(id);
      report(r.ok ? 'Published. Every placement and article reference now shows this version.' : r.error || 'Could not publish.', r.ok ? 'ok' : 'error');
      if (r.ok) router.refresh();
    });
  };

  const act = (label: string, fn: () => Promise<{ ok: boolean; error?: string }>) =>
    startTransition(async () => {
      const r = await fn();
      flash(r.ok ? label : r.error || 'Action failed.', r.ok ? 'ok' : 'error');
      if (r.ok) router.refresh();
    });

  const showUsage = (id: string) => startTransition(async () => {
    const r = await globalBlockUsageAction(id);
    if (r.ok && 'usage' in r) setUsage({ id, data: r.usage });
    else flash(r.ok ? 'No usage data.' : r.error || 'Could not load usage.', 'error');
  });

  return (
    <div className="space-y-4">
      {notice && (
        <div
          role="status"
          className={`rounded border px-3 py-2 text-xs ${
            notice.kind === 'ok' ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-rose-300 bg-rose-50 text-rose-900'
          }`}
        >
          {notice.text}
        </div>
      )}

      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-stone-900">Global Blocks</h3>
          <p className="text-[11px] text-stone-500">
            Reusable content and call-to-action buttons. Create once, publish, then assign to pages or insert into an article.
          </p>
        </div>
        {canManage && (
          <button onClick={openNew} className={`${btn} bg-[#0F1115] text-[#D4A757]`}>New Block</button>
        )}
      </div>

      {/* ── List ─────────────────────────────────────────────── */}
      <div className="overflow-x-auto border border-stone-200 rounded">
        <table className="min-w-full text-xs">
          <thead className="bg-stone-50 text-[10px] font-mono uppercase text-stone-500">
            <tr>
              <th className="px-3 py-2 text-left">Name</th>
              <th className="px-3 py-2 text-left">Type</th>
              <th className="px-3 py-2 text-left">Status</th>
              <th className="px-3 py-2 text-left">Visible</th>
              <th className="px-3 py-2 text-left">Placements</th>
              <th className="px-3 py-2 text-left">Schedule</th>
              <th className="px-3 py-2 text-left">Updated</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-200">
            {blocks.length === 0 && (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-stone-500">No global blocks yet.</td></tr>
            )}
            {blocks.map((b) => (
              <tr key={b.id} className="align-top">
                <td className="px-3 py-2">
                  <div className="font-semibold text-stone-900">{b.internalName}</div>
                  {b.hasUnpublishedChanges && (
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-700">Unpublished changes</span>
                  )}
                  {b.isLegacy && (
                    <span className="block text-[10px] text-stone-400">Legacy block — edit to convert to rich content</span>
                  )}
                  {b.legacyUrlWarning && (
                    <span className="block text-[10px] text-rose-700">{b.legacyUrlWarning}</span>
                  )}
                </td>
                {/*
                  MON-03A ISSUE 01 — a promotional banner must not read as
                  "MESSAGE" in this column.

                  `GlobalBlockType` stays MESSAGE for a promo block by design:
                  the presentation comes from the body node, not from the
                  Postgres enum, which is what let MON-01 ship without a
                  migration. But the column was printing that enum verbatim, so
                  a correctly-built promotional banner was indistinguishable
                  from an ordinary message strip in the list — the owner read
                  it as proof the kind had not been saved, when it had.
                */}
                <td className="px-3 py-2 font-mono text-[10px] text-stone-500">
                  {findPromoBanner(b.draftBody)
                    ? <span className="font-semibold text-[#8a6a1f]">PROMO BANNER</span>
                    : b.publishedType}
                </td>
                <td className="px-3 py-2">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${STATUS_STYLE[b.status]}`}>{b.status}</span>
                </td>
                <td className="px-3 py-2">{b.enabled ? 'On' : 'Off'}</td>
                <td className="px-3 py-2 text-[10px] text-stone-600">
                  {b.publishedPlacements.length === 0
                    ? <span className="text-stone-400">none</span>
                    : b.publishedPlacements.map((p) => (
                      <div key={p.placement}>
                        {p.placement}
                        {p.mode === 'specific' && <span className="text-stone-400"> · {p.targets.length} page(s)</span>}
                      </div>
                    ))}
                </td>
                {/*
                  HOME-03.01 - the SCHEDULE column shows what is LIVE.
                  A draft schedule now waits for Publish, so showing the draft
                  value here would tell an editor a window is in force when it
                  is not. The "Unpublished changes" badge already says that a
                  draft is waiting.
                */}
                <td className="px-3 py-2 text-[10px] text-stone-500">
                  {b.publishedStartsAt || b.publishedEndsAt
                    ? `${b.publishedStartsAt?.slice(0, 10) ?? '—'} → ${b.publishedEndsAt?.slice(0, 10) ?? '—'}`
                    : <span className="text-stone-400">always</span>}
                </td>
                <td className="px-3 py-2 text-[10px] text-stone-500">{b.updatedAt.slice(0, 10)}</td>
                <td className="px-3 py-2 text-right space-x-2 whitespace-nowrap">
                  <button onClick={() => setPreviewId(b.id)} className="text-stone-600 hover:underline">Preview</button>
                  <button onClick={() => showUsage(b.id)} className="text-stone-600 hover:underline">Usage</button>
                  {canManage && (
                    <>
                      <button onClick={() => openEdit(b)} className="text-stone-700 hover:underline">Edit</button>
                      <button onClick={() => publish(b.id)} disabled={isPending || b.status === 'archived'} className="text-emerald-700 hover:underline disabled:opacity-40">Publish</button>
                      <button onClick={() => act('Duplicated as an unpublished draft.', () => duplicateGlobalBlockAction(b.id))} disabled={isPending} className="text-stone-600 hover:underline">Duplicate</button>
                      <button onClick={() => act(b.enabled ? 'Disabled.' : 'Enabled.', () => toggleGlobalBlockAction(b.id, !b.enabled))} disabled={isPending} className="text-stone-600 hover:underline">
                        {b.enabled ? 'Disable' : 'Enable'}
                      </button>
                      <button onClick={() => act(b.archivedAt ? 'Restored.' : 'Archived.', () => archiveGlobalBlockAction(b.id, !b.archivedAt))} disabled={isPending} className="text-amber-700 hover:underline">
                        {b.archivedAt ? 'Restore' : 'Archive'}
                      </button>
                      <button
                        onClick={() => {
                          if (!window.confirm(`Permanently delete "${b.internalName}"? This cannot be undone.`)) return;
                          act('Deleted.', () => deleteGlobalBlockAction(b.id));
                        }}
                        disabled={isPending}
                        className="text-rose-700 hover:underline"
                      >
                        Delete
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ── Usage ────────────────────────────────────────────── */}
      {usage && (
        <AdminModal isOpen onClose={() => setUsage(null)} title="Where this block is used" maxWidth="lg">
          <div className="space-y-3 text-xs">
            <div>
              <div className={lbl}>Page placements</div>
              {usage.data.placements.length === 0
                ? <p className="text-stone-500">Not assigned to any page.</p>
                : (
                  <ul className="list-disc pl-4 space-y-0.5">
                    {usage.data.placements.map((p) => (
                      <li key={`${p.placement}-${String(p.published)}`}>
                        <span className="font-mono">{p.placement}</span>
                        {' — '}
                        {p.mode === 'all' ? 'all pages of this type' : `${p.targetCount} selected page(s)`}
                        {!p.published && <span className="text-amber-700"> (draft only)</span>}
                      </li>
                    ))}
                  </ul>
                )}
            </div>
            <div>
              <div className={lbl}>Articles referencing this block</div>
              {usage.data.articles.length === 0
                ? <p className="text-stone-500">No article references it.</p>
                : (
                  <ul className="list-disc pl-4 space-y-0.5">
                    {usage.data.articles.map((a) => (
                      <li key={a.id}>{a.title} <span className="text-stone-400 font-mono">({a.workflowStatus.toLowerCase()})</span></li>
                    ))}
                  </ul>
                )}
            </div>
            {usage.data.articles.length > 0 && (
              <p className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-amber-900">
                Permanent deletion is refused while an article references this block. Remove the references, or archive the block instead — archiving keeps it off the public site and preserves the references.
              </p>
            )}
          </div>
        </AdminModal>
      )}

      {/* ── Preview ──────────────────────────────────────────── */}
      {previewing && (
        <AdminModal isOpen onClose={() => setPreviewId(null)} title={`Preview — ${previewing.internalName}`} maxWidth="3xl">
          <GlobalBlockPreview block={previewing} />
        </AdminModal>
      )}

      {/* ── Editor ───────────────────────────────────────────── */}
      {modal && (
        <AdminModal
          isOpen
          onClose={() => setModal(false)}
          title={editId ? 'Edit global block (draft)' : 'New global block'}
          maxWidth="3xl"
        >
          <div className="space-y-5">
            {/* 1 — General */}
            <section className="space-y-3">
              <h4 className={lbl}>1 · General</h4>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={lbl} htmlFor="gb-name">Internal name</label>
                  <input id="gb-name" className={inp} value={form.internalName}
                    onChange={(e) => setForm({ ...form, internalName: e.target.value })} />
                </div>
                <div>
                  <label className={lbl} htmlFor="gb-kind">Block kind</label>
                  {/*
                    MON-01 — rich content OR a promotional banner.

                    Switching to "Promotional banner" does not discard the rich
                    body and switching back does not discard the banner: both
                    stay in form state and only the selected one is sent. An
                    editor who switches by accident loses nothing, and nothing
                    is written until they press Save Draft.
                  */}
                  <select
                    id="gb-kind"
                    className={inp}
                    disabled={!canManage}
                    value={form.promo ? 'promo' : 'rich'}
                    onChange={(e) => setForm({
                      ...form,
                      promo: e.target.value === 'promo' ? (form.promo ?? emptyPromoBanner()) : null,
                    })}
                  >
                    <option value="rich">Rich content (message, CTA or featured plate)</option>
                    <option value="promo">Promotional announcement banner</option>
                  </select>
                </div>
              </div>

              {!form.promo && (
                <div>
                  <label className={lbl} htmlFor="gb-type">Presentation</label>
                  <select id="gb-type" className={inp} value={form.type}
                    onChange={(e) => setForm({ ...form, type: e.target.value as FormState['type'] })}>
                    <option value="MESSAGE">Message strip (light)</option>
                    <option value="CTA">Call-to-action band (dark)</option>
                    <option value="FEATURED_STORY">Featured plate (with image)</option>
                  </select>
                </div>
              )}
              {/*
                FIX-01 — the Media Library, not a URL box.

                The image is chosen through `MediaField`, which wraps the SAME
                `MediaPickerModal` the Article Editor and the Page Builder use:
                one library, one upload endpoint, one rights check. Typing a URL
                is still possible behind "Edit the URL by hand", so the existing
                blocks that point at `/assets/images/...` keep working and stay
                editable.

                Draft isolation needs nothing here: HOME-03.01 routes these two
                values through `draftConfig`, so changing the image changes the
                draft only and the live block keeps its picture until Publish.
              */}
              {!form.promo && form.type === 'FEATURED_STORY' && (
                <MediaField
                  idPrefix="gb-media"
                  label="Featured image"
                  altLabel="Image alt text"
                  helpText="Used by the Featured plate presentation. Draft changes go live only when you press Publish."
                  disabled={!canManage}
                  value={{ url: form.mediaUrl, alt: form.mediaAlt }}
                  onChange={({ url, alt }) => setForm({ ...form, mediaUrl: url, mediaAlt: alt })}
                />
              )}
            </section>

            {/* 2 + 3 — Content, with CTA groups inside it */}
            <section className="space-y-2">
              <h4 className={lbl}>2 · Content</h4>
              {form.promo ? (
                <PromoBannerFields
                  promo={form.promo}
                  disabled={!canManage}
                  onChange={(promo) => setForm({ ...form, promo })}
                />
              ) : (
                <>
                  <p className="text-[10px] text-stone-500">
                    The same editor the Article Editor uses. Use <span className="font-mono">Insert → Call-to-action buttons</span> (or type <span className="font-mono">/cta</span>) to add a row of buttons anywhere in the content. Headings start at H2 — a reusable block never adds a second H1 to a page.
                  </p>
                  <RichTextBodyEditor
                    blocks={form.body}
                    onChange={(next) => setForm({ ...form, body: next })}
                    disabled={!canManage}
                  />
                </>
              )}
            </section>

            {/* 4 — Placements and targeting */}
            <section className="space-y-2">
              <h4 className={lbl}>3 · Placements &amp; targeting</h4>
              {form.promo && (
                <p className="text-[10px] text-stone-500">
                  A promotional banner needs the <span className="font-mono">site-promo</span> placement: it renders directly below the navigation, above the page content. Leave it on <em>All pages</em> for a sitewide promotion, or choose <em>Specific pages only</em> and pick <em>Home</em> for a homepage-only promotion.
                </p>
              )}
              {/*
                MON-03A ISSUE 01 — the quiet note above was not enough.

                A promotional banner placed anywhere OTHER than `site-promo`
                saves cleanly, publishes cleanly, reports "Published", and then
                never appears below the navigation, because
                `getActivePromoBanners` only looks for that one placement. The
                owner built exactly that — a correct promo banner on
                `homepage-top` — and had no signal anywhere that it could not
                work. This states the consequence while the mistake is still on
                screen, and it disappears the moment the rule is added.
              */}
              {form.promo && !form.placementRules.some((r) => r.placement === 'site-promo') && (
                <p className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">
                  <strong>This banner will not appear below the navigation.</strong>{' '}
                  Add the <span className="font-mono">site-promo</span> placement below. Any other
                  placement renders it inside that page region instead, and no placement at all
                  renders it nowhere.
                </p>
              )}
              <PlacementRuleEditor
                rules={form.placementRules}
                onChange={(placementRules) => setForm({ ...form, placementRules })}
                disabled={!canManage}
                linkTargets={linkTargets}
              />
            </section>

            {/* 5 — Visibility and scheduling */}
            <section className="space-y-2">
              <h4 className={lbl}>4 · Visibility &amp; scheduling</h4>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className={lbl} htmlFor="gb-priority">Priority (0–100)</label>
                  <input id="gb-priority" type="number" min={0} max={100} className={inp} value={form.priority}
                    onChange={(e) => setForm({ ...form, priority: Number(e.target.value) })} />
                </div>
                <div>
                  <label className={lbl} htmlFor="gb-starts">Starts at</label>
                  <input id="gb-starts" type="datetime-local" className={inp} value={form.startsAt}
                    onChange={(e) => setForm({ ...form, startsAt: e.target.value })} />
                </div>
                <div>
                  <label className={lbl} htmlFor="gb-ends">Ends at</label>
                  <input id="gb-ends" type="datetime-local" className={inp} value={form.endsAt}
                    onChange={(e) => setForm({ ...form, endsAt: e.target.value })} />
                </div>
              </div>
              <p className="text-[10px] text-stone-500">
                Priority and the schedule are part of the draft: like the content and the placements, they reach the live block only when you press Publish.{' '}
                {/*
                  TIMEZONE, stated rather than assumed (§5).

                  `datetime-local` has no timezone, so the browser reads what
                  you type as local time and the value is stored as the
                  corresponding instant in UTC. An operator scheduling the end
                  of a promotion needs to know which clock the field means.
                */}
                Times are entered in <span className="font-mono">{Intl.DateTimeFormat().resolvedOptions().timeZone}</span> — this browser&rsquo;s timezone — and stored as an exact instant, so the schedule holds wherever the visitor is.
              </p>
              {/*
                MON-03A ISSUE 01 — Publish and Visibility are two separate
                gates, and the owner's block had passed only one of them.

                `publicWhere` requires `enabled: true` as well as a publication
                record, and Visibility lives in the LIST, not in this form, so
                nothing on this screen said that a published banner was still
                switched off. Saying it here costs one line.
              */}
              {form.promo && (
                <p className="text-[10px] text-stone-600">
                  Publishing is not the last step: the block must also have <strong>Visibility&nbsp;On</strong>,
                  which is toggled from the <em>Visibility</em> column in the list behind this dialog.
                  A published banner with Visibility&nbsp;Off renders nowhere.
                </p>
              )}
            </section>

            {/* 6 — Usage and publication */}
            {canManage && (
              <section className="flex flex-wrap items-center gap-3 border-t border-stone-200 pt-3">
                {/*
                  The result of the last Save or Publish, inside the dialog and
                  directly above the buttons that produce it — so a refusal is
                  read where the work is, not on a page hidden behind the
                  backdrop.
                */}
                {editorNotice && (
                  <div
                    role="status"
                    aria-live="polite"
                    className={`w-full rounded border px-3 py-2 text-[11px] ${
                      editorNotice.kind === 'ok'
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                        : 'border-rose-300 bg-rose-50 text-rose-900'
                    }`}
                  >
                    {editorNotice.kind === 'error' && <strong>Not saved. </strong>}
                    {editorNotice.text}
                  </div>
                )}
                <button onClick={saveDraft} disabled={isPending} className={`${btn} bg-[#0F1115] text-[#D4A757]`}>Save Draft</button>
                {editId && (
                  <>
                    <button onClick={() => setPreviewId(editId)} disabled={isPending} className={`${btn} border border-stone-300 text-stone-700`}>Preview Draft</button>
                    <button onClick={() => publish(editId)} disabled={isPending} className={`${btn} bg-emerald-700 text-white`}>Publish</button>
                  </>
                )}
                <span className="text-[10px] text-stone-500">
                  {editing?.status === 'published'
                    ? 'This block is live. Saving a draft changes nothing visitors see — including its layout, image, schedule and priority — until you press Publish.'
                    : 'This block has never been published, so it is not visible publicly.'}
                </span>
              </section>
            )}
          </div>
        </AdminModal>
      )}
    </div>
  );
};

/* ── Placement rules ────────────────────────────────────────────── */

/**
 * GB-02.06 / owner decision D02 — all-pages OR specific pages, per placement.
 *
 * Targets are chosen through a SEARCH, never by typing an id: §10 forbids raw
 * database ids as the primary interface, and HOME-01 already found a section
 * emptied by a name-keyed lookup. The search returns stable ids with
 * human-readable titles, and the id is what gets stored — so renaming a
 * category or changing its slug cannot detach the assignment.
 */
const PlacementRuleEditor: React.FC<{
  rules: PlacementRule[];
  onChange: (rules: PlacementRule[]) => void;
  disabled?: boolean;
  linkTargets?: LinkTargetGroup[];
}> = ({ rules, onChange, disabled = false, linkTargets = [] }) => {
  const [adding, setAdding] = useState('');
  const used = new Set(rules.map((r) => r.placement));
  const available = ALLOWED_PLACEMENTS.filter((p) => !used.has(p));

  const update = (placement: string, next: Partial<PlacementRule>) =>
    onChange(rules.map((r) => (r.placement === placement ? { ...r, ...next } : r)));

  return (
    <div className="space-y-2">
      {rules.length === 0 && (
        <p className="text-[11px] text-stone-500">
          No placements. The block can still be inserted into an article body by reference.
        </p>
      )}

      {rules.map((rule) => (
        <div key={rule.placement} className="rounded border border-stone-200 bg-stone-50/60 p-2 space-y-2">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] font-semibold text-stone-800">{placementLabel(rule.placement)}</span>
            {placementAcceptsTargets(rule.placement) ? (
              <select
                className="p-1 text-[11px] border border-stone-200 rounded bg-white"
                value={rule.mode}
                disabled={disabled}
                onChange={(e) => update(rule.placement, { mode: e.target.value as 'all' | 'specific' })}
                aria-label={`Targeting for ${rule.placement}`}
              >
                <option value="all">{rule.placement === 'site-promo' ? 'All pages (sitewide)' : 'All pages of this type'}</option>
                <option value="specific">Specific pages only</option>
              </select>
            ) : (
              <span className="text-[10px] text-stone-400">single page — no targeting</span>
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(rules.filter((r) => r.placement !== rule.placement))}
              className="ml-auto text-[11px] text-rose-600 hover:underline"
            >
              Remove
            </button>
          </div>

          {rule.mode === 'specific' && placementAcceptsTargets(rule.placement) && (
            <TargetPicker
              placement={rule.placement}
              targets={rule.targets}
              disabled={disabled}
              linkTargets={linkTargets}
              onChange={(targets) => update(rule.placement, { targets })}
            />
          )}
        </div>
      ))}

      {!disabled && available.length > 0 && (
        <div className="flex items-center gap-2">
          <select className={`${inp} max-w-xs`} value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Add a placement">
            <option value="">Add a placement…</option>
            {available.map((p) => <option key={p} value={p}>{placementLabel(p)}</option>)}
          </select>
          <button
            type="button"
            disabled={!adding}
            onClick={() => {
              if (!adding) return;
              onChange([...rules, { placement: adding as PlacementRule['placement'], mode: 'all', targets: [] }]);
              setAdding('');
            }}
            className={`${btn} border border-stone-300 text-stone-700`}
          >
            Add
          </button>
        </div>
      )}
    </div>
  );
};

const TargetPicker: React.FC<{
  placement: string;
  targets: PlacementRule['targets'];
  disabled: boolean;
  linkTargets?: LinkTargetGroup[];
  onChange: (targets: PlacementRule['targets']) => void;
}> = ({ placement, targets, disabled, linkTargets = [], onChange }) => {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PlacementTargetOption[]>([]);
  const [busy, setBusy] = useState(false);
  const entityType = (PLACEMENT_TARGETS[placement as PlacementRule['placement']] ?? [])[0] as TargetEntityType | undefined;

  /**
   * MON-01 — a `page-path` placement picks PATHS, not rows, so it uses the
   * route catalogue instead of the entity search.
   *
   * `searchPlacementTargetsAction` searches managed tables by id; a path is not
   * in any of them. `listLinkTargets()` already enumerates every route the site
   * actually serves — the same list the navigation editor picks from — so a
   * select over it is both the correct control and the one that cannot store a
   * path that 404s. The path is normalised on the way in, so the stored target
   * matches what `PromoBannerSlot` compares against.
   */
  if (entityType === 'page-path') {
    const chosen = new Set(targets.map((t) => t.entityId));
    const add = (url: string, label: string) => {
      const entityId = normalizePagePath(url);
      if (chosen.has(entityId)) return;
      onChange([...targets, { entityType: 'page-path', entityId, label }]);
    };
    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1.5">
          {targets.length === 0 && (
            <span className="text-[10px] text-amber-700">
              No pages selected — this placement currently matches nothing.
            </span>
          )}
          {targets.map((t) => (
            <span key={t.entityId} className="inline-flex items-center gap-1 rounded bg-white border border-stone-200 px-1.5 py-0.5 text-[11px]">
              <span>{t.label ?? t.entityId}</span>
              <span className="font-mono text-stone-400">{t.entityId}</span>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => onChange(targets.filter((x) => x.entityId !== t.entityId))}
                  className="text-rose-500"
                  aria-label={`Remove ${t.label ?? t.entityId}`}
                >
                  ×
                </button>
              )}
            </span>
          ))}
        </div>
        {!disabled && (
          <select
            className={`${inp} max-w-sm`}
            value=""
            aria-label="Add a page to this placement"
            onChange={(e) => {
              const [url, ...rest] = e.target.value.split('|');
              if (url) add(url, rest.join('|') || url);
            }}
          >
            <option value="">Add a page…</option>
            {linkTargets.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.targets.map((t) => (
                  <option key={`${g.group}-${t.url}`} value={`${t.url}|${t.label}`}>{t.label} — {t.url}</option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </div>
    );
  }

  const search = () => {
    if (!entityType) return;
    setBusy(true);
    void (async () => {
      const r = await searchPlacementTargetsAction(entityType, q);
      setResults(r.ok && 'items' in r ? r.items : []);
      setBusy(false);
    })();
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {targets.length === 0 && (
          <span className="text-[10px] text-amber-700">
            No pages selected — this placement currently matches nothing.
          </span>
        )}
        {targets.map((t) => (
          <span key={t.entityId} className="inline-flex items-center gap-1 rounded bg-white border border-stone-200 px-1.5 py-0.5 text-[11px]">
            {t.label ?? t.entityId}
            {!disabled && (
              <button
                type="button"
                onClick={() => onChange(targets.filter((x) => x.entityId !== t.entityId))}
                className="text-rose-500"
                aria-label={`Remove ${t.label ?? t.entityId}`}
              >
                ×
              </button>
            )}
          </span>
        ))}
      </div>

      {!disabled && (
        <div className="flex items-center gap-2">
          <input
            className={`${inp} max-w-xs`}
            value={q}
            placeholder={`Search ${entityType ?? 'pages'}…`}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } }}
            aria-label={`Search pages for ${placement}`}
          />
          <button type="button" onClick={search} disabled={busy} className={`${btn} border border-stone-300 text-stone-700`}>
            {busy ? 'Searching…' : 'Search'}
          </button>
        </div>
      )}

      {results.length > 0 && (
        <ul className="max-h-40 overflow-y-auto rounded border border-stone-200 bg-white text-[11px]">
          {results.map((o) => {
            const already = targets.some((t) => t.entityId === o.id);
            return (
              <li key={o.id}>
                <button
                  type="button"
                  disabled={already}
                  onClick={() => {
                    onChange([...targets, { entityType: o.entityType, entityId: o.id, label: o.label }]);
                    setResults([]);
                    setQ('');
                  }}
                  className="w-full px-2 py-1 text-left hover:bg-stone-50 disabled:text-stone-400"
                >
                  {o.label}{already && ' — already selected'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

/* ── MON-01: the promotional banner form ────────────────────────── */

/**
 * Every editable property of a promotional announcement banner.
 *
 * ONE FORM, ONE SHAPE. The fields write directly into the `promoBannerBlock`
 * that gets stored, so there is no intermediate representation to translate and
 * no field that can be saved without a renderer reading it — the failure mode
 * this codebase has repeatedly found (a control that saves and does nothing).
 * Every control below maps to a named property of `promoBannerSchema` and every
 * one of those is read by `components/public/PromoBanner.tsx`.
 *
 * NOTHING IS PREFILLED WITH CAMPAIGN COPY. A new banner opens empty, with no
 * event year, no provider, no discount and no destination — §5 and §6 both
 * require that, and an empty headline is refused at save rather than silently
 * replaced with a placeholder.
 */
/* ── MON-04: the visual colour palette ──────────────────────────── */

/**
 * The house swatches, offered first.
 *
 * A palette rather than only a free picker, because the first choice an
 * operator should be able to make in one click is a colour that already belongs
 * to this site. The free picker beside it exists so the palette is a shortcut
 * and not a cage — a campaign partner's brand colour is a legitimate need.
 *
 * Nothing here is a style rule: each entry is six hex digits, validated by the
 * same `HEX_COLOR` regex the schema, the service and the renderer apply.
 */
const PROMO_SWATCHES: ReadonlyArray<{ hex: string; name: string }> = [
  { hex: '#D4A757', name: 'NFR gold' },
  { hex: '#8B5E3C', name: 'Saddle brown' },
  { hex: '#0F1115', name: 'Ink' },
  { hex: '#1E293B', name: 'Navy' },
  { hex: '#3F3F46', name: 'Slate' },
  { hex: '#7F1D1D', name: 'Deep red' },
  { hex: '#14532D', name: 'Forest' },
  { hex: '#1E3A8A', name: 'Royal blue' },
  { hex: '#581C87', name: 'Plum' },
  { hex: '#B45309', name: 'Amber' },
  { hex: '#F7F3EA', name: 'Sand' },
  { hex: '#FFFFFF', name: 'White' },
];

/**
 * One colour control: swatches, a native picker, a hex box and a clear button.
 *
 * THE VALUE IS ALWAYS SIX HEX DIGITS OR ABSENT. The text box accepts partial
 * input while typing — an operator types `#D4A7` on the way to `#D4A757` — but
 * only commits a complete, valid colour; anything else leaves the stored value
 * untouched, so a half-typed colour can never be saved. Clearing the field
 * deletes the key rather than storing `''`, which is what makes "no custom
 * colour, use the preset" a real state instead of an empty string.
 */
const PromoColorField: React.FC<{
  id: string;
  label: string;
  value: string | undefined;
  disabled: boolean;
  /** Shown as the swatch outline when nothing is chosen. */
  fallback?: string;
  onChange: (hex: string | undefined) => void;
}> = ({ id, label, value, disabled, fallback = '#D4A757', onChange }) => {
  const current = value ?? '';
  const valid = /^#[0-9a-fA-F]{6}$/.test(current);
  const [text, setText] = useState(current);

  // Keep the text box in step when the value changes from a swatch click.
  useEffect(() => { setText(value ?? ''); }, [value]);

  const commit = (raw: string) => {
    setText(raw);
    const v = raw.trim();
    if (v === '') { onChange(undefined); return; }
    if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase());
  };

  return (
    <div>
      <span className={lbl} id={`${id}-label`}>{label}</span>
      <div className="mt-1 flex flex-wrap items-center gap-1" role="group" aria-labelledby={`${id}-label`}>
        {PROMO_SWATCHES.map((s) => (
          <button
            key={s.hex}
            type="button"
            disabled={disabled}
            title={`${s.name} (${s.hex})`}
            aria-label={`${label}: ${s.name}`}
            aria-pressed={valid && current.toUpperCase() === s.hex.toUpperCase()}
            onClick={() => onChange(s.hex)}
            className={`h-6 w-6 rounded-sm border transition-transform hover:scale-110 disabled:opacity-40 ${
              valid && current.toUpperCase() === s.hex.toUpperCase()
                ? 'border-stone-900 ring-2 ring-stone-900/30'
                : 'border-stone-300'
            }`}
            style={{ backgroundColor: s.hex }}
          />
        ))}
        {/* The free picker, for a colour the palette does not carry. */}
        <input
          id={id}
          type="color"
          disabled={disabled}
          aria-label={`${label}: custom colour`}
          value={valid ? current : fallback}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-6 w-8 cursor-pointer rounded-sm border border-stone-300 bg-white p-0.5 disabled:opacity-40"
        />
        <input
          type="text"
          disabled={disabled}
          aria-label={`${label}: hex value`}
          value={text}
          placeholder="#D4A757"
          spellCheck={false}
          onChange={(e) => commit(e.target.value)}
          className="w-24 rounded border border-stone-200 bg-white p-1 font-mono text-[11px] uppercase"
        />
        {value !== undefined && !disabled && (
          <button type="button" className="text-[11px] text-stone-600 hover:underline"
            onClick={() => onChange(undefined)}>
            Default
          </button>
        )}
      </div>
    </div>
  );
};

const PromoBannerFields: React.FC<{
  promo: PromoBannerBlock;
  disabled: boolean;
  onChange: (promo: PromoBannerBlock) => void;
}> = ({ promo, disabled, onChange }) => {
  const set = <K extends keyof PromoBannerBlock>(key: K, value: PromoBannerBlock[K]) =>
    onChange({ ...promo, [key]: value });

  /** Blank optional strings are removed, so an unused field stores no key. */
  const setText = (key: 'eyebrow' | 'highlight' | 'description' | 'note' | 'ctaNote', raw: string) => {
    const next = { ...promo } as PromoBannerBlock;
    if (raw.trim()) (next as Record<string, unknown>)[key] = raw;
    else delete (next as Record<string, unknown>)[key];
    onChange(next);
  };

  const highlights = promo.highlights ?? [];
  const setHighlights = (list: string[]) => {
    const next = { ...promo } as PromoBannerBlock;
    const kept = list.filter((v) => v.trim().length > 0);
    if (kept.length) next.highlights = kept; else delete (next as Record<string, unknown>).highlights;
    onChange(next);
  };

  /**
   * MON-04 — the button ROW.
   *
   * Reading through `promoCtas` means the form shows a banner saved before
   * MON-04 (one button in the legacy `cta` field) exactly as it shows a new
   * one, and WRITING always goes to `ctas`. The legacy key is deleted on the
   * first write so a block never carries both and the two can never disagree.
   */
  const buttons: PromoCta[] = (promo.ctas && promo.ctas.length > 0)
    ? promo.ctas
    : promo.cta ? [promo.cta as PromoCta] : [];

  const writeButtons = (list: PromoCta[]) => {
    const next = { ...promo } as PromoBannerBlock;
    delete (next as Record<string, unknown>).cta;
    if (list.length) next.ctas = list;
    else delete (next as Record<string, unknown>).ctas;
    onChange(next);
  };

  const patchButton = (i: number, patch: Partial<PromoCta>) =>
    writeButtons(buttons.map((b, j) => (j === i ? { ...b, ...patch } : b)));

  /** Deleting the key, not storing `''` — an unused option stores nothing. */
  const patchButtonKey = (i: number, key: keyof PromoCta, raw: string | undefined) =>
    writeButtons(buttons.map((b, j) => {
      if (j !== i) return b;
      const copy = { ...b } as Record<string, unknown>;
      if (raw === undefined || raw === '') delete copy[key as string];
      else copy[key as string] = raw;
      return copy as PromoCta;
    }));

  const moveButton = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= buttons.length) return;
    const next = [...buttons];
    [next[i], next[j]] = [next[j], next[i]];
    writeButtons(next);
  };

  /** Appearance keys are hex-or-absent, never an empty string. */
  const setHex = (key: 'surfaceColor' | 'surfaceColor2' | 'accentColor', hex: string | undefined) => {
    const next = { ...promo } as PromoBannerBlock;
    if (hex) (next as Record<string, unknown>)[key] = hex;
    else delete (next as Record<string, unknown>)[key];
    onChange(next);
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={lbl} htmlFor="promo-eyebrow">Eyebrow / date line (optional)</label>
          <input id="promo-eyebrow" className={inp} disabled={disabled} value={promo.eyebrow ?? ''}
            onChange={(e) => setText('eyebrow', e.target.value)} />
        </div>
        <div>
          <label className={lbl} htmlFor="promo-highlight">Highlighted headline fragment (optional)</label>
          <input id="promo-highlight" className={inp} disabled={disabled} value={promo.highlight ?? ''}
            onChange={(e) => setText('highlight', e.target.value)} />
          <p className="mt-1 text-[10px] text-stone-400">Drawn in gold after the headline, in the same heading.</p>
        </div>
      </div>

      <div>
        <label className={lbl} htmlFor="promo-headline">Headline</label>
        <input id="promo-headline" className={inp} disabled={disabled} value={promo.headline}
          onChange={(e) => set('headline', e.target.value)} />
        <p className="mt-1 text-[10px] text-stone-400">
          Required. Rendered as an H2, so the banner never adds a second H1 to a page.
        </p>
      </div>

      <div>
        <label className={lbl} htmlFor="promo-description">Supporting description (optional)</label>
        <textarea id="promo-description" rows={2} className={`${inp} resize-y`} disabled={disabled}
          value={promo.description ?? ''} onChange={(e) => setText('description', e.target.value)} />
      </div>

      {/* Feature highlights — up to four, add / edit / remove. */}
      <div className="space-y-1.5">
        <span className={lbl}>Feature highlights (optional, up to {MAX_PROMO_HIGHLIGHTS})</span>
        {highlights.map((h, i) => (
          <div key={i} className="flex items-center gap-2">
            <input
              className={inp}
              disabled={disabled}
              value={h}
              aria-label={`Highlight ${i + 1}`}
              onChange={(e) => setHighlights(highlights.map((v, j) => (j === i ? e.target.value : v)))}
            />
            {!disabled && (
              <button type="button" className="text-[11px] text-rose-600 hover:underline"
                onClick={() => setHighlights(highlights.filter((_, j) => j !== i))}>
                Remove
              </button>
            )}
          </div>
        ))}
        {!disabled && highlights.length < MAX_PROMO_HIGHLIGHTS && (
          <button type="button" className={`${btn} border border-stone-300 text-stone-700`}
            onClick={() => onChange({ ...promo, highlights: [...highlights, ''] })}>
            Add a highlight
          </button>
        )}
      </div>

      <div>
        <label className={lbl} htmlFor="promo-note">Disclosure / supporting note (optional)</label>
        <input id="promo-note" className={inp} disabled={disabled} value={promo.note ?? ''}
          onChange={(e) => setText('note', e.target.value)} />
        <p className="mt-1 text-[10px] text-stone-400">
          Use this for a visible affiliate or sponsorship disclosure. Nothing is added automatically.
        </p>
      </div>

      {/* Action — MON-04: one to three conversion buttons. */}
      <div className="rounded border border-stone-200 bg-stone-50/60 p-2.5 space-y-3">
        <div className="flex items-center justify-between">
          <span className={lbl}>Conversion buttons ({buttons.length}/{MAX_PROMO_CTAS})</span>
          {!disabled && buttons.length < MAX_PROMO_CTAS && (
            <button type="button" className="text-[11px] text-stone-700 hover:underline"
              onClick={() => writeButtons([...buttons, { label: '', href: '' }])}>
              Add a button
            </button>
          )}
        </div>

        {buttons.length === 0 && (
          <p className="text-[11px] text-stone-500 italic">
            No buttons. An announcement without an action is still a valid banner.
          </p>
        )}

        {buttons.map((cta, i) => (
          <div key={i} className="rounded border border-stone-200 bg-white p-2.5 space-y-3">
            <div className="flex items-center gap-1">
              <span className="mr-auto text-[11px] font-semibold text-stone-700">
                Button {i + 1}{i === 0 && buttons.length > 1 ? ' · primary' : ''}
              </span>
              <button type="button" disabled={disabled || i === 0} aria-label={`Move button ${i + 1} up`}
                className="px-1.5 py-0.5 text-[11px] border border-stone-200 rounded disabled:opacity-40"
                onClick={() => moveButton(i, -1)}>↑</button>
              <button type="button" disabled={disabled || i === buttons.length - 1} aria-label={`Move button ${i + 1} down`}
                className="px-1.5 py-0.5 text-[11px] border border-stone-200 rounded disabled:opacity-40"
                onClick={() => moveButton(i, 1)}>↓</button>
              {!disabled && (
                <button type="button" className="px-2 py-0.5 text-[11px] text-rose-600 hover:underline"
                  onClick={() => writeButtons(buttons.filter((_, j) => j !== i))}>
                  Remove
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={lbl} htmlFor={`promo-cta-${i}-label`}>Button label</label>
                <input id={`promo-cta-${i}-label`} className={inp} disabled={disabled} value={cta.label}
                  onChange={(e) => patchButton(i, { label: e.target.value })} />
              </div>
              <div>
                <label className={lbl} htmlFor={`promo-cta-${i}-href`}>Destination URL</label>
                <input id={`promo-cta-${i}-href`} className={inp} disabled={disabled} value={cta.href}
                  placeholder="https://… or /path/"
                  onChange={(e) => patchButton(i, { href: e.target.value })} />
                <p className="mt-1 text-[10px] text-stone-400">
                  {/*
                    §6 — affiliate tracking parameters are PRESERVED. The URL is
                    stored and rendered exactly as entered (query string
                    included); only the scheme is constrained.
                  */}
                  Exactly where the button goes. Tracking parameters are kept as typed. Must be an https:// address, an internal /path/ or a #fragment.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-3">
              <div>
                <label className={lbl} htmlFor={`promo-cta-${i}-style`}>Style</label>
                <select id={`promo-cta-${i}-style`} className={inp} disabled={disabled} value={cta.style ?? 'primary'}
                  onChange={(e) => patchButton(i, { style: e.target.value as PromoCta['style'] })}>
                  {CTA_STYLES.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
                <p className="mt-1 text-[10px] text-stone-400">Ignored when a custom colour is set below.</p>
              </div>
              <div>
                <label className={lbl} htmlFor={`promo-cta-${i}-icon`}>Icon</label>
                <select id={`promo-cta-${i}-icon`} className={inp} disabled={disabled} value={cta.icon ?? ''}
                  onChange={(e) => patchButtonKey(i, 'icon', e.target.value || undefined)}>
                  <option value="">None</option>
                  {CTA_ICONS.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className={lbl} htmlFor={`promo-cta-${i}-rel`}>Link relationship</label>
                <select id={`promo-cta-${i}-rel`} className={inp} disabled={disabled} value={cta.rel ?? 'normal'}
                  onChange={(e) => patchButton(i, { rel: e.target.value as PromoCta['rel'] })}>
                  {CTA_RELS.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
                <p className="mt-1 text-[10px] text-stone-400">Editorial links stay <span className="font-mono">normal</span>.</p>
              </div>
              <div className="flex items-end">
                <label className="flex items-center gap-2 text-xs text-stone-700">
                  <input type="checkbox" className="rounded border-stone-300" disabled={disabled}
                    checked={!!cta.newTab} onChange={(e) => patchButton(i, { newTab: e.target.checked })} />
                  Open in a new tab
                </label>
              </div>
            </div>

            {/* MON-04 — per-button colour. */}
            <div className="grid gap-3 sm:grid-cols-2">
              <PromoColorField
                id={`promo-cta-${i}-bg`}
                label="Button colour"
                value={cta.bg}
                disabled={disabled}
                fallback="#D4A757"
                onChange={(hex) => patchButtonKey(i, 'bg', hex)}
              />
              <PromoColorField
                id={`promo-cta-${i}-fg`}
                label="Label colour"
                value={cta.fg}
                disabled={disabled}
                fallback="#0F1115"
                onChange={(hex) => patchButtonKey(i, 'fg', hex)}
              />
            </div>
            {(cta.bg || cta.fg) && (
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-stone-500">Preview:</span>
                <span
                  className="inline-flex items-center rounded-sm px-4 py-2 text-sm font-sans font-semibold tracking-wide"
                  style={{ backgroundColor: cta.bg ?? '#D4A757', color: cta.fg ?? '#0F1115' }}
                >
                  {cta.label.trim() || 'Button label'}
                </span>
              </div>
            )}

            {(!cta.label.trim() || !cta.href.trim()) && (
              <p className="text-[10px] text-amber-600">
                {!cta.label.trim() && !cta.href.trim()
                  ? 'Empty — this slot is dropped when you save. Fill in both fields to keep it.'
                  : !cta.href.trim()
                    ? 'A destination URL is required before this banner can be saved.'
                    : 'A label is required before this banner can be saved.'}
              </p>
            )}
          </div>
        ))}

        {buttons.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={lbl} htmlFor="promo-cta-note">Text below the buttons (optional)</label>
              <input id="promo-cta-note" className={inp} disabled={disabled} value={promo.ctaNote ?? ''}
                onChange={(e) => setText('ctaNote', e.target.value)} />
            </div>
            <div>
              <label className={lbl} htmlFor="promo-cta-anim">Button animation</label>
              <select id="promo-cta-anim" className={inp} disabled={disabled}
                value={promo.buttonAnimation ?? 'none'}
                onChange={(e) => set('buttonAnimation', e.target.value as PromoBannerBlock['buttonAnimation'])}>
                {PROMO_BUTTON_ANIMATIONS.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
              <p className="mt-1 text-[10px] text-stone-400">
                Applies to every button in the row. All motion is switched off automatically for visitors who ask their system to reduce motion.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Layout and appearance — closed vocabularies only. */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div>
          <label className={lbl} htmlFor="promo-size">Size</label>
          <select id="promo-size" className={inp} disabled={disabled} value={promo.size ?? 'standard'}
            onChange={(e) => set('size', e.target.value as PromoBannerBlock['size'])}>
            {PROMO_SIZES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        <div>
          <label className={lbl} htmlFor="promo-width">Width</label>
          <select id="promo-width" className={inp} disabled={disabled} value={promo.width ?? 'contained'}
            onChange={(e) => set('width', e.target.value as PromoBannerBlock['width'])}>
            {PROMO_WIDTHS.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        <div>
          <label className={lbl} htmlFor="promo-surface">Surface</label>
          <select id="promo-surface" className={inp} disabled={disabled} value={promo.surface ?? 'ink'}
            onChange={(e) => set('surface', e.target.value as PromoBannerBlock['surface'])}>
            {PROMO_SURFACES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        <div>
          <label className={lbl} htmlFor="promo-accent">Accent</label>
          <select id="promo-accent" className={inp} disabled={disabled} value={promo.accent ?? 'left'}
            onChange={(e) => set('accent', e.target.value as PromoBannerBlock['accent'])}>
            {PROMO_ACCENTS.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
        <div>
          <label className={lbl} htmlFor="promo-align">Text alignment</label>
          <select id="promo-align" className={inp} disabled={disabled} value={promo.align ?? 'left'}
            onChange={(e) => set('align', e.target.value as PromoBannerBlock['align'])}>
            {PROMO_ALIGNMENTS.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
      </div>
      <p className="text-[10px] text-stone-500">
        The four surfaces are the ones the site already paints, so the banner is correct in both the light and dark public themes. Preview the draft to see it on the real page background.
      </p>

      {/* MON-04 — the custom banner colour, gradient and accent. */}
      <div className="rounded border border-stone-200 bg-stone-50/60 p-2.5 space-y-3">
        <span className={lbl}>Banner colour (optional)</span>
        <p className="text-[10px] text-stone-500">
          Leave these on <span className="font-mono">Default</span> to keep the preset surface above, which is the
          only option that follows the visitor&rsquo;s light or dark theme automatically. A custom colour is painted
          exactly as chosen in both themes, so pick the text shade to match it.
        </p>

        <PromoColorField
          id="promo-surface-color"
          label="Background colour"
          value={promo.surfaceColor}
          disabled={disabled}
          fallback="#0F1115"
          onChange={(hex) => setHex('surfaceColor', hex)}
        />

        {promo.surfaceColor && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={lbl} htmlFor="promo-gradient">Gradient</label>
                <select id="promo-gradient" className={inp} disabled={disabled}
                  value={promo.gradient ?? 'none'}
                  onChange={(e) => set('gradient', e.target.value as PromoBannerBlock['gradient'])}>
                  {PROMO_GRADIENTS.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
                <p className="mt-1 text-[10px] text-stone-400">A gradient needs both colours. With one, the banner stays a flat fill.</p>
              </div>
              <div>
                <label className={lbl} htmlFor="promo-ink">Text shade on this colour</label>
                <select id="promo-ink" className={inp} disabled={disabled}
                  value={promo.ink ?? 'light'}
                  onChange={(e) => set('ink', e.target.value as PromoBannerBlock['ink'])}>
                  {PROMO_INK_MODES.map((v) => (
                    <option key={v} value={v}>{v === 'light' ? 'light copy (for a dark banner)' : 'dark copy (for a light banner)'}</option>
                  ))}
                </select>
              </div>
            </div>

            {promo.gradient && promo.gradient !== 'none' && (
              <PromoColorField
                id="promo-surface-color-2"
                label="Second gradient colour"
                value={promo.surfaceColor2}
                disabled={disabled}
                fallback="#1E293B"
                onChange={(hex) => setHex('surfaceColor2', hex)}
              />
            )}
          </>
        )}

        <PromoColorField
          id="promo-accent-color"
          label="Accent colour (border, eyebrow, highlighted headline)"
          value={promo.accentColor}
          disabled={disabled}
          fallback="#D4A757"
          onChange={(hex) => setHex('accentColor', hex)}
        />

        {/* A live swatch of the band itself, so the choice is judged as a band. */}
        {(promo.surfaceColor || promo.accentColor) && (
          <div
            className={`rounded-sm border border-stone-300 px-3 py-3 ${
              promo.surfaceColor ? ((promo.ink ?? 'light') === 'light' ? 'text-white' : 'text-[#0F1115]') : ''
            }`}
            style={{
              ...(promo.surfaceColor && promo.gradient && promo.gradient !== 'none' && promo.surfaceColor2
                ? {
                  backgroundImage: `linear-gradient(${
                    promo.gradient === 'to-right' ? 'to right'
                      : promo.gradient === 'to-bottom' ? 'to bottom' : 'to bottom right'
                  }, ${promo.surfaceColor}, ${promo.surfaceColor2})`,
                }
                : promo.surfaceColor ? { backgroundColor: promo.surfaceColor } : {}),
              borderLeft: `4px solid ${promo.accentColor ?? '#D4A757'}`,
            }}
          >
            <span className="block text-[10px] font-semibold uppercase tracking-[0.18em]"
              style={{ color: promo.accentColor ?? '#D4A757' }}>
              {promo.eyebrow?.trim() || 'Eyebrow'}
            </span>
            <span className="block font-serif text-base font-bold">
              {promo.headline?.trim() || 'Headline'}{' '}
              {promo.highlight?.trim() && (
                <span style={{ color: promo.accentColor ?? '#D4A757' }}>{promo.highlight.trim()}</span>
              )}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
