/** honamweb: boot, routing, navigation, theme. */
import { createCatalog, renderSite } from './catalog.js';
import { clear, h } from './dom.js';
import { renderAbout, renderLocal, renderNotFound } from './pages.js';
import { createRunner } from './runner.js';
import { loadIndex } from './store.js';

const main = document.getElementById('main');
const TITLES = {
  run: 'honamweb – chạy lệnh OpenCLI trên web',
  catalog: 'Danh mục – honamweb',
  local: 'Chạy trên máy – honamweb',
  about: 'Giới thiệu – honamweb',
};

function setupTheme() {
  const button = document.getElementById('theme-toggle');
  if (!button) return;
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  const current = () => document.documentElement.dataset.theme ?? (dark.matches ? 'dark' : 'light');
  const label = () => { button.textContent = current() === 'dark' ? 'Nền sáng' : 'Nền tối'; };
  button.addEventListener('click', () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    // Stored as a bare string (not JSON): theme.js reads it before first paint on the next visit.
    try { localStorage.setItem('hw.theme', next); } catch { /* storage blocked: the choice lasts for this visit */ }
    label();
  });
  dark.addEventListener('change', label);
  label();
}

function markNav(section) {
  for (const link of document.querySelectorAll('[data-nav]')) {
    if (link.dataset.nav === section) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = TITLES[section] ?? TITLES.run;
}

async function boot() {
  setupTheme();
  let index;
  try {
    index = await loadIndex();
  } catch {
    clear(main).append(h('div', { class: 'page prose' },
      h('h1', { text: 'Không tải được danh mục lệnh' }),
      h('p', null, 'Kiểm tra kết nối mạng rồi ', h('button', { type: 'button', class: 'linklike', text: 'tải lại trang', onclick: () => location.reload() }), '.')));
    return;
  }

  const runner = createRunner(index);
  const catalog = createCatalog(index);
  let currentPath = null;

  function route() {
    const raw = location.hash.replace(/^#/, '') || '/';
    const cut = raw.indexOf('?');
    const path = cut === -1 ? raw : raw.slice(0, cut);
    const params = new URLSearchParams(cut === -1 ? '' : raw.slice(cut + 1));
    const changed = path !== currentPath;
    currentPath = path;

    if (path === '/' || path === '') {
      markNav('run');
      if (changed) clear(main).append(runner.el);
      runner.show(params);
    } else if (path === '/danh-muc') {
      markNav('catalog');
      if (changed) clear(main).append(catalog.el);
      catalog.show(params);
    } else if (path.startsWith('/site/')) {
      markNav('catalog');
      let id = path.slice('/site/'.length);
      try { id = decodeURIComponent(id); } catch { /* keep the raw text */ }
      clear(main).append(renderSite(index, id, params));
      document.title = `${id} – honamweb`;
    } else if (path === '/tren-may') {
      markNav('local');
      clear(main).append(renderLocal(index));
    } else if (path === '/gioi-thieu') {
      markNav('about');
      clear(main).append(renderAbout(index));
    } else {
      markNav('');
      clear(main).append(renderNotFound());
    }
    if (changed) {
      window.scrollTo(0, 0);
      // Move focus to the new view for keyboard and screen-reader users, without scrolling.
      main.focus({ preventScroll: true });
    }
  }

  window.addEventListener('hashchange', route);
  route();
}

boot();
