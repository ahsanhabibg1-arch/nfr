/**
 * SPEED-01 — generate responsive WebP variants for the STATIC editorial images
 * in `public/assets/images/`.
 *
 * WHY THIS EXISTS. The Media Library pipeline has produced WebP thumb/md/lg
 * variants on every upload since Batch 05, and MED-01C taught the renderer to
 * advertise them. None of that reaches this site's actual images: every public
 * photograph — the homepage hero, all seven discipline cards, every article
 * hero — is one of four ~1 MB JPEGs committed under `public/assets/images/`.
 * They are plain static files with no `MediaAsset` derivatives, so a visitor
 * downloads the full-resolution original for a 320px-wide card. That is the
 * 1.08 MiB (mobile) / 2.83 MiB (desktop) PageSpeed flagged, and the "Bull
 * Riding" and "Bareback Riding" images it named are two of these four files.
 *
 * WHAT IT DOES. For each original it writes `<name>.<width>.webp` NEXT TO the
 * original and records the set in a manifest the renderer imports. Then
 * `lib/media/staticVariants.ts` can answer "what `srcset` does this path get?"
 * with no database, no request-time transformation and no new serving route —
 * Next's static handler serves the files and the originals are untouched.
 *
 * PROPERTIES THIS DELIBERATELY HAS:
 *  - IDEMPOTENT. A variant whose source has not changed (size + mtime recorded
 *    in the manifest) is skipped, so re-running costs a stat per file.
 *  - NON-DESTRUCTIVE. Originals are never read-modified-written, never deleted
 *    and never replaced. `--force` re-encodes variants only.
 *  - BOUNDED. It runs offline, over a fixed directory in the repository. It
 *    never touches production storage, the database, or remote URLs.
 *  - CONSISTENT. Widths, quality and orientation handling come from
 *    `lib/media/variantSpec.ts`, the same values `processImage` uses.
 *
 * Usage:  npx tsx scripts/generate-static-image-variants.mts [--force] [--check]
 *   --check  report what would change and exit non-zero if anything is stale
 *            (for CI), writing nothing.
 */
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';
import { VARIANTS, WEBP_QUALITY } from '../lib/media/variantSpec';

const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE_DIR = path.join(ROOT, 'public', 'assets', 'images');
const PUBLIC_PREFIX = '/assets/images';
/**
 * Variants go in their own directory, NOT beside the originals.
 *
 * That is what lets `next.config.mjs` give them an immutable one-year
 * `Cache-Control` with a plain `/assets/images/responsive/:path*` rule while
 * the originals keep the default. (A rule that tried to match the generated
 * FILENAME pattern instead is silently ignored: Next's current path matcher
 * does not support a custom regex inside a `source` param — verified against
 * this build.) It also keeps the source directory readable.
 */
const OUT_DIR = path.join(SOURCE_DIR, 'responsive');
const PUBLIC_OUT_PREFIX = `${PUBLIC_PREFIX}/responsive`;
const MANIFEST = path.join(ROOT, 'lib', 'media', 'staticVariants.generated.json');
const SOURCE_EXT = new Set(['.jpg', '.jpeg', '.png']);

const force = process.argv.includes('--force');
const checkOnly = process.argv.includes('--check');

interface VariantEntry { file: string; width: number; height: number; bytes: number }
interface ManifestEntry {
  width: number;
  height: number;
  bytes: number;
  /**
   * Source fingerprint — variants are regenerated only when this changes.
   *
   * A content hash, not an mtime: git does not preserve modification times, so
   * an mtime fingerprint would mark every file stale in a fresh clone and make
   * `--check` fail in CI for no reason.
   */
  sha256: string;
  variants: VariantEntry[];
}
type Manifest = Record<string, ManifestEntry>;

async function readManifest(): Promise<Manifest> {
  try {
    return JSON.parse(await fs.readFile(MANIFEST, 'utf8')) as Manifest;
  } catch {
    return {};
  }
}

const previous = await readManifest();
const next: Manifest = {};
let generated = 0;
let skipped = 0;
const stale: string[] = [];

let names: string[] = [];
try {
  names = (await fs.readdir(SOURCE_DIR)).sort();
} catch {
  console.error(`[static-variants] no source directory at ${SOURCE_DIR} — nothing to do.`);
  process.exit(0);
}

