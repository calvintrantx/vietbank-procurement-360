/**
 * Dashboard (mẫu hệ thống + dashboard tự tạo) và báo cáo tuỳ chỉnh có lịch chạy.
 * Dashboard chỉ lưu CẤU HÌNH widget; số liệu luôn truy vấn lại theo quyền của người đang xem.
 */
import type pg from 'pg';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { writeAudit } from '../../core/audit.js';
import { can, loadPrincipal, type Principal } from '../../core/rbac/policy.js';
import { withTx, type DbClient } from '../../db/pool.js';
import type { AuditCtx } from '../pr/service.js';
import { appBaseUrl } from '../notifications/engine.js';
import { DATASETS } from './datasets.js';
import { drill, FILTER_OPS, GRAINS, requireDataset, runQuery, type QFilter, type Query } from './engine.js';

export const CHART_TYPES = ['kpi_card', 'bar', 'stacked_bar', 'line', 'area', 'pie', 'donut', 'combo', 'waterfall', 'funnel', 'heatmap', 'treemap',
  'scatter', 'gauge', 'pivot', 'table', 'gantt', 'kanban', 'calendar'] as const;
export interface Widget {
  id: string; title_vi: string; title_en: string; chart: (typeof CHART_TYPES)[number]; query: Query;
  layout: { x: number; y: number; w: number; h: number }; note?: string;
  /** MN-7 (AT-MN-28): widget ẩn vẫn nằm trong bố cục nhưng không truy vấn, không hiển thị khi xem. */
  hidden?: boolean;
}

/** Kiểm tra cấu hình widget theo whitelist (khi `p` có giá trị: người lưu phải được dùng nguồn dữ liệu đó). */
export function validateWidgets(widgets: Widget[], p?: Principal) {
  if (!Array.isArray(widgets) || widgets.length > 40) throw badRequest('INVALID_WIDGETS', 'A dashboard holds at most 40 widgets');
  const ids = new Set<string>();
  for (const w of widgets) {
    if (!w.id || ids.has(w.id)) throw badRequest('INVALID_WIDGETS', 'Widget ids must be unique');
    ids.add(w.id);
    if (!CHART_TYPES.includes(w.chart)) throw badRequest('INVALID_CHART', `Unknown chart type ${w.chart}`);
    const ds = DATASETS[w.query?.dataset];
    if (!ds) throw badRequest('UNKNOWN_DATASET', `Widget ${w.id}: unknown data source ${w.query?.dataset}`);
    if (p) requireDataset(p, ds.key);
    if (!w.query.measures?.length) throw badRequest('MEASURES_REQUIRED', `Widget ${w.id}: select at least one measure`);
    for (const k of w.query.measures) if (!ds.measures[k]) throw badRequest('UNKNOWN_MEASURE', `Widget ${w.id}: unknown measure ${k}`);
    for (const dm of w.query.dimensions ?? []) {
      if (!ds.dims[dm.key]) throw badRequest('UNKNOWN_DIMENSION', `Widget ${w.id}: unknown dimension ${dm.key}`);
      if (dm.grain && (!GRAINS.includes(dm.grain) || ds.dims[dm.key].type !== 'date')) throw badRequest('INVALID_GRAIN', `Widget ${w.id}: invalid grain on ${dm.key}`);
    }
    for (const f of w.query.filters ?? []) {
      if (!ds.dims[f.field] || !FILTER_OPS.includes(f.op)) throw badRequest('INVALID_FILTER', `Widget ${w.id}: invalid filter ${f.field} ${f.op}`);
    }
    const { x, y, w: ww, h } = w.layout ?? ({} as Widget['layout']);
    if (![x, y, ww, h].every((n) => Number.isInteger(n) && n >= 0) || ww < 1 || ww > 12 || h < 1 || h > 12 || x + ww > 12) {
      throw badRequest('INVALID_LAYOUT', `Widget ${w.id}: layout must fit a 12-column grid`);
    }
  }
}

