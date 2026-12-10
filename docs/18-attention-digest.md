# 18. Việc cần chú ý và bản tóm tắt buổi sáng (AI Agent lớp 1)

Designed by Calvin Tran. Cập nhật 10/12/2026. Nhánh `claude/modest-mendel-t76bfi`. Thiết kế: `docs/superpowers/specs/2026-12-10-attention-digest-design.md` (Calvin duyệt 10/12).

> **Trạng thái thật:** lớp 1 là quy tắc tất định, **không gọi mô hình AI**. Mọi mục đều tính từ dữ liệu thật trong phạm vi quyền của người xem, có lý do, hạn và người phụ trách. Lớp 2 (LLM viết tóm tắt tự nhiên, trả lời hội thoại) chờ provider được Vietbank duyệt (REQ-AI-014, `docs/15-onprem-llm.md`).

## 1. Người dùng nhận được gì

| Kênh | Nội dung | Khi nào |
|---|---|---|
| Màn hình **Tổng quan › Việc cần chú ý** (`/attention`) | 3 ô Đã trễ / Sắp đến hạn / Sắp tới (bấm để lọc), nhóm **Của tôi** và **Trong phạm vi**, lọc theo loại, mỗi dòng có mã, tiêu đề, lý do, người phụ trách, số tiền đến hạn (chỉ người có `payment.read`). Bấm dòng mở hồ sơ | Bất kỳ lúc nào, số liệu tính tại thời điểm mở |
| Thẻ trên **Dashboard** | Số đếm + 3 việc khẩn nhất + "Xem tất cả" | Mỗi lần mở trang chủ |
| **Thông báo trong ứng dụng** "Việc cần chú ý" | Số đếm theo mức, số việc của tôi, tối đa 5 việc khẩn nhất (mã, tiêu đề, lý do) và "và N việc khác". Bấm mở `/attention` | 07:30 giờ Việt Nam, chỉ ngày làm việc (lịch nghỉ lễ của hệ thống), mỗi người tối đa 1 lần/ngày, **không gửi khi không có việc** |
| AI Copilot, công cụ `get_my_attention` | Bảng việc cần chú ý (nhóm MINE / SCOPE / ALL), có nguồn "data / attention" | Khi người dùng hỏi, ví dụ "hôm nay tôi cần làm gì" |

Người dùng tắt / bật bản tóm tắt bằng công tắc trên màn hình (ghi audit `attention.preferences`). Màn hình và Copilot vẫn hoạt động khi tắt.

## 2. Bảy loại việc và quy tắc

| Loại | Nguồn | Đã trễ | Sắp đến hạn | Sắp tới | "Của tôi" khi |
|---|---|---|---|---|---|
| Mốc SLA | Mốc `IN_PROGRESS`, tính bằng `computeSla` (có tạm dừng, lịch làm việc) như job nhắc SLA | Quá hạn | Đã dùng ≥ `sla.at_risk_ratio` thời gian | — | PIC hoặc người dự phòng |
| Hạn PR | `deadline` PR chưa đóng | Quá hạn | ≤ `attention.due_soon_days` (2) ngày | — | PIC hoặc người dự phòng |
| Hạn công việc | Task todo / in_progress / blocked | Quá hạn | ≤ 2 ngày | — | Người được giao hoặc dự phòng |
| Chờ duyệt | Bước duyệt TTMS đang chờ, giao cho tôi hoặc vai trò của tôi; người lập bị loại (SoD) | Chờ ≥ `PENDING_APPROVAL.escalate_after_hours` (48 giờ) | Đang chờ | — | Luôn là của tôi |
| Hết hạn hợp đồng | HĐ `ACTIVE`, `expiry_date` trong mốc lớn nhất của `notification.contract_expiry_days` (tối thiểu 60 ngày) | Đã hết hạn (nhìn lại 30 ngày) | ≤ 7 ngày | Còn lại trong cửa sổ | Người phụ trách, người phụ trách gia hạn hoặc người tạo HĐ |
| Hạn báo trước | Hạn báo trước chưa có quyết định gia hạn, trong mốc lớn nhất của `notification.contract_notice_days` (tối thiểu 30 ngày) | Đã lỡ | ≤ 7 ngày | Còn lại | Người phụ trách, người phụ trách gia hạn hoặc người tạo HĐ |
| Thanh toán đến hạn | Mốc thanh toán chưa trả, cần `payment.read` + phạm vi hợp đồng | Quá hạn | ≤ 7 ngày | Trong `notification.payment_upcoming_days` | Người phụ trách, người phụ trách gia hạn hoặc người tạo HĐ |

