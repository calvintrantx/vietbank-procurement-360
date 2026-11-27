-- 003_planning_lines_contracts.sql
-- v0.2: Cơ cấu tổ chức, Purchase Type, Kế hoạch ngân sách & mua sắm, PR mở rộng (Parent/Child, Line Item),
-- liên kết nhiều-nhiều ở cấp Line Item (Kế hoạch ↔ PR ↔ TTMS ↔ Hợp đồng/PO), phê duyệt TTMS (nội bộ + HĐQLMS),
-- Hợp đồng/Phụ lục/PO, Payment Milestone & giao dịch thanh toán, kho tài liệu, cấu hình hệ thống.

-- ---------- Bộ đếm mã dùng chung ----------
CREATE TABLE code_counters (
  kind     varchar(20) NOT NULL,
  year     int NOT NULL,
  last_no  int NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, year)
);

-- ---------- Cấu hình hệ thống (key/value) ----------
CREATE TABLE system_settings (
  key         varchar(80) PRIMARY KEY,
  value       jsonb NOT NULL,
  description text,
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------- Cơ cấu tổ chức: Khối / Trung tâm / Phòng / BU / Ban (cây) ----------
ALTER TABLE departments
  ADD COLUMN unit_type varchar(20) NOT NULL DEFAULT 'DEPARTMENT'
    CHECK (unit_type IN ('DIVISION','CENTER','DEPARTMENT','BU','BOARD')),
  ADD COLUMN parent_id uuid REFERENCES departments(id),
  ADD COLUMN sort_order int NOT NULL DEFAULT 0;
ALTER TABLE departments ADD CONSTRAINT departments_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id);

-- Mảng mua sắm của Team / nhân sự (để phân công theo mảng)
ALTER TABLE categories ADD COLUMN sort_order int NOT NULL DEFAULT 0;
CREATE TABLE team_categories (
  team_id      uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  category_id  uuid NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, category_id)
);

-- ---------- Loại mua sắm (Purchase Type) ----------
CREATE TABLE purchase_types (
  code        varchar(30) PRIMARY KEY,
  name_vi     varchar(200) NOT NULL,
  name_en     varchar(200) NOT NULL,
  sort_order  int NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true
);

-- ---------- Priority: Critical / High / Normal / Low ----------
ALTER TABLE purchase_requests DROP CONSTRAINT IF EXISTS purchase_requests_priority_check;
UPDATE purchase_requests SET priority = CASE priority WHEN 'urgent' THEN 'critical' WHEN 'medium' THEN 'normal' ELSE priority END;
ALTER TABLE purchase_requests ALTER COLUMN priority SET DEFAULT 'normal';
ALTER TABLE purchase_requests ADD CONSTRAINT purchase_requests_priority_check CHECK (priority IN ('critical','high','normal','low'));

ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_priority_check;
UPDATE tasks SET priority = CASE priority WHEN 'urgent' THEN 'critical' WHEN 'medium' THEN 'normal' ELSE priority END;
ALTER TABLE tasks ALTER COLUMN priority SET DEFAULT 'normal';
ALTER TABLE tasks ADD CONSTRAINT tasks_priority_check CHECK (priority IN ('critical','high','normal','low'));

