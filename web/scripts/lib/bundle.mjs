/**
 * Assemble the serverless function directory for Vercel's Build Output API.
 *
 * The function is a pruned mirror of the repository, so the handler finds the
 * OpenCLI engine at the same relative paths in development and in production:
 *
 *   index.cjs              entry point (loads web/server/handler.mjs)
 *   package.json           needed for `@jackwener/opencli/*` self-imports in adapters
 *   cli-manifest.json      the command manifest
 *   dist/src/**            compiled OpenCLI engine
 *   clis/<site>/**         adapters of web-runnable sites only
 *   node_modules/**        production dependencies only
 *   web/server/**          honamweb handler, policy, network guard
 */
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import * as acorn from 'acorn';
import { webRunState } from '../../server/policy.mjs';

const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

/** Vendored test suites that npm packages ship but nothing loads at runtime. */
const NODE_MODULES_SKIP = [/^@mixmark-io\/domino\/test(\/|$)/];

export function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

/**
 * Copy a directory tree, keeping only files the filter accepts.
 * @param {string} srcDir
 * @param {string} destDir
 * @param {(relPath: string, isDir: boolean) => boolean} [keep] relPath uses forward slashes
 * @returns {{ files: number, bytes: number }}
 */
export function copyTree(srcDir, destDir, keep = () => true) {
  const stats = { files: 0, bytes: 0 };
  const walk = (rel) => {
    const abs = path.join(srcDir, rel);
    for (const dirent of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name;
      const childAbs = path.join(srcDir, childRel);
      let isDir = dirent.isDirectory();
      let isFile = dirent.isFile();
      if (dirent.isSymbolicLink()) {
        const target = fs.statSync(childAbs, { throwIfNoEntry: false });
        if (!target) continue;
        isDir = target.isDirectory();
        isFile = target.isFile();
      }
      if (isDir) {
        if (keep(childRel, true)) walk(childRel);
      } else if (isFile && keep(childRel, false)) {
        copyFile(childAbs, path.join(destDir, childRel));
        stats.files++;
        stats.bytes += fs.statSync(childAbs).size;
      }
    }
  };
  walk('');
  return stats;
}

const isTestOrFixture = (rel) => /(^|\/)__fixtures__(\/|$)/.test(rel) || /\.test\.[cm]?js$/.test(rel);

/**
 * Import specifiers of a JS module: static imports, re-exports, and dynamic
 * import()/require() calls with a literal argument. Parsed with acorn (already
 * an OpenCLI dependency) because adapters are full of strings such as
 * `{ name: 'from', … }` that defeat a regular expression.
 * @param {string} source
 * @returns {string[]}
 */
export function findImports(source) {
  const specs = new Set();
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
  } catch {
    // Not parseable as a module: fall back to statements that start a line.
    for (const match of source.matchAll(/^\s*(?:import|export)\b[^'"\n;]*?\bfrom\s*['"]([^'"\n]+)['"]/gm)) specs.add(match[1]);
    for (const match of source.matchAll(/^\s*import\s*['"]([^'"\n]+)['"]/gm)) specs.add(match[1]);
    return [...specs];
  }
  const visit = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if ((node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration')
      && node.source && typeof node.source.value === 'string') {
      specs.add(node.source.value);
    } else if (node.type === 'ImportExpression' && node.source?.type === 'Literal' && typeof node.source.value === 'string') {
      specs.add(node.source.value);
    } else if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'require'
      && node.arguments.length === 1 && node.arguments[0].type === 'Literal' && typeof node.arguments[0].value === 'string') {
      specs.add(node.arguments[0].value);
    }
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      const child = node[key];
      if (Array.isArray(child)) { for (const item of child) if (item && typeof item === 'object') visit(item); }
      else if (child && typeof child === 'object') visit(child);
    }
  };
  visit(ast);
  return [...specs];
}

