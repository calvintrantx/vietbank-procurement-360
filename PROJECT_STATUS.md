# PROJECT STATUS: VIETBANK PROCUREMENT 360

## Trạng thái bàn giao v0.2.0 (09/12/2026), đọc mục này trước

**Mức hiện tại: bản dùng thử nội bộ (UAT) trên mạng LAN, dữ liệu giả lập. Chưa Go-live.**

| Hạng mục | Trạng thái 09/12/2026 |
|---|---|
| Mã nguồn | Toàn bộ nhánh đã gộp vào `main` (PR #1–#27); PR #28 v0.2.0 (DEF-002, DEF-003) |
| Chức năng | 8 menu bắt buộc + Menu MN-1…MN-8, AI Copilot (chỉ tra cứu), Administration Studio, SSO Entra (chưa thử tenant thật) |
| Lỗi Critical | 0 đã biết |
| Lỗi High | 0 mở (DEF-002 đóng 09/12). BLK-001…009 là việc chờ Vietbank, không phải lỗi mã |
| Lỗi Medium còn mở | DEF-004 tải lại trang Web phải đăng nhập lại (cố ý: token chỉ trong bộ nhớ, an toàn hơn; làm HttpOnly cookie khi có HTTPS), DEF-005 chạy nhiều instance (chỉ ảnh hưởng khi mở rộng), DEF-006 cấp quyền khi nâng cấp (API tự `seedReference` khi khởi động nên đã giảm), DEF-007 Gantt dạng bảng (Low) |
| Kiểm thử 09/12 | Backend 452/452, Flutter 133/133, E2E 151/151 trên 4 script liên quan (`docs/test-reports/release-0.2.0-2026-12-09.md`); 10 script E2E còn lại đạt ngày 06/12 |
| Bản Web / Windows / Android | Build bằng GitHub Actions `release.yml` (tag `v0.2.0`). APK ký bằng keystore phát hành. Windows chưa ký mã (cần chứng thư Vietbank, D-25) |
| Bộ cài máy chủ LAN | Docker: `deploy/lan/` (bundle offline). Laptop Calvin: máy chủ portable (Node + PostgreSQL) tại `C:\Users\calvi\vb360`, cổng 8080 |
| iOS | Chưa build (cần Apple Developer + macOS ký; tuỳ chọn theo Calvin 06/12). iPhone dùng bản Web |
| Chỉ Calvin / Vietbank làm được | Chứng thư ký mã Windows, Apple Developer, máy chủ UAT + HTTPS nội bộ, SMTP hộp thư muasam@, quy chế thẩm quyền thật (số cấp 9 dải), xác nhận KPI / Cost Avoidance, GPU + license M365 Copilot cho AI, pentest ATTT |

**Cập nhật 09/12/2026 (v0.2.1, nhánh `feature/server-address-book`):** ứng dụng Windows / Android có sổ địa chỉ máy chủ (nhiều IP / tên máy theo nơi làm việc, lịch sử kết nối, tự chuyển khi địa chỉ đang dùng không phản hồi), không cần build lại bộ cài khi laptop máy chủ đổi mạng. APK bật http trong LAN (trước đây Android chặn). Flutter 154/154.

**Cập nhật 10/12/2026 (nhánh `claude/modest-mendel-t76bfi`, PR #32):** AI Agent lớp 1 (quy tắc, không gọi LLM): màn hình **Việc cần chú ý**, thẻ trên Dashboard, bản tóm tắt buổi sáng trong ứng dụng 07:30 ngày làm việc, công cụ Copilot `get_my_attention`. Migration 063. Backend 473/473, Flutter 165/165. Chưa: email bản tóm tắt (cần SMTP), lớp 2 LLM (cần provider được duyệt), E2E trình duyệt màn hình mới. Xem `docs/18-attention-digest.md`.

Các mục bên dưới là lịch sử theo từng đợt (giữ để truy vết).


## Trạng thái nhánh sau đợt merge 28/11/2026

| PR | Nội dung | Kết quả |
|---|---|---|
| #1 | Bộ cài Windows (Inno Setup, build-windows.ps1), Android quyền INTERNET, checksum migration không phụ thuộc CRLF/LF | Đã merge, CI xanh |
| #2 | AI Copilot Phase 1–2 (migration 030), AI tắt mặc định, chế độ chỉ truy xuất | Đã merge, CI xanh |
| #3 | Administration Studio Phase A (backend, migration 040) + Phase B (giao diện) | Đã merge, CI xanh |
| #4 | PMO: Master Requirements Register, kế hoạch thực thi, 7 xlsx + 2 docx sinh từ `pmo/data/*.csv` | Đã merge, CI xanh; 7 xlsx tính lại bằng LibreOffice: 0 ô lỗi |
| #5 | Menu động MN-1 (migration 050), menu AI (051), menu Studio (052), Cơ cấu tổ chức | Đã merge, CI xanh |
| #6 | Ký APK/AAB bằng keystore (biến `VBP_KEYSTORE_*`), giải mã keystore từ GitHub Secrets trong `release.yml` | Xem PR #6 |

- Backend trên nhánh đã gộp đủ: **308/308 test đạt** (PostgreSQL 16 cục bộ). Flutter chỉ chạy qua CI GitHub (`flutter analyze`, `flutter test`, `flutter build web`): xanh trên từng PR. E2E trình duyệt chưa chạy lại sau khi gộp.
- D-22 (01/12): SUPER_ADMIN bắt buộc MFA + break-glass hồ sơ mật (migration 016, `POST /break-glass`), backend 335/335, Flutter 62/62 chạy cục bộ; **chưa có màn hình nhập lý do break-glass**, chưa chạy E2E trình duyệt.
- Microsoft 365 Copilot cách B + SSO Entra ID (05/12, nhánh `feature/m365-copilot`, migration 034): đã chạy với IdP giả lập; **chưa chạy trên tenant thật** (cần app registration, license Copilot, API qua DMZ, ATTT duyệt). Xem `docs/17-m365-copilot-sso.md`.
- Migration trên main: 001–016 (Core; 015 đề xuất cấu hình kiểm soát, 016 break-glass), 030 (AI), 040 (Studio), 050–052 (Menu). Core mới dùng 015–029; Menu tiếp từ 053.
- Quyết định giữ nguyên: TTMS và PO là một (D-01); ADR-001 giữ Modular Monolith (D-16).

## PMO 28/11/2026 (Master Requirements Reconciliation)

- Nguồn sự thật duy nhất cho yêu cầu, task, rủi ro, quyết định, kiểm thử: `pmo/data/*.csv`. Sinh lại toàn bộ báo cáo: `python3 pmo/generate.py` (cần openpyxl, python-docx, matplotlib).
- Register: **251 yêu cầu** (1 Superseded), trong đó 55 yêu cầu Menu Restructuring `REQ-MN-001…055` (ID cũ R-080…R-133), 16 yêu cầu Verified. WBS 243 task, effort còn lại **811–1674 ngày công** (range, không phải deadline).
- Báo cáo: pmo/output/ (7 xlsx: Master_Requirements_Register, Project_Master_Tracker, Requirements_Traceability_Matrix, Development_Roadmap, Quality_Assurance_and_Test_Tracker, Risk_and_Issue_Register, Final_Release_Checklist; 2 docx: Project_Status_and_Execution_Plan, Master_Software_Description_and_System_Specification).
- Lỗi mở: 6 defect (1 High: DEF-002; DEF-001 đã sửa trên main 9b5c86d). Release checklist Must đạt 2/26. Mức hiện tại: **Development In Progress**, chưa Release Candidate.
- Câu hỏi chờ Calvin: 0 mục. Ngày 29/11 Calvin ủy quyền "làm theo khuyến nghị nếu hợp lý": chốt D-22…D-30 (xem `DECISION_LOG.md`). Còn chờ **dữ liệu/hành động** (không phải quyết định): Q-01 quy chế thẩm quyền, Q-11 KPI do Phòng Mua sắm xác nhận, hạ tầng/chứng thư/hộp thư/thông số tích hợp do CNTT/Vietbank cung cấp (BLK-001…009).

**Cập nhật:** 27/11/2026  |  **Phiên bản:** 0.1.0 (v0.2 đang làm, xem mục 0)  |  **Giai đoạn:** 1 xong, 2 xong phần lõi (theo lộ trình 7 giai đoạn)

> Bộ hồ sơ điều hành: `MASTER_REQUIREMENTS.md`, `REQUIREMENTS_MATRIX.csv`, `DEVELOPMENT_BACKLOG.md`, `ISSUE_REGISTER.md`, `TEST_REPORT.md`, `HANDOVER.md`. Mức hiện tại: **Development In Progress**.

> **Chưa sẵn sàng Go-live.** Đây là bản nền tảng chạy được, dùng dữ liệu giả lập và logo tạm.

## 0a. Tái cấu trúc Menu & module (đã merge vào main qua PR #5, 28/11)

| Phase | Nội dung | Trạng thái |
|---|---|---|
| MN-1 | Menu động (8 menu bắt buộc + 10 menu, 46 submenu), Cấu hình Menu, Cơ cấu tổ chức động | **Xong, đã test** (backend 244/244, Flutter 29/29, E2E trình duyệt 13/13, nâng cấp DB có dữ liệu OK) |
| MN-2a | Ngân sách gốc (Budget Master), gói gắn ngân sách gốc với trần phân bổ, chi tiết hạng mục gói (migration 053) | **Xong, đã test** (backend 315/315, Flutter 62/62). Chưa chạy E2E trình duyệt. Nhánh `feature/menu-mn2-budget` |
| MN-2b | Excel Template 8 sheet, Import chuẩn / thông minh (rule-based), Mapping Profile, đối chiếu tổng (migration 054) | **Xong, đã test** (backend 347/347, Flutter 66/66). Chưa chạy E2E trình duyệt. AI gợi ý mapping chờ duyệt AI provider. Nhánh `feature/menu-mn2-budget` |
| MN-3 | Sổ TTNS ↔ nhiều PR (trần số tiền), Số PR / Budget ID / thụ hưởng / Technical Owner / đầu mối, line OEM–SKU–bảo hành, PR con kế thừa / riêng + tiêu chí tách, tiến độ PR gốc tự tính, SoD người duyệt ngân sách, 3 submenu mới (migration 055) | **Xong, đã test** (backend 369/369, Flutter 76/76). Chưa chạy E2E trình duyệt. Nhánh `feature/menu-mn3-pr` (xếp chồng trên MN-2) |
| MN-4a | RFI + RFx độc lập (liên kết PR sau), RFx Master / Item mở rộng, phiên bản báo giá, đánh giá TCO / trọng số kỹ thuật–thương mại, Savings / Cost Avoidance, Financial Calculation Dictionary, màn hình Savings (migration 056) | **Xong, đã test** (backend 378/378, Flutter 81/81). Chưa chạy E2E trình duyệt. Nhánh `feature/menu-mn4-rfx` (xếp chồng trên MN-3) |
| MN-4b | NCC đủ điều kiện theo ngành hàng + mời ngoại lệ, chính sách chi phí tránh được (Studio, chờ Tài chính xác nhận), giá benchmark, mẫu báo giá Excel + nhập file, mẫu thư mời RFx / TTMS (PDF), Price Benchmark (migration 057) | **Xong, đã test** (backend 393/393, Flutter 91/91, E2E trình duyệt MN-2 › MN-4: 35/35 + 42/42, `docs/test-reports/menu-e2e-mn2-mn4.md`). Nhánh `feature/menu-mn4b-sourcing` (xếp chồng trên MN-4a) |
| MN-5a | Gói mua sắm (Menu 06): thực thể gói + liên kết gói kế hoạch / PR, tài chính tự tổng hợp không cộng trùng, phạm vi + quyền `package.read` / `package.manage`, 10 submenu, danh sách / nhóm / Kanban, chi tiết 9 tab (migration 058) | **Xong, đã test** (backend 400/400, Flutter 96/96, E2E trình duyệt 34/34, `docs/test-reports/menu-mn5a.md`). Nhánh `feature/menu-mn5-package` (xếp chồng trên MN-4b) |
| MN-5b | HĐ tự gia hạn + hạn báo trước (cảnh báo, màn hình Gia hạn), lịch thanh toán theo sự kiện, chứng từ bắt buộc trước Đã thanh toán, dòng tiền kế hoạch / thực tế / dự báo, 7 tab gói còn lại, Tổng quan gói (migration 059) | **Xong, đã test** (backend 409/409, Flutter 104/104, E2E trình duyệt 40/40, `docs/test-reports/menu-mn5b.md`). Nhánh `feature/menu-mn5b-contract-payment` (xếp chồng trên MN-5a) |
| MN-6 | Hồ sơ NCC mở rộng, nhiều người liên hệ, người ký / uỷ quyền theo thời gian + người ký phía NCC trên HĐ (hiệu lực, hạn mức), lịch sử quan hệ tự tổng hợp, loại NCC cấu hình được, kho tài liệu tập trung (migration 060) | **Xong, đã test** (backend 417/417, Flutter 113/113, E2E trình duyệt 32/32, `docs/test-reports/menu-mn6.md`). Nhánh `feature/menu-mn6-vendor` (xếp chồng trên MN-5b). Due Diligence / Scorecard cấu hình (REQ-MN-044–045) làm ở MN-6b |
| MN-6b | Due Diligence có nguồn / xác minh (người xác minh khác người nhập), Scorecard theo tiêu chí cấu hình trong Studio (VENDOR_SCORECARD), 6 trạng thái NCC + đổi trạng thái qua đề nghị và phê duyệt, chặn giao dịch mới (migration 061) | **Xong, đã test** (backend 421/421, Flutter 123/123, E2E trình duyệt 29/29 + chạy lại MN-6 32/32, `docs/test-reports/menu-mn6b.md`). Nhánh `feature/menu-mn6b-vendor-dd` (xếp chồng trên MN-6) |
| MN-7 | Package Dashboard (dataset `package`, mẫu 10 widget, Menu 06), dashboard tuỳ chỉnh: kéo-thả sắp xếp, đổi rộng / cao, ẩn / hiện widget (migration 062) | **Xong, đã test** (backend 425/425, Flutter 128/128, E2E trình duyệt 18/18, `docs/test-reports/menu-mn7.md`). Nhánh `feature/menu-mn7-dashboard` (xếp chồng trên MN-6b) |
| MN-8 | Regression toàn bộ, build, bộ cài LAN offline cho một máy văn phòng (install / backup / cập nhật / khôi phục), sửa nút AI Copilot che nút Lưu | **Xong, đã test** (backend 425/425, Flutter 129/129, 13 E2E trình duyệt 338 kiểm tra, E2E LAN 15/15, diễn tập sao lưu / cập nhật / khôi phục, `docs/test-reports/menu-mn8.md`). Nhánh `feature/menu-mn8-lan-regression`. Script Windows chưa chạy thử trên Windows; iOS tuỳ chọn chưa làm |
| Nghiệm thu Menu | Bằng chứng Web cho 13 AT-MN PMO nêu; chức năng mới xem trước PDF (AT-MN-22); sửa drill-down mở hồ sơ, lỗi duyệt TTMS bị che, NCC Có điều kiện trong TTMS | **Xong, đã test** (backend 427/427, Flutter 131/131, 14 script E2E 397 kiểm tra gồm `acceptance-mn8.mjs` 59/59; `docs/test-reports/menu-acceptance-mn8.md`). AT-MN-35 Windows / Android / iOS vẫn Blocked |

## 0. Tiến độ v0.2 (đang làm, chưa phát hành)

| Hạng mục | Trạng thái |
|---|---|
| Backend: kế hoạch / danh mục, hợp đồng & thanh toán, tiếp nhận & SLA, bàn giao, thông báo & email (bộ chuyển thư GIẢ LẬP), KPI, Dashboard & Báo cáo | Đã lập trình; **206/206 test backend đạt** (18 file), `tsc` sạch |
| Giao diện Flutter: Dashboard & Báo cáo, KPI, Thông báo, **Kế hoạch / Ngân sách, TTMS / PO, Hợp đồng & Thanh toán, Gói mua sắm** | Đã lập trình; `flutter analyze` sạch, `flutter test` **17/17 đạt**, build web thành công. Trình duyệt: đã xem 4 màn hình mới với manager / buyer1 / auditor (không lỗi HTTP) và Dashboard/KPI/thông báo/drill-down từ trước. **Chưa kiểm tra trên trình duyệt:** luồng ghi (lập TTMS, tạo hợp đồng, thanh toán, bật/tắt gói), xuất CSV, hộp thoại lọc, trình tạo dashboard, báo cáo, giao diện tối, màn hình hẹp |
| Giao diện còn thiếu | Quản trị thông báo, cấp quyền hồ sơ, chứng từ thanh toán (tải lên), cổng NCC |
| Ma trận phân quyền | Đã sinh lại từ mã nguồn: 66 quyền (gồm 4 quyền AI, 3 quyền giao hàng), 19 vai trò |
| AI Copilot (đã merge vào main qua PR #2, 28/11) | Phase 1 + lõi Phase 2 đã lập trình: gateway, KB có phiên bản, AI Search, tra cứu dữ liệu qua Reporting Engine, Admin Console, Monitoring. Backend 253/253 test, Flutter 26/26, E2E trình duyệt 20/20. **Chưa gọi LLM thật** (chưa có provider được duyệt / khoá API), đang chạy chế độ tra cứu KB. Phase 3–5 chưa làm. Xem `docs/10-ai-copilot.md` |
| LLM nội bộ + thiết kế M365 Copilot (nhánh `feature/ai-onprem-llm`, 01/12) | Gói Docker tuỳ chọn Ollama / vLLM, hướng dẫn `docs/15-onprem-llm.md`, lọc khối `<think>`. Thiết kế kết nối Microsoft 365 Copilot `docs/16` chờ duyệt. **Chưa chạy với model thật** |
| AI Copilot vòng 2 (nhánh `feature/ai-copilot-2`, 28/11) | Thêm adapter Bedrock / Vertex AI; khung đánh giá Giai đoạn 5 (tab Đánh giá, bộ 16 câu khởi tạo, chế độ tra cứu 14/14 đạt, 2 bỏ qua); khung đề xuất hành động Giai đoạn 4 (Level 2/3, người dùng xác nhận mới chạy, mặc định tắt). Backend 280/280, Flutter 31/31, E2E 25/25. **Vẫn chưa gọi LLM thật**; Giai đoạn 3 và AI tạo báo cáo chưa làm |
| Stamp + phiếu trình ký PDF (PR) | Đã làm, đã test backend và xem PDF; chưa cho TTMS |
| Chặn yêu cầu thanh toán đợt khi mốc chưa nghiệm thu | Đã làm (backend, test, thông báo); chưa thử trên giao diện |
| Approval Matrix cấu hình, Maker-Checker | Đã làm (backend, UI, test). Mặc định 9 dải theo Calvin 28/11; số cấp mỗi dải giả lập |
| E2E (Docker) và bộ cài Windows / Android / iOS | Chưa chạy lại / chưa build |

## 0b. Administration Studio, Phase A + B (đã merge vào main qua PR #3, 28/11)

| Hạng mục | Trạng thái |
|---|---|
| Gap Analysis 35 yêu cầu chiến lược R-045…R-079 (`docs/11`), lộ trình kiến trúc (`docs/12`), ADR-001…004 | Đã viết; ADR-001 (giữ Modular Monolith) **Calvin đã chấp thuận 28/11** |
| Nền tảng cấu hình có quản trị (Maker › Checker › Approver, phiên bản, hiệu lực, rollback, xuất/nhập) | Đã triển khai + đã kiểm thử (backend) |
| Expression Engine an toàn (không eval), Custom Field 16 loại, Automation WHEN-IF-THEN qua outbox, Workflow định nghĩa + mô phỏng | Đã triển khai + đã kiểm thử (backend); Workflow **chưa điều khiển hồ sơ thật** |
| Giao diện Studio (Phase B) | Đã làm: danh sách, tạo, vòng đời phiên bản, giám sát Automation, Formula tester. Flutter 35/35, E2E 20/20 (1 lần 19/20, xem báo cáo). Trình soạn trực quan (form / canvas) chưa làm, hiện sửa JSON |
| Form động trong PR/Task (R-053 một phần, nhánh `feature/studio-dynamic-form`) | Đã làm: khối Thông tin bổ sung trong chi tiết PR / Task (xem + nhập 11 loại trường, khoá lạc quan, lỗi theo trường), trình soạn bộ trường dạng bảng trong Studio. Flutter 59/59 (sau khi gộp main), E2E `e2e/dynamic-form.mjs` 15/15. Chưa làm: bố cục kéo-thả, nhóm trường, xem trước theo vai trò; nhập ATTACHMENT / LOOKUP / DYNAMIC_TABLE |
| Bố cục form, nhóm trường, kéo-thả, xem trước theo vai trò (phần còn lại của R-053, nhánh `feature/studio-form-layout`) | Đã làm + đã kiểm thử: backend 328/328, Flutter 67/67, E2E `e2e/form-layout.mjs` 19/19. Chưa làm: nhập ATTACHMENT / LOOKUP / DYNAMIC_TABLE trên giao diện; chưa kiểm trên mobile |
| Kiểm thử | **261/261 test backend đạt** (25 file, 31 test mới), `tsc` sạch. Chi tiết: `docs/test-reports/admin-studio-phase-a.md` |
| Ma trận phân quyền | Sinh lại: 66 quyền, 20 vai trò (thêm BUSINESS_ADMIN), 25 cặp SoD |

## 1. Đã hoàn thành và đã kiểm thử

| Hạng mục | Kiểm thử |
|---|---|
| Kiến trúc, ERD, Permission Matrix, Workflow, Roadmap, API, Deployment (`docs/`) | Rà soát thủ công; sơ đồ Mermaid đã render thử không lỗi |
| Docker Compose: db + api + web, migration tự động | Chạy thật, cả 3 container healthy |
| Xác thực: mật khẩu, khoá tài khoản, rate limit, JWT, refresh xoay vòng, MFA TOTP, bắt buộc đổi mật khẩu | 12 test API + unit |
| RBAC 4 tầng, SoD, Maker-Checker, hồ sơ mật, cấp quyền theo hồ sơ | 16 test API + unit |
| PR: CRUD, workflow 14 trạng thái, Approval Matrix, deadline có lý do, đa tiền tệ, optimistic locking | 16 test API + 18 unit |
| Task / subtask / checklist / bình luận, phân công theo phạm vi | 7 test API |
| Audit trail chống sửa đổi (trigger + chuỗi hash) | 4 test API + unit |
| Dashboard theo vai trò | test API + E2E |
| Ứng dụng Flutter **bản Web**: Login, Đổi mật khẩu, Dashboard, PR, Task (bảng + Kanban), Người dùng & Ma trận quyền, Giới thiệu; sáng/tối; Việt/Anh; responsive | 6 test Flutter + E2E 18/18 |

Kết quả: **93/93 test backend đạt, 6/6 test Flutter đạt, E2E 18/18 đạt.** Coverage logic nghiệp vụ 81–96% (chi tiết: `docs/test-reports/phase1.md`).

## 2. Chưa hoàn thành

### Thuộc Giai đoạn 2 (còn lại)
- [ ] UI tạo / sửa / khoá người dùng và gán vai trò (API **đã có** và đã test)
- [ ] UI cấp / thu hồi quyền xem hồ sơ (API đã có)
- [ ] UI chỉnh Approval Matrix (API đã có)
- [x] UI bật / tắt MFA, quản trị đặt lại MFA (28/11)
- [ ] UI xem audit log (API đã có)
- [ ] Gantt, Calendar
- [ ] Import Excel/CSV (mapping, preview, kiểm tra trùng, rollback)
- [ ] Giữ phiên đăng nhập an toàn trên thiết bị (hiện token chỉ nằm trong bộ nhớ; tải lại trang phải đăng nhập lại)
- [ ] Đính kèm file cho task / PR

### Giai đoạn 3–7 (chưa bắt đầu)
- [ ] Nhà cung cấp, Due Diligence, Scorecard, Blacklist; RFQ, báo giá, so sánh giá, BOM/SKU, VAT; PO
- [ ] Hợp đồng, phụ lục, gia hạn, cảnh báo 30/60/90/180 ngày; kho tài liệu: đã có quét mã độc (tích hợp sẵn + ClamAV tuỳ chọn, chưa thử ClamAV), watermark PDF, link chia sẻ có hạn, giao diện tải lên/tải về (28/11); còn thiếu OCR, watermark ảnh/Office, giao diện chứng từ thanh toán
- [ ] SLA Engine theo ngày làm việc / ngày lễ, KPI, tài chính (budget, committed, actual, savings), báo cáo, Report Builder, xuất Excel/PDF, lập lịch gửi
- [ ] Cấu hình Admin: Custom Fields, Workflow, KPI/SLA, VAT, Report Templates, vai trò tuỳ chỉnh qua UI
- [ ] Thông báo in-app / email / push, escalation
- [ ] AI tuỳ chọn
- [ ] Tích hợp ERP, HRM, Microsoft 365, Teams, SharePoint, Power BI
- [ ] SSO / LDAP / AD; TLS; quản lý secret; backup / restore tự động; DR; monitoring
- [ ] User Manual, Admin Manual

## 3. Chưa kiểm thử

| Hạng mục | Lý do |
|---|---|
| Bản Windows (`ERP_Procurement.exe`, `ERP_Procurement_Setup.exe`) | Môi trường hiện tại là Linux, không có Windows + Visual Studio |
| Bản Android (APK/AAB) | Không có Android SDK, chưa có keystore |
| Bản iOS | Không có macOS / Xcode / tài khoản Apple Developer |
| Hiệu năng / tải | Chưa có kịch bản; dự kiến Giai đoạn 7 |
| Pentest, DAST, OWASP ASVS đầy đủ | Dự kiến Giai đoạn 7 (nên do bên độc lập thực hiện) |
| Backup / Restore, DR | Chưa triển khai |
| UAT với người dùng thật | Cần Phòng Mua sắm tham gia |
| Coverage frontend | Chưa đo |

Mã nguồn Flutter là một codebase cho cả 4 nền tảng, và tên ứng dụng / tên file thực thi đã được cấu hình sẵn: Windows `ERP_Procurement`, Android "Vietbank Procurement 360", iOS "VB Procurement". Tuy vậy, **chưa build và chưa chạy thử trên các nền tảng này.**

## 4. Bộ cài: cần gì để tạo

| Bộ cài | Cần có |
|---|---|
| `ERP_Procurement_Setup.exe` (Windows 10/11) | Máy Windows + Visual Studio 2022 (Desktop C++) + Flutter; chứng chỉ code signing; công cụ đóng gói (Inno Setup / MSIX) |
| APK / AAB (Android) | Android SDK + keystore phát hành (do Vietbank giữ) |
| iOS (TestFlight / App Store) | Máy macOS + Xcode; tài khoản Apple Developer của Vietbank; provisioning profile |
| Web (secure URL) | Máy chủ on-prem + tên miền nội bộ + chứng chỉ TLS |

## 5. Rủi ro và vấn đề mở

| # | Vấn đề | Ảnh hưởng | Đề xuất |
|:-:|---|---|---|
| 1 | Logo dùng chữ VB (Calvin chốt 28/11), chưa có Brand Guidelines | Thấp: chỉ ảnh hưởng nhận diện | Không cần hành động; có guideline thì thay `BrandLogo` / `BrandColors` |
| 2 | Ngưỡng 9 dải theo Calvin; cấp duyệt đặt tên Approver 1..5, số cấp mỗi dải là giả định | Phê duyệt sai thẩm quyền nếu dùng thật | Đổi qua màn hình cấu hình khi có quy chế thật |
| 3 | Rate limit lưu trong bộ nhớ của 1 instance API | Không chính xác khi chạy nhiều instance | Dùng Redis khi mở rộng |
| 4 | Token chỉ giữ trong bộ nhớ trình duyệt | Tải lại trang phải đăng nhập lại | Giai đoạn 2/6: cookie HttpOnly (Web), Keychain/Keystore (mobile) |
| 5 | Chưa có kho mã nguồn (Git remote) | Khó cộng tác và theo dõi phiên bản | Gắn repo GitHub/GitLab nội bộ |
| 6 | DB đã có dữ liệu không tự nhận quyền `config.*` mới | Quản lý / Admin không thấy Studio | Cấp quyền qua quản trị vai trò hoặc script khi triển khai Phase A |

## 6. Việc tiếp theo đề xuất

1. Hoàn tất phần UI còn lại của Giai đoạn 2: quản lý người dùng, cấp quyền hồ sơ, Approval Matrix, MFA, audit log, Gantt / Calendar.
2. Bắt đầu Giai đoạn 3: nhà cung cấp, RFQ, báo giá, PO.
3. Song song: nhận logo / Brand Guidelines và hạn mức phê duyệt thật từ Vietbank.
