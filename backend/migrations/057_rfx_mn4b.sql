-- 057: Phase MN-4b (REQ-MN-018, 019, 020, 026, 028). Chỉ thêm, dữ liệu cũ giữ nguyên.
--   config_items        : thêm loại FINANCE_POLICY (cách tính chi phí tránh được) và DOCUMENT_TEMPLATE (mẫu thư mời RFx / TTMS),
--                         đi qua vòng đời Maker › Checker › Approver của Administration Studio.
--   vendor_categories   : ngành hàng được duyệt của NCC (điều kiện mời vào RFx).
--   rfq_invitations     : ghi nhận mời ngoại lệ (NCC chưa được duyệt ngành hàng) kèm lý do.
--   rfqs                : giá benchmark (tham chiếu) do người lập nhập kèm nguồn.
--   rfq_quotes          : nguồn báo giá (nhập tay / file Excel) và dấu vân tay file.

ALTER TABLE config_items DROP CONSTRAINT IF EXISTS config_items_kind_check;
ALTER TABLE config_items ADD CONSTRAINT config_items_kind_check
  CHECK (kind IN ('CUSTOM_FIELD_SET','AUTOMATION_RULE','WORKFLOW','FINANCE_POLICY','DOCUMENT_TEMPLATE'));

CREATE TABLE vendor_categories (
  vendor_id    uuid NOT NULL REFERENCES vendors(id),
  category_id  uuid NOT NULL REFERENCES categories(id),
  status       varchar(12) NOT NULL DEFAULT 'APPROVED' CHECK (status IN ('APPROVED','SUSPENDED')),
  valid_until  date,
  note         varchar(1000),
  approved_by  uuid NOT NULL REFERENCES users(id),
  approved_at  timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (vendor_id, category_id)
);
CREATE INDEX vendor_categories_category_idx ON vendor_categories (category_id);

ALTER TABLE rfq_invitations
  ADD COLUMN is_exception      boolean NOT NULL DEFAULT false,
  ADD COLUMN exception_reason  varchar(2000),
  ADD CONSTRAINT rfq_invitations_exception_reason CHECK (NOT is_exception OR exception_reason IS NOT NULL);

ALTER TABLE rfqs
  ADD COLUMN benchmark_amount  numeric(20,2) CHECK (benchmark_amount IS NULL OR benchmark_amount > 0),
  ADD COLUMN benchmark_source  varchar(500);

ALTER TABLE rfq_quotes
  ADD COLUMN source             varchar(10) NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL','EXCEL')),
  ADD COLUMN source_file_name   varchar(255),
  ADD COLUMN source_file_sha256 char(64);

-- Menu: Template RFx / TTMS (soạn trong Administration Studio), Price Benchmark.
UPDATE nav_menus SET route = '/studio?kind=DOCUMENT_TEMPLATE', permission = 'config.read', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now()
 WHERE code IN ('M04_TEMPLATES', 'M05_TEMPLATES');
UPDATE nav_menus SET route = '/benchmark', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now() WHERE code = 'M04_BENCHMARK';
