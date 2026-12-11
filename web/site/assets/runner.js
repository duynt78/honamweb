/**
 * The runner: a command line, a form that writes the command line for you, and
 * a sheet of paper the result prints on.
 */
import { buildLine, isBooleanArg, parseArgs, quote, resolveLine, runQuery, suggest } from './cli.js';
import { append, clear, code, copyButton, download, h, readStore, writeStore } from './dom.js';
import * as fmt from './format.js';
import { countCatalog, feedRunnerLine, typedAddress } from './sites.js';
import { BLOCK_REASONS, getDetail, loadDetail, onSitesChange } from './store.js';

const VIEWS = [
  { id: 'table', label: 'Bảng' },
  { id: 'list', label: 'Danh sách' },
  { id: 'json', label: 'JSON' },
  { id: 'yaml', label: 'YAML' },
  { id: 'md', label: 'MD' },
  { id: 'csv', label: 'CSV' },
];
const FORMAT_TO_VIEW = { table: 'table', plain: 'list', json: 'json', yaml: 'yaml', md: 'md', csv: 'csv' };
const EXPORTS = {
  table: { ext: 'tsv', mime: 'text/tab-separated-values' },
  list: { ext: 'txt', mime: 'text/plain' },
  json: { ext: 'json', mime: 'application/json' },
  yaml: { ext: 'yaml', mime: 'application/yaml' },
  md: { ext: 'md', mime: 'text/markdown' },
  csv: { ext: 'csv', mime: 'text/csv' },
};
const RECENT_KEY = 'hw.recent';
const VIEW_KEY = 'hw.view';
const MAX_RECENT = 10;
const LONG_TEXT = 320;

const ERROR_TITLES = {
  ARGUMENT: 'Tham số chưa đúng',
  EMPTY_RESULT: 'Không có dữ liệu',
  NOT_FOUND: 'Không tìm thấy',
  TIMEOUT: 'Hết thời gian chờ',
  RATE_LIMITED: 'Chậm lại một chút',
  BUSY: 'Máy chủ đang bận',
  WEB_NOT_ALLOWED: 'Lệnh này không chạy trên web',
  NET_BLOCKED: 'Địa chỉ không được phép',
  TOO_LARGE: 'Kết quả quá lớn',
};

/**
 * @param {any} index catalog index
 * @returns {{ el: HTMLElement, show: (params: URLSearchParams) => void }}
 */
