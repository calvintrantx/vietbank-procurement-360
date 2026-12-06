/**
 * Sổ TTNS (Tờ trình nhu cầu, REQ-MN-012 A). Một TTNS có thể sinh nhiều PR gốc; PR con kế thừa TTNS của PR gốc.
 * Đọc: pr.read toàn bộ, cán bộ mua sắm (pr.transition), người lập, cùng đơn vị (phạm vi department), hoặc thấy được PR gắn TTNS.
 *
 * Quy tắc:
 *  - Số TTNS (ttns_no) khác Số PR (pr_no) và mã nội bộ PR (code); duy nhất, không phân biệt hoa thường.
 *  - Trần TTNS: tổng ngân sách VND các PR GỐC còn hiệu lực gắn TTNS ≤ số tiền TTNS được duyệt (khi đã có số tiền).
 *    PR con không cộng thêm (đã nằm trong ngân sách PR gốc), nên không tính trùng.
 *  - Người duyệt ngân sách của TTNS không được đồng thời chấp nhận hồ sơ hoặc phân công PIC cho PR gắn TTNS đó (SoD).
 *  - Số tiền TTNS là trường tài chính: chỉ hiện / sửa khi có pr.view_financial trong phạm vi.
 */
import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { prAccessCond, scopeOf, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { writeAudit, diff } from '../../core/audit.js';
import type { AuditCtx } from '../pr/service.js';
import { budgetScopeCond } from '../budgets/service.js';

export const TTNS_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type TtnsStatus = (typeof TTNS_STATUSES)[number];
/** Chuyển trạng thái hợp lệ. */
const NEXT: Record<TtnsStatus, TtnsStatus[]> = {
  DRAFT: ['SUBMITTED', 'CANCELLED'],
  SUBMITTED: ['APPROVED', 'REJECTED', 'DRAFT', 'CANCELLED'],
  APPROVED: ['CANCELLED'],
  REJECTED: ['DRAFT'],
  CANCELLED: [],
};
export const TTNS_CLOSED: TtnsStatus[] = ['REJECTED', 'CANCELLED'];

export function canMoveTtns(from: TtnsStatus, to: TtnsStatus) {
  return from === to || NEXT[from].includes(to);
}

/** Điều kiện đọc TTNS (alias a): toàn bộ / người lập / cùng đơn vị (phạm vi department) / thấy được ít nhất một PR gắn TTNS. */
export function ttnsReadCond(p: Principal, a: string, params: SqlParams): string {
  const scope = scopeOf(p, 'pr.read');
  if (!scope) return 'FALSE';
  // Cán bộ mua sắm (có pr.transition) tra cứu được sổ TTNS để gắn PR của đơn vị đề xuất; số tiền vẫn theo pr.view_financial.
  if (scope === 'all' || 'pr.transition' in p.perms) return 'TRUE';
  const parts = [`${a}.created_by = ${params.add(p.id)}`];
  if (scope === 'department' && p.departmentId) parts.push(`${a}.department_id = ${params.add(p.departmentId)}`);
  parts.push(`EXISTS (SELECT 1 FROM purchase_requests tx WHERE tx.ttns_id = ${a}.id AND tx.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'tx', params)})`);
  return `(${parts.join(' OR ')})`;
}

/** Được xem / sửa số tiền: pr.view_financial toàn bộ, hoặc người lập, hoặc cùng đơn vị khi phạm vi department/team. */
function scopeCovers(p: Principal, perm: string, row: { created_by: string; department_id: string }) {
  const scope = scopeOf(p, perm);
  if (!scope) return false;
  if (scope === 'all') return true;
  if (row.created_by === p.id) return true;
  return (scope === 'department' || scope === 'team') && !!p.departmentId && p.departmentId === row.department_id;
}

export const TTNS_SELECT = `t.id, t.ttns_no, t.title, t.department_id, d.code AS department_code, d.name_vi AS department_name,
  t.budget_id, b.code AS budget_code, b.fiscal_year AS budget_year, t.approved_amount_vnd, t.created_date, t.submitted_date,
  t.unit_approved_date, t.approved_date, t.budget_approver_id, ba.full_name AS budget_approver_name, t.status, t.notes, t.is_legacy,
  t.created_by, cb.full_name AS created_by_name, t.version, t.created_at, t.updated_at`;
export const TTNS_JOINS = `FROM ttns_records t JOIN departments d ON d.id = t.department_id LEFT JOIN budgets b ON b.id = t.budget_id
  LEFT JOIN users ba ON ba.id = t.budget_approver_id JOIN users cb ON cb.id = t.created_by`;

export function maskTtns(p: Principal, row: Record<string, any>) {
  const canFin = scopeCovers(p, 'pr.view_financial', row as any);
  return { ...row, approved_amount_vnd: canFin ? row.approved_amount_vnd : null, can_view_financial: canFin, can_update: scopeCovers(p, 'pr.update', row as any) };
}

export async function loadTtns(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(`SELECT ${TTNS_SELECT} ${TTNS_JOINS} WHERE t.id = ${idP} AND t.deleted_at IS NULL AND ${ttnsReadCond(p, 't', params)}
    ${forUpdate ? 'FOR UPDATE OF t' : ''}`, params.values);
  if (!r.rowCount) throw notFound('TTNS');
  return r.rows[0] as Record<string, any>;
}

export interface TtnsInput {
  ttns_no?: string; title?: string; department_id?: string; budget_id?: string | null; approved_amount_vnd?: string | null;
  created_date?: string | null; submitted_date?: string | null; unit_approved_date?: string | null; approved_date?: string | null;
  budget_approver_id?: string | null; status?: TtnsStatus; notes?: string | null;
}

async function assertBudget(c: DbClient, p: Principal, budgetId: string | null | undefined) {
  if (!budgetId) return;
  const params = new SqlParams();
  const idP = params.add(budgetId);
  const r = await c.query(`SELECT b.status FROM budgets b WHERE b.id = ${idP} AND b.deleted_at IS NULL AND ${budgetScopeCond(p, 'plan.read', 'b', params)}`, params.values);
  if (!r.rowCount) throw badRequest('INVALID_BUDGET', 'Unknown budget');
  if (r.rows[0].status === 'CLOSED') throw unprocessable('BUDGET_CLOSED', 'The budget is closed');
}

async function assertUser(c: DbClient, id: string | null | undefined, field: string) {
  if (!id) return;
  const r = await c.query(`SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL AND status = 'active'`, [id]);
  if (!r.rowCount) throw badRequest('INVALID_USER', `${field} must be an active user`);
}

async function assertUniqueNo(c: DbClient, no: string, exceptId: string | null) {
  const r = await c.query('SELECT 1 FROM ttns_records WHERE lower(ttns_no) = lower($1) AND deleted_at IS NULL AND ($2::uuid IS NULL OR id <> $2::uuid)', [no, exceptId]);
  if (r.rowCount) throw conflict('TTNS_NO_EXISTS', 'This TTNS number already exists');
}

function assertApprovedComplete(row: { status: string; approved_amount_vnd: string | null; approved_date: string | null }) {
  if (row.status === 'APPROVED' && (row.approved_amount_vnd === null || !row.approved_date)) {
    throw unprocessable('TTNS_APPROVAL_INCOMPLETE', 'An approved TTNS needs the approved amount and approval date');
  }
}

/**
 * Trần TTNS. Gọi SAU khi ghi trong cùng transaction; khoá dòng TTNS để hai giao dịch đồng thời không cùng vượt trần.
 * Không có số tiền duyệt thì chưa kiểm tra (TTNS nháp).
 */
export async function assertTtnsCeiling(c: DbClient, ttnsId: string | null | undefined) {
  if (!ttnsId) return;
  const t = (await c.query('SELECT approved_amount_vnd FROM ttns_records WHERE id = $1 FOR UPDATE', [ttnsId])).rows[0];
  if (!t || t.approved_amount_vnd === null) return;
  const s = await c.query(
    `SELECT COALESCE(SUM(budget_amount_vnd), 0) AS s FROM purchase_requests
      WHERE ttns_id = $1 AND parent_id IS NULL AND deleted_at IS NULL AND status <> 'CANCELLED'`, [ttnsId]);
  const used = BigInt(s.rows[0].s);
  const cap = BigInt(t.approved_amount_vnd);
  if (used > cap) {
    throw unprocessable('TTNS_AMOUNT_EXCEEDED', 'Total PR budgets exceed the approved TTNS amount',
      { ttns_amount_vnd: String(cap), linked_pr_total_vnd: String(used) });
  }
}

/** TTNS dùng được để gắn PR: người dùng thấy được, chưa bị từ chối / huỷ. Trả về số TTNS để đồng bộ ttns_ref. */
export async function assertTtnsLinkable(c: DbClient, p: Principal, ttnsId: string): Promise<string> {
  const params = new SqlParams();
  const idP = params.add(ttnsId);
  const r = await c.query(`SELECT t.ttns_no, t.status FROM ttns_records t WHERE t.id = ${idP} AND t.deleted_at IS NULL AND ${ttnsReadCond(p, 't', params)}`, params.values);
  if (!r.rowCount) throw badRequest('INVALID_TTNS', 'Unknown TTNS');
  if (TTNS_CLOSED.includes(r.rows[0].status)) throw unprocessable('TTNS_CLOSED', `TTNS is ${r.rows[0].status}`);
  return r.rows[0].ttns_no as string;
}

/**
 * SoD: người duyệt ngân sách của TTNS gắn với PR không được chấp nhận hồ sơ / phân công PIC cho PR đó.
 * prId là PR cần kiểm tra (PR con dùng TTNS kế thừa từ PR gốc nên cùng ttns_id).
 */
export async function assertNotTtnsBudgetApprover(c: DbClient, prId: string, userId: string, action: 'INTAKE' | 'ASSIGN') {
  const r = await c.query(
    `SELECT 1 FROM purchase_requests pr JOIN ttns_records t ON t.id = pr.ttns_id WHERE pr.id = $1 AND t.budget_approver_id = $2`, [prId, userId]);
  if (r.rowCount) {
    throw forbidden(action === 'INTAKE'
      ? 'The TTNS budget approver cannot accept the PR documents'
      : 'The TTNS budget approver cannot assign the PR', 'SOD_TTNS_BUDGET_APPROVER');
  }
}

export async function createTtns(c: DbClient, p: Principal, input: TtnsInput & { ttns_no: string; title: string }, ctx: AuditCtx) {
  if (!('pr.create' in p.perms)) throw forbidden('Missing permission pr.create');
  const departmentId = input.department_id ?? p.departmentId;
  if (!departmentId) throw badRequest('DEPARTMENT_REQUIRED', 'department_id is required');
  const scope = scopeOf(p, 'pr.create');
  if (scope !== 'all' && departmentId !== p.departmentId) throw forbidden('You can only create TTNS for your own unit', 'DEPARTMENT_NOT_ALLOWED');
  const d = await c.query('SELECT 1 FROM departments WHERE id = $1', [departmentId]);
  if (!d.rowCount) throw badRequest('INVALID_DEPARTMENT', 'Unknown department');
  const status = input.status ?? 'DRAFT';
  if (!['DRAFT', 'SUBMITTED', 'APPROVED'].includes(status)) throw badRequest('INVALID_STATUS', 'A new TTNS must be DRAFT, SUBMITTED or APPROVED');
  if (input.approved_amount_vnd != null && !scopeOf(p, 'pr.view_financial')) throw forbidden('Setting the amount requires pr.view_financial', 'FINANCIAL_NOT_ALLOWED');
  assertApprovedComplete({ status, approved_amount_vnd: input.approved_amount_vnd ?? null, approved_date: input.approved_date ?? null });
  await assertUniqueNo(c, input.ttns_no.trim(), null);
  await assertBudget(c, p, input.budget_id);
  await assertUser(c, input.budget_approver_id, 'budget_approver_id');
  const r = await c.query(
    `INSERT INTO ttns_records (ttns_no, title, department_id, budget_id, approved_amount_vnd, created_date, submitted_date, unit_approved_date,
        approved_date, budget_approver_id, status, notes, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5::numeric,$6,$7,$8,$9,$10,$11,$12,$13,$13) RETURNING id`,
    [input.ttns_no.trim(), input.title, departmentId, input.budget_id ?? null, input.approved_amount_vnd ?? null, input.created_date ?? null,
     input.submitted_date ?? null, input.unit_approved_date ?? null, input.approved_date ?? null, input.budget_approver_id ?? null, status,
     input.notes ?? null, p.id]);
  const row = await loadTtns(c, p, r.rows[0].id);
  await writeAudit(c, { ...ctx, action: 'ttns.created', entity: 'ttns', entityId: row.id, after: stripNames(row) });
  return row;
}

function stripNames(row: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) if (!k.endsWith('_name') && !k.startsWith('can_')) out[k] = v;
  return out;
}

