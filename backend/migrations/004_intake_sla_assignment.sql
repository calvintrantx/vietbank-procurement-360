-- 004_intake_sla_assignment.sql
-- v0.2: Checklist hồ sơ đầu vào (động), quyết định tiếp nhận, SLA 15 mốc theo ngày làm việc (tạm dừng có phê duyệt),
-- lịch sử phân công / bàn giao (không reset SLA).

-- ---------- Checklist hồ sơ đầu vào ----------
CREATE TABLE checklist_templates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            varchar(40) NOT NULL UNIQUE,
  name_vi         varchar(200) NOT NULL,
  name_en         varchar(200) NOT NULL,
  purchase_type   varchar(30) REFERENCES purchase_types(code),   -- NULL = mọi loại
  category_id     uuid REFERENCES categories(id),                -- NULL = mọi ngành hàng (áp dụng cả ngành hàng con)
  min_amount_vnd  numeric(20,0) NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true
);

CREATE TABLE checklist_template_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id     uuid NOT NULL REFERENCES checklist_templates(id) ON DELETE CASCADE,
  sort_order      int NOT NULL DEFAULT 0,
  name_vi         varchar(300) NOT NULL,
  name_en         varchar(300) NOT NULL,
  requirement     varchar(15) NOT NULL CHECK (requirement IN ('MANDATORY','OPTIONAL','CONDITIONAL')),
  condition_note  varchar(500)
);

CREATE TABLE pr_checklist_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id             uuid NOT NULL REFERENCES purchase_requests(id),
  template_item_id  uuid REFERENCES checklist_template_items(id),
  sort_order        int NOT NULL DEFAULT 0,
  name              varchar(300) NOT NULL,
  requirement       varchar(15) NOT NULL CHECK (requirement IN ('MANDATORY','OPTIONAL','CONDITIONAL')),
  condition_note    varchar(500),
  status            varchar(20) NOT NULL DEFAULT 'MISSING'
                      CHECK (status IN ('MISSING','SUBMITTED','UNDER_REVIEW','ACCEPTED','NEED_REVISION','WAIVED','NOT_APPLICABLE')),
  document_id       uuid REFERENCES documents(id),
  note              text,
  updated_by        uuid REFERENCES users(id),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pr_id, template_item_id)
);
CREATE INDEX pr_checklist_items_pr_idx ON pr_checklist_items (pr_id);

CREATE TABLE pr_intake_decisions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id       uuid NOT NULL REFERENCES purchase_requests(id),
  decision    varchar(25) NOT NULL CHECK (decision IN ('ACCEPT','ACCEPT_WITH_CONDITIONS','RETURN','REJECT')),
  conditions  text,
  comment     text,
  missing_mandatory int NOT NULL DEFAULT 0,
  decided_by  uuid NOT NULL REFERENCES users(id),
  decided_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (decision <> 'ACCEPT_WITH_CONDITIONS' OR (conditions IS NOT NULL AND length(conditions) >= 5))
);
CREATE INDEX pr_intake_decisions_pr_idx ON pr_intake_decisions (pr_id, decided_at);

-- ---------- SLA: 15 mốc cấu hình được ----------
CREATE TABLE sla_milestones (
  code            varchar(30) PRIMARY KEY,
  seq             smallint NOT NULL UNIQUE,
  name_vi         varchar(200) NOT NULL,
  name_en         varchar(200) NOT NULL,
  committee_only  boolean NOT NULL DEFAULT false,      -- chỉ áp dụng khi phải trình HĐQLMS
  is_active       boolean NOT NULL DEFAULT true
);

-- Số ngày làm việc mục tiêu theo (loại mua sắm, mức ưu tiên). NULL = áp dụng chung. Quy tắc cụ thể nhất được dùng.
CREATE TABLE sla_rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_type   varchar(30) REFERENCES purchase_types(code),
  priority        varchar(10) CHECK (priority IS NULL OR priority IN ('critical','high','normal','low')),
  milestone_code  varchar(30) NOT NULL REFERENCES sla_milestones(code),
  target_days     smallint NOT NULL CHECK (target_days >= 0 AND target_days <= 365),
  is_active       boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX sla_rules_uq ON sla_rules (COALESCE(purchase_type, '*'), COALESCE(priority, '*'), milestone_code) WHERE is_active;

