# Test report: Phase MN-4b (Sourcing nâng cao: NCC theo ngành hàng, chính sách chi phí tránh được, báo giá Excel, thư mời / TTMS PDF, Price Benchmark)

Ngày chạy: 05/12/2026, nhánh `feature/menu-mn4b-sourcing` (tách từ `feature/menu-mn4-rfx` 5aa033a). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1.

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **393/393 đạt** (42 file) |
| Unit test mới | `SKIP_DB_SETUP=true npx vitest run test/unit/rfx-mn4b.test.ts` | 9/9 đạt |
| API test mới | `npx vitest run test/api/rfx-mn4b.test.ts` | 6/6 đạt |
| Test cũ cập nhật | `rfx-mn4.test.ts` (từ điển 8 › 9 mục), `rfx-evaluation.test.ts` (thêm khoá `benchmark`), `navigation-org.test.ts` (route `/benchmark`) | đạt |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **86/86 đạt** |
| Widget test mới | `flutter test test/rfx_mn4b_test.dart` | 5/5 đạt |
| E2E trình duyệt | `npx tsx ../e2e/sourcing-mn4.mjs` | **42/42 đạt** (chạy sau, xem `menu-e2e-mn2-mn4.md`) |

## Nội dung kiểm thử

API (`test/api/rfx-mn4b.test.ts`):
1. **NCC đủ điều kiện theo ngành hàng (REQ-MN-018, AT-MN-12)**: NCC mới chưa được duyệt ngành hàng › tạo RFx kèm NCC này bị chặn (`VENDOR_NOT_ELIGIBLE`); NCC demo được duyệt ngành gốc IT-HW đủ điều kiện cho RFx ngành con IT-HW-NET. Mời NCC chưa duyệt: không lý do / lý do dưới 10 ký tự bị chặn; có lý do › mời được, `is_exception = true`, lưu lý do, audit `rfq.vendor_invited_exception`. Duyệt ngành hàng: buyer (không có `vendor.manage`) 403; tạm ngưng không ghi chú › `REASON_REQUIRED`; manager duyệt có hạn › chi tiết NCC hiện `is_effective = true`.
2. **Mẫu báo giá Excel và nhập file (REQ-MN-020, AT-MN-13)**: finance (không có `rfq.manage`) 403; mẫu có mã mẫu + mã RFx ở A1:B1, có SKU hạng mục, **không chứa** 2500 / "benchmark" / nguồn benchmark. Nhập file: thiếu đơn giá dòng 2 › 422 `QUOTE_FILE_INVALID`, lỗi theo ô cột H; file của RFx khác › `RFX_MISMATCH`; mã NCC không có › `UNKNOWN_VENDOR`; file PDF › `FILE_TYPE_NOT_ALLOWED`. Xem trước (`dry_run`): INITIAL, 2 x 1.000 + 10,5 x 20 = **2.210,00**, thành tiền từng dòng 2.000,00 / 210,00, không ghi bản ghi nào. Ghi thật: 201, tổng 2.210,00; nhập lại đúng file đó › `FILE_ALREADY_IMPORTED`; bản ghi có `source = EXCEL`, tên file, SHA-256 64 ký tự, số báo giá, điều khoản thanh toán. File thứ hai của cùng NCC khi đang phát hành › REVISED, phiên bản 2, tổng 2.110,00. Audit `rfq.quote_recorded` / `rfq.quote_revised` có `source = EXCEL` và `file_sha256`.
3. **Thư mời RFx / TTMS PDF (REQ-MN-016, 028)**: NCC không được mời › 422; mẫu mặc định › `application/pdf`, bắt đầu `%PDF-`; mã mẫu không tồn tại › 404. Mẫu Studio dùng placeholder `{{rfx.benchmark}}` (ngoài danh sách trắng) › không trình duyệt được (422). Mẫu hợp lệ: chạy thử trong Studio thay đúng `{{rfx.code}}`, đi đủ 3 người Maker › Checker › Approver, xuất hiện trong `/rfqs/document-templates`, in thư mời theo mẫu này được; audit `rfq.invitation_document_generated` ghi `DEFAULT` rồi `INV_… v1`. TTMS: manager in PDF mẫu mặc định được; dùng mẫu phạm vi RFX_INVITATION cho TTMS › 404; guest › 403.
4. **Chi phí tránh được theo chính sách (REQ-MN-026, D-32)**: báo giá ban đầu 2.210 / 2.462,50 / 2.715, giá chốt 2.110 (NCC trúng là NCC đề xuất, đủ 3 báo giá nên không cần lý do). Mặc định: mốc bình quân 2.462,50 › cost avoidance **352,50**, `finance_confirmed = false`, từ điển ghi nguồn `DEFAULT`. Publish FINANCE_POLICY BENCHMARK (Tài chính xác nhận) › mốc 2.500 › **390,00**, `finance_confirmed = true`, nguồn `CA_… v1`. Tạo chính sách thứ hai cùng loại › `POLICY_EXISTS`. Phiên bản 2 về AVERAGE_INITIAL › quay lại 352,50 (đồng thời trả DB về mặc định cho các test sau).
5. **Price Benchmark (REQ-MN-021)**: thiếu từ khoá › `QUERY_REQUIRED`; từ khoá 1 ký tự › 400. Theo SKU (không phân biệt hoa thường) › 1 dòng đơn giá 950,00 của NCC trúng, thống kê min / max / bình quân / gần nhất = 950,00. Theo từ khoá › 20,00. Từ khoá `%%` không thành ký tự đại diện (0 dòng). Chuyên viên tổ khác (buyer3) không thấy; guest 403. RFx mới cùng hạng mục (3 bộ cùng SKU, 5 M cùng mô tả viết hoa) › mỗi hạng mục 1 lần trúng, ước tính 3 x 950 + 5 x 20 = **2.950,00**, phủ 2/2; buyer3 xem benchmark RFx đó › 404.
6. **Migration 057**: `M04_TEMPLATES`, `M05_TEMPLATES` = `/studio?kind=DOCUMENT_TEMPLATE`, `M04_BENCHMARK` = `/benchmark`, đều AVAILABLE; chèn lời mời ngoại lệ không có lý do bị ràng buộc `rfq_invitations_exception_reason` chặn.

