-- Phase MN-2b (REQ-MN-009): Excel Template năm, Import chuẩn / thông minh (rule-based), Mapping Profile, đối chiếu tổng.
-- Chỉ thêm bảng mới, không đổi dữ liệu cũ.

-- Mapping Profile: cấu hình ánh xạ cột tái sử dụng cho file Excel không theo mẫu chuẩn.
-- config = { packages: { sheet?: text, header_row?: int, columns: { field: "header text" | "C" } }, lines: {...}, payments: {...} }
CREATE TABLE import_mapping_profiles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        varchar(120) NOT NULL,
  description text,
  config      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by  uuid NOT NULL REFERENCES users(id),
  updated_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     int NOT NULL DEFAULT 1,
  deleted_at  timestamptz
);
CREATE UNIQUE INDEX import_mapping_profiles_name_uq ON import_mapping_profiles (lower(name)) WHERE deleted_at IS NULL;

-- Lô import: lưu file nguồn (bytea, có SHA-256), chế độ, kết quả kiểm tra và đối chiếu.
CREATE TABLE import_batches (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               varchar(30) NOT NULL UNIQUE,
  kind               varchar(30) NOT NULL DEFAULT 'PLAN_ANNUAL' CHECK (kind IN ('PLAN_ANNUAL')),
  mode               varchar(20) NOT NULL CHECK (mode IN ('STANDARD', 'INTELLIGENT')),
  fiscal_year        int NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  default_department_id uuid REFERENCES departments(id),
  mapping_profile_id uuid REFERENCES import_mapping_profiles(id),
  file_name          varchar(255) NOT NULL,
  file_sha256        char(64) NOT NULL,
  file_size          int NOT NULL,
  source_file        bytea NOT NULL,
  template_version   varchar(40),
  status             varchar(20) NOT NULL DEFAULT 'VALIDATED' CHECK (status IN ('VALIDATED', 'IMPORTED', 'CANCELLED')),
  -- mapping thực tế đã dùng (sheet, dòng tiêu đề, cột -> trường), cảnh báo cấp file, tổng theo file, đối chiếu sau import
  extraction         jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary            jsonb NOT NULL DEFAULT '{}'::jsonb,
  reconciliation     jsonb,
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  imported_by        uuid REFERENCES users(id),
  imported_at        timestamptz,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            int NOT NULL DEFAULT 1
);
CREATE INDEX import_batches_creator_idx ON import_batches (created_by, created_at DESC);
CREATE INDEX import_batches_sha_idx ON import_batches (file_sha256);

-- Từng dòng trích xuất: giá trị gốc (raw), đã chuẩn hoá (data), ô nguồn của từng trường (source = {field: "Sheet!C5"}),
-- lỗi / cảnh báo, hành động khi xác nhận và bản ghi đã tạo.
CREATE TABLE import_rows (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id      uuid NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
  target        varchar(10) NOT NULL CHECK (target IN ('PACKAGE', 'LINE', 'PAYMENT')),
  seq           int NOT NULL,
  sheet         varchar(64) NOT NULL,
  row_no        int NOT NULL,
  package_ref   varchar(60),
  raw           jsonb NOT NULL DEFAULT '{}'::jsonb,
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  source        jsonb NOT NULL DEFAULT '{}'::jsonb,
  errors        jsonb NOT NULL DEFAULT '[]'::jsonb,
  warnings      jsonb NOT NULL DEFAULT '[]'::jsonb,
  duplicate_of  uuid REFERENCES plan_items(id),
  action        varchar(10) NOT NULL DEFAULT 'CREATE' CHECK (action IN ('CREATE', 'SKIP')),
  created_entity_id uuid,
  UNIQUE (batch_id, target, seq)
);
CREATE INDEX import_rows_batch_idx ON import_rows (batch_id, target, seq);

-- Menu: mở "Excel Template & Import" (đã có dòng PLANNED từ 050).
-- "AI Intelligent Import" vẫn PLANNED: Import thông minh rule-based nằm trong màn hình Import; AI gợi ý mapping chờ duyệt AI provider.
UPDATE nav_menus SET route = '/plan-import', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now()
 WHERE code = 'M02_TEMPLATE';
UPDATE nav_menus SET planned_phase = 'Chờ duyệt AI provider', updated_at = now() WHERE code = 'M02_AI_IMPORT' AND availability = 'PLANNED';
