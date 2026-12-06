-- Phase MN-6: Nhà cung cấp (REQ-MN-041…045) và kho tài liệu tập trung (REQ-MN-037).
-- Chỉ thêm. Không sửa migration đã phát hành.

-- ---------- Loại NCC cấu hình được (thay CHECK cố định) ----------
CREATE TABLE vendor_types (
  code        varchar(30) PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{1,29}$'),
  name_vi     varchar(200) NOT NULL,
  name_en     varchar(200) NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  sort_order  int NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO vendor_types (code, name_vi, name_en, sort_order) VALUES
  ('OEM',         'Hãng sản xuất (OEM)',        'Manufacturer (OEM)', 1),
  ('DISTRIBUTOR', 'Nhà phân phối',              'Distributor',        2),
  ('SI',          'Tích hợp hệ thống (SI)',     'System integrator',  3),
  ('SERVICE',     'Nhà cung cấp dịch vụ',       'Service provider',   4),
  ('CONTRACTOR',  'Nhà thầu',                   'Contractor',         5),
  ('OTHER',       'Khác',                       'Other',              99);
ALTER TABLE vendors DROP CONSTRAINT IF EXISTS vendors_vendor_type_check;
ALTER TABLE vendors ADD CONSTRAINT vendors_vendor_type_fk FOREIGN KEY (vendor_type) REFERENCES vendor_types(code);

-- ---------- Hồ sơ NCC mở rộng (§41: thông tin pháp lý / liên hệ / quan hệ) ----------
ALTER TABLE vendors
  ADD COLUMN short_name            varchar(100),
  ADD COLUMN address               varchar(500),
  ADD COLUMN website               varchar(200),
  ADD COLUMN legal_representative  varchar(200),
  ADD COLUMN relationship_since    date,          -- ngày bắt đầu quan hệ do người dùng nhập (tách khỏi ngày giao dịch đầu tiên có bằng chứng)
  ADD COLUMN relationship_note     varchar(1000),
  ADD COLUMN version               int NOT NULL DEFAULT 1,
  ADD COLUMN updated_at            timestamptz NOT NULL DEFAULT now();

-- ---------- Người liên hệ (nhiều người / NCC) ----------
CREATE TABLE vendor_contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id   uuid NOT NULL REFERENCES vendors(id),
  full_name   varchar(200) NOT NULL,
  position    varchar(200),
  department  varchar(200),
  role        varchar(20) NOT NULL DEFAULT 'SALES' CHECK (role IN ('SALES','TECHNICAL','BILLING','SUPPORT','MANAGEMENT','OTHER')),
  email       varchar(200),
  phone       varchar(50),
  is_primary  boolean NOT NULL DEFAULT false,
  note        varchar(1000),
  version     int NOT NULL DEFAULT 1,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX vendor_contacts_vendor_idx ON vendor_contacts (vendor_id) WHERE deleted_at IS NULL;
-- Mỗi NCC tối đa một đầu mối chính.
CREATE UNIQUE INDEX vendor_contacts_primary_uq ON vendor_contacts (vendor_id) WHERE is_primary AND deleted_at IS NULL;

-- ---------- Người ký / uỷ quyền theo thời gian (§42) ----------
CREATE TABLE vendor_signatories (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id           uuid NOT NULL REFERENCES vendors(id),
  full_name           varchar(200) NOT NULL,
  position            varchar(200),
  authority_type      varchar(30) NOT NULL CHECK (authority_type IN ('LEGAL_REPRESENTATIVE','POWER_OF_ATTORNEY')),
  authorization_no    varchar(100),           -- số giấy uỷ quyền / quyết định bổ nhiệm
  authorized_by       varchar(200),           -- người uỷ quyền (bên NCC)
  scope               varchar(2000),          -- phạm vi được ký
  max_amount_vnd      numeric(20,2) CHECK (max_amount_vnd IS NULL OR max_amount_vnd > 0),  -- hạn mức ký (null = không giới hạn)
  valid_from          date NOT NULL,
  valid_to            date,
  status              varchar(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  revoked_reason      varchar(1000),
  revoked_at          timestamptz,
  version             int NOT NULL DEFAULT 1,
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  CONSTRAINT vendor_signatories_period CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CONSTRAINT vendor_signatories_poa_no CHECK (authority_type <> 'POWER_OF_ATTORNEY' OR authorization_no IS NOT NULL),
  CONSTRAINT vendor_signatories_revoked CHECK (status <> 'REVOKED' OR revoked_reason IS NOT NULL)
);
CREATE INDEX vendor_signatories_vendor_idx ON vendor_signatories (vendor_id) WHERE deleted_at IS NULL;
CREATE INDEX vendor_signatories_valid_to_idx ON vendor_signatories (valid_to) WHERE deleted_at IS NULL AND status = 'ACTIVE';

-- Người ký phía NCC trên hợp đồng: kiểm tra hiệu lực và hạn mức khi gán (service).
ALTER TABLE contracts ADD COLUMN vendor_signatory_id uuid REFERENCES vendor_signatories(id);

-- Tài liệu: chỉ mục cho kho tập trung.
CREATE INDEX IF NOT EXISTS documents_uploaded_idx ON documents (uploaded_at DESC) WHERE deleted_at IS NULL;

-- ---------- Menu ----------
UPDATE nav_menus SET route = '/vendors/contacts', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now() WHERE code = 'M08_CONTACTS';
UPDATE nav_menus SET route = '/vendors/history', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now() WHERE code = 'M08_HISTORY';
UPDATE nav_menus SET route = '/documents', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now() WHERE code = 'M13_DOCUMENTS';
-- Danh mục Loại NCC: cấu hình bởi người có master.manage; hiện trong Menu 08 với người có master.read.
INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, availability, planned_phase) VALUES
  ('M08_TYPES', 'M08_VENDOR', 'Loại nhà cung cấp', 'Vendor types', 'category', '/vendor-types', 'master.read', 20, 'AVAILABLE', NULL);
