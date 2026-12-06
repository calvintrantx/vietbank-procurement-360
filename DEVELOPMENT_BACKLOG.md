# DEVELOPMENT BACKLOG

## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 0 mục. Ngày 29/11 Calvin ủy quyền "làm theo khuyến nghị nếu hợp lý": chốt D-22…D-30 (xem `DECISION_LOG.md`). Còn chờ **dữ liệu/hành động** (không phải quyết định): Q-01 quy chế thẩm quyền, Q-11 KPI do Phòng Mua sắm xác nhận, hạ tầng/chứng thư/hộp thư/thông số tích hợp do CNTT/Vietbank cung cấp (BLK-001…009).
- Backlog chi tiết theo task (Task ID, Requirement ID, dependency, effort, phase, acceptance, test, deliverable, blocker, next action, critical path) ở `Project_Master_Tracker.xlsx` sheet WBS Tasks và `MASTER_EXECUTION_PLAN.md`. Các WP bên dưới là lịch sử 27/11.

Cập nhật 27/11/2026. Ưu tiên theo Critical Path: luồng PR → TTMS → Hợp đồng → Thanh toán chạy được trên UI, rồi mới đến RFQ, tài liệu, triển khai.

## Critical Path

1. WP-A Kiểm thử trình duyệt các luồng ghi (tạo/sửa/duyệt) cho Kế hoạch, TTMS, Hợp đồng, Gói (R-006, 013, 014, 018, 021)
2. WP-B Giao diện còn thiếu cho API đã có: tiếp nhận/SLA, bàn giao, quản trị người dùng, matrix, audit, MFA (R-005, 010, 011, 012)
3. WP-C RFQ/RFP + báo giá + so sánh giá, nối với TTMS (R-016, R-017): **đã làm phần lõi 28/11** (còn: đàm phán nhiều vòng, cổng NCC, tài liệu báo giá)
4. WP-D Tài liệu: watermark, redaction, link hạn, quét mã độc (R-019); giao hàng & nghiệm thu (R-020)
5. WP-E Hạ tầng bàn giao: chạy lại Docker E2E, backup/restore, monitoring, update/rollback, script bộ cài (R-029…R-032)
6. WP-F Bảo mật & hiệu năng: npm audit, ZAP, tải, đồng thời, TLS/SSO (R-033, R-034)

## Tái cấu trúc Menu (REQ-MN, nhánh `feature/menu-restructure`)

| Phase | Việc | Trạng thái |
|---|---|---|
| MN-1 | Menu động + Cấu hình Menu + Cơ cấu tổ chức động | Xong (API, widget, E2E đạt); còn xem màn hẹp / tối |
| MN-2 | Budget Master có phiên bản, Package kế hoạch, Line Items, Excel Template 8 sheet, Import chuẩn / không chuẩn, Reconcile | Kế tiếp |
| MN-3 | TTNS ↔ nhiều PR, trường §12, PR con kế thừa / riêng, tiến độ PR chính | Chưa làm |
| MN-4 | RFI, RFx độc lập, phiên bản báo giá, TCO / trọng số, Financial Calculation Dictionary, Savings / Cost Avoidance, PO riêng | Chưa làm |
| MN-5 | Thực thể Gói mua sắm, HĐ auto-renewal + notice deadline, Payment Schedule theo sự kiện, Cash Flow | Chưa làm (phối hợp thread Core) |
| MN-6 | Vendor contacts / uỷ quyền / lịch sử, kho tài liệu tập trung | Chưa làm |
| MN-7 | Dashboard Tổng quan theo §3, bảng nâng cao, trang chi tiết chuẩn | Chưa làm |
| MN-8 | Regression, E2E, build, tài liệu §54 | Chưa làm |

## Việc đang làm / kế tiếp ngay (P0)

| # | Việc | WP | Trạng thái |
|---|---|---|---|
| 1 | Test E2E trình duyệt luồng ghi: lập TTMS theo gói, tạo hợp đồng, ghi nhận thanh toán, bật/tắt gói | A | Chưa làm |
| 2 | Xuất CSV, hộp thoại lọc, trình tạo dashboard, báo cáo, giao diện tối, màn hình hẹp trên trình duyệt | A | Chưa làm |
| 3 | UI tiếp nhận PR + checklist + SLA | B | **Đã xong phần chính** (checklist, quyết định tiếp nhận, hoàn thành mốc SLA). Đã thêm: tạm dừng SLA (yêu cầu / duyệt / kết thúc) và bỏ qua mốc. Còn: đính kèm tài liệu cho mục checklist; thử các thao tác ghi tạm dừng trên trình duyệt |
| 4 | UI bàn giao / workload | B | **Đã xong** (danh sách, tạo, xác nhận, hoàn nguyên, bảng khối lượng); chưa thử thao tác ghi trên trình duyệt |
| 5 | Cấp quyền hồ sơ, MFA (UI) | B | Chưa làm. **Đã xong:** Approval Matrix 5 cấp có UI + Maker-Checker (28/11); phiếu trình ký PR; audit log; thêm / sửa / khoá người dùng (sửa vai trò chỉ với người dùng có 1 vai trò) |
| 6 | Chạy lại Docker compose với migration 003–014 | E | Đã làm 28/11 (lên cấp DB cũ OK, tìm và sửa I-016); còn backup/restore, update/rollback, TLS, tải |

## Backlog còn lại

