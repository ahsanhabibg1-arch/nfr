import 'server-only';
import { getCurrentUser } from '../auth/currentUser';
import { Permission, roleHasPermission, RoleKey } from '../auth/rbac';
import { prisma } from '../db';

/**
 * Shared authorization guard + audit helper for Batch 04 module Server Actions.
 * Default-deny: a missing session is `unauthenticated`; a missing permission is
 * `forbidden`. Enforcement is always server-side.
 */
export interface Actor {
  id: string;
  roles: RoleKey[];
}

export class AuthzError extends Error {
  code: 'unauthenticated' | 'forbidden';
  constructor(code: 'unauthenticated' | 'forbidden') {
    super(code);
    this.code = code;
  }
}

export type ActionResult<T = Record<string, unknown>> =
  | ({ ok: true } & T)
  | { ok: false; code: string; error: string; details?: unknown };

export async function getActor(): Promise<Actor | null> {
  const u = await getCurrentUser();
  return u ? { id: u.id, roles: u.roles } : null;
}

export async function requireActor(perm: Permission): Promise<Actor> {
  const actor = await getActor();
  if (!actor) throw new AuthzError('unauthenticated');
  if (!roleHasPermission(actor.roles, perm)) throw new AuthzError('forbidden');
  return actor;
}

export async function audit(
  actorId: string | null,
  action: string,
  entityType: string,
  entityId?: string,
  detail?: string,
): Promise<void> {
  try {
    await prisma.auditLog.create({ data: { actorId, action, entityType, entityId: entityId ?? null, detail: detail ?? null } });
  } catch (error) {
    /*
      SEO-INT-09 — `actorId` is a real foreign key to User, and an automated
      pass has no user row behind it. Before this, an unattributable action
      raised P2003 and took its CALLER down with it: the audit trail is a
      record of work, and failing to write the record must never fail the work.

      The entry is still written, with no actor and the label it was given
      preserved in `detail`, so an automated action is auditable and visibly
      not a person. Any other error still propagates.
    */
    if ((error as { code?: string } | null)?.code !== 'P2003') throw error;
    const attributed = `actor=${actorId}${detail ? ` · ${detail}` : ''}`;
    await prisma.auditLog.create({
      data: { actorId: null, action, entityType, entityId: entityId ?? null, detail: attributed },
    });
  }
}

/**
 * Field names an operator would recognise, for zod issue paths whose key is not
 * the label on screen. Only the genuinely surprising ones are listed; anything
 * absent falls back to the raw path, which for `slug`, `name` or `bio` is
 * already the right word.
 */
const FIELD_LABELS: Record<string, string> = {
  role: 'Editorial title',
  credentials: 'Editorial expertise',
  editorialBeat: 'Editorial beat',
  profileIntro: 'Short introduction',
  profileBody: 'Full profile biography',
  bio: 'About the editorial desk',
  avatarAlt: 'Author image alt text',
  coverImageAlt: 'Cover image alt text',
  sameAs: 'Verified external profile',
};

/** Normalize a thrown error (AuthzError / service error with `.code`) to an ActionResult. */
export function toActionError(e: unknown): ActionResult {
  if (e instanceof AuthzError) {
    return { ok: false, code: e.code, error: e.code === 'unauthenticated' ? 'You must be signed in.' : 'You do not have permission to do that.' };
  }
  const code = (e as { code?: string })?.code;
  if (code && code !== 'invalid_type' && code !== 'too_small' && code !== 'too_big') {
    return { ok: false, code, error: (e as Error).message, details: (e as { details?: unknown }).details };
  }

  /*
    FIX-01 — A REFUSED INPUT IS NOT AN UNEXPECTED ERROR.
    
    Every service here validates with zod, and a `ZodError` carries no `.code`
    of the kind checked above — so a plain "the editorial title is required"
    fell through to `console.error` and reached the operator as "Unexpected
    server error." Measured in the FIX-01 UAT run: saving an author with an
    empty Editorial Title produced exactly that, and the real reason was only
    visible in the server log.
    
    So a validation failure is now reported as one, naming the fields. The
    message is built from the zod issue paths, which are the field names the
    form uses, so "role" reads as the control the operator left empty rather
    than as a stack trace.
  */
  const issues = (e as { issues?: { path?: (string | number)[]; message?: string }[] }).issues;
  if (Array.isArray(issues) && issues.length > 0) {
    const named = issues.map((i) => {
      const field = (i.path ?? []).join('.') || 'value';
      return `${FIELD_LABELS[field] ?? field}: ${i.message ?? 'is invalid'}`;
    });
    return { ok: false, code: 'validation', error: named.join('; ') };
  }

  console.error('[admin-action] unexpected error:', e);
  return { ok: false, code: 'error', error: 'Unexpected server error.' };
}
