# MASTER REQUIREMENTS: VIETBANK PROCUREMENT 360

## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 12 mục (Q-01, Q-02, Q-03, Q-04, Q-05, Q-06, Q-07, Q-08, Q-09, Q-11, Q-13, Q-15), xem `DECISION_LOG.md` mục "Câu hỏi chờ quyết định".
- Danh sách đầy đủ nằm ở `pmo/output/Vietbank_Procurement_360_Master_Requirements_Register.xlsx` (sinh từ `pmo/data/requirements.csv`). `REQUIREMENTS_MATRIX.csv` giữ làm bảng ID cũ; mỗi yêu cầu Register có cột Legacy RTM ID.
- Bổ sung 28/11: Strategic Objectives & EA (20 mục), Master Reconciliation (19 mục), Menu Restructuring (56 mục, 35 acceptance test). Không yêu cầu bắt buộc nào bị chuyển thành Optional.

Designed by Calvin Tran. Cập nhật 27/11/2026. Bản đối chiếu chi tiết nằm ở `REQUIREMENTS_MATRIX.csv` (35 yêu cầu, có ID R-001…R-035).

## Nguồn đã rà soát và nguồn còn thiếu

- Đã có: CLAUDE.md, PROJECT_STATUS.md, CHANGELOG.md, `docs/01…09`, mã nguồn, các chỉ thị của Calvin trong luồng này (Master Prompt, 17 mục ADVANCED, thay đổi 27/11 về SUPER_ADMIN, TTMS = PO, gói mua sắm, chỉ thị điều hành liên tục).
- **Chưa truy cập được:** nguyên văn các Master Prompt / Supplementary Prompt / Project Knowledge từ các cuộc trao đổi trước phiên này (chỉ có tóm tắt trong tài liệu dự án). Nếu có sai lệch, Calvin cần dán lại hoặc cung cấp file để đối chiếu RTM. Không tuyên bố đã rà soát đầy đủ nguồn gốc.

## Mục tiêu

Hệ thống Enterprise Procurement Management cho Phòng Mua sắm Vietbank: Flutter (Web, Windows, Android, iOS) + Node/Fastify/TypeScript + PostgreSQL + Docker. Ưu tiên bảo mật, phân quyền, Maker-Checker, SoD, audit, song ngữ Việt/Anh, đa tiền tệ.

## Yêu cầu nghiệp vụ hiện hành (tóm tắt, có ID trong RTM)

1. Luồng xuyên suốt: Kế hoạch ngân sách → PR/TTNS (tiếp nhận, checklist, PR cha/con, tách/gộp) → phân công → RFQ/RFP, báo giá, đàm phán → TTMS/PO → duyệt nội bộ Mua sắm → duyệt HĐQLMS → Hợp đồng/Phụ lục → giao hàng, nghiệm thu → thanh toán (kế hoạch vs thực tế) → đóng PR. (R-006…R-021)
2. **TTMS chính là PO.** Một TTMS/PO có thể gộp nhiều PR hoặc PR con. (R-014)
3. **Gói mua sắm** là phân loại tuỳ chỉnh bởi Admin: Hàng hoá, Thiết bị hạ tầng, Tư vấn, Dịch vụ, Dự án, Sự kiện, Giải pháp, Xây dựng, Cải tạo/sửa chữa, Khai trương…; ba cách tính giá: có đơn giá từng hạng mục (ITEMIZED), trọn gói theo tổng ngân sách PR/PR con (LUMP_SUM), hỗn hợp (MIXED). (R-013)
4. **Director có toàn bộ quyền; SUPER_ADMIN** làm được mọi thay đổi (thêm/sửa/xoá/chỉnh), vẫn bị ghi audit và không đi cùng AUDITOR. Các vai trò Admin thường **không** được đọc hồ sơ / tài chính / phê duyệt. (R-004)
5. KPI & SLA theo ngày làm việc; Dashboard 360 và báo cáo (17 mục ADVANCED); thông báo & email; audit trail. (R-011, R-023…R-026)
6. Bảo mật ngân hàng: MFA, SSO, RBAC + SoD, watermark động, redaction PDF, kiểm soát email, backup/restore, OWASP. (R-002, R-019, R-033)
7. Không dùng dữ liệu thật Vietbank hoặc gửi email thật ở môi trường Dev/Test; không hard-code secret.
8. Bàn giao: Windows (`ERP_Procurement_Setup.exe`, shortcut, Start Menu, uninstaller), Android, iOS, Web, gói triển khai backend. (R-029…R-032)

## Quy ước trạng thái

Not Started, In Progress, Implemented, Testing, Failed, Blocked, Verified, Completed, Superseded. **Verified** = code + test chạy đạt + có bằng chứng; **Completed** chỉ khi đạt Definition of Done (Directive §14), hiện **chưa có yêu cầu nào Completed**.

## Mức hoàn thành (xác minh được, tính theo RTM)

35 yêu cầu: Verified 6, Implemented 17, In Progress 4, Not Started 8 (theo cột Dev). Chưa có yêu cầu Completed. Mức này là **Development In Progress**, chưa phải Release Candidate.

## AI Copilot (CR 28/11 Calvin)

Yêu cầu: trợ lý AI nổi theo ngữ cảnh, KB có phiên bản, tra cứu dữ liệu thật qua API kiểm soát (có nguồn, thời điểm, phạm vi), trợ lý nghiệp vụ chỉ gợi ý, 3 mức thao tác (đọc / nháp / có xác nhận) với Human-in-the-loop, gateway độc lập provider, RBAC + phân loại dữ liệu + DLP + chống prompt injection + audit, Admin Console và Monitoring; lõi chạy bình thường khi AI tắt hoặc lỗi; không gửi dữ liệu mật ra provider ngoài khi chưa được Vietbank duyệt. RTM: R-039…R-044. Đánh giá khả thi và kiến trúc: `docs/10-ai-copilot.md`. R-035 (AI tuỳ chọn) được thay bằng nhóm này.
