# 07. Hướng dẫn triển khai (bản 0.1.0)

> Bản này dành cho môi trường **thử nghiệm / demo nội bộ**. Trước khi Go-live cần hoàn thành các mục ở phần 6.

## 1. Yêu cầu

| Thành phần | Phiên bản đã kiểm thử |
|---|---|
| Docker Engine + Docker Compose | Docker 29.9, Compose v5.7 |
| Flutter SDK (chỉ máy build bản Web) | 3.50.1 |
| Node.js (chỉ khi chạy backend ngoài Docker hoặc chạy test) | 22 |
| Máy chủ | 2 vCPU, 4 GB RAM, 20 GB ổ đĩa là đủ cho demo |

## 2. Cài đặt nhanh bằng Docker Compose

```bash
# 1) Tạo file cấu hình bí mật (KHÔNG commit file này)
cp deploy/.env.example deploy/.env
#    Điền: POSTGRES_PASSWORD, JWT_SECRET (openssl rand -hex 32), DATA_ENCRYPTION_KEY (openssl rand -base64 32)

# 2) Build bản Web (Flutter)
cd frontend
flutter build web --release --no-web-resources-cdn
#    Bản demo có nút chọn nhanh tài khoản: thêm --dart-define=DEMO_MODE=true
cd ..

# 3) Khởi động (tự chạy migration khi API khởi động)
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build

# 4) Kiểm tra
docker compose -f deploy/docker-compose.yml --env-file deploy/.env ps     # cả 3 dịch vụ "healthy"
curl -s http://localhost:8088/health                                    # {"status":"ok","version":"0.1.0"}
```

Mở trình duyệt tại `http://<máy chủ>:8088`.

## 3. Nạp dữ liệu

**Dữ liệu tham chiếu + tài khoản Admin ban đầu (dùng cho môi trường thật):**

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm \
  -e SEED_ADMIN_PASSWORD='<mật khẩu mạnh, ≥12 ký tự>' api node dist/db/seed-cli.js
```

Tài khoản `admin` bị **bắt buộc đổi mật khẩu** ở lần đăng nhập đầu. Admin chỉ quản trị tài khoản và cấu hình; muốn thao tác nghiệp vụ phải tạo người dùng với vai trò tương ứng.

**Dữ liệu giả lập (chỉ demo/test, bị từ chối khi `NODE_ENV=production`):**

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env run --rm \
  -e NODE_ENV=development api node dist/db/seed-cli.js --demo
```

Lệnh này tạo 16 người dùng demo, 2 nhóm, 30 PR và 54 task. Mật khẩu của mọi tài khoản demo là `SEED_DEMO_PASSWORD`, để trống thì là `demo123456789` (0.2.3, theo yêu cầu của Calvin; rủi ro đã chấp nhận, xem SECURITY_REVIEW.md). Đặt lại mật khẩu mọi tài khoản demo (chỉ email `@demo.vbp360.local`): `node dist/db/seed-cli.js --reset-demo-passwords`. Cả hai lệnh bị từ chối khi `NODE_ENV=production`.

## 4. Biến môi trường (API)