Unit (`test/unit/rfx-mn4b.test.ts`): mẫu văn bản chỉ nhận placeholder trong danh sách trắng theo phạm vi (thư mời không được dùng `ttms.total_vnd`, `rfx.benchmark`), báo lỗi dấu `{{` lẻ, phạm vi sai, không có đoạn; thay placeholder là văn bản thuần; định dạng ngày / tiền kiểu Việt Nam không dùng float. Chính sách: cảnh báo khi chưa có xác nhận Tài chính, từ chối cách tính lạ. `computeSavings` với 4 báo giá 1.000 / 1.100 / 1.300 / 1.600, giá chốt 900: bình quân 350, thấp thứ hai 200, cao thứ hai 400, benchmark 950 › 50; thiếu benchmark › bình quân hoặc NONE; 1 báo giá không có "thấp thứ hai"; mốc dưới giá chốt › 0. Mẫu Excel: đọc file đã điền (VAT 8, ngày dd/mm/yyyy, "1.500.000", "35000,5"), báo lỗi theo ô (thiếu mã NCC ở C5, VAT > 100, số ngày lẻ, đơn giá không phải số, hạng mục lạ, hạng mục trùng), từ chối file khác / RFx khác / không phải zip, báo thiếu dòng hạng mục.

Widget (`test/rfx_mn4b_test.dart`): chi tiết RFx hiện lời mời ngoại lệ + lý do, giá benchmark nội bộ, nút mẫu Excel / thư mời PDF; nhập Excel gửi `dry_run` trước, hiện xem trước (NCC, loại phiên bản, thành tiền), chỉ ghi sau khi xác nhận; file lỗi hiện danh sách lỗi theo ô và không gửi lần ghi; người chỉ xem không thấy nút mẫu / nhập / PDF, khối Savings hiện mốc và cờ "chờ Khối Tài chính xác nhận"; màn hình Price Benchmark chặn từ khoá ngắn, gửi `q` hoặc `sku`, hiện thống kê và dòng; màn hình Savings hiện chính sách đang hiệu lực.

## Lỗi tìm thấy và đã sửa trong lúc test
- Đọc file Excel: dòng hạng mục trùng không bị báo khi dòng đầu có đơn giá sai (chỉ theo dõi dòng có giá hợp lệ). Sửa: theo dõi STT đã gặp riêng với giá; kiểm tra "thiếu dòng" không còn dựa vào so khớp chuỗi thông báo.
- Ứng dụng: lỗi 422 của API tải lên không mang `details` nên không hiện được danh sách lỗi theo ô. Sửa trong `ApiClient.upload`.

## Giới hạn đã biết
- Thứ tự triển khai: phải duyệt ngành hàng cho NCC trước khi mời theo RFx có ngành hàng; nếu chưa, mời theo diện ngoại lệ (có lý do, có audit). Dữ liệu demo đã cấp ngành gốc cho NCC demo.
- Benchmark chỉ khớp SKU hoặc mô tả trùng khớp (không phân biệt hoa thường), cùng tiền tệ và ĐVT; không quy đổi tiền tệ.
- Thư mời / TTMS PDF là văn bản thuần theo mẫu (không HTML, không chữ ký số).
- Nhập báo giá PDF và AI bóc tách chưa làm (AI giữ chế độ chỉ truy xuất, D-34).
- E2E trình duyệt MN-2 › MN-4: đã chạy sau, xem `docs/test-reports/menu-e2e-mn2-mn4.md`.
