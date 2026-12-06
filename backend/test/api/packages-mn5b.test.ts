import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

// Phase MN-5b (REQ-MN-029…034): tab Phê duyệt / Giao hàng & nghiệm thu / Mốc tiến độ / Công việc / Rủi ro / Tài liệu,
// Savings của gói, dòng tiền theo gói và Tổng quan gói.
let ctx: Ctx; let cat: string; let itDept: string; let mgr: string; let vendor: string;
const G = '/api/v1/procurement-packages';
const uniq = () => Math.random().toString(36).slice(2, 8).toUpperCase();

beforeAll(async () => {
  ctx = await createCtx();
  cat = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  itDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'IT'`)).rows[0].id;
  mgr = await ctx.userId('manager');
  vendor = (await ctx.pool.query(`SELECT id FROM vendors WHERE status = 'ACTIVE' ORDER BY code LIMIT 1`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

describe('Package tabs and overview (MN-5b)', () => {
  let pkg: any; let pr: any; let contract: string;

  it('reads approvals, tasks, deliveries / acceptances and documents from source records of the package', async () => {
    const r = await ctx.api('buyer1', 'POST', '/api/v1/prs', {
      title: 'PR cho tab gói', pr_type: 'it', expense_type: 'CAPEX', category_id: cat, budget_amount: '500000000', currency: 'VND', deadline: isoDate(40),
    });
    pr = r.body;
    pr = (await ctx.api('buyer1', 'POST', `/api/v1/prs/${pr.id}/lines`, { item_name: 'Máy chủ', quantity: '1', est_unit_price: '300000000' })).body;
    const line = pr.lines[0].id;
    // Nguồn: bước duyệt PR, task, TTMS + bước duyệt, hợp đồng + giao hàng + nghiệm thu, tài liệu PR.
    await ctx.pool.query(`INSERT INTO pr_approvals (pr_id, round_no, step_no, required_role_code, status, approver_id, decided_at) VALUES ($1,1,1,'TEAM_LEAD','approved',$2,now())`,
      [pr.id, await ctx.userId('lead.it')]);
    const task = await ctx.api('manager', 'POST', '/api/v1/tasks', { title: 'Khảo sát giá máy chủ', pr_id: pr.id, assignee_id: await ctx.userId('buyer1'), deadline: isoDate(1) });
    expect(task.status, JSON.stringify(task.body)).toBe(201);
    await ctx.pool.query('UPDATE tasks SET deadline = $2 WHERE id = $1', [task.body.id, isoDate(-2)]);
    const t = (await ctx.pool.query(`INSERT INTO ttms (code, title, status, prepared_by, approved_at) VALUES ($1,'TTMS tab gói','APPROVED',$2,now()) RETURNING id`, [`TTMS-5B-${uniq()}`, mgr])).rows[0].id;
    await ctx.pool.query(`INSERT INTO ttms_approvals (ttms_id, round_no, stage, step_no, required_role_code, status, decided_by, doc_version, decided_at)
      VALUES ($1,1,'INTERNAL',1,'MANAGER','approved',$2,1,now())`, [t, mgr]);
    const tl = (await ctx.pool.query(`INSERT INTO ttms_lines (ttms_id, pr_line_id, vendor_id, quantity, unit_price, currency, fx_rate_to_vnd, vat_rate,
      amount_before_vat, vat_amount, total_amount, total_vnd) VALUES ($1,$2,$3,1,280000000,'VND',1,0,280000000,0,280000000,280000000) RETURNING id`, [t, line, vendor])).rows[0].id;
    contract = (await ctx.pool.query(`INSERT INTO contracts (code, doc_type, contract_no, title, vendor_id, currency, fx_rate_to_vnd, total_value, total_vnd, status, signed_date, owner_id, created_by)
      VALUES ($1,'CONTRACT',$1,'HĐ tab gói',$2,'VND',1,280000000,280000000,'ACTIVE',$3,$4,$4) RETURNING id`, [`HD-5BT-${uniq()}`, vendor, isoDate(-10), mgr])).rows[0].id;
    const cl = (await ctx.pool.query(`INSERT INTO contract_lines (contract_id, ttms_line_id, quantity, amount_before_vat, vat_amount, total_amount, total_vnd)
      VALUES ($1,$2,1,280000000,0,280000000,280000000) RETURNING id`, [contract, tl])).rows[0].id;
    const ms = (await ctx.pool.query(`INSERT INTO payment_milestones (code, contract_id, seq, description, planned_amount_before_vat, planned_total, planned_total_vnd, planned_date, created_by)
      VALUES ($1,$2,1,'Thanh toán 100%',280000000,280000000,280000000,$3,$4) RETURNING id`, [`PAY-5BT-${uniq()}`, contract, isoDate(20), mgr])).rows[0].id;
    const dl = (await ctx.pool.query(`INSERT INTO deliveries (code, contract_id, delivery_date, status, recorded_by) VALUES ($1,$2,$3,'RECORDED',$4) RETURNING id`,
      [`DLV-5B-${uniq()}`, contract, isoDate(-3), mgr])).rows[0].id;
    await ctx.pool.query(`INSERT INTO delivery_lines (delivery_id, contract_line_id, quantity) VALUES ($1,$2,1)`, [dl, cl]);
    await ctx.pool.query(`INSERT INTO acceptances (code, contract_id, milestone_id, acceptance_type, status, created_by, decided_by, decided_at)
      VALUES ($1,$2,$3,'GOODS','ACCEPTED',$4,$4,now())`, [`ACC-5BT-${uniq()}`, contract, ms, mgr]);
    await ctx.pool.query(`INSERT INTO documents (entity, entity_id, doc_kind, filename, mime_type, size_bytes, sha256, storage_key, uploaded_by)
      VALUES ('pr',$1,'SPEC','yeu-cau-ky-thuat.pdf','application/pdf',1024,$2,$3,$4)`, [pr.id, 'a'.repeat(64), `test/${uniq()}`, await ctx.userId('buyer1')]);

    const g = await ctx.api('manager', 'POST', G, {
      name: 'Gói hạ tầng tab MN-5b', requesting_department_id: itDept, fiscal_year: 2027, pic_id: await ctx.userId('buyer1'),
      planned_start_date: isoDate(-20), planned_completion_date: isoDate(60), status: 'IN_PROGRESS',
    });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    const linked = await ctx.api('manager', 'PUT', `${G}/${g.body.id}/prs/${pr.id}`);
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    pkg = linked.body;
    expect(pkg.approvals.map((a: any) => a.source)).toEqual(['PR', 'TTMS']);
    expect(pkg.tasks).toHaveLength(1);
    expect(pkg.tasks[0]).toMatchObject({ title: 'Khảo sát giá máy chủ', overdue: true, pr_code: pr.code });
    expect(pkg.deliveries).toHaveLength(1);
    expect(pkg.deliveries[0]).toMatchObject({ status: 'RECORDED', line_count: 1 });
    expect(pkg.acceptances[0]).toMatchObject({ status: 'ACCEPTED', acceptance_type: 'GOODS' });
    expect(pkg.documents.map((d: any) => [d.entity, d.filename, d.source_code])).toEqual([['pr', 'yeu-cau-ky-thuat.pdf', pr.code]]);
    expect(pkg.documents[0].storage_key).toBeUndefined();
    const keys = pkg.milestones.system.map((s: any) => s.key);
    expect(keys).toEqual(expect.arrayContaining(['PACKAGE_START', 'PACKAGE_COMPLETION', 'TTMS_APPROVED', 'CONTRACT_SIGNED', 'ACCEPTED']));
    expect(pkg.payments[0]).toMatchObject({ due_basis: 'FIXED_DATE', due_date: isoDate(20) });
  });

  it('manages package milestones and risks with package.manage, version check and audit; viewers cannot edit', async () => {
    const add = await ctx.api('manager', 'POST', `${G}/${pkg.id}/milestones`, { name: 'Hoàn tất RFP', planned_date: isoDate(-5), owner_id: await ctx.userId('buyer1') });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    let m = add.body.milestones.items[0];
    expect(m).toMatchObject({ name: 'Hoàn tất RFP', overdue: true, delay_days: 5, owner_name: 'Hoàng Văn Em' });
    const stale = await ctx.api('manager', 'PATCH', `${G}/${pkg.id}/milestones/${m.id}`, { version: m.version + 1, actual_date: isoDate(-1) });
    expect(stale.status).toBe(409);
    const done = await ctx.api('manager', 'PATCH', `${G}/${pkg.id}/milestones/${m.id}`, { version: m.version, actual_date: isoDate(-1) });
    m = done.body.milestones.items[0];
    expect(m).toMatchObject({ actual_date: isoDate(-1), overdue: false, delay_days: 4 });

    const r1 = await ctx.api('manager', 'POST', `${G}/${pkg.id}/risks`, { title: 'NCC chậm giao máy chủ', likelihood: 4, impact: 5, mitigation: 'Phạt chậm giao, NCC dự phòng', due_date: isoDate(-1) });
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    await ctx.api('manager', 'POST', `${G}/${pkg.id}/risks`, { title: 'Tỷ giá biến động', likelihood: 2, impact: 2 });
    const det = (await ctx.api('manager', 'GET', `${G}/${pkg.id}`)).body;
    expect(det.risks.items.map((x: any) => [x.title, x.score, x.level])).toEqual([['NCC chậm giao máy chủ', 20, 'CRITICAL'], ['Tỷ giá biến động', 4, 'MEDIUM']]);
    expect(det.risks).toMatchObject({ open: 2, high_open: 1 });
    expect(det.risks.items[0].overdue).toBe(true);
    const bad = await ctx.api('manager', 'POST', `${G}/${pkg.id}/risks`, { title: 'Sai thang điểm', likelihood: 6, impact: 1 });
    expect(bad.status).toBe(400);

    const viewer = await ctx.api('requestor', 'POST', `${G}/${pkg.id}/risks`, { title: 'Không được thêm', likelihood: 1, impact: 1 });
    expect(viewer.status).toBe(403);
    const view = await ctx.api('requestor', 'GET', `${G}/${pkg.id}`);
    expect(view.status).toBe(200);
    expect(view.body.risks.items).toHaveLength(2);
    expect(view.body.savings).toBeNull();
    const buyer2 = await ctx.api('buyer2', 'PATCH', `${G}/${pkg.id}/risks/${det.risks.items[1].id}`, { version: 1, status: 'CLOSED' });
    expect([403, 404]).toContain(buyer2.status);
    const del = await ctx.api('manager', 'DELETE', `${G}/${pkg.id}/risks/${det.risks.items[1].id}`);
    expect(del.body.risks.items).toHaveLength(1);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'procurement_package' AND entity_id = $1 ORDER BY occurred_at, id`, [pkg.id]);
    expect(audit.rows.map((a) => a.action)).toEqual(expect.arrayContaining(['package.milestone_added', 'package.milestone_updated', 'package.risk_added', 'package.risk_deleted']));
  });

  it('cash flow by package needs financial visibility; overview aggregates packages in scope', async () => {
    const cf = await ctx.api('manager', 'GET', `/api/v1/contracts/cash-flow?package_id=${pkg.id}`);
    expect(cf.status, JSON.stringify(cf.body)).toBe(200);
    expect(cf.body).toMatchObject({ contracts: 1, totals: { planned: '280000000', actual: '0', outstanding: '280000000' } });
    const hidden = await ctx.api('requestor', 'GET', `/api/v1/contracts/cash-flow?package_id=${pkg.id}`);
    expect(hidden.status).toBe(403);
    expect(hidden.body.error.code).toBe('FINANCIAL_HIDDEN');
    const outsider = await ctx.api('buyer3', 'GET', `/api/v1/contracts/cash-flow?package_id=${pkg.id}`);
    expect(outsider.status).toBe(404);

    const ov = await ctx.api('manager', 'GET', `${G}/overview`);
    expect(ov.status, JSON.stringify(ov.body)).toBe(200);
    expect(ov.body.total).toBeGreaterThanOrEqual(1);
    expect(ov.body.by_status.find((s: any) => s.key === 'IN_PROGRESS').count).toBeGreaterThanOrEqual(1);
    expect(ov.body.high_risk.map((x: any) => x.id)).toContain(pkg.id);
    expect(ov.body.financials.packages_counted).toBe(ov.body.total);
    const req = await ctx.api('requestor', 'GET', `${G}/overview`);
    expect(req.status).toBe(200);
    expect(req.body.financials).toBeNull();
    expect((await ctx.api('legal', 'GET', `${G}/overview`)).status).toBe(403);
  });
});
