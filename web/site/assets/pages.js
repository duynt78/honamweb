/** The two prose pages: running OpenCLI on your own machine, and about honamweb. */
import { code, copyButton, h } from './dom.js';
import { formatCount } from './format.js';

const WEB_STORE = 'https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk';

function commandLine(text) {
  return h('div', { class: 'copyline' }, h('code', { class: 'cmdtext', text }), copyButton('Sao chép', text));
}

function docsLink(index, path, text) {
  return index.docs
    ? h('a', { href: `/docs/${path}.html`, text })
    : h('a', { href: `${index.opencli.site}/docs/${path}`, target: '_blank', rel: 'noopener', text });
}

export function renderLocal(index) {
  const localCommands = index.counts.commands - index.counts.webCommands;
  return h('div', { class: 'page prose' },
    h('h1', { text: 'Chạy trên máy' }),
    h('p', { class: 'lede' },
      `${formatCount(localCommands)} trong ${formatCount(index.counts.commands)} lệnh của OpenCLI không chạy trên web. `,
      'Phần lớn dùng chính trình duyệt Chrome đã đăng nhập của bạn: đọc dòng thời gian Twitter, tìm trên Xiaohongshu, hỏi ChatGPT. ',
      'Máy chủ của honamweb không có trình duyệt và không được giữ cookie của bạn, nên các lệnh đó chỉ chạy trên máy của bạn.'),

    h('h2', { text: 'Cài đặt' }),
    h('ol', { class: 'steps' },
      h('li', null,
        h('h3', { text: 'Cài OpenCLI' }),
        h('p', null, `Cần Node.js ${(index.opencli.node || '>=20.18.1').replace(/^>=\s*/, '')} trở lên. Mở terminal và chạy:`),
        commandLine('npm install -g @jackwener/opencli')),
      h('li', null,
        h('h3', { text: 'Cài tiện ích Browser Bridge cho Chrome' }),
        h('p', null,
          'Tiện ích nối OpenCLI với Chrome của bạn. Cài từ ',
          h('a', { href: WEB_STORE, target: '_blank', rel: 'noopener', text: 'Chrome Web Store' }),
          ', rồi đăng nhập sẵn các website bạn muốn dùng. ',
          docsLink(index, 'guide/browser-bridge', 'Hướng dẫn cài thủ công'), '.')),
      h('li', null,
        h('h3', { text: 'Kiểm tra kết nối' }),
        commandLine('opencli doctor')),
      h('li', null,
        h('h3', { text: 'Chạy lệnh' }),
        h('p', null, 'Mọi lệnh trong ', h('a', { href: '#/danh-muc', text: 'danh mục' }), ' đều chạy được, kể cả các lệnh chạy trên web:'),
        commandLine('opencli bilibili hot --limit 5'),
        commandLine('opencli hackernews top --limit 5 -f table'))),

    h('h2', { text: 'Lệnh nào chạy ở đâu' }),
    h('table', { class: 'grid' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col', text: 'Loại lệnh' }),
        h('th', { scope: 'col', text: 'Trên honamweb' }),
        h('th', { scope: 'col', text: 'Trên máy của bạn' }))),
      h('tbody', null,
        h('tr', null, h('td', null, 'Đọc dữ liệu công khai qua API'), h('td', { text: 'Chạy được' }), h('td', { text: 'Chạy được' })),
        h('tr', null, h('td', null, 'Cần trình duyệt đã đăng nhập'), h('td', { text: 'Không' }), h('td', { text: 'Chạy được' })),
        h('tr', null, h('td', null, 'Đăng bài, bấm thích, gửi tin'), h('td', { text: 'Không' }), h('td', { text: 'Chạy được' })),
        h('tr', null, h('td', null, 'Cần khóa API hoặc tệp trên máy'), h('td', { text: 'Không' }), h('td', { text: 'Chạy được' })),
        h('tr', null, h('td', null, 'Website nguồn chặn yêu cầu từ máy chủ'), h('td', { text: 'Không' }), h('td', { text: 'Chạy được' })))),
    h('p', null,
      'Đọc thêm trong ', docsLink(index, 'guide/getting-started', 'tài liệu OpenCLI'),
      ', hoặc gõ ', code('opencli <website> --help'), ' sau khi cài.'));
}

