-- DEF-002: TTMS dùng chung Approval Matrix cấu hình (Maker-Checker) với PR.
-- Bảng approval_rules giữ lại để tra cứu lịch sử, không còn được dùng khi trình TTMS và không còn sửa được qua API.
ALTER TABLE ttms_approvals ADD COLUMN level_name varchar(100);
COMMENT ON TABLE approval_rules IS 'Ngừng dùng từ migration 017 (DEF-002): TTMS dùng approval_matrix. Chỉ giữ để tra cứu.';
