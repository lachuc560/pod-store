# Kế hoạch test POD Store

Lập ngày 24/12/2026. Kết quả bên dưới là của bản trên GitHub `122d81d` cộng phần Claude thêm sáng 24/12 (trang `/create`, sửa kiểu chữ, vá `sharp`).

Ký hiệu: **Đạt** là đã chạy và đạt. **Chưa chạy** là chưa có kết quả trên bản này.

## 1. Test tự động

Chạy lại mỗi khi có commit mới. Máy lo hết, không cần bấm tay.

| Mã | Kiểm gì | Lệnh | Kết quả 24/12 (Antigravity) |
|---|---|---|---|
| A1 | Kiểu dữ liệu, danh mục, checklist | `pnpm typecheck`, `pnpm catalog:validate`, `node scripts/generate-launch-checklist.mjs --check` | Đạt (thêm `lint`, `check-container-hardening`, `check-no-prod-down-v`, `check-margins --strict` 528/528) |
| A2 | Backend | `pnpm --filter backend run test` | 438/441 trên Windows (chỉ trượt 3 test OS Windows: `openssl` + 2 `EPERM symlink`); 2 test Docker `12/12` đạt |
| A3 | Giao diện (unit) | `pnpm --filter storefront run test` | Đạt 198/198 |
| A4 | Khung xem trước, công cụ danh mục | `pnpm --filter @pod-store/personalizer run test`, `pnpm --filter @pod-store/catalog-tools run test` | Đạt 24/24 và 41/41 |
| A5 | Khách bấm thật trên trình duyệt | `pnpm --filter storefront run e2e` | `e2e/create-studio.spec.ts` 3/3 đạt (cùng 66/67 bản Claude) |
| A6 | Lỗ hổng bảo mật của thư viện | `pnpm audit --prod --audit-level high` | Đạt, 0 lỗi mức cao/nghiêm trọng |
| A7 | Thanh toán giả lập (thẻ bị từ chối, PayPal treo, hoàn tiền) | `bash scripts/test-payments.sh` | Đạt 18/18 (`8.5m`, sau khi sửa cô lập test `payments.spec.ts`) |
| A8 | Toàn bộ, gồm tốc độ trang | Nightly Gate trên GitHub | Nightly Gate #17 (`51689230250`, `e48dfd5`, `27m 9s`): **Đạt (`success`)**. Nightly Gate #18 (`51705331741`, `4309d1f`): Lighthouse `/` `94`, `/shop/mug` `94`, PDP `98` (`1868ms`, `CLS 0.0`), Storefront E2E `67/67`, UI Check `PASS`; trượt `2/18` `payments.spec.ts` do cô lập test (`429` + rò cờ `/__test/flags`), đã sửa ở `payments.spec.ts`, chờ chạy Nightly Gate #19 |

## 2. Test tay trên máy (làm được ngay)

Mở `http://localhost:58000`. Làm một lần ở máy tính, một lần ở cỡ điện thoại. Mỗi dòng khoảng 2 đến 5 phút.