-- ---------- Nhà cung cấp (tối thiểu cho TTMS/PO/Hợp đồng; hồ sơ đầy đủ ở giai đoạn Vendor) ----------
CREATE TABLE vendors (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         varchar(30) NOT NULL UNIQUE,
  name         varchar(300) NOT NULL,
  tax_code     varchar(20),
  vendor_type  varchar(20) NOT NULL DEFAULT 'OTHER' CHECK (vendor_type IN ('OEM','DISTRIBUTOR','SI','SERVICE','CONTRACTOR','OTHER')),
  status       varchar(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','BLACKLISTED','INACTIVE')),
  contact_name varchar(200),
  email        varchar(200),
  phone        varchar(50),
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX vendors_tax_code_uq ON vendors (tax_code) WHERE tax_code IS NOT NULL;

-- ---------- Kế hoạch ngân sách & mua sắm hằng năm ----------
CREATE TABLE plan_items (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                     varchar(30) NOT NULL UNIQUE,                 -- Planning ID: PL-YYYY-NNNN
  budget_code              varchar(60),                                 -- Budget ID (mã ngân sách của Tài chính)
  fiscal_year              int NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  name                     varchar(300) NOT NULL,                       -- Tên dự án / hạng mục
  description              text,                                        -- Mô tả hàng hoá / dịch vụ
  project_id               uuid REFERENCES projects(id),
  department_id            uuid NOT NULL REFERENCES departments(id),    -- Đơn vị yêu cầu
  category_id              uuid REFERENCES categories(id),              -- Mảng / ngành hàng
  purchase_type            varchar(30) REFERENCES purchase_types(code),
  expense_type             varchar(10) NOT NULL CHECK (expense_type IN ('CAPEX','OPEX')),
  plan_type                varchar(20) NOT NULL DEFAULT 'PLANNED' CHECK (plan_type IN ('PLANNED','ADDITIONAL')),
  planned_quantity         numeric(18,3),
  currency                 char(3) NOT NULL REFERENCES currencies(code),
  fx_rate_to_vnd           numeric(20,6) NOT NULL,
  vat_rate                 numeric(5,2) NOT NULL DEFAULT 0 CHECK (vat_rate BETWEEN 0 AND 100),
  proposed_amount          numeric(20,2) NOT NULL DEFAULT 0 CHECK (proposed_amount >= 0),   -- Ngân sách đề xuất (nguyên tệ, gồm VAT)
  approved_amount          numeric(20,2) NOT NULL DEFAULT 0 CHECK (approved_amount >= 0),   -- Ngân sách được duyệt hiện hành
  approved_amount_vnd      numeric(20,0) NOT NULL DEFAULT 0,
  original_approved_vnd    numeric(20,0),                               -- Original Plan (chốt khi duyệt lần đầu)
  planned_submit_month     smallint CHECK (planned_submit_month BETWEEN 1 AND 12),   -- tháng dự kiến trình TTNS
  planned_pr_receive_date  date,
  planned_completion_date  date,
  planned_contract_date    date,
  planned_delivery_date    date,
  priority                 varchar(10) NOT NULL DEFAULT 'normal' CHECK (priority IN ('critical','high','normal','low')),
  pic_id                   uuid REFERENCES users(id),
  status                   varchar(20) NOT NULL DEFAULT 'DRAFT'
                             CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','DEFERRED','CANCELLED','CARRIED_FORWARD','CLOSED')),
  carried_from_id          uuid REFERENCES plan_items(id),
  notes                    text,
  custom_fields            jsonb NOT NULL DEFAULT '{}'::jsonb,
  approved_by              uuid REFERENCES users(id),
  approved_at              timestamptz,
  created_by               uuid NOT NULL REFERENCES users(id),
  updated_by               uuid REFERENCES users(id),
  version                  int NOT NULL DEFAULT 1,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  deleted_at               timestamptz,
  deleted_by               uuid REFERENCES users(id)
);
CREATE INDEX plan_items_year_idx ON plan_items (fiscal_year) WHERE deleted_at IS NULL;
CREATE INDEX plan_items_dept_idx ON plan_items (department_id);

-- Kế hoạch thanh toán theo tháng (VND) của hạng mục
CREATE TABLE plan_payment_schedule (
  plan_item_id  uuid NOT NULL REFERENCES plan_items(id) ON DELETE CASCADE,
  period        char(7) NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  amount_vnd    numeric(20,0) NOT NULL CHECK (amount_vnd >= 0),
  PRIMARY KEY (plan_item_id, period)
);

-- Điều chỉnh kế hoạch (Revised Plan): bổ sung ngân sách, điều chỉnh, hoãn, huỷ, chuyển năm - phải phê duyệt
CREATE TABLE plan_item_revisions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_item_id  uuid NOT NULL REFERENCES plan_items(id),
  revision_no   int NOT NULL,
  change_type   varchar(20) NOT NULL CHECK (change_type IN ('REVISE','ADDITIONAL_BUDGET','DEFER','CANCEL','CARRY_FORWARD')),
  old_values    jsonb NOT NULL,
  new_values    jsonb NOT NULL,
  reason        text NOT NULL,
  status        varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  requested_by  uuid NOT NULL REFERENCES users(id),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid REFERENCES users(id),
  decided_at    timestamptz,
  decision_note text,
  UNIQUE (plan_item_id, revision_no)
);

-- ---------- PR mở rộng: TTNS, Parent/Child, Purchase Type ----------
ALTER TABLE purchase_requests
  ADD COLUMN parent_id              uuid REFERENCES purchase_requests(id),
  ADD COLUMN purchase_type          varchar(30) REFERENCES purchase_types(code),
  ADD COLUMN ttns_ref               varchar(80),
  ADD COLUMN ttns_submitted_date    date,
  ADD COLUMN ttns_approved_date     date,
  ADD COLUMN docs_complete_date     date,
  ADD COLUMN accepted_date          date,
  ADD COLUMN required_delivery_date date,
  ADD COLUMN business_owner_id      uuid REFERENCES users(id),
  ADD COLUMN team_lead_id           uuid REFERENCES users(id),
  ADD COLUMN vendor_id              uuid REFERENCES vendors(id);
ALTER TABLE purchase_requests ADD CONSTRAINT pr_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id);
CREATE INDEX pr_parent_idx ON purchase_requests (parent_id);

