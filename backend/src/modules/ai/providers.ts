/**
 * AI Gateway: lớp adapter độc lập provider. Gateway chỉ làm việc với định dạng chung (ChatRequest / ChatResult);
 * mỗi adapter chuyển sang API của từng provider. Thêm provider mới = thêm 1 adapter, không sửa nghiệp vụ.
 *
 * Trạng thái kiểm thử: định dạng request / response của 4 adapter được kiểm bằng máy chủ HTTP cục bộ trong
 * test (test/unit/ai-providers.test.ts) theo tài liệu API công khai. CHƯA gọi thử provider thật (chưa có API key /
 * máy chủ được Vietbank phê duyệt).
 */

export type ProviderKind = 'openai_compatible' | 'azure_openai' | 'anthropic' | 'gemini';
export const PROVIDER_KINDS: ProviderKind[] = ['openai_compatible', 'azure_openai', 'anthropic', 'gemini'];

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

export function parseOpenAi(data: any): ChatResult {
  const choice = data?.choices?.[0];
  if (!choice?.message) throw new ProviderError('PROVIDER_BAD_RESPONSE', 'Missing choices[0].message');
  const msg = choice.message;
  const toolCalls: ToolCall[] = (msg.tool_calls ?? []).filter((t: any) => t?.function?.name).map((t: any, i: number) => ({
    id: String(t.id ?? `call_${i}`), name: String(t.function.name), args: safeArgs(t.function.arguments),
  }));
  const u = data.usage;
  return {
    text: typeof msg.content === 'string' ? msg.content : '',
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
    default:
      throw new ProviderError('UNKNOWN_PROVIDER', 'Unknown provider kind');
  }
}