Sắp xếp: mức (trễ › sắp đến hạn › sắp tới), rồi hạn sớm trước. Tối đa 200 mục, có cờ `truncated`. Mọi tham số nằm trong `system_settings` (Administration Studio), không hard-code.

## 3. Kiểm soát

- **Phạm vi:** mỗi loại dùng lại điều kiện phạm vi của module gốc (`prAccessCond`, `taskAccessCond`, `ttmsAccessCond`, `contractReadCond`). Bản tóm tắt dựng lại `Principal` của từng người (`loadPrincipal`), không dùng quyền hệ thống. Admin không thấy hồ sơ nghiệp vụ (danh sách rỗng).
- **Hồ sơ mật:** chỉ hiện trên màn hình cho người có quyền xem; trong thông báo chỉ được **đếm**, không bao giờ có mã hay tiêu đề.
- **Tiền:** `amount_due_vnd` là chuỗi `numeric`, chỉ trả cho người có `payment.read`, không bao giờ vào thông báo.
- **Không hành động thay người:** lớp 1 chỉ đọc và thông báo; không duyệt, không chuyển trạng thái, không gửi NCC.
- **Chạy nhiều instance (DEF-005):** khoá ngày bằng khoá chính `attention_digests(user_id, digest_date)` ghi trong cùng transaction với `emit()`; chạy song song chỉ một bản được gửi (có test). `dedupe_key = user:date` ở Notification Engine là lớp chặn thứ hai.
- **Email:** quy tắc `ATTENTION_DIGEST` mặc định chỉ gửi trong ứng dụng (`email = false`). Bật email trong Studio sau khi có SMTP hộp thư muasam@ (BLK SMTP).

## 4. Thành phần

| Lớp | Tệp |
|---|---|
| Migration | `backend/migrations/063_attention_digest.sql` (`attention_digests`, `attention_prefs`, menu `M01_ATTENTION`) |
| Quy tắc thuần | `backend/src/modules/attention/rules.ts` (mức, lý do vi/en, tóm tắt top 5) |
| Truy vấn theo phạm vi | `backend/src/modules/attention/service.ts` |
| API | `GET /api/v1/attention?lang=vi\|en`, `GET/PUT /api/v1/attention/preferences` |
| Job | `backend/src/modules/attention/digest.ts`, hẹn giờ trong `server.ts` (`ATTENTION_DIGEST_INTERVAL_MIN`, mặc định 15 phút) |
| Mẫu + quy tắc thông báo, tham số | `backend/src/db/seed-notifications.ts` (`attention.digest_enabled`, `attention.digest_time` 07:30, `attention.due_soon_days` 2) |
| Copilot | `get_my_attention` trong `backend/src/modules/ai/tools.ts` |
| Giao diện | `frontend/lib/screens/attention_screen.dart`, `frontend/lib/core/i18n_attention.dart`, thẻ trên `dashboard_screen.dart` |

## 5. Việc còn lại

- Email bản tóm tắt: cần SMTP thật.
- Lớp 2 (LLM tóm tắt / hội thoại): cần provider được duyệt; dữ liệu đầu vào sẽ là đúng danh sách của lớp 1, đã lọc phạm vi và phân loại.
- Chưa chạy E2E trình duyệt cho màn hình mới; mới có widget test và API test (`docs/test-reports/attention-digest-2026-12-10.md`).
