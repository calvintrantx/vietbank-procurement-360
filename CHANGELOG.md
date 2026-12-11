# Changelog

Định dạng theo [Keep a Changelog](https://keepachangelog.com/vi/1.1.0/). Phiên bản theo [SemVer](https://semver.org/lang/vi/).

## v0.2.3 (chưa phát hành): Tìm máy chủ trong mạng, mật khẩu demo dễ nhớ (10/12/2026)

Bối cảnh: tại VB Floor 10 máy khác không vào được máy chủ trên laptop (máy chủ tự tắt, IP DHCP thay đổi). Calvin muốn app tự tìm và chọn IP máy chủ, và đổi mật khẩu demo thành `demo123456789`.

### Thêm
- **Nút "Tìm máy chủ"** (màn hình đăng nhập và hộp "Địa chỉ máy chủ", Windows / Android / iOS): UDP broadcast tới cổng 47360, máy chủ trả lời tên + phiên bản; Wi-Fi chặn broadcast thì dò dải /24 ở cổng 8080. Máy tìm thấy được kiểm tra `/health`, bấm "Dùng" để lưu (tên gợi nhớ = tên máy chủ) và chọn. Máy chủ mặc định / cài sẵn (VB Floor 10) giữ nguyên.
- Máy chủ: `src/modules/discovery/responder.ts`, biến `DISCOVERY_ENABLED` (mặc định true), `DISCOVERY_PORT` (47360), `SERVER_NAME`; cài đặt kiểm soát `network.discovery_enabled` (migration 063, đổi qua Maker-Checker). Chỉ trả lời đúng gói dò, tối đa 20 trả lời/giây.
- `seed-cli --reset-demo-passwords`: đặt lại mật khẩu mọi tài khoản demo (`@demo.vbp360.local`), có audit `auth.demo_passwords_reset`.

### Đổi
- **Mật khẩu demo mặc định `demo123456789`** khi không đặt `SEED_DEMO_PASSWORD` (trước đây bắt buộc đặt và phải đủ chính sách). Chỉ áp cho tài khoản demo, từ chối khi `NODE_ENV=production`; tài khoản thật vẫn theo chính sách đầy đủ. Rủi ro đã được Calvin chấp nhận, phải xoá / đổi trước go-live (SECURITY_REVIEW.md, RSK-DEMO-PWD).
- Phiên bản máy chủ 0.2.3.

### Kiểm thử
- Backend: `test/api/lan-discovery.test.ts` (UDP thật trên 127.0.0.1, Maker-Checker tắt/bật, công tắc .env), `test/api/demo-passwords.test.ts`. App: `test/lan_discovery_test.dart` (đọc gói, chống gói giả, dò dải IP, hộp thoại chọn máy chủ).
- Chưa kiểm thử: tìm máy chủ từ một máy thật khác trong mạng VB Floor 10 (cần người ở tầng 10 thử).

## v0.2.2 (chưa phát hành): máy chủ mặc định VB Floor 10, Ghi nhớ mật khẩu (10/12/2026)

Bối cảnh: Calvin cần mọi người cài app trên PC/laptop tại VB Floor 10 mở là chạy được, và muốn có ô "Ghi nhớ mật khẩu".

### Thêm
- **Máy chủ mặc định** (`--dart-define=DEFAULT_SERVER=<tên hoặc địa chỉ>`, input `default_server` của `release.yml`): app mở lần đầu dùng máy chủ này; máy chủ mặc định có nhãn "Mặc định", không xoá / đổi địa chỉ được. Bản cài đổi máy chủ mặc định (kể cả nâng cấp từ 0.2.1) thì lần mở đầu tiên chuyển sang máy chủ mới, sau đó giữ lựa chọn của người dùng.
- **Cấu hình máy chủ lúc cài** (không build lại): `ERP_Procurement_Setup.exe /SERVER="VB Floor 10=<IP>"` [`/SERVERDEFAULT=...`] hoặc `iscc /DSiteServers=... /DSiteDefault=...`; bộ cài ghi `vbp360_site.json` cạnh `ERP_Procurement.exe` (lọc ký tự, xoá khi gỡ cài đặt). Tệp hỏng thì bỏ qua.
- **Ô "Ghi nhớ mật khẩu / Remember password"** ở màn hình đăng nhập (Windows / Android / iOS): lưu tài khoản + mật khẩu theo từng máy chủ trong kho an toàn của hệ điều hành (`flutter_secure_storage`), 30 ngày. Đã lưu thì điền sẵn và tick. Bỏ tick xoá ngay; đổi mật khẩu, sai mật khẩu, tài khoản bị khoá cũng xoá; mật khẩu tạm phải đổi ngay thì không lưu. Đăng xuất giữ mật khẩu đã lưu (mục đích của ô ghi nhớ).
- API công khai `GET /api/v1/auth/login-options` → `{ rememberPasswordAllowed }` = `.env ALLOW_REMEMBER_PASSWORD` (mặc định true) VÀ cài đặt kiểm soát `auth.allow_remember_password` (migration `018_auth_remember_password.sql`, đổi qua Maker-Checker `/master/control-settings`). Máy chủ tắt thì app ẩn ô và xoá mọi mật khẩu đã lưu; máy chủ cũ chưa có API (404) thì ẩn ô.

### Sửa
- Màn hình đăng nhập hẹp (điện thoại, tiếng Anh): logo thu nhỏ thay vì tràn hàng 10 px.

### Bảo mật
- Rủi ro mới RSK-REMEMBER-PWD (Medium) ghi trong `SECURITY_REVIEW.md`. Android `minSdk` tối thiểu 24 (Android 7.0) do kho Keystore. Build Windows cần C++ ATL.

### Kiểm thử (chạy thật 10/12)
- Backend: `test/api/login-options.test.ts` 3/3 (mặc định cho phép, công tắc `.env` thắng, tắt/bật qua Maker-Checker có audit) + bộ đầy đủ (xem báo cáo). Flutter: `flutter analyze` sạch, `flutter test` 181/181 (23 test mới trong `test/vb_floor10_remember_test.dart`; 1 test cũ đổi kỳ vọng: bản build mới đổi địa chỉ cài sẵn thì chuyển sang địa chỉ mới). Chưa chạy trên Windows/Android thật trong cloud; bộ cài Inno chưa biên dịch thử phần `[Code]` mới. Báo cáo `docs/test-reports/vb-floor10-remember-password-2026-12-10.md`.

## v0.2.1 (chưa phát hành): nhiều địa chỉ máy chủ trong ứng dụng (09/12/2026)

Bối cảnh: bộ cài 0.2.0 trỏ cứng một địa chỉ (172.31.5.40:8080). Laptop máy chủ thử đổi IP theo mạng (Vietbank tầng 14, BGT tầng 17…), nên mỗi lần đổi mạng phải build lại bộ cài.

### Thêm
- **Sổ địa chỉ máy chủ** ở màn hình đăng nhập của ứng dụng Windows / Android / iOS (dòng "Máy chủ: … [Đổi]"): thêm, đặt tên gợi nhớ (vd. "Vietbank T14", "BGT T17"), sửa, xoá, chọn; nhập IP, IP:cổng, tên máy tính hoặc URL đầy đủ (thiếu cổng dùng 8080). Tối đa 20 địa chỉ. Địa chỉ cài sẵn khi build luôn có mặt, không xoá được.
- **Lịch sử theo từng địa chỉ**: thời điểm đăng nhập gần nhất, số lần dùng, lần kiểm tra gần nhất (kết nối được / không), lần kết nối được gần nhất, phiên bản máy chủ.
- **Kiểm tra kết nối trước khi lưu** (GET `/health`, dự phòng `/api/v1/auth/sso/config`; không gửi thông tin đăng nhập). Không kết nối được thì phải bấm "Vẫn lưu" (để thêm trước địa chỉ của mạng khác).
- **Tự chuyển máy chủ**: mở màn hình đăng nhập, nếu địa chỉ đang dùng không phản hồi thì app thử các địa chỉ đã lưu (kết nối được gần nhất trước) và chuyển sang địa chỉ đầu tiên phản hồi, có thông báo. Đăng nhập gặp lỗi mạng cũng thử như vậy, nhưng không tự gửi lại mật khẩu: người dùng bấm Đăng nhập lại.
- **Máy chủ cài sẵn khi build** (`--dart-define=SERVER_PRESETS="Tên=địa chỉ;…"`, input `server_presets` của `release.yml`): bản 0.2.1 cài sẵn "Vietbank T7/T14" (172.31.5.40) và "BGT T17" (172.16.62.14). Mỗi địa chỉ chỉ thêm một lần; người dùng xoá hoặc đổi tên thì giữ nguyên lựa chọn của họ. 4 test mới (Flutter 158/158).
- Trang Giới thiệu hiện máy chủ đang dùng. Phiên bản hiển thị sửa thành 0.2.1 (trước đây vẫn ghi 0.1.0).

### Bảo mật
- Chỉ đổi máy chủ khi chưa đăng nhập; đổi máy chủ xoá token, nên token của máy chủ này không bao giờ gửi sang máy chủ khác. Chỉ tự chuyển sang địa chỉ người dùng đã tự thêm.
- Địa chỉ có tài khoản/mật khẩu, query, fragment, đường dẫn lạ, giao thức khác http/https bị từ chối. Tệp lưu (`vbp360_servers.json` trong thư mục dữ liệu của app) không chứa mật khẩu hay token.
- **Android:** bật `usesCleartextTraffic` để app gọi được máy chủ LAN qua `http://`. Android 9+ chặn http mặc định, nên APK 0.2.0 nhiều khả năng không kết nối được máy chủ laptop. Đánh đổi: trên LAN, dữ liệu (kể cả mật khẩu đăng nhập) đi dạng không mã hoá như bản Windows hiện tại; bỏ dòng này khi có HTTPS nội bộ (D-34).
- Bản Web không đổi: luôn dùng cùng địa chỉ với trang.

### Kiểm thử (chạy thật 09/12)
- `flutter analyze` sạch; `flutter test` 154/154 (thêm 21 test trong `test/server_book_test.dart`); `flutter build web --release` đạt. Backend không đổi. Windows / APK build trên GitHub Actions (CI / release). Báo cáo `docs/test-reports/server-address-book-2026-12-09.md`.

## v0.2.0 bản bàn giao dùng thử (09/12/2026)

### Sửa lỗi kiểm soát (từ Sổ rủi ro)
- **DEF-002 (High): TTMS dùng chung Approval Matrix cấu hình (9 dải, đổi qua Maker-Checker) với PR.** Trước đây TTMS lấy cấp duyệt từ bảng `approval_rules` riêng mà một người có `master.manage` sửa được không qua kiểm soát kép. Nay: dải "≤ ngưỡng" giống PR; nếu mọi dòng TTMS cùng loại PR thì dùng cấu hình riêng của loại đó; người phê duyệt chỉ định trong ma trận được áp dụng (chỉ người đó hoặc người được uỷ quyền duyệt); khi TTMS phải trình HĐQLMS, các cấp có vai trò HĐQLMS chuyển sang giai đoạn HĐQLMS theo ghế (không duyệt lặp). Lịch sử duyệt hiện tên cấp (Approver 1…). `PUT /master/approval-rules` trả `410`. Migration `017_ttms_unified_matrix.sql` (thêm `ttms_approvals.level_name`).
  - Ảnh hưởng nghiệp vụ với cấu hình mặc định (giả lập): TTMS ≤ 100 triệu chỉ cần Trưởng phòng; 100 triệu – 1 tỷ cần Trưởng phòng › Giám đốc; trên 1 tỷ: Trưởng phòng › Giám đốc › HĐQLMS 5 ghế. Bước Trưởng nhóm cũ không còn.
- **DEF-003: Phiếu trình ký cho TTMS** (`GET /ttms/:id/approval-sheet`, nút "In phiếu trình ký" trong chi tiết TTMS): stamp tên + ngày giờ duyệt từng bước, ghi rõ duyệt thay, 5 ghế HĐQLMS, ô ký tay; kiểm soát phạm vi, ghi nhật ký.

### Kiểm thử (chạy thật 09/12)
- Backend 452/452 (thêm 5 test), Flutter analyze sạch + 133/133, E2E trình duyệt: acceptance-mn8 59/59 (lượt đầu 58/59 do mục xem trước chập chờn đã biết, chạy lại đạt), smoke 18/18, packages-mn5a 34/34, contracts-cashflow-mn5b 40/40. Báo cáo `docs/test-reports/release-0.2.0-2026-12-09.md`.

## Regression trên main sau khi gộp Menu (06/12/2026)

- Chạy lại toàn bộ trên `main` (e5ef61f), DB E2E mới: backend 447/447, Flutter 133/133, E2E 14 script 399/399 sau khi sửa 3 script (smoke dùng `API_URL`; admin-studio cuộn tìm phiên bản hiệu lực; acceptance-mn8 `rowButton` cuộn hàng vào khung nhìn). Không có lỗi sản phẩm. Báo cáo `docs/test-reports/main-regression-2026-12-06.md`.

## PMO 05/12/2026: chốt thêm D-31…D-35 theo ủy quyền của Calvin

- D-31 bắt buộc lý do khi không chọn Vendor khuyến nghị; D-32 công thức Cost Avoidance mặc định (cấu hình được, chờ Khối Tài chính); D-33 Menu tiếp tục MN-4b…MN-8 kèm E2E trình duyệt; D-34 hoãn HTTPS qua Cloudflare, ưu tiên on-prem/LAN (ATTT duyệt); D-35 AI provider tạm thời: LLM mã nguồn mở on-prem (mặc định) + Microsoft Copilot qua Teams, chờ GPU/license M365.
- Còn chờ Calvin/Vietbank làm: cài thử bộ cài LAN trên máy khác (RSK-012), hạ tầng AI (GPU, license M365, BLK-008). Keystore Android (BLK-003) do thread riêng xử lý.
- Việc mã phát sinh: D-31, D-32 giao thread Menu (MN-4b / Financial & Savings).

## PMO 01/12/2026: chốt câu hỏi mở theo ủy quyền của Calvin

- DECISION_LOG D-22…D-30 cho Q-02, Q-04, Q-05, Q-06, Q-07, Q-08, Q-09, Q-15; D-29 tạm dùng giả lập cho UAT (Q-01, Q-11).
- Không còn câu hỏi chờ quyết định; phần còn lại là dữ liệu/hành động của Vietbank (BLK-001…009 vẫn mở).
- Việc mã phát sinh: D-22 (MFA bắt buộc cho SUPER_ADMIN, break-glass có lý do, cảnh báo Auditor) giao thread Core.

## [Chưa phát hành] - v0.2 (đang làm)

### Nghiệm thu Menu: bằng chứng Web cho các AT-MN còn thiếu (06/12, cùng nhánh MN-8)
- **Xem trước PDF trong ứng dụng** (AT-MN-22, vd. hợp đồng đã ký): `GET /documents/:id/preview` cùng quyền với tải về, chỉ PDF, luôn đóng dấu người xem + thời điểm, `inline` + `no-store`, nhật ký `document.previewed`, không đóng dấu được thì không trả. Nút "Xem trước" cho tệp PDF trong mọi khung Tài liệu (Web mở tab xem của trình duyệt, không lưu tệp).
- Drill-down "Xem hồ sơ gốc" của Kế hoạch / TTMS / Hợp đồng nay mở được hồ sơ (`/plans`, `/ttms`, `/contracts` nhận `?open=<id>`).
- Sửa: lỗi khi phê duyệt TTMS (vd. chưa tải bản PDF đã duyệt) bị snackbar che sau hộp thoại, nay hiện trong hộp thoại kèm thông báo tiếng Việt / Anh.
- Sửa: lập TTMS không chọn được NCC "Có điều kiện".
- Đổi tên nút "Đóng" hạng mục kế hoạch thành "Đóng hạng mục" (trùng chữ với nút đóng hộp thoại).
- E2E mới `e2e/acceptance-mn8.mjs` 59/59 (AT-MN-02, 07, 15, 16, 17, 22, 30, 34); script `sourcing-mn4.mjs` cuộn menu ổn định hơn. Báo cáo `docs/test-reports/menu-acceptance-mn8.md`.

### Regression, build và bộ cài LAN, Phase MN-8 (06/12, nhánh `feature/menu-mn8-lan-regression`)
- **Bộ cài LAN offline** (`deploy/lan/`): `build-bundle.sh` (máy build) đóng gói ảnh Docker API / Web / PostgreSQL + compose + script; `install.sh` / `install.ps1` trên máy văn phòng tự nạp ảnh, tạo `.env` với secret ngẫu nhiên, ghi địa chỉ LAN, khởi động, chờ sẵn sàng, tạo admin ban đầu, (Windows) mở tường lửa Domain / Private; chạy lại để cập nhật mà giữ dữ liệu. `backup.sh` / `backup.ps1` sao lưu CSDL + tài liệu + `.env` kèm SHA256. Hướng dẫn người vận hành `deploy/lan/README-LAN.md`.
- Sửa: nút AI Copilot nổi che nút Lưu / Huỷ ở cuối form (khung ứng dụng chừa chỗ khi nút hiện).
- Sửa: tài khoản phải đổi mật khẩu / bật MFA không còn gọi API dữ liệu chủ và menu (bị máy chủ chặn 403).
- E2E mới `e2e/lan-smoke.mjs` (truy cập qua địa chỉ LAN); cập nhật 4 script E2E cũ theo tính năng mới (Menu 06 đã hiện, menu AI trùng chữ, chi tiết PR dài hơn, menu chọn PR dài hơn).

### Package Dashboard và tuỳ chỉnh dashboard, Phase MN-7 (06/12, nhánh `feature/menu-mn7-dashboard`)
- **Package Dashboard** (REQ-MN-029–034, Menu 06 › `/package-dashboard`): dataset mới `package` (số gói, đang thực hiện, chậm tiến độ, hoàn thành, % đúng hạn, tiến độ bình quân, mốc quá hạn, rủi ro mở / rủi ro cao, ngân sách kế hoạch liên kết, dự phòng; chiều trạng thái, tình trạng tiến độ, loại gói, đơn vị đề xuất, người phụ trách, mức rủi ro…). Phạm vi theo quyền `package.read` như danh sách gói; số tiền theo phạm vi `pr.view_financial` (người không có quyền thấy số gói nhưng tiền là null). Mẫu hệ thống `PACKAGE_DASHBOARD` 10 widget, drill-down tới chi tiết gói.
- **Dashboard tuỳ chỉnh** (REQ-MN-003 §3.9, AT-MN-28/29): hộp thoại "Sắp xếp & ẩn / hiện" kéo-thả đổi thứ tự (hoặc nút lên / xuống), đổi rộng (3/4/6/8/12 cột) và cao, công tắc ẩn / hiện; bố cục tự xếp lại trên lưới 12 cột. Widget ẩn không truy vấn (`status: HIDDEN`), khi sửa vẫn hiện mờ kèm nút "Hiện lại". Mẫu hệ thống không bị đổi (lưu thành dashboard của mình rồi tuỳ chỉnh).
- Nhãn tiếng Việt / tiếng Anh cho trạng thái gói trên biểu đồ.
- Tách điều kiện phạm vi gói sang module thuần `packages/access.ts` (tránh vòng import qua `app.ts` khi dataset dùng lại).
- Migration `062_package_dashboard.sql`.

### Due Diligence, Scorecard cấu hình, trạng thái NCC, Phase MN-6b (06/12, nhánh `feature/menu-mn6b-vendor-dd`)
- **Due Diligence có nguồn** (REQ-MN-044): nguồn thông tin, số / mã tra cứu, ngày của nguồn, cờ "Có AI hỗ trợ soạn"; trạng thái Chưa xác minh / Đã xác minh / Không xác minh được. Người xác minh phải khác người nhập (service + CHECK DB), xác minh cần nguồn và ngày nguồn. Màn hình "Due Diligence" (Menu 08) lọc trạng thái xác minh, sắp hết hạn 30 ngày.
- **Scorecard theo tiêu chí cấu hình** (REQ-MN-045): loại cấu hình mới `VENDOR_SCORECARD` trong Administration Studio (tiêu chí, trọng số tổng 100, loại kỳ Q / H / FY, vai trò được chấm; Maker-Checker, phiên bản). Form chấm điểm lấy tiêu chí đang hiệu lực; mỗi lần chấm lưu ảnh chụp tiêu chí và trọng số nên điểm cũ không đổi khi cấu hình đổi. Màn hình "Đánh giá & Scorecard".
- **6 trạng thái NCC** (Đủ điều kiện, Có điều kiện, Hạn chế, Tạm ngừng, Danh sách đen, Ngừng hoạt động). Đổi trạng thái qua đề nghị có lý do và phê duyệt bởi người có quyền mới `vendor.status_approve` (Trưởng phòng, Giám đốc), khác người đề nghị; màn hình "Đổi trạng thái NCC chờ duyệt". Hạn chế / Tạm ngừng / Danh sách đen / Ngừng hoạt động: không mời RFx, không chọn trong TTMS, không tạo HĐ / PO mới, không duyệt ngành hàng.
- Lỗi thao tác trong chi tiết NCC hiện trong hộp thoại thay cho snackbar (snackbar bị lớp phủ che).
- Sửa vòng import `contracts/service › vendors › app` làm 2 file test không nạp được: tách trạng thái NCC sang module thuần `vendors/status.ts`.
- Migration `061_vendor_dd_scorecard_status.sql`.

### Nhà cung cấp và kho tài liệu, Phase MN-6 (06/12, nhánh `feature/menu-mn6-vendor`)
- **Hồ sơ NCC mở rộng** (REQ-MN-041): tên viết tắt, địa chỉ, website, người đại diện theo pháp luật, ngày bắt đầu quan hệ (người dùng nhập), ghi chú quan hệ; sửa hồ sơ có `version`. **Loại NCC cấu hình được**: bảng `vendor_types` thay CHECK cố định, màn hình "Loại nhà cung cấp" (Quản trị hệ thống quản lý danh mục, không đọc hồ sơ NCC).
- **Nhiều người liên hệ** theo vai trò, một đầu mối chính / NCC, xoá mềm, audit.
- **Người ký / uỷ quyền theo thời gian** (REQ-MN-042): đại diện theo pháp luật hoặc giấy uỷ quyền (bắt buộc số giấy), phạm vi, hạn mức ký, hiệu lực từ / đến, thu hồi có lý do; trạng thái tính theo ngày. Sổ "Người liên hệ & uỷ quyền" lọc trạng thái / sắp hết hạn 30 ngày. **Người ký phía NCC trên hợp đồng**: chỉ gán người cùng NCC, còn hiệu lực tại ngày ký, hạn mức không nhỏ hơn giá trị HĐ (BigInt); kiểm tra lại khi đổi ngày ký / dòng hàng; lỗi hiện trong hộp thoại.
- **Lịch sử quan hệ tự tổng hợp** (REQ-MN-043, AT-MN-27): dòng thời gian từ RFx, báo giá, trúng thầu, TTMS, HĐ, giao hàng, nghiệm thu, thanh toán theo phạm vi từng module; tách ngày giao dịch đầu tiên có bằng chứng khỏi ngày người dùng nhập; màn hình "Lịch sử quan hệ Vendor".
- **Kho tài liệu tập trung** (REQ-MN-037): màn hình "Quản lý tài liệu" (Menu 13) và `GET /documents/library`, chỉ metadata, theo phạm vi hồ sơ gốc; tải về đi qua kiểm tra quyền và watermark sẵn có.
- Menu: M08_CONTACTS, M08_HISTORY, M13_DOCUMENTS chuyển AVAILABLE; thêm M08_TYPES.
- Migration **060** (chỉ thêm). Test: 8 API mới, 1 test menu cũ cập nhật (backend **417/417**); 9 widget test mới (Flutter **113/113**, fixture ghi từ API thật bằng `DUMP_FIXTURES`); E2E `e2e/vendors-documents-mn6.mjs` **32/32**. Báo cáo: `docs/test-reports/menu-mn6.md`.

### Hợp đồng, thanh toán, dòng tiền và tab gói, Phase MN-5b (06/12, nhánh `feature/menu-mn5b-contract-payment`)
- **Hợp đồng tự gia hạn và hạn báo trước** (REQ-MN-036, AT-MN-20, 21): trường tự gia hạn, thời hạn ban đầu, kỳ gia hạn, số lần tối đa / đã gia hạn, số ngày báo trước gia hạn / chấm dứt, điều kiện, quyết định gia hạn (Chưa quyết định / Gia hạn / Không gia hạn / Đàm phán lại), người phụ trách, ngày dự kiến / thực tế. Hạn báo trước là cột sinh (hết hạn - số ngày). Hành động `renew` (hết hạn mới = cũ + kỳ, lịch sử `contract_renewals`, audit), chặn vượt số lần, đã chốt không gia hạn, HĐ không tự gia hạn chưa có quyết định Gia hạn. Danh sách lọc theo hạn báo trước / tự gia hạn / quá hạn báo trước chưa quyết định.
- **Cảnh báo theo HẠN BÁO TRƯỚC** (không chỉ ngày hết hạn): sự kiện `CONTRACT_NOTICE_DEADLINE`, mốc cấu hình `notification.contract_notice_days` (30/14/7), gửi người phụ trách gia hạn + chủ HĐ, chống gửi trùng.
- **Lịch thanh toán theo sự kiện** (REQ-MN-038, AT-MN-23): loại đợt (10), căn cứ ngày đến hạn (cố định / nghiệm thu / hoá đơn / đủ hồ sơ / go-live / giao hàng) + N ngày, hồ sơ yêu cầu; ngày nghiệm thu / giao hàng lấy tự động từ biên bản / phiếu đã ghi nhận (view `payment_milestone_schedule`); trạng thái mới "Chờ sự kiện". Nhắc thanh toán dùng ngày đến hạn này.
- **Đã thanh toán phải có chứng từ** (REQ-MN-039, AT-MN-24): giao diện kiểm tra chứng từ của đề nghị trước khi gửi, thiếu thì mở hộp tải chứng từ kèm thông báo; chọn chứng từ khi xác nhận. Thanh toán từng phần cập nhật đã trả / còn lại.
- **Dòng tiền** (REQ-MN-040, AT-MN-25, 26): `GET /contracts/cash-flow` và màn hình "Lịch thanh toán & dòng tiền" (Menu 07): kế hoạch / thực tế / dự báo / chênh lệch theo tháng, chưa xếp lịch, quá hạn, chờ sự kiện, lịch từng đợt; chỉ gồm HĐ xem được thanh toán + giá; lọc theo HĐ / NCC / gói. Màn hình "Gia hạn & hạn báo trước" (Menu 07).
- **Gói mua sắm** (REQ-MN-029…034): thêm tab Phê duyệt, Giao hàng & nghiệm thu, Mốc tiến độ (mốc hệ thống từ hồ sơ nguồn + mốc của gói), Công việc, Rủi ro (khả năng x tác động, mức), Tài liệu, Savings (RFx đã trao thầu, theo chính sách chi phí tránh được); dòng tiền gói trong tab Hợp đồng; màn hình **Tổng quan gói** (`/package-overview`). Bảng mới `package_milestones`, `package_risks`.
- Menu: M07_RENEWAL, M07_PAY_SCHEDULE, M06_OVERVIEW chuyển AVAILABLE; Package Dashboard để PLANNED (MN-7).
- Migration **059** (chỉ thêm). Test: 8 API mới + 1 unit, 2 test menu cũ cập nhật (backend **409/409**); 8 widget test mới, 1 widget test cũ cập nhật theo quy tắc chứng từ (Flutter **104/104**); E2E `e2e/contracts-cashflow-mn5b.mjs` **40/40**. Báo cáo: `docs/test-reports/menu-mn5b.md`.

### Gói mua sắm, Phase MN-5a (05/12, nhánh `feature/menu-mn5-package`)
- **Thực thể Gói mua sắm** (REQ-MN-029, 031): bảng `procurement_packages` (mã `PKG-YYYY-NNNN`, loại hình Dự án / Tập trung / Hợp nhất / Thông thường, loại gói, dự án, Ban Dự án, Project Owner, đơn vị chủ quản ngân sách / yêu cầu / tham gia / thụ hưởng, mảng mua sắm, CAPEX / OPEX, trong / ngoài kế hoạch, phạm vi, dự phòng, quản lý mua sắm, PIC, chuyên viên tham gia, ngày kế hoạch / thực tế / go-live, tiến độ, SLA, rủi ro, trạng thái, ghi chú). Gói **chỉ tham chiếu** hồ sơ nguồn, không sao chép số liệu.
- **Liên kết** gói kế hoạch (`package_plan_links`) và PR (`package_pr_links`): mỗi gói kế hoạch thuộc tối đa một gói; PR chính và PR con không được ở hai gói khác nhau (khoá theo cây PR khi liên kết).
- **Tài chính gói tự tổng hợp, không cộng trùng** (REQ-MN-034): ngân sách duyệt = tổng gói kế hoạch; đã phân bổ = ngân sách các PR "cao nhất" trong gói (PR con có PR chính trong gói không cộng thêm); TTMS/PO đang trình / đã duyệt, giá trị hợp đồng, đã thanh toán lấy từ finance engine theo line item; còn lại = duyệt - TTMS đã duyệt; chưa phân bổ âm thì cảnh báo. Chỉ hiện khi `pr.view_financial` bao phủ gói. Engine thêm `topmostOf` / `figuresForPrSet`.
- **Truy xuất** (REQ-MN-032): chi tiết gói trả kế hoạch, PR chính / con (số TTNS, Số PR, ngày duyệt / nhận / phân công, PIC, ngân sách), dòng hàng, RFx, TTMS/PO và phần giá trị thuộc gói, hợp đồng, lịch thanh toán, NCC, lịch sử thay đổi; hồ sơ ngoài quyền chỉ đếm.
- **Quyền mới** `package.read` (all: Giám đốc, Trưởng phòng, Trưởng nhóm, QT nghiệp vụ / báo cáo / thanh toán, Tài chính, Kiểm toán; department: Trưởng đơn vị, Đơn vị yêu cầu; own: Chuyên viên) và `package.manage` (all: Giám đốc, Trưởng phòng, QT nghiệp vụ; own: Trưởng nhóm, Chuyên viên). Quản trị hệ thống, Pháp chế không có.
- **Menu 06 mở** (REQ-MN-030): Danh sách gói, Gói dự án / tập trung / hợp nhất, theo đơn vị yêu cầu, theo mảng mua sắm, đang triển khai, chậm tiến độ, đã hoàn thành, chờ hợp đồng / thanh toán, Loại gói; Tổng quan gói và Package Dashboard để PLANNED (MN-5b). Nay đủ 8 menu bắt buộc hiển thị.
- Giao diện: màn hình Gói mua sắm (tìm, lọc, nhóm theo đơn vị / mảng / loại hình / trạng thái / PIC, Bảng / Kanban, tạo gói), chi tiết gói 9 tab với sửa, liên kết / gỡ gói kế hoạch và PR qua hộp chọn (REQ-MN-033 phần Table / Kanban / Group).
- Migration **058** (chỉ thêm). Test: 2 unit + 5 API mới, 2 test menu cũ cập nhật (backend **400/400**); 5 widget test mới (Flutter **96/96**); E2E `e2e/packages-mn5a.mjs` **34/34**. Báo cáo: `docs/test-reports/menu-mn5a.md`.

### Microsoft 365 Copilot (cách B) + đăng nhập Microsoft Entra ID (05/12, nhánh `feature/m365-copilot`)
- Calvin giao Claude tự quyết (05/12): chọn **cách B**, nhân viên hỏi trong Teams / Microsoft 365 Copilot, Copilot đọc dữ liệu qua API chỉ đọc; adapter Azure OpenAI trong ứng dụng giữ làm dự phòng. Căn cứ D-35.
- **SSO Entra ID** (OIDC Authorization Code + PKCE) chạy song song đăng nhập mật khẩu, cấu hình bằng biến môi trường `ENTRA_*` (không hard-code secret; thiếu biến thì API từ chối khởi động). Liên kết tài khoản theo `oid`, lần đầu theo email/UPN trong tenant đã ghim; không tự tạo tài khoản; SUPER_ADMIN không được đăng nhập SSO (D-22). Vé trao đổi một lần 60 giây, lưu hash. Migration **034** (`users.entra_oid`, `sso_login_states`, `sso_tickets`, `refresh_tokens.auth_method`).
- **API `/api/v1/copilot/*`** chỉ GET: tìm PR, chi tiết PR theo mã, công việc của tôi, tìm Knowledge Base. Xác thực bằng access token Entra uỷ quyền của chính người dùng (kiểm chữ ký JWKS, tenant, audience, issuer v1/v2, scope, chặn token ứng dụng). Áp `prAccessCond` / `taskAccessCond`, 404 ngoài phạm vi, **không trả số tiền, không trả hồ sơ mật**, KB chỉ PUBLIC/INTERNAL. Ghi `ai_requests` (tính năng mới **M365_COPILOT**, mặc định tắt) và audit `copilot.pr_viewed`.
- Gói **Declarative Agent + API plugin** trong `m365-copilot/` (manifest, agent, plugin, OpenAPI, biểu tượng, script đóng gói).
- Web: nút "Đăng nhập bằng Microsoft" (chỉ hiện khi máy chủ bật SSO), màn hình `#/sso`, thông báo lỗi SSO vi/en.
- Tài liệu: `docs/17-m365-copilot-sso.md` (gồm bảng đã chạy / chưa chạy và các bước thiết lập tenant), biến môi trường trong `docs/07-deployment.md`, `deploy/.env.example`, `deploy/docker-compose.yml`.
- 06/12: Calvin duyệt hướng AI, license M365 Copilot và máy chủ GPU; ghi vào `docs/17` kèm liên kết checklist triển khai cho IT.
- Lượt gọi API Copilot không tính vào quota chat trong ứng dụng (có giới hạn riêng 60 lượt / phút / người dùng).
- Test: backend **357/357**, Flutter **70/70**, chi tiết `docs/test-reports/m365-copilot-sso.md`. **Chưa chạy trên tenant Microsoft 365 thật** (IdP trong test là máy chủ giả lập cục bộ).
### E2E trình duyệt MN-2 › MN-4 và giao diện còn thiếu (05/12, nhánh `feature/menu-mn4b-sourcing`)
- **E2E Playwright mới**: `e2e/planning-pr-mn23.mjs` (ngân sách gốc maker-checker, file mẫu 8 sheet, import chuẩn / thông minh, gói gắn ngân sách gốc + line item, Sổ TTNS, PR chính gắn TTNS, PR con, chặn vượt trần) **35/35 đạt**; `e2e/sourcing-mn4.mjs` (RFx từ PR, RFI độc lập, NCC đủ điều kiện + mời ngoại lệ, mẫu / nhập báo giá Excel nhiều phiên bản, so sánh, thư mời PDF, SoD, Savings theo chính sách, Price Benchmark, duyệt ngành hàng NCC) **42/42 đạt**. Báo cáo: `docs/test-reports/menu-e2e-mn2-mn4.md`, ảnh `docs/screenshots/menu-e2e/`.
- **Chi tiết PR chính**: nút "Thêm hạng mục" (xoá dòng) và "Tạo PR con" (số lượng tách theo dòng còn lại, ngân sách, tiêu chí tách) dùng API sẵn có `POST /prs/:id/lines`, `POST /prs/:id/children`; ẩn với PR con và người không có `pr.split`.
- **RFx chưa có báo giá** hiện danh sách hạng mục trong khối So sánh báo giá.
- Price Benchmark: nhãn chip chế độ "Theo từ khoá" / "Theo SKU" (không trùng nhãn ô nhập).
- Test: 5 widget test mới + 1 kiểm tra bổ sung (Flutter **91/91**). Không đổi backend.

### Sourcing nâng cao, Phase MN-4b (05/12, nhánh `feature/menu-mn4b-sourcing`)
- **NCC đủ điều kiện theo ngành hàng** (REQ-MN-018): bảng `vendor_categories` (APPROVED / SUSPENDED, hiệu lực đến), duyệt bởi `vendor.manage` (`PUT /vendors/:id/categories/:categoryId`, tạm ngưng phải có ghi chú, NCC phải ACTIVE). RFx có ngành hàng chỉ mời NCC được duyệt ngành đó hoặc ngành cha; NCC khác chỉ mời theo **diện ngoại lệ** có lý do ≥ 10 ký tự, được đánh dấu và audit `rfq.vendor_invited_exception`. Tạo RFx kèm `vendor_ids` không đủ điều kiện bị chặn (`VENDOR_NOT_ELIGIBLE`).
- **Chính sách chi phí tránh được** cấu hình trong Administration Studio (loại mới `FINANCE_POLICY`, vòng Maker › Checker › Approver): mốc = bình quân báo giá ban đầu (mặc định) / báo giá ban đầu thấp thứ hai / cao thứ hai / giá benchmark của RFx (thiếu benchmark thì dùng bình quân hoặc không tính). Cờ `finance_confirmed`: chưa có xác nhận Khối Tài chính thì báo cáo ghi "chờ xác nhận". Một chính sách cho mỗi loại; thay đổi bằng phiên bản mới. Kết quả savings trả thêm `cost_avoidance_basis`, `cost_avoidance_basis_used`, `cost_avoidance_baseline`, `cost_avoidance_finance_confirmed`; từ điển chỉ số 9 mục (thêm `benchmark`).
- **Giá benchmark** nội bộ của RFx (`benchmark_amount` + nguồn, chỉ sửa khi Nháp), không đưa vào mẫu báo giá / thư mời gửi NCC.
- **Mẫu báo giá Excel và nhập file NCC** (REQ-MN-020): `GET /rfqs/:id/quote-template` (mã mẫu `VBP360-RFX-QUOTE-1` + mã RFx, chỉ hạng mục / số lượng / quy cách); `POST /rfqs/:id/quotes/import` (multipart, quét mã độc, chỉ .xlsx): lỗi theo ô (422 `QUOTE_FILE_INVALID` kèm danh sách), `dry_run` để xem trước, không có báo giá thì ghi INITIAL, đã có thì REVISED / NEGOTIATED theo trạng thái; lưu tên file + SHA-256, chặn nhập lại cùng file (`FILE_ALREADY_IMPORTED`).
- **Mẫu văn bản** (loại Studio mới `DOCUMENT_TEMPLATE`, REQ-MN-019 / 028): thư mời RFx và TTMS, placeholder theo danh sách trắng từng phạm vi (thư mời không có ngân sách / benchmark / NCC khác), không eval, không HTML. In PDF: `GET /rfqs/:id/invitation-document?vendor_id&template_code`, `GET /ttms/:id/document?template_code` (mẫu chỉ định › mẫu đang hiệu lực › mẫu mặc định), có audit; danh sách mẫu `GET /rfqs/document-templates?scope`.
- **Price Benchmark** (`/benchmark`, `GET /rfqs/benchmark?q` hoặc `?sku`, `GET /rfqs/:id/benchmark`): đơn giá chưa VAT của NCC trúng trên RFx đã chọn NCC, trong phạm vi xem RFx; thống kê min / bình quân / max / gần nhất theo tiền tệ + ĐVT; theo hạng mục RFx (khớp SKU hoặc mô tả, cùng tiền tệ và ĐVT) kèm ước tính tổng.
- Migration **057** (chỉ thêm): kind `FINANCE_POLICY`, `DOCUMENT_TEMPLATE`; bảng `vendor_categories`; `rfq_invitations.is_exception` + `exception_reason` (ràng buộc có lý do); `rfqs.benchmark_amount` + `benchmark_source`; `rfq_quotes.source` (MANUAL / EXCEL) + tên file + SHA-256; mở menu "Template RFx / TTMS" (`/studio?kind=DOCUMENT_TEMPLATE`, quyền `config.read`) và "Price Benchmark" (`/benchmark`). Dữ liệu demo: NCC demo được duyệt các ngành gốc.
- Giao diện: chi tiết NCC có mục ngành hàng được duyệt; mời NCC có lý do ngoại lệ và nhãn "Mời ngoại lệ"; RFx có nút mẫu báo giá Excel, nhập báo giá Excel (xem trước › xác nhận; lỗi hiện theo ô), thư mời PDF từng NCC, Benchmark theo hạng mục; khối Savings / màn hình Savings hiện mốc tính và cờ chờ Tài chính; TTMS có nút in PDF; Studio thêm 2 loại cấu hình và lọc theo `?kind=`; màn hình Price Benchmark.
- Test: 9 unit + 6 API mới (backend **393/393**), 5 widget test mới (Flutter **86/86**). E2E trình duyệt: xem mục trên. Báo cáo: `docs/test-reports/menu-mn4b.md`.

### Nâng cấp RFx và Savings, Phase MN-4a (01/12, nhánh `feature/menu-mn4-rfx`)
- **RFI** và **RFx độc lập** (không cần PR, cần ít nhất một hạng mục, thuộc đơn vị của người lập); **liên kết PR sau** (`POST /rfqs/:id/link-pr`, một lần, có `version`). Mã RFI riêng `RFI-YYYY-NNNN`. Phạm vi xem RFx độc lập: người tạo, cùng tổ (team), cùng đơn vị (department) hoặc `rfq.read` toàn hàng; RFx mật chỉ người tạo / `rfq.read` toàn hàng / `pr.read_confidential` toàn hàng. RFx gắn PR vẫn theo quyền xem PR.
- RFx Master: hạn làm rõ (không sau hạn nộp), phương pháp đánh giá (Giá thấp nhất theo TCO / Kỹ thuật + thương mại có trọng số, tổng trọng số = 100), độ mật, version; sửa được khi còn Nháp (`PATCH /rfqs/:id`), **khoá phương pháp / trọng số sau khi phát hành** để không đổi tiêu chí sau khi thấy giá. Hạng mục: thông số, OEM, hãng, model, SKU, yêu cầu tuân thủ (lấy từ dòng PR nếu có).
- **Phiên bản báo giá**: INITIAL › REVISED (khi đang phát hành) › NEGOTIATED (sau khi đóng, trước khi chọn NCC); phiên bản cũ giữ nguyên, chỉ một phiên bản hiện hành / NCC; số báo giá NCC, ngày báo giá, chi phí khác trong vòng đời (TCO). Lịch sử: `GET /rfqs/:id/quotes/history`.
- **Đánh giá**: TCO = tổng sau VAT + chi phí khác; điểm thương mại = TCO thấp nhất / TCO × 100; điểm tổng = (trọng số KT × điểm KT + trọng số TM × điểm TM) / 100; tính bằng BigInt, làm tròn half-up 2 chữ số. Điểm kỹ thuật theo NCC (`PUT /rfqs/:id/evaluations/:vendorId`, có audit). Chọn NCC: RFI không chọn (`RFI_NO_AWARD`); phương pháp có trọng số phải chấm đủ (`EVALUATION_INCOMPLETE`); cần lý do khi không chọn **NCC được đề xuất** (thay cho "giá thấp nhất") hoặc có dưới 3 báo giá.
- **Savings & Cost Analysis** (`/savings`, `GET /rfqs/savings`, `GET /rfqs/:id/savings`): Negotiated savings = báo giá ban đầu của NCC trúng − giá chốt; Cost avoidance = bình quân báo giá ban đầu các NCC − giá chốt (báo cáo riêng, không cộng vào nhau); không ghi số âm; Budget variance = ngân sách PR − giá chốt (chỉ VND, **không phải tiết giảm**). Tổng cộng tách theo tiền tệ. Savings tính khi đọc, không lưu (một nguồn sự thật là `rfq_quotes`). **Financial Calculation Dictionary** (`GET /rfqs/financial-dictionary`, REQ-MN-051) 8 chỉ số.
- Migration **056** (chỉ thêm): `rfqs.pr_id` cho phép NULL, loại RFI, các cột RFx Master; `rfq_items` thêm thông số / OEM / hãng / model / SKU / tuân thủ; `rfq_quotes` thêm phiên bản (báo giá cũ thành phiên bản 1 hiện hành), chỉ mục duy nhất một phiên bản hiện hành / NCC; bảng `rfq_evaluations`; mở menu "RFI & khảo sát thị trường độc lập" (`/rfqs?kind=RFI`) và "Savings & Cost Analysis" (`/savings`, quyền `rfq.read`).
- Sửa nhỏ: đánh dấu đơn giá thấp nhất từng hạng mục so sánh bằng BigInt thay cho `Number`.
- Giao diện: danh sách RFx lọc RFI / RFQ / RFP, tạo RFx độc lập; chi tiết RFx hiện bảng đánh giá (TCO, điểm TM / KT / tổng, NCC đề xuất), nút báo giá điều chỉnh / giá đàm phán / chấm điểm / liên kết PR, khối Savings khi đã chọn NCC; màn hình Savings & Cost Analysis kèm từ điển chỉ số.
- Test: 6 unit + 3 API mới (backend **378/378**), 5 widget test mới (Flutter **81/81**). Chưa chạy E2E trình duyệt. Báo cáo: `docs/test-reports/menu-mn4.md`.

### Nâng cấp TTNS/PR, Phase MN-3 (01/12, nhánh `feature/menu-mn3-pr`)
- **Sổ TTNS** (`ttns_records`, API `/ttns`, màn hình `/ttns`, submenu "Sổ TTNS"): Số TTNS duy nhất, nội dung, đơn vị lập, mã ngân sách, số tiền duyệt, ngày lập / trình / đơn vị duyệt / duyệt, người duyệt ngân sách, trạng thái Nháp › Đã trình › Đã duyệt / Từ chối / Huỷ. Một TTNS sinh nhiều PR gốc; **tổng ngân sách các PR gốc ≤ số tiền TTNS** (`TTNS_AMOUNT_EXCEEDED`), PR con không cộng thêm. TTNS đã duyệt khoá số tiền / đơn vị. Số tiền chỉ hiện với `pr.view_financial` trong phạm vi.
- Migration **055**: chuyển mọi `ttns_ref` cũ thành bản ghi TTNS (gộp không phân biệt hoa thường, đánh dấu cần bổ sung) và gắn lại PR; giữ nguyên `ttns_ref`. Không đổi dữ liệu khác.
- PR thêm **Số PR** (khác mã nội bộ, duy nhất), Budget ID, đơn vị thụ hưởng, Technical Owner, đầu mối liên hệ (tên / email / điện thoại). Dòng hàng thêm OEM, hãng, model, SKU, license, bảo hành, hỗ trợ, yêu cầu giao hàng / nghiệm thu, ghi chú.
- **PR con**: tiêu chí tách (dòng hàng, ngành hàng, NCC, đợt giao, đơn vị sử dụng, loại gói, khác) + ghi chú; trường kế thừa (loại, CAPEX/OPEX, dự án, đơn vị, ngành hàng, độ mật, TTNS, ngân sách, đơn vị thụ hưởng, Technical / Business Owner, người đề nghị, loại gói) bị khoá ở PR con và **lan xuống khi sửa ở PR gốc**; thông tin hàng hoá dòng PR con theo dòng PR gốc. **Tiến độ PR gốc tự cập nhật** (bình quân theo ngân sách các PR con chưa huỷ) khi PR con đổi tiến độ / trạng thái / ngân sách; không sửa tay khi có PR con.
- **SoD**: người duyệt ngân sách của TTNS không được chấp nhận hồ sơ hoặc phân công / bàn giao PIC cho PR gắn TTNS đó (`SOD_TTNS_BUDGET_APPROVER`).
- Submenu "TTNS/PR chưa đủ hồ sơ / chờ phân công" (`/prs?pending=any`, lọc `docs` / `assignment`) và "PR hoàn thành một phần" (`/prs?partial=true`) chuyển AVAILABLE; lọc PR theo `ttns_id`.
- Giao diện: form PR có khối "Hồ sơ TTNS / PR" (chọn TTNS, Số PR, đơn vị thụ hưởng, Technical Owner, đầu mối, tiêu chí tách ở PR con), trường kế thừa bị khoá kèm giải thích; chi tiết PR hiện hồ sơ, dòng hàng (OEM / hãng / model / SKU / bảo hành) và PR con; danh sách PR hiện chip bộ lọc submenu.
- Test: 2 unit + 7 API mới (backend **369/369**), 3 widget test mới (Flutter **76/76**). Chưa chạy E2E trình duyệt. Báo cáo: `docs/test-reports/menu-mn3.md`.

### LLM nội bộ và thiết kế kết nối Microsoft 365 Copilot (01/12, nhánh `feature/ai-onprem-llm`)
- `deploy/docker-compose.llm.yml`: dịch vụ tuỳ chọn `llm` (Ollama) và `llm-vllm` (profile `vllm`) trong mạng `backend` internal, không mở cổng, chặn tải / thống kê ra ngoài. Hướng dẫn cài và chọn model: `docs/15-onprem-llm.md`.
- Adapter `openai_compatible`: bỏ khối suy nghĩ `<think>…</think>` (Qwen3, DeepSeek-R1...) khỏi câu trả lời, kể cả khối bị cắt dở; test hợp đồng mới.
- Thiết kế (chưa code) kênh Microsoft 365 Copilot: Declarative Agent + API plugin chỉ đọc, SSO Entra ID, lọc mức dữ liệu theo kênh: `docs/16-m365-copilot-integration.md`.
- Chưa chạy với Ollama / vLLM và model thật (không có GPU, môi trường chặn tải model).
- 05/12: ghi quyết định D-35 (Calvin): AI tạm dùng LLM mã nguồn mở nội bộ (mặc định) + Microsoft Copilot. Cập nhật DECISION_LOG, Q-08, BLK-008, docs/10, 15, 16; thêm bảng đã chạy / chưa chạy với model thật trong docs/15.
### Excel Template & Import kế hoạch năm, Phase MN-2b (01/12, nhánh `feature/menu-mn2-budget`)
- Bộ đọc / ghi **XLSX nội bộ** (`backend/src/core/xlsx.ts`, chỉ dùng `node:zlib`), không thêm thư viện ngoài. Đọc giữ nguyên chuỗi số trong XML (không qua float); giới hạn số mục zip, dung lượng giải nén (chống zip bomb) và số ô; từ chối file có macro. Kiểm tra chéo: file mẫu mở được bằng openpyxl và LibreOffice (công thức Tổng hợp tính được); file điền bằng openpyxl (shared strings, ô ngày) nhập đúng.
- **File mẫu** `Vietbank_Annual_Procurement_Planning_Template.xlsx` 8 sheet (Instructions, Organization, Procurement Packages, Package Line Items, Payment Plan, Budget Allocation, Reference Data, Summary): cột bắt buộc tô vàng, dropdown theo danh mục hiện hành (đơn vị, ngân sách gốc, ngành hàng, loại mua sắm, tiền tệ, CAPEX/OPEX, trong / ngoài kế hoạch, ưu tiên), dòng 2 ẩn chứa mã trường, công thức Thành tiền và Tổng hợp, phiên bản mẫu `VBP360-PLAN-1`; lọc được theo năm, đơn vị, mảng mua sắm; tiếng Việt hoặc tiếng Anh. Cột `cf.<key>` nhận Dynamic Fields (custom_fields).
- **Import chuẩn** (theo mẫu) và **Import thông minh** (file riêng của Khối Tài chính / đơn vị, rule-based): tự tìm sheet và dòng tiêu đề, tiêu đề 2 dòng, ô gộp, tên cột không thống nhất (từ điển alias không dấu), bỏ qua dòng nhóm / tổng phụ / tổng cộng; số kiểu Việt Nam (1.500.000.000) và quốc tế; ngày dd/mm/yyyy, serial Excel. Không bước nào tự tạo số tiền.
- Quy trình Upload › Extract › Map › Validate › Duplicate Check › Preview › Review (Nhập / Bỏ qua từng dòng) › Confirm › Import › Reconcile. Lưu file nguồn (bytea + SHA-256), ô nguồn từng trường (`Sheet!C5`), giá trị gốc và đã chuẩn hoá, bản ghi đã tạo, lịch sử lô. Cảnh báo trùng kế hoạch đã có (mặc định Bỏ qua), trùng trong file, file đã nhập trước đó, tổng khai báo trong file lệch tổng các dòng.
- Gói tạo ở **Nháp** qua `createPlan` (đủ kiểm tra quyền, phạm vi đơn vị, ngân sách gốc, hàng hoá chuẩn, audit). Ngân sách gói lấy từ cột Ngân sách dự kiến; tổng chi tiết hạng mục chỉ là ước tính, không cộng (không tính trùng). Kế hoạch thanh toán không vượt ngân sách gói. Tất cả hoặc không: lỗi ở một dòng hay tổng sau import lệch file thì huỷ toàn bộ (`IMPORT_ROW_FAILED`, `RECONCILE_MISMATCH`).
- **Mapping Profile** lưu và tái sử dụng (sheet, dòng tiêu đề, cột › trường), có version; chỉ người tạo hoặc người có `budget.manage` sửa / xoá.
- Migration **054**: `import_mapping_profiles`, `import_batches`, `import_rows`; mở menu "Excel Template & Import" (`/plan-import`). "AI Intelligent Import" vẫn PLANNED: AI gợi ý mapping chờ duyệt AI provider.
- API mới `/plan-imports` (template, upload, danh sách, chi tiết, file nguồn, review dòng, huỷ, xác nhận, profiles). Màn hình **Excel Template & Import** trên Flutter.
- Test: 10 unit test + 5 test API mới (backend **347/347**), 2 widget test mới (Flutter **66/66**). Chưa chạy E2E trình duyệt.

### Ngân sách gốc (Budget Master) và chi tiết hạng mục gói, Phase MN-2a (29/11, nhánh `feature/menu-mn2-budget`)
- Migration **053**: bảng `budgets` (mã ngân sách / năm, đơn vị sở hữu, đơn vị thụ hưởng, trung tâm chi phí, nguồn vốn, CAPEX/OPEX, ngân sách lần đầu / hiện hành, dự phòng), `budget_revisions` (điều chỉnh có duyệt, chỉ 1 điều chỉnh chờ duyệt), `plan_items.budget_id`, `plan_item_lines` (chi tiết hạng mục). Quyền mới `budget.manage` (MANAGER, PROC_ADMIN, DIRECTOR, SUPER_ADMIN; migration tự cấp). Submenu mới "Ngân sách gốc" (`/budgets`). Không đổi dữ liệu cũ.
- Mô hình 3 tầng không tính trùng: ngân sách gốc là trần; gói kế hoạch đã duyệt trừ vào phần khả dụng (= ngân sách − dự phòng − đã phân bổ); tổng chi tiết hạng mục chỉ là ước tính của gói, không cộng thêm.
- Chặn vượt trần khi duyệt gói, mở lại gói, duyệt điều chỉnh / bổ sung ngân sách gói, gắn gói đã duyệt vào ngân sách (lỗi `BUDGET_EXCEEDED`, cả giao dịch bị huỷ); ngân sách gốc phải đã duyệt và cùng năm. Không cho hạ trần dưới phần đã phân bổ (`BELOW_ALLOCATED`). Gói đã duyệt chỉ được gắn ngân sách gốc lần đầu, không chuyển sang ngân sách khác.
- Maker-checker: người lập không tự duyệt ngân sách hay điều chỉnh. Mọi thay đổi ghi audit trong cùng giao dịch.
- Chi tiết hạng mục: hãng, model, SKU, thông số, đơn vị tính, số lượng, đơn giá, chiết khấu, VAT; thành tiền tính ở máy chủ bằng numeric; cảnh báo khi tổng chi tiết vượt ngân sách gói.
- Giao diện: màn hình **Ngân sách gốc** (danh sách theo năm, số liệu khả dụng, tạo / sửa / duyệt / đóng / điều chỉnh / duyệt điều chỉnh), ô chọn ngân sách gốc và mục **Chi tiết hạng mục** trong hộp thoại gói kế hoạch.
- Test: 7 test API mới (backend **315/315**), 3 widget test mới (Flutter **62/62**).

### Bố cục form, nhóm trường, kéo-thả, xem trước theo vai trò (01/12, nhánh `feature/studio-form-layout`)
- Bộ Custom Field có thêm **nhóm trường** (`groups`: mã, nhãn vi/en, thu gọn mặc định) và **độ rộng** từng trường (`width`: cả hàng / nửa hàng). Server kiểm tra: mã nhóm hợp lệ, không trùng, có nhãn; trường chỉ gán vào nhóm đã khai báo. Bộ trường cũ chưa khai báo nhóm vẫn hợp lệ.
- Khối Thông tin bổ sung (PR/Task) và hộp thoại nhập hiển thị theo nhóm; trường nửa hàng đứng cạnh nhau trên màn hình rộng, tự xuống hàng trên màn hình hẹp; nhóm thu gọn mở khi bấm.
- Trình soạn bộ trường: khai báo nhóm (mỗi dòng `ma_nhom=Tên nhóm`), chọn nhóm và độ rộng cho từng trường, **kéo-thả** để đổi thứ tự (vẫn giữ nút lên / xuống). Bộ trường cũ có `group` nhưng chưa khai báo được tự gợi ý nhóm.
- **Xem trước form theo vai trò** trong Studio (API mới `GET /config/form-preview/roles`, `POST /config/form-preview`, quyền `config.read`): chọn vai trò, xem trường nào hiện / sửa được / bị ẩn, tính theo quyền hiện hành của vai trò trong DB, gồm cả quyền đọc / cập nhật hồ sơ PR, Task và phạm vi. Không đọc dữ liệu nghiệp vụ.
- Test: backend **328/328** (thêm 2 unit test, 1 API test), Flutter **67/67** (thêm 6 test), E2E mới `e2e/form-layout.mjs` **19/19**, E2E `e2e/dynamic-form.mjs` chạy lại **15/15**. Vị trí nửa hàng chỉ kiểm bằng widget test và ảnh chụp (không đo được qua semantics của Flutter Web).

### D-22 / REQ-SE-007: SUPER_ADMIN bắt buộc MFA + break-glass (01/12)
- **MFA bắt buộc**: tài khoản có vai trò SUPER_ADMIN chưa bật MFA chỉ gọi được `/auth/me`, `/auth/change-password`, `/auth/mfa/setup`, `/auth/mfa/enable` (mọi route khác trả 403 `MFA_ENROLLMENT_REQUIRED`); không tự tắt MFA (`403 MFA_MANDATORY`). Flutter tự chuyển tới trang Bảo mật tài khoản, bật xong thì tải lại menu. Máy chủ thiếu `DATA_ENCRYPTION_KEY` thì không bật được MFA (SUPER_ADMIN bị khoá ngoài, có chủ đích: fail-closed).
- **Break-glass**: SUPER_ADMIN không còn mặc nhiên có `pr.read_confidential` (bỏ khỏi catalog; migration 016 xoá khỏi CSDL đã triển khai). Muốn xem hồ sơ mật (PR, TTMS, hợp đồng) gọi `POST /break-glass` với lý do ≥ 20 ký tự; quyền chỉ cho đúng hồ sơ đó, hết hạn sau `break_glass.minutes` (mặc định 30, giới hạn 5–240). Mỗi lần: dòng `break_glass_access`, audit `break_glass.access` (kèm lý do) trong cùng transaction, và sự kiện `BREAK_GLASS_ACCESS` gửi Auditor (quy tắc thông báo mặc định, cấu hình được). `GET /break-glass` (quyền `audit.read`) xem nhật ký.
- **Không có tài khoản demo SUPER_ADMIN** trong seed (test kiểm tra).
- Phạm vi chưa làm: chưa có màn hình Flutter để SUPER_ADMIN nhập lý do break-glass (hiện chỉ qua API); phụ lục hợp đồng chưa kế thừa break-glass của hợp đồng cha; chưa cảnh báo mỗi lần đọc trong thời hạn (mới cảnh báo mỗi lần cấp quyền).
- Kết quả: backend 335/335 (33 file), `tsc` sạch; Flutter `analyze` sạch, 62/62 (chạy cục bộ).

### AI Copilot vòng 2 (28/11, nhánh `feature/ai-copilot-2`)
- Adapter **AWS Bedrock** (Converse API, khoá API Bedrock) và **Google Vertex AI** (JSON service account trong `AI_*`, ký JWT lấy token, cache). Migration 031 mở rộng loại provider. Chỉ test hợp đồng cục bộ.
- **Giai đoạn 5, khung đánh giá**: migration 032 (`ai_eval_cases`, `ai_eval_runs`, `ai_eval_results`), chạy nền qua Gateway với quyền người chạy, chấm theo nguồn KB / từ khoá / cụm từ cấm, câu số liệu Bỏ qua khi chưa có LLM, chỉ người chạy thấy câu trả lời. Bộ 16 câu khởi tạo (origin STARTER). Tab **Đánh giá** trong Quản trị AI.
- **Giai đoạn 4, đề xuất hành động Level 2/3**: migration 033 (`ai_action_proposals`). LLM chỉ tạo đề xuất (PR nháp; công việc cho chính mình; bình luận công việc); chủ đề xuất bấm Xác nhận mới chạy service nghiệp vụ, có audit; hết hạn 24 giờ. Tính năng `DRAFT_ACTIONS`, `CONFIRMED_ACTIONS` mặc định tắt. Thẻ Xác nhận / Từ chối trong Copilot.
- Kết quả: backend 280/280, Flutter 31/31, E2E 25/25. Vẫn chưa gọi LLM thật.

### Form động trong PR/Task + trình soạn trường dạng bảng (28/11, nhánh `feature/studio-dynamic-form`)
- Khối **Thông tin bổ sung** trong chi tiết PR và hộp thoại chi tiết Task: hiển thị các Custom Field đang hiệu lực (giá trị định dạng theo loại: tiền VND, số, %, ngày, lựa chọn), ẩn trường có điều kiện khi chưa có giá trị, tự ẩn khi đối tượng chưa có bộ trường hoặc người dùng ngoài phạm vi.
- Nhập liệu: TEXT, LONG_TEXT, NUMBER, CURRENCY, PERCENTAGE, DATE, DATETIME, CHECKBOX, DROPDOWN, RADIO, MULTI_SELECT. Chỉ gửi trường sửa được và có thay đổi, kèm `version` (khoá lạc quan). Trường công thức chỉ hiển thị, server tự tính. ATTACHMENT / LOOKUP / DYNAMIC_TABLE chỉ xem (chưa nhập được trên giao diện).
- Lỗi kiểm tra từ server (422) hiện ngay trong hộp thoại kèm nhãn trường, giữ nguyên dữ liệu đã nhập; xung đột phiên bản (409) thì tải lại dữ liệu mới nhất.
- Studio: bộ CUSTOM_FIELD_SET soạn bằng **bảng trường** (mã, nhãn vi/en, loại, bắt buộc, lựa chọn, công thức, điều kiện hiển thị, thứ tự) thay cho sửa JSON; thuộc tính nâng cao được giữ nguyên; vẫn còn nút "Sửa JSON".
- Test: 12 widget test mới (Flutter **59/59 đạt** sau khi gộp main), E2E mới `e2e/dynamic-form.mjs` **15/15 đạt** (phát hành bộ trường qua 3 người › manager nhập trong chi tiết PR › server tính công thức 21 × 2 = 42). Chưa làm: bố cục kéo-thả / nhóm trường / xem trước theo vai trò (phần còn lại của R-053).

### Gộp nhánh vào main (28/11, thread merge PR)
- Đã merge theo thứ tự PR #1 (bộ cài), #2 (AI Copilot), #3 (Administration Studio), #4 (PMO), #5 (Menu MN-1), mỗi PR chỉ merge khi CI (backend + Flutter) xanh. Migration không trùng số: 030 AI, 040 Studio, 050–052 Menu. Backend sau khi gộp đủ: 308/308 test đạt.
- PR #6: ký APK/AAB bằng keystore qua `VBP_KEYSTORE_*`; `release.yml` giải mã secret `VBP_KEYSTORE_BASE64` ra file tạm và xoá sau build (không có secret thì cảnh báo, ký bằng khoá debug).
- Migration **052**: thêm `M17_STUDIO` (Administration Studio, `/studio`, quyền `config.read`) dưới Quản trị hệ thống; menu dự phòng phía client cũng có mục này. (Menu AI Copilot do migration 051 của nhánh Menu mở.)
- Quyết định giữ nguyên: TTMS và PO là một (D-01, Q-17 đã đóng); ADR-001 giữ Modular Monolith (D-16).

### Tái cấu trúc Menu và Cơ cấu tổ chức động, Phase MN-1 (28/11, nhánh `feature/menu-restructure`)
- Đặc tả "Master Menu Restructuring" của Calvin (56 mục), mã REQ-MN-002…055 / R-080…R-133 / AT-MN-01…35 (thống nhất với thread PMO). Gap Analysis, Menu Catalogue và Master Execution Plan: `docs/14-menu-restructure-gap-analysis.md`.
- Migration **050**: bảng `nav_menus` (18 menu + 46 submenu; 8 menu đầu theo thứ tự bắt buộc, khoá vị trí, không ẩn được; mục chưa triển khai đánh dấu PLANNED và không hiện với người dùng), `org_unit_types` (12 loại mặc định: Khối, Trung tâm, Phòng, Bộ phận, Văn phòng HĐQT, Văn phòng TGĐ, Ban, Ban Dự án, Dự án, Chi nhánh, Đơn vị kinh doanh, Đơn vị khác; Admin thêm được), `departments` thêm ngày hiệu lực + version, `org_unit_history`. Bỏ CHECK cứng 5 loại đơn vị (thay bằng khoá ngoại). Không xoá dữ liệu.
- API mới: `GET /navigation` (menu theo quyền), `GET/PATCH /navigation/config`, `POST /navigation/config/reorder`; `/org/unit-types`, `/org/units` (cây, `as_of`), tạo / sửa / di chuyển (chặn vòng) / ngừng / kích hoạt lại, `/org/units/:id/history`. PR: bộ lọc `children_only`. `master/all` trả `unit_types` từ DB.
- Quyền mới `nav.configure`, `org.manage` (64 quyền). Migration tự cấp cho ADMIN, DIRECTOR, SUPER_ADMIN trên DB đã có dữ liệu.
- Phạm vi danh mục mua sắm theo chi nhánh dùng cờ `org_unit_types.is_branch` (trước đây so cứng `unit_type = 'BU'`).
- Giao diện: sidebar dựng từ `/navigation` (nhóm mở rộng có submenu, tô sáng submenu đang mở, menu dự phòng khi API lỗi), màn hình **Cấu hình Menu** (`/admin/menus`) và **Cơ cấu tổ chức** (`/org-structure`), danh sách PR chính / PR con.
- Test: 12 test API mới, 6 test Flutter mới, E2E `e2e/menu-restructure.mjs` (13 kiểm tra). Toàn bộ: backend 244/244, Flutter 29/29, E2E 13/13.

### PMO: Master Requirements Register và kế hoạch thực thi (28/11)
- Thêm `pmo/` (nguồn dữ liệu CSV duy nhất + `generate.py`) sinh 7 file Excel (Register, Master Tracker, RTM, Roadmap, QA & Test, Risk & Issue, Release Checklist) và 2 file Word (Status & Execution Plan, Software Description & System Specification).
- Register 251 yêu cầu, gồm 55 yêu cầu Menu Restructuring (REQ-MN-001…055) và 35 acceptance test AT-MN-01…35; ánh xạ R-045…R-079 (Admin Studio) và R-080…R-133 (Menu).
- Thêm `SECURITY_REVIEW.md`, `MASTER_EXECUTION_PLAN.md`, `RISK_REGISTER.md`, `PLATFORM_COMPATIBILITY.md`; cập nhật các tài liệu điều hành. Không đổi mã ứng dụng.
- Chạy lại kiểm thử: main 836250d 232/232, nhánh AI 262/262, nhánh Admin Studio 263/263, npm audit production 0 lỗ hổng.

### Administration Studio - Phase B: giao diện (28/11, nhánh `feature/admin-studio`)
- Màn hình **Administration Studio** (`/studio`, quyền `config.read`): danh sách cấu hình theo loại, tạo cấu hình từ mẫu JSON, lịch sử phiên bản (người soạn / kiểm tra / phê duyệt, ngày hiệu lực).
- Vòng đời phiên bản trên giao diện: sửa nháp, kiểm tra, chạy thử (sandbox), so sánh với bản hiệu lực, trình, rút, kiểm tra đạt / từ chối (bắt buộc lý do), phê duyệt có ngày hiệu lực, rollback, tắt / bật khẩn cấp. Nút hiện theo quyền; SoD vẫn do backend chặn.
- Giám sát Automation (lọc trạng thái, chạy lại run lỗi, xử lý ngay) và Formula tester.
- Test: 12 widget test mới (Flutter 35/35 đạt); E2E `e2e/admin-studio.mjs` với API + PostgreSQL thật: admin soạn › manager kiểm tra › director phê duyệt (20 bước). Chưa làm: trình soạn trực quan (form / workflow canvas), hiện vẫn sửa nội dung dạng JSON.
- ADR-001 (giữ Modular Monolith) được Calvin chấp thuận 28/11 (D-16).

### Administration Studio - Phase A: nền tảng cấu hình Low-code (28/11, nhánh `feature/admin-studio`)
- Migration 040. Module mới `backend/src/modules/config/`, API `/api/v1/config` (23 endpoint). 4 quyền mới `config.read`, `config.design`, `config.review`, `config.approve`; vai trò mới BUSINESS_ADMIN; SoD BUSINESS_ADMIN × AUDITOR. Ma trận quyền sinh lại bằng script mới `backend/scripts/gen-permission-matrix.ts`.
- **Configuration Governance**: phiên bản DRAFT › IN_REVIEW › REVIEWED › PUBLISHED / REJECTED / WITHDRAWN; người soạn, người kiểm tra, người phê duyệt phải khác nhau (service + CHECK DB); phiên bản đã publish bất biến và không xoá được (trigger); ngày hiệu lực hẹn trước; rollback tạo phiên bản mới; tắt khẩn cấp; đánh giá ảnh hưởng (chặn xoá / đổi loại trường đang có dữ liệu); xuất / nhập cấu hình có checksum, nhập chỉ tạo bản nháp; audit mọi bước.
- **Safe Expression Engine**: parser tự viết, không eval, 20 hàm danh sách trắng, chặn prototype, giới hạn kích thước / độ sâu / số bước, số thập phân cố định BigInt.
- **Custom Field** (CUSTOM_FIELD_SET) cho 9 đối tượng, 16 loại trường, điều kiện hiển thị / bắt buộc, quyền xem / sửa từng trường, công thức do server tính, Dynamic Table, deprecated giữ lịch sử. Nhập dữ liệu cho PR và Task (`/config/custom-data`), phạm vi 404, khoá lạc quan, audit trước / sau.
- **Workflow Designer** (WORKFLOW): bước START / TASK / APPROVAL / CONDITION / PARALLEL_SPLIT / PARALLEL_JOIN / END, liên kết NORMAL / RETURN / REJECT, SLA, phê duyệt tuần tự / song song / bất kỳ, Maker-Checker, leo thang; kiểm tra ngõ cụt / deadlock / vòng lặp / nhánh mặc định; mô phỏng đường đi + tổng SLA. **Chưa điều khiển hồ sơ PR thật** (engine thực thi là Phase C).
- **Automation Engine** (AUTOMATION_RULE): `emit()` của Notification Engine ghi thêm sự kiện vào outbox `domain_events` trong cùng transaction; WHEN sự kiện › IF điều kiện › THEN NOTIFY / CREATE_TASK / LOG; idempotency, retry backoff, FAILED + giám sát + chạy lại; hành động phê duyệt / thanh toán bị cấm. Tiến trình nền `AUTOMATION_INTERVAL_SEC` (mặc định 30 giây).
- Tài liệu: `docs/11-enterprise-gap-analysis.md` (35 yêu cầu R-045…R-079), `docs/12-architecture-roadmap.md` (9 sơ đồ), `docs/13-administration-studio.md`, `docs/adr/ADR-001…004`, `docs/test-reports/admin-studio-phase-a.md`.
- Test: 17 unit + 14 API mới; toàn bộ backend **261/261 đạt**. Chưa làm: giao diện Studio (Flutter), Form Builder, Workflow canvas, Role Builder.
- Migration **051**: sau khi AI Copilot vào main, mở menu 15 "AI Copilot – Quản trị" (`/ai-admin`), hiện khi có một trong `ai.admin`, `ai.monitor`, `ai.kb_manage` (cột `permission` hỗ trợ dạng `a|b`).

### Siết kiểm soát nghiệm thu trước thanh toán, RSK-015 (28/11)
- Biên bản nghiệm thu chung cả hợp đồng (không gắn mốc) chỉ mở khoá thanh toán FINAL; PARTIAL và RETENTION cần biên bản gắn đúng mốc.
- Cài đặt `payment.require_acceptance` chỉ đổi qua đề xuất Maker-Checker: `POST /master/control-settings/proposals` (`master.manage`), duyệt bởi người khác có `master.approve_config` tại `.../decision`, `GET /master/control-settings`. Migration 015, audit `config.control_setting_*`. Chưa có màn hình giao diện cho đề xuất này.

### Chặn thanh toán khi chưa nghiệm thu (28/11)
- Yêu cầu thanh toán loại PARTIAL / FINAL / RETENTION trả 422 `ACCEPTANCE_REQUIRED` nếu mốc chưa có biên bản nghiệm thu ĐÃ CHẤP NHẬN (biên bản gắn đúng mốc hoặc biên bản chung của hợp đồng). ADVANCE, REFUND, ADJUSTMENT không bị chặn. Tắt được bằng cài đặt `payment.require_acceptance` = false. Test trong `ttms-contract.test.ts`, thông báo vi/en.

### AI Copilot (28/11, nhánh `feature/ai-copilot`)
- Đánh giá khả thi, so sánh provider, kiến trúc, phân kỳ, blocker: `docs/10-ai-copilot.md`.
- Migration 030 (bảng `ai_*`, `ai_requests` append-only). AI **tắt mặc định**; khi bật chỉ có Hướng dẫn sử dụng.
- 4 quyền mới `ai.use` (mọi vai trò, gồm Khách), `ai.admin`, `ai.monitor`, `ai.kb_manage` (tổng 66 quyền sau khi gộp main); ma trận sinh lại.
- Gateway độc lập provider (OpenAI-compatible, Azure OpenAI, Anthropic, Gemini), fallback, chế độ RETRIEVAL_ONLY khi chưa có provider được duyệt (trích đoạn KB thật, không giả lập câu trả lời).
- Công cụ Level 1 chỉ đọc chạy dưới quyền người hỏi: tìm KB, điều hướng, giải thích chỉ số, tra cứu dữ liệu qua Reporting Engine (nguồn, thời điểm, phạm vi, bộ lọc), tìm hồ sơ, xem PR.
- Bảo mật: phân loại dữ liệu theo provider, giữ lại kết quả vượt mức, DLP, phát hiện prompt injection, kiểm tra đầu ra, GUARDRAILS cố định, quota / ngân sách, audit, xoá hội thoại hết hạn.
- Provider, KB, prompt đều qua Maker-Checker. Khoá API chỉ lưu tên biến môi trường `AI_*`.
- Giao diện: nút Copilot nổi, khung chat (bên phải hoặc toàn màn hình khi hẹp), lịch sử, gợi ý theo màn hình, thẻ dữ liệu có nguồn, AI Search, màn hình **Quản trị AI** (Cấu hình, Provider, Knowledge Base, Giám sát, Mẫu prompt). i18n riêng `lib/core/i18n_ai.dart`.
- Chưa làm: gọi LLM thật (chưa có provider được duyệt), AI tạo báo cáo, Phase 3–5.

### Bộ cài Windows / Android: build và cài thử thật (28/11)
- Build trên Windows 11 (Flutter 3.50.1, VS Build Tools 2026 C++, Inno Setup 6): `ERP_Procurement_Setup.exe` tạo được, cài được, mở app và đăng nhập được.
- Sửa `ERP_Procurement.iss`: Inno Setup không có sẵn `Vietnamese.isl` (lỗi biên dịch) nên đóng gói kèm `installer/windows/Languages/`; thêm icon, `PrivilegesRequiredOverridesAllowed` (cài không cần Admin), tên gỡ cài đặt.
- Sửa `scripts/build-windows.ps1`: tự tìm Flutter / ISCC (kể cả Inno Setup cài theo người dùng), dừng khi một bước lỗi, `--build-name`.
- Android: thêm quyền `INTERNET` (bản release thiếu quyền này nên không gọi được API). APK build được, chưa chạy thử trên thiết bị.

### Approval Matrix 9 dải, bỏ chờ Pháp chế (28/11)
- Ma trận PR mặc định mới (chỉ nạp khi bảng trống): 9 dải ≤50tr, ≤100tr, ≤200tr, ≤300tr, ≤500tr, ≤1 tỷ, ≤1,5 tỷ, ≤2 tỷ, >2 tỷ với 1,1,2,2,2,2,3,4,5 cấp (số cấp là giả lập). **Đổi quy tắc biên**: dải là "≤ ngưỡng" (bao gồm), trước đây loại trừ ngưỡng trên. Cơ sở dữ liệu đã có ma trận cũ giữ nguyên, đổi qua màn hình cấu hình.
- Test cập nhật: unit biên bao gồm, test seed 9 dải, test thêm cấp ở dải >2 tỷ, test PR đổi ngân sách 1,5 tỷ để còn 3 cấp.
- Tên cấp mặc định đổi thành Approver 1..5 (D-14). Thêm thẻ `apple-mobile-web-app-capable` cho bản web trên iPhone (D-15); đã chụp màn hình đăng nhập bằng Chromium giả lập iPhone 13, chưa thử trên Safari thật.
- Logo chữ VB (D-13), stamp không cần Pháp chế (D-11). Xem DECISION_LOG D-13 đến D-15.

### MFA trên giao diện, Docker E2E (28/11)
- Màn hình **Bảo mật tài khoản** (`/security`, menu người dùng): bật MFA bằng mã QR hoặc khoá thủ công, tắt bằng mật khẩu + mã 6 số (`POST /auth/mfa/disable`). Quản trị (`user.manage`) đặt lại MFA khi mất thiết bị (`POST /users/:id/mfa-reset`, có lý do, ghi audit, thu hồi phiên; không tự đặt lại cho mình; chỉ SUPER_ADMIN đặt lại cho SUPER_ADMIN). Thêm phụ thuộc Flutter `qr_flutter`.
- **Sửa lỗi triển khai Docker** (I-016): thư mục tài liệu ghi được + volume `doc_data`, nginx cho upload 30 MB, biến `CLAMAV_HOST` / `CLAMAV_PORT` trong compose.
- Docker E2E đã chạy thật với migration 003-014 (kết quả trong TEST_REPORT).

### Giao hàng và nghiệm thu (28/11)
- Migration 014; 3 quyền mới `delivery.read`, `delivery.record`, `delivery.accept` (tổng 62 quyền). API `/deliveries`: ghi nhận giao hàng theo dòng hợp đồng (không vượt số lượng đặt `OVER_DELIVERY`, không ghi ngày tương lai, chỉ hợp đồng ACTIVE), huỷ phiếu (chặn khi đã nằm trong biên bản nghiệm thu), lập biên bản nghiệm thu (hàng hoá bắt buộc có phiếu giao), quyết định nghiệm thu theo Maker-Checker (người lập không tự duyệt `SOD_VIOLATION`, từ chối cần lý do). Nghiệm thu đạt gắn mã biên bản vào mốc thanh toán (`acceptance_ref`).
- Giao diện: bảng **Giao hàng và nghiệm thu** trong chi tiết hợp đồng. 1 test backend mới (trong `ttms-contract.test.ts`), 1 widget test mới.
- Chưa làm: yêu cầu thanh toán chưa bị chặn khi mốc chưa có nghiệm thu; chưa có biên bản nghiệm thu in/ký (stamp) và đính kèm file vào biên bản.

### Bảo mật kho tài liệu và giao diện tài liệu (28/11)
- Migration 013. **Quét mã độc khi upload**: lớp tích hợp sẵn (chữ ký EICAR, PDF có hành động `/Launch`, DOCX/XLSX có macro) và ClamAV tuỳ chọn qua `CLAMAV_HOST`/`CLAMAV_PORT`; đã cấu hình ClamAV mà không kết nối được thì từ chối upload (503 `SCAN_UNAVAILABLE`). Lớp tích hợp sẵn KHÔNG thay thế phần mềm diệt virus; ClamAV chưa được thử trong môi trường này.
- **Watermark động** cho PDF mật khi tải (người tải, thời điểm, mã tài liệu; không đóng dấu được thì không trả file) và cho mọi PDF tải qua link. Ảnh và Office chưa có watermark.
- **Link chia sẻ có thời hạn** (chỉ PDF): token ngẫu nhiên, DB chỉ lưu hash, hiệu lực 1-168 giờ, 1-50 lượt tải, thu hồi được, tải không cần đăng nhập, giới hạn 30 lượt/phút/IP, ghi audit mỗi lần tạo/thu hồi/tải.
- Giao diện: bảng **Tài liệu đính kèm** trong chi tiết PR, TTMS, hợp đồng (tải lên, tải về, tạo / xem / thu hồi link). Thêm phụ thuộc Flutter `file_picker`.
- Test: `backend/test/api/documents.test.ts` (7 test), 1 widget test mới. Chưa kiểm tra bằng tay: chọn tệp thật bằng hộp thoại hệ điều hành (Playwright không điều khiển được), chứng từ thanh toán (payment) chưa có giao diện tải lên, OCR chưa làm.

### RFQ / RFP (28/11)
- Migration 012; 3 quyền mới `rfq.read`, `rfq.manage`, `rfq.award` (tổng 59 quyền). Luồng: tạo theo PR › mời NCC (chặn danh sách đen) › phát hành › ghi nhận báo giá › đóng › so sánh giá › chọn NCC (Maker-Checker, lý do khi không chọn giá thấp nhất hoặc dưới 3 báo giá) › tạo TTMS nháp từ RFQ.
- Màn hình RFQ / RFP (danh sách, chi tiết, bảng so sánh). Báo giá do Phòng Mua sắm nhập thay NCC; cổng NCC tự nộp báo giá chưa làm.

### Nhà cung cấp (28/11)
- Migration 011; API chi tiết NCC, thẩm định (Due Diligence), chấm điểm Scorecard (trọng số 30/25/20/15/10); màn hình **Nhà cung cấp** (danh sách, thêm, chi tiết, đổi trạng thái / danh sách đen có lý do). Có test backend và widget.

### Thay đổi theo yêu cầu 28/11 của Calvin
- Không dùng chữ ký số: thay bằng **stamp xác nhận** (tên người duyệt + ngày giờ) trên chi tiết PR và **phiếu trình ký PDF** (`GET /prs/:id/approval-sheet`, nút "In phiếu trình ký") có khung stamp và ô ký tay bằng bút. Ghi audit khi in. Giá trị pháp lý của stamp cần Pháp chế Vietbank xác nhận.
- **Approval Matrix 5 cấp cấu hình được** (migration 010): tên cấp, người phê duyệt chỉ định, thêm cấp, đổi ngưỡng tiền. Thay đổi đi theo Maker-Checker (đề xuất bởi `master.manage`, duyệt bởi `master.approve_config`, khác người). Màn hình mới: Người dùng & Phân quyền › Ma trận phê duyệt. Gỡ `PUT /master/approval-matrix`. Vai trò Phó Chủ tịch / Chủ tịch HĐQLMS được cấp `pr.approve`.
- Ngưỡng tiền mặc định (100 triệu, 1 tỷ, 5 tỷ, 20 tỷ) là GIẢ LẬP. DB đã triển khai không tự có ma trận 5 cấp và quyền mới (xem I-009).

### Thêm mới (backend, đã kiểm thử; chưa có giao diện)
- Tiếp nhận PR (checklist hồ sơ, quyết định tiếp nhận / có điều kiện / trả lại / từ chối) và SLA 15 mốc theo ngày làm việc, tạm dừng có maker-checker.
- Áp dụng ý tưởng từ SRD Kế hoạch mua sắm tham khảo (chi tiết: `docs/08-srd-gap-analysis.md`):
  - danh mục hàng hoá chuẩn; hạng mục mua sắm theo năm (duyệt maker-checker, sao chép, nhập file, phạm vi Hội sở / Chi nhánh / Toàn hàng);
  - bước Trưởng đơn vị xác nhận (`UNIT_REVIEW`, vai trò `UNIT_HEAD`); lý do trả lại;
  - bắt buộc thuyết minh; đơn vị chịu chi phí; phân loại tài sản; hình thức mua;
  - duyệt hàng loạt tất cả hoặc không; tổng hợp theo đơn vị; lọc gồm đơn vị con;
  - số lượng đã đặt / còn lại; file mẫu nhập liệu (nhập theo mã).
- Bàn giao / phân công lại (`/api/v1/assignments`): bàn giao hàng loạt PR và task (vĩnh viễn / tạm thời / thay thế khi nghỉ phép), hoán đổi PIC–Backup, người nhận xác nhận kèm checklist, hoàn nguyên thủ công hoặc tự động khi quá ngày trả lại (chỉ trả lại phân công chưa bị đổi tiếp), lịch sử phân công PR / task, khối lượng công việc theo phạm vi.
- Thông báo & email (`/api/v1/notifications`): 26 quy tắc (24 tự động theo sự kiện, 2 gửi thủ công) gồm: (PR tiếp nhận / thiếu hồ sơ / quyết định, phân công, bàn giao, tách PR, task, SLA cảnh báo / vi phạm, nhắc hạn 24h / 48h, chờ duyệt có nhắc và leo thang, phê duyệt nội bộ từ muasam@, phê duyệt HĐQLMS từ hoidongquanlymuasam@, hợp đồng sắp hết hạn, thanh toán sắp đến hạn / quá hạn, cảnh báo bảo mật, email lỗi); mẫu email Việt / Anh có phiên bản; hộp thư cá nhân, tạo task từ thông báo; hàng đợi email có xem trước / sửa / duyệt & gửi (maker-checker), gửi thủ công, Send As theo quyền, chống trùng, thử lại, cảnh báo lỗi, gửi lại, audit. Chỉ gửi tới người dùng nội bộ xem được hồ sơ; không đính kèm file; hồ sơ mật được ẩn tiêu đề. Bộ chuyển thư hiện là GIẢ LẬP (chưa gửi ra ngoài) cho tới khi có hộp thư.
- KPI Engine (`/api/v1/kpi`): 18 KPI (14 tính tự động từ dữ liệu thật, 4 định tính nhập tay), mỗi KPI có định nghĩa, công thức, đơn vị, nguồn dữ liệu, chiều đánh giá; 8 bộ chỉ tiêu (Phòng, Team, 6 vai trò) với chỉ tiêu và trọng số tổng 100 (chỉ tiêu mặc định là GIẢ LẬP, cần Phòng Mua sắm xác nhận). Kỳ tháng / quý / năm / tuỳ chọn; tính KPI theo kỳ (chỉ đếm PR lá nên không tính trùng PR cha / con; mỗi việc chỉ ghi nhận cho 1 người; tỷ lệ Team / Phòng tính lại từ tử số / mẫu số); KPI không phát sinh dữ liệu không bị tính 0 điểm (có tỷ lệ bao phủ); xếp loại, xếp hạng; nhập KPI định tính và điều chỉnh KPI tự động bắt buộc lý do, có lịch sử; trình / trả lại / duyệt (maker-checker, không tự đánh giá mình); khoá kỳ; xu hướng theo tháng; bằng chứng truy về hồ sơ gốc; thông báo khi kết quả được duyệt. Quyền mới `kpi.read`, `kpi.manage`, `kpi.evaluate`, `kpi.approve`.
- Dashboard & Báo cáo (`/api/v1/analytics`, chi tiết: `docs/09-dashboards-reporting.md`): 17 nguồn dữ liệu (PR, dòng hàng PR → TTMS → hợp đồng, checklist hồ sơ, quyết định tiếp nhận, SLA từng mốc, tạm dừng SLA, task, TTMS, lượt duyệt, chi tiêu, kế hoạch, hợp đồng, đợt thanh toán, khoản thanh toán, KPI, khối lượng công việc, nhật ký); mỗi chỉ số có định nghĩa, công thức, đơn vị, nguồn; bộ truy vấn theo khoá (không nhận SQL từ client) với nhóm theo năm / quý / tháng / tuần / ngày, lọc, Top N, lọc theo chỉ số, so sánh 2 kỳ, drill-down tới hồ sơ gốc, xuất CSV (quyền `report.export`, ghi nhật ký, chống chèn công thức Excel); 34 dashboard mẫu theo mục 15 (chỉ lưu cấu hình, không có số liệu cứng); dashboard tự tạo / sao chép / chia sẻ (số liệu luôn theo quyền người xem); bộ lọc chung cho cả dashboard; báo cáo tuỳ chỉnh lưu lại, chạy theo lịch ngày / tuần / tháng chỉ cho chủ báo cáo. Số liệu tiền chỉ cộng bản ghi người xem được xem giá (không được xem thì trả rỗng, không hiển thị 0). Hàm lịch làm việc trong SQL đã kiểm thử đối chiếu với SLA / KPI. Quyền mới `dashboard.manage`, `report.export`.
- Migration 003–009 (kế hoạch, hợp đồng, tiếp nhận, SLA, phân công, danh mục, thông báo, KPI, phân tích & báo cáo, loại gói mua sắm). Changelog đầy đủ của v0.2 sẽ hoàn thiện khi đóng gói.

### Thêm mới (giao diện Flutter)
- SLA: tạm dừng (yêu cầu, duyệt / từ chối, kết thúc) và bỏ qua mốc ngay trong chi tiết PR.
- Hạ tầng bàn giao (chưa chạy thử): workflow CI / release GitHub Actions, script Inno Setup, script build Windows / mobile.
- Màn hình Bàn giao & Khối lượng (quyền `pr.assign`): danh sách bàn giao, tạo bàn giao, xác nhận đã nhận, hoàn nguyên, bảng khối lượng công việc theo người.
- Chi tiết PR: panel Tiếp nhận hồ sơ (checklist, thêm mục, đổi trạng thái, 4 quyết định tiếp nhận) và SLA theo mốc (tổng quan, hoàn thành mốc); 7 thông báo lỗi nghiệp vụ có bản Việt / Anh.
- Thêm / sửa / khoá người dùng (quyền `user.manage`); chỉ sửa vai trò khi người dùng có đúng 1 vai trò.
- Tab Nhật ký kiểm toán trong màn hình Người dùng & Phân quyền (quyền `audit.read`): lọc theo đối tượng / hành động, phân trang, kiểm tra chuỗi hash.
- Dashboard & Báo cáo: danh sách dashboard theo nhóm, xem dashboard 12 cột (lọc chung, sửa, sao chép, chia sẻ, đổi tên, xoá), biểu đồ vẽ nội bộ (thẻ KPI, đồng hồ, cột, đường, vùng, kết hợp, thác nước, tròn, phễu, nhiệt, treemap, phân tán, bảng, pivot, lịch, kanban), định nghĩa chỉ số, xem hồ sơ gốc (drill-down theo đúng chỉ số), xuất CSV (quyền `report.export`), lưu thành báo cáo, màn hình báo cáo.
- KPI: kỳ đánh giá, tính KPI, xếp hạng, trình / duyệt / trả lại, chi tiết kết quả kèm công thức, xu hướng, bằng chứng; điều chỉnh có lý do.
- Thông báo: chuông, hộp thư, đánh dấu đã đọc, tạo task từ thông báo.
- Backend: drill-down nhận thêm `measure` để chỉ liệt kê đúng bản ghi được chỉ số đó đếm.
- Vai trò mới SUPER_ADMIN (toàn quyền, không được gán cùng AUDITOR); Giám đốc có toàn bộ quyền ALL.
- Ma trận phân quyền (`docs/03-permission-matrix.md`) sinh lại: 59 quyền, 19 vai trò.
- Test xác nhận một TTMS / PO gộp được dòng hàng của nhiều PR và PR con.
- Gói mua sắm tuỳ chỉnh, áp dụng cho Hàng hoá, Thiết bị hạ tầng, Tư vấn, Dịch vụ, Dự án, Sự kiện, Giải pháp, Xây dựng, Cải tạo / sửa chữa, Khai trương... (migration 009, `/api/v1/master/package-types`): `ITEMIZED` (có đơn giá), `LUMP_SUM` (trọn gói), `MIXED` (Gói mua sắm Dự án); 10 loại mặc định (6 loại tổng hợp là `MIXED`); gắn vào PR, PR con kế thừa, lọc danh sách PR theo loại gói; đổi cách tính giá bị chặn khi đã có PR dùng; mọi thay đổi ghi audit.
- TTMS / PO cho PR dạng gói không có đơn giá từng hạng mục: dòng TTMS tham chiếu `pr_id` (thay cho `pr_line_id`), giá trị kiểm theo tổng ngân sách PR / PR con; tự tạo dòng "gói" (SL 1) có ghi audit. PR đã có dòng hàng thì phải chọn dòng (`PR_HAS_LINES`).

### Kiểm thử
- Backend: 17 file, 206/206 test đạt; `tsc --noEmit` sạch (27/11/2026).
- Flutter: `flutter analyze` không lỗi, `flutter test` 6/6 đạt. Chưa có test widget cho màn hình mới.

## [0.1.0] - 27/11/2026

Bản đầu tiên: Giai đoạn 1 (Kiến trúc) và lõi Giai đoạn 2 (RBAC, PR, Task). Dữ liệu giả lập; logo và màu tạm thời.

### Thêm mới

**Hạ tầng**
- Docker Compose gồm PostgreSQL 16, API (Node 22/Fastify) và Web (nginx, Flutter Web).
- Mạng backend nội bộ; image chạy user không phải root, có healthcheck.
- Migration SQL có checksum và advisory lock; seed dữ liệu tham chiếu, Admin ban đầu, dữ liệu demo (16 người dùng, 30 PR, 54 task).

**Bảo mật**
- Đăng nhập: scrypt, chính sách mật khẩu, khoá tài khoản sau 5 lần sai, rate limit, chống dò tài khoản.
- JWT 15 phút; refresh token xoay vòng, phát hiện dùng lại.
- MFA TOTP với secret mã hoá AES-256-GCM.
- Bắt buộc đổi mật khẩu lần đầu (API trả 403 `PASSWORD_CHANGE_REQUIRED` + màn hình Đổi mật khẩu).
- RBAC 4 tầng (module, hành động, bản ghi, trường) với 23 quyền và 12 vai trò; SoD 10 cặp; Maker-Checker.
- Hồ sơ mật; cấp quyền theo hồ sơ có thời hạn; Admin không đọc hồ sơ, không xem tài chính, không phê duyệt.
- Audit trail append-only có chuỗi hash SHA-256 và API kiểm tra toàn vẹn.
- Security headers, CSP, CORS whitelist; API docs tắt khi production.

**PR / TTNS**
- CRUD, mã `PR-YYYY-NNNN`, đa tiền tệ với tỷ giá chốt.
- Workflow 14 trạng thái; tạm dừng / tiếp tục, huỷ có lý do.
- Approval Matrix nhiều bước theo giá trị và loại PR, vòng phê duyệt.
- Đổi deadline bắt buộc lý do, nguyên nhân chậm và trách nhiệm; optimistic locking; lọc, sắp xếp, phân trang.

**Task**
- Task / subtask, checklist, bình luận.
- Giao việc theo phạm vi; Purchaser cập nhật hằng ngày; lịch sử đổi deadline.

**Dashboard** theo phạm vi vai trò: KPI PR / task, PR theo trạng thái, quá hạn theo trách nhiệm, deadline sắp tới, workload.

**Ứng dụng Flutter**
- Splash, Login (OTP), Đổi mật khẩu, Dashboard, danh sách / chi tiết / form PR, Task (bảng + Kanban kéo thả), Người dùng & Ma trận phân quyền, Giới thiệu.
- Sáng / tối, Việt / Anh, responsive desktop / mobile, tìm kiếm toàn cục, "Designed by Calvin Tran" ở Login / Footer / About.

**Kiểm thử**: 93 test backend (unit + API với DB thật), 6 test Flutter, E2E Playwright 18 bước.

**Tài liệu**: kiến trúc, ERD, ma trận phân quyền, workflow, roadmap, API, triển khai, báo cáo kiểm thử.

### Sửa lỗi (phát hiện khi kiểm thử, trước phát hành)
- Thu hồi họ refresh token bị rollback khi phát hiện dùng lại token (**High**).
- Cờ bắt buộc đổi mật khẩu chưa được thực thi (**High**).
- Sai mật khẩu hiện tại / OTP khiến app làm mới token và có thể đăng xuất (Medium).
- Guest được cấp quyền không thấy hồ sơ mật được cấp (Medium).
- Dashboard lỗi số tham số SQL (Medium).
- Logo tràn khung sidebar; thiếu glyph mũi tên trong font (Low).
