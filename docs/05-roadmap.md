# 05. Lộ trình triển khai (Roadmap)

> Theo Master Prompt mục 13: Architecture → RBAC/PR/Task → Vendor/PO → Contract/Document → KPI/SLA/Finance/Reporting → Mobile/AI → Testing/Deployment.
> Mỗi giai đoạn phải có code chạy được, tiêu chí nghiệm thu và kết quả kiểm thử thật.
> Thời lượng là **ước tính** cho 1 nhóm nhỏ, chưa phải cam kết, và phụ thuộc thời gian phản hồi của Vietbank.

## Tổng quan

| GĐ | Nội dung | Trạng thái | Ước tính |
|:-:|---|---|---|
| 1 | Kiến trúc, ERD, Permission Matrix, Workflow, khung hạ tầng | **Xong (bản 0.1.0)** | — |
| 2 | RBAC, PR, Task, Dashboard, Audit | **Xong phần lõi**. Còn hạng mục UI ghi ở dưới. | 1–2 tuần cho phần còn lại |
| 3 | Nhà cung cấp, RFQ, báo giá, so sánh giá (PO chính là TTMS, đã có ở v0.2) | Chưa bắt đầu | 4–5 tuần |
| 4 | Hợp đồng, kho tài liệu, watermark, chia sẻ có thời hạn | Chưa bắt đầu | 5–6 tuần |
| 5 | KPI/SLA Engine, tài chính, báo cáo, cấu hình Admin | Chưa bắt đầu | 5–6 tuần |
| 6 | Mobile, thông báo, AI tuỳ chọn | Chưa bắt đầu | 3–4 tuần |
| 7 | Kiểm thử tổng thể, bảo mật, hiệu năng, bộ cài, triển khai | Chưa bắt đầu | 3–4 tuần |

## GĐ 1 – Kiến trúc (xong)

- Tài liệu: `01-architecture.md`, `02-erd.md`, `03-permission-matrix.md`, `04-workflow.md`, `05-roadmap.md`, `06-api.md`, `07-deployment.md`.
- Hạ tầng: Docker Compose (PostgreSQL 16, API Node/Fastify, Web nginx), migration có checksum, seed dữ liệu mô phỏng.

**Nghiệm thu:** `docker compose up` chạy được cả 3 container ở trạng thái healthy; migration chạy lặp lại không lỗi. Đã đạt (xem `test-reports/phase1.md`).

## GĐ 2 – RBAC, PR, Task (phần lõi xong)

Đã có:
- Đăng nhập, MFA TOTP, khoá tài khoản, refresh token xoay vòng, bắt buộc đổi mật khẩu lần đầu (có màn hình).
- RBAC 4 tầng, SoD, Maker-Checker, hồ sơ mật, cấp quyền theo hồ sơ.
- PR: CRUD, workflow 14 trạng thái, Approval Matrix nhiều bước, lịch sử, đổi deadline có lý do, đa tiền tệ.
- Task / Subtask, checklist, bình luận, Kanban.
- Dashboard theo vai trò, audit trail có chuỗi hash.

Còn lại:
- UI tạo / sửa người dùng và gán vai trò (API đã có).
- UI chỉnh Approval Matrix (API đã có).
- UI cấp quyền xem hồ sơ (API đã có).
- UI bật MFA (API đã có).
- UI xem audit log (API đã có).
- Đính kèm file cho PR / task.
- Gantt, Calendar.
- Import Excel/CSV.
- Lưu phiên đăng nhập an toàn trên thiết bị (hiện chỉ giữ trong bộ nhớ).

**Nghiệm thu:** test RBAC chứng minh không vượt quyền (đã có 93 test backend đạt); E2E đăng nhập / PR / Task đạt (18/18); UAT với 3–5 người dùng thật của phòng Mua sắm (**chưa làm**).

## GĐ 3 – Nhà cung cấp, RFQ và so sánh giá

- Hồ sơ NCC: pháp lý, MST, liên hệ, loại OEM/Distributor/SI, ngành hàng, chứng chỉ, năng lực.
- Due Diligence, Risk Rating, Conflict of Interest, danh sách Approved/Blacklist (có Maker-Checker).
- Vendor Scorecard với trọng số tuỳ chỉnh.
- RFQ/RFP, mời thầu, nhận báo giá (BOM/SKU, VAT, ETA, bảo hành, hiệu lực), bảng so sánh giá, lịch sử đàm phán.
- PO chính là TTMS (đã làm ở v0.2: liên kết PR, khoá giá trị sau khi duyệt). GĐ 3 chỉ nối TTMS với kết quả RFQ / so sánh giá.

**Nghiệm thu:** tính VAT và tổng giá đúng (có test số liệu); không chọn được NCC trong Blacklist; so sánh giá xuất Excel.