const visibleWidgets = (p: Principal, widgets: Widget[]) => widgets.filter((w) => DATASETS[w.query.dataset] && p.perms[DATASETS[w.query.dataset].perm]).length;

export async function listDashboards(c: DbClient, p: Principal) {
  const r = await c.query(
    `SELECT d.id, d.code, d.name_vi, d.name_en, d.description, d.category, d.is_template, d.owner_id, u.full_name AS owner_name, d.is_shared,
            d.widgets, d.sort_order, d.version, d.updated_at
       FROM dashboards d LEFT JOIN users u ON u.id = d.owner_id
      WHERE d.deleted_at IS NULL AND (d.is_template OR d.owner_id = $1 OR d.is_shared) ORDER BY d.is_template DESC, d.sort_order, d.name_vi`, [p.id]);
  return r.rows
    .map(({ widgets, ...d }) => ({ ...d, widget_count: (widgets as Widget[]).length, accessible_widgets: visibleWidgets(p, widgets as Widget[]), mine: d.owner_id === p.id }))
    .filter((d) => d.accessible_widgets > 0 || d.mine);
}

async function loadDashboard(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const r = await c.query(`SELECT * FROM dashboards WHERE id = $1 AND deleted_at IS NULL AND (is_template OR owner_id = $2 OR is_shared) ${forUpdate ? 'FOR UPDATE' : ''}`, [id, p.id]);
  if (!r.rowCount) throw notFound('Dashboard');
  return r.rows[0];
}

export async function dashboardDetail(c: DbClient, p: Principal, id: string) {
  const d = await loadDashboard(c, p, id);
  return { ...d, widgets: (d.widgets as Widget[]).map((w) => ({ ...w, accessible: !!p.perms[DATASETS[w.query.dataset]?.perm ?? ''] })), mine: d.owner_id === p.id };
}

/** Chạy toàn bộ widget (hoặc 1 số widget) với bộ lọc chung; widget không có quyền trả NO_ACCESS, không có số liệu. */
export async function dashboardData(c: DbClient, p: Principal, id: string, b: { filters?: QFilter[]; widgets?: string[] }) {
  const d = await loadDashboard(c, p, id);
  const out: Record<string, unknown>[] = [];
  for (const w of d.widgets as Widget[]) {
    if (b.widgets && !b.widgets.includes(w.id)) continue;
    if (w.hidden) { out.push({ id: w.id, status: 'HIDDEN' }); continue; }
    const ds = DATASETS[w.query.dataset];
    if (!ds || !p.perms[ds.perm]) { out.push({ id: w.id, status: 'NO_ACCESS' }); continue; }
    // Bộ lọc chung chỉ áp dụng cho widget có chiều tương ứng; bộ lọc trùng trường trong widget được thay bằng bộ lọc chung
    const global = (b.filters ?? []).filter((f) => ds.dims[f.field]);
    const own = (w.query.filters ?? []).filter((f) => !global.some((g) => g.field === f.field));
    try {
      const result = await runQuery(c, p, { ...w.query, filters: [...own, ...global] });
      out.push({ id: w.id, status: 'OK', applied_filters: global.map((f) => f.field), result });
    } catch (e: any) {
      if (e?.statusCode && e.statusCode < 500) out.push({ id: w.id, status: 'ERROR', error: { code: e.code, message: e.message } });
      else throw e;
    }
  }
  return { id: d.id, generated_at: new Date().toISOString(), widgets: out };
}

