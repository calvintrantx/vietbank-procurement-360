# ARCHITECTURE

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
