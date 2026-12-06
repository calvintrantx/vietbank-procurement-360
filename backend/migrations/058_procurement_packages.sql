-- 058: Phase MN-5a. Gói mua sắm (Menu 06, REQ-MN-029…034).
-- Gói là đối tượng TỔNG HỢP: chỉ tham chiếu kế hoạch và PR, không sao chép số liệu PR / TTMS / hợp đồng / thanh toán.
-- Số liệu tài chính của gói tính lúc đọc từ chuỗi Kế hoạch › PR › Line › TTMS › Hợp đồng › Thanh toán (finance engine).
-- Chống tính trùng ở cấp danh mục gói:
--   * một gói kế hoạch chỉ thuộc một gói mua sắm (UNIQUE plan_item_id);
--   * một PR chỉ thuộc một gói (UNIQUE pr_id); PR cha và PR con không được nằm ở hai gói khác nhau (kiểm tra ở service);
--   * trong cùng gói, PR con có PR cha đã liên kết không cộng thêm.

CREATE TABLE procurement_packages (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                        varchar(30)  NOT NULL UNIQUE,
  name                        varchar(300) NOT NULL,
  package_type                varchar(30)  REFERENCES package_types(code),
  nature                      varchar(15)  NOT NULL DEFAULT 'STANDARD'
                                CHECK (nature IN ('PROJECT', 'CENTRALIZED', 'CONSOLIDATED', 'STANDARD')),
  fiscal_year                 int          NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  project_id                  uuid REFERENCES projects(id),
  project_board               varchar(200),
  project_owner_id            uuid REFERENCES users(id),
  budget_owner_department_id  uuid REFERENCES departments(id),
  requesting_department_id    uuid NOT NULL REFERENCES departments(id),
  participating_department_ids uuid[] NOT NULL DEFAULT '{}',
  beneficiary_department_ids  uuid[] NOT NULL DEFAULT '{}',
  category_id                 uuid REFERENCES categories(id),
  purchase_type               varchar(30),
  expense_type                varchar(10) CHECK (expense_type IN ('CAPEX', 'OPEX')),
  in_plan                     boolean NOT NULL DEFAULT true,
  scope                       text,
  contingency_vnd             numeric(20,0) NOT NULL DEFAULT 0 CHECK (contingency_vnd >= 0),
  procurement_manager_id      uuid REFERENCES users(id),
  pic_id                      uuid REFERENCES users(id),
  purchaser_ids               uuid[] NOT NULL DEFAULT '{}',
  planned_start_date          date,
  actual_start_date           date,
  planned_completion_date     date,
  actual_completion_date      date,
  required_golive_date        date,
  progress_pct                smallint NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  sla_days                    int CHECK (sla_days IS NULL OR sla_days BETWEEN 1 AND 3650),
  risk_level                  varchar(10) NOT NULL DEFAULT 'LOW' CHECK (risk_level IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')),
  status                      varchar(20) NOT NULL DEFAULT 'PLANNING'
                                CHECK (status IN ('PLANNING', 'IN_PROGRESS', 'ON_HOLD', 'AWAITING_CONTRACT', 'AWAITING_PAYMENT', 'COMPLETED', 'CANCELLED')),
  remarks                     text,
  created_by                  uuid NOT NULL REFERENCES users(id),
  updated_by                  uuid REFERENCES users(id),
  version                     int NOT NULL DEFAULT 1,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  deleted_at                  timestamptz,
  deleted_by                  uuid REFERENCES users(id),
  CHECK (planned_completion_date IS NULL OR planned_start_date IS NULL OR planned_completion_date >= planned_start_date),
  CHECK (actual_completion_date IS NULL OR actual_start_date IS NULL OR actual_completion_date >= actual_start_date),
  CHECK (status <> 'COMPLETED' OR actual_completion_date IS NOT NULL)
);
CREATE INDEX procurement_packages_dept_idx ON procurement_packages (requesting_department_id) WHERE deleted_at IS NULL;
CREATE INDEX procurement_packages_status_idx ON procurement_packages (status) WHERE deleted_at IS NULL;
CREATE INDEX procurement_packages_pic_idx ON procurement_packages (pic_id) WHERE deleted_at IS NULL;
CREATE INDEX procurement_packages_purchasers_idx ON procurement_packages USING gin (purchaser_ids);

-- Liên kết gói kế hoạch (plan_items) › gói mua sắm: một gói mua sắm gồm nhiều gói kế hoạch, mỗi gói kế hoạch thuộc tối đa một gói.
CREATE TABLE package_plan_links (
  package_id    uuid NOT NULL REFERENCES procurement_packages(id),
  plan_item_id  uuid NOT NULL UNIQUE REFERENCES plan_items(id),
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (package_id, plan_item_id)
);

-- Liên kết PR (gốc hoặc con) › gói mua sắm: mỗi PR thuộc tối đa một gói.
CREATE TABLE package_pr_links (
  package_id  uuid NOT NULL REFERENCES procurement_packages(id),
  pr_id       uuid NOT NULL UNIQUE REFERENCES purchase_requests(id),
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (package_id, pr_id)
);

-- Quyền.
INSERT INTO permissions (code, module, action, description) VALUES
  ('package.read', 'package', 'read', 'Xem gói mua sắm (Menu 06) theo phạm vi; số liệu tài chính của gói theo pr.view_financial'),
  ('package.manage', 'package', 'manage', 'Tạo, sửa gói mua sắm và liên kết kế hoạch / PR (phạm vi own: gói mình là PIC / quản lý / người tạo)')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_code, scope)
