# Kế hoạch triển khai thực tế: từ bản dev tới vận hành bán thật (POD Store)

Cập nhật: 23/12/2026. Chủ dự án: Minsu.  
Tài liệu tham chiếu gốc: [DEV-PLAN.md](DEV-PLAN.md), [DEPLOY.md](DEPLOY.md), [PRINT-FILES.md](PRINT-FILES.md), [HANDOVER.md](HANDOVER.md), [PLAN.md](../PLAN.md).

**Mục tiêu cuối cùng:** Khách Mỹ đặt hàng và thanh toán tiền thật (Stripe, PayPal) -> tiền được thu an toàn sau khi đơn tồn tại -> dựng file in PNG 300 DPI đúng khổ/vị trí -> đẩy đơn tự động sang Merchize -> khách nhận email và mã vận đơn -> hỗ trợ hủy đơn/hoàn tiền/xử lý dispute -> Admin quản lý danh mục, đơn hàng và cảnh báo lỗi tức thời trên môi trường production an toàn.

**Quy ước ưu tiên:**
- **P0:** Bắt buộc xong trước khi nhận đơn tiền thật.
- **P1:** Nên xong trước khi chạy quảng cáo quy mô lớn.
- **P2:** Triển khai sau khi mở bán ổn định.

---

## 0. Hiện trạng (23/12/2026)

| Nhóm | Đã hoàn tất & đã kiểm chứng | Còn phải làm để bán tiền thật |
|---|---|---|
| **Hạ tầng dev, CI & Gate** | Repo `github.com/lachuc560/pod-store` trên `main`; `ci.yml` + `nightly-gate.yml` chạy trên Ubuntu Linux; Nightly Gate #12 đạt trên commit `46ce743` (`51362581770`, `26m 18s`). | Chuyển repo sang Private (`0.1`); chạy lại Nightly Gate trên commit cuối cùng (`0.3` giữ `[ ]` tới khi Gate xanh trên commit mới nhất). |
| **Thanh toán & Chống gian lận** | Stripe Sandbox `1.1`, `1.2`, `1.5` đạt (đơn `#19` thu `$54.08`, hoàn `$5.00 + $49.08 = $54.08`); PayPal Sandbox `1.3` đạt đủ 4/4 kịch bản (trình duyệt thật `#32`, `#33`, hủy `7XB4853869010810B`, quay lại muộn `402`, đơn treo `PENDING` thật `#132` + E2E full-stack `PENDING -> COMPLETED/DENIED` trong `test-payments.sh` `18/18`) & `1.5` hoàn `#32`; gỡ `payLater` (`1.7`) & ẩn ví số Apple Pay / Google Pay mặc định (`STRIPE_WALLETS_ENABLED=0`); hoàn tất freeship `$75` sau giảm giá đồng bộ banner/giỏ/checkout/backend; giữ đơn `>= $250` (`7.8`), kiểm địa chỉ Mỹ (`7.9`), lọc hoàn tiền Admin (`7.10`). | Webhook HTTPS trên Staging (`1.4`, `1.6`); bật ví số & Radar live (`1.8`, `7.8`). |
| **Nhà in Merchize & Catalog** | `MERCHIZE_UNVERIFIED_COUNT=0` (đối chiếu tài liệu + đọc API thật); `POST /webhooks/merchize` (`2.10`); 138 dòng `merchize.csv` giá vốn thật & hạ ưu tiên `sample-us.csv`; `2.6` dựng lại 4 canvas dọc `3:4`; `check-margins --strict` 0 lỗ; `7.1` nghỉ Tết VN, `7.2` cảnh báo đơn kẹt, `7.5` giữ đơn có từ nhạy cảm/ảnh khách. | Chốt `ACORUS` & `TM40US` với Merchize (`2.2`, `7.4`); đối chiếu file mẫu khổ in/quấn cốc (`2.4`, `2.5`); nạp 48 file PNG 300 DPI (`2.3` còn 37 lỗi `print_art_missing` chờ `2.7`); đặt đơn mẫu vật lý & test lỗi (`2.1`, `2.8`, `2.9`). |
| **Bảo mật, Vận hành, Dữ liệu & Pháp lý** | RBAC chặn mặc định; `customer:erase` + job hằng ngày tự xoá ảnh khách sau 90 ngày giao hàng (`7.6`); `check-problems-alert.mjs`; `RUNBOOK.md` (`4.12`); gỡ `DRAFT:` 6/9 trang; chốt giá bán (`3.1`), ship Mỹ chuẩn `$6.95`, tắt Premium & thị trường ngoài Mỹ, freeship `$75` sau giảm giá (`3.2`), hero & badge quanh năm, `timezone`/`cartReminder`/`holidays`. | 10 mục JSON `"placeholder": true` (1 mục chưa duyệt trong `data/site.json` là `marketingEmail.postalAddress` và 9 mục trong `data/tax.json`), 132 dòng tạm `sample-us.csv`, 3 trang `DRAFT:`, 2 nhà in `dry-run`; toàn bộ mục cần VPS/Domain/S3/SMTP/2FA/khóa live/pháp nhân Mỹ (`Bước 2`, `Bước 5`, `Bước 6`). |

---

## 1. Sơ đồ phụ thuộc thực tế

```text
[Bước 1: Repo private + CI Linux (P0)]
   │
   ├──► [Bước 2: Staging Ubuntu + S3 + SMTP + Admin 2FA + Encrypted Backup + Alerting (P0)]
   │        │
   ├──► [Bước 3: Thanh toán Sandbox & Staging Webhooks / Dispute / Refund (P0)] ◄── cần Bước 2 cho 1.4, 1.8
   │        │
   ├──► [Bước 4a: Chốt Merchize API + Khổ in từng size + CSV giá vốn (2.1–2.6)]
   │        │
   │        ├──► [Bước 4b: Xuất 48 PNG (C) -> Attach (2.7) -> Đặt mẫu thật (2.8–2.9)] ◄── cần Bước 2 (HTTPS + S3)
   │        │
   │        └──► [Bước 5: Giá/Margin + Ship + Thuế Mỹ + 9 trang pháp lý + Brand (P0)] ◄── cần 2.2, 2.3
   │                 │
   ▼                 ▼
[Bước 6: Dựng VPS Production độc lập + Kiểm tra sạch + Đơn tiền thật + Soft-launch 7 ngày (P0)]
   │
   │   === MỐC GO / NO-GO CHẠY QUẢNG CÁO ===
   ▼
[Bước 7: Tối ưu trước khi chạy Ads quy mô lớn (P1)]
   │
   ▼
[Bước 8: Mở rộng sau mở bán (P2)]
```

