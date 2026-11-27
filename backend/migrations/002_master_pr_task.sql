-- 002_master_pr_task.sql
-- Master data, Purchase Request (PR/TTNS), approval matrix, Task/Subtask, deadline history.

-- ---------- Master data ----------
CREATE TABLE currencies (
  code         char(3) PRIMARY KEY,
  name         varchar(100) NOT NULL,
  decimals     smallint NOT NULL DEFAULT 2 CHECK (decimals BETWEEN 0 AND 4),
  rate_to_vnd  numeric(20,6) NOT NULL CHECK (rate_to_vnd > 0),
  is_base      boolean NOT NULL DEFAULT false,
  is_active    boolean NOT NULL DEFAULT true,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(30)  NOT NULL UNIQUE,
  name_vi     varchar(200) NOT NULL,
  name_en     varchar(200) NOT NULL,
  parent_id   uuid REFERENCES categories(id),
  is_active   boolean NOT NULL DEFAULT true
);

CREATE TABLE projects (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(30)  NOT NULL UNIQUE,
  name        varchar(200) NOT NULL,
  is_active   boolean NOT NULL DEFAULT true
);

CREATE TABLE holidays (
  holiday_date  date PRIMARY KEY,
  name_vi       varchar(200) NOT NULL,
  name_en       varchar(200) NOT NULL
);

-- ---------- Purchase Request ----------
CREATE TABLE pr_code_counters (
  year      int PRIMARY KEY,
  last_no   int NOT NULL DEFAULT 0
);

CREATE TABLE purchase_requests (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  varchar(30)  NOT NULL UNIQUE,
  title                 varchar(300) NOT NULL,
  description           text,
  pr_type               varchar(20)  NOT NULL CHECK (pr_type IN ('goods','services','it','construction','other')),
  expense_type          varchar(10)  NOT NULL CHECK (expense_type IN ('CAPEX','OPEX')),
  priority              varchar(10)  NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
  project_id            uuid REFERENCES projects(id),
  department_id         uuid NOT NULL REFERENCES departments(id),   -- đơn vị yêu cầu
  category_id           uuid REFERENCES categories(id),
  budget_amount         numeric(20,2) NOT NULL DEFAULT 0 CHECK (budget_amount >= 0),
  currency              char(3) NOT NULL REFERENCES currencies(code),
  fx_rate_to_vnd        numeric(20,6) NOT NULL,                        -- tỷ giá chốt tại thời điểm lưu
  budget_amount_vnd     numeric(20,0) NOT NULL DEFAULT 0,
  status                varchar(20)  NOT NULL DEFAULT 'DRAFT',
  held_from_status      varchar(20),
  stage_entered_at      timestamptz NOT NULL DEFAULT now(),
  received_date         date,                                          -- ngày nhận PR/TTNS
  deadline              date,
  progress              smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  delay_reason          text,
  delay_responsibility  varchar(20) CHECK (delay_responsibility IN ('procurement','requestor','bda','it','finance','approval','vendor','other')),
  is_confidential       boolean NOT NULL DEFAULT false,
  requester_id          uuid REFERENCES users(id),
  pic_id                uuid REFERENCES users(id),
  backup_pic_id         uuid REFERENCES users(id),
  created_by            uuid NOT NULL REFERENCES users(id),
  updated_by            uuid REFERENCES users(id),
  submitted_at          timestamptz,
  closed_at             timestamptz,
  cancel_reason         text,
  version               int NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at            timestamptz,
  deleted_by            uuid REFERENCES users(id),
  CONSTRAINT pr_status_chk CHECK (status IN ('DRAFT','SUBMITTED','RFQ','QUOTATION','EVALUATION','NEGOTIATION','APPROVAL',
                                             'CONTRACTING','DELIVERY','ACCEPTANCE','PAYMENT','CLOSED','ON_HOLD','CANCELLED'))
);
CREATE INDEX pr_status_idx     ON purchase_requests (status) WHERE deleted_at IS NULL;
CREATE INDEX pr_pic_idx        ON purchase_requests (pic_id);
CREATE INDEX pr_department_idx ON purchase_requests (department_id);
CREATE INDEX pr_deadline_idx   ON purchase_requests (deadline);

