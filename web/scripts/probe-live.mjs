#!/usr/bin/env node
/**
 * Check a running honamweb deployment site by site.
 *
 *   node web/scripts/probe-live.mjs [base-url] [--site <id>]... [--delay <ms>] [--json]
 *
 *   node web/scripts/probe-live.mjs                              # https://honamweb.vercel.app
 *   node web/scripts/probe-live.mjs http://127.0.0.1:4173        # a local `dev.mjs`
 *   node web/scripts/probe-live.mjs --site binance --site hf
 *
 * For every site the catalog marks as runnable on the web it runs up to two
 * real commands through /api/run (one that needs no arguments, one taken from
 * the site's documentation) and reports which sources answered. `brief=1`
 * keeps the answers small. Requests are spaced out to stay inside the API's
 * rate limit, so a full pass takes a few minutes.
 *
 * Sources that keep refusing requests from the deployment belong in
 * WEB_DENY_SITES (web/server/policy.mjs) with the reason 'blocked'.
 *
 * Needs `npm run build` (for the catalog) and outbound network access.
 * Exits 1 when a site has no working command.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLine, parseArgs, runQuery, tokenize } from '../site/assets/cli.js';
import { buildCatalog } from './lib/catalog.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REQUEST_TIMEOUT_MS = 40_000;

/** Commands that list something without being asked for anything, best first. */
const NO_ARGUMENT_PREFERENCE = [
  'top', 'hot', 'trending', 'latest', 'new', 'news', 'frontpage', 'popular', 'recent', 'main', 'today', 'global',
  'repos', 'models', 'feeds', 'categories', 'tags', 'active', 'rank', 'ranking', 'posts', 'curated', 'recommend',
];

function parseCli(argv) {
  const options = { base: 'https://honamweb.vercel.app', sites: [], delay: 1700, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--site') options.sites.push(argv[++i]);
    else if (arg === '--delay') options.delay = Math.max(0, Number(argv[++i]) || 0);
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (!arg.startsWith('-')) options.base = arg.replace(/\/+$/, '');
    else throw new Error(`Unknown option ${arg}`);
  }
  return options;
}

/**
 * Choose what to run for one site.
 * @param {{ id: string, commands: any[], examples?: Array<{ line: string, command: string|null }> }} detail
 * @returns {Array<{ line: string, query: string }>}
 */
export function pickProbes(detail) {
  const runnable = detail.commands.filter((command) => command.web === 'w');
  const picks = [];
  const withLimit = (command, values) => {
    const out = { ...values };
    if (out.limit === undefined && command.args.some((arg) => arg.name === 'limit')) out.limit = '2';
    return out;
  };
  const add = (command, values) => {
    const line = buildLine(detail.id, command, values);
    if (picks.some((pick) => pick.line === line)) return;
    picks.push({ line, query: runQuery(detail.id, command.name, values) });
  };

  const noArguments = runnable
    .filter((command) => !command.args.some((arg) => arg.required))
    .sort((a, b) => rank(a.name) - rank(b.name));
  if (noArguments[0]) add(noArguments[0], withLimit(noArguments[0], {}));

  for (const example of detail.examples ?? []) {
    const command = runnable.find((candidate) => candidate.name === example.command);
    if (!command || !command.args.some((arg) => arg.required)) continue;
    const parsed = parseArgs(tokenize(example.line).tokens.slice(2), command);
    if (!parsed.ok) continue;
    add(command, withLimit(command, parsed.values));
    break;
  }
  return picks;
}

function rank(name) {
  const at = NO_ARGUMENT_PREFERENCE.indexOf(name);
  return at === -1 ? NO_ARGUMENT_PREFERENCE.length : at;
}

async function runProbe(base, probe) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${base}/api/run?${probe.query}&brief=1`, { signal: controller.signal, headers: { accept: 'application/json' } });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* the platform answers timeouts in plain text */ }
    const ms = Date.now() - startedAt;
    if (body?.ok === true) {
      return { ...probe, ok: body.count > 0, status: response.status, ms, rows: body.count, note: body.count > 0 ? '' : 'no rows' };
    }
    const note = body?.error ? `${body.error.code}: ${body.error.message}` : text.replace(/\s+/g, ' ').trim().slice(0, 120);
    return { ...probe, ok: false, status: response.status, ms, rows: 0, note };
  } catch (err) {
    const note = controller.signal.aborted ? `no answer within ${REQUEST_TIMEOUT_MS / 1000}s` : String(err?.cause?.message ?? err?.message ?? err);
    return { ...probe, ok: false, status: 0, ms: Date.now() - startedAt, rows: 0, note };
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const options = parseCli(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: node web/scripts/probe-live.mjs [base-url] [--site <id>]... [--delay <ms>] [--json]');
    return;
  }
  const { details } = await buildCatalog({ root: ROOT });
  const wanted = new Set(options.sites);
  for (const site of wanted) if (!details.has(site)) throw new Error(`Unknown site "${site}"`);

  const plan = [];
  for (const detail of details.values()) {
    if (wanted.size > 0 && !wanted.has(detail.id)) continue;
    for (const probe of pickProbes(detail)) plan.push({ site: detail.id, ...probe });
  }
  if (plan.length === 0) throw new Error('Nothing to probe: no web-runnable command matches.');
  if (!options.json) console.log(`Probing ${options.base}: ${plan.length} commands on ${new Set(plan.map((p) => p.site)).size} sites\n`);

  const results = [];
  for (const [i, probe] of plan.entries()) {
    if (i > 0 && options.delay) await sleep(options.delay);
    const result = await runProbe(options.base, probe);
    results.push(result);
    if (!options.json) {
      const mark = result.ok ? 'ok  ' : 'FAIL';
      const tail = result.ok ? `${result.rows} rows` : `HTTP ${result.status || '-'}  ${result.note}`;
      console.log(`${mark}  ${String(result.ms).padStart(6)} ms  ${result.line}${result.ok ? '' : '\n' + ' '.repeat(18)}${result.ok ? `  (${tail})` : tail}`);
    }
  }

  const bySite = new Map();
  for (const result of results) {
    if (!bySite.has(result.site)) bySite.set(result.site, []);
    bySite.get(result.site).push(result);
  }
  const dead = [...bySite].filter(([, list]) => list.every((r) => !r.ok)).map(([site]) => site);
  const partial = [...bySite].filter(([, list]) => list.some((r) => !r.ok) && list.some((r) => r.ok)).map(([site]) => site);

  if (options.json) {
    console.log(JSON.stringify({ base: options.base, checkedAt: new Date().toISOString(), dead, partial, results }, null, 2));
  } else {
    console.log(`\n${results.filter((r) => r.ok).length}/${results.length} commands answered.`);
    if (partial.length) console.log(`Partly working: ${partial.join(', ')}`);
    if (dead.length) console.log(`No working command: ${dead.join(', ')}\n→ if this repeats, add them to WEB_DENY_SITES in web/server/policy.mjs with the reason 'blocked'.`);
  }
  if (dead.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(2); });
}
