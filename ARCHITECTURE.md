# ARCHITECTURE

## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 0 mục. Ngày 29/11 Calvin ủy quyền "làm theo khuyến nghị nếu hợp lý": chốt D-22…D-30 (xem `DECISION_LOG.md`). Còn chờ **dữ liệu/hành động** (không phải quyết định): Q-01 quy chế thẩm quyền, Q-11 KPI do Phòng Mua sắm xác nhận, hạ tầng/chứng thư/hộp thư/thông số tích hợp do CNTT/Vietbank cung cấp (BLK-001…009).
- Hiện trạng 836250d: 14 migration (001…014), 21 module backend, 62 quyền, 19 vai trò. Kiến trúc mục tiêu (microservices theo giai đoạn, event bus, Integration Hub, AI gateway) và 9 sơ đồ ở `Master_Software_Description_and_System_Specification.docx`; ADR ở `docs/adr/` (nhánh Admin Studio).

Bản đầy đủ: `docs/01-architecture.md`, luồng nghiệp vụ `docs/04-workflow.md`, API `docs/06-api.md`, triển khai `docs/07-deployment.md`.

- **Frontend:** Flutter (một codebase cho Web / Windows / Android / iOS), provider + go_router, i18n vi/en tự quản (`lib/core/i18n.dart`).
- **Backend:** Node 22, Fastify 5, TypeBox validation, `pg` tham số hoá, JWT + refresh xoay vòng, MFA TOTP.
- **CSDL:** PostgreSQL 16, migration có checksum (`backend/migrations/001…009`).
- **Phân quyền:** `backend/src/core/rbac/catalog.ts` là nguồn sự thật (66 quyền, 19 vai trò); điều kiện phạm vi SQL ở `policy.ts`; bản ghi ngoài phạm vi trả 404.
- **Audit:** `writeAudit` cùng transaction, chuỗi hash, trigger chặn UPDATE/DELETE.
- **Module backend:** auth, users, master, pr, tasks, plans, catalogue, ttms, contracts, payments, finance, sla, assignments, notifications, kpi, analytics, dashboard, documents, vendors, audit.
- **Triển khai:** Docker Compose (db, api, web/nginx) trong `deploy/`.
- **Administration Studio (nhánh `feature/admin-studio`):** module `backend/src/modules/config/` (Safe Expression Engine, Custom Field, Workflow Designer, Automation Engine, Configuration Governance), API `/api/v1/config`. Đánh giá kiến trúc và lộ trình Microservices: `docs/12-architecture-roadmap.md`; quyết định: `docs/adr/ADR-001…004`.
- **AI Copilot (tuỳ chọn, tắt mặc định):** module `backend/src/modules/ai` (gateway độc lập provider, công cụ chỉ đọc chạy dưới quyền người hỏi, Knowledge Base có phiên bản, phân loại dữ liệu + DLP, nhật ký append-only), migration `030`, frontend `lib/ai` + `screens/ai_admin_screen.dart`. LLM không có kết nối DB. Chi tiết: `docs/10-ai-copilot.md`.
