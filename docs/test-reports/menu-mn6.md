# Test report: Phase MN-6 (hồ sơ NCC, người liên hệ, người ký / uỷ quyền, lịch sử quan hệ, loại NCC, kho tài liệu)

Ngày chạy: 06/12/2026, nhánh `feature/menu-mn6-vendor` (tách từ `feature/menu-mn5b-contract-payment`). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1, Playwright Chromium headless (1440 x 1000).

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **417/417 đạt** (46 file), chạy lại lần cuối sau khi sửa audit loại NCC: 417/417 |
| API test mới | `npx vitest run test/api/vendors-mn6.test.ts` | 8/8 đạt. Lượt đầu lỗi: test lịch sử dựa vào dữ liệu demo không có (sửa: test tự tạo RFx / HĐ / thanh toán), thứ tự sự kiện kỳ vọng sai, số tiền lệch định dạng `.00` (chuẩn hoá trong service), Quản trị hệ thống không đọc được danh mục loại NCC (mở GET cho `master.read` / `master.manage`). Sau E2E: audit loại NCC ghi `entity_id` = mã loại, test siết theo mã, chạy lại 8/8 |
| Test cũ cập nhật | `navigation-org.test.ts` (route `/vendors/contacts`, `/vendors/history`, `/vendor-types`, `/documents`) | Lượt đầu đỏ 1 test (route menu chưa có ở frontend), thêm route rồi chạy lại 22/22 (cùng file MN-6) |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **113/113 đạt** (lượt cuối, sau mọi thay đổi giao diện) |
| Widget test mới | `flutter test test/vendor_mn6_test.dart` | **9/9 đạt**. Fixture `test/fixtures/mn6_*.json` ghi từ API thật: `cd backend && DUMP_FIXTURES=$PWD/../frontend/test/fixtures npx vitest run test/api/vendors-mn6.test.ts` |
| E2E trình duyệt | `cd backend && npx tsx ../e2e/vendors-documents-mn6.mjs` | **32/32 đạt**. Lượt đầu dừng vì hộp thoại NCC còn mở khi chuyển trang (sửa script: đóng hộp thoại); lượt hai 30/32: kiểm tra menu đọc sai cấu trúc cây `/navigation` (sửa script) và audit loại NCC không có `entity_id` (sửa code, xem dưới); lượt ba 32/32 |

## Lỗi phát hiện và đã sửa
- **Audit loại NCC thiếu khoá tra cứu:** `vendor_type.created / updated` ghi `entity_id` rỗng nên kiểm toán viên không lọc được theo mã loại. Đã ghi `entity_id` = mã loại (`backend/src/modules/vendors/relations.ts`).
- **Lỗi gán người ký bị che:** lỗi hạn mức / hiệu lực khi chọn người ký phía NCC trong hộp thoại hợp đồng sẽ hiện bằng snackbar nằm sau lớp phủ (cùng vấn đề MN-5b). Đã hiện lý do trong một hộp thoại nhỏ (`ct-vendor-signatory-error`), có widget test và E2E.

## Acceptance test / yêu cầu có bằng chứng

