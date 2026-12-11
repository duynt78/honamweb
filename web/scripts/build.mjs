#!/usr/bin/env node
/**
 * Build honamweb into Vercel's Build Output API layout (.vercel/output).
 *
 *   node web/scripts/build.mjs [--skip-core] [--skip-docs]
 *
 * Steps:
 *   1. core      compile OpenCLI (tsc) and regenerate cli-manifest.json
 *   2. static    copy the web app, write the catalog JSON, adapter sources, vendor files
 *   3. function  assemble the /api/run serverless function
 *   4. docs      build the bundled OpenCLI documentation (VitePress) into /docs
 *   5. config    routes and headers
 *   6. verify    load every adapter from an isolated copy of the function
 *
 * The web layer has no npm dependencies of its own; it builds with what the
 * repository's root `npm ci` installs.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleFunction, copyFile, copyTree, mb } from './lib/bundle.mjs';
import { buildCatalog } from './lib/catalog.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, '.vercel', 'output');
const STATIC = path.join(OUT, 'static');
const flags = new Set(process.argv.slice(2));
const startedAt = Date.now();

const log = (msg) => console.log(`[honamweb] ${msg}`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${result.status}`);
}

function capture(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : '';
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

// ── 1. core ──────────────────────────────────────────────────────────────────
const coreBuilt = fs.existsSync(path.join(ROOT, 'dist', 'src', 'execution.js'));
if (flags.has('--skip-core') && coreBuilt) {
  log('core: reusing dist/ (--skip-core)');
} else {
  log('core: compiling OpenCLI and regenerating the manifest');
  run(npm, ['run', 'build']);
}

// ── 2. static ────────────────────────────────────────────────────────────────
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(STATIC, { recursive: true });

const commit = (process.env.VERCEL_GIT_COMMIT_SHA || capture('git', ['rev-parse', 'HEAD'])).slice(0, 7);
const builtAt = new Date().toISOString();
const buildId = commit || String(startedAt);
const skipDocs = flags.has('--skip-docs') || process.env.HONAMWEB_SKIP_DOCS === '1';

const site = copyTree(path.join(ROOT, 'web', 'site'), STATIC);
log(`static: ${site.files} app files, ${mb(site.bytes)}`);

// Docs are built before the catalog so the catalog knows whether /docs exists.
let docsBundled = false;
if (skipDocs) {
  log('docs: skipped');
} else {
  try {
    log('docs: building the bundled OpenCLI documentation');
    run(npx, ['vitepress', 'build', 'docs'], { stdio: ['ignore', 'ignore', 'inherit'] });
    const docsOut = path.join(ROOT, 'docs', '.vitepress', 'dist');
    const docs = copyTree(docsOut, path.join(STATIC, 'docs'), (rel) => rel !== 'sitemap.xml');
    brandBundledDocs(path.join(STATIC, 'docs'));
    docsBundled = true;
    log(`docs: ${docs.files} files, ${mb(docs.bytes)}`);
  } catch (err) {
    // The app works without the bundled docs: it links to the official site instead.
    log(`docs: build failed, continuing without bundled docs (${err instanceof Error ? err.message : err})`);
    fs.rmSync(path.join(STATIC, 'docs'), { recursive: true, force: true });
  }
}

const { index, details } = await buildCatalog({ root: ROOT, commit, builtAt, docsBundled });
const dataDir = path.join(STATIC, 'data');
fs.mkdirSync(path.join(dataDir, 'sites'), { recursive: true });
fs.writeFileSync(path.join(dataDir, 'index.json'), JSON.stringify(index));
for (const [id, detail] of details) {
  fs.writeFileSync(path.join(dataDir, 'sites', `${id}.json`), JSON.stringify(detail));
}
log(`catalog: ${index.counts.sites} sites, ${index.counts.commands} commands, ` +
  `${index.counts.webCommands} runnable on the web across ${index.counts.webSites} sites`);

// Stamp the HTML shells: a build id for cache busting, live counts for the description.
for (const file of ['index.html', '404.html']) {
  const target = path.join(STATIC, file);
  if (!fs.existsSync(target)) continue;
  fs.writeFileSync(target, fs.readFileSync(target, 'utf8')
    .replaceAll('__BUILD__', buildId)
    .replaceAll('__WEB_COMMANDS__', String(index.counts.webCommands))
    .replaceAll('__WEB_SITES__', String(index.counts.webSites)));
}

// Adapter sources for the "view source" panel, served as plain text.
const code = copyTree(path.join(ROOT, 'clis'), path.join(STATIC, 'code', 'clis'), (rel, isDir) => {
  if (/(^|\/)__fixtures__(\/|$)/.test(rel) || /\.test\.[cm]?js$/.test(rel)) return false;
  return isDir || rel.endsWith('.js');
});
renameAll(path.join(STATIC, 'code'), /\.js$/, '.js.txt');
log(`sources: ${code.files} adapter files, ${mb(code.bytes)}`);

// js-yaml ships with OpenCLI; the YAML view uses the same library and options as the CLI.
copyFile(path.join(ROOT, 'node_modules', 'js-yaml', 'dist', 'js-yaml.mjs'), path.join(STATIC, 'assets', 'vendor', 'js-yaml.mjs'));
copyFile(path.join(ROOT, 'node_modules', 'js-yaml', 'LICENSE'), path.join(STATIC, 'assets', 'vendor', 'js-yaml.LICENSE.txt'));
copyFile(path.join(ROOT, 'LICENSE'), path.join(STATIC, 'LICENSE.txt'));

// ── 3. function ──────────────────────────────────────────────────────────────
const nodeMajor = Number(process.versions.node.split('.')[0]);
const runtime = nodeMajor >= 24 ? 'nodejs24.x' : 'nodejs22.x';
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'cli-manifest.json'), 'utf8'));
const fn = assembleFunction({
  root: ROOT,
  outDir: path.join(OUT, 'functions', 'api', 'run.func'),
  manifest,
  runtime,
  log: (msg) => log(`function: ${msg}`),
});
log(`function: /api/run on ${runtime}, ${fn.commands} commands, ${mb(fn.bytes)}`);

// ── 5. config ────────────────────────────────────────────────────────────────
const appCsp = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const config = {
  version: 3,
  routes: [
    // The app shell: strict CSP. The bundled docs are VitePress output and need inline scripts.
    {
      src: '^/(?!docs(?:/|$)|api/|code/).*$',
      headers: {
        'content-security-policy': appCsp,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'permissions-policy': 'camera=(), microphone=(), geolocation=()',
      },
      continue: true,
    },
    { src: '^/assets/fonts/.*$', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    {
      src: '^/code/.*$',
      headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex' },
      continue: true,
    },
    // The official documentation lives at opencli.info; keep this copy out of search results.
    { src: '^/docs(?:/.*)?$', headers: { 'x-robots-tag': 'noindex' }, continue: true },
    { handle: 'filesystem' },
    ...(docsBundled ? [{ src: '^/docs/.*$', status: 404, dest: '/docs/404.html' }] : []),
    { src: '^/.*$', status: 404, dest: '/404.html' },
  ],
};
fs.writeFileSync(path.join(OUT, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

// ── 6. verify ────────────────────────────────────────────────────────────────
// A function that cannot load its adapters must fail the build, not a visitor's request.
run(process.execPath, [path.join(ROOT, 'web', 'scripts', 'verify-bundle.mjs'), path.join(OUT, 'functions', 'api', 'run.func')]);

const total = dirSize(OUT);
log(`done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s → .vercel/output (${total.files} files, ${mb(total.bytes)})`);

// ── helpers ──────────────────────────────────────────────────────────────────

function renameAll(dir, pattern, replacement) {
  for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, dirent.name);
    if (dirent.isDirectory()) renameAll(abs, pattern, replacement);
    else if (pattern.test(dirent.name)) fs.renameSync(abs, path.join(dir, dirent.name.replace(pattern, replacement)));
  }
}

function dirSize(dir) {
  const acc = { files: 0, bytes: 0 };
  const walk = (current) => {
    for (const dirent of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, dirent.name);
      if (dirent.isDirectory()) walk(abs);
      else if (dirent.isFile()) { acc.files++; acc.bytes += fs.statSync(abs).size; }
    }
  };
  walk(dir);
  return acc;
}

/**
 * Mark the bundled documentation as a copy shipped with honamweb and give it a
 * way back to the app. The pages themselves are upstream's, unchanged.
 */
