# TEST REPORT (kết quả chạy thật)

Ngày chạy: 27/11/2026, môi trường Linux, PostgreSQL 16 cục bộ (không Docker). Báo cáo GĐ1 xem `docs/test-reports/phase1.md`.

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| Backend (unit + API, 18 file) | `cd backend && npm test` | **222/222 đạt** (21 file); `tsc` sạch. Chạy lại ngày 28/11 lúc 02:49, gồm Approval Matrix, phiếu trình ký, Vendors, RFQ |
| Flutter widget (`app_test`, `screens_test`) | `cd frontend && flutter test` | **20/20 đạt** (chạy lại ngày 28/11, thêm Ma trận phê duyệt, Nhà cung cấp và RFQ; trước đó gồm Nhật ký kiểm toán, quản lý người dùng, Tiếp nhận & SLA, Bàn giao & Khối lượng, tạm dừng SLA) |
| Phân tích tĩnh Flutter | `flutter analyze` | Không có vấn đề |
| Build web release | `flutter build web --release --no-web-resources-cdn` | Thành công |
| Kiểm tra trình duyệt (Playwright, Chromium) | Đăng nhập manager, buyer1, auditor; mở Kế hoạch, TTMS, Hợp đồng, Gói mua sắm | Trang hiển thị đúng dữ liệu demo; **không có lỗi HTTP ≥ 400 và không có lỗi trang** trong 3 vai trò. Chụp ảnh đã xem tay |
| Trình duyệt, luồng ghi (admin) | Mở Gói mua sắm, bật/tắt một loại gói bằng công tắc | Có 10 công tắc; `PATCH /master/package-types/OPENING_PACKAGE` trả 200. Đây là dữ liệu dev (`vbp_ui`), không phải production |
| Trình duyệt, màn hình hẹp 390px (buyer1) và giao diện tối | Kế hoạch, TTMS, Hợp đồng, Gói (hẹp); TTMS (tối) | Bố cục đọc được, không tràn ngang, không lỗi HTTP/trang; ảnh đã xem tay cho TTMS (hẹp và tối), các màn hình hẹp còn lại chưa xem từng ảnh |
| Trình duyệt, tab Nhật ký kiểm toán (auditor) | Người dùng & Phân quyền > Nhật ký kiểm toán > Kiểm tra chuỗi hash | Danh sách 41 bản ghi, phân trang 1/2, thông báo "Chuỗi nhật ký toàn vẹn (41 bản ghi)". **Lần đầu hiện lỗi "Route not found"** vì giao diện gọi `/audit` thay vì `/audit-logs`; test widget không bắt được do mock cùng đường dẫn sai. Đã sửa và xem lại ảnh |
| Trình duyệt, quản lý người dùng (admin; proc.admin) | Mở màn Người dùng; nút Thêm người dùng; hộp thoại | `admin` (có `user.manage`) thấy nút và hộp thoại đúng; `proc.admin` (không có quyền) **không** thấy nút. **Chưa bấm Lưu để tạo / sửa người dùng trên trình duyệt**; logic gửi PATCH chỉ trường đổi được kiểm bằng widget test, API được kiểm bằng test backend |
| Trình duyệt, Tiếp nhận & SLA trong chi tiết PR (manager, PR-2026-0010, dữ liệu dev) | Bấm "Hoàn thành mốc" khi chưa tiếp nhận; "Tiếp nhận có điều kiện" kèm điều kiện; "Hoàn thành mốc" lại | Lần 1: API trả 422 `INTAKE_NOT_ACCEPTED`, giao diện hiện thông báo lỗi (đúng quy tắc nghiệp vụ; lúc đó thông báo còn tiếng Anh vì thiếu khoá i18n, đã thêm 7 khoá lỗi vi/en). Sau khi tiếp nhận có điều kiện: `POST intake-decisions` 200, hiện "Quyết định gần nhất", rồi `POST .../complete` 200 và thông báo "Đã lưu". Chưa thử: sửa trạng thái từng mục checklist, thêm mục, tạm dừng SLA, các vai trò khác |
| Trình duyệt, Bàn giao & Khối lượng (manager) | Mở màn Bàn giao & Khối lượng, tab Khối lượng công việc | Hiển thị 8 người với điểm tải và mức tải (Thấp / Bình thường / Cao / Quá tải), không lỗi HTTP. **Chưa thử** tạo bàn giao, xác nhận, hoàn nguyên trên trình duyệt (chỉ có widget test và test backend) |
| Trình duyệt, SLA đầy đủ 15 mốc + Tạm dừng SLA (manager, PR-2026-0010) | Mở chi tiết PR, bấm "Yêu cầu tạm dừng" | Hiển thị 15 mốc với nút Hoàn thành / Bỏ qua, mục Tạm dừng SLA, hộp thoại yêu cầu tạm dừng đúng. **Chưa bấm Lưu**, chưa thử duyệt / kết thúc tạm dừng trên trình duyệt (có widget test và test backend) |
| Trình duyệt, phiếu trình ký PDF (manager, PR-2026-0024, dữ liệu dev) | Mở chi tiết PR, bấm "In phiếu trình ký" | Hiện 3 khung stamp "ĐÃ DUYỆT · tên · ngày giờ" trên chi tiết PR; tải được `phieu-trinh-ky-PR-2026-0024.pdf` (PDF 1 trang). Đã xem ảnh PDF dựng từ API: tiếng Việt hiển thị đúng, có khung stamp và ô ký tay. Chưa kiểm thử in ra giấy, chưa có test widget cho màn chi tiết PR |
| Trình duyệt, Ma trận phê duyệt (admin đề xuất, director duyệt; DB dev dựng lại bằng seed) | Người dùng & Phân quyền › Ma trận phê duyệt; sửa ngưỡng; gửi đề xuất; director bấm Duyệt | 5 dải, tối đa 5 cấp, không lỗi trang. `POST proposals` 200 rồi `POST decision` 200, hiện "Đã áp dụng ma trận mới". Đã thử với nội dung không đổi; chưa thử thêm cấp / đổi người chỉ định / từ chối trên trình duyệt (có test API cho các trường hợp lỗi) |
| Trình duyệt, Nhà cung cấp (proc.admin, dữ liệu dev) | Mở danh sách, chi tiết NCC-00001, ghi nhận thẩm định, chấm điểm kỳ 2026-Q4 | `POST due-diligence` 201 và `POST scorecards` 201; hiện thẩm định "Pháp chế · Đạt", điểm 60/100 (đúng với 5 tiêu chí mặc định 3). Chưa thử đổi trạng thái / danh sách đen và thêm NCC trên trình duyệt (có test backend và widget) |
| Trình duyệt, RFQ (manager; RFQ tạo và nhập báo giá bằng API, dữ liệu dev) | Mở RFQ đã đóng với 3 báo giá; bấm "Chọn nhà cung cấp"; bấm "Lập TTMS từ RFQ này" | Bảng so sánh đúng (giá thấp nhất tô xanh, xếp hạng #1, #2 +5,26%); `POST award` 200; `POST /ttms` 201. Chưa thử trên trình duyệt: tạo RFQ, mời NCC, phát hành, nhập báo giá, đóng, huỷ (có test backend; widget test chỉ kiểm tra hiển thị, nút chọn NCC và chặn gửi form thiếu NCC) |
| AI Copilot (28/11, nhánh `feature/ai-copilot`) | `npm test`; `flutter test`; `node e2e/ai-copilot.mjs` | Backend **253/253 đạt** (24 file, gồm 31 test AI), `tsc` sạch; Flutter **26/26 đạt**, analyze sạch, build web thành công; E2E trình duyệt với API thật **20/20 đạt**. Chi tiết: `docs/test-reports/ai-copilot.md`. Chưa kiểm thử với LLM thật |
| Kiểm tra phụ thuộc backend | `cd backend && npm audit --omit=dev --audit-level=high` (28/11) | **0 vulnerabilities** (chỉ phụ thuộc production của backend; chưa kiểm tra phụ thuộc dev, Flutter / pub, và chưa quét container) |

## Chưa kiểm thử (không được ghi Passed)

- AI Copilot với provider LLM thật (chưa có provider được duyệt / khoá API); red-team prompt injection; độ chính xác; tải đồng thời của /ai/chat.

- RFQ: các thao tác tạo / mời / phát hành / nhập báo giá / đóng / huỷ trên trình duyệt; cổng NCC tự nộp báo giá (chưa làm); gắn tài liệu báo giá (chờ WP-D).
- Phiếu trình ký cho TTMS / hợp đồng (chưa làm); in thật ra giấy; Pháp chế xác nhận stamp.
- Ma trận phê duyệt: chỉ định người duyệt cụ thể trên PR thật (chỉ có unit test `checkApprover`), áp dụng cho `approval_rules` của TTMS (chưa làm).
- Luồng ghi trên trình duyệt: lập TTMS, tạo hợp đồng, thanh toán, thêm kế hoạch (chỉ bật/tắt gói đã thử).
- Xuất CSV, hộp thoại lọc, trình tạo dashboard, báo cáo.
- Vai trò admin / director / finance / requestor trên màn hình mới (admin đã đăng nhập được với mật khẩu demo ở lần thử sau, ghi ở I-011; chỉ thử màn Gói).
- Docker E2E v0.2, hiệu năng, tải, đồng thời, backup/restore, nâng cấp, pentest.
- Bộ cài Windows / Android / iOS: chưa build. UAT: chưa có.
