/**
 * SEO-INT-06 Task 02 — what counts as EDITORIAL TEXT in an article body.
 *
 * PURE MODULE (no Prisma, no `server-only`) so the analyzers, the orchestrator
 * and the tests all measure a body the same way.
 *
 * WHY THIS EXISTS
 * ---------------
 * The body-length diagnostic used to count words in `paragraph` blocks and
 * nothing else. Every other prose block the editor offers — a list, a pull
 * quote, a callout, a data table, an FAQ, footnotes, even the headings — scored
 * zero. A perfectly complete explainer written as a heading plus three lists
 * therefore reported "Empty article body" at HIGH severity, and the engine then
 * described that as a confirmed indexing failure. Both halves were wrong: the
 * body was not empty, and nothing had been confirmed.
 *
 * It also conflated two different states. "No editorial text at all" is a real
 * defect — there is nothing for a search engine to index. "Fewer words than our
 * house guidance" is a guidance note about a short piece, and short editorial
 * pieces are legitimate. They are now separate rules with separate severities
 * (`ART_EMPTY_BODY` and `ART_THIN_BODY`).
 *
 * WHAT IS COUNTED, AND WHY
 * ------------------------
 * Counted — blocks whose text a reader reads as the article:
 *   paragraph, heading, quote (+ attribution), list items, callout (+ title),
 *   table headers/cells/caption, faq questions and answers, footnote items.
 *
 * NOT counted — markup, media metadata and chrome:
 *   image/gallery `alt`, `caption`, `credit` (describe an asset, not the piece)
 *   sourceLink title/url/publisher/note  (provenance; `ED_NO_SOURCES` covers it)
 *   disclosure                            (boilerplate, often legally fixed)
 *   divider, video, ctaGroup, globalBlockRef
 *
 * `globalBlockRef` deserves its own note: it carries no text at all, only an id
 * pointing at centrally managed content. Counting it would mean resolving the
 * reference, and counting it as zero would be read as "this block is empty". It
 * is reported separately (`referencedBlocks`) so a caller can say that part of
 * the body lives elsewhere instead of implying the body is thin.
 */

/** Block types whose stored text is read by a reader as the article itself. */
export const EDITORIAL_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'paragraph', 'heading', 'quote', 'list', 'callout', 'table', 'faq', 'footnotes',
]);

/** Block types that carry no editorial prose (media metadata, chrome, embeds). */
export const NON_EDITORIAL_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'image', 'gallery', 'sourceLink', 'disclosure', 'divider', 'video', 'ctaGroup', 'globalBlockRef',
]);

export interface EditorialTextMeasure {
  /** Words across every counted block. */
  words: number;
  /** How many counted blocks actually carried text. */
  blocks: number;
  /** Heading text, in document order (feeds the heading-hierarchy rules). */
  headings: string[];
  /** `globalBlockRef` blocks: body content that is stored elsewhere. */
  referencedBlocks: number;
  /** Non-editorial blocks present (media, embeds, CTAs, disclosures, dividers). */
  mediaBlocks: number;
}

const words = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Every string in a nested value, used for list items / table rows / faq items. */
function strings(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
}

/**
 * Words of editorial prose in ONE block. `runs` / `itemRuns` / `cellRuns` are
 * deliberately ignored: `types/index.ts` guarantees the plain `text` projection
 * always equals the concatenation of the runs, so reading both would
 * double-count every formatted sentence.
 */
export function blockEditorialWords(blockType: string, data: unknown): number {
  if (!EDITORIAL_BLOCK_TYPES.has(blockType)) return 0;
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  switch (blockType) {
    case 'paragraph':
    case 'heading':
      return words(str(d.text));
    case 'callout':
      return words(str(d.title)) + words(str(d.text));
    case 'quote':
      return words(str(d.quote)) + words(str(d.attribution));
    case 'list': {
      const items: string[] = [];
      strings(d.items, items);
      return items.reduce((n, item) => n + words(item), 0);
    }
    case 'table': {
      const cells: string[] = [];
      strings(d.headers, cells);
      strings(d.rows, cells);
      return cells.reduce((n, cell) => n + words(cell), 0) + words(str(d.caption));
    }
    case 'faq': {
      const items = Array.isArray(d.items) ? d.items : [];
      return words(str(d.title)) + items.reduce((n, item) => {
        const it = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return n + words(str(it.question)) + words(str(it.answer));
      }, 0);
    }
    case 'footnotes': {
      const items = Array.isArray(d.items) ? d.items : [];
      return words(str(d.title)) + items.reduce((n, item) => {
        const it = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return n + words(str(it.text));
      }, 0);
    }
    default:
      return 0;
  }
}

/** Measure a stored body (blocks in `sortOrder`). */
export function measureEditorialText(
  blocks: ReadonlyArray<{ blockType: string; data: unknown }>,
): EditorialTextMeasure {
  const measure: EditorialTextMeasure = { words: 0, blocks: 0, headings: [], referencedBlocks: 0, mediaBlocks: 0 };
  for (const block of blocks) {
    if (block.blockType === 'globalBlockRef') { measure.referencedBlocks++; continue; }
    if (NON_EDITORIAL_BLOCK_TYPES.has(block.blockType)) { measure.mediaBlocks++; continue; }
    if (block.blockType === 'heading') {
      const text = str((block.data as Record<string, unknown> | null)?.text);
      if (text.trim()) measure.headings.push(text);
    }
    const n = blockEditorialWords(block.blockType, block.data);
    if (n > 0) { measure.words += n; measure.blocks++; }
  }
  return measure;
}
