# RSS and Atom feeds

**Mode**: 🌐 Public · **Domain**: any website that publishes a feed

Read the latest items of any RSS 2.0, RSS 1.0 (RDF), Atom or JSON Feed, and find the feeds a website offers. No auth, no browser. This is the adapter to reach for when a site has no adapter of its own: most news sites, blogs, release pages and podcasts publish a feed.

> This adapter was added by [honamweb](https://github.com/duynt78/honamweb). It is not part of upstream OpenCLI yet.

## Commands

| Command | Description |
|---------|-------------|
| `opencli rss find <url>` | Find the RSS, Atom or JSON feeds a website offers |
| `opencli rss read <url>` | Latest items of a feed |

## Usage Examples

```bash
# Latest items of a feed
opencli rss read https://feeds.bbci.co.uk/news/world/rss.xml --limit 5

# Atom works the same way
opencli rss read https://github.com/jackwener/OpenCLI/releases.atom --limit 5

# Find the feeds of a website, then read one of them
opencli rss find github.blog
opencli rss read https://github.blog/feed/ --limit 10

# A page on the site works too
opencli rss find https://www.bbc.com/news/technology

# JSON output
opencli rss read https://feeds.bbci.co.uk/news/world/rss.xml --limit 3 -f json
```

## Output Columns

| Command | Columns |
|---------|---------|
| `find` | `rank, title, type, items, updated, url` |
| `read` | `rank, title, date, summary, url` |

## Options

### `find`

| Option | Description |
|--------|-------------|
| `url` (positional) | Website address (`example.com`) or a page on the site. `https://` is assumed when no scheme is given |
| `--limit` | Max feeds to report (1–10, default 5) |

### `read`

| Option | Description |
|--------|-------------|
| `url` (positional) | Feed address. Pass a website address here and the command says so and points at `rss find` |
| `--limit` | Max items (1–100, default 20) |

## Notes

- **How `find` looks for feeds.** In order: the address itself (it may already be a feed); the feeds the page declares with `<link rel="alternate" type="application/rss+xml">` (also Atom and JSON Feed); links on the page that point at feed files or at a page listing the site's feeds (common on news sites: `/rss`, `/rss.htm`); and, only when none of that finds anything, the addresses where sites usually publish a feed (`/feed`, `/rss`, `/rss.xml`, `/feed.xml`, `/atom.xml`, `/index.xml`, …). It makes at most 14 requests and stops after about 18 seconds.
- **`type`** is `rss`, `atom` or `json`. **`items`** is how many items the feed holds right now, **`updated`** the date of its newest item.
- **Dates keep the feed's own UTC offset.** `Fri, 11 Dec 2026 08:30:00 +0700` becomes `2026-12-11T08:30:00+07:00`. A date in a format the adapter does not know is passed through as written rather than guessed at; a missing date is `null`.
- **`summary` is plain text**, at most 280 characters: markup is stripped from the item's description (or content), entities are decoded. `null` when the item has none.
- **Links are absolute.** Relative item links are resolved against the feed's own link; links that are not `http(s)` are dropped (`null`).
- **Large feeds.** Only the first 4 MB of a feed are read; the items that fit are returned.
- **Typed errors.** A web page instead of a feed, a bad address or an out-of-range `--limit` raise `ArgumentError`; an empty feed or a site with no feed raises `EmptyResultError`; HTTP errors, timeouts and unreachable hosts raise `CommandExecutionError` with the status or reason.
- **Some sites refuse automated readers** and answer `403` even for their feed. The adapter identifies itself honestly in its `User-Agent` and does not work around such blocks.
