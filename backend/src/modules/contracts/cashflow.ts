/**
 * Lịch thanh toán và dòng tiền (REQ-MN-038–040, AT-MN-23, 25, 26).
 *
 * - Kế hoạch (planned): giá trị từng đợt (VND) theo tháng của ngày đến hạn; đợt theo sự kiện chưa xảy ra dùng ngày dự kiến.
 * - Thực tế (actual): số đã trả (PAID, hoàn tiền trừ ra) theo tháng của ngày thanh toán thực tế.
 * - Dự báo (forecast): phần còn phải trả của từng đợt, đặt vào tháng đến hạn; đợt quá hạn dồn vào tháng hiện tại;
 *   đợt chưa có ngày nào vào nhóm "Chưa xếp lịch".
 * - Chênh lệch = thực tế - kế hoạch.
 * Chỉ tính hợp đồng người xem đọc được thanh toán VÀ xem được giá (cùng điều kiện với màn hình chi tiết hợp đồng).
 * Tiền là VND số nguyên, cộng bằng BigInt.
 */
import type { DbClient } from '../../db/pool.js';
import { contractReadCond, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { forbidden } from '../../core/errors.js';
import { contractAccessColumns, milestoneFigures } from './service.js';
import { canViewPackageFinancial, loadPackage } from '../packages/service.js';

const vnd = (v: unknown) => BigInt(String(v ?? '0').split('.')[0] || '0');
const monthOf = (d: string) => d.slice(0, 7);

function monthList(from: string, n: number): string[] {
  const [y, m] = from.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const t = (m - 1) + i;
    return `${y + Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
  });
}

export interface CashFlowQuery { from?: string; months?: number; contract_id?: string; vendor_id?: string; package_id?: string }

export async function cashFlow(c: DbClient, p: Principal, q: CashFlowQuery) {
  const today = new Date().toISOString().slice(0, 10);
  const months = monthList(q.from ?? monthOf(today), q.months ?? 12);
  const params = new SqlParams();
  const where = ['ct.deleted_at IS NULL', contractReadCond(p, 'ct', params)];
  if (q.contract_id) where.push(`ct.id = ${params.add(q.contract_id)}`);
  if (q.vendor_id) where.push(`ct.vendor_id = ${params.add(q.vendor_id)}`);
  if (q.package_id) {
    const pkg = await loadPackage(c, p, q.package_id);
    if (!canViewPackageFinancial(p, pkg)) throw forbidden('Package financial figures are not visible to you', 'FINANCIAL_HIDDEN');
    // Hợp đồng có dòng thuộc PR của gói (PR liên kết và toàn bộ PR con / cháu).
    where.push(`ct.id IN (
      WITH RECURSIVE tree AS (SELECT pr_id AS id FROM package_pr_links WHERE package_id = ${params.add(q.package_id)}
                              UNION SELECT x.id FROM purchase_requests x JOIN tree t ON x.parent_id = t.id)
      SELECT cl.contract_id FROM contract_lines cl JOIN ttms_lines tl ON tl.id = cl.ttms_line_id
        JOIN pr_line_items li ON li.id = tl.pr_line_id JOIN tree ON tree.id = li.pr_id)`);
  }
  const visible = await c.query(
    `SELECT x.id, x.code, x.title, x.vendor_name FROM (
       SELECT ct.id, ct.code, ct.title, v.name AS vendor_name, ${contractAccessColumns(p, params)}
         FROM contracts ct JOIN vendors v ON v.id = ct.vendor_id WHERE ${where.join(' AND ')}) x
      WHERE x.can_read_payments AND x.can_view_price`, params.values);
  const ids = visible.rows.map((r) => r.id);
  const byId = new Map(visible.rows.map((r) => [r.id, r]));

  const ms = ids.length ? (await c.query(
    `SELECT m.id, m.code, m.contract_id, m.seq, m.description, m.trigger_type, m.due_basis, m.due_days, m.planned_date, m.planned_total, m.planned_total_vnd,
            m.is_on_hold, m.is_cancelled, s.basis_date, s.due_date
       FROM payment_milestones m JOIN payment_milestone_schedule s ON s.milestone_id = m.id
      WHERE m.contract_id = ANY($1::uuid[]) AND NOT m.is_cancelled ORDER BY m.contract_id, m.seq`, [ids])).rows : [];
  const pays = ms.length ? (await c.query(
    `SELECT p.milestone_id, p.status, p.payment_type, p.amount, p.amount_vnd, p.actual_date FROM payments p
      WHERE p.milestone_id = ANY($1::uuid[]) AND p.status = 'PAID'`, [ms.map((m) => m.id)])).rows : [];

  const planned = new Map<string, bigint>();
  const actual = new Map<string, bigint>();
  const forecast = new Map<string, bigint>();
  const add = (map: Map<string, bigint>, k: string, v: bigint) => map.set(k, (map.get(k) ?? 0n) + v);
  for (const x of pays) add(actual, monthOf(x.actual_date), x.payment_type === 'REFUND' ? -vnd(x.amount_vnd) : vnd(x.amount_vnd));

  const schedule = [];
  for (const m of ms) {
    const f = milestoneFigures(m, pays, today);
    const paidVnd = pays.filter((x) => x.milestone_id === m.id).reduce((a, x) => a + (x.payment_type === 'REFUND' ? -vnd(x.amount_vnd) : vnd(x.amount_vnd)), 0n);
    const plannedVnd = vnd(m.planned_total_vnd);
    const outVnd = plannedVnd - paidVnd > 0n ? plannedVnd - paidVnd : 0n;
    const when = f.forecast_date as string | null;
    add(planned, when ? monthOf(when) : 'UNSCHEDULED', plannedVnd);
    if (outVnd > 0n && !m.is_on_hold) add(forecast, !when ? 'UNSCHEDULED' : when < today ? monthOf(today) : monthOf(when), outVnd);
    const ct = byId.get(m.contract_id)!;
    schedule.push({
      milestone_id: m.id, code: m.code, contract_id: m.contract_id, contract_code: ct.code, vendor_name: ct.vendor_name, seq: m.seq,
      description: m.description, trigger_type: m.trigger_type, due_basis: m.due_basis, due_days: m.due_days, basis_date: m.basis_date,
      planned_date: m.planned_date, due_date: f.due_date, forecast_date: when, derived_status: f.derived_status, delay_days: f.delay_days,
      planned_vnd: plannedVnd.toString(), paid_vnd: paidVnd.toString(), outstanding_vnd: outVnd.toString(), is_on_hold: m.is_on_hold,
    });
  }
  const rows = months.map((month) => {
    const pl = planned.get(month) ?? 0n;
    const ac = actual.get(month) ?? 0n;
    return { month, planned: pl.toString(), actual: ac.toString(), forecast: (forecast.get(month) ?? 0n).toString(), variance: (ac - pl).toString(), is_past: month < monthOf(today) };
  });
  const sum = (map: Map<string, bigint>) => [...map.values()].reduce((a, v) => a + v, 0n).toString();
  return {
    currency: 'VND', today, months: rows,
    unscheduled: { planned: (planned.get('UNSCHEDULED') ?? 0n).toString(), forecast: (forecast.get('UNSCHEDULED') ?? 0n).toString() },
    totals: { planned: sum(planned), actual: sum(actual), outstanding: sum(forecast) },
    overdue: schedule.filter((s) => s.derived_status === 'OVERDUE').length,
    awaiting_trigger: schedule.filter((s) => s.derived_status === 'AWAITING_TRIGGER').length,
    contracts: visible.rows.length,
    schedule: schedule.sort((a, b) => String(a.forecast_date ?? '9999').localeCompare(String(b.forecast_date ?? '9999')) || a.code.localeCompare(b.code)),
  };
}
