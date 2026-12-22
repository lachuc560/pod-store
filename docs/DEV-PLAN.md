# Plan cho dev: từ bản chạy trên máy tới bán thật

> **Bản lưu ngày 21/12/2026, không cập nhật nữa.** Tiến độ và thứ tự hiện tại nằm ở [EXECUTION-PLAN.md](EXECUTION-PLAN.md).

Bản chốt 21/12/2026. Chủ dự án: Minsu.

**Đích:** khách Mỹ đặt và trả tiền thật, đơn tự sang nhà in với file in đúng, khách nhận mã vận đơn, hoàn tiền được, và có người biết ngay khi có lỗi.

Cách đọc: **P0** là chưa xong thì không được nhận đơn thật. **P1** là nên xong trước khi chạy quảng cáo. **P2** là sau mở bán. Cột "Chờ chủ dự án" là thứ dev không tự có được. Thời gian để dev tự ước lượng sau giai đoạn 0.

## Thứ tự

```
GĐ0 Nhận dự án
 ├─ GĐ1 Thanh toán thật (sandbox) ──┐
 ├─ GĐ2 Nhà in và file in ──────────┼─ GĐ5 Mở bán thử ─ GĐ6 Sau mở bán
 ├─ GĐ3 Dữ liệu bán hàng, pháp lý ──┤
 └─ GĐ4 Máy chủ và bảo mật ─────────┘
```

GĐ1 đến GĐ4 làm song song được. GĐ5 cần cả bốn.

## Chủ dự án cần đưa

| # | Thứ cần | Dùng cho | Nên có lúc |
|---|---|---|---|
| A | Quyền vào Stripe và PayPal (khoá sandbox trước). Apple Pay và Google Pay đi qua Stripe, không cần tài khoản riêng | GĐ1 | Ngay |
| B | Tài khoản Merchize Seller: tài liệu API, khoá, mã hàng, giá vốn, khổ in, thời gian | GĐ2 | Ngay |
| C | 48 file hình in PNG (37 mẫu) theo `pnpm catalog:print-guide` | GĐ2 | Ngay, làm lâu nhất |
| D | Chốt 4 mẫu canvas: đổi sang size vuông hay chụp lại ảnh dọc | GĐ2 | Ngay |
| E | Tên thương hiệu, logo, tên miền | GĐ3, GĐ4 | Trước khi dựng staging |
| F | Pháp nhân, địa chỉ bưu chính, người tư vấn thuế Mỹ | GĐ3 | Trước GĐ5 |
| G | Duyệt chính sách, phí ship, ngưỡng miễn phí $75, giá bán | GĐ3 | Trước GĐ5 |
| H | Máy chủ (từ 4 vCPU, 8 GB RAM), dịch vụ gửi thư, kho ảnh S3 | GĐ4 | Trước khi dựng staging |
| I | Chốt có làm trang Cài đặt thanh toán trong admin không (việc 1.9) | GĐ1 | Trước khi hết GĐ1 |

Khoá gửi qua trình quản lý mật khẩu. Không gửi qua chat, email, không đưa vào git.

---

## Giai đoạn 0. Nhận dự án

| Mã | Ưu tiên | Việc | Xong khi |
|---|---|---|---|
| 0.1 | P0 | Tạo repo **private**, commit đầu. `scripts/deploy.sh` gắn nhãn bản theo mã commit nên bắt buộc có git | Clone về máy khác cài được theo README |
| 0.2 | P0 | Cài theo README trên máy dev | Web và admin mở được, có hàng để bán |
| 0.3 | P0 | Chạy `prod-local.sh` rồi `gate.sh` | In `GATE: PASS` trên máy dev. Nếu đỏ vì khác máy, ghi lại và sửa script, không bỏ bước kiểm |
| 0.4 | P0 | Đọc HANDOVER, AGENTS, DEPLOY. Tự đặt một đơn cá nhân hoá, xem đơn trong admin, mở file in trong `logs/fulfil/print` | Dev kể lại được đường đi của một đơn |
| 0.5 | P1 | Dựng CI: cài, kiểm kiểu, test đơn vị, build, `catalog:validate`. Hiện chưa có CI. Một số test backend cần Postgres và Redis thật | Mỗi PR có kết quả tự động |
| 0.6 | P1 | Chuyển `scripts/gate.sh` đầy đủ sang chạy hằng đêm trên Linux (các script mới chỉ chạy thật trên macOS) | Một lượt xanh trên Linux |

