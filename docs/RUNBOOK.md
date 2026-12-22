# Incident Runbook & Daily Reconciliation (POD Store)

Tài liệu ứng cứu sự cố khẩn cấp và đối soát vận hành cho môi trường Production (`podstore-prod`).

---

## 1. Xử lý 5 tình huống sự cố nóng

### Tình huống 1: Web sập / trả 502 / `uptime-check.sh` báo lỗi
1. Kiểm tra trạng thái container và log mới nhất:
   ```bash
   docker compose -p podstore-prod -f infra/docker-compose.prod.yml ps
   docker compose -p podstore-prod -f infra/docker-compose.prod.yml logs --tail=150 caddy storefront backend-server
   ```
2. Kiểm tra ổ đĩa và RAM (`df -h`, `free -m`, `docker inspect --format '{{.State.OOMKilled}}'`).
3. Nếu sự cố xảy ra ngay sau khi deploy bản mới: quay lui ngay lập tức theo [DEPLOY.md](DEPLOY.md) mục 6:
   ```bash
   bash scripts/deploy.sh rollback --project podstore-prod --compose-file infra/docker-compose.prod.yml --env-file infra/.env.prod
   ```
   *(Lưu ý: nếu bản lỗi có migration không tương thích ngược, bắt buộc khôi phục kèm bản backup trước migration bằng `scripts/restore.sh --switch`).*

### Tình huống 2: Redis đầy RAM hoặc sập (Rate limiter trả HTTP 503)
1. Kiểm tra sức khỏe và bộ nhớ Redis:
   ```bash
   docker compose -p podstore-prod -f infra/docker-compose.prod.yml exec redis redis-cli -a "$REDIS_PASSWORD" info memory
   ```
2. Nếu container `redis` bị dừng: khởi động lại `docker compose -p podstore-prod -f infra/docker-compose.prod.yml up -d redis`.
3. Nếu Redis chạm ngưỡng `maxmemory` (`200mb`): kiểm tra các key đang chiếm dung lượng (`--bigkeys`), xử lý nguyên nhân tồn đọng job/event trước khi tăng `mem_limit` + `maxmemory` trong [docker-compose.prod.yml](../infra/docker-compose.prod.yml).

### Tình huống 3: Merchize API gián đoạn hoặc hết số dư ví
1. **Tạm dừng gửi đơn mới sang nhà in** ngay lập tức (không tắt nhận đơn từ khách, đơn mới sẽ giữ an toàn ở hàng đợi):
   ```bash
   curl -X POST https://<ADMIN_DOMAIN>/admin/fulfil/settings/pause \
     -H "Content-Type: application/json" \
     -d '{"paused": true, "reason": "Merchize API outage or insufficient balance"}'
   ```
   *(Hoặc bấm nút Pause trong `Admin > Fulfilment`).*
2. Kiểm tra các đơn đang ở trạng thái `needs_attention` hoặc `submit_unknown` trong `Admin > Fulfilment`.
3. Nếu nguyên nhân là hết số dư ví Merchize: nạp tiền trên Merchize Portal trước.
4. Đối với các đơn `submit_unknown`: đối chiếu thủ công trên Merchize Portal xem đơn đã được tạo hay chưa **trước khi** bấm `Retry` hoặc `Reroute` để không bao giờ gửi trùng.
5. Khi Merchize ổn định trở lại, mở lại `paused: false`.

### Tình huống 4: Phát hiện file in sai hàng loạt (sai khổ / lệch chữ / sai template)
1. **Dừng ngay lập tức** việc đẩy đơn sang nhà in (`paused: true` như Tình huống 3).
2. Kiểm tra danh sách đơn đang ở trạng thái `scheduled` / `held_for_review` / `submitted` trong `Admin > Fulfilment`.
3. Với các đơn đã gửi Merchize nhưng chưa vào in: gọi hủy ngay trên Merchize Portal hoặc qua nút Cancel trong Admin.
4. Sửa cấu hình `data/templates/*.json` hoặc file PNG gốc, chạy `pnpm catalog:validate --strict`, kiểm tra lại file in dựng ra bằng mắt, rồi mới bỏ tạm dừng.

### Tình huống 5: Nghi ngờ lộ tài khoản Admin hoặc rò rỉ Secret
1. Thu hẹp ngay `ADMIN_ALLOW_IPS` trong `infra/.env.prod` về duy nhất IP VPN / IP văn phòng an toàn và reload Caddy.
2. Đăng nhập Stripe Dashboard, PayPal Developer, Merchize Seller Portal, SMTP và S3 để **thu hồi (revoke) và cấp lại** các API key bị nghi ngờ.
3. Xoay toàn bộ secret trong `infra/.env.prod`: `JWT_SECRET`, `COOKIE_SECRET`, `BFF_AUTH_SECRET`, `REVALIDATE_SECRET`, `REVIEW_TOKEN_SECRET`, và dùng `ASSET_SIGNING_SECRET_PREVIOUS` -> `ASSET_SIGNING_SECRET` để xoay khóa ký link file in mà không làm gãy link đang in.
4. Đổi mật khẩu toàn bộ tài khoản Admin và kiểm tra bảng `fulfil_audit_log` + log Caddy để truy vết hành động bất thường.

---

## 2. Checklist đối soát tài chính hằng ngày (trong tuần Soft-Launch & vận hành)

Thực hiện cuối mỗi ngày (hoặc sáng hôm sau theo giờ US):

1. **Chạy kiểm tra cảnh báo hệ thống:**
   ```bash
   docker compose -p podstore-prod -f infra/docker-compose.prod.yml --env-file infra/.env.prod exec -T backend-worker node /app/scripts/check-problems-alert.mjs --dry-run
   ```
   Xác nhận tất cả 6 chỉ số (`uncaptured_payments`, `unrefunded_canceled_orders`, `failed_post_order_tasks`, `failed_emails`, `orders_needs_attention`, `orders_stalled_at_supplier`) đều bằng `0` (hoặc đã có người xử lý).
2. **Đối chiếu 3 chiều:**
   - **Stripe + PayPal Dashboard:** Tổng số giao dịch `Succeeded` / `Captured`, tổng tiền `Refunded`, số lượng `Dispute` phát sinh trong ngày.
   - **Medusa Admin (`Orders` & `Problems`):** Tổng đơn đã tạo và đã capture khớp 100% số giao dịch ở cổng thanh toán; không có đơn nào mất kết nối giữa tiền và đơn.
   - **Merchize Seller Portal:** Tổng số đơn đã nhận trong ngày khớp số đơn `submitted` / `in_production` trong `Admin > Fulfilment`; không có đơn trùng `external_order_id`.
3. **Kiểm tra sao lưu:** Xem `tail -n 20 /var/backups/podstore/backup.log` xác nhận bản backup mã hóa `.enc` mới nhất đã đẩy lên off-site S3 thành công.
