-- 031: thêm adapter AWS Bedrock (Converse API) và Google Vertex AI cho AI Gateway.
-- Không sửa 030 (đã phát hành). Chỉ mở rộng danh sách loại provider được phép.
ALTER TABLE ai_providers DROP CONSTRAINT IF EXISTS ai_providers_kind_check;
ALTER TABLE ai_providers ADD CONSTRAINT ai_providers_kind_check
  CHECK (kind IN ('openai_compatible','azure_openai','anthropic','gemini','bedrock','vertex_ai'));
