-- 030: AI Copilot (module tách biệt, tuỳ chọn). Không sửa bảng nghiệp vụ lõi; chỉ tham chiếu users.
-- Đánh số 030 để không trùng dải số migration của luồng phát triển Core Procurement (013+).
-- Mặc định AI TẮT. Không lưu API key trong DB: chỉ lưu TÊN biến môi trường chứa key (AI_*).

-- Cấu hình chung (1 dòng duy nhất)
CREATE TABLE ai_settings (
  id                  smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled             boolean     NOT NULL DEFAULT false,
  active_provider_id  uuid,
  fallback_provider_id uuid,
  features            jsonb       NOT NULL DEFAULT '{}'::jsonb,
  allowed_modules     text[]      NOT NULL DEFAULT '{}',
  allowed_roles       text[]      NOT NULL DEFAULT '{}',
  quotas              jsonb       NOT NULL DEFAULT '{}'::jsonb,
  retention_days      int         NOT NULL DEFAULT 180 CHECK (retention_days BETWEEN 1 AND 3650),
  version             int         NOT NULL DEFAULT 1,
  updated_by          uuid REFERENCES users(id),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
-- Mặc định: AI tắt (enabled=false); khi Admin bật, chỉ có Hướng dẫn sử dụng (Knowledge Base) được bật sẵn.
INSERT INTO ai_settings (id, features) VALUES (1, '{"USER_GUIDE": true}'::jsonb);

-- AI Provider (provider-independent gateway). Bật dùng phải qua phê duyệt Maker-Checker.
CREATE TABLE ai_providers (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  varchar(40)  NOT NULL,
  name                  varchar(200) NOT NULL,
  kind                  varchar(30)  NOT NULL CHECK (kind IN ('openai_compatible','azure_openai','anthropic','gemini')),
  hosting               varchar(20)  NOT NULL CHECK (hosting IN ('external','private_cloud','on_premise')),
  endpoint              varchar(500) NOT NULL,
  model                 varchar(200) NOT NULL,
  api_version           varchar(40),
  api_key_env           varchar(100) CHECK (api_key_env IS NULL OR api_key_env ~ '^AI_[A-Z0-9_]{2,60}$'),
  max_data_class        varchar(20)  NOT NULL DEFAULT 'PUBLIC' CHECK (max_data_class IN ('PUBLIC','INTERNAL','CONFIDENTIAL','RESTRICTED')),
  no_training_confirmed boolean      NOT NULL DEFAULT false,
  security_approval_ref varchar(200),
  price_input_per_1k    numeric(18,6) CHECK (price_input_per_1k IS NULL OR price_input_per_1k >= 0),
  price_output_per_1k   numeric(18,6) CHECK (price_output_per_1k IS NULL OR price_output_per_1k >= 0),
  price_currency        char(3)      NOT NULL DEFAULT 'USD',
  timeout_ms            int          NOT NULL DEFAULT 30000 CHECK (timeout_ms BETWEEN 1000 AND 120000),
  max_output_tokens     int          NOT NULL DEFAULT 1500 CHECK (max_output_tokens BETWEEN 64 AND 16000),
  status                varchar(20)  NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','REJECTED','DISABLED')),
  submitted_by          uuid REFERENCES users(id),
  submitted_at          timestamptz,
  decided_by            uuid REFERENCES users(id),
  decided_at            timestamptz,
  decision_note         text,
  version               int          NOT NULL DEFAULT 1,
  created_by            uuid NOT NULL REFERENCES users(id),
  created_at            timestamptz  NOT NULL DEFAULT now(),
  updated_at            timestamptz  NOT NULL DEFAULT now(),
  deleted_at            timestamptz
);
CREATE UNIQUE INDEX ai_providers_code_uq ON ai_providers (lower(code)) WHERE deleted_at IS NULL;
ALTER TABLE ai_settings ADD CONSTRAINT ai_settings_active_fk FOREIGN KEY (active_provider_id) REFERENCES ai_providers(id);
ALTER TABLE ai_settings ADD CONSTRAINT ai_settings_fallback_fk FOREIGN KEY (fallback_provider_id) REFERENCES ai_providers(id);

-- Knowledge Base: bài viết + phiên bản có ngày hiệu lực; xuất bản theo Maker-Checker.
CREATE TABLE ai_kb_articles (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           varchar(80)  NOT NULL,
  category       varchar(30)  NOT NULL CHECK (category IN ('USER_GUIDE','FAQ','SOP','BUSINESS_RULE','SYSTEM_DOC','GLOSSARY')),
  module         varchar(40)  NOT NULL DEFAULT 'general',
  lang           char(2)      NOT NULL DEFAULT 'vi' CHECK (lang IN ('vi','en')),
  classification varchar(20)  NOT NULL DEFAULT 'INTERNAL' CHECK (classification IN ('PUBLIC','INTERNAL','CONFIDENTIAL','RESTRICTED')),
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz  NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE UNIQUE INDEX ai_kb_articles_code_uq ON ai_kb_articles (lower(code)) WHERE deleted_at IS NULL;

CREATE TABLE ai_kb_versions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id     uuid NOT NULL REFERENCES ai_kb_articles(id),
  version_no     int  NOT NULL,
  title          varchar(300) NOT NULL,
  body           text NOT NULL CHECK (length(body) <= 50000),
  tags           text[] NOT NULL DEFAULT '{}',
  route          varchar(200),
  source_ref     varchar(300),
  effective_from date NOT NULL,
  effective_to   date,
  status         varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','RETIRED')),
  change_note    varchar(1000),
  search_text    text NOT NULL,
  search_tsv     tsvector GENERATED ALWAYS AS (to_tsvector('simple', search_text)) STORED,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_by   uuid REFERENCES users(id),
  published_at   timestamptz,
  UNIQUE (article_id, version_no),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX ai_kb_versions_tsv_idx ON ai_kb_versions USING gin (search_tsv);
CREATE INDEX ai_kb_versions_pub_idx ON ai_kb_versions (article_id, status, effective_from);

-- Mẫu prompt có phiên bản (phần quy tắc an toàn cố định nằm trong mã nguồn, không sửa qua mẫu)
CREATE TABLE ai_prompt_templates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         varchar(60) NOT NULL,
  version_no   int NOT NULL,
  content      text NOT NULL CHECK (length(content) <= 20000),
  status       varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','RETIRED')),
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  activated_by uuid REFERENCES users(id),
  activated_at timestamptz,
  UNIQUE (code, version_no)
);
CREATE UNIQUE INDEX ai_prompt_active_uq ON ai_prompt_templates (code) WHERE status = 'ACTIVE';

-- Hội thoại (chỉ chủ sở hữu xem được; có hạn lưu trữ)
CREATE TABLE ai_conversations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  title       varchar(200) NOT NULL,
  module      varchar(40),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  deleted_at  timestamptz
);
CREATE INDEX ai_conversations_user_idx ON ai_conversations (user_id, updated_at DESC) WHERE deleted_at IS NULL;

