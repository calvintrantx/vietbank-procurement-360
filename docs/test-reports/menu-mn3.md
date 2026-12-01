# Test report: Phase MN-3 (Nâng cấp TTNS/PR)

Ngày chạy: 01/12/2026, nhánh `feature/menu-mn3-pr` (tách từ `feature/menu-mn2-budget` d155311). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1.

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **369/369 đạt** (38 file) |
| Unit test mới | `SKIP_DB_SETUP=true npx vitest run test/unit/ttns.test.ts` | 2/2 đạt |
| API test mới | `npx vitest run test/api/ttns-pr.test.ts` | 7/7 đạt |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **76/76 đạt** |
| Widget test mới | `flutter test test/ttns_test.dart` | 3/3 đạt |
| E2E trình duyệt | — | **Chưa chạy** |

## Nội dung kiểm thử

API (`test/api/ttns-pr.test.ts`):
1. Migration 055 chuyển Số TTNS cũ: hai PR có `ttns_ref` khác hoa thường / khoảng trắng gộp thành một bản ghi TTNS (đánh dấu `is_legacy`) và cả hai PR được gắn. Câu lệnh lấy thẳng từ file migration, chạy trong transaction rồi rollback.
2. Sổ TTNS: tạo, trùng Số TTNS (không phân biệt hoa thường) bị chặn; khách (chỉ PR được chia sẻ) bị 404; cán bộ mua sắm tra cứu được nhưng không thấy số tiền; pháp chế không có `pr.view_financial` không thấy số tiền và số liệu trần; không tạo TTNS cho đơn vị khác; máy trạng thái (không duyệt thẳng từ Nháp), duyệt tự điền ngày duyệt, TTNS đã duyệt khoá số tiền; audit từng bước.
3. Trần TTNS 1 tỷ: PR gốc 600 triệu + 300 triệu đạt, PR thứ 3 200 triệu và tăng ngân sách PR vượt trần bị chặn (`TTNS_AMOUNT_EXCEEDED`); PR con 300 triệu tách từ PR gốc **không cộng thêm** (đã dùng 900 triệu, còn 100 triệu); PR con kế thừa TTNS và Số TTNS, ghi nhận tiêu chí tách, dòng PR con chép OEM / hãng / model / SKU / bảo hành của dòng PR gốc; lọc PR theo TTNS; không huỷ TTNS khi còn PR mở; TTNS bị từ chối không gắn được; không sửa tay Số TTNS khi đã gắn TTNS.
4. Trường hồ sơ PR: Số PR (khác mã nội bộ, duy nhất), đơn vị thụ hưởng, Technical Owner, đầu mối liên hệ; email sai định dạng bị chặn; tiêu chí tách chỉ cho PR con.
5. PR con: trường kế thừa không sửa được ở PR con (`CHILD_FIELD_INHERITED`), thông tin hàng hoá dòng PR con theo dòng PR gốc; trường riêng (đầu mối, tiêu chí tách, tiến độ) sửa được; sửa Technical Owner / đơn vị thụ hưởng ở PR gốc lan xuống PR con (audit `pr.inherited_propagated`); sửa hãng ở dòng PR gốc thì dòng PR con theo; tiến độ PR gốc tự tính bình quân theo ngân sách (600 triệu x 50% + 300 triệu x 0% = 33%), không sửa tay được (`PROGRESS_FROM_CHILDREN`), có audit `pr.progress_rolled_up`; bộ lọc "hoàn thành một phần" lấy PR gốc có một PR con đã đóng và một PR con còn mở.
6. Submenu: `pending=assignment` / `docs` / `any` lấy PR đã nộp chưa có PIC / chưa được chấp nhận hồ sơ, không lấy PR nháp; giá trị lạ bị 400.
7. SoD: người duyệt ngân sách của TTNS không được phân công PIC (403 `SOD_TTNS_BUDGET_APPROVER`) và không được chấp nhận hồ sơ PR gắn TTNS đó; người khác chấp nhận được.

Unit (`test/unit/ttns.test.ts`): máy trạng thái TTNS; danh sách trường PR con kế thừa không chứa trường riêng.

Widget (`test/ttns_test.dart`): Sổ TTNS hiện danh sách, tạo TTNS gửi đúng Số TTNS / số tiền, chi tiết hiện số liệu trần và PR con "không cộng thêm", TTNS đã duyệt không có nút đưa về nháp; người không có quyền tài chính không thấy số tiền, người chỉ đọc không thấy nút thêm / sửa; danh sách PR gửi `pending` / `partial` lên API, hiện chip lọc và xoá được.

Kiểm tra lại toàn bộ test cũ: navigation-org (route `/ttns` đã khai báo), intake-sla, assignments, pr, package-types, plan-import đều đạt trong lần chạy 369/369.