-- Liên kết PR ↔ hạng mục kế hoạch (nhiều-nhiều, có số tiền phân bổ). Chỉ PR gốc (không phải Child) được liên kết.
CREATE TABLE pr_plan_links (
  pr_id                 uuid NOT NULL REFERENCES purchase_requests(id),
  plan_item_id          uuid NOT NULL REFERENCES plan_items(id),
  allocated_amount_vnd  numeric(20,0) NOT NULL CHECK (allocated_amount_vnd > 0),
  created_by            uuid NOT NULL REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pr_id, plan_item_id)
);
CREATE INDEX pr_plan_links_plan_idx ON pr_plan_links (plan_item_id);

-- Line Item của PR. Line của Child PR trỏ về line của Parent (source_line_id) để kiểm soát tách số lượng/ngân sách.
CREATE TABLE pr_line_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id           uuid NOT NULL REFERENCES purchase_requests(id),
  line_no         int NOT NULL CHECK (line_no > 0),
  source_line_id  uuid REFERENCES pr_line_items(id),
  item_name       varchar(300) NOT NULL,
  specification   text,
  uom             varchar(30) NOT NULL DEFAULT 'unit',
  quantity        numeric(18,3) NOT NULL CHECK (quantity > 0),
  est_unit_price  numeric(20,2) NOT NULL DEFAULT 0 CHECK (est_unit_price >= 0),
  est_amount      numeric(20,2) NOT NULL DEFAULT 0 CHECK (est_amount >= 0),    -- nguyên tệ của PR
  est_amount_vnd  numeric(20,0) NOT NULL DEFAULT 0,
  category_id     uuid REFERENCES categories(id),
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  UNIQUE (pr_id, line_no)
);
CREATE INDEX pr_line_items_source_idx ON pr_line_items (source_line_id);

