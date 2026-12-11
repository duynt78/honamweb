/** The catalog: every website and command OpenCLI knows, and each website's page. */
import { createAddSite } from './add-site.js';
import { clear, code, copyButton, h } from './dom.js';
import { formatCount } from './format.js';
import { countCatalog, FEED_COMMAND, feedRunnerLine } from './sites.js';
import { BLOCK_LABELS, BLOCK_REASONS, loadDetail, onSitesChange, removeLocalSite } from './store.js';

const WHERE = [
  { id: 'all', label: 'Tất cả' },
  { id: 'web', label: 'Chạy trên web' },
  { id: 'local', label: 'Chạy trên máy' },
];
const MAX_MATCHES = 80;

function runHref(line) {
  return `#/?c=${encodeURIComponent(line)}`;
}

function siteHref(id) {
  return `#/site/${encodeURIComponent(id)}`;
}

function fold(text) {
  return String(text).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
}

/**
 * @param {any} index
 * @returns {{ el: HTMLElement, show: (params: URLSearchParams) => void }}
 */
export function createCatalog(index) {
  let where = 'all';
  let query = '';
  let timer;

  const search = h('input', {
    type: 'search', id: 'catalog-q', class: 'search', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
    placeholder: 'hackernews, weather, search…', enterkeyhint: 'search',
  });
  const filters = h('div', { class: 'views', role: 'group', 'aria-label': 'Nơi chạy lệnh' });
  const summary = h('p', { class: 'catalog-summary', role: 'status' });
  const results = h('div', { class: 'catalog-results' });
  const lede = h('p', { class: 'lede' });
  const addSite = createAddSite(index);

  function renderLede() {
    const counts = countCatalog(index);
    const added = index.sites.filter((site) => site.feed).length;
    clear(lede).append(
      `Danh mục có ${formatCount(counts.sites)} website với ${formatCount(counts.commands)} lệnh`,
      added ? `, trong đó ${formatCount(added)} website được thêm bằng nguồn tin. ` : '. ',
      h('span', { class: 'mark', text: 'Tên được tô vàng' }),
      ' là chạy được ngay trên web; phần còn lại chạy trên máy của bạn.');
  }
  renderLede();

  const el = h('div', { class: 'catalog' },
    h('h1', { text: 'Danh mục' }),
    lede,
    addSite.el,
    h('div', { class: 'catalog-tools' },
      h('label', { class: 'field grow' }, h('span', { class: 'field-name', text: 'Tìm website hoặc lệnh' }), search),
      filters),
    summary,
    results);

  onSitesChange(() => {
    renderLede();
    if (el.isConnected) render();
  });

  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { query = search.value.trim(); syncHash(); render(); }, 120);
  });

  function syncHash() {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (where !== 'all') params.set('o', where);
    const text = params.toString();
    history.replaceState(null, '', text ? `#/danh-muc?${text}` : '#/danh-muc');
  }

  function renderFilters() {
    clear(filters);
    for (const item of WHERE) {
      filters.append(h('button', {
        type: 'button', class: 'view', 'aria-pressed': String(item.id === where), text: item.label,
        onclick: () => { where = item.id; syncHash(); render(); },
      }));
    }
  }

  const keep = (flag) => where === 'all' || (where === 'web' ? flag === 'w' : flag !== 'w');

  function render() {
    renderFilters();
    clear(results);
    if (query) renderMatches();
    else renderIndex();
  }

  function renderIndex() {
    const sites = index.sites
      .map((site) => ({ site, commands: site.commands.filter((c) => keep(c[2])) }))
      .filter((entry) => entry.commands.length > 0);
    const commandCount = sites.reduce((sum, entry) => sum + entry.commands.length, 0);
    summary.textContent = `${formatCount(sites.length)} website, ${formatCount(commandCount)} lệnh.`;

    const list = h('ul', { class: 'index' });
    let letter = '';
    for (const { site, commands } of sites) {
      const initial = /^[a-z]/i.test(site.id) ? site.id[0].toLowerCase() : '0–9';
      if (initial !== letter) {
        letter = initial;
        list.append(h('li', { class: 'index-letter', 'aria-hidden': 'true', text: letter }));
      }
      const hasWeb = site.commands.some((c) => c[2] === 'w');
      const title = fold(site.id).replace(/[^a-z0-9]/g, '') === fold(site.title).replace(/[^a-z0-9]/g, '') ? '' : site.title;
      list.append(h('li', null, h('a', { href: siteHref(site.id) },
        h('span', { class: hasWeb ? 'cmdtext mark' : 'cmdtext', text: site.id }),
        site.origin === 'mine' ? h('span', { class: 'index-tag', text: 'bạn thêm' }) : null,
        title ? h('span', { class: 'index-title', text: title }) : null,
        h('span', { class: 'leader', 'aria-hidden': 'true' }),
        h('span', { class: 'index-count', text: `${commands.length} lệnh` }))));
    }
    results.append(list);
  }

  function renderMatches() {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const matches = [];
    let siteHits = 0;
    for (const site of index.sites) {
      const siteText = fold(`${site.id} ${site.title} ${site.domain}`);
      const siteMatch = words.every((word) => siteText.includes(word));
      let any = false;
      for (const command of site.commands) {
        if (!keep(command[2])) continue;
        const text = `${siteText} ${fold(command[0])} ${fold(command[1])} ${(command[4] ?? []).join(' ')}`;
        if (!words.every((word) => text.includes(word))) continue;
        any = true;
        // Rank: site name hit, then command name hit, then description hit.
        const nameHit = words.some((word) => fold(command[0]).includes(word));
        matches.push({ site, command, score: (siteMatch ? 0 : 2) + (nameHit ? 0 : 1) + (command[2] === 'w' ? 0 : 0.5) });
      }
      if (any) siteHits++;
    }
    matches.sort((a, b) => a.score - b.score || a.site.id.localeCompare(b.site.id, 'en') || a.command[0].localeCompare(b.command[0], 'en'));

    if (matches.length === 0) {
      summary.textContent = `Không có lệnh nào khớp "${query}".`;
      results.append(h('p', { class: 'prose' },
        'Thử tên website bằng tiếng Anh, hoặc một từ mô tả việc cần làm như ', code('search'), ', ', code('news'), ', ', code('price'), '.'));
      return;
    }
    const shown = matches.slice(0, MAX_MATCHES);
    summary.textContent = `${formatCount(matches.length)} lệnh trên ${formatCount(siteHits)} website khớp "${query}"`
      + (matches.length > shown.length ? `, đang hiện ${shown.length} lệnh đầu.` : '.');
    results.append(h('ul', { class: 'matches' }, shown.map(({ site, command }) => {
      const web = command[2] === 'w';
      return h('li', null,
        h('a', { class: 'match', href: `${siteHref(site.id)}?lenh=${encodeURIComponent(command[0])}` },
          h('span', { class: web ? 'cmdtext mark' : 'cmdtext', text: `${site.id} ${command[0]}` }),
          h('span', { class: 'line-desc', text: command[1] })),
        web ? null : h('span', { class: 'match-where', text: BLOCK_LABELS[command[2]] ?? '' }));
    })));
  }

  return {
    el,
    show(params) {
      query = params.get('q') ?? '';
      where = WHERE.some((item) => item.id === params.get('o')) ? params.get('o') : 'all';
      if (search.value.trim() !== query) search.value = query;
      render();
      if (params.has('them')) {
        addSite.show(params);
        syncHash(); // the address is in the box now; keep it out of the page address
      }
    },
  };
}

