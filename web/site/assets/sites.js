/**
 * Websites added to the catalog by address.
 *
 * An entry is a website plus the feed that carries its latest items. Entries
 * come from two places: web/sites.json in the repository (every visitor sees
 * them) and the "Thêm website" box on the catalog page (kept in one browser).
 * Either way an entry becomes an ordinary catalog site with one command,
 * `feed`, which runs OpenCLI's `rss read` on the entry's feed.
 *
 * Pure functions, shared by the build script, the app and the tests.
 */
import { LOCAL_ONLY_COMMANDS, quote } from './cli.js';

export const FEED_COMMAND = 'feed';
export const FEED_COLUMNS = ['rank', 'title', 'date', 'summary', 'url'];
export const FEED_DEFAULT_LIMIT = 20;
export const FEED_MAX_LIMIT = 100;
/** The command a `feed` shortcut really runs. */
export const FEED_RUNNER = { site: 'rss', command: 'read' };
/** /api/run accepts argument values up to this length, and the feed address travels as one. */
export const MAX_FEED_URL_LENGTH = 400;
export const MAX_TITLE_LENGTH = 80;
/** How many websites one browser may add. */
export const MAX_LOCAL_SITES = 50;

const ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
/** Words the command line already gives a meaning to. */
const RESERVED_IDS = new Set([...LOCAL_ONLY_COMMANDS, 'opencli', 'list', 'help']);

function squash(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/** @returns {string} the normalized address, or '' when it is not an http(s) URL */
export function httpUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return '';
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (url.username || url.password) return '';
    return url.href;
  } catch { return ''; }
}

