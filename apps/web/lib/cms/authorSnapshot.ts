import { z } from 'zod';
import {
  AuthorPresentationSchema, DEFAULT_AUTHOR_PRESENTATION, resolveAuthorPresentation,
  type AuthorEntityTypeValue, type AuthorPresentation,
} from './authorProfile';

/**
 * AUTH-01-FIX-01 Task 03 — the author's PUBLISHED SNAPSHOT.
 *
 * Isomorphic: no `server-only`, no Prisma. The write path builds a snapshot,
 * the public read path consumes one, the admin table reports on one, and the
 * migration's backfill SQL must produce the same keys — so the definition lives
 * in one file that all four can be checked against.
 *
 * WHAT A SNAPSHOT IS. Everything a reader sees on a public author surface,
 * frozen at the moment Publish was pressed. The draft columns on `Author` keep
 * being edited afterwards and the public keeps reading this.
 *
 * WHAT IT DELIBERATELY EXCLUDES, and why each one:
 *
 *   `id`   — identity, not content. It never changes.
 *   `slug` — the profile's ADDRESS. A slug change moves the real URL and
 *            writes its 308 at SAVE time, not at publish time, because a page
 *            that is live at two URLs simultaneously is not a draft of
 *            anything. So the snapshot never carries one, and the public path
 *            always comes from the row.
 *   SEO    — `EntitySeo` is a separate store with its own service, its own
 *            validation and its own audit trail. Copying it in here would make
 *            two writers for one value; the search-appearance fields are
 *            published when they are saved, which is the behaviour every other
 *            landing entity already has.
 *   article relationships and counts — derived at read time from
 *            `Article.authorId`, never frozen. A snapshot that cached a count
 *            would start lying the moment an article was published.
 */

export const AuthorSnapshotSchema = z.object({
  name: z.string(),
  role: z.string(),
  entityType: z.enum(['ORGANIZATION', 'PERSON']),
  monogram: z.string().nullable(),
  avatar: z.string().nullable(),
  avatarAlt: z.string().nullable(),
  coverImage: z.string().nullable(),
  coverImageAlt: z.string().nullable(),
  profileIntro: z.string().nullable(),
  bio: z.string().nullable(),
  profileBody: z.string().nullable(),
  credentials: z.string().nullable(),
  editorialBeat: z.string().nullable(),
  sameAs: z.array(z.string()),
  presentation: AuthorPresentationSchema,
});

export type AuthorSnapshot = z.infer<typeof AuthorSnapshotSchema>;

/** Exactly the keys the migration's `jsonb_build_object` writes. */
export const AUTHOR_SNAPSHOT_KEYS: readonly (keyof AuthorSnapshot)[] = Object.freeze([
  'name', 'role', 'entityType', 'monogram', 'avatar', 'avatarAlt', 'coverImage',
  'coverImageAlt', 'profileIntro', 'bio', 'profileBody', 'credentials',
  'editorialBeat', 'sameAs', 'presentation',
]);

/** The draft shape a snapshot is taken from — the editable half of `Author`. */
export interface AuthorDraftFields {
  name: string;
  role: string;
  entityType: AuthorEntityTypeValue;
  monogram: string | null;
  avatar: string | null;
  avatarAlt: string | null;
  coverImage: string | null;
  coverImageAlt: string | null;
  profileIntro: string | null;
  bio: string | null;
  profileBody: string | null;
  credentials: string | null;
  editorialBeat: string | null;
  sameAs: string[];
  presentation: unknown;
}

/** Freeze the current draft as the version the public will read. */
export function authorSnapshotFromDraft(draft: AuthorDraftFields): AuthorSnapshot {
  return {
    name: draft.name,
    role: draft.role,
    entityType: draft.entityType,
    monogram: draft.monogram,
    avatar: draft.avatar,
    avatarAlt: draft.avatarAlt,
    coverImage: draft.coverImage,
    coverImageAlt: draft.coverImageAlt,
    profileIntro: draft.profileIntro,
    bio: draft.bio,
    profileBody: draft.profileBody,
    credentials: draft.credentials,
    editorialBeat: draft.editorialBeat,
    sameAs: draft.sameAs,
    presentation: resolveAuthorPresentation(draft.presentation),
  };
}

/**
 * Read a stored snapshot, or null when there is none.
 *
 * NEVER THROWS, and never partially applies. A profile page must not 500
 * because a hand-edited JSON column is malformed, and it must not render half
 * of an old version either — so a snapshot that does not parse is treated as
 * ABSENT, and the caller's own "no published version" branch runs. That is the
 * safe direction: a reader sees a 404 rather than a Frankenstein profile.
 *
 * Missing optional keys are tolerated and filled from the draft-neutral
 * defaults, so a snapshot written by an older release still reads.
 */
export function readAuthorSnapshot(stored: unknown): AuthorSnapshot | null {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const raw = stored as Record<string, unknown>;
  const candidate = {
    name: typeof raw.name === 'string' ? raw.name : undefined,
    role: typeof raw.role === 'string' ? raw.role : '',
    entityType: raw.entityType === 'PERSON' ? 'PERSON' : 'ORGANIZATION',
    monogram: typeof raw.monogram === 'string' ? raw.monogram : null,
    avatar: typeof raw.avatar === 'string' ? raw.avatar : null,
    avatarAlt: typeof raw.avatarAlt === 'string' ? raw.avatarAlt : null,
    coverImage: typeof raw.coverImage === 'string' ? raw.coverImage : null,
    coverImageAlt: typeof raw.coverImageAlt === 'string' ? raw.coverImageAlt : null,
    profileIntro: typeof raw.profileIntro === 'string' ? raw.profileIntro : null,
    bio: typeof raw.bio === 'string' ? raw.bio : null,
    profileBody: typeof raw.profileBody === 'string' ? raw.profileBody : null,
    credentials: typeof raw.credentials === 'string' ? raw.credentials : null,
    editorialBeat: typeof raw.editorialBeat === 'string' ? raw.editorialBeat : null,
    sameAs: Array.isArray(raw.sameAs) ? raw.sameAs.filter((x): x is string => typeof x === 'string') : [],
    presentation: resolveAuthorPresentation(raw.presentation),
  };
  // A snapshot with no name is not a version of anything.
  if (!candidate.name) return null;
  const parsed = AuthorSnapshotSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * Has the draft diverged from what is published?
 *
 * Drives the workspace's "Publish Changes" affordance and the admin table's
 * "unpublished changes" marker. Compared field by field over the snapshot keys
 * only, so an edit to something a snapshot does not carry — the slug, or the
 * SEO row, both of which publish at save time — does not raise a false
 * "unpublished changes" flag the operator cannot clear.
 */
export function authorDraftDiffers(draft: AuthorDraftFields, snapshot: AuthorSnapshot | null): boolean {
  if (!snapshot) return true;
  const next = authorSnapshotFromDraft(draft);
  return JSON.stringify(next) !== JSON.stringify(snapshot);
}

/** A presentation object is always complete, so comparison is stable. */
export const SNAPSHOT_DEFAULT_PRESENTATION: AuthorPresentation = DEFAULT_AUTHOR_PRESENTATION;
