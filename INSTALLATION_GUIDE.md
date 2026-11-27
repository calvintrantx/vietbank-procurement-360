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

## Windows (CHƯA BUILD, Blocked)

Cần máy Windows 10/11, Visual Studio 2022 (Desktop C++), Flutter, chứng chỉ code signing, Inno Setup hoặc MSIX.
```
flutter build windows --release   # tạo ERP_Procurement.exe
```
Sau đó đóng gói bằng Inno Setup thành `ERP_Procurement_Setup.exe` (shortcut, Start Menu, uninstaller). Script Inno chưa được viết; việc này nằm trong WP-E.

## Android / iOS (CHƯA BUILD, Blocked)

Android: Android SDK + keystore, `flutter build appbundle`. iOS: macOS + Xcode + Apple Developer, `flutter build ipa`.
