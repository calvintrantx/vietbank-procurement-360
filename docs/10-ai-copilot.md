# 10. AI Copilot & Intelligent Assistant

Designed by Calvin Tran. Cập nhật 28/11/2026. Nhánh `feature/ai-copilot`.

> **Trạng thái thật:** Phase 1 (hướng dẫn, Knowledge Base, AI Search, điều hướng) và phần lõi Phase 2 (tra cứu dữ liệu chỉ đọc qua Reporting Engine) đã lập trình và kiểm thử. **Chưa gọi bất kỳ mô hình AI thật nào**: chưa có provider được Vietbank phê duyệt và chưa có khoá API. Khi chưa có provider, Copilot chạy ở chế độ **RETRIEVAL_ONLY**: trả về trích đoạn Knowledge Base thật, có nguồn, ghi rõ "không phải do AI sinh ra". Không có câu trả lời giả lập. Phase 3–5 chưa làm.

## 1. Đánh giá khả thi

| Khía cạnh | Kết luận | Lý do / điều kiện |
|---|---|---|
| Nghiệp vụ | **Khả thi, giá trị cao ở Phase 1–2** | Giảm câu hỏi lặp về quy trình, tra cứu nhanh tình trạng PR/TTMS/hợp đồng trong phạm vi quyền. Giá trị Phase 3 (phân tích hồ sơ, gợi ý) phụ thuộc chất lượng dữ liệu và mô hình được duyệt. |
| Kiến trúc | **Khả thi, không đụng lõi** | Module riêng `backend/src/modules/ai`, migration riêng `030`, frontend riêng `lib/ai`. Điểm chạm lõi: đăng ký route, 4 quyền mới trong catalog, nút nổi + mục menu trong AppShell, một dòng gọi seed. |
| Công nghệ | **Khả thi** | Gateway độc lập provider (OpenAI-compatible, Azure OpenAI, Anthropic, Gemini). Dùng lại Reporting Engine và điều kiện phạm vi sẵn có; không cần vector DB ở giai đoạn này (Postgres full-text đủ cho ~vài nghìn bài KB). |
| Bảo mật | **Khả thi có điều kiện** | LLM không bao giờ có kết nối DB; mọi dữ liệu đi qua công cụ chạy dưới quyền người hỏi. Dữ liệu vượt mức phân loại cho phép của provider bị giữ lại, chỉ hiển thị cho người dùng. **Điều kiện bắt buộc:** Vietbank phê duyệt provider, mức dữ liệu được gửi, nơi lưu trữ và điều khoản không huấn luyện. |
| Hiệu năng / ổn định | **Không ảnh hưởng lõi** | AI tắt mặc định; lỗi AI chỉ ẩn nút Copilot. Rate limit riêng 30 req/phút/IP cho chat, quota theo người dùng, timeout provider, fallback. |
| Chi phí | **Kiểm soát được, chưa ước tính được số tiền** | Chi phí tính theo đơn giá do Admin nhập cho từng provider (BigInt, không ước đoán), ngân sách ngày/tháng có cảnh báo. Đơn giá thật phụ thuộc hợp đồng Vietbank ký với nhà cung cấp, cần Mua sắm/CNTT xác nhận. |
| Critical path lõi | **Không làm chậm** | Làm trên nhánh riêng; không sửa luồng PR → TTMS → Hợp đồng → Thanh toán. Không có migration sửa bảng lõi. |

**Kết luận:** triển khai Phase 1–2 ngay ở chế độ tra cứu; bật LLM chỉ sau khi có phê duyệt provider (mục 6).

## 2. So sánh lựa chọn provider

Không ghi giá vì giá thay đổi và phụ thuộc hợp đồng; cột "Cần xác minh" là việc Vietbank phải làm trước khi duyệt.

