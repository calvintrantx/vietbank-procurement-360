# Free LLM API: Llama 3.3 70B và Qwen3 32B

Công cụ cho lập trình viên thử nghiệm. **Không phải** thành phần của ứng dụng VIETBANK PROCUREMENT 360 và không được backend gọi tới.

> **Cấm gửi dữ liệu nghiệp vụ, dữ liệu khách hàng hoặc tài liệu nội bộ Vietbank qua các API này.** Free tier không có DPA, có thể lưu prompt hoặc dùng prompt để huấn luyện, và dữ liệu được xử lý ngoài lãnh thổ Việt Nam. Môi trường sản xuất dùng LLM on-prem theo `docs/15-onprem-llm.md`.

## Trạng thái free tier (đã xác minh ngày 10/12/2026)

| Model | Nhà cung cấp | Model ID | Miễn phí? |
|---|---|---|---|
| Llama 3.3 70B | NVIDIA NIM | `meta/llama-3.3-70b-instruct` | Credit dùng thử |
| Llama 3.3 70B | Hugging Face Inference Providers | `meta-llama/Llama-3.3-70B-Instruct` | Credit free hằng tháng (repo gated: cần chấp nhận license trước) |
| Llama 3.3 70B | Groq | `llama-3.3-70b-versatile` | Trang Groq ghi **Enterprise / Contact Sales**, key free có thể bị từ chối |
| Qwen3 32B | Hugging Face Inference Providers | `Qwen/Qwen3-32B` | Credit free hằng tháng |
| Qwen3 32B | OpenRouter | `qwen/qwen3-32b` | **Trả phí**: hết bản `:free` |
| Llama 3.3 70B | OpenRouter | `meta-llama/llama-3.3-70b-instruct` | **Trả phí**: hết bản `:free` |

Groq đã gỡ Qwen3 32B. NVIDIA NIM không có Qwen3 32B (chỉ có Qwen3.5 và Qwen3-Next).

## Thiết lập

```bash
cp tools/free-llm/.env.example tools/free-llm/.env   # .env đã nằm trong .gitignore
# Điền ít nhất NVIDIA_API_KEY và/hoặc HF_TOKEN (chỗ lấy key ghi trong .env.example)
python3 tools/free-llm/check.py            # PASS / FAIL / SKIP theo từng provider và model
python3 tools/free-llm/check.py --dry-run  # chỉ in kế hoạch, không gọi mạng
```

Exit code của `check.py`: `0` = mọi provider có key đều PASS, `1` = có FAIL, `2` = chưa có key nào.

## Gateway hợp nhất (tuỳ chọn)

`litellm.config.yaml` gom mọi provider về một endpoint `http://localhost:4000/v1`, dùng alias `llama-3.3-70b` và `qwen3-32b`, tự chuyển sang provider kế tiếp khi provider đầu lỗi hoặc hết quota. Gateway bắt buộc có `LITELLM_MASTER_KEY` (cách sinh ghi trong `.env.example`). Lệnh chạy ghi ở đầu file cấu hình.

```bash
curl http://localhost:4000/v1/chat/completions -H "Authorization: Bearer $LITELLM_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"qwen3-32b","messages":[{"role":"user","content":"Xin chào"}]}'
```
