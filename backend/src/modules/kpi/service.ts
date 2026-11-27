/**
 * KPI Engine: bộ chỉ tiêu theo Phòng / Team / vai trò; tính tự động từ dữ liệu thật theo kỳ; nhập tay KPI định tính;
 * điều chỉnh có lý do và lịch sử; trình / duyệt kết quả (maker-checker); xếp hạng; xu hướng theo tháng; truy xuất bằng chứng.
 *
 * Chấm điểm:
 *  - Đạt (%) = thực tế / chỉ tiêu (cao là tốt) hoặc chỉ tiêu / thực tế (thấp là tốt), giới hạn trần kpi.achievement_cap.
 *  - Điểm = Đạt (%) x trọng số / 100. KPI không có dữ liệu trong kỳ (không phát sinh việc) không bị tính 0 điểm:
 *    tổng điểm = tổng điểm KPI có dữ liệu / tổng trọng số KPI có dữ liệu x 100, kèm tỷ lệ bao phủ (coverage).
 *  - Chỉ tiêu đơn vị COUNT / VND khai báo theo THÁNG, tự nhân theo số tháng của kỳ.
 */
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { writeAudit } from '../../core/audit.js';
import { getSetting } from '../../core/codes.js';
import { scopeOf, type Principal } from '../../core/rbac/policy.js';
import type { DbClient } from '../../db/pool.js';
import type { AuditCtx } from '../pr/service.js';
import { loadCalendar } from '../pr/intake-sla.js';
import { emit } from '../notifications/engine.js';
import { METRIC_KEYS, METRICS } from './metrics.js';

type Rating = { min: number; label: string };
const DEFAULT_SCALE: Rating[] = [
  { min: 110, label: 'Xuất sắc / Outstanding' }, { min: 100, label: 'Tốt / Good' }, { min: 85, label: 'Đạt / Meets' },
  { min: 70, label: 'Cần cải thiện / Needs improvement' }, { min: 0, label: 'Không đạt / Below' },
];
const round2 = (n: number) => Math.round(n * 100) / 100;

export function achievement(actual: number | null, target: number, direction: 'HIGHER_BETTER' | 'LOWER_BETTER', cap: number): number | null {
  if (actual === null || actual === undefined || Number.isNaN(actual)) return null;
  if (direction === 'HIGHER_BETTER') {
    if (target <= 0) return actual > 0 ? cap : 100;
    return round2(Math.max(0, Math.min(cap, (actual / target) * 100)));
  }
  if (actual <= 0) return target >= 0 ? cap : 0;
  if (target <= 0) return 0;
  return round2(Math.max(0, Math.min(cap, (target / actual) * 100)));
}
export function periodMonths(p: { period_type: string; start_date: string; end_date: string }) {
  if (p.period_type === 'MONTH') return 1;
  if (p.period_type === 'QUARTER') return 3;
  if (p.period_type === 'YEAR') return 12;
  const days = (Date.parse(`${p.end_date}T00:00:00Z`) - Date.parse(`${p.start_date}T00:00:00Z`)) / 86_400_000 + 1;
  return round2(days / 30.4375);
}
export const scaledTarget = (target: number, unit: string, months: number) => (unit === 'COUNT' || unit === 'VND' ? round2(target * months) : target);
export const ratingOf = (total: number | null, scale: Rating[]) => (total === null ? null : ([...scale].sort((a, b) => b.min - a.min).find((r) => total >= r.min)?.label ?? null));

// ---------------- Phạm vi xem ----------------
/** Điều kiện xem kết quả KPI (bảng kpi_evaluations alias e). Trả về [sql, params mới]. */
export function evalScope(p: Principal, vals: unknown[]): string {
  const scope = scopeOf(p, 'kpi.read');
  if (!scope) return 'FALSE';
  if (scope === 'all') return 'TRUE';
  vals.push(p.id); const me = `$${vals.length}`;
  const own = `(e.subject_type = 'USER' AND e.subject_id = ${me})`;
  if (scope === 'team' && p.teamId) {
    vals.push(p.teamId); const t = `$${vals.length}`;
    return `(${own} OR (e.subject_type = 'TEAM' AND e.subject_id = ${t}) OR (e.subject_type = 'USER' AND EXISTS (SELECT 1 FROM users su WHERE su.id = e.subject_id AND su.team_id = ${t})))`;
  }
  if (scope === 'department' && p.departmentId) {
    vals.push(p.departmentId); const d = `$${vals.length}`;
    return `(${own} OR (e.subject_type = 'DEPARTMENT' AND e.subject_id = ${d})
      OR (e.subject_type = 'TEAM' AND EXISTS (SELECT 1 FROM teams st WHERE st.id = e.subject_id AND st.department_id = ${d}))
      OR (e.subject_type = 'USER' AND EXISTS (SELECT 1 FROM users su WHERE su.id = e.subject_id AND su.department_id = ${d})))`;
  }
  return own;
}

