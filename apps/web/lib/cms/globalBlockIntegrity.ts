import 'server-only';
import type { Prisma } from '@prisma/client';

/**
 * Serialize creation of article references with permanent Global Block deletion.
 *
 * ArticleBlock stores its polymorphic payload as JSON, so PostgreSQL cannot
 * express a foreign key from `data.blockId` to GlobalBlock.  A transaction
 * around "check then delete" is therefore not enough: a concurrent article
 * save could insert a JSON reference immediately after the check.  Both write
 * paths take the same transaction-scoped advisory lock instead.
 *
 * IDs are sorted so an article containing several references cannot deadlock
 * another save that contains the same references in a different order.
 */
export async function lockGlobalBlockReferences(
  tx: Prisma.TransactionClient,
  blockIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(blockIds.filter(Boolean))].sort();
  for (const id of ids) {
    const key = `nfrguide:global-block:${id}`;
    // Put the void-returning lock function in FROM and select a supported
    // scalar; Prisma cannot deserialize PostgreSQL's `void` pseudo-type.
    await tx.$queryRaw`SELECT 1 AS "locked" FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }
}
