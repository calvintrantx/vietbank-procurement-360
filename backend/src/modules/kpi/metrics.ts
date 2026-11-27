/**
 * Công thức KPI tự động. Mỗi sự kiện chỉ được ghi nhận cho đúng 1 người theo quy tắc quy trách nhiệm, nên khi cộng
 * lên Team / Phòng không bị tính trùng; tỷ lệ của Team / Phòng tính lại từ tử số / mẫu số (không lấy trung bình các %).
 *
 * Quy tắc quy trách nhiệm:
 *  - PR hoàn thành / đúng hạn / thời gian xử lý: người phụ trách (PIC) hiện tại của PR; chỉ đếm PR lá (PR cha đã tách
 *    PR con thì chỉ đếm các PR con) để không tính trùng Parent / Child.
 *  - Mốc SLA: người hoàn thành mốc (completed_by). Task: người được giao. Tiết kiệm, làm lại TTMS: người lập TTMS.
 *  - Thời gian duyệt: người duyệt. Thanh toán: người lập đề nghị thanh toán. Kế hoạch: người phụ trách dòng kế hoạch.
 */
import type { DbClient } from '../../db/pool.js';
import { businessDaysBetween, computeSla, type WorkCalendar } from '../sla/calendar.js';

export interface MetricCtx { c: DbClient; start: string; end: string; users: string[] | null; cal: WorkCalendar }
export interface Evidence { entity: string; id: string; code: string; value?: number | string | null }
export interface MetricResult { value: number | null; num: number | null; den: number | null; evidence: Evidence[] }

const MAX_EVIDENCE = 200;
const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 10000) / 100 : null);
const ev = (rows: Evidence[]) => rows.slice(0, MAX_EVIDENCE);
const LEAF = `NOT EXISTS (SELECT 1 FROM purchase_requests ch WHERE ch.parent_id = pr.id AND ch.deleted_at IS NULL)`;
const IN_PERIOD_TS = (col: string) => `${col} >= $1::date AND ${col} < $2::date + 1`;
const USERS = (col: string) => `($3::uuid[] IS NULL OR ${col} = ANY($3::uuid[]))`;

async function q(m: MetricCtx, sql: string) {
  return (await m.c.query(sql, [m.start, m.end, m.users])).rows;
}

