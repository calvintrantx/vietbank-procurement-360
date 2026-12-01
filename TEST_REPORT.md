# TEST REPORT (kết quả chạy thật)

Ngày chạy: 27/11/2026, môi trường Linux, PostgreSQL 16 cục bộ (không Docker). Báo cáo GĐ1 xem `docs/test-reports/phase1.md`.

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| **Nhánh `feature/menu-restructure` (Phase MN-1, 28/11 ~12:30 UTC)** | backend `npx vitest run`; frontend `flutter analyze`, `flutter test` | Backend **244/244 đạt** (23 file; 12 test mới trong `test/api/navigation-org.test.ts`), `tsc` sạch. Flutter **29/29 đạt** (6 test mới trong `test/navigation_test.dart`), analyze sạch. E2E trình duyệt `e2e/menu-restructure.mjs` **13/13 đạt**; nâng cấp DB có dữ liệu bằng migration 050 giữ nguyên dữ liệu. Chi tiết: `docs/test-reports/menu-mn1.md` |
| Backend (unit + API) | `cd backend && npm test` | **231/231 đạt** (22 file); `tsc` sạch. Chạy lại ngày 28/11 lúc 07:15, gồm thêm tài liệu (quét mã độc, watermark, link hết hạn), giao hàng / nghiệm thu, MFA tắt / đặt lại. Trước đó (02:49): 222/222 |
| Flutter widget (`app_test`, `screens_test`) | `cd frontend && flutter test` | **23/23 đạt** (28/11 lúc 07:14, thêm Tài liệu, Giao hàng và nghiệm thu, Bảo mật tài khoản). Trước đó 20/20 (chạy lại ngày 28/11, thêm Ma trận phê duyệt, Nhà cung cấp và RFQ; trước đó gồm Nhật ký kiểm toán, quản lý người dùng, Tiếp nhận & SLA, Bàn giao & Khối lượng, tạm dừng SLA) |
| Phân tích tĩnh Flutter | `flutter analyze` | Không có vấn đề |
| Build web release | `flutter build web --release --no-web-resources-cdn` | Thành công |
| Kiểm tra trình duyệt (Playwright, Chromium) | Đăng nhập manager, buyer1, auditor; mở Kế hoạch, TTMS, Hợp đồng, Gói mua sắm | Trang hiển thị đúng dữ liệu demo; **không có lỗi HTTP ≥ 400 và không có lỗi trang** trong 3 vai trò. Chụp ảnh đã xem tay |
| Trình duyệt, luồng ghi (admin) | Mở Gói mua sắm, bật/tắt một loại gói bằng công tắc | Có 10 công tắc; `PATCH /master/package-types/OPENING_PACKAGE` trả 200. Đây là dữ liệu dev (`vbp_ui`), không phải production |
| Trình duyệt, màn hình hẹp 390px (buyer1) và giao diện tối | Kế hoạch, TTMS, Hợp đồng, Gói (hẹp); TTMS (tối) | Bố cục đọc được, không tràn ngang, không lỗi HTTP/trang; ảnh đã xem tay cho TTMS (hẹp và tối), các màn hình hẹp còn lại chưa xem từng ảnh |
| Trình duyệt, tab Nhật ký kiểm toán (auditor) | Người dùng & Phân quyền > Nhật ký kiểm toán > Kiểm tra chuỗi hash | Danh sách 41 bản ghi, phân trang 1/2, thông báo "Chuỗi nhật ký toàn vẹn (41 bản ghi)". **Lần đầu hiện lỗi "Route not found"** vì giao diện gọi `/audit` thay vì `/audit-logs`; test widget không bắt được do mock cùng đường dẫn sai. Đã sửa và xem lại ảnh |
| Trình duyệt, quản lý người dùng (admin; proc.admin) | Mở màn Người dùng; nút Thêm người dùng; hộp thoại | `admin` (có `user.manage`) thấy nút và hộp thoại đúng; `proc.admin` (không có quyền) **không** thấy nút. **Chưa bấm Lưu để tạo / sửa người dùng trên trình duyệt**; logic gửi PATCH chỉ trường đổi được kiểm bằng widget test, API được kiểm bằng test backend |
| Trình duyệt, Tiếp nhận & SLA trong chi tiết PR (manager, PR-2026-0010, dữ liệu dev) | Bấm "Hoàn thành mốc" khi chưa tiếp nhận; "Tiếp nhận có điều kiện" kèm điều kiện; "Hoàn thành mốc" lại | Lần 1: API trả 422 `INTAKE_NOT_ACCEPTED`, giao diện hiện thông báo lỗi (đúng quy tắc nghiệp vụ; lúc đó thông báo còn tiếng Anh vì thiếu khoá i18n, đã thêm 7 khoá lỗi vi/en). Sau khi tiếp nhận có điều kiện: `POST intake-decisions` 200, hiện "Quyết định gần nhất", rồi `POST .../complete` 200 và thông báo "Đã lưu". Chưa thử: sửa trạng thái từng mục checklist, thêm mục, tạm dừng SLA, các vai trò khác |
| Trình duyệt, Bàn giao & Khối lượng (manager) | Mở màn Bàn giao & Khối lượng, tab Khối lượng công việc | Hiển thị 8 người với điểm tải và mức tải (Thấp / Bình thường / Cao / Quá tải), không lỗi HTTP. **Chưa thử** tạo bàn giao, xác nhận, hoàn nguyên trên trình duyệt (chỉ có widget test và test backend) |
| Trình duyệt, SLA đầy đủ 15 mốc + Tạm dừng SLA (manager, PR-2026-0010) | Mở chi tiết PR, bấm "Yêu cầu tạm dừng" | Hiển thị 15 mốc với nút Hoàn thành / Bỏ qua, mục Tạm dừng SLA, hộp thoại yêu cầu tạm dừng đúng. **Chưa bấm Lưu**, chưa thử duyệt / kết thúc tạm dừng trên trình duyệt (có widget test và test backend) |
| Trình duyệt, phiếu trình ký PDF (manager, PR-2026-0024, dữ liệu dev) | Mở chi tiết PR, bấm "In phiếu trình ký" | Hiện 3 khung stamp "ĐÃ DUYỆT · tên · ngày giờ" trên chi tiết PR; tải được `phieu-trinh-ky-PR-2026-0024.pdf` (PDF 1 trang). Đã xem ảnh PDF dựng từ API: tiếng Việt hiển thị đúng, có khung stamp và ô ký tay. Chưa kiểm thử in ra giấy, chưa có test widget cho màn chi tiết PR |
| Trình duyệt, Ma trận phê duyệt (admin đề xuất, director duyệt; DB dev dựng lại bằng seed) | Người dùng & Phân quyền › Ma trận phê duyệt; sửa ngưỡng; gửi đề xuất; director bấm Duyệt | 5 dải, tối đa 5 cấp, không lỗi trang. `POST proposals` 200 rồi `POST decision` 200, hiện "Đã áp dụng ma trận mới". Đã thử với nội dung không đổi; chưa thử thêm cấp / đổi người chỉ định / từ chối trên trình duyệt (có test API cho các trường hợp lỗi) |
| Trình duyệt, Nhà cung cấp (proc.admin, dữ liệu dev) | Mở danh sách, chi tiết NCC-00001, ghi nhận thẩm định, chấm điểm kỳ 2026-Q4 | `POST due-diligence` 201 và `POST scorecards` 201; hiện thẩm định "Pháp chế · Đạt", điểm 60/100 (đúng với 5 tiêu chí mặc định 3). Chưa thử đổi trạng thái / danh sách đen và thêm NCC trên trình duyệt (có test backend và widget) |
| Trình duyệt, RFQ (manager; RFQ tạo và nhập báo giá bằng API, dữ liệu dev) | Mở RFQ đã đóng với 3 báo giá; bấm "Chọn nhà cung cấp"; bấm "Lập TTMS từ RFQ này" | Bảng so sánh đúng (giá thấp nhất tô xanh, xếp hạng #1, #2 +5,26%); `POST award` 200; `POST /ttms` 201. Chưa thử trên trình duyệt: tạo RFQ, mời NCC, phát hành, nhập báo giá, đóng, huỷ (có test backend; widget test chỉ kiểm tra hiển thị, nút chọn NCC và chặn gửi form thiếu NCC) |
| CI GitHub Actions (push lên `main`, 28/11) | `.github/workflows/ci.yml` | Lần 1: backend lỗi 1/222 (test so sánh thứ tự tên tiếng Việt phụ thuộc collation DB, đã sửa test); lần 2 và các lần sau: **backend và frontend đều xanh** (typecheck, test với PostgreSQL service, npm audit, flutter analyze, flutter test, build web). Release workflow (Windows/Android/iOS/web) **chưa chạy** |
| Docker E2E (28/11, Docker 29 chạy trong môi trường này, ảnh `vbp360-api`, `vbp360-web`, `postgres:16-alpine`) | `docker compose --env-file deploy/.env up -d --no-build`, rồi gọi qua nginx cổng 8088 | Nâng cấp DB đã có migration 001-002 lên **003-014 thành công**; `/health` OK; đăng nhập qua nginx OK; trình duyệt Chromium mở danh sách PR qua nginx với CSP thật, **không lỗi CSP / HTTP**; tải lên PDF 5 MB qua nginx 201 (quét: CLEAN); tệp EICAR bị 422 `MALWARE_DETECTED`; tải về PDF mật có watermark; link chia sẻ ẩn danh tải được 1 lần rồi 404; tài liệu vẫn tải được sau khi tạo lại container API (volume `doc_data`); API chạy bằng user không phải root. Tìm ra và sửa 2 lỗi triển khai (xem I-016). **Chưa thử**: backup / restore, update / rollback, TLS, ClamAV thật, tải / đồng thời, cổng chuyển 443 |
| Trình duyệt, tài liệu (buyer1, PR dữ liệu dev) | Mở PR, bảng Tài liệu đính kèm, Tải về, Tạo link chia sẻ | Danh sách hiện tệp kèm "Đã quét mã độc"; tải về lưu được; `POST share-links` 201 và hộp thoại hiện link một lần. **Chưa thử** hộp thoại chọn tệp của hệ điều hành |
| Trình duyệt, MFA (finance, DB dev, mã TOTP tính ngoài) | /security: Bắt đầu thiết lập, nhập mã, bật, rồi tắt bằng mật khẩu + mã | `setup` 200, `enable` 204, `disable` 204; hiện mã QR và khoá thủ công. Đây là dữ liệu dev |
| AI Copilot (28/11, nhánh `feature/ai-copilot`) | `npm test`; `flutter test`; `node e2e/ai-copilot.mjs` | Backend **253/253 đạt** (24 file, gồm 31 test AI), `tsc` sạch; Flutter **26/26 đạt**, analyze sạch, build web thành công; E2E trình duyệt với API thật **20/20 đạt**. Chi tiết: `docs/test-reports/ai-copilot.md`. Chưa kiểm thử với LLM thật |
| Kiểm tra phụ thuộc backend | `cd backend && npm audit --omit=dev --audit-level=high` (28/11) | **0 vulnerabilities** (chỉ phụ thuộc production của backend; chưa kiểm tra phụ thuộc dev, Flutter / pub, và chưa quét container) |

## Chưa kiểm thử (không được ghi Passed)

- AI Copilot với provider LLM thật (chưa có provider được duyệt / khoá API); red-team prompt injection; độ chính xác; tải đồng thời của /ai/chat.

- RFQ: các thao tác tạo / mời / phát hành / nhập báo giá / đóng / huỷ trên trình duyệt; cổng NCC tự nộp báo giá (chưa làm); gắn tài liệu báo giá (chờ WP-D).
- Phiếu trình ký cho TTMS / hợp đồng (chưa làm); in thật ra giấy; Pháp chế xác nhận stamp.
- Ma trận phê duyệt: chỉ định người duyệt cụ thể trên PR thật (chỉ có unit test `checkApprover`), áp dụng cho `approval_rules` của TTMS (chưa làm).
- Giao hàng và nghiệm thu: chưa thao tác ghi trên trình duyệt (chỉ test API + widget); ClamAV thật; watermark ảnh / Office; chứng từ thanh toán chưa có UI tải lên.
- Docker: backup / restore, update / rollback, TLS, hiệu năng / tải.
- Luồng ghi trên trình duyệt: lập TTMS, tạo hợp đồng, thanh toán, thêm kế hoạch (chỉ bật/tắt gói đã thử).
- Xuất CSV, hộp thoại lọc, trình tạo dashboard, báo cáo.
- Vai trò admin / director / finance / requestor trên màn hình mới (admin đã đăng nhập được với mật khẩu demo ở lần thử sau, ghi ở I-011; chỉ thử màn Gói).
- Docker E2E v0.2, hiệu năng, tải, đồng thời, backup/restore, nâng cấp, pentest.
- Bộ cài Windows / Android / iOS: chưa build. UAT: chưa có.

## Lần chạy 28/11/2026 (chặn thanh toán khi chưa nghiệm thu, trên main đã gộp PR #1 và #2)
- Backend: `tsc` sạch; 263/263 test (25 file) đạt. Frontend: `flutter analyze` sạch; 29/29 test đạt.
- Chưa chạy lại Docker E2E; chưa có trình duyệt thử luồng thanh toán trên giao diện.

## Lần chạy 28/11/2026 (sau khi đổi Approval Matrix sang 9 dải)
- Backend: `tsc` sạch; 232/232 test (22 file) đạt, gồm test mới cho 9 dải và biên bao gồm.
- Frontend: `flutter analyze` sạch; 23/23 test đạt.
- Chưa chạy lại Docker E2E và CI sau thay đổi này (CI sẽ chạy khi push).

## Rà soát PMO/QA 28/11/2026 (chạy lại độc lập, Linux, Node 22, PostgreSQL 16 cục bộ)
- main 836250d: `npm run typecheck` sạch; `npx vitest run` 232/232 (22 file) đạt.
- feature/ai-copilot 7998a3b (PR #2): typecheck sạch; 262/262 (25 file) đạt.
- feature/admin-studio 43be887 (PR #3): typecheck sạch; 263/263 (25 file) đạt.
- main ef860d2 (sau merge PR #3 và PR #4): typecheck sạch; 294/294 (28 file) đạt (TR-024). Flutter không chạy lại (không có SDK).
- main a7ea199 (sau merge PR #5): typecheck sạch; 308/308 (29 file) đạt (TR-025).
- Coverage backend (main cf6faf5): lines 84,76%, statements 79,18%, branches 70,05%, functions 89,77%.
- `npm audit --omit=dev`: 0 lỗ hổng.
- **Không chạy lại**: Flutter (không có SDK trong môi trường rà soát), E2E Playwright, Docker E2E, bộ cài Windows/Android. 35 acceptance test Menu (AT-MN-01…35) chưa chạy.

## D-22 / REQ-SE-007 (01/12/2026, Linux, Node 22, PostgreSQL 16 cục bộ)
- Backend: `tsc` sạch; `npm test` 335/335 (33 file) đạt, gồm file mới `test/api/break-glass.test.ts` (10 test: không có SUPER_ADMIN demo; chưa bật MFA bị chặn mọi route trừ đăng ký MFA; không tự tắt MFA; SUPER_ADMIN không đọc được hồ sơ mật (404); lý do ngắn / hồ sơ không mật / không tồn tại bị từ chối; vai trò khác bị 403; cấp quyền → đọc được + audit kèm lý do + Auditor nhận cảnh báo, người khác không; Auditor xem nhật ký; áp dụng cho TTMS và hợp đồng; hết hạn thì mất quyền).
- Flutter: `flutter analyze` sạch; 62/62 test đạt, gồm test mới (SUPER_ADMIN đăng ký MFA, được thả khỏi màn hình bắt buộc, không còn nút tắt MFA).
- **Không chạy**: E2E Playwright / Docker, thử trên trình duyệt thật luồng đăng ký MFA của SUPER_ADMIN, màn hình break-glass (chưa có UI).
