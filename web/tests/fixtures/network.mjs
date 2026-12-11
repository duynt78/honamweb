/**
 * A stand-in for the public internet, for tests and for `dev.mjs --mock`.
 * It answers the handful of endpoints the sample commands call and fails every
 * other request the way an unreachable host would. All content is sample data.
 */

const STORIES = [
  ['Show HN: A line printer emulator that prints your terminal on green-bar paper', 412, 'tractorfeed', 96, 'https://example.com/green-bar'],
  ['Why continuous-feed paper had sprocket holes on both sides', 301, 'perforated', 74, 'https://example.org/sprocket-holes'],
  ['Turning websites into command-line tools', 288, 'jackw', 131, 'https://example.com/websites-as-cli'],
  ['Ask HN: What is the oldest shell script you still run in production?', 254, 'cronjob', 203, ''],
  ['Vietnamese typography on the web: stacking diacritics done right', 197, 'dau_hoi', 41, 'https://example.net/vietnamese-typography'],
  ['The case for boring serverless functions', 173, 'coldstart', 88, 'https://example.com/boring-serverless'],
  ['A field guide to public APIs that need no key', 160, 'nokey', 52, 'https://example.org/public-apis'],
  ['Server-side request forgery, explained with a paper map', 149, 'blocklist', 37, 'https://example.com/ssrf-map'],
];

const COINS = [
  ['bitcoin', 'btc', 'Bitcoin', 1, 104213.5, 1.82, 2063000000000, 41200000000, 105100, 101950],
  ['ethereum', 'eth', 'Ethereum', 2, 3912.44, -0.64, 471000000000, 19800000000, 3960.1, 3871.25],
  ['tether', 'usdt', 'Tether', 3, 1.0, 0.01, 139000000000, 68000000000, 1.001, 0.999],
  ['solana', 'sol', 'Solana', 4, 228.17, 3.41, 109000000000, 5300000000, 231.9, 219.4],
  ['binancecoin', 'bnb', 'BNB', 5, 712.6, 0.37, 103000000000, 1900000000, 718.2, 705.3],
];

/** A made-up news site with two feeds, and a made-up blog that only publishes /feed. */
const NEWS_ITEMS = [
  ['Hà Nội đón đợt rét đầu mùa, nhiệt độ thấp nhất 12 độ C', 'ha-noi-ret-dau-mua', 'Fri, 11 Dec 2026 08:30:00 +0700', 'Không khí lạnh tràn về khiến trời rét về đêm và sáng sớm.'],
  ['Giá cà phê và hồ tiêu cùng tăng mạnh', 'gia-ca-phe-tang', 'Fri, 11 Dec 2026 07:05:00 +0700', 'Thị trường nông sản sáng nay ghi nhận mức tăng cao nhất trong tuần.'],
  ['Khai trương tuyến xe buýt điện mới qua trung tâm', 'xe-buyt-dien-moi', 'Thu, 10 Dec 2026 21:40:00 +0700', 'Tuyến xe chạy từ 5 giờ sáng đến 10 giờ tối, mỗi chuyến cách nhau 15 phút.'],
  ['Thư viện thành phố mở cửa đến 22 giờ trong mùa thi', 'thu-vien-mo-muon', 'Thu, 10 Dec 2026 18:15:00 +0700', 'Sinh viên có thể mượn phòng học nhóm miễn phí.'],
  ['Lễ hội ánh sáng cuối năm thu hút đông khách', 'le-hoi-anh-sang', 'Thu, 10 Dec 2026 16:00:00 +0700', 'Hơn 200 mô hình đèn được trưng bày dọc bờ hồ.'],
];

