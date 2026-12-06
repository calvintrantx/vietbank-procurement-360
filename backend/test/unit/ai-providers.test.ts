/**
 * Kiểm thử hợp đồng (contract test) của 6 adapter provider với máy chủ HTTP CỤC BỘ: kiểm URL, header, định dạng body
 * gửi đi và cách đọc phản hồi theo tài liệu API công khai. Đây KHÔNG phải kiểm thử với provider thật.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPublicKey, createVerify, generateKeyPairSync } from 'node:crypto';
import { callProvider, clearProviderTokenCache, stripReasoning, parseServiceAccount, ProviderError, type ChatRequest, type ProviderConfig } from '../../src/modules/ai/providers.js';

interface Seen { method: string; url: string; headers: IncomingMessage['headers']; body: any }
let server: Server; let base = ''; let seen: Seen[] = [];
let reply: (s: Seen) => { status: number; body: unknown; delayMs?: number } = () => ({ status: 200, body: {} });

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const s: Seen = { method: req.method!, url: req.url!, headers: req.headers, body: raw ? (() => { try { return JSON.parse(raw); } catch { return raw; } })() : null };
      seen.push(s);
      const r = reply(s);
      setTimeout(() => { res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.body)); }, r.delayMs ?? 0);
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

const env = { AI_TEST_KEY: 'test-key-123' } as NodeJS.ProcessEnv;
const req: ChatRequest = {
  system: 'SYS',
  messages: [
    { role: 'user', content: 'Có bao nhiêu PR?' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'query_data', args: { dataset: 'pr', measures: ['pr_count'] } }] },
    { role: 'tool', toolCallId: 'c1', name: 'query_data', content: '{"rows":[{"pr_count":3}]}' },
  ],
  tools: [{ name: 'query_data', description: 'q', parameters: { type: 'object', properties: { dataset: { type: 'string' } }, additionalProperties: false } }],
  maxTokens: 500,
};
const cfg = (kind: ProviderConfig['kind'], extra: Partial<ProviderConfig> = {}): ProviderConfig => ({ kind, endpoint: base, model: 'm-1', api_key_env: 'AI_TEST_KEY', timeout_ms: 2000, ...extra });

describe('AI provider adapters (local contract tests)', () => {
  it('openai_compatible: request format, tool calls and usage', async () => {
    seen = [];
    reply = () => ({ status: 200, body: { choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 't9', type: 'function', function: { name: 'search_knowledge_base', arguments: '{"query":"tạo PR"}' } }] } }], usage: { prompt_tokens: 11, completion_tokens: 7 } } });
    const r = await callProvider(cfg('openai_compatible'), req, { env });
    expect(seen[0].url).toBe('/chat/completions');
    expect(seen[0].headers.authorization).toBe('Bearer test-key-123');
    expect(seen[0].body.messages[0]).toEqual({ role: 'system', content: 'SYS' });
    expect(seen[0].body.messages[2].tool_calls[0].function).toEqual({ name: 'query_data', arguments: '{"dataset":"pr","measures":["pr_count"]}' });
    expect(seen[0].body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: '{"rows":[{"pr_count":3}]}' });
    expect(seen[0].body.tools[0].type).toBe('function');
    expect(seen[0].body.max_tokens).toBe(500);
    expect(r.toolCalls).toEqual([{ id: 't9', name: 'search_knowledge_base', args: { query: 'tạo PR' } }]);
    expect(r.usage).toEqual({ input: 11, output: 7 });
  });

  it('openai_compatible on-prem without key sends no Authorization header', async () => {
    seen = [];
    reply = () => ({ status: 200, body: { choices: [{ message: { content: 'OK' } }] } });
    const r = await callProvider(cfg('openai_compatible', { api_key_env: null }), req, { env });
    expect(seen[0].headers.authorization).toBeUndefined();
    expect(r.text).toBe('OK');
    expect(r.usage).toBeNull();
  });

  it('open reasoning models (Ollama / vLLM): <think> blocks never reach the user; object tool arguments accepted', async () => {
    seen = [];
    reply = () => ({ status: 200, body: { choices: [{ finish_reason: 'tool_calls', message: {
      content: '<think>Người dùng hỏi về PR-2026-0001 giá 1.2 tỷ...</think>',
      reasoning_content: 'internal chain of thought',
      tool_calls: [{ id: 'o1', type: 'function', function: { name: 'query_data', arguments: { dataset: 'pr', measures: ['pr_count'] } } }],
    } }] } });
    const r = await callProvider(cfg('openai_compatible', { api_key_env: null, endpoint: `${base}/v1` }), req, { env });
    expect(seen[0].url).toBe('/v1/chat/completions');
    expect(r.text).toBe('');
    expect(r.toolCalls).toEqual([{ id: 'o1', name: 'query_data', args: { dataset: 'pr', measures: ['pr_count'] } }]);

    expect(stripReasoning('<think>a\nb</think>\n\nCâu trả lời')).toBe('Câu trả lời');
    expect(stripReasoning('Trước <THINKING>x</THINKING> sau')).toBe('Trước  sau');
    expect(stripReasoning('suy nghĩ dở dang</think>Kết quả')).toBe('Kết quả');
    expect(stripReasoning('Trả lời <think>bị cắt do max_tokens')).toBe('Trả lời');
    expect(stripReasoning('Không có thẻ')).toBe('Không có thẻ');
  });

  it('azure_openai: deployment URL, api-key header, max_completion_tokens', async () => {
    seen = [];
    reply = () => ({ status: 200, body: { choices: [{ message: { content: 'Xin chào' } }], usage: { prompt_tokens: 1, completion_tokens: 2 } } });
    await callProvider(cfg('azure_openai', { api_version: '2024-10-21' }), req, { env });
    expect(seen[0].url).toBe('/openai/deployments/m-1/chat/completions?api-version=2024-10-21');
    expect(seen[0].headers['api-key']).toBe('test-key-123');
    expect(seen[0].body.max_completion_tokens).toBe(500);
    seen = [];
    await callProvider(cfg('azure_openai', { api_version: 'v1' }), req, { env });
    expect(seen[0].url).toBe('/openai/v1/chat/completions');
    expect(seen[0].body.model).toBe('m-1');
  });

  it('anthropic: messages API format with tool_use / tool_result blocks', async () => {
    seen = [];
    reply = () => ({ status: 200, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Có 3 PR [1]' }], usage: { input_tokens: 20, output_tokens: 5 } } });
    const r = await callProvider(cfg('anthropic'), req, { env });
    expect(seen[0].url).toBe('/v1/messages');
    expect(seen[0].headers['x-api-key']).toBe('test-key-123');
    expect(seen[0].headers['anthropic-version']).toBe('2023-06-01');
    expect(seen[0].body.system).toBe('SYS');
    expect(seen[0].body.messages[1]).toEqual({ role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'query_data', input: { dataset: 'pr', measures: ['pr_count'] } }] });
    expect(seen[0].body.messages[2]).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '{"rows":[{"pr_count":3}]}' }] });
    expect(seen[0].body.tools[0].input_schema.type).toBe('object');
    expect(r).toMatchObject({ text: 'Có 3 PR [1]', usage: { input: 20, output: 5 } });
  });

  it('gemini: generateContent format, functionCall / functionResponse, schema without additionalProperties', async () => {
    seen = [];
    reply = () => ({ status: 200, body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ functionCall: { name: 'query_data', args: { dataset: 'pr' } } }] } }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 3 } } });
    const r = await callProvider(cfg('gemini'), req, { env });
    expect(seen[0].url).toBe('/v1beta/models/m-1:generateContent');
    expect(seen[0].headers['x-goog-api-key']).toBe('test-key-123');
    expect(seen[0].body.systemInstruction.parts[0].text).toBe('SYS');
    expect(seen[0].body.contents[1].parts[0]).toEqual({ functionCall: { name: 'query_data', args: { dataset: 'pr', measures: ['pr_count'] } } });
    expect(seen[0].body.contents[2].parts[0].functionResponse.name).toBe('query_data');
    expect(seen[0].body.tools[0].functionDeclarations[0].parameters.additionalProperties).toBeUndefined();
    expect(r.toolCalls[0]).toMatchObject({ name: 'query_data', args: { dataset: 'pr' } });
    expect(r.usage).toEqual({ input: 9, output: 3 });
  });

  it('maps HTTP errors, timeouts and missing keys to provider error codes without leaking bodies', async () => {
    reply = () => ({ status: 401, body: { error: 'bad key sk-xxx' } });
    await expect(callProvider(cfg('openai_compatible'), req, { env })).rejects.toMatchObject({ code: 'PROVIDER_AUTH' });
    reply = () => ({ status: 503, body: {} });
    await expect(callProvider(cfg('anthropic'), req, { env })).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    reply = () => ({ status: 200, body: {}, delayMs: 300 });
    await expect(callProvider(cfg('openai_compatible', { timeout_ms: 100 }), req, { env })).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' });
    await expect(callProvider(cfg('anthropic', { api_key_env: 'AI_MISSING' }), req, { env })).rejects.toMatchObject({ code: 'API_KEY_MISSING' });
    await expect(callProvider(cfg('anthropic', { api_key_env: 'JWT_SECRET' }), req, { env: { JWT_SECRET: 'x' } })).rejects.toBeInstanceOf(ProviderError);
    reply = () => ({ status: 200, body: { nothing: true } });
    await expect(callProvider(cfg('openai_compatible'), req, { env })).rejects.toMatchObject({ code: 'PROVIDER_BAD_RESPONSE' });
  });

  it('bedrock: Converse API path, Bearer API key, toolUse / toolResult blocks', async () => {
    seen = [];
    reply = () => ({ status: 200, body: { output: { message: { role: 'assistant', content: [{ text: 'Đang tra cứu' }, { toolUse: { toolUseId: 'tu1', name: 'search_knowledge_base', input: { query: 'PR' } } }] } }, stopReason: 'tool_use', usage: { inputTokens: 21, outputTokens: 5, totalTokens: 26 } } });
    const r = await callProvider(cfg('bedrock', { model: 'apac.anthropic.model-x:0' }), req, { env });
    expect(seen[0].url).toBe('/model/apac.anthropic.model-x%3A0/converse');
    expect(seen[0].headers.authorization).toBe('Bearer test-key-123');
    expect(seen[0].body.system).toEqual([{ text: 'SYS' }]);
    expect(seen[0].body.inferenceConfig).toEqual({ maxTokens: 500 });
    expect(seen[0].body.messages[0]).toEqual({ role: 'user', content: [{ text: 'Có bao nhiêu PR?' }] });
    expect(seen[0].body.messages[1].content[0]).toEqual({ toolUse: { toolUseId: 'c1', name: 'query_data', input: { dataset: 'pr', measures: ['pr_count'] } } });
    expect(seen[0].body.messages[2]).toEqual({ role: 'user', content: [{ toolResult: { toolUseId: 'c1', content: [{ text: '{"rows":[{"pr_count":3}]}' }] } }] });
    expect(seen[0].body.toolConfig.tools[0].toolSpec.inputSchema.json.type).toBe('object');
    expect(r).toMatchObject({ text: 'Đang tra cứu', finish: 'tool_use', usage: { input: 21, output: 5 } });
    expect(r.toolCalls).toEqual([{ id: 'tu1', name: 'search_knowledge_base', args: { query: 'PR' } }]);
    reply = () => ({ status: 403, body: { message: 'denied' } });
    await expect(callProvider(cfg('bedrock'), req, { env })).rejects.toMatchObject({ code: 'PROVIDER_AUTH' });
    await expect(callProvider(cfg('bedrock', { api_key_env: 'AI_MISSING' }), req, { env })).rejects.toMatchObject({ code: 'API_KEY_MISSING' });
  });

  it('vertex_ai: signs a service-account JWT, exchanges it for a token (cached), then calls generateContent', async () => {
    clearProviderTokenCache();
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const sa = { type: 'service_account', client_email: 'copilot@test-project.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), token_uri: `${base}/token` };
    const vEnv = { AI_VERTEX_SA: JSON.stringify(sa) } as NodeJS.ProcessEnv;
    seen = [];
    reply = (s) => s.url === '/token'
      ? { status: 200, body: { access_token: 'ya29.local-test', expires_in: 3600, token_type: 'Bearer' } }
      : { status: 200, body: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Xin chào' }] } }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 } } };
    const vcfg = cfg('vertex_ai', { endpoint: `${base}/v1/projects/test-project/locations/asia-southeast1`, model: 'gemini-x', api_key_env: 'AI_VERTEX_SA' });
    const r = await callProvider(vcfg, req, { env: vEnv });
    expect(seen.map((x) => x.url)).toEqual(['/token', '/v1/projects/test-project/locations/asia-southeast1/publishers/google/models/gemini-x:generateContent']);
    // JWT: grant type, chữ ký RS256 hợp lệ với public key, claims đúng
    const form = new URLSearchParams(seen[0].body as string);
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [h, c, sig] = form.get('assertion')!.split('.');
    const v = createVerify('RSA-SHA256'); v.update(`${h}.${c}`);
    expect(v.verify(createPublicKey(publicKey.export({ type: 'spki', format: 'pem' })), Buffer.from(sig, 'base64url'))).toBe(true);
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
    expect(claims).toMatchObject({ iss: sa.client_email, aud: sa.token_uri, scope: 'https://www.googleapis.com/auth/cloud-platform' });
    expect(claims.exp - claims.iat).toBe(3600);
    expect(seen[1].headers.authorization).toBe('Bearer ya29.local-test');
    expect(seen[1].body.systemInstruction.parts[0].text).toBe('SYS');
    expect(r).toMatchObject({ text: 'Xin chào', usage: { input: 4, output: 2 } });
    // Lần gọi thứ hai dùng token đã cache, không gọi lại máy chủ token
    seen = [];
    await callProvider(vcfg, req, { env: vEnv });
    expect(seen.map((x) => x.url)).toEqual(['/v1/projects/test-project/locations/asia-southeast1/publishers/google/models/gemini-x:generateContent']);
    // Máy chủ token từ chối → PROVIDER_AUTH
    clearProviderTokenCache();
    reply = (s) => (s.url === '/token' ? { status: 400, body: { error: 'invalid_grant' } } : { status: 200, body: {} });
    await expect(callProvider(vcfg, req, { env: vEnv })).rejects.toMatchObject({ code: 'PROVIDER_AUTH' });
  });

  it('vertex_ai: rejects malformed service accounts and non-Google token endpoints', async () => {
    expect(() => parseServiceAccount('not json')).toThrow(ProviderError);
    expect(() => parseServiceAccount(JSON.stringify({ client_email: 'a@b' }))).toThrow(/private_key/);
    expect(() => parseServiceAccount(JSON.stringify({ client_email: 'a@b', private_key: 'k', token_uri: 'https://evil.example.com/token' }))).toThrow(/oauth2\.googleapis\.com/);
    expect(() => parseServiceAccount(JSON.stringify({ client_email: 'a@b', private_key: 'k', token_uri: 'http://oauth2.googleapis.com/token' }))).toThrow(ProviderError);
    expect(parseServiceAccount(JSON.stringify({ client_email: 'a@b', private_key: 'k' })).token_uri).toBe('https://oauth2.googleapis.com/token');
    clearProviderTokenCache();
    const bad = { AI_VERTEX_SA: JSON.stringify({ client_email: 'a@b', private_key: 'not a pem', token_uri: `${base}/token` }) } as NodeJS.ProcessEnv;
    await expect(callProvider(cfg('vertex_ai', { api_key_env: 'AI_VERTEX_SA' }), req, { env: bad })).rejects.toMatchObject({ code: 'INVALID_SERVICE_ACCOUNT' });
  });
});
