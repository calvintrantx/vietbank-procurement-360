# Test report: Phase MN-5b (hợp đồng gia hạn, lịch thanh toán theo sự kiện, dòng tiền, tab gói)

Ngày chạy: 06/12/2026, nhánh `feature/menu-mn5b-contract-payment` (tách từ `feature/menu-mn5-package`). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1, Playwright Chromium headless (1440 x 1000).

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **409/409 đạt** (45 file). Lượt đầu 407/409: 2 test menu cũ cần cập nhật route mới, sửa rồi chạy lại hai file đó 19/19, sau đó chạy lại toàn bộ 409/409 |
| API test mới | `npx vitest run test/api/contract-renewal-cashflow.test.ts test/api/packages-mn5b.test.ts` | 8/8 đạt (5 + 3) |
| Unit test | `SKIP_DB_SETUP=true npx vitest run test/unit/finance.test.ts` | 14/14 đạt (thêm 1 test ngày đến hạn theo sự kiện) |
| Test cũ cập nhật | `navigation-org.test.ts` (route `/package-overview`, `/contracts/renewals`, `/cash-flow`), `packages.test.ts` (M06_OVERVIEW đứng đầu submenu) | đạt |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **104/104 đạt**. Lượt đầu 103/104: test hợp đồng cũ trong `screens_test.dart` chưa giả lập `/documents` (quy tắc chứng từ mới), cập nhật test rồi chạy lại file 18/18 và toàn bộ 104/104 |
| Widget test mới | `flutter test test/mn5b_contract_cashflow_test.dart` | 8/8 đạt (fixture lấy từ API thật, sinh lại sau lượt backend cuối) |
| E2E trình duyệt | `cd backend && npx tsx ../e2e/contracts-cashflow-mn5b.mjs` | **40/40 đạt**. Lượt đầu dừng ở bước chọn quyết định (bộ chọn trong script khớp nhầm "Không gia hạn", sửa script); lượt hai 39/40 phát hiện lỗi giao diện thật (xem dưới), sửa rồi chạy lại 40/40 |

## Lỗi giao diện E2E phát hiện và đã sửa
Khi bấm "Xác nhận đã trả" mà đề nghị chưa có chứng từ, thông báo "Cần tải chứng từ thanh toán..." hiện bằng snackbar nằm **sau** lớp phủ hộp thoại hợp đồng nên người dùng không đọc được (hộp tải chứng từ vẫn mở, backend vẫn chặn). Đã chuyển thông báo vào ngay trong hộp thoại chứng từ (`pay-evidence-missing`), thêm kiểm tra vào widget test và E2E.

## Acceptance test có bằng chứng

| AT | Nội dung | Bằng chứng |
|---|---|---|
| AT-MN-20 | Hợp đồng tự gia hạn | E2E: khai báo tự gia hạn 12 tháng / tối đa 1 lần / báo trước 30 ngày qua giao diện (PATCH 200), chốt quyết định Gia hạn, ghi nhận gia hạn: hết hạn mới = cũ + 12 tháng, 1/1, lịch sử "Lần 1", nút gia hạn ẩn khi đạt tối đa. API test 1-2: thiếu kỳ › `RENEWAL_TERM_REQUIRED`, vượt số lần › `RENEWAL_CAP`, HĐ không tự gia hạn chưa có quyết định › `RENEWAL_DECISION_REQUIRED`, đã chốt không gia hạn › `RENEWAL_DECLINED`, audit `contract.renewed` |
| AT-MN-21 | Hạn báo trước gia hạn | E2E: hạn báo trước = hết hạn - 30 ngày, giao diện "còn 10 ngày"; màn hình Gia hạn gọi `sort=renewal_notice_deadline&status=ACTIVE&notice_within_days=90` và hiện HĐ. API test 1: cảnh báo `CONTRACT_NOTICE_DEADLINE` theo hạn báo trước (còn 10 ngày, mốc 14) tách khỏi cảnh báo hết hạn, không gửi trùng; test 2: quá hạn báo trước chưa quyết định › `notice_missed` |
| AT-MN-23 | Ngày đến hạn theo sự kiện | E2E: đợt "hoá đơn + 15 ngày" chưa có hoá đơn › Chờ sự kiện; nhập ngày hoá đơn qua "Ngày sự kiện" › đến hạn = hoá đơn + 15. API test 3: theo nghiệm thu lấy ngày biên bản ACCEPTED; ngày cố định thiếu ngày › `PLANNED_DATE_REQUIRED` |
| AT-MN-24 | Thanh toán từng phần, Đã thanh toán cần chứng từ | E2E (Tài chính): chưa có chứng từ › không gửi `mark_paid`, mở hộp chứng từ kèm thông báo; tải UNC rồi xác nhận › PAID, đợt 200tr còn 80tr sau khi trả 120tr |
| AT-MN-25 | Planned vs Actual | E2E: tổng kế hoạch / đã trả / còn phải trả trên màn hình khớp đúng phản hồi API. API test 4: kế hoạch theo tháng đến hạn, thực tế theo ngày trả |
| AT-MN-26 | Dự báo dòng tiền | E2E: chênh lệch = thực tế - kế hoạch mọi tháng; tháng hiện tại có khoản 120tr vừa trả. API test 4: dự báo dồn đợt quá hạn vào tháng hiện tại; test 5: phạm vi (đơn vị yêu cầu 0 HĐ, Tài chính thấy), tháng sai › 400 |

