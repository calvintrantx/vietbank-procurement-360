# CLAUDE.md: hướng dẫn làm việc với mã nguồn VIETBANK PROCUREMENT 360

Tài liệu này dành cho AI coding assistant và lập trình viên mới. Đọc kèm `PROJECT_STATUS.md` (đang ở đâu) và `docs/` (thiết kế).

Quy tắc tiết kiệm token cho AI agent: @AGENT_RULES.md

## Bối cảnh

- Ứng dụng quản trị Phòng Mua sắm Vietbank, môi trường ngân hàng: **bảo mật và tính đúng đắn ưu tiên hơn tốc độ**.
- Triển khai theo 7 giai đoạn (`docs/05-roadmap.md`). Mỗi giai đoạn phải có code chạy được, tiêu chí nghiệm thu và kết quả test thật.
- Bắt buộc hiển thị "Designed by Calvin Tran" tại Login, Footer, About (`DesignerCredit` trong `frontend/lib/widgets/brand_logo.dart`). **Không xoá.**
- Logo: chữ **VB** trắng trong khung vàng trên nền xanh Blue (Calvin chốt 28/11, không cần logo chính thức). Màu vẫn là giá trị tạm (`BrandLogo`, `BrandColors` trong `frontend/lib/core/theme.dart`). Khi có Brand Guidelines thì chỉ cần thay ở hai chỗ này và trong `assets/brand/`.

## Lệnh thường dùng

