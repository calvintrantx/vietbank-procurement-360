# 13. Administration Studio: Catalogue, Configuration Governance Matrix, API

Designed by Calvin Tran. 28/11/2026. Trạng thái ghi theo quy ước: **Đã triển khai + đã kiểm thử** / **Đã triển khai, chưa kiểm thử** / **Đang làm** / **Dự kiến**.

## 1. Studio Catalogue

| Studio (mục 15) | Builder tương ứng (mục 2) | Backend | Giao diện | Ghi chú |
|---|---|---|---|---|
| Form & Dynamic Field Studio | Form Builder, Dynamic Field Builder | **Đã triển khai + kiểm thử** (CUSTOM_FIELD_SET, nhập dữ liệu PR/Task) | Trình soạn bộ trường **dạng bảng** + Form động trong chi tiết PR/Task **đã có**; bố cục kéo-thả dự kiến | 16 loại trường, quyền từng trường, công thức server |
| Workflow Studio | Workflow Builder | **Đã triển khai + kiểm thử**: định nghĩa, kiểm tra, mô phỏng. Chưa điều khiển hồ sơ thật | Studio chung (soạn JSON, chạy thử) **đã có**; canvas dự kiến | Engine thực thi: Phase C (R-055) |
| Automation Studio | Automation Builder | **Đã triển khai + kiểm thử** (WHEN-IF-THEN, giám sát, retry) | **Đã có** (soạn JSON, màn hình giám sát, chạy lại) | Hành động: NOTIFY, CREATE_TASK, LOG |
| Vendor Scorecard (thuộc Business Rules Studio) | — | **Đã triển khai + kiểm thử** (VENDOR_SCORECARD, Phase MN-6b): 2–15 tiêu chí, mã `^[a-z][a-z0-9_]{1,29}$`, trọng số nguyên tổng 100, loại kỳ Q / H / FY, vai trò được chấm (không gồm ADMIN); một hạng mục duy nhất (`409 SCORECARD_CONFIG_EXISTS`), đổi bằng phiên bản mới | Studio chung (mẫu JSON) | Chưa publish thì dùng bộ mặc định 30/25/20/15/10. Điểm cũ giữ tiêu chí / trọng số lúc chấm |
| Business Rules Studio | Business Rules Builder, Formula Builder | Expression Engine + API thử công thức **đã kiểm thử**; loại BUSINESS_RULE dự kiến | Formula tester **đã có** | |
| Role & Permission Studio | Role & Permission Builder | Ma trận quyền xem được (có sẵn); Role Builder dự kiến (Phase B) | Có màn hình xem ma trận | |
| Approval Matrix (thuộc Workflow Studio) | Approval Matrix Builder | Có sẵn (R-038) với Maker-Checker riêng; chuyển sang nền chung dự kiến | Có sẵn | |
| SLA & KPI Studio | SLA & KPI Builder | KPI Engine cấu hình được (có sẵn); SLA theo bước workflow dự kiến | Có màn hình KPI | |
| Dashboard & Reporting Studio | Dashboard Builder, Report Builder | Có sẵn (Reporting Engine) | Có trình tạo dashboard | Custom Field vào báo cáo: dự kiến |
| Notification Studio | Notification Builder, Email Template Builder | API có sẵn (quy tắc, mẫu có phiên bản, xem trước, gửi thử) | Dự kiến | Bộ chuyển thư giả lập |
| Document Template Studio | Document Template Builder | Dự kiến (Phase C) | Dự kiến | Phiếu trình ký PR hiện dựng bằng code |
| Organization Studio | Master Data Builder (một phần) | Master data có sẵn (phòng ban, nhóm, dự án, danh mục, gói) | Một phần | Danh mục động dự kiến |
| AI Studio | — | Dự kiến, phối hợp thread AI | Dự kiến | Chờ phê duyệt nhà cung cấp AI |
| Integration Studio | — | Dự kiến (Phase B webhook) | Dự kiến | Outbox sự kiện đã sẵn |
| Security & Audit Studio | — | Audit trail + kiểm tra chuỗi hash có sẵn; MFA API có sẵn | Có màn hình audit | SSO dự kiến |
| System Monitoring Studio | — | Giám sát Automation (`/config/automation/runs`) **đã kiểm thử**; hàng đợi email có sẵn | Dự kiến | Metrics/tracing: Phase B |

## 2. Configuration Governance Matrix