- Đính kèm file task/PR, import Excel/CSV, Gantt/Calendar, giữ phiên an toàn.
- Dashboard theo chiều "Loại gói" (đã hỏi Calvin, chưa có trả lời).
- Quản trị thông báo (UI), mẫu email; bộ chuyển thư thật (cần hộp thư + phê duyệt).
- Phụ lục / gia hạn / thanh lý / bảo lãnh hợp đồng; đóng PR sau thanh toán.
- Cấu hình Admin: workflow, custom fields, VAT, mẫu báo cáo.
- Tích hợp ERP/HRM/M365/Teams/SharePoint/Power BI.
- AI Copilot (ngoài critical path, nhánh `feature/ai-copilot`): Phase 1–2 đã làm. Còn: AI tạo báo cáo; Phase 3 trợ lý nghiệp vụ + phân tích tài liệu; Phase 4 nháp / thao tác có xác nhận; Phase 5 bộ câu hỏi đánh giá; adapter Bedrock / Vertex nếu chọn.
- Backup/Restore, DR; User/Admin Manual hoàn chỉnh.

## Blocked

| Việc | Nguyên nhân | Hướng xử lý |
|---|---|---|
| Bộ cài `.exe` Windows | Môi trường Linux, không có Windows/Visual Studio/Inno Setup | Đã soạn `.iss`, `scripts/build-windows.ps1`, workflow `release.yml` (chưa chạy). Cần repo GitHub (hoặc máy Windows) để build và thử trên máy sạch |
| Android APK/AAB | Không có Android SDK / keystore | Như trên |
| iOS | Không có macOS/Xcode/Apple Developer | Như trên |
| Logo Vietbank chính thức | Chưa nhận file | Thay ở `BrandLogo`, `assets/brand/` |
| UAT | Cần người dùng Phòng Mua sắm | Calvin sắp xếp |
| AI Copilot dùng LLM thật | Chưa có provider được Vietbank duyệt, chưa có khoá API / máy chủ mô hình | Khung + Admin Console đã sẵn; nhập provider, gửi duyệt, đặt biến `AI_*` (xem `docs/10-ai-copilot.md` mục 6) |

## Administration Studio & mục tiêu chiến lược (nhánh `feature/admin-studio`, cập nhật 28/11)

Chạy song song, không chen vào Critical Path của Core. Chi tiết và tiêu chí: `docs/11-enterprise-gap-analysis.md`.

| Phase | Việc | ID | Trạng thái |
|---|---|---|---|
| A | Nền cấu hình có phiên bản, Maker-Checker 3 người, ngày hiệu lực, rollback, xuất/nhập | R-047, R-048 | **Đã làm backend, test đạt** |
| A | Safe Expression Engine | R-050 | **Đã làm, test đạt** |
| A | Custom Field (định nghĩa 9 đối tượng; nhập dữ liệu PR/Task) | R-051 | **Đã làm backend, test đạt** |
| A | Workflow Designer: định nghĩa, kiểm tra, mô phỏng | R-054 | **Đã làm backend, test đạt** |
| A | Automation Engine WHEN-IF-THEN, outbox, idempotency, retry, giám sát | R-062 | **Đã làm backend, test đạt** |
| A | Gap Analysis, Architecture roadmap, ADR-001…004 | R-067, R-079 | Đã làm (tài liệu) |
| B | Khung Administration Studio (Flutter): danh sách cấu hình, lịch sử phiên bản, trình / kiểm tra / phê duyệt, giám sát Automation | R-046 | Chưa làm (cần môi trường có Flutter SDK) |
| B | Form Builder + Dynamic Form Renderer trong chi tiết PR/Task | R-053 | **Đã làm, test đạt**: Form động PR/Task, trình soạn dạng bảng có kéo-thả, nhóm trường, độ rộng, xem trước theo vai trò. Còn lại: nhập ATTACHMENT / LOOKUP / DYNAMIC_TABLE |
| B | Workflow canvas kéo-thả, xuất BPMN | R-054 | Chưa làm |
| B | Custom Field cho Vendor, Contract, TTMS, Payment, Plan; vào Search / Filter / Report | R-051, R-052 | Chưa làm |
| B | Role Builder (custom role, sao chép, SoD check), SECURITY_ADMIN / TECH_ADMIN, Preview as Role | R-059, R-061, R-077 | Chưa làm |
| B | Uỷ quyền phê duyệt có thời hạn | R-060 | Chưa làm |
| B | Approval Matrix, quy tắc thông báo, KPI chuyển sang nền cấu hình chung | R-057, R-064, R-058 | Chưa làm |
| B | Automation: hành động milestone / tính lại ngân sách / webhook; trigger theo lịch | R-062, R-075 | Chưa làm |
| B | Worker tách tiến trình, Redis rate limit, OpenTelemetry, Helm chart | R-068, R-070, R-072 | Chưa làm |
| C | Workflow Execution Engine (strangler cho PR mới) | R-055 | Chưa làm |
| C | Business Rules, Master Data / Document Template Builder, real-time push | R-056, R-063, R-066 | Chưa làm |
| C | Tách Document / Notification / AI Gateway / Integration Hub (theo ADR-001) | R-067, R-075 | Chưa làm |
| D | NFR (k6, DR), CRM/ERP adapter | R-078, R-076 | Chưa làm; R-076 chờ thông tin hệ thống Vietbank |
