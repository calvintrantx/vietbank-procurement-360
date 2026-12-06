-- 055: Phase MN-3 (REQ-MN-011…013). Nâng cấp TTNS/PR.
--   ttns_records     : sổ Tờ trình nhu cầu (Số TTNS) – một TTNS có thể sinh nhiều PR gốc.
--   purchase_requests: Số PR (khác mã nội bộ), liên kết TTNS / Budget Master, đơn vị thụ hưởng, Technical Owner, đầu mối liên hệ,
--                      tiêu chí tách PR con.
--   pr_line_items    : OEM, hãng, model, SKU, thời hạn license / bảo hành / hỗ trợ, yêu cầu giao hàng / nghiệm thu.
-- Chỉ thêm bảng / cột; dữ liệu cũ được giữ nguyên. ttns_ref cũ được chuyển thành bản ghi TTNS và liên kết lại.
-- Tiền: số tiền TTNS duyệt là trần cho tổng ngân sách các PR GỐC liên kết (PR con không cộng thêm, đã nằm trong PR gốc).

CREATE TABLE ttns_records (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ttns_no              varchar(80) NOT NULL,                       -- Số TTNS do đơn vị đặt (khác Số PR và mã nội bộ)
  title                varchar(300) NOT NULL,
  department_id        uuid NOT NULL REFERENCES departments(id),   -- đơn vị lập TTNS
  budget_id            uuid REFERENCES budgets(id),
  approved_amount_vnd  numeric(20,0) CHECK (approved_amount_vnd IS NULL OR approved_amount_vnd >= 0),
  created_date         date,
  submitted_date       date,
  unit_approved_date   date,                                       -- ngày lãnh đạo đơn vị duyệt
  approved_date        date,                                       -- ngày cấp có thẩm quyền duyệt TTNS
  budget_approver_id   uuid REFERENCES users(id),                  -- người duyệt ngân sách (tách biệt người chấp nhận hồ sơ / người phân công)
  status               varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','CANCELLED')),
  notes                text,
  is_legacy            boolean NOT NULL DEFAULT false,             -- sinh tự động từ ttns_ref cũ, cần bổ sung thông tin
  created_by           uuid NOT NULL REFERENCES users(id),
  updated_by           uuid REFERENCES users(id),
  version              int NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at           timestamptz,
  CHECK (status <> 'APPROVED' OR approved_amount_vnd IS NOT NULL)
);
CREATE UNIQUE INDEX ttns_records_no_uq ON ttns_records (lower(ttns_no)) WHERE deleted_at IS NULL;
CREATE INDEX ttns_records_dept_idx ON ttns_records (department_id);

ALTER TABLE purchase_requests
  ADD COLUMN ttns_id                    uuid REFERENCES ttns_records(id),
  ADD COLUMN pr_no                      varchar(80),
  ADD COLUMN budget_id                  uuid REFERENCES budgets(id),
  ADD COLUMN beneficiary_department_id  uuid REFERENCES departments(id),
  ADD COLUMN technical_owner_id         uuid REFERENCES users(id),
  ADD COLUMN contact_name               varchar(150),
  ADD COLUMN contact_email              varchar(200),
  ADD COLUMN contact_phone              varchar(40),
  ADD COLUMN split_criteria             varchar(20) CHECK (split_criteria IN ('LINE','CATEGORY','VENDOR','DELIVERY','DEPARTMENT','PACKAGE_TYPE','OTHER')),
  ADD COLUMN split_note                 varchar(500);
CREATE UNIQUE INDEX purchase_requests_pr_no_uq ON purchase_requests (lower(pr_no)) WHERE pr_no IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX purchase_requests_ttns_idx ON purchase_requests (ttns_id);

ALTER TABLE pr_line_items
  ADD COLUMN oem                      varchar(150),
  ADD COLUMN brand                    varchar(150),
  ADD COLUMN model                    varchar(150),
  ADD COLUMN sku                      varchar(100),
  ADD COLUMN license_term             varchar(100),
  ADD COLUMN warranty_term            varchar(100),
  ADD COLUMN support_term             varchar(100),
  ADD COLUMN delivery_requirement     varchar(1000),
  ADD COLUMN acceptance_requirement   varchar(1000),
  ADD COLUMN remarks                  varchar(1000);

-- Chuyển ttns_ref cũ thành TTNS (một bản ghi cho mỗi giá trị khác nhau), giữ nguyên ttns_ref để đối chiếu.
INSERT INTO ttns_records (ttns_no, title, department_id, submitted_date, approved_date, status, is_legacy, created_by, notes)
SELECT DISTINCT ON (lower(trim(pr.ttns_ref)))
       trim(pr.ttns_ref), left('TTNS ' || trim(pr.ttns_ref), 300), pr.department_id, pr.ttns_submitted_date, pr.ttns_approved_date,
       CASE WHEN pr.ttns_approved_date IS NOT NULL THEN 'SUBMITTED' ELSE 'DRAFT' END, true, pr.created_by,
       'Tạo tự động từ Số TTNS trên PR khi nâng cấp (migration 055). Cần bổ sung số tiền duyệt.'
  FROM purchase_requests pr
 WHERE pr.ttns_ref IS NOT NULL AND trim(pr.ttns_ref) <> '' AND pr.deleted_at IS NULL
 ORDER BY lower(trim(pr.ttns_ref)), pr.created_at;

UPDATE purchase_requests pr SET ttns_id = t.id
  FROM ttns_records t
 WHERE pr.ttns_ref IS NOT NULL AND lower(trim(pr.ttns_ref)) = lower(t.ttns_no) AND t.deleted_at IS NULL AND pr.ttns_id IS NULL;

-- PR con đã có: tiêu chí tách mặc định là theo dòng hàng (cách tách duy nhất trước đây).
UPDATE purchase_requests SET split_criteria = 'LINE' WHERE parent_id IS NOT NULL AND split_criteria IS NULL;

-- Menu: hai submenu còn lại của M03 và sổ TTNS.
UPDATE nav_menus SET route = '/prs?pending=any', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now()
 WHERE code = 'M03_INCOMPLETE';
UPDATE nav_menus SET route = '/prs?partial=true', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now()
 WHERE code = 'M03_PARTIAL';
INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, availability, planned_phase) VALUES
  ('M03_TTNS', 'M03_PR', 'Sổ TTNS', 'TTNS register', 'menu_book', '/ttns', 'pr.read', 11, 'AVAILABLE', NULL)
ON CONFLICT (code) DO NOTHING;
