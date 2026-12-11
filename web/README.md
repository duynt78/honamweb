# honamweb: phần web

Thư mục này là phần honamweb thêm vào kho mã OpenCLI. Phần web chỉ đọc `cli-manifest.json`, `dist/`,
`clis/` và `docs/` do OpenCLI tạo ra. Ngoài thư mục này, honamweb sửa năm tệp của OpenCLI:
`src/pipeline/template.ts` và bốn adapter Binance (xem [Chỗ sửa trong OpenCLI](#chỗ-sửa-trong-opencli)),
và thêm adapter `clis/rss/` (đọc nguồn tin RSS, Atom, JSON Feed của bất kỳ website nào).

```
web/
├── site/            giao diện (HTML, CSS, ES module; không cần bundler)
├── server/          API /api/run chạy trên Vercel Functions
│   ├── handler.mjs    nhận yêu cầu, gọi bộ máy OpenCLI, trả JSON
│   ├── policy.mjs     lệnh nào được chạy trên máy chủ, giới hạn tham số
│   └── net-guard.mjs  chặn yêu cầu tới mạng nội bộ (chống SSRF)
├── scripts/
│   ├── build.mjs        build tất cả vào .vercel/output
│   ├── verify-bundle.mjs kiểm tra function sau khi đóng gói
│   ├── vercel-standalone.sh  build cho project Vercel chưa nối Git
│   ├── probe-live.mjs   chạy thử từng website trên bản đang triển khai
│   ├── dev.mjs          xem thử trên máy
│   └── lib/             tạo danh mục, đóng gói function
├── tests/           test (node:test), không cần mạng
├── sites.json       website thêm vào danh mục cho mọi người, mỗi mục một nguồn tin
└── upstream.json    bản OpenCLI đang dùng
```

## Cách hoạt động

**Danh mục.** Lúc build, `scripts/lib/catalog.mjs` đọc `cli-manifest.json` (1.228 lệnh), lấy nguyên
văn nội dung `--help` từ `dist/src/help.js`, lấy tên hiển thị và ví dụ từ `docs/adapters/browser/*.md`,
rồi ghi ra `data/index.json` và mỗi website một tệp `data/sites/<id>.json`. Ví dụ nào trong tài liệu
không khớp với tham số thật của lệnh thì bị loại.

**Website thêm bằng nguồn tin.** Website trong `web/sites.json` được gộp vào `data/index.json` lúc build
(`readSharedSites`, kiểm tra bằng `site/assets/sites.js`); website thêm bằng khung "Thêm website" được
lưu trong `localStorage` (khóa `hw.sites`) và gộp vào danh mục ngay trong trình duyệt. Cả hai có đúng một
lệnh, `feed`, mà giao diện chạy thành `rss read <nguồn tin>` qua `/api/run`. Máy chủ không cần biết
danh sách này: nó chỉ chạy adapter `rss`, vẫn qua mọi lớp bảo vệ bên dưới.

**Chạy lệnh.** `GET /api/run?site=hackernews&cmd=top&a.limit=5`. Tham số của lệnh mang tiền tố `a.`.
Handler nạp adapter trong `clis/`, gọi `executeCommand` của OpenCLI, trả về:

```json
{ "ok": true, "site": "hackernews", "command": "top", "columns": ["rank", "title"], "data": [], "count": 5, "elapsedMs": 812, "ranAt": "…" }
```

Lỗi trả về `{ "ok": false, "error": { "code", "message", "hint" } }` kèm mã HTTP tương ứng.
`GET /api/run?health=1` báo phiên bản và số lệnh. Thêm `&brief=1` vào một lệnh để chạy nó nhưng không
nhận về các dòng dữ liệu, tiện khi chỉ cần kiểm tra lệnh còn chạy được không.

**Giao diện.** Trang tĩnh. Dòng lệnh trong trình duyệt hiểu cùng cú pháp với `opencli`
(`site/assets/cli.js`); các định dạng CSV, Markdown, YAML theo đúng cách OpenCLI in ra
(`site/assets/format.js`, và `js-yaml` lấy từ phụ thuộc của OpenCLI).

## Lệnh nào chạy trên máy chủ

Quy tắc nằm trong `server/policy.mjs`, áp dụng ở cả lúc build (để gắn nhãn danh mục) lẫn lúc nhận
yêu cầu:

1. `strategy: public` và `browser: false`: chỉ gọi HTTP tới API công khai.
2. `access: read`: không thay đổi dữ liệu ở đâu cả.
3. Không thuộc các website cần khóa riêng hoặc tệp trên máy (`WEB_DENY_SITES`).
4. Website nguồn chịu trả lời yêu cầu gửi từ máy chủ. Một số website chặn địa chỉ IP của trung tâm dữ
   liệu (trả về 403 hoặc trang chống bot); chúng cũng nằm trong `WEB_DENY_SITES` với lý do `blocked`
   và hiện trong danh mục với nhãn "website chặn máy chủ".

Danh sách `blocked` lấy từ lần chạy thử trên bản thật ngày 11/12/2026. Để kiểm tra lại:

```bash
node web/scripts/probe-live.mjs                      # chạy thử mọi website trên https://honamweb.vercel.app
node web/scripts/probe-live.mjs --site binance       # chỉ một website
```

Script chạy mỗi website tối đa hai lệnh thật qua `/api/run`, mất vài phút, và liệt kê website nào không
còn lệnh nào trả dữ liệu. Cần máy có mạng và đã `npm run build`.

Các lớp bảo vệ khác:

- Function chỉ chứa adapter của những website chạy được trên web; adapter khác không có mặt trong gói.
- Mọi kết nối ra ngoài đi qua `net-guard.mjs`: chỉ http/https, chỉ cổng 80 và 443, từ chối địa chỉ
  loopback, mạng riêng, link-local (metadata của cloud), kể cả khi bị chuyển hướng tới đó.
- Tham số bị giới hạn độ dài; `--limit` và các tham số tương tự có trần (mặc định 100).
- Mỗi lệnh tối đa 25 giây, tối đa 500 dòng, giới hạn 40 lượt mỗi phút cho một địa chỉ IP. `rss find`
  tính 5 lượt, vì mỗi lần tìm gửi tới 14 yêu cầu tới website (`runCost` trong `policy.mjs`).
- Kết quả thành công được CDN của Vercel lưu đệm 60 giây.

## Biến môi trường tùy chọn

honamweb không cần biến môi trường nào. Một số adapter của OpenCLI đọc thêm khóa nếu có; đặt trong
Vercel → project → Settings → Environment Variables rồi Redeploy:

| Biến | Tác dụng |
| --- | --- |
| `SEMANTIC_SCHOLAR_API_KEY` | Semantic Scholar giới hạn rất chặt lượt gọi không có khóa từ máy chủ dùng chung, nên các lệnh `semanticscholar` thường báo 429. Khóa miễn phí tại semanticscholar.org/product/api. |
| `NCBI_API_KEY`, `NCBI_EMAIL` | Tăng giới hạn lượt gọi cho các lệnh `pubmed`. |
| `OPENALEX_MAILTO` | Đưa các lệnh `openalex` vào nhóm ưu tiên của OpenAlex. |

Khóa đặt ở đây dùng chung cho mọi người truy cập trang.

## Chỗ sửa trong OpenCLI

`src/pipeline/template.ts`, hàm `evalJsExpr`: trước đây mỗi lần tính một biểu thức `${{ … }}`, OpenCLI
sao chép toàn bộ `data` và `root` (cả tập kết quả) vào sandbox. Với bước `map` trên N dòng, chi phí là
N lần sao chép N dòng. `binance top` (hơn 3.000 cặp giao dịch) mất hơn 30 giây và bị máy chủ dừng. Nay
hai giá trị này chỉ được sao chép khi biểu thức có nhắc tới `data`, `root` hoặc `this`. Kết quả của mọi
biểu thức giữ nguyên; bộ test `src/pipeline` của OpenCLI vẫn qua, và `tests/pipeline.test.mjs` giữ cho
chỗ sửa không bị mất khi cập nhật theo bản gốc.

`clis/binance/top.js`, `ticker.js`, `gainers.js`, `losers.js`: mỗi lệnh có hai bước `map`. Bước thứ hai
của bản gốc đọc tên trường của Binance (`lastPrice`, `quoteVolume`…) trên các dòng mà bước thứ nhất đã
đổi tên, nên mọi cột trừ rank và symbol đều trống. Nay bước thứ hai đọc đúng tên đã đổi. Riêng `gainers`
và `losers`, khóa sắp xếp đổi thành số nguyên (phần nghìn của phần trăm, cộng 100%): bước `sort` của
OpenCLI so sánh dạng chữ nên xếp 12,85 trên 12,9 và xếp số âm theo độ lớn, khiến `losers` đưa mức giảm
nhỏ nhất lên đầu. `tests/binance.test.mjs` kiểm tra cả bốn lệnh. `binance top` vẫn xếp theo khối lượng
tính bằng đồng định giá như bản gốc, nên các cặp định giá bằng IDR thường đứng đầu.

## Lệnh thường dùng

```bash
npm ci --ignore-scripts                   # ở thư mục gốc
node web/scripts/build.mjs                # build đầy đủ (kèm tài liệu, khoảng 25 giây)
node web/scripts/build.mjs --skip-docs    # bỏ qua tài liệu cho nhanh
node web/scripts/build.mjs --skip-core    # dùng lại dist/ đã build
node web/scripts/dev.mjs                  # xem thử với mạng thật
node web/scripts/dev.mjs --mock           # xem thử với dữ liệu mẫu, không cần mạng
node --test "web/tests/*.test.mjs"        # test (cần chạy npm run build trước)
node web/scripts/probe-live.mjs           # chạy thử từng website trên bản đang triển khai
```

Phần web không có phụ thuộc npm riêng; nó dùng những gì `npm ci` ở thư mục gốc cài.

## Build trên Vercel

`vercel.json` ở thư mục gốc đặt lệnh cài (`npm ci --ignore-scripts`) và lệnh build
(`node web/scripts/build.mjs`). Script build ghi trực tiếp theo
[Build Output API](https://vercel.com/docs/build-output-api) vào `.vercel/output`:

- `static/`: giao diện, `data/`, `code/` (mã nguồn adapter dạng văn bản), `docs/` (tài liệu OpenCLI);
- `functions/api/run.func/`: function, gồm `dist/src`, các adapter chạy được trên web, phụ thuộc
  production và `web/server`;
- `config.json`: header (CSP cho giao diện, `noindex` cho `/docs`) và trang 404.

Bước cuối của build chép function ra một thư mục tạm và nạp thử toàn bộ adapter từ đó. Thiếu tệp nào
thì build hỏng, thay vì để người dùng gặp lỗi.

Nếu bước build tài liệu (VitePress) lỗi, build vẫn tiếp tục và giao diện trỏ sang tài liệu chính thức
tại opencli.info.

### Project chưa nối Git

Vercel chỉ tự build khi GitHub App của Vercel được cấp quyền vào kho này. Khi chưa có quyền đó,
project được triển khai từ một nguồn chỉ gồm một tệp `vercel.json`:

```json
{
  "framework": null,
  "installCommand": "",
  "buildCommand": "rm -rf src && git clone --depth 1 https://github.com/duynt78/honamweb.git src && bash src/web/scripts/vercel-standalone.sh"
}
```

Lệnh build clone kho công khai này, `vercel-standalone.sh` chạy `npm ci` và `build.mjs` trong bản
clone rồi chuyển kết quả về `.vercel/output` của bản triển khai. Vì luôn clone `main`, nút
**Redeploy** trong Vercel sẽ build lại từ commit mới nhất.

Để chuyển sang tự động: Vercel → project → Settings → Git → Connect Git Repository, chọn
`duynt78/honamweb` (Vercel sẽ hỏi cấp quyền vào kho). Từ lần push kế tiếp, Vercel build thẳng từ kho
theo `vercel.json` ở thư mục gốc và không cần `vercel-standalone.sh` nữa.

## Cập nhật theo OpenCLI gốc

```bash
git remote add upstream https://github.com/jackwener/OpenCLI.git   # một lần
git fetch upstream
git merge upstream/main
```

Sau khi merge:

1. Nếu OpenCLI thêm workflow mới trong `.github/workflows/`, chuyển chúng sang
   `.github/upstream-workflows/`.
2. Sửa `commit`, `version`, `syncedAt` trong `web/upstream.json`.
3. Chạy `npm ci --ignore-scripts && node web/scripts/build.mjs && node --test "web/tests/*.test.mjs"`.
   Test sẽ báo nếu một website trong `WEB_DENY_SITES` đổi tên, hoặc một lệnh gợi ý ở trang chủ không
   còn chạy được trên web.
4. Xem các website "public" mới thêm có cần khóa API không; nếu có, thêm vào `WEB_DENY_SITES`.
5. Nếu merge báo xung đột ở `src/pipeline/template.ts` hoặc `clis/binance/`, giữ lại các chỗ sửa mô tả ở
   [Chỗ sửa trong OpenCLI](#chỗ-sửa-trong-opencli), trừ khi bản gốc đã tự sửa việc đó.
6. Sau khi triển khai, chạy `node web/scripts/probe-live.mjs` để xem website nào đổi trạng thái.

## Giấy phép và ghi công

- OpenCLI: Apache-2.0, © jackwener và những người đóng góp. Phần web cũng theo Apache-2.0.
- Phông chữ trong `site/assets/fonts/`: Xanh Mono (Yellow Type Foundry) và Be Vietnam Pro, giấy phép
  SIL Open Font License 1.1 (kèm trong thư mục).
- `js-yaml` (MIT) được chép từ `node_modules` vào `assets/vendor/` lúc build.
