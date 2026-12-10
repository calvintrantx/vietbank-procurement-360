-- AI Agent Lớp 1: "Việc cần chú ý" và tóm tắt hằng ngày (docs/superpowers/specs/2026-12-10-attention-digest-design.md).
-- attention_digests: mỗi người tối đa 1 tóm tắt / ngày (khoá chính chống trùng khi chạy lại hoặc nhiều instance API, DEF-005).
-- attention_prefs: người dùng tự tắt / bật tóm tắt mỗi sáng (mặc định bật khi chưa có dòng).
CREATE TABLE attention_digests (
  user_id     uuid NOT NULL REFERENCES users(id),
  digest_date date NOT NULL,
  counts      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, digest_date)
);

CREATE TABLE attention_prefs (
  user_id        uuid PRIMARY KEY REFERENCES users(id),
  digest_enabled boolean NOT NULL DEFAULT true,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Menu 01 > Việc cần chú ý (mọi người đã đăng nhập; dữ liệu tự lọc theo quyền đọc của từng module).
INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, availability, planned_phase)
VALUES ('M01_ATTENTION', 'M01_OVERVIEW', 'Việc cần chú ý', 'Needs attention', 'pending_actions', '/attention', NULL, 3, 'AVAILABLE', NULL)
ON CONFLICT (code) DO NOTHING;