---

## 2. Danh sách đầu vào Chủ dự án (Minsu) cần giao theo đợt

> **Nguyên tắc chống làm lại:** Không giao designer xuất 48 file PNG (`C`) trước khi có bảng khổ in thật từ Merchize (`B`) và chạy lại `pnpm catalog:print-guide`.

| Đợt giao | Mã | Nội dung cần giao | Mở khóa bước nào |
|---|---|---|---|
| **Đợt 1 (Ngay)** | **A** | Tài khoản & khóa **sandbox** Stripe + PayPal (gửi qua Password Manager, không gửi chat/git). | Bước 3 (`1.1`–`1.6`) |
| **Đợt 1 (Ngay)** | **B** | Tài khoản Merchize Seller: Swagger/API docs, API key, danh mục SKU, giá vốn, khổ in từng size, thời gian sản xuất, `ship_from`. | Bước 4a (`2.1`–`2.6`) |
| **Đợt 1 (Ngay)** | **D** | Chốt 4 mẫu canvas: đổi sang size vuông hay chụp lại ảnh dọc. | Bước 4a (`2.6`) |
| **Đợt 1 (Ngay)** | **E** | Tên thương hiệu thật, logo, bảng màu, tên miền chính + tên miền admin (`shop...` / `admin...`). | Bước 2 (`4.1`, `4.4`) & Bước 5 (`3.6`) |
| **Đợt 1 (Ngay)** | **H** | VPS Ubuntu 24.04 (khuyến nghị **16 GB RAM**, tối thiểu 4 vCPU / 8 GB RAM; tách Staging & Prod), dịch vụ SMTP, 2 bucket S3 riêng tư (media + off-site backup). | Bước 2 (`4.1`–`4.6`) |
| **Đợt 1 (Ngay)** | **I** | Chốt bỏ/hoãn `1.9` (trang nhập khóa thanh toán trong Admin — khuyến nghị bỏ để giữ an toàn). | Bước 3 |
| **Đợt 2 (Sau Bước 4a)** | **C** | 48 file PNG 300 DPI nền trong suốt theo đúng kích thước trong `logs/print-guide/files.csv` mới xuất từ `2.4`–`2.6`. | Bước 4b (`2.7`–`2.8`) |
| **Đợt 3 (Trước Bước 5)** | **F** | Pháp nhân Mỹ, địa chỉ bưu chính thật (bắt buộc theo CAN-SPAM), phương án thuế Mỹ đã có chuyên gia xác nhận. | Bước 5 (`3.3`, `3.4`) |
| **Đợt 3 (Trước Bước 5)** | **G** | Duyệt bảng giá bán, bậc giảm giá, phí ship, ngưỡng freeship `$75` (trước hay sau giảm giá), nội dung 9 trang chính sách, quyết định `payLater` (`1.7`). | Bước 5 (`3.1`, `3.2`, `3.4`, `3.5`) |

---

## 3. Kế hoạch thực hiện chi tiết từng bước

### Bước 1 — Khóa kho mã nguồn & Dựng hàng rào CI Linux (GĐ0 — P0)

- [x] **0.2 (P0 — Local Windows):** Đã cài đặt, migrate DB, seed dữ liệu, build storefront/backend, mở được web (`localhost:58000`) và admin (`localhost:59000/app/catalog`). *(Cần xác nhận lại trên máy dev Linux/WSL sạch khi nhận repo).*
- [ ] **0.1 (P0):** Đã khởi tạo Git repo trên nhánh `main` và đẩy lên `github.com/lachuc560/pod-store` (commit sạch không chứa `.env`/artifacts). *(Chủ dự án xác nhận thêm trên GitHub Settings: chế độ Private, Branch protection cho `main`, Secret scanning).* **Mở lại 22/12:** repo trên GitHub đang public, chủ dự án cần chuyển sang private.
  - *Xong khi:* Clone sang máy/thư mục mới cài được theo [README.md](../README.md); lịch sử git sạch 0 secret.
- [ ] **0.3 (P0):** Chạy `bash scripts/prod-local.sh` rồi `bash scripts/gate.sh` trên Linux/WSL hoặc macOS. *(Đã bổ sung `--add-host` trong [lighthouse.sh](../scripts/lighthouse.sh), [capture-gate-screens.mjs](../scripts/capture-gate-screens.mjs) và [verify-e2e-order-print.mjs](../scripts/verify-e2e-order-print.mjs) vào [nightly-gate.yml](../.github/workflows/nightly-gate.yml); **Nightly Gate #12** (`51362581770`) đã đạt xanh trên commit `46ce743`, giữ `[ ]` tới khi chạy lại trên commit tiếp theo sau khi hoàn tất `1.3`).*
  - *Xong khi:* In `GATE: PASS`, không có bước `SKIPPED` trên commit cuối cùng.
- [x] **0.4 (P0):** Đã đọc [HANDOVER.md](HANDOVER.md), [AGENTS.md](../AGENTS.md), [DEPLOY.md](DEPLOY.md); chạy [verify-e2e-order-print.mjs](../scripts/verify-e2e-order-print.mjs) đặt thành công đơn `#17` (cốc cá nhân hóa `"Minsu Family 2026"`, dựng file `flprint_17_ordli_01MADN87N6MNRQY89X79ZBEJT2_g1_g1.png` kích thước `2550x1050` RGBA) và đơn `#18` (`pine-ridge-classic` hoodie, dựng file `flprint_18_ordli_01MADN8CFA2VP71QHBF2XJ4QDC_g1_g1.png` kích thước `3600x4200` RGBA) trong `logs/fulfil/print/`, kèm payload dry-run JSON trong `logs/fulfil/` và email xác nhận trong `logs/mail/`.
  - *Xong khi:* Có ảnh chụp đơn trong Admin, ảnh file PNG dựng ra, và bảng ước lượng gửi chủ dự án.
- [x] **0.5 (P0 — Nâng từ P1):** Đã dựng CI trên Ubuntu ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) chạy cho mọi PR/push: `pnpm install --frozen-lockfile`, `pnpm typecheck`, unit test kèm Postgres 17 + Redis 7, `pnpm run build`, `pnpm catalog:validate`, `node scripts/check-container-hardening.mjs`, `node scripts/generate-launch-checklist.mjs --check`, `pnpm catalog:check-margins`.
  - *Xong khi:* Lượt chạy trên GitHub Actions xanh 100% trên Linux.
