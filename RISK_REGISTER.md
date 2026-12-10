# RISK REGISTER – VIETBANK PROCUREMENT 360

> Tệp sinh tự động bởi `pmo/generate.py` từ `pmo/data/*.csv` (v2.1, 28/11/2026). Không sửa tay: sửa CSV rồi chạy lại.


| ID | Loại | Mức | Tiêu đề | Trạng thái | Chủ trì | Hành động | Chặn phát hành |
|---|---|---|---|---|---|---|---|
| DEF-001 | Defect | High | Thanh toán không bị chặn khi mốc chưa nghiệm thu | Closed | Core (thread Xây dựng Vietbank Procurement 360, đang sửa 28/11) | Đã sửa main 9b5c86d: PARTIAL/FINAL/RETENTION cần biên bản nghiệm thu ACCEPTED (lỗi 422 ACCEPTANCE_REQUIRED); test API ttms-contract; PMO chạy lại backend 263/263 sau merge | Yes |
| DEF-002 | Defect | High | TTMS chưa dùng Approval Matrix cấu hình (9 dải) | Closed | Core | Đã sửa 09/12/2026: TTMS dùng chung approval_matrix (Maker-Checker), approval_rules ngừng dùng (PUT trả 410), migration 017, test API + unit + E2E acceptance-mn8 | Yes |
| DEF-003 | Defect | Medium | Phiếu trình ký/stamp chưa có cho TTMS và hợp đồng | Closed | Core | Đã làm 09/12/2026: GET /ttms/:id/approval-sheet + nút In phiếu trình ký. Hợp đồng không có bước duyệt trong hệ thống (duyệt qua TTMS, bản HĐ ký lưu kho tài liệu) nên không cần phiếu riêng | No |
| DEF-004 | Defect | Medium | Token chỉ giữ trong bộ nhớ | Open | Core | HttpOnly cookie (Web), flutter_secure_storage (mobile/desktop) | No |
| DEF-005 | Defect | Medium | Rate limit và job nền chạy trong bộ nhớ từng instance | Open | Core | Redis/advisory lock PostgreSQL cho job; rate limit phân tán | No |
| DEF-006 | Defect | Medium | DB đã triển khai không tự nhận quyền mới khi nâng cấp | Open | Core | Migration cấp quyền theo phiên bản; ghi vào hướng dẫn nâng cấp | Yes |
| DEF-007 | Defect | Low | Gantt chỉ hiển thị dạng bảng | Open | Core | Vẽ Gantt thật | No |
| DEF-008 | Defect | Medium | Đường dẫn /audit sai trên giao diện (đã sửa) | Closed | Core | Đã sửa 28/11, xem lại trên trình duyệt | No |
| DEF-009 | Defect | High | Lỗi triển khai Docker: thiếu thư mục tài liệu, nginx 2 MB (đã sửa) | Closed | Core | Đã sửa 28/11 và kiểm tra lại bằng Docker | No |
| BLK-001 | Blocker | Critical | Chưa có máy chủ / hạ tầng thật (UAT, Prod, DR) | Open | Calvin / CNTT Vietbank | Cấp VM/máy chủ on-prem, tên miền nội bộ, chứng chỉ TLS. D-34: HTTPS qua Cloudflare tạm hoãn, ưu tiên on-prem/LAN, ATTT phê duyệt | Yes |
| BLK-002 | Blocker | High | Chưa có chứng thư ký mã Windows | Open | Calvin | Mua/cấp chứng thư code signing (OV/EV) | Yes |
| BLK-003 | Blocker | High | Chưa có Android keystore phát hành | Open | Thread keystore Android | Tạo keystore do Vietbank giữ, nạp vào GitHub Secrets (D-25). Đang xử lý ở thread "Tạo keystore Android và ký APK thật" | Yes |
| BLK-004 | Blocker | High | Chưa có macOS/Xcode và Apple Developer Account | Open | Calvin | Đăng ký Apple Developer (tổ chức) + runner macOS | Yes |
| BLK-005 | Blocker | High | Chưa có SMTP/hộp thư muasam@, hoidongquanlymuasam@ | Open | Calvin / CNTT | Cấp hộp thư + SMTP relay nội bộ / Graph API | Yes |
| BLK-006 | Blocker | High | Hạn mức phê duyệt thật chưa cấp | Open | Calvin | Cung cấp quy chế thẩm quyền phê duyệt | Yes |
| BLK-007 | Blocker | Medium | Chưa có logo chính thức / Brand Guidelines | Closed | Calvin | Gửi file logo SVG/PNG + mã màu/font | Yes |
| BLK-008 | Blocker | Medium | Chưa có AI provider được phê duyệt và API key | Open | Thread AI / CNTT | Chọn on-prem LLM hoặc dịch vụ được duyệt. D-35: đã chốt LLM mã nguồn mở on-prem + Microsoft Copilot; còn chờ hạ tầng (GPU, license M365). D-36 (06/12): Calvin đã duyệt hướng AI, license M365 Copilot, máy chủ GPU; không còn chờ quyết định ngân sách; còn chờ ATTT/Pháp chế duyệt luồng dữ liệu, mua sắm máy chủ GPU, app registration Entra, mở API qua DMZ (checklist IT: claude.ai/artifact/VgnRbZkZuZ2bkfJ3kRuuPp) | No |
| BLK-009 | Blocker | Medium | Chưa có thông tin hệ thống đích ERP/HRM/AD/Finance | Open | Calvin / CNTT | Cung cấp API/tài liệu hệ thống đích | No |
| RSK-001 | Risk | High | Luồng ghi trên trình duyệt phần lớn chưa kiểm thử | Open | Core / QA | Bộ E2E Playwright cho luồng ghi chính trước Release Candidate | Yes |
| RSK-002 | Risk | High | Phạm vi Low-code/Microservices rất lớn so với nguồn lực | Open | Calvin / PMO | Sắp thứ tự theo Critical Path (lõi trước), không viết lại toàn bộ; quyết định Q-04 | No |
| RSK-003 | Risk | Medium | Nhiều nhánh song song (AI, bộ cài, Admin Studio, Menu, PMO) sửa cùng file | Open | PMO | Merge sớm PR #1; quy ước dải ID R-045+; số migration theo dải; rebase thường xuyên | No |
| RSK-004 | Risk | High | SUPER_ADMIN toàn quyền mâu thuẫn nguyên tắc Admin không đọc hồ sơ mật | Open | Calvin | MFA bắt buộc, break-glass, cảnh báo khi dùng; quyết định Q-02 | Yes |
| RSK-005 | Risk | High | Chưa pentest / DAST / quét container | Open | QA / bên độc lập | ZAP + pentest độc lập trước Go-live | Yes |
| RSK-006 | Risk | High | Chưa kiểm thử tải / đồng thời / NFR chưa có ngưỡng | Open | QA | Duyệt ngưỡng NFR (Q-09), kịch bản k6 | Yes |
| RSK-007 | Risk | Critical | Chưa có Backup/Restore, DR | Open | Core / CNTT | Script pg_dump + restore thử + đo RPO/RTO | Yes |
| RSK-008 | Risk | Medium | Chỉ tiêu KPI, trọng số, baseline savings là giả lập | Open | Calvin / Phòng Mua sắm | Phòng xác nhận chỉ tiêu, baseline | Yes |
| RSK-009 | Risk | Medium | Giá trị pháp lý stamp thay chữ ký số chưa được Pháp chế xác nhận | Closed | Calvin / Pháp chế | Pháp chế xác nhận bằng văn bản | No |
| RSK-010 | Risk | Medium | ClamAV chưa thử; quét mã độc tích hợp chỉ cơ bản | Open | Core | Bật CLAMAV_HOST và test trước Go-live | Yes |
| RSK-011 | Risk | Low | Không chạy lại được Flutter test trong môi trường rà soát | Open | PMO | Dùng CI làm bằng chứng; chạy lại khi có Flutter SDK | No |
| RSK-012 | Risk | Medium | Bản build Windows mới nhất chưa cài thử | Open | Build Windows | Cài thử bản mới, nâng cấp CSDL, đăng nhập; Calvin cài thử bộ cài LAN trên máy khác. 06/12: bộ cài LAN (PR #25) đã cài thử trên máy sạch Linux và truy cập từ máy khác qua IP LAN (lan-smoke 15/15); script Windows .ps1 vẫn chưa chạy trên Windows | No |
| RSK-013 | Risk | Medium | Android APK chưa thử trên điện thoại | Open | Build Windows | Cài APK trên thiết bị thật trỏ tới API truy cập được | No |
| RSK-014 | Risk | Low | Coverage nhánh (branches) 70%, module master 69,9% lines | Open | Core | Bổ sung test master, users, contracts | No |
| ISS-001 | Issue | Medium | PR #1–#5 đã merge vào main (28/11) | Closed | Calvin | Đã merge theo thứ tự PR #1…#5 (Q-13); hồi quy toàn hệ thống theo T-QA-002 | No |
| ISS-002 | Issue | Low | Chưa có nguyên văn các Master/Supplementary Prompt cũ trước phiên đầu | Open | Calvin | Calvin cung cấp nếu có tài liệu khác | No |
| ISS-003 | Issue | Low | Chưa trả lời: tài khoản demo SUPER_ADMIN; MFA bắt buộc SUPER_ADMIN (dashboard theo gói đã có trong đặc tả Menu) | Open | Calvin | Quyết định Q-02, Q-12 | No |
| RSK-015 | Risk | Medium | Kiểm soát nghiệm thu trước thanh toán có thể nới lỏng | Closed | Core / Calvin | Giới hạn ai được đổi cài đặt (Maker-Checker, audit); cân nhắc chỉ cho biên bản chung mở mốc FINAL / ĐÃ XỬ LÝ 28/11: biên bản chung chỉ mở khoá FINAL; đổi payment.require_acceptance qua đề xuất Maker-Checker (master /control-settings, migration 015) có audit; test trong ttms-contract.test.ts. Chưa có màn hình giao diện cho đề xuất này. | No |

## Quyết định cần Calvin

| ID | Câu hỏi | Đề xuất |
|---|---|---|
| Q-01 | Xác nhận số cấp duyệt cho từng dải trong Approval Matrix 9 dải (tên cấp đã chốt Approver 1…9, DECISION_LOG D-14) | Gửi quy chế thẩm quyền; UAT có thể dùng tạm ngưỡng giả lập |
| Q-02 | SUPER_ADMIN có giữ toàn quyền? Có bắt buộc MFA và tạo tài khoản demo? | Giữ theo CR 27/11 nhưng bắt buộc MFA, break-glass có lý do, cảnh báo Auditor; không tạo tài khoản demo SUPER_ADMIN |
| Q-03 | Chấp thuận kiến trúc: Modular Monolith hiện tại + tách service theo giai đoạn (strangler), không viết lại | Theo giai đoạn: tách Notification/Automation, Document, AI, Integration trước |
| Q-04 | Thứ tự bàn giao Low-code (không bỏ yêu cầu, chỉ sắp thứ tự) | Đợt 1: Config Governance, Dynamic Field, Role/Permission, Master Data, Notification/SLA/KPI config; Đợt 2: Visual Workflow Builder, Form Builder, Document Template |
| Q-05 | Hạ tầng: cấu hình máy chủ/VM, tên miền nội bộ, chứng chỉ TLS, môi trường UAT/Prod/DR | On-prem VM Linux + Docker Compose cho UAT; HA/DR theo quy chuẩn CNTT |
| Q-06 | Mua chứng thư ký mã Windows, keystore Android, Apple Developer Account | Mua đứng tên Vietbank; UAT nội bộ tạm dùng bản chưa ký |
| Q-07 | Cấp hộp thư muasam@ / hoidongquanlymuasam@ và SMTP/Graph | SMTP relay nội bộ, chỉ gửi nội bộ |
| Q-08 | Chọn AI provider (on-prem LLM hay dịch vụ được duyệt) | Release 1 bật User Guide dạng truy xuất; chọn on-prem LLM cho Phase 6 |
| Q-09 | Duyệt ngưỡng NFR đề xuất (p95 API < 500 ms, 200 người dùng đồng thời, Availability 99,5%, RPO 15 phút, RTO 4 giờ) | Duyệt làm ngưỡng UAT, điều chỉnh theo quy mô thật |
| Q-10 | Logo chính thức + Brand Guidelines | Dùng chữ VB trắng trong khung vàng trên nền xanh; không cần logo chính thức |
| Q-11 | Xác nhận chỉ tiêu KPI, trọng số, định nghĩa baseline savings | Phòng Mua sắm xác nhận trước UAT |
| Q-12 | Có cần dashboard theo chiều Loại gói? | Đặc tả Menu yêu cầu dashboard và lọc theo gói mua sắm |
| Q-13 | Review và merge PR #3 (Admin Studio), PR #5 (Menu) vào main (PR #1–#4 đã merge 28/11) | Merge sau khi hoàn thiện UI và hồi quy đạt |
| Q-14 | Pháp chế xác nhận stamp + phiếu ký tay thay chữ ký số | Không cần Pháp chế xác nhận; in để ký tay hoặc dùng stamp họ tên + thời gian |
| Q-15 | Cung cấp thông tin hệ thống đích (AD/SSO, ERP, HRM, Finance, Data Warehouse) | Cung cấp AD/SSO trước (bảo mật), các hệ thống khác Phase 5 |
| Q-16 | Xác nhận tạm không làm iOS (DECISION_LOG D-15 đang chờ) trong khi đặc tả Menu AT-MN-35 yêu cầu kiểm thử Windows, Web, iOS và Android | UAT: bản web (PWA) trên Safari iPhone; app iOS thật sau UAT khi có Mac + Apple Developer |
| Q-17 | Đặc tả Menu §23 tách TTMS (hồ sơ trình) và PO (đơn đặt hàng), không bắt buộc 1-1; trước đây DECISION_LOG D-01 "TTMS chính là PO". Áp dụng đặc tả mới? | Một thực thể TTMS/PO; "1 PR nhiều PO" làm bằng nhiều TTMS lấy dòng từ cùng một PR |