const SIMPLE: (keyof TtnsInput)[] = ['ttns_no', 'title', 'department_id', 'budget_id', 'created_date', 'submitted_date', 'unit_approved_date',
  'approved_date', 'budget_approver_id', 'status', 'notes'];

export async function updateTtns(c: DbClient, p: Principal, id: string, input: TtnsInput & { version: number }, ctx: AuditCtx) {
  const cur = await loadTtns(c, p, id, true);
  if (!scopeCovers(p, 'pr.update', cur as any)) throw forbidden('Missing permission pr.update on this TTNS');
  if (cur.version !== input.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: cur.version });
  if (cur.status === 'CANCELLED') throw conflict('TTNS_LOCKED', 'A cancelled TTNS can no longer be edited');
  const changes: Record<string, unknown> = {};
  for (const f of SIMPLE) {
    const v = typeof input[f] === 'string' && f === 'ttns_no' ? (input[f] as string).trim() : input[f];
    if (v !== undefined && v !== cur[f]) changes[f] = v;
  }
  const amountChanged = input.approved_amount_vnd !== undefined
    && (input.approved_amount_vnd === null ? cur.approved_amount_vnd !== null : cur.approved_amount_vnd === null || BigInt(input.approved_amount_vnd) !== BigInt(cur.approved_amount_vnd));
  if (amountChanged) {
    if (!scopeCovers(p, 'pr.view_financial', cur as any)) throw forbidden('Editing the amount requires pr.view_financial', 'FINANCIAL_NOT_ALLOWED');
    changes.approved_amount_vnd = input.approved_amount_vnd;
  }
  if (changes.status && !canMoveTtns(cur.status, changes.status as TtnsStatus)) {
    throw conflict('INVALID_TRANSITION', `Cannot move TTNS from ${cur.status} to ${changes.status}`);
  }
  // Đã duyệt: chỉ còn được huỷ hoặc sửa ghi chú / người duyệt; số tiền và đơn vị khoá (điều chỉnh bằng TTNS mới).
  if (cur.status === 'APPROVED') {
    const locked = Object.keys(changes).filter((k) => !['status', 'notes', 'budget_approver_id', 'budget_id'].includes(k));
    if (locked.length) throw conflict('TTNS_APPROVED_LOCKED', 'An approved TTNS cannot change these fields', locked);
  }
  if (changes.status === 'CANCELLED') {
    const open = await c.query(`SELECT code FROM purchase_requests WHERE ttns_id = $1 AND deleted_at IS NULL AND status NOT IN ('CLOSED','CANCELLED')`, [id]);
    if (open.rowCount) throw conflict('TTNS_HAS_OPEN_PRS', 'Close or cancel the linked PRs first', open.rows.map((x) => x.code));
  }
  if (!Object.keys(changes).length) return cur;
  if (changes.ttns_no) await assertUniqueNo(c, changes.ttns_no as string, id);
  if (changes.department_id) {
    if (scopeOf(p, 'pr.update') !== 'all') throw forbidden('Changing the unit requires pr.update on all records', 'DEPARTMENT_NOT_ALLOWED');
    const d = await c.query('SELECT 1 FROM departments WHERE id = $1', [changes.department_id]);
    if (!d.rowCount) throw badRequest('INVALID_DEPARTMENT', 'Unknown department');
  }
  if ('budget_id' in changes) await assertBudget(c, p, changes.budget_id as string | null);
  if ('budget_approver_id' in changes) await assertUser(c, changes.budget_approver_id as string | null, 'budget_approver_id');
  const next = { ...cur, ...changes } as any;
  if (changes.status === 'APPROVED' && !next.approved_date) { next.approved_date = new Date().toISOString().slice(0, 10); changes.approved_date = next.approved_date; }
  assertApprovedComplete(next);

  const params: unknown[] = [id];
  const sets: string[] = [];
  for (const [k, v] of Object.entries(changes)) { params.push(v); sets.push(k === 'approved_amount_vnd' ? `${k} = $${params.length}::numeric` : `${k} = $${params.length}`); }
  params.push(p.id);
  sets.push(`updated_by = $${params.length}`, 'updated_at = now()', 'version = version + 1', 'is_legacy = false');
  await c.query(`UPDATE ttns_records SET ${sets.join(', ')} WHERE id = $1`, params);
  if (changes.ttns_no) await c.query('UPDATE purchase_requests SET ttns_ref = $2 WHERE ttns_id = $1', [id, changes.ttns_no]);
  if (amountChanged) await assertTtnsCeiling(c, id);
  const after = await loadTtns(c, p, id);
  const d = diff(stripNames(cur), stripNames(after));
  delete d.before.version; delete d.after.version; delete d.before.updated_at; delete d.after.updated_at;
  await writeAudit(c, { ...ctx, action: 'ttns.updated', entity: 'ttns', entityId: id, before: d.before, after: d.after });
  return after;
}

