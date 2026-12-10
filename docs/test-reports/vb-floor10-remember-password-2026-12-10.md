# Báo cáo kiểm thử: máy chủ mặc định (VB Floor 10) + Ghi nhớ mật khẩu (0.2.2), 10/12/2026

Môi trường: cloud Linux, Node 22, PostgreSQL 16, Flutter 3.50.1. Chưa chạy trên Windows / Android thật.

| Bộ test | Lệnh | Kết quả |
|---|---|---|
| Backend đầy đủ | `cd backend && npm test` | **455/455 đạt** (51 file), gồm `test/api/login-options.test.ts` 3/3 |
| Backend typecheck | `npm run typecheck` | đạt |
| Flutter analyze | `flutter analyze` | không có lỗi |
| Flutter đầy đủ | `flutter test` | **181/181 đạt**, gồm `test/vb_floor10_remember_test.dart` 23/23 |

## Nội dung đã kiểm thử
- Máy chủ mặc định theo tên preset / theo địa chỉ / sai định dạng (về API_BASE_URL); không xoá, không đổi địa chỉ được.
- Mở lại cùng bản cài giữ lựa chọn của người dùng; nâng cấp từ tệp 0.2.1 chuyển sang VB Floor 10 một lần; đổi IP máy chủ tầng 10 (cài lại) chuyển sang IP mới.
- `vbp360_site.json`: hợp lệ (có BOM), hỏng, sai kiểu; gộp với cấu hình build.
- Kho mật khẩu: theo từng máy chủ, khoá không lộ địa chỉ, hết hạn 30 ngày, Web không lưu.
- Luồng đăng nhập: tick thì lưu; không tick thì xoá; đăng xuất giữ; đổi mật khẩu xoá; sai mật khẩu xoá; mật khẩu tạm không lưu; máy chủ tắt thì xoá hết; máy chủ cũ (404) ẩn ô.
- Giao diện: ô hiện song ngữ, điền sẵn, bỏ tick xoá ngay, máy chủ tắt thì ẩn.
- Máy chủ: API công khai, `.env ALLOW_REMEMBER_PASSWORD=false` thắng DB, tắt/bật chỉ qua Maker-Checker (người đề xuất không tự duyệt), audit `config.control_setting_changed`.

## Chưa kiểm thử
- Kho an toàn thật trên Windows (Credential Manager) / Android Keystore: cần build trên GitHub Actions và thử trên máy thật.
- Phần `[Code]` mới của bộ cài Inno Setup (tham số `/SERVER=`): chưa biên dịch thử, sẽ biên dịch trong release build.
- Kết nối thật từ PC khác tại VB Floor 10 tới máy chủ laptop.
