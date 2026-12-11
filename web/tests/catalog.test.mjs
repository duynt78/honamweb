import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCatalog, FEATURED_LINES } from '../scripts/lib/catalog.mjs';
import { pickProbes } from '../scripts/probe-live.mjs';
import { parseArgs, resolveLine } from '../site/assets/cli.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let catalog;

before(async () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'dist', 'src', 'help.js')), 'OpenCLI is not built; run `npm run build` first');
  catalog = await buildCatalog({ root: ROOT, commit: 'test', builtAt: '2026-01-01T00:00:00.000Z' });
});

test('index covers the whole manifest', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'cli-manifest.json'), 'utf8'));
  const { index } = catalog;
  // Websites from web/sites.json add one command each on top of OpenCLI's.
  const added = index.sites.filter((site) => site.feed).length;
  assert.equal(index.counts.commands, manifest.length + added);
  assert.equal(index.sites.reduce((sum, site) => sum + site.commands.length, 0), manifest.length + added);
  assert.equal(index.counts.sites, index.sites.length);
  assert.equal(index.counts.webCommands, index.sites.reduce((sum, site) => sum + site.commands.filter((c) => c[2] === 'w').length, 0));
  assert.ok(index.opencli.version);
});

test('site details carry what the runner needs', () => {
  const hn = catalog.details.get('hackernews');
  assert.equal(hn.title, 'HackerNews');
  assert.equal(hn.domain, 'news.ycombinator.com');
  const top = hn.commands.find((c) => c.name === 'top');
  assert.equal(top.web, 'w');
  assert.deepEqual(top.args, [{ name: 'limit', type: 'int', default: 20, help: 'Number of stories' }]);
  assert.match(top.help, /^Usage: opencli hackernews top \[options\]/);
  assert.equal(top.source, 'clis/hackernews/top.js');
  assert.ok(fs.existsSync(path.join(ROOT, top.source)));
  assert.match(hn.help, /^Usage: opencli hackernews <command>/);
  assert.ok(hn.examples.some((ex) => ex.line === 'hackernews top --limit 5' && ex.command === 'top'));

  const twitter = catalog.details.get('twitter');
  assert.ok(twitter.commands.every((c) => c.web === 'b'));
  assert.equal(catalog.details.get('spotify').commands.find((c) => c.name === 'status').web, 'l');
  assert.ok(catalog.details.get('dictionary').commands.every((c) => c.web === 'r'), 'a source that refuses servers is flagged, not offered');
});

test('every featured line parses cleanly against its command', () => {
  assert.deepEqual(catalog.index.featured, FEATURED_LINES);
  for (const line of FEATURED_LINES) {
    const resolved = resolveLine(line, catalog.index);
    assert.equal(resolved.kind, 'command', line);
    assert.equal(resolved.flag, 'w', line);
    const command = catalog.details.get(resolved.site).commands.find((c) => c.name === resolved.command);
    const parsed = parseArgs(resolved.rest, command);
    assert.equal(parsed.ok, true, `${line}: ${parsed.message ?? ''}`);
  }
});

test('only examples a command accepts make it into the catalog', () => {
  let kept = 0;
  for (const [site, detail] of catalog.details) {
    for (const example of detail.examples) {
      const command = detail.commands.find((c) => c.name === example.command);
      assert.ok(command, `${site}: "${example.line}" names an unknown command`);
      const resolved = resolveLine(example.line, catalog.index);
      assert.equal(resolved.kind, 'command', `${site}: "${example.line}"`);
      const parsed = parseArgs(resolved.rest, command);
      assert.equal(parsed.ok, true, `${site}: "${example.line}" → ${parsed.message ?? ''}`);
      kept++;
    }
  }
  assert.ok(kept > 500, `expected hundreds of usable examples, got ${kept}`);
});

test('the live probe picks runnable commands with arguments the command accepts', () => {
  const hn = pickProbes(catalog.details.get('hackernews'));
  assert.deepEqual(hn.map((p) => p.line), ['hackernews top --limit 2', 'hackernews search "machine learning" --limit 5']);
  assert.equal(hn[0].query, 'site=hackernews&cmd=top&a.limit=2');
  // Nothing to probe where nothing runs on the web.
  assert.deepEqual(pickProbes(catalog.details.get('twitter')), []);
  assert.deepEqual(pickProbes(catalog.details.get('dictionary')), []);
  let total = 0;
  for (const detail of catalog.details.values()) {
    const probes = pickProbes(detail);
    total += probes.length;
    if (detail.commands.some((c) => c.web === 'w')) assert.ok(probes.length >= 1, `${detail.id} has runnable commands but no probe`);
    for (const probe of probes) assert.match(probe.query, new RegExp(`^site=${detail.id.replace(/[-]/g, '\\-')}&cmd=`));
  }
  assert.ok(total >= catalog.index.counts.webSites);
});