- [x] **0.6 (P0 — Nâng từ P1):** Đã dựng workflow chạy hằng đêm toàn bộ `scripts/gate.sh` trên Ubuntu Linux ([.github/workflows/nightly-gate.yml](../.github/workflows/nightly-gate.yml)).
  - *Xong khi:* Ít nhất 1 lượt xanh hoàn toàn trên GitHub Actions.

### Bước 2 — Dựng hạ tầng Staging Ubuntu, S3, SMTP, Bảo mật & Cảnh báo (GĐ4-Staging — P0)

*Cần **E** và **H**. Hoàn thành bước này để mở khóa webhook staging, test ví số và đặt hàng mẫu Merchize thật.*

- [ ] **4.1 (P0):** Chuẩn bị VPS Staging Ubuntu 24.04 (UFW chỉ mở `22/80/443`, SSH key-only, `fail2ban`, `unattended-upgrades`), chặn Google index staging (`X-Robots-Tag: noindex`), cấu hình `infra/.env.prod` riêng cho staging, chạy `bash scripts/deploy.sh deploy`.
  - *Xong khi:* `scripts/uptime-check.sh --base-url https://<STAGING_DOMAIN>` pass từ mạng ngoài; chứng chỉ TLS hợp lệ; `/admin` trên public host trả `403`.
- [ ] **4.2 (P0):** Thử triển khai bản cập nhật và quay lui (`bash scripts/deploy.sh rollback`) trên Staging khi DB đã có dữ liệu đơn thử.
  - *Xong khi:* Rollback thành công, web/admin hoạt động bình thường, không mất dữ liệu đơn hàng.
- [ ] **4.3 (P0):** Bật S3 riêng tư (`STORAGE_PROVIDER=s3`), bật Bucket Versioning, test upload mockup & PNG 300 DPI từ `/app/catalog`, chạy thử job `reconcile-orphan-uploads` trên S3 thật.
  - *Xong khi:* URL gốc S3 trả `403`; signed URL tải được; job quét file mồ côi chỉ xóa file thừa, giữ nguyên file gắn đơn.
- [ ] **4.4 (P0):** Cấu hình SMTP thật + bản ghi DNS `SPF`, `DKIM`, `DMARC` + hộp thư nhận phản hồi `support@` / `orders@`.
  - *Xong khi:* Thư xác nhận đơn & reset mật khẩu vào Inbox chính của cả Gmail và Outlook với `SPF=PASS`, `DKIM=PASS`, `DMARC=PASS`.
- [ ] **4.5 (P0):** Hoàn thiện bảo mật Admin (rate-limit `/auth/user*` & RBAC đã có trong mã nguồn): khóa `ADMIN_DOMAIN` theo IP tĩnh hoặc VPN (Tailscale/WireGuard), bật 2FA (TOTP / Cloudflare Access / Authelia). **Cập nhật 22/12:** `/admin` chặn mặc định theo vai trò, tài khoản mời sau chưa có quyền cho tới khi được gán vai trò (DEPLOY mục 8). Còn 2FA và IP hoặc VPN trên máy chủ thật.
  - *Xong khi:* IP lạ vào `ADMIN_DOMAIN` trả `403`; đăng nhập sai liên tiếp bị chặn `429`; bắt buộc qua 2FA mới vào được `/app`.
- [ ] **4.6 (P0):** Thiết lập cron backup hằng ngày (`03:15 UTC`) với `BACKUP_ENCRYPTION_KEY_FILE` (AES-256-CBC PBKDF2 trong [backup.sh](../scripts/backup.sh)), đẩy off-site lên `BACKUP_S3_BUCKET`, rồi **khôi phục thử** bằng [restore.sh](../scripts/restore.sh). *(Đã chạy đạt `scripts/test-backup-restore.sh` trên Docker Postgres local ngày 23/12: `BACKUP_RESTORE_TEST: PASS (products=69, daily=14, weekly=8)`, kiểm chứng cả khôi phục thường lẫn `--switch` và tự `paused`; còn dựng cron + bucket S3 thật trên Staging/Prod).*
  - *Xong khi:* File `.enc` trên S3 không đọc được trực tiếp; `restore.sh` giải mã và khôi phục sang DB thử khớp 100% `manifest.json` và tự đặt `submissions_paused = paused`.
- [ ] **4.7 (P0):** Nối nhà cung cấp báo lỗi thật (Sentry / GlitchTip) vào `ErrorReporter`, bật giám sát tài nguyên host (Disk/RAM/CPU/OOM), và cài cron chạy [scripts/check-problems-alert.mjs](../scripts/check-problems-alert.mjs) (đã tạo sẵn) bắn cảnh báo tự động tới `ALERT_WEBHOOK_URL` khi `Admin > Problems` phát sinh mục lỗi. **Cập nhật 22/12:** script cảnh báo thoát lỗi khi không truy vấn được, chạy trong container worker, có thêm mục đơn kẹt ở nhà in. Còn đặt `ALERT_WEBHOOK_URL` và cron trên máy chủ.
  - *Xong khi:* Cố ý tạo 4 loại lỗi (tắt service, exception, payment uncaptured, đơn `needs_attention`) -> người trực nhận tin báo trong `< 5 phút`.
- [ ] **4.9 (P0 — Nâng từ P1):** Chốt thời hạn (TTL) signed link file in phù hợp SLA tải file của Merchize (mặc định 7 ngày trong [signed-assets.ts](../apps/backend/src/modules/fulfil/signed-assets.ts)) và quy trình xoay `ASSET_SIGNING_SECRET` / `ASSET_SIGNING_SECRET_PREVIOUS`.
  - *Xong khi:* Merchize tải được file trong cửa sổ hợp lệ; link hết hạn trả `403`; xoay khóa không làm gãy link đang còn hạn.
- [ ] **4.10-lõi (P0 — Nâng từ P1):** Chạy test dựng đồng thời **5–10 đơn chăn** trên Staging Ubuntu để xác nhận `backend-server` (`1536m`) và `backend-worker` (`3g`) + `largeRenderQueue` không bị OOMKill và web không chậm. **Cập nhật 22/12:** `docker-compose.prod.yml` trước đây để worker 1536m, đã nâng lên `3g` cho khớp mục này. Đo trên Linux: một file chăn lên tới 1,4 đến 1,5 GB, chưa kể Medusa.
  - *Xong khi:* `docker inspect` báo `OOMKilled: false`, 0 đơn lỗi, storefront phản hồi bình thường.

### Bước 3 — Kiểm thử thanh toán trên Sandbox & Staging (GĐ1 — P0)

*Bắt đầu `1.1`–`1.3`, `1.5` ngay khi có **A**; làm `1.4`, `1.6`, `1.8` sau Bước 2.*

