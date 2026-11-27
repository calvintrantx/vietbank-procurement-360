# 04. Quy trình nghiệp vụ (Workflow)

> Nguồn sự thật: `backend/src/modules/pr/workflow.ts` (máy trạng thái thuần logic, có unit test), `approval.ts`, `service.ts`, `tasks/service.ts`.

## 1. Quy trình mua sắm PR/TTNS

> **Thuật ngữ:** TTMS chính là PO (lệnh mua sắm); hệ thống dùng một chứng từ duy nhất, không có PO riêng. Một TTMS / PO có thể gồm dòng hàng của nhiều PR và nhiều PR con; ngân sách và số lượng còn lại vẫn kiểm tra riêng từng PR. PR / PR con dạng gói (thiết bị hạ tầng, dịch vụ tư vấn, dự án) không cần đơn giá từng hạng mục: TTMS tham chiếu thẳng PR (`pr_id`) và giá trị được kiểm theo tổng ngân sách của PR đó; hệ thống tự tạo một dòng "gói" (SL 1) nếu PR chưa có dòng nào.

**Gói mua sắm** áp dụng cho nhiều loại mua sắm: Hàng hoá, Thiết bị hạ tầng, Tư vấn, Dịch vụ, Dự án, Sự kiện, Giải pháp, Xây dựng, Cải tạo / sửa chữa, Khai trương... (`package_types`, Admin tuỳ chỉnh, gắn vào PR qua `package_type`, PR con kế thừa từ PR cha): `ITEMIZED` = có đơn giá từng hạng mục / thiết bị (PC, nội thất, quà tặng, lịch...), TTMS phải chọn dòng hàng (`PACKAGE_REQUIRES_ITEMS` nếu tham chiếu cả PR); `LUMP_SUM` = trọn gói (gói thiết bị hạ tầng, dịch vụ tư vấn, dịch vụ), TTMS lấy theo ngân sách PR; `MIXED` = các gói tổng hợp như Dự án / Sự kiện / Xây dựng, có cả dòng hàng có đơn giá và phần trọn gói. Mặc định có 10 loại (Hàng hoá có đơn giá = `ITEMIZED`; Thiết bị hạ tầng, Tư vấn, Dịch vụ = `LUMP_SUM`; Dự án, Sự kiện, Giải pháp, Xây dựng, Cải tạo / sửa chữa, Khai trương = `MIXED`); PR không chọn loại gói thì không bị ràng buộc.

Chuỗi theo yêu cầu gốc: PR/TTNS → RFQ/RFP → Quotation → Evaluation → Negotiation → Approval → TTMS/PO/Contract → Delivery → Acceptance → Payment → Closed.

| # | Trạng thái (mã) | Tên hiển thị (VI) | Tiến độ gợi ý |
|:-:|---|---|:-:|
| 1 | `DRAFT` | Nháp | 0% |
| 2 | `SUBMITTED` | Đã nhận PR/TTNS | 5% |
| 3 | `RFQ` | RFQ/RFP | 15% |
| 4 | `QUOTATION` | Báo giá | 25% |
| 5 | `EVALUATION` | Đánh giá | 35% |
| 6 | `NEGOTIATION` | Đàm phán | 45% |
| 7 | `APPROVAL` | Chờ phê duyệt | 55% |
| 8 | `CONTRACTING` | TTMS/PO/Hợp đồng | 65% |
| 9 | `DELIVERY` | Giao hàng | 75% |
| 10 | `ACCEPTANCE` | Nghiệm thu | 85% |
| 11 | `PAYMENT` | Thanh toán | 95% |
| 12 | `CLOSED` | Hoàn thành | 100% |
| — | `ON_HOLD` | Tạm dừng | giữ nguyên |
| — | `CANCELLED` | Đã huỷ | giữ nguyên |

```mermaid
stateDiagram-v2
  direction LR
  [*] --> DRAFT
  DRAFT --> SUBMITTED: submit
  SUBMITTED --> DRAFT: return_to_draft (lý do)
  SUBMITTED --> RFQ: advance
  RFQ --> QUOTATION: advance
  QUOTATION --> EVALUATION: advance
  EVALUATION --> NEGOTIATION: advance
  EVALUATION --> APPROVAL: submit_for_approval
  NEGOTIATION --> APPROVAL: submit_for_approval
  APPROVAL --> APPROVAL: approve (còn bước)
  APPROVAL --> CONTRACTING: approve (bước cuối)
  APPROVAL --> NEGOTIATION: reject (lý do)
  CONTRACTING --> DELIVERY: advance
  DELIVERY --> ACCEPTANCE: advance
  ACCEPTANCE --> PAYMENT: advance
  PAYMENT --> CLOSED: advance
  CLOSED --> [*]
```

