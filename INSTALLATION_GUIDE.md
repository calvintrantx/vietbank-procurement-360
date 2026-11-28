# INSTALLATION GUIDE

Chi tiết triển khai server: `docs/07-deployment.md`. **Trạng thái:** chỉ phần Docker/Web đã chạy thử (GĐ1); các bộ cài native **chưa được build**.

## Server (Docker)

```bash
cp deploy/.env.example deploy/.env   # điền secret mạnh, không commit
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```
Migration chạy tự động. Chưa kiểm thử lại với migration 003–009. Nâng cấp từ DB cũ: kiểm tra quyền mới của vai trò hiện có (seedReference không cấp tự động ngoài quyền mới).

## Web

`flutter build web --release --no-web-resources-cdn` rồi phục vụ qua nginx (có sẵn trong compose).

## Build tự động bằng CI (đã soạn, CHƯA chạy lần nào)

Repo hiện chưa có remote GitHub. Khi đẩy mã lên GitHub:
- `.github/workflows/ci.yml`: test backend (PostgreSQL 16), `npm audit`, `flutter analyze`, `flutter test`, build web. Chạy mỗi lần push.
- `.github/workflows/release.yml`: chạy thủ công hoặc khi gắn tag `v*`; build `ERP_Procurement_Setup.exe` (runner Windows + Inno Setup), APK/AAB (Android), iOS không ký (macOS), web. Cần biến `API_BASE_URL`; ký mã cần secrets (chứng chỉ Windows, keystore Android, Apple Developer). Các file này chưa được thử trên GitHub nên có thể cần chỉnh khi chạy lần đầu.
- Script cục bộ: `scripts/build-windows.ps1`, `scripts/build-mobile.sh`; script Inno Setup: `installer/windows/ERP_Procurement.iss` (chưa biên dịch).

## Windows (CHƯA BUILD, Blocked)

Cần máy Windows 10/11, Visual Studio 2022 (Desktop C++), Flutter, chứng chỉ code signing, Inno Setup hoặc MSIX.

**Lưu ý:** dự án dùng plugin `path_provider` nên Flutter cần tạo symlink khi build Windows. Hãy bật **Developer Mode** (Settings › Privacy & security › For developers) trước khi chạy `flutter pub get` / `flutter build windows`, nếu không build sẽ báo lỗi symlink. Script `scripts/build-windows.ps1` là cách build cục bộ đã được thread build kiểm tra trên máy Windows; xem CHANGELOG để biết kết quả.
```
flutter build windows --release   # tạo ERP_Procurement.exe
```
Sau đó đóng gói bằng Inno Setup thành `ERP_Procurement_Setup.exe` (shortcut, Start Menu, uninstaller). Script Inno đã soạn (`installer/windows/ERP_Procurement.iss`) nhưng chưa biên dịch.

## Android / iOS (CHƯA BUILD, Blocked)

Android: Android SDK + keystore, `flutter build appbundle`. iOS: macOS + Xcode + Apple Developer, `flutter build ipa`.

## Chuẩn bị các mục ngoài mã nguồn (giải thích cho người không chuyên)

| Mục | Là gì | Miễn phí? | Cần làm gì |
|---|---|---|---|
| `API_BASE_URL` | Địa chỉ máy chủ backend mà app Windows / Android gọi tới | Có | Thử nghiệm: chạy Docker trên laptop, dùng `http://<IP laptop>:8080/api/v1` trong mạng nội bộ. Chính thức: dùng địa chỉ máy chủ do IT cấp. Bản web trong Docker dùng `/api/v1`, không cần mục này |
| Chứng chỉ ký Windows | Ký file `.exe` để Windows không báo "nhà phát hành không xác định". Không liên quan chữ ký phê duyệt | Không (có phí hằng năm) | Tuỳ chọn. Không có thì vẫn cài được, Windows SmartScreen có cảnh báo |
| Keystore Android | File khoá để ký app Android | Có | Tự tạo bằng lệnh bên dưới, giữ file và mật khẩu cẩn thận (mất thì không cập nhật app được) |
| Apple Developer | Tài khoản để ký và phát hành app iOS | Không (99 USD/năm) | Chưa cần khi UAT: iPhone mở bản web bằng Safari, bấm Chia sẻ rồi "Thêm vào MH chính" để có biểu tượng. Cần khi làm app iOS thật (sau UAT, kèm máy Mac) |
| SMTP | Máy chủ gửi email thông báo | Có (thử) | Thử: Gmail + mật khẩu ứng dụng (bật xác thực 2 bước). Chính thức: SMTP nội bộ của IT. Khi phát triển hệ thống dùng hộp thư giả lập |

Tạo keystore Android (chạy một lần, trên máy của anh):
```
keytool -genkey -v -keystore vbp360-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias vbp360
```
Không đưa file `.jks` hay mật khẩu vào Git hay chat. Chuyển file sang base64 và đặt vào GitHub Secrets của repo khi cần build phát hành. Các tên secret cụ thể sẽ ghi vào `release.yml` khi phần Android được thử.