export async function deleteTtns(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  const cur = await loadTtns(c, p, id, true);
  if (!scopeCovers(p, 'pr.update', cur as any)) throw forbidden('Missing permission pr.update on this TTNS');
  if (cur.status !== 'DRAFT') throw conflict('TTNS_NOT_DRAFT', 'Only DRAFT TTNS can be deleted; cancel it instead');
  const used = await c.query('SELECT 1 FROM purchase_requests WHERE ttns_id = $1 AND deleted_at IS NULL LIMIT 1', [id]);
  if (used.rowCount) throw conflict('TTNS_IN_USE', 'TTNS is linked to PRs');
  await c.query('UPDATE ttns_records SET deleted_at = now(), updated_by = $2 WHERE id = $1', [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'ttns.deleted', entity: 'ttns', entityId: id, before: stripNames(cur) });
}

/** Chi tiết TTNS kèm PR gắn (chỉ PR người dùng được xem; PR ngoài phạm vi chỉ hiện số lượng) và số liệu trần. */
export async function ttnsDetail(c: DbClient, p: Principal, id: string) {
  const row = maskTtns(p, await loadTtns(c, p, id));
  const params = new SqlParams();
  const idP = params.add(id);
  const prs = await c.query(
    `SELECT pr.id, pr.code, pr.pr_no, pr.title, pr.status, pr.progress, pr.parent_id, pr.budget_amount_vnd,
            ${prAccessCond(p, 'pr.read', 'pr', params)} AS readable
       FROM purchase_requests pr WHERE pr.ttns_id = ${idP} AND pr.deleted_at IS NULL ORDER BY pr.parent_id NULLS FIRST, pr.code`, params.values);
  const roots = prs.rows.filter((x) => !x.parent_id && x.status !== 'CANCELLED');
  const used = roots.reduce((a, x) => a + BigInt(x.budget_amount_vnd), 0n);
  const fin = row.can_view_financial;
  return {
    ...row,
    prs: prs.rows.filter((x) => x.readable).map((x) => ({
      id: x.id, code: x.code, pr_no: x.pr_no, title: x.title, status: x.status, progress: x.progress, is_child: !!x.parent_id,
      budget_amount_vnd: fin ? x.budget_amount_vnd : null,
    })),
    hidden_pr_count: prs.rows.filter((x) => !x.readable).length,
    figures: fin ? {
      linked_root_total_vnd: String(used),
      remaining_vnd: row.approved_amount_vnd === null ? null : String(BigInt(row.approved_amount_vnd) - used),
    } : null,
  };
}
