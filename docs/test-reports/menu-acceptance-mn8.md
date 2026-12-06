# Test report: nghiệm thu Menu (§55), bổ sung bằng chứng Web cho các AT-MN còn thiếu

Ngày chạy: 06/12/2026, nhánh `feature/menu-mn8-lan-regression` (PR #25). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1, Playwright Chromium headless (1440 x 1000). Stack E2E: API cổng 8099 (DB `vbp_e2e`), web build release cổng 8098 (xem `HANDOVER.md` "Lệnh môi trường cục bộ").

PMO đối chiếu và thấy 13 AT-MN chưa có bằng chứng Web: 01, 02, 03, 07, 15, 16, 17, 22, 30, 31, 33, 34, 35. Báo cáo này ghi kết quả chạy thật.

## 1. Kết quả theo AT-MN

| AT | Bằng chứng Web | Kết quả |
|---|---|---|
| AT-MN-01 Menu đúng thứ tự | `e2e/menu-restructure.mjs` (8 menu bắt buộc đúng thứ tự trên API và sidebar) | 13/13 |
| AT-MN-02 Cơ cấu tổ chức | `e2e/acceptance-mn8.mjs` mục `org` (mới) | 15/15 |
| AT-MN-03 Dynamic Fields | `e2e/dynamic-form.mjs` 15/15, `e2e/form-layout.mjs` 19/19 | Đạt |
| AT-MN-07 Phân tích ngân sách đa chiều | `acceptance-mn8.mjs` mục `analysis` (mới) | Đạt (chung 10/10 với AT-30) |
| AT-MN-15 Hợp nhất nhiều PR vào một TTMS | `acceptance-mn8.mjs` mục `ttms` (mới) | Đạt (chung 15/15 với AT-16, 17) |
| AT-MN-16 Một PR nhiều TTMS / PO | như trên | Đạt |
| AT-MN-17 Phê duyệt TTMS / PO | như trên | Đạt |
| AT-MN-22 Xem trước PDF HĐ đã ký | **Chức năng mới** + `acceptance-mn8.mjs` mục `preview` | 9/9 |
| AT-MN-30 Drill-down tới dữ liệu nguồn | `acceptance-mn8.mjs` mục `analysis` | Đạt |
| AT-MN-31 Không tính trùng ngân sách | `e2e/packages-mn5a.mjs` (PR con không cộng thêm, cây PR ở gói khác bị chặn); `acceptance-mn8.mjs` mục `ttms` (ngân sách kiểm từng PR, không lấy quá phần còn lại) | Đạt |
| AT-MN-33 Phân quyền | rải trong menu-restructure, packages-mn5a, vendors-governance-mn6b, dashboards-mn7, acceptance-mn8 (xem trước ngoài phạm vi 404, AI che số tiền) | Đạt |
| AT-MN-34 AI Data Governance | `acceptance-mn8.mjs` mục `ai` (mới) | 10/10 |
| AT-MN-35 Windows, Web, iOS, Android | Web: bộ cài LAN, `e2e/lan-smoke.mjs` 15/15 (báo cáo `menu-mn8.md`) | Web đạt; Windows / Android / iOS **Blocked** (cần máy Windows + Visual Studio, keystore, Apple Developer) |

Lệnh: `cd backend && npx tsx ../e2e/acceptance-mn8.mjs` (mặc định chạy cả 5 mục; `SECTIONS=ttms,org` để chạy một phần). Lượt chạy trọn: **59/59 đạt**.

## 2. Các bước đã kiểm tra trong `e2e/acceptance-mn8.mjs`

**ttms (AT-15/16/17), 15 kiểm tra.** Dữ liệu: buyer1 có PR A (10 máy x 10 triệu) và PR B (2 máy x 20 triệu), tạo qua API.
- buyer1 lập TTMS trên giao diện, thêm dòng từ PR A (6 máy) và PR B (2 máy), lưu 201; TTMS có 2 dòng thuộc 2 PR, tổng 110.000.000 (gồm VAT 10%); chi tiết hiện cả hai PR.
- Lập TTMS thứ hai, chọn lại PR A: dòng hàng hiện phần còn lại 4; nhập 5 thì bị từ chối 422 và hiện lý do "vượt phần còn lại"; lưu với 4 máy thành công; hai TTMS cùng tham chiếu PR A.
- Gửi duyệt (INTERNAL_REVIEW) › lead.it phê duyệt bước 1 › manager phê duyệt bước cuối khi chưa có bản PDF đã duyệt: 422, **hộp thoại lỗi hiện rõ lý do** › buyer1 tải "TTMS đã duyệt (PDF)" lên qua giao diện › manager phê duyệt: APPROVED, khoá, lịch sử TEAM_LEAD › MANAGER đều approved.

**org (AT-02), 15 kiểm tra.** Admin trên màn hình Cơ cấu tổ chức: tạo Khối, thêm Phòng trực thuộc từ hàng của Khối; khi sửa Khối, danh sách cấp trên không có Phòng con; đổi tên; API chặn chuyển Khối vào dưới Phòng (400 ORG_CYCLE); không ngừng được Khối còn đơn vị con (4xx); chuyển Phòng lên cấp cao nhất; ngừng Phòng có lý do; bật "Gồm đơn vị đã ngừng" thấy nhãn "Đã ngừng"; lịch sử có Tạo mới, Di chuyển, Ngừng kèm ngày hiệu lực, khớp API.

**analysis (AT-07, AT-30), 10 kiểm tra.** manager tạo dashboard, thêm "Bảng tổng hợp chéo" trên nguồn "Kế hoạch ngân sách & mua sắm": 2 chỉ số (ngân sách được duyệt, còn lại), nhóm theo Đơn vị × CAPEX / OPEX; dữ liệu có 5 đơn vị và cả CAPEX / OPEX; thêm bộ lọc Năm ngân sách = 2026 vào truy vấn; đối chiếu `/analytics/query`. "Tuỳ chọn › Xem hồ sơ gốc" trả 10 hạng mục kế hoạch theo bộ lọc; bấm một hạng mục mở đúng hạng mục đó (`/plans?open=<id>`).

**ai (AT-34), 10 kiểm tra.** "Provider" là máy chủ HTTP cục bộ nói giao thức OpenAI-compatible, trả lời theo kịch bản. **Đây không phải mô hình AI thật**; mục đích là kiểm tra Gateway. Provider được admin lập, director duyệt, chỉ được nhận dữ liệu INTERNAL. manager hỏi tổng ngân sách PR: bản tin công cụ gửi cho provider ghi `withheld: true` (DATA_CLASS_NOT_APPROVED_FOR_PROVIDER) và không chứa số tiền; thẻ trả lời cho manager vẫn có số đúng bằng API Dashboard, ghi "Không gửi cho AI". proc.admin (không có quyền tài chính): thẻ `financial: NONE`, cột ngân sách bị che (null), giao diện hiện "•••", dữ liệu gửi AI không chứa số tiền. Cấu hình AI được khôi phục sau khi chạy.

**preview (AT-22), 9 kiểm tra.** manager mở hợp đồng từ liên kết `/contracts?open=<id>`, tài liệu "hợp đồng đã ký" có nút "Xem trước". Bấm nút: API `GET /documents/:id/preview` trả 200 `application/pdf`, `inline`, `no-store`; tab mới nhận PDF từ blob trong bộ nhớ (Chromium headless không có trình xem PDF nên ghi nhận thành sự kiện tải blob; Chrome / Edge thật hiển thị trong tab); bản xem trước khác tệp gốc (đã đóng dấu) và vẫn là PDF; ghi đúng 1 bản ghi nhật ký `document.previewed`; người ngoài phạm vi hợp đồng nhận 404.

## 3. Lỗi tìm thấy và đã sửa

| Lỗi | Ảnh hưởng | Sửa |
|---|---|---|
| Lỗi khi phê duyệt TTMS (vd. thiếu PDF đã duyệt) hiện bằng snackbar nằm sau lớp phủ hộp thoại | Người duyệt không biết vì sao không duyệt được | Hiện lỗi bằng hộp thoại (`showErrorDialog` chuyển về `widgets/common.dart`, dùng chung); thêm thông báo tiếng Việt / Anh cho FINAL_DOCUMENT_REQUIRED, QTY_EXCEEDS_AVAILABLE, PR_BUDGET_EXCEEDED |
| Chọn NCC khi lập TTMS chỉ lấy NCC ACTIVE | NCC "Có điều kiện" (được giao dịch theo MN-6b) không chọn được | Lấy cả ACTIVE và CONDITIONAL, khử trùng |
| Drill-down của Kế hoạch / TTMS / Hợp đồng không mở được hồ sơ | AT-30 chỉ dừng ở danh sách | Màn hình Kế hoạch, TTMS, Hợp đồng nhận `?open=<id>`; drill-down chuyển tới đó |
| Nút thao tác "Đóng" (đóng hạng mục kế hoạch) trùng chữ với nút "Đóng" hộp thoại | Dễ bấm nhầm | Đổi thành "Đóng hạng mục" / "Close item" |
| Chưa có xem trước PDF trong ứng dụng | AT-22 thiếu | Chức năng mới (mục 4) |
| Script `sourcing-mn4.mjs` không cuộn tới PR mẫu khi DB E2E có nhiều PR | Lỗi script, không phải lỗi sản phẩm | Giữ chuột ở điểm cố định trong menu khi cuộn |

## 4. Chức năng mới: xem trước PDF (AT-MN-22)

- `GET /api/v1/documents/:id/preview`: kiểm tra lại quyền tải trên hồ sơ cha (ngoài phạm vi 404), đối chiếu SHA-256 đã lưu, chỉ nhận PDF (khác: 422 PREVIEW_PDF_ONLY), **luôn đóng dấu** người xem + thời điểm + mã tài liệu (mọi tài liệu, không riêng tài liệu mật), `content-disposition: inline`, `cache-control: no-store`, nhật ký `document.previewed`. Không đóng dấu được thì không trả nội dung (422 WATERMARK_FAILED).
- Giao diện: nút "Xem trước" cạnh nút tải cho tệp PDF trong mọi khung Tài liệu (hợp đồng, TTMS, PR, thanh toán). Web: mở tab ngay khi bấm (tránh chặn popup) rồi hiển thị PDF bằng trình xem của trình duyệt từ blob trong bộ nhớ, không lưu tệp, thu hồi blob sau 2 phút. Ứng dụng máy tính / di động: chưa có trình xem nhúng, lưu bản đã đóng dấu và báo đường dẫn.
- Giới hạn còn lại: chưa có che (redaction) giá trên bản xem trước; người có quyền tải vẫn có thể lưu từ trình xem PDF của trình duyệt (bản lưu mang dấu người xem).

## 5. Regression toàn bộ sau các sửa đổi

| Hạng mục | Kết quả |
|---|---|
| Backend `npm run typecheck && npm test` | sạch; **427/427 đạt** (48 file; thêm 2 test xem trước PDF) |
| Flutter `flutter analyze && flutter test` | không lỗi; **131/131 đạt** (thêm 2 test TTMS, mở rộng test khung Tài liệu) |
| E2E 13 script cũ | smoke 16, menu-restructure 13, form-layout 19, dynamic-form 15, admin-studio 20, ai-copilot 25, planning-pr-mn23 35, sourcing-mn4 42 (sau khi sửa script cuộn), packages-mn5a 34, contracts-cashflow-mn5b 40, vendors-documents-mn6 32, vendors-governance-mn6b 29, dashboards-mn7 18: **338/338** |
| E2E mới `acceptance-mn8.mjs` | **59/59** |
| Tổng E2E trình duyệt | **14 script, 397 kiểm tra đạt** |

`e2e/lan-smoke.mjs` không chạy lại ở lượt này (cần bộ cài vừa cài với admin chưa đổi mật khẩu); lượt trước 15/15 (`menu-mn8.md`). Thay đổi lần này không đụng tới bộ cài LAN.

Ảnh chụp: `acc-01…13-*.png` (thư mục `SHOT_DIR`, mặc định `docs/screenshots/menu-e2e`).
