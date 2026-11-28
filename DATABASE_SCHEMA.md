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

Ghi chú: danh sách bảng/cột chính xác nằm trong các file SQL; tài liệu này chưa liệt kê từng bảng và cần bổ sung khi ERD thay đổi.

| 040_config_platform (nhánh `feature/admin-studio`) | Administration Studio: `config_items`, `config_versions` (CHECK 3 người khác nhau, trigger bất biến / cấm xoá), `entity_custom_data` (jsonb + GIN), `domain_events` (outbox), `automation_runs` (UNIQUE phiên bản quy tắc + sự kiện). Sơ đồ: `docs/12-architecture-roadmap.md` mục 7.5 |
