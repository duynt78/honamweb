// rss find — the feeds a website offers.
//
// Give it a website address and it reports the RSS, Atom or JSON feeds found
// there, ready to pass to `rss read`. It checks the page's own
// `<link rel="alternate">` declarations, links to feed files and feed listing
// pages, and the addresses where sites commonly publish a feed.
//
// Added by honamweb (2026-12-11); not part of upstream OpenCLI.
import { cli, Strategy } from '@jackwener/opencli/registry';
import { EmptyResultError } from '@jackwener/opencli/errors';
import { discoverFeeds, normalizeAddress, requireBoundedInt } from './utils.js';

cli({
    site: 'rss',
    name: 'find',
    access: 'read',
    description: 'Find the RSS, Atom or JSON feeds a website offers',
    strategy: Strategy.PUBLIC,
    browser: false,
    args: [
        { name: 'url', positional: true, required: true, help: 'Website address, e.g. example.com (a page on the site works too)' },
        { name: 'limit', type: 'int', default: 5, help: 'Max feeds to report (1-10)' },
    ],
    columns: ['rank', 'title', 'type', 'items', 'updated', 'url'],
    func: async (args) => {
        const address = normalizeAddress(args.url, 'rss find url');
        const limit = requireBoundedInt(args.limit, 5, 10, 'rss find limit');
        const { feeds, siteTitle } = await discoverFeeds(address, { limit, label: 'rss find' });
        if (feeds.length === 0) {
            throw new EmptyResultError(
                'rss find',
                `${address.host} does not advertise an RSS, Atom or JSON feed. If you know the feed address, pass it to \`opencli rss read\`.`,
            );
        }
        return feeds.map(({ url, feed }, i) => ({
            rank: i + 1,
            title: feed.title || siteTitle || address.host,
            type: feed.type,
            items: feed.items.length,
            updated: feed.updated,
            url,
        }));
    },
});
