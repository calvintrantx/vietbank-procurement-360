-- Administration Studio - nền tảng cấu hình Low-code có quản trị (Configuration Governance) + Automation Engine.
-- Số 040 để tránh đụng số migration của các nhánh song song (Core 015+, AI Copilot 030).

-- 1. Hạng mục cấu hình (một Custom Field Set / một Automation Rule / một Workflow)
CREATE TABLE config_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          varchar(30)  NOT NULL CHECK (kind IN ('CUSTOM_FIELD_SET','AUTOMATION_RULE','WORKFLOW')),
  code          varchar(60)  NOT NULL,
  name          varchar(200) NOT NULL,
  description   text,
  entity        varchar(30),                    -- đối tượng áp dụng (CUSTOM_FIELD_SET: duy nhất 1 bộ / đối tượng)
  is_active     boolean NOT NULL DEFAULT true,  -- tắt khẩn cấp (vẫn giữ lịch sử phiên bản)
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, code)
);
CREATE UNIQUE INDEX config_items_fieldset_entity_uq ON config_items (entity) WHERE kind = 'CUSTOM_FIELD_SET';

-- 2. Phiên bản cấu hình: DRAFT -> IN_REVIEW -> REVIEWED -> PUBLISHED (hoặc REJECTED). Không xoá, không sửa sau khi trình.
CREATE TABLE config_versions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id          uuid NOT NULL REFERENCES config_items(id),
  version_no       int  NOT NULL,
  status           varchar(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','IN_REVIEW','REVIEWED','PUBLISHED','REJECTED','WITHDRAWN')),
  payload          jsonb NOT NULL,
  payload_hash     char(64) NOT NULL,
  change_note      text,
  validation       jsonb,                          -- kết quả kiểm tra lần cuối
  impact           jsonb,                          -- đánh giá ảnh hưởng lúc trình
  test_result      jsonb,                          -- lần chạy thử (sandbox) gần nhất
  effective_from   timestamptz,                    -- hiệu lực (có thể hẹn ngày)
  rollback_of      uuid REFERENCES config_versions(id),
  source           varchar(20) NOT NULL DEFAULT 'STUDIO' CHECK (source IN ('STUDIO','IMPORT','ROLLBACK','CLONE')),
  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  submitted_by     uuid REFERENCES users(id),
  submitted_at     timestamptz,
  reviewed_by      uuid REFERENCES users(id),
  reviewed_at      timestamptz,
  review_comment   text,
  approved_by      uuid REFERENCES users(id),
  approved_at      timestamptz,
  approve_comment  text,
  rejected_by      uuid REFERENCES users(id),
  rejected_at      timestamptz,
  reject_reason    text,
  UNIQUE (item_id, version_no),
  -- Maker-Checker 3 người: người soạn, người kiểm tra, người phê duyệt phải khác nhau
  CONSTRAINT config_reviewer_not_author CHECK (reviewed_by IS NULL OR reviewed_by <> submitted_by),
  CONSTRAINT config_approver_not_author CHECK (approved_by IS NULL OR approved_by <> submitted_by),
  CONSTRAINT config_approver_not_reviewer CHECK (approved_by IS NULL OR reviewed_by IS NULL OR approved_by <> reviewed_by),
  CONSTRAINT config_published_has_effective CHECK (status <> 'PUBLISHED' OR effective_from IS NOT NULL)
);
-- Mỗi hạng mục chỉ có 1 phiên bản đang soạn / đang duyệt
CREATE UNIQUE INDEX config_versions_open_uq ON config_versions (item_id) WHERE status IN ('DRAFT','IN_REVIEW','REVIEWED');
CREATE INDEX config_versions_active_idx ON config_versions (item_id, effective_from DESC, version_no DESC) WHERE status = 'PUBLISHED';

-- Phiên bản đã PUBLISHED là bất biến về nội dung
CREATE OR REPLACE FUNCTION config_versions_immutable() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'PUBLISHED' AND (NEW.payload IS DISTINCT FROM OLD.payload OR NEW.status <> 'PUBLISHED' OR NEW.effective_from IS DISTINCT FROM OLD.effective_from) THEN
    RAISE EXCEPTION 'Published configuration versions are immutable';
  END IF;
  IF OLD.status IN ('IN_REVIEW','REVIEWED') AND NEW.payload IS DISTINCT FROM OLD.payload THEN
    RAISE EXCEPTION 'Configuration under review cannot be edited';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER config_versions_immutable_trg BEFORE UPDATE ON config_versions FOR EACH ROW EXECUTE FUNCTION config_versions_immutable();
CREATE OR REPLACE FUNCTION config_versions_no_delete() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'Configuration versions cannot be deleted'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER config_versions_no_delete_trg BEFORE DELETE ON config_versions FOR EACH ROW EXECUTE FUNCTION config_versions_no_delete();

-- 3. Dữ liệu Custom Field theo bản ghi (jsonb, ghi kèm phiên bản cấu hình đã dùng để kiểm tra)
CREATE TABLE entity_custom_data (
  entity             varchar(30) NOT NULL,
  entity_id          uuid NOT NULL,
  data               jsonb NOT NULL DEFAULT '{}'::jsonb,
  config_version_id  uuid NOT NULL REFERENCES config_versions(id),
  version            int  NOT NULL DEFAULT 1,
  updated_by         uuid NOT NULL REFERENCES users(id),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity, entity_id)
);
CREATE INDEX entity_custom_data_gin ON entity_custom_data USING gin (data jsonb_path_ops);

-- 4. Domain events (Transactional Outbox) cho Automation Engine
CREATE TABLE domain_events (
  id            bigserial PRIMARY KEY,
  event         varchar(60) NOT NULL,
  entity        varchar(30),
  entity_id     uuid,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id      uuid REFERENCES users(id),
  confidential  boolean NOT NULL DEFAULT false,
  dedupe_key    varchar(300) NOT NULL UNIQUE,     -- chống phát trùng sự kiện
  status        varchar(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','DONE','PARTIAL','FAILED')),
  attempts      int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz
);
CREATE INDEX domain_events_pending_idx ON domain_events (next_attempt_at) WHERE status IN ('PENDING','PARTIAL');

-- 5. Lần chạy quy tắc: idempotency theo (phiên bản quy tắc, sự kiện)
CREATE TABLE automation_runs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_item_id     uuid NOT NULL REFERENCES config_items(id),
  rule_version_id  uuid NOT NULL REFERENCES config_versions(id),
  event_id         bigint NOT NULL REFERENCES domain_events(id),
  status           varchar(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SUCCEEDED','SKIPPED','RETRY','FAILED')),
  attempts         int NOT NULL DEFAULT 0,
  max_attempts     int NOT NULL DEFAULT 3,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  results          jsonb NOT NULL DEFAULT '[]'::jsonb,   -- kết quả từng hành động (để retry không làm lại hành động đã xong)
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  UNIQUE (rule_version_id, event_id)
);
CREATE INDEX automation_runs_status_idx ON automation_runs (status, next_attempt_at);
