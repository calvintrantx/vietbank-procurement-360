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

### RFQ / RFP `/api/v1/rfqs`

Phạm vi theo quyền xem PR của hồ sơ gốc (ngoài phạm vi: 404). Mọi thao tác ghi đều có audit `rfq.*`.

| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/` | `rfq.read` | Danh sách (lọc `pr_id`, `status`) |
| GET | `/:id` | `rfq.read` | Chi tiết: hạng mục, NCC được mời, bảng so sánh, `can_manage`, `can_award` |
| POST | `/` | `rfq.manage` | Tạo theo `pr_id`; hạng mục lấy từ dòng PR (hoặc 1 hạng mục trọn gói); `vendor_ids` tuỳ chọn |
| POST | `/:id/invitations` | `rfq.manage` | Mời NCC (chỉ `ACTIVE`; danh sách đen: 422 `VENDOR_NOT_ACTIVE`) |
| POST | `/:id/issue` | `rfq.manage` | DRAFT › ISSUED (cần ít nhất 1 NCC) |
| POST | `/:id/quotes` | `rfq.manage` | Ghi nhận báo giá của NCC được mời (phải báo đủ mọi hạng mục, mỗi NCC một báo giá; tổng tính bằng numeric, VAT theo `vat_rate`) |
| GET | `/:id/comparison` | `rfq.read` | So sánh: giá thấp nhất từng hạng mục, tổng, xếp hạng, chênh lệch % so với giá thấp nhất, cờ `fewer_than_three` |
| POST | `/:id/close` | `rfq.manage` | ISSUED › CLOSED (cần ít nhất 1 báo giá) |
| POST | `/:id/award` | `rfq.award` | CLOSED › AWARDED. Người tạo RFQ không được tự chọn (403 `SOD_VIOLATION`). Cần `reason` ≥ 10 ký tự nếu không chọn giá thấp nhất hoặc có dưới 3 báo giá (422 `AWARD_REASON_REQUIRED`) |
| GET | `/:id/ttms-draft` | `rfq.read` | Dữ liệu điền sẵn cho `POST /ttms` (dòng PR hoặc `pr_id` + giá NCC đã chọn) |
| POST | `/:id/cancel` | `rfq.manage` | Huỷ (cần lý do; không huỷ khi đã chọn NCC) |

**Phase MN-4a** (RFI, RFx độc lập, phiên bản báo giá, đánh giá, Savings). Phạm vi: RFx gắn PR theo quyền xem PR; RFx độc lập theo `rfq.read` (own = người tạo, team = người tạo cùng tổ, department = đơn vị của RFx, all); người tạo luôn thấy; RFx mật chỉ người tạo / `rfq.read` all / `pr.read_confidential` all.

| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/?kind&standalone&q` | `rfq.read` | Lọc thêm loại RFI / RFQ / RFP, RFx độc lập, tìm theo mã / tiêu đề |
| POST | `/` | `rfq.manage` | `pr_id` tuỳ chọn; không có PR thì cần `items` (`422 ITEMS_REQUIRED`), `department_id` mặc định đơn vị người lập (đơn vị khác: `403 DEPARTMENT_OUT_OF_SCOPE` trừ `rfq.manage` all). Thêm `kind` RFI, `clarification_deadline` (`422 CLARIFICATION_AFTER_DUE`), `evaluation_method`, `technical_weight` + `commercial_weight` (`422 WEIGHTS_SUM`, `WEIGHTS_REQUIRED`; RFI không có trọng số: `422 RFI_NO_EVALUATION`), `is_confidential`, `category_id`; hạng mục thêm `specification`, `oem`, `brand`, `model`, `sku`, `compliance_requirement` |
| PATCH | `/:id` | `rfq.manage` | Bắt buộc `version` (`409 VERSION_CONFLICT`); chỉ khi Nháp (`409 RFQ_NOT_DRAFT`): tiêu đề, mô tả, hạn, ngành hàng, phương pháp / trọng số, độ mật |
| POST | `/:id/link-pr` | `rfq.manage` | `{pr_id, version}`; một lần (`409 RFQ_ALREADY_LINKED`), PR phải xem được và còn mở |
| POST | `/:id/quotes` | `rfq.manage` | Thêm `other_costs`, `other_costs_note`, `quote_ref`, `quote_date`; báo giá đầu tiên là phiên bản 1 INITIAL |
| POST | `/:id/quotes/:quoteId/revisions` | `rfq.manage` | `{kind: REVISED (khi ISSUED) / NEGOTIATED (khi CLOSED, không cho RFI), lines, ...}`; chỉ phiên bản hiện hành (`409 QUOTE_NOT_CURRENT`); phiên bản cũ giữ nguyên |
| GET | `/:id/quotes/history` | `rfq.read` | Mọi phiên bản báo giá |
| PUT | `/:id/evaluations/:vendorId` | `rfq.manage` | `{technical_score 0–100, note?}`; chỉ phương pháp WEIGHTED, khi ISSUED / CLOSED, NCC phải có báo giá |
| GET | `/:id/comparison` | `rfq.read` | Chỉ phiên bản hiện hành; thêm `recommended_vendor_id` và `evaluation` {method, weights, complete, rows: tco, commercial_score, technical_score, weighted_score, rank} |
| POST | `/:id/award` | `rfq.award` | `422 RFI_NO_AWARD`; WEIGHTED chưa chấm đủ `422 EVALUATION_INCOMPLETE`; lý do bắt buộc khi không chọn NCC được đề xuất hoặc dưới 3 báo giá |
| POST | `/:id/close` | `rfq.manage` | RFI đóng được khi chưa có báo giá |
| GET | `/:id/ttms-draft` | `rfq.read` | RFx độc lập phải liên kết PR trước (`409 RFQ_NO_PR`) |
| GET | `/:id/savings` | `rfq.read` | Chỉ khi AWARDED: initial_quote, final_price, average_initial_quote, negotiated_savings (+%), cost_avoidance (+%), budget_variance (VND, không phải tiết giảm) |
| GET | `/savings?from&to&kind` | `rfq.read` | RFx đã chọn NCC trong phạm vi + tổng theo tiền tệ |
| GET | `/financial-dictionary` | `rfq.read` | Financial Calculation Dictionary (định nghĩa, công thức, nguồn, đơn vị) |

