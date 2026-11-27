# TEST REPORT (kết quả chạy thật)

Ngày chạy: 27/11/2026, môi trường Linux, PostgreSQL 16 cục bộ (không Docker). Báo cáo GĐ1 xem `docs/test-reports/phase1.md`.

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| Backend (unit + API, 17 file) | `cd backend && npm test` | **206/206 đạt**; `tsc` sạch. Kết quả này được ghi nhận từ lần chạy đầy đủ gần nhất trong phiên; **chưa chạy lại** sau tin nhắn này vì không đổi mã backend |
| Flutter widget (`app_test`, `screens_test`) | `cd frontend && flutter test` | **12/12 đạt** (chạy lại ngày 27/11) |
| Phân tích tĩnh Flutter | `flutter analyze` | Không có vấn đề |
| Build web release | `flutter build web --release --no-web-resources-cdn` | Thành công |
| Kiểm tra trình duyệt (Playwright, Chromium) | Đăng nhập manager, buyer1, auditor; mở Kế hoạch, TTMS, Hợp đồng, Gói mua sắm | Trang hiển thị đúng dữ liệu demo; **không có lỗi HTTP ≥ 400 và không có lỗi trang** trong 3 vai trò. Chụp ảnh đã xem tay |
| Trình duyệt, luồng ghi (admin) | Mở Gói mua sắm, bật/tắt một loại gói bằng công tắc | Có 10 công tắc; `PATCH /master/package-types/OPENING_PACKAGE` trả 200. Đây là dữ liệu dev (`vbp_ui`), không phải production |
| Trình duyệt, màn hình hẹp 390px (buyer1) và giao diện tối | Kế hoạch, TTMS, Hợp đồng, Gói (hẹp); TTMS (tối) | Bố cục đọc được, không tràn ngang, không lỗi HTTP/trang; ảnh đã xem tay cho TTMS (hẹp và tối), các màn hình hẹp còn lại chưa xem từng ảnh |

## Chưa kiểm thử (không được ghi Passed)

- Luồng ghi trên trình duyệt: lập TTMS, tạo hợp đồng, thanh toán, thêm kế hoạch (chỉ bật/tắt gói đã thử).
- Xuất CSV, hộp thoại lọc, trình tạo dashboard, báo cáo.
- Vai trò admin / director / finance / requestor trên màn hình mới (admin đã đăng nhập được với mật khẩu demo ở lần thử sau, ghi ở I-011; chỉ thử màn Gói).
- Docker E2E v0.2, hiệu năng, tải, đồng thời, backup/restore, nâng cấp, pentest.
- Bộ cài Windows / Android / iOS: chưa build. UAT: chưa có.
