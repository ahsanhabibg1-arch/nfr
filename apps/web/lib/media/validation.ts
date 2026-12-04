/**
 * Upload validation (Batch 05 §5). Pure module (no server-only) so it is unit-
 * testable directly. The browser-supplied MIME is NEVER trusted — the real type
 * is detected from the file's magic bytes. Only JPEG, PNG and WebP are accepted
 * (SVG rejected per the owner decision: active-content/XSS risk).
 */
export class MediaValidationError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface DetectedType {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'video/mp4' | 'video/webm';
  ext: 'jpg' | 'png' | 'webp' | 'mp4' | 'webm';
  format: 'jpeg' | 'png' | 'webp' | 'mp4' | 'webm';
  /**
   * MON-01-PRO — which PIPELINE this file goes down.
   *
   * `image` is everything that existed before and is processed by `sharp` into
   * derivatives. `video` is stored as-is: there is no transcoding here, no
   * `ffmpeg`, and no thumbnail extraction, because §4 asks for "the smallest
   * secure, reusable extension required" and a transcoding pipeline is neither
   * small nor required — a promotional loop is an operator-prepared 5–10 second
   * file, and §7 states its recommended format and size rather than generating
   * them.
   *
   * It is a field on the detected type rather than a separate function so that
   * every caller that already switches on the detection result is forced to
   * consider it, instead of assuming every upload is an image the way the
   * previous code silently did.
   */
  kind: 'image' | 'video';
}

export const DEFAULT_MAX_BYTES = Number(process.env.MEDIA_MAX_BYTES || 15 * 1024 * 1024); // 15 MB

/**
 * MON-01-PRO — the video ceiling, separate from the image one.
 *
 * §7's recommended budget is 1–3 MB for desktop and under 1 MB for mobile, so
 * 20 MB is a generous HARD limit rather than a target: it exists to stop a
 * 200 MB camera original being pushed through the request body, not to express
 * an opinion about promotional video weight. The editor states the real target
 * beside the upload control.
 */
export const DEFAULT_MAX_VIDEO_BYTES = Number(process.env.MEDIA_MAX_VIDEO_BYTES || 20 * 1024 * 1024);

/**
 * MON-01-PRO — the MP4 brands this accepts.
 *
 * An `ftyp` box alone is not enough: the ISO base media format also carries
 * `.mov`, `.m4a`, `.3gp` and `.heic`, and HEIC in particular is an IMAGE the
 * image pipeline cannot read and the owner decision already excludes. So the
 * brand is checked against the list of containers a browser's `<video>` element
 * will actually play.
 */
const MP4_BRANDS = ['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'mmp4', 'M4V ', 'dash'];

/**
 * Detect a supported VIDEO from its leading bytes; null if unsupported.
 *
 * The same rule as the image detector: the browser-declared MIME is never
 * trusted, the magic bytes decide. WebM additionally requires its `DocType` to
 * say `webm`, because WebM and Matroska share the EBML signature and an `.mkv`
 * renamed to `.webm` would be stored successfully and then fail to play for
 * every visitor.
 */
export function detectVideoType(buf: Buffer): DetectedType | null {
  if (buf.length < 16) return null;

  // MP4 / ISO base media: a size-prefixed `ftyp` box with a playable brand.
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (MP4_BRANDS.includes(brand)) {
      return { mime: 'video/mp4', ext: 'mp4', format: 'mp4', kind: 'video' };
    }
    return null;
  }

  // WebM: EBML magic, then `webm` as the DocType inside the EBML header.
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    const head = buf.toString('binary', 0, Math.min(buf.length, 128));
    if (head.includes('webm')) {
      return { mime: 'video/webm', ext: 'webm', format: 'webm', kind: 'video' };
    }
    return null;
  }

  return null;
}

/** Detect a supported raster image from its leading bytes; null if unsupported. */
export function detectImageType(buf: Buffer): DetectedType | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg', format: 'jpeg', kind: 'image' };
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { mime: 'image/png', ext: 'png', format: 'png', kind: 'image' };
  }
  // WebP: "RIFF" .... "WEBP"
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp', format: 'webp', kind: 'image' };
  }
  return null;
}

