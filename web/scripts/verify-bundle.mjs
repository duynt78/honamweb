#!/usr/bin/env node
/**
 * Prove that the assembled serverless function is self-contained.
 *
 *   node web/scripts/verify-bundle.mjs [.vercel/output/functions/api/run.func]
 *
 * The function directory is copied to a temporary folder outside the
 * repository, so nothing can be resolved from the repo's node_modules by
 * accident. Then, from that copy:
 *
 *   1. the entry point answers the health check through a real HTTP server
 *   2. every web-runnable adapter module imports and registers its command
 *   3. a command runs end to end against a stubbed network
 *
 * The build runs this after assembling the function, so a missing file fails
 * the deployment instead of failing a user's request.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = path.resolve(process.argv[2] ?? path.join(ROOT, '.vercel', 'output', 'functions', 'api', 'run.func'));

if (process.env.HONAMWEB_VERIFY_CHILD !== '1') {
  // Parent: copy the bundle away from the repo and re-run this script from the copy.
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'honamweb-func-'));
  try {
    fs.cpSync(source, copy, { recursive: true });
    fs.copyFileSync(fileURLToPath(import.meta.url), path.join(copy, '__verify.mjs'));
    const result = spawnSync(process.execPath, [path.join(copy, '__verify.mjs'), copy], {
      cwd: copy,
      stdio: 'inherit',
      env: { ...process.env, HONAMWEB_VERIFY_CHILD: '1', NODE_PATH: '' },
    });
    process.exit(result.status ?? 1);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

// ── Child: runs inside the isolated copy ─────────────────────────────────────
const bundle = path.resolve(process.argv[2]);
const fail = (msg) => { console.error(`[verify] FAILED: ${msg}`); process.exit(1); };
const importFrom = (rel) => import(pathToFileURL(path.join(bundle, rel)).href);

// 1. Entry point, loaded the way the platform loads it, behind a real HTTP server.
const requireFromBundle = createRequire(path.join(bundle, 'index.cjs'));
const entry = requireFromBundle('./index.cjs');
if (typeof entry !== 'function') fail('index.cjs does not export a request handler');
const server = http.createServer((req, res) => { entry(req, res); });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const nativeFetch = globalThis.fetch;
const get = async (pathname) => {
  // The handler replaces globalThis.fetch with the guarded one, so keep using the original here.
  const res = await nativeFetch(`${base}${pathname}`);
  return { status: res.status, headers: res.headers, body: await res.json() };
};

const health = await get('/api/run?health=1');
if (health.status !== 200 || health.body.ok !== true) fail(`health check returned ${health.status} ${JSON.stringify(health.body)}`);
console.log(`[verify] health ok: opencli ${health.body.opencli}, ${health.body.webCommands} web commands on ${health.body.node}`);

const blocked = await get('/api/run?site=twitter&cmd=trending');
if (blocked.status !== 403 || blocked.body.error?.code !== 'WEB_NOT_ALLOWED') {
  fail(`a browser command was not refused: ${blocked.status} ${JSON.stringify(blocked.body)}`);
}

// 2. Every runnable adapter must import from the bundle and register a matching command.
const { webRunState } = await importFrom('web/server/policy.mjs');
const { getRegistry } = await importFrom('dist/src/registry.js');
const manifest = JSON.parse(fs.readFileSync(path.join(bundle, 'cli-manifest.json'), 'utf8'));
const runnable = manifest.filter((entry) => webRunState(entry).runnable);
const problems = [];
for (const item of runnable) {
  const key = `${item.site}/${item.name}`;
  const file = path.join(bundle, 'clis', item.modulePath);
  if (!fs.existsSync(file)) { problems.push(`${key}: ${item.modulePath} is not in the bundle`); continue; }
  try {
    await import(pathToFileURL(file).href);
  } catch (err) {
    problems.push(`${key}: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
    continue;
  }
  const cmd = getRegistry().get(key);
  if (!cmd) problems.push(`${key}: module loaded but did not register the command`);
  else if (typeof cmd.func !== 'function' && !Array.isArray(cmd.pipeline)) problems.push(`${key}: no func or pipeline`);
  else if (!webRunState({ ...cmd, site: item.site }).runnable) problems.push(`${key}: registered command is not web-runnable`);
}
if (problems.length) fail(`${problems.length} adapter problem(s):\n  ${problems.join('\n  ')}`);
console.log(`[verify] ${runnable.length} adapters import and register from the bundle`);

// Adapters of sites that are not web-runnable must not ship in the function at all.
const runnableSites = new Set(runnable.map((item) => item.site));
const strayModules = manifest
  .filter((item) => !runnableSites.has(item.site))
  .filter((item) => fs.existsSync(path.join(bundle, 'clis', item.modulePath)))
  .map((item) => item.modulePath);
if (strayModules.length) fail(`adapters of non-web sites are in the bundle: ${[...new Set(strayModules)].slice(0, 5).join(', ')}`);

// 3. One full run through the engine with a stubbed network (the real guard needs the internet).
const { createHandler } = await importFrom('web/server/handler.mjs');
const stubbed = createHandler({
  root: bundle,
  installNetwork: async () => {
    globalThis.fetch = async (input) => {
      const url = String(input?.url ?? input);
      const json = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/v0/topstories.json')) return json([11, 12, 13, 14]);
      const item = url.match(/\/v0\/item\/(\d+)\.json$/);
      if (item) return json({ id: Number(item[1]), title: `Story ${item[1]}`, score: 10, by: 'tester', descendants: 2, url: 'https://example.com/' });
      return new Response('{}', { status: 404 });
    };
  },
});
const result = await new Promise((resolve) => {
  const headers = {};
  stubbed(
    { method: 'GET', url: '/api/run?site=hackernews&cmd=top&a.limit=2', headers: {} },
    {
      statusCode: 200,
      setHeader(name, value) { headers[name] = value; },
      end(body) { resolve({ status: this.statusCode, headers, body: JSON.parse(body) }); },
    },
  );
});
if (result.status !== 200 || result.body.count !== 2 || result.body.data?.[0]?.title !== 'Story 11') {
  fail(`stubbed run returned ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
}
if (!String(result.headers['cache-control']).includes('s-maxage')) fail('successful runs are not CDN-cacheable');
console.log('[verify] end-to-end run ok (hackernews top, stubbed network)');

server.close();
process.exit(0);