| Thao tác | Quyền | Vai trò mặc định | Ràng buộc | Audit |
|---|---|---|---|---|
| Xem cấu hình, lịch sử, giám sát | `config.read` | DIRECTOR, SUPER_ADMIN, MANAGER, ADMIN, BUSINESS_ADMIN, AUDITOR | — | — |
| Tạo hạng mục, soạn / sửa bản nháp, chạy thử, trình | `config.design` | ADMIN, BUSINESS_ADMIN, DIRECTOR, SUPER_ADMIN | Chỉ người soạn sửa / trình / rút bản nháp của mình; 1 bản mở / hạng mục; phải hợp lệ và không bị chặn bởi đánh giá ảnh hưởng | `config.item_created`, `config.draft_created`, `config.draft_updated`, `config.submitted`, `config.withdrawn` |
| Kiểm tra (Checker 1) | `config.review` | MANAGER, DIRECTOR, SUPER_ADMIN | Khác người soạn (service + CHECK DB); từ chối cần lý do | `config.reviewed`, `config.review_rejected` |
| Phê duyệt & Publish (Checker 2), đặt ngày hiệu lực | `config.approve` | DIRECTOR, SUPER_ADMIN | Khác người soạn và người kiểm tra; kiểm tra lại hợp lệ + ảnh hưởng ngay trước publish; ngày hiệu lực không ở quá khứ | `config.published`, `config.approval_rejected` |
| Rollback | `config.approve` | DIRECTOR, SUPER_ADMIN | Chỉ về phiên bản đã từng PUBLISHED; bắt buộc lý do; không có bản mở | `config.rolled_back` |
| Tắt / bật khẩn cấp | `config.approve` | DIRECTOR, SUPER_ADMIN | Bắt buộc lý do; không đổi nội dung | `config.item_disabled` / `config.item_enabled` |
| Xuất cấu hình | `config.design` | như trên | Có checksum SHA-256 | `config.exported` |
| Nhập cấu hình | `config.design` | như trên | Kiểm checksum + hash từng mục; chỉ tạo bản nháp | `config.imported` |
| Chạy lại job Automation lỗi | `config.approve` | DIRECTOR, SUPER_ADMIN | Chỉ run FAILED | `automation.run_retried` |
| Nhập dữ liệu Custom Field | `pr.update` / `task.update` trong phạm vi + `edit_permission` của trường | theo vai trò nghiệp vụ | Ngoài phạm vi 404; khoá lạc quan `version`; trường tính toán do server tính | `custom_data.updated` (trước / sau) |

Lưu ý demo: tài khoản `director` có toàn quyền nên có thể là người kiểm tra **hoặc** người phê duyệt, nhưng không thể vừa kiểm tra vừa phê duyệt cùng một phiên bản. Luồng chuẩn trong test: `admin` soạn › `manager` kiểm tra › `director` phê duyệt.

**Lưu ý triển khai trên database đã có dữ liệu:** `seedReference` chỉ cấp quyền khởi tạo cho vai trò chưa có quyền nào (vấn đề I-009 đã ghi). Với DB đã chạy trước đây, cần cấp thêm `config.*` cho MANAGER / ADMIN / AUDITOR qua quản trị vai trò hoặc script, vai trò mới BUSINESS_ADMIN thì được tạo tự động.

## 3. Vòng đời phiên bản

```mermaid
stateDiagram-v2
  [*] --> DRAFT: tạo / sao chép / nhập
  DRAFT --> DRAFT: sửa (chỉ người soạn), chạy thử
  DRAFT --> IN_REVIEW: trình (hợp lệ + không bị chặn ảnh hưởng)
  DRAFT --> WITHDRAWN: rút
  IN_REVIEW --> WITHDRAWN: rút
  IN_REVIEW --> REVIEWED: kiểm tra đạt (người khác người soạn)
  IN_REVIEW --> REJECTED: từ chối (lý do)
  REVIEWED --> PUBLISHED: phê duyệt (người thứ ba), ngày hiệu lực
  REVIEWED --> REJECTED: từ chối (lý do)
  PUBLISHED --> [*]: bất biến; bản mới hơn có hiệu lực thì bản cũ hết hiệu lực
```

## 4. API `/api/v1/config`