| Mã | Các bước | Đạt khi | Kết quả 24/12 |
|---|---|---|---|
| T1 | Bấm **Create your own**, chọn **Your Photo Mug**, tải một ảnh dọc, một ảnh ngang | Ảnh hiện trên cốc, không méo. Kéo và phóng to được | Đạt (Desktop `1280x900` & Mobile `390x844`) |
| T2 | Gõ hai dòng chữ dài nhất, đổi 4 kiểu chữ, 3 kiểu khung, màu chữ | Chữ không tràn khỏi sản phẩm. Kiểu chữ đổi thật | Đạt (4 font `/fonts/*.woff2`, 3 khung, 4 màu; Desktop & Mobile) |
| T3 | Tải ảnh rất nhỏ (400 x 400), rồi một file không phải ảnh | Ảnh nhỏ có cảnh báo in mờ. File lạ bị từ chối, có câu báo rõ | Đạt (Desktop & Mobile) |
| T4 | Thêm vào giỏ, sửa lại chữ trong giỏ, đổi số lượng 2, 3, 4 | Hình trong giỏ đúng bản vừa sửa. Giá giảm đúng 5%, 10%, 15% | Đạt (`$19.95` / `$37.90` / `$53.85` / `$67.84`; Desktop & Mobile) |
| T5 | Đặt đơn dưới $75 và trên $75. Thử mã `WELCOME10` cho đơn từ trên $75 xuống dưới $75 | Dưới $75 tính ship $6.95. Đủ $75 sau giảm giá mới miễn phí ship | Đạt (`$38.95` -> `$6.95`; `$76.85` trước mã -> `Free`; `$69.16` sau `WELCOME10` -> `$6.95`; Desktop & Mobile) |
| T6 | Gõ sai mã bưu chính, gõ địa chỉ ngoài nước Mỹ | Bị chặn, có câu báo rõ | Đạt (sai ZIP/bang, SĐT ngoài Mỹ, APO, `GB` `400`; Desktop & Mobile) |
| T7 | Trả bằng thẻ thử Stripe thành công, thẻ bị từ chối, thẻ cần 3D Secure | Chỉ thẻ thành công tạo đơn. Thẻ hỏng không trừ tiền | Đạt trên Stripe Sandbox (`4000...0002` từ chối, `4000...3184` trượt 3DS, `4242...` tạo `#178` + email) |
| T8 | Trả bằng PayPal Sandbox, một lần duyệt, một lần bấm huỷ | Duyệt thì có đơn. Huỷ thì giỏ còn nguyên | Đạt trên `e48dfd5`: chuyển đúng `sandbox.paypal.com/checkoutnow` & `/checkout?paypal=cancel` giữ nguyên giỏ (đã test bấm tay duyệt/huỷ/treo trên `#32`, `#33`, `7XB4853869010810B`, `#132` + `test-payments.sh` `18/18`) |
| T9 | Vào Admin, mở đơn có ảnh khách | Đơn bị giữ chờ duyệt ảnh. Duyệt xong mới gửi nhà in | Đạt (`#178`: `held_for_review` -> duyệt Admin -> `submitted` + dựng file in) |
| T10 | Mở file in của đơn đó, so với hình khách đã xem | Ảnh, khung, chữ và kiểu chữ giống nhau | Đạt (đối chiếu ảnh web & `flprint_178_ordli_01MAKJXVMNR8H3FFMZDRPGDVRP_g1_g1.png`: khớp ảnh, khung tim, chữ, font `Great Vibes`, màu Navy) |
| T11 | Khách tự huỷ trong 60 phút, Admin hoàn một phần rồi hoàn hết | Đúng số tiền, đúng trạng thái, khách có email | Đạt trên Stripe Sandbox (`#180` tự huỷ hoàn `9074/9074` cents + email huỷ; `#178` Admin hoàn `$5.00` + `$23.58` = `2858/2858` cents) |
| T12 | Tra đơn bằng số đơn và email, thử một email sai | Email đúng thì thấy đơn, sai thì không thấy gì | Đạt (`#178`: email sai báo lỗi, email đúng hiện đơn; Desktop & Mobile) |

## 3. Test chờ máy chủ thử (VPS)

| Mã | Kiểm gì | Mã kế hoạch |
|---|---|---|
| S1 | Triển khai, cập nhật rồi quay lui khi đã có đơn | `4.1`, `4.2` |
| S2 | Ảnh và file in lưu trên S3, đường dẫn hết hạn đúng giờ | `4.3`, `4.9` |
| S3 | Email thật vào hộp thư chính của Gmail, Outlook, Yahoo | `4.4` |
| S4 | Sao lưu rồi khôi phục từ bản để ngoài máy chủ | `4.6` |
| S5 | Webhook Stripe, PayPal gửi tới địa chỉ thật, gửi lặp hai lần | `1.4`, `1.6` |
| S6 | 5 đến 10 đơn chăn cùng lúc, web không chậm, không hết bộ nhớ | `4.10` |
| S7 | Cố ý gây lỗi, xem cảnh báo có tới không | `4.7` |

## 4. Test chờ Merchize

| Mã | Kiểm gì | Mã kế hoạch |
|---|---|---|
| M1 | Đặt mẫu thật từng loại, dùng tên dài nhất và ảnh thật. Đo khổ in, vị trí, màu | `2.4`, `2.5`, `2.8` |
| M2 | Huỷ trước và sau hạn, API báo lỗi, mất mạng lúc gửi: không đặt trùng, không mất đơn | `2.9` |
| M3 | Mã vận đơn về web, khách có email | `2.10` |

## 5. Test trước ngày mở bán

| Mã | Kiểm gì | Mã kế hoạch |
|---|---|---|
| L1 | Không còn dữ liệu mẫu, không còn mục `DRAFT:` hay `placeholder` | `5.1`, `5.2` |
| L2 | Mỗi cách trả tiền một đơn thật, theo tới lúc nhận hàng. Thêm một đơn để huỷ và hoàn tiền | `5.3` |
| L3 | Mua trọn luồng trên iPhone thật và Android thật | `5.4` |
| L4 | Bán thử một tuần cho người quen, đối soát tiền mỗi ngày | `5.5` |

## Khi nào được mở bán

- Mục 1 và 2 đạt hết trên đúng commit sẽ đưa lên.
- Mục 3, 4 và L1 đến L3 đạt hết.
- Không còn lỗi mức **chặn** hoặc **nặng**.

## Ghi lỗi thế nào

Mỗi lỗi một dòng trong `docs/tasks/T18-work-split.md`: mã test, máy đang dùng, các bước, thấy gì, đúng ra phải thế nào, kèm ảnh chụp.

- **Chặn:** mất tiền, sai tiền, lộ thông tin khách, in sai, không đặt được đơn. Dừng lại sửa ngay.
- **Nặng:** khách vẫn mua được nhưng phải làm lại hoặc hiểu sai. Sửa trước khi mở bán.
- **Nhẹ:** lệch hình, sai chữ nhỏ. Gom lại sửa sau.
