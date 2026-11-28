# ADR-004: Transactional Outbox và Automation Engine idempotent

- Trạng thái: **Đã triển khai (Phase A)**
- Ngày: 28/11/2026
- Liên quan: R-062, R-068, `backend/src/modules/config/{events,automation}.ts`

## Bối cảnh
Mục 6 yêu cầu WHEN › IF › THEN có Retry, chống trùng, Idempotency, xử lý lỗi, giám sát job lỗi, audit; không tự động hoá quyết định thuộc thẩm quyền con người. Mục 7 yêu cầu Outbox/Saga khi phù hợp.

## Quyết định
- Mọi sự kiện nghiệp vụ đi qua `emit()` của Notification Engine được ghi thêm vào `domain_events` **trong cùng transaction** (không mất sự kiện khi rollback, không phát sự kiện "ma"). `dedupe_key` UNIQUE.
- Worker lấy sự kiện bằng `FOR UPDATE SKIP LOCKED` (an toàn nhiều instance), lập `automation_runs` gắn **phiên bản quy tắc đang hiệu lực tại thời điểm sự kiện**, UNIQUE (phiên bản quy tắc, sự kiện).
- Mỗi hành động chạy trong SAVEPOINT; kết quả lưu theo vị trí hành động để retry không làm lại hành động đã xong; thông báo có dedupe riêng.
- Retry backoff 2^(n−1) phút, hết số lần (mặc định 3, tối đa 10) -> FAILED + audit; chạy lại thủ công cần `config.approve`.
- Hành động hỗ trợ: NOTIFY, CREATE_TASK, LOG. Danh sách cấm: APPROVE, REJECT, PAY, CONFIRM_PAYMENT, COMMIT, SIGN, AWARD, PUBLISH_CONFIG, DELETE (chặn ở bước kiểm tra cấu hình và khi chạy).
- Người nhận phải là người dùng đang hoạt động và xem được hồ sơ (dùng lại `canSee`); hồ sơ mật bị che tiêu đề.

## Hệ quả
- (+) Cùng một cơ chế dùng được cho Integration Hub (webhook ra) và khi tách Notification Service.
- (−) Độ trễ phụ thuộc chu kỳ worker (mặc định 30 giây). Kênh đẩy thời gian thực là R-063.
- (−) Tạm thời worker chạy trong tiến trình API; Phase B tách tiến trình worker.
