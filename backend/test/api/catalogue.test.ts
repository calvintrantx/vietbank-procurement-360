import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, PDF, type Ctx } from '../helpers.js';

let ctx: Ctx;
let itDept: string; let catHw: string; let vendor: string;
const C = '/api/v1/catalogue';
const PLANS = '/api/v1/plans';
const PR = '/api/v1/prs';
const T = '/api/v1/ttms';
const Y = 2035; // năm riêng cho test, không đụng dữ liệu demo

let itemA: string; let itemB: string; let catalogue: any; let unitPlan: any;

beforeAll(async () => {
  ctx = await createCtx();
  itDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'IT'`)).rows[0].id;
  catHw = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  vendor = (await ctx.pool.query(`SELECT id FROM vendors WHERE code = 'NCC-00001'`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

const planAct = (u: string, plan: any, action: string, comment?: string) =>
  ctx.api(u, 'POST', `${PLANS}/${plan.id}/actions`, { action, version: plan.version, ...(comment ? { comment } : {}) });

describe('Catalogue items and the yearly procurement catalogue', () => {
  it('lets procurement maintain standard items; others cannot', async () => {
    const a = await ctx.api('proc.admin', 'POST', `${C}/items`, {
      code: 'T-LAP-35', name: 'Laptop kiểm thử', category_id: catHw, uom: 'Chiếc', reference_price: '20000000', asset_class: 'FIXED_ASSET',
      procurement_pic_id: await ctx.userId('buyer1'),
    });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    itemA = a.body.id;
    const b = await ctx.api('proc.admin', 'POST', `${C}/items`, { code: 'T-CNT-35', name: 'Máy đếm tiền kiểm thử', uom: 'Chiếc', reference_price: '18000000' });
    itemB = b.body.id;
    expect((await ctx.api('proc.admin', 'POST', `${C}/items`, { code: 't-lap-35', name: 'Trùng mã' })).body.error.code).toBe('DUPLICATE_CODE');
    expect((await ctx.api('requestor', 'POST', `${C}/items`, { code: 'X-1', name: 'Không có quyền' })).status).toBe(403);
    expect((await ctx.api('requestor', 'GET', `${C}/items?q=T-LAP-35`)).body.items).toHaveLength(1);
  });

  it('keeps one catalogue per year, removes duplicates and needs maker-checker approval', async () => {
    const r = await ctx.api('proc.admin', 'POST', `${C}/years`, {
      fiscal_year: Y,
      items: [
        { catalog_item_id: itemA, unit_scope: 'ALL', unit_price: '21000000' },
        { catalog_item_id: itemA, unit_scope: 'ALL', unit_price: '99' },
        { catalog_item_id: itemB, unit_scope: 'BRANCH' },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.duplicates_removed).toBe(1);
    expect(r.body.items.map((i: any) => [i.code, i.unit_scope, i.unit_price])).toEqual([['T-LAP-35', 'ALL', '21000000.00'], ['T-CNT-35', 'BRANCH', '18000000.00']]);
    expect((await ctx.api('proc.admin', 'POST', `${C}/years`, { fiscal_year: Y, items: [] })).body.error.code).toBe('CATALOGUE_YEAR_EXISTS');
    catalogue = r.body;
    // Chưa duyệt -> đơn vị chưa đăng ký được
    const early = await ctx.api('requestor', 'POST', PLANS, { fiscal_year: Y, name: 'Laptop', expense_type: 'CAPEX', catalog_item_id: itemA, planned_quantity: '2' });
    expect(early.body.error.code).toBe('CATALOGUE_NOT_APPROVED');
    catalogue = (await ctx.api('proc.admin', 'POST', `${C}/years/${catalogue.id}/actions`, { action: 'submit', version: catalogue.version })).body;
    expect(catalogue.status).toBe('SUBMITTED');
    expect((await ctx.api('proc.admin', 'POST', `${C}/years/${catalogue.id}/actions`, { action: 'approve', version: catalogue.version })).status).toBe(403);
    const ok = await ctx.api('manager', 'POST', `${C}/years/${catalogue.id}/actions`, { action: 'approve', version: catalogue.version });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    catalogue = ok.body;
    expect(catalogue.status).toBe('APPROVED');

    // Người lập không tự duyệt được hạng mục của mình
    const own = await ctx.api('manager', 'POST', `${C}/years`, { fiscal_year: Y + 1, items: [{ catalog_item_id: itemA, unit_scope: 'ALL' }] });
    const sub = await ctx.api('manager', 'POST', `${C}/years/${own.body.id}/actions`, { action: 'submit', version: own.body.version });
    const self = await ctx.api('manager', 'POST', `${C}/years/${own.body.id}/actions`, { action: 'approve', version: sub.body.version });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('MAKER_CHECKER');
  });

  it('shows each unit only the items allowed for its level', async () => {
    const r = await ctx.api('requestor', 'GET', `${C}/available?year=${Y}`);
    expect(r.status).toBe(200);
    expect(r.body.items.map((i: any) => i.code)).toEqual(['T-LAP-35']); // T-CNT-35 chỉ dành cho đơn vị kinh doanh
    const bad = await ctx.api('requestor', 'POST', PLANS, { fiscal_year: Y, name: 'Máy đếm tiền', expense_type: 'CAPEX', catalog_item_id: itemB, planned_quantity: '1' });
    expect(bad.body.error.code).toBe('ITEM_NOT_IN_CATALOGUE');
  });
});

describe('Unit plan: catalogue lines, unit head confirmation, batch approval', () => {
  it('computes the amount from the catalogue price and validates the quantity', async () => {
    const frac = await ctx.api('requestor', 'POST', PLANS, { fiscal_year: Y, name: 'Laptop', expense_type: 'CAPEX', catalog_item_id: itemA, planned_quantity: '2.5' });
    expect(frac.body.error.code).toBe('INVALID_QUANTITY');
    const mism = await ctx.api('requestor', 'POST', PLANS, { fiscal_year: Y, name: 'Laptop', expense_type: 'CAPEX', catalog_item_id: itemA, planned_quantity: '3', proposed_amount: '1' });
    expect(mism.body.error.code).toBe('AMOUNT_MISMATCH');
    const ok = await ctx.api('requestor', 'POST', PLANS, { fiscal_year: Y, name: 'Laptop cho Khối CNTT', expense_type: 'CAPEX', catalog_item_id: itemA, planned_quantity: '3' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body).toMatchObject({ unit_price: '21000000.00', proposed_amount: '63000000.00', catalog_item_code: 'T-LAP-35', asset_class: 'FIXED_ASSET', currency: 'VND' });
    expect(ok.body.pic_id).toBe(await ctx.userId('buyer1')); // đầu mối mua sắm của hàng hoá
    // Đổi số lượng -> tự tính lại; không được sửa trực tiếp giá trị
    const upd = await ctx.api('requestor', 'PATCH', `${PLANS}/${ok.body.id}`, { version: ok.body.version, planned_quantity: '4' });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    expect(upd.body.proposed_amount).toBe('84000000.00');
    expect((await ctx.api('requestor', 'PATCH', `${PLANS}/${ok.body.id}`, { version: upd.body.version, proposed_amount: '1000' })).body.error.code).toBe('AMOUNT_MISMATCH');
    unitPlan = upd.body;
  });

  it('requires a justification, then the unit head confirms or returns with a visible reason', async () => {
    const noReason = await planAct('requestor', unitPlan, 'submit');
    expect(noReason.status).toBe(422);
    expect(noReason.body.error.details).toContain('justification');
    unitPlan = (await ctx.api('requestor', 'PATCH', `${PLANS}/${unitPlan.id}`, { version: unitPlan.version, justification: 'Thay máy hết khấu hao' })).body;
    unitPlan = (await planAct('requestor', unitPlan, 'submit')).body;
    expect(unitPlan.status).toBe('UNIT_REVIEW');
    expect((await planAct('requestor', unitPlan, 'unit_confirm')).status).toBe(403);
    expect((await planAct('director', unitPlan, 'approve')).body.error.code).toBe('INVALID_TRANSITION'); // chưa qua Trưởng đơn vị
    expect((await planAct('unit.head', unitPlan, 'unit_return')).body.error.code).toBe('COMMENT_REQUIRED');
    unitPlan = (await planAct('unit.head', unitPlan, 'unit_return', 'Giảm số lượng còn 3')).body;
    expect(unitPlan.status).toBe('DRAFT');
    const seen = (await ctx.api('requestor', 'GET', `${PLANS}/${unitPlan.id}`)).body;
    expect(seen).toMatchObject({ last_return_reason: 'Giảm số lượng còn 3', returned_by_name: 'Phan Quốc Đạt' });
    unitPlan = (await ctx.api('requestor', 'PATCH', `${PLANS}/${unitPlan.id}`, { version: unitPlan.version, planned_quantity: '3' })).body;
    unitPlan = (await planAct('requestor', unitPlan, 'submit')).body;
    const conf = await planAct('unit.head', unitPlan, 'unit_confirm');
    expect(conf.status, JSON.stringify(conf.body)).toBe(200);
    unitPlan = conf.body;
    expect(unitPlan).toMatchObject({ status: 'SUBMITTED', unit_confirmed_by_name: 'Phan Quốc Đạt', proposed_amount: '63000000.00' });
    // Trưởng đơn vị chỉ thấy kế hoạch của đơn vị mình
    const fin = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'FIN'`)).rows[0].id;
    const other = await ctx.api('manager', 'POST', PLANS, { fiscal_year: Y, name: 'Kế hoạch Tài chính', expense_type: 'OPEX', department_id: fin, proposed_amount: '10000000' });
    expect((await ctx.api('unit.head', 'GET', `${PLANS}/${other.body.id}`)).status).toBe(404);
  });

  it('approves in batch all-or-nothing, with the usual permissions', async () => {
    const mk = async (name: string) => {
      const c = await ctx.api('proc.admin', 'POST', PLANS, { fiscal_year: Y, name, expense_type: 'OPEX', department_id: itDept, proposed_amount: '50000000', justification: 'Nhu cầu chung Hội sở' });
      const s = await planAct('proc.admin', c.body, 'submit');
      expect(s.body.status).toBe('SUBMITTED'); // Phòng Mua sắm lập -> không qua Trưởng đơn vị
      return s.body;
    };
    const x = await mk('Batch X'); const y = await mk('Batch Y');
    const draft = (await ctx.api('proc.admin', 'POST', PLANS, { fiscal_year: Y, name: 'Batch nháp', expense_type: 'OPEX', department_id: itDept, proposed_amount: '1000' })).body;
    const mixed = await ctx.api('manager', 'POST', `${PLANS}/batch-actions`, { action: 'approve', ids: [x.id, y.id, draft.id] });
    expect(mixed.status).toBe(409);
    expect(mixed.body.error).toMatchObject({ code: 'BATCH_INVALID_STATUS', details: [draft.code] });
    expect((await ctx.api('buyer1', 'GET', `${PLANS}/${x.id}`)).body.status).toBe('SUBMITTED');
    expect((await ctx.api('proc.admin', 'POST', `${PLANS}/batch-actions`, { action: 'approve', ids: [x.id, y.id] })).status).toBe(403);
    expect((await ctx.api('manager', 'POST', `${PLANS}/batch-actions`, { action: 'return', ids: [x.id] })).body.error.code).toBe('COMMENT_REQUIRED');
    const ok = await ctx.api('manager', 'POST', `${PLANS}/batch-actions`, { action: 'approve', ids: [x.id, y.id, unitPlan.id] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.count).toBe(3);
    for (const id of [x.id, y.id, unitPlan.id]) expect((await ctx.api('manager', 'GET', `${PLANS}/${id}`)).body.status).toBe('APPROVED');
    unitPlan = (await ctx.api('manager', 'GET', `${PLANS}/${unitPlan.id}`)).body;
    expect(unitPlan.approved_amount_vnd).toBe('63000000');

    const byUnit = await ctx.api('manager', 'GET', `${PLANS}/by-unit?year=${Y}&department_id=${itDept}`);
    expect(byUnit.status).toBe(200);
    expect(byUnit.body.items).toHaveLength(1);
    expect(byUnit.body.items[0]).toMatchObject({ department_code: 'IT', approved_vnd: '163000000', pending_approval: 0 });
    expect(byUnit.body.items[0].approved_by_class).toEqual({ FIXED_ASSET: '63000000', OTHER: '100000000' });
    expect(byUnit.body.items[0].effective_date).toBe(isoDate(0));
  });

  it('imports plan lines by code from the template (all-or-nothing) and rolls child units up to the parent', async () => {
    const tpl = await ctx.api('proc.admin', 'GET', `${PLANS}/import-template`);
    expect(tpl.status).toBe(200);
    for (const col of ['department_code', 'catalog_item_code', 'planned_quantity', 'justification']) expect(String(tpl.body)).toContain(col);
    expect((await ctx.api('lead.it', 'GET', `${PLANS}/import-template`)).status).toBe(403);

    const child = (await ctx.pool.query(
      `INSERT INTO departments (code, name_vi, name_en, unit_type, parent_id) VALUES ('IT-CN35', 'Chi nhánh kiểm thử', 'Test branch', 'BU', $1) RETURNING id`, [itDept])).rows[0].id;
    const row = { fiscal_year: Y, name: 'Máy đếm tiền chi nhánh', expense_type: 'CAPEX', department_code: 'IT-CN35', catalog_item_code: 'T-CNT-35', planned_quantity: '2', justification: 'Trang bị quầy giao dịch mới' };
    const bad = await ctx.api('proc.admin', 'POST', `${PLANS}/import`, { items: [row, { ...row, department_code: 'NOPE' }] });
    expect(bad.body.error).toMatchObject({ code: 'IMPORT_ROW_FAILED', details: { row: 2, code: 'UNKNOWN_DEPARTMENT' } });
    expect((await ctx.pool.query('SELECT 1 FROM plan_items WHERE department_id = $1', [child])).rowCount).toBe(0); // dòng 1 cũng bị huỷ
    const ok = await ctx.api('proc.admin', 'POST', `${PLANS}/import`, { items: [row] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const line = (await ctx.api('proc.admin', 'GET', `${PLANS}/${ok.body.ids[0]}`)).body;
    expect(line).toMatchObject({ department_id: child, catalog_item_code: 'T-CNT-35', unit_price: '18000000.00', proposed_amount: '36000000.00' });

    const only = await ctx.api('manager', 'GET', `${PLANS}/by-unit?year=${Y}&department_id=${itDept}`);
    expect(only.body.items.map((u: any) => u.department_code)).toEqual(['IT']);
    const all = await ctx.api('manager', 'GET', `${PLANS}/by-unit?year=${Y}&department_id=${itDept}&include_children=true`);
    expect(all.body.items.map((u: any) => u.department_code).sort()).toEqual(['IT', 'IT-CN35']);
    const list = await ctx.api('manager', 'GET', `${PLANS}?year=${Y}&department_id=${itDept}&include_children=true&page_size=100`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.items.some((x: any) => x.id === line.id)).toBe(true);
  });

  it('tracks ordered and remaining quantity for catalogue lines through PR, TTMS and contract', async () => {
    let pr = (await ctx.api('buyer1', 'POST', PR, {
      title: 'Mua laptop theo kế hoạch', pr_type: 'it', expense_type: 'CAPEX', category_id: catHw, budget_amount: '70000000', currency: 'VND',
      deadline: isoDate(30), pic_id: await ctx.userId('buyer1'),
    })).body;
    pr = (await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/lines`, { item_name: 'Laptop', quantity: '3', est_unit_price: '21000000', catalog_item_id: itemA })).body;
    expect(pr.lines[0].catalog_item_code).toBe('T-LAP-35');
    const link = await ctx.api('buyer1', 'PUT', `${PR}/${pr.id}/plan-links/${unitPlan.id}`, { allocated_amount_vnd: '63000000' });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    let t = (await ctx.api('buyer1', 'POST', T, { title: 'TTMS laptop', lines: [{ pr_line_id: pr.lines[0].id, vendor_id: vendor, quantity: '3', unit_price: '19000000', vat_rate: '10' }] })).body;
    t = (await ctx.api('buyer1', 'POST', `${T}/${t.id}/submit`, { version: t.version })).body;
    t = (await ctx.api('lead.it', 'POST', `${T}/${t.id}/decision`, { action: 'approve', version: t.version })).body;
    expect((await ctx.upload('buyer1', { entity: 'ttms', entity_id: t.id, doc_kind: 'TTMS_APPROVED_PDF' }, 'ttms.pdf', PDF)).status).toBe(201);
    t = (await ctx.api('manager', 'POST', `${T}/${t.id}/decision`, { action: 'approve', version: t.version })).body;
    expect(t.status).toBe('APPROVED');
    const ct = await ctx.api('buyer1', 'POST', '/api/v1/contracts', { doc_type: 'PO', title: 'PO laptop', vendor_id: vendor, lines: [{ ttms_line_id: t.lines[0].id, quantity: '2' }] });
    expect(ct.status, JSON.stringify(ct.body)).toBe(201);
    const plan = (await ctx.api('manager', 'GET', `${PLANS}/${unitPlan.id}`)).body;
    expect(plan.quantities).toEqual({ planned: '3', ordered: '2', remaining: '1' });
  });

  it('protects catalogue items already used by plan lines', async () => {
    const reopen = await ctx.api('manager', 'POST', `${C}/years/${catalogue.id}/actions`, { action: 'reopen', version: catalogue.version, comment: 'Bổ sung hàng hoá' });
    expect(reopen.status, JSON.stringify(reopen.body)).toBe(200);
    const drop = await ctx.api('proc.admin', 'PUT', `${C}/years/${catalogue.id}/items`, { version: reopen.body.version, items: [{ catalog_item_id: itemB, unit_scope: 'BRANCH' }] });
    expect(drop.status).toBe(409);
    expect(drop.body.error.code).toBe('ITEM_IN_USE');
    expect((await ctx.api('proc.admin', 'DELETE', `${C}/years/${catalogue.id}`)).body.error.code).toBe('CATALOGUE_IN_USE');
    const imp = await ctx.api('proc.admin', 'POST', `${C}/years/${catalogue.id}/import`, { version: reopen.body.version, rows: [{ item_code: 'NOPE', unit_scope: 'ALL' }] });
    expect(imp.body.error).toMatchObject({ code: 'IMPORT_ROW_FAILED', details: { row: 1 } });
    const imp2 = await ctx.api('proc.admin', 'POST', `${C}/years/${catalogue.id}/import`, { version: reopen.body.version, rows: [{ item_code: 'T-CNT-35', unit_scope: 'HEAD_OFFICE', unit_price: '17500000' }, { item_code: 'T-LAP-35', unit_scope: 'ALL' }] });
    expect(imp2.status, JSON.stringify(imp2.body)).toBe(200);
    expect(imp2.body).toMatchObject({ imported: 1, duplicates_removed: 1 });
    expect(imp2.body.catalogue.items).toHaveLength(3);
    const copy = await ctx.api('proc.admin', 'POST', `${C}/years/${catalogue.id}/copy`, { to_year: Y + 2 });
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ fiscal_year: Y + 2, status: 'DRAFT' });
    expect(copy.body.items).toHaveLength(3);
    expect((await ctx.api('proc.admin', 'DELETE', `${C}/years/${copy.body.id}`)).status).toBe(204);
  });
});
