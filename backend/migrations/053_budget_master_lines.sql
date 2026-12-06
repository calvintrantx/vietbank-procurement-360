-- 053: Phase MN-2a. Ngân sách gốc (Budget Master, REQ-MN-006) và dòng chi tiết gói kế hoạch (Line Items, REQ-MN-008).
-- Mô hình 3 tầng, mỗi số tiền chỉ có một nơi lưu (không cộng trùng):
--   budgets          : trần ngân sách do Tài chính cấp theo mã ngân sách / năm (VND).
--   plan_items       : gói kế hoạch mua sắm (đã có), phân bổ từ một ngân sách gốc qua plan_items.budget_id.
--   plan_item_lines  : chi tiết hạng mục (BOM) của gói; tổng dòng là ước tính, không cộng thêm vào ngân sách gói.
-- Chỉ thêm bảng / cột mới; không đổi dữ liệu hiện có.

CREATE TABLE budgets (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                       varchar(60) NOT NULL,                       -- Budget ID của Tài chính
  fiscal_year                int NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  name                       varchar(300) NOT NULL,
  owner_department_id        uuid NOT NULL REFERENCES departments(id),   -- Budget Owner
  beneficiary_department_id  uuid REFERENCES departments(id),            -- đơn vị thụ hưởng (nếu khác chủ sở hữu)
  cost_center                varchar(60),
  funding_source             varchar(60),
  expense_type               varchar(10) NOT NULL CHECK (expense_type IN ('CAPEX','OPEX')),
  original_amount_vnd        numeric(20,0),                              -- chốt khi duyệt lần đầu
  approved_amount_vnd        numeric(20,0) NOT NULL DEFAULT 0 CHECK (approved_amount_vnd >= 0),   -- hiện hành (đề xuất khi DRAFT)
  contingency_vnd            numeric(20,0) NOT NULL DEFAULT 0 CHECK (contingency_vnd >= 0),      -- dự phòng, không phân bổ cho gói
  status                     varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','CLOSED')),
  notes                      text,
  approved_by                uuid REFERENCES users(id),
  approved_at                timestamptz,
  created_by                 uuid NOT NULL REFERENCES users(id),
  updated_by                 uuid REFERENCES users(id),
  version                    int NOT NULL DEFAULT 1,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  deleted_at                 timestamptz,
  CONSTRAINT budgets_contingency_le_approved CHECK (contingency_vnd <= approved_amount_vnd)
);
CREATE UNIQUE INDEX budgets_year_code_uq ON budgets (fiscal_year, code) WHERE deleted_at IS NULL;
CREATE INDEX budgets_owner_idx ON budgets (owner_department_id);

-- Điều chỉnh ngân sách gốc sau khi duyệt: tạo phiên bản mới, phải được người khác duyệt (maker-checker).
CREATE TABLE budget_revisions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  budget_id           uuid NOT NULL REFERENCES budgets(id),
  revision_no         int NOT NULL,
  old_amount_vnd      numeric(20,0) NOT NULL,
  new_amount_vnd      numeric(20,0) NOT NULL CHECK (new_amount_vnd >= 0),
  old_contingency_vnd numeric(20,0) NOT NULL,
  new_contingency_vnd numeric(20,0) NOT NULL CHECK (new_contingency_vnd >= 0),
  reason              text NOT NULL,
  status              varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  requested_by        uuid NOT NULL REFERENCES users(id),
  requested_at        timestamptz NOT NULL DEFAULT now(),
  decided_by          uuid REFERENCES users(id),
  decided_at          timestamptz,
  decision_note       text,
  UNIQUE (budget_id, revision_no)
);
CREATE UNIQUE INDEX budget_revisions_one_pending ON budget_revisions (budget_id) WHERE status = 'PENDING';

ALTER TABLE plan_items ADD COLUMN budget_id uuid REFERENCES budgets(id);
CREATE INDEX plan_items_budget_idx ON plan_items (budget_id) WHERE budget_id IS NOT NULL;

-- Chi tiết hạng mục của gói kế hoạch. Tiền theo nguyên tệ của gói (plan_items.currency).
CREATE TABLE plan_item_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_item_id   uuid NOT NULL REFERENCES plan_items(id),
  line_no        int NOT NULL CHECK (line_no >= 1),
  description    varchar(500) NOT NULL,
  brand          varchar(120),
  model          varchar(120),
  sku            varchar(120),
  specification  text,
  uom            varchar(30) NOT NULL,
  quantity       numeric(18,3) NOT NULL CHECK (quantity > 0),
  unit_price     numeric(20,2) NOT NULL CHECK (unit_price >= 0),
  discount_pct   numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  vat_rate       numeric(5,2) NOT NULL DEFAULT 0 CHECK (vat_rate BETWEEN 0 AND 100),
  line_total     numeric(20,2) NOT NULL CHECK (line_total >= 0),   -- tính ở máy chủ: qty x đơn giá x (1 - CK) x (1 + VAT), làm tròn 2 số
  notes          text,
  created_by     uuid NOT NULL REFERENCES users(id),
  updated_by     uuid REFERENCES users(id),
  version        int NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX plan_item_lines_no_uq ON plan_item_lines (plan_item_id, line_no) WHERE deleted_at IS NULL;

-- Quyền lập / sửa / đề xuất điều chỉnh ngân sách gốc. Duyệt dùng plan.approve (người lập không tự duyệt).
INSERT INTO permissions (code, module, action, description) VALUES
  ('budget.manage', 'plan', 'budget_manage', 'Lập, sửa và đề xuất điều chỉnh ngân sách gốc (Budget Master); duyệt dùng plan.approve')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_code, scope)
SELECT r.id, x.perm, 'all' FROM roles r JOIN (VALUES ('MANAGER','budget.manage'), ('PROC_ADMIN','budget.manage'),
                                         ('DIRECTOR','budget.manage'), ('SUPER_ADMIN','budget.manage')) AS x(role, perm) ON x.role = r.code
ON CONFLICT DO NOTHING;

-- Menu: thêm "Ngân sách gốc" vào nhóm 02 ngay sau Kế hoạch năm; đẩy các submenu còn lại xuống một bậc.
UPDATE nav_menus SET sort_order = sort_order + 1, updated_at = now() WHERE parent_code = 'M02_BUDGET' AND sort_order >= 2;
INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, is_visible, is_locked, availability, planned_phase)
VALUES ('M02_BUDGET_MASTER', 'M02_BUDGET', 'Ngân sách gốc (Budget Master)', 'Budget master', 'savings', '/budgets', 'plan.read', 2, true, false, 'AVAILABLE', NULL)
ON CONFLICT (code) DO NOTHING;
