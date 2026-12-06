# MASTER REQUIREMENTS: VIETBANK PROCUREMENT 360

## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 0 mục. Ngày 29/11 Calvin ủy quyền "làm theo khuyến nghị nếu hợp lý": chốt D-22…D-30 (xem `DECISION_LOG.md`). Còn chờ **dữ liệu/hành động** (không phải quyết định): Q-01 quy chế thẩm quyền, Q-11 KPI do Phòng Mua sắm xác nhận, hạ tầng/chứng thư/hộp thư/thông số tích hợp do CNTT/Vietbank cung cấp (BLK-001…009).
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
## Bổ sung 28/11/2026: Mục tiêu chiến lược & Kiến trúc doanh nghiệp (R-045…R-079)

Nguồn: tin nhắn "STRATEGIC OBJECTIVES & ENTERPRISE ARCHITECTURE REQUIREMENTS" (20 mục) của Calvin. Bảng Gap Analysis đủ cột (Requirement, Current, Target, Gap, Feasibility, Impact, Priority, Dependency, Plan, Acceptance, Test Status, phân loại): `docs/11-enterprise-gap-analysis.md`. Kiến trúc và lộ trình Microservices: `docs/12-architecture-roadmap.md`, ADR: `docs/adr/`. Studio Catalogue và Governance Matrix: `docs/13-administration-studio.md`.

Yêu cầu chiến lược tóm tắt (không bỏ yêu cầu nghiệp vụ đã thống nhất):

9. Low-code/No-code Administration Studio với 14 Builder / 14 Studio; mọi thay đổi cấu hình qua Draft › Preview › Validation › Test › Approval › Publish › Version History › Rollback, tách người soạn / kiểm tra / phê duyệt. (R-046…R-053, R-056, R-057, R-064…R-066, R-077)
10. Visual Workflow Builder (tuần tự / song song, nhánh điều kiện, Maker-Checker, auto-assign, nhắc / leo thang, trả lại / từ chối, mô phỏng) và engine thực thi theo phiên bản, không làm xáo trộn hồ sơ đang chạy. (R-054, R-055, R-058)
11. Dynamic Role & Permission (custom role, uỷ quyền, quyền tạm thời, Preview as Role) và Dynamic Attributes (Custom Field 15+ loại dùng đồng bộ ở form, workflow, search, report, import/export, API). (R-051, R-052, R-059…R-061)
12. Event-driven Automation WHEN › IF › THEN có idempotency, retry, giám sát; không tự động hoá phê duyệt / cam kết / thanh toán. Real-time processing phù hợp từng chức năng. (R-062, R-063)
13. Kiến trúc: đánh giá Microservices trung thực, lộ trình theo giai đoạn, không tách máy móc / không viết lại khi chưa chứng minh lợi ích. (R-067, R-068)
14. Flexible-Secure-Scalable, triển khai đa mô hình (on-prem, private cloud, K8s/OpenShift), NFR có ngưỡng đo được. (R-069, R-070, R-072, R-078)
15. AI Copilot Framework + AI Studio (do thread AI phối hợp), Integration Hub mở, CRM/ERP adapter bật/tắt độc lập, không lưu dữ liệu khách hàng ngân hàng. (R-073…R-076)

Mức hoàn thành dải R-045…R-079 (28/11, theo cột Dev): Implemented 7 (R-047, R-048, R-050, R-051, R-054, R-062, R-067), In Progress 15, Not Started 11, Blocked 2. Trong số Implemented, 6 mục có test chạy đạt (Verified ở cột Test); R-067 là tài liệu kiến trúc chờ chấp thuận. Chưa mục nào Completed (chưa có UI, chưa UAT).
