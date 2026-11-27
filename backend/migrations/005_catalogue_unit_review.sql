-- 005_catalogue_unit_review.sql
-- v0.2 (bổ sung sau khi đối chiếu quy trình lập - duyệt kế hoạch mua sắm thực tế của ngân hàng trong nước):
--  1) Danh mục hàng hoá chuẩn (catalog_items) + Hạng mục mua sắm theo năm (procurement_catalogues) có phê duyệt, phạm vi đơn vị được đăng ký.
--  2) Kế hoạch: bước Trưởng đơn vị xác nhận trước khi gửi Phòng Mua sắm, lý do trả về hiển thị cho đơn vị,
--     lý do đăng ký, đơn vị chịu chi phí, phân loại tài sản, liên kết hàng hoá chuẩn để theo dõi số lượng đã thực hiện / còn lại.

-- ---------- Danh mục hàng hoá chuẩn ----------
CREATE TABLE catalog_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                varchar(40) NOT NULL UNIQUE,
  name                varchar(300) NOT NULL,
  category_id         uuid REFERENCES categories(id),
  uom                 varchar(30) NOT NULL DEFAULT 'unit',
  reference_price     numeric(20,2) NOT NULL DEFAULT 0 CHECK (reference_price >= 0),   -- đơn giá tham khảo (VND, gồm VAT)
  asset_class         varchar(20) NOT NULL DEFAULT 'OTHER'
                        CHECK (asset_class IN ('FIXED_ASSET','TOOLS_EQUIPMENT','MAJOR_REPAIR','SERVICE','SOFTWARE','OTHER')),
  purchase_mode       varchar(15) NOT NULL DEFAULT 'CENTRALIZED' CHECK (purchase_mode IN ('CENTRALIZED','UNIT_SELF')),
  default_vendor_id   uuid REFERENCES vendors(id),
  procurement_pic_id  uuid REFERENCES users(id),                      -- đầu mối mua sắm của hàng hoá
  specification       text,
  is_active           boolean NOT NULL DEFAULT true,
  created_by          uuid NOT NULL REFERENCES users(id),
  updated_by          uuid REFERENCES users(id),
  version             int NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ---------- Hạng mục mua sắm theo năm (mỗi năm duy nhất 1 bản) ----------
CREATE TABLE procurement_catalogues (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fiscal_year   int NOT NULL UNIQUE CHECK (fiscal_year BETWEEN 2000 AND 2100),
  name          varchar(200) NOT NULL,
  status        varchar(15) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED')),
  notes         text,
  return_reason text,
  submitted_by  uuid REFERENCES users(id),
  approved_by   uuid REFERENCES users(id),
  approved_at   timestamptz,
  created_by    uuid NOT NULL REFERENCES users(id),
  updated_by    uuid REFERENCES users(id),
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Hàng hoá trong hạng mục năm + phạm vi đơn vị được đăng ký: HEAD_OFFICE (Hội sở), BRANCH (đơn vị kinh doanh), ALL (toàn hàng)
CREATE TABLE procurement_catalogue_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  catalogue_id     uuid NOT NULL REFERENCES procurement_catalogues(id) ON DELETE CASCADE,
  catalog_item_id  uuid NOT NULL REFERENCES catalog_items(id),
  unit_scope       varchar(15) NOT NULL DEFAULT 'ALL' CHECK (unit_scope IN ('HEAD_OFFICE','BRANCH','ALL')),
  unit_price       numeric(20,2) NOT NULL CHECK (unit_price >= 0),
  sort_order       int NOT NULL DEFAULT 0,
  UNIQUE (catalogue_id, catalog_item_id, unit_scope)
);
CREATE INDEX procurement_catalogue_items_cat_idx ON procurement_catalogue_items (catalogue_id);

-- ---------- Kế hoạch: bổ sung ----------
ALTER TABLE plan_items DROP CONSTRAINT plan_items_status_check;
ALTER TABLE plan_items ADD CONSTRAINT plan_items_status_check
  CHECK (status IN ('DRAFT','UNIT_REVIEW','SUBMITTED','APPROVED','DEFERRED','CANCELLED','CARRIED_FORWARD','CLOSED'));
ALTER TABLE plan_items
  ADD COLUMN catalog_item_id          uuid REFERENCES catalog_items(id),
  ADD COLUMN unit_price               numeric(20,2) CHECK (unit_price IS NULL OR unit_price >= 0),
  ADD COLUMN justification            varchar(1000),                         -- lý do đăng ký
  ADD COLUMN cost_center_id           uuid REFERENCES departments(id),       -- đơn vị chịu chi phí (mặc định = đơn vị yêu cầu)
  ADD COLUMN asset_class              varchar(20) CHECK (asset_class IS NULL OR asset_class IN ('FIXED_ASSET','TOOLS_EQUIPMENT','MAJOR_REPAIR','SERVICE','SOFTWARE','OTHER')),
  ADD COLUMN purchase_mode            varchar(15) CHECK (purchase_mode IS NULL OR purchase_mode IN ('CENTRALIZED','UNIT_SELF')),
  ADD COLUMN last_return_reason       text,                                  -- lý do trả về gần nhất (đơn vị nhìn thấy)
  ADD COLUMN returned_at              timestamptz,
  ADD COLUMN returned_by              uuid REFERENCES users(id),
  ADD COLUMN unit_confirmed_by        uuid REFERENCES users(id),
  ADD COLUMN unit_confirmed_at        timestamptz,
  ADD COLUMN submitted_at             timestamptz;
CREATE INDEX plan_items_catalog_idx ON plan_items (catalog_item_id) WHERE catalog_item_id IS NOT NULL;

ALTER TABLE pr_line_items ADD COLUMN catalog_item_id uuid REFERENCES catalog_items(id);
