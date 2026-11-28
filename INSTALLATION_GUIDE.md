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
