import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';

// AT-MN-01 (menu đúng thứ tự), AT-MN-02 (tạo & điều chỉnh cơ cấu tổ chức), một phần AT-MN-33 (phân quyền).
let ctx: Ctx;
const N = '/api/v1/navigation';
const O = '/api/v1/org';

beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

const MANDATORY = ['M01_OVERVIEW', 'M02_BUDGET', 'M03_PR', 'M04_RFX', 'M05_TTMS', 'M06_PACKAGE', 'M07_CONTRACT', 'M08_VENDOR'];

describe('Navigation (REQ-MN-002)', () => {
  it('AT-MN-01: the configuration holds the 8 mandatory menus first, in the required order, locked', async () => {
    const cfg = await ctx.api('admin', 'GET', `${N}/config`);
    expect(cfg.status).toBe(200);
    const tops = cfg.body.items.filter((x: any) => x.parent_code === null).sort((a: any, b: any) => a.sort_order - b.sort_order);
    expect(tops.slice(0, 8).map((x: any) => x.code)).toEqual(MANDATORY);
    expect(tops.slice(0, 8).every((x: any) => x.is_locked)).toBe(true);
    expect(tops.slice(8).every((x: any) => !x.is_locked && x.sort_order > 8)).toBe(true);
    expect(tops[0].label_vi).toBe('Tổng quan');
    expect(tops[7].label_vi).toBe('Nhà cung cấp');
  });

  it('AT-MN-01: each user sees the available mandatory menus in order, filtered by permission, with no planned items', async () => {
    const mgr = await ctx.api('manager', 'GET', N);
    expect(mgr.status).toBe(200);
    const codes = mgr.body.items.map((x: any) => x.code);
    // M06 (Gói mua sắm) mở từ Phase MN-5a (migration 058): đủ 8 menu bắt buộc theo đúng thứ tự.
    expect(codes.slice(0, 8)).toEqual(['M01_OVERVIEW', 'M02_BUDGET', 'M03_PR', 'M04_RFX', 'M05_TTMS', 'M06_PACKAGE', 'M07_CONTRACT', 'M08_VENDOR']);
    const cfg = await ctx.api('admin', 'GET', `${N}/config`);
    const planned = new Set(cfg.body.items.filter((x: any) => x.availability === 'PLANNED').map((x: any) => x.code));
    const all = mgr.body.items.flatMap((x: any) => [x.code, ...x.children.map((c: any) => c.code)]);
    expect(all.filter((c: string) => planned.has(c))).toEqual([]);
    // Requestor has no RFx / TTMS / contract / vendor permissions: those menus must not appear.
    const req = await ctx.api('requestor', 'GET', N);
    const rc = req.body.items.map((x: any) => x.code);
    expect(rc).toEqual(expect.arrayContaining(['M01_OVERVIEW', 'M02_BUDGET', 'M03_PR']));
    expect(rc).not.toContain('M04_RFX');
    expect(rc).not.toContain('M05_TTMS');
    expect(rc).not.toContain('M17_ADMIN');
    // Admin has no business permissions: no PR / budget / contract menus, but has administration.
    const adm = await ctx.api('admin', 'GET', N);
    const ac = adm.body.items.map((x: any) => x.code);
    expect(ac).not.toContain('M03_PR');
    expect(ac).not.toContain('M07_CONTRACT');
    expect(ac).toContain('M17_ADMIN');
    const admin = adm.body.items.find((x: any) => x.code === 'M17_ADMIN');
    expect(admin.children.map((c: any) => c.code)).toEqual(expect.arrayContaining(['M17_USERS', 'M17_MENU', 'M17_ORG']));
    // Auditor sees the administration group only for the audit trail and the read-only Administration Studio (config.read).
    const aud = await ctx.api('auditor', 'GET', N);
    expect(aud.body.items.find((x: any) => x.code === 'M17_ADMIN').children.map((c: any) => c.code)).toEqual(['M17_AUDIT', 'M17_STUDIO']);
  });

  it('only nav.configure may read or change the configuration', async () => {
    expect((await ctx.api('manager', 'GET', `${N}/config`)).status).toBe(403);
    expect((await ctx.api('auditor', 'PATCH', `${N}/config/M10_WORK`, { version: 1, label_vi: 'Việc' })).status).toBe(403);
  });

  it('lets Admin rename / re-icon / hide unlocked menus with optimistic locking and audit', async () => {
    const cfg = await ctx.api('admin', 'GET', `${N}/config`);
    const kpi = cfg.body.items.find((x: any) => x.code === 'M12_KPI');
    const r = await ctx.api('admin', 'PATCH', `${N}/config/M12_KPI`, { version: kpi.version, label_vi: 'KPI & Hiệu suất', icon: 'star' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.label_vi).toBe('KPI & Hiệu suất');
    expect(r.body.version).toBe(kpi.version + 1);
    const stale = await ctx.api('admin', 'PATCH', `${N}/config/M12_KPI`, { version: kpi.version, label_vi: 'Cũ' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const badIcon = await ctx.api('admin', 'PATCH', `${N}/config/M12_KPI`, { version: r.body.version, icon: 'not_an_icon' });
    expect(badIcon.body.error.code).toBe('INVALID_ICON');
    const badPerm = await ctx.api('admin', 'PATCH', `${N}/config/M12_KPI`, { version: r.body.version, permission: 'nope.read' });
    expect(badPerm.body.error.code).toBe('INVALID_PERMISSION');
    const hide = await ctx.api('admin', 'PATCH', `${N}/config/M12_KPI`, { version: r.body.version, is_visible: false });
    expect(hide.status).toBe(200);
    expect((await ctx.api('manager', 'GET', N)).body.items.map((x: any) => x.code)).not.toContain('M12_KPI');
    const show = await ctx.api('admin', 'PATCH', `${N}/config/M12_KPI`, { version: hide.body.version, is_visible: true, label_vi: 'KPI & Performance', icon: 'emoji_events' });
    expect(show.status).toBe(200);
    expect((await ctx.api('manager', 'GET', N)).body.items.map((x: any) => x.code)).toContain('M12_KPI');
    const audit = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE entity = 'nav_menus' AND entity_id = 'M12_KPI'`);
    expect(audit.rows[0].n).toBe(3);
  });

  it('protects the 8 mandatory menus: rename allowed, no move, no hide, no slot 1-8 for others', async () => {
    const cfg = await ctx.api('admin', 'GET', `${N}/config`);
    const pr = cfg.body.items.find((x: any) => x.code === 'M03_PR');
    const move = await ctx.api('admin', 'PATCH', `${N}/config/M03_PR`, { version: pr.version, sort_order: 12 });
    expect(move.body.error.code).toBe('NAV_LOCKED');
    const hide = await ctx.api('admin', 'PATCH', `${N}/config/M03_PR`, { version: pr.version, is_visible: false });
    expect(hide.body.error.code).toBe('NAV_LOCKED');
    const rename = await ctx.api('admin', 'PATCH', `${N}/config/M03_PR`, { version: pr.version, label_en: 'Purchase Requisitions' });
    expect(rename.status).toBe(200);
    const tasks = cfg.body.items.find((x: any) => x.code === 'M10_WORK');
    const jump = await ctx.api('admin', 'PATCH', `${N}/config/M10_WORK`, { version: tasks.version, sort_order: 2 });
    expect(jump.body.error.code).toBe('NAV_RESERVED_ORDER');
  });

  it('reorders unlocked top-level menus after position 8 and keeps the mandatory block intact', async () => {
    const cfg = await ctx.api('admin', 'GET', `${N}/config`);
    const unlocked = cfg.body.items.filter((x: any) => x.parent_code === null && !x.is_locked).sort((a: any, b: any) => a.sort_order - b.sort_order).map((x: any) => x.code);
    const reversed = [...unlocked].reverse();
    expect((await ctx.api('admin', 'POST', `${N}/config/reorder`, { parent_code: null, codes: reversed.slice(1) })).body.error.code).toBe('NAV_REORDER_MISMATCH');
    expect((await ctx.api('admin', 'POST', `${N}/config/reorder`, { parent_code: null, codes: ['M01_OVERVIEW', ...unlocked.slice(1)] })).body.error.code).toBe('NAV_REORDER_MISMATCH');
    const ok = await ctx.api('admin', 'POST', `${N}/config/reorder`, { parent_code: null, codes: reversed });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const after = ok.body.items.sort((a: any, b: any) => a.sort_order - b.sort_order).map((x: any) => x.code);
    expect(after.slice(0, 8)).toEqual(MANDATORY);
    expect(after.slice(8)).toEqual(reversed);
    // restore the original order for the other tests
    expect((await ctx.api('admin', 'POST', `${N}/config/reorder`, { parent_code: null, codes: unlocked })).status).toBe(200);
  });

  it('Administration Studio is in the menu for config.read holders only (migration 052)', async () => {
    const codesOf = (b: any) => b.items.flatMap((x: any) => [x.code, ...x.children.map((c: any) => c.code)]);
    expect(codesOf((await ctx.api('admin', 'GET', N)).body)).toContain('M17_STUDIO');
    expect(codesOf((await ctx.api('auditor', 'GET', N)).body)).toContain('M17_STUDIO');
    expect(codesOf((await ctx.api('requestor', 'GET', N)).body)).not.toContain('M17_STUDIO');
    expect(codesOf((await ctx.api('manager', 'GET', N)).body)).toContain('M17_STUDIO');
  });

  it('AI Copilot administration menu (migration 051) uses an any-of permission', async () => {
    const adm = await ctx.api('admin', 'GET', N);
    const ai = adm.body.items.find((x: any) => x.code === 'M15_AI');
    expect(ai?.route).toBe('/ai-admin');
    // Requestor only has ai.use (the floating Copilot), not the administration screen.
    expect((await ctx.api('requestor', 'GET', N)).body.items.map((x: any) => x.code)).not.toContain('M15_AI');
    const cfg = await ctx.api('admin', 'GET', `${N}/config`);
    const row = cfg.body.items.find((x: any) => x.code === 'M15_AI');
    expect(row.permission).toBe('ai.admin|ai.monitor|ai.kb_manage');
    for (const bad of ['ai.admin|nope.read', 'ai.admin|ai.admin', 'ai.admin|']) {
      const r = await ctx.api('admin', 'PATCH', `${N}/config/M15_AI`, { version: row.version, permission: bad });
      expect(r.body.error?.code, bad).toBe('INVALID_PERMISSION');
    }
    const ok = await ctx.api('admin', 'PATCH', `${N}/config/M15_AI`, { version: row.version, permission: 'ai.admin|ai.monitor' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const back = await ctx.api('admin', 'PATCH', `${N}/config/M15_AI`, { version: ok.body.version, permission: row.permission });
    expect(back.status).toBe(200);
  });

  it('every available menu route is a known application route', async () => {
    // Keep in sync with GoRouter in frontend/lib/main.dart.
    const known = ['/dashboard', '/analytics', '/analytics/reports', '/plans', '/org-structure', '/prs', '/rfqs', '/ttms', '/packages', '/contracts',
      '/vendors', '/tasks', '/assignments', '/kpi', '/notifications', '/users', '/admin/menus', '/security', '/about', '/ai-admin', '/budgets', '/plan-import', '/studio', '/ttns', '/savings', '/benchmark', '/procurement-packages', '/package-overview', '/contracts/renewals', '/cash-flow', '/vendors/contacts', '/vendors/history', '/vendor-types', '/documents', '/vendors/due-diligence', '/vendors/scorecards', '/vendors/status-requests', '/package-dashboard', '/attention'];
    const cfg = await ctx.api('admin', 'GET', `${N}/config`);
    const bad = cfg.body.items.filter((x: any) => x.availability === 'AVAILABLE' && x.route && !known.includes(x.route.split('?')[0]));
    expect(bad.map((x: any) => `${x.code} ${x.route}`)).toEqual([]);
  });

  it('PR list supports the child-PR submenu filter', async () => {
    const all = await ctx.api('manager', 'GET', '/api/v1/prs?children_only=true&page_size=200');
    expect(all.status).toBe(200);
    expect(all.body.items.every((x: any) => x.parent_id)).toBe(true);
    const roots = await ctx.api('manager', 'GET', '/api/v1/prs?root_only=true&page_size=200');
    expect(roots.body.items.every((x: any) => !x.parent_id)).toBe(true);
  });
});

describe('Dynamic organization structure (REQ-MN-005)', () => {
  it('AT-MN-02: ships the default unit types and lets Admin add a new one', async () => {
    const types = await ctx.api('manager', 'GET', `${O}/unit-types`);
    expect(types.body.items.map((x: any) => x.code)).toEqual(expect.arrayContaining(
      ['DIVISION', 'CENTER', 'DEPARTMENT', 'SECTION', 'BOARD_OFFICE', 'CEO_OFFICE', 'BOARD', 'PROJECT_BOARD', 'PROJECT', 'BRANCH', 'OTHER']));
    expect((await ctx.api('manager', 'POST', `${O}/unit-types`, { code: 'TRANSACTION_OFFICE', name_vi: 'Phòng giao dịch', name_en: 'Transaction office' })).status).toBe(403);
    const created = await ctx.api('admin', 'POST', `${O}/unit-types`, { code: 'TRANSACTION_OFFICE', name_vi: 'Phòng giao dịch', name_en: 'Transaction office', is_branch: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await ctx.api('admin', 'POST', `${O}/unit-types`, { code: 'TRANSACTION_OFFICE', name_vi: 'x x', name_en: 'y y' })).status).toBe(409);
    const master = await ctx.api('buyer1', 'GET', '/api/v1/master/all');
    expect(master.body.enums.unit_types).toContain('TRANSACTION_OFFICE');
  });

  it('AT-MN-02: creates a multi-level tree, renames, moves with cycle protection and keeps dated history', async () => {
    const mk = (code: string, unit_type: string, parent_id: string | null) =>
      ctx.api('admin', 'POST', `${O}/units`, { code, name_vi: `Đơn vị ${code}`, name_en: `Unit ${code}`, unit_type, parent_id, effective_from: '2026-01-01' });
    const khoi = await mk('K-TEST', 'DIVISION', null);
    expect(khoi.status, JSON.stringify(khoi.body)).toBe(201);
    const tt = await mk('TT-TEST', 'CENTER', khoi.body.id);
    const phong = await mk('P-TEST', 'DEPARTMENT', tt.body.id);
    const bp = await mk('BP-TEST', 'SECTION', phong.body.id);
    expect(bp.status).toBe(201);
    expect((await mk('X-TEST', 'NOPE', null)).body.error.code).toBe('INVALID_UNIT_TYPE');
    expect((await mk('K-TEST', 'DIVISION', null)).status).toBe(409);
    expect((await ctx.api('buyer1', 'POST', `${O}/units`, { code: 'Z-TEST', name_vi: 'Z Z', name_en: 'Z Z', unit_type: 'OTHER' })).status).toBe(403);

    const list = await ctx.api('buyer1', 'GET', `${O}/units`);
    const row = list.body.items.find((x: any) => x.code === 'BP-TEST');
    expect(row.depth).toBe(3);
    expect(row.path).toEqual(['K-TEST', 'TT-TEST', 'P-TEST', 'BP-TEST']);

    // cycle: move the division under its own grandchild
    const cyc = await ctx.api('admin', 'PATCH', `${O}/units/${khoi.body.id}`, { version: khoi.body.version, parent_id: bp.body.id });
    expect(cyc.body.error.code).toBe('ORG_CYCLE');
    const self = await ctx.api('admin', 'PATCH', `${O}/units/${khoi.body.id}`, { version: khoi.body.version, parent_id: khoi.body.id });
    expect(self.body.error.code).toBe('ORG_CYCLE');

    // rename + move the section directly under the division
    const mv = await ctx.api('admin', 'PATCH', `${O}/units/${bp.body.id}`, {
      version: bp.body.version, name_vi: 'Bộ phận Mua sắm CNTT', parent_id: khoi.body.id, effective_date: '2026-07-01', reason: 'Tái cơ cấu tháng 7',
    });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
    expect(mv.body.parent_id).toBe(khoi.body.id);
    const stale = await ctx.api('admin', 'PATCH', `${O}/units/${bp.body.id}`, { version: bp.body.version, name_vi: 'Cũ cũ' });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const hist = await ctx.api('auditor', 'GET', `${O}/units/${bp.body.id}/history`);
    const types = hist.body.items.map((h: any) => h.change_type).sort();
    expect(types).toEqual(['CREATE', 'MOVE', 'RENAME']);
    const move = hist.body.items.find((h: any) => h.change_type === 'MOVE');
    expect(move.effective_date).toBe('2026-07-01');
    expect(move.old_values.parent_id).toBe(phong.body.id);
    expect(move.reason).toBe('Tái cơ cấu tháng 7');

    // deactivate: blocked while it has active children, allowed for a leaf; as_of shows it before the end date
    const tree = await ctx.api('buyer1', 'GET', `${O}/units`);
    const tt2 = tree.body.items.find((x: any) => x.code === 'TT-TEST');
    const blocked = await ctx.api('admin', 'POST', `${O}/units/${tt2.id}/deactivate`, { version: tt2.version, reason: 'Giải thể' });
    expect(blocked.body.error.code).toBe('ORG_HAS_ACTIVE_CHILDREN');
    const ph = tree.body.items.find((x: any) => x.code === 'P-TEST');
    const off = await ctx.api('admin', 'POST', `${O}/units/${ph.id}/deactivate`, { version: ph.version, reason: 'Sáp nhập', effective_date: '2026-09-30' });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.is_active).toBe(false);
    const active = await ctx.api('buyer1', 'GET', `${O}/units`);
    expect(active.body.items.map((x: any) => x.code)).not.toContain('P-TEST');
    const past = await ctx.api('buyer1', 'GET', `${O}/units?as_of=2026-08-15`);
    expect(past.body.items.map((x: any) => x.code)).toContain('P-TEST');
    const future = await ctx.api('buyer1', 'GET', `${O}/units?as_of=2026-10-01`);
    expect(future.body.items.map((x: any) => x.code)).not.toContain('P-TEST');
    // a unit type in use by active units cannot be deactivated
    expect((await ctx.api('admin', 'PATCH', `${O}/unit-types/SECTION`, { is_active: false })).body.error.code).toBe('UNIT_TYPE_IN_USE');
    // reactivate
    const back = await ctx.api('admin', 'POST', `${O}/units/${ph.id}/reactivate`, { version: off.body.version, reason: 'Khôi phục' });
    expect(back.status).toBe(200);
    expect(back.body.effective_to).toBeNull();
  });

  it('refuses to deactivate a unit with active users', async () => {
    const r = await ctx.pool.query(`SELECT d.id, d.version FROM departments d JOIN users u ON u.department_id = d.id AND u.status = 'active' WHERE NOT EXISTS (SELECT 1 FROM departments c WHERE c.parent_id = d.id AND c.is_active) LIMIT 1`);
    const res = await ctx.api('admin', 'POST', `${O}/units/${r.rows[0].id}/deactivate`, { version: r.rows[0].version, reason: 'Thử' });
    expect(res.body.error.code).toBe('ORG_HAS_ACTIVE_USERS');
  });

  it('a new branch-type unit is treated as a branch by the procurement catalogue scope', async () => {
    const t = await ctx.pool.query(`SELECT is_branch FROM org_unit_types WHERE code IN ('BU','BRANCH','TRANSACTION_OFFICE') ORDER BY code`);
    expect(t.rows.every((x: any) => x.is_branch)).toBe(true);
  });
});
