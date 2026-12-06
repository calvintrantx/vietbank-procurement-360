# Test report: Phase MN-7 (Package Dashboard, dashboard tuỳ chỉnh kéo-thả / ẩn hiện)

Ngày chạy: 06/12/2026, nhánh `feature/menu-mn7-dashboard` (tách từ `feature/menu-mn6b-vendor-dd`). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1, Playwright Chromium headless (1440 x 1000).

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **425/425 đạt** (48 file) |
| API test mới | `npx vitest run test/api/dashboards-mn7.test.ts` | **4/4 đạt**. Lượt đầu: nạp `analytics/routes` lỗi `lit` undefined do vòng import `datasets › packages/service › app`; tách điều kiện phạm vi gói sang `packages/access.ts`. Một kỳ vọng sai trong test (tiền = 0 với người không có quyền tài chính) sửa thành `null` theo đúng thiết kế engine |
| Test cũ cập nhật | `analytics.test.ts` (35 mẫu), `navigation-org.test.ts` (route `/package-dashboard`), `packages.test.ts` (Menu 06 có M06_DASHBOARD) | đạt trong lượt toàn bộ |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **128/128 đạt** (chạy lại sau khi thêm tooltip menu và nhãn trạng thái gói) |
| Widget test mới | `flutter test test/dashboard_mn7_test.dart` | **5/5 đạt**. Fixture `test/fixtures/mn7_*.json` ghi từ API thật: `cd backend && DUMP_FIXTURES=$PWD/../frontend/test/fixtures npx vitest run test/api/dashboards-mn7.test.ts` |
| E2E MN-7 | `cd backend && npx tsx ../e2e/dashboards-mn7.mjs` | **18/18 đạt**. Lượt 1 dừng: nút menu "⋮" không có tên ổn định; thêm tooltip "Thao tác khác". Lượt 2 dừng: script tìm dòng bằng chữ (Flutter gộp nhãn); đổi sang toạ độ theo công tắc của dòng. Lượt 3: 16/18, điểm kéo lệch biểu tượng kéo 17 px; chỉnh, lượt 4 đạt 18/18. Lượt 5 (sau khi thêm nhãn trạng thái gói, build web lại): 18/18, ảnh hiện nhãn tiếng Việt |

## Acceptance test / yêu cầu có bằng chứng

| Mã | Nội dung | Bằng chứng |
|---|---|---|
| REQ-MN-029–034 (Package Dashboard) | Dashboard gói: đang thực hiện, chậm, mốc quá hạn, rủi ro, tiến độ, ngân sách theo quyền | API test: gói năm 2093 chậm tiến độ (dự phòng 50 triệu, kế hoạch liên kết 500 triệu, 1 mốc quá hạn, 2 rủi ro mở / 1 cao) ra đúng chỉ số; Trưởng phòng thấy tiền, Quản trị Mua sắm thấy gói nhưng tiền `null`, chuyên viên thấy 0 gói cho tới khi là người phụ trách rồi thấy 1 (kèm tiền); Admin 403; drill-down trả mã gói; chiều tiến độ ra DELAYED; mọi widget mẫu OK. E2E: Menu 06 có Package Dashboard (AVAILABLE); 10 widget OK; số gói chậm / mốc quá hạn / rủi ro cao khớp truy vấn dataset; Quản trị Mua sắm thấy số tiền null; Quản trị hệ thống không thấy mục menu |
| AT-MN-28, 29 / REQ-MN-003 §3.9 | Show / Hide, kéo-thả, đổi kích thước, lưu bố cục | API test: widget ẩn ra `HIDDEN`, PATCH đổi thứ tự lưu được, bố cục sai lưới bị `INVALID_LAYOUT`, người khác 404. Widget test: kéo w5 lên đầu, đưa w9 lên, ẩn w3, w1 rộng 6, kết quả gửi PATCH đúng thứ tự và cờ ẩn; ẩn / hiện lại trên thẻ. E2E: lưu bản sao mẫu (201, 10 widget), kéo-thả bằng chuột đưa "Gói chậm tiến độ" lên đầu, tắt công tắc "Mốc quá hạn", lưu 200; DB: bố cục xếp lại trên lưới 12 cột (w2 x=0, w1 x=3); khi sửa widget ẩn hiện mờ với "Hiện lại"; khi xem không truy vấn widget ẩn; mẫu hệ thống không đổi (version 1); Giám đốc mở dashboard riêng của Trưởng phòng bị 404 |

## Lỗi phát hiện và đã sửa
- **Vòng import** khi dataset dùng lại điều kiện phạm vi gói: tách `packages/access.ts` (module thuần, chỉ import `policy`).
- **Menu "⋮" của dashboard không có tên truy cập**: thêm tooltip "Thao tác khác" / "More actions" (cũng giúp trình đọc màn hình).
- **Biểu đồ trạng thái gói hiện mã thô** (`IN_PROGRESS`, `PLANNING`, thấy trên ảnh E2E): thêm nhãn vi / en cho PLANNING, IN_PROGRESS, AWAITING_CONTRACT, AWAITING_PAYMENT.

## Nội dung kiểm thử khác
- Không có lỗi HTTP 4xx / 5xx ngoài lỗi chủ ý (404 dashboard riêng) và không có lỗi trang. Ảnh: `docs/screenshots/menu-e2e/mn7-01` › `mn7-04`.
- `docs/09-dashboards-reporting.md` sinh lại (dataset `package`).

## Giới hạn đã biết
- E2E kéo-thả dùng toạ độ chuột tương đối theo công tắc của dòng (Flutter Web không đưa biểu tượng kéo vào cây semantics); đổi bố cục hộp thoại cần chỉnh lại script.
- Chưa có cross-filter giữa widget và so sánh kỳ (REQ-MN-003 §3.9 phần còn lại); Tree / Gantt của gói chưa làm.
- E2E chạy trên Chromium desktop; chưa chạy Android / iOS / Windows.
