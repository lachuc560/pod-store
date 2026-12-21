# POD Store (tên tạm): kế hoạch xây web POD tự vận hành

Ngày lập: 02/12/2026. Người điều phối: Claude. Người xây: Google Antigravity (`agy`). Người quyết: Minsu.

## 1. Mục tiêu

Một web bán hàng in theo yêu cầu (quà cá nhân hoá, áo quần in, trang trí nhà) do Minsu tự sở hữu dữ liệu và tự vận hành, học cấu trúc của Printerval và Printblur nhưng danh mục chọn lọc hơn và trải nghiệm mua tốt hơn. Dự án mới, tách khỏi Keepsake trên manustic.com; dùng lại bộ cá nhân hoá và 37 mẫu Keepsake làm dữ liệu khởi đầu.

## 2. Các quyết định đã chốt (02/12/2026)

| Việc | Chốt |
|---|---|
| Nền tảng | Medusa 2.x (lõi bán hàng mã nguồn mở, tự host) + Next.js 16 (giao diện tự viết) |
| Dữ liệu | Postgres của mình; tìm kiếm và lọc bằng Meilisearch; hàng đợi bằng Redis |
| Mô hình | Một người bán (cửa hàng của Minsu), không mở cho người bán ngoài ở giai đoạn này |
| Nhóm hàng đợt đầu | Quà cá nhân hoá, áo quần in, trang trí nhà |
| Thanh toán | Stripe (thẻ) + PayPal, chạy chế độ thử trước |
| Nhà in | Nhiều nhà in, mỗi nhà một bộ nối cắm rút; Merchize nối trước. Dữ liệu nhà in (mã hàng, giá vốn, thời gian, nơi gửi) do Minsu nhập qua file trong `data/suppliers/`. Chạy khô cho tới khi có khoá thật |
| Thị trường | Mỹ trước; Anh, Canada, Úc thêm sau bằng region của Medusa |

Còn mở: tên thương hiệu và tên miền, nơi đặt máy chủ, dữ liệu nhà in thật (Minsu sẽ nhập).

## 3. Học gì từ hai trang mẫu (đã xem 02/12/2026)

Giữ lại vì tốt:

- Ô tìm kiếm to ở đầu trang kèm từ khoá đang nóng; hàng ô tròn theo chủ đề; lối vào theo dịp tặng, người nhận, sở thích.
- Trang sản phẩm có ước tính ngày giao theo nước (sản xuất, gửi, tới nơi), nhóm "được nhắc trong đánh giá", câu hỏi thường gặp về đơn hàng ngay dưới nút mua.
- Trang danh mục có chip loại con, chip theo dịp, sắp xếp, đếm số món.
- Đường dẫn gọn: sản phẩm `/ten-san-pham-p<id>`, danh mục `/shop/<loai>`, chủ đề `/explore/<chu-de>`; sitemap chia theo loại.
- Mua nhiều món cùng thiết kế cho cả nhóm (Printerval).

Làm khác đi:

| Điểm yếu thấy được | Bản của mình |
|---|---|
| Tiêu đề nhồi từ khoá dài 150 ký tự | Tiêu đề ngắn dưới 70 ký tự; thuộc tính (chất liệu, dịp, người nhận) là dữ liệu có cấu trúc |
| Rất nhiều hàng dùng thương hiệu, đội thể thao, nhân vật có bản quyền | Chỉ thiết kế gốc; cổng nhập danh mục chặn theo danh sách từ khoá thương hiệu |
| Mọi món đều "giảm 30 đến 73%", bộ đếm "1 đang xem" | Giá gạch chỉ khi có giá cũ thật; bộ đếm chỉ hiện khi có số thật từ hệ thống |
| Bộ lọc "Collection" 42 giá trị, "Color" 40 giá trị | Ít bộ lọc, mỗi bộ dưới 12 giá trị, đếm số món ngay trên nút |
| Chọn size bằng ô xổ xuống | Nút chọn hiện sẵn, có bảng size cạnh bên |
| Sản phẩm cá nhân hoá không xem trước ngay trên trang | Xem trước trực tiếp (bộ cá nhân hoá của Keepsake), ảnh bán khớp bản xem trước |
| Hơn 10 đoạn mã theo dõi nạp ở trình duyệt | Ngân sách tốc độ; theo dõi gom về phía máy chủ |
| Danh mục hàng trăm nghìn món trùng lặp | Mỗi thiết kế một trang, các loại hàng cùng thiết kế nối bằng "Cùng thiết kế trên" |

## 4. Kiến trúc

