import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { scopeOf, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { writeAudit } from '../../core/audit.js';
import type { AuditCtx } from '../pr/service.js';
import { loadChain } from '../finance/loader.js';

/**
 * Ngân sách gốc (Budget Master, REQ-MN-006). Số tiền VND, so sánh bằng BigInt.
 * - approved_amount_vnd: trần hiện hành (khi DRAFT là số đề xuất).
 * - contingency_vnd: dự phòng giữ lại, không phân bổ cho gói.
 * - Phân bổ = tổng ngân sách được duyệt của các gói kế hoạch (plan_items) đã duyệt gắn vào ngân sách này.
 *   Số khả dụng = trần - dự phòng - phân bổ. Không cộng chi tiết hạng mục (plan_item_lines) vào đây.
 */

export const BUDGET_STATUSES = ['DRAFT', 'APPROVED', 'CLOSED'] as const;
/** Trạng thái gói được tính là đã phân bổ / đang chờ phân bổ từ ngân sách gốc. */
export const ALLOCATED_PLAN_STATUSES = ['APPROVED', 'CLOSED'];
export const PENDING_PLAN_STATUSES = ['DRAFT', 'UNIT_REVIEW', 'SUBMITTED'];

export const BUDGET_SELECT = `
  b.id, b.code, b.fiscal_year, b.name, b.owner_department_id, od.name_vi AS owner_department_name, od.name_en AS owner_department_name_en,
  b.beneficiary_department_id, bd.name_vi AS beneficiary_department_name, bd.name_en AS beneficiary_department_name_en,
  b.cost_center, b.funding_source, b.expense_type, b.original_amount_vnd, b.approved_amount_vnd, b.contingency_vnd,
  b.status, b.notes, b.approved_by, ab.full_name AS approved_by_name, b.approved_at, b.created_by, cb.full_name AS created_by_name,
  b.version, b.created_at, b.updated_at,
  COALESCE(agg.allocated_vnd, 0)::text AS allocated_vnd, COALESCE(agg.pending_vnd, 0)::text AS pending_vnd, COALESCE(agg.package_count, 0)::int AS package_count`;

export const BUDGET_JOINS = `
  FROM budgets b
  JOIN departments od ON od.id = b.owner_department_id
  LEFT JOIN departments bd ON bd.id = b.beneficiary_department_id
  LEFT JOIN users ab ON ab.id = b.approved_by
  LEFT JOIN users cb ON cb.id = b.created_by
  LEFT JOIN LATERAL (
    SELECT SUM(pi.approved_amount_vnd) FILTER (WHERE pi.status IN ('APPROVED','CLOSED')) AS allocated_vnd,
           SUM(ROUND(pi.proposed_amount * pi.fx_rate_to_vnd, 0)) FILTER (WHERE pi.status IN ('DRAFT','UNIT_REVIEW','SUBMITTED')) AS pending_vnd,
           COUNT(*) AS package_count
      FROM plan_items pi WHERE pi.budget_id = b.id AND pi.deleted_at IS NULL
  ) agg ON TRUE`;

/** Phạm vi đọc ngân sách gốc theo plan.read: all; department = đơn vị sở hữu / thụ hưởng là đơn vị mình; còn lại = người lập. */
export function budgetScopeCond(p: Principal, perm: string, a: string, params: SqlParams): string {
  const scope = scopeOf(p, perm);
  if (!scope) return 'FALSE';
  if (scope === 'all') return 'TRUE';
  if (scope === 'granted') return 'FALSE';
  const parts = [`${a}.created_by = ${params.add(p.id)}`];
  if (scope === 'department' && p.departmentId) {
    const d = params.add(p.departmentId);
    parts.push(`${a}.owner_department_id = ${d}`, `${a}.beneficiary_department_id = ${d}`);
  }
  return `(${parts.join(' OR ')})`;
}

/** Thêm số liệu khả dụng và chuỗi tài chính (cam kết / đã trả) tổng từ các gói đã gắn. */
export function withBudgetFigures(rows: Record<string, any>[], committedByBudget: Map<string, { committed: bigint; paid: bigint }>) {
  return rows.map((b) => {
    const approved = BigInt(b.approved_amount_vnd);
    const contingency = BigInt(b.contingency_vnd);
    const allocated = BigInt(b.allocated_vnd);
    const f = committedByBudget.get(b.id) ?? { committed: 0n, paid: 0n };
    return {
      ...b,
      figures: {
        approved_vnd: String(approved),
        contingency_vnd: String(contingency),
        allocatable_vnd: String(approved - contingency),
        allocated_vnd: String(allocated),
        pending_vnd: b.pending_vnd,
        available_vnd: String(approved - contingency - allocated),
        committed_vnd: String(f.committed),
        paid_vnd: String(f.paid),
      },
    };
  });
}

/** Cam kết / đã trả theo ngân sách gốc, cộng từ chuỗi tài chính của từng gói (mỗi gói thuộc tối đa 1 ngân sách nên không trùng). */
export async function committedByBudget(c: DbClient, budgetIds: string[]) {
  const out = new Map<string, { committed: bigint; paid: bigint }>();
  if (!budgetIds.length) return out;
  const plans = await c.query(`SELECT id, budget_id FROM plan_items WHERE budget_id = ANY($1::uuid[]) AND deleted_at IS NULL`, [budgetIds]);
  if (!plans.rowCount) return out;
  const chain = await loadChain(c);
  for (const r of plans.rows) {
    const f = chain.byPlan.get(r.id);
    if (!f) continue;
    const acc = out.get(r.budget_id) ?? { committed: 0n, paid: 0n };
    acc.committed += f.committed;
    acc.paid += f.paid;
    out.set(r.budget_id, acc);
  }
  return out;
}

async function budgetFlags(p: Principal, b: { owner_department_id: string; beneficiary_department_id: string | null; created_by: string }) {
  const can = (perm: string) => {
    const s = scopeOf(p, perm);
    if (!s || s === 'granted') return false;
    if (s === 'all') return true;
    if (b.created_by === p.id) return true;
    return s === 'department' && !!p.departmentId && [b.owner_department_id, b.beneficiary_department_id].includes(p.departmentId);
  };
  return { can_manage: can('budget.manage'), can_approve: can('plan.approve') };
}

export async function loadBudget(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const params = new SqlParams();
  const idP = params.add(id);
  if (forUpdate) await c.query('SELECT 1 FROM budgets WHERE id = $1 FOR UPDATE', [id]);
  const r = await c.query(
    `SELECT ${BUDGET_SELECT} ${BUDGET_JOINS}
      WHERE b.id = ${idP} AND b.deleted_at IS NULL AND ${budgetScopeCond(p, 'plan.read', 'b', params)}`, params.values);
  if (!r.rowCount) throw notFound('Budget');
  return { ...r.rows[0], ...(await budgetFlags(p, r.rows[0])) };
}

export async function budgetDetail(c: DbClient, p: Principal, id: string) {
  const b = await loadBudget(c, p, id);
  const [withF] = withBudgetFigures([b], await committedByBudget(c, [id]));
  const params = new SqlParams();
  const bid = params.add(id);
  const packages = await c.query(
    `SELECT pi.id, pi.code, pi.name, pi.status, pi.department_id, d.name_vi AS department_name, pi.currency,
            pi.proposed_amount, pi.approved_amount, pi.approved_amount_vnd,
            (SELECT COALESCE(SUM(l.line_total), 0) FROM plan_item_lines l WHERE l.plan_item_id = pi.id AND l.deleted_at IS NULL)::text AS lines_total
       FROM plan_items pi JOIN departments d ON d.id = pi.department_id
      WHERE pi.budget_id = ${bid} AND pi.deleted_at IS NULL
      ORDER BY pi.code`, params.values);
  const revisions = await c.query(
    `SELECT r.*, rq.full_name AS requested_by_name, dc.full_name AS decided_by_name
       FROM budget_revisions r JOIN users rq ON rq.id = r.requested_by LEFT JOIN users dc ON dc.id = r.decided_by
      WHERE r.budget_id = $1 ORDER BY r.revision_no DESC`, [id]);
  return { ...withF, packages: packages.rows, revisions: revisions.rows };
}

export interface BudgetInput {
  code?: string; fiscal_year?: number; name?: string; owner_department_id?: string; beneficiary_department_id?: string | null;
  cost_center?: string | null; funding_source?: string | null; expense_type?: 'CAPEX' | 'OPEX';
  approved_amount_vnd?: string; contingency_vnd?: string; notes?: string | null;
}

async function assertActiveDepartment(c: DbClient, id: string | null | undefined, code: string) {
  if (!id) return;
  const r = await c.query('SELECT 1 FROM departments WHERE id = $1 AND is_active', [id]);
  if (!r.rowCount) throw badRequest(code, 'Unknown or inactive unit');
}

function assertContingency(approved: string, contingency: string) {
  if (BigInt(contingency) > BigInt(approved)) throw badRequest('CONTINGENCY_EXCEEDS_BUDGET', 'Contingency cannot exceed the budget amount');
}

export async function createBudget(c: DbClient, p: Principal, input: BudgetInput & { code: string; fiscal_year: number; name: string; owner_department_id: string; expense_type: 'CAPEX' | 'OPEX' }, ctx: AuditCtx) {
  if (!scopeOf(p, 'budget.manage')) throw forbidden('Missing permission budget.manage');
  await assertActiveDepartment(c, input.owner_department_id, 'INVALID_OWNER_UNIT');
  await assertActiveDepartment(c, input.beneficiary_department_id, 'INVALID_BENEFICIARY_UNIT');
  const approved = input.approved_amount_vnd ?? '0';
  const contingency = input.contingency_vnd ?? '0';
  assertContingency(approved, contingency);
  const dup = await c.query('SELECT 1 FROM budgets WHERE fiscal_year = $1 AND code = $2 AND deleted_at IS NULL', [input.fiscal_year, input.code.trim()]);
  if (dup.rowCount) throw conflict('BUDGET_CODE_EXISTS', `Budget ${input.code} already exists for ${input.fiscal_year}`);
  const r = await c.query(
    `INSERT INTO budgets (code, fiscal_year, name, owner_department_id, beneficiary_department_id, cost_center, funding_source, expense_type,
                          approved_amount_vnd, contingency_vnd, notes, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$10::numeric,$11,$12,$12) RETURNING id`,
    [input.code.trim(), input.fiscal_year, input.name.trim(), input.owner_department_id, input.beneficiary_department_id ?? null,
     input.cost_center?.trim() || null, input.funding_source?.trim() || null, input.expense_type, approved, contingency, input.notes ?? null, p.id]);
  const id = r.rows[0].id as string;
  await writeAudit(c, { ...ctx, action: 'budget.created', entity: 'budget', entityId: id, after: { ...input, approved_amount_vnd: approved, contingency_vnd: contingency } });
  return id;
}

const EDITABLE = ['code', 'fiscal_year', 'name', 'owner_department_id', 'beneficiary_department_id', 'cost_center', 'funding_source',
  'expense_type', 'approved_amount_vnd', 'contingency_vnd', 'notes'] as const;
/** Trường sửa trực tiếp được sau khi duyệt (không ảnh hưởng số tiền / phạm vi). Đổi tiền phải qua điều chỉnh có duyệt. */
const FREE_AFTER_APPROVAL = new Set(['name', 'cost_center', 'funding_source', 'notes', 'beneficiary_department_id']);

export async function updateBudget(c: DbClient, p: Principal, id: string, input: BudgetInput & { version: number }, ctx: AuditCtx) {
  const b = await loadBudget(c, p, id, true);
  if (!b.can_manage) throw forbidden('Missing permission budget.manage on this record');
  if (b.version !== input.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: b.version });
  if (b.status === 'CLOSED') throw conflict('BUDGET_CLOSED', 'The budget is closed');
  const changes: Record<string, unknown> = {};
  for (const f of EDITABLE) {
    const v = input[f];
    if (v === undefined) continue;
    const cur = b[f] === null || b[f] === undefined ? null : String(b[f]);
    const nv = v === null ? null : String(v).trim();
    if (nv !== cur) changes[f] = v === null ? null : (typeof v === 'string' ? v.trim() : v);
  }
  if (!Object.keys(changes).length) return;
  if (b.status === 'APPROVED') {
    const blocked = Object.keys(changes).filter((k) => !FREE_AFTER_APPROVAL.has(k));
    if (blocked.length) throw conflict('BUDGET_LOCKED', 'Approved budgets change amount or scope only through an approved revision', blocked);
  }
  if ('owner_department_id' in changes) await assertActiveDepartment(c, changes.owner_department_id as string, 'INVALID_OWNER_UNIT');
  if ('beneficiary_department_id' in changes) await assertActiveDepartment(c, changes.beneficiary_department_id as string | null, 'INVALID_BENEFICIARY_UNIT');
  assertContingency(String(changes.approved_amount_vnd ?? b.approved_amount_vnd), String(changes.contingency_vnd ?? b.contingency_vnd));
  if ('code' in changes || 'fiscal_year' in changes) {
    const year = changes.fiscal_year ?? b.fiscal_year;
    const code = changes.code ?? b.code;
    const dup = await c.query('SELECT 1 FROM budgets WHERE fiscal_year = $1 AND code = $2 AND id <> $3 AND deleted_at IS NULL', [year, code, id]);
    if (dup.rowCount) throw conflict('BUDGET_CODE_EXISTS', `Budget ${code} already exists for ${year}`);
    if ('fiscal_year' in changes && b.package_count > 0) throw conflict('BUDGET_HAS_PACKAGES', 'Unlink the plan packages before changing the fiscal year');
  }
  const vals: unknown[] = [id];
  const sets: string[] = [];
  for (const [k, v] of Object.entries(changes)) {
    vals.push(v);
    sets.push(`${k} = $${vals.length}${k.endsWith('_vnd') ? '::numeric' : ''}`);
  }
  vals.push(p.id);
  sets.push(`updated_by = $${vals.length}`, 'updated_at = now()', 'version = version + 1');
  await c.query(`UPDATE budgets SET ${sets.join(', ')} WHERE id = $1`, vals);
  await writeAudit(c, { ...ctx, action: 'budget.updated', entity: 'budget', entityId: id,
    before: Object.fromEntries(Object.keys(changes).map((k) => [k, b[k]])), after: changes });
}

