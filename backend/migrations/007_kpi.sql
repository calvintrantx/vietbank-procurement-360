-- 007: KPI Engine
-- Định nghĩa KPI (tự động từ dữ liệu / nhập tay), bộ chỉ tiêu (scorecard) theo Phòng / Team / vai trò, kỳ đánh giá,
-- kết quả theo từng đối tượng có bằng chứng (evidence), lịch sử điều chỉnh, phê duyệt kết quả (maker-checker).

CREATE TABLE kpi_definitions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          varchar(40) NOT NULL UNIQUE,
  name_vi       varchar(200) NOT NULL,
  name_en       varchar(200) NOT NULL,
  definition    text NOT NULL,                              -- định nghĩa + công thức bằng lời
  formula       varchar(500) NOT NULL,
  data_source   varchar(300) NOT NULL,
  unit          varchar(10) NOT NULL CHECK (unit IN ('PERCENT','COUNT','DAYS','HOURS','VND','SCORE')),
  direction     varchar(15) NOT NULL CHECK (direction IN ('HIGHER_BETTER','LOWER_BETTER')),
  kind          varchar(15) NOT NULL CHECK (kind IN ('QUANTITATIVE','QUALITATIVE')),
  assessment    varchar(10) NOT NULL CHECK (assessment IN ('AUTO','MANUAL')),
  metric        varchar(40),                                -- khoá công thức tự động (NULL nếu nhập tay)
  is_active     boolean NOT NULL DEFAULT true,
  version       int NOT NULL DEFAULT 1,
  updated_by    uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((assessment = 'AUTO') = (metric IS NOT NULL))
);

CREATE TABLE kpi_scorecards (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          varchar(40) NOT NULL UNIQUE,
  name          varchar(200) NOT NULL,
  subject_type  varchar(12) NOT NULL CHECK (subject_type IN ('DEPARTMENT','TEAM','USER')),
  role_code     varchar(40),                                -- USER: áp dụng cho người có vai trò này
  is_active     boolean NOT NULL DEFAULT true,
  version       int NOT NULL DEFAULT 1,
  updated_by    uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((subject_type = 'USER') = (role_code IS NOT NULL))
);
CREATE UNIQUE INDEX kpi_scorecards_role_uq ON kpi_scorecards (role_code) WHERE is_active AND role_code IS NOT NULL;

CREATE TABLE kpi_scorecard_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scorecard_id  uuid NOT NULL REFERENCES kpi_scorecards(id) ON DELETE CASCADE,
  kpi_id        uuid NOT NULL REFERENCES kpi_definitions(id),
  -- Phạm vi tính: SELF = việc do chính người đó thực hiện; TEAM / DEPARTMENT = kết quả chung (KPI quản lý)
  scope         varchar(12) NOT NULL DEFAULT 'SELF' CHECK (scope IN ('SELF','TEAM','DEPARTMENT')),
  target        numeric(20,4) NOT NULL CHECK (target >= 0),  -- chỉ tiêu theo THÁNG cho đơn vị COUNT / VND; giữ nguyên cho %, ngày, giờ, điểm
  weight        numeric(6,2) NOT NULL CHECK (weight > 0 AND weight <= 100),
  sort_order    int NOT NULL DEFAULT 0,
  UNIQUE (scorecard_id, kpi_id)
);

CREATE TABLE kpi_periods (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          varchar(30) NOT NULL UNIQUE,
  period_type   varchar(10) NOT NULL CHECK (period_type IN ('MONTH','QUARTER','YEAR','CUSTOM')),
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  status        varchar(12) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  calculated_at timestamptz,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  version       int NOT NULL DEFAULT 1,
  CHECK (end_date >= start_date)
);

-- Kết quả đánh giá của 1 đối tượng trong 1 kỳ theo 1 scorecard
CREATE TABLE kpi_evaluations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_id     uuid NOT NULL REFERENCES kpi_periods(id),
  scorecard_id  uuid NOT NULL REFERENCES kpi_scorecards(id),
  subject_type  varchar(12) NOT NULL CHECK (subject_type IN ('DEPARTMENT','TEAM','USER')),
  subject_id    uuid NOT NULL,                              -- users.id / teams.id / departments.id
  total_score   numeric(8,2),
  coverage_pct  numeric(6,2),                               -- tỷ trọng KPI có dữ liệu
  rating        varchar(40),
  status        varchar(12) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','RETURNED')),
  comment       text,
  submitted_by  uuid REFERENCES users(id),
  submitted_at  timestamptz,
  approved_by   uuid REFERENCES users(id),
  approved_at   timestamptz,
  version       int NOT NULL DEFAULT 1,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period_id, subject_type, subject_id)
);

CREATE TABLE kpi_results (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  evaluation_id uuid NOT NULL REFERENCES kpi_evaluations(id) ON DELETE CASCADE,
  kpi_id        uuid NOT NULL REFERENCES kpi_definitions(id),
  scope         varchar(12) NOT NULL,
  target        numeric(20,4) NOT NULL,
  weight        numeric(6,2) NOT NULL,
  auto_actual   numeric(20,4),                              -- giá trị hệ thống tính
  actual        numeric(20,4),                              -- giá trị dùng chấm điểm (= auto_actual trừ khi điều chỉnh / nhập tay)
  numerator     numeric(20,4),
  denominator   numeric(20,4),
  achievement_pct numeric(8,2),
  score         numeric(8,2),
  is_adjusted   boolean NOT NULL DEFAULT false,
  evidence      jsonb NOT NULL DEFAULT '[]'::jsonb,         -- truy xuất hồ sơ gốc: [{entity, id, code, value}]
  note          text,
  updated_by    uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       int NOT NULL DEFAULT 1,
  UNIQUE (evaluation_id, kpi_id)
);

CREATE TABLE kpi_result_adjustments (
  id            bigserial PRIMARY KEY,
  result_id     uuid NOT NULL REFERENCES kpi_results(id) ON DELETE CASCADE,
  old_actual    numeric(20,4),
  new_actual    numeric(20,4),
  reason        text NOT NULL,
  adjusted_by   uuid NOT NULL REFERENCES users(id),
  adjusted_at   timestamptz NOT NULL DEFAULT now()
);
