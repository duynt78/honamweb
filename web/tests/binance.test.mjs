/**
 * honamweb fixes four of OpenCLI's Binance adapters (clis/binance/top.js,
 * ticker.js, gainers.js, losers.js). As shipped upstream they returned rows with
 * every column but rank and symbol empty, and `losers` ranked the smallest drops
 * first. These tests run the adapters through OpenCLI's engine on a fixed
 * payload and check complete rows in the right order.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';

// What https://data-api.binance.vision/api/v3/ticker/24hr answers, cut down to the fields the adapters read.
const ticker = (symbol, lastPrice, priceChangePercent, quoteVolume, extra = {}) => ({
  symbol, lastPrice, priceChangePercent, quoteVolume,
  highPrice: String(Number(lastPrice) * 1.1), lowPrice: String(Number(lastPrice) * 0.9),
  volume: String(Math.round(Number(quoteVolume) / Number(lastPrice))), count: 1000, ...extra,
});
const TICKERS = [
  ticker('BTCUSDT', '46601.83000000', '-4.659', '1491938418.07215500', { count: 6383896 }),
  ticker('ETHUSDT', '1453.73000000', '-2.143', '402113907.10000000'),
  ticker('UPAUSDT', '0.50000000', '12.850', '900000.00000000'),
  ticker('UPBUSDT', '0.70000000', '12.900', '800000.00000000'),
  ticker('MOONUSDT', '0.01000000', '100.000', '5000.50000000'),
  ticker('SLIPUSDT', '2.00000000', '-0.500', '700000.00000000'),
  ticker('DROPUSDT', '3.00000000', '-12.300', '600000.00000000'),
  ticker('CRASHUSDT', '4.00000000', '-31.250', '500000.00000000'),
  ticker('FLATUSDT', '1.00000000', '0.000', '9.90000000'),
  ticker('USDTIDR', '16250.00000000', '0.120', '98765432109.00000000'),
];

let run;
let realFetch;

before(async () => {
  assert.ok(fs.existsSync(new URL('../../dist/src/execution.js', import.meta.url)), 'OpenCLI is not built; run `npm run build` first');
  process.env.OPENCLI_CONFIG_DIR ||= '/tmp/honamweb-opencli-test';
  const registry = await import('../../dist/src/registry.js');
  const execution = await import('../../dist/src/execution.js');
  for (const name of ['top', 'ticker', 'gainers', 'losers']) await import(`../../clis/binance/${name}.js`);
  realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    assert.match(String(input?.url ?? input), /^https:\/\/data-api\.binance\.vision\/api\/v3\/ticker\/24hr$/);
    return new Response(JSON.stringify(TICKERS), { headers: { 'content-type': 'application/json' } });
  };
  run = async (name, args = {}) => {
    const cmd = registry.getRegistry().get(`binance/${name}`);
    return { cmd, rows: await execution.executeCommand(cmd, args) };
  };
});

after(() => { globalThis.fetch = realFetch; });

function assertCompleteRows(cmd, rows) {
  for (const row of rows) {
    assert.deepEqual(Object.keys(row), cmd.columns, `binance ${cmd.name}: row keys`);
    for (const column of cmd.columns) {
      assert.ok(row[column] !== undefined && row[column] !== null && row[column] !== '', `binance ${cmd.name}: "${column}" is empty in ${JSON.stringify(row)}`);
    }
  }
}

test('top: complete rows, largest quote volume first', async () => {
  const { cmd, rows } = await run('top', { limit: 3 });
  assert.equal(rows.length, 3);
  assertCompleteRows(cmd, rows);
  assert.deepEqual(rows.map((r) => r.symbol), ['USDTIDR', 'BTCUSDT', 'ETHUSDT']);
  assert.deepEqual(rows[1], {
    rank: 2, symbol: 'BTCUSDT', price: '46601.83000000', change_24h: '-4.659',
    high: TICKERS[0].highPrice, low: TICKERS[0].lowPrice, volume: '1491938418.07215500',
  });
});

test('ticker: every statistic comes from the field it is named after', async () => {
  const { cmd, rows } = await run('ticker', { limit: 2 });
  assertCompleteRows(cmd, rows);
  assert.deepEqual(rows[1], {
    symbol: 'BTCUSDT', price: '46601.83000000', change_pct: '-4.659',
    high: TICKERS[0].highPrice, low: TICKERS[0].lowPrice,
    volume: TICKERS[0].volume, quote_vol: '1491938418.07215500', trades: 6383896,
  });
});

test('gainers: complete rows, biggest rise first, decimals compared as numbers', async () => {
  const { cmd, rows } = await run('gainers', { limit: 4 });
  assertCompleteRows(cmd, rows);
  assert.deepEqual(rows.map((r) => [r.rank, r.symbol, r.change_24h]), [
    [1, 'MOONUSDT', '100.000'],
    [2, 'UPBUSDT', '12.900'],
    [3, 'UPAUSDT', '12.850'],
    [4, 'USDTIDR', '0.120'],
  ]);
  assert.equal(rows[0].price, '0.01000000');
  assert.equal(rows[0].volume, '5000.50000000');
});

test('losers: complete rows, biggest drop first', async () => {
  const { cmd, rows } = await run('losers', { limit: 5 });
  assertCompleteRows(cmd, rows);
  assert.deepEqual(rows.map((r) => [r.rank, r.symbol, r.change_24h]), [
    [1, 'CRASHUSDT', '-31.250'],
    [2, 'DROPUSDT', '-12.300'],
    [3, 'BTCUSDT', '-4.659'],
    [4, 'ETHUSDT', '-2.143'],
    [5, 'SLIPUSDT', '-0.500'],
  ]);
});

test('gainers and losers are the same list read from opposite ends', async () => {
  const all = TICKERS.length;
  const { rows: up } = await run('gainers', { limit: all });
  const { rows: down } = await run('losers', { limit: all });
  assert.equal(up.length, all);
  assert.deepEqual(up.map((r) => r.symbol), down.map((r) => r.symbol).reverse());
  const changes = up.map((r) => Number(r.change_24h));
  assert.ok(changes.every(Number.isFinite), 'every row carries its change');
  assert.deepEqual(changes, [...changes].sort((a, b) => b - a));
});
