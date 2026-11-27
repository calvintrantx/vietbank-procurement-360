import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadPrincipal } from '../../src/core/rbac/policy.js';
import { DASHBOARD_TEMPLATES } from '../../src/db/seed-dashboards.js';
import { dashboardData, runDueReports } from '../../src/modules/analytics/service.js';
import { milestoneFigures } from '../../src/modules/contracts/service.js';
import { loadCalendar } from '../../src/modules/pr/intake-sla.js';
import { businessDaysBetween, computeSla } from '../../src/modules/sla/calendar.js';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

let ctx: Ctx;
const A = '/api/v1/analytics';
const today = () => new Date().toISOString().slice(0, 10);
const q = (user: string, body: unknown) => ctx.api(user, 'POST', `${A}/query`, body);

beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

describe('SQL calendar and derived views match the application logic', () => {
  it('vb_business_days equals businessDaysBetween, including holidays and weekends', async () => {
    const cal = await loadCalendar(ctx.pool as any);
    const pairs: [string, string][] = [['2026-01-01', '2026-01-31'], ['2026-04-25', '2026-05-06'], ['2026-09-01', '2026-09-03'], ['2026-12-31', '2026-12-31'],
      ['2026-02-10', '2026-02-01'], ['2025-12-20', '2026-01-10'], ['2026-08-28', '2026-09-08']];
    // + 300 cặp ngày giả ngẫu nhiên (cố định) trong 2025-2027
    let seed = 7;
    const rnd = () => { seed = (seed * 48271) % 2147483647; return seed; };
    const day = (n: number) => new Date(Date.UTC(2025, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
    for (let i = 0; i < 300; i++) { const a = rnd() % 1000; pairs.push([day(a), day(a + (rnd() % 120))]); }
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM holidays')).rows[0].n).toBeGreaterThan(5);
    for (const [a, b] of pairs) {
      const r = await ctx.pool.query('SELECT vb_business_days($1::date, $2::date) AS n', [a, b]);
      expect(r.rows[0].n, `${a} → ${b}`).toBe(businessDaysBetween(a, b, cal));
    }
  });

  it('v_pr_sla gives the same elapsed days and state as computeSla for every milestone', async () => {
    const cal = await loadCalendar(ctx.pool as any);
    const ratio = Number((await ctx.pool.query(`SELECT value FROM system_settings WHERE key = 'sla.at_risk_ratio'`)).rows[0]?.value ?? 0.8);
    const ms = (await ctx.pool.query(`SELECT m.pr_id, m.milestone_code AS code, m.seq, m.target_days, m.status, m.actual_start, m.actual_end, m.planned_end FROM pr_sla_milestones m`)).rows;
    const pauses = (await ctx.pool.query(`SELECT pr_id, milestone_code, waiting_party, start_date, end_date, status FROM sla_pauses`)).rows;
    const view = new Map((await ctx.pool.query('SELECT pr_id, milestone_code, elapsed_days, paused_days, variance_days, state FROM v_pr_sla')).rows
      .map((r) => [`${r.pr_id}:${r.milestone_code}`, r]));
    expect(ms.length).toBeGreaterThan(50);
    expect(pauses.some((x) => x.status === 'APPROVED')).toBe(true);
    let checked = 0;
    for (const prId of new Set(ms.map((m) => m.pr_id))) {
      const mine = ms.filter((m) => m.pr_id === prId);
      const res = computeSla(mine, pauses.filter((x) => x.pr_id === prId), today(), cal, ratio > 0 && ratio <= 1 ? ratio : 0.8);
      for (const m of res.milestones) {
        const v = view.get(`${prId}:${m.code}`);
        expect([v.state, v.elapsed_days, v.paused_days, v.variance_days], `${prId}:${m.code}`).toEqual([m.state, m.elapsed_days, m.paused_days, m.variance_days]);
        checked++;
      }
    }
    expect(checked).toBe(ms.length);
  });

  it('v_payment_milestones gives the same paid / outstanding / status / delay as milestoneFigures', async () => {
    const ms = (await ctx.pool.query('SELECT * FROM payment_milestones')).rows;
    const pays = (await ctx.pool.query('SELECT * FROM payments')).rows;
    const view = new Map((await ctx.pool.query('SELECT id, paid, derived_status, delay_days, last_paid_date FROM v_payment_milestones')).rows.map((r) => [r.id, r]));
    expect(ms.length).toBeGreaterThan(0);
    for (const m of ms) {
      const f = milestoneFigures(m, pays, today());
      const v = view.get(m.id);
      expect([v.derived_status, Number(v.paid).toFixed(2), v.delay_days, v.last_paid_date], m.code).toEqual([f.derived_status, Number(f.paid_to_date).toFixed(2), f.delay_days, f.last_paid_date]);
    }
  });
});

describe('Data source catalog and permissions', () => {
  it('lists only permitted data sources, each measure with a definition, formula and source', async () => {
    const r = await ctx.api('manager', 'GET', `${A}/datasets`);
    expect(r.status).toBe(200);
    const keys = r.body.items.map((d: any) => d.key);
    expect(keys).toEqual(expect.arrayContaining(['pr', 'pr_line', 'sla', 'task', 'ttms', 'approval', 'spend', 'plan', 'contract', 'payment_milestone', 'payment', 'kpi', 'workload']));
    expect(keys).not.toContain('audit'); // Trưởng phòng không có audit.read
    for (const ds of r.body.items) {
      expect(ds.source.length, ds.key).toBeGreaterThan(3);
      for (const ms of ds.measures) { expect(ms.definition.length, `${ds.key}.${ms.key}`).toBeGreaterThan(10); expect(ms.formula.length).toBeGreaterThan(3); }
    }
    expect((await ctx.api('auditor', 'GET', `${A}/datasets`)).body.items.map((d: any) => d.key)).toContain('audit');
    const buyer = (await ctx.api('buyer1', 'GET', `${A}/datasets`)).body.items.map((d: any) => d.key);
    expect(buyer).not.toContain('audit');
    expect((await q('buyer1', { dataset: 'audit', measures: ['events'] })).body.error.code).toBe('DATASET_FORBIDDEN');
    expect((await ctx.api('admin', 'GET', `${A}/datasets`)).status).toBe(403);
  });

  it('rejects unknown keys and keeps injection attempts as plain values', async () => {
    expect((await q('manager', { dataset: 'pr', measures: ['nope'] })).body.error.code).toBe('UNKNOWN_MEASURE');
    expect((await q('manager', { dataset: 'pr', measures: ['pr_count'], dimensions: [{ key: 'nope' }] })).body.error.code).toBe('UNKNOWN_DIMENSION');
    expect((await q('manager', { dataset: 'pr', measures: ['pr_count'], dimensions: [{ key: 'status', grain: 'month' }] })).body.error.code).toBe('INVALID_GRAIN');
    expect((await q('manager', { dataset: 'pr', measures: ['pr_count; DROP TABLE users'] })).status).toBe(400);
    const inj = await q('manager', { dataset: 'pr', measures: ['pr_count'], filters: [{ field: 'status', op: 'eq', value: "x' OR '1'='1" }] });
    expect(inj.status).toBe(200);
    expect(inj.body.rows[0].pr_count).toBe(0);
    expect((await q('manager', { dataset: 'pr', measures: ['pr_count'], filters: [{ field: 'deadline', op: 'gte', value: 'not-a-date' }] })).body.error.code).toBe('INVALID_FILTER');
    expect((await q('manager', { dataset: 'pr', measures: ['pr_count'], sort: [{ field: 'budget_vnd' }] })).body.error.code).toBe('INVALID_SORT');
  });
});

describe('Dashboard accuracy (numbers come from the database, within the viewer\'s scope)', () => {
  it('matches the PR and task lists of each user', async () => {
    for (const user of ['manager', 'lead.it', 'buyer1', 'requestor']) {
      const list = await ctx.api(user, 'GET', '/api/v1/prs?page_size=1');
      const r = await q(user, { dataset: 'pr', measures: ['pr_count'] });
      expect(r.status, user).toBe(200);
      expect(r.body.rows[0].pr_count, user).toBe(list.body.total);
    }
    for (const user of ['manager', 'lead.it', 'buyer1']) {
      const list = await ctx.api(user, 'GET', '/api/v1/tasks?page_size=1');
      expect((await q(user, { dataset: 'task', measures: ['tasks'] })).body.rows[0].tasks, user).toBe(list.body.total);
    }
  });

  it('counts parent / child PRs once and adds budget only from the root PR', async () => {
    const cat = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
    const mk = async (title: string, budget: string) => {
      const r = await ctx.api('lead.it', 'POST', '/api/v1/prs', { title, pr_type: 'it', expense_type: 'OPEX', category_id: cat, budget_amount: budget, currency: 'VND', deadline: isoDate(30) });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body;
    };
    const parent = await mk('Dashboard PR cha', '900000000');
    const c1 = await mk('Dashboard PR con 1', '500000000');
    const c2 = await mk('Dashboard PR con 2', '300000000');
    await ctx.pool.query('UPDATE purchase_requests SET parent_id = $1 WHERE id = ANY($2::uuid[])', [parent.id, [c1.id, c2.id]]);
    const r = await q('manager', { dataset: 'pr', measures: ['pr_count', 'work_items', 'budget_vnd'], filters: [{ field: 'code', op: 'in', value: [parent.code, c1.code, c2.code] }] });
    expect(r.body.rows[0]).toEqual({ pr_count: 3, work_items: 2, budget_vnd: '900000000' });
    const byLevel = await q('manager', { dataset: 'pr', measures: ['pr_count'], dimensions: [{ key: 'hierarchy' }], filters: [{ field: 'code', op: 'in', value: [parent.code, c1.code, c2.code] }] });
    expect(byLevel.body.rows).toEqual([{ hierarchy: 'CHILD', pr_count: 2 }, { hierarchy: 'PARENT', pr_count: 1 }]);
    // Drill-down về đúng hồ sơ gốc
    const dr = await ctx.api('manager', 'POST', `${A}/drill`, { dataset: 'pr', filters: [{ field: 'code', op: 'in', value: [parent.code, c1.code, c2.code] }], point: [{ key: 'hierarchy', value: 'CHILD' }] });
    expect(dr.status).toBe(200);
    expect(dr.body).toMatchObject({ entity: 'pr', total: 2 });
    expect(dr.body.items.map((x: any) => x.code).sort()).toEqual([c1.code, c2.code].sort());
    // Ngoài phạm vi: người khác không thấy các PR này
    const other = await q('buyer3', { dataset: 'pr', measures: ['pr_count'], filters: [{ field: 'code', op: 'in', value: [parent.code] }] });
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    expect(other.body.rows[0].pr_count).toBe(0);
  });

  it('drill-down with a measure lists exactly the records that measure counts', async () => {
    const total = (await q('manager', { dataset: 'pr', measures: ['active'] })).body.rows[0].active;
    const dr = await ctx.api('manager', 'POST', `${A}/drill`, { dataset: 'pr', measure: 'active', limit: 1 });
    expect(dr.status, JSON.stringify(dr.body)).toBe(200);
    expect(dr.body.total).toBe(total);
    const all = await ctx.api('manager', 'POST', `${A}/drill`, { dataset: 'pr', limit: 1 });
    expect(all.body.total).toBeGreaterThanOrEqual(dr.body.total);
    const bad = await ctx.api('manager', 'POST', `${A}/drill`, { dataset: 'pr', measure: 'no_such_measure' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('UNKNOWN_MEASURE');
  });

  it('hides money from viewers without financial permission instead of showing 0', async () => {
    const r = await q('proc.admin', { dataset: 'pr', measures: ['work_items', 'budget_vnd'] });
    expect(r.status).toBe(200);
    expect(r.body.financial).toBe('NONE');
    expect(r.body.rows[0].budget_vnd).toBeNull();
    expect(r.body.columns.find((c: any) => c.key === 'budget_vnd').masked).toBe(true);
    const ct = await q('proc.admin', { dataset: 'contract', measures: ['contracts', 'value_vnd'] });
    expect(ct.body.rows[0].contracts).toBeGreaterThan(0);
    expect(ct.body.rows[0].value_vnd).toBeNull();
    const full = await q('manager', { dataset: 'pr', measures: ['budget_vnd'] });
    expect(full.body.financial).toBe('FULL');
    expect(BigInt(full.body.rows[0].budget_vnd)).toBeGreaterThan(0n);
    // Tổng ngân sách = Σ PR gốc chưa huỷ (đối chiếu SQL trực tiếp)
    const direct = await ctx.pool.query(`SELECT COALESCE(SUM(budget_amount_vnd), 0)::text AS s FROM purchase_requests WHERE deleted_at IS NULL AND parent_id IS NULL AND status <> 'CANCELLED'`);
    expect(full.body.rows[0].budget_vnd).toBe(direct.rows[0].s);
  });

  it('groups by time grain, filters by period and compares two periods', async () => {
    const r = await q('manager', { dataset: 'pr', measures: ['pr_count'], dimensions: [{ key: 'created_at', grain: 'month' }] });
    expect(r.status).toBe(200);
    const direct = await ctx.pool.query(`SELECT to_char(created_at, 'YYYY-MM') AS m, count(*)::int AS n FROM purchase_requests WHERE deleted_at IS NULL GROUP BY 1 ORDER BY 1`);
    expect(r.body.rows.map((x: any) => [x.created_at__month, x.pr_count])).toEqual(direct.rows.map((x) => [x.m, x.n]));
    const month = direct.rows.at(-1)!.m;
    const one = await q('manager', { dataset: 'pr', measures: ['pr_count'], filters: [{ field: 'created_at', op: 'eq', grain: 'month', value: month }] });
    expect(one.body.rows[0].pr_count).toBe(direct.rows.at(-1)!.n);
    const cmp = await q('manager', { dataset: 'pr', measures: ['pr_count'], dimensions: [{ key: 'status' }],
      compare: { field: 'created_at', from: isoDate(-30), to: isoDate(0), prev_from: isoDate(-3650), prev_to: isoDate(-31) } });
    expect(cmp.status, JSON.stringify(cmp.body)).toBe(200);
    expect(cmp.body.rows.length).toBeGreaterThan(0);
    expect(Object.keys(cmp.body.rows[0])).toEqual(expect.arrayContaining(['status', 'pr_count', 'pr_count__prev', 'pr_count__delta_pct']));
    const top = await q('manager', { dataset: 'pr', measures: ['work_items'], dimensions: [{ key: 'category' }], sort: [{ field: 'work_items', dir: 'desc' }], limit: 3 });
    expect(top.body.rows.length).toBeLessThanOrEqual(3);
    const vals = top.body.rows.map((x: any) => x.work_items);
    expect(vals).toEqual([...vals].sort((a: number, b: number) => b - a));
    const hv = await q('manager', { dataset: 'pr', measures: ['work_items'], dimensions: [{ key: 'category' }], having: [{ measure: 'work_items', op: 'gte', value: 3 }] });
    expect(hv.body.rows.every((x: any) => x.work_items >= 3)).toBe(true);
  });

  it('scopes KPI and workload data to the viewer', async () => {
    const b1 = await ctx.userId('buyer1');
    const team = (await ctx.pool.query(`SELECT u.full_name FROM users u JOIN teams t ON t.id = u.team_id WHERE t.code = 'PROC-IT' AND u.deleted_at IS NULL AND u.status = 'active' ORDER BY 1`)).rows.map((r) => r.full_name);
    const wl = await q('lead.it', { dataset: 'workload', measures: ['active_prs', 'active_tasks'], dimensions: [{ key: 'person' }] });
    expect(wl.status).toBe(200);
    expect(wl.body.rows.map((r: any) => r.person).sort()).toEqual(team);
    const own = await q('buyer1', { dataset: 'workload', measures: ['active_tasks'], dimensions: [{ key: 'person' }] });
    expect(own.body.rows.map((r: any) => r.person)).toEqual([(await ctx.pool.query('SELECT full_name FROM users WHERE id = $1', [b1])).rows[0].full_name]);
    const direct = await ctx.pool.query(`SELECT count(*)::int AS n FROM tasks WHERE assignee_id = $1 AND deleted_at IS NULL AND status NOT IN ('done','cancelled')`, [b1]);
    expect(own.body.rows[0].active_tasks).toBe(direct.rows[0].n);
    const all = await q('manager', { dataset: 'workload', measures: ['people'] });
    const procUsers = await ctx.pool.query(`SELECT count(*)::int AS n FROM users u JOIN departments d ON d.id = u.department_id WHERE d.code = 'PROC' AND u.deleted_at IS NULL AND u.status = 'active'`);
    expect(all.body.rows[0].people).toBe(procUsers.rows[0].n);
  });
});

describe('Dashboards', () => {
  it('ships 34 templates and every widget runs without error for each role', { timeout: 120_000 }, async () => {
    expect(DASHBOARD_TEMPLATES.length).toBe(34);
    const rows = (await ctx.pool.query('SELECT id, code FROM dashboards WHERE is_template ORDER BY sort_order')).rows;
    expect(rows.length).toBe(34);
    for (const user of ['director', 'manager', 'lead.it', 'buyer1', 'payment.admin', 'auditor', 'finance']) {
      const p = (await loadPrincipal(ctx.pool as any, await ctx.userId(user)))!;
      let ok = 0;
      for (const d of rows) {
        const res = await dashboardData(ctx.pool as any, p, d.id, {});
        for (const w of res.widgets as any[]) {
          expect(['OK', 'NO_ACCESS'], `${user} ${d.code} ${w.id} ${JSON.stringify(w.error ?? '')}`).toContain(w.status);
          if (w.status === 'OK') ok++;
        }
      }
      expect(ok, user).toBeGreaterThan(0);
    }
    const list = await ctx.api('buyer1', 'GET', `${A}/dashboards`);
    expect(list.body.items.every((d: any) => d.accessible_widgets > 0)).toBe(true);
    expect(list.body.items.some((d: any) => d.code === 'AUDIT_COMPLIANCE')).toBe(false);
  });

  it('applies dashboard-wide filters only to widgets that have the field', async () => {
    const d = (await ctx.pool.query(`SELECT id FROM dashboards WHERE code = 'EXEC_360'`)).rows[0];
    const r = await ctx.api('manager', 'POST', `${A}/dashboards/${d.id}/data`, { filters: [{ field: 'category', op: 'eq', value: 'NOT-A-CATEGORY' }] });
    expect(r.status).toBe(200);
    const w10 = r.body.widgets.find((w: any) => w.id === 'w10');
    expect(w10.applied_filters).toEqual(['category']);
    expect(w10.result.rows).toEqual([]);
    const w8 = r.body.widgets.find((w: any) => w.id === 'w8'); // task: không có chiều category
    expect(w8.applied_filters).toEqual([]);
  });

  it('lets users build, share and edit their own dashboards; templates only with dashboard.manage', async () => {
    const tpl = (await ctx.pool.query(`SELECT id, version FROM dashboards WHERE code = 'PR_PIPELINE_AGING'`)).rows[0];
    const bad = await ctx.api('buyer1', 'POST', `${A}/dashboards`, { name_vi: 'Của tôi', widgets: [{ id: 'a', title_vi: 'x', title_en: 'x', chart: 'bar', layout: { x: 0, y: 0, w: 6, h: 4 }, query: { dataset: 'pr', measures: ['nope'] } }] });
    expect(bad.body.error.code).toBe('UNKNOWN_MEASURE');
    const forbidden = await ctx.api('buyer1', 'POST', `${A}/dashboards`, { name_vi: 'Của tôi', widgets: [{ id: 'a', title_vi: 'x', title_en: 'x', chart: 'bar', layout: { x: 0, y: 0, w: 6, h: 4 }, query: { dataset: 'audit', measures: ['events'] } }] });
    expect(forbidden.body.error.code).toBe('DATASET_FORBIDDEN');
    const layout = await ctx.api('buyer1', 'POST', `${A}/dashboards`, { name_vi: 'Của tôi', widgets: [{ id: 'a', title_vi: 'x', title_en: 'x', chart: 'bar', layout: { x: 8, y: 0, w: 6, h: 4 }, query: { dataset: 'pr', measures: ['active'] } }] });
    expect(layout.body.error.code).toBe('INVALID_LAYOUT');
    const mine = await ctx.api('buyer1', 'POST', `${A}/dashboards`, { name_vi: 'Pipeline của tôi', from_id: tpl.id });
    expect(mine.status, JSON.stringify(mine.body)).toBe(201);
    expect(mine.body).toMatchObject({ is_template: false, is_shared: false, version: 1 });
    expect(mine.body.widgets.length).toBe(7);
    // Chưa chia sẻ: người khác không thấy (404)
    expect((await ctx.api('buyer2', 'GET', `${A}/dashboards/${mine.body.id}`)).status).toBe(404);
    const shared = await ctx.api('buyer1', 'PATCH', `${A}/dashboards/${mine.body.id}`, { version: 1, is_shared: true, widgets: mine.body.widgets.slice(0, 2) });
    expect(shared.status).toBe(200); expect(shared.body.version).toBe(2);
    // Đã chia sẻ: người khác xem được cấu hình, số liệu theo quyền của chính họ; không sửa / xoá được
    expect((await ctx.api('buyer2', 'GET', `${A}/dashboards/${mine.body.id}`)).status).toBe(200);
    const d1 = await ctx.api('buyer1', 'POST', `${A}/dashboards/${mine.body.id}/data`, {});
    const d2 = await ctx.api('buyer2', 'POST', `${A}/dashboards/${mine.body.id}/data`, {});
    const own1 = (await q('buyer1', { dataset: 'pr', measures: ['active'] })).body.rows[0].active;
    const own2 = (await q('buyer2', { dataset: 'pr', measures: ['active'] })).body.rows[0].active;
    expect(d1.body.widgets[0].result.rows[0].active).toBe(own1);
    expect(d2.body.widgets[0].result.rows[0].active).toBe(own2);
    expect((await ctx.api('buyer2', 'PATCH', `${A}/dashboards/${mine.body.id}`, { version: 2, name_vi: 'Đổi tên' })).body.error.code).toBe('NOT_OWNER');
    expect((await ctx.api('buyer1', 'PATCH', `${A}/dashboards/${mine.body.id}`, { version: 1, name_vi: 'Cũ' })).status).toBe(409);
    expect((await ctx.api('buyer2', 'DELETE', `${A}/dashboards/${mine.body.id}`)).status).toBe(403);
    expect((await ctx.api('buyer1', 'DELETE', `${A}/dashboards/${mine.body.id}`)).status).toBe(204);
    expect((await ctx.api('buyer1', 'GET', `${A}/dashboards/${mine.body.id}`)).status).toBe(404);
    // Mẫu hệ thống
    expect((await ctx.api('lead.it', 'PATCH', `${A}/dashboards/${tpl.id}`, { version: tpl.version, name_en: 'Changed' })).body.error.code).toBe('NOT_OWNER');
    const t = await ctx.api('report.admin', 'PATCH', `${A}/dashboards/${tpl.id}`, { version: tpl.version, name_en: 'PR pipeline & aging (edited)' });
    expect(t.status).toBe(200); expect(t.body.is_shared).toBe(false);
    const audit = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE entity = 'dashboard' AND entity_id = $1`, [mine.body.id]);
    expect(audit.rows[0].n).toBe(3);
  });
});

describe('Export and custom reports', () => {
  it('exports CSV (UTF-8 BOM, labels, formula-safe) only with report.export and records it', async () => {
    const body = { dataset: 'pr', measures: ['work_items', 'budget_vnd'], dimensions: [{ key: 'category' }], lang: 'vi' };
    expect((await ctx.api('buyer1', 'POST', `${A}/export`, body)).status).toBe(403);
    const res = await ctx.app.inject({ method: 'POST', url: `${A}/export`, payload: body, headers: { authorization: `Bearer ${await tokenOf('manager')}` } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const text = res.body;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const lines = text.slice(1).trim().split('\r\n');
    expect(lines[0]).toBe('Mảng mua sắm,Số đầu việc PR (COUNT),Ngân sách PR (VND) (VND)');
    const json = await q('manager', { dataset: 'pr', measures: ['work_items', 'budget_vnd'], dimensions: [{ key: 'category' }] });
    expect(lines.length - 1).toBe(json.body.rows.length);
    const log = await ctx.pool.query(`SELECT after_data FROM audit_logs WHERE action = 'analytics.export' ORDER BY id DESC LIMIT 1`);
    expect(log.rows[0].after_data).toMatchObject({ dataset: 'pr', rows: json.body.rows.length, financial: 'FULL' });
  });

  it('neutralises spreadsheet formulas in exported text', async () => {
    const { toCsv } = await import('../../src/modules/analytics/engine.js');
    const csv = toCsv({ dataset: 'x', columns: [{ key: 'a', kind: 'dimension', label: ['A', 'A'] }], rows: [{ a: '=HYPERLINK("http://x")' }, { a: '-12.5' }, { a: 'Bình thường, có dấu phẩy' }], truncated: false, financial: 'N/A' });
    expect(csv.slice(1).split('\r\n').slice(1, 4)).toEqual([`"'=HYPERLINK(""http://x"")"`, '-12.5', '"Bình thường, có dấu phẩy"']);
  });

  it('saves, runs and schedules reports for their owner only', async () => {
    const def = { dataset: 'task', measures: ['active', 'overdue'], dimensions: [{ key: 'status' }] };
    const r = await ctx.api('buyer1', 'POST', `${A}/reports`, { name: 'Task của tôi', definition: def, schedule: 'DAILY' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.next_run_at).toBeTruthy();
    expect((await ctx.api('buyer1', 'POST', `${A}/reports`, { name: 'Không được', definition: { dataset: 'audit', measures: ['events'] } })).body.error.code).toBe('DATASET_FORBIDDEN');
    const run = await ctx.api('buyer1', 'POST', `${A}/reports/${r.body.id}/run`);
    expect(run.status).toBe(200);
    const live = await q('buyer1', def);
    expect(run.body.result.rows).toEqual(live.body.rows);
    expect((await ctx.api('buyer2', 'POST', `${A}/reports/${r.body.id}/run`)).status).toBe(404);
    expect((await ctx.api('buyer2', 'GET', `${A}/reports/${r.body.id}/runs`)).status).toBe(404);

    const later = new Date(Date.now() + 3 * 86_400_000);
    const s = await runDueReports(ctx.pool, later);
    expect(s.ran).toBeGreaterThanOrEqual(1);
    const runs = await ctx.api('buyer1', 'GET', `${A}/reports/${r.body.id}/runs`);
    expect(runs.body.items.map((x: any) => x.trigger)).toEqual(['SCHEDULE', 'MANUAL']);
    const detail = await ctx.api('buyer1', 'GET', `${A}/reports/${r.body.id}/runs/${runs.body.items[0].id}`);
    expect(detail.body.result.rows).toEqual(live.body.rows);
    const next = (await ctx.pool.query('SELECT next_run_at FROM saved_reports WHERE id = $1', [r.body.id])).rows[0].next_run_at;
    expect(new Date(next).getTime()).toBeGreaterThan(later.getTime());
    const note = await ctx.pool.query(`SELECT user_id, title FROM notifications WHERE event = 'REPORT_READY' AND entity_id = $1`, [r.body.id]);
    expect(note.rows.map((x) => x.user_id)).toEqual([await ctx.userId('buyer1')]);
    // Chạy lại cùng thời điểm: không chạy lặp
    expect((await runDueReports(ctx.pool, later)).ran).toBe(0);
    const off = await ctx.api('buyer1', 'PATCH', `${A}/reports/${r.body.id}`, { version: r.body.version, schedule: 'NONE' });
    expect(off.body).toMatchObject({ schedule: 'NONE', next_run_at: null });
    expect((await ctx.api('buyer1', 'DELETE', `${A}/reports/${r.body.id}`)).status).toBe(204);
    expect((await ctx.api('buyer1', 'GET', `${A}/reports`)).body.items.find((x: any) => x.id === r.body.id)).toBeUndefined();
  });
});

async function tokenOf(user: string) {
  const r = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: user, password: 'Demo@Vbp360!2026' } });
  return JSON.parse(r.body).accessToken as string;
}