**Phase MN-4b** (NCC theo ngành hàng, chính sách chi phí tránh được, báo giá Excel, mẫu văn bản, Price Benchmark).

| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| POST | `/` , PATCH `/:id` | `rfq.manage` | Thêm `benchmark_amount` (> 0), `benchmark_source` (nội bộ, không gửi NCC). `vendor_ids` không đủ điều kiện ngành hàng: `422 VENDOR_NOT_ELIGIBLE` |
| POST | `/:id/invitations` | `rfq.manage` | Thêm `exception_reason`: bắt buộc (≥ 10 ký tự) khi NCC chưa được duyệt ngành hàng của RFx hoặc ngành cha (`422 VENDOR_NOT_ELIGIBLE`); lời mời được đánh dấu `is_exception`, audit `rfq.vendor_invited_exception`. RFx không có ngành hàng: không kiểm tra |
| GET | `/:id/quote-template?lang` | `rfq.manage` | File .xlsx mẫu báo giá (mã mẫu + mã RFx, hạng mục); không có ngân sách / benchmark / giá NCC khác. RFI: `422 RFI_NO_QUOTE` |
| POST | `/:id/quotes/import` | `rfq.manage` | multipart `file` (.xlsx, quét mã độc, tối đa 10 MB), `dry_run=true` (chỉ xem trước), `revision_kind` (REVISED / NEGOTIATED, tuỳ chọn). Lỗi theo ô: `422 QUOTE_FILE_INVALID` `details.issues[{cell, code, message}]`; `409 FILE_ALREADY_IMPORTED`; ghi qua cùng luật với nhập tay (INITIAL khi ISSUED; REVISED / NEGOTIATED theo trạng thái) |
| GET | `/document-templates?scope` | `rfq.read` (RFX_INVITATION) / `ttms.read` (TTMS) | Mẫu văn bản đang hiệu lực |
| GET | `/:id/invitation-document?vendor_id&template_code` | `rfq.manage` | PDF thư mời cho NCC đã mời (`422 VENDOR_NOT_INVITED`); mẫu sai phạm vi / không có: 404; audit `rfq.invitation_document_generated` |
| GET | `/benchmark?q` hoặc `?sku` | `rfq.read` | Đơn giá trúng thầu lịch sử trong phạm vi RFx (tối đa 200 dòng) + thống kê theo tiền tệ / ĐVT; `q` ≥ 2 ký tự, ký tự `%` `_` được coi là chữ |
| GET | `/:id/benchmark` | `rfq.read` | Theo hạng mục RFx: số lần trúng, min / bình quân / max / gần nhất (khớp SKU hoặc mô tả, cùng tiền tệ và ĐVT, loại trừ chính RFx), `estimated_total` khi đủ dữ liệu |
| GET | `/:id/savings`, `/savings`, `/financial-dictionary` | `rfq.read` | Thêm `cost_avoidance_basis`, `cost_avoidance_basis_used`, `cost_avoidance_baseline`, `cost_avoidance_finance_confirmed`; `cost_avoidance_policy` (mốc, nguồn `DEFAULT` hoặc `MÃ vN`) |

Ngoài `/rfqs`: `PUT /vendors/:id/categories/:categoryId` (`vendor.manage`; `{status APPROVED|SUSPENDED, valid_until?, note?}`; tạm ngưng cần `note`; NCC phải ACTIVE), `GET /vendors/:id` trả thêm `categories[]` (`is_effective`), `GET /ttms/:id/document?template_code` (`ttms.read`, PDF theo mẫu TTMS, audit `ttms.document_generated`). `GET /ttms/:id/approval-sheet` (`ttms.read`, phiếu trình ký PDF: stamp tên + giờ duyệt từng bước vòng mới nhất, gồm 5 ghế HĐQLMS, ô ký tay; ngoài phạm vi 404; audit `ttms.approval_sheet_printed`). Trình TTMS dùng **Approval Matrix** chung với PR (DEF-002); `PUT /master/approval-rules` trả `410 APPROVAL_RULES_DEPRECATED`. Administration Studio nhận thêm kind `FINANCE_POLICY` (một chính sách / loại: `409 POLICY_EXISTS`) và `DOCUMENT_TEMPLATE`.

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

