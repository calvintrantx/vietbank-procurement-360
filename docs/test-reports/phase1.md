# Báo cáo kiểm thử: bản 0.1.0 (Giai đoạn 1–2)

- **Ngày chạy:** 27/11/2026
- **Môi trường:** Linux container, Node 22, PostgreSQL 16 (Docker), Flutter 3.50.1, Chromium (Playwright)
- **Nguyên tắc:** chỉ ghi "Đạt" cho test **đã thực sự chạy** trong lần này. Hạng mục chưa chạy ghi "Chưa kiểm thử".

## 1. Tổng hợp

| Loại kiểm thử | Công cụ | Số ca | Kết quả |
|---|---|:-:|---|
| Unit (logic thuần) | Vitest | 35 | **35/35 đạt** |
| API / Integration (DB PostgreSQL thật) | Vitest + Fastify inject | 58 | **58/58 đạt** |
| Frontend (widget + unit) | flutter_test | 6 | **6/6 đạt** |
| Phân tích tĩnh | `tsc --noEmit`, `flutter analyze` | — | **0 lỗi, 0 cảnh báo** |
| End-to-end trên trình duyệt (stack Docker thật) | Playwright | 18 bước | **18/18 đạt** |
| Hiệu năng / tải | — | — | Chưa kiểm thử |
| Pentest / quét bảo mật tự động (DAST) | — | — | Chưa kiểm thử |
| Backup / Restore | — | — | Chưa kiểm thử |
| Đa nền tảng (Windows, Android, iOS) | — | — | Chưa kiểm thử (chưa có môi trường build) |
| UAT với người dùng thật | — | — | Chưa kiểm thử |

**Tổng backend: 93/93 ca đạt** (7 file test).

## 2. Độ phủ mã (coverage, backend, V8)

| Phạm vi | Câu lệnh | Nhánh | Hàm | Dòng |
|---|:-:|:-:|:-:|:-:|
| **Toàn bộ** | 77,99% | 71,38% | 86,81% | 81,81% |
| Lõi bảo mật (`src/core`) | 95,94% | 88,37% | 100% | 100% |
| RBAC (`src/core/rbac`) | 91,66% | 84,00% | 100% | 91,30% |
| PR + workflow + phê duyệt (`src/modules/pr`) | 91,60% | 87,42% | 100% | 97,78% |
| Task (`src/modules/tasks`) | 81,81% | 75,49% | 85,71% | 92,57% |
| Xác thực (`src/modules/auth`) | 92,62% | 75,86% | 100% | 100% |

- Mục tiêu "≥ 80% logic nghiệp vụ" **đạt** với các module nghiệp vụ (core, rbac, pr, tasks, auth).
- Số liệu toàn bộ thấp hơn vì `src/db/seed.ts` và `migrate.ts` hiển thị 0%. Hai file này chạy ở bước global setup (tiến trình riêng) nên V8 không ghi nhận, nhưng **đã được chạy thật** mỗi lần test (tạo lại DB test từ đầu).
- Frontend chưa đo coverage.

## 3. Danh sách ca kiểm thử backend

### 3.1 Unit: `workflow.test.ts` (9)
Thứ tự bước chính; submit chỉ từ DRAFT; `advance` không bỏ qua phê duyệt; `submit_for_approval` chỉ từ EVALUATION/NEGOTIATION; approve/reject chỉ ở APPROVAL, reject bắt buộc lý do; hold/resume quay về đúng bước; cancel từ mọi trạng thái chưa kết thúc; danh sách hành động hợp lệ theo trạng thái; tính tiến độ sau chuyển bước.

### 3.2 Unit: `approval.test.ts` (9)
Chọn bước theo giá trị với cận trên loại trừ; số rất lớn không sai số (BigInt); ưu tiên quy tắc theo loại PR; báo lỗi rõ khi không có quy tắc phù hợp; Maker-Checker: đúng vai trò; chặn người tạo / người đề nghị / PIC / Backup PIC; chặn sai vai trò; chặn một người duyệt hai bước; lỗi khi không còn bước chờ.