| Biến | Bắt buộc | Mặc định | Ghi chú |
|---|:-:|---|---|
| `DATABASE_URL` | ✔ | — | Compose tự ghép từ `POSTGRES_*` |
| `JWT_SECRET` | ✔ | — | ≥ 32 ký tự. Production từ chối giá trị có chữ "change", "example", "placeholder". |
| `CLAMAV_HOST`, `CLAMAV_PORT` | Khuyến nghị | — / 3310 | Địa chỉ clamd để quét mã độc file tải lên. Không đặt thì chỉ có kiểm tra cơ bản tích hợp sẵn. Đã đặt mà không kết nối được thì từ chối tải lên (503). |
| `DOCUMENT_STORAGE_DIR` | Không | `/data/documents` (trong ảnh Docker) | Thư mục lưu tài liệu; compose gắn volume `doc_data`. Cần được sao lưu cùng DB. |
| `DATA_ENCRYPTION_KEY` | Cần cho MFA | — | 32 byte dạng base64. Thiếu thì API MFA trả 503 `MFA_NOT_CONFIGURED`. |
| `NODE_ENV` | | `production` (Compose) | |
| `ENABLE_API_DOCS` | | `false` khi production, `true` khi khác | Bật Swagger tại `/docs` |
| `CORS_ORIGINS` | | rỗng | Danh sách origin, ngăn bởi dấu phẩy. Bản Web đi cùng origin qua nginx nên không cần. |
| `TRUST_PROXY` | | `true` (Compose) | Lấy IP thật từ nginx để rate limit và ghi audit |
| `AUTO_MIGRATE` | | `true` | Chạy migration khi khởi động |
| `LOGIN_RATE_LIMIT_PER_MIN` | | `10` | Số lần đăng nhập / phút / IP |
| `LOGIN_MAX_FAILURES` / `LOGIN_LOCK_MINUTES` | | `5` / `15` | Ngưỡng và thời gian khoá tài khoản |
| `ACCESS_TOKEN_TTL_SEC` | | `900` | Thời hạn access token (giây) |
| `REFRESH_TOKEN_TTL_SEC` | | `604800` (7 ngày) | Thời hạn refresh token (giây) |
| `JWT_ISSUER` | | `vietbank-procurement-360` | |
| `PORT` / `HOST` | | `8080` / `0.0.0.0` | |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | Cần cho SSO Microsoft | — | Bật "Đăng nhập bằng Microsoft". Phải đặt đủ cả ba (thiếu một thì API không khởi động). Tenant và client id là GUID (không nhận `common`). Secret chỉ để ở biến môi trường. Xem `docs/17-m365-copilot-sso.md`. |
| `ENTRA_REDIRECT_URI` | | `APP_BASE_URL` + `/api/v1/auth/sso/entra/callback` | Phải trùng Redirect URI trong app registration; production bắt buộc https. |
| `ENTRA_AUTHORITY` | | `https://login.microsoftonline.com` | Chỉ đổi khi dùng cloud riêng. |
| `SSO_ENTRA_AUTO_LINK_EMAIL` | | `true` | Lần đầu đăng nhập Microsoft, liên kết tài khoản ứng dụng có cùng email/UPN (chỉ trong tenant đã ghim). `false` thì Admin phải liên kết thủ công. |
| `ENTRA_API_AUDIENCE` | Cần cho Copilot | — | Audience của token Microsoft 365 Copilot gửi tới `/api/v1/copilot/*`, ví dụ `api://<client-id>`. Để trống thì API Copilot trả 404. |
| `ENTRA_COPILOT_SCOPE` | | `Procurement.Read` | Scope uỷ quyền bắt buộc trong token Copilot. |

Biến của Compose: `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `WEB_PORT` (mặc định 8088), `APP_VERSION` (tag image, mặc định 0.1.0).

## 5. Build trong mạng doanh nghiệp có proxy

```bash
DOCKER_BUILDKIT=1 docker build --network host \
  --build-arg HTTPS_PROXY=$HTTPS_PROXY \
  --secret id=corp_ca,src=/đường/dẫn/ca-doanh-nghiep.crt \
  -t vbp360-api:0.1.0 backend
