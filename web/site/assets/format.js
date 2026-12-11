/**
 * Output formats for command results. CSV and Markdown follow OpenCLI's own
 * renderers (src/output.ts) so a download matches what `opencli … -f csv`
 * prints, with one deliberate difference: nested objects are written as JSON
 * instead of "[object Object]".
 */

/** Keys OpenCLI treats as "this row is one block of text". */
const TEXT_KEYS = new Set(['response', 'content', 'markdown', 'text', 'value']);

/** @returns {Array<Record<string, unknown>>} */
export function toRows(data) {
  if (Array.isArray(data)) return data.map((row) => (row && typeof row === 'object' && !Array.isArray(row) ? row : { value: row }));
  if (data && typeof data === 'object') return [/** @type {Record<string, unknown>} */ (data)];
  if (data === null || data === undefined) return [];
  return [{ value: data }];
}

/** Declared columns first, then any extra keys the rows carry. */
export function resolveColumns(rows, declared) {
  if (Array.isArray(declared) && declared.length) return declared;
  const seen = new Set();
  for (const row of rows.slice(0, 50)) for (const key of Object.keys(row)) seen.add(key);
  return [...seen];
}

/** A single row with a single text field is shown as plain text, as the CLI does. */
export function soleText(rows) {
  if (rows.length !== 1) return null;
  const entries = Object.entries(rows[0]);
  if (entries.length !== 1 || !TEXT_KEYS.has(entries[0][0])) return null;
  return cellText(entries[0][1]);
}

export function cellText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

export function isHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\/[^\s<>"']+$/i.test(value);
}

/** Shorten a URL for display; the full address stays in the link itself. */
export function displayUrl(url, max = 48) {
  const text = url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** `rank` → `Rank`, as the CLI's table header does. */
export function columnLabel(name) {
  const text = String(name).replace(/[_-]+/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function csvCell(value) {
  const text = cellText(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(data, declared) {
  const rows = toRows(data);
  if (!rows.length) return '';
  const columns = resolveColumns(rows, declared);
  return [columns.map(csvCell).join(','), ...rows.map((row) => columns.map((c) => csvCell(row[c])).join(','))].join('\n');
}

function tsvCell(value) {
  return cellText(value).replace(/[\t\r\n]+/g, ' ');
}

/** Tab-separated, for pasting a table straight into a spreadsheet. */
export function toTsv(data, declared) {
  const rows = toRows(data);
  if (!rows.length) return '';
  const columns = resolveColumns(rows, declared);
  return [columns.join('\t'), ...rows.map((row) => columns.map((c) => tsvCell(row[c])).join('\t'))].join('\n');
}

function markdownCell(value) {
  return cellText(value).replace(/\|/g, '\\|').replace(/\r\n?|\n/g, '<br>');
}

export function toMarkdown(data, declared) {
  const rows = toRows(data);
  if (!rows.length) return '';
  const text = soleText(rows);
  if (text !== null) return text;
  const columns = resolveColumns(rows, declared);
  return [
    `| ${columns.map(markdownCell).join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${columns.map((c) => markdownCell(row[c])).join(' | ')} |`),
  ].join('\n');
}

/** `key: value` blocks separated by blank lines (the CLI's plain format). */
export function toPlain(data) {
  const rows = toRows(data);
  const text = soleText(rows);
  if (text !== null) return text;
  return rows
    .map((row) => Object.entries(row)
      .filter(([, value]) => cellText(value) !== '')
      .map(([key, value]) => `${key}: ${cellText(value)}`)
      .join('\n'))
    .join('\n\n');
}

export function toJson(data) {
  return JSON.stringify(data ?? null, null, 2);
}

/** Options OpenCLI passes to js-yaml (src/output.ts). */
export const YAML_OPTIONS = { sortKeys: false, lineWidth: 120, noRefs: true };

/** vi-VN number formatting: 1.226 and 0,8. */
export function formatCount(n) {
  return Number(n).toLocaleString('vi-VN');
}

export function formatSeconds(ms) {
  const seconds = ms / 1000;
  const digits = seconds < 10 ? 1 : 0;
  return `${seconds.toLocaleString('vi-VN', { minimumFractionDigits: digits, maximumFractionDigits: digits })} giây`;
}
