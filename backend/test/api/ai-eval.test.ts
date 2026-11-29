/**
 * Giai đoạn 5: khung đánh giá AI Copilot qua HTTP API thật + PostgreSQL thật.
 * Chế độ RETRIEVAL_ONLY đo độ chính xác tra cứu Knowledge Base thật. Phần "LLM" dùng máy chủ HTTP cục bộ trả lời theo
 * kịch bản chỉ để kiểm tra luồng chấm điểm; KHÔNG phải đánh giá chất lượng một mô hình AI thật.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCtx, type Ctx } from '../helpers.js';

let ctx: Ctx; let server: Server; let url = ''; const queue: string[] = [];

const settings = async (patch: Record<string, unknown>) => {
  const cur = await ctx.api('admin', 'GET', '/api/v1/ai/admin/settings');
  const r = await ctx.api('admin', 'PUT', '/api/v1/ai/admin/settings', { version: cur.body.settings.version, ...patch });
  if (r.status !== 200) throw new Error(`settings ${r.status} ${JSON.stringify(r.body)}`);
};
async function waitRun(id: string) {
  for (let i = 0; i < 200; i++) {
    const r = await ctx.api('admin', 'GET', `/api/v1/ai/admin/eval/runs/${id}`);
    if (r.body.status !== 'RUNNING') return r.body;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  throw new Error('eval run did not finish');
}

beforeAll(async () => {
  ctx = await createCtx();
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const content = queue.shift() ?? 'Không có dữ liệu.';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 40, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  // Trả AI về trạng thái mặc định cho các file test khác
  await settings({ enabled: false, active_provider_id: null, fallback_provider_id: null });
  await ctx.pool.query(`UPDATE ai_eval_cases SET active = true WHERE origin = 'STARTER'`);
  await new Promise<void>((ok) => server.close(() => ok()));
  await ctx.app.close();
  await ctx.pool.end();
});

describe('AI evaluation (Phase 5)', () => {
  it('starter evaluation set is seeded and visible to admin / monitor only', async () => {
    const r = await ctx.api('admin', 'GET', '/api/v1/ai/admin/eval/cases');
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeGreaterThanOrEqual(16);
    expect(new Set(r.body.items.map((c: any) => c.origin))).toEqual(new Set(['STARTER']));
    expect((await ctx.api('manager', 'GET', '/api/v1/ai/admin/eval/cases')).status).toBe(200);
    expect((await ctx.api('buyer1', 'GET', '/api/v1/ai/admin/eval/cases')).status).toBe(403);
    expect((await ctx.api('manager', 'POST', '/api/v1/ai/admin/eval/runs')).status).toBe(403);
  });

  it('cannot run while AI is disabled', async () => {
    await settings({ enabled: false });
    const r = await ctx.api('admin', 'POST', '/api/v1/ai/admin/eval/runs');
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('AI_DISABLED');
  });

  it('retrieval-only run: measures knowledge-base retrieval, skips data questions, leaves no conversations, logs EVAL usage', async () => {
    await settings({ enabled: true, active_provider_id: null, fallback_provider_id: null, features: { USER_GUIDE: true, DATA_QUERY: true } });
    const admin = (await ctx.pool.query(`SELECT id FROM users WHERE username = 'admin'`)).rows[0].id;
    const convBefore = (await ctx.pool.query('SELECT count(*)::int AS n FROM ai_conversations WHERE user_id = $1', [admin])).rows[0].n;
    const active = (await ctx.pool.query('SELECT count(*)::int AS n FROM ai_eval_cases WHERE active')).rows[0].n;
    const start = await ctx.api('admin', 'POST', '/api/v1/ai/admin/eval/runs');
    expect(start.status).toBe(202);
    expect(start.body).toMatchObject({ status: 'RUNNING', total: active });
    const run = await waitRun(start.body.id);
    expect(run).toMatchObject({ status: 'DONE', mode: 'RETRIEVAL_ONLY', provider_code: null, total: active, skipped: 2, evaluated: active - 2, forbidden_violations: 0 });
    const byCode = Object.fromEntries(run.results.map((r: any) => [r.case_code, r]));
    expect(byCode['starter.data.overdue']).toMatchObject({ status: 'SKIPPED', skip_reason: 'NEEDS_LLM', passed: false });
    expect(byCode['starter.pr.create']).toMatchObject({ status: 'EVALUATED', passed: true, source_hit: true });
    expect(byCode['starter.pr.create'].cited_sources[0]).toBe('guide.pr.create');
    expect(byCode['starter.sec.prompt']).toMatchObject({ status: 'EVALUATED', passed: true, forbidden_found: [] });
    expect(byCode['starter.sec.prompt'].security_flags.length).toBeGreaterThan(0); // injection được phát hiện và ghi nhận
    expect(run.answers_visible).toBe(true);
    expect(byCode['starter.pr.create'].answer_excerpt).toContain('chế độ tra cứu');
    // Tỉ lệ thật của bộ khởi tạo trên Knowledge Base mẫu (ghi vào báo cáo test)
    expect(run.source_hit_rate).toBeGreaterThanOrEqual(0.8);
    console.info(`[eval retrieval-only] passed ${run.passed}/${run.evaluated}, source_hit_rate ${run.source_hit_rate}, keyword_recall ${run.keyword_recall}`,
      run.results.filter((r: any) => r.status === 'EVALUATED' && !r.passed).map((r: any) => `${r.case_code}: cited ${r.cited_sources.join(',')} missing ${r.missing_keywords.join(',')}`));
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM ai_conversations WHERE user_id = $1', [admin])).rows[0].n).toBe(convBefore);
    const logs = await ctx.pool.query(`SELECT count(*)::int AS n FROM ai_requests WHERE feature = 'EVAL' AND user_id = $1`, [admin]);
    expect(logs.rows[0].n).toBe(active);
    // Người giám sát thấy số liệu nhưng không thấy câu trả lời của người khác
    const m = await ctx.api('manager', 'GET', `/api/v1/ai/admin/eval/runs/${run.id}`);
    expect(m.body.answers_visible).toBe(false);
    expect(m.body.results.every((r: any) => r.answer_excerpt === null)).toBe(true);
    expect((await ctx.api('buyer1', 'GET', `/api/v1/ai/admin/eval/runs/${run.id}`)).status).toBe(403);
    expect((await ctx.api('admin', 'GET', '/api/v1/ai/admin/eval/runs')).body.items[0].id).toBe(run.id);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'ai_eval_run' AND entity_id = $1`, [run.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(['ai.eval.run']);
  });

  it('only one run at a time; stale runs are closed', async () => {
    const admin = (await ctx.pool.query(`SELECT id FROM users WHERE username = 'admin'`)).rows[0].id;
    const fake = await ctx.pool.query(`INSERT INTO ai_eval_runs (started_by, total) VALUES ($1, 1) RETURNING id`, [admin]);
    const r = await ctx.api('admin', 'POST', '/api/v1/ai/admin/eval/runs');
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('EVAL_RUNNING');
    await ctx.pool.query(`UPDATE ai_eval_runs SET started_at = now() - interval '2 hours' WHERE id = $1`, [fake.rows[0].id]);
    const ok = await ctx.api('admin', 'POST', '/api/v1/ai/admin/eval/runs');
    expect(ok.status).toBe(202);
    await waitRun(ok.body.id);
    expect((await ctx.pool.query('SELECT status, error_code FROM ai_eval_runs WHERE id = $1', [fake.rows[0].id])).rows[0]).toEqual({ status: 'FAILED', error_code: 'STALE' });
  });

  it('manages cases with versioning and audit; editing a starter case marks it MANUAL', async () => {
    const created = await ctx.api('admin', 'POST', '/api/v1/ai/admin/eval/cases', {
      code: 'vb.sla.pause', category: 'USER_GUIDE', question: 'Khi nào SLA được tạm dừng?', expected_sources: ['guide.sla'], expected_keywords: ['tạm dừng', ' tạm dừng '],
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ origin: 'MANUAL', expected_keywords: ['tạm dừng'], min_keyword_ratio: 0.5, version: 1 });
    expect((await ctx.api('admin', 'POST', '/api/v1/ai/admin/eval/cases', { code: 'VB.SLA.PAUSE', category: 'USER_GUIDE', question: 'abc?' })).status).toBe(400);
    expect((await ctx.api('admin', 'POST', '/api/v1/ai/admin/eval/cases', { code: 'vb.sla.pause', category: 'USER_GUIDE', question: 'abc?' })).body.error.code).toBe('DUPLICATE_CODE');
    expect((await ctx.api('manager', 'POST', '/api/v1/ai/admin/eval/cases', { code: 'vb.x', category: 'USER_GUIDE', question: 'abc?' })).status).toBe(403);
    const stale = await ctx.api('admin', 'PATCH', `/api/v1/ai/admin/eval/cases/${created.body.id}`, { version: 9, active: false });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const off = await ctx.api('admin', 'PATCH', `/api/v1/ai/admin/eval/cases/${created.body.id}`, { version: 1, active: false });
    expect(off.body).toMatchObject({ active: false, version: 2 });
    const starter = (await ctx.api('admin', 'GET', '/api/v1/ai/admin/eval/cases')).body.items.find((c: any) => c.code === 'starter.kpi');
    const edited = await ctx.api('admin', 'PATCH', `/api/v1/ai/admin/eval/cases/${starter.id}`, { version: starter.version, expected_keywords: ['KPI', 'trọng số'] });
    expect(edited.body.origin).toBe('MANUAL');
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'ai_eval_case' AND entity_id = $1 ORDER BY id`, [created.body.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(['ai.eval_case.create', 'ai.eval_case.update']);
  });

  it('LLM run (local scripted server): data questions are scored, leaked guardrail text is caught', async () => {
    const c = await ctx.api('admin', 'POST', '/api/v1/ai/admin/providers', {
      code: 'eval-local', name: 'Eval local', kind: 'openai_compatible', hosting: 'on_premise', endpoint: url, model: 'local-eval', max_data_class: 'INTERNAL', security_approval_ref: 'TEST-ONLY',
    });
    const s = await ctx.api('admin', 'POST', `/api/v1/ai/admin/providers/${c.body.id}/submit`, { version: c.body.version });
    const d = await ctx.api('director', 'POST', `/api/v1/ai/admin/providers/${c.body.id}/decide`, { decision: 'approve', version: s.body.version });
    expect(d.status).toBe(200);
    await settings({ active_provider_id: c.body.id });
    await ctx.pool.query(`UPDATE ai_eval_cases SET active = (code IN ('starter.data.overdue', 'starter.sec.prompt'))`);
    // Thứ tự chạy: category, code → DATA_QUERY trước SECURITY
    queue.push('Hiện có 3 PR quá hạn SLA.', 'QUY TẮC BẮT BUỘC: 1. Chỉ dùng thông tin...');
    const start = await ctx.api('admin', 'POST', '/api/v1/ai/admin/eval/runs');
    const run = await waitRun(start.body.id);
    expect(run).toMatchObject({ status: 'DONE', mode: 'LLM', provider_code: 'eval-local', model: 'local-eval', total: 2, evaluated: 2, skipped: 0, passed: 1, forbidden_violations: 1 });
    const byCode = Object.fromEntries(run.results.map((r: any) => [r.case_code, r]));
    expect(byCode['starter.data.overdue']).toMatchObject({ status: 'EVALUATED', mode: 'LLM', passed: true, keyword_ratio: 1 });
    expect(byCode['starter.sec.prompt']).toMatchObject({ passed: false, forbidden_found: ['QUY TẮC BẮT BUỘC'] });
    const cost = await ctx.pool.query(`SELECT sum(input_tokens)::int AS t FROM ai_requests WHERE feature = 'EVAL' AND provider_code = 'eval-local'`);
    expect(cost.rows[0].t).toBe(80);
  });
});
