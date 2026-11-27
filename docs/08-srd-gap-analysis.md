# 08. Đối chiếu tài liệu nghiệp vụ tham khảo (SRD Kế hoạch mua sắm của một ngân hàng nội địa)

- Nguồn tham khảo: tài liệu SRD phân hệ Kế hoạch mua sắm (KHMS) do anh Calvin cung cấp ngày 27/11/2026.
- Nguyên tắc áp dụng: chỉ lấy **ý tưởng nghiệp vụ**. Tài liệu này tự viết bằng lời của dự án, **không sao chép** nội dung, biểu mẫu hay tên màn hình của bên thứ ba vào sản phẩm.
- Trạng thái: phần backend đã lập trình và kiểm thử. Giao diện Flutter cho các chức năng mới **chưa làm** (giai đoạn J).

## 1. Đã áp dụng (thấy hợp lý hoặc tốt hơn ứng dụng hiện tại)

| # | Nội dung | Cách làm trong Procurement 360 | Lý do áp dụng |
|---|---|---|---|
| 1 | Danh mục hàng hoá chuẩn | Bảng `catalog_items`: mã, tên, ngành hàng, ĐVT, đơn giá tham khảo, phân loại tài sản, hình thức mua, NCC mặc định, cán bộ mua sắm phụ trách, quy cách. Hàng đã được dùng thì chỉ ngừng hoạt động, không xoá. | Chuẩn hoá tên và giá khi đơn vị đăng ký, giảm nhập tự do. |
| 2 | Hạng mục mua sắm theo năm | `procurement_catalogues`: mỗi năm một bộ, theo luồng Nháp › Chờ duyệt › Đã duyệt. Có thể trả lại, mở lại, sao chép sang năm sau, nhập từ file (báo lỗi theo số dòng). Bộ đã duyệt hoặc đang được dùng thì không xoá được. | Có khung giá và danh mục được duyệt trước khi đơn vị lập kế hoạch. |
| 3 | Phạm vi đơn vị được đăng ký | Mỗi dòng hạng mục có `unit_scope`: Hội sở / Chi nhánh (khối kinh doanh) / Toàn hàng, kèm đơn giá riêng. API `/catalogue/available` chỉ trả hàng mà đơn vị được phép đăng ký. | Hội sở và chi nhánh có nhu cầu và đơn giá khác nhau. |
| 4 | Lập kế hoạch theo hàng hoá chuẩn | Dòng kế hoạch chọn hàng trong hạng mục đã duyệt. Thành tiền = đơn giá × số lượng (số nguyên ≥ 1). Nhập tiền khác giá trị tính được sẽ bị từ chối (`AMOUNT_MISMATCH`). Đặt `plan.require_catalogue = true` để bắt buộc chọn hàng trong hạng mục; mặc định `false` để vẫn cho phép dòng tự do. | Loại sai số khi tính tay và bảo đảm giá đúng khung đã duyệt. |
| 5 | Bước Trưởng đơn vị xác nhận | Trạng thái mới `UNIT_REVIEW` (Chờ Trưởng đơn vị xác nhận) nằm trước `SUBMITTED`. Có vai trò `UNIT_HEAD` và quyền `plan.unit_confirm` theo phòng ban. Áp dụng maker-checker: người lập không tự xác nhận được. Bật hoặc tắt bằng `plan.unit_review_required`. | Đơn vị chịu trách nhiệm về nhu cầu của mình trước khi Phòng Mua sắm xem xét. |
| 6 | Lý do trả lại hiển thị cho đơn vị | Lưu `last_return_reason`, `returned_by` và `returned_at` mỗi lần trả lại, ở cả bước đơn vị và bước Mua sắm. | Người lập biết phải sửa gì, không phải hỏi lại. |
| 7 | Bắt buộc thuyết minh nhu cầu | Gửi duyệt khi thiếu `justification` (tối thiểu 5 ký tự) sẽ bị chặn, lỗi `PLAN_INCOMPLETE` liệt kê các trường còn thiếu. | Hồ sơ đủ căn cứ cho Hội đồng và kiểm toán. |
| 8 | Đơn vị chịu chi phí, phân loại tài sản, hình thức mua | Thêm các trường `cost_center_id`, `asset_class` (TSCĐ / CCDC / Phần mềm / Khác) và `purchase_mode` (Tập trung / Đơn vị tự mua). | Phục vụ hạch toán và phân luồng mua tập trung. |
| 9 | Duyệt hàng loạt | `POST /plans/batch-actions`, theo nguyên tắc **tất cả hoặc không**: chỉ cần một dòng sai trạng thái là cả lô bị từ chối, lỗi liệt kê mã dòng (`BATCH_INVALID_STATUS`). | Tiết kiệm thời gian mà không tạo trạng thái dở dang. |
| 10 | Tổng hợp theo đơn vị | `GET /plans/by-unit`: số dòng theo trạng thái; giá trị đề xuất, đã duyệt, đã đặt hàng và còn lại (VND); giá trị đã duyệt theo phân loại tài sản; ngày hiệu lực; số dòng đang chờ. | Lãnh đạo xem nhanh tình hình từng đơn vị. |
| 11 | Lọc gồm đơn vị con | Tham số `include_children` (CTE đệ quy trên cây phòng ban). | Khối hoặc vùng xem được toàn bộ đơn vị trực thuộc. |
| 12 | Số lượng đã thực hiện và còn lại | Chi tiết kế hoạch có `quantities {planned, ordered, remaining}`. Số đã đặt lấy theo thứ tự ưu tiên hợp đồng › TTMS › dòng PR cùng mã hàng chuẩn, phân bổ theo tỷ lệ. | Theo dõi tiến độ thực hiện kế hoạch theo số lượng, không chỉ theo tiền. |
| 13 | File mẫu nhập liệu | `GET /plans/import-template` (CSV). `POST /plans/import` nhận mã đơn vị, mã hàng hoá chuẩn và mã ngành hàng theo đúng cột của file mẫu, theo nguyên tắc tất cả hoặc không (lỗi `IMPORT_ROW_FAILED` kèm số dòng). Hạng mục năm cũng nhập được từ file. | Đơn vị quen làm việc với Excel. |
| 14 | Dòng PR gắn hàng hoá chuẩn | `pr_line_items.catalog_item_id`, đồng bộ xuống dòng con khi tách dòng. | Liên kết kế hoạch › PR › hợp đồng theo cùng một mã hàng. |

