/**
 * honamweb changes one thing inside OpenCLI: src/pipeline/template.ts copies
 * `data` and `root` into the expression sandbox only when an expression can
 * read them. These tests pin down that the change keeps every result the same
 * and removes the quadratic cost it was made for.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { before, test } from 'node:test';

let evalExpr;
let executePipeline;

before(async () => {
  assert.ok(fs.existsSync(new URL('../../dist/src/pipeline/index.js', import.meta.url)), 'OpenCLI is not built; run `npm run build` first');
  ({ evalExpr, executePipeline } = await import('../../dist/src/pipeline/index.js'));
});

test('expressions still read data and root when they name them', () => {
  const data = [{ v: 1 }, { v: 2 }, { v: 3 }];
  const root = { total: 10, items: data };
  assert.equal(evalExpr('data.length + root.total', { data, root }), 13);
  assert.equal(evalExpr('index + 1 + " of " + data.length', { data, index: 1 }), '2 of 3');
  assert.equal(evalExpr('root.items.length > 2 ? "many" : "few"', { root }), 'many');
  assert.equal(evalExpr('this.data.length * 2', { data }), 6, '`this` is the sandbox global and must still see data');
  assert.equal(evalExpr('this.root.total - 1', { root }), 9);
  // Property names and strings that merely contain the words keep working too.
  assert.equal(evalExpr('Number(item.data) + Number(item.root)', { item: { data: '4', root: '5' }, data, root }), 9);
});

test('expressions that do not name data or root give the same answers as before', () => {
  const data = Array.from({ length: 50 }, (_, i) => ({ id: i }));
  assert.equal(evalExpr('Number(item.price) * 2', { item: { price: '21' }, data, root: data }), 42);
  assert.equal(evalExpr('index + 1', { index: 4, data, root: data }), 5);
  assert.equal(evalExpr("args.sort === 'date' ? 'search_by_date' : 'search'", { args: { sort: 'date' }, data }), 'search_by_date');
  assert.equal(evalExpr("item.title || 'untitled'", { item: {}, data }), 'untitled');
});

test('the sandbox still works on copies', () => {
  const data = [1, 2, 3];
  assert.equal(evalExpr('data.push(4), data.length', { data }), 4);
  assert.deepEqual(data, [1, 2, 3], 'the caller\'s array must not change');
  const item = { n: 1 };
  assert.equal(evalExpr('(item.n = 99, item.n) + 1', { item, data }), 100);
  assert.equal(item.n, 1);
});

test('mapping a few thousand rows with a computed column is fast', async () => {
  // The shape of `opencli binance top`: fetch every ticker, compute a sort key per row, sort, re-rank.
  const tickers = Array.from({ length: 3000 }, (_, i) => ({
    symbol: `SYM${i}USDT`, lastPrice: String(100 + i), priceChangePercent: String((i % 200) / 10 - 10),
    highPrice: '120', lowPrice: '90', volume: String(1000 + i), quoteVolume: String(1e6 + ((i * 7919) % 100000)), count: 100 + i,
  }));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(tickers), { headers: { 'content-type': 'application/json' } });
  try {
    const startedAt = Date.now();
    const rows = await executePipeline(null, [
      { fetch: { url: 'https://example.invalid/ticker/24hr' } },
      { map: { symbol: '${{ item.symbol }}', price: '${{ item.lastPrice }}', volume: '${{ item.quoteVolume }}', sort_volume: '${{ Number(item.quoteVolume) }}' } },
      { sort: { by: 'sort_volume', order: 'desc' } },
      { map: { rank: '${{ index + 1 }}', symbol: '${{ item.symbol }}', price: '${{ item.price }}', volume: '${{ item.volume }}' } },
      { limit: '${{ args.limit }}' },
    ], { args: { limit: 5 } });
    const elapsed = Date.now() - startedAt;

    assert.equal(rows.length, 5);
    assert.deepEqual(rows.map((r) => r.rank), [1, 2, 3, 4, 5]);
    const expected = [...tickers].sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume)).slice(0, 5).map((t) => t.symbol);
    assert.deepEqual(rows.map((r) => r.symbol), expected);
    // Unpatched, this takes well over 20 seconds; a serverless function allows 30.
    assert.ok(elapsed < 8000, `pipeline took ${elapsed} ms`);
  } finally {
    globalThis.fetch = realFetch;
  }
});