## Giai đoạn 1. Thanh toán

Hiện chỉ chạy với cổng giả lập (`scripts/testing/fake-payments.mjs`). Mã chính: `apps/backend/src/modules/payment-paypal`, `src/lib/capture-payments.ts`, `src/lib/client-payment.ts`, `src/api/webhooks`, `apps/storefront/src/app/checkout`.

Thứ đã có trong mã:

| Cách trả | Đi qua | Cần để bật |
|---|---|---|
| Thẻ | Stripe | `STRIPE_API_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET` |
| Google Pay | Stripe | Như trên, bật trong trang quản lý Stripe |
| Apple Pay | Stripe | Như trên, và đăng ký tên miền thật có HTTPS trong Stripe |
| PayPal | PayPal | `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_SANDBOX` |

Thiếu khoá API thì cách trả đó tự ẩn ở checkout. Thiếu khoá webhook thì vẫn hiện, nhưng web không nhận được tin báo thanh toán. Stripe phải giữ `capture: false`: tiền chỉ được thu sau khi đơn đã tạo.

| Mã | Ưu tiên | Việc | Chờ | Xong khi |
|---|---|---|---|---|
| 1.1 | P0 | Điền khoá sandbox vào `apps/backend/.env`, chạy `pnpm --filter backend seed:checkout`, khởi động lại backend | A | Checkout hiện cả hai cách trả |
| 1.2 | P0 | Stripe sandbox: thẻ thường, thẻ bị từ chối, thẻ cần xác thực 3DS, đóng tab giữa chừng, bấm đặt hai lần | A | Mỗi trường hợp đúng một đơn hoặc không đơn nào; không trừ tiền khi không có đơn |
| 1.3 | P0 | PayPal sandbox: duyệt, huỷ, quay lại muộn, thanh toán treo (pending) | A | Như trên |
| 1.4 | P0 | Webhook của cả hai qua đường hầm hoặc staging; gửi lại cùng một sự kiện | A | Sự kiện lặp không sinh đơn hay thu tiền lần hai |
| 1.5 | P0 | Huỷ và hoàn tiền từ admin, gồm hoàn một phần | A | Số tiền khớp giữa admin và trang Stripe, PayPal |
| 1.6 | P1 | Xử lý khiếu nại đòi tiền (dispute). Webhook hiện không nghe sự kiện này | | Có cảnh báo trong Admin > Problems, đơn chưa in thì dừng |
| 1.7 | P1 | Quyết mục "trả góp" (`payLater` trong `data/site.json`): bật thật trong Stripe hoặc gỡ chữ | G | Web không hứa thứ chưa có |
| 1.8 | P1 | Apple Pay và Google Pay trên staging có HTTPS, bằng iPhone và Android thật. Kiểm cả header `Content-Security-Policy` và `Permissions-Policy` (`apps/storefront/src/lib/security-headers.ts`): chưa từng thử với ví thật. Chưa xong thì sửa nhãn "Card, Apple Pay or Google Pay" trong `payment-config.ts` | A, E | Trả được bằng cả hai ví, đơn và tiền khớp |
| 1.9 | P1, **chưa chốt** | Trang Cài đặt thanh toán trong admin: dán khoá, kiểm tra kết nối, bật tắt từng cổng. Hiện khoá chỉ nằm trong file cấu hình và Medusa nạp cổng lúc khởi động. Yêu cầu: khoá mã hoá khi lưu, không hiện lại, chỉ chủ shop vào được, nhập lại mật khẩu khi đổi, có nhật ký. Làm sau 4.5 | I | Đổi khoá không cần sửa file; người không phải chủ shop không mở được; `test-payments.sh` đạt |

## Giai đoạn 2. Nhà in và file in

Đây là phần rủi ro nhất: 14 mục nối Merchize đang là **phỏng đoán**, khổ in và 266 dòng giá vốn đều là số mẫu.