CREATE TABLE ai_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role            varchar(20) NOT NULL CHECK (role IN ('user','assistant')),
  content         text NOT NULL,
  citations       jsonb NOT NULL DEFAULT '[]'::jsonb,
  cards           jsonb NOT NULL DEFAULT '[]'::jsonb,
  links           jsonb NOT NULL DEFAULT '[]'::jsonb,
  request_id      uuid,
  feedback        smallint CHECK (feedback IN (-1, 1)),
  feedback_note   varchar(1000),
  feedback_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_messages_conv_idx ON ai_messages (conversation_id, created_at);

-- Nhật ký sử dụng AI (metadata, không chứa nội dung): phục vụ quota, chi phí, giám sát, kiểm toán.
CREATE TABLE ai_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  user_id        uuid NOT NULL REFERENCES users(id),
  roles          text[] NOT NULL DEFAULT '{}',
  department_id  uuid,
  module         varchar(40),
  feature        varchar(40) NOT NULL,
  conversation_id uuid,
  provider_id    uuid,
  provider_code  varchar(40),
  model          varchar(200),
  mode           varchar(20) NOT NULL CHECK (mode IN ('LLM','RETRIEVAL_ONLY','NONE')),
  status         varchar(20) NOT NULL CHECK (status IN ('OK','FALLBACK','BLOCKED','ERROR','QUOTA','DISABLED')),
  block_reason   varchar(80),
  input_tokens   int NOT NULL DEFAULT 0,
  output_tokens  int NOT NULL DEFAULT 0,
  cost           numeric(18,6),
  cost_currency  char(3),
  latency_ms     int NOT NULL DEFAULT 0,
  tool_calls     text[] NOT NULL DEFAULT '{}',
  security_flags text[] NOT NULL DEFAULT '{}',
  withheld_count int NOT NULL DEFAULT 0,
  error_code     varchar(80)
);
CREATE INDEX ai_requests_user_day_idx ON ai_requests (user_id, occurred_at);
CREATE INDEX ai_requests_time_idx ON ai_requests (occurred_at);

-- Nhật ký sử dụng chỉ ghi thêm: không cho sửa (xoá chỉ dùng cho chính sách lưu trữ).
CREATE FUNCTION ai_requests_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'ai_requests is append-only'; END $$;
CREATE TRIGGER ai_requests_no_update BEFORE UPDATE ON ai_requests FOR EACH ROW EXECUTE FUNCTION ai_requests_no_update();
