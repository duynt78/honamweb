import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCatalog, readSharedSites } from '../scripts/lib/catalog.mjs';
import { parseArgs, resolveLine, runQuery, tokenize } from '../site/assets/cli.js';
import {
  checkSiteList, checkSiteRecord, countCatalog, FEED_COMMAND, feedRunnerLine, feedSiteDetail, feedSiteRow, hostOf,
  sameFeed, siteIdProblem, suggestSiteId, typedAddress,
} from '../site/assets/sites.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SAMPLE = { id: 'baomau', title: 'Báo Mẫu', url: 'https://baomau.example/', feed: 'https://baomau.example/rss/tin-moi-nhat.rss' };

test('typedAddress turns what people type into a URL, or nothing', () => {
  assert.equal(typedAddress('vnexpress.net'), 'https://vnexpress.net/');
  assert.equal(typedAddress('  https://tuoitre.vn/rss/tin-moi-nhat.rss '), 'https://tuoitre.vn/rss/tin-moi-nhat.rss');
  assert.equal(typedAddress('http://a.example/x?y=1'), 'http://a.example/x?y=1');
  assert.equal(typedAddress('//a.example/x'), 'https://a.example/x');
  for (const bad of ['', '  ', 'vnexpress', 'bao moi', 'ftp://a.example/', 'javascript:alert(1)', 'https://user:pw@a.example/']) {
    assert.equal(typedAddress(bad), '', bad);
  }
});

test('site names follow the catalog rules', () => {
  assert.equal(siteIdProblem('vnexpress'), '');
  assert.equal(siteIdProblem('bao-moi-2'), '');
  assert.match(siteIdProblem(''), /Đặt một tên/);
  for (const bad of ['a', 'VnExpress', 'báo', 'bao_moi', '-bao', 'bao-', 'x'.repeat(33), 'bao moi']) assert.notEqual(siteIdProblem(bad), '', bad);
  for (const reserved of ['doctor', 'list', 'help', 'opencli']) assert.match(siteIdProblem(reserved), /lệnh có sẵn/, reserved);
});

test('checkSiteRecord normalizes good entries and explains bad ones', () => {
  assert.deepEqual(checkSiteRecord(SAMPLE), { ok: true, site: SAMPLE });
  // The website address defaults to the feed's origin; the title to the name.
  assert.deepEqual(checkSiteRecord({ id: 'baomau', feed: 'https://baomau.example/rss.xml' }), {
    ok: true, site: { id: 'baomau', title: 'baomau', url: 'https://baomau.example/', feed: 'https://baomau.example/rss.xml' },
  });
  assert.equal(checkSiteRecord({ ...SAMPLE, title: `  Báo\n  Mẫu ${'x'.repeat(200)}` }).site.title.length, 80);
  for (const [bad, pattern] of [
    [null, /đối tượng/], [[], /đối tượng/], ['baomau', /đối tượng/],
    [{ ...SAMPLE, id: 'Bao Mau' }, /chữ thường/],
    [{ ...SAMPLE, feed: 'ftp://baomau.example/rss' }, /"feed"/],
    [{ ...SAMPLE, feed: 'javascript:alert(1)' }, /"feed"/],
    [{ ...SAMPLE, feed: `https://baomau.example/${'x'.repeat(400)}` }, /dài quá/],
    [{ ...SAMPLE, url: 'javascript:alert(1)' }, /"url"/],
  ]) {
    const checked = checkSiteRecord(bad);
    assert.equal(checked.ok, false, JSON.stringify(bad)?.slice(0, 60));
    assert.match(checked.message, pattern);
  }
});

test('checkSiteList reports every broken entry and every clash, by position', () => {
  const { sites, problems } = checkSiteList([SAMPLE, { ...SAMPLE, feed: 'https://other.example/rss' }, { id: 'hackernews', feed: 'https://x.example/rss' }, { id: 'x' }], ['hackernews']);
  assert.deepEqual(sites, [SAMPLE]);
  assert.equal(problems.length, 3);
  assert.match(problems[0], /^Mục thứ 2: tên "baomau" đã có/);
  assert.match(problems[1], /^Mục thứ 3: tên "hackernews" đã có/);
  assert.match(problems[2], /^Mục thứ 4:/);
  assert.deepEqual(checkSiteList({}).problems, ['Tệp phải là một mảng JSON: [ { … }, { … } ].']);
});

test('suggestSiteId picks a short free name from the address', () => {
  const free = () => false;
  assert.equal(suggestSiteId('https://vnexpress.net/', free), 'vnexpress');
  assert.equal(suggestSiteId('https://www.tuoitre.vn/', free), 'tuoitre');
  assert.equal(suggestSiteId('https://m.thanhnien.vn/', free), 'thanhnien');
  assert.equal(suggestSiteId('https://blog.example.com/', free), 'example-blog');
  assert.equal(suggestSiteId('https://news.bbc.co.uk/', free), 'bbc-news');
  assert.equal(suggestSiteId('https://feeds.bbci.co.uk/news/rss.xml', free), 'bbci');
  assert.equal(suggestSiteId('https://x.com/', free), 'x-web');
  assert.equal(suggestSiteId('https://help.example/', free), 'help-web');
  const taken = new Set(['vnexpress', 'vnexpress-2']);
  assert.equal(suggestSiteId('https://vnexpress.net/', (id) => taken.has(id)), 'vnexpress-3');
  for (const address of ['https://vnexpress.net/', 'https://x.com/', 'https://a-b--c.example/', 'https://xn--bo-mi-0za.vn/']) {
    assert.equal(siteIdProblem(suggestSiteId(address, free)), '', address);
  }
});

