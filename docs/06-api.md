# 06. Tài liệu API (REST)

- **Base URL:** `/api/v1`. Khi đi qua nginx của stack Docker: `http://<máy chủ>:8088/api/v1`.
- **Đặc tả OpenAPI đầy đủ:** bật `ENABLE_API_DOCS=true` rồi mở `/docs` (Swagger UI) trên container API. Mặc định **tắt trong production** để không lộ bề mặt tấn công.
- **Định dạng:** JSON UTF-8. Ngày `YYYY-MM-DD`. Tiền tệ trả về dạng **chuỗi** (ví dụ `"1500000.00"`) để không mất độ chính xác.
- **Xác thực:** header `Authorization: Bearer <accessToken>`.

## 1. Định dạng lỗi

```json
{ "error": { "code": "VERSION_CONFLICT", "message": "The record was modified by someone else...", "details": { "currentVersion": 4 } } }
```

| HTTP | Ý nghĩa | Mã thường gặp |
|:-:|---|---|
| 400 | Dữ liệu không hợp lệ | `VALIDATION_ERROR`, `WEAK_PASSWORD`, `DEADLINE_REASON_REQUIRED`, `COMMENT_REQUIRED`, `SOD_CONFLICT` |
| 401 | Chưa xác thực / sai thông tin | `UNAUTHORIZED` (token hết hạn → gọi `/auth/refresh`), `INVALID_CREDENTIALS`, `MFA_REQUIRED`, `INVALID_OTP` |
| 403 | Không đủ quyền / vi phạm kiểm soát | `FORBIDDEN`, `SOD_VIOLATION`, `APPROVER_ROLE_REQUIRED`, `PASSWORD_CHANGE_REQUIRED`, `ASSIGN_OUT_OF_SCOPE` |
| 404 | Không tồn tại **hoặc ngoài phạm vi được xem** | `NOT_FOUND` |
| 409 | Xung đột trạng thái | `VERSION_CONFLICT`, `INVALID_TRANSITION`, `FINANCIAL_LOCKED`, `SUBTASKS_OPEN`, `DUPLICATE` |
| 422 | Thiếu điều kiện nghiệp vụ | `PR_INCOMPLETE`, `PIC_REQUIRED`, `BUDGET_REQUIRED` |
| 423 | Tài khoản đang bị khoá | `ACCOUNT_LOCKED` |
| 429 | Vượt giới hạn tần suất | `RATE_LIMITED` |

## 2. Danh sách endpoint

### Hệ thống (không cần token)
| Method | Đường dẫn | Mô tả |
|---|---|---|
| GET | `/health` | Liveness |
| GET | `/ready` | Readiness (kiểm tra kết nối DB) |

### Xác thực `/api/v1/auth`
| Method | Đường dẫn | Mô tả |
|---|---|---|
| POST | `/login` | `{username, password, otp?}` → `{accessToken, refreshToken, expiresIn, user}`. Có rate limit. |
| POST | `/refresh` | `{refreshToken}` → cặp token mới (xoay vòng). Dùng lại token cũ sẽ thu hồi cả họ token. |
| POST | `/logout` | `{refreshToken}` → 204 |
| GET | `/me` | Thông tin người dùng, vai trò, quyền và phạm vi |
| POST | `/change-password` | `{currentPassword, newPassword}` → 204, thu hồi mọi phiên |
| POST | `/mfa/setup` | Tạo secret TOTP, trả `otpauthUrl` |
| POST | `/mfa/enable` | `{otp}` → bật MFA |

> Tài khoản có cờ `mustChangePassword` chỉ gọi được `/auth/me` và `/auth/change-password`. Mọi API khác trả 403 `PASSWORD_CHANGE_REQUIRED`.

### Người dùng và vai trò
| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/users?q=&team_id=&include_inactive=` | `user.read` | Danh sách người dùng |
| POST | `/users` | `user.manage` | Tạo người dùng (kiểm tra chính sách mật khẩu và SoD; bắt buộc đổi mật khẩu lần đầu) |
| PATCH | `/users/:id` | `user.manage` | Sửa, khoá/mở khoá, gán vai trò. Không tự đổi quyền của mình. |
| GET | `/roles` | `user.read` | Vai trò, quyền và ma trận phân quyền hiện hành |

### Master data `/api/v1/master`
| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/all` | `master.read` | Đơn vị, nhóm, ngành hàng, dự án, tiền tệ, ngày lễ, danh mục enum |
| GET | `/package-types` | `master.read` | Danh mục Gói mua sắm (kèm số PR đang dùng) |
| POST | `/package-types` | `master.manage` | Thêm gói mua sắm (mã, tên Việt / Anh, cách tính giá `ITEMIZED` / `LUMP_SUM` / `MIXED`), ghi audit |
| PATCH | `/package-types/:code` | `master.manage` | Sửa tên, thứ tự, ngừng dùng; không đổi cách tính giá khi đã có PR dùng (`PACKAGE_TYPE_IN_USE`) |
| GET | `/approval-matrix` | `master.read` | Approval Matrix |
| POST | `/approval-matrix/proposals` | `master.manage` | Maker: đề xuất ma trận mới (mỗi mục có `level_name`, `approver_user_id` tuỳ chọn). Kiểm tra: dải giá trị liên tục từ 0 đến không giới hạn, cấp liên tục 1..n, vai trò hợp lệ (không ADMIN/GUEST/AUDITOR/REQUESTOR), người chỉ định phải đang hoạt động và có đúng vai trò. Chưa có hiệu lực |
| GET | `/approval-matrix/proposals` | `master.read` | 50 đề xuất gần nhất |
| POST | `/approval-matrix/proposals/:id/decision` | `master.approve_config` | Checker `approve` / `reject` (reject cần `comment`). Người đề xuất không được tự duyệt (403 `SOD_VIOLATION`). Duyệt xong ma trận mới có hiệu lực cho lần trình duyệt sau; PR đang trình giữ các bước đã tạo. Endpoint `PUT /approval-matrix` cũ đã bị gỡ |

