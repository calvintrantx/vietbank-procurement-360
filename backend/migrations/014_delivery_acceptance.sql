-- Giao hàng (nhận hàng theo dòng hợp đồng) và nghiệm thu (Maker-Checker).
CREATE TABLE deliveries (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          varchar(30) NOT NULL UNIQUE,              -- DLV-YYYY-NNNN
  contract_id   uuid NOT NULL REFERENCES contracts(id),
  delivery_date date NOT NULL,
  delivered_by  varchar(200),
  note          text,
  status        varchar(15) NOT NULL DEFAULT 'RECORDED' CHECK (status IN ('RECORDED','CANCELLED')),
  cancel_reason text,
  recorded_by   uuid NOT NULL REFERENCES users(id),
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  cancelled_by  uuid REFERENCES users(id),
  cancelled_at  timestamptz
);
CREATE INDEX deliveries_contract_idx ON deliveries (contract_id);

CREATE TABLE delivery_lines (
  delivery_id      uuid NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  contract_line_id uuid NOT NULL REFERENCES contract_lines(id),
  quantity         numeric(18,3) NOT NULL CHECK (quantity > 0),
  condition        varchar(20) NOT NULL DEFAULT 'GOOD' CHECK (condition IN ('GOOD','DAMAGED','SHORT_SHIPPED')),
  note             varchar(300),
  PRIMARY KEY (delivery_id, contract_line_id)
);

CREATE TABLE acceptances (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             varchar(30) NOT NULL UNIQUE,           -- ACC-YYYY-NNNN
  contract_id      uuid NOT NULL REFERENCES contracts(id),
  milestone_id     uuid REFERENCES payment_milestones(id),
  acceptance_type  varchar(10) NOT NULL CHECK (acceptance_type IN ('GOODS','SERVICE')),
  status           varchar(15) NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','ACCEPTED','REJECTED','CANCELLED')),
  note             text,
  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid REFERENCES users(id),
  decided_at       timestamptz,
  decision_comment text,
  CHECK (status IN ('SUBMITTED','CANCELLED') OR decided_by IS NOT NULL)
);
CREATE INDEX acceptances_contract_idx ON acceptances (contract_id);

CREATE TABLE acceptance_deliveries (
  acceptance_id uuid NOT NULL REFERENCES acceptances(id) ON DELETE CASCADE,
  delivery_id   uuid NOT NULL REFERENCES deliveries(id),
  PRIMARY KEY (acceptance_id, delivery_id)
);
