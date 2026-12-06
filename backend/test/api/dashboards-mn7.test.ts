import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

// Phase MN-7: Package Dashboard (dataset `package` + mẫu PACKAGE_DASHBOARD, REQ-MN-003 §3.5 phần gói) và
// Dashboard tuỳ chỉnh ẩn / hiện widget, sắp xếp lại bố cục (AT-MN-28, 29).
let ctx: Ctx; let itDept: string; let mgr: string; let pkgCode: string; let pkgId: string;
const A = '/api/v1/analytics';
const YEAR = 2093;
const uniq = () => Math.random().toString(36).slice(2, 8).toUpperCase();
const q = (user: string, body: Record<string, unknown>) => ctx.api(user, 'POST', `${A}/query`, body);
const yearF = { field: 'fiscal_year', op: 'eq', value: YEAR };
/** Ghi phản hồi API thật làm fixture cho widget test Flutter (DUMP_FIXTURES=<thư mục>). */
const dump = (name: string, body: unknown) => {
  if (process.env.DUMP_FIXTURES) writeFileSync(join(process.env.DUMP_FIXTURES, `mn7_${name}.json`), JSON.stringify(body, null, 2) + '\n');
};

beforeAll(async () => {
  ctx = await createCtx();
  itDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'IT'`)).rows[0].id;
  mgr = await ctx.userId('manager');
  pkgCode = `PKG-T7-${uniq()}`;
  // Gói chậm (quá ngày dự kiến hoàn thành), dự phòng 50 triệu, liên kết gói kế hoạch 500 triệu, 1 mốc quá hạn, 1 rủi ro cao đang mở.
  pkgId = (await ctx.pool.query(
    `INSERT INTO procurement_packages (code, name, fiscal_year, requesting_department_id, contingency_vnd, planned_start_date, planned_completion_date, progress_pct, status, created_by, pic_id)
     VALUES ($1, 'Gói dashboard MN-7', $2, $3, 50000000, $4, $5, 40, 'IN_PROGRESS', $6, $6) RETURNING id`,
    [pkgCode, YEAR, itDept, isoDate(-60), isoDate(-5), mgr])).rows[0].id;
  const plan = (await ctx.pool.query(
    `INSERT INTO plan_items (code, fiscal_year, name, department_id, expense_type, currency, fx_rate_to_vnd, approved_amount, approved_amount_vnd, status, created_by)
     VALUES ($1, $2, 'Kế hoạch gói MN-7', $3, 'CAPEX', 'VND', 1, 500000000, 500000000, 'APPROVED', $4) RETURNING id`, [`KH-T7-${uniq()}`, YEAR, itDept, mgr])).rows[0].id;
  await ctx.pool.query(`INSERT INTO package_plan_links (package_id, plan_item_id, created_by) VALUES ($1, $2, $3)`, [pkgId, plan, mgr]);
  await ctx.pool.query(`INSERT INTO package_milestones (package_id, name, planned_date, created_by) VALUES ($1, 'Ký hợp đồng', $2, $3), ($1, 'Go-live', $4, $3)`,
    [pkgId, isoDate(-3), mgr, isoDate(30)]);
  await ctx.pool.query(`INSERT INTO package_risks (package_id, title, likelihood, impact, status, created_by) VALUES ($1, 'Chậm giao hàng', 3, 4, 'OPEN', $2), ($1, 'Rủi ro nhỏ', 1, 2, 'OPEN', $2)`,
    [pkgId, mgr]);
});
afterAll(async () => { await closeCtx(ctx); });

describe('Package dataset (Package Dashboard)', () => {
  it('counts delay, overdue milestones and high risks; money only for viewers with pr.view_financial on the package', async () => {
    const measures = ['packages', 'active', 'delayed', 'overdue_milestones', 'open_risks', 'high_risks', 'avg_progress', 'plan_budget_vnd', 'contingency_vnd'];
    const m = await q('manager', { dataset: 'package', measures, filters: [yearF] });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    const r = m.body.rows[0];
    expect(r).toMatchObject({ packages: 1, active: 1, delayed: 1, overdue_milestones: 1, open_risks: 2, high_risks: 1 });
    expect(Number(r.avg_progress)).toBe(40);
    expect(BigInt(String(r.plan_budget_vnd).split('.')[0])).toBe(500000000n);
    expect(BigInt(String(r.contingency_vnd).split('.')[0])).toBe(50000000n);

    // Quản trị Mua sắm xem được gói (package.read all) nhưng không có pr.view_financial: chỉ số tiền bị ẩn (null), không lộ số.
    const pa = (await q('proc.admin', { dataset: 'package', measures, filters: [yearF] })).body.rows[0];
    expect(pa.packages).toBe(1);
    expect(pa.plan_budget_vnd).toBeNull();
    expect(pa.contingency_vnd).toBeNull();

    // Chuyên viên (phạm vi own): chưa tham gia gói thì không thấy; là PIC thì thấy cả tài chính (pr.view_financial own).
    expect((await q('buyer1', { dataset: 'package', measures: ['packages'], filters: [yearF] })).body.rows[0].packages).toBe(0);
    await ctx.pool.query(`UPDATE procurement_packages SET pic_id = $2 WHERE id = $1`, [pkgId, await ctx.userId('buyer1')]);
    const b = (await q('buyer1', { dataset: 'package', measures: ['packages', 'plan_budget_vnd'], filters: [yearF] })).body.rows[0];
    expect(b.packages).toBe(1);
    expect(BigInt(String(b.plan_budget_vnd).split('.')[0])).toBe(500000000n);
    await ctx.pool.query(`UPDATE procurement_packages SET pic_id = $2 WHERE id = $1`, [pkgId, mgr]);

    // Đếm khớp với dữ liệu gốc (Trưởng phòng phạm vi all).
    const all = (await q('manager', { dataset: 'package', measures: ['packages'] })).body.rows[0].packages;
    expect(all).toBe((await ctx.pool.query(`SELECT count(*)::int AS n FROM procurement_packages WHERE deleted_at IS NULL`)).rows[0].n);
    // Quản trị hệ thống không có dashboard.read.
    expect((await q('admin', { dataset: 'package', measures: ['packages'] })).status).toBe(403);
  });

  it('drills down to the package record and groups by schedule state', async () => {
    const g = await q('manager', { dataset: 'package', measures: ['packages'], dimensions: [{ key: 'schedule' }], filters: [yearF] });
    expect(g.body.rows).toEqual([expect.objectContaining({ schedule: 'DELAYED', packages: 1 })]);
    const dr = await ctx.api('manager', 'POST', `${A}/drill`, { dataset: 'package', measure: 'delayed', filters: [yearF] });
    expect(dr.status, JSON.stringify(dr.body)).toBe(200);
    expect(dr.body.entity).toBe('package');
    expect(dr.body.items.map((x: any) => x.code)).toEqual([pkgCode]);
  });

  it('ships the PACKAGE_DASHBOARD template and opens it from Menu 06', async () => {
    const d = (await ctx.pool.query(`SELECT id FROM dashboards WHERE code = 'PACKAGE_DASHBOARD' AND is_template`)).rows[0];
    expect(d).toBeTruthy();
    const data = await ctx.api('manager', 'POST', `${A}/dashboards/${d.id}/data`, { filters: [yearF] });
    expect(data.status).toBe(200);
    dump('package_dashboard', (await ctx.api('manager', 'GET', `${A}/dashboards/${d.id}`)).body);
    dump('package_dashboard_data', data.body);
    dump('datasets', (await ctx.api('manager', 'GET', `${A}/datasets`)).body);
    dump('dashboards', (await ctx.api('manager', 'GET', `${A}/dashboards`)).body);
    expect(data.body.widgets.every((w: any) => w.status === 'OK')).toBe(true);
    const delayed = data.body.widgets.find((w: any) => w.id === 'w2');
    expect(delayed.result.rows[0].delayed).toBe(1);
    const nav = (await ctx.api('manager', 'GET', '/api/v1/navigation')).body.items.find((m: any) => m.code === 'M06_PACKAGE');
    expect(nav.children.find((c: any) => c.code === 'M06_DASHBOARD')).toMatchObject({ route: '/package-dashboard' });
  });
});

describe('Custom dashboard show / hide and reorder (AT-MN-28, 29)', () => {
  it('keeps hidden widgets in the layout without querying them, saves a new order, rejects layouts off the grid', async () => {
    const w = (id: string, title: string, measure: string, x: number, y: number, hidden?: boolean) => ({
      id, title_vi: title, title_en: title, chart: 'kpi_card', query: { dataset: 'package', measures: [measure] }, layout: { x, y, w: 6, h: 2 }, ...(hidden ? { hidden } : {}),
    });
    const c = await ctx.api('manager', 'POST', `${A}/dashboards`, { name_vi: `Dashboard MN-7 ${uniq()}`, widgets: [w('a', 'Gói', 'packages', 0, 0), w('b', 'Chậm', 'delayed', 6, 0, true)] });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const data = (await ctx.api('manager', 'POST', `${A}/dashboards/${c.body.id}/data`, {})).body.widgets;
    expect(data.find((x: any) => x.id === 'a').status).toBe('OK');
    expect(data.find((x: any) => x.id === 'b')).toEqual({ id: 'b', status: 'HIDDEN' });

    // Hiện lại "Chậm" và đưa lên đầu.
    const p = await ctx.api('manager', 'PATCH', `${A}/dashboards/${c.body.id}`, { version: c.body.version, widgets: [w('b', 'Chậm', 'delayed', 0, 0), w('a', 'Gói', 'packages', 6, 0)] });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const got = (await ctx.api('manager', 'GET', `${A}/dashboards/${c.body.id}`)).body.widgets;
    expect(got.map((x: any) => [x.id, x.layout.x, x.hidden ?? false])).toEqual([['b', 0, false], ['a', 6, false]]);
    const audit = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE entity_id = $1`, [c.body.id]);
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(2);

    const bad = await ctx.api('manager', 'PATCH', `${A}/dashboards/${c.body.id}`, { version: p.body.version, widgets: [{ ...w('a', 'Gói', 'packages', 8, 0) }] });
    expect(bad.body.error.code).toBe('INVALID_LAYOUT');
    // Người khác không sửa được dashboard riêng của Trưởng phòng.
    expect((await ctx.api('director', 'PATCH', `${A}/dashboards/${c.body.id}`, { version: p.body.version, widgets: [] })).status).toBe(404);
  });
});
