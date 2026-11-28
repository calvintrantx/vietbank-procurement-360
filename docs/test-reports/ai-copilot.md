# Báo cáo kiểm thử: AI Copilot (Phase 1 + lõi Phase 2)

- **Ngày chạy:** 28/11/2026, nhánh `feature/ai-copilot`
- **Môi trường:** Linux, Node 22, PostgreSQL 16 cục bộ, Flutter 3.50.1, Chromium (Playwright). Dữ liệu demo giả lập.
- **Nguyên tắc:** chỉ ghi "Đạt" cho test đã chạy lần này. Không có provider LLM thật: các test chat có LLM dùng **máy chủ HTTP giả lập cục bộ trong test** (kịch bản cố định) để kiểm tra gateway, công cụ và kiểm soát bảo mật. Ứng dụng chạy thật không có câu trả lời giả lập.

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| Unit văn bản / DLP / injection / đầu ra | `npx vitest run test/unit/ai-text.test.ts` | 7/7 đạt |
| Hợp đồng HTTP 4 loại provider (request, header, phân tích tool call, mã lỗi) | `npx vitest run test/unit/ai-providers.test.ts` | 6/6 đạt |
| API tích hợp (quyền, tắt AI, quota, RBAC qua công cụ, giữ lại dữ liệu vượt mức, Maker-Checker provider/KB/prompt, fallback, chế độ tra cứu, hội thoại, giám sát) | `npx vitest run test/api/ai.test.ts` | 18/18 đạt |
| Toàn bộ backend (hồi quy lõi) | `npm test` | **253/253 đạt** (24 file); `tsc` sạch |
| Flutter widget (Copilot, Admin Console, i18n) | `flutter test test/ai_test.dart` | 6/6 đạt |
| Toàn bộ Flutter | `flutter test`; `flutter analyze` | **26/26 đạt**; không có vấn đề |
| Build web release | `flutter build web --release --no-web-resources-cdn` | Thành công |
| E2E trình duyệt, API + DB thật (`vbp_ui`) | `BASE_URL=… node e2e/ai-copilot.mjs` | **20/20 đạt**: admin bật AI (PUT 200); manager mở Copilot, thấy thông báo chế độ tra cứu, hỏi "Làm sao để tạo yêu cầu mua sắm?" → `POST /ai/chat` 200, `RETRIEVAL_ONLY`, 4 trích dẫn KB, hiển thị Nguồn; buyer1 màn hình 390px mở Copilot toàn màn hình; admin tắt AI → manager không còn nút Copilot, Dashboard vẫn chạy; không lỗi trang / HTTP 5xx. Ảnh: `docs/screenshots/ai/` (đã xem tay) |

## Lỗi phát hiện khi kiểm thử và đã sửa

- Bật AI nhưng mọi tính năng mặc định tắt → Copilot không hiện (`AI_NO_FEATURE`). Sửa: mặc định bật sẵn Hướng dẫn sử dụng (AI vẫn tắt tổng), Admin Console cảnh báo khi bật AI mà không có tính năng.
- Thứ tự tin nhắn hội thoại ngẫu nhiên do cùng `now()` → dùng `clock_timestamp()`.
- Che số điện thoại / ID bị bỏ sót khi theo sau là dấu phẩy → sửa lookaround.

## Chưa kiểm thử

- Gọi LLM thật (Azure OpenAI / OpenAI / Claude / Gemini / on-prem): chưa có provider được duyệt và khoá API.
- Red-team prompt injection với LLM thật; đánh giá độ chính xác (cần bộ câu hỏi chuẩn).
- Tải đồng thời `/ai/chat`; tính chi phí với đơn giá hợp đồng thật.
- Vai trò khác ngoài admin / manager / buyer1 trên trình duyệt; Admin Console phần Provider / KB / Prompt trên trình duyệt (có widget test và test API).