CREATE TABLE pr_sla_milestones (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id           uuid NOT NULL REFERENCES purchase_requests(id),
  milestone_code  varchar(30) NOT NULL REFERENCES sla_milestones(code),
  seq             smallint NOT NULL,
  target_days     smallint NOT NULL,
  planned_start   date,
  planned_end     date,
  actual_start    date,
  actual_end      date,
  status          varchar(15) NOT NULL DEFAULT 'NOT_STARTED' CHECK (status IN ('NOT_STARTED','IN_PROGRESS','DONE','SKIPPED')),
  owner_id        uuid REFERENCES users(id),            -- người phụ trách tại thời điểm hoàn thành (ghi nhận KPI theo giai đoạn)
  skip_reason     text,
  completed_by    uuid REFERENCES users(id),
  UNIQUE (pr_id, milestone_code),
  CHECK (actual_end IS NULL OR actual_start IS NULL OR actual_end >= actual_start)
);

-- Tạm dừng SLA: bắt buộc lý do, bên đang chờ, bằng chứng (tuỳ chọn) và phê duyệt của người khác người đề nghị
CREATE TABLE sla_pauses (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id                 uuid NOT NULL REFERENCES purchase_requests(id),
  milestone_code        varchar(30) NOT NULL REFERENCES sla_milestones(code),
  waiting_party         varchar(20) NOT NULL CHECK (waiting_party IN ('REQUESTOR','VENDOR','APPROVER','FINANCE','LEGAL','IT','BDA','OTHER')),
  reason                text NOT NULL CHECK (length(reason) >= 5),
  evidence_document_id  uuid REFERENCES documents(id),
  start_date            date NOT NULL,
  end_date              date,
  status                varchar(15) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  requested_by          uuid NOT NULL REFERENCES users(id),
  decided_by            uuid REFERENCES users(id),
  decided_at            timestamptz,
  decision_note         text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX sla_pauses_pr_idx ON sla_pauses (pr_id);

-- ---------- Lịch sử phân công / bàn giao ----------
CREATE TABLE assignment_history (
  id              bigserial PRIMARY KEY,
  entity          varchar(10) NOT NULL CHECK (entity IN ('pr','task')),
  entity_id       uuid NOT NULL,
  field           varchar(30) NOT NULL,                  -- pic_id, backup_pic_id, assignee_id...
  from_user_id    uuid REFERENCES users(id),
  to_user_id      uuid REFERENCES users(id),
  assignment_type varchar(15) NOT NULL CHECK (assignment_type IN ('INITIAL','PERMANENT','TEMPORARY','LEAVE_COVER')),
  valid_until     date,                                  -- TEMPORARY / LEAVE_COVER: ngày trả lại
  reason          text,
  handover_id     uuid,
  changed_by      uuid NOT NULL REFERENCES users(id),
  changed_at      timestamptz NOT NULL DEFAULT now(),
  reverted_at     timestamptz
);
CREATE INDEX assignment_history_entity_idx ON assignment_history (entity, entity_id);

CREATE TABLE handovers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_user_id    uuid NOT NULL REFERENCES users(id),
  to_user_id      uuid NOT NULL REFERENCES users(id),
  assignment_type varchar(15) NOT NULL CHECK (assignment_type IN ('PERMANENT','TEMPORARY','LEAVE_COVER')),
  valid_until     date,
  reason          text NOT NULL,
  checklist       jsonb NOT NULL DEFAULT '[]'::jsonb,     -- [{item, done}]
  pr_count        int NOT NULL DEFAULT 0,
  task_count      int NOT NULL DEFAULT 0,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  CHECK (from_user_id <> to_user_id),
  CHECK (assignment_type = 'PERMANENT' OR valid_until IS NOT NULL)
);
