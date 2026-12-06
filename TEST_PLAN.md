# TEST PLAN

## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 0 mục. Ngày 29/11 Calvin ủy quyền "làm theo khuyến nghị nếu hợp lý": chốt D-22…D-30 (xem `DECISION_LOG.md`). Còn chờ **dữ liệu/hành động** (không phải quyết định): Q-01 quy chế thẩm quyền, Q-11 KPI do Phòng Mua sắm xác nhận, hạ tầng/chứng thư/hộp thư/thông số tích hợp do CNTT/Vietbank cung cấp (BLK-001…009).
- Quality Plan QA-01…QA-10 và 35 acceptance test Menu AT-MN-01…35 (tất cả Not Started) ở `Quality_Assurance_and_Test_Tracker.xlsx`. Chỉ ghi Passed khi có bằng chứng thật.

Nguyên tắc: không ghi Passed khi chưa chạy; kết quả thật ghi ở `TEST_REPORT.md`; không dùng dữ liệu thật Vietbank; không gửi email thật.

| Lớp | Công cụ | Phạm vi | Trạng thái |
|---|---|---|---|
| Unit | Vitest | workflow, approval, SLA, finance, security | Có (xem báo cáo) |
| API / tích hợp / DB | Vitest + PostgreSQL thật | auth, RBAC, PR, task, kế hoạch, TTMS, hợp đồng, SLA, bàn giao, thông báo, KPI, analytics, gói | Có; thiếu vendors, documents |
| Widget Flutter | flutter test | login, đổi mật khẩu, kế hoạch, TTMS, hợp đồng, gói, i18n parity | Có (12) |
| E2E trình duyệt | Playwright | luồng đọc 4 màn hình mới (đã chạy); luồng ghi, CSV, lọc, builder, tối, hẹp | Một phần |
| E2E Docker | `e2e/smoke.mjs` | đăng nhập / PR / Task | Chạy ở GĐ1, chưa chạy lại v0.2 |
| Phân quyền / SoD / IDOR | API test | mọi endpoint mới phải có test 403/404 | Có cho phần đã làm |
| Tài chính | API/unit | không tính trùng ngân sách, thanh toán ≤ giá trị HĐ | Có cho TTMS/HĐ |
| KPI / SLA | unit + API | không tính trùng, ngày làm việc | Có |
| Administration Studio (cấu hình, Custom Field, Workflow Designer, Automation) | Vitest unit + API | Maker-Checker 3 người, bất biến sau publish, impact assessment, rollback, export/import checksum, phạm vi 404, quyền từng trường, công thức server, tấn công biểu thức, idempotency, retry/FAILED, chặn hành động thẩm quyền con người | **Có**: 17 unit + 14 API (28/11) |
| Administration Studio UI | flutter test + Playwright | Studio, Form Builder, Workflow canvas | Chưa (UI chưa làm) |
| NFR chiến lược (docs/11 mục 4) | k6, diễn tập DR | p95, đồng thời, độ trễ sự kiện, RPO/RTO | Chưa; ngưỡng là đề xuất |
| Bảo mật | npm audit, OWASP ZAP, rà soát thủ công | dependency, XSS, injection, rate limit, header | Chưa |
| Hiệu năng / đồng thời | k6 hoặc autocannon | 100 người dùng đồng thời, báo cáo lớn | Chưa |
| Backup/Restore, nâng cấp | script | restore thành công, nâng cấp không mất dữ liệu | Chưa |
| AI Copilot | Vitest (unit, hợp đồng HTTP provider, API) + flutter test + Playwright | RBAC qua AI, giữ lại dữ liệu vượt mức, DLP, injection, Maker-Checker, quota, tắt AI không ảnh hưởng lõi | Có (31 backend, 6 widget, E2E 20 bước); chưa có red-team và đánh giá độ chính xác với LLM thật |
| Cài đặt | Windows sạch | Setup.exe, gỡ cài đặt | Blocked (không có Windows) |
| UAT | người dùng Phòng Mua sắm | kịch bản nghiệp vụ | Chưa; không tự xác nhận thay người dùng |

Điều kiện dừng phát hành: còn lỗi Critical/High chưa xử lý.