-- ---------- TTMS (Tờ trình mua sắm) - có thể gộp line từ nhiều PR ----------
CREATE TABLE ttms (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            varchar(30) NOT NULL UNIQUE,                 -- TTMS-YYYY-NNNN
  title           varchar(300) NOT NULL,
  description     text,
  status          varchar(20) NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','INTERNAL_REVIEW','RETURNED','INTERNAL_APPROVED','COMMITTEE_REVIEW','APPROVED','REJECTED','CANCELLED')),
  total_vnd       numeric(20,0) NOT NULL DEFAULT 0,
  doc_version     int NOT NULL DEFAULT 1,                       -- phiên bản nội dung trình duyệt
  locked_at       timestamptz,                                  -- khoá nội dung khi duyệt nội bộ xong
  final_document_id uuid,                                       -- bản đã ký (documents.id)
  is_confidential boolean NOT NULL DEFAULT false,
  committee_required boolean NOT NULL DEFAULT false,              -- tính khi trình duyệt (ngưỡng HĐQLMS)
  prepared_by     uuid NOT NULL REFERENCES users(id),
  updated_by      uuid REFERENCES users(id),
  submitted_at    timestamptz,
  internal_approved_at timestamptz,
  approved_at     timestamptz,
  cancel_reason   text,
  version         int NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ttms_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ttms_id            uuid NOT NULL REFERENCES ttms(id) ON DELETE CASCADE,
  pr_line_id         uuid NOT NULL REFERENCES pr_line_items(id),
  vendor_id          uuid REFERENCES vendors(id),
  quantity           numeric(18,3) NOT NULL CHECK (quantity > 0),
  unit_price         numeric(20,2) NOT NULL CHECK (unit_price >= 0),     -- trước VAT, nguyên tệ
  currency           char(3) NOT NULL REFERENCES currencies(code),
  fx_rate_to_vnd     numeric(20,6) NOT NULL,
  vat_rate           numeric(5,2) NOT NULL DEFAULT 0 CHECK (vat_rate BETWEEN 0 AND 100),
  amount_before_vat  numeric(20,2) NOT NULL,
  vat_amount         numeric(20,2) NOT NULL,
  total_amount       numeric(20,2) NOT NULL,
  total_vnd          numeric(20,0) NOT NULL,
  notes              text
);
CREATE INDEX ttms_lines_pr_line_idx ON ttms_lines (pr_line_id);

-- Quy tắc phê duyệt TTMS (nội bộ) theo giá trị / mảng / loại mua sắm
CREATE TABLE approval_rules (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stage               varchar(20) NOT NULL CHECK (stage IN ('INTERNAL','COMMITTEE')),
  category_id         uuid REFERENCES categories(id),
  purchase_type       varchar(30) REFERENCES purchase_types(code),
  min_amount_vnd      numeric(20,0) NOT NULL DEFAULT 0,
  max_amount_vnd      numeric(20,0),
  step_no             smallint NOT NULL CHECK (step_no > 0),
  required_role_code  varchar(40) NOT NULL REFERENCES roles(code),
  is_active           boolean NOT NULL DEFAULT true
);

-- Thành viên HĐQLMS theo ghế
CREATE TABLE committee_members (
  seat        varchar(20) PRIMARY KEY CHECK (seat IN ('MEMBER_1','MEMBER_2','MEMBER_3','VICE_CHAIR','CHAIR')),
  user_id     uuid NOT NULL UNIQUE REFERENCES users(id),     -- một người không giữ 2 ghế
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Uỷ quyền phê duyệt (Delegation / Substitute Approver)
CREATE TABLE approval_delegations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delegator_id  uuid NOT NULL REFERENCES users(id),
  delegate_id   uuid NOT NULL REFERENCES users(id),
  valid_from    date NOT NULL,
  valid_to      date NOT NULL,
  reason        text NOT NULL,
  is_active     boolean NOT NULL DEFAULT true,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (delegator_id <> delegate_id),
  CHECK (valid_to >= valid_from)
);

-- Phiên phê duyệt TTMS theo vòng / giai đoạn / bước
CREATE TABLE ttms_approvals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ttms_id             uuid NOT NULL REFERENCES ttms(id),
  round_no            int NOT NULL,
  stage               varchar(20) NOT NULL CHECK (stage IN ('INTERNAL','COMMITTEE')),
  step_no             smallint NOT NULL,                 -- bước cùng số = song song
  required_role_code  varchar(40),
  assigned_user_id    uuid REFERENCES users(id),         -- HĐQLMS: người cụ thể theo ghế
  seat                varchar(20),
  status              varchar(20) NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('waiting','pending','approved','rejected','returned','superseded')),
  decided_by          uuid REFERENCES users(id),
  on_behalf_of        uuid REFERENCES users(id),         -- khi người được uỷ quyền duyệt thay
  comment             text,
  conditions          text,
  doc_version         int NOT NULL,
  activated_at        timestamptz,
  decided_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ttms_approvals_ttms_idx ON ttms_approvals (ttms_id, round_no);

