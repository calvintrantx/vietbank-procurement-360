# 01. Kiến trúc hệ thống: VIETBANK PROCUREMENT 360

> Phiên bản tài liệu: 0.1.0, cập nhật 27/11/2026. Phạm vi: Giai đoạn 1 (Kiến trúc) và Giai đoạn 2 (RBAC, PR, Task ở mức cơ bản) theo lộ trình 7 giai đoạn trong `05-roadmap.md`.
> Trạng thái: phần đã triển khai được ghi rõ. Phần thuộc các giai đoạn sau được đánh dấu **[Kế hoạch]**.

## 1. Mục tiêu kiến trúc

| Yêu cầu | Cách đáp ứng |
|---|---|
| Triển khai tập trung, on-premise / private cloud | Docker Compose gồm 3 container (db, api, web). Có thể chuyển lên Kubernetes ở giai đoạn sau. |
| Đa nền tảng (Web, Windows, Android, iOS) | Một codebase Flutter. Bản Web đã build và kiểm thử. Bản Windows/Android/iOS chưa build vì thiếu môi trường (xem `PROJECT_STATUS.md`). |
| Song ngữ Việt / Anh | Bộ từ điển `vi`/`en` trong `frontend/lib/core/i18n.dart` (142 khoá giao diện + 51 nhãn danh mục mỗi ngôn ngữ; test tự động kiểm tra hai bộ khoá khớp nhau). |
| Đa tiền tệ | Bảng `currencies` có tỷ giá. PR lưu nguyên tệ + tỷ giá chụp tại thời điểm nhập (`fx_rate_to_vnd`) + giá trị quy đổi VND. |
| Bảo mật kiểu ngân hàng | RBAC theo module / bản ghi / trường / hành động, Maker-Checker, SoD, least privilege, audit trail chống sửa đổi. |
| Mở rộng theo giai đoạn | Backend chia module (`src/modules/*`), migration đánh số tuần tự, API có phiên bản `/api/v1`. |

## 2. Sơ đồ tổng thể

```mermaid
flowchart LR
  subgraph Clients["Client (Flutter)"]
    W[Web browser]
    WD[Windows .exe - Kế hoạch]
    AN[Android APK/AAB - Kế hoạch]
    IO[iOS - Kế hoạch]
  end
  subgraph DMZ["Mạng frontend"]
    NG["web: nginx 1.27 (non-root)<br/>Flutter Web tĩnh + CSP<br/>proxy /api -> api:8080"]
  end
  subgraph APP["Mạng backend (internal: true)"]
    API["api: Node 22 + Fastify 5<br/>REST /api/v1, JWT, RBAC"]
    DB[("db: PostgreSQL 16")]
  end
  W -- HTTPS (TLS tại reverse proxy của ngân hàng) --> NG
  WD & AN & IO -. HTTPS .-> NG
  NG --> API
  API --> DB
```

- Mạng `backend` được khai báo `internal: true`, nên container `db` không có đường ra/vào trực tiếp từ bên ngoài.
- Chỉ container `web` mở cổng (mặc định `8088 -> 8080`).
- TLS nên được kết thúc ở reverse proxy / load balancer của ngân hàng phía trước `web`. Bản 0.1.0 chưa cấu hình chứng chỉ TLS (**[Kế hoạch]** Giai đoạn 7).

## 3. Công nghệ

| Lớp | Công nghệ | Ghi chú |
|---|---|---|
| Frontend | Flutter 3.50.1 (Dart), provider, go_router, http, intl | Material qua `package:material_ui`. Font Be Vietnam Pro đóng gói sẵn (giấy phép OFL), chạy offline, không gọi CDN. |
| Backend | Node.js 22, TypeScript 7, Fastify 5, TypeBox | Kiểm tra schema đầu vào cho mọi route. |
| Xác thực | JWT HS256 (`jose`), access token 15 phút, refresh token xoay vòng | Refresh token chỉ lưu dạng hash SHA-256. Phát hiện tái sử dụng sẽ thu hồi cả "họ" token. |
| Mật khẩu | scrypt (N=16384, r=8, p=1) | Chính sách: 12–128 ký tự, có chữ hoa, chữ thường, số và ký tự đặc biệt. |
| MFA | TOTP (RFC 6238), tự triển khai | Secret mã hoá AES-256-GCM bằng `DATA_ENCRYPTION_KEY`. |
| CSDL | PostgreSQL 16 | Migration SQL có checksum và advisory lock. |
| Kiểm thử | Vitest (backend), flutter_test (frontend), Playwright (E2E) | Kết quả ở `docs/test-reports/phase1.md`. |
| Triển khai | Docker, Docker Compose, nginx | Image chạy user không phải root, có HEALTHCHECK. |

