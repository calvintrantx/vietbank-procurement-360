# 02. Mô hình dữ liệu (ERD)

> Nguồn sự thật: `backend/migrations/001_core_rbac.sql` và `002_master_pr_task.sql`.
> Giai đoạn 1–2 (bản hiện tại) có **24 bảng nghiệp vụ** cộng bảng kỹ thuật `schema_migrations`.
> Sơ đồ dùng cú pháp Mermaid (xem được trên GitHub, GitLab, VS Code).

## 1. Quy ước chung

- Khoá chính `uuid` (`gen_random_uuid()`). Riêng bảng nhật ký dùng `bigserial`.
- Thời gian dùng `timestamptz`. Ngày nghiệp vụ (deadline, ngày nhận, ngày hoàn thành) dùng `date`.
- **Xoá mềm:** `deleted_at`, `deleted_by` trên `users`, `purchase_requests`, `tasks`.
- **Khoá lạc quan:** cột `version` trên `purchase_requests` và `tasks`.
- **Tiền tệ:** `numeric(20,2)` cho nguyên tệ, `numeric(20,0)` cho VND quy đổi, `numeric(20,6)` cho tỷ giá. Không dùng kiểu số thực.
- **Mã hồ sơ:** `PR-YYYY-NNNN`, `TSK-YYYY-NNNN`, sinh nguyên tử bằng bảng đếm theo năm.

## 2. Tổ chức, người dùng, phân quyền, phiên, audit

```mermaid
erDiagram
  departments ||--o{ teams : "có"
  departments ||--o{ users : "thuộc"
  teams ||--o{ users : "thuộc"
  users ||--o{ users : "manager_id"
  teams }o--o| users : "lead_user_id"
  users ||--o{ user_roles : "gồm"
  roles ||--o{ user_roles : "gồm"
  roles ||--o{ role_permissions : "gồm"
  permissions ||--o{ role_permissions : "gồm"
  users ||--o{ record_grants : "được cấp"
  users ||--o{ refresh_tokens : "gồm"
  users ||--o{ audit_logs : "actor_id (không FK)"

  departments {
    uuid id PK
    varchar code UK
    varchar name_vi
    varchar name_en
    boolean is_active
  }
  teams {
    uuid id PK
    varchar code UK
    uuid department_id FK
    uuid lead_user_id FK
  }
  users {
    uuid id PK
    varchar username "UK lower(), khi chưa xoá"
    varchar email "UK lower(), khi chưa xoá"
    varchar full_name
    text password_hash "scrypt"
    uuid department_id FK
    uuid team_id FK
    uuid manager_id FK
    varchar status "active|locked|disabled"
    int failed_login_count
    timestamptz locked_until
    boolean must_change_password
    boolean mfa_enabled
    text mfa_secret "AES-256-GCM"
    varchar preferred_language "vi|en"
    timestamptz deleted_at
  }
  roles {
    uuid id PK
    varchar code UK
    varchar name_vi
    varchar name_en
    boolean is_system
  }
  permissions {
    varchar code PK
    varchar module
    varchar action
    text description
  }
  role_permissions {
    uuid role_id PK,FK
    varchar permission_code PK,FK
    varchar scope "own|team|department|all|granted"
  }
  user_roles {
    uuid user_id PK,FK
    uuid role_id PK,FK
    uuid granted_by FK
    timestamptz granted_at
  }
  record_grants {
    uuid id PK
    varchar entity "pr|task"
    uuid entity_id
    uuid user_id FK
    varchar access "read"
    timestamptz expires_at
  }
  refresh_tokens {
    uuid id PK
    uuid user_id FK
    uuid family_id
    char token_hash UK "SHA-256"
    timestamptz expires_at
    timestamptz revoked_at
    uuid replaced_by
  }
  audit_logs {
    bigserial id PK
    uuid actor_id
    varchar action
    varchar entity
    varchar entity_id
    jsonb before_data
    jsonb after_data
    varchar ip
    char prev_hash
    char hash UK
  }
```

**Ràng buộc đặc biệt**
- `audit_logs`: trigger `audit_logs_block_mutation` chặn UPDATE, DELETE, TRUNCATE. Mỗi bản ghi lưu `prev_hash` và `hash = SHA-256(prev_hash + nội dung chuẩn hoá)`. Vì vậy sửa hoặc xoá bất kỳ dòng nào (kể cả bằng quyền DBA) đều bị `/audit-logs/verify` phát hiện.
- `audit_logs.actor_id` cố ý **không** có khoá ngoại, để nhật ký vẫn còn nguyên khi người dùng bị xoá mềm hoặc thay đổi.
- `record_grants.entity_id` là khoá đa hình (pr hoặc task), không có khoá ngoại. Toàn vẹn được kiểm soát ở tầng service.

## 3. Master data, PR, phê duyệt, task

