# Test report: Phase MN-5a (Gói mua sắm, Menu 06)

Ngày chạy: 05/12/2026, nhánh `feature/menu-mn5-package` (tách từ `feature/menu-mn4b-sourcing` 88ed45b). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1, Playwright Chromium headless (1440 x 1000).

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **400/400 đạt** (43 file; lượt đầu 398/400, 2 test menu cũ cập nhật rồi chạy lại file đó 14/14) |
| API test mới | `npx vitest run test/api/packages.test.ts` | 5/5 đạt |
| Unit test mới | `SKIP_DB_SETUP=true npx vitest run test/unit/finance.test.ts` | 13/13 đạt (thêm 2 test tổng hợp theo tập PR) |
| Test cũ cập nhật | `navigation-org.test.ts`: M06 nay AVAILABLE (đủ 8 menu bắt buộc), thêm route `/procurement-packages` | đạt |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **96/96 đạt** |
| Widget test mới | `flutter test test/procurement_package_test.dart` | 5/5 đạt (fixture lấy từ API thật) |
| E2E trình duyệt | `cd backend && npx tsx ../e2e/packages-mn5a.mjs` | **34/34 đạt** |

## Acceptance test có bằng chứng

| AT | Nội dung | Bằng chứng |
|---|---|---|
| AT-MN-18 | Quản lý gói mua sắm dự án | E2E: tạo gói "Dự án" qua giao diện (mã `PKG-YYYY-NNNN`, PIC, dự phòng, rủi ro); gói dự án thiếu dự án / Ban Dự án bị chặn `PROJECT_REQUIRED` và báo lỗi tiếng Việt; liên kết gói kế hoạch + 3 PR; số liệu tự tổng hợp đối chiếu lại từ API nguồn; sửa trạng thái; submenu "Gói mua sắm dự án"; Kanban. API: `packages.test.ts` test 1–2, 5 |
| AT-MN-19 | Truy xuất PR / PO từ gói | E2E: tab TTNS / PR (PR chính, PR con "Không cộng thêm", PR khác), TTMS / PO (TTMS-2026-0002), Hợp đồng & thanh toán (HD-2026-0001), Hàng hoá & dịch vụ, Lịch sử. API: test 2 (TTMS, hợp đồng, lịch thanh toán, NCC, phần giá trị thuộc gói) |

## Nội dung kiểm thử

API (`test/api/packages.test.ts`):
1. **Tạo gói**: gói dự án thiếu dự án / Ban Dự án › `PROJECT_REQUIRED`; ngày hoàn thành trước ngày bắt đầu › `INVALID_DATES`; tạo hợp lệ › mã `PKG-2027-NNNN`, đơn vị tham gia, chuyên viên tham gia, `is_delayed = true` (quá ngày hoàn thành kế hoạch), chưa có kế hoạch nên `remaining_vnd = null`; chuyển COMPLETED không có ngày hoàn thành thực tế › `COMPLETION_DATE_REQUIRED`; audit `package.created`.
2. **Tổng hợp không cộng trùng (REQ-MN-034)**: gói kế hoạch 2 tỷ; PR chính 1 tỷ (10 máy chủ), PR con 400 triệu (4 máy chủ); ghi chuỗi TTMS APPROVED › hợp đồng › thanh toán PAID cho dòng PR chính (300 triệu, đã trả 100 triệu) và dòng PR con (350 triệu, đã trả 50 triệu). Liên kết kế hoạch, PR chính, PR con › `allocated_vnd = 1.000.000.000` (PR con không cộng thêm), `committed = ordered = 650.000.000`, `paid = 150.000.000`, `remaining = 1.350.000.000`, `unallocated = 1.000.000.000`, `pr_count = 2`, `pr_counted = 1`. Chi tiết trả PR chính / con (cờ linked / counted, PR cha, tiêu chí tách), dòng hàng, 2 TTMS với phần thuộc gói, 2 hợp đồng, 2 đợt thanh toán, 1 NCC, lịch sử 4 thao tác.
3. **Chống cộng trùng giữa các gói**: gói kế hoạch đã thuộc gói khác › `PLAN_IN_OTHER_PACKAGE`; gỡ PR con khỏi gói 1 rồi đưa vào gói 2 › `PR_TREE_IN_OTHER_PACKAGE` (PR chính vẫn ở gói 1); gói 1 vẫn tính PR con qua PR chính (`via_pr_id`), số liệu không đổi; PR không tồn tại › `INVALID_PR`.
4. **Phạm vi và quyền**: chuyên viên tham gia xem được, chuyên viên khác tổ 404 và không có trong danh sách; đơn vị yêu cầu (IT) xem gói của đơn vị nhưng `financials = null`, `contingency_vnd = null`, số tiền gói kế hoạch ẩn; Pháp chế, Quản trị hệ thống 403; Tài chính đọc có số liệu nhưng không sửa (403); chuyên viên tham gia không sửa được (403), PIC sửa được; `version` cũ › 409; chuyên viên tự tạo gói thành PIC, xoá gói Nháp chưa liên kết được (204), sau đó 404.
5. **Bộ lọc và menu**: `delayed=true/false`, `nature=PROJECT&stage=ACTIVE`, `stage=AWAITING`, tìm theo mã (dòng danh sách có `pr_count`, `plan_count`, số liệu); cột sắp xếp lạ › 400. Menu 06 của manager có 10 submenu + Loại gói đúng thứ tự; Pháp chế chỉ còn Loại gói.