-- ---------- Hợp đồng / Phụ lục / PO ----------
CREATE TABLE contracts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               varchar(30) NOT NULL UNIQUE,                 -- CT-YYYY-NNNN
  doc_type           varchar(20) NOT NULL CHECK (doc_type IN ('CONTRACT','APPENDIX','PO')),
  parent_contract_id uuid REFERENCES contracts(id),               -- Phụ lục thuộc hợp đồng
  contract_no        varchar(100),                                -- số hợp đồng thực tế
  title              varchar(300) NOT NULL,
  vendor_id          uuid NOT NULL REFERENCES vendors(id),
  signed_date        date,
  effective_date     date,
  expiry_date        date,
  currency           char(3) NOT NULL REFERENCES currencies(code),
  fx_rate_to_vnd     numeric(20,6) NOT NULL,
  value_before_vat   numeric(20,2) NOT NULL DEFAULT 0 CHECK (value_before_vat >= 0),
  vat_amount         numeric(20,2) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total_value        numeric(20,2) NOT NULL DEFAULT 0 CHECK (total_value >= 0),
  total_vnd          numeric(20,0) NOT NULL DEFAULT 0,
  payment_terms      text,
  status             varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','COMPLETED','TERMINATED','CANCELLED')),
  owner_id           uuid REFERENCES users(id),                   -- Contract Owner
  is_confidential    boolean NOT NULL DEFAULT false,
  created_by         uuid NOT NULL REFERENCES users(id),
  updated_by         uuid REFERENCES users(id),
  version            int NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  CHECK (doc_type <> 'APPENDIX' OR parent_contract_id IS NOT NULL),
  CHECK (expiry_date IS NULL OR effective_date IS NULL OR expiry_date >= effective_date)
);
CREATE INDEX contracts_vendor_idx ON contracts (vendor_id);

-- Dòng hợp đồng: phần (số lượng/giá trị) của dòng TTMS được đặt hàng trong hợp đồng này
CREATE TABLE contract_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id        uuid NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  ttms_line_id       uuid NOT NULL REFERENCES ttms_lines(id),
  quantity           numeric(18,3) NOT NULL CHECK (quantity > 0),
  amount_before_vat  numeric(20,2) NOT NULL,
  vat_amount         numeric(20,2) NOT NULL,
  total_amount       numeric(20,2) NOT NULL,
  total_vnd          numeric(20,0) NOT NULL
);
CREATE INDEX contract_lines_ttms_line_idx ON contract_lines (ttms_line_id);

-- Quyền xem hợp đồng theo hồ sơ (Access Level 1/2/3, quyền View/Print/Download/Share độc lập)
CREATE TABLE contract_access_grants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id     uuid NOT NULL REFERENCES contracts(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  access_level    smallint NOT NULL CHECK (access_level IN (1,2,3)),
  show_price      boolean NOT NULL DEFAULT false,
  can_view        boolean NOT NULL DEFAULT true,
  can_print       boolean NOT NULL DEFAULT false,
  can_download    boolean NOT NULL DEFAULT false,
  can_share       boolean NOT NULL DEFAULT false,
  appendix_ids    uuid[] NOT NULL DEFAULT '{}',                    -- Level 3: chỉ các phụ lục này
  expires_at      timestamptz,
  granted_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  UNIQUE (contract_id, user_id)
);

-- ---------- Payment Milestone & giao dịch thanh toán ----------
CREATE TABLE payment_milestones (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                varchar(30) NOT NULL UNIQUE,              -- PAY-YYYY-NNNN (Payment ID)
  contract_id         uuid NOT NULL REFERENCES contracts(id),
  seq                 int NOT NULL CHECK (seq > 0),
  description         varchar(300) NOT NULL,
  payment_condition   text,
  planned_percentage  numeric(6,3) CHECK (planned_percentage IS NULL OR planned_percentage BETWEEN 0 AND 100),
  planned_amount_before_vat numeric(20,2) NOT NULL CHECK (planned_amount_before_vat >= 0),
  vat_amount          numeric(20,2) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  planned_total       numeric(20,2) NOT NULL CHECK (planned_total >= 0),
  planned_total_vnd   numeric(20,0) NOT NULL,
  planned_date        date,
  required_documents  text,
  acceptance_ref      varchar(100),
  owner_id            uuid REFERENCES users(id),
  is_on_hold          boolean NOT NULL DEFAULT false,
  is_cancelled        boolean NOT NULL DEFAULT false,
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             int NOT NULL DEFAULT 1,
  UNIQUE (contract_id, seq)
);

