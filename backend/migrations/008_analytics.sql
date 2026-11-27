-- 008: Phân tích & báo cáo (Procurement 360 Dashboard)
-- Hàm lịch làm việc dùng chung trong SQL (cùng quy ước với src/modules/sla/calendar.ts), view SLA từng mốc và view số liệu
-- từng đợt thanh toán (cùng quy tắc với milestoneFigures), dashboard (mẫu hệ thống + của người dùng), báo cáo lưu và lịch chạy.

-- Thứ làm việc trong tuần (0 = Chủ nhật ... 6 = Thứ bảy) theo calendar.working_days.
CREATE FUNCTION vb_working_days() RETURNS int[] LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
DECLARE v jsonb;
BEGIN
  SELECT value INTO v FROM system_settings WHERE key = 'calendar.working_days';
  RETURN ARRAY(SELECT DISTINCT x::int FROM jsonb_array_elements_text(COALESCE(v, '[1,2,3,4,5]'::jsonb)) x);
END $$;

-- Ngày làm việc: thứ làm việc và không phải ngày lễ.
CREATE FUNCTION vb_is_business_day(d date) RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT EXTRACT(DOW FROM d)::int = ANY(vb_working_days()) AND NOT EXISTS (SELECT 1 FROM holidays h WHERE h.holiday_date = d)
$$;

-- Số ngày làm việc trong (a, b]; cùng ngày hoặc b <= a -> 0. (Cùng quy ước businessDaysBetween)
-- Tính dạng đóng: số tuần trọn × số thứ làm việc + phần dư (≤ 6 ngày) − ngày lễ rơi vào thứ làm việc trong khoảng.
CREATE FUNCTION vb_business_days(a date, b date) RETURNS int LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
DECLARE wd int[]; days int; weeks int; n int; k int; hol int;
BEGIN
  IF a IS NULL OR b IS NULL OR b <= a THEN RETURN 0; END IF;
  wd := vb_working_days();
  days := b - a; weeks := days / 7;
  n := weeks * cardinality(wd);
  FOR k IN 1..(days % 7) LOOP
    IF EXTRACT(DOW FROM a + weeks * 7 + k)::int = ANY(wd) THEN n := n + 1; END IF;
  END LOOP;
  SELECT count(*) INTO hol FROM holidays h WHERE h.holiday_date > a AND h.holiday_date <= b AND EXTRACT(DOW FROM h.holiday_date)::int = ANY(wd);
  RETURN n - hol;
END $$;

-- Số ngày làm việc trong (a, b] thuộc hợp các khoảng tạm dừng SLA đã duyệt của 1 mốc (không đếm trùng khi chồng nhau).
-- (Cùng quy ước overlapBusinessDays: ngày d thuộc khoảng khi start < d <= end; khoảng chưa kết thúc tính tới p_today.)
CREATE FUNCTION vb_paused_days(p_pr uuid, p_ms varchar, a date, b date, p_today date) RETURNS int LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
DECLARE wd int[]; n int;
BEGIN
  IF a IS NULL OR b IS NULL OR b <= a THEN RETURN 0; END IF;
  IF NOT EXISTS (SELECT 1 FROM sla_pauses sp WHERE sp.pr_id = p_pr AND sp.milestone_code = p_ms AND sp.status = 'APPROVED') THEN RETURN 0; END IF;
  wd := vb_working_days();
  SELECT count(*) INTO n FROM generate_series(a + 1, b, interval '1 day') g(d)
   WHERE EXTRACT(DOW FROM g.d)::int = ANY(wd)
     AND NOT EXISTS (SELECT 1 FROM holidays h WHERE h.holiday_date = g.d::date)
     AND EXISTS (SELECT 1 FROM sla_pauses sp WHERE sp.pr_id = p_pr AND sp.milestone_code = p_ms AND sp.status = 'APPROVED'
                    AND g.d::date > sp.start_date AND g.d::date <= COALESCE(sp.end_date, p_today));
  RETURN n;
END $$;

