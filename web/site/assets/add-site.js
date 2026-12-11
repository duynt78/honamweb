/**
 * "Thêm website": paste a website's address, pick one of the feeds honamweb
 * finds there, and the website joins the catalog with a `feed` command that
 * loads its latest items, like any other website.
 *
 * Finding uses OpenCLI's `rss find`, the preview and the command itself use
 * `rss read`, both through /api/run. The added website is kept in this browser.
 */
import { runQuery } from './cli.js';
import { clear, h } from './dom.js';
import { formatCount } from './format.js';
import { FEED_COMMAND, hostOf, MAX_TITLE_LENGTH, siteIdProblem, suggestSiteId, typedAddress } from './sites.js';
import { addLocalSite, findSiteByFeed, getLocalSites, isSiteIdTaken, onSitesChange, removeLocalSite } from './store.js';

const FIND_LIMIT = 5;
const PREVIEW_COUNT = 3;
const SHARED_FILE = 'web/sites.json';

const runHref = (line) => `#/?c=${encodeURIComponent(line)}`;
const siteHref = (id) => `#/site/${encodeURIComponent(id)}`;

/**
 * Call /api/run and keep what the box needs from the answer.
 * @returns {Promise<{ ok: true, data: any[] } | { ok: false, status: number, error: any, retryAfter: string | null }>}
 */
