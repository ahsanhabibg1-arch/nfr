'use client';

import React, { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AdminModal } from '../../components/admin/AdminModal';
import type { NavItemRow } from '../../lib/cms/navigationService';
import type { NavLocation } from '../../lib/cms/navTypes';
import { CANONICAL } from '../../lib/cms/navCanonical';
import type { LinkTargetGroup } from '../../lib/cms/linkTargets';
import { InfoPageCreateForm } from '../../components/admin/InfoPageCreateForm';
import {
  createNavItemAction, updateNavItemAction, deleteNavItemAction,
  setNavVisibleAction, restoreCanonicalNavAction,
} from '../../app/admin/navigation-actions';

const LOCATION_LABELS: Record<NavLocation, string> = {
  header: 'Header — Primary Navigation',
  'footer-sections': 'Footer — Editorial Sections',
  'footer-academy': 'Footer — Spectator Academy',
  'quick-access': 'Homepage — Quick Access',
};
const LOCATIONS: NavLocation[] = ['header', 'footer-sections', 'footer-academy', 'quick-access'];
const inp = 'w-full p-2 bg-stone-50 border border-stone-200 rounded-xs';
const lbl = 'block text-[10px] font-mono uppercase text-stone-500 mb-1';

interface Props {
  items: NavItemRow[];
  canManage: boolean;
  /** Every page a link can point at, grouped — see `lib/cms/linkTargets.ts`. */
  linkTargets?: LinkTargetGroup[];
  /** Whether this user may create an Info & Legal page from inside the picker. */
  canCreatePage?: boolean;
  /**
   * A menu to scroll to and ring on arrival, set when the Page Builder sent
   * the operator here from a block whose links live in that menu. Without it
   * the jump lands at the top of four stacked tables and the operator is back
   * to hunting for the right one.
   */
  focusLocation?: string | null;
}