### 3.3 Unit: `security.test.ts` (17)
- scrypt và chính sách mật khẩu.
- TOTP khớp test vector RFC 6238; chỉ chấp nhận lệch ±1 bước; base32.
- AES-256-GCM phát hiện sửa đổi dữ liệu mã hoá.
- Canonical JSON và hash audit; diff.
- Mọi quyền của vai trò đều có trong danh mục.
- Admin không phê duyệt / đọc hồ sơ mật / xem tài chính.
- Guest chỉ có phạm vi được cấp.
- Phát hiện SoD; gộp quyền theo phạm vi rộng nhất.
- SQL phạm vi được tham số hoá.
- Bắt buộc secret từ biến môi trường; tắt API docs khi production.

### 3.4 API: `auth.test.ts` (12)
- Đăng nhập đúng; username không phân biệt hoa thường.
- Cùng thông báo lỗi cho user không tồn tại và sai mật khẩu (chống dò tài khoản).
- Khoá tài khoản sau 5 lần sai, có ghi audit.
- Từ chối token thiếu hoặc bị sửa.
- Xoay vòng refresh token, thu hồi cả họ token khi bị dùng lại; logout thu hồi token.
- Đổi mật khẩu: kiểm tra chính sách và thu hồi phiên.
- **Mới:** tài khoản bắt buộc đổi mật khẩu bị chặn mọi API (403 `PASSWORD_CHANGE_REQUIRED`) cho tới khi đổi.
- MFA TOTP đầu cuối (secret được mã hoá khi lưu).
- Security headers; rate limit đăng nhập.

### 3.5 API: `rbac.test.ts` (16)
- Purchaser chỉ thấy PR mình tham gia.
- IDOR/BOLA trả 404.
- Team Lead thấy cả nhóm, không thấy nhóm khác.
- Guest chỉ thấy PR được cấp, trường tài chính bị che.
- Admin không truy cập PR / phê duyệt / audit.
- Legal không thấy trường tài chính.
- Hồ sơ mật ẩn với Finance/Legal, hiện với Auditor/Director và người tham gia.
- Auditor chỉ đọc; số liệu dashboard theo phạm vi.
- Purchaser không quản lý user.
- Chặn vi phạm SoD khi tạo user.
- Admin không tự nâng quyền.
- User bị vô hiệu hoá mất quyền ngay.
- Có API ma trận quyền.
- ID sai định dạng / trường lạ được xử lý an toàn.
- Ký tự SQL trong ô tìm kiếm được xử lý như dữ liệu.

### 3.6 API: `pr.test.ts` (16)
- Mã PR tuần tự.
- Kiểm tra trường bắt buộc trước khi gửi.
- **Luồng đầy đủ DRAFT → CLOSED với phê duyệt 2 bước (500 triệu VND).**
- Người tạo không tự duyệt.
- Reject về NEGOTIATION và mở vòng mới.
- Hold bắt buộc lý do, resume quay về đúng bước.
- Chỉ Manager/Director được huỷ.
- Requestor tạo/gửi được nhưng không sửa sau khi gửi.
- Optimistic locking.
- Mã không trùng khi tạo đồng thời.
- Đổi deadline bắt buộc lý do và lưu lịch sử.
- Quy đổi ngoại tệ sang VND chính xác.
- Purchaser không đổi PIC, Team Lead đổi được.
- Chỉ xoá mềm PR ở DRAFT.
- Cấp/thu hồi quyền xem cho Guest.
- Lọc và phân trang.

### 3.7 API: `task-audit.test.ts` (14)
- Team Lead chỉ giao việc trong nhóm.
- Purchaser cập nhật tiến độ / trạng thái / ngày hoàn thành nhưng không đổi người phụ trách hoặc deadline.
- Đổi deadline bắt buộc lý do.
- Subtask một cấp; task cha không đóng được khi subtask còn mở.
- Checklist, bình luận.
- IDOR giữa các nhóm.
- Lọc task của tôi và task quá hạn.
- Audit ghi trước/sau.
- DB chặn UPDATE/DELETE/TRUNCATE trên `audit_logs`.
- Kiểm tra chuỗi hash và phát hiện sửa đổi.
- Chỉ người có `audit.read` mới xem audit.
- Master data; chỉ Admin sửa Approval Matrix (có kiểm tra khoảng giá trị).
- Health / readiness.

## 4. Frontend: `flutter test` (6)

