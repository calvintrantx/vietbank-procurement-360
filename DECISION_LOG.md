# DECISION LOG

| ID | Ngày | Quyết định / giả định | Nguồn |
|---|---|---|---|
| D-01 | 27/11/2026 | TTMS chính là PO; một TTMS gộp được nhiều PR / PR con | Calvin |
| D-02 | 27/11/2026 | Director có toàn bộ quyền; thêm SUPER_ADMIN toàn quyền, không đi cùng AUDITOR (SoD) | Calvin |
| D-03 | 27/11/2026 | "Gói mua sắm" là phân loại Admin tuỳ chỉnh; 3 chế độ giá ITEMIZED / LUMP_SUM / MIXED; 10 loại mặc định | Calvin |
| D-04 | 27/11/2026 | Dòng gói trong TTMS tham chiếu `pr_id`, giá trị kiểm theo ngân sách PR (không cần đơn giá) | Giả định kỹ thuật, theo D-03 |
| D-05 | 27/11/2026 | PR đã có dòng hàng thì TTMS phải chọn dòng (`PR_HAS_LINES`) | Giả định, cần Calvin xác nhận nếu muốn khác |
| D-06 | 27/11/2026 | Bộ chuyển email GIẢ LẬP tới khi có hộp thư và phê duyệt | Directive §11 |
| D-07 | 27/11/2026 | Chỉ tiêu KPI mặc định là giả lập, chờ Phòng Mua sắm xác nhận | Giả định |
| D-08 | 27/11/2026 | Admin thường không đọc hồ sơ / tài chính / phê duyệt | CLAUDE.md quy tắc 5 |
| D-09 | 27/11/2026 | Tiền lưu `numeric`, API trả chuỗi | CLAUDE.md quy tắc 6 |
| D-10 | 27/11/2026 | Khi xung đột, ưu tiên yêu cầu mới nhất của Calvin | Directive §4 |