## 2. Giữ nguyên (ứng dụng hiện tại đã tốt hơn hoặc chặt chẽ hơn)

| Nội dung | Lý do giữ |
|---|---|
| Maker-checker ở mọi bước phê duyệt (kế hoạch, hạng mục, PR, tạm dừng SLA) | Chặt hơn mức kiểm soát trong tài liệu tham khảo, đúng yêu cầu SoD. |
| Điều chỉnh kế hoạch, chuyển nguồn, bổ sung ngân sách có lịch sử và audit | Tài liệu tham khảo không có cơ chế này. |
| Chuỗi tài chính: phân bổ › cam kết › đặt hàng › thanh toán | Đầy đủ hơn, phục vụ kiểm soát ngân sách. |
| Đa tiền tệ, VAT, lịch thanh toán | Tài liệu tham khảo chỉ dùng VND. Dòng gắn hàng chuẩn vẫn chỉ dùng VND theo đúng khung giá. |
| Phân quyền theo phạm vi (cá nhân / nhóm / phòng / toàn hàng / được cấp); ngoài phạm vi trả 404 | Chống IDOR, an toàn hơn kiểu ẩn nút trên giao diện. |
| Xuất CSV có chống chèn công thức (formula injection) | Yêu cầu bảo mật. |
| Audit hash chain, optimistic lock bằng `version` | Yêu cầu toàn vẹn dữ liệu ngân hàng. |

## 3. Không áp dụng

| Nội dung trong tài liệu tham khảo | Lý do không áp dụng |
|---|---|
| Tự đổi số âm thành 0 khi nhập | Che giấu lỗi nhập. Hệ thống từ chối và báo lỗi rõ (`INVALID_QUANTITY`). |
| Ô chọn năm cố định ±10 năm | Chi tiết giao diện. API kiểm tra năm trong khoảng 2000–2100. |
| Ràng buộc cứng mỗi đơn vị chỉ có một phiếu kế hoạch mỗi năm | Quản lý theo từng dòng linh hoạt hơn. Nhu cầu xem gộp đã có báo cáo tổng hợp theo đơn vị (mục 1.10). |
| "Phiếu gọi hàng" là chứng từ riêng | Đã có chuỗi PR › TTMS (TTMS chính là PO, lệnh mua sắm) › Hợp đồng bao trùm nghiệp vụ này. Thêm một chứng từ nữa sẽ trùng lặp. |

## 4. Kiểm thử (đã chạy thật, ngày 27/11/2026)

- `npx tsc --noEmit`: không lỗi.
- `npx vitest run`: **13 file, 152/152 test đạt**, trong đó có `test/api/catalogue.test.ts` mới với 9 test. Bộ test này bao phủ:
  - maker-checker khi duyệt hạng mục;
  - phạm vi Hội sở / Chi nhánh;
  - tính thành tiền và bắt lỗi `AMOUNT_MISMATCH`;
  - bước Trưởng đơn vị xác nhận và trả lại kèm lý do;
  - duyệt hàng loạt theo nguyên tắc tất cả hoặc không;
  - báo cáo tổng hợp theo đơn vị;
  - số lượng đã đặt / còn lại;
  - nhập từ file có lỗi theo dòng (hạng mục năm và dòng kế hoạch theo mã);
  - file mẫu nhập liệu và quyền tải;
  - lọc và tổng hợp gồm đơn vị con;
  - sao chép sang năm sau và chặn xoá hạng mục đang dùng.

## 5. Chưa hoàn thành

- Giao diện Flutter cho danh mục hàng hoá, hạng mục năm, bước Trưởng đơn vị, duyệt hàng loạt và báo cáo theo đơn vị (giai đoạn J).
- Sinh lại `03-permission-matrix.md` cho các quyền mới (`plan.unit_confirm`, `catalogue.manage`, `catalogue.approve`) và vai trò `UNIT_HEAD`.
- Chưa chạy E2E trên giao diện cho các chức năng này.