export const METRICS: Record<string, (m: MetricCtx) => Promise<MetricResult>> = {
  async PR_COMPLETED(m) {
    const rows = await q(m, `SELECT pr.id, pr.code FROM purchase_requests pr
      WHERE pr.deleted_at IS NULL AND pr.status = 'CLOSED' AND ${IN_PERIOD_TS('pr.closed_at')} AND ${LEAF} AND ${USERS('pr.pic_id')} ORDER BY pr.code`);
    return { value: rows.length, num: rows.length, den: null, evidence: ev(rows.map((r) => ({ entity: 'pr', id: r.id, code: r.code }))) };
  },

  async PR_COMPLETION_RATE(m) {
    const rows = await q(m, `SELECT pr.id, pr.code, (pr.status = 'CLOSED' AND pr.closed_at::date <= pr.deadline) AS ok FROM purchase_requests pr
      WHERE pr.deleted_at IS NULL AND pr.status <> 'CANCELLED' AND pr.deadline BETWEEN $1::date AND $2::date AND ${LEAF} AND ${USERS('pr.pic_id')} ORDER BY pr.code`);
    const num = rows.filter((r) => r.ok).length;
    return { value: pct(num, rows.length), num, den: rows.length, evidence: ev(rows.map((r) => ({ entity: 'pr', id: r.id, code: r.code, value: r.ok ? 'ON_TIME' : 'NOT_ON_TIME' }))) };
  },

  async MILESTONES_DONE(m) {
    const rows = await q(m, `SELECT m.id, pr.id AS pr_id, pr.code, m.milestone_code FROM pr_sla_milestones m JOIN purchase_requests pr ON pr.id = m.pr_id
      WHERE m.status = 'DONE' AND m.actual_end BETWEEN $1::date AND $2::date AND pr.deleted_at IS NULL
        AND ($3::uuid[] IS NULL OR m.completed_by = ANY($3::uuid[])) ORDER BY pr.code, m.seq`);
    return { value: rows.length, num: rows.length, den: null, evidence: ev(rows.map((r) => ({ entity: 'pr', id: r.pr_id, code: r.code, value: r.milestone_code }))) };
  },

  async SLA_COMPLIANCE(m) {
    const rows = await q(m, `SELECT m.pr_id, pr.code, m.milestone_code AS code_m, m.seq, m.target_days, m.status, m.actual_start, m.actual_end, m.planned_end
        FROM pr_sla_milestones m JOIN purchase_requests pr ON pr.id = m.pr_id
       WHERE m.status = 'DONE' AND m.actual_end BETWEEN $1::date AND $2::date AND pr.deleted_at IS NULL
         AND ($3::uuid[] IS NULL OR m.completed_by = ANY($3::uuid[])) ORDER BY pr.code, m.seq`);
    if (!rows.length) return { value: null, num: 0, den: 0, evidence: [] };
    const pauses = (await m.c.query(`SELECT pr_id, milestone_code, waiting_party, start_date, end_date, status FROM sla_pauses WHERE status = 'APPROVED' AND pr_id = ANY($1::uuid[])`,
      [[...new Set(rows.map((r) => r.pr_id))]])).rows;
    let num = 0;
    const evidence: Evidence[] = [];
    for (const r of rows) {
      const state = computeSla([{ ...r, code: r.code_m }], pauses.filter((x) => x.pr_id === r.pr_id), m.end, m.cal).milestones[0].state;
      if (state === 'DONE_ON_TIME') num++;
      evidence.push({ entity: 'pr', id: r.pr_id, code: r.code, value: `${r.code_m}: ${state}` });
    }
    return { value: pct(num, rows.length), num, den: rows.length, evidence: ev(evidence) };
  },

  async AVG_PROCESSING_DAYS(m) {
    const rows = await q(m, `SELECT pr.id, pr.code, pr.accepted_date, pr.closed_at::date AS closed FROM purchase_requests pr
      WHERE pr.deleted_at IS NULL AND pr.status = 'CLOSED' AND pr.accepted_date IS NOT NULL AND ${IN_PERIOD_TS('pr.closed_at')} AND ${LEAF} AND ${USERS('pr.pic_id')} ORDER BY pr.code`);
    if (!rows.length) return { value: null, num: 0, den: 0, evidence: [] };
    const days = rows.map((r) => businessDaysBetween(r.accepted_date, r.closed, m.cal));
    const total = days.reduce((a, b) => a + b, 0);
    return { value: Math.round((total / rows.length) * 100) / 100, num: total, den: rows.length, evidence: ev(rows.map((r, i) => ({ entity: 'pr', id: r.id, code: r.code, value: days[i] }))) };
  },

  async TASK_ON_TIME(m) {
    const rows = await q(m, `SELECT t.id, t.code, (t.status = 'done' AND t.completed_date <= t.deadline) AS ok FROM tasks t
      WHERE t.deleted_at IS NULL AND t.status <> 'cancelled' AND t.deadline BETWEEN $1::date AND $2::date AND ${USERS('t.assignee_id')} ORDER BY t.code`);
    const num = rows.filter((r) => r.ok).length;
    return { value: pct(num, rows.length), num, den: rows.length, evidence: ev(rows.map((r) => ({ entity: 'task', id: r.id, code: r.code, value: r.ok ? 'ON_TIME' : 'NOT_ON_TIME' }))) };
  },

  async TASKS_COMPLETED(m) {
    const rows = await q(m, `SELECT t.id, t.code FROM tasks t
      WHERE t.deleted_at IS NULL AND t.status = 'done' AND t.completed_date BETWEEN $1::date AND $2::date AND ${USERS('t.assignee_id')} ORDER BY t.code`);
    return { value: rows.length, num: rows.length, den: null, evidence: ev(rows.map((r) => ({ entity: 'task', id: r.id, code: r.code }))) };
  },

  async SAVINGS_VND(m) {
    const rows = await q(m, `SELECT t.id, t.code,
        ROUND(SUM(l.est_amount_vnd * tl.quantity / NULLIF(l.quantity, 0)), 0) AS baseline, SUM(tl.total_vnd) AS awarded
        FROM ttms t JOIN ttms_lines tl ON tl.ttms_id = t.id JOIN pr_line_items l ON l.id = tl.pr_line_id
       WHERE t.status = 'APPROVED' AND ${IN_PERIOD_TS('t.approved_at')} AND ${USERS('t.prepared_by')}
       GROUP BY t.id, t.code ORDER BY t.code`);
    if (!rows.length) return { value: null, num: 0, den: 0, evidence: [] };
    const base = rows.reduce((a, r) => a + Number(r.baseline ?? 0), 0);
    const saved = rows.reduce((a, r) => a + Number(r.baseline ?? 0) - Number(r.awarded ?? 0), 0);
    return { value: saved, num: saved, den: base, evidence: ev(rows.map((r) => ({ entity: 'ttms', id: r.id, code: r.code, value: Number(r.baseline ?? 0) - Number(r.awarded ?? 0) }))) };
  },

  async REWORK_RATE(m) {
    const rows = await q(m, `SELECT t.id, t.code, bool_or(a.status IN ('returned','rejected')) AS rework FROM ttms t JOIN ttms_approvals a ON a.ttms_id = t.id
       WHERE a.decided_at IS NOT NULL AND ${IN_PERIOD_TS('a.decided_at')} AND ${USERS('t.prepared_by')} GROUP BY t.id, t.code ORDER BY t.code`);
    const num = rows.filter((r) => r.rework).length;
    return { value: pct(num, rows.length), num, den: rows.length, evidence: ev(rows.map((r) => ({ entity: 'ttms', id: r.id, code: r.code, value: r.rework ? 'RETURNED' : 'OK' }))) };
  },

  async APPROVAL_TURNAROUND_HOURS(m) {
    const rows = await q(m, `SELECT t.id, t.code, EXTRACT(EPOCH FROM (a.decided_at - a.activated_at)) / 3600 AS hours FROM ttms_approvals a JOIN ttms t ON t.id = a.ttms_id
       WHERE a.decided_at IS NOT NULL AND a.activated_at IS NOT NULL AND ${IN_PERIOD_TS('a.decided_at')}
         AND ($3::uuid[] IS NULL OR a.decided_by = ANY($3::uuid[])) ORDER BY a.decided_at`);
    if (!rows.length) return { value: null, num: 0, den: 0, evidence: [] };
    const total = rows.reduce((s, r) => s + Number(r.hours), 0);
    return { value: Math.round((total / rows.length) * 100) / 100, num: Math.round(total * 100) / 100, den: rows.length,
      evidence: ev(rows.map((r) => ({ entity: 'ttms', id: r.id, code: r.code, value: Math.round(Number(r.hours) * 100) / 100 }))) };
  },

  async PAYMENT_ON_TIME(m) {
    const rows = await q(m, `SELECT p.id, p.code, ms.contract_id, (p.actual_date <= ms.planned_date) AS ok FROM payments p JOIN payment_milestones ms ON ms.id = p.milestone_id
       WHERE p.status = 'PAID' AND p.payment_type <> 'REFUND' AND ms.planned_date IS NOT NULL AND p.actual_date BETWEEN $1::date AND $2::date
         AND ${USERS('p.requested_by')} ORDER BY p.code`);
    const num = rows.filter((r) => r.ok).length;
    return { value: pct(num, rows.length), num, den: rows.length, evidence: ev(rows.map((r) => ({ entity: 'contract', id: r.contract_id, code: r.code, value: r.ok ? 'ON_TIME' : 'LATE' }))) };
  },

  async PAYMENTS_PROCESSED(m) {
    const rows = await q(m, `SELECT p.id, p.code, ms.contract_id FROM payments p JOIN payment_milestones ms ON ms.id = p.milestone_id
       WHERE p.status = 'PAID' AND p.actual_date BETWEEN $1::date AND $2::date AND ${USERS('p.requested_by')} ORDER BY p.code`);
    return { value: rows.length, num: rows.length, den: null, evidence: ev(rows.map((r) => ({ entity: 'contract', id: r.contract_id, code: r.code }))) };
  },

  async PLAN_COMPLETION(m) {
    const rows = await q(m, `SELECT pi.id, pi.code, EXISTS (SELECT 1 FROM pr_plan_links k JOIN purchase_requests pr ON pr.id = k.pr_id
              WHERE k.plan_item_id = pi.id AND pr.deleted_at IS NULL AND pr.status NOT IN ('DRAFT','CANCELLED') AND pr.submitted_at < $2::date + 1) AS ok
         FROM plan_items pi
        WHERE pi.deleted_at IS NULL AND pi.status IN ('APPROVED','CLOSED') AND pi.fiscal_year = EXTRACT(YEAR FROM $2::date)
          AND ($1::date IS NOT NULL) AND ${USERS('pi.pic_id')} ORDER BY pi.code`);
    const num = rows.filter((r) => r.ok).length;
    return { value: pct(num, rows.length), num, den: rows.length, evidence: ev(rows.map((r) => ({ entity: 'plan', id: r.id, code: r.code, value: r.ok ? 'PR_SUBMITTED' : 'NO_PR' }))) };
  },

  async BUDGET_UTILIZATION(m) {
    const rows = await q(m, `SELECT pi.id, pi.code, pi.approved_amount_vnd AS approved,
          COALESCE((SELECT SUM(k.allocated_amount_vnd) FROM pr_plan_links k JOIN purchase_requests pr ON pr.id = k.pr_id
                     WHERE k.plan_item_id = pi.id AND pr.deleted_at IS NULL AND pr.status <> 'CANCELLED'), 0) AS used
         FROM plan_items pi
        WHERE pi.deleted_at IS NULL AND pi.status IN ('APPROVED','CLOSED') AND pi.fiscal_year = EXTRACT(YEAR FROM $2::date)
          AND ($1::date IS NOT NULL) AND ${USERS('pi.pic_id')} ORDER BY pi.code`);
    const den = rows.reduce((s, r) => s + Number(r.approved ?? 0), 0);
    const num = rows.reduce((s, r) => s + Number(r.used ?? 0), 0);
    return { value: pct(num, den), num, den, evidence: ev(rows.map((r) => ({ entity: 'plan', id: r.id, code: r.code, value: Number(r.used) }))) };
  },
};
export const METRIC_KEYS = Object.keys(METRICS);