for (const name of names) {
  const ext = path.extname(name).toLowerCase();
  if (!SOURCE_EXT.has(ext)) continue; // skip SVG (vector) and WebP (already optimal)
  const abs = path.join(SOURCE_DIR, name);
  const stat = await fs.stat(abs);
  if (!stat.isFile()) continue;
  const publicPath = `${PUBLIC_PREFIX}/${name}`;
  const stem = name.slice(0, -ext.length);

  const bytes = await fs.readFile(abs);
  const sha256 = createHash('sha256').update(bytes).digest('hex').slice(0, 32);

  const prior = previous[publicPath];
  const unchanged = prior && prior.bytes === stat.size && prior.sha256 === sha256;
  if (unchanged && !force) {
    // Trust the manifest only if the files it names are actually present.
    const present = await Promise.all(
      prior.variants.map((v) => fs.access(path.join(ROOT, 'public', v.file.replace(/^\//, ''))).then(() => true, () => false)),
    );
    if (present.every(Boolean)) {
      next[publicPath] = prior;
      skipped++;
      continue;
    }
  }

  stale.push(publicPath);
  if (checkOnly) continue;

  const buf = bytes;
  const meta = await sharp(buf).metadata();
  const rotated = (meta.orientation ?? 0) >= 5;
  const srcW = (rotated ? meta.height : meta.width) ?? 0;
  const srcH = (rotated ? meta.width : meta.height) ?? 0;

  /*
    TARGET WIDTHS. The ladder (320/768/1600) as `processImage` applies it, plus
    one more: a variant at the SOURCE's own width when the source sits between
    the ladder's rungs.

    Without that last one the fix is half a fix. These originals are 1376px and
    1200px wide, so `lg` is skipped as an upscale and the widest WebP offered is
    768px. A desktop hero renders far wider than that, so the browser would step
    up to the only larger candidate available — the ~1 MB JPEG — and the desktop
    saving would evaporate while mobile improved. A full-width WebP means the
    JPEG original never needs to be a candidate at all.

    The source width is NOT added above the ladder's ceiling: a very large
    original stops at `lg`, exactly as the DAM path does.
  */
  const ladderMax = Math.max(...VARIANTS.map((v) => v.w));
  const targets = [
    ...VARIANTS.filter((v) => v.name === 'thumb' || srcW <= 0 || v.w < srcW).map((v) => v.w),
    ...(srcW > 0 && srcW < ladderMax ? [srcW] : []),
  ];

  const variants: VariantEntry[] = [];
  for (const target of [...new Set(targets)].sort((a, b) => a - b)) {
    const out = await sharp(buf)
      .rotate()
      .resize(target, null, { withoutEnlargement: true })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer({ resolveWithObject: true });
    /*
      CONTENT-ADDRESSED NAME. The width alone is not enough: if an editor ever
      replaces the source JPEG, `<stem>.768.webp` would be overwritten and
      anyone holding a long-cached copy would keep the old picture. Including
      the SOURCE's hash means new content produces new filenames, which is what
      makes the `immutable` cache header in `next.config.mjs` safe rather than
      a trap.
    */
    const file = `${PUBLIC_OUT_PREFIX}/${stem}.${out.info.width}.${sha256.slice(0, 8)}.webp`;
    await fs.mkdir(OUT_DIR, { recursive: true });
    await fs.writeFile(path.join(OUT_DIR, path.basename(file)), out.data);
    variants.push({ file, width: out.info.width, height: out.info.height, bytes: out.data.byteLength });
    generated++;
  }

  /*
    Remove this source's variants from a PREVIOUS content hash. Leaving them
    would accumulate dead megabytes in the repository on every image change.
    Scoped to this stem and to the generated naming pattern, so nothing a human
    put in the directory can be deleted by accident.
  */
  const keep = new Set(variants.map((v) => path.basename(v.file)));
  const isGeneratedVariantOf = (candidate: string): boolean => {
    if (!candidate.startsWith(`${stem}.`) || !candidate.endsWith('.webp')) return false;
    // `<stem>.<width>.<hash8>.webp` — the two segments between stem and suffix.
    const middle = candidate.slice(stem.length + 1, -'.webp'.length).split('.');
    return middle.length === 2
      && /^[0-9]+$/.test(middle[0])
      && /^[0-9a-f]{8}$/.test(middle[1]);
  };
  const existing = await fs.readdir(OUT_DIR).catch(() => [] as string[]);
  for (const candidate of existing) {
    if (!isGeneratedVariantOf(candidate) || keep.has(candidate)) continue;
    await fs.rm(path.join(OUT_DIR, candidate), { force: true });
    console.log(`[static-variants] removed stale ${candidate}`);
  }

  next[publicPath] = {
    width: srcW,
    height: srcH,
    bytes: stat.size,
    sha256,
    variants,
  };
  const saving = variants.length
    ? `${(100 - (variants[variants.length - 1].bytes / stat.size) * 100).toFixed(1)}% smaller at the largest variant`
    : 'no variants';
  console.log(
    `[static-variants] ${name} ${srcW}x${srcH} ${(stat.size / 1024).toFixed(1)}KB -> `
    + variants.map((v) => `${v.width}w ${(v.bytes / 1024).toFixed(1)}KB`).join(', ')
    + `  (${saving})`,
  );
}

if (checkOnly) {
  if (stale.length) {
    console.error(`[static-variants] stale: ${stale.join(', ')}`);
    console.error('[static-variants] run `npx tsx scripts/generate-static-image-variants.mts`');
    process.exit(1);
  }
  console.log(`[static-variants] up to date (${Object.keys(previous).length} sources).`);
  process.exit(0);
}

await fs.writeFile(MANIFEST, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
console.log(
  `[static-variants] ${Object.keys(next).length} sources, ${generated} variants written, ${skipped} unchanged.`,
);