export const BUDGET_ACTIONS = ['approve', 'close', 'reopen'] as const;

export async function budgetAction(c: DbClient, p: Principal, id: string, body: { action: (typeof BUDGET_ACTIONS)[number]; version: number }, ctx: AuditCtx) {
  const b = await loadBudget(c, p, id, true);
  if (b.version !== body.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: b.version });
  if (!b.can_approve) throw forbidden('Missing permission plan.approve on this record');
  let to: string;
  const extra: string[] = [];
  switch (body.action) {
    case 'approve':
      if (b.status !== 'DRAFT') throw conflict('INVALID_TRANSITION', `Cannot approve from ${b.status}`);
      if (b.created_by === p.id) throw forbidden('Maker-checker: the creator cannot approve their own budget', 'MAKER_CHECKER');
      if (BigInt(b.approved_amount_vnd) <= 0n) throw unprocessable('AMOUNT_REQUIRED', 'Budget amount must be greater than 0');
      extra.push('original_amount_vnd = COALESCE(original_amount_vnd, approved_amount_vnd)', 'approved_at = now()', 'approved_by = $3');
      to = 'APPROVED';
      break;
    case 'close':
      if (b.status !== 'APPROVED') throw conflict('INVALID_TRANSITION', `Cannot close from ${b.status}`);
      to = 'CLOSED';
      break;
    case 'reopen':
      if (b.status !== 'CLOSED') throw conflict('INVALID_TRANSITION', `Cannot reopen from ${b.status}`);
      to = 'APPROVED';
      break;
  }
  await c.query(`UPDATE budgets SET status = $2, updated_by = $3, updated_at = now(), version = version + 1
                 ${extra.length ? ', ' + extra.join(', ') : ''} WHERE id = $1`, [id, to, p.id]);
  await writeAudit(c, { ...ctx, action: `budget.${body.action}`, entity: 'budget', entityId: id, before: { status: b.status }, after: { status: to } });
}

