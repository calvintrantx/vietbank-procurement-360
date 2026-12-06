-- Phase MN-5b (REQ-MN-029…034, 036, 038–040; AT-MN-20, 21, 23–26)
-- 1) Hợp đồng tự gia hạn và hạn báo trước (§36E).
-- 2) Lịch thanh toán theo sự kiện: loại đợt, căn cứ ngày đến hạn (nghiệm thu / hoá đơn / đủ hồ sơ / go-live / giao hàng) + N ngày (§38).
-- 3) Mốc tiến độ và rủi ro của gói mua sắm (tab Mốc tiến độ / Rủi ro, §32).
-- 4) Menu: Gia hạn & hạn báo trước, Lịch thanh toán & dòng tiền, Tổng quan gói.

-- 1) Tự gia hạn ------------------------------------------------------------------
ALTER TABLE contracts
  ADD COLUMN auto_renewal              boolean NOT NULL DEFAULT false,
  ADD COLUMN initial_term_months       int CHECK (initial_term_months IS NULL OR initial_term_months > 0),
  ADD COLUMN renewal_term_months       int CHECK (renewal_term_months IS NULL OR renewal_term_months > 0),
  ADD COLUMN max_renewals              int CHECK (max_renewals IS NULL OR max_renewals >= 0),
  ADD COLUMN renewal_count             int NOT NULL DEFAULT 0 CHECK (renewal_count >= 0),
  ADD COLUMN renewal_notice_days       int CHECK (renewal_notice_days IS NULL OR renewal_notice_days >= 0),
  ADD COLUMN termination_notice_days   int CHECK (termination_notice_days IS NULL OR termination_notice_days >= 0),
  ADD COLUMN renewal_conditions        text,
  ADD COLUMN renewal_decision          varchar(15) CHECK (renewal_decision IS NULL OR renewal_decision IN ('PENDING','RENEW','NOT_RENEW','RENEGOTIATE')),
  ADD COLUMN renewal_decision_note     text,
  ADD COLUMN renewal_owner_id          uuid REFERENCES users(id),
  ADD COLUMN planned_renewal_date      date,
  ADD COLUMN actual_renewal_date       date,
  -- Hạn báo trước = ngày hết hạn - số ngày báo trước (tính sẵn để lọc, cảnh báo, sắp xếp).
  ADD COLUMN renewal_notice_deadline     date GENERATED ALWAYS AS (expiry_date - renewal_notice_days) STORED,
  ADD COLUMN termination_notice_deadline date GENERATED ALWAYS AS (expiry_date - termination_notice_days) STORED,
  ADD CONSTRAINT contracts_renewal_cap CHECK (max_renewals IS NULL OR renewal_count <= max_renewals),
  ADD CONSTRAINT contracts_auto_renewal_term CHECK (NOT auto_renewal OR renewal_term_months IS NOT NULL);
CREATE INDEX contracts_notice_idx ON contracts (renewal_notice_deadline) WHERE deleted_at IS NULL AND status = 'ACTIVE';

-- Lịch sử từng lần gia hạn (không sửa / xoá; audit vẫn ghi ở audit_logs).
CREATE TABLE contract_renewals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id      uuid NOT NULL REFERENCES contracts(id),
  seq              int NOT NULL CHECK (seq > 0),
  previous_expiry  date NOT NULL,
  new_expiry       date NOT NULL CHECK (new_expiry > previous_expiry),
  term_months      int NOT NULL CHECK (term_months > 0),
  is_automatic     boolean NOT NULL,
  note             text,
  renewed_by       uuid NOT NULL REFERENCES users(id),
  renewed_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, seq)
);

-- 2) Lịch thanh toán theo sự kiện ------------------------------------------------
ALTER TABLE payment_milestones
  ADD COLUMN trigger_type             varchar(15) NOT NULL DEFAULT 'MILESTONE'
    CHECK (trigger_type IN ('ADVANCE','MILESTONE','DELIVERY','ACCEPTANCE','GO_LIVE','SUBSCRIPTION','PERIODIC','WARRANTY','RETENTION','FINAL')),
  ADD COLUMN due_basis                varchar(20) NOT NULL DEFAULT 'FIXED_DATE'
    CHECK (due_basis IN ('FIXED_DATE','ACCEPTANCE','INVOICE','DOCUMENTS_COMPLETE','GO_LIVE','DELIVERY')),
  ADD COLUMN due_days                 int NOT NULL DEFAULT 0 CHECK (due_days BETWEEN 0 AND 365),
  ADD COLUMN invoice_date             date,
  ADD COLUMN documents_complete_date  date,
  ADD COLUMN go_live_date             date;

