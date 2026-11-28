# ADR-001: Giữ Modular Monolith, tách dịch vụ theo Strangler Fig khi có lợi ích đo được

- Trạng thái: **Đề xuất** (chờ Calvin / Kiến trúc Vietbank chấp thuận)
- Ngày: 28/11/2026
- Liên quan: R-067, R-068, `docs/12-architecture-roadmap.md`

## Bối cảnh
Calvin yêu cầu định hướng Microservices nhưng không tách máy móc và không viết lại khi chưa chứng minh lợi ích. Hệ thống hiện là Modular Monolith (21 module, 1 PostgreSQL), đang trong giai đoạn giao hàng Core. Luồng tài chính (ngân sách › TTMS › hợp đồng › thanh toán) cần giao dịch ACID.

## Quyết định
1. Giữ Core là Modular Monolith có ranh giới cứng (mỗi module chỉ được gọi qua API công khai của module; Phase B thêm lint kiểm tra).
2. Dùng Transactional Outbox (`domain_events`) làm xương sống sự kiện ngay trong monolith.
3. Tách theo thứ tự khi đạt tiêu chí (mục 5 tài liệu 12): Worker (B) › Document, Notification, AI Gateway, Integration Hub (C) › các domain khác chỉ khi có số đo.
4. Dữ liệu tài chính lõi ở một database trong toàn bộ lộ trình hiện tại.

## Hệ quả
- (+) Không làm chậm đường găng Core; không có rủi ro nhất quán cuối cùng cho dữ liệu tài chính.
- (+) Các phần có rủi ro ngoài (AI, tích hợp, tài liệu) được cô lập trước.
- (−) Chưa triển khai độc lập từng domain lõi; cần kỷ luật ranh giới module.
- Cần chuẩn bị: OpenTelemetry, Helm chart, Redis, CI riêng cho service tách ra.

## Phương án đã cân nhắc
- Viết lại thành 19 microservices: loại, vì không có vấn đề hiệu năng cần giải quyết, chi phí vận hành cao, phải Saga hoá dữ liệu tài chính.
- Giữ monolith không có sự kiện: loại, vì không đáp ứng Automation / Integration / real-time.
