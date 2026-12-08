/**
 * SEO-INT-01A (Task D) — is a stored editorial field REAL PROSE, or is it empty?
 *
 * WHY THIS EXISTS. Subcategory indexability accepts "an editor wrote copy for
 * this page" as an alternative to the published-article threshold. The signal
 * has to be read from a JSON column that an operator fills in, so the question
 * "is there content here" cannot be answered by `!!value` — a column holding
 * `[]`, `[""]`, `["<p></p>"]`, `["**"]` or `["TBD"]` is as empty as `null`, and
 * treating any of those as editorial work would hand out indexability for a
 * field somebody tabbed through.
 *
 * WHAT IT IS NOT. It is not a quality or SEO measure. It does not score, rank
 * or grade prose, it sets no SEO word count, and it calls no classifier or
 * model. It answers one yes/no question — did a person write at least one
 * sentence here — deterministically, from the stored value alone.
 *
 * THE CRITERIA, in order. A value is MEANINGFUL when, after step 3, at least
 * one surviving block passes step 4 and nothing in step 5 rejects it.
 *
 *   1. FLATTEN. Collect every string the value holds: a bare string, an array
 *      of strings (the shape `Subcategory.guide` actually stores and the shape
 *      `SubcategoryArchiveView` renders), the string-bearing leaves of an
 *      object (the shape `Discipline.guide` stores), and the `text` nodes of a
 *      rich-text document. Unknown shapes contribute their string leaves
 *      rather than throwing, so a future field shape degrades to "read what
 *      text is there" instead of to a crash or a false positive.
 *   2. STRIP MARKUP. Remove HTML comments, `<script>`/`<style>` bodies and all
 *      tags, then decode the handful of entities that carry whitespace or
 *      punctuation. This is what makes `<p>&nbsp;</p>` empty.
 *   3. STRIP FORMATTING MARKERS. Remove Markdown emphasis, heading, rule,
 *      quote, list and checkbox markers, link/image syntax (keeping the link
 *      TEXT, which is prose, and dropping the URL, which is not), table pipes,
 *      and zero-width characters; then collapse whitespace. This is what makes
 *      `**`, `---`, `- [ ]` and `|---|---|` empty rather than "four characters
 *      of content".
 *   4. REQUIRE WORDS. A surviving block counts only if it has at least
 *      MIN_PROSE_WORDS words and MIN_PROSE_CHARS characters.
 *
 *      These two numbers are a FLOOR ON BEING A PHRASE AT ALL, not a threshold
 *      on SEO value. They are set as low as they can be while still rejecting
 *      what step 3 leaves behind — a single stray letter, a lone digit, one
 *      orphaned punctuation mark — and nothing more. They are NOT an SEO
 *      length guideline and must not be read as one: a two-word intro an
 *      editor deliberately wrote still qualifies, exactly as it did before this
 *      helper existed.
 *
 *      For scale, the shortest guide paragraph in production is 94 characters
 *      and 11 words, more than an order of magnitude clear of the floor, so the
 *      rule turns on whether copy EXISTS and never on how much of it there is.
 *      Any judgement about sufficient length is a policy decision for the
 *      configurable defaults in SEO-INT-02 (owner decision D-04), not a number
 *      to tune here.
 *   5. REJECT PLACEHOLDERS. A block that is nothing but a known placeholder or
 *      template marker does not count. The list is small, exact and anchored
 *      to the whole block: it rejects a block that SAYS "to be confirmed", and
 *      never a real paragraph that happens to contain the word "placeholder".
 *
 * No I/O, no Prisma, no Next runtime: every rule above is a pure function of
 * its argument, so each one is testable against a literal.
 */

/**
 * The floor that separates a written phrase from a leftover character. See
 * criterion 4 — this is NOT an SEO length guideline, and the eligibility rule
 * must not be read as enforcing one.
 */
export const MIN_PROSE_WORDS = 2;
export const MIN_PROSE_CHARS = 8;