function rssFeed(title, items) {
  const entries = items.map(([headline, slug, date, summary]) => `
    <item>
      <title><![CDATA[${headline}]]></title>
      <link>https://baomau.example/${slug}.html</link>
      <pubDate>${date}</pubDate>
      <description><![CDATA[<p>${summary}</p>]]></description>
    </item>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>${title}</title><link>https://baomau.example/</link>${entries}
</channel></rss>`;
}

const NEWS_HOME = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Báo Mẫu - Tin nhanh</title>
<meta property="og:site_name" content="Báo Mẫu">
<link rel="alternate" type="application/rss+xml" title="Tin mới nhất" href="/rss/tin-moi-nhat.rss">
<link rel="alternate" type="application/rss+xml" title="Đời sống" href="/rss/doi-song.rss">
</head><body><h1>Báo Mẫu</h1></body></html>`;

const BLOG_FEED = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Nhật ký lập trình</title>
<link rel="alternate" href="https://nhatky.example/"/>
<entry><title>Viết adapter đọc RSS</title><link href="https://nhatky.example/rss-adapter"/><published>2026-12-09T08:00:00+07:00</published><summary>Ghi chép khi viết một adapter đọc nguồn tin.</summary></entry>
<entry><title>Kiểm thử không cần mạng</title><link href="https://nhatky.example/offline-tests"/><published>2026-12-02T20:00:00+07:00</published><summary>Giả lập internet trong bài kiểm thử.</summary></entry>
</feed>`;

function text(body, type, status = 200) {
  return new Response(body, { status, headers: { 'content-type': type } });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

/** @returns {typeof globalThis.fetch} */
export function createFixtureFetch({ delayMs = 0 } = {}) {
  return async function fixtureFetch(input) {
    const url = new URL(String(input?.url ?? input));
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));

    if (url.hostname === 'hacker-news.firebaseio.com') {
      if (/\/v0\/(top|new|best|ask|show|job)stories\.json$/.test(url.pathname)) {
        return json(Array.from({ length: 60 }, (_, i) => 48200100 + i));
      }
      const item = url.pathname.match(/\/v0\/item\/(\d+)\.json$/);
      if (item) {
        const id = Number(item[1]);
        const [title, score, by, descendants, link] = STORIES[(id - 48200100) % STORIES.length];
        return json({ id, type: 'story', title, score, by, descendants, ...(link ? { url: link } : {}), time: 1796900000 });
      }
    }

    if (url.hostname === 'hn.algolia.com') {
      const query = (url.searchParams.get('query') ?? '').toLowerCase();
      const hits = STORIES
        .filter(([title]) => query.split(/\s+/).every((word) => title.toLowerCase().includes(word)))
        .map(([title, points, author, comments, link], i) => ({ objectID: String(48200100 + i), title, points, author, num_comments: comments, url: link }));
      return json({ hits });
    }

    if (url.hostname.endsWith('.wikipedia.org') && url.pathname.startsWith('/api/rest_v1/page/summary/')) {
      const title = decodeURIComponent(url.pathname.split('/').pop()).replace(/_/g, ' ');
      if (/^(zzz|không có)/i.test(title)) return json({ type: 'not_found' }, 404);
      return json({
        title,
        description: 'thủ đô của Việt Nam',
        extract: `${title} là thủ đô của nước Cộng hòa Xã hội chủ nghĩa Việt Nam, nằm ở trung tâm đồng bằng sông Hồng. `
          + 'Thành phố là trung tâm chính trị, văn hóa và giáo dục của cả nước, với lịch sử hơn một nghìn năm kể từ khi vua Lý Thái Tổ dời đô về Thăng Long năm 1010.',
        content_urls: { desktop: { page: `https://${url.hostname}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}` } },
      });
    }

    if (url.hostname === 'api.coingecko.com' && url.pathname === '/api/v3/coins/markets') {
      const limit = Number(url.searchParams.get('per_page') ?? 10);
      return json(COINS.slice(0, limit).map(([id, symbol, name, rank, price, change, cap, volume, high, low]) => ({
        id, symbol, name, market_cap_rank: rank, current_price: price, price_change_percentage_24h: change,
        market_cap: cap, total_volume: volume, high_24h: high, low_24h: low,
      })));
    }

    if (url.hostname === 'baomau.example') {
      if (url.pathname === '/') return text(NEWS_HOME, 'text/html; charset=utf-8');
      if (url.pathname === '/rss/tin-moi-nhat.rss') return text(rssFeed('Tin mới nhất - Báo Mẫu', NEWS_ITEMS), 'application/rss+xml; charset=utf-8');
      if (url.pathname === '/rss/doi-song.rss') return text(rssFeed('Đời sống - Báo Mẫu', NEWS_ITEMS.slice(2)), 'application/rss+xml; charset=utf-8');
      return text('<html><body>Không tìm thấy trang</body></html>', 'text/html', 404);
    }

    if (url.hostname === 'nhatky.example') {
      if (url.pathname === '/') return text('<!DOCTYPE html><html><head><title>Nhật ký lập trình</title></head><body>Xin chào</body></html>', 'text/html');
      if (url.pathname === '/feed') return text(BLOG_FEED, 'application/atom+xml');
      return text('<html><body>404</body></html>', 'text/html', 404);
    }

    const error = new TypeError('fetch failed');
    error.cause = new Error(`getaddrinfo ENOTFOUND ${url.hostname}`);
    throw error;
  };
}