export function renderAbout(index) {
  const { opencli, counts, app } = index;
  const commit = opencli.commit ? opencli.commit.slice(0, 7) : '';
  return h('div', { class: 'page prose' },
    h('h1', { text: 'Giới thiệu' }),
    h('p', { class: 'lede' },
      'honamweb đưa OpenCLI lên web. ',
      h('a', { href: opencli.repo, target: '_blank', rel: 'noopener', text: 'OpenCLI' }),
      ' là công cụ dòng lệnh mã nguồn mở của jackwener: mỗi website thành một nhóm lệnh, mỗi lệnh trả về dữ liệu có cấu trúc.'),

    h('h2', { text: 'Trang này gồm những gì' }),
    h('p', null,
      `Kho mã của honamweb chứa toàn bộ mã nguồn OpenCLI ${opencli.version}`,
      commit ? [' (commit ', h('a', { href: `${opencli.repo}/commit/${opencli.commit}`, target: '_blank', rel: 'noopener', text: commit }), ')'] : '',
      ', giữ nguyên lịch sử. Phần thêm vào nằm trong thư mục ', code('web/'), ':'),
    h('ul', null,
      h('li', null, 'giao diện bạn đang dùng;'),
      h('li', null, 'một API chạy lệnh trên Vercel, dùng chính bộ máy và các adapter của OpenCLI;'),
      h('li', null, 'quy tắc quyết định lệnh nào được chạy trên máy chủ, và lớp chặn không cho lệnh gọi vào mạng nội bộ.')),

    h('h2', { text: 'Chạy được gì ở đây' }),
    h('p', null,
      `${formatCount(counts.webCommands)} lệnh của ${formatCount(counts.webSites)} website: các lệnh chỉ đọc dữ liệu công khai, không cần đăng nhập. `,
      `${formatCount(counts.commands - counts.webCommands)} lệnh còn lại cần trình duyệt đã đăng nhập hoặc khóa riêng, thay đổi dữ liệu, hoặc thuộc website từ chối yêu cầu gửi từ máy chủ. `,
      h('a', { href: '#/tren-may', text: 'Chúng chạy trên máy của bạn' }), '.'),
    h('p', null, 'Kết quả được lưu đệm khoảng một phút. Nút Chạy lại lấy dữ liệu mới.'),

    h('h2', { text: 'Mã nguồn và giấy phép' }),
    h('ul', null,
      h('li', null, h('a', { href: index.repo, target: '_blank', rel: 'noopener', text: 'Kho mã honamweb trên GitHub' })),
      h('li', null, h('a', { href: opencli.repo, target: '_blank', rel: 'noopener', text: 'Kho mã OpenCLI gốc' }), ' và ', h('a', { href: opencli.site, target: '_blank', rel: 'noopener', text: 'trang chính thức' })),
      index.docs ? h('li', null, h('a', { href: '/docs/', text: 'Tài liệu OpenCLI đi kèm bản này' })) : null,
      h('li', null, 'OpenCLI và honamweb dùng giấy phép ', h('a', { href: '/LICENSE.txt', text: opencli.license }), '.'),
      h('li', null, 'Phông chữ Xanh Mono và Be Vietnam Pro, giấy phép SIL Open Font License.')),
    h('p', null, 'honamweb là bản triển khai riêng, không phải sản phẩm chính thức của dự án OpenCLI.'),
    app.commit ? h('p', { class: 'fineprint' }, 'Bản dựng ', code(app.commit), ' lúc ', new Date(app.builtAt).toLocaleString('vi-VN'), '.') : null);
}

export function renderNotFound() {
  return h('div', { class: 'page prose' },
    h('h1', { text: 'Không có trang này' }),
    h('p', null, h('a', { href: '#/', text: 'Về trang chạy lệnh' }), ' hoặc ', h('a', { href: '#/danh-muc', text: 'mở danh mục' }), '.'));
}
