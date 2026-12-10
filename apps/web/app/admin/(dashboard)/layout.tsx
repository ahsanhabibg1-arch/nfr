import { requireCmsAccess } from '@/lib/auth/currentUser';
import { primaryRoleLabel } from '@/lib/auth/rbac';
import { visibleModuleIds } from '@/lib/auth/permissions';
import { AdminLayout } from '@/components/admin/AdminLayout';
import { resolveBranding } from '@/lib/cms/branding';
import { roleHasPermission } from '@/lib/auth/rbac';
import { getAlertBadge } from '@/lib/cms/seoMonitorService';

/**
 * Authenticated CMS shell + server-side authorization gate (Batch 03 §3, hardened in
 * Batch 24). `requireCmsAccess()` redirects to /admin/login/ when there is no valid
 * session AND redirects any authenticated non-staff user (e.g. a public `reader`) to
 * the public site — a reader session must never reach the admin shell. Every protected
 * mutation additionally re-checks permissions server-side.
 */
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await requireCmsAccess();
  // The admin chrome is dark; branding failure degrades to the wordmark.
  const branding = await resolveBranding('dark').catch(() => null);
  /*
    SEO-INT-09 — the notification drawer's badge.

    Two indexed counts, gated on `seo.audit.view` inside the service. A failure
    degrades to no badge rather than taking the whole admin shell down with it:
    an unreadable alert count is not a reason to lose the CMS.
  */
  const canViewAlerts = roleHasPermission(user.roles, 'seo.audit.view');
  const alertBadge = canViewAlerts
    ? await getAlertBadge({ id: user.id, roles: user.roles }).catch(() => null)
    : null;
  return (
    <AdminLayout
      user={{ name: user.name, email: user.email, roleLabel: primaryRoleLabel(user.roles) }}
      visibleModules={visibleModuleIds(user.roles)}
      branding={branding}
      canViewAlerts={canViewAlerts}
      alertBadge={alertBadge}
    >
      {children}
    </AdminLayout>
  );
}