## GĐ 4 – Hợp đồng và tài liệu

- Hợp đồng, phụ lục, phiên bản, Contract Owner, hiệu lực, gia hạn, thanh lý, bảo lãnh, penalty.
- Contract Calendar, Renewal Pipeline, cảnh báo 30/60/90/180 ngày.
- Kho tài liệu: upload, preview, tìm kiếm, OCR, quản lý phiên bản, quyền xem / tải / in / chia sẻ.
- Quét mã độc khi upload.
- Link PDF có thời hạn, thu hồi được. Watermark động phía server (tên/email người nhận, thời gian, Document ID, Tracking ID, Confidential). Giữ nguyên file gốc và chữ ký số. Ghi log truy cập.

**Nghiệm thu:** watermark đúng trên mọi trang; link hết hạn bị từ chối; file gốc giữ nguyên hash; log truy cập đầy đủ.

## GĐ 5 – KPI/SLA, tài chính, báo cáo

- SLA Engine theo ngày làm việc / ngày lễ. Tách Total Lead Time, Procurement Processing Time và thời gian chờ từng bên. Tạm dừng SLA phải có lý do và phê duyệt.
- KPI: PR hoàn thành, SLA Compliance, Productivity, Cycle Time, Savings, Quality, Rework, Overdue.
- Tài chính: Approved Budget, Committed, Actual, Remaining, Variance, Savings, Cost Avoidance, TCO, có baseline rõ ràng và không tính trùng.
- Báo cáo (Daily/Weekly/Monthly, PR Aging, Budget vs Actual…), Report Builder, xuất Excel/PDF, lập lịch gửi theo quyền.
- Cấu hình Admin: Custom Fields, Workflow, KPI/SLA, VAT, Report Templates, vai trò tuỳ chỉnh.

**Nghiệm thu:** bộ test số liệu SLA (ngày lễ, tạm dừng) và tài chính (không tính trùng) đạt 100%; coverage logic nghiệp vụ ≥ 80%.

## GĐ 6 – Mobile, thông báo, AI

- Tối ưu giao diện Android/iOS, lưu token an toàn (Keychain/Keystore), biometric.
- Thông báo in-app, email, push: deadline 24/48h, quá hạn, SLA, phê duyệt, hết hạn báo giá / hợp đồng, thanh toán, escalation.
- AI tuỳ chọn, có thể tắt: phân tích tiến độ, giá, rủi ro; soạn email / báo cáo. Luôn dẫn nguồn, không tự phê duyệt, không gửi dữ liệu mật ra ngoài (ưu tiên mô hình triển khai nội bộ).
- Tích hợp Microsoft 365 / Teams / SharePoint / Power BI, ERP / HRM (cần thông tin hệ thống của Vietbank).

## GĐ 7 – Kiểm thử và triển khai

- Kiểm thử hiệu năng, bảo mật (OWASP ASVS/MASVS, pentest độc lập), backup/restore, DR, đa nền tảng, regression, UAT.
- Bộ cài:
  - Windows: `ERP_Procurement_Setup.exe`, `ERP_Procurement.exe`, shortcut, uninstaller, ký số.
  - Android: APK/AAB.
  - iOS: TestFlight / App Store.
- Bộ triển khai server: Setup Wizard, auto-start, cập nhật có chữ ký, rollback, backup, monitoring.
- User Manual, Admin Manual.
- SSO/LDAP/AD, TLS nội bộ, quản lý secret (Vault hoặc tương đương).

**Điều kiện Go-live:** không còn lỗi Critical/High; pentest đạt; diễn tập khôi phục đạt; UAT ký nghiệm thu.

## Phụ thuộc từ phía Vietbank / Calvin

| # | Cần cung cấp | Dùng cho | Hạn cần |
|:-:|---|---|---|
| 1 | File logo chính thức (SVG/PNG nền trong) + Brand Guidelines (mã màu, font) | Login, Splash, Dashboard, App Icon, báo cáo | Trước GĐ 7, càng sớm càng tốt |
| 2 | Hạn mức phê duyệt thật, danh sách loại PR, ngành hàng, đơn vị | Approval Matrix, master data | GĐ 2–3 |
| 3 | Máy Windows có Visual Studio 2022 + chứng chỉ ký mã (code signing) | Bộ cài Windows | GĐ 7 |
| 4 | Android SDK + keystore phát hành | APK/AAB | GĐ 6–7 |
| 5 | Máy macOS + Xcode + tài khoản Apple Developer | iOS / TestFlight | GĐ 6–7 |
| 6 | Thông tin SSO/AD, SMTP, máy chủ on-prem, chứng chỉ TLS | Triển khai | GĐ 7 |
| 7 | Kho mã nguồn (GitHub/GitLab nội bộ) | Quản lý phiên bản, CI | Ngay khi có thể |
