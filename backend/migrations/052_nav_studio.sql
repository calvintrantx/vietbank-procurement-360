-- 052_nav_studio.sql
-- Đưa Administration Studio (PR #3, route /studio, quyền config.read) vào cây menu động (nav_menus, migration 050),
-- làm submenu của "Quản trị hệ thống". AI Copilot đã được mở ở migration 051. Chỉ thêm dòng, không ghi đè cấu hình đã chỉnh.
INSERT INTO nav_menus (code, parent_code, label_vi, label_en, icon, route, permission, sort_order, availability, planned_phase) VALUES
  ('M17_STUDIO', 'M17_ADMIN', 'Administration Studio', 'Administration Studio', 'dashboard_customize', '/studio', 'config.read', 6, 'AVAILABLE', NULL)
ON CONFLICT (code) DO NOTHING;
