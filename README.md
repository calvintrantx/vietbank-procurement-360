# VIETBANK PROCUREMENT 360

Ứng dụng quản trị Phòng Mua sắm Vietbank: PR/TTNS, quy trình mua sắm, phê duyệt theo Approval Matrix, công việc / KPI, nhà cung cấp, hợp đồng và báo cáo.

**Designed by Calvin Tran**

> Phiên bản **0.1.0**: Giai đoạn 1 (Kiến trúc) và lõi Giai đoạn 2 (RBAC, PR, Task). Dữ liệu là **giả lập**.
> Logo và màu sắc hiện là **bản tạm (placeholder)**, chờ logo chính thức và Brand Guidelines của Vietbank.
> Tình trạng chi tiết, hạng mục chưa làm và chưa kiểm thử: xem [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Thành phần

| Thư mục | Nội dung |
|---|---|
| `backend/` | REST API: Node.js 22, TypeScript, Fastify, PostgreSQL, migration, seed, test |
| `frontend/` | Ứng dụng Flutter (Web đã build; Windows/Android/iOS cùng mã nguồn) |
| `deploy/` | Docker Compose, nginx, Dockerfile bản Web, mẫu `.env` |
| `e2e/` | Kiểm thử end-to-end bằng Playwright |
| `docs/` | Kiến trúc, ERD, ma trận phân quyền, quy trình, lộ trình, API, triển khai, báo cáo test, ảnh chụp màn hình |

## Chạy thử nhanh

```bash
cp deploy/.env.example deploy/.env          # điền POSTGRES_PASSWORD, JWT_SECRET, DATA_ENCRYPTION_KEY
(cd frontend && flutter build web --release --no-web-resources-cdn --dart-define=DEMO_MODE=true)
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm \
  -e NODE_ENV=development -e SEED_DEMO_PASSWORD='<mật khẩu demo>' api node dist/db/seed-cli.js --demo
# Mở http://localhost:8088, đăng nhập: manager / <mật khẩu demo>
```

Chi tiết: [docs/07-deployment.md](docs/07-deployment.md).

## Phát triển và kiểm thử

```bash
# Backend: cần PostgreSQL. Test tự tạo lại DB vbp360_test.
cd backend && npm ci
TEST_DATABASE_URL=postgres://<user>:<pass>@localhost:5432/vbp360_test npm test
npm run test:coverage

# Frontend
cd frontend && flutter pub get && flutter analyze && flutter test

# E2E (stack Docker đang chạy, đã nạp dữ liệu demo)
DEMO_PASSWORD='<mật khẩu demo>' BASE_URL=http://localhost:8088 node e2e/smoke.mjs
```

## Tài liệu

1. [Kiến trúc](docs/01-architecture.md)
2. [ERD](docs/02-erd.md)
3. [Ma trận phân quyền](docs/03-permission-matrix.md)
4. [Quy trình nghiệp vụ](docs/04-workflow.md)
5. [Lộ trình](docs/05-roadmap.md)
6. [API](docs/06-api.md)
7. [Triển khai](docs/07-deployment.md)
8. [Báo cáo kiểm thử](docs/test-reports/phase1.md)

Nhật ký thay đổi: [CHANGELOG.md](CHANGELOG.md). Hướng dẫn cho AI/lập trình viên: [CLAUDE.md](CLAUDE.md).

## Giấy phép thành phần bên thứ ba

Font Be Vietnam Pro theo SIL Open Font License 1.1 (`frontend/assets/fonts/OFL.txt`).
