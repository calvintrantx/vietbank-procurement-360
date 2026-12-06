# VIETBANK PROCUREMENT 360: cài trên một máy văn phòng, dùng qua mạng LAN

Bộ cài này chạy toàn bộ hệ thống (CSDL PostgreSQL, API, giao diện Web) trên **một máy** trong văn phòng. Người dùng khác trong cùng mạng LAN chỉ cần mở trình duyệt (Chrome / Edge) vào địa chỉ của máy đó. Máy văn phòng **không cần Internet, Flutter hay Node**.

## 1. Yêu cầu máy cài

| Hạng mục | Tối thiểu |
|---|---|
| Hệ điều hành | Windows 10/11 Pro (64-bit, bật ảo hoá) với Docker Desktop; hoặc Linux có Docker Engine; hoặc macOS có Docker Desktop |
| CPU / RAM / ổ đĩa | 2 nhân, 8 GB RAM (Docker dùng khoảng 2 GB), 20 GB trống |
| Mạng | IP LAN cố định (nhờ IT đặt IP tĩnh hoặc giữ chỗ DHCP); cổng TCP 8088 cho phép trong mạng nội bộ |
| Vận hành | Máy luôn bật trong giờ làm việc; tắt chế độ ngủ (Sleep); Docker Desktop đặt "Start when you sign in" |

> Lưu ý cấp phép: Docker Desktop miễn phí cho tổ chức nhỏ; tổ chức lớn (như ngân hàng) cần gói trả phí hoặc dùng Docker Engine trên Linux / WSL. Cần IT / Pháp chế xác nhận trước khi cài.

## 2. Cài lần đầu

1. Chép file `vbp360-lan-<phiên bản>.tar.gz` sang máy văn phòng, giải nén (Windows: 7-Zip hoặc `tar -xzf` trong PowerShell).
2. Mở Docker Desktop, chờ trạng thái "Engine running".
3. Trong thư mục vừa giải nén:
   - **Windows** (PowerShell "Run as administrator" để mở tường lửa cùng lúc):
     `powershell -ExecutionPolicy Bypass -File .\install.ps1 -SeedAdmin -OpenFirewall`
   - **Linux / macOS:** `./install.sh --seed-admin`
4. Script tự: nạp ảnh Docker, tạo `.env` với mật khẩu CSDL / khoá ký JWT / khoá mã hoá ngẫu nhiên, ghi địa chỉ LAN, khởi động, chờ hệ thống sẵn sàng, tạo tài khoản `admin` (hỏi mật khẩu, ≥ 12 ký tự, bắt buộc đổi ở lần đăng nhập đầu).
5. Script in ra địa chỉ, ví dụ `http://10.1.2.3:8088`. Mở thử trên một máy khác trong mạng.
6. Đăng nhập `admin`, đổi mật khẩu, tạo người dùng và gán vai trò. Admin không xem được hồ sơ / tài chính (đúng thiết kế phân quyền).

**Sao lưu ngay file `.env`** (chứa secret) ra nơi an toàn. Mất file này thì CSDL vẫn còn nhưng mọi người phải đăng nhập lại và cài lại MFA.

## 3. Cập nhật phiên bản mới

1. Chạy sao lưu (mục 4).
2. Giải nén bộ cài mới **vào cùng thư mục** (ghi đè các file cũ, giữ `.env` và thư mục `backups`).
3. Chạy lại `install.ps1` / `install.sh` (không cần `-SeedAdmin`). Script nạp ảnh mới, trỏ `.env` sang phiên bản mới, khởi động lại; API tự chạy migration CSDL. Dữ liệu được giữ nguyên.

## 4. Sao lưu và khôi phục

**Sao lưu** (nên đặt lịch hằng ngày bằng Task Scheduler / cron, chép ra ổ khác):
- Windows: `powershell -ExecutionPolicy Bypass -File .\backup.ps1 -Dest D:\SaoLuu`
- Linux / macOS: `./backup.sh /mnt/sao-luu`

Mỗi lần tạo thư mục `<ngày-giờ>` gồm `db.dump` (CSDL), `documents.tar.gz` (tài liệu tải lên), `env.backup` (secret) và `SHA256SUMS`.

**Khôi phục** (máy mới hoặc sau sự cố), trong thư mục bộ cài:
```bash
cp <bản sao lưu>/env.backup .env            # Windows: Copy-Item
docker compose -f docker-compose.yml --env-file .env stop api web   # bỏ qua nếu là máy mới
docker compose -f docker-compose.yml --env-file .env up -d db
docker compose -f docker-compose.yml --env-file .env cp <bản sao lưu>/db.dump db:/tmp/db.dump
docker compose -f docker-compose.yml --env-file .env exec db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists /tmp/db.dump'
docker compose -f docker-compose.yml --env-file .env up -d
docker compose -f docker-compose.yml --env-file .env cp <bản sao lưu>/documents.tar.gz api:/tmp/documents.tar.gz
docker compose -f docker-compose.yml --env-file .env exec api sh -c 'tar -C /data/documents -xzf /tmp/documents.tar.gz'
```
Nên diễn tập khôi phục trên máy khác ít nhất mỗi quý.

## 5. Vận hành hằng ngày

| Việc | Lệnh (trong thư mục bộ cài) |
|---|---|
| Xem trạng thái | `docker compose -f docker-compose.yml --env-file .env ps` (3 dịch vụ `healthy`) |
| Xem log API | `docker compose -f docker-compose.yml --env-file .env logs --tail 200 api` |
| Dừng / chạy lại | `docker compose -f docker-compose.yml --env-file .env stop` / `... up -d --no-build` |
| Kiểm tra sức khoẻ | mở `http://<IP>:8088/health` |

Các dịch vụ đặt `restart: unless-stopped` nên tự chạy lại khi Docker khởi động cùng máy.

## 6. Bảo mật trong mạng LAN (cần IT xác nhận)

- Bản LAN mặc định dùng **HTTP**. Mật khẩu và token đi trong mạng nội bộ không mã hoá. Với dữ liệu mua sắm của ngân hàng, khuyến nghị đặt HTTPS bằng chứng chỉ nội bộ của Vietbank (reverse proxy của IT, hoặc nginx có chứng chỉ) trước khi dùng dữ liệu thật.
- Chỉ mở cổng 8088 cho mạng Domain / Private, **không** mở ra Internet. CSDL không mở cổng ra ngoài (mạng Docker nội bộ).
- Bật BitLocker cho ổ đĩa máy cài; giới hạn người được đăng nhập Windows vào máy này.
- Email đang ở chế độ mô phỏng (`EMAIL_TRANSPORT=simulated`) cho tới khi có SMTP relay / Microsoft Graph.
- Quét mã độc file tải lên: đặt `CLAMAV_HOST` nếu có máy chủ ClamAV (xem `docs/07-deployment.md`).

## 7. Sự cố thường gặp

| Hiện tượng | Cách xử lý |
|---|---|
| Máy khác không mở được trang | Kiểm tra IP (script in ra), tường lửa cổng 8088, hai máy cùng mạng / VLAN; thử `http://<IP>:8088/health` |
| Trang trắng sau khi cập nhật | Tải lại trang bằng Ctrl+F5 (trình duyệt giữ bản cũ) |
| "Đăng nhập quá nhiều lần" | Giới hạn 10 lần / phút / máy; chờ 1 phút. Sai mật khẩu 5 lần thì tài khoản khoá 15 phút |
| IP máy cài thay đổi | Sửa `APP_BASE_URL` trong `.env` rồi chạy lại install; báo người dùng địa chỉ mới (nên đặt IP tĩnh) |
