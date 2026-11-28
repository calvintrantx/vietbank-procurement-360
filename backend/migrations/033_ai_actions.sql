-- 033: Giai đoạn 4 AI Copilot: đề xuất hành động Level 2 (bản nháp) / Level 3 (thao tác có xác nhận).
-- AI KHÔNG tự thực hiện: AI chỉ tạo đề xuất; chính người dùng bấm Xác nhận thì hệ thống mới chạy nghiệp vụ
-- bằng quyền của người đó (cùng service, cùng kiểm tra phạm vi, cùng audit như thao tác tay).
CREATE TABLE ai_action_proposals (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id),
  conversation_id    uuid,
  level              smallint NOT NULL CHECK (level IN (2, 3)),
  action_code        varchar(40) NOT NULL CHECK (action_code IN ('DRAFT_PR', 'CREATE_TASK', 'ADD_TASK_COMMENT')),
  title              varchar(300) NOT NULL,
  payload            jsonb NOT NULL,
  status             varchar(20) NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED', 'CONFIRMED', 'REJECTED', 'EXPIRED', 'FAILED')),
  result_entity_type varchar(40),
  result_entity_id   uuid,
  result_code        varchar(60),
  error_code         varchar(80),
  decision_note      varchar(500),
  expires_at         timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  decided_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_action_proposals_user_idx ON ai_action_proposals (user_id, created_at DESC);
