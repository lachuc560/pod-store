# Bàn giao: hệ thống chạy thế nào

Cập nhật 20/12/2026.

## Đang ở đâu

Phần mã chạy trọn luồng trên máy: xem hàng, cá nhân hoá, giỏ, thanh toán giả lập, thu tiền, dựng file in, chia nhà in, theo dõi đơn, hoàn tiền, đánh giá, hỗ trợ, admin. **Chưa từng chạy với tiền thật, nhà in thật hay máy chủ thật.** Dữ liệu nhà in, giá vốn, thuế, phí ship, khổ in và chữ chính sách đều là số tạm.

Lượt kiểm toàn bộ gần nhất (20/12/2026, máy macOS của dự án) đạt hết: 386 test backend, 185 test giao diện, 23 test bộ cá nhân hoá, 35 test công cụ danh mục, 64 test trình duyệt, 16 test thanh toán giả lập, và bản production chạy thử bằng Docker. Cùng ngày đã dựng lại từ một bản sạch theo README: build, kiểm kiểu và toàn bộ test đơn vị đạt, web và admin mở được. Trên bản sạch đó chưa chạy test trình duyệt và `gate.sh`.

## Cấu trúc

```
apps/backend       Medusa: đơn, sản phẩm, thanh toán, nhà in, thư, admin
  src/modules      pod, fulfil, payment-paypal, reviews, support, pod-shipping, notification-mail, analytics
  src/jobs         việc chạy định kỳ (danh sách trong docs/DEPLOY.md mục 8c)
  src/admin/routes các trang admin tự viết
apps/storefront    Next.js: web cho khách, đồng thời là lớp gọi backend (BFF) ở src/app/api
packages/personalizer  bộ cá nhân hoá: cấu hình, xem trước, tính khung in. Cả hai app dùng chung
packages/tokens    màu, chữ, khoảng cách. Nguồn duy nhất cho giao diện
data/              danh mục, mẫu phôi, thiết kế, nhà in, giá, ship, thuế, chữ trên web
tools/catalog      kiểm và nhập danh mục, công cụ file in
tools/demo         dữ liệu mẫu (is_demo)
infra/             Docker Compose dev và production, Caddy
scripts/           bật tắt, cổng kiểm, triển khai, sao lưu, test thanh toán
```

## Những điều phải biết trước khi sửa

1. **`data/` là nguồn của danh mục.** Sửa file rồi `pnpm catalog:validate` và `pnpm catalog:import:live`. Sửa tay sản phẩm trong admin có thể bị lần nhập sau ghi đè.
2. **Một sản phẩm = một thiết kế trên một mẫu phôi.** Giá, size, khổ in ở mẫu phôi (`data/templates`); hình và ô cá nhân hoá ở thiết kế (`data/designs`).
3. **Tiền.** Thẻ được giữ trước, chỉ thu sau khi đơn đã tạo. PayPal thu lúc tạo đơn. Đơn chỉ sang nhà in khi tiền đã thu. Dòng capture hoặc refund trong Medusa được ghi *trước* khi gọi cổng thanh toán, nên đừng coi có dòng là có tiền: xem `payment.captured_at` và `refund.status = 'succeeded'`.
4. **Sửa gì ở checkout, thu tiền, hoàn tiền, webhook** thì phải chạy `bash scripts/test-payments.sh`.
5. **Production có hai tiến trình** (server, worker). Việc chỉ được xảy ra một lần phải khoá bằng database hoặc Redis, không dùng biến trong bộ nhớ.
6. **Ảnh cá nhân hoá của mỗi đơn được đóng băng** thành snapshot. File in dựng từ snapshot, không từ mẫu hiện tại.
7. **File in** chỉ chứa mặt sản phẩm, không chứa cả ảnh. Khung in khai ở `stage.print_box`, tính trong `packages/personalizer/src/print-spec.ts`. Xem [PRINT-FILES.md](PRINT-FILES.md).
8. **Đơn thiếu dữ liệu in thì bị giữ lại**, không gửi nhà in. Lý do hiện trong Admin > Fulfilment và Problems.
9. **Tên cũ trong mã** như `personalisation`, `colour`, `cancelled` là cố ý, đừng đổi: chúng là khoá dữ liệu. Chữ cho khách dùng chính tả Mỹ.
10. **Production từ chối khởi động** nếu còn dữ liệu mẫu, khoá yếu hoặc số tạm. Đừng bật các cờ `ALLOW_*` để lách.

Quy tắc đầy đủ, kèm các lỗi từng gặp: [AGENTS.md](../AGENTS.md). File này viết cho trợ lý AI nên có chỗ nhắc "Claude" hay "agent"; với người thì quy tắc kỹ thuật vẫn đúng, còn phần chia việc và cấm commit thì bỏ qua. `PLAN.md` và `docs/tasks/` là hồ sơ lúc xây, chỉ để tra cứu.

## Tài liệu khác

- [DEPLOY.md](DEPLOY.md): máy chủ, triển khai, quay lui, sao lưu, khôi phục, danh sách mở bán tự sinh.
- [PRINT-FILES.md](PRINT-FILES.md): cần file in nào và gắn vào web ra sao.

## Không có trong gói

Các file `.env` đang dùng, cơ sở dữ liệu, ảnh khách tải lên thử, log, ảnh chụp màn hình cũ và hồ sơ duyệt. Không cần chúng để chạy: README dựng lại được tất cả từ đầu.
