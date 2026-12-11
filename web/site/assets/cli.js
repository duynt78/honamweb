/**
 * Command-line handling for the honamweb runner: tokenizing, resolving a line
 * against the catalog, parsing arguments the way `opencli` does, and building
 * a line back from form values. Pure functions, shared with the tests.
 */

/** OpenCLI's own top-level commands. They manage a local install and have no web equivalent. */
export const LOCAL_ONLY_COMMANDS = new Set([
  'browser', 'doctor', 'daemon', 'plugin', 'adapter', 'profile', 'auth', 'completion',
  'convention-audit', 'skills',
]);

export const OUTPUT_FORMATS = ['table', 'plain', 'json', 'yaml', 'md', 'csv'];
const FORMAT_ALIASES = new Map([['yml', 'yaml'], ['markdown', 'md']]);

/**
 * Split a command line into words with shell-like quoting.
 * @param {string} line
 * @returns {{ tokens: string[], unterminated: boolean }}
 */
export function tokenize(line) {
  const tokens = [];
  let current = '';
  let started = false;
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) { quote = ''; continue; }
      if (ch === '\\' && quote === '"' && i + 1 < line.length && '"\\$`'.includes(line[i + 1])) {
        current += line[++i];
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (ch === '\\' && i + 1 < line.length) { current += line[++i]; started = true; continue; }
    if (/\s/.test(ch)) {
      if (started) { tokens.push(current); current = ''; started = false; }
      continue;
    }
    current += ch;
    started = true;
  }
  if (started) tokens.push(current);
  return { tokens, unterminated: quote !== '' };
}

/** Quote a value so `tokenize` reads it back as one word. */
export function quote(value) {
  const text = String(value);
  if (text !== '' && /^[\p{L}\p{N}_@%+=:,./-]+$/u.test(text) && !text.startsWith('-')) return text;
  return `"${text.replace(/(["\\$`])/g, '\\$1')}"`;
}

/** Drop a leading `opencli` word, which people paste from the docs. */
export function stripProgram(tokens) {
  return tokens[0] === 'opencli' ? tokens.slice(1) : tokens;
}

/**
 * Build `site command …` from form values. Options equal to their default are left out.
 * @param {string} site
 * @param {{ name: string, args: Array<any> }} command
 * @param {Record<string, string|boolean|undefined>} values
 */
export function buildLine(site, command, values) {
  const parts = [site, command.name];
  const positionals = command.args.filter((a) => a.positional);
  // A positional can only be written if every positional before it is written too.
  let lastFilled = -1;
  positionals.forEach((arg, i) => { if (hasValue(values[arg.name])) lastFilled = i; });
  positionals.forEach((arg, i) => {
    if (i > lastFilled) return;
    parts.push(quote(values[arg.name] ?? ''));
  });
  for (const arg of command.args) {
    if (arg.positional) continue;
    const value = values[arg.name];
    if (!hasValue(value)) continue;
    if (isBooleanArg(arg)) {
      const on = value === true || value === 'true';
      const dflt = arg.default === true || arg.default === 'true';
      if (on === dflt) continue;
      parts.push(on ? `--${arg.name}` : `--${arg.name}=false`);
      continue;
    }
    if (arg.default !== undefined && String(arg.default) === String(value)) continue;
    parts.push(`--${arg.name}`, quote(value));
  }
  return parts.join(' ');
}

function hasValue(value) {
  return value !== undefined && value !== null && value !== '';
}

export function isBooleanArg(arg) {
  return arg.type === 'boolean' || arg.type === 'bool';
}

