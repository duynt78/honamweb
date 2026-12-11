/** Catalog data: one index for the whole app, site details fetched on demand. */

async function fetchJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`${url} trả về ${response.status}`);
  return response.json();
}

let indexPromise;
/** @type {Map<string, any>} */
const details = new Map();
/** @type {Map<string, Promise<any>>} */
const pending = new Map();

export function loadIndex() {
  indexPromise ??= fetchJson('/data/index.json').catch((err) => { indexPromise = undefined; throw err; });
  return indexPromise;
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
