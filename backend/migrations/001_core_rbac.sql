-- 001_core_rbac.sql
-- VIETBANK PROCUREMENT 360 - Core: organisation, users, RBAC, sessions, audit trail.
-- Mọi bảng nghiệp vụ dùng UUID, timestamptz, soft delete (deleted_at).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------- Organisation ----------
CREATE TABLE departments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(30)  NOT NULL UNIQUE,
  name_vi     varchar(200) NOT NULL,
  name_en     varchar(200) NOT NULL,
  is_active   boolean      NOT NULL DEFAULT true,
  created_at  timestamptz  NOT NULL DEFAULT now()
);

CREATE TABLE teams (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           varchar(30)  NOT NULL UNIQUE,
  name_vi        varchar(200) NOT NULL,
  name_en        varchar(200) NOT NULL,
  department_id  uuid NOT NULL REFERENCES departments(id),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username              varchar(60)  NOT NULL,
  email                 varchar(200) NOT NULL,
  full_name             varchar(200) NOT NULL,
  title                 varchar(200),
  password_hash         text         NOT NULL,
  department_id         uuid REFERENCES departments(id),
  team_id               uuid REFERENCES teams(id),
  manager_id            uuid REFERENCES users(id),
  status                varchar(20)  NOT NULL DEFAULT 'active' CHECK (status IN ('active','locked','disabled')),
  failed_login_count    int          NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  must_change_password  boolean      NOT NULL DEFAULT false,
  mfa_enabled           boolean      NOT NULL DEFAULT false,
  mfa_secret            text,
  preferred_language    varchar(5)   NOT NULL DEFAULT 'vi' CHECK (preferred_language IN ('vi','en')),
  last_login_at         timestamptz,
  created_at            timestamptz  NOT NULL DEFAULT now(),
  updated_at            timestamptz  NOT NULL DEFAULT now(),
  deleted_at            timestamptz
);
CREATE UNIQUE INDEX users_username_uq ON users (lower(username)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX users_email_uq    ON users (lower(email))    WHERE deleted_at IS NULL;
CREATE INDEX users_team_idx ON users (team_id);

ALTER TABLE teams ADD COLUMN lead_user_id uuid REFERENCES users(id);

-- ---------- RBAC ----------
CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(40)  NOT NULL UNIQUE,
  name_vi     varchar(200) NOT NULL,
  name_en     varchar(200) NOT NULL,
  description text,
  is_system   boolean      NOT NULL DEFAULT true,
  created_at  timestamptz  NOT NULL DEFAULT now()
);

CREATE TABLE permissions (
  code        varchar(60) PRIMARY KEY,           -- vd: pr.read, pr.approve
  module      varchar(40) NOT NULL,
  action      varchar(40) NOT NULL,
  description text
);

-- scope: own | team | department | all | granted
CREATE TABLE role_permissions (
  role_id          uuid        NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code  varchar(60) NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  scope            varchar(20) NOT NULL DEFAULT 'own' CHECK (scope IN ('own','team','department','all','granted')),
  PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE user_roles (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id     uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  granted_by  uuid REFERENCES users(id),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);

-- Quyền theo hồ sơ (record-level), vd. Guest chỉ xem PR được cấp.
CREATE TABLE record_grants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity      varchar(40) NOT NULL,
  entity_id   uuid        NOT NULL,
  user_id     uuid        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access      varchar(20) NOT NULL DEFAULT 'read' CHECK (access IN ('read')),
  granted_by  uuid REFERENCES users(id),
  expires_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity, entity_id, user_id)
);

-- ---------- Sessions ----------
CREATE TABLE refresh_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id    uuid NOT NULL,
  token_hash   char(64) NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  replaced_by  uuid,
  created_ip   varchar(64),
  user_agent   varchar(300),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);

-- ---------- Audit trail (append-only, hash chain) ----------
CREATE TABLE audit_logs (
  id              bigserial PRIMARY KEY,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  actor_id        uuid,
  actor_username  varchar(60),
  action          varchar(60)  NOT NULL,
  entity          varchar(40)  NOT NULL,
  entity_id       varchar(64),
  before_data     jsonb,
  after_data      jsonb,
  ip              varchar(64),
  user_agent      varchar(300),
  request_id      varchar(64),
  prev_hash       char(64) NOT NULL,
  hash            char(64) NOT NULL UNIQUE
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity, entity_id);
CREATE INDEX audit_logs_actor_idx  ON audit_logs (actor_id);

CREATE OR REPLACE FUNCTION audit_logs_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% blocked)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_block_mutation();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_block_mutation();
