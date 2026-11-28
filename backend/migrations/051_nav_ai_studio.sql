-- 051_nav_ai_studio.sql
-- Đưa màn hình của PR #2 (AI Copilot, /ai-admin) và PR #3 (Administration Studio, /studio) vào cây menu động (nav_menus, migration 050)
-- sau khi hai PR đã merge vào main. Chỉ thêm dòng / mở mục đang PLANNED; không ghi đè cấu hình Administrator đã chỉnh.

-- Menu 15 AI Copilot: trước là PLANNED (chờ PR #2). Chat Copilot là nút nổi trên mọi màn hình (quyền ai.use), không có trang riêng,
-- nên M15 thành nhóm chỉ hiện khi người dùng có ít nhất một submenu quản trị AI.
UPDATE nav_menus
   SET route = NULL, permission = NULL, availability = 'AVAILABLE', planned_phase = NULL, version = version + 1, updated_at = now()
 WHERE code = 'M15_AI' AND availability = 'PLANNED' AND updated_by IS NULL;

INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, availability, planned_phase) VALUES
  ('M15_AI_ADMIN',   'M15_AI',    'Quản trị AI',            'AI administration',      'auto_awesome',        '/ai-admin', 'ai.admin',     1, 'AVAILABLE', NULL),
  ('M15_AI_MONITOR', 'M15_AI',    'Giám sát AI',            'AI monitoring',          'insights',            '/ai-admin', 'ai.monitor',   2, 'AVAILABLE', NULL),
  ('M15_AI_KB',      'M15_AI',    'Knowledge Base AI',      'AI knowledge base',      'article',             '/ai-admin', 'ai.kb_manage', 3, 'AVAILABLE', NULL),
  ('M17_STUDIO',     'M17_ADMIN', 'Administration Studio',  'Administration Studio',  'dashboard_customize', '/studio',   'config.read',  6, 'AVAILABLE', NULL)
ON CONFLICT (code) DO NOTHING;
