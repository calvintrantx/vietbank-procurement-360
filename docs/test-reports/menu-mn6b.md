# Test report: Phase MN-6b (Due Diligence có nguồn / xác minh, Scorecard cấu hình, 6 trạng thái NCC)

Ngày chạy: 06/12/2026, nhánh `feature/menu-mn6b-vendor-dd` (tách từ `feature/menu-mn6-vendor`). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1, Playwright Chromium headless (1440 x 1000).

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **421/421 đạt** (47 file). Lượt đầu: 390 test đạt nhưng 2 file (`test/unit/finance.test.ts`, `test/api/analytics.test.ts`) không nạp được do vòng import (xem dưới); sửa rồi chạy lại 2 file 31/31, sau đó chạy lại toàn bộ 421/421 |
| API test mới | `npx vitest run test/api/vendors-mn6b.test.ts` | **4/4 đạt**. Lượt đầu lỗi `OPEN_VERSION_EXISTS` trong test Scorecard (tạo bản nháp thứ hai khi bản nháp sai còn mở); sửa test: sửa bản nháp bằng `PUT /config/versions/:id` |
| Test cũ cập nhật | `vendors.test.ts` (đổi trạng thái qua đề nghị + duyệt, audit `vendor.status_changed`), `navigation-org.test.ts` (3 route mới) | đạt trong lượt toàn bộ |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **123/123 đạt**. Lượt đầu đỏ 1 test cũ `screens_test.dart` (Vendors: thân Scorecard kiểu cũ); cập nhật test theo bộ tiêu chí cấu hình rồi chạy lại 123/123 |
| Widget test mới | `flutter test test/vendor_mn6b_test.dart` | **10/10 đạt**. Lượt đầu đỏ 1 test, phát hiện lỗi thật (xem dưới). Fixture `test/fixtures/mn6b_*.json` ghi từ API thật: `cd backend && DUMP_FIXTURES=$PWD/../frontend/test/fixtures npx vitest run test/api/vendors-mn6b.test.ts` |
| E2E MN-6b | `cd backend && npx tsx ../e2e/vendors-governance-mn6b.mjs` | **29/29 đạt**. Lượt đầu dừng ở bước tự xác minh: script bấm nhầm nút "Không xác minh được" (khớp chuỗi con "Xác minh"); sửa script khớp chính xác, chạy lại 29/29 (lượt cuối sau khi siết kiểm tra nút của người đề nghị) |
| E2E MN-6 (hồi quy) | `cd backend && npx tsx ../e2e/vendors-documents-mn6.mjs` | **32/32 đạt**. Lượt đầu dừng: lỗi 400 trong chi tiết NCC nay hiện bằng hộp thoại (thay đổi có chủ ý của MN-6b) nên script phải đóng hộp thoại trước khi thao tác tiếp; cập nhật script, chạy lại 32/32 |

## Lỗi phát hiện và đã sửa
- **Vòng import làm 2 file test không nạp được:** `contracts/service.ts › vendors/governance.ts › app.ts › contracts/routes.ts` khiến `RENEWAL_DECISIONS` chưa khởi tạo khi nạp. Đã tách danh sách trạng thái và `vendorCanTransact` sang module thuần `backend/src/modules/vendors/status.ts` (không import gì); TTMS, hợp đồng, RFQ dùng module này.
- **Form chấm Scorecard không mở:** trình xử lý nút dùng `context.lang` (lắng nghe Provider) bên ngoài cây widget, Flutter báo lỗi và form không hiện. Widget test phát hiện; đã đọc ngôn ngữ không lắng nghe (`vendor_mn6b_screens.dart`).
- **Lỗi trong chi tiết NCC bị che:** snackbar nằm sau lớp phủ hộp thoại chi tiết NCC. Đã hiện lý do trong hộp thoại (`mn6b-error`) cho mọi thao tác trong chi tiết NCC; E2E kiểm tra lý do `SELF_VERIFICATION` hiện ngay.

## Acceptance test / yêu cầu có bằng chứng

