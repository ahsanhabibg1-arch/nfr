'use client';

import React, { useCallback, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AdminModal } from '@/components/admin/AdminModal';
import { RichTextBodyEditor } from '@/components/admin/editor/RichTextBodyEditor';
import { MediaField } from '@/components/admin/editor/MediaField';
import type { ContentBlock } from '@/types';
import type { GlobalBlockRow, GlobalBlockUsage } from '@/lib/cms/globalBlockService';
import {
  ALLOWED_PLACEMENTS, PLACEMENT_TARGETS, placementAcceptsTargets,
  type PlacementRule, type TargetEntityType,
} from '@/lib/cms/globalBlockContent';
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

interface Props { blocks: GlobalBlockRow[]; canManage: boolean; }

type FormState = {
  internalName: string;
  type: 'MESSAGE' | 'CTA' | 'FEATURED_STORY';
  body: ContentBlock[];
  placementRules: PlacementRule[];
  mediaUrl: string;
  mediaAlt: string;
  priority: number;
  startsAt: string;
  endsAt: string;
};

const empty: FormState = {
  internalName: '', type: 'MESSAGE', body: [], placementRules: [],
  mediaUrl: '', mediaAlt: '', priority: 0, startsAt: '', endsAt: '',
};

const STATUS_STYLE: Record<string, string> = {
  published: 'bg-emerald-100 text-emerald-800',
  draft: 'bg-amber-100 text-amber-800',
  archived: 'bg-stone-200 text-stone-600',
};

export const AdminGlobalBlocksEditor: React.FC<Props> = ({ blocks, canManage }) => {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [notice, setNotice] = useState<{ text: string; kind: 'ok' | 'error' } | null>(null);
  const flash = (text: string, kind: 'ok' | 'error' = 'ok') => {
    setNotice({ text, kind });
    setTimeout(() => setNotice(null), 8000);
  };

  const [modal, setModal] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(empty);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ id: string; data: GlobalBlockUsage } | null>(null);

  const editing = useMemo(() => blocks.find((b) => b.id === editId) ?? null, [blocks, editId]);
  const previewing = useMemo(() => blocks.find((b) => b.id === previewId) ?? null, [blocks, previewId]);

  const openNew = () => { setEditId(null); setForm(empty); setModal(true); };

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
    setForm({
      internalName: r.internalName,
      type: r.type,
      body: r.draftBody as ContentBlock[],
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
    body: form.body,
    placementRules: form.placementRules,
    mediaUrl: form.mediaUrl || null,
    mediaAlt: form.mediaAlt || null,
    priority: form.priority,
    startsAt: form.startsAt ? new Date(form.startsAt).toISOString() : null,
    endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : null,
  }), [form]);

  const saveDraft = () => startTransition(async () => {
    const r = editId
      ? await saveGlobalBlockDraftAction(editId, payload())
      : await createGlobalBlockAction(payload());
    if (!r.ok) { flash(r.error || 'Could not save the draft.', 'error'); return; }
    if (!editId && 'id' in r && typeof r.id === 'string') setEditId(r.id);
    flash('Draft saved. The published block is unchanged until you press Publish.');
    router.refresh();
  });

  const publish = (id: string) => {
    if (!window.confirm('Publish this block? Its content and placements go live immediately.')) return;
    startTransition(async () => {
      const r = await publishGlobalBlockAction(id);
      flash(r.ok ? 'Published. Every placement and article reference now shows this version.' : r.error || 'Could not publish.', r.ok ? 'ok' : 'error');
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
                <td className="px-3 py-2 font-mono text-[10px] text-stone-500">{b.publishedType}</td>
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
                  <label className={lbl} htmlFor="gb-type">Presentation</label>
                  <select id="gb-type" className={inp} value={form.type}
                    onChange={(e) => setForm({ ...form, type: e.target.value as FormState['type'] })}>
                    <option value="MESSAGE">Message strip (light)</option>
                    <option value="CTA">Call-to-action band (dark)</option>
                    <option value="FEATURED_STORY">Featured plate (with image)</option>
                  </select>
                </div>
              </div>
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
              {form.type === 'FEATURED_STORY' && (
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
              <p className="text-[10px] text-stone-500">
                The same editor the Article Editor uses. Use <span className="font-mono">Insert → Call-to-action buttons</span> (or type <span className="font-mono">/cta</span>) to add a row of buttons anywhere in the content. Headings start at H2 — a reusable block never adds a second H1 to a page.
              </p>
              <RichTextBodyEditor
                blocks={form.body}
                onChange={(next) => setForm({ ...form, body: next })}
                disabled={!canManage}
              />
            </section>

            {/* 4 — Placements and targeting */}
            <section className="space-y-2">
              <h4 className={lbl}>3 · Placements &amp; targeting</h4>
              <PlacementRuleEditor
                rules={form.placementRules}
                onChange={(placementRules) => setForm({ ...form, placementRules })}
                disabled={!canManage}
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
                Scheduling and priority apply to the live block as soon as you save the draft. Content and placements wait for Publish.
              </p>
            </section>

            {/* 6 — Usage and publication */}
            {canManage && (
              <section className="flex flex-wrap items-center gap-3 border-t border-stone-200 pt-3">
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
}> = ({ rules, onChange, disabled = false }) => {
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
            <span className="font-mono text-[11px] font-semibold text-stone-800">{rule.placement}</span>
            {placementAcceptsTargets(rule.placement) ? (
              <select
                className="p-1 text-[11px] border border-stone-200 rounded bg-white"
                value={rule.mode}
                disabled={disabled}
                onChange={(e) => update(rule.placement, { mode: e.target.value as 'all' | 'specific' })}
                aria-label={`Targeting for ${rule.placement}`}
              >
                <option value="all">All pages of this type</option>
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
              onChange={(targets) => update(rule.placement, { targets })}
            />
          )}
        </div>
      ))}

      {!disabled && available.length > 0 && (
        <div className="flex items-center gap-2">
          <select className={`${inp} max-w-xs`} value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="Add a placement">
            <option value="">Add a placement…</option>
            {available.map((p) => <option key={p} value={p}>{p}</option>)}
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
  onChange: (targets: PlacementRule['targets']) => void;
}> = ({ placement, targets, disabled, onChange }) => {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PlacementTargetOption[]>([]);
  const [busy, setBusy] = useState(false);
  const entityType = (PLACEMENT_TARGETS[placement as PlacementRule['placement']] ?? [])[0] as TargetEntityType | undefined;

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