CREATE TABLE payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code              varchar(30) NOT NULL UNIQUE,                -- PMT-YYYY-NNNN
  milestone_id      uuid NOT NULL REFERENCES payment_milestones(id),
  payment_type      varchar(20) NOT NULL CHECK (payment_type IN ('ADVANCE','PARTIAL','FINAL','RETENTION','REFUND','ADJUSTMENT')),
  status            varchar(25) NOT NULL DEFAULT 'REQUESTED'
                      CHECK (status IN ('REQUESTED','UNDER_REVIEW','APPROVED','SUBMITTED_TO_FINANCE','PAID','ON_HOLD','REJECTED','CANCELLED')),
  request_date      date NOT NULL,
  amount            numeric(20,2) NOT NULL CHECK (amount > 0),  -- luôn dương; REFUND được trừ khi tổng hợp
  currency          char(3) NOT NULL REFERENCES currencies(code),
  fx_rate_to_vnd    numeric(20,6) NOT NULL,
  amount_vnd        numeric(20,0) NOT NULL,
  actual_date       date,
  invoice_no        varchar(100),
  payment_ref       varchar(100),
  evidence_document_id uuid,
  variance_reason   text,
  requested_by      uuid NOT NULL REFERENCES users(id),
  confirmed_by      uuid REFERENCES users(id),
  confirmed_at      timestamptz,
  notes             text,
  version           int NOT NULL DEFAULT 1,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'PAID' OR (actual_date IS NOT NULL AND payment_ref IS NOT NULL AND confirmed_by IS NOT NULL))
);
CREATE INDEX payments_milestone_idx ON payments (milestone_id);

-- ---------- Kho tài liệu (file lưu ngoài DB, có hash) ----------
CREATE TABLE documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity          varchar(30) NOT NULL,
  entity_id       uuid NOT NULL,
  doc_kind        varchar(40) NOT NULL,
  filename        varchar(255) NOT NULL,
  mime_type       varchar(100) NOT NULL,
  size_bytes      bigint NOT NULL CHECK (size_bytes > 0),
  sha256          char(64) NOT NULL,
  storage_key     varchar(200) NOT NULL UNIQUE,
  is_confidential boolean NOT NULL DEFAULT false,
  uploaded_by     uuid NOT NULL REFERENCES users(id),
  uploaded_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE INDEX documents_entity_idx ON documents (entity, entity_id);
ALTER TABLE ttms ADD CONSTRAINT ttms_final_doc_fk FOREIGN KEY (final_document_id) REFERENCES documents(id);
ALTER TABLE payments ADD CONSTRAINT payments_evidence_fk FOREIGN KEY (evidence_document_id) REFERENCES documents(id);

-- ---------- Bình luận dùng chung (TTMS, hợp đồng, thanh toán...) ----------
CREATE TABLE entity_comments (
  id          bigserial PRIMARY KEY,
  entity      varchar(30) NOT NULL,
  entity_id   uuid NOT NULL,
  author_id   uuid NOT NULL REFERENCES users(id),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX entity_comments_idx ON entity_comments (entity, entity_id);

-- ---------- Yêu cầu cấp quyền xem hợp đồng ----------
CREATE TABLE contract_access_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id   uuid NOT NULL REFERENCES contracts(id),
  requester_id  uuid NOT NULL REFERENCES users(id),
  access_level  smallint NOT NULL CHECK (access_level IN (1,2,3)),
  reason        text NOT NULL,
  status        varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  decided_by    uuid REFERENCES users(id),
  decided_at    timestamptz,
  decision_note text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contract_access_requests_contract_idx ON contract_access_requests (contract_id, status);