| Mã | Nội dung | Bằng chứng |
|---|---|---|
| REQ-MN-041 | Hồ sơ NCC mở rộng, nhiều người liên hệ, loại NCC cấu hình được | API test 1-3: loại NCC do Quản trị hệ thống quản lý (không đọc hồ sơ NCC), loại ngừng dùng bị từ chối `INVALID_VENDOR_TYPE`; PATCH hồ sơ cần `version` (409 khi cũ); một đầu mối chính / NCC (đặt chính mới tự bỏ chính cũ), xoá mềm, audit. E2E: hồ sơ hiện loại từ danh mục, địa chỉ, ngày quan hệ; thêm người liên hệ chính qua giao diện (201); Quản trị hệ thống thêm loại NCC (mã tự viết hoa, audit), đọc hồ sơ NCC bị 403 |
| REQ-MN-042 | Người ký / uỷ quyền theo thời gian, gắn với hợp đồng | API test 4-5: uỷ quyền thiếu số giấy › `AUTHORIZATION_NO_REQUIRED`, kỳ sai › `INVALID_PERIOD`; trạng thái Đang hiệu lực / Chưa hiệu lực / Hết hiệu lực / Đã thu hồi tính theo ngày; thu hồi cần lý do, đã thu hồi không sửa (`SIGNATORY_REVOKED`); hợp đồng chỉ gán người ký cùng NCC (`INVALID_SIGNATORY`), còn hiệu lực tại ngày ký (`SIGNATORY_NOT_EFFECTIVE`, kể cả khi lùi ngày ký sau khi gán), trong hạn mức (`SIGNATORY_LIMIT_EXCEEDED`, so bằng BigInt). E2E: thêm uỷ quyền hạn mức 500 triệu qua giao diện (lưu `"500000000.00"`), sổ người ký lọc Hết hiệu lực, hộp chọn trên hợp đồng không có người hết hiệu lực, chọn người hạn mức 500 triệu cho HĐ 800 triệu bị chặn 422 và lý do hiện trong hộp thoại, chọn Đại diện theo pháp luật thì lưu (200, DB có `vendor_signatory_id`) |
| REQ-MN-043 / AT-MN-27 | Lịch sử quan hệ tự tổng hợp | API test 6: dòng thời gian từ RFx mời / trúng, hợp đồng, thanh toán, theo đúng thứ tự; tóm tắt tách "giao dịch đầu tiên có bằng chứng" khỏi "quan hệ từ (người dùng nhập)"; giá trị chỉ khi xem được giá, thanh toán chỉ khi có `payment.read`; chuyên viên khác nhóm thấy 0 sự kiện; Quản trị hệ thống 403; NCC không tồn tại 404. E2E: Trưởng phòng mở Lịch sử quan hệ, ngày bằng chứng = ngày ký HĐ, 01/05/2015 hiện riêng, sự kiện "Ký hợp đồng" kèm 800.000.000; "Đã thanh toán" hiện "Ẩn theo phân quyền" vì Trưởng phòng không có quyền thanh toán |
| REQ-MN-037 | Kho tài liệu tập trung | API test 7: chỉ liệt kê tài liệu của hồ sơ trong phạm vi module gốc (PR / TTMS / HĐ / thanh toán), chỉ metadata (không `storage_key`, `sha256`), chuyên viên khác nhóm không thấy dù biết tên file, Quản trị hệ thống 0 tài liệu, ngày sai › 400. E2E: tìm theo mã HĐ ra đúng 1 file, tải về qua endpoint cũ (200, vẫn kiểm tra quyền hồ sơ gốc và watermark); chuyên viên khác nhóm tìm theo tên file ra 0 |

## Nội dung kiểm thử khác
- Widget `vendor_mn6_test.dart` (9): thân PATCH hồ sơ (trống = null) và thân người ký (tiền là chuỗi); chi tiết NCC (liên hệ, người ký theo trạng thái, thêm người ký, thu hồi cần lý do, không có nút thu hồi với người đã thu hồi); hộp lịch sử quan hệ; sổ người ký (lọc trạng thái, sắp hết hạn); danh sách quan hệ; danh mục loại NCC (bật / tắt, thêm mã viết hoa); kho tài liệu (lọc loại hồ sơ); người ký trên hợp đồng (chỉ người còn hiệu lực, gửi `version`); lỗi hạn mức hiện trong hộp thoại.
- Menu: M08_CONTACTS (`/vendors/contacts`), M08_HISTORY (`/vendors/history`), M13_DOCUMENTS (`/documents`) chuyển AVAILABLE; thêm M08_TYPES (`/vendor-types`, quyền `master.read`). E2E đối chiếu `/navigation` của Quản trị Mua sắm.
- Không có lỗi HTTP 4xx / 5xx ngoài lỗi chủ ý (400 thiếu số uỷ quyền, 422 vượt hạn mức) và không có lỗi trang ở cả 4 phiên. Ảnh: `docs/screenshots/menu-e2e/mn6-01` › `mn6-07`.

## Giới hạn đã biết
- REQ-MN-044–045 (nguồn / ngày xác minh Due Diligence, tiêu chí Scorecard cấu hình được, trạng thái Conditional / Restricted) chưa làm trong lượt này: tách sang MN-6b.
- Kho tài liệu chưa có xem trước PDF trong ứng dụng và che giá (AT-MN-22); tải về vẫn có watermark như cũ.
- E2E chạy trên Chromium desktop; chưa chạy Android / iOS / Windows.