export function hostOf(address) {
  try { return new URL(address).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/**
 * What a person types into an address box, as a URL: `vnexpress.net` → `https://vnexpress.net/`.
 * @returns {string} '' when the text cannot be a web address
 */
export function typedAddress(text) {
  const raw = String(text ?? '').trim();
  if (raw === '' || /\s/.test(raw)) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/\//, '')}`;
  const url = httpUrl(withScheme);
  if (!url) return '';
  const host = new URL(url).hostname;
  return host.includes('.') ? url : '';
}

/**
 * Why a name cannot be used for a website, in words for the person choosing it.
 * @returns {string} '' when the name is fine
 */
export function siteIdProblem(id) {
  if (id === '') return 'Đặt một tên cho website.';
  if (!ID_PATTERN.test(id)) return 'Tên gồm chữ thường không dấu, số và dấu gạch ngang, dài từ 2 đến 32 ký tự. Ví dụ: vnexpress.';
  if (RESERVED_IDS.has(id)) return `"${id}" là một lệnh có sẵn của OpenCLI. Chọn tên khác.`;
  return '';
}

/**
 * Validate one entry of web/sites.json or of a browser's own list.
 * @param {unknown} raw
 * @returns {{ ok: true, site: { id: string, title: string, url: string, feed: string } } | { ok: false, message: string }}
 */
export function checkSiteRecord(raw) {
  const fail = (message) => ({ ok: false, message });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('Mỗi website là một đối tượng dạng { "id": …, "title": …, "url": …, "feed": … }.');
  }
  const record = /** @type {Record<string, unknown>} */ (raw);
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const idProblem = siteIdProblem(id);
  if (idProblem) return fail(idProblem);
  const feed = httpUrl(record.feed);
  if (!feed) return fail(`"feed" của ${id} phải là địa chỉ http(s) của nguồn tin.`);
  if (feed.length > MAX_FEED_URL_LENGTH) return fail(`"feed" của ${id} dài quá ${MAX_FEED_URL_LENGTH} ký tự.`);
  const hasUrl = record.url !== undefined && record.url !== null && record.url !== '';
  const url = hasUrl ? httpUrl(record.url) : `${new URL(feed).origin}/`;
  if (!url) return fail(`"url" của ${id} phải là địa chỉ http(s) của website.`);
  const title = squash(typeof record.title === 'string' ? record.title : '').slice(0, MAX_TITLE_LENGTH) || id;
  return { ok: true, site: { id, title, url, feed } };
}

/**
 * Validate a whole list (web/sites.json).
 * @param {unknown} list
 * @param {Iterable<string>} takenIds names the catalog already uses
 * @returns {{ sites: Array<{ id: string, title: string, url: string, feed: string }>, problems: string[] }}
 */
export function checkSiteList(list, takenIds = []) {
  const problems = [];
  const sites = [];
  if (!Array.isArray(list)) return { sites, problems: ['Tệp phải là một mảng JSON: [ { … }, { … } ].'] };
  const taken = new Set(takenIds);
  list.forEach((raw, i) => {
    const where = `Mục thứ ${i + 1}`;
    const checked = checkSiteRecord(raw);
    if (!checked.ok) { problems.push(`${where}: ${checked.message}`); return; }
    if (taken.has(checked.site.id)) { problems.push(`${where}: tên "${checked.site.id}" đã có trong danh mục.`); return; }
    taken.add(checked.site.id);
    sites.push(checked.site);
  });
  return { sites, problems };
}

/** Two addresses of the same feed, give or take a trailing slash and the letter case of the host. */
export function sameFeed(a, b) {
  const key = (address) => {
    try {
      const url = new URL(address);
      return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}`;
    } catch { return String(address); }
  };
  return key(a) === key(b);
}

const SECOND_LEVEL = new Set(['com', 'net', 'org', 'edu', 'gov', 'co', 'ac']);
const DULL_LABELS = new Set(['www', 'm', 'mobile', 'rss', 'feed', 'feeds']);

/**
 * A short catalog name for a website: `www.vnexpress.net` → `vnexpress`, `blog.example.com` → `example-blog`.
 * @param {string} address
 * @param {(id: string) => boolean} [isTaken]
 */
export function suggestSiteId(address, isTaken = () => false) {
  let host = '';
  try { host = new URL(address).hostname; } catch { host = String(address ?? ''); }
  let labels = host.toLowerCase().split('.').filter(Boolean);
  if (labels.length > 1) labels.pop();
  if (labels.length > 1 && SECOND_LEVEL.has(labels[labels.length - 1])) labels.pop();
  const kept = labels.filter((label) => !DULL_LABELS.has(label));
  if (kept.length) labels = kept;
  let base = labels.reverse().join('-').replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 28).replace(/-+$/, '');
  if (base.length < 2 || siteIdProblem(base)) base = base.length >= 1 && !siteIdProblem(`${base}-web`) ? `${base}-web` : 'website';
  if (!isTaken(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${n}`;
    if (!isTaken(candidate)) return candidate;
  }
  return base;
}

/** The catalog index row of an added website. `origin` is `shared` (web/sites.json) or `mine` (this browser). */
export function feedSiteRow(site, origin) {
  return {
    id: site.id,
    title: site.title,
    domain: hostOf(site.url),
    commands: [[FEED_COMMAND, `Bài mới nhất của ${site.title}`, 'w', 0]],
    origin,
    url: site.url,
    feed: site.feed,
  };
}

/** The OpenCLI command line a `feed` shortcut stands for. */
export function feedRunnerLine(feed, limit) {
  const base = `${FEED_RUNNER.site} ${FEED_RUNNER.command} ${quote(feed)}`;
  return limit === undefined || limit === '' || String(limit) === String(FEED_DEFAULT_LIMIT) ? base : `${base} --limit ${quote(limit)}`;
}

/**
 * The detail record of an added website, in the shape of the files under /data/sites/.
 * @param {ReturnType<typeof feedSiteRow>} row
 */
export function feedSiteDetail(row) {
  const description = row.commands[0][1];
  const columns = FEED_COLUMNS.join(', ');
  const equivalent = `opencli ${feedRunnerLine(row.feed)}`;
  const origin = row.origin === 'mine'
    ? 'Website này do bạn thêm trên trình duyệt này.'
    : 'Website này được thêm riêng cho honamweb.';
  const footer = [
    `${origin} Lệnh ${FEED_COMMAND} đọc nguồn tin của nó:`,
    `  ${row.feed}`,
    'Lệnh OpenCLI tương ứng:',
    `  ${equivalent}`,
  ].join('\n');
  const command = {
    name: FEED_COMMAND,
    description,
    access: 'read',
    strategy: 'public',
    browser: false,
    web: 'w',
    args: [{ name: 'limit', type: 'int', default: FEED_DEFAULT_LIMIT, help: `Số bài muốn lấy, từ 1 đến ${FEED_MAX_LIMIT}` }],
    columns: FEED_COLUMNS,
    aliases: [],
    defaultFormat: null,
    example: equivalent,
    source: 'clis/rss/read.js',
    help: [
      `Cách dùng: ${row.id} ${FEED_COMMAND} [--limit <số>]`,
      '',
      `${description}.`,
      '',
      'Tùy chọn:',
      `  --limit <số>  Số bài muốn lấy, từ 1 đến ${FEED_MAX_LIMIT}. Mặc định: ${FEED_DEFAULT_LIMIT}`,
      '',
      `Cột trả về: ${columns}`,
      '',
      footer,
    ].join('\n'),
    run: { site: FEED_RUNNER.site, command: FEED_RUNNER.command, args: { url: row.feed } },
  };
  return {
    id: row.id,
    title: row.title,
    domain: row.domain,
    doc: null,
    origin: row.origin,
    url: row.url,
    feed: row.feed,
    help: [
      `Cách dùng: ${row.id} <lệnh> [tùy chọn]`,
      '',
      'Lệnh:',
      `  ${FEED_COMMAND} [--limit <số>]  ${description}`,
      '',
      footer,
    ].join('\n'),
    examples: [{ label: 'Năm bài mới nhất', line: `${row.id} ${FEED_COMMAND} --limit 5`, command: FEED_COMMAND }],
    commands: [command],
  };
}

/** Live totals of a catalog index, counting websites added after the build. */
export function countCatalog(index) {
  let commands = 0;
  let webSites = 0;
  let webCommands = 0;
  for (const site of index.sites) {
    const web = site.commands.filter((c) => c[2] === 'w').length;
    commands += site.commands.length;
    webCommands += web;
    if (web > 0) webSites++;
  }
  return { sites: index.sites.length, commands, webSites, webCommands };
}