type DashInput = { name_vi: string; name_en?: string; description?: string | null; is_shared?: boolean; widgets?: Widget[]; filters?: QFilter[]; from_id?: string };
export async function createDashboard(c: DbClient, p: Principal, b: DashInput, ctx: AuditCtx) {
  let widgets = b.widgets; let filters = b.filters;
  if (b.from_id) {
    const src = await loadDashboard(c, p, b.from_id);
    widgets ??= src.widgets; filters ??= src.filters;
  }
  widgets ??= [];
  validateWidgets(widgets, p);
  const r = await c.query(
    `INSERT INTO dashboards (name_vi, name_en, description, owner_id, is_shared, widgets, filters) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) RETURNING *`,
    [b.name_vi, b.name_en ?? b.name_vi, b.description ?? null, p.id, b.is_shared ?? false, JSON.stringify(widgets), JSON.stringify(filters ?? [])]);
  await writeAudit(c, { ...ctx, action: 'dashboard.created', entity: 'dashboard', entityId: r.rows[0].id, after: { name: b.name_vi, widgets: widgets.length, from: b.from_id ?? null } });
  return r.rows[0];
}

export async function updateDashboard(c: DbClient, p: Principal, id: string, b: Partial<DashInput> & { version: number }, ctx: AuditCtx) {
  const d = await loadDashboard(c, p, id, true);
  if (d.is_template ? !can(p, 'dashboard.manage') : d.owner_id !== p.id) throw forbidden('Only the owner can change this dashboard', 'NOT_OWNER');
  if (d.version !== b.version) throw conflict('VERSION_CONFLICT', 'The dashboard was modified by someone else. Reload and try again.', { currentVersion: d.version });
  if (b.widgets) validateWidgets(b.widgets, d.is_template ? undefined : p);
  const next = {
    name_vi: b.name_vi ?? d.name_vi, name_en: b.name_en ?? d.name_en, description: b.description === undefined ? d.description : b.description,
    is_shared: d.is_template ? false : (b.is_shared ?? d.is_shared), widgets: b.widgets ?? d.widgets, filters: b.filters ?? d.filters,
  };
  const r = await c.query(
    `UPDATE dashboards SET name_vi = $2, name_en = $3, description = $4, is_shared = $5, widgets = $6::jsonb, filters = $7::jsonb, version = version + 1, updated_at = now()
      WHERE id = $1 RETURNING *`, [id, next.name_vi, next.name_en, next.description, next.is_shared, JSON.stringify(next.widgets), JSON.stringify(next.filters)]);
  await writeAudit(c, { ...ctx, action: 'dashboard.updated', entity: 'dashboard', entityId: id, before: { name: d.name_vi, widgets: (d.widgets as Widget[]).length, shared: d.is_shared },
    after: { name: next.name_vi, widgets: (next.widgets as Widget[]).length, shared: next.is_shared } });
  return r.rows[0];
}

export async function deleteDashboard(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  const d = await loadDashboard(c, p, id, true);
  if (d.is_template || d.owner_id !== p.id) throw forbidden('Only the owner can delete this dashboard', 'NOT_OWNER');
  await c.query('UPDATE dashboards SET deleted_at = now() WHERE id = $1', [id]);
  await writeAudit(c, { ...ctx, action: 'dashboard.deleted', entity: 'dashboard', entityId: id, before: { name: d.name_vi } });
}

// ---------------- Báo cáo tuỳ chỉnh ----------------
const INTERVAL: Record<string, string> = { DAILY: '1 day', WEEKLY: '7 days', MONTHLY: '1 month' };
export function validateReport(p: Principal, q: Query) {
  requireDataset(p, q.dataset);
  validateWidgets([{ id: 'r', title_vi: 'r', title_en: 'r', chart: 'table', query: q, layout: { x: 0, y: 0, w: 12, h: 1 } }], p);
}

