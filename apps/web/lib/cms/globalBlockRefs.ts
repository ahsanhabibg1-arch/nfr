import type { ContentBlock } from '../../types';

/**
 * GB-02.05 — collect the Global Block ids a body references, for ONE batched
 * resolution.
 *
 * Pure, synchronous and client-safe: it walks an array that is already in
 * memory and allocates one `Set`. It exists so the page can ask the database
 * once, instead of the renderer asking once per reference — which is the N+1
 * GB-02.11 forbids, and the reason `ArticleBody` takes a resolved map rather
 * than fetching.
 *
 * DEPTH ONE, AND THEREFORE NO RECURSION HERE. A Global Block's own body is
 * validated by `globalBlockBodySchema`, which excludes `globalBlockRef`, so a
 * referenced block can never reference another. This function does not need a
 * visited set or a depth limit because a cycle cannot be stored — and adding
 * one would imply the guarantee is weaker than it is.
 */
export function collectGlobalBlockRefIds(blocks: ContentBlock[] | null | undefined): string[] {
  if (!blocks || blocks.length === 0) return [];
  const ids = new Set<string>();
  for (const b of blocks) {
    if (b?.type !== 'globalBlockRef') continue;
    const id = (b as { blockId?: unknown }).blockId;
    if (typeof id === 'string' && id.length > 0) ids.add(id);
  }
  return [...ids];
}
