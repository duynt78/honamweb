import { afterEach, describe, expect, it, vi } from 'vitest';
import { getRegistry } from '@jackwener/opencli/registry';
import { ArgumentError, CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';

import './find.js';
import './read.js';
import {
    COMMON_FEED_PATHS, DISCOVERY_MAX_REQUESTS, decodeBody, decodeEntities, discoverFeeds, htmlToText, normalizeAddress,
    normalizeDate, parseFeed, parseXml, rankFeeds, scanHtml, sniffKind, textOf, truncate,
} from './utils.js';

// All content below is sample data for a made-up site.
const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet type="text/xsl" href="/rss.xsl"?>
<!-- generated for tests -->
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Tin mới nhất - Báo Mẫu</title>
    <atom:link href="https://baomau.example/rss/tin-moi-nhat.rss" rel="self" type="application/rss+xml"/>
    <link>https://baomau.example/</link>
    <description>Tin mẫu để kiểm thử</description>
    <lastBuildDate>Fri, 11 Dec 2026 09:00:00 +0700</lastBuildDate>
    <image><title>Logo</title><url>https://baomau.example/logo.png</url><link>https://baomau.example/logo</link></image>
    <item>
      <title><![CDATA[Hà Nội đón đợt rét đầu mùa & mưa nhỏ]]></title>
      <media:title>Ảnh minh họa</media:title>
      <description><![CDATA[<a href="https://baomau.example/ha-noi-ret.html"><img src="https://baomau.example/a.jpg" ></a><br>Nhiệt độ thấp nhất xuống 12&nbsp;độ C, trời rét về đêm &amp; sáng.<script>alert(1)</script>]]></description>
      <pubDate>Fri, 11 Dec 2026 08:30:00 +0700</pubDate>
      <link>https://baomau.example/ha-noi-ret.html</link>
      <guid>https://baomau.example/ha-noi-ret.html</guid>
    </item>
    <item>
      <title>Giá cà phê &amp;amp; hồ tiêu tăng <b>mạnh</b></title>
      <description>Thị trường nông sản sáng nay.</description>
      <pubDate>Fri, 11 Dec 26 07:05:00 +0700</pubDate>
      <link>/kinh-te/ca-phe.html</link>
    </item>
    <item>
      <title>Chỉ có guid</title>
      <guid isPermaLink="true">https://baomau.example/chi-co-guid.html</guid>
      <pubDate>Thu, 10 Dec 2026 23:15:00 GMT</pubDate>
    </item>
    <item>
      <description>Không có tiêu đề, chỉ có mô tả ngắn.</description>
      <guid isPermaLink="false">tag:baomau.example,2026:4</guid>
      <pubDate>hôm qua</pubDate>
    </item>
    <item></item>
  </channel>
</rss>`;

const RDF = `<?xml version="1.0"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel rdf:about="https://old.example/">
    <title>Old Site</title>
    <link>https://old.example/</link>
  </channel>
  <item rdf:about="https://old.example/a">
    <title>First</title>
    <link>https://old.example/a</link>
    <dc:date>2026-12-01T10:00:00Z</dc:date>
  </item>
</rdf:RDF>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://blog.example/posts/">
  <title type="html">Blog &lt;em&gt;Mẫu&lt;/em&gt;</title>
  <link rel="self" href="https://blog.example/atom.xml"/>
  <link rel="alternate" type="text/html" href="https://blog.example/"/>
  <updated>2026-12-10T12:00:00Z</updated>
  <entry>
    <title>Viết adapter đầu tiên</title>
    <link rel="replies" href="https://blog.example/posts/adapter#comments"/>
    <link href="adapter"/>
    <id>urn:uuid:1</id>
    <updated>2026-12-10T12:00:00Z</updated>
    <published>2026-12-09T08:00:00+07:00</published>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Đoạn một.</p><p>Đoạn hai &lt; ba.</p></div></content>
  </entry>
  <entry>
    <title>Chỉ có ngày cập nhật</title>
    <link rel="alternate" href="https://blog.example/posts/updated"/>
    <updated>2026-12-08</updated>
    <summary type="html">&lt;p&gt;Tóm tắt &amp;amp; ghi chú&lt;/p&gt;</summary>
  </entry>
</feed>`;

const JSON_FEED = JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: 'JSON Site',
    home_page_url: 'https://json.example/',
    items: [
        { id: '2', url: 'https://json.example/2', title: 'Second', content_html: '<p>Hello <b>there</b></p>', date_published: '2026-12-11T01:30:00.000Z' },
        { id: '1', external_url: 'https://elsewhere.example/1', content_text: 'No title here', date_modified: '2026-12-10T00:00:00+07:00' },
        null,
    ],
});

const HOME = `<!DOCTYPE html>
<html lang="vi"><head>
<meta charset="utf-8">
<title>Báo Mẫu - Tin nhanh</title>
<meta property="og:site_name" content="Báo Mẫu">
<script>var x = '<link rel="alternate" type="application/rss+xml" href="/khong-phai.rss">';</script>
<!-- <link rel="alternate" type="application/rss+xml" href="/trong-chu-thich.rss"> -->
<link rel="stylesheet" href="/a.css">
<link rel="alternate" hreflang="en" href="https://baomau.example/en/">
<link rel="alternate" type="application/rss+xml" title="Bình luận" href="/comments/feed">
<link REL="Alternate" TYPE="application/rss+xml" title="Tin mới nhất" href="/rss/tin-moi-nhat.rss">
<link rel="alternate" type="application/atom+xml" href="https://feeds.example/baomau.atom">
</head><body>
<a href="/the-thao">Thể thao</a>
<a href="/rss/the-thao.rss">RSS thể thao</a>
<a href="/rss.htm">RSS</a>
<a href="/rss/tin-moi-nhat.rss">Tin mới</a>
<p>1 < 2 nhưng không phải thẻ</p>
</body></html>`;

function respond(body, { status = 200, type = 'application/xml', finalUrl } = {}) {
    const response = new Response(body, { status, headers: { 'content-type': type } });
    if (finalUrl) Object.defineProperty(response, 'url', { value: finalUrl });
    return response;
}

/** A stand-in internet: `routes` maps a URL to a Response factory; anything else is an unknown host. */
function stubNetwork(routes) {
    const calls = [];
    const fake = vi.fn(async (input) => {
        const url = String(input);
        calls.push(url);
        const route = routes[url];
        if (!route) {
            const error = new TypeError('fetch failed');
            error.cause = Object.assign(new Error(`getaddrinfo ENOTFOUND ${new URL(url).hostname}`), { code: 'ENOTFOUND' });
            throw error;
        }
        return typeof route === 'function' ? route() : respond(route);
    });
    vi.stubGlobal('fetch', fake);
    return calls;
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('rss text helpers', () => {
    it('decodes numeric and named references and leaves unknown ones alone', () => {
        expect(decodeEntities('T&#244;i &amp; b&#x1EA1;n &ndash; &eacute;t&eacute; &copy; &yuml; &nosuch; &#0; &#xD800;'))
            .toBe('Tôi & bạn – été © ÿ &nosuch; &#0; &#xD800;');
        expect(decodeEntities('a &Agrave; b &agrave;')).toBe('a À b à');
        expect(decodeEntities('&__proto__; &constructor;')).toBe('&__proto__; &constructor;');
    });

    it('reduces HTML to text in one pass', () => {
        expect(htmlToText('<p>Một</p><p>Hai &amp; ba</p><script>x<y</script><style>p{}</style> bốn<br>năm')).toBe('Một Hai & ba bốn năm');
        expect(htmlToText('1 < 2 và 3 > 2')).toBe('1 < 2 và 3 > 2');
        expect(htmlToText('xong <a href="x" bị cắt')).toBe('xong');
        expect(htmlToText('trước <!-- ẩn --> sau')).toBe('trước sau');
        expect(htmlToText('<![CDATA[x]]>y')).toBe('y');
    });

    it('stays fast on markup that never closes', () => {
        const started = Date.now();
        expect(htmlToText('<a '.repeat(13000))).toBe('');
        expect(htmlToText('<p>x'.repeat(10000))).toMatch(/^x x x/);
        expect(Date.now() - started).toBeLessThan(1000);
    });

    it('truncates without splitting a surrogate pair', () => {
        expect(truncate('abc', 3)).toBe('abc');
        expect(truncate('abcdef', 4)).toBe('abc…');
        expect(truncate('ab😀def', 4)).toBe('ab…');
    });

    it('normalizes RFC 822 and ISO 8601 dates, keeping the feed offset', () => {
        expect(normalizeDate('Fri, 11 Dec 2026 08:30:00 +0700')).toEqual({ text: '2026-12-11T08:30:00+07:00', time: Date.UTC(2026, 11, 11, 1, 30) });
        expect(normalizeDate('Fri, 11 Dec 26 08:30:00 +0700')?.text).toBe('2026-12-11T08:30:00+07:00');
        expect(normalizeDate('Thu, 10 Dec 2026 23:15:00 GMT')?.text).toBe('2026-12-10T23:15:00Z');
        expect(normalizeDate('10 Dec 2026 23:15 EST')).toEqual({ text: '2026-12-10T23:15:00-05:00', time: Date.UTC(2026, 11, 11, 4, 15) });
        expect(normalizeDate('Friday, 11-Dec-26 08:30:00 GMT')?.text).toBe('2026-12-11T08:30:00Z');
        expect(normalizeDate('2026-12-11T01:30:00.000Z')?.text).toBe('2026-12-11T01:30:00Z');
        expect(normalizeDate('2026-12-11T08:30+0700')?.text).toBe('2026-12-11T08:30:00+07:00');
        expect(normalizeDate('2026-12-11 08:30:00')).toEqual({ text: '2026-12-11T08:30:00', time: Date.UTC(2026, 11, 11, 8, 30) });
        expect(normalizeDate('2026-12-11')?.text).toBe('2026-12-11');
        expect(normalizeDate('11 Dec 2026')?.text).toBe('2026-12-11');
        // Some publishers write the offset as GMT+7.
        expect(normalizeDate('Fri, 11 Dec 2026 13:37:47 GMT+7')).toEqual({ text: '2026-12-11T13:37:47+07:00', time: Date.UTC(2026, 11, 11, 6, 37, 47) });
        expect(normalizeDate('Fri, 11 Dec 2026 13:37:47 UTC+07:00')?.text).toBe('2026-12-11T13:37:47+07:00');
        expect(normalizeDate('Fri, 11 Dec 2026 13:37:47 GMT-0330')?.text).toBe('2026-12-11T13:37:47-03:30');
        expect(normalizeDate('Fri, 11 Dec 2026 13:37:47 GMT+25')?.time).toBeNull();
    });

    it('passes through dates it cannot read instead of guessing', () => {
        expect(normalizeDate('')).toBeNull();
        expect(normalizeDate('   ')).toBeNull();
        expect(normalizeDate('11/12/2026 08:30')).toEqual({ text: '11/12/2026 08:30', time: null });
        expect(normalizeDate('hôm qua')).toEqual({ text: 'hôm qua', time: null });
        expect(normalizeDate('Fri, 11 Dec 2026 08:30:00 ICT')).toEqual({ text: 'Fri, 11 Dec 2026 08:30:00 ICT', time: null });
        expect(normalizeDate('2026-13-45T99:00:00Z')?.time).toBeNull();
        expect(normalizeDate('x'.repeat(500))?.text).toHaveLength(60);
    });

    it('decodes bodies by BOM, HTTP charset, then the XML declaration', () => {
        const latin = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><t>caf\xe9</t>', 'latin1');
        expect(decodeBody(latin, 'text/xml')).toContain('café');
        expect(decodeBody(Buffer.from('caf\xe9', 'latin1'), 'text/xml; charset=windows-1252')).toBe('café');
        expect(decodeBody(Buffer.from('﻿xin chào', 'utf8'), 'text/xml; charset=iso-8859-1')).toBe('xin chào');
        expect(decodeBody(Buffer.from('xin chào', 'utf8'), 'text/xml; charset=no-such-charset')).toBe('xin chào');
        expect(decodeBody(Buffer.from('﻿hi', 'utf16le'), '')).toBe('hi');
    });
});

describe('rss address handling', () => {
    it('accepts bare domains, full addresses and feed: links', () => {
        expect(normalizeAddress('baomau.example', 'x').href).toBe('https://baomau.example/');
        expect(normalizeAddress('  http://baomau.example/rss.xml#top ', 'x').href).toBe('http://baomau.example/rss.xml');
        expect(normalizeAddress('feed://baomau.example/rss', 'x').href).toBe('https://baomau.example/rss');
        expect(normalizeAddress('feed:https://baomau.example/rss', 'x').href).toBe('https://baomau.example/rss');
        expect(normalizeAddress('//baomau.example/a', 'x').href).toBe('https://baomau.example/a');
        expect(normalizeAddress('localhost:8080/feed', 'x').href).toBe('https://localhost:8080/feed');
    });

    it('rejects what is not a web address', () => {
        for (const bad of ['', '   ', 'bao mau', 'ftp://baomau.example/x', 'https://user:pw@baomau.example/', 'baomau', 'javascript:alert(1)', 'http://']) {
            expect(() => normalizeAddress(bad, 'rss read url'), bad).toThrow(ArgumentError);
        }
    });
});

describe('rss XML reader', () => {
    it('reads elements, attributes, CDATA, entities, comments and instructions', () => {
        const doc = parseXml(`<?xml version="1.0"?><!DOCTYPE a [ <!ENTITY x "y"> ]><A One="1" two='x > y' three=bare four>t&amp;x<!-- c --><b/><![CDATA[<raw&amp;>]]><c>in</c></A>`);
        const [a] = doc.children;
        expect(a.name).toBe('a');
        expect({ ...a.attrs }).toEqual({ one: '1', two: 'x > y', three: 'bare', four: '' });
        expect(textOf(a)).toBe('t&x<raw&amp;>in');
        expect(textOf(a, ' ')).toBe('t&x  <raw&amp;> in ');
    });

    it('never throws on broken documents', () => {
        expect(textOf(parseXml('<a><b>x</c></a>tail'))).toBe('xtail');
        expect(textOf(parseXml('<a><b>cut off in the mid'))).toBe('cut off in the mid');
        expect(textOf(parseXml('<a x="unterminated'))).toBe('');
        expect(textOf(parseXml('a < b <!-- open'))).toBe('a < b ');
        expect(parseXml('').children).toEqual([]);
        expect(parseXml(`${'<x>'.repeat(5000)}deep`).children).toHaveLength(1);
    });

    it('keeps attribute names that collide with object internals harmless', () => {
        const [node] = parseXml('<a __proto__="p" constructor="c" toString="t"/>').children;
        expect(node.attrs.__proto__).toBe('p');
        expect(node.attrs.constructor).toBe('c');
        expect(({}).polluted).toBeUndefined();
    });
});

describe('rss feed parsing', () => {
    it('reads RSS 2.0: CDATA, HTML descriptions, relative links, guid links, odd dates', () => {
        const feed = parseFeed(RSS, 'https://baomau.example/rss/tin-moi-nhat.rss');
        expect(feed.type).toBe('rss');
        expect(feed.title).toBe('Tin mới nhất - Báo Mẫu');
        expect(feed.link).toBe('https://baomau.example/');
        expect(feed.updated).toBe('2026-12-11T08:30:00+07:00');
        expect(feed.items).toHaveLength(4);
        expect(feed.items[0]).toEqual({
            title: 'Hà Nội đón đợt rét đầu mùa & mưa nhỏ',
            url: 'https://baomau.example/ha-noi-ret.html',
            date: '2026-12-11T08:30:00+07:00',
            time: Date.UTC(2026, 11, 11, 1, 30),
            summary: 'Nhiệt độ thấp nhất xuống 12 độ C, trời rét về đêm & sáng.',
        });
        expect(feed.items[1].title).toBe('Giá cà phê & hồ tiêu tăng mạnh');
        expect(feed.items[1].url).toBe('https://baomau.example/kinh-te/ca-phe.html');
        expect(feed.items[1].date).toBe('2026-12-11T07:05:00+07:00');
        expect(feed.items[2].url).toBe('https://baomau.example/chi-co-guid.html');
        expect(feed.items[2].date).toBe('2026-12-10T23:15:00Z');
        expect(feed.items[3]).toMatchObject({ title: 'Không có tiêu đề, chỉ có mô tả ngắn.', url: '', date: 'hôm qua', time: null });
    });

    it('reads RSS 1.0 (RDF), where items sit beside the channel', () => {
        const feed = parseFeed(RDF, 'https://old.example/index.rdf');
        expect(feed).toMatchObject({ type: 'rss', title: 'Old Site', link: 'https://old.example/', updated: '2026-12-01T10:00:00Z' });
        expect(feed.items).toEqual([expect.objectContaining({ title: 'First', url: 'https://old.example/a', date: '2026-12-01T10:00:00Z' })]);
    });

    it('reads Atom: html titles, xhtml content, xml:base, link relations', () => {
        const feed = parseFeed(ATOM, 'https://blog.example/atom.xml');
        expect(feed).toMatchObject({ type: 'atom', title: 'Blog Mẫu', link: 'https://blog.example/', updated: '2026-12-09T08:00:00+07:00' });
        expect(feed.items).toHaveLength(2);
        expect(feed.items[0]).toMatchObject({
            title: 'Viết adapter đầu tiên',
            url: 'https://blog.example/posts/adapter',
            date: '2026-12-09T08:00:00+07:00',
            summary: 'Đoạn một. Đoạn hai < ba.',
        });
        expect(feed.items[1]).toMatchObject({ url: 'https://blog.example/posts/updated', date: '2026-12-08', summary: 'Tóm tắt & ghi chú' });
    });

    it('reads Atom written with a namespace prefix', () => {
        const feed = parseFeed('<a:feed xmlns:a="http://www.w3.org/2005/Atom"><a:title>P</a:title><a:entry><a:title>One</a:title><a:link href="https://p.example/1"/></a:entry></a:feed>', 'https://p.example/feed');
        expect(feed).toMatchObject({ type: 'atom', title: 'P' });
        expect(feed.items[0]).toMatchObject({ title: 'One', url: 'https://p.example/1', date: null });
    });

    it('reads JSON Feed', () => {
        const feed = parseFeed(JSON_FEED, 'https://json.example/feed.json');
        expect(feed).toMatchObject({ type: 'json', title: 'JSON Site', link: 'https://json.example/', updated: '2026-12-11T01:30:00Z' });
        expect(feed.items).toEqual([
            expect.objectContaining({ title: 'Second', url: 'https://json.example/2', summary: 'Hello there' }),
            expect.objectContaining({ title: 'No title here', url: 'https://elsewhere.example/1', date: '2026-12-10T00:00:00+07:00' }),
        ]);
    });

    it('says no to everything that is not a feed', () => {
        for (const body of [HOME, '', '   ', 'plain text', '{"version":"1.0","items":[]}', '{"items": "x"}', '{broken', '<opml><body/></opml>', '<div>blocked</div>', '<?xml version="1.0"?>']) {
            expect(parseFeed(body, 'https://x.example/'), body.slice(0, 20)).toBeNull();
        }
        expect(sniffKind(HOME)).toBe('html');
        expect(sniffKind('<html><body>x')).toBe('html');
        expect(sniffKind('﻿  <?xml version="1.0"?>\n<!-- c > c -->\n<rss>')).toBe('rss');
        expect(sniffKind('<!DOCTYPE rdf:RDF><rdf:RDF>')).toBe('rss');
    });

    it('drops javascript: and other non-web links', () => {
        const feed = parseFeed('<rss><channel><title>T</title><link>javascript:alert(1)</link><item><title>A</title><link>javascript:alert(2)</link></item><item><title>B</title><link>data:text/html,x</link></item></channel></rss>', 'https://x.example/f');
        expect(feed.link).toBe('');
        expect(feed.items.map((item) => item.url)).toEqual(['', '']);
    });

    it('still returns the items that fit when a large feed is cut off', () => {
        const cut = RSS.slice(0, RSS.indexOf('<title>Chỉ có guid'));
        const feed = parseFeed(cut, 'https://baomau.example/rss');
        expect(feed.items.map((item) => item.title)).toEqual(['Hà Nội đón đợt rét đầu mùa & mưa nhỏ', 'Giá cà phê & hồ tiêu tăng mạnh']);
    });
});

describe('rss page scanning', () => {
    it('finds declared feeds, feed files and feed listing pages, in document order', () => {
        const scan = scanHtml(HOME, 'https://baomau.example/');
        expect(scan.title).toBe('Báo Mẫu');
        expect(scan.declared).toEqual([
            { url: 'https://baomau.example/rss/tin-moi-nhat.rss', title: 'Tin mới nhất' },
            { url: 'https://feeds.example/baomau.atom', title: '' },
            { url: 'https://baomau.example/comments/feed', title: 'Bình luận' },
        ]);
        expect(scan.files).toEqual(['https://baomau.example/rss/the-thao.rss']);
        expect(scan.pages).toEqual(['https://baomau.example/rss.htm']);
    });

    it('puts the site-wide feed first and comment feeds last', () => {
        const ranked = rankFeeds([
            'https://bao.example/rss/the-gioi.rss',
            'https://bao.example/rss/binh-luan.rss',
            'https://bao.example/rss/thoi-su.rss',
            'https://bao.example/rss/tin-moi-nhat.rss',
        ]);
        expect(ranked).toEqual([
            'https://bao.example/rss/tin-moi-nhat.rss',
            'https://bao.example/rss/the-gioi.rss',
            'https://bao.example/rss/thoi-su.rss',
            'https://bao.example/rss/binh-luan.rss',
        ]);
        expect(rankFeeds(['https://b.example/tag/go/feed', 'https://b.example/feed/', 'https://b.example/comments/feed']))
            .toEqual(['https://b.example/feed/', 'https://b.example/tag/go/feed', 'https://b.example/comments/feed']);
        expect(rankFeeds([{ url: 'https://b.example/a.xml', title: 'Sport' }, { url: 'https://b.example/b.xml', title: 'Tin mới nhất' }]).map((e) => e.title))
            .toEqual(['Tin mới nhất', 'Sport']);
        // Names that merely contain a general word are sections.
        expect(rankFeeds(['https://b.example/rss/the-thao.rss', 'https://b.example/rss/homestay.rss'])).toEqual(['https://b.example/rss/the-thao.rss', 'https://b.example/rss/homestay.rss']);
    });

    it('a feed listing page yields its site-wide feed first', async () => {
        const sections = ['the-gioi', 'thoi-su', 'kinh-doanh', 'giai-tri', 'the-thao', 'phap-luat', 'giao-duc'];
        const listing = `<html><body>${sections.map((name) => `<a href="/rss/${name}.rss">${name}</a>`).join('')}<a href="/rss/tin-moi-nhat.rss">Trang chủ</a></body></html>`;
        const routes = {
            'https://bao.example/': () => respond('<html><head><title>Báo</title></head><body>x</body></html>', { type: 'text/html' }),
            'https://bao.example/rss': () => respond(listing, { type: 'text/html' }),
            'https://bao.example/rss/tin-moi-nhat.rss': RSS,
        };
        for (const name of sections) routes[`https://bao.example/rss/${name}.rss`] = RSS.replace('Tin mới nhất - Báo Mẫu', name).replace('Hà Nội đón đợt rét', name);
        stubNetwork(routes);
        const found = await discoverFeeds(new URL('https://bao.example/'), { limit: 5, label: 'rss find' });
        expect(found.feeds[0].url).toBe('https://bao.example/rss/tin-moi-nhat.rss');
        expect(found.feeds).toHaveLength(5);
    });

    it('honours <base href> and falls back to the page title', () => {
        const scan = scanHtml('<head><base href="https://cdn.example/root/"><title> A &amp; B </title><link rel="alternate" type="application/atom+xml" href="feed.atom"></head>', 'https://a.example/x/y');
        expect(scan.title).toBe('A & B');
        expect(scan.declared).toEqual([{ url: 'https://cdn.example/root/feed.atom', title: '' }]);
    });

    it('survives pages that stop in the middle of a tag', () => {
        expect(scanHtml('<html><head><script>never closed <link rel="alternate" type="application/rss+xml" href="/x">', 'https://a.example/').declared).toEqual([]);
        expect(scanHtml('<a href="/rss.xml">x</a><a href="/feed', 'https://a.example/').files).toEqual(['https://a.example/rss.xml', 'https://a.example/feed']);
        expect(scanHtml('<<<>>><a href=>', 'https://a.example/').files).toEqual([]);
    });
});