test('sameFeed ignores a trailing slash and the letter case of the host', () => {
  assert.ok(sameFeed('https://VnExpress.net/rss/', 'https://vnexpress.net/rss'));
  assert.ok(!sameFeed('https://vnexpress.net/rss?a=1', 'https://vnexpress.net/rss?a=2'));
  assert.ok(!sameFeed('http://vnexpress.net/rss', 'https://vnexpress.net/rss'));
});

test('an added website is an ordinary catalog site whose command stands for rss read', () => {
  const row = feedSiteRow(SAMPLE, 'mine');
  assert.deepEqual(row.commands, [[FEED_COMMAND, 'Bài mới nhất của Báo Mẫu', 'w', 0]]);
  assert.equal(row.domain, 'baomau.example');
  const detail = feedSiteDetail(row);
  const command = detail.commands[0];
  assert.deepEqual(command.run, { site: 'rss', command: 'read', args: { url: SAMPLE.feed } });
  assert.deepEqual(command.columns, ['rank', 'title', 'date', 'summary', 'url']);
  assert.equal(command.source, 'clis/rss/read.js');
  assert.match(command.help, /opencli rss read https:\/\/baomau\.example\/rss\/tin-moi-nhat\.rss/);
  assert.match(detail.help, /do bạn thêm trên trình duyệt này/);
  assert.match(feedSiteDetail(feedSiteRow(SAMPLE, 'shared')).help, /thêm riêng cho honamweb/);

  // The runner resolves and parses its lines like any other command, and runs `rss read` with the feed.
  const index = { sites: [row] };
  for (const example of detail.examples) {
    const resolved = resolveLine(example.line, index);
    assert.equal(resolved.kind, 'command', example.line);
    assert.equal(resolved.flag, 'w');
    const parsed = parseArgs(resolved.rest, command);
    assert.equal(parsed.ok, true, parsed.message);
    assert.equal(runQuery(command.run.site, command.run.command, { ...command.run.args, ...parsed.values }),
      `site=rss&cmd=read&a.url=${encodeURIComponent(SAMPLE.feed)}&a.limit=5`);
  }
  assert.equal(parseArgs(tokenize('--limit 0').tokens, command).ok, true, 'range checks are the server\'s job');
  assert.equal(parseArgs(tokenize('--nope 1').tokens, command).ok, false);
});

test('feedRunnerLine writes the OpenCLI command a shortcut stands for', () => {
  assert.equal(feedRunnerLine(SAMPLE.feed), `rss read ${SAMPLE.feed}`);
  assert.equal(feedRunnerLine(SAMPLE.feed, '20'), `rss read ${SAMPLE.feed}`);
  assert.equal(feedRunnerLine(SAMPLE.feed, '5'), `rss read ${SAMPLE.feed} --limit 5`);
  assert.equal(feedRunnerLine("https://a.example/it's feed"), `rss read "https://a.example/it's feed"`);
  assert.equal(tokenize(feedRunnerLine('https://a.example/a b?c="d"')).tokens[2], 'https://a.example/a b?c="d"');
});

test('countCatalog counts what the index holds now', () => {
  const index = { sites: [{ commands: [['a', '', 'w', 0], ['b', '', 'b', 0]] }, { commands: [['c', '', 'k', 0]] }, feedSiteRow(SAMPLE, 'mine')] };
  assert.deepEqual(countCatalog(index), { sites: 3, commands: 4, webSites: 2, webCommands: 2 });
  assert.equal(hostOf('https://www.baomau.example/x'), 'baomau.example');
  assert.equal(hostOf('nope'), '');
});

test('web/sites.json in the repository is valid', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'cli-manifest.json'), 'utf8'));
  const sites = readSharedSites(path.join(ROOT, 'web', 'sites.json'), new Set(manifest.map((e) => e.site)));
  assert.ok(Array.isArray(sites));
});

test('the build merges web/sites.json into the catalog and fails on a broken file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-sites-'));
  const good = path.join(dir, 'good.json');
  fs.writeFileSync(good, JSON.stringify([SAMPLE, { id: 'nhatky', title: 'Nhật ký', feed: 'https://nhatky.example/feed' }]));
  const { index, details } = await buildCatalog({ root: ROOT, commit: 'test', builtAt: '2026-01-01T00:00:00.000Z', sharedSitesFile: good });
  const rows = index.sites.filter((site) => site.feed);
  assert.deepEqual(rows.map((row) => [row.id, row.origin, row.url]), [['baomau', 'shared', SAMPLE.url], ['nhatky', 'shared', 'https://nhatky.example/']]);
  assert.deepEqual(index.sites.map((site) => site.id), index.sites.map((site) => site.id).slice().sort((a, b) => a.localeCompare(b, 'en')));
  assert.equal(index.counts.feedSites, 2);
  assert.deepEqual({ ...index.counts, feedSites: undefined }, { ...countCatalog(index), feedSites: undefined });
  assert.equal(details.has('baomau'), false, 'details of added websites are made in the browser');

  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, JSON.stringify([{ id: 'hackernews', feed: 'https://x.example/rss' }]));
  await assert.rejects(buildCatalog({ root: ROOT, sharedSitesFile: broken }), /broken\.json has problems:\n {2}Mục thứ 1: tên "hackernews" đã có/);
  fs.writeFileSync(broken, '[{ "id": "x", }]');
  await assert.rejects(buildCatalog({ root: ROOT, sharedSitesFile: broken }), /broken\.json is not valid JSON/);
  // No file at all: no added websites.
  assert.deepEqual(readSharedSites(path.join(dir, 'missing.json'), []), []);
  fs.rmSync(dir, { recursive: true, force: true });
});
