# Test report: Phase MN-4a (Nâng cấp RFx và Savings)

Ngày chạy: 01/12/2026, nhánh `feature/menu-mn4-rfx` (tách từ `feature/menu-mn3-pr` 01ceadb). Môi trường: container cloud, PostgreSQL 16, Node 22, Flutter 3.50.1.

| Hạng mục | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `cd backend && npm run typecheck` | sạch |
| Backend toàn bộ | `cd backend && npm test` | **378/378 đạt** (40 file) |
| Unit test mới | `SKIP_DB_SETUP=true npx vitest run test/unit/rfx-evaluation.test.ts` | 6/6 đạt |
| API test mới | `npx vitest run test/api/rfx-mn4.test.ts` | 3/3 đạt |
| API test RFQ cũ (tương thích) | `npx vitest run test/api/rfq.test.ts` | 4/4 đạt, không sửa test |
| Flutter analyze | `cd frontend && flutter analyze` | không có lỗi |
| Flutter toàn bộ | `cd frontend && flutter test` | **81/81 đạt** |
| Widget test mới | `flutter test test/rfx_test.dart` | 5/5 đạt |
| E2E trình duyệt | — | **Chưa chạy** |

## Nội dung kiểm thử

API (`test/api/rfx-mn4.test.ts`):
1. **RFI độc lập**: thiếu hạng mục bị chặn (`ITEMS_REQUIRED`); lập cho đơn vị khác bị chặn (`DEPARTMENT_OUT_OF_SCOPE`); RFI có trọng số bị chặn (`RFI_NO_EVALUATION`); mã `RFI-YYYY-NNNN`, `pr_id` NULL, hạng mục giữ OEM / hãng / model / SKU / tuân thủ. Phạm vi: người tạo, trưởng nhóm cùng tổ, trưởng phòng thấy; chuyên viên khác (own) và trưởng nhóm tổ khác 404; lọc `kind=RFI&standalone=true`. RFx mật: trưởng nhóm 404, trưởng phòng (rfq.read all) và người tạo thấy. RFI đóng được khi chưa có báo giá; chọn NCC bị chặn (`RFI_NO_AWARD`).
2. **RFQ độc lập có trọng số 40/60**: tổng trọng số khác 100 (`WEIGHTS_SUM`), thiếu trọng số (`WEIGHTS_REQUIRED`), hạn làm rõ sau hạn nộp (`CLARIFICATION_AFTER_DUE`); PATCH sai version (`VERSION_CONFLICT`), PATCH đúng tăng version; sau phát hành không đổi trọng số (`RFQ_NOT_DRAFT`). Báo giá: V0 1.000, V1 900 + chi phí khác 300, V2 1.100; báo giá trùng (`QUOTE_EXISTS`). REVISED khi đang phát hành (V0 còn 950, phiên bản 2), NEGOTIATED khi chưa đóng bị chặn (`RFQ_NOT_CLOSED`), sửa phiên bản cũ bị chặn (`QUOTE_NOT_CURRENT`), lịch sử có `supersedes_id`. Điểm kỹ thuật: > 100 bị 400, người ngoài phạm vi 404; chọn NCC khi chưa chấm đủ bị chặn (`EVALUATION_INCOMPLETE`). NEGOTIATED sau khi đóng: V2 còn 1.050. Kết quả: TCO V0 950, V1 1.200, V2 1.050; điểm tổng V2 86,29 › V1 83,50 › V0 80,00; giá báo thấp nhất là V1, TCO thấp nhất là V0, **NCC đề xuất là V2**. Chọn V0 không lý do bị chặn (`AWARD_REASON_REQUIRED`), chọn V2 (3 báo giá) không cần lý do.
3. **Savings**: báo giá ban đầu V2 1.100, giá chốt 1.050 › tiết giảm 50 (4,55%); bình quân ban đầu 1.000 < 1.050 › cost avoidance 0 (không ghi âm); chưa gắn PR thì budget_variance null. TTMS nháp khi chưa gắn PR bị chặn (`RFQ_NO_PR`). Liên kết PR: sai version (`VERSION_CONFLICT`), người ngoài phạm vi 404, liên kết lần 2 (`RFQ_ALREADY_LINKED`); sau liên kết lọc theo `pr_id` ra RFx, budget_variance = 500.000.000 − 1.050 = 499.998.950, TTMS nháp có `pr_id` và đơn giá 1.050. Báo cáo `/rfqs/savings`: trưởng phòng thấy, tổng VND; chuyên viên tổ khác không thấy. Từ điển chỉ số 8 mục. Audit: `rfq.created`, `rfq.updated`, `rfq.quote_revised`, `rfq.evaluation_scored`, `rfq.awarded`, `rfq.pr_linked`.
4. **Migration 056**: không có báo giá phiên bản 1 trỏ `supersedes_id`; chèn phiên bản hiện hành thứ hai cho cùng NCC bị chỉ mục `rfq_quotes_current_uq` chặn; menu `M04_RFI` = `/rfqs?kind=RFI`, `M05_SAVINGS` = `/savings`, đều AVAILABLE.

Unit (`test/unit/rfx-evaluation.test.ts`): LOWEST_PRICE xếp theo TCO (không theo giá báo); WEIGHTED tính đúng điểm và chưa hoàn tất khi thiếu điểm kỹ thuật; hoà điểm theo TCO rồi mã NCC; savings tách negotiated / avoidance, không âm, phần trăm half-up; budget variance chỉ VND; từ điển có đủ công thức / nguồn / đơn vị.

Widget (`test/rfx_test.dart`): danh sách RFx gửi `kind` theo route và chip lọc, hiện "Độc lập"; thân yêu cầu tạo RFx độc lập gửi hạng mục, không gửi PR, chỉ gửi trọng số khi có trọng số; chi tiết RFx có trọng số hiện bảng đánh giá, NCC đề xuất, nút giá đàm phán / chấm điểm / liên kết PR (không có nút TTMS khi chưa gắn PR) và gửi phiên bản NEGOTIATED đúng đơn giá; đánh giá chưa đủ hiện cảnh báo; RFx đã chọn NCC hiện khối Savings; màn hình Savings hiện tổng theo tiền tệ, dòng RFx và từ điển chỉ số.

Kiểm tra lại toàn bộ test cũ: `rfq.test.ts` (luồng RFQ theo PR, SoD chọn NCC, TTMS nháp), navigation-org (route `/savings` đã khai báo), ttns-pr và các module khác đều đạt trong lần chạy 378/378.

## Giới hạn đã biết
- `lowest_vendor_id` trong bảng so sánh vẫn là giá báo thấp nhất (giữ tương thích); quy tắc lý do khi chọn NCC dùng `recommended_vendor_id` (TCO / điểm tổng).
- Cost avoidance dùng bình quân báo giá ban đầu; khi chỉ có 1 NCC thì bằng tiết giảm do đàm phán của chính NCC đó (vẫn báo cáo riêng, không cộng).
- Savings chưa có approved / actual (cần TTMS = PO và thanh toán, MN-5).