Ngoài các bước trên, có hai hành động "ngang":
- `hold` (bắt buộc lý do): áp dụng từ SUBMITTED … PAYMENT, **trừ** DRAFT và APPROVAL. PR chuyển sang `ON_HOLD`; `resume` đưa PR về đúng bước trước khi dừng.
- `cancel` (bắt buộc lý do): áp dụng từ mọi trạng thái chưa kết thúc. PR chuyển sang `CANCELLED`.

### 1.1 Bảng hành động

| Hành động | Từ trạng thái | Đến | Quyền cần | Bắt buộc lý do |
|---|---|---|---|:-:|
| `submit` | DRAFT | SUBMITTED | `pr.update` | |
| `return_to_draft` | SUBMITTED | DRAFT | `pr.transition` | ✔ |
| `advance` | SUBMITTED, RFQ, QUOTATION, EVALUATION, CONTRACTING, DELIVERY, ACCEPTANCE, PAYMENT | bước kế tiếp | `pr.transition` | |
| `submit_for_approval` | EVALUATION, NEGOTIATION | APPROVAL | `pr.transition` | |
| `approve` | APPROVAL | APPROVAL (còn bước) / CONTRACTING (bước cuối) | `pr.approve` + Maker-Checker | |
| `reject` | APPROVAL | NEGOTIATION | `pr.approve` + Maker-Checker | ✔ |
| `hold` | SUBMITTED … PAYMENT (trừ APPROVAL) | ON_HOLD | `pr.transition` | ✔ |
| `resume` | ON_HOLD | bước trước khi dừng | `pr.transition` | |
| `cancel` | mọi trạng thái trừ CLOSED, CANCELLED | CANCELLED | `pr.cancel` | ✔ |

Lý do tối thiểu 3 ký tự (`COMMENT_REQUIRED`). Mọi hành động cần gửi kèm `version` hiện tại; nếu người khác đã sửa trước thì trả 409 `VERSION_CONFLICT`. Mỗi lần chuyển bước ghi `pr_status_history` và `audit_logs`.

### 1.2 Điều kiện nghiệp vụ

| Thời điểm | Điều kiện | Mã lỗi |
|---|---|---|
| `submit` | Bắt buộc có category, deadline, ngân sách > 0. Hệ thống tự ghi `submitted_at`, và `received_date` = hôm nay nếu còn trống. | `PR_INCOMPLETE` (422) |
| `submit_for_approval` | Bắt buộc đã có PIC và ngân sách quy đổi VND > 0. Hệ thống tạo một vòng phê duyệt mới theo Approval Matrix. | `PIC_REQUIRED`, `BUDGET_REQUIRED` |
| Sửa PR sau khi đã gửi | Chỉ người có `pr.transition` (bộ phận mua sắm). Đơn vị yêu cầu chỉ sửa khi còn DRAFT. | `PR_NOT_EDITABLE` |
| Sửa ngân sách / tiền tệ | Cần `pr.view_financial`. Bị **khoá** từ APPROVAL trở đi để bảo toàn giá trị đã được duyệt. | `FINANCIAL_NOT_ALLOWED`, `FINANCIAL_LOCKED` |
| Đổi deadline (đã có deadline) | Bắt buộc lý do ≥ 5 ký tự. Lịch sử lưu ở `deadline_changes`. | `DEADLINE_REASON_REQUIRED` |
| PIC / Backup PIC | Phải là người dùng đang hoạt động, hai người khác nhau. Đổi PIC cần `pr.assign`. | `PIC_EQUALS_BACKUP`, `ASSIGN_NOT_ALLOWED` |
| Xoá PR | Chỉ khi DRAFT (xoá mềm). Trạng thái khác thì dùng `cancel`. | `PR_NOT_DRAFT` |
| CLOSED / CANCELLED | Không sửa được nữa. | `PR_LOCKED` |

**Tiến độ tự động.** Khi đi tiến: tiến độ = max(tiến độ hiện tại, mức gợi ý của bước mới). Khi đi lùi (`return_to_draft`, `reject`): về mức gợi ý của bước đích. `hold`, `resume`, `cancel`: giữ nguyên. `CLOSED` luôn bằng 100%.

**Nguyên nhân chậm và trách nhiệm.** Trường `delay_reason` và `delay_responsibility`, với các giá trị: procurement, requestor, bda, it, finance, approval, vendor, other. Dashboard tổng hợp PR quá hạn theo trách nhiệm.

## 2. Phê duyệt theo Approval Matrix

### 2.1 Cấu hình khởi tạo (dữ liệu mô phỏng, Calvin cần xác nhận hạn mức thật)

| Giá trị quy đổi VND | Bước 1 | Bước 2 | Bước 3 |
|---|---|---|---|
| 0 ≤ giá trị < 100.000.000 | MANAGER | | |
| 100.000.000 ≤ giá trị < 1.000.000.000 | MANAGER | DIRECTOR | |
| giá trị ≥ 1.000.000.000 | MANAGER | DIRECTOR | COMMITTEE |

