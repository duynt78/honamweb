// rss read — the latest items of any RSS, Atom or JSON feed.
//
// The one command that makes any website with a feed readable from the command
// line: `opencli rss read https://example.com/feed.xml`. Use `rss find` to look
// a feed address up from a website address.
//
// Added by honamweb (2026-12-11); not part of upstream OpenCLI.
import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError, EmptyResultError } from '@jackwener/opencli/errors';
import { FEED_ACCEPT, MAX_FEED_BYTES, fetchBody, isWebPage, normalizeAddress, parseFeed, requireBoundedInt } from './utils.js';

cli({
    site: 'rss',
    name: 'read',
    access: 'read',
    description: 'Latest items of any RSS, Atom or JSON feed',
    strategy: Strategy.PUBLIC,
    browser: false,
    args: [
        { name: 'url', positional: true, required: true, help: 'Feed address, e.g. https://example.com/feed.xml (find one with `rss find <website>`)' },
        { name: 'limit', type: 'int', default: 20, help: 'Max items (1-100)' },
    ],
    columns: ['rank', 'title', 'date', 'summary', 'url'],
    func: async (args) => {
        const address = normalizeAddress(args.url, 'rss read url');
        const limit = requireBoundedInt(args.limit, 20, 100, 'rss read limit');
        const body = await fetchBody(address, { accept: FEED_ACCEPT, maxBytes: MAX_FEED_BYTES, label: 'rss read' });
        const feed = parseFeed(body.text, body.finalUrl);
        if (!feed) {
            const what = isWebPage(body) ? 'a web page' : 'not an RSS, Atom or JSON feed';
            throw new ArgumentError(
                `rss read: ${address.href} is ${what}`,
                `Run \`opencli rss find ${address.host}\` to list the feeds of this website.`,
            );
        }
        if (feed.items.length === 0) {
            throw new EmptyResultError('rss read', `The feed at ${address.href} has no items.`);
        }
        return feed.items.slice(0, limit).map((item, i) => ({
            rank: i + 1,
            title: item.title,
            date: item.date,
            summary: item.summary || null,
            url: item.url || null,
        }));
    },
});