/** Strings that are a placeholder when they are the WHOLE block, never in-sentence. */
const PLACEHOLDER_BLOCKS: ReadonlyArray<RegExp> = [
  /^(todo|tbd|tba|t\.b\.d\.?|n\/a|na|none|null|undefined|test|testing|sample|example|draft|wip)$/i,
  /^(placeholder|placeholder text|dummy text|dummy content|sample text|sample content|example text)$/i,
  /^(coming soon|to be confirmed|to be added|to be written|to be completed|under construction)$/i,
  /^(add|insert|enter|write|type)\b.{0,40}\b(here|content|text|copy|description|intro)\.?$/i,
  /^(content|text|copy|description|intro|summary|body)\s+(goes\s+)?here\.?$/i,
  /^lorem ipsum\b/i,
  /^\{\{.*\}\}$/,          // an unrendered template token, e.g. {{description}}
  /^<%.*%>$/,              // the same in another template syntax
  /^x{3,}$/i,              // xxx / xxxxx filler
  /^(\.|-|_|–|—|\*|#)+$/,  // punctuation-only leftovers
];

/** HTML entities that decode to whitespace or punctuation, so they cannot fake content. */
const ENTITIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/&nbsp;|&#160;|&#xa0;/gi, ' '],
  [/&ensp;|&emsp;|&thinsp;|&#8194;|&#8195;|&#8201;/gi, ' '],
  [/&amp;|&#38;/gi, '&'],
  [/&lt;|&#60;/gi, '<'],
  [/&gt;|&#62;/gi, '>'],
  [/&quot;|&#34;/gi, '"'],
  [/&apos;|&#39;|&rsquo;|&lsquo;/gi, "'"],
  [/&ldquo;|&rdquo;/gi, '"'],
  [/&mdash;|&ndash;|&hellip;/gi, ' '],
  [/&zwnj;|&zwj;|&shy;/gi, ''],
];

/**
 * Criterion 1 — every string the value holds, in document order.
 *
 * Depth is bounded so a cyclic or pathologically nested value cannot spin: a
 * guide is a handful of paragraphs, never a deep tree.
 */
export function editorialTextBlocks(value: unknown, depth = 0): string[] {
  if (depth > 8) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((v) => editorialTextBlocks(v, depth + 1));
  if (value && typeof value === 'object') {
    const node = value as Record<string, unknown>;
    /*
      A rich-text node carries its words in `text` and its children in
      `content`. Reading those two first keeps a ProseMirror/TipTap document
      from contributing its type names and attribute values as if they were
      prose — `heading`, `left`, `#1E293B` would otherwise read as words.
    */
    if (typeof node.text === 'string' || Array.isArray(node.content)) {
      const out: string[] = [];
      if (typeof node.text === 'string') out.push(node.text);
      if (Array.isArray(node.content)) out.push(...editorialTextBlocks(node.content, depth + 1));
      return out;
    }
    return Object.values(node).flatMap((v) => editorialTextBlocks(v, depth + 1));
  }
  return [];
}

/** Criteria 2 and 3 — the prose left in one block once markup and markers are gone. */
export function proseOf(block: string): string {
  let s = block;
  // 2. Markup. Comments and script/style bodies go wholesale, so their
  //    contents can never be mistaken for words.
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  s = s.replace(/<[^>]*>/g, ' ');
  for (const [re, to] of ENTITIES) s = s.replace(re, to);
  // Any entity still standing is markup, not a word.
  s = s.replace(/&[a-z]+\d*;|&#x?[0-9a-f]+;/gi, ' ');
  // 3. Formatting markers.
  s = s.replace(/[​-‍﻿­]/g, '');          // zero-width + soft hyphen
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, ' $1 ');            // image: keep alt text
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, ' $1 ');             // link: keep anchor text
  s = s.replace(/`{1,3}/g, ' ');
  s = s.replace(/^\s{0,3}>+/gm, ' ');                          // block quote
  s = s.replace(/^\s{0,3}#{1,6}\s*/gm, ' ');                   // heading
  s = s.replace(/^\s{0,3}([-*_]\s*){3,}$/gm, ' ');             // thematic rule
  s = s.replace(/^\s{0,3}[-*+]\s+(\[[ xX]\]\s*)?/gm, ' ');     // bullet / checkbox
  s = s.replace(/^\s{0,3}\d{1,3}[.)]\s+/gm, ' ');              // ordered list
  s = s.replace(/^\s*\|?[\s:|-]*\|[\s:|-]*\|?\s*$/gm, ' ');    // table delimiter row
  s = s.replace(/\|/g, ' ');
  s = s.replace(/(\*\*|__|\*|_|~~)/g, '');                     // emphasis
  return s.replace(/\s+/g, ' ').trim();
}

function isPlaceholder(prose: string): boolean {
  const bare = prose.replace(/[.!?,;:]+$/, '').trim();
  return PLACEHOLDER_BLOCKS.some((re) => re.test(bare));
}

/** Criteria 4 and 5 — does this one block read as a sentence an editor wrote? */
export function isMeaningfulProse(block: string): boolean {
  const prose = proseOf(block);
  if (prose.length < MIN_PROSE_CHARS) return false;
  if (prose.split(' ').filter(Boolean).length < MIN_PROSE_WORDS) return false;
  return !isPlaceholder(prose);
}

/**
 * Does this stored value hold editorial prose a person wrote?
 *
 * The one entry point. Pass the raw column value — `Subcategory.guide`,
 * `EntitySeo.intro`, or any future editorial field — and nothing else.
 */
export function hasMeaningfulEditorialContent(value: unknown): boolean {
  return editorialTextBlocks(value).some(isMeaningfulProse);
}
