# ADR-003: Safe Expression Engine tự viết, không thực thi mã tuỳ ý

- Trạng thái: **Đã triển khai (Phase A)**
- Ngày: 28/11/2026
- Liên quan: R-050, `backend/src/modules/config/expression.ts`

## Bối cảnh
Formula Field, điều kiện hiển thị, điều kiện chuyển bước workflow, điều kiện Automation cần biểu thức do người dùng nhập. Mục 16 cấm thực thi mã tuỳ ý, truy cập trái phép hoặc làm mất ổn định hệ thống.

## Quyết định
- Tokenizer + recursive-descent parser tự viết; không dùng `eval`, `new Function`, `vm`, hay thư viện biểu thức có khả năng gọi hàm JS.
- Ngữ pháp: số, chuỗi, TRUE/FALSE/NULL, danh sách, tham chiếu `a.b.c`, + - * / % &, so sánh, AND/OR/NOT, IN, 20 hàm danh sách trắng (IF, ROUND, MIN, MAX, SUM, ABS, COALESCE, ISBLANK, LEN, UPPER, LOWER, CONTAINS, CONCAT, DAYS_BETWEEN, TODAY, NUMBER, TEXT, AND, OR, NOT).
- Tham chiếu chỉ đọc thuộc tính riêng của object ngữ cảnh (`hasOwnProperty`), chặn `__proto__`, `prototype`, `constructor`.
- Giới hạn: 2.000 ký tự, độ sâu 40, 400 nút, 5.000 bước tính, chuỗi 4.000 ký tự.
- Số học thập phân cố định BigInt 6 chữ số lẻ, làm tròn half-away-from-zero; không dùng số thực (đồng bộ quy tắc tiền tệ của dự án).
- Không nhận regex tuỳ ý (chống ReDoS); kiểm tra định dạng dùng preset (EMAIL, PHONE_VN, TAX_CODE_VN, CODE).

## Hệ quả
- (+) An toàn, kiểm thử được, thông báo lỗi tiếng Việt.
- (−) Ít hàm hơn Excel; thêm hàm mới phải sửa code và có test (có chủ đích).