### Nhà cung cấp `/api/v1/vendors`

| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/` | `vendor.read` | Danh sách, tìm theo mã / tên / MST, lọc `status` |
| GET | `/:id` | `vendor.read` | Chi tiết + thẩm định + bảng chấm điểm + điểm trung bình |
| POST | `/` | `vendor.manage` | Tạo (mã tự sinh `NCC-nnnnn`; MST 10 hoặc 13 số, trùng trả 409 `DUPLICATE_TAX_CODE`) |
| PATCH | `/:id` | `vendor.manage` | Sửa; đổi trạng thái (gồm `BLACKLISTED`) bắt buộc `status_reason`. NCC danh sách đen bị chặn khỏi TTMS và hợp đồng |
| POST | `/:id/due-diligence` | `vendor.manage` | Ghi nhận thẩm định (`LEGAL`, `FINANCIAL`, `TAX`, `REFERENCE`, `SECURITY`, `OTHER`; kết quả `PASS` / `CONDITIONAL` / `FAIL`) |
| POST | `/:id/scorecards` | `vendor.manage` | Chấm điểm theo kỳ `YYYY-Qn` / `Hn` / `FY`, 5 tiêu chí thang 1 đến 5, tổng trên 100 (30/25/20/15/10); trùng kỳ trả 409 |

### PR `/api/v1/prs`
| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/` | `pr.read` | Lọc: `q, status (nhiều giá trị, ngăn bởi dấu phẩy), priority, pr_type, expense_type, pic_id, department_id, category_id, overdue, mine, active`. Sắp xếp: `sort` ∈ created_at, deadline, code, priority, status, progress, budget, updated_at (`budget` chỉ khi có `pr.view_financial` phạm vi ALL), `order`. Phân trang: `page`, `page_size` ≤ 200. |
| GET | `/:id` | `pr.read` | Chi tiết + `allowed_actions`, lịch sử, phê duyệt, đổi deadline, cấp quyền, `masked_fields` |
| POST | `/` | `pr.create` | Tạo PR (DRAFT) |
| GET | `/:id/approval-sheet` | `pr.read` | Phiếu trình ký PDF (khung stamp tên + ngày giờ theo bản ghi phê duyệt vòng mới nhất, ô ký tay). Cùng điều kiện phạm vi như chi tiết PR (ngoài phạm vi: 404); ghi audit `pr.approval_sheet_printed` |
| PATCH | `/:id` | `pr.update` | Sửa; bắt buộc `version`; đổi deadline cần `deadline_change_reason` |
| DELETE | `/:id` | `pr.delete` | Xoá mềm (chỉ DRAFT) |
| POST | `/:id/transitions` | theo hành động | `{action, comment?, version}`. Hành động: submit, return_to_draft, advance, submit_for_approval, approve, reject, hold, resume, cancel |
| POST | `/:id/grants` | `pr.assign` | `{user_id, expires_at?}`: cấp quyền xem hồ sơ (hồ sơ mật cần thêm `pr.read_confidential`) |
| DELETE | `/:id/grants/:userId` | `pr.assign` | Thu hồi quyền xem |

### Task `/api/v1/tasks`
| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/` | `task.read` | Lọc: `q, status, assignee_id, pr_id, mine, overdue, top_level`; `page_size` ≤ 500 |
| GET | `/:id` | `task.read` | Chi tiết + subtask, checklist, bình luận, lịch sử deadline |
| POST | `/` | `task.create` | Tạo task / subtask (`parent_task_id`) |
| PATCH | `/:id` | `task.update` / `task.assign` | Cập nhật; bắt buộc `version` |
| DELETE | `/:id` | `task.delete` | Xoá mềm (kèm subtask) |
| POST | `/:id/checklist` | `task.update` hoặc `task.assign` | Thêm mục checklist |
| PATCH | `/:id/checklist/:itemId` | `task.update` hoặc `task.assign` | Đánh dấu / sửa mục checklist |
| POST | `/:id/comments` | `task.comment` | Bình luận |

### Dashboard và Audit
| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/dashboard/summary` | `dashboard.read` | KPI PR và task theo phạm vi người xem |
| GET | `/audit-logs?entity=&entity_id=&actor_id=&action=&page=&page_size=` | `audit.read` | Tra cứu nhật ký |
| GET | `/audit-logs/verify` | `audit.read` | Kiểm tra toàn vẹn chuỗi hash: `{valid, checked, brokenAtId?, reason?}` |

## 3. Ví dụ

```bash
# Đăng nhập
curl -s -X POST http://localhost:8088/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"manager","password":"<mật khẩu>"}'

# Danh sách PR quá hạn, sắp theo deadline
curl -s 'http://localhost:8088/api/v1/prs?overdue=true&sort=deadline&order=asc' \
  -H "authorization: Bearer $TOKEN"

# Chuyển bước (gửi kèm version hiện tại để chống ghi đè)
curl -s -X POST http://localhost:8088/api/v1/prs/<id>/transitions \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"action":"advance","version":3}'
```