- [x] **1.1 (P0):** Đã nạp khóa Sandbox Stripe & PayPal vào `apps/backend/.env` local (git-ignored), đặt `STRIPE_AUTOMATIC_PAYMENT_METHODS=0`, chạy `pnpm --filter backend run seed:checkout` liên kết `[pp_stripe_stripe, pp_paypal_paypal, pp_manual-test_dev]` vào US Region, và xác nhận `/checkout` hiển thị cả Stripe (`test_mode=true`) lẫn PayPal (`test_mode=true`).
  - *Xong khi:* Trang `/checkout` hiển thị cả Stripe và PayPal.
- [x] **1.2 (P0):** Test Stripe Sandbox đủ 5 kịch bản: thẻ thường (`#19`, `manual -> requires_capture -> succeeded`, `$54.08`), thẻ từ chối (`pm_card_chargeDeclined` bị chặn `402`), thẻ cần 3DS (`pm_card_authenticationRequired` -> `requires_action`, chưa xong 3DS bị chặn `402`), đóng tab giữa chừng (`requires_capture` giữ `$0` thu, hủy sạch PI), và bấm đặt 2 lần liên tiếp (cùng `Idempotency-Key` không tạo đơn/thu tiền trùng). **Cập nhật 22/12:** production giờ mặc định `STRIPE_AUTOMATIC_PAYMENT_METHODS=0`, đúng cấu hình đã test. Muốn bật thêm cách trả thì test lại mục này.
  - *Xong khi:* Mỗi kịch bản sinh đúng 1 đơn hoặc 0 đơn; không bao giờ trừ tiền khi không có đơn.
- [x] **1.3 (P0):** Test PayPal Sandbox đủ 4 kịch bản: duyệt thành công, hủy tại PayPal, quay lại trang muộn, thanh toán treo (`PENDING`) rồi chuyển `COMPLETED` hoặc `DENIED`. *(Trên trình duyệt thật ngày 22/12/2026: duyệt thành công `#32` `58K17341HP508074E`/`1J578023231680214` `$21.14` & `#33` `4TD552100A374523B`/`1ET27914D97008251` `$21.14`, hủy `7XB4853869010810B` tạo `0` đơn / `$0`, quay lại muộn & chưa duyệt bị chặn `402`. Ngày 24/12/2026 trên trình duyệt thật với Payment Review: đơn `#132` `order_01MAJW11KZ9J3J8GGR9APBCZBS` / PayPal `4NP24251Y0138564L` / capture `06D43614S91570211` `PENDING_REVIEW` giữ đúng `pending_authorization`, `$0` thu, `0` `fulfil_request`. Do giao diện PayPal Sandbox không cung cấp nút bấm tay Accept/Deny cho `PENDING_REVIEW`, chuyển tiếp `PENDING -> PAYMENT.CAPTURE.COMPLETED` (thu tiền + đẩy `fulfil_request` `scheduled`) và `PENDING -> PAYMENT.CAPTURE.DENIED` (chuyển session `error`, huỷ đơn sạch `$0`, `0` `fulfil_request`) đã kiểm chứng bằng webhook ký RSA-SHA256 thật tới `/webhooks/paypal` + Medusa worker + Postgres trong `scripts/test-payments.sh` `18/18` đạt.)*
  - *Xong khi:* Đơn `PENDING` không vào nhà in; khi `DENIED` đơn bị hủy sạch; khi `COMPLETED` mới thu tiền & đẩy fulfilment.
- [ ] **1.4 (P0):** Đăng ký đủ sự kiện webhook Stripe & PayPal (theo [DEPLOY.md](DEPLOY.md) mục 1.3) trỏ về Staging HTTPS; gửi replay cùng sự kiện tuần tự và song song. *(Đã pass unit/integration `webhooks.spec.ts` `7/7` + `p0-security-and-webhooks.spec.ts` `7/7`, VÀ đã thử webhook sandbox thật ngày 23/12: Stripe CLI `stripe listen` + `events resend` trên `#106` (`evt_3Upjid95QF7MNRsg1kR8GEsu`, `webhook_rows=1`, `capture_rows=1`) và PayPal Sandbox ký X.509 qua đường hầm tạm chỉ `/webhooks/paypal` trên `#33`; còn lặp lại trên URL Staging HTTPS thật khi có **E, H**).*
  - *Xong khi:* Sự kiện lặp trả `200 duplicate` / `409 in_progress`; không tạo đơn lần 2, không capture lần 2; fulfilment chạy nền ở worker.
- [x] **1.5 (P0):** Test hủy đơn & hoàn tiền từ Admin (toàn phần & hoàn một phần nhiều lần) + test khách tự hủy trong cửa sổ 60 phút. *(Stripe Sandbox đã đối chiếu khớp từng cent trên Dashboard/API: đơn `#19` `pi_3UpIDG95QF7MNRsg0vnPLzm2` / `ch_3UpIDG95QF7MNRsg0kDyMRLE` thu `$54.08`, hoàn 1 phần `$5.00` (`re_3UpIDG95QF7MNRsg0g9YkUcM`) + hoàn phần còn lại `$49.08` (`re_3UpIDG95QF7MNRsg0aD4zDv1`) = tổng hoàn `$54.08`; khách tự hủy trong 60 phút qua `/api/orders/cancel` trên `#22` `pi_3UpIN095QF7MNRsg1zdRCfpL` tự động hoàn `$54.08` (`re_3UpIN095QF7MNRsg1VEYNYNw`), và chặn hoàn vượt mức `400`; PayPal Sandbox pass trên `#32`: hoàn 1 phần `$5.00` (`7404928989868114R`), chặn hoàn vượt mức `400`, hoàn nốt `$16.14` (`1K639646CW564213N`) = `$21.14`).*
  - *Xong khi:* Số tiền khớp từng cent giữa Admin và Dashboard Stripe/PayPal; không cho hoàn vượt số tiền đã thu.