/**
 * A website's page: its commands, their arguments, examples from the docs.
 * @param {any} index
 * @param {string} id
 * @param {URLSearchParams} params
 */
export function renderSite(index, id, params) {
  const el = h('div', { class: 'site' });
  const entry = index.sites.find((site) => site.id === id);
  if (!entry) {
    el.append(
      h('h1', { text: 'Không có website này' }),
      h('p', { class: 'prose' }, `Danh mục không có website "${id}". `, h('a', { href: '#/danh-muc', text: 'Quay lại danh mục' }), '.'));
    return el;
  }
  if (entry.feed) return renderFeedSite(index, entry, params, el);
  const webCount = entry.commands.filter((c) => c[2] === 'w').length;
  const docsHref = index.docs ? `/docs/adapters/browser/${encodeURIComponent(id)}.html` : `${index.opencli.site}/docs/adapters/browser/${encodeURIComponent(id)}`;
  const body = h('div', { class: 'site-body' });

  el.append(
    h('p', { class: 'crumb' }, h('a', { href: '#/danh-muc', text: 'Danh mục' })),
    h('h1', { class: 'cmdtext', text: id }),
    h('p', { class: 'lede' },
      entry.title && fold(entry.title) !== fold(id) ? `${entry.title}. ` : '',
      entry.domain ? [code(entry.domain), '. '] : '',
      webCount === entry.commands.length
        ? `Cả ${entry.commands.length} lệnh chạy ngay trên web.`
        : webCount === 0
          ? `${entry.commands.length} lệnh, tất cả chạy trên máy của bạn.`
          : `${entry.commands.length} lệnh, ${webCount} lệnh chạy ngay trên web.`,
      ' ',
      h('a', { href: docsHref, text: 'Tài liệu của OpenCLI về website này', ...(index.docs ? {} : { rel: 'noopener', target: '_blank' }) }),
      '.'),
    body);

  fillSiteBody(index, id, params, body);
  return el;
}