| Mã | Ưu tiên | Việc | Chờ | Xong khi |
|---|---|---|---|---|
| 2.1 | P0 | Đối chiếu `fulfil/adapters/merchize-map.ts` với tài liệu API thật, sửa từng mục `UNVERIFIED`, viết test từ phản hồi thật | B | Không còn mục `UNVERIFIED`; không cần `MERCHIZE_ALLOW_UNVERIFIED` |
| 2.2 | P0 | Chốt loại hàng bán đợt đầu. Không cần cả 14 loại; loại nào nhà in không có thì cho về nháp | B | Danh sách hàng có mã nhà in thật |
| 2.3 | P0 | Thay `data/suppliers/sources/*.csv` bằng mã, giá vốn, thời gian thật | B | `node tools/catalog/validate.mjs --strict` không còn báo nguồn tạm |
| 2.4 | P0 | Sửa khổ in `print_area` theo nhà in, **theo từng size**. Cốc 11 và 15 oz, bình 20 và 30 oz đang dùng chung một khổ | B | Kích thước file khớp bảng của nhà in |
| 2.5 | P0 | Hỏi nhà in cách đặt hình quanh cốc. Mã đang giả định mép file nằm ở quai, nên hình nằm ở 3/4 chiều ngang | B | Cốc mẫu in đúng như ảnh trên web |
| 2.6 | P0 | Sửa 4 mẫu canvas theo quyết định của chủ dự án | D | Ảnh và size cùng hình dạng |
| 2.7 | P0 | Nhận file in, chạy `catalog:print-guide`, `catalog:attach-art`, nhập lại. Làm sau 2.4 vì kích thước file có thể đổi | C | `catalog:validate` không còn báo `print_art_missing` |
| 2.8 | P0 | Đặt **mẫu thật** mỗi loại hàng một cái, có tên dài nhất và ảnh khách | B, C | Hàng cầm trên tay khớp bản xem trước |
| 2.9 | P0 | Thử huỷ đơn, đổi nhà in, nhà in từ chối, mất mạng lúc gửi | B | Không gửi trùng; đơn lỗi hiện trong admin |
| 2.10 | P1 | Nhận trạng thái bằng webhook nếu Merchize có. Hiện hỏi lại mỗi 5 phút | B | Có mã vận đơn là khách nhận thư |
| 2.11 | P1 | Thêm nhà in thứ hai cho hàng bán chạy | B | Một nhà in hỏng vẫn bán được |

## Giai đoạn 3. Dữ liệu bán hàng và pháp lý

| Mã | Ưu tiên | Việc | Chờ | Xong khi |
|---|---|---|---|---|
| 3.1 | P0 | Giá bán và giảm giá theo số lượng (`data/pricing.json`, mẫu phôi) tính lại theo giá vốn thật, phí cổng thanh toán, ship | B, G | Không món nào lỗ ở mọi bậc số lượng |
| 3.2 | P0 | Phí và thời gian giao thật (`data/shipping.json`), chốt ngưỡng $75 tính trước hay sau giảm giá | B, G | Ngày giao trên web dựa trên số của nhà in |
| 3.3 | P0 | Thuế Mỹ: thay bảng tạm `data/tax.json` bằng dịch vụ tính thuế hoặc bảng đã được người có chuyên môn xác nhận | F | Có người chịu trách nhiệm ký xác nhận |
| 3.4 | P0 | Trang chính sách, giới thiệu, liên hệ và bài hướng dẫn: 9 trang còn `DRAFT` | F, G | Không còn `DRAFT:` |
| 3.5 | P0 | Các câu hứa trong `data/site.json`: "in tại Mỹ", hoàn trong 30 ngày, huỷ trong 60 phút, hạn đặt quà lễ | G | Câu nào còn lại đều làm được thật |
| 3.6 | P0 | Thương hiệu: tên, logo, màu (`packages/tokens/brand.css`), ảnh chia sẻ, chữ trong thư | E | Không còn "POD Store" ở web, thư, hoá đơn |
| 3.7 | P1 | Ảnh và đánh giá thật. Không tạo đánh giá giả | | Chỉ hiện đánh giá từ đơn thật |

## Giai đoạn 4. Máy chủ và bảo mật

Theo [DEPLOY.md](DEPLOY.md). Script mới chỉ chạy trên macOS qua `prod-local.sh`, chưa chạy trên Ubuntu thật.

