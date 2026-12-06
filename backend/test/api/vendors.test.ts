import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scorecardTotal } from '../../src/modules/vendors/routes.js';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';

let ctx: Ctx;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });
const V = '/api/v1/vendors';

describe('Scorecard weights', () => {
  it('computes a 100-point weighted total', () => {
    expect(scorecardTotal({ quality: 5, delivery: 5, price: 5, service: 5, compliance: 5 })).toBe(100);
    expect(scorecardTotal({ quality: 1, delivery: 1, price: 1, service: 1, compliance: 1 })).toBe(20);
    expect(scorecardTotal({ quality: 4, delivery: 3, price: 5, service: 2, compliance: 4 })).toBe(24 + 15 + 20 + 6 + 8);
  });
});

describe('Vendors API', () => {
  it('lists and searches; reading needs vendor.read', async () => {
    const all = await ctx.api('buyer1', 'GET', V);
    expect(all.status).toBe(200);
    expect(all.body.total).toBeGreaterThan(0);
    const q = await ctx.api('buyer1', 'GET', `${V}?q=NCC-00001`);
    expect(q.body.items.map((x: any) => x.code)).toContain('NCC-00001');
    expect((await ctx.api('admin', 'GET', V)).status).toBe(403);
  });

  it('creates a vendor with auto code, rejects duplicate tax code and bad tax format, requires vendor.manage', async () => {
    const body = { name: 'Công ty TNHH Kiểm Thử', tax_code: '0312345678', vendor_type: 'SI', email: 'a@vendor.test' };
    expect((await ctx.api('buyer1', 'POST', V, body)).status).toBe(403);
    const r = await ctx.api('proc.admin', 'POST', V, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.code).toMatch(/^NCC-\d{5}$/);
    const dup = await ctx.api('proc.admin', 'POST', V, { ...body, name: 'Công ty khác' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_TAX_CODE');
    expect((await ctx.api('proc.admin', 'POST', V, { name: 'Sai MST', tax_code: '123' })).status).toBe(400);
  });

  it('status change needs a reason and approval (MN-6b); blacklisted vendors are blocked from contracts', async () => {
    const v = (await ctx.api('proc.admin', 'POST', V, { name: 'NCC sẽ bị cấm', tax_code: '0399999901' })).body;
    // Không đổi trực tiếp bằng PATCH nữa
    const direct = await ctx.api('proc.admin', 'PATCH', `${V}/${v.id}`, { status: 'BLACKLISTED', status_reason: 'Vi phạm tiến độ nhiều lần' });
    expect(direct.body.error.code).toBe('STATUS_APPROVAL_REQUIRED');
    const rq = await ctx.api('proc.admin', 'POST', `${V}/${v.id}/status-requests`, { to_status: 'BLACKLISTED', reason: 'Vi phạm tiến độ nhiều lần' });
    expect(rq.status, JSON.stringify(rq.body)).toBe(201);
    const ok = await ctx.api('manager', 'POST', `${V}/status-requests/${rq.body.id}/decision`, { decision: 'APPROVE' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body.status).toBe('BLACKLISTED');
    const ct = await ctx.api('buyer1', 'POST', '/api/v1/contracts', { doc_type: 'PO', title: 'PO NCC bị cấm', vendor_id: v.id, lines: [] });
    expect(ct.status).toBeGreaterThanOrEqual(400);
    const audit = await ctx.pool.query(`SELECT 1 FROM audit_logs WHERE action = 'vendor.status_changed' AND entity_id = $1`, [v.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('records due diligence and scorecards, computes total and average, blocks duplicate period', async () => {
    const vr = await ctx.api('proc.admin', 'POST', V, { name: 'NCC chấm điểm', tax_code: '0399999902' }); const v = vr.body;
    expect((await ctx.api('buyer1', 'POST', `${V}/${v.id}/due-diligence`, { check_type: 'LEGAL', result: 'PASS' })).status).toBe(403);
    const dd = await ctx.api('proc.admin', 'POST', `${V}/${v.id}/due-diligence`, { check_type: 'LEGAL', result: 'CONDITIONAL', valid_until: '2027-06-30', notes: 'Thiếu giấy phép bổ sung' });
    expect(dd.status, JSON.stringify(dd.body)).toBe(201);
    expect((await ctx.api('proc.admin', 'POST', `${V}/${v.id}/due-diligence`, { check_type: 'NOPE', result: 'PASS' })).status).toBe(400);

    const s1 = await ctx.api('proc.admin', 'POST', `${V}/${v.id}/scorecards`, { period: '2026-Q3', quality: 4, delivery: 3, price: 5, service: 2, compliance: 4 });
    expect(s1.status, JSON.stringify(s1.body)).toBe(201);
    expect(Number(s1.body.total_score)).toBe(73);
    expect((await ctx.api('proc.admin', 'POST', `${V}/${v.id}/scorecards`, { period: '2026-Q3', quality: 1, delivery: 1, price: 1, service: 1, compliance: 1 })).status).toBe(409);
    expect((await ctx.api('proc.admin', 'POST', `${V}/${v.id}/scorecards`, { period: '2026-Q9', quality: 1, delivery: 1, price: 1, service: 1, compliance: 1 })).status).toBe(400);
    expect((await ctx.api('proc.admin', 'POST', `${V}/${v.id}/scorecards`, { period: '2026-Q4', quality: 6, delivery: 1, price: 1, service: 1, compliance: 1 })).status).toBe(400);
    await ctx.api('proc.admin', 'POST', `${V}/${v.id}/scorecards`, { period: '2026-Q4', quality: 5, delivery: 5, price: 5, service: 5, compliance: 5 });

    const d = (await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body;
    expect(d.due_diligence).toHaveLength(1);
    expect(d.scorecards.map((x: any) => x.period)).toEqual(['2026-Q4', '2026-Q3']);
    expect(d.average_score).toBe(86.5);
    expect((await ctx.api('buyer1', 'GET', `${V}/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
  });
});
