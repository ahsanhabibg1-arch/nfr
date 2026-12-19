/**
 * NFR-FINAL-01.02 / A1 — one honest accounting of indexing evidence.
 *
 * WHY THIS FILE EXISTS. The workspace used to derive its three headline
 * figures from two different populations in the same expression:
 *
 *   indexed    = <evidence rows with verdict INDEXED>
 *   notIndexed = <evidence rows with verdict NOT_INDEXED>
 *   unknown    = inventory.total - <count of inspected URLs>
 *
 * `indexed` and `notIndexed` counted EVIDENCE ROWS; `unknown` counted
 * URLs THAT HAD NO ROW. A URL inspected and answered UNKNOWN or PARTIAL
 * therefore belonged to no category at all, and the three figures did not add
 * up to the population they were shown against. With an inventory of 258 and a
 * single UNKNOWN-verdict inspection the panel read `0 / 0 / 257` — 257, not 258,
 * with the one inspected URL silently absent.
 *
 * WHAT THIS DOES INSTEAD. Every figure below is counted over ONE population:
 * the set of distinct inventory paths. `indexed`, `notIndexed` and `unknown`
 * are mutually exclusive and sum to `total` by construction, which
 * `assertPartition` checks and the tests pin.
 *
 * WHAT IT DELIBERATELY SEPARATES. "We have inspected this URL" and "we know
 * whether it is indexed" are different facts, and collapsing them is what made
 * the old panel misleading. `inspectionCoverage` answers the first,
 * `verdictCoverage` the second, and for a provider that cannot return a verdict
 * at all the second is `null` rather than zero.
 */
import type { NormalizedVerdict } from './capabilities';

/** The shape this module needs from one stored inspection row. */
export interface EvidenceInput {
  /** The URL as inspected. Resolved to an inventory path by the caller's `toPath`. */
  inspectedUrl: string;
  verdict: NormalizedVerdict | string;
  inspectedAt: Date;
}

export interface AccountingInput {
  /** Every distinct path in the current URL inventory. The one population. */
  inventoryPaths: ReadonlySet<string>;
  /** Stored evidence for ONE provider and its selected property. */
  evidence: readonly EvidenceInput[];
  /** Epoch ms; evidence at or after this instant is current. */
  freshAfter: number;
  /** Whether this provider can return an indexing verdict at all. */
  verdictSupported: boolean;
  /** Maps an inspected URL to an inventory path, or null when it maps to none. */
  toPath: (inspectedUrl: string) => string | null;
}

export interface IndexingAccounting {
  /** Distinct inventory URLs — the denominator for every figure below. */
  total: number;

  /* ---- the partition: mutually exclusive, summing to `total` ---- */
  /** Inventory URLs with CURRENT evidence of an INDEXED verdict. */
  indexed: number;
  /** Inventory URLs with CURRENT evidence of a NOT_INDEXED verdict. */
  notIndexed: number;
  /**
   * Everything else: never inspected, inspected but answered UNKNOWN or
   * PARTIAL, evidence gone stale, or a provider that cannot answer at all.
   */
  unknown: number;

  /* ---- inspection, which is NOT a verdict ---- */
  /** Inventory URLs holding current inspection evidence of any verdict. */
  inspected: number;
  /** Inventory URLs holding no current inspection evidence. */
  notInspected: number;
  /** Inspected, current, but the provider gave no usable verdict. */
  inspectedUnknown: number;
  /** Inventory URLs whose only evidence is older than the freshness window. */
  stale: number;

  /* ---- coverage, as ratios; null when there is nothing to divide ---- */
  /** inspected / total. `null` for an empty inventory. */
  inspectionCoverage: number | null;
  /**
   * (indexed + notIndexed) / total. `null` for an empty inventory AND for a
   * provider that cannot return a verdict — zero would read as "we looked and
   * found none", which is not what is true.
   */
  verdictCoverage: number | null;

  /** Whether `indexed`/`notIndexed` mean anything for this provider. */
  verdictSupported: boolean;
  /** Evidence rows discarded because they name no current inventory URL. */
  outOfInventory: number;

  /**
   * The two coverage ratios already rendered, so the server and the client
   * cannot disagree about rounding. `formatCoverage` is the single rule.
   */
  coverage: { inspection: string; verdict: string };
}

/** UNKNOWN and PARTIAL are both "no usable verdict", and so is anything unrecognised. */
const isIndexed = (v: string) => v === 'INDEXED';
const isNotIndexed = (v: string) => v === 'NOT_INDEXED';

