import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

let ctx: Ctx;
let itDept: string; let finDept: string; let catHw: string;
const YEAR = new Date().getUTCFullYear();
const PLANS = '/api/v1/plans';
const PR = '/api/v1/prs';

beforeAll(async () => {
  ctx = await createCtx();
  itDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'IT'`)).rows[0].id;
  finDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'FIN'`)).rows[0].id;
  catHw = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

async function approvedPlan(amount: string, extra: Record<string, unknown> = {}) {
  const c = await ctx.api('manager', 'POST', PLANS, {
    fiscal_year: YEAR, name: `Hạng mục kiểm thử ${Math.random().toString(36).slice(2, 7)}`, expense_type: 'CAPEX', department_id: itDept,
    category_id: catHw, proposed_amount: amount, purchase_type: 'NEW', justification: 'Nhu cầu nâng cấp hạ tầng theo chiến lược', ...extra,
  });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  const s = await ctx.api('manager', 'POST', `${PLANS}/${c.body.id}/actions`, { action: 'submit', version: c.body.version });
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  const a = await ctx.api('director', 'POST', `${PLANS}/${c.body.id}/actions`, { action: 'approve', version: s.body.version });
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  return a.body;
}

async function prWithLines(user: string, budget: string, lines: [string, string, string][]) {
  const r = await ctx.api(user, 'POST', PR, {
    title: 'PR kiểm thử kế hoạch', pr_type: 'it', expense_type: 'CAPEX', category_id: catHw, budget_amount: budget, currency: 'VND',
    deadline: isoDate(30), pic_id: await ctx.userId(user), purchase_type: 'NEW',
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  let pr = r.body;
  for (const [name, qty, price] of lines) {
    const l = await ctx.api(user, 'POST', `${PR}/${pr.id}/lines`, { item_name: name, quantity: qty, est_unit_price: price });
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    pr = l.body;
  }
  return pr;
}

describe('Annual budget & procurement plan', () => {
  it('lets a requestor propose only for their own department', async () => {
    const ok = await ctx.api('requestor', 'POST', PLANS, { fiscal_year: YEAR + 1, name: 'Đề xuất của Khối CNTT', expense_type: 'OPEX', proposed_amount: '100000000', justification: 'Thay thế thiết bị hết khấu hao' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.department_id).toBe(itDept);
    expect(ok.body.code).toMatch(new RegExp(`^PL-${YEAR + 1}-\\d{4}$`));
    const bad = await ctx.api('requestor', 'POST', PLANS, { fiscal_year: YEAR + 1, name: 'Đề xuất hộ Tài chính', expense_type: 'OPEX', department_id: finDept });
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('DEPARTMENT_NOT_ALLOWED');
    // Requestor không duyệt được; người khác đơn vị không thấy
    const sub = await ctx.api('requestor', 'POST', `${PLANS}/${ok.body.id}/actions`, { action: 'submit', version: ok.body.version });
    expect(sub.status).toBe(200);
    expect(sub.body.status).toBe('UNIT_REVIEW'); // chờ Trưởng đơn vị xác nhận
    expect((await ctx.api('requestor', 'POST', `${PLANS}/${ok.body.id}/actions`, { action: 'approve', version: sub.body.version })).status).toBe(403);
    expect((await ctx.api('guest', 'GET', `${PLANS}/${ok.body.id}`)).status).toBe(403);
  });

  it('enforces maker-checker and keeps the original approved amount', async () => {
    const c = await ctx.api('manager', 'POST', PLANS, { fiscal_year: YEAR, name: 'Maker checker plan', expense_type: 'CAPEX', department_id: itDept, proposed_amount: '700000000', justification: 'Mở rộng năng lực xử lý' });
    const s = await ctx.api('manager', 'POST', `${PLANS}/${c.body.id}/actions`, { action: 'submit', version: c.body.version });
    const self = await ctx.api('manager', 'POST', `${PLANS}/${c.body.id}/actions`, { action: 'approve', version: s.body.version });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('MAKER_CHECKER');
    const a = await ctx.api('director', 'POST', `${PLANS}/${c.body.id}/actions`, { action: 'approve', version: s.body.version, approved_amount: '650000000' });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ status: 'APPROVED', approved_amount_vnd: '650000000', original_approved_vnd: '650000000' });
    expect(a.body.figures).toMatchObject({ approved_vnd: '650000000', allocated_vnd: '0', available_vnd: '650000000' });

    // Đã duyệt: không sửa trực tiếp ngân sách, chỉ qua điều chỉnh có phê duyệt
    const lock = await ctx.api('manager', 'PATCH', `${PLANS}/${c.body.id}`, { version: a.body.version, proposed_amount: '900000000' });
    expect(lock.status).toBe(409);
    expect(lock.body.error.code).toBe('PLAN_LOCKED');
    const note = await ctx.api('manager', 'PATCH', `${PLANS}/${c.body.id}`, { version: a.body.version, notes: 'Ghi chú sau duyệt' });
    expect(note.status).toBe(200);

    const rev = await ctx.api('manager', 'POST', `${PLANS}/${c.body.id}/revisions`, { change_type: 'ADDITIONAL_BUDGET', additional_amount: '100000000', reason: 'Bổ sung theo yêu cầu mới' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(201);
    const revId = rev.body.revisions.at(-1).id;
    expect((await ctx.api('manager', 'POST', `${PLANS}/${c.body.id}/revisions`, { change_type: 'DEFER', reason: 'Trùng đề nghị đang chờ' })).body.error.code).toBe('REVISION_PENDING');
    const selfDecide = await ctx.api('manager', 'POST', `${PLANS}/${c.body.id}/revisions/${revId}/decision`, { decision: 'approve' });
    expect(selfDecide.body.error.code).toBe('MAKER_CHECKER');
    const ok = await ctx.api('director', 'POST', `${PLANS}/${c.body.id}/revisions/${revId}/decision`, { decision: 'approve' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ approved_amount_vnd: '750000000', original_approved_vnd: '650000000' });
    expect(ok.body.revisions.at(-1).status).toBe('APPROVED');
  });

  it('caps PR allocations by plan budget and by PR budget (no double counting)', async () => {
    const plan = await approvedPlan('300000000');
    const pr = await prWithLines('buyer1', '500000000', [['Thiết bị A', '10', '50000000']]);
    const overPr = await ctx.api('buyer1', 'PUT', `${PR}/${pr.id}/plan-links/${plan.id}`, { allocated_amount_vnd: '600000000' });
    expect(overPr.status).toBe(422);
    expect(['PLAN_BUDGET_EXCEEDED', 'PR_ALLOCATION_EXCEEDS_BUDGET']).toContain(overPr.body.error.code);
    const overPlan = await ctx.api('buyer1', 'PUT', `${PR}/${pr.id}/plan-links/${plan.id}`, { allocated_amount_vnd: '300000001' });
    expect(overPlan.body.error.code).toBe('PLAN_BUDGET_EXCEEDED');
    const ok = await ctx.api('buyer1', 'PUT', `${PR}/${pr.id}/plan-links/${plan.id}`, { allocated_amount_vnd: '200000000' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.plan_classification).toBe('PLANNED');
    expect(ok.body.figures.plan_allocated_vnd).toBe('200000000');

    // PR thứ 2 chỉ còn 100tr khả dụng trên hạng mục này
    const pr2 = await prWithLines('buyer1', '500000000', [['Thiết bị B', '1', '500000000']]);
    expect((await ctx.api('buyer1', 'PUT', `${PR}/${pr2.id}/plan-links/${plan.id}`, { allocated_amount_vnd: '100000001' })).body.error.code).toBe('PLAN_BUDGET_EXCEEDED');
    expect((await ctx.api('buyer1', 'PUT', `${PR}/${pr2.id}/plan-links/${plan.id}`, { allocated_amount_vnd: '100000000' })).status).toBe(200);
    const detail = await ctx.api('manager', 'GET', `${PLANS}/${plan.id}`);
    expect(detail.body.figures).toMatchObject({ allocated_vnd: '300000000', available_vnd: '0' });
    expect(detail.body.pr_links).toHaveLength(2);

    // Không hạ ngân sách kế hoạch thấp hơn phần đã phân bổ; không huỷ khi còn phân bổ
    const rev = await ctx.api('manager', 'POST', `${PLANS}/${plan.id}/revisions`, { change_type: 'REVISE', approved_amount: '250000000', reason: 'Giảm ngân sách' });
    const revId = rev.body.revisions.at(-1).id;
    const dec = await ctx.api('director', 'POST', `${PLANS}/${plan.id}/revisions/${revId}/decision`, { decision: 'approve' });
    expect(dec.status).toBe(422);
    expect(dec.body.error.code).toBe('BELOW_ALLOCATED');
    expect((await ctx.api('director', 'POST', `${PLANS}/${plan.id}/revisions/${revId}/decision`, { decision: 'reject', note: 'Không phù hợp' })).status).toBe(200);
    const cancel = await ctx.api('manager', 'POST', `${PLANS}/${plan.id}/revisions`, { change_type: 'CANCEL', reason: 'Dừng hạng mục' });
    const cancelId = cancel.body.revisions.at(-1).id;
    expect((await ctx.api('director', 'POST', `${PLANS}/${plan.id}/revisions/${cancelId}/decision`, { decision: 'approve' })).body.error.code).toBe('PLAN_HAS_ALLOCATIONS');

    // Không hạ ngân sách PR thấp hơn tổng phân bổ kế hoạch
    const cut = await ctx.api('buyer1', 'PATCH', `${PR}/${pr.id}`, { version: ok.body.version, budget_amount: '150000000' });
    expect(cut.status).toBe(422);
    expect(cut.body.error.code).toBe('BUDGET_BELOW_PLAN_ALLOCATION');
  });

  it('rejects links to plan items that are not approved', async () => {
    const draft = await ctx.api('manager', 'POST', PLANS, { fiscal_year: YEAR, name: 'Hạng mục nháp', expense_type: 'OPEX', department_id: itDept, proposed_amount: '100000000' });
    const pr = await prWithLines('buyer1', '100000000', [['X', '1', '100000000']]);
    const r = await ctx.api('buyer1', 'PUT', `${PR}/${pr.id}/plan-links/${draft.body.id}`, { allocated_amount_vnd: '1000' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PLAN_NOT_APPROVED');
  });

  it('carries forward only the unallocated budget and reduces the old year (no double counting)', async () => {
    const plan = await approvedPlan('1000000000');
    const pr = await prWithLines('buyer1', '400000000', [['Y', '4', '100000000']]);
    expect((await ctx.api('buyer1', 'PUT', `${PR}/${pr.id}/plan-links/${plan.id}`, { allocated_amount_vnd: '400000000' })).status).toBe(200);
    const tooMuch = await ctx.api('manager', 'POST', `${PLANS}/${plan.id}/revisions`, { change_type: 'CARRY_FORWARD', target_year: YEAR + 1, carry_amount: '700000000', reason: 'Chuyển sang năm sau' });
    const tmId = tooMuch.body.revisions.at(-1).id;
    expect((await ctx.api('director', 'POST', `${PLANS}/${plan.id}/revisions/${tmId}/decision`, { decision: 'approve' })).body.error.code).toBe('CARRY_EXCEEDS_AVAILABLE');
    await ctx.api('director', 'POST', `${PLANS}/${plan.id}/revisions/${tmId}/decision`, { decision: 'reject', note: 'Vượt phần còn lại' });
    const cf = await ctx.api('manager', 'POST', `${PLANS}/${plan.id}/revisions`, { change_type: 'CARRY_FORWARD', target_year: YEAR + 1, reason: 'Chuyển phần chưa dùng' });
    const cfId = cf.body.revisions.at(-1).id;
    const done = await ctx.api('director', 'POST', `${PLANS}/${plan.id}/revisions/${cfId}/decision`, { decision: 'approve' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.approved_amount_vnd).toBe('400000000');
    const newItem = await ctx.pool.query('SELECT fiscal_year, status, approved_amount_vnd, carried_from_id FROM plan_items WHERE carried_from_id = $1', [plan.id]);
    expect(newItem.rows[0]).toMatchObject({ fiscal_year: YEAR + 1, status: 'APPROVED', approved_amount_vnd: '600000000', carried_from_id: plan.id });
  });

  it('keeps the payment schedule within the budget', async () => {
    const plan = await approvedPlan('120000000');
    const bad = await ctx.api('manager', 'PUT', `${PLANS}/${plan.id}/schedule`, { items: [{ period: `${YEAR}-03`, amount_vnd: '100000000' }, { period: `${YEAR}-06`, amount_vnd: '20000001' }] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('SCHEDULE_EXCEEDS_BUDGET');
    const dup = await ctx.api('manager', 'PUT', `${PLANS}/${plan.id}/schedule`, { items: [{ period: `${YEAR}-03`, amount_vnd: '1' }, { period: `${YEAR}-03`, amount_vnd: '1' }] });
    expect(dup.body.error.code).toBe('DUPLICATE_PERIOD');
    const ok = await ctx.api('manager', 'PUT', `${PLANS}/${plan.id}/schedule`, { items: [{ period: `${YEAR}-03`, amount_vnd: '60000000' }, { period: `${YEAR}-09`, amount_vnd: '60000000' }] });
    expect(ok.status).toBe(200);
    expect(ok.body.schedule).toEqual([{ period: `${YEAR}-03`, amount_vnd: '60000000' }, { period: `${YEAR}-09`, amount_vnd: '60000000' }]);
  });

  it('reports seeded plan figures that match the underlying TTMS, contracts and payments', async () => {
    const code = `PL-${YEAR}-0001`; // Hạ tầng Core Banking: PR-...-0001 (TTMS đã duyệt, chưa có hợp đồng)
    const id = (await ctx.pool.query('SELECT id FROM plan_items WHERE code = $1', [code])).rows[0].id;
    const d = (await ctx.api('director', 'GET', `${PLANS}/${id}`)).body;
    const expected = await ctx.pool.query(
      `SELECT COALESCE(SUM(tl.total_vnd) FILTER (WHERE t.status = 'APPROVED'), 0) AS committed
         FROM pr_plan_links l JOIN purchase_requests pr ON pr.id = l.pr_id OR pr.parent_id = l.pr_id
         JOIN pr_line_items li ON li.pr_id = pr.id JOIN ttms_lines tl ON tl.pr_line_id = li.id JOIN ttms t ON t.id = tl.ttms_id
        WHERE l.plan_item_id = $1`, [id]);
    expect(d.figures.committed_vnd).toBe(String(expected.rows[0].committed));
    expect(d.figures.allocated_vnd).toBe('8500000000');
    expect(BigInt(d.figures.available_vnd)).toBe(BigInt(d.figures.approved_vnd) - BigInt(d.figures.allocated_vnd));
    expect(BigInt(d.figures.remaining_vnd)).toBe(BigInt(d.figures.approved_vnd) - BigInt(d.figures.committed_vnd));

    // Hạng mục "Bản quyền phần mềm" có hợp đồng + thanh toán: đối chiếu với SQL
    const sw = (await ctx.pool.query('SELECT id FROM plan_items WHERE code = $1', [`PL-${YEAR}-0002`])).rows[0].id;
    const swd = (await ctx.api('director', 'GET', `${PLANS}/${sw}`)).body;
    const paid = await ctx.pool.query(
      `SELECT COALESCE(SUM(p.amount_vnd), 0) AS paid FROM payments p JOIN payment_milestones m ON m.id = p.milestone_id
         JOIN contract_lines cl ON cl.contract_id = m.contract_id JOIN ttms_lines tl ON tl.id = cl.ttms_line_id
         JOIN pr_line_items li ON li.id = tl.pr_line_id JOIN pr_plan_links l ON l.pr_id = li.pr_id
        WHERE l.plan_item_id = $1 AND p.status = 'PAID'`, [sw]);
    expect(swd.figures.paid_vnd).toBe(String(paid.rows[0].paid));
    expect(BigInt(swd.figures.paid_vnd)).toBeGreaterThan(0n);
    expect(BigInt(swd.figures.ordered_vnd)).toBeGreaterThanOrEqual(BigInt(swd.figures.paid_vnd));

    const sum = (await ctx.api('director', 'GET', `${PLANS}/summary?year=${YEAR}`)).body;
    expect(sum.year).toBe(YEAR);
    expect(BigInt(sum.approved_vnd)).toBeGreaterThan(0n);
    expect(sum.by_plan_type.ADDITIONAL.count).toBeGreaterThanOrEqual(1);
    expect(sum.unplanned_all_years).toBeDefined();
    // Requestor không thấy số liệu PR ngoài kế hoạch (vượt quyền)
    expect((await ctx.api('requestor', 'GET', `${PLANS}/summary?year=${YEAR}`)).body.unplanned_all_years).toBeUndefined();
  });

  it('exports CSV with BOM and imports all-or-nothing', async () => {
    const csv = await ctx.app.inject({ method: 'GET', url: `${PLANS}/export?year=${YEAR}`, headers: { authorization: `Bearer ${await ctx.token('director')}` } });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body.charCodeAt(0)).toBe(0xfeff);
    expect(csv.body.split('\r\n')[0]).toContain('code,budget_code,fiscal_year');

    const before = Number((await ctx.pool.query('SELECT count(*) FROM plan_items')).rows[0].count);
    const bad = await ctx.api('manager', 'POST', `${PLANS}/import`, {
      items: [
        { fiscal_year: YEAR + 1, name: 'Dòng hợp lệ', expense_type: 'OPEX', department_id: itDept, proposed_amount: '1000' },
        { fiscal_year: YEAR + 1, name: 'Dòng sai tiền tệ', expense_type: 'OPEX', department_id: itDept, currency: 'XXX' },
      ],
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('IMPORT_ROW_FAILED');
    expect(bad.body.error.details.row).toBe(2);
    expect(Number((await ctx.pool.query('SELECT count(*) FROM plan_items')).rows[0].count)).toBe(before);
    const ok = await ctx.api('manager', 'POST', `${PLANS}/import`, {
      items: [{ fiscal_year: YEAR + 1, name: 'Nhập khẩu 1', expense_type: 'OPEX', department_id: itDept, proposed_amount: '1000', custom_fields: { cost_center: 'CC01' } }],
    });
    expect(ok.status).toBe(201);
    expect(ok.body.created).toBe(1);
  });

  it('copies a previous year as drafts (only users with full plan scope)', async () => {
    expect((await ctx.api('requestor', 'POST', `${PLANS}/copy-year`, { from_year: YEAR, to_year: YEAR + 3 })).status).toBe(403);
    const r = await ctx.api('manager', 'POST', `${PLANS}/copy-year`, { from_year: YEAR, to_year: YEAR + 3 });
    expect(r.status).toBe(201);
    const statuses = await ctx.pool.query('SELECT DISTINCT status FROM plan_items WHERE fiscal_year = $1', [YEAR + 3]);
    expect(statuses.rows.map((x) => x.status)).toEqual(['DRAFT']);
    expect(r.body.created).toBeGreaterThan(5);
  });
});

describe('Parent / Child PR with line items', () => {
  it('splits quantities and budget with hard limits', async () => {
    const parent = await prWithLines('buyer1', '300000000', [['Thiết bị A', '10', '10000000'], ['Thiết bị B', '5', '40000000']]);
    const [lineA, lineB] = parent.lines;
    expect(lineA).toMatchObject({ quantity: '10.000', est_amount_vnd: '100000000', qty_available: '10.000' });
    const child = await ctx.api('buyer1', 'POST', `${PR}/${parent.id}/children`, {
      title: 'PR con mua thiết bị A', budget_amount: '60000000', lines: [{ source_line_id: lineA.id, quantity: '6' }],
    });
    expect(child.status, JSON.stringify(child.body)).toBe(201);
    expect(child.body).toMatchObject({ parent_id: parent.id, parent_code: parent.code, budget_amount_vnd: '60000000' });
    expect(child.body.lines[0]).toMatchObject({ source_line_id: lineA.id, quantity: '6.000', est_amount_vnd: '60000000' });

    const overQty = await ctx.api('buyer1', 'POST', `${PR}/${parent.id}/children`, { title: 'Vượt số lượng', budget_amount: '1', lines: [{ source_line_id: lineA.id, quantity: '5' }] });
    expect(overQty.status).toBe(422);
    expect(overQty.body.error.code).toBe('QTY_EXCEEDS_PARENT');
    expect(overQty.body.error.details.available).toBe('4.000');
    const overBudget = await ctx.api('buyer1', 'POST', `${PR}/${parent.id}/children`, { title: 'Vượt ngân sách', budget_amount: '250000000', lines: [{ source_line_id: lineB.id, quantity: '1' }] });
    expect(overBudget.body.error.code).toBe('CHILD_BUDGET_EXCEEDS_PARENT');
    const deep = await ctx.api('buyer1', 'POST', `${PR}/${child.body.id}/children`, { title: 'Cháu', budget_amount: '1', lines: [{ source_line_id: child.body.lines[0].id, quantity: '1' }] });
    expect(deep.body.error.code).toBe('CHILD_DEPTH');
    const otherLine = await prWithLines('buyer1', '1000', [['Z', '1', '1000']]);
    const foreign = await ctx.api('buyer1', 'POST', `${PR}/${parent.id}/children`, { title: 'Line PR khác', budget_amount: '1', lines: [{ source_line_id: otherLine.lines[0].id, quantity: '1' }] });
    expect(foreign.body.error.code).toBe('INVALID_LINE');

    const plan = await approvedPlan('500000000');
    expect((await ctx.api('buyer1', 'PUT', `${PR}/${child.body.id}/plan-links/${plan.id}`, { allocated_amount_vnd: '1000' })).body.error.code).toBe('CHILD_NO_PLAN_LINK');

    const p2 = (await ctx.api('buyer1', 'GET', `${PR}/${parent.id}`)).body;
    expect(p2.children).toHaveLength(1);
    expect(p2.lines.find((l: any) => l.id === lineA.id)).toMatchObject({ qty_split_to_children: '6.000', qty_available: '4.000' });
    expect(p2.figures.allocated_to_children_vnd).toBe('60000000');
    expect((await ctx.api('buyer1', 'PATCH', `${PR}/${parent.id}/lines/${lineA.id}`, { quantity: '5' })).body.error.code).toBe('QTY_BELOW_USED');
    expect((await ctx.api('buyer1', 'DELETE', `${PR}/${parent.id}/lines/${lineA.id}`)).body.error.code).toBe('LINE_IN_USE');
    expect((await ctx.api('buyer1', 'PATCH', `${PR}/${parent.id}`, { version: p2.version, budget_amount: '50000000' })).body.error.code).toBe('BUDGET_BELOW_CHILDREN');
    // Child tăng số lượng vượt phần còn lại của line cha
    expect((await ctx.api('buyer1', 'PATCH', `${PR}/${child.body.id}/lines/${child.body.lines[0].id}`, { quantity: '11' })).body.error.code).toBe('QTY_EXCEEDS_PARENT');

    // Parent không được huỷ/đóng khi còn Child đang mở
    const cancel = await ctx.api('manager', 'POST', `${PR}/${parent.id}/transitions`, { action: 'cancel', version: p2.version, comment: 'Huỷ thử' });
    expect(cancel.status).toBe(409);
    expect(cancel.body.error.code).toBe('CHILDREN_OPEN');
    // Người ngoài team không thấy PR con
    expect((await ctx.api('buyer3', 'GET', `${PR}/${child.body.id}`)).status).toBe(404);
    // Tiến độ Parent tổng hợp theo trọng số ngân sách Child
    expect(p2.children_progress).toBe(0);
  });
});