Unit (`test/unit/finance.test.ts`): `topmostOf` chỉ giữ PR cao nhất trong tập; `figuresForPrSet` tính mỗi PR một lần cùng cả cây con (R + C1 + G liên kết cùng lúc vẫn = 180, chỉ C1 = 50 gồm cháu G, C1 + X = 57, tập rỗng = 0).

Widget (`test/procurement_package_test.dart`): danh sách gửi bộ lọc submenu (`stage`, `delayed`) lên API, tiêu đề "Gói chậm tiến độ", nhóm theo đơn vị yêu cầu, nhãn chậm tiến độ, Kanban theo trạng thái (không có cột Đã huỷ khi không có gói huỷ); tạo gói gửi đúng kiểu dữ liệu (năm số nguyên, boolean trong kế hoạch, mặc định rủi ro thấp, không gửi trạng thái) rồi mở chi tiết; chi tiết hiện số liệu tài chính, cảnh báo vượt phân bổ (tổng ngân sách PR > ngân sách duyệt), ghi chú không cộng trùng, PR con thụt lề "Qua PR chính"; liên kết PR qua hộp chọn gọi `PUT`; người chỉ xem không có quyền tài chính thấy thông báo ẩn số liệu và không có nút Sửa / Liên kết / Gỡ.

E2E (`e2e/packages-mn5a.mjs`, 34 bước): chuẩn bị PR chính + PR con (API), chọn gói kế hoạch đã duyệt và PR demo có TTMS / hợp đồng chưa thuộc gói nào; manager mở Menu 06, tạo gói (lỗi `PROJECT_REQUIRED` trước, rồi tạo đúng), liên kết kế hoạch và 3 PR qua hộp chọn, đối chiếu số liệu với API nguồn (ngân sách duyệt = gói kế hoạch, phân bổ = PR chính + PR demo, PR con không cộng, còn lại = duyệt - TTMS), kiểm tra 6 tab, sửa trạng thái, gói thứ hai bị chặn liên kết PR con (422 + thông báo), submenu dự án, Kanban; requestor (IT) xem gói nhưng không có số liệu / nút sửa; buyer3 nhận 404 và không thấy dữ liệu; Pháp chế chỉ thấy Loại gói. Không có lỗi HTTP 4xx / 5xx ngoài lỗi chủ ý, không có lỗi trang. Ảnh: `docs/screenshots/menu-e2e/mn5-01` › `mn5-05`.

E2E còn cho thấy dữ liệu demo có PR vượt ngân sách gói kế hoạch (ngân sách PR 5,47 tỷ so với kế hoạch 5 tỷ): màn hình hiện "Chưa phân bổ" âm và cảnh báo đỏ, đúng chủ đích (không che số).

## Giới hạn đã biết (để MN-5b)
- Chưa có tab Phê duyệt, Giao hàng & nghiệm thu, Mốc tiến độ, Công việc, Rủi ro, Tài liệu; chưa có chế độ Cây / Gantt / Dashboard và hai submenu Tổng quan gói / Package Dashboard (để PLANNED, ẩn).
- Savings của gói chưa tổng hợp (xem màn hình Savings theo RFx).
- Lịch thanh toán trong gói là cấp hợp đồng (một hợp đồng có thể phục vụ nhiều gói); giá trị thuộc gói chỉ tính ở dòng TTMS / hợp đồng.
- E2E chạy trên Chromium desktop; chưa chạy Android / iOS / Windows.
