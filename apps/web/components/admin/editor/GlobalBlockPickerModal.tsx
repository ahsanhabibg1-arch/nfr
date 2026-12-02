'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AdminModal } from '../AdminModal';
import { listGlobalBlocksForPickerAction } from '@/app/admin/global-block-actions';

/**
 * GB-02.05 — choose a published Global Block to reference from an article.
 *
 * It lists NAMES and STATUS, never content. That matters: article editors hold
 * `article.create`, not `system.config`, so this must not become a way to read
 * an unpublished Global Block's draft. The action behind it selects four
 * columns and no body.
 *
 * An UNPUBLISHED block can still be selected, deliberately — an editor often
 * prepares the article and the block together, and the reference starts working
 * the moment the block is published. The row says so plainly rather than hiding
 * the option and leaving the author to wonder where their block went.
 */

interface PickerItem {
  id: string;
  internalName: string;
  status: string;
  enabled: boolean;
}

export const GlobalBlockPickerModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onSelect: (block: { id: string; internalName: string }) => void;
}> = ({ open, onClose, onSelect }) => {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<PickerItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((term: string) => {
    setBusy(true);
    setError(null);
    void (async () => {
      const r = await listGlobalBlocksForPickerAction(term);
      if (r.ok && 'items' in r) setItems(r.items as PickerItem[]);
      else setError(r.ok ? 'No blocks returned.' : r.error || 'Could not load global blocks.');
      setBusy(false);
    })();
  }, []);

  useEffect(() => { if (open) load(''); }, [open, load]);

  if (!open) return null;

  return (
    <AdminModal isOpen onClose={onClose} title="Insert a reusable global block" maxWidth="lg">
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <input
            className="w-full p-2 bg-stone-50 border border-stone-200 rounded text-xs"
            placeholder="Search by name…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); load(q); } }}
            aria-label="Search global blocks"
          />
          <button
            type="button"
            onClick={() => load(q)}
            disabled={busy}
            className="px-3 py-1.5 text-xs font-semibold rounded border border-stone-300 text-stone-700 disabled:opacity-50"
          >
            {busy ? 'Searching…' : 'Search'}
          </button>
        </div>

        {error && <p className="text-xs text-rose-700">{error}</p>}

        {items.length === 0 && !busy && !error && (
          <p className="text-xs text-stone-500">
            No global blocks found. Create one in Website &amp; Navigation → Global Blocks.
          </p>
        )}

        <ul className="divide-y divide-stone-200 border border-stone-200 rounded max-h-72 overflow-y-auto">
          {items.map((b) => (
            <li key={b.id}>
              <button
                type="button"
                onClick={() => { onSelect({ id: b.id, internalName: b.internalName }); onClose(); }}
                className="w-full px-3 py-2 text-left hover:bg-stone-50"
              >
                <span className="text-xs font-semibold text-stone-900">{b.internalName}</span>
                <span className="ml-2 text-[10px] font-mono uppercase text-stone-500">{b.status}</span>
                {b.status === 'published' && !b.enabled && (
                  <span className="ml-2 text-[10px] text-amber-700">disabled — will not appear until enabled</span>
                )}
                {b.status !== 'published' && (
                  <span className="ml-2 text-[10px] text-amber-700">not published yet — the reference stays empty until it is</span>
                )}
              </button>
            </li>
          ))}
        </ul>

        <p className="text-[10px] text-stone-500">
          The article stores a reference, not a copy. Republishing the block updates every article that references it.
        </p>
      </div>
    </AdminModal>
  );
};
