#!/usr/bin/env node
/**
 * Local preview of the built site.
 *
 *   node web/scripts/build.mjs --skip-docs     # once, and after every change
 *   node web/scripts/dev.mjs [--port 4173] [--mock]
 *
 * Serves .vercel/output/static and routes /api/run to the same handler Vercel
 * runs. `--mock` swaps the internet for web/tests/fixtures/network.mjs, which
 * is how the app is exercised on a machine without outbound network access.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler } from '../server/handler.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STATIC = path.join(ROOT, '.vercel', 'output', 'static');
const argv = process.argv.slice(2);
const port = Number(argv[argv.indexOf('--port') + 1]) || 4173;
const mock = argv.includes('--mock');

if (!fs.existsSync(path.join(STATIC, 'index.html'))) {
  console.error('No build found. Run: node web/scripts/build.mjs --skip-docs');
  process.exit(1);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon', '.xml': 'application/xml',
};

// Apply the same header rules Vercel will, so a CSP mistake shows up locally.
const config = JSON.parse(fs.readFileSync(path.join(ROOT, '.vercel', 'output', 'config.json'), 'utf8'));
const headerRules = config.routes.filter((route) => route.src && route.headers && route.continue);

const api = mock
  ? createHandler({
    installNetwork: async () => {
      const { createFixtureFetch } = await import('../tests/fixtures/network.mjs');
      globalThis.fetch = createFixtureFetch({ delayMs: 350 });
    },
  })
  : createHandler();

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/api/run') return void api(req, res);

  for (const rule of headerRules) {
    if (new RegExp(rule.src).test(url.pathname)) {
      for (const [name, value] of Object.entries(rule.headers)) res.setHeader(name, value);
    }
  }

  let file = path.normalize(path.join(STATIC, decodeURIComponent(url.pathname)));
  if (!file.startsWith(STATIC)) { res.writeHead(403); return void res.end(); }
  let stat = fs.statSync(file, { throwIfNoEntry: false });
  if (stat?.isDirectory()) { file = path.join(file, 'index.html'); stat = fs.statSync(file, { throwIfNoEntry: false }); }
  let status = 200;
  if (!stat?.isFile()) {
    const inDocs = url.pathname.startsWith('/docs/') && fs.existsSync(path.join(STATIC, 'docs', '404.html'));
    file = path.join(STATIC, inDocs ? 'docs/404.html' : '404.html');
    status = 404;
  }
  if (!res.hasHeader('content-type')) res.setHeader('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream');
  res.setHeader('cache-control', 'no-store');
  res.writeHead(status);
  fs.createReadStream(file).pipe(res);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`honamweb preview: http://127.0.0.1:${port}/ (${mock ? 'fixture network' : 'live network'})`);
});
