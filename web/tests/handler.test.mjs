import assert from 'node:assert/strict';
import fs from 'node:fs';
import { before, test } from 'node:test';
import { createHandler } from '../server/handler.mjs';
import { createFixtureFetch } from './fixtures/network.mjs';

before(() => {
  assert.ok(fs.existsSync(new URL('../../dist/src/execution.js', import.meta.url)), 'OpenCLI is not built; run `npm run build` first');
});

function makeHandler(options = {}) {
  return createHandler({ installNetwork: async () => { globalThis.fetch = createFixtureFetch(); }, ...options });
}

function call(handler, url, { method = 'GET', ip = '198.51.100.7' } = {}) {
  return new Promise((resolve) => {
    const headers = {};
    handler(
      { method, url, headers: { 'x-forwarded-for': ip } },
      {
        statusCode: 200,
        setHeader(name, value) { headers[name.toLowerCase()] = String(value); },
        end(body) { resolve({ status: this.statusCode, headers, body: body ? JSON.parse(body) : null }); },
      },
    );
  });
}

const handler = makeHandler();

test('health reports what is deployed', async () => {
  const res = await call(handler, '/api/run?health=1');
  assert.equal(res.status, 200);
  assert.equal(res.body.app, 'honamweb');
  assert.ok(res.body.webCommands >= 200);
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('runs a pipeline command through the OpenCLI engine', async () => {
  const res = await call(handler, '/api/run?site=hackernews&cmd=top&a.limit=3');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(res.body.columns, ['rank', 'id', 'title', 'score', 'author', 'comments', 'url']);
  assert.equal(res.body.count, 3);
  assert.equal(res.body.data[0].rank, 1);
  assert.match(res.body.data[0].title, /line printer/);
  assert.match(res.headers['cache-control'], /s-maxage=\d+/);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
});

test('brief answers say whether a command works without sending the rows', async () => {
  const res = await call(handler, '/api/run?site=hackernews&cmd=top&a.limit=3&brief=1');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.count, 3);
  assert.deepEqual(res.body.columns, ['rank', 'id', 'title', 'score', 'author', 'comments', 'url']);
  assert.equal('data' in res.body, false);
});

test('runs a function command with positional and named arguments', async () => {
  const res = await call(handler, `/api/run?site=wikipedia&cmd=summary&a.title=${encodeURIComponent('Hà Nội')}&a.lang=vi`);
  assert.equal(res.status, 200);
  assert.equal(res.body.data[0].title, 'Hà Nội');
  assert.match(res.body.data[0].url, /^https:\/\/vi\.wikipedia\.org\/wiki\//);
});

test('applies defaults and choices from the adapter', async () => {
  const res = await call(handler, '/api/run?site=hackernews&cmd=search&a.query=paper&a.sort=date');
  assert.equal(res.status, 200);
  assert.ok(res.body.count >= 1);
  const bad = await call(handler, '/api/run?site=hackernews&cmd=search&a.query=paper&a.sort=newest');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'ARGUMENT');
});

test('refuses commands that need a browser, credentials or write access, or whose source turns servers away', async () => {
  for (const [site, cmd] of [['twitter', 'trending'], ['spotify', 'status'], ['jira', 'search'], ['confluence', 'create'], ['dictionary', 'search']]) {
    const res = await call(handler, `/api/run?site=${site}&cmd=${cmd}`);
    assert.equal(res.status, 403, `${site} ${cmd}`);
    assert.equal(res.body.error.code, 'WEB_NOT_ALLOWED');
    assert.equal(res.headers['cache-control'], 'no-store');
  }
});

test('reports bad input with a usable message', async () => {
  const unknown = await call(handler, '/api/run?site=nope&cmd=x');
  assert.equal(unknown.status, 404);
  const missing = await call(handler, '/api/run?site=wikipedia&cmd=summary');
  assert.equal(missing.status, 400);
  assert.match(missing.body.error.message, /title/);
  assert.ok(missing.body.error.hint);
  const extra = await call(handler, '/api/run?site=hackernews&cmd=top&a.bogus=1');
  assert.equal(extra.status, 400);
  const tooMany = await call(handler, '/api/run?site=hackernews&cmd=top&a.limit=5000');
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.body.error.message, /tối đa/);
  const nothing = await call(handler, '/api/run');
  assert.equal(nothing.status, 400);
  const post = await call(handler, '/api/run?site=hackernews&cmd=top', { method: 'POST' });
  assert.equal(post.status, 405);
  const long = await call(handler, `/api/run?site=hackernews&cmd=top&a.limit=${'1'.repeat(5000)}`);
  assert.equal(long.status, 414);
});

test('an unreachable source is a 502 with the adapter message, not a crash', async () => {
  const res = await call(handler, '/api/run?site=wttr&cmd=current&a.location=Hanoi');
  assert.equal(res.status, 502);
  assert.equal(res.body.ok, false);
  assert.ok(res.body.error.message);
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('aliases resolve to their command', async () => {
  // pubmed/paper is an alias of pubmed/article; it must pass policy, then fail on the fixture network.
  const res = await call(handler, '/api/run?site=pubmed&cmd=paper&a.pmid=1');
  assert.notEqual(res.status, 404);
  assert.notEqual(res.status, 403);
});

test('rate limits per client', async () => {
  let clock = 1_000_000;
  const limited = makeHandler({ now: () => clock });
  let last;
  for (let i = 0; i < 41; i++) last = await call(limited, '/api/run?site=hackernews&cmd=top&a.limit=1', { ip: '203.0.113.50' });
  assert.equal(last.status, 429);
  assert.equal(last.body.error.code, 'RATE_LIMITED');
  assert.ok(Number(last.headers['retry-after']) > 0);
  // Another client is unaffected, and the window resets.
  assert.equal((await call(limited, '/api/run?site=hackernews&cmd=top&a.limit=1', { ip: '203.0.113.51' })).status, 200);
  clock += 61_000;
  assert.equal((await call(limited, '/api/run?site=hackernews&cmd=top&a.limit=1', { ip: '203.0.113.50' })).status, 200);
});
