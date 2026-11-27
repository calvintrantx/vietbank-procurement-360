import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

let ctx: Ctx; let cat: string; let vendor: string;
const M = '/api/v1/master';
const PR = '/api/v1/prs';
const T = '/api/v1/ttms';

beforeAll(async () => {
  ctx = await createCtx();
  cat = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  vendor = (await ctx.pool.query(`SELECT id FROM vendors WHERE code = 'NCC-00001'`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

const mkPr = async (package_type: string | null, budget = '500000000') => {
  const r = await ctx.api('buyer1', 'POST', PR, {
    title: 'PR theo loại gói', pr_type: 'it', expense_type: 'CAPEX', category_id: cat, budget_amount: budget, currency: 'VND',
    deadline: isoDate(30), pic_id: await ctx.userId('buyer1'), ...(package_type ? { package_type } : {}),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const ttms = (lines: any[]) => ctx.api('buyer1', 'POST', T, { title: 'TTMS theo loại gói', lines });

describe('Package types (configurable)', () => {
  it('ships defaults, lists them for everyone with master.read and lets only master.manage change them', async () => {
    const all = await ctx.api('buyer1', 'GET', `${M}/all`);
    const codes = all.body.package_types.map((x: any) => x.code);
    expect(codes).toEqual(expect.arrayContaining(['GOODS_ITEMIZED', 'INFRA_PACKAGE', 'CONSULTING_PACKAGE', 'SERVICE_PACKAGE', 'PROJECT_PACKAGE', 'EVENT_PACKAGE', 'SOLUTION_PACKAGE', 'CONSTRUCTION_PACKAGE', 'RENOVATION_PACKAGE', 'OPENING_PACKAGE']));
    expect(all.body.package_types.find((x: any) => x.code === 'PROJECT_PACKAGE').pricing_mode).toBe('MIXED');
    expect((await ctx.api('buyer1', 'POST', `${M}/package-types`, { code: 'GIFT_SET', name_vi: 'Quà tặng', name_en: 'Gifts', pricing_mode: 'ITEMIZED' })).status).toBe(403);
    const created = await ctx.api('admin', 'POST', `${M}/package-types`, { code: 'GIFT_SET', name_vi: 'Gói mua sắm Quà tặng, lịch', name_en: 'Gifts and calendars package', pricing_mode: 'ITEMIZED', sort_order: 9 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await ctx.api('admin', 'POST', `${M}/package-types`, { code: 'GIFT_SET', name_vi: 'Quà tặng', name_en: 'Gifts', pricing_mode: 'ITEMIZED' })).status).toBe(409);
    expect((await ctx.api('admin', 'POST', `${M}/package-types`, { code: 'bad code', name_vi: 'Sai', name_en: 'Bad', pricing_mode: 'ITEMIZED' })).status).toBe(400);
    const renamed = await ctx.api('admin', 'PATCH', `${M}/package-types/GIFT_SET`, { name_vi: 'Quà tặng và lịch' });
    expect(renamed.body.name_vi).toBe('Quà tặng và lịch');
    const audit = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE entity = 'package_types' AND entity_id = 'GIFT_SET'`);
    expect(audit.rows[0].n).toBe(2);
  });

  it('stores the package type on the PR, rejects unknown / inactive types and lets children inherit it', async () => {
    const bad = await ctx.api('buyer1', 'POST', PR, { title: 'PR loại gói sai', pr_type: 'it', expense_type: 'CAPEX', category_id: cat, budget_amount: '1000', currency: 'VND', package_type: 'NOPE' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_PACKAGE_TYPE');
    const pr = await mkPr('GOODS_ITEMIZED');
    expect(pr.package_type).toBe('GOODS_ITEMIZED');
    const list = await ctx.api('buyer1', 'GET', `${PR}?package_type=GOODS_ITEMIZED&page_size=100`);
    expect(list.body.items.map((x: any) => x.id)).toContain(pr.id);
    const other = await ctx.api('buyer1', 'GET', `${PR}?package_type=INFRA_PACKAGE&page_size=100`);
    expect(other.body.items.map((x: any) => x.id)).not.toContain(pr.id);
    const line = await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/lines`, { item_name: 'PC', quantity: '10', est_unit_price: '20000000' });
    expect(line.status).toBe(201);
    const lineId = (await ctx.api('buyer1', 'GET', `${PR}/${pr.id}`)).body.lines[0].id;
    const child = await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/children`, { title: 'PR con gói', budget_amount: '100000000', lines: [{ source_line_id: lineId, quantity: '5' }] });
    expect(child.status, JSON.stringify(child.body)).toBe(201);
    expect((await ctx.pool.query('SELECT package_type FROM purchase_requests WHERE id = $1', [child.body.id])).rows[0].package_type).toBe('GOODS_ITEMIZED');
    await ctx.api('admin', 'PATCH', `${M}/package-types/GIFT_SET`, { is_active: false });
    const inactive = await ctx.api('buyer1', 'POST', PR, { title: 'PR loại gói ngừng dùng', pr_type: 'it', expense_type: 'CAPEX', category_id: cat, budget_amount: '1000', currency: 'VND', package_type: 'GIFT_SET' });
    expect(inactive.body.error.code).toBe('INVALID_PACKAGE_TYPE');
  });

  it('keeps the pricing mode fixed while PRs use the type', async () => {
    await mkPr('INFRA_PACKAGE');
    const r = await ctx.api('admin', 'PATCH', `${M}/package-types/INFRA_PACKAGE`, { pricing_mode: 'ITEMIZED' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PACKAGE_TYPE_IN_USE');
  });

  it('TTMS: itemised PRs need their lines, lump-sum PRs use the PR budget, project packages allow both', async () => {
    const itemised = await mkPr('GOODS_ITEMIZED');
    const r1 = await ttms([{ pr_id: itemised.id, vendor_id: vendor, quantity: '1', unit_price: '1000000' }]);
    expect(r1.status).toBe(409);
    expect(r1.body.error.code).toBe('PACKAGE_REQUIRES_ITEMS');

    const infra = await mkPr('INFRA_PACKAGE', '800000000');
    const r2 = await ttms([{ pr_id: infra.id, vendor_id: vendor, quantity: '1', unit_price: '800000000' }]);
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(r2.body.total_vnd).toBe('800000000');

    // Gói dự án: có dòng hàng có đơn giá VÀ phần trọn gói trong cùng PR
    const project = await mkPr('PROJECT_PACKAGE', '1000000000');
    const l = await ctx.api('buyer1', 'POST', `${PR}/${project.id}/lines`, { item_name: 'Máy trạm', quantity: '5', est_unit_price: '20000000' });
    expect(l.status).toBe(201);
    const itemLine = (await ctx.api('buyer1', 'GET', `${PR}/${project.id}`)).body.lines[0].id;
    const r3 = await ttms([
      { pr_line_id: itemLine, vendor_id: vendor, quantity: '5', unit_price: '20000000' },
      { pr_id: project.id, vendor_id: vendor, quantity: '1', unit_price: '600000000' },
    ]);
    expect(r3.status, JSON.stringify(r3.body)).toBe(201);
    expect(r3.body.total_vnd).toBe('700000000');
    expect(r3.body.lines).toHaveLength(2);
    // Ngân sách PR vẫn là trần chung: 100tr + 600tr + thêm 400tr > 1 tỷ
    const over = await ttms([{ pr_id: project.id, vendor_id: vendor, quantity: '1', unit_price: '400000001' }]);
    expect(over.status).toBeGreaterThanOrEqual(400);
  });
});