- [ ] **1.6 (P0 — Nâng từ P1):** Giả lập webhook Dispute (`charge.dispute.created`, `CUSTOMER.DISPUTE.CREATED`), Out-of-band Refund (`charge.refunded`, `PAYMENT.CAPTURE.REFUNDED`), và Auth hết hạn (`payment_intent.canceled`) về Staging. **Cập nhật 23/12:** đã thử webhook sandbox thật cả Stripe (`#106` hoàn ngoài `$3.00` `re_3Upjid95QF7MNRsg1OY77VmG` -> `needs_attention` + `held_for_review`; `#107` thẻ dispute `pm_card_createDispute` `evt_1Upjj195QF7MNRsg6x4qw4tS` -> `needs_attention` + `held_for_review`, đồng thời sửa lỗi tranh chấp đồng thời trong `workflow.ts` & `payment-alerts.ts` + thêm `payment-alert-race.spec.ts`) lẫn PayPal (`#33` hoàn ngoài `$3.00` `91V279546R6779333` & `CUSTOMER.DISPUTE.CREATED` ký X.509 `WH-4M0448861G563140B-9EX36365822141321`); còn thử lại trên Staging HTTPS thật khi có **E, H**.
  - *Xong khi:* Đơn chưa gửi nhà in tự chuyển `held_for_review` + `needs_attention` và phát cảnh báo ngay.
- [x] **1.7 & 1.8-chốt-nhãn (P0 nếu chưa bật thật):** Đã gỡ `payLater` khỏi `data/site.json`, đổi nhãn Stripe trong [payment-config.ts](../apps/backend/src/lib/payment-config.ts) thành `"Credit or Debit Card"`, và ẩn nút `"Express checkout with Apple Pay / Google Pay"` trên trang sản phẩm ([ProductPageClient.tsx](../apps/storefront/src/components/product/ProductPageClient.tsx) & [route.ts](../apps/backend/src/api/store/pod/products/[handle]/route.ts)) theo mặc định (`STRIPE_WALLETS_ENABLED=0`, giữ nguyên nút PayPal). Đã kiểm đạt `scripts/test-payments.sh`.
  - *Xong khi:* Web không quảng cáo phương thức chưa chạy thật; `bash scripts/test-payments.sh` đạt.

### Bước 4 — Tích hợp nhà in Merchize thật, Khổ in & Đặt mẫu vật lý (GĐ2 — P0)

#### Tiểu chặng 4a: Khóa API & Thông số kỹ thuật từ Merchize (cần **B**, **D**)

- [ ] **2.1 (P0):** Đã đối chiếu toàn bộ 14 mục `UNVERIFIED` trong [merchize-map.ts](../apps/backend/src/modules/fulfil/adapters/merchize-map.ts) với tài liệu API chính thức của Merchize (`https://seller.merchize.com/a/api-documents`, 22/12/2026) và kiểm tra kết nối đọc thật tới `https://bo-group-1-2.merchize.com/duzok6s/bo-api` (`GET /order/external/orders/order-detail` & kéo 1,109 sản phẩm qua `GET /product/catalog`): `MERCHIZE_UNVERIFIED_COUNT === 0`, cập nhật đúng đường dẫn `/order/external/orders/catalog`, `/order-detail`, `/tracking`, `/cancel`, hỗ trợ đa kiện hàng (`shipments_json`), hiện thực hóa `findByIdempotencyKey`, phân loại lỗi `MerchizeApiError`, và toàn bộ test adapter/workflow đều pass. **Mở lại 22/12:** mới đối chiếu tài liệu. Dữ liệu test là số tự đặt, chưa có đơn nào được tạo, huỷ hay nhận webhook thật. Đóng lại cùng 2.8.
  - *Xong khi:* `MERCHIZE_UNVERIFIED_COUNT === 0`; không dùng `MERCHIZE_ALLOW_UNVERIFIED`; unit test snapshot thật pass 100%.
- [ ] **2.2 (P0):** Đã đồng bộ 14 mẫu, 132 biến thể với SKU Merchize qua `pnpm catalog:merchize-sync --write` (`tumbler` `20 oz`/`40 oz`, `canvas` `8x12`/`12x16`/`16x24`, `plaque` `4x6`/`6x9`, `sign` `12 in`/`16 in`, `keychain` `Silver`), **nhưng `ACORUS` (ornament) và `TM40US` (bình 40 oz) còn chờ Merchize xác nhận ở mục `7.4`** (danh sách kho `seller_shipping` trống) nên chưa đánh dấu xong.
  - *Xong khi:* Danh sách hàng mở bán có mã nhà in thật 100% và `ACORUS`, `TM40US` đã được Merchize xác nhận.
- [ ] **2.3 (P0):** Đã thay toàn bộ 138 dòng trong [merchize.csv](../data/suppliers/sources/merchize.csv) bằng SKU thật, giá vốn Tier-1 USD thật, ngày sản xuất thật và `ship_from` thật (`placeholder=false`, `0` dòng tạm) và hạ ưu tiên toàn bộ dòng mẫu `sample-us.csv`; **tuy nhiên `node tools/catalog/validate.mjs --strict` vẫn còn 37 lỗi `print_art_missing` chờ mục `2.7`** nên giữ `[ ]` cho tới khi thoát code `0`.
  - *Xong khi:* `node tools/catalog/validate.mjs --strict` thoát code `0`, 0 cảnh báo nguồn tạm và 0 lỗi `print_art_missing`.
- [ ] **2.4 (P0):** Đã tách `print_area.sizes` theo từng size trong `data/templates/*.json` cho toàn bộ các mẫu có trục `Size` (`missing_per_size=0` theo `pnpm catalog:merchize-audit --strict`). **Cập nhật 23/12:** đã kiểm tra trực tiếp 18 file `.psd` trong 15 thư mục Google Drive của Merchize (`logs/merchize-onboarding/drive-psd-audit.json` & `drive-template-audit.md`): đã cập nhật [blanket.json](../data/templates/blanket.json) theo 3 file `LFBKUS` (`33x43 in @ 150`, `53x63 in @ 150`, `63x83 in @ 120` để không vượt ngưỡng 100 MP), chạy lại `catalog:print-guide` và dựng 3 ảnh PNG mẫu; 13 mẫu còn lại + `LFBKUS 60x80` (120 hay 150 DPI) + `FLEBVN` + các mẫu 2 khung (`ESSKVN` Front+Back, `CSLBVN` & `ACPCVN` Cut+Design) + `CMCCUS` (thiếu link Drive) đã gom vào `logs/owner/hoi-merchize.md` để hỏi Merchize, không tự đoán.
  - *Xong khi:* Kích thước pixel tạo ra khớp 100% bảng của Merchize.
- [ ] **2.5 (P0):** Xác nhận quy ước quấn hình quanh cốc với Merchize (mép quai hay chính giữa) và cập nhật `data/templates/mug.json` / `print-spec.ts` nếu cần.
  - *Xong khi:* Có xác nhận từ tài liệu/kỹ thuật Merchize.