/**
 * First pass: work out what a line refers to, using only the catalog index.
 *
 * @param {string} line
 * @param {{ sites: Array<{ id: string, commands: Array<any[]> }> }} index
 * @returns {
 *   | { kind: 'empty' }
 *   | { kind: 'syntax', message: string }
 *   | { kind: 'version' } | { kind: 'root-help' } | { kind: 'list', query: string }
 *   | { kind: 'local-only', name: string }
 *   | { kind: 'unknown-site', name: string, suggestions: string[] }
 *   | { kind: 'site', site: string, rest: string[] }
 *   | { kind: 'unknown-command', site: string, name: string, suggestions: string[] }
 *   | { kind: 'command', site: string, command: string, flag: string, rest: string[] }
 * }
 */
export function resolveLine(line, index) {
  const { tokens: raw, unterminated } = tokenize(line);
  if (unterminated) return { kind: 'syntax', message: 'Thiếu dấu nháy đóng.' };
  const tokens = stripProgram(raw);
  if (tokens.length === 0) return { kind: 'empty' };
  const [first, second, ...rest] = tokens;

  if (first === '--version' || first === '-V') return { kind: 'version' };
  if (first === '--help' || first === '-h' || first === 'help') return { kind: 'root-help' };
  if (first === 'list') return { kind: 'list', query: tokens.slice(1).filter((t) => !t.startsWith('-')).join(' ') };

  const site = index.sites.find((s) => s.id === first);
  if (!site) {
    if (LOCAL_ONLY_COMMANDS.has(first)) return { kind: 'local-only', name: first };
    return { kind: 'unknown-site', name: first, suggestions: closest(first, index.sites.map((s) => s.id)) };
  }
  if (second === undefined || second === '--help' || second === '-h') return { kind: 'site', site: site.id, rest: [] };
  if (second.startsWith('-')) return { kind: 'site', site: site.id, rest: [second, ...rest] };

  const row = findCommandRow(site, second);
  if (!row) {
    return { kind: 'unknown-command', site: site.id, name: second, suggestions: closest(second, site.commands.map((c) => c[0])) };
  }
  return { kind: 'command', site: site.id, command: row[0], flag: row[2], rest };
}

/** Look a command up by name or alias in an index site entry. */
export function findCommandRow(site, name) {
  return site.commands.find((c) => c[0] === name) ?? site.commands.find((c) => Array.isArray(c[4]) && c[4].includes(name)) ?? null;
}

/**
 * Second pass: parse the words after `site command` against the command's arguments.
 *
 * @param {string[]} rest
 * @param {{ name: string, args: Array<any> }} command
 * @returns {{ ok: true, values: Record<string, string>, format: string|null, help: boolean, ignored: string[] }
 *          | { ok: false, message: string, hint?: string }}
 */
