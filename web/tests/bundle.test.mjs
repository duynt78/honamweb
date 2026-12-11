import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findImports, planAdapterFiles, productionPackages } from '../scripts/lib/bundle.mjs';
import { parseAdapterDoc } from '../scripts/lib/catalog.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('findImports reads real imports and ignores look-alike strings', () => {
  const source = `
    import { cli } from '@jackwener/opencli/registry';
    import fs from 'node:fs';
    export { helper } from './utils.js';
    export * from '../_shared/common.js';
    const lazy = () => import('./lazy.js');
    const legacy = require('./legacy.cjs');
    cli({ args: [{ name: 'from', required: true, help: 'Departure city' }, { name: 'to', help: 'import "nothing"' }] });
    const text = "from 'not-a-module'";
  `;
  assert.deepEqual(findImports(source).sort(), ['../_shared/common.js', './lazy.js', './legacy.cjs', './utils.js', '@jackwener/opencli/registry', 'node:fs'].sort());
});

test('adapter plan covers every runnable command and nothing from other sites', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'cli-manifest.json'), 'utf8'));
  const plan = planAdapterFiles(ROOT, manifest);
  assert.deepEqual(plan.missing, []);
  const files = new Set(plan.files.map((file) => path.relative(path.join(ROOT, 'clis'), file).split(path.sep).join('/')));
  for (const item of plan.runnable) assert.ok(files.has(item.modulePath), `${item.modulePath} missing from plan`);
  assert.ok(![...files].some((file) => file.startsWith('twitter/')), 'browser-only site leaked into the bundle plan');
  assert.ok(![...files].some((file) => /\.test\.js$/.test(file)), 'test files leaked into the bundle plan');
});

test('production packages come from the lockfile without dev dependencies', () => {
  const names = productionPackages(ROOT).map((pkg) => pkg.name);
  for (const expected of ['undici', 'js-yaml', 'acorn', 'ws']) assert.ok(names.includes(expected), `${expected} missing`);
  for (const dev of ['typescript', 'vitest', 'vitepress', 'tsx']) assert.ok(!names.includes(dev), `${dev} is a dev dependency`);
});

test('adapter docs yield a title and single-command examples', () => {
  const doc = parseAdapterDoc([
    '# HackerNews',
    '',
    '```bash',
    '# Top stories',
    'opencli hackernews top --limit 5',
    '',
    'opencli hackernews search "machine learning" --limit 5   # trailing note',
    '# Piped output is not a single command',
    'opencli hackernews top -f json | jq .',
    'opencli reddit hot',
    '$ opencli hackernews user pg',
    'opencli hackernews top --limit 5',
    '```',
    '',
    '```json',
    '{ "opencli hackernews top": true }',
    '```',
  ].join('\n'), 'hackernews');
  assert.equal(doc.title, 'HackerNews');
  assert.deepEqual(doc.examples, [
    { label: 'Top stories', line: 'hackernews top --limit 5' },
    { label: '', line: 'hackernews search "machine learning" --limit 5' },
    { label: 'Piped output is not a single command', line: 'hackernews user pg' },
  ]);
});