export function createRunner(index) {
  // Read from the index every time: websites can be added while the app is open.
  const webSites = () => index.sites.filter((site) => site.commands.some((c) => c[2] === 'w'));
  const defaultLine = index.featured[0] ?? '';
  const savedView = readStore(VIEW_KEY, null);
  let view = savedView === 'table' || savedView === 'list'
    ? savedView
    : window.matchMedia('(min-width: 720px)').matches ? 'table' : 'list';
  let recent = readStore(RECENT_KEY, []);
  if (!Array.isArray(recent)) recent = [];
  /** @type {AbortController | null} */
  let controller = null;
  /** @type {null | { payload: any, line: string, site: string, command: any }} */
  let lastResult = null;
  let hasRun = false;
  let builderSite = '';
  let builderCommand = null;
  let suggestDismissed = false;

  // ── Elements ───────────────────────────────────────────────────────────────
  const status = h('p', { class: 'visually-hidden', role: 'status', 'aria-live': 'polite' });
  const input = h('input', {
    class: 'cmd-input', id: 'cmd-input', type: 'text', name: 'c',
    autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false',
    enterkeyhint: 'go', placeholder: defaultLine, 'aria-describedby': 'cmd-help',
  });
  const suggestBox = h('div', { class: 'suggest', role: 'group', 'aria-label': 'Gợi ý hoàn thành lệnh', hidden: true });
  const siteSelect = h('select', { id: 'pick-site' });
  const commandSelect = h('select', { id: 'pick-command' });
  const argsBox = h('div', { class: 'args' });
  const runButton = h('button', { class: 'btn-run', type: 'submit', text: 'Chạy' });
  const paper = h('section', { class: 'paper', 'aria-label': 'Kết quả' });
  const recentList = h('ul', { class: 'lines' });
  const recentShelf = h('section', { class: 'shelf', hidden: true },
    h('div', { class: 'shelf-head' },
      h('h2', { text: 'Đã chạy gần đây' }),
      h('button', {
        type: 'button', class: 'linklike', text: 'Xóa lịch sử',
        onclick: () => { recent = []; writeStore(RECENT_KEY, recent); renderRecent(); },
      })),
    recentList);

  const lede = h('p', { class: 'lede', id: 'cmd-help' });

  /** (Re)fill what depends on the list of websites. */
  function fillSites() {
    const chosen = siteSelect.value;
    clear(siteSelect).append(h('option', { value: '', text: 'Chọn website' }));
    for (const site of webSites()) {
      const label = sameName(site.id, site.title) ? site.id : `${site.id} (${site.title})`;
      siteSelect.append(h('option', { value: site.id, text: label }));
    }
    siteSelect.value = [...siteSelect.options].some((option) => option.value === chosen) ? chosen : '';
    const counts = countCatalog(index);
    lede.textContent = `Gõ lệnh, hoặc chọn website và lệnh bên dưới. ${fmt.formatCount(counts.webCommands)} lệnh của `
      + `${fmt.formatCount(counts.webSites)} website chạy ngay tại đây.`;
  }
  fillSites();

  const form = h('form', { class: 'cmd', novalidate: true },
    h('label', { class: 'cmd-prompt', for: 'cmd-input', text: 'opencli' }),
    input,
    suggestBox,
    h('div', { class: 'builder' },
      h('label', { class: 'field' }, h('span', { class: 'field-name', text: 'Website' }), siteSelect),
      h('label', { class: 'field' }, h('span', { class: 'field-name', text: 'Lệnh' }), commandSelect),
      argsBox),
    runButton);

  const el = h('div', { class: 'runner' },
    h('h1', { class: 'visually-hidden', text: 'Chạy lệnh' }),
    lede,
    form,
    status,
    paper,
    h('section', { class: 'shelf' },
      h('h2', { text: 'Lệnh để thử' }),
      h('ul', { class: 'lines' }, index.featured.map((line) => lineItem(line)))),
    recentShelf);

  // ── Events ─────────────────────────────────────────────────────────────────
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    hideSuggest();
    execute(input.value);
  });
  input.addEventListener('input', () => { suggestDismissed = false; renderSuggest(); });
  input.addEventListener('focus', renderSuggest);
  input.addEventListener('change', () => { syncBuilderFromLine(); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !suggestBox.hidden) { suggestDismissed = true; hideSuggest(); event.preventDefault(); return; }
    if (event.key !== 'Tab' || event.shiftKey || suggestBox.hidden) return;
    const atEnd = input.selectionStart === input.value.length;
    const partial = /\S$/.test(input.value);
    const first = suggestBox.querySelector('button');
    if (atEnd && partial && first) { event.preventDefault(); first.click(); }
  });
  siteSelect.addEventListener('change', async () => {
    if (siteSelect.value === '') { clearBuilder(); return; }
    await pickSite(siteSelect.value);
    writeLineFromBuilder();
  });
  commandSelect.addEventListener('change', () => {
    pickCommand(commandSelect.value, {});
    writeLineFromBuilder();
  });
  argsBox.addEventListener('input', writeLineFromBuilder);
  argsBox.addEventListener('change', writeLineFromBuilder);
  onSitesChange(() => {
    fillSites();
    // The form may be showing a website that was just removed, or a line that just became runnable.
    syncBuilderFromLine();
    renderRecent();
  });
  renderRecent();
  renderIdle();

  // ── Command line ⇄ builder ─────────────────────────────────────────────────
  function setLine(line) {
    input.value = line;
    hideSuggest();
    return syncBuilderFromLine();
  }

  /** Empty the form when the command line holds something it cannot express. */
  function clearBuilder() {
    builderSite = '';
    builderCommand = null;
    siteSelect.value = '';
    clear(commandSelect).append(h('option', { value: '', text: 'Chọn lệnh' }));
    commandSelect.disabled = true;
    commandSelect.removeAttribute('title');
    clear(argsBox);
  }

  async function pickSite(siteId, commandName, values) {
    const site = webSites().find((s) => s.id === siteId);
    if (!site) return;
    siteSelect.value = siteId;
    let detail;
    try { detail = await loadDetail(siteId); } catch { return; }
    if (siteSelect.value !== siteId) return; // the person moved on while this loaded
    builderSite = siteId;
    const runnable = detail.commands.filter((c) => c.web === 'w');
    commandSelect.disabled = false;
    clear(commandSelect);
    for (const command of runnable) commandSelect.append(h('option', { value: command.name, text: command.name }));
    pickCommand(commandName && runnable.some((c) => c.name === commandName) ? commandName : runnable[0]?.name, values ?? {});
  }

  function pickCommand(name, values) {
    const detail = getDetail(builderSite);
    const command = detail?.commands.find((c) => c.name === name && c.web === 'w') ?? null;
    builderCommand = command;
    clear(argsBox);
    if (!command) return;
    commandSelect.value = command.name;
    commandSelect.title = command.description;
    for (const arg of command.args) argsBox.append(argField(arg, values[arg.name]));
  }

  function argField(arg, value) {
    const id = `arg-${arg.name}`;
    const name = h('span', { class: 'field-name' },
      h('span', { class: 'cmdtext', text: arg.positional ? arg.name : `--${arg.name}` }),
      arg.required ? h('span', { class: 'required', text: 'bắt buộc' }) : null);
    const help = arg.help ? h('span', { class: 'field-help', id: `${id}-help`, title: arg.help, text: arg.help }) : null;
    const described = help ? { 'aria-describedby': `${id}-help` } : {};
    let control;
    if (isBooleanArg(arg)) {
      control = h('input', { type: 'checkbox', id, dataset: { arg: arg.name }, ...described });
      control.checked = value === undefined ? arg.default === true : value === true || value === 'true';
      return h('label', { class: 'field field-check' }, control, name, help);
    }
    if (Array.isArray(arg.choices) && arg.choices.length) {
      control = h('select', { id, dataset: { arg: arg.name }, ...described },
        h('option', { value: '', text: arg.default !== undefined ? `${arg.default} (mặc định)` : 'Chưa chọn' }),
        arg.choices.map((choice) => h('option', { value: String(choice), text: String(choice) })));
      if (value !== undefined) control.value = String(value);
    } else {
      const numeric = arg.type === 'int' || arg.type === 'number';
      control = h('input', {
        type: 'text', id, dataset: { arg: arg.name },
        inputmode: numeric ? 'numeric' : null,
        autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
        placeholder: arg.default !== undefined ? String(arg.default) : null,
        ...described,
      });
      if (value !== undefined) control.value = String(value);
    }
    return h('label', { class: 'field' }, name, control, help);
  }

  function builderValues() {
    /** @type {Record<string, string | boolean>} */
    const values = {};
    for (const control of argsBox.querySelectorAll('[data-arg]')) {
      values[control.dataset.arg] = control.type === 'checkbox' ? control.checked : control.value.trim();
    }
    return values;
  }

  function writeLineFromBuilder() {
    if (!builderCommand) return;
    input.value = buildLine(builderSite, builderCommand, builderValues());
    hideSuggest();
  }

  /** Make the form show what the command line says; empty it when the line is not a web-runnable command. */
  async function syncBuilderFromLine() {
    const line = input.value;
    const resolved = resolveLine(line, index);
    if (resolved.kind !== 'command' || resolved.flag !== 'w') { clearBuilder(); return; }
    let detail;
    try { detail = await loadDetail(resolved.site); } catch { return; }
    if (input.value !== line) return; // the line changed while the detail loaded
    const command = detail.commands.find((c) => c.name === resolved.command);
    if (!command) return;
    const parsed = parseArgs(resolved.rest, command);
    await pickSite(resolved.site, resolved.command, parsed.ok ? parsed.values : {});
  }

  // ── Suggestions ────────────────────────────────────────────────────────────
  function hideSuggest() {
    suggestBox.hidden = true;
    clear(suggestBox);
  }

  function renderSuggest() {
    if (suggestDismissed || document.activeElement !== input) return hideSuggest();
    const line = input.value;
    const items = suggest(line, index, getDetail, 8);
    // Option names come from the site's detail file; fetch it once the command is known.
    const resolved = resolveLine(line, index);
    if (resolved.kind === 'command' && !getDetail(resolved.site)) {
      loadDetail(resolved.site).then(() => { if (input.value === line) renderSuggest(); }, () => {});
    }
    if (items.length === 0) return hideSuggest();
    clear(suggestBox);
    for (const item of items) {
      suggestBox.append(h('button', {
        type: 'button',
        class: 'chip',
        title: item.detail || null,
        // mousedown would blur the input first and hide the list; keep focus where it is.
        onmousedown: (event) => event.preventDefault(),
        onclick: () => {
          input.value = item.line;
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
          renderSuggest();
          syncBuilderFromLine();
        },
      }, h('span', { class: item.web && item.kind !== 'option' ? 'cmdtext mark' : 'cmdtext', text: item.label })));
    }
    suggestBox.hidden = false;
  }
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) hideSuggest(); }, 120));

  // ── Running ────────────────────────────────────────────────────────────────
  async function execute(rawLine, options = {}) {
    const line = rawLine.trim();
    controller?.abort();
    controller = null;
    hasRun = true;
    // "Chạy lại" and the shelves run a line that may differ from what is being typed; show what runs.
    if (input.value.trim() !== line) input.value = line;
    const resolved = resolveLine(line, index);
    const synced = syncBuilderFromLine();

    switch (resolved.kind) {
      case 'empty':
        return renderIdle();
      case 'syntax':
        return renderProblem({ title: 'Chưa đọc được dòng lệnh', message: resolved.message, hint: 'Kiểm tra các dấu nháy " và \' rồi chạy lại.' });
      case 'version':
        return renderNote('Phiên bản', [
          h('p', null, 'OpenCLI ', code(index.opencli.version), ', honamweb bản dựng ', code(index.app.commit || 'cục bộ'), '.'),
        ]);
      case 'root-help':
        return renderNote('Cách gõ lệnh', [
          h('p', null, 'Một lệnh có dạng ', code('opencli <website> <lệnh> [tham số] [--tùy-chọn giá-trị]'), '. Chữ ', code('opencli'), ' ở đầu có thể bỏ.'),
          h('p', null, 'Thêm ', code('--help'), ' sau tên website hoặc tên lệnh để xem cách dùng, ví dụ ', lineButton('hackernews --help'), ' hoặc ', lineButton('wikipedia summary --help'), '.'),
          h('p', null, h('a', { href: '#/danh-muc', text: 'Mở danh mục' }), ' để xem tất cả website và lệnh.'),
        ]);
      case 'list':
        location.hash = resolved.query ? `#/danh-muc?q=${encodeURIComponent(resolved.query)}` : '#/danh-muc';
        return undefined;
      case 'local-only':
        return renderNote(`opencli ${resolved.name} chạy trên máy của bạn`, [
          h('p', null, 'Lệnh ', code(`opencli ${resolved.name}`), ' quản lý bản OpenCLI cài trên máy nên không có trên web.'),
          h('p', null, h('a', { href: '#/tren-may', text: 'Xem cách cài OpenCLI trên máy' }), '.'),
        ]);
      case 'unknown-site':
        return renderProblem({
          title: 'Không có website này',
          message: `honamweb không biết website "${resolved.name}".`,
          fixes: resolved.suggestions.map((site) => replaceWord(line, resolved.name, site)),
          extra: h('p', null,
            h('a', { href: `#/danh-muc?q=${encodeURIComponent(resolved.name)}`, text: 'Tìm trong danh mục' }),
            ', hoặc ',
            h('a', { href: `#/danh-muc?them=${encodeURIComponent(typedAddress(resolved.name) ? resolved.name : '')}`, text: 'thêm website này vào danh mục' }),
            '.'),
        });
      case 'unknown-command':
        return renderProblem({
          title: 'Không có lệnh này',
          message: `Website ${resolved.site} không có lệnh "${resolved.name}".`,
          fixes: resolved.suggestions.map((name) => replaceWord(line, resolved.name, name)),
          extra: h('p', null, h('a', { href: `#/site/${encodeURIComponent(resolved.site)}`, text: `Xem các lệnh của ${resolved.site}` }), '.'),
        });
      default:
        break;
    }

    // From here on the line names a real site, so its detail file is needed.
    renderLoading(line, false);
    let detail;
    try {
      detail = await loadDetail(resolved.site);
    } catch {
      return renderProblem({ title: 'Không tải được danh mục', message: 'Không lấy được thông tin của website này.', hint: 'Kiểm tra kết nối mạng rồi chạy lại.', retry: line });
    }

    if (resolved.kind === 'site') {
      if (resolved.rest.length && !resolved.rest.every((word) => word === '--help' || word === '-h')) {
        return renderProblem({
          title: 'Thiếu tên lệnh',
          message: `Sau "${resolved.site}" cần tên một lệnh, rồi mới tới tùy chọn.`,
          extra: siteCommandList(detail),
        });
      }
      return renderHelp(`${resolved.site} --help`, detail.help, siteCommandList(detail));
    }

    const command = detail.commands.find((c) => c.name === resolved.command);
    if (!command) return renderProblem({ title: 'Không có lệnh này', message: `Không tìm thấy lệnh "${resolved.command}".` });
    const parsed = parseArgs(resolved.rest, command);
    if (!parsed.ok) {
      return renderProblem({
        title: 'Tham số chưa đúng',
        message: parsed.message,
        hint: parsed.hint,
        extra: h('p', null, 'Cách dùng: ', lineButton(`${resolved.site} ${command.name} --help`)),
      });
    }
    if (parsed.help) return renderHelp(`${resolved.site} ${command.name} --help`, command.help);
    if (command.web !== 'w') return renderBlocked(detail, command, line);
    if (parsed.format) setView(FORMAT_TO_VIEW[parsed.format] ?? view, false);

    await synced;
    remember(line);
    // Keep the address shareable, unless the person has already moved to another view.
    if (/^#?\/?(\?|$)/.test(location.hash)) history.replaceState(null, '', `#/?c=${encodeURIComponent(line)}`);

    controller = new AbortController();
    const mine = controller;
    renderLoading(line, true);
    announce(`Đang chạy ${line}`);
    // A website added by address has no adapter of its own: its command stands for `rss read <its feed>`.
    const target = command.run ?? { site: resolved.site, command: command.name, args: {} };
    const query = runQuery(target.site, target.command, { ...target.args, ...parsed.values }) + (options.fresh ? `&fresh=${Date.now()}` : '');
    let response;
    let payload;
    try {
      response = await fetch(`/api/run?${query}`, { signal: mine.signal, headers: { accept: 'application/json' } });
      payload = await response.json();
    } catch (err) {
      if (mine.signal.aborted) return undefined;
      // The platform stops a function that runs past its time limit and answers in plain text.
      if (response?.status === 504) {
        return renderProblem({
          title: ERROR_TITLES.TIMEOUT,
          message: 'Lệnh chạy quá lâu nên máy chủ đã dừng nó.',
          hint: 'Thử giảm --limit rồi chạy lại. Lệnh này vẫn chạy được bằng OpenCLI trên máy của bạn.',
          retry: line,
        });
      }
      return renderProblem({
        title: response ? 'Máy chủ gặp lỗi' : 'Không kết nối được',
        message: response ? `Máy chủ honamweb trả về mã ${response.status} thay vì kết quả.` : 'Không gọi được máy chủ honamweb.',
        hint: response ? 'Chạy lại sau ít phút.' : 'Kiểm tra kết nối mạng rồi chạy lại.',
        retry: line,
      });
    }
    if (mine.signal.aborted) return undefined;
    controller = null;

    if (!payload || payload.ok !== true) {
      const error = payload?.error ?? { code: 'UNKNOWN', message: `Máy chủ trả về mã ${response.status}.` };
      const upstream = response.status === 502 || response.status === 504;
      return renderProblem({
        title: ERROR_TITLES[error.code] ?? (upstream ? 'Website nguồn không trả lời đúng' : 'Không chạy được'),
        message: error.message,
        hint: error.hint,
        note: response.status !== 502 ? null
          : command.run
            ? 'Một số website chặn yêu cầu đến từ máy chủ ở nước ngoài, kể cả với nguồn tin của họ.'
            : 'Một số website chặn yêu cầu đến từ máy chủ ở nước ngoài. Lệnh này vẫn có thể chạy được bằng OpenCLI trên máy của bạn.',
        retry: response.status === 400 || response.status === 403 ? null : line,
      });
    }
    // A link to a result must open on any device. A website kept in this browser is unknown
    // elsewhere, so its link carries the OpenCLI command the shortcut stands for.
    const shareLine = command.run && detail.origin === 'mine' ? feedRunnerLine(command.run.args.url, parsed.values.limit) : line;
    lastResult = { payload, line, shareLine, site: resolved.site, command };
    renderResult();
    announce(`Xong: ${fmt.formatCount(payload.count)} dòng`);
    return undefined;
  }

  function remember(line) {
    recent = [line, ...recent.filter((item) => item !== line)].slice(0, MAX_RECENT);
    writeStore(RECENT_KEY, recent);
    renderRecent();
  }

  function announce(message) {
    status.textContent = message;
  }

  // ── Paper ──────────────────────────────────────────────────────────────────
  function setPaper(kind, ...children) {
    paper.dataset.state = kind;
    paper.classList.remove('feeding');
    clear(paper);
    append(paper, children);
  }

  function renderIdle() {
    setPaper('idle', h('div', { class: 'paper-body prose' },
      h('h2', { text: 'Giấy còn trống' }),
      h('p', null, 'Chọn một lệnh ở trên rồi bấm Chạy, hoặc thử một lệnh có sẵn bên dưới.')));
  }

  function renderLoading(line, cancellable) {
    setPaper('loading',
      h('div', { class: 'printhead', 'aria-hidden': 'true' }),
      h('div', { class: 'paper-body prose' },
        h('p', null, 'Đang chạy ', code(line), '…'),
        cancellable ? h('p', null, h('button', {
          type: 'button', class: 'btn', text: 'Dừng',
          onclick: () => { controller?.abort(); controller = null; renderIdle(); announce('Đã dừng'); },
        })) : null));
  }

  function renderNote(title, body) {
    setPaper('note', h('div', { class: 'paper-body prose' }, h('h2', { text: title }), body));
  }

  function renderHelp(title, text, extra) {
    setPaper('help',
      h('header', { class: 'paper-head' }, h('h2', { class: 'cmdtext', text: title })),
      h('div', { class: 'paper-body' }, h('pre', { class: 'raw', tabindex: '0', text: text.trimEnd() })),
      extra ? h('div', { class: 'paper-body prose' }, extra) : null);
  }

  function renderProblem({ title, message, hint, note, fixes, extra, retry }) {
    announce(`${title}. ${message}`);
    setPaper('problem', h('div', { class: 'paper-body prose' },
      h('h2', { text: title }),
      h('p', { class: 'problem-message', text: message }),
      hint ? h('p', { text: hint }) : null,
      note ? h('p', { text: note }) : null,
      fixes?.length ? h('p', null, 'Có phải bạn muốn: ', fixes.map((fix, i) => [i ? ', ' : '', lineButton(fix)]), '?') : null,
      extra ?? null,
      retry ? h('p', null, h('button', { type: 'button', class: 'btn', text: 'Chạy lại', onclick: () => execute(retry, { fresh: true }) })) : null));
  }

  function renderBlocked(detail, command, line) {
    const full = `opencli ${line}`;
    announce('Lệnh này chạy trên máy của bạn');
    setPaper('blocked', h('div', { class: 'paper-body prose' },
      h('h2', { text: 'Lệnh này chạy trên máy của bạn' }),
      h('p', { text: BLOCK_REASONS[command.web] ?? BLOCK_REASONS.b }),
      h('div', { class: 'copyline' }, h('code', { class: 'cmdtext', text: full }), copyButton('Sao chép lệnh', full)),
      h('p', null,
        'Cài OpenCLI một lần rồi dán lệnh trên vào terminal. ',
        h('a', { href: '#/tren-may', text: 'Xem cách cài' }), ', hoặc ',
        h('a', { href: `#/site/${encodeURIComponent(detail.id)}`, text: `xem các lệnh khác của ${detail.id}` }), '.')));
  }

  function renderResult() {
    if (!lastResult) return;
    const { payload, line, shareLine, site, command } = lastResult;
    const rows = fmt.toRows(payload.data);
    const columns = fmt.resolveColumns(rows, payload.columns);
    const body = h('div', { class: 'paper-body' });
    const tabs = h('div', { class: 'views', role: 'group', 'aria-label': 'Cách xem kết quả' },
      VIEWS.map((item) => h('button', {
        type: 'button', class: 'view', 'aria-pressed': String(item.id === view), text: item.label,
        onclick: () => setView(item.id, true),
      })));

    const time = new Date(payload.ranAt).toLocaleTimeString('vi-VN');
    const summary = [`${fmt.formatCount(payload.count)} dòng, lấy lúc ${time}, mất ${fmt.formatSeconds(payload.elapsedMs)}.`];
    if (payload.truncated) summary.push(` Kết quả dài nên chỉ hiện ${fmt.formatCount(payload.count)} trên ${fmt.formatCount(payload.total)} dòng.`);
    if (payload.footerExtra) summary.push(` ${payload.footerExtra}`);

    const exportText = async () => textFor(view, payload, rows, columns);
    setPaper('result',
      h('header', { class: 'paper-head' },
        h('div', null,
          h('h2', { class: 'cmdtext', text: `${site} ${command.name}` }),
          h('p', { class: 'paper-sub', text: command.description })),
        tabs),
      body,
      h('footer', { class: 'paper-foot' },
        h('p', { text: summary.join('') }),
        h('div', { class: 'actions' },
          copyButton('Sao chép', exportText),
          h('button', {
            type: 'button', class: 'btn', text: 'Tải về',
            onclick: async () => download(`${site}-${command.name}.${EXPORTS[view].ext}`, await exportText(), EXPORTS[view].mime),
          }),
          copyButton('Sao chép liên kết', () => `${location.origin}/#/?c=${encodeURIComponent(shareLine)}`),
          h('button', { type: 'button', class: 'btn', text: 'Chạy lại', onclick: () => execute(line, { fresh: true }) }))));
    fillBody(body, payload, rows, columns);
    // One motion per result: the sheet feeds out of the printer.
    paper.classList.add('feeding');
  }

  function setView(next, rerender) {
    view = next;
    // Only the two reading views are remembered between visits; a raw format is a one-off choice.
    if (next === 'table' || next === 'list') writeStore(VIEW_KEY, next);
    if (rerender && lastResult) {
      const scroll = window.scrollY;
      renderResult();
      paper.classList.remove('feeding');
      window.scrollTo({ top: scroll });
    }
  }

  function fillBody(body, payload, rows, columns) {
    clear(body);
    if (rows.length === 0) {
      body.classList.add('prose');
      body.append(h('p', { text: 'Lệnh chạy xong nhưng không trả về dòng nào.' }));
      return;
    }
    body.classList.remove('prose');
    const text = fmt.soleText(rows);
    if ((view === 'table' || view === 'list') && text !== null) {
      body.append(h('div', { class: 'textblock', text }));
      return;
    }
    if (view === 'table') { body.append(tableView(rows, columns)); return; }
    if (view === 'list') { body.append(listView(rows, columns)); return; }
    const pre = h('pre', { class: 'raw', tabindex: '0', text: view === 'yaml' ? 'Đang tạo YAML…' : '' });
    body.append(pre);
    textFor(view, payload, rows, columns).then(
      (value) => { pre.textContent = value; },
      () => { pre.textContent = 'Không tạo được định dạng này.'; },
    );
  }

  async function textFor(which, payload, rows, columns) {
    switch (which) {
      case 'json': return fmt.toJson(payload.data);
      case 'csv': return fmt.toCsv(payload.data, columns);
      case 'md': return fmt.toMarkdown(payload.data, columns);
      case 'yaml': {
        const yaml = await import('./vendor/js-yaml.mjs');
        return (yaml.dump ?? yaml.default.dump)(payload.data ?? null, fmt.YAML_OPTIONS).trimEnd();
      }
      case 'list': return fmt.toPlain(payload.data);
      default: return fmt.soleText(rows) ?? fmt.toTsv(payload.data, columns);
    }
  }

  function tableView(rows, columns) {
    const numeric = columns.map((column) => {
      let seen = false;
      for (const row of rows) {
        const value = row[column];
        if (value === null || value === undefined || value === '') continue;
        if (typeof value !== 'number' && !(typeof value === 'string' && /^-?\d+([.,]\d+)?%?$/.test(value.trim()))) return false;
        seen = true;
      }
      return seen;
    });
    // Columns that carry sentences keep a readable measure instead of collapsing to one word per line.
    const wide = columns.map((column, i) => {
      if (numeric[i]) return false;
      let total = 0;
      let counted = 0;
      for (const row of rows) {
        const value = row[column];
        if (value === null || value === undefined || value === '' || fmt.isHttpUrl(value)) continue;
        total += fmt.cellText(value).length;
        counted++;
      }
      return counted > 0 && total / counted > 28;
    });
    const links = columns.map((column) => rows.some((row) => fmt.isHttpUrl(row[column])) && rows.every((row) => !row[column] || fmt.isHttpUrl(row[column])));
    const cellClass = (i) => (numeric[i] ? 'num' : links[i] ? 'link' : wide[i] ? 'wide' : null);
    return h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Bảng kết quả' },
      h('table', { class: 'grid' },
        h('thead', null, h('tr', null, columns.map((column, i) => h('th', { scope: 'col', class: numeric[i] ? 'num' : null, text: fmt.columnLabel(column) })))),
        h('tbody', null, rows.map((row) => h('tr', null,
          columns.map((column, i) => h('td', { class: cellClass(i) }, valueNode(row[column]))))))));
  }

  function listView(rows, columns) {
    return h('ol', { class: 'records' }, rows.map((row) => {
      const keys = columns.filter((column) => fmt.cellText(row[column]) !== '');
      for (const key of Object.keys(row)) if (!keys.includes(key) && !columns.includes(key) && fmt.cellText(row[key]) !== '') keys.push(key);
      return h('li', null, h('dl', null, keys.map((key) => h('div', null,
        h('dt', { text: fmt.columnLabel(key) }),
        h('dd', null, valueNode(row[key]))))));
    }));
  }

  function valueNode(value) {
    if (fmt.isHttpUrl(value)) {
      return h('a', { href: value, target: '_blank', rel: 'noopener noreferrer', title: value, text: fmt.displayUrl(value) });
    }
    const text = fmt.cellText(value);
    if (text.length <= LONG_TEXT) return text;
    const span = h('span', { text: `${text.slice(0, LONG_TEXT - 20)}… ` });
    const toggle = h('button', { type: 'button', class: 'linklike', text: 'Xem hết' });
    toggle.addEventListener('click', () => {
      const open = toggle.textContent === 'Xem hết';
      span.textContent = open ? `${text} ` : `${text.slice(0, LONG_TEXT - 20)}… `;
      toggle.textContent = open ? 'Thu gọn' : 'Xem hết';
    });
    return h('span', null, span, toggle);
  }

  // ── Shelves ────────────────────────────────────────────────────────────────
  function describe(line) {
    const resolved = resolveLine(line, index);
    if (resolved.kind !== 'command') return '';
    return index.sites.find((s) => s.id === resolved.site)?.commands.find((c) => c[0] === resolved.command)?.[1] ?? '';
  }

  function lineItem(line) {
    return h('li', null,
      h('button', { type: 'button', class: 'line', onclick: () => runLine(line) },
        h('span', { class: 'cmdtext', text: line }),
        h('span', { class: 'line-desc', text: describe(line) })));
  }

  function lineButton(line) {
    return h('button', { type: 'button', class: 'linklike cmdtext', text: line, onclick: () => runLine(line) });
  }

  function siteCommandList(detail) {
    return h('ul', { class: 'lines' }, detail.commands.map((command) => h('li', null,
      h('button', {
        type: 'button', class: 'line',
        onclick: () => runLine(`${detail.id} ${command.name}${command.args.some((a) => a.required) ? ' --help' : ''}`),
      },
        h('span', { class: command.web === 'w' ? 'cmdtext mark' : 'cmdtext', text: command.name }),
        h('span', { class: 'line-desc', text: command.description })))));
  }

  function renderRecent() {
    clear(recentList);
    recentShelf.hidden = recent.length === 0;
    for (const line of recent) recentList.append(lineItem(line));
  }

  async function runLine(line) {
    await setLine(line);
    paper.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    return execute(line);
  }

  function replaceWord(line, from, to) {
    return line.split(/(\s+)/).map((part) => (part === from ? quote(to) : part)).join('');
  }

  return {
    el,
    /** Called when the route becomes `#/` (with or without `?c=`). */
    show(params) {
      const requested = params.get('c');
      if (requested !== null && requested.trim() !== input.value.trim()) {
        setLine(requested).then(() => execute(requested));
      } else if (requested !== null && !hasRun) {
        execute(requested);
      } else if (!hasRun) {
        setLine(defaultLine).then(() => execute(defaultLine));
      }
    },
  };
}

function sameName(id, title) {
  const squash = (text) => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return squash(id) === squash(title);
}
