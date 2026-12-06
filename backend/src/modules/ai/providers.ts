/**
 * AI Gateway: lớp adapter độc lập provider. Gateway chỉ làm việc với định dạng chung (ChatRequest / ChatResult);
 * mỗi adapter chuyển sang API của từng provider. Thêm provider mới = thêm 1 adapter, không sửa nghiệp vụ.
 *
 * Trạng thái kiểm thử: định dạng request / response của 6 adapter được kiểm bằng máy chủ HTTP cục bộ trong
 * test (test/unit/ai-providers.test.ts) theo tài liệu API công khai. CHƯA gọi thử provider thật (chưa có API key /
 * máy chủ được Vietbank phê duyệt).
 */

import { createSign } from 'node:crypto';

export type ProviderKind = 'openai_compatible' | 'azure_openai' | 'anthropic' | 'gemini' | 'bedrock' | 'vertex_ai';
export const PROVIDER_KINDS: ProviderKind[] = ['openai_compatible', 'azure_openai', 'anthropic', 'gemini', 'bedrock', 'vertex_ai'];

export interface ToolCall { id: string; name: string; args: Record<string, unknown> }
export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };
export interface ToolSpec { name: string; description: string; parameters: Record<string, unknown> }
export interface ChatRequest { system: string; messages: ChatMessage[]; tools: ToolSpec[]; maxTokens: number }
export interface ChatResult { text: string; toolCalls: ToolCall[]; usage: { input: number; output: number } | null; finish: string }

export interface ProviderConfig {
  kind: ProviderKind;
  endpoint: string;
  model: string;
  api_version?: string | null;
  api_key_env?: string | null;
  timeout_ms: number;
}

export class ProviderError extends Error {
  constructor(public readonly code: string, message: string, public readonly status?: number) { super(message); }
}

type Fetch = typeof fetch;

export function apiKeyOf(cfg: ProviderConfig, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!cfg.api_key_env) return null;
  if (!/^AI_[A-Z0-9_]{2,60}$/.test(cfg.api_key_env)) throw new ProviderError('INVALID_KEY_ENV', 'API key variable must start with AI_');
  const v = env[cfg.api_key_env];
  return v && v.trim() ? v.trim() : null;
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');

async function postJson(f: Fetch, url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<any> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res: Response;
  try {
    res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ac.signal });
  } catch (e) {
    throw new ProviderError((e as Error).name === 'AbortError' ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNREACHABLE', 'AI provider is not reachable');
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  if (!res.ok) {
    const code = res.status === 401 || res.status === 403 ? 'PROVIDER_AUTH' : res.status === 429 ? 'PROVIDER_RATE_LIMIT' : res.status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_BAD_REQUEST';
    // Không trả nguyên văn lỗi provider cho người dùng (có thể chứa thông tin cấu hình)
    throw new ProviderError(code, `AI provider returned HTTP ${res.status}`, res.status);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError('PROVIDER_BAD_RESPONSE', 'AI provider returned invalid JSON');
  }
}

const safeArgs = (s: unknown): Record<string, unknown> => {
  if (s && typeof s === 'object' && !Array.isArray(s)) return s as Record<string, unknown>;
  if (typeof s !== 'string' || !s.trim()) return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

// ---------------- OpenAI-compatible (OpenAI, Azure OpenAI, vLLM / Ollama / LM Studio on-prem) ----------------
function openAiMessages(req: ChatRequest) {
  const out: Record<string, unknown>[] = [{ role: 'system', content: req.system }];
  for (const m of req.messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'assistant') {
      out.push({
        role: 'assistant', content: m.content || null,
        ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } })) } : {}),
      });
    } else out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
  }
  return out;
}

export function buildOpenAiBody(cfg: ProviderConfig, req: ChatRequest, useCompletionTokens: boolean) {
  return {
    model: cfg.model,
    messages: openAiMessages(req),
    ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    ...(useCompletionTokens ? { max_completion_tokens: req.maxTokens } : { max_tokens: req.maxTokens }),
  };
}

/**
 * Mô hình mở có suy luận (Qwen3, DeepSeek-R1, QwQ...) chạy qua Ollama / vLLM có thể trả phần suy nghĩ nội bộ
 * trong `<think>...</think>` ngay trong content, hoặc trong trường riêng `reasoning_content` / `reasoning`.
 * Phần này không phải câu trả lời, có thể chứa dữ liệu thô từ tool, nên luôn bỏ đi và không hiển thị cho người dùng.
 */
