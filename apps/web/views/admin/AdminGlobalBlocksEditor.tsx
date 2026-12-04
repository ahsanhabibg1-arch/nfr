'use client';

import React, { useCallback, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AdminModal } from '@/components/admin/AdminModal';
import type { GlobalBlockRow, GlobalBlockUsage } from '@/lib/cms/globalBlockService';
import { placementDisplay } from '@/lib/cms/globalBlockContent';
import { findPromoBanner, stripBlankPromoCtas } from '@/lib/content/promoBannerSchema';
import type { LinkTargetGroup } from '@/lib/cms/linkTargets';
import {
  createGlobalBlockAction, saveGlobalBlockDraftAction, publishGlobalBlockAction,
  duplicateGlobalBlockAction, deleteGlobalBlockAction, toggleGlobalBlockAction,
  archiveGlobalBlockAction, globalBlockUsageAction,
} from '@/app/admin/global-block-actions';
import { GlobalBlockPreview } from './GlobalBlockPreview';
import {
  GlobalBlockWorkspace, emptyGlobalBlockForm, type GlobalBlockFormState,
} from './GlobalBlockWorkspace';

/**
 * GB-02.08 / MON-01-PRO — the Global Blocks module.
 *
 * It is the SAME module in the SAME tab (Website & Navigation → Global Blocks),
 * using the same list, the same server actions and the same draft/published
 * semantics as before. What MON-01-PRO changed is the EDITOR: the long
 * single-scroll dialog became `GlobalBlockWorkspace`, a large three-column
 * workspace with eight named configuration groups and a live preview.
 *
 * SO THIS FILE IS NOW THE LIST AND THE ACTIONS, and nothing else. The form
 * state, every control and the preview live in the workspace; this holds the
 * table, the Usage and Preview dialogs, and the six server actions. Splitting
 * them is what let the editor grow a navigation column without this file
 * reaching two thousand lines — and it means the list's behaviour is untouched
 * by the editor rewrite.
 */

const btn = 'px-3 py-1.5 text-xs font-semibold rounded disabled:opacity-50';
const lbl = 'block text-[10px] font-mono uppercase text-stone-500 mb-1';

interface Props {
  blocks: GlobalBlockRow[];
  canManage: boolean;
  /**
   * The real public routes a `site-promo` placement may be restricted to. The
   * SAME catalogue the navigation editor picks from, so a promotional placement
   * cannot be pinned to a path that does not exist.
   */
  linkTargets?: LinkTargetGroup[];
}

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
   * The same result, reported inside the editor's own action bar.
   *
   * `notice` above renders in the page body, which is behind the modal
   * backdrop on a page the modal has stopped from scrolling. An error here
   * stays until the next attempt: something that explains why the work in front
   * of you was rejected must not time out while you are reading it.
   */
  const [editorNotice, setEditorNotice] = useState<{ text: string; kind: 'ok' | 'error' } | null>(null);
  const report = (text: string, kind: 'ok' | 'error' = 'ok') => {
    flash(text, kind);
    setEditorNotice({ text, kind });
  };

  const [modal, setModal] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<GlobalBlockFormState>(emptyGlobalBlockForm);
  /** The snapshot the dialog opened with, for the unsaved-changes indicator. */
  const [initialForm, setInitialForm] = useState<GlobalBlockFormState>(emptyGlobalBlockForm);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [usage, setUsage] = useState<{ id: string; data: GlobalBlockUsage } | null>(null);

  const editing = useMemo(() => blocks.find((b) => b.id === editId) ?? null, [blocks, editId]);
  const previewing = useMemo(() => blocks.find((b) => b.id === previewId) ?? null, [blocks, previewId]);

  const openNew = () => {
    setEditId(null);
    setForm(emptyGlobalBlockForm);
    setInitialForm(emptyGlobalBlockForm);
    setEditorNotice(null);
    setModal(true);
  };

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
    const next: GlobalBlockFormState = {
      internalName: r.internalName,
      type: r.type,
      /*
        A promotional block opens in the banner groups and a rich block opens in
        the rich editor, decided from the stored body rather than from a flag —
        so there is nothing to keep in step and no way for the two to disagree.
      */
      body: r.draftBody as GlobalBlockFormState['body'],
      promo: findPromoBanner(r.draftBody),
      placementRules: r.draftPlacements,
      mediaUrl: r.mediaUrl ?? '',
      mediaAlt: r.mediaAlt ?? '',
      priority: r.priority,
      startsAt: r.startsAt?.slice(0, 16) ?? '',
      endsAt: r.endsAt?.slice(0, 16) ?? '',
    };
    setEditId(r.id);
    setEditorNotice(null);
    setForm(next);
    setInitialForm(next);
    setModal(true);
  };

  const payload = useCallback(() => ({
    internalName: form.internalName,
    type: form.type,
    /**
     * An untouched button slot is not sent.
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
    /*
      The saved state becomes the new baseline, so the unsaved-changes indicator
      clears on success and stays lit on failure — which is the one thing it has
      to get right.
    */
    setInitialForm(form);
    report('Draft saved. The published block is unchanged until you press Publish.');
    router.refresh();
  });

  const publish = (id: string) => {
    if (!window.confirm('Publish this block? Its content and placements go live immediately.')) return;
    startTransition(async () => {
      const r = await publishGlobalBlockAction(id);
      report(
        r.ok ? 'Published. Every placement and article reference now shows this version.' : r.error || 'Could not publish.',
        r.ok ? 'ok' : 'error',
      );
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
            Reusable content, promotional campaign banners and call-to-action buttons. Create once, publish,
            then assign to pages or insert into an article.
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
                  from an ordinary message strip in the list.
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
                        {/*
                          MON-01-PRO §11 — the human name, with the stored key
                          beside it. The key is still shown because an operator
                          who has been told "it needs site-promo" has to be able
                          to recognise it; the name is shown first because
                          `subcategory-bottom` is not a place anyone can picture.
                        */}
                        {placementDisplay(p.placement)}
                        <span className="font-mono text-stone-400"> {p.placement}</span>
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
                        {placementDisplay(p.placement)}
                        {' '}<span className="font-mono text-stone-400">{p.placement}</span>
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
                Permanent deletion is refused while an article references this block. Remove the references, or
                archive the block instead — archiving keeps it off the public site and preserves the references.
              </p>
            )}
          </div>
        </AdminModal>
      )}

      {/* ── Saved-draft preview (the pre-existing workflow) ──── */}
      {previewing && (
        <AdminModal isOpen onClose={() => setPreviewId(null)} title={`Preview — ${previewing.internalName}`} maxWidth="3xl">
          <GlobalBlockPreview block={previewing} />
        </AdminModal>
      )}

      {/* ── Editor workspace ─────────────────────────────────── */}
      {modal && (
        <GlobalBlockWorkspace
          form={form}
          setForm={setForm}
          initial={initialForm}
          editing={editing}
          canManage={canManage}
          linkTargets={linkTargets}
          busy={isPending}
          notice={editorNotice}
          onClose={() => setModal(false)}
          onSaveDraft={saveDraft}
          onPublish={() => { if (editId) publish(editId); }}
          onPreviewSaved={() => { if (editId) setPreviewId(editId); }}
        />
      )}
    </div>
  );
};