export async function listReports(c: DbClient, p: Principal) {
  return (await c.query(`SELECT r.*, (SELECT row_count FROM report_runs rr WHERE rr.report_id = r.id ORDER BY rr.run_at DESC LIMIT 1) AS last_row_count
      FROM saved_reports r WHERE r.owner_id = $1 AND r.deleted_at IS NULL ORDER BY r.name`, [p.id])).rows;
}
async function loadReport(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const r = await c.query(`SELECT * FROM saved_reports WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL ${forUpdate ? 'FOR UPDATE' : ''}`, [id, p.id]);
  if (!r.rowCount) throw notFound('Report');
  return r.rows[0];
}
export async function createReport(c: DbClient, p: Principal, b: { name: string; definition: Query; schedule?: string }, ctx: AuditCtx) {
  validateReport(p, b.definition);
  const schedule = b.schedule ?? 'NONE';
  const r = await c.query(
    `INSERT INTO saved_reports (name, owner_id, definition, schedule, next_run_at) VALUES ($1,$2,$3::jsonb,$4, CASE WHEN $4::varchar = 'NONE' THEN NULL ELSE now() + $5::interval END) RETURNING *`,
    [b.name, p.id, JSON.stringify(b.definition), schedule, INTERVAL[schedule] ?? '1 day']);
  await writeAudit(c, { ...ctx, action: 'report.created', entity: 'report', entityId: r.rows[0].id, after: { name: b.name, dataset: b.definition.dataset, schedule } });
  return r.rows[0];
}
export async function updateReport(c: DbClient, p: Principal, id: string, b: { version: number; name?: string; definition?: Query; schedule?: string }, ctx: AuditCtx) {
  const r0 = await loadReport(c, p, id, true);
  if (r0.version !== b.version) throw conflict('VERSION_CONFLICT', 'The report was modified. Reload and try again.', { currentVersion: r0.version });
  if (b.definition) validateReport(p, b.definition);
  const schedule = b.schedule ?? r0.schedule;
  const r = await c.query(
    `UPDATE saved_reports SET name = $2, definition = $3::jsonb, schedule = $4,
            next_run_at = CASE WHEN $4::varchar = 'NONE' THEN NULL WHEN $4::varchar = $6::varchar AND next_run_at IS NOT NULL THEN next_run_at ELSE now() + $5::interval END,
            version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
    [id, b.name ?? r0.name, JSON.stringify(b.definition ?? r0.definition), schedule, INTERVAL[schedule] ?? '1 day', r0.schedule]);
  await writeAudit(c, { ...ctx, action: 'report.updated', entity: 'report', entityId: id, before: { name: r0.name, schedule: r0.schedule }, after: { name: r.rows[0].name, schedule } });
  return r.rows[0];
}
export async function deleteReport(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  const r0 = await loadReport(c, p, id, true);
  await c.query('UPDATE saved_reports SET deleted_at = now(), next_run_at = NULL, schedule = $2 WHERE id = $1', [id, 'NONE']);
  await writeAudit(c, { ...ctx, action: 'report.deleted', entity: 'report', entityId: id, before: { name: r0.name } });
}
async function executeReport(c: DbClient, owner: Principal, rep: Record<string, any>, trigger: 'MANUAL' | 'SCHEDULE') {
  try {
    const res = await runQuery(c, owner, rep.definition as Query);
    const run = await c.query(`INSERT INTO report_runs (report_id, trigger, row_count, result) VALUES ($1,$2,$3,$4::jsonb) RETURNING id, run_at`,
      [rep.id, trigger, res.rows.length, JSON.stringify(res)]);
    await c.query('UPDATE saved_reports SET last_run_at = now() WHERE id = $1', [rep.id]);
    return { run_id: Number(run.rows[0].id), run_at: run.rows[0].run_at, result: res };
  } catch (e: any) {
    await c.query(`INSERT INTO report_runs (report_id, trigger, error) VALUES ($1,$2,$3)`, [rep.id, trigger, `${e?.code ?? 'ERROR'}: ${e?.message ?? e}`.slice(0, 1000)]);
    await c.query('UPDATE saved_reports SET last_run_at = now() WHERE id = $1', [rep.id]);
    throw e;
  }
}
export async function runReport(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  const rep = await loadReport(c, p, id);
  const out = await executeReport(c, p, rep, 'MANUAL');
  await writeAudit(c, { ...ctx, action: 'report.run', entity: 'report', entityId: id, after: { rows: out.result.rows.length } });
  return out;
}
export async function reportRuns(c: DbClient, p: Principal, id: string) {
  await loadReport(c, p, id);
  return (await c.query(`SELECT id, run_at, trigger, row_count, error FROM report_runs WHERE report_id = $1 ORDER BY run_at DESC LIMIT 50`, [id])).rows;
}
export async function reportRunDetail(c: DbClient, p: Principal, id: string, runId: number) {
  await loadReport(c, p, id);
  const r = await c.query(`SELECT * FROM report_runs WHERE report_id = $1 AND id = $2`, [id, runId]);
  if (!r.rowCount) throw notFound('Report run');
  return r.rows[0];
}

/**
 * Chạy các báo cáo đến lịch. Báo cáo chạy theo quyền HIỆN TẠI của chủ báo cáo và chỉ thông báo cho chủ báo cáo
 * (không gửi dữ liệu cho người khác). Mỗi báo cáo 1 transaction; lỗi 1 báo cáo không chặn báo cáo khác.
 */
export async function runDueReports(pool: pg.Pool, now = new Date(), log?: { error: (o: unknown, m: string) => void }) {
  const due = (await pool.query(`SELECT id FROM saved_reports WHERE deleted_at IS NULL AND next_run_at IS NOT NULL AND next_run_at <= $1 ORDER BY next_run_at LIMIT 50`, [now])).rows;
  let ran = 0; let failed = 0;
  for (const { id } of due) {
    try {
      await withTx(pool, async (c) => {
        const rep = (await c.query(`SELECT * FROM saved_reports WHERE id = $1 AND deleted_at IS NULL AND next_run_at <= $2 FOR UPDATE SKIP LOCKED`, [id, now])).rows[0];
        if (!rep) return;
        // Dời lịch trước (kể cả khi lỗi) để không chạy lặp liên tục
        await c.query(`UPDATE saved_reports SET next_run_at = next_run_at + ((
                         SELECT GREATEST(1, ceil(EXTRACT(EPOCH FROM ($2::timestamptz - next_run_at)) / EXTRACT(EPOCH FROM $3::interval)) + 1)) * $3::interval)
                        WHERE id = $1`, [id, now, INTERVAL[rep.schedule]]);
        const owner = await loadPrincipal(c, rep.owner_id);
        let title: string; let body: string;
        if (!owner) {
          await c.query(`INSERT INTO report_runs (report_id, trigger, error) VALUES ($1, 'SCHEDULE', 'OWNER_INACTIVE')`, [id]);
          failed++; return;
        }
        try {
          await c.query('SAVEPOINT rep');
          const out = await executeReport(c, owner, rep, 'SCHEDULE');
          await c.query('RELEASE SAVEPOINT rep');
          title = `[Báo cáo] ${rep.name}: ${out.result.rows.length} dòng`; body = `Báo cáo định kỳ đã chạy lúc ${now.toISOString()}.`;
          ran++;
        } catch (e: any) {
          await c.query('ROLLBACK TO SAVEPOINT rep');
          await c.query(`INSERT INTO report_runs (report_id, trigger, error) VALUES ($1, 'SCHEDULE', $2)`, [id, `${e?.code ?? 'ERROR'}: ${e?.message ?? e}`.slice(0, 1000)]);
          title = `[Báo cáo] ${rep.name}: chạy lỗi`; body = String(e?.message ?? e).slice(0, 500);
          failed++;
        }
        await c.query(
          `INSERT INTO notifications (user_id, event, title, body, entity, entity_id, link, dedupe_key) VALUES ($1, 'REPORT_READY', $2, $3, 'report', $4, $5, $6)
           ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
          [rep.owner_id, title.slice(0, 300), body, id, `${appBaseUrl()}/#/reports/${id}`, `report:${id}:${now.toISOString()}`]);
      });
    } catch (e) {
      failed++;
      log?.error({ err: e, report: id }, 'scheduled report failed');
    }
  }
  return { due: due.length, ran, failed };
}

export { drill };
