import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { intCapFor, isWebRunnable, MAX_ARG_LENGTH, PolicyError, screenArgs, WEB_DENY_SITES, webRunState } from '../server/policy.mjs';

const manifest = JSON.parse(fs.readFileSync(new URL('../../cli-manifest.json', import.meta.url), 'utf8'));
const entry = (over) => ({ site: 'example', name: 'list', strategy: 'public', browser: false, access: 'read', args: [], ...over });

test('only public, browserless, read-only commands run on the web', () => {
  assert.deepEqual(webRunState(entry()), { runnable: true });
  assert.deepEqual(webRunState(entry({ browser: true })), { runnable: false, reason: 'browser' });
  assert.deepEqual(webRunState(entry({ browser: undefined })), { runnable: false, reason: 'browser' });
  assert.deepEqual(webRunState(entry({ strategy: 'cookie' })), { runnable: false, reason: 'browser' });
  assert.deepEqual(webRunState(entry({ strategy: 'intercept' })), { runnable: false, reason: 'browser' });
  assert.deepEqual(webRunState(entry({ strategy: 'local' })), { runnable: false, reason: 'local' });
  assert.deepEqual(webRunState(entry({ access: 'write' })), { runnable: false, reason: 'write' });
  assert.deepEqual(webRunState(entry({ access: undefined })), { runnable: false, reason: 'write' });
  assert.deepEqual(webRunState(entry({ site: 'jira' })), { runnable: false, reason: 'credentials' });
  assert.deepEqual(webRunState(entry({ site: 'spotify' })), { runnable: false, reason: 'local' });
  assert.deepEqual(webRunState(entry({ site: 'oeis' })), { runnable: false, reason: 'blocked' });
});

test('the real manifest: every runnable command satisfies the rule', () => {
  const runnable = manifest.filter(isWebRunnable);
  assert.ok(runnable.length >= 200, `expected a few hundred runnable commands, got ${runnable.length}`);
  for (const item of runnable) {
    assert.equal(item.strategy, 'public', `${item.site}/${item.name}`);
    assert.equal(item.browser, false, `${item.site}/${item.name}`);
    assert.equal(item.access, 'read', `${item.site}/${item.name}`);
    assert.equal(WEB_DENY_SITES.has(item.site), false, `${item.site}/${item.name}`);
  }
  // Spot checks in both directions.
  const state = (site, name) => webRunState(manifest.find((e) => e.site === site && e.name === name));
  assert.equal(state('hackernews', 'top').runnable, true);
  assert.equal(state('wikipedia', 'summary').runnable, true);
  assert.equal(state('twitter', 'trending').runnable, false);
  assert.equal(state('spotify', 'status').runnable, false);
  assert.equal(state('confluence', 'search').runnable, false);
  assert.deepEqual(state('dictionary', 'search'), { runnable: false, reason: 'blocked' });
  assert.equal(state('binance', 'top').runnable, true);
});

test('the real manifest: denied sites still exist upstream', () => {
  // If upstream renames or drops one of these, the deny list needs a look.
  const sites = new Set(manifest.map((e) => e.site));
  for (const site of WEB_DENY_SITES.keys()) assert.ok(sites.has(site), `deny-listed site "${site}" is no longer in the manifest`);
});

test('numeric caps keep work bounded but never below a command default', () => {
  assert.equal(intCapFor({ name: 'limit', type: 'int', default: 20 }), 100);
  assert.equal(intCapFor({ name: 'limit', type: 'int', default: 250 }), 250);
  assert.equal(intCapFor({ name: 'comments-limit', type: 'int' }), 100);
  assert.equal(intCapFor({ name: 'contentLimit', type: 'int', default: 400 }), 400);
  assert.equal(intCapFor({ name: 'depth', type: 'int', default: 2 }), 5);
  assert.equal(intCapFor({ name: 'limit' }), null, 'untyped arguments are not capped');
  assert.equal(intCapFor({ name: 'page', type: 'int' }), null);
});

test('screenArgs accepts declared arguments and rejects the rest', () => {
  const cmd = { args: [{ name: 'query' }, { name: 'limit', type: 'int', default: 20 }] };
  assert.deepEqual(screenArgs(cmd, { query: 'rust', limit: '50' }), { query: 'rust', limit: '50' });
  assert.deepEqual(screenArgs(cmd, {}), {});
  assert.throws(() => screenArgs(cmd, { nope: '1' }), (err) => err instanceof PolicyError && err.code === 'ARGUMENT' && /nope/.test(err.message));
  assert.throws(() => screenArgs(cmd, { limit: '101' }), /tối đa là 100/);
  assert.throws(() => screenArgs(cmd, { limit: '1e9' }), /tối đa là 100/);
  assert.throws(() => screenArgs(cmd, { query: 'x'.repeat(MAX_ARG_LENGTH + 1) }), /dài quá/);
  // Non-numeric text is left for OpenCLI's own validation to report.
  assert.deepEqual(screenArgs(cmd, { limit: 'many' }), { limit: 'many' });
});
