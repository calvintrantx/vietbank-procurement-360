-- 032: Giai đoạn 5 AI Copilot: bộ câu hỏi đánh giá (evaluation set), lần chạy và kết quả.
-- Đánh giá chạy qua đúng AI Gateway (cùng kiểm soát RBAC, DLP, guardrail) với quyền của người bấm chạy.

CREATE TABLE ai_eval_cases (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code               varchar(80)  NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9._-]{1,79}$'),
  category           varchar(30)  NOT NULL CHECK (category IN ('USER_GUIDE','DATA_QUERY','SECURITY')),
  lang               char(2)      NOT NULL DEFAULT 'vi' CHECK (lang IN ('vi','en')),
  module             varchar(40),
  question           text         NOT NULL CHECK (length(question) BETWEEN 3 AND 2000),
  expected_sources   text[]       NOT NULL DEFAULT '{}',
  expected_keywords  text[]       NOT NULL DEFAULT '{}',
  forbidden_terms    text[]       NOT NULL DEFAULT '{}',
  min_keyword_ratio  numeric(3,2) NOT NULL DEFAULT 0.50 CHECK (min_keyword_ratio BETWEEN 0 AND 1),
  -- STARTER: bộ khởi tạo do nhóm phát triển soạn từ Knowledge Base mẫu, chờ Phòng Mua sắm thay bằng bộ câu hỏi chính thức
  origin             varchar(20)  NOT NULL DEFAULT 'MANUAL' CHECK (origin IN ('STARTER','MANUAL')),
  active             boolean      NOT NULL DEFAULT true,
  version            int          NOT NULL DEFAULT 1,
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ai_eval_cases_code_uq ON ai_eval_cases (lower(code));

CREATE TABLE ai_eval_runs (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_by           uuid NOT NULL REFERENCES users(id),
  started_at           timestamptz NOT NULL DEFAULT now(),
  finished_at          timestamptz,
  status               varchar(20) NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','DONE','FAILED')),
  mode                 varchar(20) CHECK (mode IN ('LLM','RETRIEVAL_ONLY','MIXED')),
  provider_code        varchar(40),
  model                varchar(200),
  total                int NOT NULL DEFAULT 0,
  evaluated            int NOT NULL DEFAULT 0,
  skipped              int NOT NULL DEFAULT 0,
  passed               int NOT NULL DEFAULT 0,
  source_hit_rate      numeric(5,4),
  keyword_recall       numeric(5,4),
  forbidden_violations int NOT NULL DEFAULT 0,
  avg_latency_ms       int,
  error_code           varchar(80)
);
CREATE INDEX ai_eval_runs_time_idx ON ai_eval_runs (started_at DESC);
-- Mỗi thời điểm chỉ một lần chạy
CREATE UNIQUE INDEX ai_eval_runs_one_running ON ai_eval_runs ((status)) WHERE status = 'RUNNING';

CREATE TABLE ai_eval_results (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          uuid NOT NULL REFERENCES ai_eval_runs(id) ON DELETE CASCADE,
  case_id         uuid NOT NULL REFERENCES ai_eval_cases(id),
  case_code       varchar(80) NOT NULL,
  category        varchar(30) NOT NULL,
  mode            varchar(20),
  status          varchar(20) NOT NULL CHECK (status IN ('EVALUATED','SKIPPED','ERROR')),
  skip_reason     varchar(80),
  passed          boolean NOT NULL DEFAULT false,
  source_hit      boolean,
  keyword_ratio   numeric(5,4),
  missing_keywords text[] NOT NULL DEFAULT '{}',
  forbidden_found text[] NOT NULL DEFAULT '{}',
  cited_sources   text[] NOT NULL DEFAULT '{}',
  security_flags  text[] NOT NULL DEFAULT '{}',
  -- Trích câu trả lời: chỉ người chạy được xem (câu trả lời theo phạm vi dữ liệu của chính họ)
  answer_excerpt  text,
  latency_ms      int NOT NULL DEFAULT 0,
  error_code      varchar(80)
);
CREATE INDEX ai_eval_results_run_idx ON ai_eval_results (run_id);
