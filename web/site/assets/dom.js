/** Small DOM helpers. Everything dynamic goes through textContent, never innerHTML. */

/**
 * Create an element.
 * @param {string} tag
 * @param {Record<string, any> | null} [props] `class`, `text`, `dataset`, `on<Event>` handlers, or plain attributes
 * @param {...(Node | string | null | undefined | false | Array<Node | string | null | undefined | false>)} children
 * @returns {HTMLElement}
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, String(value));
    }
  }
  append(el, children);
  return el;
}

export function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

/** Inline command text, e.g. `opencli doctor`. */
export function code(text) {
  return h('code', { class: 'cmdtext', text });
}

export function readStore(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch { return fallback; }
}

export function writeStore(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked: not worth an error */ }
}

/** Copy text; works inside iframes where the async clipboard API is refused. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea', { class: 'visually-hidden', 'aria-hidden': 'true', tabindex: '-1' });
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

/** Button that copies text and says so for a moment. */
export function copyButton(label, getText, className = 'btn') {
  const button = h('button', { type: 'button', class: className, text: label });
  let timer;
  button.addEventListener('click', async () => {
    const ok = await copyText(typeof getText === 'function' ? await getText() : getText);
    button.textContent = ok ? 'Đã sao chép' : 'Không sao chép được';
    clearTimeout(timer);
    timer = setTimeout(() => { button.textContent = label; }, 1600);
  });
  return button;
}

export function download(filename, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const link = h('a', { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
