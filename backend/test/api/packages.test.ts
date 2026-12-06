import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

// Phase MN-5a (REQ-MN-029…034, AT-MN-18/19): gói mua sắm tổng hợp, liên kết kế hoạch / PR, tài chính không cộng trùng, phạm vi.
let ctx: Ctx; let cat: string; let itDept: string; let procDept: string; let mgr: string; let vendor: string;
const G = '/api/v1/procurement-packages';
const PR = '/api/v1/prs';
const uniq = () => Math.random().toString(36).slice(2, 8).toUpperCase();
let seq = 0;

beforeAll(async () => {
  ctx = await createCtx();
  cat = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  itDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'IT'`)).rows[0].id;
  procDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'PROC'`)).rows[0].id;
  mgr = await ctx.userId('manager');
  vendor = (await ctx.pool.query(`SELECT id FROM vendors ORDER BY code LIMIT 1`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

const mkPlan = async (amount: string) => (await ctx.pool.query(
  `INSERT INTO plan_items (code, fiscal_year, name, department_id, expense_type, currency, fx_rate_to_vnd, approved_amount, approved_amount_vnd, status, created_by)
   VALUES ($1, 2027, 'Gói kế hoạch kiểm thử', $2, 'CAPEX', 'VND', 1, $3, $3, 'APPROVED', $4) RETURNING id`,
  [`KH-T-${uniq()}`, itDept, amount, mgr])).rows[0].id as string;

const mkPr = async (budget: string) => {
  const r = await ctx.api('buyer1', 'POST', PR, {
    title: 'PR cho gói mua sắm', pr_type: 'it', expense_type: 'CAPEX', category_id: cat, budget_amount: budget, currency: 'VND', deadline: isoDate(40),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};

/** Ghi trực tiếp chuỗi TTMS (APPROVED) › hợp đồng › thanh toán PAID cho một line item (dữ liệu nguồn; gói chỉ đọc lại). */
const mkChain = async (lineId: string, ttmsVnd: number, paidVnd: number) => {
  seq += 1;
  const t = (await ctx.pool.query(`INSERT INTO ttms (code, title, status, prepared_by, approved_at) VALUES ($1, 'TTMS kiểm thử gói', 'APPROVED', $2, now()) RETURNING id`,
    [`TTMS-PKG-${uniq()}`, mgr])).rows[0].id;
  const tl = (await ctx.pool.query(`INSERT INTO ttms_lines (ttms_id, pr_line_id, vendor_id, quantity, unit_price, currency, fx_rate_to_vnd, vat_rate,
      amount_before_vat, vat_amount, total_amount, total_vnd) VALUES ($1,$2,$3,1,$4,'VND',1,0,$4,0,$4,$4) RETURNING id`, [t, lineId, vendor, ttmsVnd])).rows[0].id;
  const ct = (await ctx.pool.query(`INSERT INTO contracts (code, doc_type, title, vendor_id, currency, fx_rate_to_vnd, total_value, total_vnd, status, owner_id, created_by)
      VALUES ($1,'CONTRACT','Hợp đồng kiểm thử gói',$2,'VND',1,$3,$3,'ACTIVE',$4,$4) RETURNING id`, [`HD-PKG-${uniq()}`, vendor, ttmsVnd, mgr])).rows[0].id;
  await ctx.pool.query(`INSERT INTO contract_lines (contract_id, ttms_line_id, quantity, amount_before_vat, vat_amount, total_amount, total_vnd)
      VALUES ($1,$2,1,$3,0,$3,$3)`, [ct, tl, ttmsVnd]);
  const ms = (await ctx.pool.query(`INSERT INTO payment_milestones (code, contract_id, seq, description, planned_amount_before_vat, planned_total, planned_total_vnd, planned_date, created_by)
      VALUES ($1,$2,1,'Đợt 1',$3,$3,$3,$4,$5) RETURNING id`, [`PAY-PKG-${uniq()}`, ct, ttmsVnd, isoDate(10), mgr])).rows[0].id;
  await ctx.pool.query(`INSERT INTO payments (code, milestone_id, payment_type, status, request_date, amount, currency, fx_rate_to_vnd, amount_vnd, actual_date,
      payment_ref, requested_by, confirmed_by, confirmed_at) VALUES ($1,$2,'PARTIAL','PAID',CURRENT_DATE,$3,'VND',1,$3,CURRENT_DATE,'UNC-T',$4,$5,now())`,
  [`PMT-PKG-${uniq()}`, ms, paidVnd, mgr, await ctx.userId('finance')]);
  return { ttms: t, contract: ct };
};

describe('Procurement packages (Menu 06)', () => {
  let pkg: any; let root: any; let child: any; let planId: string;

  it('creates a project package with a PKG code, validates project, dates and completion; audits the change', async () => {
    const noProject = await ctx.api('manager', 'POST', G, { name: 'Gói dự án thiếu dự án', nature: 'PROJECT', requesting_department_id: itDept });
    expect(noProject.status).toBe(422);
    expect(noProject.body.error.code).toBe('PROJECT_REQUIRED');
    const badDates = await ctx.api('manager', 'POST', G, { name: 'Ngày sai', requesting_department_id: itDept, planned_start_date: isoDate(10), planned_completion_date: isoDate(1) });
    expect(badDates.body.error.code).toBe('INVALID_DATES');
    const r = await ctx.api('manager', 'POST', G, {
      name: 'Hiện đại hoá Core Banking', nature: 'PROJECT', project_board: 'Ban Dự án Core', fiscal_year: 2027, requesting_department_id: itDept,
      participating_department_ids: [procDept], category_id: cat, expense_type: 'CAPEX', contingency_vnd: '50000000', pic_id: await ctx.userId('buyer1'),
      purchaser_ids: [await ctx.userId('buyer2')], planned_start_date: isoDate(-30), planned_completion_date: isoDate(-1), required_golive_date: isoDate(60),
      risk_level: 'HIGH', status: 'IN_PROGRESS',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    pkg = r.body;
    expect(pkg.code).toMatch(/^PKG-2027-\d{4}$/);
    expect(pkg).toMatchObject({ nature: 'PROJECT', requesting_department_code: 'IT', pic_name: 'Hoàng Văn Em', is_delayed: true, can_manage: true, contingency_vnd: '50000000' });
    expect(pkg.participating_departments.map((d: any) => d.code)).toEqual(['PROC']);
    expect(pkg.purchasers.map((u: any) => u.full_name)).toEqual(['Đỗ Thị Hoa']);
    expect(pkg.financials).toMatchObject({ approved_budget_vnd: '0', allocated_vnd: '0', remaining_vnd: null, plan_count: 0, pr_count: 0 });
    const done = await ctx.api('manager', 'PATCH', `${G}/${pkg.id}`, { version: pkg.version, status: 'COMPLETED' });
    expect(done.body.error.code).toBe('COMPLETION_DATE_REQUIRED');
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'procurement_package' AND entity_id = $1`, [pkg.id]);
    expect(audit.rows.map((a) => a.action)).toEqual(['package.created']);
  });

  it('aggregates linked plans and PRs without double counting parent / child PRs or TTMS, contract and payment (AT-MN-18, AT-MN-19)', async () => {
    planId = await mkPlan('2000000000');
    root = await mkPr('1000000000');
    root = (await ctx.api('buyer1', 'POST', `${PR}/${root.id}/lines`, { item_name: 'Máy chủ', quantity: '10', est_unit_price: '100000000' })).body;
    const rootLine = root.lines[0].id;
    const c = await ctx.api('buyer1', 'POST', `${PR}/${root.id}/children`, { title: 'PR con máy chủ đợt 1', budget_amount: '400000000', split_criteria: 'DELIVERY', lines: [{ source_line_id: rootLine, quantity: '4' }] });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    child = c.body;
    await mkChain(rootLine, 300000000, 100000000);
    await mkChain(child.lines[0].id, 350000000, 50000000);

    let r = await ctx.api('manager', 'PUT', `${G}/${pkg.id}/plans/${planId}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    r = await ctx.api('manager', 'PUT', `${G}/${pkg.id}/prs/${root.id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // PR con cũng được liên kết vào cùng gói: không cộng thêm ngân sách / giá trị của PR con.
    r = await ctx.api('manager', 'PUT', `${G}/${pkg.id}/prs/${child.id}`);
    expect(r.status).toBe(200);
    expect(r.body.financials).toEqual({
      approved_budget_vnd: '2000000000', contingency_vnd: '50000000', allocated_vnd: '1000000000',
      in_approval_vnd: '0', committed_vnd: '650000000', ordered_vnd: '650000000', paid_vnd: '150000000',
      remaining_vnd: '1350000000', unallocated_vnd: '1000000000', plan_count: 1, pr_count: 2, pr_counted: 1,
    });
    // Truy xuất từ gói: PR chính / PR con, hàng hoá, TTMS/PO, hợp đồng, thanh toán, NCC.
    const prs = r.body.prs.items;
    expect(prs.map((x: any) => [x.code, x.linked, x.counted])).toEqual([[root.code, true, true], [child.code, true, false]]);
    expect(prs[1]).toMatchObject({ parent_code: root.code, split_criteria: 'DELIVERY', budget_amount_vnd: '400000000' });
    expect(r.body.plans.items[0]).toMatchObject({ id: planId, approved_amount_vnd: '2000000000' });
    expect(r.body.lines.map((l: any) => l.pr_code)).toEqual([root.code, child.code]);
    expect(r.body.ttms.items.map((t: any) => t.package_vnd).sort()).toEqual(['300000000', '350000000']);
    expect(r.body.contracts.items).toHaveLength(2);
    expect(r.body.payments.map((m: any) => m.paid_vnd).sort()).toEqual(['100000000', '50000000']);
    expect(r.body.vendors).toHaveLength(1);
    expect(r.body.history.map((h: any) => h.action)).toEqual(['package.pr_linked', 'package.pr_linked', 'package.plan_linked', 'package.created']);
  });

  it('blocks the same plan, or any PR of the same parent / child tree, in a second package', async () => {
    const other = (await ctx.api('manager', 'POST', G, { name: 'Gói khác', requesting_department_id: itDept })).body;
    const plan = await ctx.api('manager', 'PUT', `${G}/${other.id}/plans/${planId}`);
    expect(plan.status).toBe(422);
    expect(plan.body.error.code).toBe('PLAN_IN_OTHER_PACKAGE');
    // Gỡ PR con khỏi gói thứ nhất: PR con vẫn thuộc cây của PR chính đang ở gói thứ nhất nên vẫn bị chặn.
    expect((await ctx.api('manager', 'DELETE', `${G}/${pkg.id}/prs/${child.id}`)).status).toBe(200);
    const tree = await ctx.api('manager', 'PUT', `${G}/${other.id}/prs/${child.id}`);
    expect(tree.status).toBe(422);
    expect(tree.body.error.code).toBe('PR_TREE_IN_OTHER_PACKAGE');
    // Gói thứ nhất vẫn tính PR con qua PR chính (cây con), số liệu không đổi.
    const d = (await ctx.api('manager', 'GET', `${G}/${pkg.id}`)).body;
    expect(d.financials).toMatchObject({ committed_vnd: '650000000', pr_count: 1, pr_counted: 1 });
    expect(d.prs.items.find((x: any) => x.id === child.id)).toMatchObject({ linked: false, via_pr_id: root.id });
    const unknown = await ctx.api('manager', 'PUT', `${G}/${other.id}/prs/00000000-0000-4000-8000-000000000000`);
    expect(unknown.body.error.code).toBe('INVALID_PR');
  });

  it('applies read scope (404 outside), hides figures without pr.view_financial and limits who can manage', async () => {
    // Chuyên viên tham gia (purchaser_ids) xem được; chuyên viên khác tổ không thấy (404), cũng không có trong danh sách.
    expect((await ctx.api('buyer2', 'GET', `${G}/${pkg.id}`)).status).toBe(200);
    expect((await ctx.api('buyer3', 'GET', `${G}/${pkg.id}`)).status).toBe(404);
    const list = await ctx.api('buyer3', 'GET', G);
    expect(list.body.items.find((x: any) => x.id === pkg.id)).toBeUndefined();
    // Đơn vị yêu cầu (IT) xem gói của đơn vị mình nhưng không có số liệu tài chính (pr.view_financial chỉ own).
    const req = await ctx.api('requestor', 'GET', `${G}/${pkg.id}`);
    expect(req.status).toBe(200);
    expect(req.body).toMatchObject({ financials: null, contingency_vnd: null, can_view_financial: false, can_manage: false });
    expect(req.body.plans.items[0]?.approved_amount_vnd ?? null).toBeNull();
    // Pháp chế, quản trị hệ thống: không có package.read.
    expect((await ctx.api('legal', 'GET', G)).status).toBe(403);
    expect((await ctx.api('admin', 'GET', `${G}/${pkg.id}`)).status).toBe(403);
    // Tài chính đọc toàn bộ, có số liệu; không sửa được.
    const fin = await ctx.api('finance', 'GET', `${G}/${pkg.id}`);
    expect(fin.body.financials.paid_vnd).toBe('150000000');
    expect((await ctx.api('finance', 'PATCH', `${G}/${pkg.id}`, { version: fin.body.version, remarks: 'x' })).status).toBe(403);
    // Chuyên viên tham gia xem được nhưng không quản lý (own = người tạo / PIC / quản lý mua sắm); PIC thì sửa được.
    expect((await ctx.api('buyer2', 'PATCH', `${G}/${pkg.id}`, { version: fin.body.version, remarks: 'x' })).status).toBe(403);
    const pic = await ctx.api('buyer1', 'PATCH', `${G}/${pkg.id}`, { version: fin.body.version, progress_pct: 40 });
    expect(pic.status, JSON.stringify(pic.body)).toBe(200);
    expect(pic.body.progress_pct).toBe(40);
    const stale = await ctx.api('manager', 'PATCH', `${G}/${pkg.id}`, { version: fin.body.version, remarks: 'cũ' });
    expect(stale.status).toBe(409);
    // Chuyên viên tự tạo gói: mặc định là PIC nên quản lý được gói của mình.
    const own = await ctx.api('buyer3', 'POST', G, { name: 'Gói của chuyên viên', requesting_department_id: procDept });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    expect(own.body).toMatchObject({ pic_name: 'Vũ Quốc Huy', can_manage: true });
    expect((await ctx.api('buyer3', 'DELETE', `${G}/${own.body.id}?version=${own.body.version}`)).status).toBe(204);
    expect((await ctx.api('buyer3', 'GET', `${G}/${own.body.id}`)).status).toBe(404);
  });

  it('filters by nature, stage and delay, and opens the Menu 06 submenus', async () => {
    const delayed = (await ctx.api('manager', 'GET', `${G}?delayed=true`)).body.items.map((x: any) => x.id);
    expect(delayed).toContain(pkg.id);
    expect((await ctx.api('manager', 'GET', `${G}?delayed=false`)).body.items.map((x: any) => x.id)).not.toContain(pkg.id);
    expect((await ctx.api('manager', 'GET', `${G}?nature=PROJECT&stage=ACTIVE`)).body.items.map((x: any) => x.id)).toContain(pkg.id);
    expect((await ctx.api('manager', 'GET', `${G}?stage=AWAITING`)).body.items.map((x: any) => x.id)).not.toContain(pkg.id);
    const row = (await ctx.api('manager', 'GET', `${G}?q=${encodeURIComponent(pkg.code)}`)).body.items[0];
    expect(row).toMatchObject({ id: pkg.id, pr_count: 1, plan_count: 1 });
    expect(row.financials.committed_vnd).toBe('650000000');
    expect((await ctx.api('manager', 'GET', `${G}?sort=bogus`)).status).toBe(400);

    const nav = (await ctx.api('manager', 'GET', '/api/v1/navigation')).body;
    const m06 = nav.items.find((m: any) => m.code === 'M06_PACKAGE');
    expect(m06.children.map((c: any) => c.code)).toEqual(['M06_OVERVIEW', 'M06_LIST', 'M06_PROJECT', 'M06_CENTRALIZED', 'M06_CONSOLIDATED', 'M06_BY_UNIT',
      'M06_BY_CATEGORY', 'M06_ACTIVE', 'M06_DELAYED', 'M06_COMPLETED', 'M06_AWAITING', 'M06_DASHBOARD', 'M06_TYPES']); // MN-7: Package Dashboard (sort 12)
    // Pháp chế không có package.read: chỉ còn Loại gói (master.read).
    const legal = (await ctx.api('legal', 'GET', '/api/v1/navigation')).body.items.find((m: any) => m.code === 'M06_PACKAGE');
    expect(legal.children.map((c: any) => c.code)).toEqual(['M06_TYPES']);
  });
});
