# DECISION LOG

| ID | Ngày | Quyết định / giả định | Nguồn |
|---|---|---|---|
| D-01 | 27/11/2026 | TTMS chính là PO; một TTMS gộp được nhiều PR / PR con | Calvin |
| D-02 | 27/11/2026 | Director có toàn bộ quyền; thêm SUPER_ADMIN toàn quyền, không đi cùng AUDITOR (SoD) | Calvin |
| D-03 | 27/11/2026 | "Gói mua sắm" là phân loại Admin tuỳ chỉnh; 3 chế độ giá ITEMIZED / LUMP_SUM / MIXED; 10 loại mặc định | Calvin |
| D-04 | 27/11/2026 | Dòng gói trong TTMS tham chiếu `pr_id`, giá trị kiểm theo ngân sách PR (không cần đơn giá) | Giả định kỹ thuật, theo D-03 |
| D-05 | 27/11/2026 | PR đã có dòng hàng thì TTMS phải chọn dòng (`PR_HAS_LINES`) | Giả định, cần Calvin xác nhận nếu muốn khác |
| D-06 | 27/11/2026 | Bộ chuyển email GIẢ LẬP tới khi có hộp thư và phê duyệt | Directive §11 |
| D-07 | 27/11/2026 | Chỉ tiêu KPI mặc định là giả lập, chờ Phòng Mua sắm xác nhận | Giả định |
| D-08 | 27/11/2026 | Admin thường không đọc hồ sơ / tài chính / phê duyệt | CLAUDE.md quy tắc 5 |
| D-09 | 27/11/2026 | Tiền lưu `numeric`, API trả chuỗi | CLAUDE.md quy tắc 6 |
| D-10 | 27/11/2026 | Khi xung đột, ưu tiên yêu cầu mới nhất của Calvin | Directive §4 |
| D-11 | 28/11/2026 | Không dùng chữ ký số. Xác nhận phê duyệt bằng **stamp** ghi tên người duyệt + ngày giờ; có phiếu trình ký PDF để in và ký tay bằng bút. Giữ Maker-Checker, SoD và audit. Calvin xác nhận (28/11): không cần Pháp chế xác nhận vì sẽ in PO / báo cáo để ký tay bằng bút hoặc dùng stamp (họ tên đầy đủ người duyệt + thời gian) | Calvin (Change Request 28/11, xác nhận 28/11) |
| D-12 | 28/11/2026 | Approval Matrix mặc định 5 cấp (Trưởng phòng, Giám đốc Mua sắm, HĐQLMS, Phó Chủ tịch, Chủ tịch); thêm cấp, đổi ngưỡng tiền, đổi vai trò / người chỉ định qua màn hình cấu hình. Thay đổi đi theo Maker-Checker: `master.manage` đề xuất, `master.approve_config` (Director) khác người đề xuất mới duyệt. Ngưỡng tiền là GIẢ LẬP, chờ số liệu thật của Vietbank | Calvin (28/11) |
| D-13 | 28/11/2026 | Logo: không cần logo chính thức. Dùng chữ **VB** trắng trong khung vàng trên nền xanh Blue (hiện đã là `BrandLogo`), hoặc chỉ chữ VB trắng. Thay yêu cầu "logo chính thức" | Calvin (28/11) |
| D-14 | 28/11/2026 | Approval Matrix mặc định đổi sang **9 dải**: ≤50 triệu, ≤100 triệu, ≤200 triệu, ≤300 triệu, ≤500 triệu, ≤1 tỷ, ≤1,5 tỷ, ≤2 tỷ, >2 tỷ. Biên là **bao gồm** (đúng 50 triệu thuộc dải ≤50 triệu). Số cấp duyệt mỗi dải (1,1,2,2,2,2,3,4,5) là GIẢ LẬP; tên cấp mặc định **Approver 1 đến Approver 5** (Calvin 28/11: không cần chức danh thật, cứ đặt Approver 1...9). Vẫn gắn tạm 5 vai trò sẵn có; thêm cấp đến Approver 9, đổi tên, vai trò, người chỉ định qua màn hình cấu hình (Maker-Checker, audit). CSDL đã có ma trận cũ không tự đổi, phải đề xuất thay đổi qua màn hình cấu hình | Calvin (28/11), phần số cấp là giả định |
| D-15 | 28/11/2026 | iOS: giai đoạn UAT dùng **bản web (PWA) trên Safari iPhone**, không cần Mac / Apple Developer. App iOS thật vẫn trong kế hoạch, làm sau UAT khi có Mac và Apple Developer (99 USD/năm). Android: keystore tự tạo miễn phí. Windows: chưa có chứng chỉ ký thì cài được nhưng Windows cảnh báo | Calvin (28/11) cho iOS; phần còn lại là đề xuất |
| D-16 | 28/11/2026 | Giữ Modular Monolith, không tách Microservices hàng loạt; tách theo Strangler khi đạt tiêu chí (ADR-001). Dữ liệu tài chính lõi ở một database | Calvin chấp thuận 28/11/2026 |
| D-17 | 28/11/2026 | Mọi cấu hình Low-code đi qua nền chung: người soạn ≠ người kiểm tra ≠ người phê duyệt; phiên bản đã publish bất biến; rollback tạo phiên bản mới (ADR-002) | Theo §2, §16 của Calvin |
| D-18 | 28/11/2026 | Công thức / điều kiện dùng Safe Expression Engine tự viết, không eval, không regex tuỳ ý (ADR-003) | Theo §16 |
| D-19 | 28/11/2026 | Automation dùng Transactional Outbox; hành động APPROVE/PAY/COMMIT/SIGN/AWARD bị cấm (ADR-004) | Theo §6, §12 |
| D-20 | 28/11/2026 | Custom Field lưu jsonb một dòng / bản ghi (`entity_custom_data`), kèm phiên bản cấu hình đã kiểm tra; trường có dữ liệu không xoá được, chỉ đánh dấu ngừng sử dụng | Giả định kỹ thuật |
| D-21 | 28/11/2026 | Migration Admin Studio đánh số 040 để không đụng dải của Core (015+) và AI (030). Mã yêu cầu chiến lược R-045…R-079 (thống nhất với thread PMO) | Phối hợp giữa các thread |
| D-22 | 29/11/2026 | SUPER_ADMIN giữ toàn quyền theo CR 27/11, kèm kiểm soát bù: **bắt buộc MFA**, truy cập hồ sơ mật kiểu break-glass phải nhập lý do, mỗi lần truy cập gửi cảnh báo cho Auditor; **không** tạo tài khoản demo SUPER_ADMIN. Phần mã (MFA, break-glass, cảnh báo) giao thread Core (Q-02) | Calvin 29/11: "nếu logic và tốt hơn thì làm theo Claude" (theo khuyến nghị PMO) |
| D-23 | 29/11/2026 | Low-code bàn giao 2 đợt, không bỏ yêu cầu nào. Đợt 1: Config Governance, Dynamic Field, Role/Permission, Master Data, cấu hình Notification/SLA/KPI. Đợt 2: Visual Workflow Builder, Form Builder kéo-thả, Document Template (Q-04) | Calvin 29/11: "nếu logic và tốt hơn thì làm theo Claude" (theo khuyến nghị PMO) |
| D-24 | 29/11/2026 | Hạ tầng UAT: VM Linux on-prem + Docker Compose; HA/DR cho Production theo quy chuẩn CNTT Vietbank. Vẫn cần CNTT cấp VM, tên miền nội bộ, chứng chỉ TLS (BLK-001 còn mở) (Q-05) | Calvin 29/11: "nếu logic và tốt hơn thì làm theo Claude" (theo khuyến nghị PMO) |
| D-25 | 29/11/2026 | Chứng thư ký mã Windows, keystore Android, Apple Developer mua/đăng ký đứng tên Vietbank. UAT nội bộ tạm dùng bản chưa ký (Windows cảnh báo SmartScreen). Việc mua do Vietbank thực hiện (BLK-002/003/004 còn mở) (Q-06) | Calvin 29/11: "nếu logic và tốt hơn thì làm theo Claude" (theo khuyến nghị PMO) |
| D-26 | 29/11/2026 | Email dùng SMTP relay nội bộ, chỉ gửi trong miền nội bộ; bộ chuyển email giả lập giữ tới khi CNTT cấp hộp thư muasam@ / hoidongquanlymuasam@ (BLK-005 còn mở) (Q-07) | Calvin 29/11: "nếu logic và tốt hơn thì làm theo Claude" (theo khuyến nghị PMO) |
| D-27 | 29/11/2026 | AI: Release 1 chỉ bật chế độ tra cứu (User Guide, không sinh nội dung) và **không gửi dữ liệu nghiệp vụ ra provider bên ngoài**. Phase 6 ưu tiên LLM on-prem; chỉ dùng provider đám mây (adapter Bedrock / Vertex đã có trong mã) khi CNTT, Bảo mật và Pháp chế duyệt theo quy định thuê ngoài / điện toán đám mây của NHNN, qua kết nối riêng. BLK-008 còn mở (Q-08) | Calvin 29/11: "nếu logic và tốt hơn thì làm theo Claude" (theo khuyến nghị PMO) |
| D-28 | 29/11/2026 | Duyệt ngưỡng NFR làm tiêu chí UAT: p95 API < 500 ms, 200 người dùng đồng thời, Availability 99,5%, RPO 15 phút, RTO 4 giờ; điều chỉnh theo quy mô thật sau UAT (Q-09) | Calvin 29/11: "nếu logic và tốt hơn thì làm theo Claude" (theo khuyến nghị PMO) |
| D-29 | 29/11/2026 | Tạm dùng cho UAT: số cấp duyệt giả lập (1,1,2,2,2,2,3,4,5 theo 9 dải D-14) và bộ KPI/baseline savings mặc định (D-07). Bản chính thức vẫn chờ quy chế thẩm quyền và Phòng Mua sắm xác nhận trước Go-live (Q-01; Q-11) | Calvin 29/11: "nếu logic và tốt hơn thì làm theo Claude" (theo khuyến nghị PMO) |
| D-30 | 29/11/2026 | Thứ tự tích hợp: AD/SSO trước (bảo mật), ERP/HRM/Finance/Data Warehouse ở Phase 5. Vẫn cần CNTT cung cấp thông số hệ thống đích (BLK-009 còn mở) (Q-15) | Calvin 29/11: "nếu logic và tốt hơn thì làm theo Claude" (theo khuyến nghị PMO) |
| D-31 | 05/12/2026 | Chọn Vendor: khi không chọn Vendor được hệ thống khuyến nghị (TCO thấp nhất; hoặc tổng điểm cao nhất nếu đánh giá có trọng số) thì **bắt buộc nhập lý do**, lưu audit và hiển thị cho cấp duyệt. AI không tự chọn Vendor (REQ-MN-021) | Calvin 05/12: "giao Claude quyết định hết" (theo khuyến nghị PMO) |
| D-32 | 05/12/2026 | Cost Avoidance mặc định = bình quân báo giá ban đầu − giá chốt; công thức là tham số cấu hình (Administration Studio), không hard-code. Chờ Khối Tài chính xác nhận trước UAT; Savings vẫn theo baseline (D-07) và không tính trùng (REQ-MN-026, REQ-CP-036) | Calvin 05/12: "giao Claude quyết định hết" (theo khuyến nghị PMO) |
| D-33 | 05/12/2026 | Menu: tiếp tục MN-4b…MN-8 không chờ merge từng PR; bổ sung E2E trình duyệt cho các AT-MN. AT-MN chỉ đặt Passed khi E2E trình duyệt đạt (REQ-MN-*) | Calvin 05/12: "giao Claude quyết định hết" (theo khuyến nghị PMO) |
| D-34 | 05/12/2026 | HTTPS qua Cloudflare tạm hoãn. Ưu tiên triển khai on-prem/LAN nội bộ Vietbank với TLS nội bộ; mọi phương án đưa ứng dụng ra Internet phải được ATTT phê duyệt (BLK-001, D-24) | Calvin 05/12: "giao Claude quyết định hết" (theo khuyến nghị PMO) |
| D-35 | 05/12/2026 | Nhà cung cấp AI tạm thời: **LLM mã nguồn mở tự host on-prem** (Ollama/vLLM) là provider mặc định, dữ liệu không rời Vietbank; **Microsoft Copilot** dùng qua Teams/M365 với API plugin chỉ đọc, SSO Entra ID, theo quyền người hỏi. AI vẫn tắt mặc định, chạy chế độ tra cứu tới khi hạ tầng sẵn sàng. Không còn chờ phê duyệt chọn provider; còn chờ hạ tầng (máy chủ GPU, license M365). Đóng Q-08, cập nhật BLK-008; thay thế hướng "chờ provider được duyệt" của D-27 (thread AI, PR #12) | Calvin 05/12: "NCC AI thì sẽ dùng tạm Copilot và opensource" |

## Câu hỏi chờ quyết định (Q-xx, chưa phải quyết định)

Nguồn: `pmo/data/decisions.csv`. Khi Calvin trả lời, thêm dòng D-nn ở bảng trên và đổi trạng thái câu hỏi.

| ID | Câu hỏi | Khuyến nghị | Trạng thái |
|---|---|---|---|
| Q-01 | Xác nhận số cấp duyệt cho từng dải trong Approval Matrix 9 dải (tên cấp đã chốt Approver 1…9, DECISION_LOG D-14) | Gửi quy chế thẩm quyền; UAT có thể dùng tạm ngưỡng giả lập | Chờ Calvin |
| Q-02 | SUPER_ADMIN có giữ toàn quyền? Có bắt buộc MFA và tạo tài khoản demo? | Giữ theo CR 27/11 nhưng bắt buộc MFA, break-glass có lý do, cảnh báo Auditor; không tạo tài khoản demo SUPER_ADMIN | Chờ Calvin |
| Q-03 | Chấp thuận kiến trúc: Modular Monolith hiện tại + tách service theo giai đoạn (strangler), không viết lại | Theo giai đoạn: tách Notification/Automation, Document, AI, Integration trước | Đã quyết (D-16, ADR-001 Calvin chấp thuận 28/11) |
| Q-04 | Thứ tự bàn giao Low-code (không bỏ yêu cầu, chỉ sắp thứ tự) | Đợt 1: Config Governance, Dynamic Field, Role/Permission, Master Data, Notification/SLA/KPI config; Đợt 2: Visual Workflow Builder, Form Builder, Document Template | Chờ Calvin |
| Q-05 | Hạ tầng: cấu hình máy chủ/VM, tên miền nội bộ, chứng chỉ TLS, môi trường UAT/Prod/DR | On-prem VM Linux + Docker Compose cho UAT; HA/DR theo quy chuẩn CNTT | Chờ Calvin |
| Q-06 | Mua chứng thư ký mã Windows, keystore Android, Apple Developer Account | Mua đứng tên Vietbank; UAT nội bộ tạm dùng bản chưa ký | Chờ Calvin |
| Q-07 | Cấp hộp thư muasam@ / hoidongquanlymuasam@ và SMTP/Graph | SMTP relay nội bộ, chỉ gửi nội bộ | Chờ Calvin |
| Q-08 | Chọn AI provider (on-prem LLM hay dịch vụ được duyệt) | Release 1 bật User Guide dạng truy xuất; chọn on-prem LLM cho Phase 6 | Chờ Calvin |
| Q-09 | Duyệt ngưỡng NFR đề xuất (p95 API < 500 ms, 200 người dùng đồng thời, Availability 99,5%, RPO 15 phút, RTO 4 giờ) | Duyệt làm ngưỡng UAT, điều chỉnh theo quy mô thật | Chờ Calvin |
| Q-10 | Logo chính thức + Brand Guidelines | Dùng chữ VB trắng trong khung vàng trên nền xanh; không cần logo chính thức | Đã quyết (DECISION_LOG D-13) |
| Q-11 | Xác nhận chỉ tiêu KPI, trọng số, định nghĩa baseline savings | Phòng Mua sắm xác nhận trước UAT | Chờ Calvin |
| Q-12 | Có cần dashboard theo chiều Loại gói? | Đặc tả Menu yêu cầu dashboard và lọc theo gói mua sắm | Đã bao hàm (đặc tả Menu §3.5, §33) |
| Q-13 | Review và merge PR #3 (Admin Studio), PR #5 (Menu) vào main (PR #1, #2 đã merge 28/11) | Merge sau khi hoàn thiện UI và hồi quy đạt | Đã xong: PR #1…#5 đã merge vào main 28/11 (CI xanh) |
| Q-14 | Pháp chế xác nhận stamp + phiếu ký tay thay chữ ký số | Không cần Pháp chế xác nhận; in để ký tay hoặc dùng stamp họ tên + thời gian | Đã quyết (DECISION_LOG D-11) |
| Q-15 | Cung cấp thông tin hệ thống đích (AD/SSO, ERP, HRM, Finance, Data Warehouse) | Cung cấp AD/SSO trước (bảo mật), các hệ thống khác Phase 5 | Chờ Calvin |
| Q-16 | Xác nhận tạm không làm iOS (DECISION_LOG D-15 đang chờ) trong khi đặc tả Menu AT-MN-35 yêu cầu kiểm thử Windows, Web, iOS và Android | UAT: bản web (PWA) trên Safari iPhone; app iOS thật sau UAT khi có Mac + Apple Developer | Đã quyết (DECISION_LOG D-15) |
| Q-17 | Đặc tả Menu §23 tách TTMS (hồ sơ trình) và PO (đơn đặt hàng), không bắt buộc 1-1; trước đây DECISION_LOG D-01 "TTMS chính là PO". Áp dụng đặc tả mới? | Một thực thể TTMS/PO; "1 PR nhiều PO" làm bằng nhiều TTMS lấy dòng từ cùng một PR | Đã quyết (Calvin 28/11: TTMS và PO là một, giữ DECISION_LOG D-01) |
