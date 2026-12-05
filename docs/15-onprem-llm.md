# 15. Chạy AI Copilot bằng LLM mã nguồn mở nội bộ (on-premise)

Tài liệu cho Admin kỹ thuật và Khối CNTT/ATTT. Mục tiêu: AI Copilot (chatbot và Agentic AI có xác nhận) chạy bằng mô hình mở đặt trong hạ tầng Vietbank, **dữ liệu không rời mạng nội bộ**.

> **Quyết định (05/12/2026, DECISION_LOG D-35):** LLM mã nguồn mở nội bộ là provider mặc định cho dữ liệu nội bộ; Microsoft Copilot là kênh bổ sung theo `docs/16`.

> Trạng thái kiểm thử (01/12/2026): adapter `openai_compatible` đã kiểm thử hợp đồng với máy chủ giả lập theo định dạng OpenAI (gồm tool calling, tham số dạng object, bỏ khối `<think>`). **Chưa chạy với Ollama / vLLM và model thật**, vì môi trường phát triển không có GPU và bị chặn tải model. File `deploy/docker-compose.llm.yml` mới được kiểm tra cú pháp (`docker compose config`), chưa khởi động thật. Cần chạy thử trên máy chủ Vietbank trước khi Go-live.

## 0. Đã chạy và chưa chạy với model thật

| Hạng mục | Trạng thái | Bằng chứng |
|---|---|---|
| Gọi LLM nội bộ qua chuẩn OpenAI (`/v1/chat/completions`), tool calling, tham số tool dạng object | Đã test với **máy chủ giả lập** | `backend/test/unit/ai-providers.test.ts`, `backend/test/api/ai*.test.ts` |
| Bỏ khối `<think>` của model suy luận | Đã test với **phản hồi giả lập** | Như trên |
| Quy tắc an toàn (RBAC theo người hỏi, giữ lại dữ liệu vượt mức, đề xuất cần xác nhận) | Đã test với máy chủ giả lập | `backend/test/api/ai.test.ts`, `ai-actions.test.ts` |
| File `deploy/docker-compose.llm.yml` | Chỉ kiểm cú pháp (`docker compose config`) | `docs/test-reports/ai-copilot.md` |
| Ollama / vLLM chạy thật với model thật (chất lượng tiếng Việt, tool calling thật, độ trễ, tải đồng thời) | **Chưa chạy** | Môi trường phát triển không có Docker daemon, GPU; bị chặn tải model (thử lại 05/12: vẫn chặn) |
| Bộ Đánh giá trên model thật | **Chưa chạy** | Cần máy chủ Vietbank |
| Kênh Microsoft 365 Copilot | **Chưa code** (thiết kế `docs/16`) | Cần tenant M365, Entra ID, DMZ |

Việc nghiệm thu với model thật làm trên máy chủ Vietbank: dựng theo mục 3 hoặc 4, khai báo provider (mục 5), chạy tab Đánh giá, ghi kết quả vào `docs/test-reports/ai-copilot.md`.

## 1. Vì sao không cần sửa code

App gọi LLM qua chuẩn **OpenAI Chat Completions** (`POST {endpoint}/chat/completions`). Ollama, vLLM, LM Studio, llama.cpp server, TGI đều cung cấp chuẩn này. Chỉ cần khai báo provider:

| Trường | Giá trị |
|---|---|
| Loại (kind) | `openai_compatible` |
| Hosting | `on_premise` (hoặc `private_cloud` nếu đặt trong Private Cloud của Vietbank) |
| Endpoint | Ollama: `http://llm:11434/v1` · vLLM: `http://llm-vllm:8000/v1` |
| Model | Ollama: tên đã `ollama pull` / `ollama create` (vd `qwen2.5:14b-instruct`) · vLLM: `--served-model-name` |
| Biến API key | Để trống (LLM nằm trong mạng `backend` internal). Nếu có reverse proxy xác thực: tên `AI_*`, giá trị đặt trong `deploy/.env` |
| Mức dữ liệu tối đa | `CONFIDENTIAL` là hợp lý cho on-prem. `RESTRICTED` chỉ khi ATTT duyệt riêng |
| Số hiệu phê duyệt bảo mật | Bắt buộc (biên bản ATTT / CNTT duyệt máy chủ và model) |

Quy tắc an toàn vẫn giữ nguyên với LLM nội bộ: tool chạy theo quyền của người hỏi (RBAC, phạm vi, 404 ngoài phạm vi), không có tool phê duyệt / thanh toán / chọn NCC, hành động Level 2/3 phải người dùng bấm Xác nhận, mọi lượt hỏi ghi vào `ai_requests` (append-only).

## 2. Chọn mô hình

Agentic AI (AI tự gọi tool tra cứu KB, truy vấn số liệu, đề xuất PR nháp / task) **bắt buộc model hỗ trợ tool calling**. Model không hỗ trợ vẫn dùng được cho chatbot hỏi đáp, nhưng không tra được số liệu.

| Nhu cầu | Gợi ý (kiểm tra giấy phép trước khi dùng) | Phần cứng tham khảo |
|---|---|---|
| Thử nghiệm, ít người dùng | Qwen2.5 7B Instruct, Llama 3.1 8B Instruct | 1 GPU 16–24 GB VRAM |
| Sản xuất, tiếng Việt tốt hơn | Qwen2.5 14B / 32B Instruct, Qwen3 (có chế độ suy luận) | 1–2 GPU 48 GB |
| Chất lượng cao nhất | Llama 3.3 70B, Qwen2.5 72B | 2–4 GPU 80 GB |

