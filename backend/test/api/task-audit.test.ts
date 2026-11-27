import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

let ctx: Ctx;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

const T = '/api/v1/tasks';

describe('Tasks: assignment, daily updates and rules', () => {
  it('Team Lead assigns to own team only', async () => {
    const ok = await ctx.api('lead.it', 'POST', T, { title: 'Tổng hợp báo giá', assignee_id: await ctx.userId('buyer1'), deadline: isoDate(5) });
    expect(ok.status).toBe(201);
    expect(ok.body.code).toMatch(/^TSK-\d{4}-\d{4}$/);
    expect(ok.body.assigned_by_name).toBe('Lê Minh Cường');
    const out = await ctx.api('lead.it', 'POST', T, { title: 'Ngoài phạm vi', assignee_id: await ctx.userId('buyer3') });
    expect(out.status).toBe(403);
    expect(out.body.error.code).toBe('ASSIGN_OUT_OF_SCOPE');
  });

  it('Purchaser updates progress/status/completion but cannot reassign or move the deadline', async () => {
    const t = (await ctx.api('lead.it', 'POST', T, { title: 'Gửi RFQ', assignee_id: await ctx.userId('buyer1'), deadline: isoDate(3) })).body;
    let r = await ctx.api('buyer1', 'PATCH', `${T}/${t.id}`, { version: t.version, status: 'in_progress', progress: 40 });
    expect(r.status).toBe(200);
    expect(r.body.progress).toBe(40);
    const v = r.body.version;
    expect((await ctx.api('buyer1', 'PATCH', `${T}/${t.id}`, { version: v, assignee_id: await ctx.userId('buyer2') })).status).toBe(403);
    expect((await ctx.api('buyer1', 'PATCH', `${T}/${t.id}`, { version: v, deadline: isoDate(10), deadline_change_reason: 'Xin gia hạn' })).status).toBe(403);
    expect((await ctx.api('buyer1', 'PATCH', `${T}/${t.id}`, { version: v, status: 'done', completed_date: isoDate(2) })).body.error.code).toBe('INVALID_COMPLETED_DATE');
    r = await ctx.api('buyer1', 'PATCH', `${T}/${t.id}`, { version: v, status: 'done' });
    expect(r.status).toBe(200);
    expect(r.body.progress).toBe(100);
    expect(r.body.completed_date).toBe(isoDate(0));
  });

  it('deadline change by Team Lead requires a reason and is recorded', async () => {
    const t = (await ctx.api('lead.it', 'POST', T, { title: 'Theo dõi giao hàng', assignee_id: await ctx.userId('buyer2'), deadline: isoDate(3) })).body;
    expect((await ctx.api('lead.it', 'PATCH', `${T}/${t.id}`, { version: t.version, deadline: isoDate(7) })).status).toBe(400);
    const r = await ctx.api('lead.it', 'PATCH', `${T}/${t.id}`, { version: t.version, deadline: isoDate(7), deadline_change_reason: 'Nhà cung cấp giao trễ' });
    expect(r.status).toBe(200);
    expect(r.body.deadline_changes[0].new_deadline).toBe(isoDate(7));
  });

  it('subtasks: one level deep, parent cannot close while subtasks are open', async () => {
    const parent = (await ctx.api('lead.it', 'POST', T, { title: 'Chuẩn bị hồ sơ Hội đồng', assignee_id: await ctx.userId('buyer1') })).body;
    const sub = await ctx.api('lead.it', 'POST', T, { title: 'Soạn tờ trình', parent_task_id: parent.id, assignee_id: await ctx.userId('buyer1') });
    expect(sub.status).toBe(201);
    expect((await ctx.api('lead.it', 'POST', T, { title: 'Cấp 3', parent_task_id: sub.body.id })).status).toBe(400);
    const close = await ctx.api('buyer1', 'PATCH', `${T}/${parent.id}`, { version: parent.version, status: 'done' });
    expect(close.status).toBe(409);
    expect(close.body.error.code).toBe('SUBTASKS_OPEN');
    const detail = await ctx.api('buyer1', 'GET', `${T}/${parent.id}`);
    expect(detail.body.subtasks).toHaveLength(1);
  });

  it('checklist and comments', async () => {
    const t = (await ctx.api('lead.it', 'POST', T, { title: 'Checklist', assignee_id: await ctx.userId('buyer1') })).body;
    const item = await ctx.api('buyer1', 'POST', `${T}/${t.id}/checklist`, { content: 'Kiểm tra MST nhà cung cấp' });
    expect(item.status).toBe(201);
    const tick = await ctx.api('buyer1', 'PATCH', `${T}/${t.id}/checklist/${item.body.id}`, { is_done: true });
    expect(tick.body.is_done).toBe(true);
    const c = await ctx.api('buyer1', 'POST', `${T}/${t.id}/comments`, { body: '<script>alert(1)</script> đã gửi' });
    expect(c.status).toBe(201);
    const d = await ctx.api('lead.it', 'GET', `${T}/${t.id}`);
    expect(d.body.checklist_done).toBe(1);
    expect(d.body.comments[0].body).toBe('<script>alert(1)</script> đã gửi'); // lưu nguyên văn, client hiển thị dạng text
  });

  it('IDOR: other team cannot read or edit the task', async () => {
    const t = (await ctx.api('lead.it', 'POST', T, { title: 'Bí mật nhóm IT', assignee_id: await ctx.userId('buyer1') })).body;
    expect((await ctx.api('buyer3', 'GET', `${T}/${t.id}`)).status).toBe(404);
    expect((await ctx.api('lead.gen', 'PATCH', `${T}/${t.id}`, { version: t.version, progress: 1 })).status).toBe(404);
    expect((await ctx.api('manager', 'GET', `${T}/${t.id}`)).status).toBe(200);
  });

  it('lists my tasks and overdue tasks', async () => {
    const mine = await ctx.api('buyer1', 'GET', `${T}?mine=true`);
    const id = await ctx.userId('buyer1');
    expect(mine.body.items.every((x: any) => x.assignee_id === id || x.backup_assignee_id === id)).toBe(true);
    const overdue = await ctx.api('manager', 'GET', `${T}?overdue=true`);
    expect(overdue.body.items.every((x: any) => x.is_overdue)).toBe(true);
  });
});

