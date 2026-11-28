# ISSUE REGISTER

Cập nhật 27/11/2026. Mức: Critical / High / Medium / Low.

| ID | Mức | Loại | Mô tả | Trạng thái |
|---|---|---|---|---|
| I-001 | High | Gap | Nhiều API đã có nhưng chưa có UI (tiếp nhận/SLA, bàn giao, người dùng, matrix, MFA, audit, quản trị thông báo) | Mở |
| I-002 | High | Gap | Chưa chạy lại Docker E2E với migration 003–011 | Mở |
| I-003 | High | Blocker | Không thể build/ký Windows, Android, iOS trong môi trường Linux | Blocked (xem backlog) |
| I-004 | High | Rủi ro | Bộ chuyển email là GIẢ LẬP; chưa gửi email thật | Mở (cố ý, chờ hộp thư + phê duyệt) |
| I-005 | Medium | Rủi ro | Chỉ tiêu KPI mặc định là GIẢ LẬP, chưa được Phòng Mua sắm xác nhận | Mở |
| I-006 | Medium | Gap | Token chỉ giữ trong bộ nhớ: tải lại trang phải đăng nhập lại | Mở |
| I-007 | Medium | Gap | Vendors đã có test riêng (28/11). Documents đã có test riêng (28/11, 7 test) | Đã đóng (phạm vi API tài liệu) |
| I-008 | Medium | Gap | npm audit backend (production) đã chạy: 0 lỗ hổng. Còn thiếu: phụ thuộc Flutter, quét container, pentest / ZAP, kiểm thử tải / đồng thời | Mở (một phần) |
| I-009 | Medium | Gap | DB đã triển khai trước đó không tự nhận quyền mới cho vai trò cũ (seedReference chỉ cấp quyền mới cho vai trò hiện có) | Ghi nhận, cần ghi vào hướng dẫn nâng cấp |
| I-010 | Low | Debt | Chưa rõ nguồn gốc nguyên văn các Master/Supplementary Prompt cũ | Mở |
| I-011 | Low | Thông tin | Tài khoản demo `admin` dùng mật khẩu demo (`Demo@Vbp360!2026`) khi seed `--demo`; mật khẩu `SEED_ADMIN_PASSWORD` chỉ áp dụng khi seed không demo. Chỉ dùng cho dev/test | Ghi nhận |
| I-013 | Low | Test | Widget test mock có thể trùng đường dẫn sai với code (đã xảy ra với `/audit`). Bắt buộc đối chiếu `docs/06-api.md` khi viết mock và có ít nhất một lần kiểm tra trình duyệt cho màn hình mới | Ghi nhận; I-013 áp dụng cho mọi màn hình mới |
| I-014 | Medium | Gap | Ma trận 5 cấp và quyền `master.approve_config`, `pr.approve` cho Phó Chủ tịch / Chủ tịch chỉ có trong seed. DB cũ: phải cấp quyền thủ công và nhập lại ma trận qua màn hình cấu hình. Ngưỡng tiền là giả lập | Mở |
| I-015 | Medium | Rủi ro | Calvin đã chốt (28/11) không cần Pháp chế xác nhận stamp. Còn lại: phiếu trình ký mới có cho PR, chưa có cho TTMS / hợp đồng | Mở (phần còn lại)|
| I-016 | High | Triển khai | Tìm thấy qua Docker E2E: (1) ảnh API chạy user `vbp` nhưng không có thư mục tài liệu ghi được và không có volume, nên tải lên lỗi trong Docker và mất file khi tạo lại container; (2) nginx giới hạn body 2 MB trong khi tối đa upload là 25 MB | Đã sửa 28/11 (Dockerfile tạo `/data/documents`, compose thêm volume `doc_data`, nginx `/api/` cho 30 MB), đã kiểm tra lại bằng Docker |
| I-017 | Medium | Rủi ro | Quét mã độc tích hợp sẵn chỉ là kiểm tra cơ bản (EICAR, PDF Launch, macro Office); ClamAV chưa được thử. Nên bật ClamAV (`CLAMAV_HOST`) trước Go-live | Mở |
| I-012 | Low | Test | Widget test Packages từng lỗi do hai cây widget chồng nhau trong cùng test | Đã sửa, 12/12 đạt |

Chưa có lỗi Critical nào được biết, nhưng nhiều khu vực chưa được kiểm thử trình duyệt nên danh sách này **chưa đầy đủ**.