export async function requestBudgetRevision(c: DbClient, p: Principal, id: string, body: { new_amount_vnd: string; new_contingency_vnd?: string; reason: string }, ctx: AuditCtx) {
  const b = await loadBudget(c, p, id, true);
  if (!b.can_manage) throw forbidden('Missing permission budget.manage on this record');
  if (b.status !== 'APPROVED') throw conflict('INVALID_TRANSITION', 'Only approved budgets are revised; edit a draft directly');
  if (body.reason.trim().length < 5) throw badRequest('COMMENT_REQUIRED', 'A reason is required');
  const newContingency = body.new_contingency_vnd ?? String(b.contingency_vnd);
  assertContingency(body.new_amount_vnd, newContingency);
  if (BigInt(body.new_amount_vnd) === BigInt(b.approved_amount_vnd) && BigInt(newContingency) === BigInt(b.contingency_vnd)) {
    throw badRequest('NO_CHANGE', 'The revision does not change the amounts');
  }
  const pending = await c.query(`SELECT 1 FROM budget_revisions WHERE budget_id = $1 AND status = 'PENDING'`, [id]);
  if (pending.rowCount) throw conflict('REVISION_PENDING', 'Another revision is waiting for a decision');
  const no = (await c.query('SELECT COALESCE(MAX(revision_no), 0) + 1 AS n FROM budget_revisions WHERE budget_id = $1', [id])).rows[0].n;
  const r = await c.query(
    `INSERT INTO budget_revisions (budget_id, revision_no, old_amount_vnd, new_amount_vnd, old_contingency_vnd, new_contingency_vnd, reason, requested_by)
     VALUES ($1,$2,$3::numeric,$4::numeric,$5::numeric,$6::numeric,$7,$8) RETURNING id`,
    [id, no, b.approved_amount_vnd, body.new_amount_vnd, b.contingency_vnd, newContingency, body.reason.trim(), p.id]);
  await writeAudit(c, { ...ctx, action: 'budget.revision_requested', entity: 'budget', entityId: id,
    after: { revision_id: r.rows[0].id, revision_no: no, new_amount_vnd: body.new_amount_vnd, new_contingency_vnd: newContingency, reason: body.reason } });
  return r.rows[0].id as string;
}