function brandBundledDocs(docsDir) {
  const snippet = [
    '<style>',
    '.hw-docs-note{position:fixed;left:12px;bottom:12px;z-index:100;display:flex;gap:10px;align-items:baseline;',
    'padding:7px 11px;border:1px solid #17281f;background:#fcfdfb;color:#17281f;font:500 13px/1.3 system-ui,sans-serif;',
    'box-shadow:3px 3px 0 #dceedb;max-width:calc(100vw - 24px)}',
    '.hw-docs-note a{color:#2440c8;text-decoration:underline;white-space:nowrap}',
    '@media (max-width:560px){.hw-docs-note .hw-docs-more{display:none}}',
    '@media print{.hw-docs-note{display:none}}',
    '</style>',
    '<div class="hw-docs-note" lang="vi">',
    '<a href="/">Về honamweb</a>',
    '<span>Tài liệu OpenCLI đi kèm<span class="hw-docs-more">. Bản chính thức: <a href="https://opencli.info/docs/" rel="noopener">opencli.info</a></span></span>',
    '</div>',
  ].join('');
  const walk = (dir) => {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, dirent.name);
      if (dirent.isDirectory()) { walk(abs); continue; }
      if (!dirent.name.endsWith('.html')) continue;
      const html = fs.readFileSync(abs, 'utf8');
      const at = html.lastIndexOf('</body>');
      if (at === -1) continue;
      fs.writeFileSync(abs, `${html.slice(0, at)}${snippet}${html.slice(at)}`);
    }
  };
  walk(docsDir);
}
