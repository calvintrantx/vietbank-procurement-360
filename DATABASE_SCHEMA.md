# DATABASE SCHEMA

## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 0 mục. Ngày 29/11 Calvin ủy quyền "làm theo khuyến nghị nếu hợp lý": chốt D-22…D-30 (xem `DECISION_LOG.md`). Còn chờ **dữ liệu/hành động** (không phải quyết định): Q-01 quy chế thẩm quyền, Q-11 KPI do Phòng Mua sắm xác nhận, hạ tầng/chứng thư/hộp thư/thông số tích hợp do CNTT/Vietbank cung cấp (BLK-001…009).
- Main 836250d: migration 001…014, 90 bảng. Nhánh Admin Studio: `040_config_platform.sql`. Nhánh Menu: dải dự phòng 050…069. Đặc tả Menu cần thêm: gói mua sắm (thực thể), PO tách TTMS, line item kế hoạch, tỷ giá, cấu hình menu, lịch thanh toán theo sự kiện (xem REQ-MN-*).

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
| 055_ttns_pr_upgrade | `ttns_records` (sổ TTNS, trần số tiền, người duyệt ngân sách); `purchase_requests` thêm `ttns_id`, `pr_no` (duy nhất), `budget_id`, `beneficiary_department_id`, `technical_owner_id`, `contact_*`, `split_criteria`, `split_note`; `pr_line_items` thêm OEM / hãng / model / SKU / license / bảo hành / hỗ trợ / yêu cầu giao hàng, nghiệm thu / ghi chú; chuyển `ttns_ref` cũ thành TTNS; mở submenu `M03_INCOMPLETE`, `M03_PARTIAL`, thêm `M03_TTNS` (`/ttns`) |
| 057_rfx_mn4b | `config_items.kind` thêm `FINANCE_POLICY`, `DOCUMENT_TEMPLATE`; bảng `vendor_categories` (vendor × ngành hàng, APPROVED / SUSPENDED, `valid_until`, `note`, người / lúc duyệt); `rfq_invitations` thêm `is_exception`, `exception_reason` (ràng buộc: ngoại lệ phải có lý do); `rfqs` thêm `benchmark_amount numeric(20,2) > 0`, `benchmark_source`; `rfq_quotes` thêm `source` (MANUAL / EXCEL), `source_file_name`, `source_file_sha256`; menu `M04_TEMPLATES`, `M05_TEMPLATES` (`/studio?kind=DOCUMENT_TEMPLATE`), `M04_BENCHMARK` (`/benchmark`) |
| 056_rfx_upgrade | `rfqs`: `pr_id` cho phép NULL (RFx độc lập), loại `RFI`, `department_id`, `category_id`, `clarification_deadline`, `evaluation_method` (LOWEST_PRICE / WEIGHTED), `technical_weight` + `commercial_weight` (tổng 100), `is_confidential`, `pr_linked_at`, `version`; `rfq_items` thêm `specification`, `oem`, `brand`, `model`, `sku`, `compliance_requirement`; `rfq_quotes` bỏ ràng buộc 1 báo giá / NCC, thêm `revision`, `revision_kind` (INITIAL / REVISED / NEGOTIATED), `is_current` (chỉ mục duy nhất một phiên bản hiện hành / NCC), `other_costs` (TCO), `other_costs_note`, `quote_ref`, `quote_date`, `supersedes_id`; bảng `rfq_evaluations` (điểm kỹ thuật theo NCC); mở menu `M04_RFI`, `M05_SAVINGS` |
| 054_plan_import | `import_mapping_profiles`, `import_batches` (file nguồn bytea + SHA-256, mapping thực tế, tổng hợp, đối chiếu), `import_rows` (giá trị gốc / chuẩn hoá, ô nguồn, lỗi, hành động, bản ghi đã tạo); mở menu `M02_TEMPLATE` (`/plan-import`) |
| 053_budget_master_lines | `budgets` (ngân sách gốc), `budget_revisions`, `plan_items.budget_id`, `plan_item_lines` (chi tiết hạng mục gói); quyền `budget.manage`; submenu `M02_BUDGET_MASTER` |
| 051_nav_ai_admin | mở menu 15 AI Copilot – Quản trị (`/ai-admin`), quyền kết hợp `ai.admin\|ai.monitor\|ai.kb_manage` |

Ghi chú: danh sách bảng/cột chính xác nằm trong các file SQL; tài liệu này chưa liệt kê từng bảng và cần bổ sung khi ERD thay đổi.

| 040_config_platform (nhánh `feature/admin-studio`) | Administration Studio: `config_items`, `config_versions` (CHECK 3 người khác nhau, trigger bất biến / cấm xoá), `entity_custom_data` (jsonb + GIN), `domain_events` (outbox), `automation_runs` (UNIQUE phiên bản quy tắc + sự kiện). Sơ đồ: `docs/12-architecture-roadmap.md` mục 7.5 |