export const AdminWebsiteNavPage: React.FC<Props> = ({ items, canManage, linkTargets = [], canCreatePage = false, focusLocation = null }) => {
  const focusRef = React.useRef<HTMLElement | null>(null);
  React.useEffect(() => {
    if (focusLocation) focusRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusLocation]);
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const flash = (m: string) => { setNotice(m); setTimeout(() => setNotice(null), 6000); };
  const run = (p: Promise<{ ok: boolean; error?: string }>, okMsg: string) =>
    startTransition(async () => { const r = await p; flash(r.ok ? okMsg : r.error || 'Error'); if (r.ok) router.refresh(); });

  const [modal, setModal] = useState(false);
  /**
   * The nested "create a page" step.
   *
   * It is a SEPARATE modal rather than a panel inside the link form, because
   * the body editor needs the room and because the two have different save
   * buttons — one writes a page, the other writes a menu row, and putting
   * them in one dialog invites saving the wrong thing.
   */
  const [creatingPage, setCreatingPage] = useState(false);
  /** Slugs already taken, so the create form can refuse a clash up front. */
  const infoPageSlugs = linkTargets
    .find((g) => g.group === 'Info & Legal pages')?.targets
    .map((t) => t.url.replace(/^\/|\/$/g, '')) ?? [];
  /** Flat set of known paths — what makes "this URL exists" answerable. */
  const knownUrls = new Set(linkTargets.flatMap((g) => g.targets.map((t) => t.url)));
  const [editId, setEditId] = useState<string | null>(null);
  const [isSystem, setIsSystem] = useState(false);
  const [form, setForm] = useState<{ location: NavLocation; label: string; url: string; description: string; sortOrder: number; isExternal: boolean; visible: boolean }>({
    location: 'header', label: '', url: '', description: '', sortOrder: 99, isExternal: false, visible: true,
  });

  const openNew = (location: NavLocation) => { setEditId(null); setIsSystem(false); setForm({ location, label: '', url: '', description: '', sortOrder: 99, isExternal: false, visible: true }); setModal(true); };
  const openEdit = (r: NavItemRow) => { setEditId(r.id); setIsSystem(r.isSystem); setForm({ location: r.location as NavLocation, label: r.label, url: r.url, description: r.description ?? '', sortOrder: r.sortOrder, isExternal: r.isExternal, visible: r.visible }); setModal(true); };
  const save = () => startTransition(async () => {
    const r = editId ? await updateNavItemAction(editId, form) : await createNavItemAction(form);
    if (r.ok) { setModal(false); flash('Saved.'); router.refresh(); } else flash(r.error || 'Error');
  });

  return (
    <div className="space-y-6">
      {notice && <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xs">{notice}</div>}
      {!canManage && <div className="p-3 bg-stone-50 border border-stone-200 text-stone-600 text-xs rounded-xs">Read-only. Managing navigation requires the <code>navigation.manage</code> permission (Admin).</div>}

      {canManage && items.length === 0 && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-sm text-xs text-amber-900 space-y-2">
          <p>No navigation rows exist yet — the public site is currently rendering the built-in static menus. Import the canonical links into the database to start managing them.</p>
          <button onClick={() => run(restoreCanonicalNavAction(), 'Canonical links imported.')} disabled={isPending} className="px-3 py-1.5 bg-[#0F1115] text-[#D4A757] text-xs font-semibold rounded-xs disabled:opacity-50">Import canonical links</button>
        </div>
      )}

      {canManage && items.length > 0 && (
        <button onClick={() => run(restoreCanonicalNavAction(), 'Canonical links restored.')} disabled={isPending} className="text-xs text-[#8B5E3C] hover:underline">Restore canonical links</button>
      )}

      {LOCATIONS.map((loc) => {
        const group = items.filter((i) => i.location === loc).sort((a, b) => a.sortOrder - b.sortOrder);
        const focused = focusLocation === loc;
        return (
          <section
            key={loc}
            ref={focused ? focusRef : undefined}
            className={`space-y-2 ${focused ? 'rounded-sm ring-2 ring-[#D4A757] ring-offset-4' : ''}`}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700">{LOCATION_LABELS[loc]}</h3>
              {canManage && <button onClick={() => openNew(loc)} className="px-2.5 py-1 bg-[#0F1115] text-[#D4A757] text-[11px] font-semibold rounded-xs">+ Add</button>}
            </div>
            <div className="bg-white border border-stone-200 rounded-sm overflow-x-auto">
              <table className="w-full text-left text-xs font-sans">
                <thead><tr className="bg-stone-50 border-b border-stone-200 text-stone-600 uppercase text-[10px] tracking-wider"><th className="py-2 px-4">Order</th><th className="py-2 px-4">Label</th><th className="py-2 px-4">URL</th><th className="py-2 px-4">State</th><th className="py-2 px-4 text-right">Actions</th></tr></thead>
                <tbody className="divide-y divide-stone-100">
                  {/**
                    * EMPTY LOCATION — show WHAT the fallback renders, not just that one exists.
                    *
                    * "Static fallback in use for this menu" was true and unusable: it named a
                    * state without naming its contents, so an administrator looking for the
                    * homepage's Quick Access links found an empty table and concluded the CMS
                    * had nowhere to manage them. It did not — `quick-access` declared no
                    * canonical links, so Import created nothing and the five cards on the live
                    * homepage stayed compiled into the source.
                    *
                    * The links are listed here as they will be imported, so the screen agrees
                    * with the page, and Import is offered on the spot rather than in a control
                    * further up that reads as being about some other menu.
                    */}
                  {group.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-3 px-4 text-stone-500 bg-amber-50/40">
                        <p>
                          No database rows for this menu — the public site is rendering the{' '}
                          <strong className="font-semibold">built-in links below</strong>, which cannot be edited
                          until they are imported.
                        </p>
                        {canManage && (
                          <button
                            onClick={() => run(restoreCanonicalNavAction(), 'Canonical links imported.')}
                            disabled={isPending}
                            className="mt-2 px-2.5 py-1 bg-[#0F1115] text-[#D4A757] text-[11px] font-semibold rounded-xs disabled:opacity-50"
                          >
                            Import these links to edit them
                          </button>
                        )}
                      </td>
                    </tr>
                  )}
                  {group.length === 0 && CANONICAL[loc].map((link, i) => (
                    <tr key={`fallback-${loc}-${i}`} className="bg-stone-50/60 text-stone-500">
                      <td className="py-2 px-4 font-mono">{i + 1}</td>
                      <td className="py-2 px-4">
                        {link.label}
                        <span className="ml-2 text-[9px] font-mono text-stone-500 bg-stone-100 border border-stone-200 px-1 rounded">BUILT-IN</span>
                        {link.description && <span className="block text-[10px] text-stone-400">{link.description}</span>}
                      </td>
                      <td className="py-2 px-4 font-mono text-[11px] max-w-[280px] truncate">{link.url}</td>
                      <td className="py-2 px-4">Visible</td>
                      <td className="py-2 px-4 text-right text-stone-400">not editable yet</td>
                    </tr>
                  ))}
                  {group.map((r) => (
                    <tr key={r.id} className={`hover:bg-stone-50/60 ${!r.visible ? 'opacity-50' : ''}`}>
                      <td className="py-2 px-4 font-mono text-stone-500">{r.sortOrder}</td>
                      <td className="py-2 px-4 font-semibold text-stone-900">{r.label}{r.isSystem && <span className="ml-2 text-[9px] font-mono text-amber-700 bg-amber-50 border border-amber-200 px-1 rounded">CANONICAL</span>}{r.isExternal && <span className="ml-2 text-[9px] font-mono text-sky-700 bg-sky-50 border border-sky-200 px-1 rounded">EXTERNAL</span>}</td>
                      <td className="py-2 px-4 font-mono text-[11px] text-stone-500 max-w-[280px] truncate">{r.url}</td>
                      <td className="py-2 px-4">{r.visible ? <span className="text-emerald-700">Visible</span> : <span className="text-stone-400">Hidden</span>}</td>
                      <td className="py-2 px-4 text-right space-x-2 whitespace-nowrap">
                        {canManage ? <>
                          <button onClick={() => run(setNavVisibleAction(r.id, !r.visible), r.visible ? 'Hidden.' : 'Shown.')} className="text-stone-600 hover:underline">{r.visible ? 'Hide' : 'Show'}</button>
                          <button onClick={() => openEdit(r)} className="text-[#8B5E3C] hover:underline font-bold">Edit</button>
                          {r.isSystem ? <span className="text-stone-400" title="Canonical — cannot delete">locked</span> : <button onClick={() => run(deleteNavItemAction(r.id), 'Deleted.')} className="text-rose-600 hover:underline">Delete</button>}
                        </> : <span className="text-stone-400">read-only</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      <p className="text-[11px] text-stone-400">The five primary sections (/competition, /entertainment, /events-shopping, /plan-watch, /rodeo-events) and the seven discipline routes are canonical and are never renamed or removed here.</p>

      {modal && (
        <AdminModal isOpen onClose={() => setModal(false)} title={editId ? 'Edit Navigation Link' : 'Add Navigation Link'}
          footerActions={<div className="flex gap-2"><button onClick={() => setModal(false)} className="px-3 py-1.5 border border-stone-300 rounded-xs text-xs">Cancel</button><button onClick={save} disabled={isPending} className="px-3.5 py-1.5 bg-[#0F1115] text-[#D4A757] text-xs font-semibold rounded-xs disabled:opacity-50">Save</button></div>}>
          <div className="space-y-3 text-xs font-sans">
            {isSystem && <p className="p-2 bg-amber-50 border border-amber-200 text-amber-800 rounded-xs text-[11px]">This is a canonical link. Its URL and location are locked; you may edit its label, order and visibility.</p>}
            <div><label className={lbl}>Menu location</label>
              <select value={form.location} disabled={isSystem} onChange={(e) => setForm({ ...form, location: e.target.value as NavLocation })} className={`${inp} disabled:opacity-60`}>
                {LOCATIONS.map((l) => <option key={l} value={l}>{LOCATION_LABELS[l]}</option>)}
              </select>
            </div>
            <div><label className={lbl}>Label</label><input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} className={inp} /></div>
            {/*
              PICK THE PAGE, DON'T TYPE IT.

              This was free text with the format explained in its own label,
              which put the burden of knowing every route on the editor —
              including the flat `/subcategory/` URLs, the ones easiest to get
              a character wrong. A mistyped path is a live menu item that
              404s, and nothing here could tell the two apart.

              The field stays, because external links and anything unlisted
              still need it; the picker just fills it in correctly, and the
              note underneath says whether what is in the box is a page this
              site actually serves.
            */}
            {!isSystem && linkTargets.length > 0 && (
              <div>
                <div className="flex items-end justify-between gap-2 mb-1">
                  <label htmlFor="nav-page-picker" className={`${lbl} mb-0`}>Choose a page</label>
                  {canCreatePage && (
                    <button
                      type="button"
                      onClick={() => setCreatingPage(true)}
                      className="px-2 py-1 border border-stone-300 rounded-xs text-[11px] font-semibold hover:bg-stone-50"
                    >
                      + Create page
                    </button>
                  )}
                </div>
                <select
                  id="nav-page-picker"
                  value={knownUrls.has(form.url) ? form.url : ''}
                  onChange={(e) => { if (e.target.value) setForm({ ...form, url: e.target.value, isExternal: false }); }}
                  className={inp}
                >
                  <option value="">Pick a page…</option>
                  {linkTargets.map((g) => (
                    <optgroup key={g.group} label={g.group}>
                      {g.targets.map((t) => (
                        <option key={t.url} value={t.url}>{t.label} — {t.url}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label htmlFor="nav-url" className={lbl}>URL (internal path like /plan-watch/ or full https:// link)</label>
              <input id="nav-url" value={form.url} disabled={isSystem} onChange={(e) => setForm({ ...form, url: e.target.value })} className={`${inp} disabled:opacity-60`} />
              {form.url !== '' && !form.isExternal && !isSystem && (
                knownUrls.has(form.url)
                  ? <p className="mt-1 text-[11px] text-emerald-700">Links to a page on this site.</p>
                  : <p className="mt-1 text-[11px] text-amber-700">Not one of this site&rsquo;s known pages. Fine for an external link or a path added later — otherwise pick one above.</p>
              )}
            </div>
            {form.location === 'quick-access' && <div><label className={lbl}>Description (shown on the homepage card)</label><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className={inp} /></div>}
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2"><input type="checkbox" disabled={isSystem} checked={form.isExternal} onChange={(e) => setForm({ ...form, isExternal: e.target.checked })} /> External link</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={form.visible} onChange={(e) => setForm({ ...form, visible: e.target.checked })} /> Visible</label>
            </div>
            <div><label className={lbl}>Sort order</label><input type="number" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: Number(e.target.value) })} className="w-24 p-2 bg-stone-50 border border-stone-200 rounded-xs" /></div>
          </div>
        </AdminModal>
      )}

      {creatingPage && (
        <AdminModal
          isOpen
          onClose={() => setCreatingPage(false)}
          title="Create Info & Legal Page"
          maxWidth="3xl"
        >
          <InfoPageCreateForm
            takenSlugs={infoPageSlugs}
            onCancel={() => setCreatingPage(false)}
            onCreated={(slug) => {
              // Put the new page straight into the link being edited: the
              // whole point of creating it from here is not to have to come
              // back and find it. `router.refresh()` reloads the picker so
              // the page is also listed for the next link.
              setForm((prev) => ({ ...prev, url: `/${slug}/`, isExternal: false }));
              setCreatingPage(false);
              flash(`Draft page /${slug}/ created and linked. Publish it from Info & Legal Pages.`);
              router.refresh();
            }}
          />
        </AdminModal>
      )}
    </div>
  );
};

export default AdminWebsiteNavPage;
