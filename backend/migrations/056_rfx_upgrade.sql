-- 056: Phase MN-4a (REQ-MN-014…021, 026). Nâng cấp RFx.
--   rfqs          : thêm RFI, RFx độc lập (không cần PR, liên kết PR sau), hạn làm rõ, phương pháp đánh giá + trọng số, độ mật, version.
--   rfq_items     : thông số, OEM, hãng, model, SKU, yêu cầu tuân thủ.
--   rfq_quotes    : nhiều phiên bản báo giá / NCC (INITIAL, REVISED, NEGOTIATED); chỉ một phiên bản hiện hành; chi phí khác cho TCO.
--   rfq_evaluations: điểm kỹ thuật theo NCC (người chấm, ghi chú).
-- Chỉ thêm cột / bảng, dữ liệu cũ giữ nguyên: RFQ cũ có PR, báo giá cũ là phiên bản 1 hiện hành.

ALTER TABLE rfqs ALTER COLUMN pr_id DROP NOT NULL;
ALTER TABLE rfqs DROP CONSTRAINT IF EXISTS rfqs_kind_check;
ALTER TABLE rfqs ADD CONSTRAINT rfqs_kind_check CHECK (kind IN ('RFI','RFQ','RFP'));
ALTER TABLE rfqs
  ADD COLUMN department_id           uuid REFERENCES departments(id),   -- đơn vị của RFx độc lập (phạm vi xem)
  ADD COLUMN category_id             uuid REFERENCES categories(id),
  ADD COLUMN clarification_deadline  date,
  ADD COLUMN evaluation_method       varchar(15) NOT NULL DEFAULT 'LOWEST_PRICE' CHECK (evaluation_method IN ('LOWEST_PRICE','WEIGHTED')),
  ADD COLUMN technical_weight        numeric(5,2) NOT NULL DEFAULT 0 CHECK (technical_weight BETWEEN 0 AND 100),
  ADD COLUMN commercial_weight       numeric(5,2) NOT NULL DEFAULT 100 CHECK (commercial_weight BETWEEN 0 AND 100),
  ADD COLUMN is_confidential         boolean NOT NULL DEFAULT false,
  ADD COLUMN pr_linked_at            timestamptz,
  ADD COLUMN version                 int NOT NULL DEFAULT 1,
  ADD CONSTRAINT rfqs_weights_sum CHECK (technical_weight + commercial_weight = 100);

ALTER TABLE rfq_items
  ADD COLUMN specification           varchar(5000),
  ADD COLUMN oem                     varchar(150),
  ADD COLUMN brand                   varchar(150),
  ADD COLUMN model                   varchar(150),
  ADD COLUMN sku                     varchar(100),
  ADD COLUMN compliance_requirement  varchar(1000);

ALTER TABLE rfq_quotes DROP CONSTRAINT IF EXISTS rfq_quotes_rfq_id_vendor_id_key;
ALTER TABLE rfq_quotes
  ADD COLUMN revision      int NOT NULL DEFAULT 1 CHECK (revision >= 1),
  ADD COLUMN revision_kind varchar(12) NOT NULL DEFAULT 'INITIAL' CHECK (revision_kind IN ('INITIAL','REVISED','NEGOTIATED')),
  ADD COLUMN is_current    boolean NOT NULL DEFAULT true,
  ADD COLUMN other_costs   numeric(20,2) NOT NULL DEFAULT 0 CHECK (other_costs >= 0),   -- lắp đặt, bảo trì, vận hành… cho TCO
  ADD COLUMN other_costs_note varchar(500),
  ADD COLUMN quote_ref     varchar(100),                                                 -- số báo giá của NCC
  ADD COLUMN quote_date    date,
  ADD COLUMN supersedes_id uuid REFERENCES rfq_quotes(id);
CREATE UNIQUE INDEX rfq_quotes_current_uq ON rfq_quotes (rfq_id, vendor_id) WHERE is_current;
CREATE UNIQUE INDEX rfq_quotes_revision_uq ON rfq_quotes (rfq_id, vendor_id, revision);

CREATE TABLE rfq_evaluations (
  rfq_id           uuid NOT NULL REFERENCES rfqs(id) ON DELETE CASCADE,
  vendor_id        uuid NOT NULL REFERENCES vendors(id),
  technical_score  numeric(5,2) NOT NULL CHECK (technical_score BETWEEN 0 AND 100),
  note             varchar(2000),
  scored_by        uuid NOT NULL REFERENCES users(id),
  scored_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rfq_id, vendor_id)
);

-- Menu: RFI & khảo sát độc lập, Savings & Cost Analysis.
UPDATE nav_menus SET route = '/rfqs?kind=RFI', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now() WHERE code = 'M04_RFI';
UPDATE nav_menus SET route = '/savings', permission = 'rfq.read', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now() WHERE code = 'M05_SAVINGS';
