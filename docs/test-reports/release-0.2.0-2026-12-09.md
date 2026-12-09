# Test report: bản bàn giao v0.2.0 (09/12/2026)

Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1, Playwright Chromium headless. Nhánh `release/v0.2.0-handover` tách từ `main` 890ee74. DB E2E `vbp_e2e` tạo mới (migrate 001–062 + 017, seed demo). API cổng 8099, web build release cổng 8098.

## 1. Baseline trên `main` trước khi sửa

| Hạng mục | Kết quả |
|---|---|
| Backend `npm run typecheck && npx vitest run` | sạch; **447/447 đạt** (50 file) |

## 2. Sau khi sửa DEF-002 / DEF-003

| Hạng mục | Kết quả |
|---|---|
| Backend typecheck + vitest | sạch; **452/452 đạt** (lượt đầu 435/447: 12 test TTMS cũ còn kỳ vọng bước Trưởng nhóm và một lỗi kiểu tham số SQL `$5`, đã sửa; thêm 5 test mới) |
| Flutter `flutter analyze` | không lỗi |
| Flutter `flutter test` | **133/133 đạt** |
| Flutter `build web --release` | thành công |
| E2E `acceptance-mn8.mjs` (5 mục) | lượt 1: 14/15 ở mục TTMS (kiểm tra cuối còn kỳ vọng TEAM_LEAD › MANAGER, đã sửa script). Toàn bộ lượt 2: 58/59 (mục preview "Không thấy hàng hop-dong-da-ky-….pdf", lỗi chập chờn đã ghi nhận 06/12); toàn bộ lượt 3: **59/59**; mục preview chạy riêng 9/9 |
| E2E `smoke.mjs` | **18/18** (lượt đầu 17/18 do tôi đặt sai biến `E2E_PSQL` thiếu `-c`, không phải lỗi sản phẩm) |
| E2E `packages-mn5a.mjs` | **34/34** |
| E2E `contracts-cashflow-mn5b.mjs` | **40/40** |

Test mới:
- `test/unit/approval.test.ts`: chọn cấp TTMS từ ma trận (dải ≤ ngưỡng, loại PR riêng chỉ khi mọi dòng cùng loại, bỏ cấp HĐQLMS khi trình HĐQLMS, giữ tên cấp và người chỉ định, không có dải thì từ chối).
- `test/api/ttms-contract.test.ts`: luồng duyệt theo ma trận (Manager › Director; ≤ 100 triệu một cấp; > 1 tỷ: Manager › Director › 5 ghế), `PUT /master/approval-rules` = 410, phiếu trình ký TTMS (PDF, 401 không token, 404 ngoài phạm vi, audit).

## 3. Chưa chạy lần này

- 10 script E2E còn lại (menu-restructure, form-layout, dynamic-form, admin-studio, ai-copilot, planning-pr-mn23, sourcing-mn4, vendors-documents-mn6, vendors-governance-mn6b, dashboards-mn7): không đụng phần đã sửa; kết quả gần nhất 06/12 đạt (`main-regression-2026-12-06.md`).
- `lan-smoke.mjs`, bộ cài Windows / APK trên thiết bị thật: xem PROJECT_STATUS mục bàn giao.
