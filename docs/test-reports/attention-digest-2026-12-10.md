# Báo cáo kiểm thử: Việc cần chú ý và bản tóm tắt buổi sáng (10/12/2026)

Nhánh `claude/modest-mendel-t76bfi`. Môi trường: container Linux, Node 22, PostgreSQL 16 cục bộ, Flutter 3.50.2. Tất cả số liệu dưới đây là kết quả chạy thật.

| Bộ test | Lệnh | Kết quả |
|---|---|---|
| Typecheck backend | `cd backend && npm run typecheck` | Sạch |
| Unit quy tắc | `SKIP_DB_SETUP=true npx vitest run test/unit/attention-rules.test.ts` | 6/6 đạt |
| API attention | `npx vitest run test/api/attention.test.ts` | 15/15 đạt |
| Toàn bộ backend | `npm test` | **473/473 đạt** (52 tệp) |
| Flutter analyze | `flutter analyze` | No issues found |
| Widget attention | `flutter test test/attention_test.dart` | 7/7 đạt |
| Toàn bộ Flutter | `flutter test` | **165/165 đạt** |

Lần chạy `npm test` đầu tiên có 472/473: `navigation-org.test.ts` báo route `/attention` chưa có trong danh sách route đã biết. Đã bổ sung route vào danh sách và chạy lại: 473/473 đạt.

## Phạm vi đã kiểm (API test)

- Nội dung và lý do vi/en; mốc SLA khớp với job nhắc SLA (`runReminders`).
- Chờ duyệt: lead.it thấy bước TEAM_LEAD đã chờ 50 giờ (Đã trễ); lead.gen và buyer1 không thấy.
- Cô lập phạm vi giữa các phòng; khử trùng lặp và phân nhóm MINE.
- Hồ sơ mật chỉ hiện với người có quyền; Admin nhận danh sách rỗng; người không có `payment.read` không thấy số tiền.
- 401 khi chưa đăng nhập; lưu tuỳ chọn có ghi audit.
- Bản tóm tắt: chặn theo cờ bật/tắt, ngày nghỉ, giờ gửi; **2 lần chạy song song chỉ gửi 1 thông báo**; tôn trọng tắt nhận; mã hồ sơ mật không bao giờ có trong nội dung; người không có việc được đánh dấu và không nhận thông báo.
- Công cụ Copilot `get_my_attention`.

## Chưa kiểm

- E2E trình duyệt (Playwright) cho màn hình `/attention`.
- Gửi email (quy tắc đặt `email = false`; chưa có SMTP).
- Chạy job theo giờ thực trên máy chủ UAT (đã kiểm bằng thời điểm giả lập trong test).
