import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';

// Phase MN-2a: Ngân sách gốc (REQ-MN-006), gói gắn ngân sách gốc (REQ-MN-007), chi tiết hạng mục (REQ-MN-008, AT-MN-06 phần bóc tách dòng).
let ctx: Ctx;
let itDept: string; let finDept: string;
const YEAR = new Date().getUTCFullYear() + 2; // năm riêng để không đụng dữ liệu của test kế hoạch khác
const B = '/api/v1/budgets';
const PLANS = '/api/v1/plans';
let seq = 0;
const code = () => `BG-T${Date.now().toString(36)}${seq++}`;

beforeAll(async () => {
  ctx = await createCtx();
  itDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'IT'`)).rows[0].id;
  finDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'FIN'`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

async function budget(amount: string, extra: Record<string, unknown> = {}, approve = true) {
  const c = await ctx.api('manager', 'POST', B, {
    code: code(), fiscal_year: YEAR, name: 'Ngân sách hạ tầng CNTT', owner_department_id: itDept, expense_type: 'CAPEX',
    approved_amount_vnd: amount, cost_center: 'CC-IT-01', funding_source: 'Vốn chủ sở hữu', ...extra,
  });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  if (!approve) return c.body;
  const a = await ctx.api('director', 'POST', `${B}/${c.body.id}/actions`, { action: 'approve', version: c.body.version });
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  return a.body;
}

async function pkg(budgetId: string | null, amount: string, extra: Record<string, unknown> = {}) {
  const c = await ctx.api('manager', 'POST', PLANS, {
    fiscal_year: YEAR, name: `Gói kiểm thử ${Math.random().toString(36).slice(2, 7)}`, expense_type: 'CAPEX', department_id: itDept,
    proposed_amount: amount, justification: 'Nâng cấp hạ tầng theo kế hoạch năm', budget_id: budgetId, ...extra,
  });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  const s = await ctx.api('manager', 'POST', `${PLANS}/${c.body.id}/actions`, { action: 'submit', version: c.body.version });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  return s.body;
}
const approvePkg = (p: any) => ctx.api('director', 'POST', `${PLANS}/${p.id}/actions`, { action: 'approve', version: p.version });

describe('Budget master (REQ-MN-006)', () => {
  it('creates a budget, enforces permissions, scope and maker-checker', async () => {
    expect((await ctx.api('requestor', 'POST', B, { code: code(), fiscal_year: YEAR, name: 'Không có quyền', owner_department_id: itDept, expense_type: 'OPEX' })).status).toBe(403);
    expect((await ctx.api('finance', 'POST', B, { code: code(), fiscal_year: YEAR, name: 'Không có quyền', owner_department_id: itDept, expense_type: 'OPEX' })).status).toBe(403);
    const bad = await ctx.api('manager', 'POST', B, { code: code(), fiscal_year: YEAR, name: 'Dự phòng vượt', owner_department_id: itDept, expense_type: 'OPEX', approved_amount_vnd: '100', contingency_vnd: '101' });
    expect(bad.body.error.code).toBe('CONTINGENCY_EXCEEDS_BUDGET');

    const draft = await budget('5000000000', {}, false);
    expect(draft.status).toBe('DRAFT');
    expect(draft.figures.available_vnd).toBe('5000000000');
    const dup = await ctx.api('manager', 'POST', B, { code: draft.code, fiscal_year: YEAR, name: 'Trùng mã', owner_department_id: itDept, expense_type: 'OPEX' });
    expect(dup.body.error.code).toBe('BUDGET_CODE_EXISTS');
    // Người lập không tự duyệt
    const self = await ctx.api('manager', 'POST', `${B}/${draft.id}/actions`, { action: 'approve', version: draft.version });
    expect(self.body.error.code).toBe('MAKER_CHECKER');
    const ok = await ctx.api('director', 'POST', `${B}/${draft.id}/actions`, { action: 'approve', version: draft.version });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('APPROVED');
    expect(ok.body.original_amount_vnd).toBe('5000000000');

    // Requestor của Khối CNTT đọc được ngân sách của đơn vị mình; ngân sách của Tài chính thì không (404, chống IDOR)
    expect((await ctx.api('requestor', 'GET', `${B}/${draft.id}`)).status).toBe(200);
    const fin = await budget('100000000', { owner_department_id: finDept }, false);
    expect((await ctx.api('requestor', 'GET', `${B}/${fin.id}`)).status).toBe(404);
    const list = await ctx.api('requestor', 'GET', `${B}?year=${YEAR}&page_size=500`);
    expect(list.body.items.map((x: any) => x.id)).not.toContain(fin.id);
    expect(list.body.items.map((x: any) => x.id)).toContain(draft.id);
    expect((await ctx.api('guest', 'GET', B)).status).toBe(403);
  });

  it('locks the amount after approval; changes go through a revision approved by someone else', async () => {
    const b = await budget('1000000000');
    const locked = await ctx.api('manager', 'PATCH', `${B}/${b.id}`, { version: b.version, approved_amount_vnd: '2000000000' });
    expect(locked.body.error.code).toBe('BUDGET_LOCKED');
    const rename = await ctx.api('manager', 'PATCH', `${B}/${b.id}`, { version: b.version, name: 'Ngân sách hạ tầng CNTT (đổi tên)' });
    expect(rename.status, JSON.stringify(rename.body)).toBe(200);
    const stale = await ctx.api('manager', 'PATCH', `${B}/${b.id}`, { version: b.version, notes: 'cũ' });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const req = await ctx.api('manager', 'POST', `${B}/${b.id}/revisions`, { new_amount_vnd: '1500000000', new_contingency_vnd: '100000000', reason: 'Bổ sung theo Nghị quyết HĐQT' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    const rev = req.body.revisions[0];
    expect(rev.status).toBe('PENDING');
    expect((await ctx.api('manager', 'POST', `${B}/${b.id}/revisions`, { new_amount_vnd: '1600000000', reason: 'Lần hai khi lần một đang chờ' })).body.error.code).toBe('REVISION_PENDING');
    expect((await ctx.api('manager', 'POST', `${B}/${b.id}/revisions/${rev.id}/decision`, { decision: 'approve' })).status).toBe(403);
    const dec = await ctx.api('director', 'POST', `${B}/${b.id}/revisions/${rev.id}/decision`, { decision: 'approve' });
    expect(dec.status, JSON.stringify(dec.body)).toBe(200);
    expect(dec.body.approved_amount_vnd).toBe('1500000000');
    expect(dec.body.original_amount_vnd).toBe('1000000000');
    expect(dec.body.figures.allocatable_vnd).toBe('1400000000');
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'budget' AND entity_id = $1 ORDER BY id`, [b.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['budget.created', 'budget.approve', 'budget.updated', 'budget.revision_requested', 'budget.revision_approved']));
  });
});

describe('Packages against a budget (REQ-MN-007)', () => {
  it('approves packages up to the budget minus contingency and rejects the one that would exceed it', async () => {
    const b = await budget('1000000000', { contingency_vnd: '100000000' });
    const p1 = await pkg(b.id, '600000000');
    expect(p1.budget_id).toBe(b.id);
    expect(p1.budget_master_code).toBe(b.code);
    expect((await approvePkg(p1)).status).toBe(200);
    const p2 = await pkg(b.id, '400000000');
    const over = await approvePkg(p2);
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('BUDGET_EXCEEDED');
    expect(over.body.error.details.over_vnd).toBe('100000000');
    // Giao dịch bị huỷ: gói 2 vẫn chờ duyệt
    expect((await ctx.api('manager', 'GET', `${PLANS}/${p2.id}`)).body.status).toBe('SUBMITTED');
    // Duyệt với số nhỏ hơn thì được: phân bổ đúng bằng phần còn lại
    const ok = await ctx.api('director', 'POST', `${PLANS}/${p2.id}/actions`, { action: 'approve', version: p2.version, approved_amount: '300000000' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const d = await ctx.api('manager', 'GET', `${B}/${b.id}`);
    expect(d.body.figures.allocated_vnd).toBe('900000000');
    expect(d.body.figures.available_vnd).toBe('0');
    expect(d.body.packages.map((x: any) => x.id).sort()).toEqual([p1.id, p2.id].sort());
    // Không được hạ trần xuống dưới phần đã phân bổ
    const r = await ctx.api('manager', 'POST', `${B}/${b.id}/revisions`, { new_amount_vnd: '950000000', reason: 'Cắt giảm ngân sách giữa năm' });
    const cut = await ctx.api('director', 'POST', `${B}/${b.id}/revisions/${r.body.revisions[0].id}/decision`, { decision: 'approve' });
    expect(cut.body.error.code).toBe('BELOW_ALLOCATED');
  });

  it('additional budget on a package is also checked against the budget ceiling', async () => {
    const b = await budget('500000000');
    const p = await pkg(b.id, '500000000');
    const a = await approvePkg(p);
    expect(a.status).toBe(200);
    const rev = await ctx.api('manager', 'POST', `${PLANS}/${p.id}/revisions`, { change_type: 'ADDITIONAL_BUDGET', additional_amount: '1000000', reason: 'Tăng giá thiết bị' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(201);
    const pending = rev.body.revisions.find((x: any) => x.status === 'PENDING');
    const dec = await ctx.api('director', 'POST', `${PLANS}/${p.id}/revisions/${pending.id}/decision`, { decision: 'approve' });
    expect(dec.body.error.code).toBe('BUDGET_EXCEEDED');
    expect((await ctx.api('manager', 'GET', `${PLANS}/${p.id}`)).body.approved_amount_vnd).toBe('500000000');
  });

  it('requires an approved budget of the same year', async () => {
    const draft = await budget('100000000', {}, false);
    const p = await pkg(draft.id, '50000000');
    expect((await approvePkg(p)).body.error.code).toBe('BUDGET_NOT_APPROVED');
    const b = await budget('100000000');
    const wrong = await ctx.api('manager', 'POST', PLANS, { fiscal_year: YEAR + 1, name: 'Sai năm', expense_type: 'CAPEX', department_id: itDept, proposed_amount: '1000', budget_id: b.id });
    expect(wrong.body.error.code).toBe('BUDGET_YEAR_MISMATCH');
  });

  it('links an already-approved package once (checked against the ceiling) but never moves it to another budget', async () => {
    const legacy = await pkg(null, '200000000');
    const appr = await approvePkg(legacy);
    expect(appr.status).toBe(200);
    const small = await budget('100000000');
    const tooSmall = await ctx.api('manager', 'PATCH', `${PLANS}/${legacy.id}`, { version: appr.body.version, budget_id: small.id });
    expect(tooSmall.body.error.code).toBe('BUDGET_EXCEEDED');
    const big = await budget('300000000');
    const linked = await ctx.api('manager', 'PATCH', `${PLANS}/${legacy.id}`, { version: appr.body.version, budget_id: big.id });
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect(linked.body.budget_id).toBe(big.id);
    const move = await ctx.api('manager', 'PATCH', `${PLANS}/${legacy.id}`, { version: linked.body.version, budget_id: small.id });
    expect(move.body.error.code).toBe('PLAN_LOCKED');
  });
});

describe('Package line items (REQ-MN-008)', () => {
  it('computes line totals exactly, keeps them out of the budget figures and flags an estimate above the package budget', async () => {
    const b = await budget('100000000');
    const p = await pkg(b.id, '10000000');
    // 3 x 1.234.567,89 x (1 - 5%) x (1 + 10%) = 3.870.370,33515 -> 3.870.370,34
    const l1 = await ctx.api('manager', 'POST', `${PLANS}/${p.id}/lines`, {
      description: 'Máy chủ ứng dụng', brand: 'OEM-A', model: 'X1', sku: 'SKU-001', uom: 'Bộ', quantity: '3', unit_price: '1234567.89', discount_pct: '5', vat_rate: '10',
    });
    expect(l1.status, JSON.stringify(l1.body)).toBe(201);
    expect(l1.body.lines).toHaveLength(1);
    expect(l1.body.lines[0].line_total).toBe('3870370.34');
    const l2 = await ctx.api('manager', 'POST', `${PLANS}/${p.id}/lines`, { description: 'Bản quyền phần mềm', uom: 'Gói', quantity: '0.5', unit_price: '2000000' });
    expect(l2.body.lines[1].line_no).toBe(2);
    expect(l2.body.lines_total).toBe('4870370.34');
    expect(l2.body.lines_exceed_budget).toBe(false);
    expect((await ctx.api('manager', 'POST', `${PLANS}/${p.id}/lines`, { description: 'Số lượng 0', uom: 'Cái', quantity: '0', unit_price: '1' })).status).toBe(400);

    const line = l2.body.lines[0];
    const up = await ctx.api('manager', 'PATCH', `${PLANS}/${p.id}/lines/${line.id}`, { version: line.version, quantity: '6' });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.lines[0].line_total).toBe('7740740.67');
    expect(up.body.lines_total).toBe('8740740.67');
    const stale = await ctx.api('manager', 'PATCH', `${PLANS}/${p.id}/lines/${line.id}`, { version: line.version, quantity: '7' });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const more = await ctx.api('manager', 'PATCH', `${PLANS}/${p.id}/lines/${line.id}`, { version: up.body.lines[0].version, quantity: '8' });
    expect(more.body.lines_exceed_budget).toBe(true); // 10.320.987,56 + 1.000.000 > 10.000.000 đề xuất

    // Ngân sách gốc không cộng chi tiết hạng mục (không tính trùng)
    const appr = await approvePkg(more.body);
    expect(appr.status, JSON.stringify(appr.body)).toBe(200);
    const d = await ctx.api('manager', 'GET', `${B}/${b.id}`);
    expect(d.body.figures.allocated_vnd).toBe('10000000');
    expect(d.body.packages[0].lines_total).toBe('11320987.56');

    const del = await ctx.api('manager', 'DELETE', `${PLANS}/${p.id}/lines/${l2.body.lines[1].id}?version=1`);
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect(del.body.lines).toHaveLength(1);
    // Người không có quyền sửa kế hoạch không thêm được dòng
    expect((await ctx.api('finance', 'POST', `${PLANS}/${p.id}/lines`, { description: 'Không quyền', uom: 'Cái', quantity: '1', unit_price: '1' })).status).toBe(403);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'plan' AND entity_id = $1`, [p.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['plan.line_added', 'plan.line_updated', 'plan.line_deleted']));
  });
});
