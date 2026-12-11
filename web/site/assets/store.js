/**
 * Catalog data: one index for the whole app, site details fetched on demand,
 * and the websites this browser added on top of it.
 */
import { readStore, writeStore } from './dom.js';
import { checkSiteRecord, feedSiteDetail, feedSiteRow, MAX_LOCAL_SITES, sameFeed, suggestSiteId } from './sites.js';

const SITES_KEY = 'hw.sites';

async function fetchJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`${url} trả về ${response.status}`);
  return response.json();
}

let indexPromise;
/** The loaded index. Websites added in this browser are inserted into `index.sites`. */
let index = null;
/** @type {Map<string, any>} */
const details = new Map();
/** @type {Map<string, Promise<any>>} */
const pending = new Map();
/** @type {Array<{ id: string, title: string, url: string, feed: string }>} */
let localSites = [];
/** @type {Set<() => void>} */
const listeners = new Set();

export function loadIndex() {
  indexPromise ??= fetchJson('/data/index.json').then(adopt).catch((err) => { indexPromise = undefined; throw err; });
  return indexPromise;
}

function adopt(data) {
  index = data;
  for (const site of index.sites) if (site.feed) details.set(site.id, feedSiteDetail(site));
  mergeLocalSites(readStore(SITES_KEY, []));
  window.addEventListener('storage', (event) => {
    // Another tab added or removed a website: show the same list here.
    if (event.key !== SITES_KEY && event.key !== null) return;
    mergeLocalSites(readStore(SITES_KEY, []));
    notify();
  });
  return index;
}

function sortSites() {
  index.sites.sort((a, b) => a.id.localeCompare(b.id, 'en'));
}

/** Replace this browser's websites in the index with `stored`, repairing what no longer fits. */
function mergeLocalSites(stored) {
  for (const site of index.sites.filter((s) => s.origin === 'mine')) details.delete(site.id);
  index.sites = index.sites.filter((s) => s.origin !== 'mine');
  const kept = [];
  let repaired = false;
  for (const raw of Array.isArray(stored) ? stored.slice(0, MAX_LOCAL_SITES) : []) {
    const checked = checkSiteRecord(raw);
    if (!checked.ok) { repaired = true; continue; }
    const site = checked.site;
    // The catalog itself may have gained this website, or this name, since it was added here.
    if (index.sites.some((s) => s.feed && sameFeed(s.feed, site.feed))) { repaired = true; continue; }
    if (index.sites.some((s) => s.id === site.id)) {
      site.id = suggestSiteId(site.url, (id) => index.sites.some((s) => s.id === id));
      repaired = true;
    }
    const row = feedSiteRow(site, 'mine');
    index.sites.push(row);
    details.set(row.id, feedSiteDetail(row));
    kept.push(site);
  }
  localSites = kept;
  sortSites();
  if (repaired) writeStore(SITES_KEY, localSites);
}

function notify() {
  for (const listener of [...listeners]) listener();
}

/** Run `listener` whenever a website is added to or removed from the catalog. */
export function onSitesChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The websites added in this browser, oldest first. */
export function getLocalSites() {
  return localSites.slice();
}

/** Whether a catalog name is in use. */
export function isSiteIdTaken(id) {
  return Boolean(index?.sites.some((s) => s.id === id));
}

/** The catalog entry that already reads this feed, if any. */
export function findSiteByFeed(feed) {
  return index?.sites.find((s) => s.feed && sameFeed(s.feed, feed)) ?? null;
}

/**
 * Add a website to this browser's catalog.
 * @param {{ id: string, title: string, url: string, feed: string }} record
 * @returns {{ ok: true, site: any, persisted: boolean } | { ok: false, message: string }}
 */
export function addLocalSite(record) {
  const checked = checkSiteRecord(record);
  if (!checked.ok) return checked;
  const site = checked.site;
  if (isSiteIdTaken(site.id)) return { ok: false, message: `Danh mục đã có website tên "${site.id}". Chọn tên khác.` };
  const twin = findSiteByFeed(site.feed);
  if (twin) return { ok: false, message: `Nguồn tin này đã có trong danh mục với tên "${twin.id}".` };
  if (localSites.length >= MAX_LOCAL_SITES) {
    return { ok: false, message: `Mỗi trình duyệt thêm được tối đa ${MAX_LOCAL_SITES} website. Xóa bớt một website rồi thêm lại.` };
  }
  const row = feedSiteRow(site, 'mine');
  index.sites.push(row);
  sortSites();
  details.set(row.id, feedSiteDetail(row));
  localSites = [...localSites, site];
  writeStore(SITES_KEY, localSites);
  // Storage can be blocked (private windows, strict settings); say so instead of losing the website silently.
  const saved = readStore(SITES_KEY, null);
  const persisted = Array.isArray(saved) && saved.some((s) => s?.id === site.id);
  notify();
  return { ok: true, site: row, persisted };
}

/**
 * Remove a website this browser added.
 * @returns {{ id: string, title: string, url: string, feed: string } | null} the removed record, for undo
 */
export function removeLocalSite(id) {
  const record = localSites.find((s) => s.id === id);
  if (!record) return null;
  localSites = localSites.filter((s) => s.id !== id);
  index.sites = index.sites.filter((s) => !(s.id === id && s.origin === 'mine'));
  details.delete(id);
  writeStore(SITES_KEY, localSites);
  notify();
  return record;
}

/** Detail of a site if it is already in memory. */
export function getDetail(site) {
  return details.get(site);
}

export function loadDetail(site) {
  if (details.has(site)) return Promise.resolve(details.get(site));
  if (!pending.has(site)) {
    pending.set(site, fetchJson(`/data/sites/${encodeURIComponent(site)}.json`)
      .then((detail) => { details.set(site, detail); return detail; })
      .finally(() => pending.delete(site)));
  }
  return pending.get(site);
}

/** Why a command does not run on the web, by catalog flag. */
export const BLOCK_REASONS = {
  b: 'Lệnh này điều khiển trình duyệt đã đăng nhập của bạn, nên chỉ chạy được trên máy của bạn.',
  x: 'Lệnh này thay đổi dữ liệu, nên honamweb không chạy nó trên máy chủ.',
  l: 'Lệnh này dùng tệp hoặc ứng dụng trên máy của bạn.',
  k: 'Lệnh này cần khóa API hoặc token riêng của bạn.',
  r: 'Website này từ chối yêu cầu gửi từ máy chủ của honamweb, nên lệnh chỉ chạy được trên máy của bạn.',
};

export const BLOCK_LABELS = {
  w: 'chạy trên web',
  b: 'cần trình duyệt',
  x: 'ghi dữ liệu',
  l: 'chạy trên máy',
  k: 'cần khóa riêng',
  r: 'website chặn máy chủ',
};