function resolveRelative(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.js`, `${base}.mjs`, path.join(base, 'index.js')]) {
    const stat = fs.statSync(candidate, { throwIfNoEntry: false });
    if (stat?.isFile()) return candidate;
  }
  return null;
}

/**
 * Work out which adapter files the web-runnable commands need.
 * @param {string} root repository root
 * @param {any[]} manifest
 */
export function planAdapterFiles(root, manifest) {
  const clisDir = path.join(root, 'clis');
  const runnable = manifest.filter((entry) => webRunState(entry).runnable);
  const sites = [...new Set(runnable.map((entry) => entry.site))].sort();
  /** @type {Set<string>} absolute paths */
  const files = new Set();

  // Whole site folders first: adapters share helpers inside their own folder.
  for (const site of sites) {
    const siteDir = path.join(clisDir, site);
    const walk = (dir) => {
      for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, dirent.name);
        const rel = path.relative(clisDir, abs).split(path.sep).join('/');
        if (isTestOrFixture(rel)) continue;
        if (dirent.isDirectory()) walk(abs);
        else if (dirent.isFile()) files.add(abs);
      }
    };
    walk(siteDir);
  }

  // Then follow relative imports that leave the site folder (shared helpers).
  const queue = [...files].filter((file) => /\.[cm]?js$/.test(file));
  /** @type {Map<string, Set<string>>} bare specifier → files importing it */
  const bare = new Map();
  const missing = [];
  while (queue.length) {
    const file = queue.pop();
    const source = fs.readFileSync(file, 'utf8');
    for (const spec of findImports(source)) {
      if (spec.startsWith('.')) {
        const target = resolveRelative(file, spec);
        if (!target) { missing.push(`${path.relative(root, file)} → ${spec}`); continue; }
        if (!target.startsWith(clisDir + path.sep)) {
          throw new Error(`Adapter ${path.relative(root, file)} imports outside clis/: ${spec}`);
        }
        if (!files.has(target)) { files.add(target); if (/\.[cm]?js$/.test(target)) queue.push(target); }
      } else if (!BUILTINS.has(spec)) {
        if (!bare.has(spec)) bare.set(spec, new Set());
        bare.get(spec).add(path.relative(root, file));
      }
    }
  }
  return { clisDir, sites, files: [...files].sort(), bare, missing, runnable };
}

/** Production packages from package-lock.json (lockfile v2/v3 `packages` map). */
export function productionPackages(root) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const packages = lock.packages ?? {};
  const out = [];
  for (const [key, meta] of Object.entries(packages)) {
    if (!key.startsWith('node_modules/') || meta.dev) continue;
    const abs = path.join(root, key);
    if (!fs.existsSync(abs)) {
      if (meta.optional || meta.peer) continue;
      throw new Error(`Production dependency ${key} is not installed; run npm ci first`);
    }
    out.push({ key, name: key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length), abs });
  }
  return out;
}

/**
 * @param {{ root: string, outDir: string, manifest: any[], runtime: string, maxDuration?: number,
 *           log?: (msg: string) => void }} options
 */
export function assembleFunction(options) {
  const { root, outDir, manifest, runtime, maxDuration = 30, log = () => {} } = options;
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  for (const file of ['package.json', 'cli-manifest.json', 'LICENSE']) {
    copyFile(path.join(root, file), path.join(outDir, file));
  }

  const distSrc = path.join(root, 'dist', 'src');
  if (!fs.existsSync(path.join(distSrc, 'execution.js'))) {
    throw new Error('dist/src/execution.js is missing; run `npm run build` first');
  }
  const dist = copyTree(distSrc, path.join(outDir, 'dist', 'src'), (rel, isDir) => {
    if (isTestOrFixture(rel)) return false;
    return isDir || /\.(js|json)$/.test(rel);
  });
  log(`engine      ${dist.files} files, ${mb(dist.bytes)}`);

  const plan = planAdapterFiles(root, manifest);
  if (plan.missing.length) {
    throw new Error(`Unresolved adapter imports:\n  ${plan.missing.join('\n  ')}`);
  }
  let adapterBytes = 0;
  for (const file of plan.files) {
    copyFile(file, path.join(outDir, path.relative(root, file)));
    adapterBytes += fs.statSync(file).size;
  }
  log(`adapters    ${plan.files.length} files for ${plan.sites.length} sites, ${mb(adapterBytes)}`);

  const packages = productionPackages(root);
  const installed = new Set(packages.map((p) => p.name));
  let moduleBytes = 0;
  let moduleFiles = 0;
  for (const pkg of packages) {
    const stats = copyTree(pkg.abs, path.join(outDir, pkg.key), (rel, isDir) => {
      if (NODE_MODULES_SKIP.some((re) => re.test(`${pkg.name}/${rel}`))) return false;
      if (rel === 'node_modules' && isDir) return false; // nested packages are listed separately
      return isDir || !/\.(d\.[cm]?ts|map|md|markdown)$/i.test(rel) || /^(licen[cs]e|notice)/i.test(path.basename(rel));
    });
    moduleBytes += stats.bytes;
    moduleFiles += stats.files;
  }
  log(`node_modules ${packages.length} packages, ${moduleFiles} files, ${mb(moduleBytes)}`);

  // Every package an adapter imports must be in the bundle, or the command would fail at runtime.
  const selfName = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name;
  const unresolved = [];
  for (const [spec, importers] of plan.bare) {
    if (spec === selfName || spec.startsWith(`${selfName}/`)) continue;
    const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    if (!installed.has(name)) unresolved.push(`${spec} (imported by ${[...importers].slice(0, 3).join(', ')})`);
  }
  if (unresolved.length) {
    throw new Error(`Web-runnable adapters import packages that are not production dependencies:\n  ${unresolved.join('\n  ')}`);
  }

  const server = copyTree(path.join(root, 'web', 'server'), path.join(outDir, 'web', 'server'), (rel, isDir) => isDir || rel.endsWith('.mjs'));
  log(`handler     ${server.files} files`);

  // CommonJS entry so it loads the same way under every launcher; the handler itself is ESM.
  fs.writeFileSync(path.join(outDir, 'index.cjs'), [
    "'use strict';",
    'let handlerPromise;',
    'module.exports = async function honamweb(req, res) {',
    "  handlerPromise ??= import('./web/server/handler.mjs').then((mod) => mod.default);",
    '  const handler = await handlerPromise;',
    '  return handler(req, res);',
    '};',
    '',
  ].join('\n'));

  fs.writeFileSync(path.join(outDir, '.vc-config.json'), `${JSON.stringify({
    runtime,
    handler: 'index.cjs',
    launcherType: 'Nodejs',
    shouldAddHelpers: false,
    shouldAddSourcemapSupport: false,
    supportsResponseStreaming: false,
    maxDuration,
  }, null, 2)}\n`);

  return {
    sites: plan.sites,
    commands: plan.runnable.length,
    bytes: dist.bytes + adapterBytes + moduleBytes,
  };
}

export function mb(bytes) {
  return `${(bytes / 1e6).toFixed(1)} MB`;
}
