# TEST REPORT (kết quả chạy thật)

Ngày chạy: 27/11/2026, môi trường Linux, PostgreSQL 16 cục bộ (không Docker). Báo cáo GĐ1 xem `docs/test-reports/phase1.md`.

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| Backend (unit + API, 18 file) | `cd backend && npm test` | **206/206 đạt**; `tsc` sạch. Chạy lại ngày 27/11 lúc 20:06 (58,8 giây) |
| Flutter widget (`app_test`, `screens_test`) | `cd frontend && flutter test` | **17/17 đạt** (chạy lại ngày 27/11, gồm Nhật ký kiểm toán, quản lý người dùng, Tiếp nhận & SLA, Bàn giao & Khối lượng, tạm dừng SLA) |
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
| Kiểm tra phụ thuộc backend | `cd backend && npm audit --omit=dev --audit-level=high` (28/11) | **0 vulnerabilities** (chỉ phụ thuộc production của backend; chưa kiểm tra phụ thuộc dev, Flutter / pub, và chưa quét container) |

## Chưa kiểm thử (không được ghi Passed)

- Luồng ghi trên trình duyệt: lập TTMS, tạo hợp đồng, thanh toán, thêm kế hoạch (chỉ bật/tắt gói đã thử).
- Xuất CSV, hộp thoại lọc, trình tạo dashboard, báo cáo.
- Vai trò admin / director / finance / requestor trên màn hình mới (admin đã đăng nhập được với mật khẩu demo ở lần thử sau, ghi ở I-011; chỉ thử màn Gói).
- Docker E2E v0.2, hiệu năng, tải, đồng thời, backup/restore, nâng cấp, pentest.
- Bộ cài Windows / Android / iOS: chưa build. UAT: chưa có.