| Method | Đường dẫn | Quyền | Mô tả |
|---|---|---|---|
| GET | `/catalog` | config.read | Loại cấu hình, đối tượng, loại trường, preset, hàm, sự kiện, hành động, hành động bị cấm |
| POST | `/expressions/evaluate` | config.read | Formula Builder: kiểm tra + tính thử biểu thức |
| GET | `/items?kind=` | config.read | Danh sách hạng mục, phiên bản hiệu lực, bản đang mở, số bản hẹn ngày |
| POST | `/items` | config.design | Tạo hạng mục + bản nháp v1 (kèm kết quả kiểm tra) |
| GET | `/items/:id` | config.read | Chi tiết + lịch sử phiên bản (người soạn / kiểm tra / phê duyệt) |
| PATCH | `/items/:id` | config.approve | Tắt / bật khẩn cấp (lý do) |
| POST | `/items/:id/drafts` | config.design | Bản nháp mới (từ bản hiệu lực, từ phiên bản chỉ định, hoặc payload mới) |
| GET | `/versions/:id` | config.read | Nội dung phiên bản |
| PUT | `/versions/:id` | config.design | Sửa bản nháp |
| POST | `/versions/:id/validate` | config.read | Kiểm tra |
| POST | `/versions/:id/test` | config.read | Sandbox: tính dữ liệu mẫu / chạy thử quy tắc / mô phỏng quy trình |
| GET | `/versions/:id/diff` | config.read | So với bản đang hiệu lực |
| POST | `/versions/:id/submit` · `/withdraw` | config.design | Trình / rút |
| POST | `/versions/:id/review` | config.review | `pass` / `reject` |
| POST | `/versions/:id/approve` | config.approve | `approve` (kèm `effective_from`) / `reject` |
| POST | `/versions/:id/rollback` | config.approve | Quay về phiên bản cũ (lý do) |
| GET | `/export?kind=` · POST `/import` | config.design | Xuất / nhập cấu hình |
| GET | `/fields/:entity` | master.read | Form động: trường hiệu lực, đã lọc theo quyền xem, cờ `editable` |
| GET · PUT | `/custom-data/:entity/:id` | phạm vi bản ghi | Đọc / ghi dữ liệu Custom Field (PR, Task); trả kèm `groups` |
| GET | `/form-preview/roles` | config.read | Danh sách vai trò để xem trước form |
| POST | `/form-preview` | config.read | Xem trước bộ trường (nháp hoặc hiệu lực) theo vai trò: `visible` / `editable` từng trường, `record_access`; không đọc dữ liệu nghiệp vụ |
| GET | `/automation/runs?status=` | config.read | Giám sát Automation, thống kê, số sự kiện chờ |
| POST | `/automation/runs/:id/retry` | config.approve | Chạy lại run FAILED |
| POST | `/automation/process` | config.approve | Chạy ngay một lô (bình thường do tiến trình nền) |

Biến môi trường mới: `AUTOMATION_INTERVAL_SEC` (mặc định 30; 0 = tắt tiến trình nền).

## 5. Ví dụ cấu hình

Custom Field cho PR (rút gọn):

```json
{ "entity": "pr", "fields": [
  { "key": "qty", "label_vi": "Số lượng", "type": "NUMBER", "required": true, "validation": { "min": 1 } },
  { "key": "unit_price", "label_vi": "Đơn giá", "type": "CURRENCY", "required": true },
  { "key": "total", "label_vi": "Thành tiền gồm VAT", "type": "FORMULA", "formula": "ROUND(qty * unit_price * 1.1, 0)" },
  { "key": "channel", "label_vi": "Hình thức", "type": "DROPDOWN", "options": [{ "value": "NEW", "label_vi": "Mua mới" }, { "value": "URGENT", "label_vi": "Khẩn cấp" }] },
  { "key": "urgent_reason", "label_vi": "Lý do khẩn cấp", "type": "LONG_TEXT", "visible_if": "channel = \"URGENT\"", "required": true }
] }
```

Automation: "Khi nhận PR mới, thông báo Trưởng phòng và tạo task kiểm tra checklist cho PIC" (ví dụ §6):

```json
{ "trigger": { "event": "PR_RECEIVED" },
  "actions": [
    { "type": "NOTIFY", "recipients": [{ "type": "role", "value": "MANAGER" }], "title": "PR {{code}} vừa được tiếp nhận" },
    { "type": "CREATE_TASK", "assignee": { "type": "dynamic", "value": "pic" }, "title": "Kiểm tra checklist {{code}}", "due_in_days": 1 }
  ] }
```

Biến có trong `vars` phụ thuộc từng sự kiện (giống biến của mẫu email ở Notification Engine; ví dụ `code`, `title`, `status`, `deadline`). Danh sách chính xác theo sự kiện sẽ đưa vào Studio ở Phase B.
