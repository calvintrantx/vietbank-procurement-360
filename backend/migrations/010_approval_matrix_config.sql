-- Approval Matrix cấu hình được: tên cấp, người phê duyệt chỉ định, đề xuất thay đổi (Maker-Checker).
ALTER TABLE approval_matrix ADD COLUMN level_name varchar(100);
ALTER TABLE approval_matrix ADD COLUMN approver_user_id uuid REFERENCES users(id);
ALTER TABLE pr_approvals ADD COLUMN level_name varchar(100);
ALTER TABLE pr_approvals ADD COLUMN designated_approver_id uuid REFERENCES users(id);

CREATE TABLE approval_matrix_proposals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  items         jsonb NOT NULL,
  reason        text NOT NULL,
  status        varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  proposed_by   uuid NOT NULL REFERENCES users(id),
  proposed_at   timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid REFERENCES users(id),
  decided_at    timestamptz,
  decision_comment text
);
CREATE INDEX approval_matrix_proposals_status_idx ON approval_matrix_proposals (status, proposed_at DESC);
