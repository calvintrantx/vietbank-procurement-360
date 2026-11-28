# Test report: Phase MN-1 (Menu động + Cơ cấu tổ chức động)

Ngày chạy: 28/11/2026 (UTC), nhánh `feature/menu-restructure`, môi trường Linux cloud, PostgreSQL 16 cục bộ, Node 22, Flutter 3.50.1.

## Kết quả

| Bộ | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | Sạch |
| Backend toàn bộ | `cd backend && npx vitest run` | **244/244 đạt** (23 file). Baseline trên `main` 836250d trước khi sửa: 232/232 |
| Backend test mới | `npx vitest run test/api/navigation-org.test.ts` | 12/12 đạt |
| Flutter analyze | `cd frontend && flutter analyze` | Không có vấn đề |
| Flutter toàn bộ | `cd frontend && flutter test` | **29/29 đạt** (23 cũ + 6 mới) |
| Build web release | `flutter build web --release --no-web-resources-cdn` | Thành công |
| E2E trình duyệt (Playwright, Chromium, API thật + PostgreSQL, dữ liệu demo) | `BASE_URL=http://localhost:8098 node e2e/menu-restructure.mjs` | **13/13 đạt**: manager thấy 7 menu bắt buộc khả dụng đúng thứ tự trên màn hình (M06 PLANNED ẩn), submenu "Danh sách PR con" gọi `children_only=true` và chỉ trả PR con; admin không thấy menu nghiệp vụ, mở được Cấu hình Menu (8 menu khoá) và Cơ cấu tổ chức; không lỗi HTTP ≥ 400 / lỗi trang. Ảnh chụp đã xem tay |
| Nâng cấp DB có dữ liệu | DB dựng bằng migration 001–014 của `main` + seed demo, rồi chạy migration 050 | Áp dụng thành công. Trước / sau: 8 đơn vị, 24 người dùng, 31 PR, loại đơn vị cũ giữ nguyên; `role_permissions` 416 › 422 (6 quyền mới cho ADMIN, DIRECTOR, SUPER_ADMIN); 64 mục menu; mọi đơn vị cũ có `effective_from` và `version = 1` |

## Test mới và yêu cầu được kiểm

| Test | Yêu cầu / AT |
|---|---|
| Cấu hình có 8 menu bắt buộc đầu tiên, đúng thứ tự, khoá; menu 9+ không khoá và ở vị trí > 8 | AT-MN-01, REQ-MN-002 |
| Menu theo người dùng: đúng thứ tự, lọc theo quyền (manager, requestor, admin, auditor), không lộ mục PLANNED | AT-MN-01, AT-MN-33 (một phần) |
| Chỉ `nav.configure` đọc / sửa cấu hình | AT-MN-33 (một phần) |
| Đổi tên / icon / ẩn / hiện, khoá lạc quan (VERSION_CONFLICT), icon / quyền không hợp lệ bị từ chối, audit đủ 3 bản ghi | REQ-MN-002 |
| Menu bắt buộc: đổi tên được; không di chuyển, không ẩn; menu khác không chiếm vị trí 1-8 | REQ-MN-002 |
| Sắp lại menu 9+: phải liệt kê đủ, không gồm menu khoá; khối 8 menu bắt buộc giữ nguyên | REQ-MN-002 |
| Mọi route AVAILABLE trỏ tới route có thật trong ứng dụng | REQ-MN-002 (không có menu chết) |
| Bộ lọc PR con / PR chính | REQ-MN-011 |
| Loại đơn vị mặc định; Admin thêm loại mới; master/all trả loại mới | AT-MN-02, REQ-MN-005 |
| Tạo cây 4 cấp (Khối › Trung tâm › Phòng › Bộ phận), path / depth đúng; chặn vòng và tự làm cha; đổi tên + di chuyển có ngày hiệu lực và lý do; lịch sử CREATE / RENAME / MOVE; ngừng bị chặn khi còn đơn vị con; ngừng đơn vị lá; `as_of` trước / sau ngày ngừng; chặn ngừng loại đang dùng; kích hoạt lại | AT-MN-02, REQ-MN-005 |
| Chặn ngừng đơn vị còn người dùng hoạt động | REQ-MN-005, REQ-MN-050 |
| Loại chi nhánh (BU, BRANCH, loại mới) được đánh dấu `is_branch` | REQ-MN-005 |
| Flutter: mọi icon backend có icon Flutter | REQ-MN-002 |
| Flutter: chọn đúng submenu / menu theo URL | REQ-MN-002 |
| Flutter: sidebar hiển thị menu máy chủ đúng thứ tự, nhóm đang chọn mở sẵn, submenu tô sáng; "Designed by Calvin Tran" vẫn hiện | AT-MN-01 |
| Flutter: menu dự phòng khi API lỗi giữ thứ tự bắt buộc, lọc theo quyền | AT-MN-01 |
| Flutter: Cấu hình Menu: menu khoá không ẩn / không di chuyển; ẩn menu khác gửi `version` và tải lại sidebar | REQ-MN-002 |
| Flutter: Cơ cấu tổ chức: cây thụt lề theo cấp; chỉ `org.manage` thấy nút sửa; sửa gửi `version`, cấp trên, loại | AT-MN-02 |

## Chưa kiểm thử

- Chưa xem sidebar mới trên màn hình hẹp (drawer) và giao diện tối; chưa thử thao tác ghi (đổi tên menu, tạo đơn vị) trên trình duyệt (đã có test API + widget).
- Chưa chạy trên Docker stack (đã chạy nâng cấp trên PostgreSQL cục bộ với DB có dữ liệu).
- Chưa build Windows / Android / iOS.
