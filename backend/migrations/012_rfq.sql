-- RFQ / RFP: yêu cầu báo giá, mời NCC, nhận báo giá, so sánh, chọn NCC (maker-checker), chuyển sang TTMS.
CREATE TABLE rfqs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               varchar(30) NOT NULL UNIQUE,                 -- RFQ-YYYY-NNNN
  pr_id              uuid NOT NULL REFERENCES purchase_requests(id),
  kind               varchar(5) NOT NULL DEFAULT 'RFQ' CHECK (kind IN ('RFQ','RFP')),
  title              varchar(300) NOT NULL,
  description        text,
  status             varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ISSUED','CLOSED','AWARDED','CANCELLED')),
  currency           char(3) NOT NULL DEFAULT 'VND',
  due_date           date,
  issued_at          timestamptz,
  closed_at          timestamptz,
  awarded_vendor_id  uuid REFERENCES vendors(id),
  award_reason       text,
  awarded_by         uuid REFERENCES users(id),
  awarded_at         timestamptz,
  cancel_reason      text,
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rfqs_pr_idx ON rfqs (pr_id);

CREATE TABLE rfq_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id       uuid NOT NULL REFERENCES rfqs(id) ON DELETE CASCADE,
  line_no      int NOT NULL CHECK (line_no > 0),
  pr_line_id   uuid REFERENCES pr_line_items(id),
  description  varchar(500) NOT NULL,
  uom          varchar(30) NOT NULL DEFAULT 'unit',
  quantity     numeric(18,3) NOT NULL CHECK (quantity > 0),
  UNIQUE (rfq_id, line_no)
);

CREATE TABLE rfq_invitations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id      uuid NOT NULL REFERENCES rfqs(id) ON DELETE CASCADE,
  vendor_id   uuid NOT NULL REFERENCES vendors(id),
  invited_by  uuid NOT NULL REFERENCES users(id),
  invited_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rfq_id, vendor_id)
);

CREATE TABLE rfq_quotes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rfq_id           uuid NOT NULL REFERENCES rfqs(id) ON DELETE CASCADE,
  vendor_id        uuid NOT NULL REFERENCES vendors(id),
  vat_rate         numeric(6,3) NOT NULL DEFAULT 0,
  amount_before_vat numeric(20,2) NOT NULL,
  vat_amount       numeric(20,2) NOT NULL,
  total_amount     numeric(20,2) NOT NULL,
  delivery_days    int CHECK (delivery_days IS NULL OR delivery_days >= 0),
  validity_days    int CHECK (validity_days IS NULL OR validity_days >= 0),
  payment_terms    varchar(300),
  notes            text,
  recorded_by      uuid NOT NULL REFERENCES users(id),
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rfq_id, vendor_id)
);

CREATE TABLE rfq_quote_lines (
  quote_id     uuid NOT NULL REFERENCES rfq_quotes(id) ON DELETE CASCADE,
  rfq_item_id  uuid NOT NULL REFERENCES rfq_items(id) ON DELETE CASCADE,
  unit_price   numeric(20,2) NOT NULL CHECK (unit_price >= 0),
  amount       numeric(20,2) NOT NULL,
  PRIMARY KEY (quote_id, rfq_item_id)
);