CREATE TABLE pr_status_history (
  id           bigserial PRIMARY KEY,
  pr_id        uuid NOT NULL REFERENCES purchase_requests(id),
  from_status  varchar(20),
  to_status    varchar(20) NOT NULL,
  action       varchar(30) NOT NULL,
  comment      text,
  actor_id     uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pr_status_history_pr_idx ON pr_status_history (pr_id);

-- Approval Matrix: theo loại PR (NULL = mọi loại) và khoảng giá trị (VND).
CREATE TABLE approval_matrix (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_type             varchar(20),
  min_amount_vnd      numeric(20,0) NOT NULL DEFAULT 0,
  max_amount_vnd      numeric(20,0),                 -- NULL = không giới hạn (exclusive upper bound)
  step_no             smallint NOT NULL CHECK (step_no > 0),
  required_role_code  varchar(40) NOT NULL REFERENCES roles(code),
  is_active           boolean NOT NULL DEFAULT true,
  UNIQUE (pr_type, min_amount_vnd, step_no)
);

CREATE TABLE pr_approvals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pr_id               uuid NOT NULL REFERENCES purchase_requests(id),
  round_no            int NOT NULL,
  step_no             smallint NOT NULL,
  required_role_code  varchar(40) NOT NULL,
  status              varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','superseded')),
  approver_id         uuid REFERENCES users(id),
  comment             text,
  decided_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pr_id, round_no, step_no)
);

-- ---------- Tasks ----------
CREATE TABLE task_code_counters (
  year      int PRIMARY KEY,
  last_no   int NOT NULL DEFAULT 0
);

CREATE TABLE tasks (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                varchar(30) NOT NULL UNIQUE,
  pr_id               uuid REFERENCES purchase_requests(id),
  parent_task_id      uuid REFERENCES tasks(id),
  title               varchar(300) NOT NULL,
  description         text,
  status              varchar(20) NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','done','cancelled')),
  priority            varchar(10) NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
  assignee_id         uuid REFERENCES users(id),
  backup_assignee_id  uuid REFERENCES users(id),
  assigned_by         uuid REFERENCES users(id),
  assigned_date       date NOT NULL DEFAULT CURRENT_DATE,
  deadline            date,
  completed_date      date,
  progress            smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  created_by          uuid NOT NULL REFERENCES users(id),
  updated_by          uuid REFERENCES users(id),
  version             int NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  deleted_by          uuid REFERENCES users(id),
  CONSTRAINT task_not_self_parent CHECK (parent_task_id IS NULL OR parent_task_id <> id)
);
CREATE INDEX tasks_assignee_idx ON tasks (assignee_id) WHERE deleted_at IS NULL;
CREATE INDEX tasks_pr_idx       ON tasks (pr_id);
CREATE INDEX tasks_parent_idx   ON tasks (parent_task_id);

CREATE TABLE task_checklist_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  content     varchar(500) NOT NULL,
  is_done     boolean NOT NULL DEFAULT false,
  sort_order  int NOT NULL DEFAULT 0,
  done_by     uuid REFERENCES users(id),
  done_at     timestamptz
);

CREATE TABLE task_comments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author_id   uuid NOT NULL REFERENCES users(id),
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Lịch sử thay đổi deadline (PR & Task) - bắt buộc có lý do.
CREATE TABLE deadline_changes (
  id            bigserial PRIMARY KEY,
  entity        varchar(20) NOT NULL CHECK (entity IN ('pr','task')),
  entity_id     uuid NOT NULL,
  old_deadline  date,
  new_deadline  date,
  reason        text NOT NULL,
  changed_by    uuid NOT NULL REFERENCES users(id),
  changed_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deadline_changes_entity_idx ON deadline_changes (entity, entity_id);
