-- Đổi cài đặt kiểm soát (VD payment.require_acceptance) phải qua Maker-Checker: một người đề xuất, người khác duyệt.
CREATE TABLE control_setting_proposals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  setting_key      varchar(100) NOT NULL REFERENCES system_settings(key),
  new_value        jsonb NOT NULL,
  reason           text NOT NULL,
  status           varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  proposed_by      uuid NOT NULL REFERENCES users(id),
  proposed_at      timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid REFERENCES users(id),
  decided_at       timestamptz,
  decision_comment text
);
CREATE INDEX control_setting_proposals_status_idx ON control_setting_proposals (status, proposed_at DESC);
