'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

export function filterQuery(query: string, patch: Record<string, string | undefined>, reset: readonly string[] = ['page']): string {
  const params = new URLSearchParams(query);
  for (const key of reset) params.delete(key);
  for (const [key, value] of Object.entries(patch)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  params.sort();
  return params.toString();
}

export function useCmsUrlFilters(path: string, serverQuery: string, reset: readonly string[] = ['page']) {
  const router = useRouter();
  const committed = filterQuery(serverQuery, {}, []);
  const current = useRef(committed);
  const destination = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [pending, startTransition] = useTransition();

  function cancelSearch() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }

  useEffect(() => {
    current.current = committed;
    if (destination.current === committed || !pending) {
      destination.current = null;
      setOptimistic(null);
      if (timer.current === null) setDraft(null);
    }
  }, [committed, pending]);

  useEffect(() => {
    function restoreHistory() {
      cancelSearch();
      destination.current = null;
      const historyQuery = filterQuery(window.location.search, {}, []);
      current.current = historyQuery;
      setOptimistic(historyQuery);
      setDraft(null);
      setRevision((value) => value + 1);
    }
    window.addEventListener('popstate', restoreHistory);
    return () => {
      window.removeEventListener('popstate', restoreHistory);
      cancelSearch();
    };
  }, []);

  function navigate(patch: Record<string, string | undefined>, remove = reset) {
    const base = destination.current ?? current.current;
    const next = filterQuery(base, patch, remove);
    if (next === base) return;
    destination.current = next;
    setOptimistic(next);
    setRevision((value) => value + 1);
    startTransition(() => router.push(next ? `${path}?${next}` : path, { scroll: false }));
  }

  // Dropdowns describe the committed results. Pending intent is only used to
  // merge rapid edits and show loading, never to label another result set.
  const params = new URLSearchParams(committed);
  const loading = pending || (optimistic !== null && optimistic !== committed);
  return {
    params,
    search: draft ?? new URLSearchParams(optimistic ?? committed).get('q') ?? '',
    loading,
    filtering: loading || draft !== null,
    revision,
    change: (name: string, value: string) => navigate({ [name]: value }),
    type(value: string) {
      cancelSearch();
      setDraft(value);
      timer.current = setTimeout(() => {
        timer.current = null;
        setDraft(null);
        const query = value.trim();
        const requested = new URLSearchParams(destination.current ?? current.current);
        if (query !== (requested.get('q') ?? '')) navigate({ q: query });
      }, 350);
    },
    clear(keys: readonly string[]) {
      cancelSearch();
      setDraft(null);
      navigate({}, [...reset, 'q', ...keys]);
    },
    page: (value: number) => navigate({ page: value > 1 ? String(value) : undefined }, []),
  };
}

type Choice = readonly [name: string, label: string, options: Readonly<Record<string, string>>, emptyLabel?: string | null];

export function CmsUrlFilters({ controls, choices, searchLabel, count }: {
  controls: ReturnType<typeof useCmsUrlFilters>;
  choices: readonly Choice[];
  searchLabel: string;
  count: string;
}) {
  const field = 'rounded-sm border border-line bg-surface-raised p-2 text-content';
  return (
    <div className="space-y-2">
      <form onSubmit={(event) => event.preventDefault()} className="flex flex-wrap items-end gap-2 text-xs">
        <label className="grid gap-1 text-content">{searchLabel}
          <input type="search" name="q" maxLength={200} value={controls.search} onChange={(event) => controls.type(event.target.value)} className={field} />
        </label>
        {choices.map(([name, label, options, emptyLabel]) => (
          <label key={name} className="grid gap-1 text-content">{label}
            <select name={name} value={Object.hasOwn(options, controls.params.get(name) ?? '') ? controls.params.get(name)! : emptyLabel === null ? Object.keys(options)[0] : ''} onChange={(event) => controls.change(name, event.target.value)} className={field}>
              {emptyLabel !== null && <option value="">{emptyLabel ?? 'All'}</option>}
              {Object.entries(options).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
        ))}
        <button type="button" onClick={() => controls.clear(choices.map(([name]) => name))} className="px-2 py-2 text-ink-muted hover:underline">Clear filters</button>
      </form>
      <p role="status" className="flex min-h-5 items-center gap-2 text-xs text-ink-muted">
        {count}<span className={controls.loading ? 'visible' : 'invisible'}>Updating…</span>
      </p>
    </div>
  );
}
