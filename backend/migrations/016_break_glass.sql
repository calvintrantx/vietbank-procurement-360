-- D-22 (REQ-SE-007): truy cập hồ sơ mật kiểu break-glass của SUPER_ADMIN.
-- SUPER_ADMIN không còn mặc nhiên đọc được hồ sơ mật; phải nhập lý do, có thời hạn, và mỗi lần được ghi audit + báo Auditor.
CREATE TABLE break_glass_access (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES users(id),
  entity      varchar(20) NOT NULL CHECK (entity IN ('pr', 'ttms', 'contract')),
  entity_id   uuid        NOT NULL,
  reason      text        NOT NULL CHECK (length(btrim(reason)) >= 20),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  ip          varchar(64)
);
CREATE INDEX break_glass_lookup_idx ON break_glass_access (user_id, entity, entity_id, expires_at);
CREATE INDEX break_glass_time_idx ON break_glass_access (granted_at DESC);

-- Bỏ quyền đọc hồ sơ mật mặc nhiên của SUPER_ADMIN trên CSDL đã triển khai (catalog.ts đã bỏ cho CSDL mới).
DELETE FROM role_permissions
 WHERE permission_code = 'pr.read_confidential'
   AND role_id = (SELECT id FROM roles WHERE code = 'SUPER_ADMIN');
