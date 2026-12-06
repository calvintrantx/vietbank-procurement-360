# Test report: regression trên `main` sau khi gộp toàn bộ PR Menu (#11 › #25)

Ngày chạy: 06/12/2026, `main` tại `e5ef61f` (gồm cả SSO / M365 Copilot từ luồng khác). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1, Playwright Chromium headless. DB E2E `vbp_e2e` **tạo lại từ đầu** (migrate + seed demo), API cổng 8099, web build release cổng 8098.

## 1. Kết quả

| Hạng mục | Kết quả |
|---|---|
| Backend `npm run typecheck && npx vitest run` | sạch; **447/447 đạt** (50 file) |
| Flutter `flutter analyze` | không lỗi |
| Flutter `flutter test` | **133/133 đạt** |
| Flutter `build web --release` | thành công |
| E2E trình duyệt, lượt 1 (14 script) | **396/399**: 3 kiểm tra trượt, đều do script (mục 2) |
| E2E sau khi sửa script | **399/399** (14 script) |

Chi tiết E2E sau khi sửa: smoke 18, menu-restructure 13, form-layout 19, dynamic-form 15, admin-studio 20, ai-copilot 25, planning-pr-mn23 35, sourcing-mn4 42, packages-mn5a 34, contracts-cashflow-mn5b 40, vendors-documents-mn6 32, vendors-governance-mn6b 29, dashboards-mn7 18, acceptance-mn8 59.

smoke lần này có 18 kiểm tra (trước 16) vì đặt `E2E_PSQL`, bật thêm luồng bắt buộc đổi mật khẩu và kiểm tra API không token bị từ chối.

11 script đạt ngay lượt 1 và không bị đổi nên không chạy lại. 3 script đã sửa được chạy lại: smoke 18/18, admin-studio 20/20, acceptance-mn8 trọn 5 mục 59/59.

`e2e/lan-smoke.mjs` không chạy (cần bộ cài LAN vừa cài, admin chưa đổi mật khẩu). AT-MN-35 Windows / Android / iOS vẫn **Blocked**.

## 2. Lỗi tìm thấy (đều ở script E2E, không phải lỗi sản phẩm)

| Script / kiểm tra | Nguyên nhân | Sửa |
|---|---|---|
| smoke: "API without token is rejected (401)" | Script gọi `fetch('/api/v1/prs')` theo origin của web. Stack Docker có proxy `/api` nên đúng, còn stack dev (web 8098, API 8099) thì gọi nhầm máy chủ tĩnh. Gọi trực tiếp API vẫn trả 401. | Dùng `API_URL` (mặc định `${BASE}/api/v1`) |
| admin-studio: "List shows active v1" | Trượt ở lượt 1 trên DB mới. Chạy lại riêng thì đạt 20/20 nên là lỗi chập chờn: danh sách dựng lười và chưa hiện kịp. | Cuộn tìm nếu chưa thấy, chụp ảnh khi trượt để chẩn đoán |
| acceptance-mn8 mục preview: "Không thấy hàng hop-dong-da-ky-….pdf" | Trên DB mới, hợp đồng mẫu có thêm mốc thanh toán nên hộp thoại dài hơn. Tài liệu nằm dưới mép khung nhìn: Flutter vẫn dựng semantics cho nó nên `has()` thấy, nhưng không bấm được. | `rowButton` chỉ nhận hàng nằm trong khung nhìn và tự cuộn tới |

Không phát hiện lỗi sản phẩm nào sau khi gộp, kể cả phần SSO / M365 mới vào `main`: login, smoke và các luồng menu đều đạt.
