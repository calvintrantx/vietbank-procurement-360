# ADR-002: Nền cấu hình dùng chung có phiên bản và Maker-Checker 3 người

- Trạng thái: **Đã triển khai (Phase A, backend)**
- Ngày: 28/11/2026
- Liên quan: R-047, R-048, R-049, migration `040_config_platform.sql`, `backend/src/modules/config/`

## Bối cảnh
Mục 2 và 16 yêu cầu mọi thay đổi cấu hình có Draft, Preview, Validation, Test, Approval, Publish, Version History, Rollback; phân quyền riêng người thiết lập / kiểm tra / phê duyệt. Trước đây mỗi loại cấu hình (Approval Matrix, quy tắc thông báo, KPI) có cơ chế riêng hoặc không có.

## Quyết định
- Một mô hình chung `config_items` (hạng mục) + `config_versions` (phiên bản, payload jsonb, hash SHA-256).
- Luồng: DRAFT › (validate + impact) IN_REVIEW › REVIEWED › PUBLISHED; REJECTED / WITHDRAWN.
- Ba quyền `config.design`, `config.review`, `config.approve`; ba người khác nhau cho cùng phiên bản, kiểm ở service **và** CHECK constraint DB.
- Phiên bản PUBLISHED bất biến (trigger), không xoá được phiên bản; "đang hiệu lực" = PUBLISHED có `effective_from` ≤ hiện tại, mới nhất. Hẹn ngày hiệu lực được.
- Rollback = tạo phiên bản mới copy nội dung phiên bản cũ đã từng được duyệt, cần `config.approve` + lý do, vẫn kiểm tra hợp lệ và ảnh hưởng dữ liệu. Không qua lại bước kiểm tra vì nội dung đã được 3 người kiểm soát trước đó; ghi audit riêng `config.rolled_back`.
- Xuất / nhập có checksum; nhập chỉ tạo bản nháp (Environment Promotion vẫn qua Maker-Checker ở môi trường đích).
- Tắt khẩn cấp một hạng mục (`is_active=false`) không đổi nội dung, cần `config.approve` + lý do.

## Hệ quả
- (+) Mọi Studio về sau dùng lại cùng luồng, audit và màn hình lịch sử.
- (−) Môi trường demo cần ít nhất 3 người có quyền phù hợp (admin soạn, manager kiểm tra, director duyệt).
- Rủi ro: rollback khẩn cấp do 1 người thực hiện. Giảm thiểu: chỉ quay về phiên bản đã từng duyệt, bắt buộc lý do, audit, cảnh báo cho Kiểm toán (Phase B: thông báo tự động).