```bash
# Backend
cd backend && npm ci
npm run typecheck
npm test                       # cần PostgreSQL; TEST_DATABASE_URL mặc định postgres://vbp:devpass_local_only@localhost:5432/vbp360_test
SKIP_DB_SETUP=true npx vitest run test/unit   # chỉ unit test, không cần DB
TEST_LOG_ERRORS=1 npx vitest run test/api/x.test.ts   # in chi tiết lỗi 500 ra console khi debug test
npm run test:coverage

# Frontend (Flutter 3.50+; Material import từ package:material_ui/material_ui.dart)
cd frontend && flutter analyze && flutter test
flutter build web --release --no-web-resources-cdn [--dart-define=DEMO_MODE=true]

# Stack Docker
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

## Quy tắc bắt buộc

1. **Không hard-code secret.** Mọi secret lấy từ biến môi trường (`backend/src/config.ts`). Không commit `.env`.
2. **Mọi truy vấn phải tham số hoá** qua `SqlParams`. Không nối chuỗi giá trị người dùng vào SQL. Cột sắp xếp phải đi qua whitelist.
3. **Mọi đọc/ghi dữ liệu nghiệp vụ phải kèm điều kiện phạm vi**: `prAccessCond` / `taskAccessCond` trong `backend/src/core/rbac/policy.ts`. Bản ghi ngoài phạm vi trả **404**, không trả 403 (chống IDOR).
4. **Mọi thay đổi dữ liệu phải ghi `writeAudit`** trong **cùng transaction** (`withTx`). Không UPDATE/DELETE `audit_logs` (DB đã chặn bằng trigger).
5. **Quyền mới:** thêm vào `PERMISSIONS` và `ROLES` trong `backend/src/core/rbac/catalog.ts`, rồi sinh lại bảng trong `docs/03-permission-matrix.md`. Admin **không** được có quyền đọc hồ sơ / tài chính / phê duyệt.
6. **Tiền:** lưu `numeric`, API trả chuỗi, so sánh bằng BigInt. Không dùng float cho tiền.
7. **Cập nhật đồng thời:** mọi PATCH / transition trên PR và Task phải gửi `version`.
8. **Migration:** chỉ thêm file mới `NNN_ten.sql`. **Không sửa** file đã phát hành (có checksum).
9. **i18n:** mọi chuỗi giao diện qua `context.tr('key')`. Thêm khoá vào **cả** `vi` và `en` (test sẽ báo lỗi nếu lệch).
10. **Kiểm thử:** thay đổi logic nghiệp vụ hoặc phân quyền phải có test. **Không ghi "Passed" khi test chưa chạy.** Ghi kết quả thật vào `docs/test-reports/`.
11. Font Be Vietnam Pro không có glyph mũi tên / emoji: dùng "›" hoặc icon Material.
12. Cập nhật `CHANGELOG.md` và `PROJECT_STATUS.md` sau mỗi thay đổi đáng kể.
13. **Dashboard / báo cáo:** chỉ số mới khai báo trong `backend/src/modules/analytics/datasets.ts` (kèm định nghĩa, công thức, đơn vị; chỉ số tiền đặt `financial`), dùng lại điều kiện phạm vi của module gốc; không nhận SQL từ client. Sau khi sửa, sinh lại tài liệu: `cd backend && npx tsx scripts/gen-analytics-doc.ts > ../docs/09-dashboards-reporting.md`.
14. **Menu:** menu lấy từ bảng `nav_menus` (API `/navigation`). Màn hình mới phải thêm dòng `nav_menus` bằng migration (dải 050–069 cho luồng tái cấu trúc menu) và route trong `frontend/lib/main.dart`. 8 menu đầu (`is_locked`) không đổi thứ tự. Mục chưa triển khai để `availability = 'PLANNED'` (bị ẩn với người dùng). Icon mới thêm cả vào `NAV_ICONS` (backend) và `frontend/lib/widgets/nav_icons.dart`.

14. **Cấu hình Low-code (Administration Studio):** tham số nghiệp vụ có thể thay đổi nên đặt trong `backend/src/modules/config/` (kind mới thêm vào `CONFIG_KINDS` + hàm `validate*` + test), không hard-code. Không dùng `eval` / `new Function` / regex do người dùng nhập; biểu thức đi qua `expression.ts`. Không thêm hành động Automation thuộc thẩm quyền con người (phê duyệt, thanh toán, cam kết). Sự kiện nghiệp vụ mới phát qua `emit()` để tự vào outbox `domain_events`.

## Cấu trúc backend

```
src/app.ts                buildApp(): plugin bảo mật, authenticate (đọc lại quyền từ DB mỗi request), error handler, route /api/v1
src/core/rbac/catalog.ts  quyền, vai trò, SoD (nguồn sự thật)
src/core/rbac/policy.ts   Principal, can/scopeOf/requirePerm, điều kiện SQL theo phạm vi
src/core/audit.ts         writeAudit (chuỗi hash), verifyAuditChain
src/modules/pr/           workflow.ts (máy trạng thái thuần), approval.ts (matrix, maker-checker), service.ts, routes.ts
src/modules/tasks/        service.ts, routes.ts
src/db/                   pool, migrate, seed (seedReference, seedInitialAdmin, seedDemo)
test/unit, test/api       global-setup.ts tạo lại DB test và nạp dữ liệu demo (mật khẩu Demo@Vbp360!2026, chỉ dùng cho test)
```

## Cấu trúc frontend

```
lib/core/       config (dart-define), api_client (refresh token khi 401 UNAUTHORIZED), app_state, i18n, format, theme
lib/widgets/    app_shell (sidebar/drawer, tìm kiếm toàn cục, footer), brand_logo, common
lib/screens/    splash, login, change_password, dashboard, pr_list/detail/form, task_screens, users_about_screens
lib/main.dart   GoRouter: splash → login → (bắt buộc đổi mật khẩu) → trang chủ theo vai trò
```

## Lưu ý môi trường

- E2E dùng Playwright trên Flutter Web: bật semantics bằng cách click `flt-semantics-placeholder`; nhập liệu bằng click rồi `keyboard.type` (không dùng `fill` trực tiếp).
- API giới hạn 10 lần đăng nhập / phút / IP. Chạy E2E liên tục có thể gặp 429; khởi động lại container `api` để xoá bộ đếm.
- Build image API sau proxy doanh nghiệp: xem `docs/07-deployment.md` mục 5.

## PMO và theo dõi yêu cầu

- Nguồn sự thật cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Không sửa tay file trong `pmo/output/`, `MASTER_EXECUTION_PLAN.md`, `RISK_REGISTER.md`, `PLATFORM_COMPATIBILITY.md`, `pmo/STATUS_SNAPSHOT.md`: sửa CSV rồi chạy `python3 pmo/generate.py`.
- ID: `REQ-<nhóm>-nnn` (Register), `R-nnn` (REQUIREMENTS_MATRIX.csv, ID cũ), `Q-nn` (câu hỏi chờ quyết định), `D-nn` (quyết định đã chốt trong DECISION_LOG), `AT-MN-nn` (acceptance test Menu), `DEF/BLK/RSK/ISS-nnn` (Risk & Issue).
- Khi hoàn thành một yêu cầu: cập nhật Development/Integration/Test Status và Evidence (lệnh test, kết quả thật) trong `requirements.csv`. Chỉ đặt `Verified` khi có kiểm thử thực tế có bằng chứng.