-- Ngày căn cứ và ngày đến hạn của từng đợt. Nghiệm thu và giao hàng lấy từ biên bản / phiếu giao hàng thật,
-- không cho nhập tay; hoá đơn / đủ hồ sơ / go-live nhập trên đợt thanh toán.
CREATE VIEW payment_milestone_schedule AS
SELECT x.milestone_id, x.basis_date,
       CASE WHEN x.due_basis = 'FIXED_DATE' THEN x.planned_date ELSE x.basis_date + x.due_days END AS due_date
  FROM (
    SELECT m.id AS milestone_id, m.due_basis, m.due_days, m.planned_date,
           CASE m.due_basis
             WHEN 'FIXED_DATE' THEN m.planned_date
             WHEN 'ACCEPTANCE' THEN (SELECT max(a.decided_at)::date FROM acceptances a
                                      WHERE a.status = 'ACCEPTED' AND a.contract_id = m.contract_id
                                        AND (a.milestone_id = m.id OR (a.milestone_id IS NULL AND m.trigger_type = 'FINAL')))
             WHEN 'DELIVERY' THEN (SELECT max(d.delivery_date) FROM deliveries d WHERE d.contract_id = m.contract_id AND d.status = 'RECORDED')
             WHEN 'INVOICE' THEN m.invoice_date
             WHEN 'DOCUMENTS_COMPLETE' THEN m.documents_complete_date
             WHEN 'GO_LIVE' THEN m.go_live_date
           END AS basis_date
      FROM payment_milestones m
  ) x;

-- 3) Mốc tiến độ và rủi ro của gói ---------------------------------------------
CREATE TABLE package_milestones (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id      uuid NOT NULL REFERENCES procurement_packages(id),
  name            varchar(200) NOT NULL,
  planned_date    date NOT NULL,
  actual_date     date,
  owner_id        uuid REFERENCES users(id),
  note            text,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         int NOT NULL DEFAULT 1,
  deleted_at      timestamptz
);
CREATE INDEX package_milestones_pkg_idx ON package_milestones (package_id) WHERE deleted_at IS NULL;

CREATE TABLE package_risks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id      uuid NOT NULL REFERENCES procurement_packages(id),
  title           varchar(300) NOT NULL,
  description     text,
  likelihood      smallint NOT NULL CHECK (likelihood BETWEEN 1 AND 5),
  impact          smallint NOT NULL CHECK (impact BETWEEN 1 AND 5),
  mitigation      text,
  owner_id        uuid REFERENCES users(id),
  due_date        date,
  status          varchar(10) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','MITIGATED','CLOSED','OCCURRED')),
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  version         int NOT NULL DEFAULT 1,
  deleted_at      timestamptz
);
CREATE INDEX package_risks_pkg_idx ON package_risks (package_id) WHERE deleted_at IS NULL;

-- 4) Menu -----------------------------------------------------------------------
UPDATE nav_menus SET route = '/contracts/renewals', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now() WHERE code = 'M07_RENEWAL';
UPDATE nav_menus SET route = '/cash-flow', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now() WHERE code = 'M07_PAY_SCHEDULE';
UPDATE nav_menus SET route = '/package-overview', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now() WHERE code = 'M06_OVERVIEW';
UPDATE nav_menus SET planned_phase = 'Phase MN-7', updated_at = now() WHERE code = 'M06_DASHBOARD';

-- Cảnh báo hạn báo trước (số ngày trước hạn báo trước).
INSERT INTO system_settings (key, value, description) VALUES
  ('notification.contract_notice_days', '[30, 14, 7]'::jsonb, 'Các mốc cảnh báo trước HẠN BÁO TRƯỚC gia hạn / chấm dứt hợp đồng (số ngày trước hạn báo trước)')
ON CONFLICT (key) DO NOTHING;