/** Sanitize an original filename to a safe basename (no path, no traversal). */
export function sanitizeFilename(name: string): string {
  const base = (name || 'upload').split(/[\\/]/).pop() || 'upload'; // strip any path
  const dot = base.lastIndexOf('.');
  const stem = (dot > 0 ? base.slice(0, dot) : base)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 80) || 'upload';
  return stem;
}

export interface ValidatedUpload {
  type: DetectedType;
  bytes: number;
  safeStem: string;
}

/**
 * Validate raw upload bytes. Throws MediaValidationError on any failure:
 *  - empty / oversized
 *  - unsupported signature (incl. SVG, GIF, HEIC, PDFs, executables, …)
 *  - declared MIME that contradicts the real signature
 */
export function validateUpload(
  buf: Buffer,
  originalName: string,
  declaredMime: string | null | undefined,
  maxBytes: number = DEFAULT_MAX_BYTES,
  /**
   * MON-01-PRO — the video ceiling, applied only once the file is KNOWN to be a
   * video.
   *
   * A separate parameter rather than one combined limit, because the two limits
   * mean different things: 15 MB is generous for a promotional still and
   * stingy for ten seconds of 1080p. Defaulted, so every existing caller is
   * unchanged.
   */
  maxVideoBytes: number = DEFAULT_MAX_VIDEO_BYTES,
): ValidatedUpload {
  if (!buf || buf.length === 0) throw new MediaValidationError('empty', 'The uploaded file is empty.');

  /**
   * DETECT FIRST, THEN APPLY THE RIGHT LIMIT.
   *
   * The order matters: checking the image limit before knowing the kind would
   * refuse a legitimate 18 MB video as "too large" with a message about
   * images. Detection reads the first bytes of a buffer that is already in
   * memory, so nothing is paid for doing it first.
   */
  const type = detectImageType(buf) ?? detectVideoType(buf);
  if (!type) {
    throw new MediaValidationError(
      'unsupported_type',
      'Unsupported file type. Allowed: JPEG, PNG and WebP images, MP4 and WebM video. (SVG, GIF and other types are not permitted.)',
    );
  }

  const limit = type.kind === 'video' ? maxVideoBytes : maxBytes;
  if (buf.length > limit) {
    throw new MediaValidationError(
      'too_large',
      `${type.kind === 'video' ? 'Video' : 'File'} exceeds the ${Math.round(limit / (1024 * 1024))} MB limit.`,
    );
  }
  const basename = (originalName || '').split(/[\\/]/).pop() || '';
  const suppliedExt = basename.includes('.') ? basename.split('.').pop()!.toLowerCase() : '';
  const allowedExts = type.ext === 'jpg'
    ? ['jpg', 'jpeg']
    : type.ext === 'mp4' ? ['mp4', 'm4v'] : [type.ext];
  if (suppliedExt && !allowedExts.includes(suppliedExt)) {
    throw new MediaValidationError('unsafe_extension', `Filename extension (.${suppliedExt}) does not match the detected ${type.format} ${type.kind} type.`);
  }
  // If the browser declared a MIME, it must not contradict the real signature.
  const family = type.kind === 'video' ? 'video/' : 'image/';
  if (declaredMime && declaredMime.startsWith(family) && declaredMime !== type.mime) {
    // tolerate image/jpg vs image/jpeg
    const norm = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;
    if (norm !== type.mime) {
      throw new MediaValidationError('mime_mismatch', `Declared type (${declaredMime}) does not match the actual file content (${type.mime}).`);
    }
  }
  /**
   * A declared type from the WRONG FAMILY is refused outright.
   *
   * `image/png` on a file whose bytes are an MP4 is not a near-miss worth
   * tolerating — it is either a confused client or a deliberate attempt to have
   * the file treated as something it is not, and the one place that distinction
   * matters is the branch below that decides whether `sharp` ever sees these
   * bytes.
   */
  if (
    declaredMime
    && !declaredMime.startsWith(family)
    && (declaredMime.startsWith('image/') || declaredMime.startsWith('video/'))
  ) {
    throw new MediaValidationError('mime_mismatch', `Declared type (${declaredMime}) does not match the actual file content (${type.mime}).`);
  }
  return { type, bytes: buf.length, safeStem: sanitizeFilename(originalName) };
}