export function parseArgs(rest, command) {
  const options = new Map(command.args.filter((a) => !a.positional).map((a) => [a.name, a]));
  const positionals = command.args.filter((a) => a.positional);
  /** @type {Record<string, string>} */
  const values = {};
  const loose = [];
  const ignored = [];
  let format = null;
  let help = false;
  let literal = false;

  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (literal || !word.startsWith('-') || word === '-' || /^-\d/.test(word)) { loose.push(word); continue; }
    if (word === '--') { literal = true; continue; }
    if (word === '-h' || word === '--help') { help = true; continue; }
    if (word === '-v' || word === '--verbose') { ignored.push(word); continue; }

    const eq = word.startsWith('--') ? word.indexOf('=') : -1;
    const flag = eq === -1 ? word : word.slice(0, eq);
    const inline = eq === -1 ? undefined : word.slice(eq + 1);
    const takeNext = () => (i + 1 < rest.length ? rest[++i] : undefined);

    if (flag === '-f' || flag === '--format') {
      const value = inline ?? takeNext();
      const normalized = FORMAT_ALIASES.get(String(value).toLowerCase()) ?? String(value).toLowerCase();
      if (value === undefined || !OUTPUT_FORMATS.includes(normalized)) {
        return { ok: false, message: `Định dạng "${value ?? ''}" không hợp lệ.`, hint: `Chọn một trong: ${OUTPUT_FORMATS.join(', ')}` };
      }
      format = normalized;
      continue;
    }
    if (flag === '--trace') { ignored.push(flag); if (inline === undefined) takeNext(); continue; }
    if (!flag.startsWith('--')) {
      return { ok: false, message: `Không hiểu tùy chọn "${word}".`, hint: optionsHint(options) };
    }

    const def = options.get(flag.slice(2));
    if (!def) {
      const near = closest(flag.slice(2), [...options.keys()]).map((n) => `--${n}`);
      return {
        ok: false,
        message: `Lệnh ${command.name} không có tùy chọn "${flag}".`,
        hint: near.length ? `Có phải bạn muốn: ${near.join(', ')}?` : optionsHint(options),
      };
    }
    if (inline !== undefined) { values[def.name] = inline; continue; }
    const next = rest[i + 1];
    if (isBooleanArg(def)) {
      if (next !== undefined && /^(true|false|1|0)$/i.test(next)) { values[def.name] = next.toLowerCase(); i++; }
      else values[def.name] = 'true';
      continue;
    }
    const nextIsValue = next !== undefined && (!next.startsWith('-') || /^-\d/.test(next) || next === '-');
    if (nextIsValue) { values[def.name] = next; i++; continue; }
    if (def.required || def.valueRequired) {
      return { ok: false, message: `Tùy chọn ${flag} cần một giá trị.`, hint: def.help };
    }
    values[def.name] = 'true';
  }

  if (loose.length > positionals.length) {
    const extra = loose.slice(positionals.length).map(quote).join(' ');
    const usage = positionals.length
      ? `Lệnh này nhận ${positionals.map((a) => `<${a.name}>`).join(' ')}. Giá trị có khoảng trắng cần đặt trong dấu nháy.`
      : 'Lệnh này không nhận tham số vị trí; dùng tùy chọn dạng --tên giá-trị.';
    return { ok: false, message: `Thừa tham số: ${extra}`, hint: usage };
  }
  loose.forEach((word, i) => { values[positionals[i].name] = word; });

  if (!help) {
    for (const arg of command.args) {
      if (arg.required && !hasValue(values[arg.name])) {
        const label = arg.positional ? `<${arg.name}>` : `--${arg.name}`;
        return { ok: false, message: `Thiếu ${label}.`, hint: arg.help };
      }
      const value = values[arg.name];
      if (!hasValue(value)) continue;
      if ((arg.type === 'int' || arg.type === 'number') && !Number.isFinite(Number(value))) {
        return { ok: false, message: `${arg.positional ? `<${arg.name}>` : `--${arg.name}`} phải là một số, đang là "${value}".` };
      }
      if (Array.isArray(arg.choices) && arg.choices.length && !arg.choices.map(String).includes(String(value))) {
        return {
          ok: false,
          message: `${arg.positional ? `<${arg.name}>` : `--${arg.name}`} không nhận giá trị "${value}".`,
          hint: `Chọn một trong: ${arg.choices.join(', ')}`,
        };
      }
    }
  }
  return { ok: true, values, format, help, ignored };
}

function optionsHint(options) {
  const names = [...options.keys()].map((n) => `--${n}`);
  return names.length ? `Tùy chọn của lệnh này: ${names.join(', ')}` : 'Lệnh này không có tùy chọn riêng.';
}

/** Query string for /api/run. */
export function runQuery(site, command, values) {
  const params = new URLSearchParams({ site, cmd: command });
  for (const [name, value] of Object.entries(values)) {
    if (hasValue(value)) params.set(`a.${name}`, String(value));
  }
  return params.toString();
}

/**
 * Completions for the word being typed.
 *
 * @param {string} line
 * @param {{ sites: Array<{ id: string, title: string, commands: Array<any[]> }> }} index
 * @param {(site: string) => ({ commands: Array<{ name: string, args: Array<any> }> } | undefined)} loadedDetail
 * @param {number} [limit]
 * @returns {Array<{ kind: 'site'|'command'|'option', label: string, detail: string, line: string, web: boolean }>}
 */
