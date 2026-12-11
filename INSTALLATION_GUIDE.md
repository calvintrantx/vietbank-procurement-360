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

## Máy chủ mặc định theo nơi làm việc (0.2.2, vd. VB Floor 10)

Mục tiêu: mọi PC/laptop tại một tầng cài xong, mở app là dùng đúng máy chủ, không phải gõ IP.

- **Cách 1, lúc build (CI `release.yml`):** `server_presets = VB Floor 10=<IP>;Vietbank T7/T14=172.31.5.40;BGT T17=172.16.62.14`, `default_server = VB Floor 10`. App mở lần đầu dùng ngay "VB Floor 10"; máy đã cài bản cũ cũng tự chuyển sang máy chủ mặc định mới một lần (sau đó người dùng vẫn tự chọn máy chủ khác được).
- **Cách 2, lúc cài (không build lại):** `ERP_Procurement_Setup.exe /SERVER="VB Floor 10=<IP>"` (cài hàng loạt thêm `/VERYSILENT`). Bộ cài ghi `vbp360_site.json` cạnh `ERP_Procurement.exe`; tệp này thắng cấu hình lúc build. Khi máy chủ đổi IP: cài lại với `/SERVER` mới (hoặc IT sửa tệp) là đủ.
- **Điều kiện phía máy chủ:** IP phải cố định (IP tĩnh hoặc DHCP reservation do IT tầng 10 cấp), Windows Firewall mở TCP 8080 vào, mạng Wi-Fi/LAN cho phép các máy cùng tầng gọi nhau (không bật client isolation). Android dùng `http://` nhờ `usesCleartextTraffic` (đã bật từ 0.2.1).

## Tìm máy chủ trong mạng (0.2.3)

- Màn hình đăng nhập có nút Wi-Fi (kính lúp) cạnh "Đổi", và nút "Tìm máy chủ" trong hộp "Địa chỉ máy chủ" (Windows / Android / iOS, không có trên Web).
- Cách hoạt động: app gửi gói UDP broadcast `VBP360_DISCOVER v1` tới cổng **UDP 47360**; máy chủ trả lời tên (biến `SERVER_NAME`, mặc định tên máy tính) và phiên bản. Nếu Wi-Fi chặn broadcast, app dò từng IP cùng dải /24 ở cổng 8080 (khoảng 10 giây). Mọi máy tìm thấy được kiểm tra `/health` trước khi hiện; bấm "Dùng" để lưu vào danh sách và chọn.
- Điều kiện phía máy chủ: Windows Firewall cho phép `node.exe` nhận **TCP 8080 và UDP 47360** (laptop của Calvin đã có quy tắc cho Node.js cả TCP và UDP, hồ sơ Public). Mạng phải cho các máy gọi nhau: nếu Wi-Fi bật client isolation thì cả nút tìm lẫn kết nối đều không được, cần IT tắt isolation cho dải đó hoặc cắm mạng dây.
- Tắt tính năng: `DISCOVERY_ENABLED=false` trong `.env` máy chủ (không mở cổng UDP), hoặc Admin đề xuất `network.discovery_enabled = false` qua `/master/control-settings` (Maker-Checker).

## Ghi nhớ mật khẩu (0.2.2)

- Ô "Ghi nhớ mật khẩu / Remember password" ở màn hình đăng nhập của app Windows / Android / iOS (không có trên Web).
- Lưu trong kho an toàn của hệ điều hành (Windows: mã hoá AES-GCM, khoá trong Windows Credential Manager của tài khoản Windows; Android Keystore; iOS Keychain chỉ trên máy này), tối đa 30 ngày. Bỏ tick, đổi mật khẩu, đăng nhập sai bằng mật khẩu đã lưu: xoá ngay.
- Tắt theo chính sách: Admin đề xuất `auth.allow_remember_password = false` qua `/master/control-settings` (Maker-Checker, người khác duyệt) hoặc IT đặt `ALLOW_REMEMBER_PASSWORD=false` trong `.env` máy chủ (ưu tiên). App ẩn ô và xoá mọi mật khẩu đã lưu ở lần mở tiếp theo.
- Build Windows cần thêm "C++ ATL" trong Visual Studio Build Tools (máy GitHub Actions có sẵn).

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

