import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

let ctx: Ctx;
let catHw: string;
let vendors: string[] = [];
let blacklisted: string;
beforeAll(async () => {
  ctx = await createCtx();
  catHw = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  vendors = (await ctx.pool.query(`SELECT id FROM vendors WHERE status = 'ACTIVE' ORDER BY code LIMIT 3`)).rows.map((r) => r.id);
  blacklisted = (await ctx.pool.query(`SELECT id FROM vendors WHERE status = 'BLACKLISTED' LIMIT 1`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

const R = '/api/v1/rfqs';
async function newPr(user = 'buyer1') {
  const pr = (await ctx.api(user, 'POST', '/api/v1/prs', {
    title: 'Mua thiết bị cho RFQ', pr_type: 'it', expense_type: 'CAPEX', category_id: catHw, budget_amount: '500000000', currency: 'VND',
    deadline: isoDate(30), pic_id: await ctx.userId(user),
  })).body;
  const withLines = (await ctx.api(user, 'POST', `/api/v1/prs/${pr.id}/lines`, { item_name: 'Máy chủ', quantity: '2', est_unit_price: '100000000' })).body;
  const two = (await ctx.api(user, 'POST', `/api/v1/prs/${pr.id}/lines`, { item_name: 'Switch', quantity: '4', est_unit_price: '20000000' })).body;
  return two.lines ? two : withLines;
}
const quote = (user: string, rfq: any, vendor: string, prices: string[], extra: Record<string, unknown> = {}) =>
  ctx.api(user, 'POST', `${R}/${rfq.id}/quotes`, { vendor_id: vendor, vat_rate: '10', lines: rfq.items.map((it: any, i: number) => ({ rfq_item_id: it.id, unit_price: prices[i] })), ...extra });

describe('RFQ flow', () => {
  it('creates from PR lines, invites only active vendors, issues, records quotes and compares', async () => {
    const pr = await newPr();
    const created = await ctx.api('buyer1', 'POST', R, { pr_id: pr.id, title: 'RFQ thiết bị hạ tầng', vendor_ids: [vendors[0]] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.code).toMatch(/^RFQ-\d{4}-\d{4}$/);
    let rfq = (await ctx.api('buyer1', 'GET', `${R}/${created.body.id}`)).body;
    expect(rfq.items).toHaveLength(2);
    expect(rfq.items.map((i: any) => i.description)).toEqual(['Máy chủ', 'Switch']);

    expect((await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/invitations`, { vendor_id: blacklisted })).body.error.code).toBe('VENDOR_NOT_ACTIVE');
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/invitations`, { vendor_id: vendors[0] })).body.error.code).toBe('ALREADY_INVITED');
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/invitations`, { vendor_id: vendors[1] })).status).toBe(201);
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/invitations`, { vendor_id: vendors[2] })).status).toBe(201);

    // chưa phát hành thì chưa nhận báo giá
    rfq = (await ctx.api('buyer1', 'GET', `${R}/${rfq.id}`)).body;
    expect((await quote('buyer1', rfq, vendors[0], ['100', '10'])).body.error.code).toBe('RFQ_NOT_ISSUED');
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/issue`)).status).toBe(200);

    const q1 = await quote('buyer1', rfq, vendors[0], ['100000000', '20000000']);
    expect(q1.status, JSON.stringify(q1.body)).toBe(201);
    expect((await quote('buyer1', rfq, vendors[0], ['1', '1'])).body.error.code).toBe('QUOTE_EXISTS');
    expect((await quote('buyer1', rfq, blacklisted, ['1', '1'])).body.error.code).toBe('VENDOR_NOT_ACTIVE');
    const partial = await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/quotes`, { vendor_id: vendors[1], lines: [{ rfq_item_id: rfq.items[0].id, unit_price: '1' }] });
    expect(partial.body.error.code).toBe('QUOTE_INCOMPLETE');
    await quote('buyer1', rfq, vendors[1], ['95000000', '22000000']);
    const cmp = (await quote('buyer1', rfq, vendors[2], ['110000000', '18000000'], { vat_rate: '8' })).body;

    // NCC 1: 100tr*2 + 20tr*4 = 280tr, VAT 10% = 28tr, tổng 308tr. NCC 2: 278tr + 10% = 305,8tr. NCC 3: 292tr + 8% = 315,36tr
    const a = cmp.quotes.find((q: any) => q.vendor_id === vendors[0]);
    expect(a.amount_before_vat).toBe('280000000.00');
    expect(a.total_amount).toBe('308000000.00');
    const b = cmp.quotes.find((q: any) => q.vendor_id === vendors[1]);
    expect(b.total_amount).toBe('305800000.00');
    const c3 = cmp.quotes.find((q: any) => q.vendor_id === vendors[2]);
    expect(c3.total_amount).toBe('315360000.00');
    expect(cmp.lowest_vendor_id).toBe(vendors[1]);
    expect(cmp.quotes.map((q: any) => q.rank)).toEqual([1, 2, 3]);
    expect(cmp.fewer_than_three).toBe(false);
    // dòng thấp nhất theo từng hạng mục
    expect(cmp.items[0].prices.find((x: any) => x.is_lowest).vendor_id).toBe(vendors[1]);
    expect(cmp.items[1].prices.find((x: any) => x.is_lowest).vendor_id).toBe(vendors[2]);

    // scope: người khác không thấy (404)
    expect((await ctx.api('buyer2', 'GET', `${R}/${rfq.id}`)).status).toBe(404);
    expect((await ctx.api('buyer1', 'GET', `${R}?pr_id=${pr.id}`)).body.items).toHaveLength(1);
    expect((await ctx.api('buyer2', 'GET', `${R}?pr_id=${pr.id}`)).body.items).toHaveLength(0);
  });

  it('close, award by a different person with reason rules, TTMS draft', async () => {
    const pr = await newPr();
    const rfq0 = (await ctx.api('buyer1', 'POST', R, { pr_id: pr.id, title: 'RFQ chọn NCC', vendor_ids: vendors })).body;
    let rfq = (await ctx.api('buyer1', 'GET', `${R}/${rfq0.id}`)).body;
    await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/issue`);
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/close`)).body.error.code).toBe('NO_QUOTES');
    await quote('buyer1', rfq, vendors[0], ['100000000', '20000000']);
    await quote('buyer1', rfq, vendors[1], ['95000000', '22000000']);
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/close`)).status).toBe(200);
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfq.id}/award`, { vendor_id: vendors[1] })).status).toBe(403); // thiếu rfq.award
    // chỉ có 2 báo giá: cần lý do kể cả khi chọn giá thấp nhất
    const noReason = await ctx.api('manager', 'POST', `${R}/${rfq.id}/award`, { vendor_id: vendors[1] });
    expect(noReason.status).toBe(422);
    expect(noReason.body.error.code).toBe('AWARD_REASON_REQUIRED');
    expect((await ctx.api('manager', 'POST', `${R}/${rfq.id}/award`, { vendor_id: vendors[2], reason: 'Có báo giá nhưng NCC này không báo' })).body.error.code).toBe('NO_QUOTE_FOR_VENDOR');
    const ok = await ctx.api('manager', 'POST', `${R}/${rfq.id}/award`, { vendor_id: vendors[0], reason: 'Giao hàng nhanh hơn, đã được Giám đốc đồng ý' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    rfq = (await ctx.api('manager', 'GET', `${R}/${rfq.id}`)).body;
    expect(rfq.status).toBe('AWARDED');
    expect((await ctx.api('manager', 'POST', `${R}/${rfq.id}/cancel`, { reason: 'Không được hủy' })).body.error.code).toBe('RFQ_FINAL');

    const draft = await ctx.api('buyer1', 'GET', `${R}/${rfq.id}/ttms-draft`);
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body.lines).toHaveLength(2);
    expect(draft.body.lines[0]).toMatchObject({ vendor_id: vendors[0], quantity: '2.000', unit_price: '100000000.00', vat_rate: '10.000' });
    const ttms = await ctx.api('buyer1', 'POST', '/api/v1/ttms', { title: draft.body.title, lines: draft.body.lines.map((l: any) => ({ ...l, quantity: String(Number(l.quantity)) })) });
    expect(ttms.status, JSON.stringify(ttms.body)).toBe(201);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'rfq' AND entity_id = $1`, [rfq.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['rfq.created', 'rfq.issued', 'rfq.quote_recorded', 'rfq.closed', 'rfq.awarded']));
  });

  it('creator cannot award own RFQ (SoD); lowest price with 3 quotes needs no reason', async () => {
    const pr = await newPr('manager');
    const rfq0 = (await ctx.api('manager', 'POST', R, { pr_id: pr.id, title: 'RFQ của Trưởng phòng', vendor_ids: vendors })).body;
    const rfq = (await ctx.api('manager', 'GET', `${R}/${rfq0.id}`)).body;
    await ctx.api('manager', 'POST', `${R}/${rfq.id}/issue`);
    await quote('manager', rfq, vendors[0], ['3000', '3000']);
    await quote('manager', rfq, vendors[1], ['2000', '2000']);
    await quote('manager', rfq, vendors[2], ['2500', '2500']);
    await ctx.api('manager', 'POST', `${R}/${rfq.id}/close`);
    const own = await ctx.api('manager', 'POST', `${R}/${rfq.id}/award`, { vendor_id: vendors[1] });
    expect(own.status).toBe(403);
    expect(own.body.error.code).toBe('SOD_VIOLATION');
    const dir = await ctx.api('director', 'POST', `${R}/${rfq.id}/award`, { vendor_id: vendors[1] });
    expect(dir.status, JSON.stringify(dir.body)).toBe(200);
  });

  it('draft RFQ cannot be issued without vendors; cancel needs a reason; PR-level RFQ creates a single package item', async () => {
    const pr = (await ctx.api('buyer1', 'POST', '/api/v1/prs', { title: 'Gói dịch vụ', pr_type: 'services', expense_type: 'OPEX', category_id: catHw, budget_amount: '90000000', currency: 'VND', deadline: isoDate(30), pic_id: await ctx.userId('buyer1') })).body;
    const r = (await ctx.api('buyer1', 'POST', R, { pr_id: pr.id, kind: 'RFP', title: 'RFP dịch vụ trọn gói' })).body;
    const d = (await ctx.api('buyer1', 'GET', `${R}/${r.id}`)).body;
    expect(d.items).toHaveLength(1);
    expect(d.items[0].description).toBe('RFP dịch vụ trọn gói');
    expect((await ctx.api('buyer1', 'POST', `${R}/${r.id}/issue`)).body.error.code).toBe('NO_VENDOR_INVITED');
    expect((await ctx.api('buyer1', 'POST', `${R}/${r.id}/cancel`, { reason: 'x' })).status).toBe(400);
    expect((await ctx.api('buyer1', 'POST', `${R}/${r.id}/cancel`, { reason: 'Đơn vị rút yêu cầu' })).status).toBe(200);
    expect((await ctx.api('admin', 'GET', R)).status).toBe(403);
    expect((await ctx.api('auditor', 'GET', R)).status).toBe(200);
  });
});