SELECT r.id, x.perm, x.scope FROM roles r JOIN (VALUES
  ('DIRECTOR', 'package.read', 'all'), ('DIRECTOR', 'package.manage', 'all'),
  ('SUPER_ADMIN', 'package.read', 'all'), ('SUPER_ADMIN', 'package.manage', 'all'),
  ('MANAGER', 'package.read', 'all'), ('MANAGER', 'package.manage', 'all'),
  ('PROC_ADMIN', 'package.read', 'all'), ('PROC_ADMIN', 'package.manage', 'all'),
  ('TEAM_LEAD', 'package.read', 'all'), ('TEAM_LEAD', 'package.manage', 'own'),
  ('PURCHASER', 'package.read', 'own'), ('PURCHASER', 'package.manage', 'own'),
  ('REPORT_ADMIN', 'package.read', 'all'), ('PAYMENT_ADMIN', 'package.read', 'all'),
  ('FINANCE', 'package.read', 'all'), ('AUDITOR', 'package.read', 'all'),
  ('UNIT_HEAD', 'package.read', 'department'), ('REQUESTOR', 'package.read', 'department')
) AS x(role, perm, scope) ON x.role = r.code
ON CONFLICT DO NOTHING;

-- Menu 06: mở nhóm Gói mua sắm và các submenu lọc sẵn. Tổng quan / Dashboard gói để MN-5b (PLANNED, ẩn).
UPDATE nav_menus SET permission = 'package.read|master.read', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now()
 WHERE code = 'M06_PACKAGE';
UPDATE nav_menus SET route = '/procurement-packages', permission = 'package.read', availability = 'AVAILABLE', planned_phase = NULL,
       sort_order = 2, updated_at = now()
 WHERE code = 'M06_LIST';
UPDATE nav_menus SET sort_order = 20, updated_at = now() WHERE code = 'M06_TYPES';
INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, availability, planned_phase) VALUES
  ('M06_OVERVIEW',     'M06_PACKAGE', 'Tổng quan gói mua sắm',              'Package overview',             'space_dashboard', NULL, 'package.read', 1, 'PLANNED', 'Phase MN-5b'),
  ('M06_PROJECT',      'M06_PACKAGE', 'Gói mua sắm dự án',                  'Project packages',             'work',            '/procurement-packages?nature=PROJECT', 'package.read', 3, 'AVAILABLE', NULL),
  ('M06_CENTRALIZED',  'M06_PACKAGE', 'Gói mua sắm tập trung',              'Centralized packages',         'apartment',       '/procurement-packages?nature=CENTRALIZED', 'package.read', 4, 'AVAILABLE', NULL),
  ('M06_CONSOLIDATED', 'M06_PACKAGE', 'Gói mua sắm hợp nhất',               'Consolidated packages',        'account_tree',    '/procurement-packages?nature=CONSOLIDATED', 'package.read', 5, 'AVAILABLE', NULL),
  ('M06_BY_UNIT',      'M06_PACKAGE', 'Gói theo đơn vị yêu cầu',            'Packages by requesting unit',  'groups',          '/procurement-packages?group=department', 'package.read', 6, 'AVAILABLE', NULL),
  ('M06_BY_CATEGORY',  'M06_PACKAGE', 'Gói theo mảng mua sắm',              'Packages by category',         'category',        '/procurement-packages?group=category', 'package.read', 7, 'AVAILABLE', NULL),
  ('M06_ACTIVE',       'M06_PACKAGE', 'Gói đang triển khai',                'Packages in progress',         'incomplete_circle', '/procurement-packages?stage=ACTIVE', 'package.read', 8, 'AVAILABLE', NULL),
  ('M06_DELAYED',      'M06_PACKAGE', 'Gói chậm tiến độ',                   'Delayed packages',             'warning',         '/procurement-packages?delayed=true', 'package.read', 9, 'AVAILABLE', NULL),
  ('M06_COMPLETED',    'M06_PACKAGE', 'Gói đã hoàn thành',                  'Completed packages',           'check_circle',    '/procurement-packages?status=COMPLETED', 'package.read', 10, 'AVAILABLE', NULL),
  ('M06_AWAITING',     'M06_PACKAGE', 'Gói đang chờ hợp đồng / thanh toán', 'Awaiting contract / payment',  'pending_actions', '/procurement-packages?stage=AWAITING', 'package.read', 11, 'AVAILABLE', NULL),
  ('M06_DASHBOARD',    'M06_PACKAGE', 'Package Dashboard',                  'Package dashboard',            'insights',        NULL, 'package.read', 12, 'PLANNED', 'Phase MN-5b')
ON CONFLICT (code) DO NOTHING;