- [x] **2.6 (P0):** Đã dựng lại 4 bộ ảnh mockup dọc 3:4 (`900x1200`, `ratio: 0.75`) cho 4 mẫu canvas trong [keepsake.json](../data/designs/keepsake.json) và render lại 4 ảnh sales preview khớp khung dọc `8x12`/`12x16`/`16x24` (`canvas_mismatches=0` theo `merchize-audit`).
  - *Xong khi:* Ảnh sản phẩm và kích thước canvas cùng tỉ lệ hình học.

#### Tiểu chặng 4b: Xuất hướng dẫn -> Nhận 48 PNG (**C**) -> Đặt mẫu thật (cần Staging Bước 2)

- [ ] **2.7 (P0):** Chạy `pnpm catalog:print-guide` xuất `logs/print-guide/files.csv` chuẩn gửi designer làm **C** (48 PNG). Khi nhận file về: chạy `pnpm catalog:attach-art --from <dir> --write` rồi `pnpm catalog:import:live` (hoặc upload qua `/app/catalog`).
  - *Xong khi:* `pnpm catalog:validate` không còn lỗi `print_art_missing`.
- [ ] **2.8 (P0):** Bật `merchize` sang `mode: "live"` trên Staging, **đặt đơn mẫu thật** cho từng loại hàng mở bán đợt 1 (dùng tên dài nhất + ảnh khách upload thật) và nhận hàng cầm tay.
  - *Xong khi:* Có bộ ảnh chụp **hàng thật đặt cạnh ảnh preview trên web** khớp vị trí/màu/chữ; chủ dự án ký duyệt từng loại.
- [ ] **2.9 (P0):** Test các tình huống lỗi với Merchize: hủy đơn trước/sau cutoff, đổi nhà in (reroute), API trả lỗi 4xx/5xx, timeout mạng lúc gửi (`submit_unknown`), và xác nhận cơ chế nạp ví/thẻ tự trừ trên Merchize.
  - *Xong khi:* Không bao giờ gửi trùng 2 đơn; mọi lỗi hiện rõ trong Admin > Fulfilment & bắn alert.

### Bước 5 — Dữ liệu bán hàng, Biên lợi nhuận, Thuế Mỹ, Pháp lý & Thương hiệu (GĐ3 — P0)

*Làm sau Bước 4a và khi có **E, F, G**.*

- [x] **3.1 (P0):** Chủ dự án đã duyệt bảng giá bán (`ornament 3 in = $14.95`, `pillow 16x16 = $32.95`, `pillow 18x18 = $37.95`, các mẫu còn lại giữ nguyên) và bậc giảm giá số lượng trong `data/pricing.json` (đã gỡ toàn bộ `"placeholder": true`); chạy `pnpm catalog:check-margins --strict --shipping-map logs/merchize-onboarding/merchize-shipping-rates.json` đạt `528/528` kịch bản có lãi `0` lỗ. *(Lưu ý: `ACORUS` & `TM40US` và cước `$0` vẫn chờ Merchize xác nhận thêm ở `7.4`.)*
  - *Xong khi:* Script xác nhận **0 món bán lỗ** ở mọi tổ hợp khuyến mãi; chủ dự án duyệt.
- [x] **3.2 (P0):** Đã chốt bán **chỉ thị trường Mỹ** (`countries: ["US"]`), phí ship Mỹ chuẩn **`$6.95`**, **tắt hoàn toàn gói Premium**, và **freeship từ `$75` tính SAU giảm giá** đồng bộ trên banner, giỏ hàng (`CartSummary`), checkout (`CheckoutSummary` + `promotions/route.ts`) và backend (`quoteStandardShipping` + `PodStandardShippingProviderService`), 0 `placeholder` trong `data/shipping.json`.
  - *Xong khi:* Ngày giao hiển thị trên web khớp SLA thật của Merchize.
- [ ] **3.3 (P0):** Thay bảng thuế tạm `data/tax.json` bằng dịch vụ tính thuế Mỹ (Stripe Tax / TaxJar / Avalara) hoặc bảng đã được chuyên gia thuế Mỹ ký xác nhận.
  - *Xong khi:* Có văn bản xác nhận của người chịu trách nhiệm thuế Mỹ; 0 `placeholder` trong `tax.json`.
- [ ] **3.4 (P0):** Hoàn thiện 9 file còn `DRAFT:` (`data/pages/*.md`, `data/guides/*.md`), ghi rõ điều khoản hàng cá nhân hóa (bảo vệ khi bị dispute), chính sách xóa dữ liệu CCPA/CPRA, và quy trình từ chối/DMCA ảnh vi phạm bản quyền. *(Đã hoàn thiện & gỡ `DRAFT:` cho 6 file: 3 gift guides + `about.md`, `shipping.md`, `returns.md`; đã nâng cấp đầy đủ nội dung CCPA/CPRA & DMCA cho `privacy.md`, `terms.md`, `contact.md` — chỉ giữ thẻ `DRAFT:` cho 3 file đó để chờ tên pháp nhân & địa chỉ bưu chính thật **E, F**).*
  - *Xong khi:* Không còn dòng `DRAFT:` nào trong repo.
- [ ] **3.5 (P0):** Rà soát các mục placeholder trong `data/site.json`: đã duyệt & gỡ `placeholder` khỏi `freeShippingThreshold` (`$75` sau giảm giá), `promo` (`WELCOME10` 10%), `trust`, `returnsPolicy`, `cancellationWindow` (`60` phút), `orderFaqs`, gỡ `payLater`, đổi `seasonal` hero + `badges.seasonal` sang nội dung quanh năm, và gỡ `placeholder` cho `timezone` (`America/Chicago`), `cartReminder`, `holidays` (5 ngày lễ Mỹ 2026-2027). **Còn giữ `"placeholder": true` chưa duyệt (1 mục):** `marketingEmail.postalAddress` (chờ tên pháp nhân & địa chỉ thật **E, F**).
  - *Xong khi:* 0 `"placeholder": true` trong `data/site.json`; mọi câu hứa làm được thật.
- [ ] **3.6 (P0):** Thay thương hiệu thật: tên shop, logo, màu trong [brand.css](../packages/tokens/brand.css), OG image, tiêu đề/chân trang email, hóa đơn; build lại token và kiểm tương phản WCAG.
  - *Xong khi:* Không còn `"POD Store"` trên web/email/hóa đơn; `node packages/tokens/build.mjs` và `node packages/tokens/check-contrast.mjs` pass.

### Bước 6 — Dựng Production độc lập & Mở bán thử bằng tiền thật (GĐ4-Prod + GĐ5 — P0)

*Chỉ bắt đầu khi 100% các mục **P0** ở Bước 1–5 đã hoàn tất.*