docker build -f deploy/web.Dockerfile -t vbp360-web:0.1.0 .
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --no-build
```

Chứng chỉ CA được truyền qua BuildKit secret, nên không nằm lại trong image.

## 5b. Bộ cài LAN cho một máy văn phòng (Phase MN-8)

Dùng khi chạy toàn bộ hệ thống trên **một máy** trong văn phòng, người dùng khác truy cập qua mạng LAN. Máy văn phòng không cần Internet, Flutter hay Node.

```bash
# Máy build (có Flutter + Docker + mạng): tạo bộ cài offline gồm ảnh Docker (API, Web, PostgreSQL), compose, script
deploy/lan/build-bundle.sh            # ra dist/vbp360-lan-<phiên bản>.tar.gz (khoảng 220 MB)
# Máy văn phòng: giải nén rồi
./install.sh --seed-admin             # Linux / macOS
powershell -ExecutionPolicy Bypass -File .\install.ps1 -SeedAdmin -OpenFirewall   # Windows + Docker Desktop
./backup.sh                           # sao lưu CSDL + tài liệu + .env (backup.ps1 trên Windows)
```

`install` tự tạo `.env` với secret ngẫu nhiên (quyền 600), ghi `APP_BASE_URL` theo IP LAN, nạp ảnh, khởi động, chờ `/health`, tạo admin ban đầu; chạy lại với bộ cài mới để cập nhật (giữ `.env` và dữ liệu). Hướng dẫn cho người vận hành, khôi phục và sự cố thường gặp: `deploy/lan/README-LAN.md`. Bản Web dùng cùng origin (`/api/v1` qua nginx) nên không phải build lại khi đổi IP. Kết quả kiểm thử: `docs/test-reports/menu-mn8.md`.

## 6. Vận hành

| Việc | Lệnh / cách làm |
|---|---|
| Xem log | `docker compose -f deploy/docker-compose.yml logs -f api` |
| Sao lưu DB (thủ công) | `docker compose ... exec -T db pg_dump -U vbp -Fc vbp360 > backup_$(date +%F).dump` |
| Khôi phục | Xem `deploy/lan/README-LAN.md` mục 4 (đã diễn tập trên bộ cài LAN ở MN-8: sao lưu › xoá sạch › cài mới › khôi phục, dữ liệu quay lại đủ) |
| Kiểm tra toàn vẹn audit | `GET /api/v1/audit-logs/verify` bằng tài khoản Auditor/Director |
| Nâng cấp | Build image mới → `up -d`. Migration chạy tự động. Không sửa file migration đã chạy, vì checksum sai sẽ làm API dừng khởi động. |
| Mở khoá rate limit khi kiểm thử | Khởi động lại container `api` (bộ đếm lưu trong bộ nhớ) |

## 7. Bắt buộc trước Go-live (chưa làm trong bản 0.1.0)

1. TLS: đặt reverse proxy / load balancer có chứng chỉ của ngân hàng trước container `web`, và bật HSTS.
2. Quản lý secret bằng Vault hoặc tương đương, không dùng file `.env` trên máy chủ.
3. Sao lưu tự động, WAL archiving, và **diễn tập khôi phục**.
4. Rate limit dùng chung (Redis) nếu chạy nhiều bản API.
5. Giám sát và cảnh báo (Prometheus/Grafana hoặc hệ thống của ngân hàng), gửi log tới SIEM.
6. Pentest độc lập. Không còn lỗi Critical/High.
7. Thay logo và màu tạm bằng bộ nhận diện chính thức của Vietbank.

## 8. Bộ cài ứng dụng (chưa build được trong môi trường hiện tại)

| Nền tảng | Lệnh build (khi đủ môi trường) | Cần có |
|---|---|---|
| Windows | `flutter build windows --release`, sau đó đóng gói Inno Setup/MSIX thành `ERP_Procurement_Setup.exe` | Máy Windows 10/11, Visual Studio 2022 (Desktop C++), chứng chỉ code signing |
| Android | `flutter build apk --release` / `flutter build appbundle` | Android SDK, keystore phát hành |
| iOS | `flutter build ipa` | macOS, Xcode, tài khoản Apple Developer, provisioning profile |

Khi build bộ cài cần truyền `--dart-define=API_BASE_URL=https://<máy chủ>/api/v1`, vì app desktop/mobile không chạy cùng origin với API như bản Web.
