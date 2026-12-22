# POD Store

Web bán hàng in theo yêu cầu, tự vận hành. Medusa 2.23 (backend + admin) và Next.js 16.4 (giao diện khách).

Đọc theo thứ tự: file này, [docs/HANDOVER.md](docs/HANDOVER.md) (hệ thống chạy thế nào), [docs/EXECUTION-PLAN.md](docs/EXECUTION-PLAN.md) (việc cần làm).

## Cần có

- Node.js 26 (`.nvmrc`), pnpm 11, Docker có Compose v2, Python 3, `curl`, `lsof`
- Máy đã dùng để phát triển: macOS. Bản production chạy trên Ubuntu 24.04 bằng Docker.

## Cài lần đầu

Gói bàn giao chưa có git. Tạo repo trước, vì cổng kiểm và script triển khai đều cần git:

```bash
git init -b main && git add -A && git commit -m "Import POD Store"
```

Cấu hình cho máy dev (giá trị mẫu dùng được ngay, không cần khoá thật):

```bash
cp infra/.env.example infra/.env
cp apps/backend/.env.example apps/backend/.env
```

Cài thư viện và dựng hai gói dùng chung. Thiếu bước dựng này thì lệnh tạo cơ sở dữ liệu sẽ lỗi:

```bash
pnpm install --frozen-lockfile
node packages/tokens/build.mjs
pnpm --filter @pod-store/personalizer run build
```

Bật Postgres, Redis, Meilisearch:

```bash
docker compose -f infra/docker-compose.yml up -d --wait
```

Tạo bảng và dữ liệu. Chạy lại nhiều lần không bị trùng. `seed:base` tự ghi `apps/storefront/.env.local`:

```bash
pnpm --filter backend run db:migrate
pnpm --filter backend run seed:admin
pnpm --filter backend run seed:base
pnpm catalog:import:live
pnpm --filter backend run search:reindex
pnpm demo:seed
```

Dựng giao diện rồi bật web:

```bash
pnpm run build
bash scripts/dev-up.sh
```

| Địa chỉ | Là gì |
|---|---|
| http://localhost:58000 | Web cho khách |
| http://localhost:59000/app | Admin. Tài khoản dev nằm trong `apps/backend/.env` |

Tắt web (Docker vẫn chạy): `bash scripts/dev-down.sh`

Giao diện chạy bằng bản build: sửa code giao diện xong phải `pnpm --filter storefront run build` rồi `bash scripts/dev-up.sh`. Muốn tự cập nhật khi sửa thì xoá `apps/storefront/.next` trước khi bật, script sẽ chạy chế độ dev.

## Kiểm tra

```bash
pnpm --filter storefront exec playwright install chromium
```

Cổng kiểm đòi có log của bản production thử, nên chạy nó một lần trước:

```bash
mkdir -p logs && bash scripts/prod-local.sh > logs/prod-local.log 2>&1
```

```bash
bash scripts/prod-local.sh down
```

```bash
bash scripts/gate.sh
```

Phải in `GATE: PASS`. Mất khoảng 15 đến 20 phút. Máy đang quá tải thì test trình duyệt và Lighthouse có thể hết giờ chờ; xem log trong `logs/gate-*.log` trước khi kết luận là lỗi.
