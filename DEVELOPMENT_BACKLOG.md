# DEVELOPMENT BACKLOG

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
