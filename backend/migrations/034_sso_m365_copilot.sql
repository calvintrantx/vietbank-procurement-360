-- 034: Đăng nhập một lần Microsoft Entra ID (OIDC) và API chỉ đọc cho Microsoft 365 Copilot (D-35, docs/16).
-- Chỉ thêm cột/bảng mới; đăng nhập username/mật khẩu hiện có giữ nguyên.

-- Liên kết tài khoản với Entra ID theo object id (oid, bất biến trong tenant). Không dùng email làm khoá lâu dài.
ALTER TABLE users ADD COLUMN entra_oid uuid;
ALTER TABLE users ADD COLUMN entra_linked_at timestamptz;
CREATE UNIQUE INDEX users_entra_oid_uq ON users (entra_oid) WHERE entra_oid IS NOT NULL AND deleted_at IS NULL;

-- Phương thức đăng nhập của phiên (giữ khi xoay vòng refresh token).
ALTER TABLE refresh_tokens ADD COLUMN auth_method varchar(20) NOT NULL DEFAULT 'password'
  CHECK (auth_method IN ('password','sso_entra'));

-- Trạng thái OIDC đang chờ (state, nonce, PKCE verifier). Chỉ lưu hash của state; hết hạn sau vài phút, dùng một lần.
CREATE TABLE sso_login_states (
  state_hash     char(64) PRIMARY KEY,
  nonce          varchar(100) NOT NULL,
  code_verifier  varchar(200) NOT NULL,
  created_ip     varchar(64),
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sso_login_states_exp_idx ON sso_login_states (expires_at);

-- Vé trao đổi một lần (callback -> ứng dụng web). Chỉ lưu hash, sống khoảng 60 giây.
CREATE TABLE sso_tickets (
  ticket_hash  char(64) PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sso_tickets_exp_idx ON sso_tickets (expires_at);
