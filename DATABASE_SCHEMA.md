# DATABASE SCHEMA

ERD đầy đủ: `docs/02-erd.md`. Quy tắc: tiền `numeric`; xoá mềm bằng `deleted_at`; `audit_logs` chỉ thêm; không sửa migration đã phát hành.

| Migration | Nội dung |
|---|---|
| 001_core_rbac | người dùng, vai trò, quyền, phiên, audit, cấp quyền theo hồ sơ |
| 002_master_pr_task | danh mục master, PR, dòng hàng, task |
| 003_planning_lines_contracts | kế hoạch, TTMS, hợp đồng, thanh toán |
| 004_intake_sla_assignment | tiếp nhận, SLA, phân công |
| 005_catalogue_unit_review | danh mục hàng hoá, bước Trưởng đơn vị |
| 006_notifications | thông báo, mẫu email, hàng đợi |
| 007_kpi | KPI, kỳ, kết quả |
| 008_analytics | dashboard, báo cáo |
| 009_package_types | loại gói mua sắm, cột `package_type` trên PR |
| 010–014 | cấu hình Approval Matrix, thẩm định NCC, RFQ, bảo mật tài liệu, giao hàng / nghiệm thu |
| 050_navigation_org_structure | `nav_menus` (menu động), `org_unit_types`, `org_unit_history`; `departments` thêm `effective_from/to`, `version`, khoá ngoại `unit_type` |
| 051_nav_ai_admin | mở menu 15 AI Copilot – Quản trị (`/ai-admin`), quyền kết hợp `ai.admin\|ai.monitor\|ai.kb_manage` |

Ghi chú: danh sách bảng/cột chính xác nằm trong các file SQL; tài liệu này chưa liệt kê từng bảng và cần bổ sung khi ERD thay đổi.