### Giao hàng và nghiệm thu `/api/v1/deliveries`
| Method | Đường dẫn | Ghi chú |
|---|---|---|
| GET | `/contract/:contractId` | `delivery.read`. Tiến độ nhận hàng theo dòng (đặt / đã nhận / còn lại), phiếu giao, biên bản nghiệm thu. Ngoài phạm vi hợp đồng: 404 |
| POST | `/contract/:contractId/deliveries` | `delivery.record`. Chỉ hợp đồng ACTIVE; 422 `OVER_DELIVERY`; 400 `DELIVERY_DATE_IN_FUTURE`, `INVALID_QUANTITY` |
| POST | `/:id/cancel` | Body `reason`. 409 `DELIVERY_IN_ACCEPTANCE` khi đã nằm trong biên bản đang hiệu lực |
| POST | `/contract/:contractId/acceptances` | Body `acceptance_type` GOODS/SERVICE, `delivery_ids`, `milestone_id`, `note`. GOODS cần phiếu giao (422 `NO_DELIVERY`) |
| POST | `/acceptances/:id/decision` | `delivery.accept`. `accept`/`reject`; người lập bị 403 `SOD_VIOLATION`; reject cần `comment`. Đạt thì ghi `acceptance_ref` vào mốc thanh toán |

### Tài liệu `/api/v1/documents`
| Method | Đường dẫn | Ghi chú |
|---|---|---|
| POST | `/` | multipart: `entity` (pr/ttms/contract/payment), `entity_id`, `doc_kind`, `file`. Quét mã độc; nhiễm thì 422 `MALWARE_DETECTED` (ghi audit `document.upload_blocked`), scanner cấu hình mà lỗi thì 503 `SCAN_UNAVAILABLE` |
| GET | `/?entity=&entity_id=` | Danh sách kèm `scan_status`, `is_confidential` |
| GET | `/:id/download` | PDF mật được đóng watermark (người tải, thời điểm); `Cache-Control: no-store` |
| POST | `/:id/share-links` | Body `ttl_hours` (1-168, mặc định 24), `max_downloads` (1-50, mặc định 3), `note`. Chỉ PDF (422 `SHARE_TYPE_NOT_SUPPORTED`). Trả `token` một lần duy nhất |
| GET | `/:id/share-links` | Danh sách link (không có token) |
| DELETE | `/:id/share-links/:linkId` | Thu hồi |
| GET | `/api/v1/shared-documents/:token` | KHÔNG cần đăng nhập. PDF có watermark; 404 khi hết hạn, hết lượt, bị thu hồi hoặc sai token |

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

## Menu động và Cơ cấu tổ chức (Phase MN-1, migration 050)

| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/navigation` | đăng nhập | Cây menu của người dùng: chỉ mục đang hiện, đã triển khai, có quyền. Nhóm không có route chỉ hiện khi còn submenu |
| GET | `/navigation/config` | `nav.configure` | Toàn bộ menu (kể cả ẩn / PLANNED), danh sách icon, danh sách quyền |
| PATCH | `/navigation/config/:code` | `nav.configure` | Đổi `label_vi`, `label_en`, `icon`, `permission`, `sort_order`, `is_visible` (bắt buộc `version`). Lỗi: `NAV_LOCKED`, `NAV_RESERVED_ORDER`, `INVALID_ICON`, `INVALID_PERMISSION`, `VERSION_CONFLICT` |
| POST | `/navigation/config/reorder` | `nav.configure` | `{parent_code, codes[]}`: sắp lại mọi mục không khoá cùng cha (menu cấp 1 bắt đầu từ vị trí 9) |
| GET | `/org/unit-types` | `master.read` | Loại đơn vị + số đơn vị đang dùng |
| POST / PATCH | `/org/unit-types[/:code]` | `org.manage` | Thêm / sửa / ngừng loại (chặn ngừng khi còn đơn vị dùng: `UNIT_TYPE_IN_USE`) |
| GET | `/org/units?as_of=&include_inactive=` | `master.read` | Danh sách phẳng có `path`, `depth`, `user_count` |
| POST | `/org/units` | `org.manage` | Tạo đơn vị (mã, tên vi/en, loại, cấp trên, ngày hiệu lực, lý do) |
| PATCH | `/org/units/:id` | `org.manage` | Đổi tên / loại / cấp trên / thứ tự, bắt buộc `version`; chặn vòng `ORG_CYCLE`; ghi lịch sử theo ngày hiệu lực |
| POST | `/org/units/:id/deactivate`, `/reactivate` | `org.manage` | Ngừng (chặn khi còn đơn vị con / người dùng hoạt động) / kích hoạt lại, cần lý do |
| GET | `/org/units/:id/history` | `master.read` | Lịch sử CREATE / RENAME / MOVE / RETYPE / UPDATE / DEACTIVATE / REACTIVATE |
| GET | `/prs?children_only=true` | `pr.read` | (mới) chỉ PR con; `root_only=true` chỉ PR chính / độc lập |

## Ngân sách gốc và chi tiết hạng mục (Phase MN-2a, migration 053)

Số tiền ngân sách gốc là chuỗi số nguyên VND. Khả dụng = ngân sách hiện hành − dự phòng − tổng ngân sách đã duyệt của các gói (APPROVED / CLOSED) gắn vào.

| Phương thức | Đường dẫn | Quyền | Ghi chú |
|---|---|---|---|
| GET | `/budgets?year&status&department_id&q&sort&dir` | `plan.read` (phạm vi: all / đơn vị sở hữu hoặc thụ hưởng / người lập) | Danh sách kèm `figures` (allocated, pending, available, committed, paid) |
| GET | `/budgets/:id` | `plan.read` | Chi tiết, các gói gắn vào (kèm `lines_total`), lịch sử điều chỉnh; ngoài phạm vi trả 404 |
| POST | `/budgets` | `budget.manage` | Tạo (DRAFT); `BUDGET_CODE_EXISTS`, `CONTINGENCY_EXCEEDS_BUDGET` |
| PATCH | `/budgets/:id` | `budget.manage` | Bắt buộc `version`; sau khi duyệt chỉ sửa tên, đơn vị thụ hưởng, trung tâm chi phí, nguồn vốn, ghi chú (`BUDGET_LOCKED`) |
| POST | `/budgets/:id/actions` | `plan.approve` | `approve` (người lập không tự duyệt), `close`, `reopen`; bắt buộc `version` |
| POST | `/budgets/:id/revisions` | `budget.manage` | Đề xuất số mới (và dự phòng mới) kèm lý do; một điều chỉnh chờ duyệt mỗi lúc |
| POST | `/budgets/:id/revisions/:revisionId/decision` | `plan.approve` | `approve` / `reject` (lý do bắt buộc khi từ chối); `BELOW_ALLOCATED` |
| POST/PATCH | `/plans`, `/plans/:id` | như cũ | Trường mới `budget_id`; cùng năm, ngân sách chưa đóng; gói đã duyệt chỉ gắn lần đầu |
| POST | `/plans/:id/lines` | `plan.update` | Thêm chi tiết hạng mục; `line_total` tính ở máy chủ |
| PATCH | `/plans/:id/lines/:lineId` | `plan.update` | Bắt buộc `version` |
| DELETE | `/plans/:id/lines/:lineId?version=` | `plan.update` | Xoá mềm |

Lỗi trần ngân sách khi duyệt gói / điều chỉnh gói: `422 BUDGET_EXCEEDED` (kèm `allocatable_vnd`, `allocated_vnd`, `over_vnd`), `422 BUDGET_NOT_APPROVED`.

### Sổ TTNS và trường PR mở rộng (`/ttns`, Phase MN-3)

| Method | Path | Quyền | Mô tả |
|---|---|---|---|
| GET | `/ttns?q&status&department_id&linkable&page&page_size` | `pr.read` | Phạm vi: `pr.read` all, cán bộ mua sắm (`pr.transition`), người lập, cùng đơn vị (department), hoặc thấy được PR gắn TTNS. `approved_amount_vnd` = null nếu không có `pr.view_financial` trong phạm vi |
| GET | `/ttns/:id` | `pr.read` | Chi tiết + PR gắn (PR ngoài phạm vi chỉ đếm) + `figures` {`linked_root_total_vnd`, `remaining_vnd`} (chỉ khi xem được tài chính); ngoài phạm vi 404 |
| POST | `/ttns` | `pr.create` | `{ttns_no, title, department_id?, budget_id?, approved_amount_vnd?, created_date?, submitted_date?, unit_approved_date?, approved_date?, budget_approver_id?, status? (DRAFT/SUBMITTED/APPROVED), notes?}`; `409 TTNS_NO_EXISTS`, `403 DEPARTMENT_NOT_ALLOWED` |
| PATCH | `/ttns/:id` | `pr.update` trong phạm vi | Bắt buộc `version`; đổi trạng thái theo máy trạng thái (`409 INVALID_TRANSITION`); APPROVED cần số tiền + ngày (`422 TTNS_APPROVAL_INCOMPLETE`), sau duyệt khoá số tiền / đơn vị (`409 TTNS_APPROVED_LOCKED`); huỷ khi còn PR mở `409 TTNS_HAS_OPEN_PRS`; hạ số tiền dưới phần đã dùng `422 TTNS_AMOUNT_EXCEEDED` |
| DELETE | `/ttns/:id` | `pr.update` | Chỉ TTNS Nháp chưa gắn PR |

PR (`/prs`): trường mới `ttns_id`, `pr_no`, `budget_id`, `beneficiary_department_id`, `technical_owner_id`, `contact_name`, `contact_email`, `contact_phone`; PATCH thêm `split_criteria`, `split_note` (chỉ PR con, `400 NOT_A_CHILD`). Chi tiết PR trả thêm `ttns_no`, `ttns_status`, `budget_code`, `inherited_fields`. Lỗi: `422 TTNS_AMOUNT_EXCEEDED`, `400 INVALID_TTNS`, `422 TTNS_CLOSED`, `409 TTNS_REF_FROM_TTNS`, `409 PR_NO_EXISTS`, `409 CHILD_FIELD_INHERITED`, `409 PROGRESS_FROM_CHILDREN`, `403 SOD_TTNS_BUDGET_APPROVER` (cả ở `/prs/:id/intake-decisions` và bàn giao `/assignments`). Danh sách: `ttns_id`, `pending` = docs / assignment / any, `partial=true`. `POST /prs/:id/children` thêm `split_criteria`, `split_note`, `pr_no`, `contact_*`. Dòng hàng (`/prs/:id/lines`) thêm `oem`, `brand`, `model`, `sku`, `license_term`, `warranty_term`, `support_term`, `delivery_requirement`, `acceptance_requirement`, `remarks` (dòng PR con: `409 CHILD_ITEM_FROM_PARENT`).

### Gói mua sắm (`/procurement-packages`, Phase MN-5a, Menu 06)

Gói chỉ lưu thông tin quản lý và liên kết gói kế hoạch / PR; số liệu PR, TTMS/PO, hợp đồng, thanh toán tính lúc đọc từ finance engine. Phạm vi `package.read`: all; department = đơn vị yêu cầu / tham gia / thụ hưởng; team = PIC / người tạo cùng tổ; own = người tạo, PIC, quản lý mua sắm, chuyên viên tham gia. Ngoài phạm vi 404. `financials` / `contingency_vnd` = null khi `pr.view_financial` không bao phủ gói.

| Method | Path | Quyền | Ghi chú |
|---|---|---|---|
| GET | `/procurement-packages?q&nature&status&stage(ACTIVE/AWAITING)&delayed&department_id&category_id&project_id&package_type&pic_id&fiscal_year&risk_level&in_plan&sort&page&page_size` | `package.read` | Mỗi dòng có `is_delayed`, `plan_count`, `pr_count`, `financials`; `sort` theo danh sách trắng (code, name, status, planned_completion, golive, created, progress) |
| GET | `/procurement-packages/:id` | `package.read` | Chi tiết + `financials` {approved_budget, contingency, allocated, unallocated, in_approval, committed, ordered, paid, remaining (`_vnd`), plan_count, pr_count, pr_counted}, `plans`, `prs` (PR liên kết + PR con / cháu; `linked`, `counted`, `via_pr_id`), `lines`, `rfx`, `ttms`, `contracts`, `payments`, `vendors`, `history`; hồ sơ ngoài quyền chỉ đếm (`hidden`) |
| POST | `/procurement-packages` | `package.manage` | `{name, nature?, package_type?, fiscal_year?, project_id?, project_board?, requesting_department_id?, …}`; mã `PKG-YYYY-NNNN`; phạm vi own thì người tạo mặc định là PIC; `422 PROJECT_REQUIRED`, `INVALID_DATES`, `COMPLETION_DATE_REQUIRED`; đặt dự phòng cần `pr.view_financial` |
| PATCH | `/procurement-packages/:id` | `package.manage` trong phạm vi (own = người tạo / PIC / quản lý mua sắm) | Bắt buộc `version` (`409 VERSION_CONFLICT`); gói huỷ khoá (`409 PACKAGE_LOCKED`) |
| DELETE | `/procurement-packages/:id?version` | `package.manage` | Chỉ gói PLANNING chưa liên kết (`422 PACKAGE_IN_USE`), xoá mềm |
| PUT / DELETE | `/procurement-packages/:id/plans/:planId` | `package.manage` | Một gói kế hoạch thuộc tối đa một gói (`422 PLAN_IN_OTHER_PACKAGE`); gói kế hoạch đóng `422 PLAN_CLOSED` |
| PUT / DELETE | `/procurement-packages/:id/prs/:prId` | `package.manage` + xem được PR | PR chính và PR con không được ở hai gói khác nhau (`422 PR_TREE_IN_OTHER_PACKAGE`, khoá theo cây PR); PR huỷ `422 PR_CANCELLED`; trong cùng gói PR con có PR chính không cộng thêm |
| GET | `/procurement-packages/overview?fiscal_year` | `package.read` | Phase MN-5b. `total`, `by_status`, `by_nature`, `by_department`, `by_risk`, `delayed`, `high_risk`, `over_allocated`, `financials` (chỉ gói có quyền tài chính; `remaining_vnd` chỉ cộng gói có gói kế hoạch, kèm `packages_with_plan`) |
| GET | `/procurement-packages/:id` (bổ sung MN-5b) | `package.read` | Thêm `approvals` (PR + TTMS), `deliveries`, `acceptances`, `tasks` (theo phạm vi task), `documents` (chỉ metadata), `savings` (RFx đã trao thầu, chỉ khi có quyền tài chính), `milestones` {items, system, today}, `risks` {items có `score`, `level`, `open`, `high_open`} |
| POST / PATCH / DELETE | `/procurement-packages/:id/milestones[/:itemId]` | `package.manage` trong phạm vi | Mốc tiến độ của gói `{name, planned_date, actual_date?, owner_id?, note?}`; PATCH bắt buộc `version` (409); xoá mềm; audit `package.milestone_*` |
| POST / PATCH / DELETE | `/procurement-packages/:id/risks[/:itemId]` | `package.manage` trong phạm vi | `{title, likelihood 1-5, impact 1-5, description?, mitigation?, owner_id?, due_date?, status OPEN/MITIGATED/CLOSED/OCCURRED}`; điểm = khả năng x tác động (>= 15 nghiêm trọng, >= 8 cao, >= 4 trung bình); audit `package.risk_*` |

### Hợp đồng: gia hạn, lịch thanh toán theo sự kiện, dòng tiền (`/contracts`, Phase MN-5b, migration 059)

| Phương thức | Đường dẫn | Quyền | Ghi chú |
|---|---|---|---|
| POST / PATCH | `/contracts`, `/contracts/:id` | như cũ | Thêm `auto_renewal`, `initial_term_months`, `renewal_term_months`, `max_renewals`, `renewal_notice_days`, `termination_notice_days`, `renewal_conditions`, `renewal_decision` (PENDING/RENEW/NOT_RENEW/RENEGOTIATE), `renewal_decision_note`, `renewal_owner_id`, `planned_renewal_date`. `400 RENEWAL_TERM_REQUIRED` (tự gia hạn thiếu kỳ), `EXPIRY_REQUIRED`, `RENEWAL_CAP`, `NOTICE_BEFORE_EFFECTIVE`. Phản hồi có `renewal_notice_deadline`, `termination_notice_deadline` (cột sinh = hết hạn - số ngày báo trước), `days_to_notice`, `notice_missed`, `renewal_owner_name`, `renewals` (lịch sử) |
| GET | `/contracts?notice_within_days&auto_renewal&notice_missed&renewal_decision&sort(created_at/expiry_date/renewal_notice_deadline)` | `contract.read` | Lọc theo hạn báo trước; `sort` qua danh sách trắng |
| POST | `/contracts/:id/actions` `{action: "renew", version, reason?}` | người sửa được hợp đồng | Chỉ HĐ ACTIVE, không áp dụng phụ lục (`RENEWAL_NOT_APPLICABLE`); hết hạn mới = cũ + kỳ gia hạn, tăng `renewal_count`, ghi `contract_renewals`, audit `contract.renewed`. `RENEWAL_CAP`, `RENEWAL_DECLINED` (đã chốt không gia hạn), `RENEWAL_DECISION_REQUIRED` (HĐ không tự gia hạn cần quyết định RENEW) |
| POST / PATCH | `/contracts/:id/milestones`, `/contracts/milestones/:id` | như cũ | Thêm `trigger_type` (10 loại), `due_basis` (FIXED_DATE/ACCEPTANCE/INVOICE/DOCUMENTS_COMPLETE/GO_LIVE/DELIVERY), `due_days` 0-365, `invoice_date`, `documents_complete_date`, `go_live_date`. Ngày cố định thiếu `planned_date` › `422 PLANNED_DATE_REQUIRED`. Ngày nghiệm thu / giao hàng lấy từ biên bản / phiếu đã ghi nhận (view `payment_milestone_schedule`). Trạng thái mới `AWAITING_TRIGGER` khi chưa có ngày căn cứ |
| POST | `/contracts/payments/:id/actions` `mark_paid` | `payment.confirm` | Như cũ: bắt buộc `actual_date`, `payment_ref`, `evidence_document_id` là tài liệu tải lên chính đề nghị đó (`422 PAYMENT_EVIDENCE_REQUIRED`, `INVALID_EVIDENCE`); giao diện kiểm tra trước và mở hộp chứng từ |
| GET | `/contracts/cash-flow?from=YYYY-MM&months=1-36&contract_id&vendor_id&package_id` | `contract.read`; chỉ gồm HĐ xem được thanh toán + giá | `months[{month, planned, actual, forecast, variance, is_past}]`, `unscheduled`, `totals{planned, actual, outstanding}`, `overdue`, `awaiting_trigger`, `contracts`, `schedule[]`. Tiền là chuỗi VND (BigInt). Kế hoạch theo tháng đến hạn, thực tế theo ngày trả, dự báo = phần còn phải trả (đợt quá hạn dồn vào tháng hiện tại). `package_id` ngoài phạm vi › 404, không có quyền tài chính gói › `403 FINANCIAL_HIDDEN` |

Thông báo mới `CONTRACT_NOTICE_DEADLINE` (mốc cấu hình `notification.contract_notice_days`, mặc định 30/14/7 ngày trước HẠN BÁO TRƯỚC, chỉ HĐ đang hiệu lực chưa có quyết định; gửi người phụ trách gia hạn và chủ HĐ, chống gửi trùng theo hạn + mốc). Nhắc thanh toán sắp đến hạn / quá hạn dùng ngày đến hạn theo sự kiện.

### Nhà cung cấp: hồ sơ mở rộng, liên hệ, người ký, lịch sử quan hệ, loại NCC (`/vendors`, Phase MN-6, migration 060)

| Phương thức | Đường dẫn | Quyền | Ghi chú |
|---|---|---|---|
| POST / PATCH | `/vendors`, `/vendors/:id` | `vendor.manage` | Thêm `short_name`, `address`, `website`, `legal_representative`, `relationship_since` (ngày do người dùng nhập), `relationship_note`. `vendor_type` phải là mã đang dùng trong danh mục (`400 INVALID_VENDOR_TYPE`). PATCH nhận `version` (409 `VERSION_CONFLICT`), MST trùng NCC khác › 409. Chi tiết trả thêm `vendor_type_name_vi/en`, `contacts[]`, `signatories[]` |
| GET / POST / PATCH | `/vendors/types`, `/vendors/types/:code` | GET: `vendor.read` hoặc `master.read` / `master.manage`; ghi: `master.manage` | Mã `^[A-Z][A-Z0-9_]{1,29}$`, `include_inactive`, `vendor_count`; audit `vendor_type.created / updated` (`entity_id` = mã) |
| POST / PATCH / DELETE | `/vendors/:id/contacts[/:contactId]` | `vendor.manage` | `role` SALES/TECHNICAL/BILLING/SUPPORT/MANAGEMENT/OTHER, `is_primary` (một đầu mối chính / NCC, đặt mới tự bỏ cũ), PATCH cần `version`, xoá mềm, audit `vendor.contact_*` |
| POST / PATCH | `/vendors/:id/signatories[/:sigId]` | `vendor.manage` | `authority_type` LEGAL_REPRESENTATIVE / POWER_OF_ATTORNEY (uỷ quyền bắt buộc `authorization_no`, `400 AUTHORIZATION_NO_REQUIRED`), `authorized_by`, `scope`, `max_amount_vnd` (chuỗi, null = không giới hạn, `INVALID_LIMIT`), `valid_from`, `valid_to` (`INVALID_PERIOD`). Thu hồi: `status: REVOKED` + `revoked_reason` (`REASON_REQUIRED`); đã thu hồi không sửa (`409 SIGNATORY_REVOKED`). Phản hồi có `state` (EFFECTIVE / NOT_YET_EFFECTIVE / EXPIRED / REVOKED) và `days_to_expiry` |
| GET | `/vendors/signatories?q&state&expiring_within_days&vendor_id&page&page_size` | `vendor.read` | Sổ người ký mọi NCC, sắp theo ngày hết hiệu lực |
| GET | `/vendors/relationships?q&page&page_size` | `vendor.read` | Mỗi NCC: số RFx được mời / trúng, số HĐ / đang hiệu lực, `first_evidence_date`, `relationship_since`, điểm bình quân; đếm theo phạm vi RFx / HĐ của người xem |
| GET | `/vendors/:id/history` | `vendor.read` | `events[]` (RFX_INVITED, QUOTE_SUBMITTED, RFX_AWARDED, TTMS_APPROVED, CONTRACT_SIGNED, DELIVERY, ACCEPTANCE, PAYMENT_PAID) và `summary` (ngày giao dịch đầu / cuối có bằng chứng tách khỏi `relationship_since`, số RFx / trúng / tỷ lệ, TTMS, HĐ, giá trị, đã trả). Mỗi nguồn dùng điều kiện phạm vi của module gốc; giá trị chỉ khi xem được giá HĐ, thanh toán chỉ khi có `payment.read`. Không tồn tại › 404 |

Hợp đồng (`/contracts`, MN-6): thêm `vendor_signatory_id` (POST / PATCH). Người ký phải thuộc NCC của HĐ (`400 INVALID_SIGNATORY`), còn hiệu lực tại `signed_date` (`422 SIGNATORY_NOT_EFFECTIVE`) và có hạn mức không nhỏ hơn giá trị HĐ (`422 SIGNATORY_LIMIT_EXCEEDED`, so bằng BigInt). Kiểm tra lại khi đổi người ký, ngày ký hoặc dòng hàng. Phản hồi có `vendor_signatory_name`, `vendor_signatory_position`.

### Due Diligence, Scorecard cấu hình, trạng thái NCC (`/vendors`, Phase MN-6b, migration 061)

| Phương thức | Đường dẫn | Quyền | Ghi chú |
|---|---|---|---|
| POST | `/vendors/:id/due-diligence` | `vendor.manage` | Thêm `source`, `source_ref`, `source_date`, `ai_assisted`. Mục mới luôn `UNVERIFIED` |
| GET | `/vendors/due-diligence?q&verification_status&expiring_within_days&vendor_id&page&page_size` | `vendor.read` | Mục chưa xác minh trước; có `is_expired`, `verified_by_name`; không trả `checked_by` |
| POST | `/vendors/due-diligence/:ddId/verify` | `vendor.manage` | `{decision: VERIFIED/REJECTED, note}`. Người xác minh khác người nhập (`409 SELF_VERIFICATION`, CHECK `vendor_dd_sod`), VERIFIED cần nguồn + ngày nguồn (`422 SOURCE_REQUIRED`), REJECTED cần lý do (`REASON_REQUIRED`), đã xử lý › `409 ALREADY_VERIFIED`. Audit `vendor.due_diligence_verified / rejected` |
| GET | `/vendors/scorecard-config` | `vendor.read` | Bộ tiêu chí đang hiệu lực: `source` STUDIO (VENDOR_SCORECARD đã publish, hợp lệ) hoặc DEFAULT, `code`, `version_no`, `payload` |
| POST | `/vendors/:id/scorecards` | `vendor.manage` | `{period, scores: {mã tiêu chí: 1..5}, comment}` (5 trường cũ vẫn nhận khi dùng bộ mặc định). Vai trò ngoài `evaluator_roles` › `403 EVALUATOR_NOT_ALLOWED`; kỳ sai loại › `422 PERIOD_NOT_ALLOWED`; thiếu / thừa tiêu chí › `422 SCORES_MISMATCH`; trùng kỳ › `409 DUPLICATE_SCORECARD`. `total_score` = Σ điểm x trọng số x 20 / 100 (số nguyên, chuỗi "73.00"); lưu `config_code`, `config_version` và từng dòng `scores[]` (ảnh chụp tên / trọng số). Audit `vendor.scorecard_recorded` |
| GET | `/vendors/scorecards?q&period&page&page_size` | `vendor.read` | `period` là năm (`2026`) hoặc kỳ chính xác (`2026-Q4`) |
| POST | `/vendors/:id/status-requests` | `vendor.manage` | `{to_status, reason>=5}`; 6 trạng thái ACTIVE / CONDITIONAL / RESTRICTED / SUSPENDED / BLACKLISTED / INACTIVE. `409 SAME_STATUS`, `409 PENDING_REQUEST_EXISTS` (mỗi NCC một đề nghị chờ). Audit `vendor.status_change_requested` |
| GET | `/vendors/status-requests?status&vendor_id&page&page_size` | `vendor.read` | Hàng chờ / lịch sử đề nghị |
| POST | `/vendors/status-requests/:rid/decision` | `vendor.status_approve` | `{decision: APPROVE/REJECT, note}`. Người duyệt khác người đề nghị (`409 SELF_APPROVAL`, CHECK `vendor_status_requests_sod`), từ chối cần lý do, đã xử lý › `409 REQUEST_CLOSED`, trạng thái NCC đã đổi sau khi đề nghị › `409 STATUS_CHANGED`. Duyệt: cập nhật `status`, `status_reason`, `status_changed_at`, `version + 1`, audit `vendor.status_changed` |
| POST | `/vendors/status-requests/:rid/cancel` | `vendor.manage` | Chỉ người đề nghị (`403 NOT_REQUESTER`) |

`PATCH /vendors/:id` đổi `status` trả `409 STATUS_APPROVAL_REQUIRED`. Chi tiết NCC thêm `status_reason`, `status_changed_at`, `pending_status_request`, `can_transact`, `scorecards[].scores[]`. Chỉ ACTIVE và CONDITIONAL được mời RFx, chọn trong TTMS, tạo HĐ / PO (`422 VENDOR_NOT_ACTIVE`), duyệt ngành hàng và hiện trong catalogue.

### Kho tài liệu tập trung (`GET /documents/library`, Phase MN-6)

`?q&entity(pr/ttms/contract/payment)&doc_kind&from&to&page&page_size<=200`. Chỉ liệt kê tài liệu của hồ sơ người xem được theo module gốc (`prAccessCond`, `ttmsAccessCond`, `contractReadCond`; thanh toán cần thêm `payment.read` và xem được giá HĐ). Trả metadata (`filename`, `doc_kind`, `entity`, `ref_code`, `ref_title`, người / ngày tải, `is_confidential`), không có `storage_key`, `sha256`; `total`, `kinds` theo loại hồ sơ. Tải về vẫn qua `GET /documents/:id/download` (kiểm tra quyền, watermark).

### Excel Template & Import kế hoạch năm (`/plan-imports`, Phase MN-2b)

| Method | Path | Quyền | Mô tả |
|---|---|---|---|
| GET | `/plan-imports/template?year&department_id&category_id&lang` | `plan.create` | File mẫu XLSX 8 sheet |
| POST | `/plan-imports` (multipart: `file`, `fiscal_year`, `mode` = STANDARD / INTELLIGENT, `department_id?`, `profile_id?`) | `plan.create` | Chỉ nhận .xlsx (kiểm tra nội dung, quét mã độc, từ chối macro). Trích xuất + kiểm tra + chống trùng, lưu lô `VALIDATED`, trả chi tiết. `422 NO_PACKAGES_FOUND`, `XLSX_*` |
| GET | `/plan-imports?year` | `plan.read` | Lô của mình (plan.read `all`: mọi lô) |
| GET | `/plan-imports/:id` | `plan.read` | Chi tiết lô, từng dòng (raw, data, source, errors, warnings, action); ngoài phạm vi 404 |
| GET | `/plan-imports/:id/source` | `plan.read` | Tải file nguồn gốc (có audit) |
| PATCH | `/plan-imports/:id/rows/:rowId` | người tải lên | `{action: CREATE / SKIP, version}` |
| POST | `/plan-imports/:id/cancel` | người tải lên | `{version}` |
| POST | `/plan-imports/:id/confirm` | người tải lên, `plan.create` | `{version}`; tạo gói Nháp, chi tiết hạng mục, kế hoạch thanh toán; đối chiếu tổng; `422 IMPORT_HAS_ERRORS`, `422 IMPORT_ROW_FAILED`, `409 RECONCILE_MISMATCH` (không ghi gì) |
| GET / POST | `/plan-imports/profiles` | `plan.read` / `plan.create` | Mapping Profile: `{name, description?, config: {packages?, lines?, payments?: {sheet?, header_row?, columns: {field: "C" hoặc tiêu đề}}}}` |
| PATCH / DELETE | `/plan-imports/profiles/:id` | người tạo hoặc `budget.manage` | Bắt buộc `version` |

### Package Dashboard và bố cục dashboard (Phase MN-7, migration 062)

- Dataset `package` trong `POST /analytics/query` và widget dashboard (quyền `package.read`, phạm vi như `GET /procurement-packages`; chỉ số tiền `plan_budget_vnd`, `contingency_vnd` trả `null` khi không có `pr.view_financial` trong phạm vi gói). Drill-down `entity: package`. Định nghĩa chỉ số: `docs/09-dashboards-reporting.md`.
- Mẫu hệ thống `PACKAGE_DASHBOARD` (danh mục `package`), mở từ Menu 06 › Package Dashboard (`/package-dashboard`).
- Widget nhận thêm `hidden: boolean` (tuỳ chọn) trong `POST/PATCH /analytics/dashboards`. Widget ẩn được lưu nhưng `POST /analytics/dashboards/:id/data` trả `{id, status: "HIDDEN"}` và không chạy truy vấn. Bố cục `layout {x, y, w, h}` vẫn kiểm tra trên lưới 12 cột (`422 INVALID_LAYOUT`).
