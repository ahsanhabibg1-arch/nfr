import type { MidInsert } from '../cms/globalBlockContent';

/**
 * MON-01-PRO (mid-article) — WHERE a mid-content banner goes, and when it does
 * not go anywhere at all.
 *
 * WHY THIS IS A PURE FUNCTION OVER THE BLOCK LIST.
 *
 * The requirement's hard constraint is "insert only at safe content-block
 * boundaries; never interrupt paragraphs, tables, lists, images, headings or
 * embedded content". A structured body makes that almost free — the blocks are
 * discrete top-level nodes, so EVERY index between two of them is already a
 * safe boundary and the only way to interrupt a paragraph would be to render
 * inside one, which nothing here can do. The interesting work is therefore not
 * "find a legal position" but "find a GOOD one, and refuse when there is none":
 *
 *   - never at the very start, which is `article-top`, and never at the very
 *     end, which is `article-end`. Those placements exist; this one is for the
 *     middle, and quietly behaving like one of the other two would make three
 *     placements mean two things.
 *   - never directly after a heading. A heading belongs to the content under
 *     it, and a promotional card slipped between the two reads as the section's
 *     subject. This is the one adjustment the function makes rather than
 *     refusing, because the fix — move down one block — is unambiguous.
 *   - never in an article too short to have a middle. Below the floor the
 *     function returns `null` and the renderer draws nothing, which is the
 *     requirement's "if an article is too short or the selected insertion point
 *     is unavailable, skip the placement safely".
 *
 * NO STATE, NO DATES, NO IDS. It takes the stored blocks and the operator's
 * choice and returns an index. That is what makes it testable without a
 * database and what keeps the renderer free of insertion logic.
 */

/** Only the discriminant is needed, so any block shape can be measured. */
export interface MeasurableBlock {
  type: string;
  level?: number;
}

/**
 * How many blocks an article needs before it has a middle worth putting
 * anything in.
 *
 * Four is the smallest number for which "not first, not last, not directly
 * after a heading" can still leave a position that is genuinely interior. Below
 * it the banner would sit against one end of the article and read as a
 * misplaced `article-top` or `article-end`.
 */
export const MIN_BLOCKS_FOR_MID_INSERT = 4;

/**
 * And how much PROSE it needs.
 *
 * A gallery, a table and a divider are three blocks and no reading at all. Two
 * paragraphs is the floor for an article having a middle in the sense a reader
 * would recognise.
 */
export const MIN_PARAGRAPHS_FOR_MID_INSERT = 2;

/** `true` for blocks a reader experiences as body prose. */
function isProse(block: MeasurableBlock): boolean {
  return block.type === 'paragraph';
}

/**
 * Move an index forward off any position that would separate a heading from
 * its content, and report failure rather than landing somewhere wrong.
 *
 * Returns `null` when sliding forward runs out of article, which is the correct
 * answer for "the last three blocks are all headings".
 */
function slideToSafeBoundary(blocks: readonly MeasurableBlock[], start: number): number | null {
  const last = blocks.length - 1;
  let i = Math.max(1, start);
  // A banner must have at least one block after it, so `i` may reach `last`
  // but never `blocks.length`.
  while (i <= last) {
    const before = blocks[i - 1];
    if (before && before.type === 'heading') { i += 1; continue; }
    return i;
  }
  return null;
}

/**
 * The index to insert BEFORE, or `null` to skip this placement entirely.
 *
 * `null` is a first-class outcome and the renderer must treat it as "draw
 * nothing": a short article with a mid-content rule is not an error, it is an
 * article with no middle.
 */
export function midInsertIndex(
  blocks: readonly MeasurableBlock[] | null | undefined,
  insert: MidInsert | undefined,
): number | null {
  const list = blocks ?? [];
  if (list.length < MIN_BLOCKS_FOR_MID_INSERT) return null;
  if (list.filter(isProse).length < MIN_PARAGRAPHS_FOR_MID_INSERT) return null;

  const mode = insert?.at ?? 'middle';
  const n = typeof insert?.n === 'number' && Number.isInteger(insert.n) && insert.n >= 1 ? insert.n : null;

  let target: number | null = null;

  if (mode === 'paragraphs' && n !== null) {
    /**
     * AFTER THE Nth PARAGRAPH — counted in paragraphs, positioned in blocks.
     *
     * An operator says "after three paragraphs" meaning three paragraphs of
     * reading, and an image or a pull quote between them is not a paragraph.
     * Counting blocks instead would have made the same rule land in a different
     * place in two articles with the same prose.
     */
    let seen = 0;
    for (let i = 0; i < list.length; i += 1) {
      if (isProse(list[i])) {
        seen += 1;
        if (seen === n) { target = i + 1; break; }
      }
    }
    /* Fewer paragraphs than asked for: the chosen point does not exist. */
    if (target === null) return null;
  } else if (mode === 'sections' && n !== null) {
    /**
     * AFTER THE Nth H2 SECTION — i.e. immediately BEFORE the (N+1)th h2.
     *
     * "After 2 sections" is a position between two sections, which is exactly
     * the boundary in front of the next heading. If there is no next heading
     * the operator has asked for a point past the end of the article, and the
     * honest answer is to skip rather than to fall back to the middle and put
     * the banner somewhere they did not choose.
     */
    const headings: number[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const b = list[i];
      if (b.type === 'heading' && (b.level ?? 2) === 2) headings.push(i);
    }
    if (headings.length <= n) return null;
    target = headings[n];
  } else {
    /** The middle, by block count — the default and the fallback. */
    target = Math.floor(list.length / 2);
  }

  const safe = slideToSafeBoundary(list, target);
  if (safe === null) return null;

  /*
    Not the first boundary and not past the last block. `article-top` and
    `article-end` own those two positions.
  */
  if (safe < 1 || safe > list.length - 1) return null;
  return safe;
}
