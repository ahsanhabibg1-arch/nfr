'use client';

import React, { useCallback, useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ROUTES } from '../../config/routes';
import {
  getMonitoringAlertsAction, acknowledgeAlertAction, acknowledgeAllAlertsAction,
} from '../../app/admin/seo-monitor-actions';
// Type-only, so the server-only service is erased from the client bundle.
import type { AlertView } from '../../lib/cms/seoMonitorService';

interface AdminNotificationPanelProps {
  isOpen: boolean;
  onClose: () => void;
  /** `seo.audit.view`. Without it the drawer says so instead of querying. */
  canViewAlerts?: boolean;
}

/**
 * Notifications drawer — SEO-INT-09.
 *
 * Until this stage there was no alerting source at all, and this drawer showed
 * an honest empty state rather than invented messages. There is now exactly one
 * source: `SeoMonitorAlert` rows raised by the monitoring jobs. Nothing else
 * writes here, and nothing is synthesised — an empty list means monitoring has
 * not detected a condition.
 *
 * READ SEMANTICS, STATED OUTRIGHT. Acknowledgement is SHARED, not per-person:
 * the schema has one `acknowledgedAt` per alert, so clearing the badge clears it
 * for the whole team. This drawer therefore never says "unread by you". And
 * acknowledging is not resolving — the underlying condition stays open until
 * monitoring observes it cleared, at which point it resolves itself.
 *
 * It fetches ONLY when opened. The admin chrome wraps every CMS page, so a fetch
 * on mount would put an alert query on every screen; the badge count the topbar
 * shows is computed server-side in the layout instead.
 */

const SEVERITY_DOT: Record<string, string> = {
  CRITICAL: 'bg-rose-600', HIGH: 'bg-rose-600', WARNING: 'bg-amber-500', MEDIUM: 'bg-amber-500',
  LOW: 'bg-sky-500', NOTICE: 'bg-sky-500', INFO: 'bg-stone-400', PASSED: 'bg-emerald-500',
};

const ago = (iso: string): string => {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

export const AdminNotificationPanel: React.FC<AdminNotificationPanelProps> = ({
  isOpen,
  onClose,
  canViewAlerts = false,
}) => {
  const router = useRouter();
  const [rows, setRows] = useState<AlertView[]>([]);
  const [unacknowledged, setUnacknowledged] = useState(0);
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const load = useCallback(() => {
    setState('loading');
    void getMonitoringAlertsAction({}).then((r) => {
      if (r.ok) {
        setRows(r.data.rows);
        setUnacknowledged(r.data.badges.unacknowledged);
        setState('idle');
      } else {
        setError(r.error || 'Could not load notifications.');
        setState('error');
      }
    });
  }, []);

  // Only on open, and only for a user allowed to read alerts.
  useEffect(() => {
    if (isOpen && canViewAlerts) load();
  }, [isOpen, canViewAlerts, load]);

  if (!isOpen) return null;

  const acknowledge = (id: string) => startTransition(async () => {
    const r = await acknowledgeAlertAction(id);
    if (!r.ok) { setError(r.error || 'Could not acknowledge that alert.'); return; }
    load();
    router.refresh();
  });

  const acknowledgeAll = () => startTransition(async () => {
    const r = await acknowledgeAllAlertsAction();
    if (!r.ok) { setError(r.error || 'Could not acknowledge alerts.'); return; }
    load();
    router.refresh();
  });

  return (
    <div
      className="fixed inset-0 z-50 flex animate-fade-in justify-end bg-black/60 backdrop-blur-2xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-notifications-title"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-sm flex-col border-l border-stone-300 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-stone-200 bg-stone-50 p-4">
          <h3 id="admin-notifications-title" className="font-serif text-sm font-bold text-stone-900">
            Notifications
            {unacknowledged > 0 && <span className="ml-2 font-sans text-xs font-semibold text-rose-700">{unacknowledged} new</span>}
          </h3>
          <button
            onClick={onClose}
            className="p-1 text-stone-400 hover:text-stone-700"
            aria-label="Close notifications panel"
          >
            &times;
          </button>
        </div>

        {!canViewAlerts ? (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center" data-testid="notifications-empty">
            <p className="text-sm font-semibold text-stone-800">No notifications</p>
            <p className="mt-1 font-sans text-xs leading-relaxed text-stone-500">
              Monitoring alerts require the SEO view permission. Review queues are shown in their own modules.
            </p>
          </div>
        ) : state === 'loading' ? (
          <p role="status" aria-live="polite" className="p-6 text-center text-xs text-stone-500">Loading…</p>
        ) : state === 'error' ? (
          <p className="p-6 text-center text-xs text-rose-700">{error}</p>
        ) : rows.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center" data-testid="notifications-empty">
            <p className="text-sm font-semibold text-stone-800">No notifications</p>
            <p className="mt-1 font-sans text-xs leading-relaxed text-stone-500">
              SEO monitoring has not detected anything that needs attention. This list only ever shows conditions
              monitoring actually observed — nothing is generated to fill it.
            </p>
          </div>
        ) : (
          <>
            <ul className="flex-1 divide-y divide-stone-200 overflow-y-auto" data-testid="notifications-list">
              {rows.map((alert) => (
                <li key={alert.id} className={`p-3 ${alert.acknowledgedAt ? 'bg-white' : 'bg-amber-50/60'}`}>
                  <div className="flex items-start gap-2">
                    <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${SEVERITY_DOT[alert.severity] ?? 'bg-stone-400'}`} />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold leading-snug text-stone-900">{alert.title}</p>
                      <p className="mt-0.5 font-sans text-[11px] leading-relaxed text-stone-600">{alert.evidence}</p>
                      <p className="mt-1 font-sans text-[10px] text-stone-500">
                        {ago(alert.lastSeenAt)}
                        {alert.occurrences > 1 && ` · seen ${alert.occurrences} times`}
                        {alert.cycle > 1 && ` · recurrence #${alert.cycle}`}
                        {alert.acknowledgedAt && ' · acknowledged'}
                      </p>
                      {!alert.acknowledgedAt && (
                        <button onClick={() => acknowledge(alert.id)} disabled={pending}
                          className="mt-1.5 rounded-xs border border-stone-300 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-stone-700 hover:bg-stone-50 disabled:opacity-50">
                          Acknowledge
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <div className="space-y-2 border-t border-stone-200 bg-stone-50 p-3">
              <p className="font-sans text-[10px] leading-relaxed text-stone-500">
                Acknowledging records that the team has seen an alert. It is shared across administrators and it does
                not resolve the condition — that happens only when monitoring observes it cleared.
              </p>
              <div className="flex items-center justify-between gap-2">
                <Link href={`${ROUTES.ADMIN_SEO}?tab=monitoring`} onClick={onClose}
                  className="text-[11px] font-semibold text-[#8B5E3C] hover:underline">
                  Open Monitoring &amp; Automation &rarr;
                </Link>
                {unacknowledged > 0 && (
                  <button onClick={acknowledgeAll} disabled={pending}
                    className="rounded-xs border border-stone-300 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-stone-700 hover:bg-white disabled:opacity-50">
                    Acknowledge all
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