| Mã | Nội dung | Bằng chứng |
|---|---|---|
| REQ-MN-044 | Due Diligence có nguồn / ngày, xác minh độc lập, AI chỉ hỗ trợ | API test: mục mới `UNVERIFIED`; người nhập tự xác minh › `409 SELF_VERIFICATION`; thiếu ngày nguồn › `422 SOURCE_REQUIRED`; từ chối cần lý do; xử lý lần hai › `ALREADY_VERIFIED`; ghi thẳng DB `verified_by = checked_by` bị CHECK `vendor_dd_sod` chặn; danh sách lọc trạng thái / sắp hết hạn, không trả `checked_by`. E2E: Quản trị Mua sắm thêm DD có nguồn qua giao diện (201, Chưa xác minh); tự xác minh bị chặn 409, lý do hiện trong hộp thoại; Trưởng phòng xác minh mục thiếu ngày nguồn bị 422, xác minh mục đủ nguồn 200 VERIFIED; DB: người xác minh khác người nhập, ghi chú lưu |
| REQ-MN-045 (Scorecard) | Tiêu chí / trọng số cấu hình, điểm cũ giữ nguyên | API test: bản nháp VENDOR_SCORECARD sai (tổng trọng số khác 100) không trình được; sửa, admin trình, Trưởng phòng kiểm tra, Giám đốc phê duyệt; chấm theo 3 tiêu chí mới ra `86.00`, `config_version` 1; thiếu tiêu chí › `SCORES_MISMATCH`, kỳ ngoài loại cho phép › `PERIOD_NOT_ALLOWED`, vai trò ngoài danh sách › `EVALUATOR_NOT_ALLOWED`; điểm cũ (5 tiêu chí mặc định) giữ ảnh chụp 30/25/20/15/10. Widget: form chấm điểm hiện tiêu chí Studio kèm trọng số, gửi `scores` số nguyên. E2E: form nêu bộ tiêu chí đang dùng (Mặc định trên DB E2E), chấm 3 mọi tiêu chí = `60.00`, lưu đủ dòng tiêu chí; danh sách Scorecard hiện bộ tiêu chí và điểm |
| REQ-MN-045 (trạng thái) | 6 trạng thái, đổi qua đề nghị + phê duyệt, chặn giao dịch | API test: PATCH đổi trạng thái › `409 STATUS_APPROVAL_REQUIRED`; người không có `vendor.status_approve` › 403; người duyệt = người đề nghị › `SELF_APPROVAL` (và CHECK DB); trạng thái đổi sau khi đề nghị › `STATUS_CHANGED`; CONDITIONAL vẫn tạo HĐ được, RESTRICTED › `VENDOR_NOT_ACTIVE`. E2E: đề nghị Tạm ngừng qua giao diện (201), trạng thái chưa đổi khi chưa duyệt, người đề nghị chỉ thấy "Huỷ đề nghị"; Trưởng phòng duyệt trong hàng chờ (200), NCC chuyển SUSPENDED kèm lý do, version 2, có audit `vendor.status_changed`; tạo PO cho NCC Tạm ngừng › 422 `VENDOR_NOT_ACTIVE`; chuyên viên không đề nghị được (403), đọc chi tiết thấy `can_transact = false` |

## Nội dung kiểm thử khác
- Widget `vendor_mn6b_test.dart` (10): thân Scorecard / DD; chi tiết NCC (thẻ trạng thái, điểm theo ảnh chụp tiêu chí, form theo cấu hình Studio); đề nghị đổi trạng thái (menu không có trạng thái hiện tại, lỗi 409 hiện trong hộp thoại, không còn PATCH); thẻ chờ duyệt cho người duyệt (từ chối cần lý do) và cho người đề nghị (chỉ Huỷ); cảnh báo NCC không được giao dịch; danh sách DD (nguồn, xác minh chỉ với mục chưa xác minh, lọc); DD chỉ đọc khi không có `vendor.manage`; danh sách Scorecard (cấu hình, lọc kỳ viết hoa); hàng chờ đổi trạng thái (mặc định Chờ duyệt, duyệt, bỏ lọc).
- Menu: M08_DD (`/vendors/due-diligence`), M08_PERFORMANCE (`/vendors/scorecards`), M08_STATUS (`/vendors/status-requests`); E2E đối chiếu `/navigation` của Trưởng phòng.
- Quyền mới `vendor.status_approve` (MANAGER phạm vi all; DIRECTOR, SUPER_ADMIN tự có), `docs/03-permission-matrix.md` sinh lại.
- Không có lỗi HTTP 4xx / 5xx ngoài lỗi chủ ý (409 tự xác minh, 422 thiếu ngày nguồn) và không có lỗi trang. Ảnh: `docs/screenshots/menu-e2e/mn6b-01` › `mn6b-05`.

## Giới hạn đã biết
- DD chưa có đính kèm file bằng chứng riêng; số / đường dẫn bằng chứng ghi ở `source_ref`.
- Nút Xác minh vẫn hiện với người nhập mục (máy chủ chặn và báo lý do); không trả `checked_by` ra giao diện nên không ẩn trước được.
- Luồng publish VENDOR_SCORECARD chỉ kiểm thử ở API test (E2E không publish vì DB E2E chỉ cho một hạng mục Scorecard, chạy lại sẽ trùng).
- E2E chạy trên Chromium desktop; chưa chạy Android / iOS / Windows.