- [ ] **4.11 (P0 — Bổ sung):** Dựng **VPS Production riêng biệt** tách hoàn toàn khỏi Staging (bộ secret mới 100%, DB/Redis/S3 bucket riêng, Live keys Stripe/PayPal/Merchize/SMTP, Live Webhooks đủ sự kiện, cron backup mã hóa + alert, kiểm tra `robots.txt` / `sitemap.xml` mở index trên Production trong khi Staging vẫn `noindex`).
  - *Xong khi:* Production chạy độc lập 100%, `scripts/uptime-check.sh` đạt, TLS xanh.
- [x] **4.12 (P0 — Bổ sung):** Đã hoàn thiện **Incident Runbook** ([docs/RUNBOOK.md](RUNBOOK.md) cho 5 tình huống: web sập, Redis đầy/sập, Merchize lỗi/hết ví, file in sai hàng loạt -> pause fulfilment khẩn cấp, lộ khóa/tài khoản admin) và quy trình **đối soát tài chính hằng ngày** (Stripe/PayPal <-> Medusa <-> Merchize).
  - *Xong khi:* Chủ dự án và người trực nắm rõ quy trình phản ứng.
- [ ] **5.1 (P0):** Production khởi động sạch với `DEMO_DATA=0`, `DEMO_CATALOG=0`, tất cả `ALLOW_*=0`, `pnpm demo:status` trả về **0 dòng** trên cả 5 bảng demo.
  - *Xong khi:* Log `[startup-switch]` sạch, backend khởi động không cần cờ lách.
- [ ] **5.2 (P0):** Chạy `node scripts/generate-launch-checklist.mjs --write` và dọn sạch toàn bộ danh sách trong [DEPLOY.md](DEPLOY.md) mục 9.
  - *Xong khi:* Báo **0 mục chặn tự động** và mọi mục thủ công đã ký xác nhận.
- [ ] **5.3 (P0):** Đặt **đơn thật bằng tiền thật** cho **mỗi phương thức thanh toán 1 đơn** và theo dõi tới khi nhận hàng trên tay; đặt thêm 1 đơn rồi test hủy & hoàn tiền thật (cả tự hủy 60 phút và hủy từ Admin).
  - *Xong khi:* Tiền, đơn Merchize, mã vận đơn, email, hàng cầm tay, và biên lai hoàn tiền khớp 100%.
- [ ] **5.4 (P0):** Tự mua hàng trọn luồng (tìm kiếm -> cá nhân hóa + upload ảnh -> giỏ -> thanh toán -> theo dõi đơn) trên **iPhone thật** và **Android thật**; đo lại Lighthouse trên domain thật.
  - *Xong khi:* Không kẹt bước nào trên mobile; hiệu năng đạt ngân sách LCP.
- [ ] **5.5 (P0):** Soft-launch 1 tuần cho nhóm nhỏ người quen; mỗi ngày kiểm `Admin > Problems` và đối soát tiền cuối ngày.
  - *Xong khi:* Trọn 7 ngày không có đơn kẹt vô thừa nhận, 0 lệch tiền đối soát, 0 OOM/5xx chưa xử lý.

> **MỐC QUYẾT ĐỊNH (GO / NO-GO):** Chỉ chạy quảng cáo công khai khi **100% P0 từ Bước 1 đến Bước 6 đã xong** và **đơn thật ở `5.3` đã giao tới tay người nhận**.

### Việc bổ sung sau review 22/12/2026

Chia việc giữa Claude và Antigravity: [T18-work-split.md](tasks/T18-work-split.md).

- [x] **7.1 (P0):** Lịch nghỉ Tết 2027 của xưởng Việt Nam trong ngày giao dự kiến (`workshopClosures` trong `data/site.json`). Đang dùng lịch nghỉ nhà nước 4 đến 10/2, sửa lại khi Merchize báo lịch thật.
- [x] **7.2 (P0):** Cảnh báo đơn đã gửi nhà in mà 4 ngày chưa in, hoặc 14 ngày chưa giao.
- [ ] **7.3 (P0):** Ví Merchize: ai nạp, ngưỡng báo hết tiền.
- [ ] **7.4 (P0):** Xác nhận với Merchize: ornament `ACORUS` và bình `TM40US` có bán cho shop riêng không (danh sách kho `seller_shipping` trống), thuế nhập khẩu hàng từ Việt Nam đã nằm trong giá chưa, áo in DTF hay DTG.
- [x] **7.5 (P0):** Chữ khách nhập có tên thương hiệu (`blocked-terms.txt`) hoặc từ thù ghét (`data/review-terms.txt`), và mọi đơn có ảnh khách, bị giữ lại để người duyệt trong Admin > Fulfilment trước khi in. *(Chủ dự án bổ sung thêm từ vào `review-terms.txt`.)*
- [x] **7.6 (P0):** Đã có lệnh xoá dữ liệu khách theo yêu cầu (`customer:erase`, DEPLOY mục 8) **và** job hằng ngày `cleanup-delivered-order-uploads` ([cleanup-delivered-order-uploads.ts](../apps/backend/src/jobs/cleanup-delivered-order-uploads.ts), `03:30 UTC`) tự xoá ảnh khách tải lên sau **90 ngày** kể từ khi đơn giao thành công (`delivered`) hoặc bị huỷ (`cancelled`), kèm mọi file in làm từ ảnh đó (kho file, ổ đĩa riêng, gói đơn thủ công), giữ nguyên ảnh của đơn chưa giao, đang có dispute, hoặc đang `needs_attention`/`manual_review` (đã kiểm đạt trên Postgres thật).
  - *Xong khi:* `customer:erase` và job tự xoá ảnh sau 90 ngày giao hàng chạy idempotent và có test tự động đạt.