/** The page of a website added by address: what it reads, its one command, and a way to remove it. */
function renderFeedSite(index, entry, params, el) {
  const body = h('div', { class: 'site-body' });
  const facts = h('p', { class: 'lede' },
    entry.title && fold(entry.title) !== fold(entry.id) ? `${entry.title}. ` : '',
    'Lệnh ', code(FEED_COMMAND), ' tải các bài mới nhất từ ',
    h('a', { href: entry.feed, target: '_blank', rel: 'noopener noreferrer', text: 'nguồn tin' }),
    ' của ',
    h('a', { href: entry.url, target: '_blank', rel: 'noopener noreferrer', text: entry.domain || entry.url }),
    '. Trên máy, lệnh tương ứng là ', code(`opencli ${feedRunnerLine(entry.feed)}`), '.');
  const origin = entry.origin === 'mine'
    ? h('div', { class: 'site-origin' },
      h('p', null, 'Bạn đã thêm website này trên trình duyệt này; người khác không thấy nó.'),
      h('div', { class: 'actions' }, h('button', {
        type: 'button', class: 'btn', text: 'Xóa khỏi danh mục',
        onclick: () => { removeLocalSite(entry.id); location.hash = '#/danh-muc'; },
      })))
    : h('p', { class: 'fineprint site-origin', text: 'Website này được thêm cho mọi người dùng honamweb, qua tệp web/sites.json.' });
  el.append(
    h('p', { class: 'crumb' }, h('a', { href: '#/danh-muc', text: 'Danh mục' })),
    h('h1', { class: 'cmdtext', text: entry.id }),
    facts,
    origin,
    body);
  fillSiteBody(index, entry.id, params, body);
  return el;
}

function fillSiteBody(index, id, params, body) {
  body.append(h('p', { class: 'prose', text: 'Đang tải các lệnh…' }));
  loadDetail(id).then((detail) => {
    clear(body);
    if (detail.examples.length) {
      body.append(h('section', { class: 'shelf' },
        h('h2', { text: 'Ví dụ từ tài liệu' }),
        h('ul', { class: 'lines' }, detail.examples.map((example) => {
          const command = detail.commands.find((c) => c.name === example.command);
          const web = command?.web === 'w';
          return h('li', null, web
            ? h('a', { class: 'line', href: runHref(example.line) },
              h('span', { class: 'cmdtext', text: example.line }),
              h('span', { class: 'line-desc', text: example.label }))
            : h('div', { class: 'line static' },
              h('span', { class: 'cmdtext', text: example.line }),
              h('span', { class: 'line-desc', text: example.label }),
              copyButton('Sao chép lệnh', `opencli ${example.line}`, 'linklike')));
        }))));
    }
    const focus = params.get('lenh');
    const list = h('div', { class: 'commands' });
    for (const command of detail.commands) list.append(commandBlock(index, detail, command, command.name === focus));
    body.append(h('section', { class: 'shelf' }, h('h2', { text: 'Lệnh' }), list));
    if (focus) {
      const target = body.querySelector(`[data-command="${CSS.escape(focus)}"]`);
      target?.scrollIntoView({ block: 'start' });
    }
  }, () => {
    clear(body);
    body.append(h('p', { class: 'prose' }, 'Không tải được các lệnh của website này. Kiểm tra kết nối mạng rồi tải lại trang.'));
  });
}