## 4. Cấu trúc mã nguồn

```
vietbank-procurement-360/
├── backend/
│   ├── migrations/            # 001_core_rbac.sql, 002_master_pr_task.sql
│   ├── src/
│   │   ├── app.ts             # buildApp: plugin bảo mật, xác thực, error handler, đăng ký route
│   │   ├── server.ts          # khởi động, auto-migrate, graceful shutdown
│   │   ├── config.ts          # đọc & kiểm tra biến môi trường
│   │   ├── core/              # audit, crypto, password, errors, rbac/{catalog,policy}
│   │   ├── db/                # pool, migrate, seed (+ CLI)
│   │   └── modules/           # auth, users, master, pr, tasks, dashboard, audit
│   └── test/                  # unit/ và api/ (chạy với PostgreSQL thật)
├── frontend/                  # Flutter app (lib/core, lib/widgets, lib/screens)
├── deploy/                    # docker-compose.yml, web.Dockerfile, nginx.conf, .env.example
├── e2e/smoke.mjs              # kiểm thử end-to-end bằng Playwright
└── docs/                      # tài liệu này + screenshots + test-reports
```

## 5. Luồng xử lý một request

1. **nginx** thêm security headers (CSP, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy, Permissions-Policy) và chuyển `/api/*` tới `api:8080`.
2. **Fastify** chạy `helmet`, CORS (chỉ origin trong `CORS_ORIGINS`), rate limit toàn cục 600 request/phút/IP. Riêng đăng nhập: `LOGIN_RATE_LIMIT_PER_MIN`, mặc định 10.
3. **authenticate**: kiểm tra JWT (issuer, audience `vbp360-api`, `typ=access`). Sau đó **đọc lại người dùng và quyền từ DB ở mỗi request** (`loadPrincipal`). Vì vậy khoá tài khoản hoặc đổi quyền có hiệu lực ngay, không phải chờ token hết hạn.
4. **Route** kiểm tra quyền (`requirePerm`). Truy vấn dữ liệu luôn kèm điều kiện phạm vi dạng SQL (`prAccessCond`, `taskAccessCond`). Bản ghi ngoài phạm vi trả về **404** (không lộ sự tồn tại, chống IDOR).
5. **Service** thực hiện nghiệp vụ trong transaction. Mọi thay đổi ghi `audit_logs` (giá trị trước/sau, IP, user agent) trong **cùng transaction**.
6. **Error handler** trả về định dạng thống nhất `{ "error": { "code", "message", "details?" } }`. Lỗi 5xx không lộ stack trace.

## 6. Thiết kế bảo mật (đã triển khai trong bản 0.1.0)