export function stripReasoning(text: string): string {
  let out = text.replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '');
  // Khối mở nhưng không đóng (bị cắt do max_tokens): bỏ từ thẻ mở đến hết.
  out = out.replace(/<(think|thinking|reasoning)>[\s\S]*$/i, '');
  // Một số template chỉ in thẻ đóng (thẻ mở nằm trong prompt): bỏ mọi thứ trước thẻ đóng.
  const close = out.search(/<\/(think|thinking|reasoning)>/i);
  if (close >= 0) out = out.slice(out.indexOf('>', close) + 1);
  return out.trim();
}

export function parseOpenAi(data: any): ChatResult {
  const choice = data?.choices?.[0];
  if (!choice?.message) throw new ProviderError('PROVIDER_BAD_RESPONSE', 'Missing choices[0].message');
  const msg = choice.message;
  const toolCalls: ToolCall[] = (msg.tool_calls ?? []).filter((t: any) => t?.function?.name).map((t: any, i: number) => ({
    id: String(t.id ?? `call_${i}`), name: String(t.function.name), args: safeArgs(t.function.arguments),
  }));
  const u = data.usage;
  return {
    text: typeof msg.content === 'string' ? stripReasoning(msg.content) : '',
    toolCalls,
    usage: u ? { input: Number(u.prompt_tokens ?? 0), output: Number(u.completion_tokens ?? 0) } : null,
    finish: String(choice.finish_reason ?? ''),
  };
}

// ---------------- Anthropic Messages API ----------------
export function buildAnthropicBody(cfg: ProviderConfig, req: ChatRequest) {
  const messages: { role: 'user' | 'assistant'; content: unknown[] }[] = [];
  const push = (role: 'user' | 'assistant', block: unknown) => {
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(block); else messages.push({ role, content: [block] });
  };
  for (const m of req.messages) {
    if (m.role === 'user') push('user', { type: 'text', text: m.content });
    else if (m.role === 'assistant') {
      if (m.content) push('assistant', { type: 'text', text: m.content });
      for (const t of m.toolCalls ?? []) push('assistant', { type: 'tool_use', id: t.id, name: t.name, input: t.args });
    } else push('user', { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content });
  }
  return {
    model: cfg.model, max_tokens: req.maxTokens, system: req.system, messages,
    ...(req.tools.length ? { tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
  };
}

export function parseAnthropic(data: any): ChatResult {
  if (!Array.isArray(data?.content)) throw new ProviderError('PROVIDER_BAD_RESPONSE', 'Missing content blocks');
  const text = data.content.filter((b: any) => b.type === 'text').map((b: any) => String(b.text ?? '')).join('\n');
  const toolCalls = data.content.filter((b: any) => b.type === 'tool_use' && b.name)
    .map((b: any) => ({ id: String(b.id), name: String(b.name), args: safeArgs(b.input) }));
  const u = data.usage;
  return { text, toolCalls, usage: u ? { input: Number(u.input_tokens ?? 0), output: Number(u.output_tokens ?? 0) } : null, finish: String(data.stop_reason ?? '') };
}

// ---------------- Google Gemini (Generative Language API, khoá API) ----------------
const stripForGemini = (schema: unknown): unknown => {
  if (Array.isArray(schema)) return schema.map(stripForGemini);
  if (schema && typeof schema === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema)) if (k !== 'additionalProperties') out[k] = stripForGemini(v);
    return out;
  }
  return schema;
};

export function buildGeminiBody(_cfg: ProviderConfig, req: ChatRequest) {
  const contents: { role: 'user' | 'model'; parts: unknown[] }[] = [];
  const push = (role: 'user' | 'model', part: unknown) => {
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(part); else contents.push({ role, parts: [part] });
  };
  for (const m of req.messages) {
    if (m.role === 'user') push('user', { text: m.content });
    else if (m.role === 'assistant') {
      if (m.content) push('model', { text: m.content });
      for (const t of m.toolCalls ?? []) push('model', { functionCall: { name: t.name, args: t.args } });
    } else push('user', { functionResponse: { name: m.name, response: { content: m.content } } });
  }
  return {
    systemInstruction: { parts: [{ text: req.system }] },
    contents,
    ...(req.tools.length ? { tools: [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: stripForGemini(t.parameters) })) }] } : {}),
    generationConfig: { maxOutputTokens: req.maxTokens },
  };
}