| Lựa chọn | Hỗ trợ trong gateway | Ưu điểm | Rủi ro / hạn chế | Cần xác minh |
|---|---|---|---|---|
| Azure OpenAI | Có (`azure_openai`) | Hợp đồng doanh nghiệp, Private Endpoint, tích hợp M365/Entra; phổ biến ở ngân hàng | Dữ liệu ra khỏi hạ tầng Vietbank; vùng dữ liệu | Vùng triển khai, điều khoản lưu log / giám sát lạm dụng, Private Link, phê duyệt chuyển dữ liệu ra nước ngoài |
| OpenAI API | Có (`openai_compatible`) | Mô hình mới, tool calling tốt | Internet công cộng; hợp đồng doanh nghiệp riêng | Điều khoản không huấn luyện, lưu dữ liệu, vùng |
| Anthropic Claude (API trực tiếp, hoặc qua AWS Bedrock / Google Vertex) | Có (`anthropic`; `bedrock` qua Converse API với khoá API Bedrock; `vertex_ai` qua service account) | Tool calling tốt, ngữ cảnh dài | Như trên | Như trên; nếu qua đám mây thì vùng và Private Link |
| Google Gemini / Vertex AI | Có (`gemini` bằng API key; `vertex_ai` bằng JSON service account trong biến `AI_*`, máy chủ ký JWT RS256 lấy access token) | Ngữ cảnh dài, giá cạnh tranh | Như trên | Như trên |
| AWS Bedrock (nhiều họ mô hình) | Có (`bedrock`, Converse API, header Bearer khoá API Bedrock; endpoint `bedrock-runtime.<region>.amazonaws.com`) | Một hợp đồng AWS, chọn vùng, PrivateLink | Khoá API Bedrock là khoá dài hạn, cần xoay vòng; chưa hỗ trợ ký SigV4 bằng IAM role | Vùng, điều khoản dữ liệu, có cần IAM role thay khoá API |
| Microsoft Copilot Studio / Microsoft 365 Copilot | **Không** tích hợp trực tiếp; thiết kế kênh Declarative Agent + API plugin chỉ đọc, chạy theo quyền người hỏi qua Entra ID: `docs/16-m365-copilot-integration.md` (chờ duyệt) | Low-code, gắn Teams | Khó kiểm soát RBAC từng bản ghi, logic nằm ngoài ứng dụng; dễ thành đường vòng quanh phân quyền | Chỉ nên dùng làm kênh hiển thị gọi API của ứng dụng, không cho truy cập DB |
| Local / on-premise (vLLM, Ollama, TGI) | Có (`openai_compatible`, hosting `on_premise`); gói Docker tuỳ chọn `deploy/docker-compose.llm.yml`, hướng dẫn `docs/15-onprem-llm.md`; tự bỏ khối `<think>` của model suy luận | Dữ liệu không rời Vietbank, cho phép mức CONFIDENTIAL | Cần GPU, vận hành, chất lượng mô hình mở thấp hơn | Phần cứng, giấy phép mô hình, đội vận hành |
| Private cloud (mô hình chạy trong VPC thuê riêng) | Có (`private_cloud`) | Cân bằng chất lượng / kiểm soát | Chi phí cố định; hợp đồng | Như on-prem + nhà cung cấp cloud |

**Quyết định (Calvin, 05/12/2026, DECISION_LOG D-23):** nhà cung cấp AI tạm thời là **LLM mã nguồn mở tự host nội bộ** (provider mặc định cho dữ liệu nội bộ, `docs/15-onprem-llm.md`) và **Microsoft Copilot** (kênh M365 Copilot chỉ đọc theo quyền người hỏi, `docs/16-m365-copilot-integration.md`). AI vẫn tắt mặc định.

**Khuyến nghị ban đầu (trước D-23):** giai đoạn đầu dùng **on-premise / private cloud cho dữ liệu CONFIDENTIAL**, hoặc **Azure OpenAI chỉ với mức INTERNAL** (KB, hướng dẫn, số liệu không có tiền). Không bao giờ cho phép RESTRICTED với provider bên ngoài (hệ thống chặn cứng).

## 3. Kiến trúc

```mermaid
flowchart LR
  U[Người dùng\nFlutter Copilot] -->|JWT| API[/POST /api/v1/ai/chat/]
  API --> ACC{accessFor\nbật? quyền? vai trò? module? quota?}
  ACC -->|không| X[403/429/503\nlõi không ảnh hưởng]
  ACC --> GW[Gateway\nsystem prompt + GUARDRAILS\nphát hiện injection]
  GW --> P{Provider đã duyệt?}
  P -->|không / lỗi hết| R[RETRIEVAL_ONLY\nFull-text KB]
  P -->|có| LLM[(LLM\nkhông có DB)]
  LLM -->|tool call| T[Công cụ Level 1\nchạy dưới Principal người hỏi]
  T --> RE[Reporting Engine\nprAccessCond / drill / maskPr]
  T --> KB[(Knowledge Base\nphiên bản, hiệu lực)]
  T -->|vượt max_data_class| W[Giữ lại\nchỉ hiển thị thẻ cho người dùng]
  T -->|dưới CONFIDENTIAL| DLP[Che email, SĐT, số thẻ, ID, secret]
  LLM --> OUT[Kiểm tra đầu ra\nbỏ link ngoài/HTML/secret\ncảnh báo trích dẫn sai]
  OUT --> U
  API --> LOG[(ai_requests append-only\nai_messages, audit)]
```