/**
 * Reduce one provider's stored evidence to the figures above.
 *
 * Evidence is collapsed PER INVENTORY PATH, keeping the newest row, before
 * anything is counted. Two stored rows can legitimately resolve to one path —
 * an absolute URL and a path-relative one, or a trailing-slash variant — and
 * counting both would let a single URL contribute twice to a figure that is
 * supposed to be a count of URLs.
 */
export function accountIndexing(input: AccountingInput): IndexingAccounting {
  const { inventoryPaths, evidence, freshAfter, verdictSupported, toPath } = input;
  const total = inventoryPaths.size;

  /** Newest evidence row per inventory path. */
  const latestByPath = new Map<string, EvidenceInput>();
  let outOfInventory = 0;
  for (const row of evidence) {
    const path = toPath(row.inspectedUrl);
    if (!path || !inventoryPaths.has(path)) { outOfInventory++; continue; }
    const current = latestByPath.get(path);
    if (!current || row.inspectedAt.getTime() > current.inspectedAt.getTime()) latestByPath.set(path, row);
  }

  let indexed = 0, notIndexed = 0, inspectedUnknown = 0, stale = 0;
  for (const row of latestByPath.values()) {
    if (row.inspectedAt.getTime() < freshAfter) { stale++; continue; }
    // A provider that cannot return a verdict has no INDEXED/NOT_INDEXED to
    // count, whatever string happens to sit in the column.
    if (verdictSupported && isIndexed(row.verdict)) indexed++;
    else if (verdictSupported && isNotIndexed(row.verdict)) notIndexed++;
    else inspectedUnknown++;
  }

  const inspected = indexed + notIndexed + inspectedUnknown;
  const notInspected = Math.max(0, total - inspected);
  // By construction, not by a second count: this is what makes the partition hold.
  const unknown = notInspected + inspectedUnknown;

  const inspectionCoverage = total > 0 ? inspected / total : null;
  const verdictCoverage = total > 0 && verdictSupported ? (indexed + notIndexed) / total : null;

  return {
    total, indexed, notIndexed, unknown,
    inspected, notInspected, inspectedUnknown, stale,
    inspectionCoverage, verdictCoverage,
    verdictSupported, outOfInventory,
    coverage: {
      inspection: formatCoverage(inspectionCoverage),
      // Not "0%": a provider that cannot answer has not answered none.
      verdict: verdictSupported ? formatCoverage(verdictCoverage) : 'Unavailable',
    },
  };
}

/**
 * Describes a broken partition, or `null` when the invariant holds.
 *
 * NFR-FINAL-01.03 — this is the NON-FATAL form, and it is what the request path
 * uses. `unknown` is derived rather than counted (`notInspected +
 * inspectedUnknown`), and `latestByPath` only ever holds keys drawn from
 * `inventoryPaths`, so `inspected <= total` and the sum is `total` by
 * construction: there is no input that breaks it today.
 *
 * It is still only an invariant, and the cost of being wrong is asymmetric. The
 * SEO workspace renders inside an admin error boundary, so throwing here would
 * replace the ENTIRE tool — inventory, issues, redirects, provider setup — with
 * an error screen because three numbers failed to add up. Slightly wrong
 * figures, logged loudly, are far better for an operator than no screen at all.
 * So the services log this and render; only `assertPartition` throws, and only
 * tests call it.
 */
export function partitionError(a: IndexingAccounting): string | null {
  const sum = a.indexed + a.notIndexed + a.unknown;
  if (sum === a.total) return null;
  return `indexing accounting is not a partition: ${a.indexed} + ${a.notIndexed} + ${a.unknown} = ${sum}, expected ${a.total}`;
}

/**
 * Throws if the three headline figures stop partitioning the population.
 *
 * For TESTS and offline checks. Do not call this on a request path: see
 * `partitionError` for why a numeric invariant must not be able to take an
 * admin page down.
 */
export function assertPartition(a: IndexingAccounting): void {
  const message = partitionError(a);
  if (message) throw new Error(message);
}

/**
 * A1/A3 — coverage as a string that cannot round a real observation to "0%".
 *
 * One inspection of 258 URLs is 0.39%, and the old integer-rounded display
 * showed it as "0%": indistinguishable from never having inspected anything.
 * Below 1% the value keeps two decimals, so a nonzero numerator always reads as
 * nonzero; an exact zero still reads "0%", and an empty inventory is "n/a"
 * rather than a fabricated ratio.
 */
export function formatCoverage(ratio: number | null): string {
  if (ratio === null) return 'n/a';
  if (ratio <= 0) return '0%';
  const pct = ratio * 100;
  if (pct < 1) return `${pct.toFixed(2)}%`;
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}
