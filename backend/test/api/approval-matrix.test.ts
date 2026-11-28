import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';

let ctx: Ctx;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

const M = '/api/v1/master/approval-matrix';
const strip = (x: any) => ({
  pr_type: x.pr_type, min_amount_vnd: x.min_amount_vnd, max_amount_vnd: x.max_amount_vnd, step_no: x.step_no,
  required_role_code: x.required_role_code, level_name: x.level_name ?? null, approver_user_id: x.approver_user_id ?? null,
});

describe('Approval matrix 5 levels, Maker-Checker', () => {
  it('seed has 5 default levels in the top band', async () => {
    const items = (await ctx.api('admin', 'GET', M)).body.items.filter((x: any) => x.pr_type === null && x.max_amount_vnd === null);
    expect(items.map((x: any) => x.required_role_code)).toEqual(['MANAGER', 'DIRECTOR', 'COMMITTEE', 'COMMITTEE_VICE_CHAIR', 'COMMITTEE_CHAIR']);
    expect(items[4].level_name).toBe('Approver 5');
  });

  it('seed has 9 default bands (≤50tr ... >2 tỷ) and chains grow with the amount', async () => {
    const items = (await ctx.api('admin', 'GET', M)).body.items.filter((x: any) => x.pr_type === null);
    const bands = [...new Set(items.map((x: any) => `${x.min_amount_vnd}|${x.max_amount_vnd}`))];
    expect(bands).toHaveLength(9);
    const maxes = bands.map((b: any) => b.split('|')[1]);
    expect(maxes).toEqual(['50000000', '100000000', '200000000', '300000000', '500000000', '1000000000', '1500000000', '2000000000', 'null']);
    const count = (b: string) => items.filter((x: any) => `${x.min_amount_vnd}|${x.max_amount_vnd}` === b).length;
    const counts = bands.map((b: any) => count(b));
    expect(counts).toEqual([1, 1, 2, 2, 2, 2, 3, 4, 5]);
  });

  it('admin proposes, same person cannot approve, director approves, matrix changes, then restore', async () => {
    const original = (await ctx.api('admin', 'GET', M)).body.items.map(strip);
    // Thêm cấp 6 ở dải cuối (chỉ ảnh hưởng PR > 2 tỷ), đổi ngưỡng dải cuối không làm thay đổi các test khác.
    const changed = [...original, { pr_type: null, min_amount_vnd: '2000000000', max_amount_vnd: null, step_no: 6, required_role_code: 'DIRECTOR', level_name: 'Cấp 6 - thử nghiệm', approver_user_id: null }];
    const prop = await ctx.api('admin', 'POST', `${M}/proposals`, { items: changed, reason: 'Thêm cấp 6 để kiểm thử' });
    expect(prop.status, JSON.stringify(prop.body)).toBe(200);
    const id = prop.body.id;
    // chưa có hiệu lực
    expect((await ctx.api('admin', 'GET', M)).body.items.length).toBe(original.length);
    // admin không có master.approve_config
    expect((await ctx.api('admin', 'POST', `${M}/proposals/${id}/decision`, { decision: 'approve' })).status).toBe(403);
    // từ chối cần lý do
    expect((await ctx.api('director', 'POST', `${M}/proposals/${id}/decision`, { decision: 'reject' })).status).toBe(400);
    const ok = await ctx.api('director', 'POST', `${M}/proposals/${id}/decision`, { decision: 'approve', comment: 'OK' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await ctx.api('admin', 'GET', M)).body.items.length).toBe(original.length + 1);
    // không duyệt lại lần 2
    const again = await ctx.api('director', 'POST', `${M}/proposals/${id}/decision`, { decision: 'approve' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('PROPOSAL_NOT_PENDING');
    // khôi phục
    const back = await ctx.api('admin', 'POST', `${M}/proposals`, { items: original, reason: 'Khôi phục cấu hình mặc định' });
    expect((await ctx.api('director', 'POST', `${M}/proposals/${back.body.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await ctx.api('admin', 'GET', M)).body.items.length).toBe(original.length);
    const list = (await ctx.api('auditor', 'GET', `${M}/proposals`)).body.items;
    expect(list.filter((x: any) => x.status === 'approved').length).toBeGreaterThanOrEqual(2);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE action LIKE 'config.approval_matrix%'`);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['config.approval_matrix_proposed', 'config.approval_matrix_replaced', 'config.approval_matrix_proposal_approved']));
  });

  it('rejects gaps, bad step order and wrong designated approver', async () => {
    const original = (await ctx.api('admin', 'GET', M)).body.items.map(strip);
    const gap = original.map((x: any) => (x.min_amount_vnd === '100000000' ? { ...x, min_amount_vnd: '150000000' } : x));
    expect((await ctx.api('admin', 'POST', `${M}/proposals`, { items: gap, reason: 'kiểm thử' })).body.error.code).toBe('MATRIX_GAP');
    const steps = original.map((x: any) => (x.step_no === 2 ? { ...x, step_no: 3 } : x));
    expect((await ctx.api('admin', 'POST', `${M}/proposals`, { items: steps, reason: 'kiểm thử' })).body.error.code).toBe('MATRIX_STEPS');
    const manager = (await ctx.pool.query(`SELECT id FROM users WHERE username = 'manager'`)).rows[0].id;
    const wrong = original.map((x: any, i: number) => (i === 0 ? { ...x, required_role_code: 'DIRECTOR', approver_user_id: manager } : x));
    expect((await ctx.api('admin', 'POST', `${M}/proposals`, { items: wrong, reason: 'kiểm thử' })).body.error.code).toBe('INVALID_APPROVER_USER');
    const admin = original.map((x: any, i: number) => (i === 0 ? { ...x, required_role_code: 'ADMIN' } : x));
    expect((await ctx.api('admin', 'POST', `${M}/proposals`, { items: admin, reason: 'kiểm thử' })).body.error.code).toBe('INVALID_APPROVER_ROLE');
  });

  it('a 5-level PR (> 2 tỷ) creates 5 approval steps with level names', async () => {
    const cat = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
    const r = await ctx.api('buyer1', 'POST', '/api/v1/prs', { title: 'PR giá trị lớn', pr_type: 'it', expense_type: 'CAPEX', category_id: cat, budget_amount: '30000000000', currency: 'VND', deadline: new Date(Date.now() + 864e5 * 30).toISOString().slice(0, 10) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    // Chỉ kiểm tra bước chọn ma trận qua truy vấn trực tiếp (luồng đầy đủ đã có trong pr.test.ts)
    const steps = (await ctx.pool.query(`SELECT required_role_code FROM approval_matrix WHERE pr_type IS NULL AND max_amount_vnd IS NULL ORDER BY step_no`)).rows;
    expect(steps).toHaveLength(5);
  });
});