-- SLA từng mốc tại ngày hôm nay: số ngày đã dùng (đã trừ tạm dừng được duyệt), chênh lệch, trạng thái. (Cùng logic computeSla)
CREATE VIEW v_pr_sla AS
WITH cfg AS (
  SELECT COALESCE((SELECT (value #>> '{}')::numeric FROM system_settings WHERE key = 'sla.at_risk_ratio'), 0.8) AS r),
base AS (
  SELECT m.*,
         CASE WHEN m.status = 'SKIPPED' OR m.actual_start IS NULL THEN 0 ELSE vb_business_days(m.actual_start, COALESCE(m.actual_end, CURRENT_DATE)) END AS gross_days,
         CASE WHEN m.status = 'SKIPPED' OR m.actual_start IS NULL THEN 0
              ELSE vb_paused_days(m.pr_id, m.milestone_code, m.actual_start, COALESCE(m.actual_end, CURRENT_DATE), CURRENT_DATE) END AS paused_days,
         CASE WHEN cfg.r > 0 AND cfg.r <= 1 THEN cfg.r ELSE 0.8 END AS at_risk_ratio
    FROM pr_sla_milestones m CROSS JOIN cfg),
b AS (SELECT base.*, gross_days - paused_days AS elapsed_days FROM base)
SELECT b.id, b.pr_id, b.milestone_code, b.seq, b.target_days, b.planned_start, b.planned_end, b.actual_start, b.actual_end, b.status,
       b.owner_id, b.completed_by, b.elapsed_days, b.paused_days,
       CASE WHEN b.status = 'SKIPPED' OR b.actual_start IS NULL THEN 0 ELSE b.elapsed_days - b.target_days END AS variance_days,
       CASE WHEN b.status = 'SKIPPED' THEN 'SKIPPED'
            WHEN b.actual_start IS NULL THEN 'NOT_STARTED'
            WHEN b.actual_end IS NOT NULL THEN CASE WHEN b.elapsed_days <= b.target_days THEN 'DONE_ON_TIME' ELSE 'DONE_LATE' END
            WHEN b.elapsed_days > b.target_days THEN 'OVERDUE'
            WHEN b.target_days > 0 AND b.elapsed_days >= ceil(b.target_days * b.at_risk_ratio) THEN 'AT_RISK'
            ELSE 'ON_TRACK' END AS state
  FROM b;

-- Số liệu từng đợt thanh toán (nguyên tệ + VND): đã trả ròng (trừ hoàn tiền), còn lại, trạng thái suy diễn, số ngày trễ.
CREATE VIEW v_payment_milestones AS
WITH paid AS (
  SELECT p.milestone_id,
         SUM(CASE WHEN p.payment_type = 'REFUND' THEN -p.amount ELSE p.amount END) AS paid,
         SUM(CASE WHEN p.payment_type = 'REFUND' THEN -p.amount_vnd ELSE p.amount_vnd END) AS paid_vnd,
         MAX(p.actual_date) AS last_paid_date
    FROM payments p WHERE p.status = 'PAID' GROUP BY p.milestone_id),
f AS (
  SELECT ms.*, COALESCE(pd.paid, 0) AS paid, COALESCE(pd.paid_vnd, 0) AS paid_vnd, pd.last_paid_date,
         CASE WHEN ms.is_cancelled THEN 'CANCELLED'
              WHEN ms.is_on_hold THEN 'ON_HOLD'
              WHEN ms.planned_total > 0 AND COALESCE(pd.paid, 0) >= ms.planned_total THEN 'PAID'
              WHEN COALESCE(pd.paid, 0) > 0 THEN CASE WHEN ms.planned_date < CURRENT_DATE THEN 'OVERDUE' ELSE 'PARTIALLY_PAID' END
              WHEN ms.planned_date < CURRENT_DATE THEN 'OVERDUE'
              ELSE 'NOT_DUE' END AS derived_status
    FROM payment_milestones ms LEFT JOIN paid pd ON pd.milestone_id = ms.id)
SELECT f.*,
       CASE WHEN f.is_cancelled THEN 0 ELSE f.planned_total_vnd - f.paid_vnd END AS outstanding_vnd,
       f.paid_vnd - f.planned_total_vnd AS variance_vnd,
       CASE WHEN f.planned_date IS NULL THEN 0
            ELSE GREATEST(0, (CASE WHEN f.derived_status = 'PAID' THEN f.last_paid_date ELSE CURRENT_DATE END) - f.planned_date) END AS delay_days
  FROM f;

-- Dashboard: mẫu hệ thống (is_template) hoặc của người dùng (owner_id). Widget lưu dạng JSON (nguồn dữ liệu, chiều, chỉ số,
-- bộ lọc, loại biểu đồ, vị trí). Số liệu luôn được truy vấn lại theo quyền của người xem, không lưu số liệu trong dashboard.
CREATE TABLE dashboards (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          varchar(60) UNIQUE,
  name_vi       varchar(200) NOT NULL,
  name_en       varchar(200) NOT NULL,
  description   text,
  category      varchar(40),
  is_template   boolean NOT NULL DEFAULT false,
  owner_id      uuid REFERENCES users(id),
  is_shared     boolean NOT NULL DEFAULT false,
  widgets       jsonb NOT NULL DEFAULT '[]'::jsonb,
  filters       jsonb NOT NULL DEFAULT '[]'::jsonb,
  sort_order    int NOT NULL DEFAULT 0,
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CHECK (is_template OR owner_id IS NOT NULL)
);
CREATE INDEX dashboards_owner_idx ON dashboards (owner_id) WHERE deleted_at IS NULL;

-- Báo cáo tuỳ chỉnh lưu lại, có thể chạy theo lịch (kết quả chạy theo quyền của chủ báo cáo, chỉ gửi cho chủ báo cáo).
CREATE TABLE saved_reports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          varchar(200) NOT NULL,
  owner_id      uuid NOT NULL REFERENCES users(id),
  definition    jsonb NOT NULL,
  schedule      varchar(10) NOT NULL DEFAULT 'NONE' CHECK (schedule IN ('NONE','DAILY','WEEKLY','MONTHLY')),
  next_run_at   timestamptz,
  last_run_at   timestamptz,
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CHECK ((schedule = 'NONE') = (next_run_at IS NULL))
);
CREATE INDEX saved_reports_due_idx ON saved_reports (next_run_at) WHERE deleted_at IS NULL AND next_run_at IS NOT NULL;

CREATE TABLE report_runs (
  id            bigserial PRIMARY KEY,
  report_id     uuid NOT NULL REFERENCES saved_reports(id) ON DELETE CASCADE,
  run_at        timestamptz NOT NULL DEFAULT now(),
  trigger       varchar(10) NOT NULL CHECK (trigger IN ('MANUAL','SCHEDULE')),
  row_count     int,
  result        jsonb,
  error         text
);
CREATE INDEX report_runs_report_idx ON report_runs (report_id, run_at DESC);