describe('Audit trail (tamper-evident)', () => {
  it('records before/after for business changes', async () => {
    const pr = (await ctx.api('buyer1', 'GET', '/api/v1/prs?status=RFQ&page_size=1')).body.items[0];
    await ctx.api('buyer1', 'PATCH', `/api/v1/prs/${pr.id}`, { version: pr.version, delay_reason: 'Chờ báo giá', delay_responsibility: 'vendor' });
    const logs = await ctx.api('auditor', 'GET', `/api/v1/audit-logs?entity=pr&entity_id=${pr.id}`);
    expect(logs.status).toBe(200);
    const upd = logs.body.items.find((x: any) => x.action === 'pr.updated');
    expect(upd.actor_username).toBe('buyer1');
    expect(upd.after_data.delay_responsibility).toBe('vendor');
    expect(upd.before_data).toHaveProperty('delay_responsibility');
  });

  it('blocks UPDATE/DELETE/TRUNCATE on audit_logs at the database level', async () => {
    await expect(ctx.pool.query(`UPDATE audit_logs SET action = 'x' WHERE id = (SELECT min(id) FROM audit_logs)`)).rejects.toThrow(/append-only/);
    await expect(ctx.pool.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
    await expect(ctx.pool.query('TRUNCATE audit_logs')).rejects.toThrow(/append-only/);
  });

  it('verifies the hash chain and detects tampering', async () => {
    const ok = await ctx.api('auditor', 'GET', '/api/v1/audit-logs/verify');
    expect(ok.body.valid).toBe(true);
    expect(ok.body.checked).toBeGreaterThan(10);
    // Mô phỏng DBA tắt trigger để sửa trái phép -> chuỗi hash phát hiện
    const c = await ctx.pool.connect();
    try {
      const target = (await c.query('SELECT id, action FROM audit_logs ORDER BY id LIMIT 1 OFFSET 3')).rows[0];
      await c.query('ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update');
      await c.query(`UPDATE audit_logs SET action = 'forged' WHERE id = $1`, [target.id]);
      const bad = await ctx.api('auditor', 'GET', '/api/v1/audit-logs/verify');
      expect(bad.body.valid).toBe(false);
      expect(bad.body.brokenAtId).toBe(String(target.id));
      await c.query(`UPDATE audit_logs SET action = $2 WHERE id = $1`, [target.id, target.action]);
      await c.query('ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_no_update');
    } finally {
      c.release();
    }
    expect((await ctx.api('auditor', 'GET', '/api/v1/audit-logs/verify')).body.valid).toBe(true);
  });

  it('only users with audit.read can read the audit log', async () => {
    expect((await ctx.api('buyer1', 'GET', '/api/v1/audit-logs')).status).toBe(403);
    expect((await ctx.api('manager', 'GET', '/api/v1/audit-logs')).status).toBe(403);
    expect((await ctx.api('director', 'GET', '/api/v1/audit-logs')).status).toBe(200);
  });
});

describe('Master data & health', () => {
  it('serves master data for dropdowns', async () => {
    const r = await ctx.api('buyer1', 'GET', '/api/v1/master/all');
    expect(r.status).toBe(200);
    expect(r.body.currencies.map((c: any) => c.code)).toContain('USD');
    expect(r.body.categories.length).toBeGreaterThanOrEqual(10);
    expect(r.body.enums.priorities).toEqual(['low', 'normal', 'high', 'critical']);
  });

  it('only Admin (master.manage) can change the approval matrix, with range validation', async () => {
    const cur = (await ctx.api('admin', 'GET', '/api/v1/master/approval-matrix')).body.items;
    const items = cur.map((x: any) => ({ pr_type: x.pr_type, min_amount_vnd: x.min_amount_vnd, max_amount_vnd: x.max_amount_vnd, step_no: x.step_no, required_role_code: x.required_role_code }));
    expect((await ctx.api('manager', 'PUT', '/api/v1/master/approval-matrix', { items })).status).toBe(403);
    const bad = await ctx.api('admin', 'PUT', '/api/v1/master/approval-matrix', { items: [{ pr_type: null, min_amount_vnd: '100', max_amount_vnd: '50', step_no: 1, required_role_code: 'MANAGER' }] });
    expect(bad.status).toBe(400);
    expect((await ctx.api('admin', 'PUT', '/api/v1/master/approval-matrix', { items })).status).toBe(200);
  });

  it('health and readiness', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/health' })).json().status).toBe('ok');
    expect((await ctx.app.inject({ method: 'GET', url: '/ready' })).json().status).toBe('ready');
  });
});