async function loadEvaluation(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const vals: unknown[] = [id];
  const cond = evalScope(p, vals);
  const r = await c.query(`SELECT e.*, s.code AS scorecard_code, s.name AS scorecard_name, pe.code AS period_code, pe.status AS period_status, pe.period_type, pe.start_date, pe.end_date
      FROM kpi_evaluations e JOIN kpi_scorecards s ON s.id = e.scorecard_id JOIN kpi_periods pe ON pe.id = e.period_id
     WHERE e.id = $1 AND ${cond} ${forUpdate ? 'FOR UPDATE OF e' : ''}`, vals);
  if (!r.rowCount) throw notFound('KPI evaluation');
  return r.rows[0];
}

/** Người đánh giá phải có kpi.evaluate trong phạm vi đối tượng và không tự đánh giá mình. */
async function assertCanEvaluate(c: DbClient, p: Principal, e: Record<string, any>) {
  const scope = scopeOf(p, 'kpi.evaluate');
  if (!scope) throw forbidden('Missing permission kpi.evaluate');
  if (e.subject_type === 'USER' && e.subject_id === p.id) throw forbidden('You cannot evaluate your own KPI', 'SELF_EVALUATION');
  if (scope === 'all') return;
  if (scope === 'team' && p.teamId) {
    const ok = e.subject_type === 'TEAM' ? e.subject_id === p.teamId
      : e.subject_type === 'USER' ? !!(await c.query('SELECT 1 FROM users WHERE id = $1 AND team_id = $2', [e.subject_id, p.teamId])).rowCount : false;
    if (ok) return;
  }
  throw forbidden('This KPI evaluation is outside your scope', 'OUT_OF_SCOPE');
}

// ---------------- Cấu hình ----------------
export async function listDefinitions(c: DbClient) {
  return (await c.query('SELECT * FROM kpi_definitions ORDER BY code')).rows;
}
export async function upsertDefinition(c: DbClient, p: Principal, b: Record<string, any> & { code: string; version?: number }, ctx: AuditCtx) {
  if (b.assessment === 'AUTO' && !METRIC_KEYS.includes(b.metric)) throw badRequest('UNKNOWN_METRIC', `Automatic KPIs must use one of: ${METRIC_KEYS.join(', ')}`);
  if (b.assessment === 'MANUAL') b.metric = null;
  const cur = (await c.query('SELECT * FROM kpi_definitions WHERE code = $1 FOR UPDATE', [b.code])).rows[0];
  const fields = ['name_vi', 'name_en', 'definition', 'formula', 'data_source', 'unit', 'direction', 'kind', 'assessment', 'metric', 'is_active'] as const;
  if (!cur) {
    const r = await c.query(
      `INSERT INTO kpi_definitions (code, ${fields.join(', ')}, updated_by) VALUES ($1, ${fields.map((_, i) => `$${i + 2}`).join(', ')}, $${fields.length + 2}) RETURNING *`,
      [b.code, ...fields.map((f) => b[f] ?? (f === 'is_active' ? true : null)), p.id]);
    await writeAudit(c, { ...ctx, action: 'kpi.definition_created', entity: 'kpi_definition', entityId: r.rows[0].id, after: r.rows[0] });
    return r.rows[0];
  }
  if (b.version !== cur.version) throw conflict('VERSION_CONFLICT', 'The KPI was modified by someone else. Reload and try again.', { currentVersion: cur.version });
  const next = Object.fromEntries(fields.map((f) => [f, b[f] === undefined ? cur[f] : b[f]]));
  if (next.assessment === 'AUTO' && !METRIC_KEYS.includes(next.metric)) throw badRequest('UNKNOWN_METRIC', 'Automatic KPIs need a valid metric');
  const r = await c.query(
    `UPDATE kpi_definitions SET ${fields.map((f, i) => `${f} = $${i + 2}`).join(', ')}, updated_by = $${fields.length + 2}, updated_at = now(), version = version + 1 WHERE id = $1 RETURNING *`,
    [cur.id, ...fields.map((f) => next[f]), p.id]);
  await writeAudit(c, { ...ctx, action: 'kpi.definition_updated', entity: 'kpi_definition', entityId: cur.id, before: cur, after: r.rows[0] });
  return r.rows[0];
}

