# Test report: Phase MN-2b (Excel Template & Import kế hoạch năm)

Ngày chạy: 01/12/2026, nhánh `feature/menu-mn2-budget` (trên MN-2a, đã gộp main). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1.

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **347/347 đạt** (35 file) |
| Unit test mới | `SKIP_DB_SETUP=true npx vitest run test/unit/plan-import.test.ts` | 10/10 đạt |
| API test mới | `npx vitest run test/api/plan-import.test.ts` | 5/5 đạt |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **66/66 đạt** |
| Widget test mới | `flutter test test/plan_import_test.dart` | 2/2 đạt |
| Kiểm tra chéo file mẫu | openpyxl đọc 8 sheet, dropdown, dòng ẩn; LibreOffice `soffice --convert-to csv` mở được và tính công thức Tổng hợp | đạt (chạy tay) |
| File điền bằng openpyxl | Điền mẫu bằng openpyxl (shared strings, ô ngày, VAT dạng 0.1) rồi Import chuẩn | đạt (chạy tay): 1 gói, 1 dòng, VAT đổi thành 10% có cảnh báo |
| Sau khi gộp main mới (D-22 bảo mật, Studio form layout) | `npm test`, `flutter test` | backend **360/360** (36 file), Flutter **73/73** |
| E2E trình duyệt | — | **Chưa chạy** |

## Nội dung kiểm thử
Unit (`test/unit/plan-import.test.ts`):
1. Ghi / đọc XLSX giữ nguyên chuỗi số (1234567.89, 999999999999999); từ chối file không phải zip, file có `vbaProject.bin`, file giải nén vượt giới hạn.
2. Chuẩn hoá số kiểu Việt Nam / quốc tế / dạng mũ, làm tròn half-up bằng BigInt; thành tiền dòng khớp công thức SQL (3.870.370,34).
3. Enum (CAPEX, Ngoài kế hoạch, Cao), ngày dd/mm/yyyy và serial Excel, ngày không hợp lệ, tháng, phần trăm.
4. Nhận diện dòng tổng chặt: "Tổng cộng", "TỔNG I", "Cộng nhóm A" là dòng tổng; "Tổng đài IP", "Total cost of ownership study" không phải.
5. Ánh xạ tiêu đề không thống nhất; trích xuất file chuẩn (ô nguồn `Procurement Packages!D5`); file tài chính có tiêu đề gộp ô, tiêu đề 2 dòng, dòng nhóm, tổng phụ, tổng cộng; Mapping Profile ghi đè tự nhận diện.

API (`test/api/plan-import.test.ts`):
1. File mẫu 8 sheet đúng tên và thứ tự, có phiên bản và mã trường; người không có `plan.create` bị chặn; mẫu trống trả `NO_PACKAGES_FOUND`.
2. Import chuẩn: dòng lỗi (đơn vị không tồn tại, số tiền sai) chặn xác nhận và chỉ ra ô; người khác xem lô bị 404; bỏ qua dòng lỗi rồi xác nhận; `version` cũ bị từ chối; người không phải người tải lên không xác nhận được; gói tạo ở Nháp với ngân sách = cột gói (1,5 tỷ), tổng chi tiết 53.870.370,34 không cộng vào; 2 kỳ thanh toán; đối chiếu khớp; nhập lại cùng file cảnh báo file đã nhập và trùng kế hoạch (mặc định Bỏ qua); file nguồn tải về trùng byte; audit đủ các bước.
3. Kế hoạch thanh toán vượt ngân sách gói, mã gói không có, file không phải xlsx, requestor nhập cho đơn vị khác: đều bị chặn.
4. Lỗi ở dòng thứ 2 khi xác nhận: không gói nào được tạo, lô vẫn chờ xác nhận, huỷ lô được.
5. Import thông minh file kiểu Khối Tài chính (tiêu đề "Nội dung", "Đơn vị đề xuất" theo tên, "Dự toán (VND)", số 1.200.000.000): nhận đúng 2 gói, phát hiện tổng khai báo 1,6 tỷ lệch tổng dòng 1,5 tỷ (cảnh báo, không tự sửa); Mapping Profile cho file tiêu đề vô nghĩa; profile sai trường / trùng tên bị chặn; quyền sửa và `version` khi xoá.

Widget (`test/plan_import_test.dart`): tải file lên gửi multipart đúng `mode`, `fiscal_year`; xem trước khoá nút xác nhận khi còn lỗi; Bỏ qua dòng gửi `version`; xác nhận hiện đối chiếu; người chỉ đọc không thấy nút tải mẫu / tải lên / thêm profile.