export function parseGemini(data: any): ChatResult {
  const cand = data?.candidates?.[0];
  if (!cand) throw new ProviderError('PROVIDER_BAD_RESPONSE', 'Missing candidates');
  const parts: any[] = cand.content?.parts ?? [];
  const text = parts.filter((p) => typeof p.text === 'string').map((p) => p.text).join('\n');
  const toolCalls = parts.filter((p) => p.functionCall?.name).map((p, i) => ({ id: String(p.functionCall.id ?? `gcall_${i}`), name: String(p.functionCall.name), args: safeArgs(p.functionCall.args) }));
  const u = data.usageMetadata;
  return { text, toolCalls, usage: u ? { input: Number(u.promptTokenCount ?? 0), output: Number(u.candidatesTokenCount ?? 0) } : null, finish: String(cand.finishReason ?? '') };
}

// ---------------- AWS Bedrock Converse API (khoá API Bedrock, header Bearer) ----------------
export function buildBedrockBody(_cfg: ProviderConfig, req: ChatRequest) {
  const messages: { role: 'user' | 'assistant'; content: unknown[] }[] = [];
  const push = (role: 'user' | 'assistant', block: unknown) => {
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(block); else messages.push({ role, content: [block] });
  };
  for (const m of req.messages) {
    if (m.role === 'user') push('user', { text: m.content });
    else if (m.role === 'assistant') {
      if (m.content) push('assistant', { text: m.content });
      for (const t of m.toolCalls ?? []) push('assistant', { toolUse: { toolUseId: t.id, name: t.name, input: t.args } });
    } else push('user', { toolResult: { toolUseId: m.toolCallId, content: [{ text: m.content }] } });
  }
  return {
    system: [{ text: req.system }],
    messages,
    inferenceConfig: { maxTokens: req.maxTokens },
    ...(req.tools.length ? { toolConfig: { tools: req.tools.map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.parameters } } })) } } : {}),
  };
}

export function parseBedrock(data: any): ChatResult {
  const content = data?.output?.message?.content;
  if (!Array.isArray(content)) throw new ProviderError('PROVIDER_BAD_RESPONSE', 'Missing output.message.content');
  const text = content.filter((b: any) => typeof b.text === 'string').map((b: any) => b.text).join('\n');
  const toolCalls = content.filter((b: any) => b.toolUse?.name)
    .map((b: any, i: number) => ({ id: String(b.toolUse.toolUseId ?? `bcall_${i}`), name: String(b.toolUse.name), args: safeArgs(b.toolUse.input) }));
  const u = data.usage;
  return { text, toolCalls, usage: u ? { input: Number(u.inputTokens ?? 0), output: Number(u.outputTokens ?? 0) } : null, finish: String(data.stopReason ?? '') };
}

// ---------------- Google Vertex AI (service account → OAuth access token, định dạng Gemini) ----------------
interface ServiceAccount { client_email: string; private_key: string; token_uri: string }
const tokenCache = new Map<string, { token: string; exp: number }>();
const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** Biến môi trường AI_* chứa nội dung JSON của service account (không lưu trong DB). */
export function parseServiceAccount(raw: string): ServiceAccount {
  let j: any;
  try { j = JSON.parse(raw); } catch { throw new ProviderError('INVALID_SERVICE_ACCOUNT', 'Service account variable must contain JSON'); }
  if (!j?.client_email || !j?.private_key) throw new ProviderError('INVALID_SERVICE_ACCOUNT', 'Service account JSON lacks client_email / private_key');
  const tokenUri = String(j.token_uri ?? 'https://oauth2.googleapis.com/token');
  let u: URL;
  try { u = new URL(tokenUri); } catch { throw new ProviderError('INVALID_SERVICE_ACCOUNT', 'Invalid token_uri'); }
  const loopback = u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  // Chỉ gửi assertion đã ký tới máy chủ token của Google (hoặc máy chủ cục bộ khi kiểm thử)
  if (!(u.protocol === 'https:' && u.hostname === 'oauth2.googleapis.com') && !loopback) throw new ProviderError('INVALID_SERVICE_ACCOUNT', 'token_uri must be https://oauth2.googleapis.com');
  return { client_email: String(j.client_email), private_key: String(j.private_key), token_uri: tokenUri };
}

export function signServiceAccountJwt(sa: ServiceAccount, nowSec: number): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: sa.token_uri, iat: nowSec, exp: nowSec + 3600 }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  let sig: Buffer;
  try { sig = signer.sign(sa.private_key); } catch { throw new ProviderError('INVALID_SERVICE_ACCOUNT', 'Cannot sign with the service account private key'); }
  return `${header}.${claims}.${b64url(sig)}`;
}