export async function decideBudgetRevision(c: DbClient, p: Principal, id: string, revisionId: string, body: { decision: 'approve' | 'reject'; note?: string }, ctx: AuditCtx) {
  const b = await loadBudget(c, p, id, true);
  if (!b.can_approve) throw forbidden('Missing permission plan.approve on this record');
  const rev = await c.query('SELECT * FROM budget_revisions WHERE id = $1 AND budget_id = $2 FOR UPDATE', [revisionId, id]);
  if (!rev.rowCount) throw notFound('Revision');
  const r = rev.rows[0];
  if (r.status !== 'PENDING') throw conflict('REVISION_DECIDED', 'This revision was already decided');
  if (r.requested_by === p.id) throw forbidden('Maker-checker: the requester cannot approve their own revision', 'MAKER_CHECKER');
  if (body.decision === 'reject') {
    if (!body.note || body.note.trim().length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required to reject');
    await c.query(`UPDATE budget_revisions SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [revisionId, p.id, body.note.trim()]);
    await writeAudit(c, { ...ctx, action: 'budget.revision_rejected', entity: 'budget', entityId: id, after: { revision_id: revisionId, note: body.note } });
    return;
  }
  // Không được giảm trần xuống dưới phần đã phân bổ cho các gói đã duyệt.
  const allocatable = BigInt(r.new_amount_vnd) - BigInt(r.new_contingency_vnd);
  if (allocatable < BigInt(b.allocated_vnd)) {
    throw unprocessable('BELOW_ALLOCATED', 'The new budget (minus contingency) is lower than the amount already allocated to approved packages', { allocated_vnd: b.allocated_vnd });
  }
  await c.query(`UPDATE budgets SET approved_amount_vnd = $2::numeric, contingency_vnd = $3::numeric, updated_by = $4, updated_at = now(), version = version + 1 WHERE id = $1`,
    [id, r.new_amount_vnd, r.new_contingency_vnd, p.id]);
  await c.query(`UPDATE budget_revisions SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [revisionId, p.id, body.note?.trim() || null]);
  await writeAudit(c, { ...ctx, action: 'budget.revision_approved', entity: 'budget', entityId: id,
    before: { approved_amount_vnd: r.old_amount_vnd, contingency_vnd: r.old_contingency_vnd },
    after: { revision_id: revisionId, approved_amount_vnd: r.new_amount_vnd, contingency_vnd: r.new_contingency_vnd } });
}

/**
 * Gói kế hoạch gắn ngân sách gốc phải cùng năm tài chính; ngân sách chưa đóng và người dùng được đọc ngân sách đó.
 * Gọi khi tạo / sửa gói.
 */
export async function assertBudgetLinkable(c: DbClient, p: Principal, budgetId: string, fiscalYear: number) {
  const params = new SqlParams();
  const idP = params.add(budgetId);
  const r = await c.query(`SELECT b.fiscal_year, b.status FROM budgets b WHERE b.id = ${idP} AND b.deleted_at IS NULL AND ${budgetScopeCond(p, 'plan.read', 'b', params)}`, params.values);
  if (!r.rowCount) throw badRequest('INVALID_BUDGET', 'Unknown budget');
  if (r.rows[0].fiscal_year !== fiscalYear) throw unprocessable('BUDGET_YEAR_MISMATCH', 'The budget belongs to another fiscal year');
  if (r.rows[0].status === 'CLOSED') throw unprocessable('BUDGET_CLOSED', 'The budget is closed');
}

/**
 * Kiểm tra trần ngân sách gốc sau khi ngân sách được duyệt của một gói thay đổi (duyệt gói, điều chỉnh, bổ sung).
 * Gọi SAU câu lệnh UPDATE trong cùng transaction: vượt trần thì ném lỗi và toàn bộ giao dịch bị huỷ.
 * Khoá dòng ngân sách để hai lần duyệt đồng thời không cùng vượt trần.
 */
export async function assertBudgetCeiling(c: DbClient, planId: string) {
  const r = await c.query('SELECT budget_id FROM plan_items WHERE id = $1', [planId]);
  const budgetId = r.rows[0]?.budget_id as string | null;
  if (!budgetId) return;
  const b = (await c.query('SELECT status, approved_amount_vnd, contingency_vnd FROM budgets WHERE id = $1 FOR UPDATE', [budgetId])).rows[0];
  if (b.status !== 'APPROVED') throw unprocessable('BUDGET_NOT_APPROVED', 'The linked budget must be approved before approving packages against it');
  const s = await c.query(
    `SELECT COALESCE(SUM(approved_amount_vnd), 0) AS s FROM plan_items WHERE budget_id = $1 AND deleted_at IS NULL AND status = ANY($2::text[])`,
    [budgetId, ALLOCATED_PLAN_STATUSES]);
  const allocatable = BigInt(b.approved_amount_vnd) - BigInt(b.contingency_vnd);
  const allocated = BigInt(s.rows[0].s);
  if (allocated > allocatable) {
    throw unprocessable('BUDGET_EXCEEDED', 'Approved packages would exceed the budget (minus contingency)', {
      allocatable_vnd: String(allocatable), allocated_vnd: String(allocated), over_vnd: String(allocated - allocatable) });
  }
}
