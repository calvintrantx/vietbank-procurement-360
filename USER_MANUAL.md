# HƯỚNG DẪN NGƯỜI DÙNG (bản sơ bộ)

Trạng thái: **sơ bộ**, chỉ mô tả các màn hình đã có. Chưa qua UAT.

1. **Đăng nhập:** nhập tên đăng nhập và mật khẩu; lần đầu hệ thống bắt đổi mật khẩu. Đổi ngôn ngữ (VI/EN) và giao diện sáng/tối ở thanh trên.
2. **Tổng quan:** thẻ số liệu theo vai trò.
3. **Yêu cầu mua sắm (PR):** tạo, sửa, gửi duyệt; chọn "Gói mua sắm" (Hàng hoá, Thiết bị hạ tầng, Tư vấn, Dịch vụ, Dự án, Sự kiện…). Loại có đơn giá thì nhập từng dòng hàng; loại trọn gói dùng tổng ngân sách PR.
4. **Kế hoạch / Ngân sách:** xem hạng mục kế hoạch theo năm, số đã duyệt, đã phân bổ, đã cam kết, đã thanh toán, còn lại.
5. **TTMS / PO:** lập một TTMS gộp nhiều PR hoặc PR con; với PR dạng gói chọn cả gói theo ngân sách PR.
6. **Hợp đồng & Thanh toán:** tạo hợp đồng từ TTMS đã duyệt, theo dõi hiệu lực và thanh toán.
7. **Công việc:** bảng và Kanban. **Dashboard & Báo cáo, KPI, Thông báo:** xem theo quyền.
8. **Gói mua sắm:** Admin bật/tắt, thêm, đổi cách tính giá (bị chặn khi đã có PR dùng).

Chưa có màn hình: tiếp nhận PR/SLA, bàn giao, quản trị người dùng đầy đủ, RFQ, tài liệu, nghiệm thu.

## Đổi địa chỉ máy chủ (ứng dụng Windows / Android)

Dùng khi máy chủ đổi mạng (ví dụ laptop máy chủ chuyển từ Vietbank tầng 14 sang BGT tầng 17 thì IP đổi).

1. Ở màn hình đăng nhập, dòng **Máy chủ: …** cho biết đang kết nối tới đâu. Dấu tích xanh: kết nối được; dấu đỏ: không kết nối được.
2. Bấm **Đổi** › **Thêm máy chủ**. Ô *Tên gợi nhớ*: ví dụ `BGT T17`. Ô *Địa chỉ máy chủ*: IP của máy chủ ở mạng đó, ví dụ `10.20.17.5` (không cần gõ `http://` hay `:8080`).
3. Bấm **Lưu**. App kiểm tra kết nối trước; nếu báo không kết nối được mà bạn chắc địa chỉ đúng (ví dụ thêm trước cho mạng khác), bấm **Vẫn lưu**.
4. Bấm vào một dòng trong danh sách để dùng địa chỉ đó. Mỗi dòng có lịch sử: lần dùng gần nhất, số lần dùng, lần kiểm tra gần nhất.
5. Khi mở app mà địa chỉ đang dùng không phản hồi, app tự thử các địa chỉ đã lưu và chuyển sang địa chỉ đang hoạt động (có thông báo màu cam). Không cần làm gì thêm, chỉ đăng nhập.

Mẹo: nếu máy chủ là laptop Windows, có thể nhập **tên máy tính** thay cho IP; trong nhiều mạng nội bộ tên máy vẫn dùng được khi IP đổi (tuỳ cấu hình mạng, cần thử).

## RFQ / RFP và so sánh giá

1. **RFQ / RFP › Tạo**: chọn PR (hạng mục lấy từ các dòng PR; PR không có dòng thì có một hạng mục trọn gói).
2. **Mời nhà cung cấp** (không mời được NCC trong danh sách đen), rồi **Phát hành**.
3. **Ghi nhận báo giá** thay cho từng NCC: đơn giá chưa VAT của mọi hạng mục, VAT, thời gian giao. Sau đó **Đóng nhận báo giá**.
4. Bảng **So sánh báo giá** tô xanh giá thấp nhất từng hạng mục, hiện tổng gồm VAT, xếp hạng và % chênh lệch.
5. Người có quyền chọn NCC (khác người tạo RFQ) bấm **Chọn nhà cung cấp**; phải ghi lý do nếu không chọn giá thấp nhất hoặc có dưới 3 báo giá.
6. **Lập TTMS từ RFQ này** tạo TTMS nháp với giá của NCC đã chọn; sau đó làm tiếp ở màn TTMS.

## Phiếu trình ký và stamp xác nhận

- Khi một bước phê duyệt xong, chi tiết PR hiện **stamp** gồm trạng thái, tên người duyệt và ngày giờ. Hệ thống không dùng chữ ký số.
- Bấm **In phiếu trình ký** ở khung Phê duyệt để tải PDF: mỗi bước có khung stamp (đã điền nếu bước đã duyệt) và ô để ký tay bằng bút. In ra và ký theo quy định nội bộ. Mỗi lần in được ghi nhật ký kiểm toán.
- Stamp (họ tên đầy đủ người duyệt và ngày giờ) cùng phiếu in ký tay bằng bút là cách xác nhận phê duyệt của hệ thống; không dùng chữ ký số.

## Cấu hình Approval Matrix (Admin / Giám đốc)

1. Vào **Người dùng & Phân quyền › Ma trận phê duyệt**. Mặc định có 9 dải giá trị: ≤50 triệu, ≤100 triệu, ≤200 triệu, ≤300 triệu, ≤500 triệu, ≤1 tỷ, ≤1,5 tỷ, ≤2 tỷ, >2 tỷ (đúng bằng ngưỡng thì thuộc dải thấp hơn). Các cấp duyệt mặc định tên Approver 1 đến Approver 5 (gắn tạm với vai trò Trưởng phòng, Giám đốc Mua sắm, Thành viên HĐQLMS, Phó Chủ tịch, Chủ tịch); số cấp mỗi dải hiện là giả lập, thêm cấp đến Approver 9 và đổi tên được.
2. Người có quyền cấu hình (Admin) sửa ngưỡng tiền, thêm hoặc bớt cấp, đổi tên cấp, đổi vai trò, chỉ định một người cụ thể, rồi bấm **Gửi đề xuất thay đổi** và ghi lý do.
3. Một người khác có quyền duyệt cấu hình (Giám đốc) bấm **Duyệt** hoặc **Từ chối** (từ chối cần lý do). Người đề xuất không tự duyệt được.
4. Sau khi duyệt, ma trận mới áp dụng cho các lần trình duyệt sau. PR đang trình giữ nguyên các bước đã tạo. Các dải tiền phải liên tục từ 0 đến không giới hạn và các cấp đánh số liên tục.
