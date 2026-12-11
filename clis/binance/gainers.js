import { cli, Strategy } from '@jackwener/opencli/registry';
// Changed by honamweb (2026-12-11): the second `map` read Binance's own field names
// (lastPrice, quoteVolume, …) from rows the first `map` had already renamed, so every
// column except rank and symbol came out empty. It now reads the renamed fields.
// The sort key is now a whole number too (thousandths of a percent above -100 %). The
// sort step compares text with numeric collation, which ranked 12.85 above 12.9 and
// ordered negative changes by size, so `losers` listed the smallest drops first.

cli({
  site: 'binance',
  name: 'gainers',
    access: 'read',
  description: 'Top gaining trading pairs by 24h price change',
  domain: 'data-api.binance.vision',
  strategy: Strategy.PUBLIC,
  browser: false,
  args: [
    { name: 'limit', type: 'int', default: 10, help: 'Number of trading pairs' },
  ],
  columns: ['rank', 'symbol', 'price', 'change_24h', 'volume'],
  pipeline: [
    { fetch: { url: 'https://data-api.binance.vision/api/v3/ticker/24hr' } },
    { filter: 'item.priceChangePercent' },
    { map: { symbol: '${{ item.symbol }}', price: '${{ item.lastPrice }}', change_24h: '${{ item.priceChangePercent }}', volume: '${{ item.quoteVolume }}', sort_change: '${{ Math.round((Number(item.priceChangePercent) + 100) * 1000) }}' } },
    { sort: { by: 'sort_change', order: 'desc' } },
    { map: { rank: '${{ index + 1 }}', symbol: '${{ item.symbol }}', price: '${{ item.price }}', change_24h: '${{ item.change_24h }}', volume: '${{ item.volume }}' } },
    { limit: '${{ args.limit }}' },
  ],
});