```mermaid
erDiagram
  currencies ||--o{ purchase_requests : "currency"
  departments ||--o{ purchase_requests : "đơn vị yêu cầu"
  categories ||--o{ purchase_requests : "gồm"
  categories ||--o{ categories : "parent_id"
  projects ||--o{ purchase_requests : "gồm"
  users ||--o{ purchase_requests : "requester / PIC / backup PIC / created_by"
  purchase_requests ||--o{ pr_status_history : "gồm"
  purchase_requests ||--o{ pr_approvals : "gồm"
  roles ||--o{ approval_matrix : "required_role_code"
  purchase_requests ||--o{ tasks : "pr_id (tuỳ chọn)"
  tasks ||--o{ tasks : "parent_task_id (subtask)"
  tasks ||--o{ task_checklist_items : "gồm"
  tasks ||--o{ task_comments : "gồm"
  users ||--o{ tasks : "assignee / backup / assigned_by"
  purchase_requests ||--o{ deadline_changes : "entity=pr"
  tasks ||--o{ deadline_changes : "entity=task"

  currencies {
    char code PK
    varchar name
    smallint decimals
    numeric rate_to_vnd
    boolean is_base
  }
  categories {
    uuid id PK
    varchar code UK
    uuid parent_id FK
  }
  projects {
    uuid id PK
    varchar code UK
    varchar name
  }
  holidays {
    date holiday_date PK
    varchar name_vi
    varchar name_en
  }
  purchase_requests {
    uuid id PK
    varchar code UK "PR-YYYY-NNNN"
    varchar title
    varchar pr_type "goods|services|it|construction|other"
    varchar expense_type "CAPEX|OPEX"
    varchar priority "low|medium|high|urgent"
    uuid department_id FK
    numeric budget_amount
    char currency FK
    numeric fx_rate_to_vnd "tỷ giá chốt"
    numeric budget_amount_vnd
    varchar status "14 trạng thái"
    varchar held_from_status
    date received_date
    date deadline
    smallint progress "0-100"
    varchar delay_responsibility
    boolean is_confidential
    uuid requester_id FK
    uuid pic_id FK
    uuid backup_pic_id FK
    int version
    timestamptz deleted_at
  }
  pr_status_history {
    bigserial id PK
    uuid pr_id FK
    varchar from_status
    varchar to_status
    varchar action
    text comment
    uuid actor_id FK
  }
  approval_matrix {
    uuid id PK
    varchar pr_type "NULL = mọi loại"
    numeric min_amount_vnd
    numeric max_amount_vnd "NULL = vô hạn"
    smallint step_no
    varchar required_role_code FK
  }
  pr_approvals {
    uuid id PK
    uuid pr_id FK
    int round_no
    smallint step_no
    varchar required_role_code
    varchar status "pending|approved|rejected|superseded"
    uuid approver_id FK
  }
  tasks {
    uuid id PK
    varchar code UK "TSK-YYYY-NNNN"
    uuid pr_id FK
    uuid parent_task_id FK
    varchar status "todo|in_progress|blocked|done|cancelled"
    varchar priority
    uuid assignee_id FK
    uuid backup_assignee_id FK
    uuid assigned_by FK
    date assigned_date
    date deadline
    date completed_date
    smallint progress
    int version
  }
  task_checklist_items {
    uuid id PK
    uuid task_id FK
    varchar content
    boolean is_done
    int sort_order
  }
  task_comments {
    uuid id PK
    uuid task_id FK
    uuid author_id FK
    text body
  }
  deadline_changes {
    bigserial id PK
    varchar entity "pr|task"
    uuid entity_id
    date old_deadline
    date new_deadline
    text reason "bắt buộc"
    uuid changed_by FK
  }
  pr_code_counters {
    int year PK
    int last_no
  }
  task_code_counters {
    int year PK
    int last_no
  }
```

**Quy tắc dữ liệu chính**
- `approval_matrix`: khoảng giá trị là `[min, max)`, tức gồm `min` và không gồm `max`. Dòng có `pr_type` cụ thể được ưu tiên hơn dòng chung (`pr_type IS NULL`).
- `pr_approvals`: mỗi lần trình duyệt tạo một **vòng** (`round_no`) mới. Khi bị từ chối, các bước còn chờ chuyển sang `superseded`. Lịch sử các vòng được giữ nguyên.
- `purchase_requests.held_from_status`: lưu bước trước khi tạm dừng (`ON_HOLD`) để `resume` quay về đúng bước đó.
- Subtask chỉ 1 cấp (task → subtask). Task cha không thể chuyển `done` khi còn subtask chưa xong (kiểm tra ở service).

## 4. Bảng sẽ bổ sung ở các giai đoạn sau [Kế hoạch]

| Giai đoạn | Bảng dự kiến |
|---|---|
| 3 – Nhà cung cấp, PO | `vendors`, `vendor_contacts`, `vendor_evaluations`, `vendor_blacklist`, `rfqs`, `rfq_invitations`, `quotations`, `quotation_items`, `evaluations`, `purchase_orders`, `po_items` |
| 4 – Hợp đồng, tài liệu | `contracts`, `contract_milestones`, `contract_amendments`, `documents`, `document_versions` (lưu trữ ngoài DB, có hash), `document_access_logs` |
| 5 – KPI, SLA, tài chính, báo cáo | `sla_policies`, `sla_events`, `kpi_definitions`, `kpi_snapshots`, `budgets`, `budget_commitments`, `payments`, `report_schedules` |
| 6 – Mobile, AI | `notifications`, `device_tokens`, `ai_suggestions` (có nhật ký người duyệt) |
