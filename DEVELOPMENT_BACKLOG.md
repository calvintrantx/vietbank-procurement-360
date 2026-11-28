# DEVELOPMENT BACKLOG

## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 12 mục (Q-01, Q-02, Q-03, Q-04, Q-05, Q-06, Q-07, Q-08, Q-09, Q-11, Q-13, Q-15), xem `DECISION_LOG.md` mục "Câu hỏi chờ quyết định".
- Backlog chi tiết theo task (Task ID, Requirement ID, dependency, effort, phase, acceptance, test, deliverable, blocker, next action, critical path) ở `Project_Master_Tracker.xlsx` sheet WBS Tasks và `MASTER_EXECUTION_PLAN.md`. Các WP bên dưới là lịch sử 27/11.

Cập nhật 27/11/2026. Ưu tiên theo Critical Path: luồng PR → TTMS → Hợp đồng → Thanh toán chạy được trên UI, rồi mới đến RFQ, tài liệu, triển khai.

## Critical Path

1. WP-A Kiểm thử trình duyệt các luồng ghi (tạo/sửa/duyệt) cho Kế hoạch, TTMS, Hợp đồng, Gói (R-006, 013, 014, 018, 021)
2. WP-B Giao diện còn thiếu cho API đã có: tiếp nhận/SLA, bàn giao, quản trị người dùng, matrix, audit, MFA (R-005, 010, 011, 012)
3. WP-C RFQ/RFP + báo giá + so sánh giá, nối với TTMS (R-016, R-017): **đã làm phần lõi 28/11** (còn: đàm phán nhiều vòng, cổng NCC, tài liệu báo giá)
4. WP-D Tài liệu: watermark, redaction, link hạn, quét mã độc (R-019); giao hàng & nghiệm thu (R-020)
5. WP-E Hạ tầng bàn giao: chạy lại Docker E2E, backup/restore, monitoring, update/rollback, script bộ cài (R-029…R-032)
6. WP-F Bảo mật & hiệu năng: npm audit, ZAP, tải, đồng thời, TLS/SSO (R-033, R-034)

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