## Nội dung kiểm thử khác
- API `packages-mn5b.test.ts`: (1) tab gói lấy từ hồ sơ nguồn: phê duyệt PR / TTMS, giao hàng, nghiệm thu, công việc (theo phạm vi task, quá hạn), tài liệu chỉ metadata, savings từ RFx đã trao thầu, mốc hệ thống; (2) CRUD mốc / rủi ro, điểm và mức rủi ro, `version` cũ › 409, xoá mềm, audit, người chỉ xem (đơn vị yêu cầu) thêm rủi ro bị 403 và không thấy savings, chuyên viên không thuộc gói sửa bị chặn (403 / 404); (3) dòng tiền theo gói (ngoài phạm vi 404, không có quyền tài chính `403 FINANCIAL_HIDDEN`) và Tổng quan gói (`remaining_vnd` chỉ cộng gói có gói kế hoạch).
- Widget `mn5b_contract_cashflow_test.dart` (8): mục gia hạn + lịch sử + gửi đúng kiểu dữ liệu; đợt thanh toán hiện loại đợt / căn cứ / đến hạn, chứng từ bắt buộc; màn hình dòng tiền; màn hình Gia hạn (bộ lọc); tab gói (rủi ro, mốc, phê duyệt, công việc, tài liệu, savings; form rủi ro gửi số nguyên); người chỉ xem không thêm được mốc / rủi ro, không thấy savings; Tổng quan gói.
- E2E còn kiểm tra: tab Mốc tiến độ (mốc hệ thống chỉ đọc, thêm mốc qua giao diện 201), tab Rủi ro (khả năng 4 x tác động 4 = 16, mức nghiêm trọng, tóm tắt "Đang mở: 1 · mức cao / nghiêm trọng: 1"), tab Savings, màn hình Tổng quan gói khớp API và có gói rủi ro cao vừa tạo; đơn vị yêu cầu mở dòng tiền thấy 0 HĐ và thông báo rỗng. Không có lỗi HTTP 4xx / 5xx hay lỗi trang ở cả 4 phiên. Ảnh: `docs/screenshots/menu-e2e/mn5b-01` › `mn5b-09`.
- E2E chuẩn bị dữ liệu nguồn trực tiếp vào DB E2E (một HĐ đang hiệu lực, một đề nghị thanh toán đã ở bước Tài chính) để không phụ thuộc luồng duyệt có sẵn; mọi thao tác nghiệm thu đi qua giao diện.

## Giới hạn đã biết
- Ngày sự kiện (hoá đơn / đủ hồ sơ / go-live) nhập tay; chưa lấy tự động từ hoá đơn điện tử.
- Chưa có variance days (số ngày trễ so với đến hạn) trên từng giao dịch; chưa có Tree / Gantt cho gói; Package Dashboard để MN-7.
- Snackbar "Đã lưu" còn hiện vài giây khi chuyển sang màn hình khác (hành vi chung của ứng dụng, không phải lỗi dữ liệu).
- E2E chạy trên Chromium desktop; chưa chạy Android / iOS / Windows.
