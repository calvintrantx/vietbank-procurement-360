-- 006: Notification & Email Engine
-- Hộp thư gửi (muasam@ / hoidongquanlymuasam@), mẫu email có phiên bản (Việt/Anh), quy tắc theo sự kiện,
-- hàng đợi email (retry, chống trùng, trạng thái gửi), thông báo trong ứng dụng.
-- Mật khẩu / thông tin đăng nhập máy chủ thư KHÔNG lưu ở đây: lấy từ biến môi trường của bộ chuyển thư (transport).

CREATE TABLE email_senders (
  key           varchar(30) PRIMARY KEY,                    -- PROCUREMENT / COMMITTEE / SYSTEM
  address       varchar(200) NOT NULL,
  display_name  varchar(200) NOT NULL,
  send_permission varchar(60) NOT NULL,                     -- quyền cần có để duyệt & gửi từ hộp thư này (Send As)
  is_active     boolean NOT NULL DEFAULT true,
  updated_by    uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Mỗi lần sửa tạo 1 phiên bản mới (Version Control); quy tắc dùng phiên bản mới nhất đang hoạt động.
CREATE TABLE email_templates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          varchar(60) NOT NULL,
  locale        varchar(2) NOT NULL CHECK (locale IN ('vi','en')),
  version       int NOT NULL CHECK (version > 0),
  subject       varchar(300) NOT NULL,
  body_html     text NOT NULL,
  is_active     boolean NOT NULL DEFAULT true,
  change_note   varchar(500),
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, locale, version)
);

CREATE TABLE notification_rules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          varchar(60) NOT NULL UNIQUE,
  event         varchar(60) NOT NULL,
  name          varchar(200) NOT NULL,
  is_active     boolean NOT NULL DEFAULT true,
  send_email    boolean NOT NULL DEFAULT true,
  send_in_app   boolean NOT NULL DEFAULT true,
  send_mode     varchar(10) NOT NULL DEFAULT 'AUTO' CHECK (send_mode IN ('AUTO','REVIEW','MANUAL')),
  sender_key    varchar(30) NOT NULL REFERENCES email_senders(key),
  template_code varchar(60) NOT NULL,
  recipients    jsonb NOT NULL DEFAULT '{"to":[],"cc":[],"bcc":[]}'::jsonb,
  include_link  boolean NOT NULL DEFAULT true,               -- Secure link tới hồ sơ (người nhận phải đăng nhập + có quyền)
  remind_after_hours   int CHECK (remind_after_hours IS NULL OR remind_after_hours > 0),
  escalate_after_hours int CHECK (escalate_after_hours IS NULL OR escalate_after_hours > 0),
  escalate_to   jsonb,                                       -- danh sách người nhận khi leo thang
  version       int NOT NULL DEFAULT 1,
  updated_by    uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notification_rules_event_idx ON notification_rules (event) WHERE is_active;

CREATE TABLE email_outbox (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_code     varchar(60),
  event         varchar(60) NOT NULL,
  entity        varchar(30),
  entity_id     uuid,
  sender_key    varchar(30) NOT NULL REFERENCES email_senders(key),
  from_address  varchar(200) NOT NULL,
  to_addresses  text[] NOT NULL,
  cc_addresses  text[] NOT NULL DEFAULT '{}',
  bcc_addresses text[] NOT NULL DEFAULT '{}',
  recipient_user_ids uuid[] NOT NULL DEFAULT '{}',
  locale        varchar(2) NOT NULL DEFAULT 'vi',
  template_code varchar(60),
  template_version int,
  subject       varchar(300) NOT NULL,
  body_html     text NOT NULL,
  status        varchar(20) NOT NULL CHECK (status IN ('PENDING_REVIEW','QUEUED','SENT','FAILED','CANCELLED')),
  attempts      int NOT NULL DEFAULT 0,
  max_attempts  int NOT NULL DEFAULT 5,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error    text,
  provider      varchar(30),
  provider_message_id varchar(200),
  dedupe_key    varchar(300) UNIQUE,
  resend_of     uuid REFERENCES email_outbox(id),
  created_by    uuid REFERENCES users(id),                   -- NULL = hệ thống tự tạo theo quy tắc
  reviewed_by   uuid REFERENCES users(id),
  reviewed_at   timestamptz,
  sent_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       int NOT NULL DEFAULT 1,
  CHECK (cardinality(to_addresses) > 0)
);
CREATE INDEX email_outbox_queue_idx ON email_outbox (next_attempt_at) WHERE status = 'QUEUED';
CREATE INDEX email_outbox_entity_idx ON email_outbox (entity, entity_id);

CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id),
  event         varchar(60) NOT NULL,
  rule_code     varchar(60),
  title         varchar(300) NOT NULL,
  body          text,
  entity        varchar(30),
  entity_id     uuid,
  link          varchar(300),
  dedupe_key    varchar(300) NOT NULL,
  read_at       timestamptz,
  task_id       uuid REFERENCES tasks(id),                   -- Task được tạo từ thông báo
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, dedupe_key)
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;