async function vertexAccessToken(f: Fetch, raw: string, timeoutMs: number): Promise<string> {
  const sa = parseServiceAccount(raw);
  const cacheKey = `${sa.client_email}|${sa.token_uri}`;
  const now = Math.floor(Date.now() / 1000);
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.exp - 60 > now) return hit.token;
  const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signServiceAccountJwt(sa, now) }).toString();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res: Response;
  try {
    res = await f(sa.token_uri, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: ac.signal, body });
  } catch (e) {
    throw new ProviderError((e as Error).name === 'AbortError' ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNREACHABLE', 'Token endpoint is not reachable');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new ProviderError('PROVIDER_AUTH', `Token endpoint returned HTTP ${res.status}`, res.status);
  let j: any;
  try { j = await res.json(); } catch { throw new ProviderError('PROVIDER_BAD_RESPONSE', 'Token endpoint returned invalid JSON'); }
  if (!j?.access_token) throw new ProviderError('PROVIDER_AUTH', 'Token endpoint returned no access_token');
  tokenCache.set(cacheKey, { token: String(j.access_token), exp: now + Number(j.expires_in ?? 3600) });
  return String(j.access_token);
}

/** Chỉ dùng trong kiểm thử. */
export const clearProviderTokenCache = () => tokenCache.clear();

/** Gọi provider theo cấu hình. `f` cho phép thay fetch khi kiểm thử. */
export async function callProvider(cfg: ProviderConfig, req: ChatRequest, opts: { fetch?: Fetch; env?: NodeJS.ProcessEnv } = {}): Promise<ChatResult> {
  const f = opts.fetch ?? fetch;
  const key = apiKeyOf(cfg, opts.env);
  const base = trimSlash(cfg.endpoint);
  if (!/^https?:\/\//i.test(base)) throw new ProviderError('INVALID_ENDPOINT', 'Endpoint must be an http(s) URL');
  switch (cfg.kind) {
    case 'openai_compatible': {
      const official = /^https:\/\/api\.openai\.com/i.test(base);
      if (official && !key) throw new ProviderError('API_KEY_MISSING', 'API key is not configured');
      const data = await postJson(f, `${base}/chat/completions`, key ? { authorization: `Bearer ${key}` } : {}, buildOpenAiBody(cfg, req, official), cfg.timeout_ms);
      return parseOpenAi(data);
    }
    case 'azure_openai': {
      if (!key) throw new ProviderError('API_KEY_MISSING', 'API key is not configured');
      const v1 = !cfg.api_version || cfg.api_version === 'v1';
      const url = v1
        ? `${base}/openai/v1/chat/completions`
        : `${base}/openai/deployments/${encodeURIComponent(cfg.model)}/chat/completions?api-version=${encodeURIComponent(cfg.api_version!)}`;
      const data = await postJson(f, url, { 'api-key': key }, buildOpenAiBody(cfg, req, true), cfg.timeout_ms);
      return parseOpenAi(data);
    }
    case 'anthropic': {
      if (!key) throw new ProviderError('API_KEY_MISSING', 'API key is not configured');
      const data = await postJson(f, `${base}/v1/messages`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, buildAnthropicBody(cfg, req), cfg.timeout_ms);
      return parseAnthropic(data);
    }
    case 'gemini': {
      if (!key) throw new ProviderError('API_KEY_MISSING', 'API key is not configured');
      const data = await postJson(f, `${base}/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`, { 'x-goog-api-key': key }, buildGeminiBody(cfg, req), cfg.timeout_ms);
      return parseGemini(data);
    }
    case 'bedrock': {
      // endpoint: https://bedrock-runtime.<region>.amazonaws.com ; model: model ID hoặc inference profile
      if (!key) throw new ProviderError('API_KEY_MISSING', 'API key is not configured');
      const data = await postJson(f, `${base}/model/${encodeURIComponent(cfg.model)}/converse`, { authorization: `Bearer ${key}` }, buildBedrockBody(cfg, req), cfg.timeout_ms);
      return parseBedrock(data);
    }
    case 'vertex_ai': {
      // endpoint: https://<region>-aiplatform.googleapis.com/v1/projects/<project>/locations/<region> ; key = JSON service account
      if (!key) throw new ProviderError('API_KEY_MISSING', 'Service account is not configured');
      const token = await vertexAccessToken(f, key, cfg.timeout_ms);
      const data = await postJson(f, `${base}/publishers/google/models/${encodeURIComponent(cfg.model)}:generateContent`, { authorization: `Bearer ${token}` }, buildGeminiBody(cfg, req), cfg.timeout_ms);
      return parseGemini(data);
    }
    default:
      throw new ProviderError('UNKNOWN_PROVIDER', 'Unknown provider kind');
  }
}