export function suggest(line, index, loadedDetail, limit = 8) {
  const { tokens: raw, unterminated } = tokenize(line);
  if (unterminated) return [];
  const hadProgram = raw[0] === 'opencli';
  const tokens = stripProgram(raw);
  const typingNew = line === '' || /\s$/.test(line);
  const done = typingNew ? tokens : tokens.slice(0, -1);
  const partial = typingNew ? '' : tokens[tokens.length - 1];
  const prefix = (hadProgram ? ['opencli'] : []).concat(done.map(quote));
  const make = (word) => `${[...prefix, word].join(' ')} `;

  if (done.length === 0) {
    return rank(index.sites, partial, (s) => s.id, (s) => s.commands.some((c) => c[2] === 'w'))
      .slice(0, limit)
      .map((s) => ({
        kind: 'site',
        label: s.id,
        detail: s.title !== s.id ? s.title : '',
        line: make(s.id),
        web: s.commands.some((c) => c[2] === 'w'),
      }));
  }

  const site = index.sites.find((s) => s.id === done[0]);
  if (!site) return [];
  if (done.length === 1) {
    return rank(site.commands, partial, (c) => c[0], (c) => c[2] === 'w')
      .slice(0, limit)
      .map((c) => ({ kind: 'command', label: c[0], detail: c[1], line: make(c[0]), web: c[2] === 'w' }));
  }

  const row = findCommandRow(site, done[1]);
  const command = row && loadedDetail(site.id)?.commands.find((c) => c.name === row[0]);
  if (!command) return [];
  const web = row[2] === 'w';
  const previous = done[done.length - 1];
  const previousDef = previous?.startsWith('--') ? command.args.find((a) => !a.positional && a.name === previous.slice(2)) : null;
  if (previousDef?.choices?.length && !isBooleanArg(previousDef)) {
    return previousDef.choices
      .map(String)
      .filter((choice) => choice.startsWith(partial))
      .slice(0, limit)
      .map((choice) => ({ kind: 'option', label: choice, detail: `--${previousDef.name}`, line: make(quote(choice)), web }));
  }
  if (partial !== '' && !partial.startsWith('-')) return [];
  const used = new Set(done.filter((t) => t.startsWith('--')).map((t) => t.slice(2).split('=')[0]));
  return command.args
    .filter((a) => !a.positional && !used.has(a.name) && `--${a.name}`.startsWith(partial))
    .slice(0, limit)
    .map((a) => ({ kind: 'option', label: `--${a.name}`, detail: a.help ?? '', line: make(`--${a.name}`), web }));
}

function rank(items, partial, key, preferred) {
  const needle = partial.toLowerCase();
  const scored = [];
  for (const item of items) {
    const name = key(item).toLowerCase();
    let score;
    if (needle === '') score = 2;
    else if (name.startsWith(needle)) score = 0;
    else if (name.includes(needle)) score = 1;
    else continue;
    scored.push({ item, score: score * 2 + (preferred(item) ? 0 : 1), name });
  }
  scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name, 'en'));
  return scored.map((s) => s.item);
}

/** Names within a small edit distance of `word`, closest first. */
export function closest(word, candidates, max = 3) {
  const needle = word.toLowerCase();
  const scored = [];
  for (const candidate of candidates) {
    const name = candidate.toLowerCase();
    const distance = name.startsWith(needle) || needle.startsWith(name) ? 1 : editDistance(needle, name);
    const budget = Math.max(2, Math.floor(Math.max(needle.length, name.length) / 3));
    if (distance <= budget) scored.push({ candidate, distance });
  }
  scored.sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate, 'en'));
  return scored.slice(0, max).map((s) => s.candidate);
}

function editDistance(a, b) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = temp;
    }
  }
  return prev[b.length];
}