- Con số phần cứng là ước lượng theo bản lượng tử hoá 4-bit (Ollama) hoặc FP16/FP8 (vLLM); **cần đo thực tế** với số người dùng đồng thời của Vietbank.
- Giấy phép: Qwen2.5 (Apache 2.0, trừ một số kích thước có giấy phép riêng), Llama (Llama Community License có điều kiện). **Pháp chế cần xác nhận** trước khi dùng cho mục đích thương mại nội bộ.
- Model suy luận (Qwen3, DeepSeek-R1, QwQ) in phần suy nghĩ trong `<think>…</think>`. App tự bỏ phần này, không hiển thị cho người dùng và không lưu vào câu trả lời.
- Sau khi chọn model: chạy **Đánh giá** trong Quản trị AI (tab Đánh giá) để đo chất lượng trên bộ câu hỏi của Phòng Mua sắm trước khi mở cho người dùng.

## 3. Cài đặt bằng Ollama (đơn giản nhất)

Yêu cầu máy chủ: Docker 24+, driver NVIDIA và `nvidia-container-toolkit` (nếu có GPU).

```bash
# 1) Khởi động app kèm dịch vụ LLM
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.llm.yml --env-file deploy/.env up -d

# 2) Nạp model. Mạng `backend` là internal (không Internet), nên chọn một trong hai cách:
#  a) Trên máy có Internet: ollama pull qwen2.5:14b-instruct, rồi chép thư mục ~/.ollama/models
#     vào volume vbp360_llm_models trên máy chủ (docker cp hoặc mount).
#  b) Tạm thời gắn dịch vụ llm vào mạng có proxy được ATTT duyệt, chạy:
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.llm.yml exec llm ollama pull qwen2.5:14b-instruct
#     rồi gỡ khỏi mạng đó.
#  c) Từ file GGUF đã kiểm duyệt: chép vào container, tạo Modelfile "FROM /path/model.gguf",
#     chạy: ollama create vbp-qwen -f Modelfile

# 3) Kiểm tra model đã có
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.llm.yml exec llm ollama list
```

## 4. Cài đặt bằng vLLM (nhiều người dùng đồng thời)

```bash
# Chép thư mục model Hugging Face (đã kiểm duyệt) vào volume vbp360_llm_hf_models, ví dụ /models/Qwen2.5-14B-Instruct
VLLM_MODEL_DIR=Qwen2.5-14B-Instruct VLLM_SERVED_NAME=qwen2.5-14b-instruct \
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.llm.yml --env-file deploy/.env --profile vllm up -d llm-vllm
```

- `--enable-auto-tool-choice --tool-call-parser hermes` bật tool calling cho họ Qwen. Llama 3.x dùng `VLLM_TOOL_PARSER=llama3_json`.
- `HF_HUB_OFFLINE=1`, `VLLM_NO_USAGE_STATS=1`: không tải gì và không gửi thống kê ra ngoài.

## 5. Bật trong app (Quản trị AI)

1. Admin AI › **Provider** › Thêm: điền theo bảng mục 1.
2. Bấm **Kiểm tra kết nối**: app chỉ gửi câu "ping" cố định, không gửi dữ liệu nghiệp vụ. Kết quả là thật (thành công hoặc mã lỗi).
3. Người thứ hai có quyền quản trị AI **duyệt** provider (maker-checker). Sửa provider đã duyệt sẽ đưa về nháp.
4. **Cài đặt** › bật AI, chọn chế độ, bật dần từng tính năng: Hướng dẫn sử dụng › Truy vấn dữ liệu › Đề xuất nháp (Level 2) › Hành động có xác nhận (Level 3).
5. Chạy **Đánh giá**, xem **Giám sát** (độ trễ, lỗi, token) trong tuần đầu.

Khi LLM nội bộ tắt hoặc lỗi, app tự chuyển sang provider dự phòng (nếu có) rồi về chế độ chỉ tra cứu; nghiệp vụ lõi (PR, Task, phê duyệt) không bị ảnh hưởng.

## 6. Lỗi thường gặp

| Hiện tượng | Nguyên nhân | Xử lý |
|---|---|---|
| `PROVIDER_UNREACHABLE` | Sai endpoint, LLM chưa chạy, khác mạng | Endpoint phải có `/v1`; dịch vụ `llm` cùng mạng `backend` với `api` |
| `PROVIDER_BAD_REQUEST` (HTTP 404/400) | Tên model sai | Đúng tên trong `ollama list` / `--served-model-name` |
| `PROVIDER_TIMEOUT` | Model quá lớn so với GPU, lần gọi đầu nạp model | Tăng timeout của provider, giữ model trong bộ nhớ (`OLLAMA_KEEP_ALIVE`), dùng model nhỏ hơn |
| AI không tra số liệu, chỉ trả lời chung chung | Model không hỗ trợ tool calling | Chọn model ở mục 2; với vLLM bật `--enable-auto-tool-choice` |
| Câu trả lời tiếng Việt kém | Model nhỏ | Dùng Qwen 14B trở lên, đo bằng tab Đánh giá |

## 7. Việc Vietbank cần quyết định

- Máy chủ GPU (mua / thuê Private Cloud trong nước), vị trí đặt, đội vận hành.
- Model và giấy phép (Pháp chế), biên bản duyệt ATTT (số hiệu nhập vào provider).
- Mức dữ liệu tối đa cho LLM nội bộ (CONFIDENTIAL hay RESTRICTED).
- Bộ câu hỏi đánh giá do Phòng Mua sắm soạn.