describe('rss feed discovery', () => {
    const options = { limit: 5, label: 'rss find' };

    it('returns the address itself when it is a feed', async () => {
        const calls = stubNetwork({ 'https://baomau.example/rss/tin-moi-nhat.rss': RSS });
        const found = await discoverFeeds(new URL('https://baomau.example/rss/tin-moi-nhat.rss'), options);
        expect(found.feeds.map((entry) => entry.url)).toEqual(['https://baomau.example/rss/tin-moi-nhat.rss']);
        expect(calls).toHaveLength(1);
    });

    it('follows the feeds a page declares and the feed files it links to', async () => {
        const sport = RSS.replace('Tin mới nhất - Báo Mẫu', 'Thể thao - Báo Mẫu').replace('Hà Nội đón đợt rét', 'Chung kết');
        const calls = stubNetwork({
            'https://baomau.example/': () => respond(HOME, { type: 'text/html; charset=utf-8' }),
            'https://baomau.example/rss/tin-moi-nhat.rss': RSS,
            'https://feeds.example/baomau.atom': ATOM,
            'https://baomau.example/comments/feed': () => respond('gone', { status: 410 }),
            'https://baomau.example/rss/the-thao.rss': sport,
            'https://baomau.example/rss.htm': () => respond('<a href="/rss/tin-moi-nhat.rss">a</a><a href="/rss/kinh-te.rss">b</a>', { type: 'text/html' }),
            'https://baomau.example/rss/kinh-te.rss': RSS.replace('Tin mới nhất - Báo Mẫu', 'Kinh tế - Báo Mẫu').replace('Hà Nội đón đợt rét', 'Giá vàng'),
        });
        const found = await discoverFeeds(new URL('https://baomau.example/'), options);
        expect(found.siteTitle).toBe('Báo Mẫu');
        expect(found.feeds.map((entry) => [entry.feed.title, entry.url])).toEqual([
            ['Tin mới nhất - Báo Mẫu', 'https://baomau.example/rss/tin-moi-nhat.rss'],
            ['Blog Mẫu', 'https://feeds.example/baomau.atom'],
            ['Thể thao - Báo Mẫu', 'https://baomau.example/rss/the-thao.rss'],
            ['Kinh tế - Báo Mẫu', 'https://baomau.example/rss/kinh-te.rss'],
        ]);
        // Every address is requested once, and no guessed address is tried when the page declares feeds.
        expect(new Set(calls).size).toBe(calls.length);
        expect(calls).not.toContain('https://baomau.example/feed');
        expect(found.requests).toBe(calls.length);
    });

    it('stops at the requested number of feeds', async () => {
        const calls = stubNetwork({
            'https://baomau.example/': () => respond(HOME, { type: 'text/html' }),
            'https://baomau.example/rss/tin-moi-nhat.rss': RSS,
            'https://feeds.example/baomau.atom': ATOM,
            'https://baomau.example/comments/feed': RDF,
        });
        const found = await discoverFeeds(new URL('https://baomau.example/'), { limit: 1, label: 'rss find' });
        expect(found.feeds).toHaveLength(1);
        expect(calls.length).toBeLessThanOrEqual(4);
    });

    it('guesses the usual addresses when a page declares nothing, and reads feed listing pages', async () => {
        const calls = stubNetwork({
            'https://im-lang.example/': () => respond('<html><head><title>Im lặng</title></head><body>không có gì</body></html>', { type: 'text/html' }),
            'https://im-lang.example/rss': () => respond('<html><body><a href="/rss/tin-moi-nhat.rss">Tin mới nhất</a><a href="/rss/the-gioi.rss">Thế giới</a></body></html>', { type: 'text/html' }),
            'https://im-lang.example/rss/tin-moi-nhat.rss': RSS,
            'https://im-lang.example/rss/the-gioi.rss': RDF,
        });
        const found = await discoverFeeds(new URL('https://im-lang.example/'), options);
        expect(found.feeds.map((entry) => entry.url)).toEqual(['https://im-lang.example/rss/tin-moi-nhat.rss', 'https://im-lang.example/rss/the-gioi.rss']);
        // The first batch of guesses found the listing page, so the remaining guesses were skipped.
        expect(calls).not.toContain('https://im-lang.example/atom.xml');
    });

    it('tries addresses next to a sub-page before the site root', async () => {
        const calls = stubNetwork({
            'https://docs.example/blog/': () => respond('<html><body>blog</body></html>', { type: 'text/html' }),
            'https://docs.example/blog/index.xml': ATOM,
        });
        const found = await discoverFeeds(new URL('https://docs.example/blog/'), options);
        expect(found.feeds.map((entry) => entry.url)).toEqual(['https://docs.example/blog/index.xml']);
        expect(calls.slice(1, 4)).toEqual(['https://docs.example/blog/feed', 'https://docs.example/blog/rss.xml', 'https://docs.example/blog/index.xml']);
        expect(calls).not.toContain('https://docs.example/feed');
    });

    it('still guesses when the page itself answers with an error', async () => {
        stubNetwork({
            'https://wall.example/': () => respond('<html>Forbidden</html>', { status: 403, type: 'text/html' }),
            'https://wall.example/feed': RSS,
        });
        const found = await discoverFeeds(new URL('https://wall.example/'), options);
        expect(found.feeds.map((entry) => entry.url)).toEqual(['https://wall.example/feed']);
    });

    it('gives up within its request budget on a site with no feed', async () => {
        const routes = { 'https://none.example/': () => respond('<html><body>nothing</body></html>', { type: 'text/html' }) };
        for (const path of COMMON_FEED_PATHS) routes[`https://none.example${path}`] = () => respond('<html>404</html>', { status: 404, type: 'text/html' });
        const calls = stubNetwork(routes);
        const found = await discoverFeeds(new URL('https://none.example/'), options);
        expect(found.feeds).toEqual([]);
        expect(calls.length).toBe(1 + COMMON_FEED_PATHS.length);
        expect(calls.length).toBeLessThanOrEqual(DISCOVERY_MAX_REQUESTS);
    });

    it('never makes more requests than the cap, whatever a page links to', async () => {
        const links = Array.from({ length: 40 }, (_, i) => `<link rel="alternate" type="application/rss+xml" href="/f${i}.rss"><a href="/rss/c${i}.rss">c</a>`).join('');
        const calls = [];
        vi.stubGlobal('fetch', vi.fn(async (input) => {
            const url = String(input);
            calls.push(url);
            return url.endsWith('.example/')
                ? respond(`<html><head>${links}</head></html>`, { type: 'text/html' })
                : respond(`<html><body>${links}</body></html>`, { type: 'text/html' });
        }));
        const found = await discoverFeeds(new URL('https://maze.example/'), options);
        expect(found.feeds).toEqual([]);
        expect(calls.length).toBeLessThanOrEqual(DISCOVERY_MAX_REQUESTS);
    });

    it('stops when its time budget is spent', async () => {
        stubNetwork({ 'https://slow.example/': () => respond('<html><body>x</body></html>', { type: 'text/html' }) });
        let clock = 0;
        const found = await discoverFeeds(new URL('https://slow.example/'), { ...options, now: () => (clock += 10_000) });
        expect(found.feeds).toEqual([]);
        expect(found.requests).toBeLessThanOrEqual(4);
    });

    it('reports a host that cannot be reached instead of guessing', async () => {
        stubNetwork({});
        await expect(discoverFeeds(new URL('https://khong-ton-tai.example/'), options)).rejects.toThrow(CommandExecutionError);
    });
});