| Mã | Ưu tiên | Việc | Chờ | Xong khi |
|---|---|---|---|---|
| 4.1 | P0 | Dựng **staging** trên Ubuntu 24.04 bằng `scripts/deploy.sh`, đúng như DEPLOY | E, H | `scripts/uptime-check.sh` đạt từ bên ngoài |
| 4.2 | P0 | Triển khai bản mới và quay lui một lần trên staging | | Làm được trong lúc web vẫn có dữ liệu |
| 4.3 | P0 | Kho ảnh S3 riêng tư cho ảnh khách và file in. Đường quét file mồ côi trên S3 chưa từng chạy thật | H | Link công khai không mở được file riêng tư |
| 4.4 | P0 | Gửi thư thật, khai SPF, DKIM, DMARC | E, H | Thư xác nhận vào hộp chính của Gmail và Outlook |
| 4.5 | P0 | Admin: xác thực hai lớp, giới hạn số lần đăng nhập sai, chỉ mở cho IP cho phép | | Đăng nhập sai nhiều lần bị chặn |
| 4.6 | P0 | Sao lưu mã hoá ra nơi khác, rồi **khôi phục thử** | H | Khôi phục xong, số đơn khớp |
| 4.7 | P0 | Cảnh báo: web sập, tiền chưa thu, đơn kẹt, thư lỗi. Nối công cụ theo dõi lỗi qua giao diện `ErrorReporter` có sẵn | | Cố ý gây lỗi thì có người nhận tin |
| 4.8 | P1 | Cất khoá trong trình quản lý bí mật, tách theo dịch vụ, có lịch đổi khoá | | Không còn file khoá dùng chung |
| 4.9 | P1 | Chốt thời hạn link file in gửi nhà in và cách thu hồi | B | Link đủ dài cho nhà in, hết hạn sau đó |
| 4.10 | P1 | Đo tải trên staging. Dựng file chăn cần khoảng 1,7 GB RAM và tới 13 giây mỗi file (đo trên máy Mac) | | 50 đơn liên tiếp không làm chậm web |

## Giai đoạn 5. Mở bán thử

| Mã | Ưu tiên | Việc | Xong khi |
|---|---|---|---|
| 5.1 | P0 | Production: `DEMO_DATA=0`, `DEMO_CATALOG=0`, mọi cờ `ALLOW_*` bằng 0, `pnpm demo:status` ra 0 dòng | Backend khởi động không cần cờ lách |
| 5.2 | P0 | `node scripts/generate-launch-checklist.mjs --write`, dọn hết danh sách trong DEPLOY mục 9 | Không còn mục chặn |
| 5.3 | P0 | Đơn thật bằng tiền thật, mỗi cách trả một đơn, theo tới khi nhận hàng. Một đơn khác thì huỷ và hoàn tiền | Tiền, nhà in, mã vận đơn, thư đều khớp |
| 5.4 | P0 | Tự mua hàng trên iPhone và Android thật | Không kẹt bước nào |
| 5.5 | P0 | Mở cho nhóm nhỏ người quen, mỗi ngày xem Admin > Problems | Một tuần không có đơn kẹt mà không ai biết |
| 5.6 | P1 | Khai sitemap với Google Search Console, kiểm dữ liệu sản phẩm | Google nhận sitemap |

**Mốc quyết định:** chỉ chạy quảng cáo khi toàn bộ P0 xong và đơn ở 5.3 đã tới tay người nhận.

## Giai đoạn 6. Sau mở bán (P2)

- Mở 24 thiết kế đang để nháp khi có file in và nhà in.
- Nối quảng cáo và báo cáo doanh thu theo kênh, giữ đúng phần xin phép theo dõi của khách.
- Mở Anh, Canada, Úc: thuế, ship, chính sách riêng từng nước.
- Trang tự thiết kế đầy đủ (hiện `/create` chỉ là lối vào).
- Cập nhật Medusa và Next theo lịch. Phiên bản đang được khoá.

## Quy ước làm việc

1. Mỗi mã việc một nhánh và một PR, tên có mã (`1.4-webhook-replay`).
2. Sửa lỗi thì thêm test bắt được lỗi đó.
3. Đụng tiền: kèm kết quả `scripts/test-payments.sh`. Đụng file in: kèm **ảnh file in đã dựng**, không chỉ báo test đạt.
4. Không hạ ngưỡng hay bỏ bước trong `gate.sh` để cho xanh.
5. "Xong" nghĩa là đúng cột "Xong khi", có bằng chứng trong PR.
6. Báo hằng tuần: mã nào xong, mã nào kẹt, đang chờ gì ở chủ dự án.