- Bảng: `ai_settings`, `ai_providers`, `ai_kb_articles`, `ai_kb_versions`, `ai_prompt_templates`, `ai_conversations`, `ai_messages`, `ai_requests` (migration `030_ai_copilot.sql`).
- Quyền: `ai.use` (mọi vai trò, gồm Khách), `ai.admin`, `ai.monitor`, `ai.kb_manage`. Admin có `ai.admin` nhưng **không** đọc được nội dung hội thoại hay dữ liệu nghiệp vụ qua AI ngoài phạm vi vai trò Admin.
- Khoá API: chỉ lưu **tên** biến môi trường dạng `AI_*`; giá trị nằm trên máy chủ.

## 4. Kiểm soát bảo mật (mục 9, 10, 12 của yêu cầu)

| Yêu cầu | Cách đáp ứng | Bằng chứng |
|---|---|---|
| Không vượt RBAC / phạm vi | Công cụ dùng `prAccessCond`, `drill`, `runQuery`, `maskPr` của lõi; người ngoài phạm vi nhận "không tìm thấy" | `ai.test.ts` (PR ngoài phạm vi, giá bị che) |
| Kiểm tra quyền khi truy xuất và trước khi trả kết quả | Công cụ chỉ được gọi nếu nằm trong danh sách được cấp cho người hỏi; gọi công cụ lạ bị gắn cờ `unknown_tool`; thẻ dữ liệu sinh từ kết quả đã lọc quyền | `ai.test.ts` |
| Phân loại dữ liệu, không gửi dữ liệu mật ra ngoài | `max_data_class` từng provider; kết quả vượt mức bị giữ lại (`withheld_from_ai`) | `ai.test.ts` |
| Masking / DLP | `maskSensitive` (email, SĐT VN, số thẻ Luhn, ID 9–16 số, secret) khi provider dưới CONFIDENTIAL | `ai-text.test.ts` |
| Chống prompt injection | GUARDRAILS cố định luôn nối vào prompt; nội dung tài liệu/dữ liệu đánh dấu là dữ liệu không tin cậy; phát hiện mẫu Việt/Anh, ghi cờ | `ai-text.test.ts`, `ai.test.ts` |
| Kiểm tra đầu ra | Bỏ link ngoài, ảnh, HTML, secret; cảnh báo trích dẫn không tồn tại | `ai-text.test.ts` |
| Không tự quyết | Level 1 chỉ đọc. Level 2/3: AI chỉ gọi được công cụ `propose_*` để tạo **đề xuất**; chỉ chủ đề xuất bấm Xác nhận thì service nghiệp vụ mới chạy với quyền của họ (cùng kiểm tra phạm vi, cùng audit). Danh sách trắng: PR nháp (không số tiền, không gửi duyệt), tạo công việc cho chính mình, bình luận công việc. Không có phê duyệt, chọn NCC, ký, thanh toán, đổi quyền, gửi email, giao việc cho người khác. Hết hạn 24 giờ; tắt mức thao tác thì đề xuất cũ không chạy được | `ai-actions.test.ts`, `ai_test.dart` |
| Maker-Checker | Duyệt provider (`master.approve_config`, khác người tạo/gửi), xuất bản KB, kích hoạt prompt đều cần người thứ hai | `ai.test.ts` |
| Audit & lưu trữ | `writeAudit` cùng transaction cho mọi thay đổi cấu hình; `ai_requests` append-only (trigger); hội thoại hết hạn theo `retention_days`, dọn mỗi giờ | `ai.test.ts` |
| Lõi chạy khi AI lỗi | AI tắt mặc định; lỗi trạng thái chỉ ẩn nút; E2E: tắt AI thì Dashboard vẫn chạy | `ai_test.dart`, `e2e/ai-copilot.mjs` |

## 5. Phân kỳ