| Kiểm soát | Triển khai | Kiểm thử |
|---|---|---|
| RBAC 4 tầng | Module + hành động: mã quyền `module.action`. Bản ghi: phạm vi `own/team/department/all/granted`. Trường: che trường tài chính khi thiếu `pr.view_financial`. | `test/api/rbac.test.ts` |
| Least privilege | Người dùng mới chưa có quyền gì. Admin chỉ có quyền quản trị tài khoản / cấu hình. | rbac.test.ts |
| Admin không đọc hồ sơ mật, không phê duyệt, không xem tài chính | ADMIN không có `pr.*`. Hồ sơ mật cần `pr.read_confidential`, hoặc là người tham gia, hoặc được cấp quyền theo hồ sơ. | rbac.test.ts |
| Maker-Checker | Người tạo / người đề nghị / PIC / Backup PIC không được phê duyệt PR đó. Một người không duyệt 2 bước trong cùng vòng. | `approval.test.ts`, `pr.test.ts` |
| SoD khi gán vai trò | 10 cặp vai trò xung đột bị chặn (`SOD_CONFLICTS`). Không tự đổi quyền của chính mình. | rbac.test.ts |
| Chống brute force | Rate limit đăng nhập. Sai liên tiếp 5 lần thì khoá tài khoản 15 phút (cấu hình được). Kẻ tấn công không phân biệt được user tồn tại hay không (vẫn chạy hash giả). | `auth.test.ts` |
| Phiên đăng nhập | Access token 15 phút. Refresh token xoay vòng; dùng lại token cũ sẽ thu hồi cả họ token. | auth.test.ts |
| Audit trail | Bảng `audit_logs` chỉ cho INSERT (trigger chặn UPDATE/DELETE/TRUNCATE). Chuỗi hash SHA-256 nối tiếp, có API kiểm tra toàn vẹn `/audit-logs/verify`. | `task-audit.test.ts` |
| Chống SQL Injection | 100% truy vấn tham số hoá (`SqlParams`). Cột sắp xếp lấy từ whitelist. | pr.test.ts |
| Xung đột cập nhật đồng thời | Optimistic locking bằng cột `version`, trả 409 `VERSION_CONFLICT`. | pr.test.ts |
| Secrets | Không hard-code. `JWT_SECRET` ≥ 32 ký tự, từ chối giá trị mẫu khi chạy production. `.env` không commit. | `security.test.ts` |

**Chưa triển khai (Kế hoạch):** SSO/LDAP/AD, quét mã độc file đính kèm, mã hoá cột ở mức DB (ngoài MFA secret), WAF, SIEM, backup/restore tự động, kiểm thử xâm nhập độc lập.

## 7. Quyết định kiến trúc chính (ADR tóm tắt)

| # | Quyết định | Lý do | Đánh đổi |
|---|---|---|---|
| ADR-01 | Kiểm tra phạm vi dữ liệu bằng điều kiện SQL thay vì lọc sau khi truy vấn | Không thể "quên lọc", phân trang và đếm đúng, hiệu năng tốt | Câu SQL dài hơn. Bù lại bằng test RBAC. |
| ADR-02 | Đọc lại quyền từ DB ở mỗi request | Thu hồi quyền có hiệu lực ngay (yêu cầu ngân hàng) | Thêm 1–2 truy vấn mỗi request. Có thể cache ngắn hạn sau này. |
| ADR-03 | Audit trong cùng transaction với nghiệp vụ, có chuỗi hash | Không có thay đổi nào thiếu audit. Phát hiện được sửa xoá | Ghi audit tuần tự (advisory lock), phù hợp quy mô phòng mua sắm. |
| ADR-04 | Lưu tiền bằng `numeric(20,2)`, so sánh bằng BigInt | Không sai số dấu phẩy động | Cần chuyển kiểu ở API (trả về chuỗi). |
| ADR-05 | Approval Matrix cấu hình trong DB | Thay đổi hạn mức không cần sửa code | Cần kiểm soát thay đổi (đã audit, chỉ `master.manage`). |
| ADR-06 | Flutter một codebase cho 4 nền tảng | Đúng ưu tiên trong yêu cầu, giảm chi phí bảo trì | Bản desktop/mobile cần môi trường build riêng. |

## 8. Phi chức năng

- **Hiệu năng:** chưa đo tải. **[Kế hoạch]** Giai đoạn 7: k6/JMeter với mục tiêu p95 < 500 ms ở 200 người dùng đồng thời.
- **Sẵn sàng:** `/health` (liveness) và `/ready` (kiểm tra DB) phục vụ orchestrator. Có graceful shutdown.
- **Sao lưu:** chưa triển khai. **[Kế hoạch]** `pg_dump` định kỳ + WAL archiving, diễn tập khôi phục.
- **Nhật ký:** log JSON (pino) ra stdout, có `reqId`. Không ghi mật khẩu/token (redact `authorization`, `password`, `refreshToken`).
