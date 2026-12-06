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

---

# Vòng 2 (28/11/2026, nhánh `feature/ai-copilot-2`): Bedrock / Vertex, Giai đoạn 4, Giai đoạn 5

Vẫn **không có provider LLM thật**. Các test có "LLM" dùng máy chủ HTTP cục bộ trả lời theo kịch bản để kiểm tra luồng; không đánh giá chất lượng mô hình.

| Bộ kiểm thử | Lệnh | Kết quả |
|---|---|---|
| Hợp đồng HTTP 6 loại provider (thêm `bedrock` Converse API, `vertex_ai` ký JWT service account, đổi token, cache token, từ chối máy chủ token lạ) | `npx vitest run test/unit/ai-providers.test.ts` | 9/9 đạt |
| Chấm điểm đánh giá (hàm thuần) | `npx vitest run test/unit/ai-eval.test.ts` | 3/3 đạt |
| API đánh giá (Giai đoạn 5): bộ khởi tạo, quyền xem / chạy, AI tắt thì không chạy, chạy chế độ tra cứu, bỏ qua câu số liệu, không để lại hội thoại, ghi nhật ký `EVAL`, chỉ người chạy thấy câu trả lời, 1 lần chạy một lúc, đóng lần chạy treo, quản lý câu hỏi có version / audit, chạy "LLM" phát hiện lộ guardrail | `npx vitest run test/api/ai-eval.test.ts` | 6/6 đạt. Bộ khởi tạo ở chế độ tra cứu: **14/14 đạt, 2 bỏ qua** (đúng nguồn 100%, từ khoá 100%). Bộ này soạn từ chính KB nên dễ; không phải thước đo chất lượng LLM |
| API hành động (Giai đoạn 4): chỉ tạo đề xuất, chưa tạo gì trước khi xác nhận; người khác / admin nhận 404; không có API tạo đề xuất trực tiếp; xác nhận tạo PR DRAFT (số tiền 0) bằng quyền người dùng, audit `ai.action.propose` → `pr.created` → `ai.action.confirm`; không xác nhận lại được; PR ngoài phạm vi → NOT_FOUND, không tạo đề xuất; task chỉ giao cho chính mình; từ chối là cuối cùng; hết hạn 24 giờ; tắt mức thao tác thì không chạy và không đề xuất công cụ; LLM tự gọi công cụ không được cấp bị chặn; Khách không có công cụ đề xuất; tham số sai không tạo gì | `npx vitest run test/api/ai-actions.test.ts` | 4/4 đạt |
| API AI hiện có (thêm Bedrock / Vertex qua quản trị provider) | `npx vitest run test/api/ai.test.ts` | 19/19 đạt |
| Toàn bộ backend | `npm test`; `npm run typecheck` | **280/280 đạt** (28 file); `tsc` sạch |
| Flutter widget AI (thêm tab Đánh giá, thẻ đề xuất Xác nhận / Từ chối, đề xuất hết hạn) | `flutter test test/ai_test.dart` | 8/8 đạt |
| Toàn bộ Flutter | `flutter test`; `flutter analyze` | **31/31 đạt**; không có vấn đề |
| Build web release | `flutter build web --release --no-web-resources-cdn` | Thành công |
| E2E trình duyệt, API + DB thật (`vbp_ui` tạo mới) | `BASE_URL=http://localhost:5050 node e2e/ai-copilot.mjs` | **25/25 đạt** (thêm 5 bước: admin mở tab Đánh giá, chạy, `POST eval/runs` 202, thấy kết quả). Ảnh `docs/screenshots/ai/admin-eval.png` (đã xem tay: Đạt 14/14, Bỏ qua 2) |

## Lỗi phát hiện và đã sửa (vòng 2)

- Ký JWT Vertex lỗi bị báo nhầm là "không kết nối được máy chủ token" → ký trước khi gọi mạng, trả `INVALID_SERVICE_ACCOUNT`.
- Lượt chat của bộ đánh giá làm đầy hạn mức / phút của người chạy → lượt `EVAL` không tính vào hạn mức lượt (vẫn tính token và ngân sách).

## Chưa kiểm thử (vòng 2)

- Bedrock và Vertex với tài khoản thật (chưa có phê duyệt, khoá, service account).
- Thẻ đề xuất hành động trên trình duyệt thật (cần LLM để sinh đề xuất; đã có widget test và test API).
- Đánh giá với bộ câu hỏi chính thức và LLM thật.

### Chạy lại sau khi gộp `main` (28/11/2026, 22:04)

| Bộ test | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `npm run typecheck` | Sạch |
| Backend unit + API | `npm test` | 325/325 passed, 32 file (gồm migration 015, 040, 050–052 của main cùng 031–033) |
| Flutter | `flutter analyze && flutter test` | Không lỗi; 49/49 passed |

## LLM nội bộ (01/12/2026, nhánh `feature/ai-onprem-llm`)

| Bộ test | Lệnh | Kết quả |
|---|---|---|
| Backend typecheck | `npm run typecheck` | Sạch |
| Backend unit + API | `npm test` | 326/326 passed, 32 file (thêm 1 test: bỏ khối `<think>`, endpoint `/v1`, tham số tool dạng object) |
| Compose LLM | `docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.llm.yml config` (cả `--profile vllm`) | Hợp lệ (chỉ kiểm cú pháp) |
| Flutter | Không chạy lại: không đổi file frontend | Không áp dụng |

**Chưa chạy:** Ollama / vLLM thật với model thật. Môi trường phát triển không có Docker daemon và GPU, và bị chặn tải model (ollama.com, Hugging Face). Cần chạy thử trên máy chủ Vietbank theo `docs/15-onprem-llm.md`.