async function callApi(site, command, values, signal) {
  let response;
  try {
    response = await fetch(`/api/run?${runQuery(site, command, values)}`, { headers: { accept: 'application/json' }, signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    return { ok: false, status: 0, error: null, retryAfter: null };
  }
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (response.ok && body?.ok) return { ok: true, data: Array.isArray(body.data) ? body.data : [] };
  return { ok: false, status: response.status, error: body?.error ?? null, retryAfter: response.headers.get('retry-after') };
}

/** `2026-12-11T08:30:00+07:00` → `08:30 11/12/2026`, in the feed's own time zone. */
export function shortDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(String(value ?? ''));
  if (!m) return value ? String(value) : '';
  const day = `${m[3]}/${m[2]}/${m[1]}`;
  return m[4] ? `${m[4]}:${m[5]} ${day}` : day;
}

const FEED_KIND = { rss: 'RSS', atom: 'Atom', json: 'JSON Feed' };

/** What went wrong, in words, from a failed /api/run answer. */
function explainFailure(result, host, finding) {
  const detail = result.error?.message ?? '';
  if (result.status === 0) {
    return { title: 'Không kết nối được tới honamweb', text: 'Kiểm tra kết nối mạng rồi thử lại.', detail: '' };
  }
  if (result.status === 429) {
    const wait = Number(result.retryAfter) > 0 ? ` sau ${result.retryAfter} giây` : ' sau ít phút';
    return { title: 'Bạn tìm hơi nhanh', text: `Mỗi lần tìm, honamweb gửi nhiều yêu cầu tới website. Thử lại${wait}.`, detail: '' };
  }
  if (result.status === 404 && finding) {
    return {
      title: `Không thấy nguồn tin nào trên ${host}`,
      text: 'Website này không khai báo nguồn tin RSS, Atom hay JSON Feed. Nếu bạn biết địa chỉ nguồn tin (thường có dạng …/rss, …/feed hoặc kết thúc bằng .rss, .xml), dán thẳng địa chỉ đó vào ô.',
      detail: '',
    };
  }
  if (result.status === 404) {
    return { title: 'Nguồn tin này đang trống', text: 'Nguồn tin chưa có bài nào. Bạn vẫn thêm được; bài sẽ hiện khi website đăng.', detail: '' };
  }
  if (result.status === 400) {
    return { title: 'Địa chỉ này không dùng được', text: 'honamweb chỉ đọc địa chỉ web công khai, bắt đầu bằng http:// hoặc https://.', detail };
  }
  if (result.status === 504) {
    return { title: `${host} trả lời quá chậm`, text: 'Thử lại sau, hoặc dán thẳng địa chỉ nguồn tin nếu bạn biết.', detail };
  }
  return {
    title: `Không đọc được ${host}`,
    text: 'Website không trả lời, hoặc chặn yêu cầu gửi từ máy chủ của honamweb (máy chủ đặt ở nước ngoài). Thử lại sau, hoặc thử một trang khác của website.',
    detail,
  };
}

/**
 * @param {any} index
 * @returns {{ el: HTMLElement, show: (params: URLSearchParams) => void }}
 */
export function createAddSite(index) {
  /** @type {AbortController | null} */
  let finding = null;
  /** @type {{ address: string, host: string, feeds: any[] } | null} */
  let found = null;
  /** @type {Map<string, any>} feed URL → preview rows, or a failure */
  const previews = new Map();
  let undoTimer;

  const input = h('input', {
    type: 'text', id: 'add-url', inputmode: 'url', autocomplete: 'url', autocapitalize: 'none', spellcheck: 'false',
    placeholder: 'vnexpress.net', enterkeyhint: 'search', 'aria-describedby': 'add-url-help',
  });
  const findButton = h('button', { type: 'submit', class: 'btn primary', text: 'Tìm nguồn tin' });
  const form = h('form', { class: 'add-form', novalidate: true },
    h('label', { class: 'field grow', for: 'add-url' }, h('span', { class: 'field-name', text: 'Địa chỉ website' }), input),
    findButton);
  const stage = h('div', { class: 'add-stage', 'aria-live': 'polite' });
  const mineBox = h('div', { class: 'add-mine' });
  const notice = h('p', { class: 'add-notice', role: 'status' });

  const el = h('section', { class: 'add-site', id: 'them-website', 'aria-labelledby': 'add-site-title' },
    h('h2', { id: 'add-site-title', text: 'Thêm website' }),
    h('p', { class: 'add-intro', id: 'add-url-help' },
      'Dán địa chỉ một website có nguồn tin (RSS). honamweb tìm nguồn tin của nó, rồi thêm website vào danh mục với lệnh ',
      h('code', { class: 'cmdtext', text: FEED_COMMAND }),
      ' tải các bài mới nhất, chạy được như mọi website khác.'),
    form,
    stage,
    notice,
    mineBox);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    find(input.value);
  });

  async function find(text) {
    const address = typedAddress(text);
    notice.textContent = '';
    if (!address) {
      found = null;
      renderProblem({
        title: text.trim() ? 'Đây không phải địa chỉ web' : 'Nhập địa chỉ website',
        text: 'Ví dụ: vnexpress.net, https://tuoitre.vn hoặc địa chỉ nguồn tin như https://vnexpress.net/rss/tin-moi-nhat.rss.',
      });
      input.focus();
      return;
    }
    finding?.abort();
    const controller = new AbortController();
    finding = controller;
    const host = hostOf(address) || address;
    findButton.disabled = true;
    findButton.textContent = 'Đang tìm…';
    clear(stage).append(h('p', { class: 'add-progress', text: `Đang tìm nguồn tin trên ${host}. Việc này có thể mất tới 20 giây.` }));
    let result;
    try {
      result = await callApi('rss', 'find', { url: address, limit: String(FIND_LIMIT) }, controller.signal);
    } catch {
      return; // a newer search replaced this one
    } finally {
      if (finding === controller) {
        finding = null;
        findButton.disabled = false;
        findButton.textContent = 'Tìm nguồn tin';
      }
    }
    if (controller.signal.aborted) return;
    if (!result.ok) {
      found = null;
      renderProblem(explainFailure(result, host, true));
      return;
    }
    found = { address, host, feeds: result.data.filter((row) => typeof row?.url === 'string' && row.url) };
    if (found.feeds.length === 0) {
      renderProblem(explainFailure({ ok: false, status: 404 }, host, true));
      return;
    }
    renderChoices();
  }

  function renderProblem({ title, text, detail = '' }) {
    clear(stage).append(h('div', { class: 'add-problem' },
      h('p', { class: 'add-problem-title', text: title }),
      h('p', { text }),
      detail ? h('p', { class: 'fineprint', text: `Chi tiết: ${detail}` }) : null));
  }

  function renderChoices() {
    const { host, feeds, address } = found;
    const firstFree = feeds.findIndex((feed) => !findSiteByFeed(feed.url));
    const choices = h('fieldset', { class: 'feed-choices' },
      h('legend', { text: feeds.length === 1 ? `Tìm thấy 1 nguồn tin trên ${host}.` : `Tìm thấy ${feeds.length} nguồn tin trên ${host}. Chọn một nguồn.` }));
    feeds.forEach((feed, i) => {
      const twin = findSiteByFeed(feed.url);
      const radio = h('input', {
        type: 'radio', name: 'add-feed', value: String(i), id: `add-feed-${i}`,
        checked: i === firstFree || undefined, disabled: twin ? true : undefined,
      });
      radio.addEventListener('change', () => pick(i));
      const facts = [FEED_KIND[feed.type] ?? 'Nguồn tin', `${formatCount(feed.items ?? 0)} bài`];
      if (feed.updated) facts.push(`bài mới nhất ${shortDate(feed.updated)}`);
      choices.append(h('label', { class: twin ? 'feed-choice taken' : 'feed-choice', for: `add-feed-${i}` },
        radio,
        h('span', { class: 'feed-choice-text' },
          h('span', { class: 'feed-choice-title', text: feed.title || host }),
          h('span', { class: 'feed-choice-facts', text: twin ? `Đã có trong danh mục với tên ${twin.id}.` : `${facts.join(', ')}.` }),
          h('span', { class: 'feed-choice-url', text: feed.url }))));
    });

    const idInput = h('input', { type: 'text', id: 'add-id', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: '32' });
    const titleInput = h('input', { type: 'text', id: 'add-title', autocomplete: 'off', maxlength: String(MAX_TITLE_LENGTH) });
    const idHelp = h('span', { class: 'field-help', id: 'add-id-help', text: 'Dùng để gõ lệnh, ví dụ vnexpress feed. Chữ thường không dấu, số và dấu gạch ngang.' });
    idInput.setAttribute('aria-describedby', 'add-id-help');
    const preview = h('div', { class: 'add-preview' });
    const addButton = h('button', { type: 'submit', class: 'btn primary', text: 'Thêm vào danh mục' });
    const cancel = h('button', { type: 'button', class: 'btn', text: 'Hủy', onclick: reset });
    const confirm = h('form', { class: 'add-confirm', novalidate: true },
      preview,
      h('div', { class: 'add-names' },
        h('label', { class: 'field', for: 'add-id' }, h('span', { class: 'field-name', text: 'Tên trong danh mục' }), idInput, idHelp),
        h('label', { class: 'field grow', for: 'add-title' }, h('span', { class: 'field-name', text: 'Tên hiển thị' }), titleInput)),
      h('div', { class: 'actions' }, addButton, cancel));

    idInput.addEventListener('input', () => {
      const problem = siteIdProblem(idInput.value.trim());
      idHelp.textContent = idInput.value.trim() && problem ? problem : 'Dùng để gõ lệnh, ví dụ vnexpress feed. Chữ thường không dấu, số và dấu gạch ngang.';
      idHelp.classList.toggle('bad', Boolean(idInput.value.trim() && problem));
    });

    confirm.addEventListener('submit', (event) => {
      event.preventDefault();
      const chosen = selected();
      if (!chosen) { notice.textContent = 'Chọn một nguồn tin trước.'; return; }
      const id = idInput.value.trim();
      const problem = siteIdProblem(id);
      if (problem) {
        idHelp.textContent = problem;
        idHelp.classList.add('bad');
        idInput.focus();
        return;
      }
      const result = addLocalSite({ id, title: titleInput.value, url: address, feed: chosen.url });
      if (!result.ok) {
        idHelp.textContent = result.message;
        idHelp.classList.add('bad');
        idInput.focus();
        return;
      }
      renderAdded(result.site, result.persisted);
    });

    const selected = () => {
      const checked = choices.querySelector('input[name="add-feed"]:checked');
      return checked ? feeds[Number(checked.value)] : null;
    };

    function pick(i) {
      const feed = feeds[i];
      titleInput.value = (feed.title || host).slice(0, MAX_TITLE_LENGTH);
      showPreview(preview, feed);
    }

    idInput.value = suggestSiteId(address, isSiteIdTaken);
    clear(stage).append(choices);
    if (firstFree === -1) {
      stage.append(h('p', { class: 'add-progress', text: 'Mọi nguồn tin tìm thấy đã có trong danh mục.' }));
      return;
    }
    stage.append(confirm);
    pick(firstFree);
  }

  async function showPreview(box, feed) {
    const url = feed.url;
    box.dataset.feed = url;
    const paint = (...children) => { if (box.dataset.feed === url) clear(box).append(...children); };
    const title = h('p', { class: 'add-preview-title', text: 'Bài mới nhất trong nguồn này' });
    const cached = previews.get(url);
    if (!cached) paint(title, h('p', { class: 'add-progress', text: 'Đang tải…' }));
    const result = cached ?? await callApi('rss', 'read', { url, limit: String(PREVIEW_COUNT) }).catch(() => ({ ok: false, status: 0 }));
    if (result.ok) previews.set(url, result);
    if (!result.ok) {
      const problem = explainFailure(result, hostOf(url), false);
      paint(title, h('p', { class: 'add-progress', text: `${problem.title}. Bạn vẫn thêm được website; lệnh ${FEED_COMMAND} sẽ báo lỗi nếu nguồn tin vẫn không đọc được.` }));
      return;
    }
    paint(title, h('ol', { class: 'add-preview-list' }, result.data.map((row) => h('li', null,
      row.url && /^https?:\/\//i.test(row.url)
        ? h('a', { href: row.url, target: '_blank', rel: 'noopener noreferrer', text: row.title || row.url })
        : h('span', { text: row.title || '(không có tiêu đề)' }),
      row.date ? h('span', { class: 'add-preview-date', text: shortDate(row.date) }) : null))));
  }

  function renderAdded(site, persisted) {
    found = null;
    input.value = '';
    const line = `${site.id} ${FEED_COMMAND}`;
    clear(stage).append(h('div', { class: 'add-done' },
      h('p', { class: 'add-done-title' }, 'Đã thêm ', h('span', { class: 'cmdtext mark', text: site.id }), ' vào danh mục.'),
      persisted
        ? h('p', { text: 'Website được lưu trên trình duyệt này. Lần sau mở honamweb nó vẫn ở đây.' })
        : h('p', { class: 'add-warning', text: 'Trình duyệt này không cho lưu dữ liệu (có thể đang ở chế độ ẩn danh), nên website sẽ mất khi bạn tải lại trang.' }),
      h('div', { class: 'actions' },
        h('a', { class: 'btn primary', href: runHref(line), text: `Chạy ${line}` }),
        h('a', { class: 'btn', href: siteHref(site.id), text: 'Mở trang website' }),
        h('button', { type: 'button', class: 'btn', text: 'Thêm website khác', onclick: () => { reset(); input.focus(); } }))));
  }

  function reset() {
    finding?.abort();
    finding = null;
    found = null;
    findButton.disabled = false;
    findButton.textContent = 'Tìm nguồn tin';
    clear(stage);
  }

  function renderMine() {
    const mine = getLocalSites();
    clear(mineBox);
    if (mine.length === 0) {
      mineBox.append(h('p', { class: 'fineprint' },
        'Website bạn thêm chỉ lưu trên trình duyệt này. Muốn mọi người dùng honamweb cùng thấy, thêm website vào tệp ',
        h('a', { href: `${index.repo}/blob/main/${SHARED_FILE}`, target: '_blank', rel: 'noopener', text: SHARED_FILE }),
        ' trong kho mã. ',
        h('a', { href: '#/gioi-thieu?muc=them-website', text: 'Xem hướng dẫn' }), '.'));
      return;
    }
    mineBox.append(
      h('h3', { text: `Website bạn đã thêm (${mine.length})` }),
      h('ul', { class: 'mine-list' }, mine.map((site) => h('li', null,
        h('a', { class: 'mine-name', href: siteHref(site.id) },
          h('span', { class: 'cmdtext mark', text: site.id }),
          h('span', { class: 'mine-title', text: site.title })),
        h('span', { class: 'mine-host', text: hostOf(site.feed) }),
        h('span', { class: 'mine-actions' },
          h('a', { class: 'linklike', href: runHref(`${site.id} ${FEED_COMMAND}`), text: 'Chạy' }),
          h('button', { type: 'button', class: 'linklike', text: 'Xóa', 'aria-label': `Xóa ${site.id}`, onclick: () => remove(site.id) }))))),
      h('p', { class: 'fineprint' },
        'Lưu trên trình duyệt này. Muốn mọi người cùng thấy, thêm vào ',
        h('a', { href: `${index.repo}/blob/main/${SHARED_FILE}`, target: '_blank', rel: 'noopener', text: SHARED_FILE }),
        '. ', h('a', { href: '#/gioi-thieu?muc=them-website', text: 'Xem hướng dẫn' }), '.'));
  }

  function remove(id) {
    const record = removeLocalSite(id);
    if (!record) return;
    clearTimeout(undoTimer);
    clear(notice).append(`Đã xóa ${record.id}. `, h('button', {
      type: 'button', class: 'linklike', text: 'Hoàn tác',
      onclick: () => {
        const result = addLocalSite(record);
        notice.textContent = result.ok ? `Đã thêm lại ${record.id}.` : result.message;
      },
    }));
    undoTimer = setTimeout(() => { notice.textContent = ''; }, 12_000);
  }

  onSitesChange(renderMine);
  renderMine();

  return {
    el,
    /** `?them=<address>` fills the box, e.g. from the runner's "unknown website" answer. */
    show(params) {
      if (!params.has('them')) return;
      const text = params.get('them') ?? '';
      if (text && text !== input.value) {
        input.value = text;
        reset();
      }
      el.scrollIntoView({ block: 'start' });
      input.focus({ preventScroll: true });
    },
  };
}