describe('rss commands', () => {
    const read = () => getRegistry().get('rss/read');
    const find = () => getRegistry().get('rss/find');

    it('are public, read-only and need no browser', () => {
        for (const cmd of [read(), find()]) {
            expect(cmd).toMatchObject({ access: 'read', strategy: 'public', browser: false });
        }
        expect(read().columns).toEqual(['rank', 'title', 'date', 'summary', 'url']);
        expect(find().columns).toEqual(['rank', 'title', 'type', 'items', 'updated', 'url']);
    });

    it('rss read returns ranked rows with exactly the declared columns', async () => {
        stubNetwork({ 'https://baomau.example/rss/tin-moi-nhat.rss': RSS });
        const rows = await read().func({ url: 'baomau.example/rss/tin-moi-nhat.rss', limit: 3 });
        expect(rows).toHaveLength(3);
        expect(rows[0]).toEqual({
            rank: 1,
            title: 'Hà Nội đón đợt rét đầu mùa & mưa nhỏ',
            date: '2026-12-11T08:30:00+07:00',
            summary: 'Nhiệt độ thấp nhất xuống 12 độ C, trời rét về đêm & sáng.',
            url: 'https://baomau.example/ha-noi-ret.html',
        });
        expect(rows[2]).toEqual({ rank: 3, title: 'Chỉ có guid', date: '2026-12-10T23:15:00Z', summary: null, url: 'https://baomau.example/chi-co-guid.html' });
        for (const row of rows) expect(Object.keys(row)).toEqual(read().columns);
    });

    it('rss read sends an honest user agent and follows the final address for relative links', async () => {
        const fake = vi.fn(async () => respond(RSS.replace('<link>https://baomau.example/</link>', ''), { finalUrl: 'https://www.baomau.example/rss/moi.rss' }));
        vi.stubGlobal('fetch', fake);
        const rows = await read().func({ url: 'https://baomau.example/rss', limit: 2 });
        expect(rows[1].url).toBe('https://www.baomau.example/kinh-te/ca-phe.html');
        const [, init] = fake.mock.calls[0];
        expect(init.headers['user-agent']).toMatch(/^opencli-rss-adapter \(\+https:\/\//);
        expect(init.headers.accept).toContain('application/rss+xml');
        expect(init.redirect).toBe('follow');
        expect(init.signal).toBeInstanceOf(AbortSignal);
    });

    it('rss read validates its arguments instead of clamping them', async () => {
        stubNetwork({ 'https://baomau.example/f': RSS });
        await expect(read().func({ url: 'https://baomau.example/f', limit: 0 })).rejects.toThrow(ArgumentError);
        await expect(read().func({ url: 'https://baomau.example/f', limit: 101 })).rejects.toThrow(/<= 100/);
        await expect(read().func({ url: 'https://baomau.example/f', limit: 'nhiều' })).rejects.toThrow(ArgumentError);
        await expect(read().func({ url: 'not a url', limit: 5 })).rejects.toThrow(ArgumentError);
    });

    it('rss read explains what to do when the address is a web page', async () => {
        stubNetwork({ 'https://baomau.example/': () => respond(HOME, { type: 'text/html' }) });
        const error = await read().func({ url: 'baomau.example', limit: 5 }).catch((err) => err);
        expect(error).toBeInstanceOf(ArgumentError);
        expect(error.message).toContain('is a web page');
        expect(error.hint).toContain('opencli rss find baomau.example');
    });

    it('rss read raises typed errors for empty feeds, HTTP errors and unreachable hosts', async () => {
        stubNetwork({
            'https://baomau.example/empty': '<rss><channel><title>Trống</title></channel></rss>',
            'https://baomau.example/gone': () => respond('nope', { status: 404 }),
        });
        await expect(read().func({ url: 'https://baomau.example/empty', limit: 5 })).rejects.toThrow(EmptyResultError);
        const gone = await read().func({ url: 'https://baomau.example/gone', limit: 5 }).catch((err) => err);
        expect(gone).toBeInstanceOf(CommandExecutionError);
        expect(gone.message).toContain('HTTP 404');
        expect(gone.hint).toContain('rss find');
        const lost = await read().func({ url: 'https://khong-ton-tai.example/f', limit: 5 }).catch((err) => err);
        expect(lost).toBeInstanceOf(CommandExecutionError);
        expect(lost.hint).toContain('No such host');
    });

    it('rss read turns a refused private address into an argument error', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => {
            const error = new TypeError('fetch failed');
            error.cause = Object.assign(new Error('Refusing request to port 8080: only ports 80 and 443 are allowed'), { code: 'NET_BLOCKED' });
            throw error;
        }));
        const error = await read().func({ url: 'http://10.0.0.5:8080/feed', limit: 5 }).catch((err) => err);
        expect(error).toBeInstanceOf(ArgumentError);
        expect(error.message).toContain('not a public web address');
        expect(error.hint).toContain('only ports 80 and 443 are allowed');
    });

    it('rss read reports a timeout as such', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }));
        const error = await read().func({ url: 'https://cham.example/feed', limit: 5 }).catch((err) => err);
        expect(error).toBeInstanceOf(CommandExecutionError);
        expect(error.message).toMatch(/no answer within \d+s/);
    });

    it('rss read stops reading a body at the size cap and keeps what it has', async () => {
        const item = (i) => `<item><title>Bài ${i}</title><link>https://to.example/${i}</link><description>${'x'.repeat(900)}</description></item>`;
        const head = '<rss><channel><title>To</title>';
        let produced = 0;
        const stream = new ReadableStream({
            pull(controller) {
                // An endless feed: 1,000 items per chunk until the reader stops asking.
                let chunk = produced === 0 ? head : '';
                for (let i = 0; i < 1000; i++) chunk += item(produced++);
                controller.enqueue(new TextEncoder().encode(chunk));
            },
        });
        vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200, headers: { 'content-type': 'application/rss+xml' } })));
        const rows = await read().func({ url: 'https://to.example/feed', limit: 100 });
        expect(rows).toHaveLength(100);
        expect(rows[99].title).toBe('Bài 99');
        // 4 MB cap at roughly 1 KB per item: the reader stopped after a handful of chunks.
        expect(produced).toBeLessThan(12_000);
    });

    it('rss find lists feeds with exactly the declared columns', async () => {
        stubNetwork({
            'https://baomau.example/': () => respond(HOME, { type: 'text/html' }),
            'https://baomau.example/rss/tin-moi-nhat.rss': RSS,
            'https://feeds.example/baomau.atom': ATOM,
        });
        const rows = await find().func({ url: 'baomau.example', limit: 2 });
        expect(rows).toEqual([
            { rank: 1, title: 'Tin mới nhất - Báo Mẫu', type: 'rss', items: 4, updated: '2026-12-11T08:30:00+07:00', url: 'https://baomau.example/rss/tin-moi-nhat.rss' },
            { rank: 2, title: 'Blog Mẫu', type: 'atom', items: 2, updated: '2026-12-09T08:00:00+07:00', url: 'https://feeds.example/baomau.atom' },
        ]);
    });

    it('rss find names the site when a feed has no title, and reports an empty feed it was pointed at', async () => {
        stubNetwork({
            'https://baomau.example/empty': '<rss><channel></channel></rss>',
        });
        expect(await find().func({ url: 'https://baomau.example/empty', limit: 5 })).toEqual([
            { rank: 1, title: 'baomau.example', type: 'rss', items: 0, updated: null, url: 'https://baomau.example/empty' },
        ]);
    });

    it('rss find raises a typed error when a site has no feed, and validates limit', async () => {
        const routes = { 'https://none.example/': () => respond('<html><body>nothing</body></html>', { type: 'text/html' }) };
        stubNetwork(routes);
        const error = await find().func({ url: 'none.example', limit: 5 }).catch((err) => err);
        expect(error).toBeInstanceOf(EmptyResultError);
        expect(error.hint).toContain('none.example does not advertise');
        await expect(find().func({ url: 'none.example', limit: 11 })).rejects.toThrow(/<= 10/);
    });
});
