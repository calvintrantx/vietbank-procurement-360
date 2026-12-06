-- Phase MN-6b: Due Diligence có nguồn / ngày / trạng thái xác minh (REQ-MN-044), Scorecard theo tiêu chí cấu hình được và
-- 6 trạng thái NCC, đổi trạng thái cần lý do + phê duyệt (REQ-MN-045). Chỉ thêm. Không sửa migration đã phát hành.

-- ---------- Cấu hình Scorecard trong Administration Studio ----------
ALTER TABLE config_items DROP CONSTRAINT IF EXISTS config_items_kind_check;
ALTER TABLE config_items ADD CONSTRAINT config_items_kind_check
  CHECK (kind IN ('CUSTOM_FIELD_SET','AUTOMATION_RULE','WORKFLOW','FINANCE_POLICY','DOCUMENT_TEMPLATE','VENDOR_SCORECARD'));

-- ---------- 6 trạng thái NCC ----------
-- ACTIVE: đủ điều kiện; CONDITIONAL: đủ điều kiện có điều kiện (vẫn giao dịch, cảnh báo);
-- RESTRICTED: hạn chế (không mời / chọn mới, HĐ đang chạy tiếp tục); SUSPENDED: tạm ngừng; BLACKLISTED; INACTIVE.
ALTER TABLE vendors DROP CONSTRAINT IF EXISTS vendors_status_check;
ALTER TABLE vendors ADD CONSTRAINT vendors_status_check
  CHECK (status IN ('ACTIVE','CONDITIONAL','RESTRICTED','SUSPENDED','BLACKLISTED','INACTIVE'));
ALTER TABLE vendors
  ADD COLUMN status_reason      varchar(1000),
  ADD COLUMN status_changed_at  timestamptz;

CREATE TABLE vendor_status_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id      uuid NOT NULL REFERENCES vendors(id),
  from_status    varchar(20) NOT NULL,
  to_status      varchar(20) NOT NULL CHECK (to_status IN ('ACTIVE','CONDITIONAL','RESTRICTED','SUSPENDED','BLACKLISTED','INACTIVE')),
  reason         varchar(1000) NOT NULL CHECK (length(trim(reason)) >= 5),
  requested_by   uuid NOT NULL REFERENCES users(id),
  requested_at   timestamptz NOT NULL DEFAULT now(),
  status         varchar(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  decided_by     uuid REFERENCES users(id),
  decided_at     timestamptz,
  decision_note  varchar(1000),
  CONSTRAINT vendor_status_requests_change CHECK (from_status <> to_status),
  -- Người duyệt khác người đề nghị (maker-checker), kiểm tra cả ở tầng DB.
  CONSTRAINT vendor_status_requests_sod CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CONSTRAINT vendor_status_requests_decided CHECK (status IN ('PENDING','CANCELLED') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
-- Mỗi NCC tối đa một đề nghị đang chờ.
CREATE UNIQUE INDEX vendor_status_requests_pending_uq ON vendor_status_requests (vendor_id) WHERE status = 'PENDING';
CREATE INDEX vendor_status_requests_status_idx ON vendor_status_requests (status, requested_at DESC);

-- ---------- Due Diligence: nguồn, ngày, xác minh ----------
ALTER TABLE vendor_due_diligence
  ADD COLUMN source               varchar(300),            -- nguồn thông tin (vd. Cổng thông tin quốc gia về đăng ký doanh nghiệp, BCTC kiểm toán)
  ADD COLUMN source_ref           varchar(300),            -- số / đường dẫn / mã tra cứu
  ADD COLUMN source_date          date,                    -- ngày của thông tin nguồn
  ADD COLUMN verification_status  varchar(12) NOT NULL DEFAULT 'UNVERIFIED' CHECK (verification_status IN ('UNVERIFIED','VERIFIED','REJECTED')),
  ADD COLUMN verified_by          uuid REFERENCES users(id),
  ADD COLUMN verified_at          timestamptz,
  ADD COLUMN verification_note    varchar(1000),
  -- Gợi ý do AI soạn chỉ là nháp; trạng thái VERIFIED luôn do người xác minh (REQ-MN-044, AI không tự xác nhận đủ điều kiện).
  ADD COLUMN ai_assisted          boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT vendor_dd_verified_needs_source CHECK (verification_status <> 'VERIFIED' OR (source IS NOT NULL AND source_date IS NOT NULL)),
  ADD CONSTRAINT vendor_dd_verified_by CHECK (verification_status = 'UNVERIFIED' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
  ADD CONSTRAINT vendor_dd_sod CHECK (verified_by IS NULL OR verified_by <> checked_by);

-- ---------- Scorecard theo tiêu chí ----------
ALTER TABLE vendor_scorecards
  ALTER COLUMN quality DROP NOT NULL,
  ALTER COLUMN delivery DROP NOT NULL,
  ALTER COLUMN price DROP NOT NULL,
  ALTER COLUMN service DROP NOT NULL,
  ALTER COLUMN compliance DROP NOT NULL,
  ADD COLUMN config_code     varchar(60),     -- mã cấu hình Studio đã dùng (null = bộ tiêu chí mặc định)
  ADD COLUMN config_version  int;

CREATE TABLE vendor_scorecard_scores (
  scorecard_id    uuid NOT NULL REFERENCES vendor_scorecards(id),
  criterion_code  varchar(30) NOT NULL,
  criterion_name  varchar(200) NOT NULL,      -- chụp lại tên / trọng số tại thời điểm chấm, không đổi khi cấu hình đổi
  weight          smallint NOT NULL CHECK (weight BETWEEN 1 AND 100),
  score           smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
  sort_order      smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (scorecard_id, criterion_code)
);
-- Chuyển scorecard cũ (5 tiêu chí cố định 30/25/20/15/10) sang bảng điểm theo tiêu chí.
INSERT INTO vendor_scorecard_scores (scorecard_id, criterion_code, criterion_name, weight, score, sort_order)
SELECT s.id, x.code, x.name, x.weight, x.score, x.ord
  FROM vendor_scorecards s
  CROSS JOIN LATERAL (VALUES
    ('quality', 'Chất lượng', 30, s.quality, 1), ('delivery', 'Giao hàng', 25, s.delivery, 2), ('price', 'Giá', 20, s.price, 3),
    ('service', 'Dịch vụ', 15, s.service, 4), ('compliance', 'Tuân thủ', 10, s.compliance, 5)) AS x(code, name, weight, score, ord)
 WHERE x.score IS NOT NULL;

-- ---------- Menu 08 ----------
INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, availability, planned_phase) VALUES
  ('M08_DD',          'M08_VENDOR', 'Due Diligence',                 'Due diligence',          'check_circle', '/vendors/due-diligence',   'vendor.read', 4, 'AVAILABLE', NULL),
  ('M08_PERFORMANCE', 'M08_VENDOR', 'Đánh giá & Scorecard',          'Performance & scorecard', 'insights',    '/vendors/scorecards',      'vendor.read', 5, 'AVAILABLE', NULL),
  ('M08_STATUS',      'M08_VENDOR', 'Đổi trạng thái NCC chờ duyệt',  'Vendor status approvals', 'pending_actions', '/vendors/status-requests', 'vendor.read', 6, 'AVAILABLE', NULL);
