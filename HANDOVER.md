# HANDOVER

Cập nhật 27/11/2026. Đọc theo thứ tự: CLAUDE.md, MASTER_REQUIREMENTS.md, PROJECT_STATUS.md, DEVELOPMENT_BACKLOG.md, ISSUE_REGISTER.md, TEST_REPORT.md.

## Trạng thái

v0.2 đang phát triển, mức **Development In Progress** (chưa Release Candidate). Backend 206/206 test; Flutter 17/17 test, analyze sạch, build web thành công; màn hình Kế hoạch / TTMS / Hợp đồng / Gói mua sắm đã xem trên trình duyệt (chỉ đọc) với 3 vai trò.

## Việc kế tiếp (theo thứ tự)

1. WP-A: test trình duyệt luồng ghi (lập TTMS theo gói, tạo hợp đồng, thanh toán, bật/tắt gói) + CSV, lọc, builder, tối, hẹp.
2. WP-B: Vendor (UI + test), RFQ, tài liệu, nghiệm thu (đã xong: bàn giao, tạm dừng SLA), matrix, cấp quyền hồ sơ, MFA (đã xong: audit, thêm/sửa/khoá người dùng).
3. WP-C RFQ/RFP; WP-D tài liệu; WP-E Docker + backup + script bộ cài; WP-F bảo mật/tải.
4. Hỏi Calvin (chưa trả lời): dashboard theo "Loại gói"; tài khoản demo SUPER_ADMIN; bắt buộc MFA cho SUPER_ADMIN.

## Cập nhật 28/11 (CR của Calvin)

- Đã làm: stamp + phiếu trình ký PDF cho PR; Approval Matrix 5 cấp cấu hình + Maker-Checker (backend, UI, test). Còn thiếu: phiếu trình ký cho TTMS / hợp đồng, test widget cho stamp, áp dụng cấu hình tương tự cho `approval_rules` của TTMS.
- Đã làm thêm (28/11): Nhà cung cấp (thẩm định, scorecard, danh sách đen, UI); RFQ/RFP (mời NCC, báo giá, so sánh, chọn NCC Maker-Checker, TTMS từ RFQ, UI). Migration mới 010, 011, 012: Docker E2E chưa chạy lại.
- Việc kế tiếp: WP-D tài liệu (watermark, redaction, link hạn, quét mã độc) và giao hàng / nghiệm thu; MFA UI, cấp quyền hồ sơ; Docker E2E với migration 003–012; backup/restore; hiệu năng / bảo mật.
- Calvin đã cài Git trên máy Windows; đang chờ Calvin tạo repo GitHub để đẩy mã và để thread khác build bộ cài.

## Lệnh môi trường cục bộ (không có Docker)

```bash
# Postgres (dừng định kỳ): 
su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pgdata -l /tmp/pg.log start"
# Seed DB phát triển
cd backend && DATABASE_URL=postgres://vbp:devpass_local_only@localhost:5432/vbp_ui \
  SEED_DEMO_PASSWORD='Demo@Vbp360!2026' JWT_SECRET=<>=32 ký tự> npx tsx src/db/seed-cli.ts --demo
# API cổng 8099 (PORT=8099 LOGIN_RATE_LIMIT_PER_MIN=1000 CORS_ORIGINS=http://localhost:8098), rồi: npx tsx src/server.ts
# Web: /opt/sdk/flutter/bin/flutter build web --release --no-web-resources-cdn --dart-define=API_BASE_URL=http://localhost:8099/api/v1
#      python3 -m http.server 8098 trong frontend/build/web
```
Flutter: `/opt/sdk/flutter/bin/flutter`. Dữ liệu demo: mật khẩu `Demo@Vbp360!2026` (chỉ dev/test).

## Bẫy đã gặp

- `seedReference` chỉ cấp quyền mới cho vai trò hiện có: DB cũ phải được cấp quyền thủ công/migration khi nâng cấp.
- i18n: thêm khoá vào cả `vi` và `en`; test kiểm tra khớp.
- Migration đã phát hành không được sửa (checksum).
- Testing Flutter: không dùng hai `pumpScreen` liên tiếp trong cùng test mà không reset cây widget.

## Git

Thư mục chưa là repo Git ban đầu; đã khởi tạo repo cục bộ để làm checkpoint (xem commit đầu). Chưa có remote.