- [ ] **7.7 (P0):** Quy trình hàng lỗi: ai trả lời, ai trả tiền in lại, hạn khiếu nại của Merchize.
- [ ] **7.8 (P0):** Quy tắc Stripe Radar và giữ lại đơn giá trị cao để xem. *(Đã cài ngưỡng giữ đơn giá trị cao mặc định `HIGH_VALUE_ORDER_REVIEW_USD=250` trong `workflow.ts`, đổi được qua `infra/.env.prod`; duyệt từng dòng không mở đơn giá trị cao, phải duyệt cả đơn; + hướng dẫn Stripe Radar Live trong `DEPLOY.md`; còn bật quy tắc trên Stripe Radar Live Dashboard khi mở tài khoản thật.)*
- [x] **7.9 (P1):** Kiểm địa chỉ Mỹ ở checkout. *(Đã chuẩn hóa bang/ZIP 50 bang + DC, đối chiếu đầu số ZIP theo bang, chặn APO/FPO/DPO và số điện thoại/địa chỉ không hợp lệ ở cả storefront lẫn backend `validateContactAddressInput`, kèm test đơn vị ở hai phía. Nhận dấu nháy cong, chữ có dấu, số nhà viết bằng chữ, số máy lẻ và ZIP vượt ranh giới bang `83414`, `73960`.)*
- [x] **7.10 (P1):** Hoàn tiền từ Admin không còn làm đơn bị giữ lại; chỉ khoản hoàn mà hệ thống không tự tạo mới báo động. *(Đã thử thật với cả Stripe Sandbox qua Stripe CLI trên `#106` — hoàn Admin `$5.00` giữ nguyên `scheduled`, không tạo cảnh báo — lẫn PayPal Sandbox webhook ký X.509 trên `#33` — hoàn Admin `$5.00` `WH-6EK67833HJ686430H-0VF039342L305030V` không kích hoạt `[refund]`.)*
- [ ] **7.11 (P0):** Pháp nhân (**F**) phải có trước khi mở tài khoản Stripe thật, chuyển lên Đợt 1.


---

### Bước 7 — Chuẩn bị trước khi chạy Quảng cáo quy mô lớn (P1)

- [ ] **1.8 (P1):** Bật Apple Pay & Google Pay live: thêm `/.well-known/apple-developer-merchantid-domain-association`, xác thực domain trong Stripe Live, test thật trên iPhone (Safari) & Android (Chrome), bật `STRIPE_WALLETS_ENABLED=1` (và `STRIPE_AUTOMATIC_PAYMENT_METHODS=1`) để hiện lại nhãn `"Card, Apple Pay or Google Pay"` và nút express trên trang sản phẩm.
- [x] **1.7 (P1):** Quyết định về trả góp (`payLater`). *(Chủ dự án chốt 24/12: không làm, giữ trạng thái đã gỡ.)*
- [ ] **2.10 (P1):** Tích hợp webhook nhận trạng thái/mã vận đơn từ Merchize (kèm xác thực chữ ký + mở đường dẫn trong [infra/Caddyfile](../infra/Caddyfile)). *(Đã hoàn thiện route `POST /webhooks/merchize` xác thực `merchize-webhook-key`, idempotency claim, xử lý tracking đa kiện/status/lỗi địa chỉ-importer, mở đường dẫn trong `infra/Caddyfile`, pass `merchize-webhook.spec.ts` + HTTP live test local; chờ domain HTTPS thật để đăng ký URL lên Merchize Seller Dashboard).*
- [ ] **2.11 (P1):** Tích hợp nhà in dự phòng thứ 2 cho các sản phẩm bán chạy.
- [ ] **3.7 (P1):** Thu thập ảnh & đánh giá thật từ đơn hàng thật qua email mời đánh giá hậu giao hàng.
- [ ] **4.8 (P1):** Chuyển secret sang Secret Manager, tách quyền theo dịch vụ, thiết lập lịch xoay khóa.
- [ ] **4.10-full & CI Registry (P1):** Đưa bước build Docker image lên CI + Container Registry (VPS production chỉ `docker pull`), và chạy load test 50+ đơn liên tiếp (gồm nhiều đơn chăn) trên Staging.
- [ ] **5.6 (P1):** Khai báo `sitemap.xml` với Google Search Console, kiểm tra rich results Product schema.
- [ ] **6.2-nền (P1 nếu chạy Ads ngay):** Nối Meta/Google Conversions API phía server (CAPI) tôn trọng Consent Banner và đo lại Lighthouse/CSP.

### Bước 8 — Mở rộng sau mở bán (GĐ6 — P2)

- [ ] **6.1 (P2):** Mở dần 24 thiết kế đang để nháp khi đủ file in 300 DPI và SKU nhà in.
- [ ] **6.2 (P2):** Báo cáo doanh thu & ROAS theo kênh quảng cáo.
- [ ] **6.3 (P2):** Mở thị trường Anh (UK), Canada (CA), Úc (AU): Medusa Regions, VAT/GST, phí ship, chính sách riêng từng nước.
- [x] **6.4 (P2):** Xây trang tự thiết kế đầy đủ cho `/create`. *(24/12: chọn sản phẩm, chọn mẫu hoặc ảnh của mình, xem trước và thêm vào giỏ trên cùng một trang. Thêm 5 sản phẩm in ảnh khách trong [photo.json](../data/designs/photo.json), không cần file của designer. Khách chỉnh trong khung có sẵn, không kéo thả tự do. Khổ in vẫn chờ mẫu thật như mọi sản phẩm khác, `2.8`.)*
- [x] **6.5 (P2 + vận hành CVE):** Lập lịch nâng cấp định kỳ Medusa và Next.js (riêng bản vá lỗ hổng bảo mật CVE nghiêm trọng phải xử lý ngay trong vận hành, không chờ P2). *(24/12: [dependabot.yml](../.github/dependabot.yml) mở PR hằng tuần, [dependency-audit.yml](../.github/workflows/dependency-audit.yml) quét hằng ngày, quy trình ở DEPLOY mục 5b. Đã vá 4 lỗ hổng mức cao của `sharp` và `dompurify`. Đã chạy thử workflow `Dependency Audit` trên GitHub đạt xanh — lần #1, run `51535762652`, commit `9798d6d`.)*
- [x] **1.9 (Khuyến nghị bỏ / P2):** Không làm trang nhập khóa thanh toán trong Admin vì rủi ro bảo mật cao; dùng Secret Manager (`4.8`). *(Chủ dự án chốt bỏ 24/12.)*

---

## 4. Quy ước làm việc bắt buộc

1. Mỗi mã việc một nhánh và một PR đặt tên theo mã (ví dụ `2.1-merchize-live-map`, `4.6-encrypted-backup`).
2. Sửa lỗi phải kèm test tự động bắt được lỗi đó.
3. Đụng tiền (`checkout`, `capture`, `refund`, `webhooks`): bắt buộc kèm kết quả `bash scripts/test-payments.sh` đạt.
4. Đụng file in / phôi: bắt buộc kèm **ảnh file in PNG đã dựng**, không chỉ báo test đạt.
5. Không hạ ngưỡng hay bỏ bước trong `scripts/gate.sh`; không bật cờ `ALLOW_*=1` trên Production.
6. Chỉ đánh dấu xong khi đáp ứng đúng cột *Xong khi* và có bằng chứng trong PR.
