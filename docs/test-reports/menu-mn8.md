# Test report: Phase MN-8 (Regression toàn bộ, build, bộ cài LAN cho máy văn phòng)

Ngày chạy: 06/12/2026, nhánh `feature/menu-mn8-lan-regression` (tách từ `feature/menu-mn7-dashboard`). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1, Docker 29.9 / Compose v5.7, Playwright Chromium headless (1440 x 1000).

## 1. Regression toàn bộ (lượt cuối, sau mọi sửa đổi)

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck + test | `cd backend && npm run typecheck && npm test` | sạch; **425/425 đạt** (48 file) |
| Flutter analyze + test | `cd frontend && flutter analyze && flutter test` | không lỗi; **129/129 đạt** (thêm 1 test MN-8) |
| E2E smoke | `e2e/smoke.mjs` | 16/16 |
| E2E Menu (MN-1) | `e2e/menu-restructure.mjs` | 13/13 |
| E2E Administration Studio | `e2e/admin-studio.mjs` | 20/20 |
| E2E Form động | `e2e/dynamic-form.mjs` | 15/15 |
| E2E Bố cục form | `e2e/form-layout.mjs` | 19/19 |
| E2E Ngân sách / Import / TTNS / PR (MN-2, MN-3) | `e2e/planning-pr-mn23.mjs` | 35/35 |
| E2E RFx / Sourcing (MN-4) | `e2e/sourcing-mn4.mjs` | 42/42 (lượt cuối dừng do PR mẫu nằm ngoài phần menu đã dựng; sửa script cuộn trong menu, chạy lại 42/42) |
| E2E Gói mua sắm (MN-5a) | `e2e/packages-mn5a.mjs` | 34/34 |
| E2E Hợp đồng / dòng tiền (MN-5b) | `e2e/contracts-cashflow-mn5b.mjs` | 40/40 |
| E2E NCC / kho tài liệu (MN-6) | `e2e/vendors-documents-mn6.mjs` | 32/32 |
| E2E DD / Scorecard / trạng thái NCC (MN-6b) | `e2e/vendors-governance-mn6b.mjs` | 29/29 |
| E2E Package Dashboard (MN-7) | `e2e/dashboards-mn7.mjs` | 18/18 |
| E2E AI Copilot | `e2e/ai-copilot.mjs` | 25/25 |

Tổng E2E trình duyệt: 13 script, 338 kiểm tra đạt. Lượt cuối chạy khi **AI Copilot đang bật** (nút nổi hiện trên mọi màn hình) để kiểm tra lỗi che nút ở mục 3.

## 2. Bộ cài LAN (máy văn phòng)

| Bước | Cách thử | Kết quả |
|---|---|---|
| Build bộ cài | `deploy/lan/build-bundle.sh` (Flutter Web cùng origin, ảnh API / Web, kèm `postgres:16-alpine`, `docker save`) | **đạt**, `dist/vbp360-lan-0.2.0.tar.gz` 217 MB, có `SHA256SUMS` |
| Cài như máy không có mã nguồn, không mạng | Xoá hết ảnh Docker cục bộ, giải nén bộ cài vào thư mục riêng, `sha256sum -c`, `./install.sh --seed-admin` | **đạt**: nạp ảnh từ file, tạo `.env` (quyền 600, secret ngẫu nhiên, `APP_BASE_URL=http://<IP LAN>:8088`, `APP_VERSION=0.2.0`), 3 dịch vụ healthy, tạo admin bắt buộc đổi mật khẩu |
| Máy khác trong mạng | Container riêng (IP 172.17.0.2) gọi `http://192.0.2.2:8088` | `/health` ok 0.2.0, trang web 200, đăng nhập sai 401 |
| Giao diện qua địa chỉ LAN | `LAN_URL=http://192.0.2.2:8088 … node e2e/lan-smoke.mjs` | **15/15**: header CSP / X-Frame-Options, "Designed by Calvin Tran", admin đăng nhập, bắt buộc đổi mật khẩu, đăng nhập lại bằng mật khẩu mới, menu 200, web chỉ gọi API cùng origin, không lỗi CSP / trang / HTTP |
| Sao lưu | `./backup.sh` sau khi tạo người dùng đánh dấu | **đạt**: `db.dump`, `documents.tar.gz`, `env.backup`, `SHA256SUMS` kiểm tra OK |
| Cập nhật phiên bản | Giải nén bộ cài mới đè lên, chạy lại `install.sh` | **đạt**: giữ `.env`, container web dựng lại bằng ảnh mới, người dùng đánh dấu còn, mật khẩu đã đổi vẫn đăng nhập được |
| Khôi phục | `down -v` (xoá sạch), cài mới, rồi làm đúng các lệnh mục 4 `README-LAN.md` | **đạt**: trước khôi phục không có người dùng đánh dấu, sau khôi phục có |

## 3. Lỗi phát hiện và đã sửa

- **Nút AI Copilot nổi che nút Lưu / Huỷ ở cuối form** (ví dụ Tạo PR): khi AI được bật, bấm "Lưu" trúng nút Copilot. E2E MN-2/3 phát hiện vì chạy sau E2E AI. Sửa: khung ứng dụng chừa 72 px phía dưới vùng nội dung khi nút đang hiện (`CopilotFabSpacer`); widget test mới kiểm tra vùng nội dung kết thúc phía trên nút.
- **Đăng nhập lần đầu gọi API bị chặn (403)**: khi tài khoản phải đổi mật khẩu, web vẫn gọi `/master/all` và `/navigation` (máy chủ chặn đúng thiết kế). Sửa: chưa tải dữ liệu chủ / menu khi còn phải đổi mật khẩu hoặc bật MFA; test `app_test.dart` kiểm tra không gọi.
- **Script E2E cũ lệch với tính năng mới** (không phải lỗi ứng dụng): Menu 06 nay đã hiện (MN-5a); menu "AI Copilot – Quản trị" trùng chữ với nút Copilot; chi tiết PR dài hơn nên khối "Thông tin bổ sung" nằm dưới (cần cuộn); menu chọn PR dài hơn. Đã cập nhật script cho đúng.

## 4. Giới hạn đã biết

- `install.ps1` / `backup.ps1` (Windows) **chưa chạy thử**: môi trường kiểm thử không có Windows / PowerShell. Logic giống bản `.sh` đã thử; cần chạy thử trên máy văn phòng Windows trước khi giao.
- Bản LAN dùng HTTP; khuyến nghị HTTPS bằng chứng chỉ nội bộ trước khi dùng dữ liệu thật (README-LAN mục 6).
- Docker Desktop cần giấy phép trả phí với tổ chức lớn; cần IT / Pháp chế xác nhận hoặc dùng Docker Engine trên Linux.
- Lượt đầu, `admin-studio` một lần không thấy "Đang hiệu lực: v1" ở danh sách; chạy lại riêng và trong lượt cuối đều đạt, không tái hiện được.
- Menu chọn PR khi tạo RFx là danh sách thả xuống không tìm kiếm; khi có hàng trăm PR nên đổi sang ô tìm kiếm.
- iOS (tuỳ chọn theo Calvin) và bản cài Windows / Android native chưa build trong môi trường này; bản Web qua LAN là đường triển khai chính.