```
pod-store/
  apps/backend      Medusa 2.x: sản phẩm, giỏ, đơn, khuyến mãi, thuế, region
    src/modules/pod         mẫu phôi (template), thiết kế, cấu hình cá nhân hoá
    src/modules/reviews     đánh giá thật, chủ đề được nhắc
    src/modules/fulfil      nhiều nhà in: bảng nhà in, mã hàng theo nhà in, luật chọn nhà in, bộ nối (Merchize trước), chạy khô mặc định
  apps/storefront   Next.js 16 (App Router), giao diện bán hàng
  packages/tokens   lớp biến CSS sinh từ ux-ui-kit + brand.css (một nguồn duy nhất)
  packages/personalizer   bộ cá nhân hoá (chuyển từ Keepsake), không phụ thuộc framework
  tools/catalog     nhập danh mục từ CSV/JSON, có cổng kiểm
  data/             mẫu phôi, thiết kế, danh mục, danh sách từ khoá bị chặn
  infra/            docker compose: Postgres, Redis, Meilisearch
  scripts/gate.sh   cổng kiểm định, chạy trước khi báo xong
```

Mô hình dữ liệu chính: một **sản phẩm** = một **thiết kế** trên một **mẫu phôi**. Mẫu phôi giữ vùng in và cấu hình cá nhân hoá. Mỗi biến thể của mẫu phôi có một hoặc nhiều **nguồn in** (nhà in, mã hàng của nhà in, giá vốn, số ngày sản xuất, nơi gửi, thứ tự ưu tiên); đơn hàng được chia theo nhà in được chọn. Thiết kế giữ ảnh, nhãn (người nhận, dịp, sở thích, phong cách). Đơn hàng mang dữ liệu cá nhân hoá theo từng dòng để lớp nguồn hàng dựng file in.

Cổng trên máy phát triển: backend 59000, storefront 58000, Postgres 55433, Redis 56379, Meilisearch 57700.

## 5. Lộ trình (mỗi mục là một hoặc hai lượt Antigravity)

| Đợt | Nội dung | Xong khi |
|---|---|---|
| T01 | Nền: monorepo, docker compose, Medusa và Next chạy được, gói token | `scripts/gate.sh` xanh, hai địa chỉ trả 200 |
| T02 | Dữ liệu: module `pod`, công cụ nhập, 37 mẫu Keepsake + mẫu áo và trang trí, Meilisearch | Nhập chạy lại được nhiều lần không trùng; tìm và lọc trả đúng |
| T03 | Khung giao diện: đầu trang, tìm kiếm có gợi ý, menu, trang chủ, trang danh mục có lọc | Cổng giao diện (tương phản, trạng thái, màn hẹp) xanh |
| T04 | Trang sản phẩm + bộ cá nhân hoá + giỏ hàng | Thêm món cá nhân hoá vào giỏ, dữ liệu đi theo dòng hàng |
| T05 | Thanh toán thử (Stripe, PayPal), thư xác nhận, trang theo dõi đơn | Đặt được đơn thử từ đầu tới cuối |
| T06 | Nhiều nhà in: nhập dữ liệu nhà in, luật chọn nhà in, bộ nối Merchize (chạy khô), màn vận hành đơn | Đơn thử được chia đúng nhà in và sinh gói gửi đúng định dạng |
| T07 | SEO (sitemap, dữ liệu có cấu trúc), tốc độ, đánh giá, theo dõi phía máy chủ | Lighthouse và kiểm sitemap đạt ngưỡng ghi trong T07 |
| T08 | Đưa lên máy chủ, sao lưu, giám sát | Bản chạy thật trên tên miền, có sao lưu hằng ngày |

Sau mỗi đợt: Claude chạy cổng, xem trang bằng trình duyệt, ghi lỗi vào `docs/tasks/Txx-fixes.md`, lỗi nào do quy trình thì thêm quy tắc vào `AGENTS.md` và thêm bước vào `scripts/gate.sh`.

## 6. Hướng giao diện

```
Domain:           consumer, cửa hàng quà và đồ in
Audience & tone:  người mua lần đầu, phần lớn trên điện thoại; rõ ràng, ấm, không ồn
Mood:             "đáng tin"
Motion depth:     phản hồi nhẹ
Layout family:    tìm kiếm dẫn đầu > ô chủ đề > một khối theo mùa lớn > hàng sản phẩm 5 cột > lối vào theo người nhận
Reference anchor: bố cục Printblur, độ gọn của Etsy
```

Nhận diện khởi đầu lấy từ Keepsake (nền trắng, một màu nhấn đỏ mâm xôi `#d81e4a`, DM Sans); đổi sau khi có tên thương hiệu chỉ cần sửa `packages/tokens/brand.css`.

## 7. Rủi ro

- Tự host nghĩa là tự lo bảo mật, sao lưu, chống gian lận thanh toán. Stripe và PayPal giữ dữ liệu thẻ; máy chủ của mình không lưu số thẻ.
- Thuế bán hàng ở Mỹ và VAT ở Anh, châu Âu cần cấu hình riêng trước khi bán thật.
- Chưa có khoá Merchize và chưa có dữ liệu nhà in thật nên phần nhà in chỉ kiểm được ở chế độ chạy khô với dữ liệu mẫu.
