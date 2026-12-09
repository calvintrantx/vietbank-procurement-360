# Báo cáo kiểm thử: sổ địa chỉ máy chủ (v0.2.1), 09/12/2026

Nhánh `feature/server-address-book`, môi trường cloud, Flutter 3.50.1. Chỉ thay đổi phía ứng dụng (frontend + AndroidManifest); backend không đổi nên không chạy lại backend / E2E.

| Bước | Lệnh | Kết quả thật |
|---|---|---|
| Phân tích tĩnh | `flutter analyze` | No issues found |
| Test mới | `flutter test test/server_book_test.dart` | 21/21 đạt |
| Toàn bộ Flutter | `flutter test` | 154/154 đạt (133 cũ + 21 mới) |
| Build Web | `flutter build web --release --no-web-resources-cdn` | Đạt |
| Build Windows / APK | GitHub Actions | Xem CI của PR; chưa cài thử trên máy thật |

Nội dung 21 test: chuẩn hoá địa chỉ (8 dạng hợp lệ, 14 dạng bị từ chối gồm IP sai, cổng sai, có tài khoản trong URL, đường dẫn lạ, `javascript:`); thêm / sửa / xoá / chọn / lưu và đọc lại kèm lịch sử; trùng và giới hạn 20; không xoá địa chỉ cài sẵn; bản build mới đổi địa chỉ cài sẵn; tệp lưu hỏng; tự tìm máy chủ phản hồi; kiểm tra kết nối (OK có phiên bản, lỗi mạng, không phải máy chủ VBP, dự phòng qua `/api/v1`); không đổi máy chủ khi đã đăng nhập; giao diện đăng nhập: tự chuyển khi máy chủ cũ không phản hồi, giữ nguyên khi phản hồi, thêm qua hộp thoại, bắt buộc "Vẫn lưu" khi không kết nối được, báo lỗi định dạng, chọn máy chủ khác, bản Web không hiện mục máy chủ.

Chưa kiểm thử: cài APK / Setup.exe thật và chuyển mạng thật (Vietbank T14 ↔ BGT T17); phân giải tên máy tính Windows trong mạng Vietbank.
