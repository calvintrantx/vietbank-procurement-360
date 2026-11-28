-- Thẩm định nhà cung cấp (Due Diligence) và chấm điểm định kỳ (Scorecard).
CREATE TABLE vendor_due_diligence (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id   uuid NOT NULL REFERENCES vendors(id),
  check_type  varchar(20) NOT NULL CHECK (check_type IN ('LEGAL','FINANCIAL','TAX','REFERENCE','SECURITY','OTHER')),
  result      varchar(20) NOT NULL CHECK (result IN ('PASS','CONDITIONAL','FAIL')),
  valid_until date,
  notes       text,
  checked_by  uuid NOT NULL REFERENCES users(id),
  checked_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vendor_dd_vendor_idx ON vendor_due_diligence (vendor_id, checked_at DESC);

CREATE TABLE vendor_scorecards (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id      uuid NOT NULL REFERENCES vendors(id),
  period         varchar(10) NOT NULL CHECK (period ~ '^[0-9]{4}-(Q[1-4]|H[12]|FY)$'),
  quality        smallint NOT NULL CHECK (quality BETWEEN 1 AND 5),
  delivery       smallint NOT NULL CHECK (delivery BETWEEN 1 AND 5),
  price          smallint NOT NULL CHECK (price BETWEEN 1 AND 5),
  service        smallint NOT NULL CHECK (service BETWEEN 1 AND 5),
  compliance     smallint NOT NULL CHECK (compliance BETWEEN 1 AND 5),
  total_score    numeric(5,2) NOT NULL,        -- thang 100, trọng số 30/25/20/15/10
  comment        text,
  evaluated_by   uuid NOT NULL REFERENCES users(id),
  evaluated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vendor_id, period)
);