- Ma trận áp dụng cho mọi loại PR (`pr_type = NULL`). Có thể thêm dòng riêng cho từng loại (goods / services / it / construction / other); **dòng riêng được ưu tiên** hơn dòng chung.
- Cấu hình qua API `PUT /api/v1/master/approval-matrix` (quyền `master.manage`). Hệ thống kiểm tra khoảng giá trị hợp lệ và ghi audit. Giao diện chỉnh trên app: **[Kế hoạch]**.

### 2.2 Luồng phê duyệt

```mermaid
sequenceDiagram
  participant P as PIC (Purchaser)
  participant S as Hệ thống
  participant M as Manager
  participant D as Director
  P->>S: submit_for_approval (PR 450 triệu VND)
  S->>S: Chọn bước theo matrix: 1-MANAGER, 2-DIRECTOR (vòng n+1)
  M->>S: approve bước 1
  S->>S: Kiểm tra Maker-Checker, vai trò, không trùng người duyệt
  S-->>M: PR vẫn ở APPROVAL (còn bước 2)
  D->>S: approve bước 2
  S-->>D: PR chuyển CONTRACTING
  Note over S: Nếu bất kỳ bước nào reject: PR về NEGOTIATION, các bước còn chờ thành "superseded".<br/>Trình duyệt lại sẽ mở vòng mới.
```

**Quy tắc Maker-Checker**
1. Phê duyệt tuần tự: chỉ bước `pending` có số thứ tự nhỏ nhất được xử lý.
2. Người phê duyệt phải có đúng vai trò của bước đó.
3. Người tạo, người đề nghị, PIC, Backup PIC không được phê duyệt.
4. Một người không được duyệt hai bước trong cùng một vòng.

## 3. Quy trình Task / Subtask

```mermaid
stateDiagram-v2
  direction LR
  [*] --> todo
  todo --> in_progress
  in_progress --> blocked
  blocked --> in_progress
  in_progress --> done
  todo --> cancelled
  in_progress --> cancelled
  done --> in_progress: mở lại (xoá ngày hoàn thành)
```

Sơ đồ trên là luồng thường dùng. API cho phép đổi giữa 5 trạng thái bất kỳ, nhưng phải tuân theo các quy tắc dưới đây.

| Quy tắc | Chi tiết | Mã lỗi |
|---|---|---|
| Giao việc | Người giao cần `task.assign`. Người nhận phải nằm trong phạm vi của người giao. Người giao (`assigned_by`) được ghi tự động. | `ASSIGN_OUT_OF_SCOPE`, `ASSIGN_NOT_ALLOWED` |
| Người phụ trách và người dự phòng | Phải khác nhau. | `ASSIGNEE_EQUALS_BACKUP` |
| Chuyên viên cập nhật | Trạng thái, tiến độ, ngày hoàn thành, mô tả. Đổi tiêu đề, ưu tiên, deadline chỉ được với task tự tạo và tự giao cho chính mình. | `ASSIGN_NOT_ALLOWED` |
| Hoàn thành | Chuyển `done` thì tiến độ = 100%, ngày hoàn thành mặc định hôm nay. Task cha chỉ `done` khi mọi subtask đã `done` hoặc `cancelled`. | `SUBTASKS_OPEN` |
| Ngày tháng | Ngày hoàn thành chỉ có khi `done` và không trước ngày giao. Deadline không trước ngày giao. | `INVALID_COMPLETED_DATE`, `INVALID_DEADLINE` |
| Đổi deadline | Bắt buộc lý do ≥ 5 ký tự, lưu lịch sử. | `DEADLINE_REASON_REQUIRED` |
| Subtask | Chỉ một cấp (task → subtask). | `MAX_DEPTH` |
| Checklist, bình luận | Thêm và đánh dấu checklist; bình luận cần `task.comment`. | |
| Xoá | Xoá mềm, kèm subtask; cần `task.delete`. | |

Giao diện có dạng **Bảng** và **Kanban** (kéo thả để đổi trạng thái). Gantt và Calendar: **[Kế hoạch]** phần còn lại của Giai đoạn 2.

## 4. Chưa có trong bản 0.1.0 [Kế hoạch]

- SLA Engine theo ngày làm việc / ngày lễ. Bảng `holidays` đã có dữ liệu, nhưng chưa có engine tính SLA. Chưa có tạm dừng SLA kèm phê duyệt, và chưa tách Lead Time / Processing Time / thời gian chờ từng bên (Giai đoạn 5).
- Chi tiết RFQ, báo giá, so sánh giá (Giai đoạn 3; PO chính là TTMS). Hợp đồng, tài liệu (Giai đoạn 4).
- Thông báo in-app / email / push và escalation (Giai đoạn 6).
- Uỷ quyền phê duyệt khi vắng mặt, phê duyệt song song.