function commandBlock(index, detail, command, open) {
  const web = command.web === 'w';
  const positionals = command.args.filter((a) => a.positional).map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(' ');
  const options = command.args.filter((a) => !a.positional);
  const usage = `${detail.id} ${command.name}${positionals ? ` ${positionals}` : ''}`;
  const needsInput = command.args.some((a) => a.required);
  const starter = `${detail.id} ${command.name}`;

  const facts = [];
  if (command.args.length) {
    facts.push(h('div', { class: 'scroll' }, h('table', { class: 'grid args-table' },
      h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'Tham số' }), h('th', { scope: 'col', text: 'Mặc định' }), h('th', { scope: 'col', text: 'Ý nghĩa' }))),
      h('tbody', null, command.args.map((arg) => h('tr', null,
        h('td', null, h('span', { class: 'cmdtext', text: arg.positional ? arg.name : `--${arg.name}` }), arg.required ? h('span', { class: 'required', text: 'bắt buộc' }) : null),
        h('td', { text: arg.default !== undefined ? String(arg.default) : '' }),
        h('td', null, arg.help ?? '', arg.choices?.length ? h('span', { class: 'choices', text: ` Giá trị: ${arg.choices.join(', ')}.` }) : null)))))));
  }
  if (command.columns.length) {
    facts.push(h('p', { class: 'columns' }, 'Cột trả về: ', command.columns.map((c, i) => [i ? ', ' : '', code(c)]), '.'));
  }
  if (command.aliases.length) {
    facts.push(h('p', { class: 'columns' }, 'Tên khác: ', command.aliases.map((a, i) => [i ? ', ' : '', code(a)]), '.'));
  }
  if (!web) facts.push(h('p', { class: 'columns', text: BLOCK_REASONS[command.web] ?? '' }));

  const actions = h('div', { class: 'actions' },
    web
      ? h('a', { class: 'btn primary', href: runHref(needsInput ? `${starter} --help` : starter), text: needsInput ? 'Mở trong trình chạy' : 'Chạy' })
      : copyButton('Sao chép lệnh', `opencli ${command.example.replace(/^opencli\s+/, '')}`),
    h('button', { type: 'button', class: 'btn', text: 'Xem mã nguồn', onclick: () => openSource(index, command) }));

  return h('details', { class: 'command', dataset: { command: command.name }, open: open || undefined },
    h('summary', null,
      h('span', { class: 'usage' },
        h('span', { class: web ? 'cmdtext mark' : 'cmdtext', text: usage }),
        options.length ? h('span', { class: 'usage-opts', text: ' [tùy chọn]' }) : null),
      web ? h('span') : h('span', { class: 'match-where', text: `${BLOCK_LABELS[command.web] ?? ''}${command.access === 'write' && command.web !== 'x' ? ', ghi dữ liệu' : ''}` }),
      h('span', { class: 'line-desc', text: command.description })),
    h('div', { class: 'command-body' }, facts, actions));
}

let dialog;

/** Show an adapter's source file, the code that actually runs for this command. */
async function openSource(index, command) {
  dialog ??= document.body.appendChild(h('dialog', { class: 'sheet', 'aria-labelledby': 'sheet-title' }));
  const pre = h('pre', { class: 'raw', tabindex: '0', text: 'Đang tải mã nguồn…' });
  const github = `${index.repo}/blob/main/${command.source}`;
  clear(dialog).append(
    h('header', { class: 'sheet-head' },
      h('h2', { id: 'sheet-title', class: 'cmdtext', text: command.source }),
      h('div', { class: 'actions' },
        h('a', { class: 'btn', href: github, target: '_blank', rel: 'noopener', text: 'Mở trên GitHub' }),
        h('button', { type: 'button', class: 'btn', text: 'Đóng', onclick: () => dialog.close() }))),
    pre);
  if (!dialog.open) dialog.showModal();
  try {
    const response = await fetch(`/code/${command.source}.txt`);
    if (!response.ok) throw new Error(String(response.status));
    pre.textContent = await response.text();
  } catch {
    pre.textContent = 'Không tải được tệp này. Dùng nút "Mở trên GitHub" để xem.';
  }
}