1. Splash → Login có thương hiệu và "Designed by Calvin Tran"; kiểm tra phía client; sai mật khẩu báo lỗi; đăng nhập vào Dashboard; định dạng "60,1 tỷ"; đổi sang tiếng Anh.
2. **Mới:** tài khoản bắt buộc đổi mật khẩu bị chuyển vào màn hình Đổi mật khẩu, không vào được Dashboard. Có kiểm tra chính sách mật khẩu và mật khẩu nhập lại; sai mật khẩu hiện tại báo lỗi nhưng **không mất phiên**; đổi thành công thì đăng xuất kèm thông báo.
3. Định dạng tiền và ngày (vi/en).
4. Từ điển vi/en (hiện có 142 khoá giao diện mỗi ngôn ngữ, cộng 51 nhãn danh mục, cùng bộ khoá).
5. ApiClient tự làm mới token một lần khi gặp 401 rồi gửi lại.
6. ApiClient chuyển lỗi API thành `ApiException`.

## 5. End-to-end (Playwright, stack Docker: nginx + API + PostgreSQL)

Lệnh chạy:

```bash
E2E_PSQL="docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec -T db psql -U vbp -d vbp360 -c" \
BASE_URL=http://localhost:8088 node e2e/smoke.mjs
```

| # | Bước | Kết quả |
|:-:|---|:-:|
| 1 | Màn hình Login tải được | Đạt |
| 2 | "Designed by Calvin Tran" trên Login | Đạt |
| 3 | Sai mật khẩu trả HTTP 401 | Đạt |
| 4 | Sai mật khẩu hiển thị thông báo | Đạt |
| 5 | Đúng mật khẩu trả HTTP 200 | Đạt |
| 6 | Manager vào Dashboard | Đạt |
| 7 | Ghi công ở footer/sidebar | Đạt |
| 8 | Danh sách PR có dữ liệu | Đạt |
| 9 | Chi tiết PR có thanh quy trình và nút phê duyệt | Đạt |
| 10 | Kanban task hiển thị | Đạt |
| 11 | Đổi sang tiếng Anh | Đạt |
| 12 | Giao diện mobile (Purchaser) | Đạt |
| 13 | Admin vào thẳng màn hình Người dùng & Phân quyền | Đạt |
| 14 | Menu của Admin không có module PR | Đạt |
| 15 | Tài khoản bắt buộc đổi mật khẩu bị chuyển vào màn hình Đổi mật khẩu | Đạt |
| 16 | Gọi API không có token bị từ chối (401) | Đạt |
| 17 | Không vi phạm Content Security Policy | Đạt |
| 18 | Không có lỗi JavaScript chưa xử lý (chỉ có lỗi 401 cố ý của bước 3 và 16) | Đạt |

Ảnh chụp màn hình: `docs/screenshots/01-login.png` … `09-change-password.png`.

## 6. Lỗi phát hiện và đã sửa trong quá trình kiểm thử

| # | Mức độ | Mô tả | Trạng thái |
|:-:|---|---|---|
| 1 | **High** | Khi phát hiện refresh token bị dùng lại, lệnh thu hồi cả họ token bị rollback cùng lỗi trả về, nên token bị đánh cắp vẫn dùng được | Đã sửa; có test |
| 2 | **High** | Cờ "bắt buộc đổi mật khẩu" (Admin ban đầu, user mới) chưa được thực thi, và app chưa có màn hình đổi mật khẩu | Đã sửa (API + màn hình); có test API, widget và E2E |
| 3 | Medium | Sai mật khẩu hiện tại / sai OTP (HTTP 401) khiến app thử làm mới token, có thể đăng xuất người dùng | Đã sửa: chỉ làm mới khi mã lỗi là `UNAUTHORIZED`; có widget test |
| 4 | Medium | Guest được cấp quyền nhưng không thấy hồ sơ mật được cấp | Đã sửa; cấp quyền hồ sơ mật cần `pr.read_confidential` |
| 5 | Medium | Dashboard dùng chung bộ tham số SQL giữa các truy vấn, gây lỗi số tham số | Đã sửa |
| 6 | Low | Logo tràn khung ở sidebar hẹp; font thiếu glyph mũi tên | Đã sửa |

**Lỗi Critical/High còn mở: 0** (trong phạm vi đã kiểm thử). Phạm vi chưa kiểm thử ở mục 1 vẫn có thể còn lỗi.
