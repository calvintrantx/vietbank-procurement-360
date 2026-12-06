-- Phase MN-7: Package Dashboard (Menu 06) dựng trên Reporting Engine (dataset `package`, mẫu dashboard PACKAGE_DASHBOARD
-- nạp trong seedReference). Widget ẩn / hiện và sắp xếp bố cục lưu trong dashboards.widgets (không cần cột mới).
-- Quyền mục menu là package.read (xem dashboard cần thêm dashboard.read; dữ liệu theo phạm vi gói, tài chính theo pr.view_financial).
UPDATE nav_menus
   SET route = '/package-dashboard', permission = 'package.read', availability = 'AVAILABLE', planned_phase = NULL, updated_at = now()
 WHERE code = 'M06_DASHBOARD';
