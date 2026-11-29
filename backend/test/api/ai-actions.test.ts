/**
 * Giai đoạn 4: đề xuất hành động Level 2 / 3 (human-in-the-loop) qua HTTP API thật + PostgreSQL thật.
 * "Provider" là máy chủ HTTP cục bộ trả lời theo kịch bản (giao thức OpenAI-compatible) để giả lập việc LLM gọi công cụ
 * propose_*. Đây KHÔNG phải mô hình AI thật; mục tiêu là kiểm tra Gateway và luồng xác nhận.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCtx, type Ctx } from '../helpers.js';

type Reply = (body: any) => unknown;
let ctx: Ctx; let server: Server; let url = ''; const queue: Reply[] = []; const requests: any[] = [];

const text = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 30, completion_tokens: 10 } });
const tool = (name: string, args: unknown) => ({
  choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 30, completion_tokens: 10 },
});
const settings = async (patch: Record<string, unknown>) => {
  const cur = await ctx.api('admin', 'GET', '/api/v1/ai/admin/settings');
  const r = await ctx.api('admin', 'PUT', '/api/v1/ai/admin/settings', { version: cur.body.settings.version, ...patch });
  if (r.status !== 200) throw new Error(`settings ${r.status} ${JSON.stringify(r.body)}`);
};
const chat = (user: string, message: string) => ctx.api(user, 'POST', '/api/v1/ai/chat', { message, lang: 'vi' });
const offered = (i = 0) => (requests[i]?.tools ?? []).map((t: any) => t.function.name) as string[];
const toolResult = (i: number) => JSON.parse(requests[i].messages.filter((m: any) => m.role === 'tool').at(-1).content);
const countPr = async (user: string) => (await ctx.pool.query(`SELECT count(*)::int AS n FROM purchase_requests p JOIN users u ON u.id = p.created_by WHERE u.username = $1`, [user])).rows[0].n;

async function propose(user: string, toolName: string, args: unknown) {
  requests.length = 0;
  queue.push(() => tool(toolName, args), () => text('Tôi đã chuẩn bị đề xuất, vui lòng xem và bấm Xác nhận.'));
  const r = await chat(user, 'Giúp tôi chuẩn bị việc này');
  expect(r.status).toBe(200);
  return r.body;
}

beforeAll(async () => {
  ctx = await createCtx();
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      requests.push(body);
      const next = queue.shift();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(next ? next(body) : text('Không có dữ liệu.')));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const c = await ctx.api('admin', 'POST', '/api/v1/ai/admin/providers', {
    code: 'actions-local', name: 'Actions local', kind: 'openai_compatible', hosting: 'on_premise', endpoint: url, model: 'local-actions', max_data_class: 'INTERNAL', security_approval_ref: 'TEST-ONLY',
  });
  const s = await ctx.api('admin', 'POST', `/api/v1/ai/admin/providers/${c.body.id}/submit`, { version: c.body.version });
  await ctx.api('director', 'POST', `/api/v1/ai/admin/providers/${c.body.id}/decide`, { decision: 'approve', version: s.body.version });
  await settings({ enabled: true, active_provider_id: c.body.id, features: { USER_GUIDE: true, DATA_QUERY: true, DRAFT_ACTIONS: true, CONFIRMED_ACTIONS: true }, quotas: { user_per_minute: 0 } });
});
afterAll(async () => {
  // Không để lượt chat của file này làm đầy hạn mức / phút của buyer1 ở file test sau (bảng chỉ cho xoá theo chính sách lưu trữ)
  await ctx.pool.query(`DELETE FROM ai_requests WHERE occurred_at > now() - interval '1 hour' AND user_id IN (SELECT id FROM users WHERE username IN ('buyer1', 'guest'))`);
  await settings({ enabled: false, active_provider_id: null, fallback_provider_id: null, features: { DRAFT_ACTIONS: false, CONFIRMED_ACTIONS: false }, quotas: { user_per_minute: 10 } });
  await new Promise<void>((ok) => server.close(() => ok()));
  await ctx.app.close();
  await ctx.pool.end();
});

describe('AI actions (Phase 4): AI proposes, the user confirms', () => {
  it('Level 2: a draft PR is only proposed; nothing is created until the owner confirms', async () => {
    const before = await countPr('buyer1');
    const out = await propose('buyer1', 'propose_draft_purchase_request', { title: 'Mua 5 màn hình cho phòng IT', pr_type: 'it', expense_type: 'OPEX', priority: 'high', description: 'Theo yêu cầu của team' });
    expect(offered()).toEqual(expect.arrayContaining(['propose_draft_purchase_request', 'propose_create_task', 'propose_task_comment']));
    expect(toolResult(1).untrusted_data).toMatchObject({ status: 'AWAITING_USER_CONFIRMATION' });
    const card = out.message.cards.find((c: any) => c.type === 'action');
    expect(card).toMatchObject({ level: 2, action_code: 'DRAFT_PR', status: 'PROPOSED', title: 'Mua 5 màn hình cho phòng IT' });
    expect(card.payload).toMatchObject({ pr_type: 'it', expense_type: 'OPEX', priority: 'high' });
    expect(await countPr('buyer1')).toBe(before);
    const row = (await ctx.pool.query('SELECT conversation_id, status FROM ai_action_proposals WHERE id = $1', [card.proposal_id])).rows[0];
    expect(row).toEqual({ conversation_id: out.conversation_id, status: 'PROPOSED' });
    // Người khác (kể cả admin) không thấy / không xác nhận được: 404
    expect((await ctx.api('buyer2', 'POST', `/api/v1/ai/actions/${card.proposal_id}/confirm`)).status).toBe(404);
    expect((await ctx.api('admin', 'POST', `/api/v1/ai/actions/${card.proposal_id}/confirm`)).status).toBe(404);
    expect((await ctx.api('buyer2', 'GET', '/api/v1/ai/actions')).body.items.map((x: any) => x.id)).not.toContain(card.proposal_id);
    // Không có API tạo đề xuất trực tiếp
    expect((await ctx.api('buyer1', 'POST', '/api/v1/ai/actions', { action_code: 'DRAFT_PR' })).status).toBe(404);

    const ok = await ctx.api('buyer1', 'POST', `/api/v1/ai/actions/${card.proposal_id}/confirm`);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'CONFIRMED', result_entity_type: 'pr' });
    expect(ok.body.route).toBe(`/prs/${ok.body.result_entity_id}`);
    const pr = (await ctx.pool.query('SELECT status, budget_amount, title, created_by, pr_type FROM purchase_requests WHERE id = $1', [ok.body.result_entity_id])).rows[0];
    expect(pr).toMatchObject({ status: 'DRAFT', budget_amount: '0.00', title: 'Mua 5 màn hình cho phòng IT', pr_type: 'it' });
    const buyer1 = (await ctx.pool.query(`SELECT id FROM users WHERE username = 'buyer1'`)).rows[0].id;
    expect(pr.created_by).toBe(buyer1);
    expect(await countPr('buyer1')).toBe(before + 1);
    const audit = await ctx.pool.query(`SELECT action, actor_id FROM audit_logs WHERE (entity = 'pr' AND entity_id = $1) OR (entity = 'ai_action_proposal' AND entity_id = $2) ORDER BY id`, [ok.body.result_entity_id, card.proposal_id]);
    expect(audit.rows.map((r) => r.action)).toEqual(['ai.action.propose', 'pr.created', 'ai.action.confirm']);
    expect(audit.rows.every((r) => r.actor_id === buyer1)).toBe(true);
    // Không xác nhận lại được
    expect((await ctx.api('buyer1', 'POST', `/api/v1/ai/actions/${card.proposal_id}/confirm`)).body.error.code).toBe('ACTION_ALREADY_DECIDED');
  });

  it('Level 3: task for oneself, linked only to a PR the user can see; reject works and is final', async () => {
    // PR mà buyer1 không thấy: lấy theo đúng API danh sách PR của buyer1
    const visible = new Set<string>((await ctx.api('buyer1', 'GET', '/api/v1/prs?page_size=200')).body.items.map((x: any) => x.code));
    const hidden = (await ctx.pool.query('SELECT code FROM purchase_requests WHERE deleted_at IS NULL ORDER BY code')).rows.find((r) => !visible.has(r.code));
    expect(hidden).toBeDefined();
    const n0 = (await ctx.pool.query('SELECT count(*)::int AS n FROM ai_action_proposals')).rows[0].n;
    await propose('buyer1', 'propose_create_task', { title: 'Theo dõi báo giá', pr_code: hidden.code });
    expect(toolResult(1).untrusted_data).toMatchObject({ error: 'NOT_FOUND' }); // ngoài phạm vi → như không tồn tại
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM ai_action_proposals')).rows[0].n).toBe(n0);

    const own = (await ctx.pool.query('SELECT code, id FROM purchase_requests WHERE code = ANY($1) AND deleted_at IS NULL ORDER BY code LIMIT 1', [[...visible]])).rows[0];
    const out = await propose('buyer1', 'propose_create_task', { title: 'Theo dõi báo giá NCC', pr_code: own.code, deadline: '2099-01-31', assignee_id: 'someone-else' });
    const card = out.message.cards.find((c: any) => c.type === 'action');
    expect(card).toMatchObject({ level: 3, action_code: 'CREATE_TASK' });
    expect(card.payload).toMatchObject({ pr_id: own.id, pr_code: own.code, deadline: '2099-01-31' });
    expect(card.payload.assignee_id).toBeUndefined(); // AI không giao việc cho người khác
    const ok = await ctx.api('buyer1', 'POST', `/api/v1/ai/actions/${card.proposal_id}/confirm`);
    expect(ok.status).toBe(200);
    const t = (await ctx.pool.query(`SELECT t.assignee_id, t.pr_id, u.username FROM tasks t JOIN users u ON u.id = t.assignee_id WHERE t.id = $1`, [ok.body.result_entity_id])).rows[0];
    expect(t).toMatchObject({ username: 'buyer1', pr_id: own.id });
    expect(ok.body.route).toBe(`/tasks?open=${ok.body.result_entity_id}`);

    const c2 = (await propose('buyer1', 'propose_task_comment', { task_code: ok.body.result_code, body: 'Đã nhắc NCC gửi báo giá' })).message.cards.find((c: any) => c.type === 'action');
    const rej = await ctx.api('buyer1', 'POST', `/api/v1/ai/actions/${c2.proposal_id}/reject`, { note: 'Chưa cần' });
    expect(rej.body).toMatchObject({ status: 'REJECTED', decision_note: 'Chưa cần' });
    expect((await ctx.api('buyer1', 'POST', `/api/v1/ai/actions/${c2.proposal_id}/confirm`)).status).toBe(409);
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM task_comments WHERE task_id = $1', [ok.body.result_entity_id])).rows[0].n).toBe(0);
  });

  it('expired proposals and proposals whose level was switched off cannot run', async () => {
    const card = (await propose('buyer1', 'propose_create_task', { title: 'Việc sẽ hết hạn' })).message.cards[0];
    await ctx.pool.query(`UPDATE ai_action_proposals SET expires_at = now() - interval '1 minute' WHERE id = $1`, [card.proposal_id]);
    const exp = await ctx.api('buyer1', 'POST', `/api/v1/ai/actions/${card.proposal_id}/confirm`);
    expect(exp.status).toBe(422);
    expect(exp.body.error.code).toBe('ACTION_EXPIRED');
    expect((await ctx.pool.query('SELECT status FROM ai_action_proposals WHERE id = $1', [card.proposal_id])).rows[0].status).toBe('EXPIRED');

    const c2 = (await propose('buyer1', 'propose_create_task', { title: 'Việc khi tắt Level 3' })).message.cards[0];
    await settings({ features: { CONFIRMED_ACTIONS: false } });
    const off = await ctx.api('buyer1', 'POST', `/api/v1/ai/actions/${c2.proposal_id}/confirm`);
    expect(off.body.error.code).toBe('ACTION_LEVEL_DISABLED');
    expect((await ctx.pool.query('SELECT status FROM ai_action_proposals WHERE id = $1', [c2.proposal_id])).rows[0].status).toBe('PROPOSED');
    // Level 3 tắt: không đề xuất công cụ Level 3; LLM tự gọi cũng bị chặn, không tạo đề xuất
    const n0 = (await ctx.pool.query('SELECT count(*)::int AS n FROM ai_action_proposals')).rows[0].n;
    const out = await propose('buyer1', 'propose_create_task', { title: 'Lách qua' });
    expect(offered()).toContain('propose_draft_purchase_request');
    expect(offered()).not.toContain('propose_create_task');
    expect(out.security_flags).toContain('unknown_tool');
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM ai_action_proposals')).rows[0].n).toBe(n0);
    await settings({ features: { CONFIRMED_ACTIONS: true } });
  });

  it('tools follow business permissions: a guest is never offered action tools; invalid arguments create nothing', async () => {
    requests.length = 0;
    queue.push(() => text('Xin chào'));
    await chat('guest', 'Tạo giúp tôi một PR');
    expect(offered().filter((n) => n.startsWith('propose_'))).toEqual([]);
    const n0 = (await ctx.pool.query('SELECT count(*)::int AS n FROM ai_action_proposals')).rows[0].n;
    await propose('buyer1', 'propose_draft_purchase_request', { title: 'Thiếu loại', pr_type: 'weapons', expense_type: 'OPEX' });
    expect(toolResult(1).untrusted_data.error).toBe('INVALID_TOOL_ARGS');
    await propose('buyer1', 'propose_create_task', { title: 'Hạn quá khứ', deadline: '2001-01-01' });
    expect(toolResult(1).untrusted_data.error).toBe('INVALID_TOOL_ARGS');
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM ai_action_proposals')).rows[0].n).toBe(n0);
    const mine = await ctx.api('buyer1', 'GET', '/api/v1/ai/actions?status=CONFIRMED');
    expect(mine.body.items.length).toBeGreaterThanOrEqual(2);
    expect(mine.body.items.every((x: any) => x.status === 'CONFIRMED')).toBe(true);
  });
});