export async function listScorecards(c: DbClient) {
  const cards = (await c.query('SELECT * FROM kpi_scorecards ORDER BY subject_type, code')).rows;
  const items = (await c.query(`SELECT i.*, d.code AS kpi_code, d.name_vi, d.name_en, d.unit, d.direction, d.assessment FROM kpi_scorecard_items i
      JOIN kpi_definitions d ON d.id = i.kpi_id ORDER BY i.sort_order, d.code`)).rows;
  return cards.map((s) => ({ ...s, items: items.filter((i) => i.scorecard_id === s.id) }));
}
/** Thay toàn bộ chỉ tiêu của scorecard: tổng trọng số phải đúng 100. */
export async function replaceScorecardItems(c: DbClient, p: Principal, id: string, b: { version: number; items: { kpi_code: string; scope?: 'SELF' | 'TEAM' | 'DEPARTMENT'; target: number; weight: number }[] }, ctx: AuditCtx) {
  const s = (await c.query('SELECT * FROM kpi_scorecards WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!s) throw notFound('Scorecard');
  if (s.version !== b.version) throw conflict('VERSION_CONFLICT', 'The scorecard was modified by someone else. Reload and try again.', { currentVersion: s.version });
  const total = round2(b.items.reduce((a, i) => a + i.weight, 0));
  if (total !== 100) throw badRequest('WEIGHTS_NOT_100', `Weights must add up to 100 (now ${total})`, { total });
  const codes = new Set<string>();
  const rows: [string, string, number, number, number][] = [];
  for (const [i, it] of b.items.entries()) {
    if (codes.has(it.kpi_code)) throw badRequest('DUPLICATE_KPI', `KPI ${it.kpi_code} appears twice`);
    codes.add(it.kpi_code);
    const d = (await c.query('SELECT id FROM kpi_definitions WHERE code = $1 AND is_active', [it.kpi_code])).rows[0];
    if (!d) throw badRequest('UNKNOWN_KPI', `Unknown or inactive KPI ${it.kpi_code}`);
    const scope = s.subject_type === 'USER' ? (it.scope ?? 'SELF') : 'SELF';
    rows.push([d.id, scope, it.target, it.weight, i + 1]);
  }
  const before = (await listScorecards(c)).find((x) => x.id === id)?.items.map((i: any) => ({ kpi: i.kpi_code, target: i.target, weight: i.weight, scope: i.scope }));
  await c.query('DELETE FROM kpi_scorecard_items WHERE scorecard_id = $1', [id]);
  for (const [kpi, scope, target, weight, order] of rows) {
    await c.query('INSERT INTO kpi_scorecard_items (scorecard_id, kpi_id, scope, target, weight, sort_order) VALUES ($1,$2,$3,$4,$5,$6)', [id, kpi, scope, target, weight, order]);
  }
  await c.query('UPDATE kpi_scorecards SET updated_by = $2, updated_at = now(), version = version + 1 WHERE id = $1', [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'kpi.scorecard_updated', entity: 'kpi_scorecard', entityId: id, before: { items: before }, after: { items: b.items } });
  return (await listScorecards(c)).find((x) => x.id === id);
}

// ---------------- Kỳ đánh giá ----------------
export async function listPeriods(c: DbClient) {
  return (await c.query(`SELECT pe.*, (SELECT count(*)::int FROM kpi_evaluations e WHERE e.period_id = pe.id) AS evaluations,
      (SELECT count(*)::int FROM kpi_evaluations e WHERE e.period_id = pe.id AND e.status = 'APPROVED') AS approved FROM kpi_periods pe ORDER BY pe.start_date DESC, pe.code`)).rows;
}
export async function createPeriod(c: DbClient, p: Principal, b: { period_type: 'MONTH' | 'QUARTER' | 'YEAR' | 'CUSTOM'; year: number; month?: number; quarter?: number; code?: string; start_date?: string; end_date?: string }, ctx: AuditCtx) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const last = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  let code: string; let start: string; let end: string;
  if (b.period_type === 'MONTH') {
    if (!b.month) throw badRequest('MONTH_REQUIRED', 'month is required');
    code = `${b.year}-${pad(b.month)}`; start = `${code}-01`; end = `${code}-${pad(last(b.year, b.month))}`;
  } else if (b.period_type === 'QUARTER') {
    if (!b.quarter) throw badRequest('QUARTER_REQUIRED', 'quarter is required');
    const m0 = (b.quarter - 1) * 3 + 1;
    code = `${b.year}-Q${b.quarter}`; start = `${b.year}-${pad(m0)}-01`; end = `${b.year}-${pad(m0 + 2)}-${pad(last(b.year, m0 + 2))}`;
  } else if (b.period_type === 'YEAR') {
    code = String(b.year); start = `${b.year}-01-01`; end = `${b.year}-12-31`;
  } else {
    if (!b.code || !b.start_date || !b.end_date) throw badRequest('CUSTOM_PERIOD_FIELDS', 'code, start_date and end_date are required for a custom period');
    if (b.end_date < b.start_date) throw badRequest('INVALID_PERIOD', 'end_date must not be before start_date');
    code = b.code; start = b.start_date; end = b.end_date;
  }
  if ((await c.query('SELECT 1 FROM kpi_periods WHERE code = $1', [code])).rowCount) throw conflict('PERIOD_EXISTS', `Period ${code} already exists`);
  const r = await c.query(`INSERT INTO kpi_periods (code, period_type, start_date, end_date, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [code, b.period_type, start, end, p.id]);
  await writeAudit(c, { ...ctx, action: 'kpi.period_created', entity: 'kpi_period', entityId: r.rows[0].id, after: { code, start, end } });
  return r.rows[0];
}

interface Subject { type: 'DEPARTMENT' | 'TEAM' | 'USER'; id: string; teamId: string | null }
async function subjectsOf(c: DbClient, card: Record<string, any>, deptId: string): Promise<Subject[]> {
  if (card.subject_type === 'DEPARTMENT') return [{ type: 'DEPARTMENT', id: deptId, teamId: null }];
  if (card.subject_type === 'TEAM') {
    return (await c.query('SELECT id FROM teams WHERE department_id = $1 AND is_active ORDER BY code', [deptId])).rows.map((r) => ({ type: 'TEAM' as const, id: r.id, teamId: r.id }));
  }
  return (await c.query(
    `SELECT DISTINCT u.id, u.team_id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.code = $1 AND u.deleted_at IS NULL AND u.status = 'active' ORDER BY u.id`, [card.role_code])).rows.map((r) => ({ type: 'USER' as const, id: r.id, teamId: r.team_id }));
}
async function usersFor(c: DbClient, s: Subject, scope: string): Promise<string[] | null> {
  if (s.type === 'DEPARTMENT' || scope === 'DEPARTMENT') return null;
  if (s.type === 'TEAM' || scope === 'TEAM') {
    if (!s.teamId) return s.type === 'USER' ? [s.id] : [];
    return (await c.query('SELECT id FROM users WHERE team_id = $1 AND deleted_at IS NULL', [s.teamId])).rows.map((r) => r.id);
  }
  return [s.id];
}

/** Tính lại điểm tổng / xếp loại của 1 đánh giá từ các kết quả. */
async function recomputeEvaluation(c: DbClient, evaluationId: string) {
  const cap = await getSetting<number>(c, 'kpi.achievement_cap', 120);
  const scale = await getSetting<Rating[]>(c, 'kpi.rating_scale', DEFAULT_SCALE);
  const rows = (await c.query(`SELECT r.id, r.actual, r.target, r.weight, d.direction FROM kpi_results r JOIN kpi_definitions d ON d.id = r.kpi_id WHERE r.evaluation_id = $1`, [evaluationId])).rows;
  let scoreSum = 0; let weightWithData = 0; let weightAll = 0;
  for (const r of rows) {
    const ach = achievement(r.actual === null ? null : Number(r.actual), Number(r.target), r.direction, cap);
    const score = ach === null ? null : round2((ach * Number(r.weight)) / 100);
    await c.query('UPDATE kpi_results SET achievement_pct = $2, score = $3 WHERE id = $1', [r.id, ach, score]);
    weightAll += Number(r.weight);
    if (score !== null) { scoreSum += score; weightWithData += Number(r.weight); }
  }
  const total = weightWithData > 0 ? round2((scoreSum / weightWithData) * 100) : null;
  const coverage = weightAll > 0 ? round2((weightWithData / weightAll) * 100) : null;
  await c.query('UPDATE kpi_evaluations SET total_score = $2, coverage_pct = $3, rating = $4, updated_at = now() WHERE id = $1', [evaluationId, total, coverage, ratingOf(total, scale)]);
}

/** Tính KPI của kỳ cho mọi scorecard đang hoạt động. Đánh giá đã trình / đã duyệt được giữ nguyên (không tính lại). */
export async function calculatePeriod(c: DbClient, p: Principal, periodId: string, ctx: AuditCtx) {
  if (!scopeOf(p, 'kpi.manage')) throw forbidden('Missing permission kpi.manage');
  const period = (await c.query('SELECT * FROM kpi_periods WHERE id = $1 FOR UPDATE', [periodId])).rows[0];
  if (!period) throw notFound('KPI period');
  if (period.status !== 'OPEN') throw conflict('PERIOD_CLOSED', 'The period is closed');
  const deptCode = await getSetting<string>(c, 'kpi.department_code', 'PROC');
  const dept = (await c.query('SELECT id FROM departments WHERE code = $1', [deptCode])).rows[0];
  if (!dept) throw conflict('DEPARTMENT_MISSING', `Department ${deptCode} not found`);
  const cal = await loadCalendar(c);
  const months = periodMonths(period);
  const cards = (await listScorecards(c)).filter((s) => s.is_active && s.items.length);
  const seen = new Set<string>();
  let evaluations = 0; let skipped = 0;
  for (const card of cards) {
    for (const s of await subjectsOf(c, card, dept.id)) {
      const key = `${s.type}:${s.id}`;
      if (seen.has(key)) continue; // 1 người nhiều vai trò: dùng scorecard đầu tiên
      seen.add(key);
      let e = (await c.query('SELECT * FROM kpi_evaluations WHERE period_id = $1 AND subject_type = $2 AND subject_id = $3 FOR UPDATE', [periodId, s.type, s.id])).rows[0];
      if (e && ['SUBMITTED', 'APPROVED'].includes(e.status)) { skipped++; continue; }
      if (!e) {
        e = (await c.query('INSERT INTO kpi_evaluations (period_id, scorecard_id, subject_type, subject_id) VALUES ($1,$2,$3,$4) RETURNING *', [periodId, card.id, s.type, s.id])).rows[0];
      } else if (e.scorecard_id !== card.id) {
        await c.query('DELETE FROM kpi_results WHERE evaluation_id = $1', [e.id]);
        await c.query('UPDATE kpi_evaluations SET scorecard_id = $2 WHERE id = $1', [e.id, card.id]);
      }
      // Bỏ các KPI không còn trong scorecard
      await c.query('DELETE FROM kpi_results WHERE evaluation_id = $1 AND kpi_id <> ALL($2::uuid[])', [e.id, card.items.map((i: any) => i.kpi_id)]);
      for (const item of card.items) {
        const target = scaledTarget(Number(item.target), item.unit, months);
        let auto: { value: number | null; num: number | null; den: number | null; evidence: unknown[] } = { value: null, num: null, den: null, evidence: [] };
        if (item.assessment === 'AUTO') {
          const def = (await c.query('SELECT metric FROM kpi_definitions WHERE id = $1', [item.kpi_id])).rows[0];
          auto = await METRICS[def.metric]({ c, start: period.start_date, end: period.end_date, users: await usersFor(c, s, item.scope), cal });
        }
        await c.query(
          `INSERT INTO kpi_results (evaluation_id, kpi_id, scope, target, weight, auto_actual, actual, numerator, denominator, evidence)
           VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9::jsonb)
           ON CONFLICT (evaluation_id, kpi_id) DO UPDATE SET scope = EXCLUDED.scope, target = EXCLUDED.target, weight = EXCLUDED.weight,
             auto_actual = EXCLUDED.auto_actual, numerator = EXCLUDED.numerator, denominator = EXCLUDED.denominator, evidence = EXCLUDED.evidence,
             actual = CASE WHEN kpi_results.is_adjusted OR $10 THEN kpi_results.actual ELSE EXCLUDED.actual END, updated_at = now()`,
          [e.id, item.kpi_id, item.scope, target, item.weight, auto.value, auto.num, auto.den, JSON.stringify(auto.evidence), item.assessment === 'MANUAL']);
      }
      await recomputeEvaluation(c, e.id);
      evaluations++;
    }
  }
  await c.query('UPDATE kpi_periods SET calculated_at = now(), version = version + 1 WHERE id = $1', [periodId]);
  await writeAudit(c, { ...ctx, action: 'kpi.period_calculated', entity: 'kpi_period', entityId: periodId, after: { evaluations, skipped } });
  return { evaluations, skipped };
}

export async function closePeriod(c: DbClient, p: Principal, periodId: string, ctx: AuditCtx) {
  if (!scopeOf(p, 'kpi.manage')) throw forbidden('Missing permission kpi.manage');
  const period = (await c.query('SELECT * FROM kpi_periods WHERE id = $1 FOR UPDATE', [periodId])).rows[0];
  if (!period) throw notFound('KPI period');
  if (period.status === 'CLOSED') throw conflict('PERIOD_CLOSED', 'The period is already closed');
  const open = (await c.query(`SELECT count(*)::int AS n FROM kpi_evaluations WHERE period_id = $1 AND status <> 'APPROVED'`, [periodId])).rows[0].n;
  if (open > 0) throw conflict('EVALUATIONS_NOT_APPROVED', `${open} evaluation(s) are not approved yet`, { open });
  await c.query(`UPDATE kpi_periods SET status = 'CLOSED', version = version + 1 WHERE id = $1`, [periodId]);
  await writeAudit(c, { ...ctx, action: 'kpi.period_closed', entity: 'kpi_period', entityId: periodId });
}

// ---------------- Xem kết quả ----------------
const SUBJECT_NAME = `CASE e.subject_type WHEN 'USER' THEN (SELECT full_name FROM users WHERE id = e.subject_id)
  WHEN 'TEAM' THEN (SELECT name_vi FROM teams WHERE id = e.subject_id) ELSE (SELECT name_vi FROM departments WHERE id = e.subject_id) END`;

export async function listEvaluations(c: DbClient, p: Principal, q: { period_id: string; subject_type?: string }) {
  const vals: unknown[] = [q.period_id];
  const cond = evalScope(p, vals);
  let extra = '';
  if (q.subject_type) { vals.push(q.subject_type); extra = `AND e.subject_type = $${vals.length}`; }
  // Xếp hạng trong cùng scorecard, tính trên toàn bộ đối tượng (không phụ thuộc phạm vi người xem)
  const r = await c.query(
    `WITH ranked AS (
       SELECT e.id, CASE WHEN e.total_score IS NULL THEN NULL ELSE RANK() OVER (PARTITION BY e.scorecard_id ORDER BY e.total_score DESC NULLS LAST) END AS rank,
              count(*) OVER (PARTITION BY e.scorecard_id) AS rank_of
         FROM kpi_evaluations e WHERE e.period_id = $1)
     SELECT e.id, e.period_id, e.scorecard_id, s.code AS scorecard_code, s.name AS scorecard_name, e.subject_type, e.subject_id, ${SUBJECT_NAME} AS subject_name,
            e.total_score, e.coverage_pct, e.rating, e.status, e.version, rk.rank, rk.rank_of
       FROM kpi_evaluations e JOIN kpi_scorecards s ON s.id = e.scorecard_id JOIN ranked rk ON rk.id = e.id
      WHERE e.period_id = $1 AND ${cond} ${extra}
      ORDER BY e.subject_type, s.code, rk.rank NULLS LAST, subject_name`, vals);
  return r.rows;
}

export async function evaluationDetail(c: DbClient, p: Principal, id: string) {
  const e = await loadEvaluation(c, p, id);
  const results = (await c.query(
    `SELECT r.id, d.code AS kpi_code, d.name_vi, d.name_en, d.definition, d.formula, d.data_source, d.unit, d.direction, d.kind, d.assessment,
            r.scope, r.target, r.weight, r.auto_actual, r.actual, r.numerator, r.denominator, r.achievement_pct, r.score, r.is_adjusted, r.note,
            jsonb_array_length(r.evidence) AS evidence_count, r.version
       FROM kpi_results r JOIN kpi_definitions d ON d.id = r.kpi_id JOIN kpi_scorecard_items i ON i.kpi_id = r.kpi_id AND i.scorecard_id = $2
      WHERE r.evaluation_id = $1 ORDER BY i.sort_order`, [id, e.scorecard_id])).rows;
  const adjustments = (await c.query(
    `SELECT a.id, a.result_id, d.code AS kpi_code, a.old_actual, a.new_actual, a.reason, u.full_name AS adjusted_by_name, a.adjusted_at
       FROM kpi_result_adjustments a JOIN kpi_results r ON r.id = a.result_id JOIN kpi_definitions d ON d.id = r.kpi_id JOIN users u ON u.id = a.adjusted_by
      WHERE r.evaluation_id = $1 ORDER BY a.id`, [id])).rows;
  const name = (await c.query(`SELECT ${SUBJECT_NAME} AS n FROM kpi_evaluations e WHERE e.id = $1`, [id])).rows[0].n;
  return { ...e, subject_name: name, results, adjustments };
}

/** Bằng chứng (truy xuất hồ sơ gốc) của 1 KPI. */
export async function resultEvidence(c: DbClient, p: Principal, resultId: string) {
  const r = (await c.query('SELECT evaluation_id, evidence FROM kpi_results WHERE id = $1', [resultId])).rows[0];
  if (!r) throw notFound('KPI result');
  await loadEvaluation(c, p, r.evaluation_id);
  return { items: r.evidence };
}

/** Xu hướng theo tháng của 1 KPI cho 1 đối tượng (các kỳ tháng đã tính). */
export async function kpiTrend(c: DbClient, p: Principal, q: { subject_type: string; subject_id: string; kpi_code: string; limit?: number }) {
  const vals: unknown[] = [q.subject_type, q.subject_id, q.kpi_code, q.limit ?? 12];
  const cond = evalScope(p, vals);
  const r = await c.query(
    `SELECT pe.code AS period, pe.start_date, r.target, r.actual, r.achievement_pct, r.score FROM kpi_results r
       JOIN kpi_evaluations e ON e.id = r.evaluation_id JOIN kpi_periods pe ON pe.id = e.period_id JOIN kpi_definitions d ON d.id = r.kpi_id
      WHERE e.subject_type = $1 AND e.subject_id = $2 AND d.code = $3 AND pe.period_type = 'MONTH' AND ${cond}
      ORDER BY pe.start_date DESC LIMIT $4`, vals);
  return r.rows.reverse();
}

// ---------------- Điều chỉnh / nhập tay / duyệt ----------------
export async function adjustResult(c: DbClient, p: Principal, resultId: string, b: { version: number; actual: number | null; reason: string; note?: string | null }, ctx: AuditCtx) {
  const r = (await c.query(`SELECT r.*, d.assessment, d.code AS kpi_code FROM kpi_results r JOIN kpi_definitions d ON d.id = r.kpi_id WHERE r.id = $1 FOR UPDATE OF r`, [resultId])).rows[0];
  if (!r) throw notFound('KPI result');
  const e = await loadEvaluation(c, p, r.evaluation_id, true);
  await assertCanEvaluate(c, p, e);
  if (!['DRAFT', 'RETURNED'].includes(e.status)) throw conflict('EVALUATION_LOCKED', 'The evaluation was submitted or approved');
  if (e.period_status !== 'OPEN') throw conflict('PERIOD_CLOSED', 'The period is closed');
  if (r.version !== b.version) throw conflict('VERSION_CONFLICT', 'The KPI result was modified by someone else. Reload and try again.', { currentVersion: r.version });
  const reason = b.reason?.trim();
  if (!reason || reason.length < 5) throw badRequest('REASON_REQUIRED', 'A reason (min 5 characters) is required');
  if (b.actual !== null && b.actual < 0) throw badRequest('INVALID_ACTUAL', 'Actual must not be negative');
  // KPI tự động: điều chỉnh = ghi đè có lý do; actual = null -> trở lại giá trị hệ thống tính
  const restore = r.assessment === 'AUTO' && b.actual === null;
  const nextActual = restore ? r.auto_actual : b.actual;
  await c.query(`UPDATE kpi_results SET actual = $2, is_adjusted = $3, note = COALESCE($4, note), updated_by = $5, updated_at = now(), version = version + 1 WHERE id = $1`,
    [resultId, nextActual, r.assessment === 'AUTO' ? !restore : false, b.note ?? null, p.id]);
  await c.query('INSERT INTO kpi_result_adjustments (result_id, old_actual, new_actual, reason, adjusted_by) VALUES ($1,$2,$3,$4,$5)', [resultId, r.actual, nextActual, reason, p.id]);
  await recomputeEvaluation(c, r.evaluation_id);
  await writeAudit(c, { ...ctx, action: 'kpi.result_adjusted', entity: 'kpi_evaluation', entityId: r.evaluation_id,
    before: { kpi: r.kpi_code, actual: r.actual }, after: { kpi: r.kpi_code, actual: nextActual, reason } });
  return evaluationDetail(c, p, r.evaluation_id);
}

export async function evaluationAction(c: DbClient, p: Principal, id: string, b: { action: 'submit' | 'approve' | 'return'; version: number; comment?: string }, ctx: AuditCtx) {
  const e = await loadEvaluation(c, p, id, true);
  if (e.version !== b.version) throw conflict('VERSION_CONFLICT', 'The evaluation was modified by someone else. Reload and try again.', { currentVersion: e.version });
  if (e.period_status !== 'OPEN') throw conflict('PERIOD_CLOSED', 'The period is closed');
  const comment = b.comment?.trim() || null;
  let to: string;
  if (b.action === 'submit') {
    await assertCanEvaluate(c, p, e);
    if (!['DRAFT', 'RETURNED'].includes(e.status)) throw conflict('INVALID_TRANSITION', `Cannot submit from ${e.status}`);
    const missing = (await c.query(`SELECT d.code FROM kpi_results r JOIN kpi_definitions d ON d.id = r.kpi_id WHERE r.evaluation_id = $1 AND d.assessment = 'MANUAL' AND r.actual IS NULL`, [id])).rows;
    if (missing.length) throw badRequest('MANUAL_KPI_MISSING', 'Enter all qualitative KPIs before submitting', missing.map((m) => m.code));
    to = 'SUBMITTED';
    await c.query(`UPDATE kpi_evaluations SET status = 'SUBMITTED', submitted_by = $2, submitted_at = now(), comment = COALESCE($3, comment), version = version + 1, updated_at = now() WHERE id = $1`, [id, p.id, comment]);
  } else {
    if (!scopeOf(p, 'kpi.approve')) throw forbidden('Missing permission kpi.approve');
    if (e.status !== 'SUBMITTED') throw conflict('INVALID_TRANSITION', `Cannot ${b.action} from ${e.status}`);
    if (e.submitted_by === p.id || (e.subject_type === 'USER' && e.subject_id === p.id)) throw forbidden('The approver must differ from the evaluator and the person evaluated', 'MAKER_CHECKER');
    if (b.action === 'return' && (!comment || comment.length < 3)) throw badRequest('COMMENT_REQUIRED', 'A comment is required');
    to = b.action === 'approve' ? 'APPROVED' : 'RETURNED';
    await c.query(`UPDATE kpi_evaluations SET status = $2::varchar, approved_by = CASE WHEN $2::varchar = 'APPROVED' THEN $3::uuid ELSE NULL END, approved_at = CASE WHEN $2::varchar = 'APPROVED' THEN now() ELSE NULL END,
                     comment = COALESCE($4, comment), version = version + 1, updated_at = now() WHERE id = $1`, [id, to, p.id, comment]);
    if (to === 'APPROVED' && e.subject_type === 'USER') {
      await emit(c, { event: 'KPI_REVIEW', vars: { title: e.period_code, status: `${e.total_score ?? '-'} / ${e.rating ?? '-'}`, code: e.period_code }, dyn: { owner: e.subject_id }, actorId: p.id, dedupe: `kpi:${id}:v${e.version}` });
    }
  }
  await writeAudit(c, { ...ctx, action: `kpi.evaluation_${b.action}`, entity: 'kpi_evaluation', entityId: id, before: { status: e.status }, after: { status: to, comment } });
  return evaluationDetail(c, p, id);
}
