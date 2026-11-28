-- 051: AI Copilot (PR #2) đã vào main. Mở menu 15 trỏ tới màn hình Quản trị AI.
-- Khung chat Copilot là nút nổi trên mọi màn hình, nên menu chỉ dẫn vào /ai-admin.
-- Quyền kết hợp: thấy menu khi có một trong ai.admin, ai.monitor, ai.kb_manage (giống điều kiện trên màn hình).
UPDATE nav_menus
   SET route = '/ai-admin',
       permission = 'ai.admin|ai.monitor|ai.kb_manage',
       label_vi = 'AI Copilot – Quản trị',
       label_en = 'AI Copilot – Administration',
       availability = 'AVAILABLE',
       planned_phase = NULL,
       is_visible = true,
       version = version + 1,
       updated_at = now()
 WHERE code = 'M15_AI' AND availability = 'PLANNED';
