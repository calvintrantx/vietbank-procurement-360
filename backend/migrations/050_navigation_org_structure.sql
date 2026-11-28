-- 050_navigation_org_structure.sql
-- Tái cấu trúc Menu (REQ-MN-002) và Cơ cấu tổ chức động (REQ-MN-005).
-- Dải migration 050–069 dành cho thread "Tái cấu trúc menu và module" (Core 015+, AI 030, Admin Studio 040).
-- Bảo toàn dữ liệu: chỉ thêm bảng/cột, nới ràng buộc; không xoá dữ liệu hiện hữu.

-- =====================================================================
-- 1. Loại đơn vị tổ chức do Administrator định nghĩa (thay CHECK cứng 5 giá trị)
-- =====================================================================
CREATE TABLE org_unit_types (
  code        varchar(30) PRIMARY KEY CHECK (code ~ '^[A-Z0-9_]{2,30}$'),
  name_vi     varchar(200) NOT NULL,
  name_en     varchar(200) NOT NULL,
  is_branch   boolean NOT NULL DEFAULT false,      -- đơn vị kinh doanh / chi nhánh (dùng cho phạm vi danh mục mua sắm)
  is_system   boolean NOT NULL DEFAULT false,      -- loại mặc định: không xoá, chỉ đổi tên / ẩn
  sort_order  int NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO org_unit_types (code, name_vi, name_en, is_branch, is_system, sort_order) VALUES
  ('DIVISION',      'Khối',                 'Division',                false, true, 10),
  ('CENTER',        'Trung tâm',            'Center',                  false, true, 20),
  ('DEPARTMENT',    'Phòng',                'Department',              false, true, 30),
  ('SECTION',       'Bộ phận',              'Section',                 false, true, 40),
  ('BOARD_OFFICE',  'Văn phòng HĐQT',       'Board of Directors Office', false, true, 50),
  ('CEO_OFFICE',    'Văn phòng TGĐ',        'CEO Office',              false, true, 60),
  ('BOARD',         'Ban',                  'Board / Committee',       false, true, 70),
  ('PROJECT_BOARD', 'Ban Dự án',            'Project Management Board', false, true, 80),
  ('PROJECT',       'Dự án',                'Project',                 false, true, 90),
  ('BRANCH',        'Chi nhánh',            'Branch',                  true,  true, 100),
  ('BU',            'Đơn vị kinh doanh',    'Business Unit',           true,  true, 110),
  ('OTHER',         'Đơn vị khác',          'Other unit',              false, true, 120);

ALTER TABLE departments DROP CONSTRAINT IF EXISTS departments_unit_type_check;
ALTER TABLE departments ALTER COLUMN unit_type TYPE varchar(30);
ALTER TABLE departments ADD CONSTRAINT departments_unit_type_fk FOREIGN KEY (unit_type) REFERENCES org_unit_types(code);
ALTER TABLE departments
  ADD COLUMN effective_from date NOT NULL DEFAULT DATE '2000-01-01',
  ADD COLUMN effective_to   date,
  ADD COLUMN version        int NOT NULL DEFAULT 1,
  ADD COLUMN updated_at     timestamptz NOT NULL DEFAULT now();
ALTER TABLE departments ADD CONSTRAINT departments_effective_range CHECK (effective_to IS NULL OR effective_to >= effective_from);
CREATE INDEX departments_parent_idx ON departments (parent_id);

-- Lịch sử thay đổi cơ cấu tổ chức (có ngày hiệu lực). Bổ sung cho audit_logs: dùng để tra "cơ cấu tại ngày X".
CREATE TABLE org_unit_history (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id   uuid NOT NULL REFERENCES departments(id),
  change_type     varchar(20) NOT NULL CHECK (change_type IN ('CREATE','RENAME','MOVE','RETYPE','UPDATE','DEACTIVATE','REACTIVATE')),
  old_values      jsonb,
  new_values      jsonb NOT NULL,
  effective_date  date NOT NULL,
  reason          text,
  changed_by      uuid NOT NULL REFERENCES users(id),
  changed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX org_unit_history_dept_idx ON org_unit_history (department_id, effective_date);

-- =====================================================================
-- 2. Menu động (Menu / Submenu, tên vi/en, icon, thứ tự, quyền, Show/Hide)
-- =====================================================================
CREATE TABLE nav_menus (
  code          varchar(40) PRIMARY KEY CHECK (code ~ '^[A-Z0-9_]{2,40}$'),
  parent_code   varchar(40) REFERENCES nav_menus(code),
  label_vi      varchar(120) NOT NULL,
  label_en      varchar(120) NOT NULL,
  icon          varchar(60)  NOT NULL DEFAULT 'circle',
  route         varchar(300),                          -- đường dẫn trong ứng dụng (kèm query lọc); NULL = nhóm (chỉ hiện khi có ít nhất 1 submenu được thấy)
  permission    varchar(60),                           -- quyền cần có để thấy menu; NULL = mọi người đã đăng nhập
  sort_order    int NOT NULL DEFAULT 0,
  is_visible    boolean NOT NULL DEFAULT true,         -- Show/Hide do Administrator đặt
  is_locked     boolean NOT NULL DEFAULT false,        -- 8 menu bắt buộc: không đổi thứ tự / không ẩn / không đổi cha
  availability  varchar(20) NOT NULL DEFAULT 'AVAILABLE' CHECK (availability IN ('AVAILABLE','PLANNED')),
  planned_phase varchar(40),                           -- Phase dự kiến khi availability = PLANNED
  version       int NOT NULL DEFAULT 1,
  updated_by    uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT nav_not_self_parent CHECK (parent_code IS NULL OR parent_code <> code)
);
CREATE INDEX nav_menus_parent_idx ON nav_menus (parent_code, sort_order);

-- Menu cấp 1. 8 menu đầu theo thứ tự bắt buộc (khoá), menu 9+ do Claude sắp xếp theo chuỗi nghiệp vụ.
INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, is_locked, availability, planned_phase) VALUES
  ('M01_OVERVIEW',   NULL, 'Tổng quan',                               'Overview',                         'space_dashboard',  '/dashboard', 'dashboard.read', 1,  true,  'AVAILABLE', NULL),
  ('M02_BUDGET',     NULL, 'Ngân sách / Kế hoạch',                    'Budget & Planning',                'account_balance_wallet', '/plans', 'plan.read',  2,  true,  'AVAILABLE', NULL),
  ('M03_PR',         NULL, 'Yêu cầu mua sắm (YCMS) – TTNS/PR',        'Purchase Requisitions (TTNS/PR)',  'receipt_long',     '/prs',       'pr.read',        3,  true,  'AVAILABLE', NULL),
  ('M04_RFX',        NULL, 'Báo giá RFx – RFI/RFP/RFQ',               'RFx – RFI/RFP/RFQ',                'request_quote',    '/rfqs',      'rfq.read',       4,  true,  'AVAILABLE', NULL),
  ('M05_TTMS',       NULL, 'Tờ trình mua sắm (TTMS) – PO',            'Procurement Submissions (TTMS) – PO', 'description',   '/ttms',      'ttms.read',      5,  true,  'AVAILABLE', NULL),
  ('M06_PACKAGE',    NULL, 'Gói mua sắm',                             'Project & Bulk Procurement',       'inventory_2',      '/procurement-packages', 'master.read', 6, true, 'PLANNED', 'Phase MN-5'),
  ('M07_CONTRACT',   NULL, 'Hợp đồng & Thanh toán',                   'Contract & Payment',               'handshake',        '/contracts', 'contract.read',  7,  true,  'AVAILABLE', NULL),
  ('M08_VENDOR',     NULL, 'Nhà cung cấp',                            'Vendor Management',                'storefront',       '/vendors',   'vendor.read',    8,  true,  'AVAILABLE', NULL),
  ('M09_DELIVERY',   NULL, 'Giao hàng & Nghiệm thu',                  'Delivery & Acceptance',            'local_shipping',   '/contracts', 'delivery.read', 9, false, 'AVAILABLE', NULL),
  ('M10_WORK',       NULL, 'Công việc, SLA & Milestone',              'Tasks, SLA & Milestones',          'task_alt',         '/tasks',     'task.read',      10, false, 'AVAILABLE', NULL),
  ('M11_PEOPLE',     NULL, 'Nhân sự & Workload',                      'People & Workload',                'groups',           '/assignments', 'pr.assign',    11, false, 'AVAILABLE', NULL),
  ('M12_KPI',        NULL, 'KPI & Performance',                       'KPI & Performance',                'emoji_events',     '/kpi',       'kpi.read',       12, false, 'AVAILABLE', NULL),
  ('M13_DOCUMENTS',  NULL, 'Quản lý tài liệu',                        'Document Management',              'folder',           '/documents', 'pr.read',        13, false, 'PLANNED', 'Phase MN-6'),
  ('M14_INBOX',      NULL, 'Thông báo & Phê duyệt',                   'Notifications & Approvals',        'notifications',    '/notifications', NULL,         14, false, 'AVAILABLE', NULL),
  ('M15_AI',         NULL, 'AI Copilot',                              'AI Copilot',                       'auto_awesome',     '/ai',        'ai.use',         15, false, 'PLANNED', 'PR #2 (feature/ai-copilot)'),
  ('M16_REPORTS',    NULL, 'Báo cáo & Dashboard',                     'Reports & Dashboards',             'insights',         '/analytics', 'dashboard.read', 16, false, 'AVAILABLE', NULL),
  ('M17_ADMIN',      NULL, 'Quản trị hệ thống',                       'System Administration',            'admin_panel_settings', NULL, NULL,             17, false, 'AVAILABLE', NULL),
  ('M18_ABOUT',      NULL, 'Giới thiệu',                              'About',                            'info',             '/about',     NULL,             18, false, 'AVAILABLE', NULL);

-- Submenu. AVAILABLE = trỏ tới màn hình/bộ lọc đã có thật; PLANNED = chưa triển khai (ẩn với người dùng, chỉ hiện trong cấu hình).
INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, availability, planned_phase) VALUES
  -- Menu 01
  ('M01_DASHBOARD',      'M01_OVERVIEW', 'Dashboard tổng quan',            'Overview dashboard',        'space_dashboard', '/dashboard', 'dashboard.read', 1, 'AVAILABLE', NULL),
  ('M01_CUSTOM',         'M01_OVERVIEW', 'Dashboard tuỳ chỉnh',            'Custom dashboards',         'dashboard_customize', '/analytics', 'dashboard.read', 2, 'AVAILABLE', NULL),
  -- Menu 02
  ('M02_PLAN_YEAR',      'M02_BUDGET', 'Kế hoạch ngân sách & mua sắm năm', 'Annual budget & procurement plan', 'event_note', '/plans', 'plan.read', 1, 'AVAILABLE', NULL),
  ('M02_ORG',            'M02_BUDGET', 'Cơ cấu tổ chức',                   'Organization structure',    'account_tree', '/org-structure', 'master.read', 2, 'AVAILABLE', NULL),
  ('M02_BY_UNIT',        'M02_BUDGET', 'Ngân sách theo đơn vị',            'Budget by unit',            'apartment', NULL, 'plan.read', 3, 'PLANNED', 'Phase MN-2'),
  ('M02_BY_PROJECT',     'M02_BUDGET', 'Ngân sách theo dự án',             'Budget by project',         'work', NULL, 'plan.read', 4, 'PLANNED', 'Phase MN-2'),
  ('M02_BY_CATEGORY',    'M02_BUDGET', 'Ngân sách theo mảng mua sắm',      'Budget by category',        'category', NULL, 'plan.read', 5, 'PLANNED', 'Phase MN-2'),
  ('M02_PACKAGES',       'M02_BUDGET', 'Danh mục gói & chi tiết hạng mục', 'Planned packages & line items', 'list_alt', NULL, 'plan.read', 6, 'PLANNED', 'Phase MN-2'),
  ('M02_TEMPLATE',       'M02_BUDGET', 'Excel Template & Import',          'Excel template & import',   'upload_file', NULL, 'plan.create', 7, 'PLANNED', 'Phase MN-2'),
  ('M02_AI_IMPORT',      'M02_BUDGET', 'AI Intelligent Import',            'AI intelligent import',     'auto_awesome', NULL, 'plan.create', 8, 'PLANNED', 'Phase MN-2'),
  ('M02_PLAN_ACTUAL',    'M02_BUDGET', 'Plan vs Actual & Forecast',        'Plan vs actual & forecast', 'stacked_line_chart', NULL, 'plan.read', 9, 'PLANNED', 'Phase MN-2'),
  -- Menu 03
  ('M03_ALL',            'M03_PR', 'Tất cả TTNS/PR',                 'All TTNS/PR',               'receipt_long', '/prs', 'pr.read', 1, 'AVAILABLE', NULL),
  ('M03_NEW',            'M03_PR', 'TTNS/PR mới tiếp nhận',          'Newly received',            'move_to_inbox', '/prs?status=SUBMITTED', 'pr.read', 2, 'AVAILABLE', NULL),
  ('M03_PARENT',         'M03_PR', 'Danh sách PR chính',             'Parent / standalone PRs',   'account_tree', '/prs?root_only=true', 'pr.read', 3, 'AVAILABLE', NULL),
  ('M03_CHILD',          'M03_PR', 'Danh sách PR con',               'Child PRs',                 'subdirectory_arrow_right', '/prs?children_only=true', 'pr.read', 4, 'AVAILABLE', NULL),
  ('M03_IN_PROGRESS',    'M03_PR', 'PR đang xử lý',                  'In progress',               'autorenew', '/prs?status=RFQ,QUOTATION,EVALUATION,NEGOTIATION,APPROVAL,CONTRACTING,DELIVERY,ACCEPTANCE,PAYMENT', 'pr.read', 5, 'AVAILABLE', NULL),
  ('M03_DONE',           'M03_PR', 'PR đã hoàn thành',               'Completed',                 'check_circle', '/prs?status=CLOSED', 'pr.read', 6, 'AVAILABLE', NULL),
  ('M03_OVERDUE',        'M03_PR', 'PR quá hạn',                     'Overdue',                   'warning', '/prs?overdue=true', 'pr.read', 7, 'AVAILABLE', NULL),
  ('M03_HOLD',           'M03_PR', 'PR tạm dừng / Huỷ',              'On hold / Cancelled',       'pause_circle', '/prs?status=ON_HOLD,CANCELLED', 'pr.read', 8, 'AVAILABLE', NULL),
  ('M03_INCOMPLETE',     'M03_PR', 'TTNS/PR chưa đủ hồ sơ / chờ phân công', 'Incomplete / awaiting assignment', 'pending_actions', NULL, 'pr.read', 9, 'PLANNED', 'Phase MN-3'),
  ('M03_PARTIAL',        'M03_PR', 'PR hoàn thành một phần',         'Partially completed',       'incomplete_circle', NULL, 'pr.read', 10, 'PLANNED', 'Phase MN-3'),
  -- Menu 04
  ('M04_ALL',            'M04_RFX', 'Danh sách RFQ/RFP',             'RFQ/RFP list',              'request_quote', '/rfqs', 'rfq.read', 1, 'AVAILABLE', NULL),
  ('M04_RFI',            'M04_RFX', 'RFI & khảo sát thị trường độc lập', 'RFI & independent market survey', 'travel_explore', NULL, 'rfq.read', 2, 'PLANNED', 'Phase MN-4'),
  ('M04_TEMPLATES',      'M04_RFX', 'RFx Templates',                 'RFx templates',             'article', NULL, 'rfq.manage', 3, 'PLANNED', 'Phase MN-4'),
  ('M04_BENCHMARK',      'M04_RFX', 'Price Benchmark',               'Price benchmark',           'price_check', NULL, 'rfq.read', 4, 'PLANNED', 'Phase MN-4'),
  -- Menu 05
  ('M05_ALL',            'M05_TTMS', 'Danh sách TTMS/PO',            'TTMS/PO list',              'description', '/ttms', 'ttms.read', 1, 'AVAILABLE', NULL),
  ('M05_SAVINGS',        'M05_TTMS', 'Savings & Cost Analysis',      'Savings & cost analysis',   'savings', NULL, 'ttms.read', 2, 'PLANNED', 'Phase MN-4'),
  ('M05_TEMPLATES',      'M05_TTMS', 'TTMS/PO Templates',            'TTMS/PO templates',         'article', NULL, 'ttms.update', 3, 'PLANNED', 'Phase MN-4'),
  -- Menu 06
  ('M06_LIST',           'M06_PACKAGE', 'Danh sách gói mua sắm',     'Procurement packages',      'inventory_2', NULL, 'master.read', 1, 'PLANNED', 'Phase MN-5'),
  ('M06_TYPES',          'M06_PACKAGE', 'Loại gói mua sắm',          'Package types',             'category', '/packages', 'master.read', 2, 'AVAILABLE', NULL),
  -- Menu 07
  ('M07_CONTRACTS',      'M07_CONTRACT', 'Contract Register',        'Contract register',         'handshake', '/contracts', 'contract.read', 1, 'AVAILABLE', NULL),
  ('M07_RENEWAL',        'M07_CONTRACT', 'Gia hạn & Renewal Notice', 'Renewals & notice deadlines', 'event_repeat', NULL, 'contract.read', 2, 'PLANNED', 'Phase MN-5'),
  ('M07_PAY_SCHEDULE',   'M07_CONTRACT', 'Payment Schedule & Cash Flow', 'Payment schedule & cash flow', 'payments', NULL, 'payment.read', 3, 'PLANNED', 'Phase MN-5'),
  -- Menu 08
  ('M08_LIST',           'M08_VENDOR', 'Vendor Master List',         'Vendor master list',        'storefront', '/vendors', 'vendor.read', 1, 'AVAILABLE', NULL),
  ('M08_CONTACTS',       'M08_VENDOR', 'Contacts & Authorization',   'Contacts & authorization',  'contacts', NULL, 'vendor.read', 2, 'PLANNED', 'Phase MN-6'),
  ('M08_HISTORY',        'M08_VENDOR', 'Lịch sử quan hệ Vendor',     'Vendor relationship history', 'history', NULL, 'vendor.read', 3, 'PLANNED', 'Phase MN-6'),
  -- Menu 10
  ('M10_TASKS',          'M10_WORK', 'Danh sách công việc',          'Task list',                 'task_alt', '/tasks', 'task.read', 1, 'AVAILABLE', NULL),
  ('M10_MY_TASKS',       'M10_WORK', 'Việc của tôi',                 'My tasks',                  'person', '/tasks?mine=true', 'task.read', 2, 'AVAILABLE', NULL),
  ('M10_OVERDUE',        'M10_WORK', 'Việc quá hạn',                 'Overdue tasks',             'warning', '/tasks?overdue=true', 'task.read', 3, 'AVAILABLE', NULL),
  -- Menu 16
  ('M16_DASHBOARDS',     'M16_REPORTS', 'Dashboard',                 'Dashboards',                'insights', '/analytics', 'dashboard.read', 1, 'AVAILABLE', NULL),
  ('M16_REPORTS_LIST',   'M16_REPORTS', 'Báo cáo đã lưu & lập lịch', 'Saved & scheduled reports', 'summarize', '/analytics/reports', 'dashboard.read', 2, 'AVAILABLE', NULL),
  -- Menu 17
  ('M17_USERS',          'M17_ADMIN', 'Người dùng & phân quyền',     'Users & permissions',       'manage_accounts', '/users', 'user.manage', 1, 'AVAILABLE', NULL),
  ('M17_MENU',           'M17_ADMIN', 'Cấu hình Menu',               'Menu configuration',        'menu', '/admin/menus', 'nav.configure', 2, 'AVAILABLE', NULL),
  ('M17_ORG',            'M17_ADMIN', 'Cơ cấu tổ chức',              'Organization structure',    'account_tree', '/org-structure', 'org.manage', 3, 'AVAILABLE', NULL),
  ('M17_PACKAGE_TYPES',  'M17_ADMIN', 'Loại gói mua sắm',            'Package types',             'category', '/packages', 'master.manage', 4, 'AVAILABLE', NULL),
  ('M17_AUDIT',          'M17_ADMIN', 'Nhật ký kiểm toán',           'Audit trail',               'history', '/users', 'audit.read', 5, 'AVAILABLE', NULL);

-- =====================================================================
-- 3. Quyền mới (cơ sở dữ liệu đã có dữ liệu cũng nhận quyền, không phải cấp tay)
-- =====================================================================
INSERT INTO permissions (code, module, action, description) VALUES
  ('nav.configure', 'nav', 'configure', 'Cấu hình Menu / Submenu: tên, icon, thứ tự, quyền, Show/Hide (trong phạm vi cho phép)'),
  ('org.manage',    'org', 'manage',    'Tạo / đổi tên / di chuyển / ngừng đơn vị và loại đơn vị trong cơ cấu tổ chức')
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_code, scope)
SELECT r.id, x.perm, 'all' FROM roles r JOIN (VALUES ('ADMIN','nav.configure'), ('ADMIN','org.manage'), ('DIRECTOR','nav.configure'), ('DIRECTOR','org.manage'),
                                         ('SUPER_ADMIN','nav.configure'), ('SUPER_ADMIN','org.manage')) AS x(role, perm) ON x.role = r.code
ON CONFLICT DO NOTHING;
