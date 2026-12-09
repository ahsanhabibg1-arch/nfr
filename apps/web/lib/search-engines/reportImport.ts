import { createHash } from 'node:crypto';
import type { SearchProvider } from './capabilities';

export interface ParsedReportRow { url: string | null; status: string; reason: string | null; count: number | null; fingerprint: string }
export interface ParsedOfficialReport { reportDate: string; rows: ParsedReportRow[]; aggregate: Record<string, number>; fileHash: string; format: string; mode: 'aggregate' | 'url_examples' }

function csvRows(input: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let field = ''; let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
  if (quoted) throw new Error('CSV contains an unterminated quoted field.');
  return rows.filter((r) => r.some((v) => v.trim()));
}
const normalized = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
const hash = (v: string) => createHash('sha256').update(v).digest('hex');

export function parseOfficialIndexingCsv(input: string, options: { provider: SearchProvider; propertyRef: string; reportDate: string }): ParsedOfficialReport {
  if (Buffer.byteLength(input, 'utf8') > 5_000_000) throw new Error('CSV exceeds the 5 MB import limit.');
  const reportDate = new Date(`${options.reportDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.reportDate) || Number.isNaN(reportDate.getTime()) || reportDate.toISOString().slice(0, 10) !== options.reportDate) throw new Error('Report date must be a real YYYY-MM-DD date.');
  const parsed = csvRows(input.replace(/^\uFEFF/, ''));
  if (parsed.length < 2) throw new Error('CSV must contain a header and at least one data row.');
  const headers = parsed[0].map(normalized);
  const find = (...names: string[]) => headers.findIndex((h) => names.includes(h));
  const urlIndex = find('url', 'page', 'example url');
  let statusIndex = find('status', 'page indexing', 'coverage', 'verdict', 'index status');
  let reasonIndex = find('reason', 'issue', 'coverage state');
  const countIndex = find('count', 'pages', 'affected pages');
  if (urlIndex >= 0 && countIndex >= 0) throw new Error('CSV is ambiguous: URL examples and aggregate counts must be imported separately.');
  let format: string; let mode: ParsedOfficialReport['mode']; let allowed: Set<string>;
  if (options.provider === 'GOOGLE_SEARCH_CONSOLE' && urlIndex < 0 && headers.includes('reason') && headers.includes('pages')) {
    format = 'google-page-indexing-summary'; mode = 'aggregate'; statusIndex = headers.indexOf('reason'); reasonIndex = headers.indexOf('source'); allowed = new Set(['reason', 'source', 'validation', 'trend', 'pages']);
  } else if (options.provider === 'GOOGLE_SEARCH_CONSOLE' && urlIndex >= 0 && statusIndex >= 0 && countIndex < 0) {
    format = 'google-url-status-examples'; mode = 'url_examples'; allowed = new Set(['url', 'page', 'example url', 'status', 'page indexing', 'coverage', 'verdict', 'reason', 'issue', 'coverage state', 'last crawled']);
  } else if (options.provider === 'BING_WEBMASTER' && urlIndex >= 0 && statusIndex >= 0 && countIndex < 0) {
    format = 'bing-url-index-status'; mode = 'url_examples'; allowed = new Set(['url', 'index status', 'status', 'reason', 'last crawled', 'http code']);
  } else if (options.provider === 'BING_WEBMASTER' && urlIndex < 0 && statusIndex >= 0 && countIndex >= 0) {
    format = 'bing-index-status-summary'; mode = 'aggregate'; allowed = new Set(['index status', 'status', 'reason', 'count', 'pages']);
  } else throw new Error(`Unsupported or ambiguous ${options.provider} export format.`);
  const unsupported = headers.filter((header) => !allowed.has(header)); if (unsupported.length) throw new Error(`Unsupported column(s) for ${format}: ${unsupported.join(', ')}.`);

  const domainProperty = options.propertyRef.startsWith('sc-domain:'); const property = domainProperty ? options.propertyRef.slice(10) : new URL(options.propertyRef).hostname;
  const urlPrefix = domainProperty ? null : new URL(options.propertyRef).href;
  const seen = new Set<string>(); const rows: ParsedReportRow[] = []; const aggregate: Record<string, number> = {};
  for (const raw of parsed.slice(1)) {
    const status = raw[statusIndex]?.trim(); if (!status) continue;
    let url: string | null = null;
    if (urlIndex >= 0 && raw[urlIndex]?.trim()) {
      try { const u = new URL(raw[urlIndex].trim()); const inScope = domainProperty ? (u.hostname === property || u.hostname.endsWith(`.${property}`)) : u.href.startsWith(urlPrefix!); if (!inScope) throw new Error(); url = u.href; }
      catch { throw new Error(`Imported URL is outside the selected property: ${raw[urlIndex].trim()}`); }
    }
    const reason = reasonIndex >= 0 ? raw[reasonIndex]?.trim() || null : null;
    const count = countIndex >= 0 && raw[countIndex]?.trim() ? Number(raw[countIndex]) : null;
    if (count !== null && (!Number.isSafeInteger(count) || count < 0)) throw new Error('Aggregate counts must be non-negative integers.');
    const fingerprint = hash(JSON.stringify([url, status, reason, count]));
    if (seen.has(fingerprint)) throw new Error('CSV contains duplicate entries.');
    seen.add(fingerprint); rows.push({ url, status, reason, count, fingerprint });
    aggregate[status] = (aggregate[status] ?? 0) + (count ?? 1);
  }
  if (!rows.length) throw new Error('CSV contains no usable rows.');
  return { reportDate: options.reportDate, rows, aggregate, fileHash: hash(input), format, mode };
}