| Phase | Nội dung | Trạng thái |
|---|---|---|
| 1 | Copilot nổi, chat, lịch sử, gợi ý theo màn hình, vi/en, KB có phiên bản và hiệu lực, AI Search, điều hướng, giải thích chỉ số, Admin Console, Monitoring | **Đã làm, đã kiểm thử** (chế độ tra cứu). 19 bài KB mẫu, **cần Phòng Mua sắm duyệt nội dung** |
| 2 | Tra cứu dữ liệu bằng ngôn ngữ tự nhiên qua Reporting Engine (có nguồn, thời điểm, phạm vi, bộ lọc) | **Công cụ đã làm và test với provider giả lập cục bộ trong test**; chưa chạy với LLM thật. AI tạo báo cáo/dashboard: chưa làm |
| 3 | Trợ lý mua sắm, hợp đồng/thanh toán, phân tích tài liệu, Copilot quản lý | Chưa làm (phụ thuộc module Tài liệu của luồng Core và provider được duyệt) |
| 4 | Level 2 bản nháp, Level 3 thao tác có xác nhận | **Khung đã làm và test** (migration 033, `actions.ts`, thẻ Xác nhận / Từ chối trong Copilot). Đề xuất chỉ do LLM tạo, nên chỉ hoạt động khi có provider được duyệt; đã test với provider giả lập cục bộ trong test, chưa với LLM thật. Mặc định tắt |
| 5 | Đánh giá chất lượng (bộ câu hỏi chuẩn), tối ưu, mở rộng | **Khung đánh giá đã làm** (migration 032, `eval.ts`, tab Đánh giá): chạy qua Gateway với quyền người chạy, chấm tự động theo nguồn KB / từ khoá / cụm từ cấm, câu hỏi số liệu ghi Bỏ qua khi chưa có LLM. Bộ 16 câu **khởi tạo** do nhóm phát triển soạn từ KB mẫu (chế độ tra cứu: 14/14 đạt, 2 bỏ qua; bộ này dễ vì soạn từ chính KB, không phản ánh chất lượng LLM). Cần bộ câu hỏi chính thức và provider thật |

## 6. Blocker và việc cần Vietbank quyết định

1. **Phê duyệt provider** (CNTT, An toàn thông tin, Pháp chế, Tuân thủ): chọn provider, mức dữ liệu tối đa, vùng lưu trữ, điều khoản không huấn luyện, số văn bản phê duyệt nhập vào trường "Số phê duyệt an ninh".
2. **Khoá API / máy chủ mô hình**: đặt vào biến môi trường `AI_*` trên máy chủ API (không nhập vào giao diện).
3. **Đơn giá theo hợp đồng** để tính chi phí và ngân sách.
4. **Nội dung Knowledge Base**: Phòng Mua sắm rà soát 19 bài mẫu (hiệu lực 28/11/2026) trước khi dùng thật.
5. **Bộ câu hỏi đánh giá** (khoảng 50–100 câu có đáp án) để thay bộ khởi tạo ở tab Đánh giá; nhập trực tiếp trên giao diện.
6. **Bật Level 2/3** (tính năng `DRAFT_ACTIONS`, `CONFIRMED_ACTIONS`, mặc định tắt) chỉ sau khi Vietbank đồng ý danh sách hành động và đã có provider được duyệt.

## 7. Căn cứ pháp lý cần Pháp chế xác minh

Không trích dẫn số hiệu cụ thể ở đây để tránh sai. Pháp chế cần xác nhận áp dụng: quy định hiện hành về bảo vệ dữ liệu cá nhân (nghị định và luật về dữ liệu cá nhân), quy định của NHNN về an toàn hệ thống thông tin và thuê ngoài dịch vụ CNTT/điện toán đám mây trong ngân hàng, quy định về chuyển dữ liệu ra nước ngoài, và quy định nội bộ Vietbank về phân loại thông tin.

## 8. Vận hành

- Bật: Quản trị AI › Cấu hình › "Bật AI Copilot" (cần `ai.admin`). Mặc định chỉ bật tính năng Hướng dẫn sử dụng.
- Thêm provider: Quản trị AI › Provider AI › Thêm › Gửi duyệt › người có `master.approve_config` (khác người tạo) duyệt › chọn làm Provider chính › "Kiểm tra kết nối" (chỉ gửi câu "ping").
- Biến môi trường: `AI_<TÊN>` (khoá), `AI_RETENTION_INTERVAL_MIN` (chu kỳ dọn hội thoại hết hạn, mặc định 60).
- E2E: `BASE_URL=http://localhost:8088 node e2e/ai-copilot.mjs`.
