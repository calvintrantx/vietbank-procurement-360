# Test report: E2E trình duyệt Phase MN-2 › MN-4 (Ngân sách gốc, Import kế hoạch, TTNS / PR con, RFx / Sourcing)

Ngày chạy: 05/12/2026, nhánh `feature/menu-mn4b-sourcing`. Môi trường: container cloud, PostgreSQL 16 (DB `vbp_e2e` nạp `seed-cli --demo`), API Node 22 cổng 8099, Flutter Web 3.50.1 bản release cổng 8098, Playwright Chromium headless, khung nhìn 1440 x 1000. Mỗi lượt chạy dùng mã riêng (`TAG` theo thời gian) nên chạy lại không đụng dữ liệu lượt trước.

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| E2E MN-2 / MN-3 | `cd backend && npx tsx ../e2e/planning-pr-mn23.mjs` | **35/35 đạt** |
| E2E MN-4a / MN-4b | `cd backend && npx tsx ../e2e/sourcing-mn4.mjs` | **42/42 đạt** |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **91/91 đạt** (thêm 5 widget test PR con / dòng hàng PR) |
| Widget test RFx | `flutter test test/rfx_mn4b_test.dart` | 5/5 đạt (thêm kiểm tra hạng mục trên RFx chưa có báo giá) |
| Backend | không đổi mã backend trong lượt này | dùng kết quả 393/393 của MN-4b |

Hai bản E2E đều chạy qua giao diện thật (bấm nút, gõ phím, chọn file qua hộp chọn file của trình duyệt, tải file về); API chỉ dùng để chuẩn bị NCC thử và đối chiếu số liệu sau thao tác. Mỗi phiên kiểm tra không có lỗi HTTP 4xx/5xx ngoài các lỗi chủ ý và không có lỗi trang.

## Acceptance test đã có bằng chứng E2E

| AT | Nội dung | Bằng chứng (bước E2E) |
|---|---|---|
| AT-MN-04 | Tạo Excel Template | Tải file mẫu từ màn hình Import: đủ 8 sheet, dòng mã trường ở sheet gói, sheet Budget Allocation có ngân sách gốc vừa duyệt |
| AT-MN-05 | Import Excel chuẩn và không chuẩn | Import chuẩn: dòng lỗi đơn vị bị chặn và hiện theo ô (`Procurement Packages!C4`), bỏ qua dòng lỗi, xác nhận, tổng trước / sau khớp 1.200.000.000. Import thông minh (file riêng của đơn vị): nhận diện sheet và dòng tiêu đề 2, cảnh báo tổng khai báo 1,6 tỷ lệch tổng dòng 1,5 tỷ, không tự sửa số |
| AT-MN-06 | Bóc tách ngân sách đến Line Item | Ngân sách gốc lập bởi manager, người lập không thấy nút Duyệt, director duyệt; gói nhập từ Excel gắn đúng ngân sách gốc, 2 line item, tổng line 1.080.000.000 (không cộng vào ngân sách); hộp thoại ngân sách gốc liệt kê gói |
| AT-MN-08 | Tạo TTNS / PR chính | Thêm TTNS, ghi nhận đã trình › đã duyệt; PR chính gắn TTNS (số TTNS đồng bộ); PR gốc thứ hai vượt trần TTNS bị chặn `TTNS_AMOUNT_EXCEEDED` |
| AT-MN-09 | Tạo và phân bổ PR con | Thêm dòng hàng cho PR chính, tạo PR con 4/10 bộ theo đợt giao hàng (kế thừa TTNS, hãng); PR con hiện PR chính và tiêu chí tách; PR con thứ hai vượt ngân sách PR chính bị chặn `CHILD_BUDGET_EXCEEDS_PARENT`; TTNS chỉ tính PR gốc (đã dùng 400 triệu, còn 100 triệu), PR con ghi "không cộng thêm" |
| AT-MN-10 | Tạo RFx từ PR | Tạo RFQ từ PR-2026-0011 kèm giá benchmark nội bộ; chi tiết hiện hạng mục lấy từ PR |
| AT-MN-11 | RFx khảo sát độc lập | Tạo RFI không gắn PR (`pr_id` rỗng), chi tiết ghi "Độc lập" và ghi chú RFI |
| AT-MN-12 | Vendor đủ điều kiện | Mời 3 NCC được duyệt ngành hàng; NCC chưa duyệt bị chặn khi không có lý do, mời ngoại lệ có lý do và nhãn "Mời ngoại lệ"; manager duyệt ngành hàng cho NCC trong hộp thoại NCC |
| AT-MN-13 | Nhiều phiên bản báo giá | Tải mẫu báo giá Excel (không chứa benchmark), nhập 3 file (xem trước › xác nhận), file thứ hai của cùng NCC thành REVISED, lịch sử 2 phiên bản; file thiếu đơn giá hiện lỗi theo ô |
| AT-MN-14 | So sánh báo giá | Bảng so sánh đủ 3 NCC, khối đánh giá TCO hiện NCC đề xuất |
| AT-MN-32 | Savings | Director chọn NCC đề xuất (không cần lý do); negotiated 750.000, cost avoidance 833.333,33 theo mốc bình quân, cờ "chờ Khối Tài chính xác nhận" hiện trên RFx và màn hình Savings |

Ngoài AT: thư mời PDF tải được từ giao diện (REQ-MN-019), Price Benchmark trả đơn giá trúng 950.000 của RFx vừa chọn (REQ-MN-021), SoD người tạo RFx không thấy nút chọn NCC.

Ảnh chụp: `docs/screenshots/menu-e2e/` (mn2-01 › mn4-06).

## Lỗi tìm thấy nhờ E2E và đã sửa
1. **Không có giao diện tách PR con và thêm dòng hàng PR** (AT-MN-09): API `POST /prs/:id/children` và `/prs/:id/lines` đã có từ MN-3 nhưng màn hình chi tiết PR không có nút. Thêm "Thêm hạng mục" (xoá dòng) và "Tạo PR con" (số lượng tách theo từng dòng còn lại, tiêu chí tách, ngân sách) trên PR chính; ẩn với PR con và người không có `pr.split`. 5 widget test mới.
2. **RFx chưa có báo giá không hiện hạng mục** (AT-MN-10): hạng mục chỉ thấy trong bảng so sánh khi đã có báo giá, người lập không kiểm tra được hạng mục trước khi phát hành. Nay khối "So sánh báo giá" liệt kê hạng mục khi chưa có báo giá.
3. **Price Benchmark: chip chế độ trùng nhãn với ô nhập** ("Từ khoá (mô tả, hãng, model)"), trình đọc màn hình đọc hai phần tử cùng tên. Đổi nhãn chip thành "Theo từ khoá" / "Theo SKU".

## Giới hạn đã biết
- Flutter Web gộp nút semantics của tiêu đề màn hình Ngân sách gốc với ô chọn năm, và nút semantics của ô nhập Price Benchmark trải sang hai chip: kịch bản bấm theo vị trí trong nút. Không ảnh hưởng người dùng chuột / chạm; nên rà lại khả năng truy cập (screen reader) ở đợt UI sau.
- E2E chạy trên Chromium desktop. Chưa chạy trên Android / iOS / Windows (AT chỉ mới có bằng chứng trên Web).
- Chưa có E2E cho AT-MN-07 (phân tích ngân sách đa chiều) và AT-MN-15 trở đi (MN-5 trở đi chưa làm).
