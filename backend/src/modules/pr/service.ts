import type { DbClient } from '../../db/pool.js';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { prAccessCond, prScopeCond, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { writeAudit, diff, type AuditEntry } from '../../core/audit.js';
import {
  actionsForStatus, FINANCIAL_LOCKED_STATUSES, planTransition, progressAfter, TERMINAL,
  type PrAction, type PrStatus,
} from './workflow.js';
import { checkApprover, selectApprovalSteps, type ApprovalRecord, type MatrixRow } from './approval.js';
import { assertBudgetConsistency, assertChildrenDone, prExtension } from './lines.js';
import { recordAssignment } from '../assignments/history.js';
import { assertIntakeAccepted, checklistOf, intakeTimeline, latestIntakeDecision, onPrSubmitted, onPrTerminated, slaOf } from './intake-sla.js';
import { notifyPrAssigned } from '../notifications/hooks.js';
import { assertNotTtnsBudgetApprover, assertTtnsCeiling, assertTtnsLinkable } from '../ttns/service.js';
import { budgetScopeCond } from '../budgets/service.js';

export type AuditCtx = Omit<AuditEntry, 'action' | 'entity'>;

export const FINANCIAL_FIELDS = ['budget_amount', 'budget_amount_vnd', 'fx_rate_to_vnd'] as const;

const FLAG_PERMS = {
  can_view_financial: 'pr.view_financial',
  can_update: 'pr.update',
  can_assign: 'pr.assign',
  can_transition: 'pr.transition',
  can_approve: 'pr.approve',
  can_cancel: 'pr.cancel',
  can_delete: 'pr.delete',
  can_read_confidential: 'pr.read_confidential',
  can_split: 'pr.split',
} as const;
type Flag = keyof typeof FLAG_PERMS;
export type PrRow = Record<string, any> & { [K in Flag]: boolean };

export const PR_SELECT = `
  pr.id, pr.code, pr.title, pr.description, pr.pr_type, pr.expense_type, pr.priority,
  pr.project_id, prj.name AS project_name, pr.department_id, d.name_vi AS department_name, d.name_en AS department_name_en,
  pr.category_id, c.name_vi AS category_name, c.name_en AS category_name_en,
  pr.budget_amount, pr.currency, pr.fx_rate_to_vnd, pr.budget_amount_vnd,
  pr.status, pr.held_from_status, pr.stage_entered_at, pr.received_date, pr.deadline, pr.progress,
  pr.delay_reason, pr.delay_responsibility, pr.is_confidential,
  pr.requester_id, rq.full_name AS requester_name, pr.pic_id, pic.full_name AS pic_name,
  pr.backup_pic_id, bp.full_name AS backup_pic_name, pr.created_by, cb.full_name AS created_by_name,
  pr.submitted_at, pr.closed_at, pr.cancel_reason, pr.version, pr.created_at, pr.updated_at,
  pr.parent_id, ppr.code AS parent_code, pr.purchase_type, pr.package_type, pr.ttns_ref, pr.ttns_submitted_date, pr.ttns_approved_date,
  pr.docs_complete_date, pr.accepted_date, pr.required_delivery_date,
  pr.business_owner_id, bo.full_name AS business_owner_name, pr.team_lead_id, tl.full_name AS team_lead_name,
  pr.ttns_id, tt.ttns_no, tt.status AS ttns_status, pr.pr_no, pr.budget_id, bg.code AS budget_code,
  pr.beneficiary_department_id, bd.name_vi AS beneficiary_department_name, pr.technical_owner_id, tow.full_name AS technical_owner_name,
  pr.contact_name, pr.contact_email, pr.contact_phone, pr.split_criteria, pr.split_note,
  (SELECT count(*)::int FROM purchase_requests ch WHERE ch.parent_id = pr.id AND ch.deleted_at IS NULL) AS child_count,
  (pr.deadline IS NOT NULL AND pr.deadline < CURRENT_DATE AND pr.status NOT IN ('CLOSED','CANCELLED')) AS is_overdue,
  CASE WHEN pr.deadline IS NOT NULL THEN pr.deadline - CURRENT_DATE END AS days_to_deadline`;

export const PR_JOINS = `
  FROM purchase_requests pr
  LEFT JOIN projects prj ON prj.id = pr.project_id
  LEFT JOIN departments d ON d.id = pr.department_id
  LEFT JOIN categories c ON c.id = pr.category_id
  LEFT JOIN users rq ON rq.id = pr.requester_id
  LEFT JOIN users pic ON pic.id = pr.pic_id
  LEFT JOIN users bp ON bp.id = pr.backup_pic_id
  LEFT JOIN users cb ON cb.id = pr.created_by
  LEFT JOIN users bo ON bo.id = pr.business_owner_id
  LEFT JOIN users tl ON tl.id = pr.team_lead_id
  LEFT JOIN purchase_requests ppr ON ppr.id = pr.parent_id
  LEFT JOIN ttns_records tt ON tt.id = pr.ttns_id
  LEFT JOIN budgets bg ON bg.id = pr.budget_id
  LEFT JOIN departments bd ON bd.id = pr.beneficiary_department_id
  LEFT JOIN users tow ON tow.id = pr.technical_owner_id`;

export function flagColumns(p: Principal, params: SqlParams, flags: Flag[] = Object.keys(FLAG_PERMS) as Flag[]): string {
  return flags.map((f) => `COALESCE(${prScopeCond(p, FLAG_PERMS[f], 'pr', params)}, false) AS ${f}`).join(',\n  ');
}

/** Ẩn trường tài chính nếu không có quyền pr.view_financial trên hồ sơ (field-level security). */
export function maskPr(row: Record<string, any>) {
  const out: Record<string, any> = { ...row };
  const masked: string[] = [];
  if (!row.can_view_financial) {
    for (const f of FINANCIAL_FIELDS) { out[f] = null; masked.push(f); }
  }
  out.masked_fields = masked;
  out.days_to_deadline = row.days_to_deadline === null || row.days_to_deadline === undefined ? null : Number(row.days_to_deadline);
  return out;
}

/** Tải 1 PR trong phạm vi người dùng (404 nếu không thấy được -> chống IDOR/BOLA, không lộ sự tồn tại). */
export async function loadPr(c: DbClient, p: Principal, id: string, forUpdate = false): Promise<PrRow> {
  const params = new SqlParams();
  const idP = params.add(id);
  const sql = `SELECT ${PR_SELECT}, ${flagColumns(p, params)} ${PR_JOINS}
    WHERE pr.id = ${idP} AND pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', params)}
    ${forUpdate ? 'FOR UPDATE OF pr' : ''}`;
  const r = await c.query(sql, params.values);
  if (!r.rowCount) throw notFound('Purchase request');
  return r.rows[0] as PrRow;
}

export async function nextCode(c: DbClient, kind: 'pr' | 'task', year = new Date().getFullYear()): Promise<string> {
  const table = kind === 'pr' ? 'pr_code_counters' : 'task_code_counters';
  const r = await c.query<{ last_no: number }>(
    `INSERT INTO ${table} (year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = ${table}.last_no + 1 RETURNING last_no`, [year]);
  return `${kind === 'pr' ? 'PR' : 'TSK'}-${year}-${String(r.rows[0].last_no).padStart(4, '0')}`;
}

async function fxRate(c: DbClient, currency: string): Promise<string> {
  const r = await c.query('SELECT rate_to_vnd FROM currencies WHERE code = $1 AND is_active', [currency]);
  if (!r.rowCount) throw badRequest('INVALID_CURRENCY', `Currency ${currency} is not supported`);
  return r.rows[0].rate_to_vnd;
}

async function assertPackageType(c: DbClient, code: string) {
  const r = await c.query('SELECT 1 FROM package_types WHERE code = $1 AND is_active', [code]);
  if (!r.rowCount) throw badRequest('INVALID_PACKAGE_TYPE', `Unknown or inactive package type ${code}`);
}

async function assertPurchaseType(c: DbClient, code: string) {
  const r = await c.query('SELECT 1 FROM purchase_types WHERE code = $1 AND is_active', [code]);
  if (!r.rowCount) throw badRequest('INVALID_PURCHASE_TYPE', `Unknown purchase type ${code}`);
}

export async function assertActiveUser(c: DbClient, userId: string | null | undefined, field: string) {
  if (!userId) return;
  const r = await c.query(`SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL AND status = 'active'`, [userId]);
  if (!r.rowCount) throw badRequest('INVALID_USER', `${field} must be an active user`);
}

export interface PrInput {
  title?: string; description?: string | null; pr_type?: string; expense_type?: string; priority?: string;
  project_id?: string | null; department_id?: string; category_id?: string | null;
  budget_amount?: string; currency?: string; received_date?: string | null; deadline?: string | null;
  progress?: number; delay_reason?: string | null; delay_responsibility?: string | null; is_confidential?: boolean;
  requester_id?: string | null; pic_id?: string | null; backup_pic_id?: string | null;
  purchase_type?: string | null; package_type?: string | null; ttns_ref?: string | null; ttns_submitted_date?: string | null; ttns_approved_date?: string | null;
  docs_complete_date?: string | null; accepted_date?: string | null; required_delivery_date?: string | null;
  business_owner_id?: string | null; team_lead_id?: string | null;
  ttns_id?: string | null; pr_no?: string | null; budget_id?: string | null; beneficiary_department_id?: string | null;
  technical_owner_id?: string | null; contact_name?: string | null; contact_email?: string | null; contact_phone?: string | null;
  split_criteria?: string | null; split_note?: string | null;
}

/**
 * Trường PR con kế thừa từ PR gốc (không sửa riêng trên PR con; sửa ở PR gốc sẽ lan xuống PR con).
 * Các trường còn lại (tiêu đề, ngân sách, PIC, hạn, loại mua sắm, ưu tiên, đầu mối liên hệ, Số PR…) là riêng của PR con.
 */
export const CHILD_INHERITED = ['pr_type', 'expense_type', 'project_id', 'department_id', 'category_id', 'is_confidential', 'ttns_id',
  'budget_id', 'beneficiary_department_id', 'technical_owner_id', 'business_owner_id', 'requester_id', 'package_type', 'ttns_ref'] as const;

async function assertPrNoUnique(c: DbClient, prNo: string | null | undefined, exceptId: string | null) {
  if (!prNo) return;
  const r = await c.query('SELECT 1 FROM purchase_requests WHERE lower(pr_no) = lower($1) AND deleted_at IS NULL AND ($2::uuid IS NULL OR id <> $2::uuid)', [prNo, exceptId]);
  if (r.rowCount) throw conflict('PR_NO_EXISTS', 'This PR number already exists');
}

async function assertPrBudget(c: DbClient, p: Principal, budgetId: string | null | undefined) {
  if (!budgetId) return;
  const params = new SqlParams();
  const idP = params.add(budgetId);
  const r = await c.query(`SELECT b.status FROM budgets b WHERE b.id = ${idP} AND b.deleted_at IS NULL AND ${budgetScopeCond(p, 'plan.read', 'b', params)}`, params.values);
  if (!r.rowCount) throw badRequest('INVALID_BUDGET', 'Unknown budget');
  if (r.rows[0].status === 'CLOSED') throw unprocessable('BUDGET_CLOSED', 'The budget is closed');
}

async function assertDepartment(c: DbClient, id: string | null | undefined, field: string) {
  if (!id) return;
  const r = await c.query('SELECT 1 FROM departments WHERE id = $1', [id]);
  if (!r.rowCount) throw badRequest('INVALID_DEPARTMENT', `Unknown ${field}`);
}

/**
 * Tiến độ PR gốc tự cập nhật = bình quân gia quyền theo ngân sách VND các PR con chưa huỷ
 * (ngân sách 0 hết thì bình quân đơn giản). Không có PR con hiệu lực thì giữ nguyên tiến độ nhập tay.
 * Không tăng version (trường dẫn xuất), có ghi audit khi giá trị đổi.
 */
export async function rollupParentProgress(c: DbClient, parentId: string | null | undefined, ctx: AuditCtx) {
  if (!parentId) return;
  const r = await c.query(
    `SELECT budget_amount_vnd, progress FROM purchase_requests WHERE parent_id = $1 AND deleted_at IS NULL AND status <> 'CANCELLED'`, [parentId]);
  if (!r.rowCount) return;
  const w = r.rows.reduce((a, x) => a + BigInt(x.budget_amount_vnd), 0n);
  const value = w > 0n
    ? Number(r.rows.reduce((a, x) => a + BigInt(x.budget_amount_vnd) * BigInt(x.progress), 0n) / w)
    : Math.round(r.rows.reduce((a, x) => a + x.progress, 0) / r.rows.length);
  const cur = await c.query('SELECT progress, status FROM purchase_requests WHERE id = $1 FOR UPDATE', [parentId]);
  if (!cur.rowCount || cur.rows[0].progress === value || ['CLOSED', 'CANCELLED'].includes(cur.rows[0].status)) return;
  await c.query('UPDATE purchase_requests SET progress = $2, updated_at = now() WHERE id = $1', [parentId, value]);
  await writeAudit(c, { ...ctx, action: 'pr.progress_rolled_up', entity: 'pr', entityId: parentId, before: { progress: cur.rows[0].progress }, after: { progress: value, children: r.rowCount } });
}

async function hasActiveChildren(c: DbClient, id: string) {
  const r = await c.query(`SELECT 1 FROM purchase_requests WHERE parent_id = $1 AND deleted_at IS NULL AND status <> 'CANCELLED' LIMIT 1`, [id]);
  return !!r.rowCount;
}

export async function createPr(c: DbClient, p: Principal, input: PrInput & { title: string; pr_type: string; expense_type: string }, ctx: AuditCtx, opts: { parentId?: string } = {}) {
  if (!('pr.create' in p.perms)) throw forbidden('Missing permission pr.create');
  for (const f of ['pic_id', 'backup_pic_id'] as const) {
    if (input[f] && input[f] !== p.id && !('pr.assign' in p.perms)) throw forbidden(`Assigning ${f} requires pr.assign`, 'ASSIGN_NOT_ALLOWED');
  }
  if (input.pic_id && input.backup_pic_id && input.pic_id === input.backup_pic_id) throw badRequest('PIC_EQUALS_BACKUP', 'PIC and Backup PIC must differ');
  const departmentId = input.department_id ?? p.departmentId;
  if (!departmentId) throw badRequest('DEPARTMENT_REQUIRED', 'department_id is required');
  for (const f of ['pic_id', 'backup_pic_id', 'requester_id', 'business_owner_id', 'team_lead_id', 'technical_owner_id'] as const) await assertActiveUser(c, input[f], f);
  await assertDepartment(c, input.beneficiary_department_id, 'beneficiary_department_id');
  await assertPrNoUnique(c, input.pr_no, null);
  if (!opts.parentId) await assertPrBudget(c, p, input.budget_id);
  let ttnsRef = input.ttns_ref ?? null;
  if (input.ttns_id) ttnsRef = opts.parentId ? (input.ttns_ref ?? null) : await assertTtnsLinkable(c, p, input.ttns_id);
  if (input.purchase_type) await assertPurchaseType(c, input.purchase_type);
  if (input.package_type) await assertPackageType(c, input.package_type);
  const currency = input.currency ?? 'VND';
  const rate = await fxRate(c, currency);
  const code = await nextCode(c, 'pr');
  const r = await c.query(
    `INSERT INTO purchase_requests (code, title, description, pr_type, expense_type, priority, project_id, department_id, category_id,
        budget_amount, currency, fx_rate_to_vnd, budget_amount_vnd, received_date, deadline, is_confidential,
        requester_id, pic_id, backup_pic_id, created_by, updated_by,
        purchase_type, ttns_ref, ttns_submitted_date, ttns_approved_date, docs_complete_date, accepted_date, required_delivery_date,
        business_owner_id, team_lead_id, parent_id, package_type,
        ttns_id, pr_no, budget_id, beneficiary_department_id, technical_owner_id, contact_name, contact_email, contact_phone, split_criteria, split_note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::numeric,$11,$12::numeric, ROUND($10::numeric * $12::numeric, 0),$13,$14,$15,$16,$17,$18,$19,$19,
             $20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40)
     RETURNING id`,
    [code, input.title, input.description ?? null, input.pr_type, input.expense_type, input.priority ?? 'normal',
     input.project_id ?? null, departmentId, input.category_id ?? null, input.budget_amount ?? '0', currency, rate,
     input.received_date ?? null, input.deadline ?? null, input.is_confidential ?? false,
     input.requester_id ?? p.id, input.pic_id ?? null, input.backup_pic_id ?? null, p.id,
     input.purchase_type ?? null, ttnsRef, input.ttns_submitted_date ?? null, input.ttns_approved_date ?? null,
     input.docs_complete_date ?? null, input.accepted_date ?? null, input.required_delivery_date ?? null,
     input.business_owner_id ?? null, input.team_lead_id ?? null, opts.parentId ?? null, input.package_type ?? null,
     input.ttns_id ?? null, input.pr_no?.trim() || null, input.budget_id ?? null, input.beneficiary_department_id ?? null, input.technical_owner_id ?? null,
     input.contact_name ?? null, input.contact_email ?? null, input.contact_phone ?? null,
     opts.parentId ? (input.split_criteria ?? 'LINE') : null, opts.parentId ? (input.split_note ?? null) : null],
  );
  const id = r.rows[0].id;
  if (!opts.parentId) await assertTtnsCeiling(c, input.ttns_id);
  if (input.pic_id || input.backup_pic_id) await assertNotTtnsBudgetApprover(c, id, p.id, 'ASSIGN');
  await c.query(`INSERT INTO pr_status_history (pr_id, from_status, to_status, action, actor_id) VALUES ($1, NULL, 'DRAFT', 'create', $2)`, [id, p.id]);
  for (const f of ['pic_id', 'backup_pic_id'] as const) {
    if (input[f]) await recordAssignment(c, { entity: 'pr', entityId: id, field: f, from: null, to: input[f]!, type: 'INITIAL', by: p.id });
  }
  const pr = await loadPr(c, p, id);
  await writeAudit(c, { ...ctx, action: 'pr.created', entity: 'pr', entityId: id, after: stripFlags(pr) });
  return pr;
}

export function stripFlags(row: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) if (!k.startsWith('can_') && !k.endsWith('_name') && !k.endsWith('_name_en')) out[k] = v;
  return out;
}

export async function updatePr(c: DbClient, p: Principal, id: string, input: PrInput & { version: number; deadline_change_reason?: string; assignment_reason?: string }, ctx: AuditCtx) {
  const pr = await loadPr(c, p, id, true);
  if (!pr.can_update) throw forbidden('Missing permission pr.update on this record');
  if (pr.version !== input.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: pr.version });
  if (TERMINAL.includes(pr.status)) throw conflict('PR_LOCKED', `PR is ${pr.status} and can no longer be edited`);
  if (pr.status !== 'DRAFT' && !pr.can_transition) throw forbidden('Only procurement staff can edit a PR after submission', 'PR_NOT_EDITABLE');

  const changes: Record<string, unknown> = {};
  const simple = ['title', 'description', 'pr_type', 'expense_type', 'priority', 'project_id', 'department_id', 'category_id',
    'received_date', 'deadline', 'progress', 'delay_reason', 'delay_responsibility', 'requester_id',
    'purchase_type', 'package_type', 'ttns_ref', 'ttns_submitted_date', 'ttns_approved_date', 'docs_complete_date', 'accepted_date',
    'required_delivery_date', 'business_owner_id', 'team_lead_id', 'ttns_id', 'pr_no', 'budget_id', 'beneficiary_department_id',
    'technical_owner_id', 'contact_name', 'contact_email', 'contact_phone', 'split_criteria', 'split_note'] as const;
  for (const f of simple) {
    const v = f === 'pr_no' && typeof input.pr_no === 'string' ? (input.pr_no.trim() || null) : input[f];
    if (v !== undefined && v !== pr[f]) changes[f] = v;
  }

  for (const f of ['pic_id', 'backup_pic_id', 'is_confidential'] as const) {
    if (input[f] !== undefined && input[f] !== pr[f]) {
      if (!pr.can_assign) throw forbidden(`Changing ${f} requires pr.assign`, 'ASSIGN_NOT_ALLOWED');
      changes[f] = input[f];
    }
  }
  if (pr.parent_id) {
    const inherited = Object.keys(changes).filter((k) => (CHILD_INHERITED as readonly string[]).includes(k));
    if (inherited.length) throw conflict('CHILD_FIELD_INHERITED', 'These fields are inherited from the parent PR; change them on the parent', inherited);
  } else if (('split_criteria' in changes && changes.split_criteria) || ('split_note' in changes && changes.split_note)) {
    throw badRequest('NOT_A_CHILD', 'Split criteria apply to child PRs only');
  }
  if ('progress' in changes && await hasActiveChildren(c, id)) {
    throw conflict('PROGRESS_FROM_CHILDREN', 'Progress of a parent PR is calculated from its child PRs');
  }
  if ('ttns_ref' in changes && !('ttns_id' in changes) && pr.ttns_id) {
    throw conflict('TTNS_REF_FROM_TTNS', 'The TTNS number follows the linked TTNS record');
  }
  if ('ttns_id' in changes) changes.ttns_ref = changes.ttns_id ? await assertTtnsLinkable(c, p, changes.ttns_id as string) : null;
  if ('pr_no' in changes) await assertPrNoUnique(c, changes.pr_no as string | null, id);
  if ('budget_id' in changes) await assertPrBudget(c, p, changes.budget_id as string | null);
  if ('beneficiary_department_id' in changes) await assertDepartment(c, changes.beneficiary_department_id as string | null, 'beneficiary_department_id');
  const nextPic = (changes.pic_id ?? pr.pic_id) as string | null;
  const nextBackup = (changes.backup_pic_id ?? pr.backup_pic_id) as string | null;
  if (nextPic && nextBackup && nextPic === nextBackup) throw badRequest('PIC_EQUALS_BACKUP', 'PIC and Backup PIC must differ');
  for (const f of ['pic_id', 'backup_pic_id', 'requester_id', 'business_owner_id', 'team_lead_id', 'technical_owner_id'] as const) if (f in changes) await assertActiveUser(c, changes[f] as string, f);
  if (changes.purchase_type) await assertPurchaseType(c, changes.purchase_type as string);
  if (changes.package_type) await assertPackageType(c, changes.package_type as string);

  const financialChange = (input.budget_amount !== undefined && pr.budget_amount !== null && Number(input.budget_amount) !== Number(pr.budget_amount))
    || (input.currency !== undefined && input.currency !== pr.currency)
    || (input.budget_amount !== undefined && pr.budget_amount === null);
  if (financialChange) {
    if (!pr.can_view_financial) throw forbidden('Editing financial fields requires pr.view_financial', 'FINANCIAL_NOT_ALLOWED');
    if (FINANCIAL_LOCKED_STATUSES.includes(pr.status)) throw conflict('FINANCIAL_LOCKED', 'Budget cannot change after the PR was sent for approval');
    changes.budget_amount = input.budget_amount ?? pr.budget_amount;
    changes.currency = input.currency ?? pr.currency;
  }

  if ('deadline' in changes && pr.deadline) {
    const reason = input.deadline_change_reason?.trim();
    if (!reason || reason.length < 5) throw badRequest('DEADLINE_REASON_REQUIRED', 'A reason (min 5 characters) is required to change the deadline');
    await c.query(
      `INSERT INTO deadline_changes (entity, entity_id, old_deadline, new_deadline, reason, changed_by) VALUES ('pr', $1, $2, $3, $4, $5)`,
      [id, pr.deadline, changes.deadline, reason, p.id]);
  }

  if (!Object.keys(changes).length) return pr;

  const params: unknown[] = [id];
  const sets: string[] = [];
  for (const [k, v] of Object.entries(changes)) {
    if (k === 'budget_amount' || k === 'currency') continue;
    params.push(v); sets.push(`${k} = $${params.length}`);
  }
  if (financialChange) {
    const rate = await fxRate(c, changes.currency as string);
    params.push(changes.budget_amount); const a = params.length;
    params.push(changes.currency); const cur = params.length;
    params.push(rate); const rt = params.length;
    sets.push(`budget_amount = $${a}::numeric`, `currency = $${cur}`, `fx_rate_to_vnd = $${rt}::numeric`, `budget_amount_vnd = ROUND($${a}::numeric * $${rt}::numeric, 0)`);
  }
  params.push(p.id);
  sets.push(`updated_by = $${params.length}`, 'updated_at = now()', 'version = version + 1');
  await c.query(`UPDATE purchase_requests SET ${sets.join(', ')} WHERE id = $1`, params);
  for (const f of ['pic_id', 'backup_pic_id'] as const) {
    if (f in changes) {
      await recordAssignment(c, { entity: 'pr', entityId: id, field: f, from: pr[f] ?? null, to: (changes[f] as string | null) ?? null,
        type: pr[f] ? 'PERMANENT' : 'INITIAL', reason: input.assignment_reason?.trim() || null, by: p.id });
    }
  }
  if ('pic_id' in changes && changes.pic_id) await notifyPrAssigned(c, p, id, pr.pic_id ?? null, input.assignment_reason?.trim() || null);
  if (financialChange) await assertBudgetConsistency(c, id);
  if ('pic_id' in changes || 'backup_pic_id' in changes) await assertNotTtnsBudgetApprover(c, id, p.id, 'ASSIGN');
  if (!pr.parent_id) {
    if (financialChange || 'ttns_id' in changes) await assertTtnsCeiling(c, (changes.ttns_id ?? pr.ttns_id) as string | null);
    await propagateToChildren(c, id, changes, ctx);
  } else if ('progress' in changes || financialChange) {
    await rollupParentProgress(c, pr.parent_id, ctx);
  }
  const after = await loadPr(c, p, id);
  const d = diff(stripFlags(pr), stripFlags(after));
  delete d.before.version; delete d.after.version; delete d.before.updated_at; delete d.after.updated_at;
  await writeAudit(c, { ...ctx, action: 'pr.updated', entity: 'pr', entityId: id, before: d.before, after: d.after });
  return after;
}

/** Lan các trường kế thừa đã đổi ở PR gốc xuống PR con (cùng transaction, có audit). */
async function propagateToChildren(c: DbClient, parentId: string, changes: Record<string, unknown>, ctx: AuditCtx) {
  const keys = Object.keys(changes).filter((k) => (CHILD_INHERITED as readonly string[]).includes(k));
  if ('ttns_id' in changes) keys.push('ttns_ref');
  if (!keys.length) return;
  const params: unknown[] = [parentId];
  const sets = keys.map((k) => { params.push(changes[k]); return `${k} = $${params.length}`; });
  const r = await c.query(`UPDATE purchase_requests SET ${sets.join(', ')}, updated_at = now(), version = version + 1
                            WHERE parent_id = $1 AND deleted_at IS NULL RETURNING id`, params);
  if (r.rowCount) {
    await writeAudit(c, { ...ctx, action: 'pr.inherited_propagated', entity: 'pr', entityId: parentId,
      after: { fields: Object.fromEntries(keys.map((k) => [k, changes[k]])), children: r.rows.map((x) => x.id) } });
  }
}

export async function deletePr(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  const pr = await loadPr(c, p, id, true);
  if (!pr.can_delete) throw forbidden('Missing permission pr.delete on this record');
  if (pr.status !== 'DRAFT') throw conflict('PR_NOT_DRAFT', 'Only DRAFT PRs can be deleted; use cancel instead');
  await c.query('UPDATE purchase_requests SET deleted_at = now(), deleted_by = $2 WHERE id = $1', [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'pr.deleted', entity: 'pr', entityId: id, before: stripFlags(pr) });
}

async function currentRound(c: DbClient, prId: string): Promise<{ round: number; steps: (ApprovalRecord & { id: string })[] }> {
  const r = await c.query(
    `SELECT id, round_no, step_no, required_role_code, status, approver_id, designated_approver_id FROM pr_approvals
      WHERE pr_id = $1 AND round_no = (SELECT max(round_no) FROM pr_approvals WHERE pr_id = $1) ORDER BY step_no`, [prId]);
  return { round: r.rows[0]?.round_no ?? 0, steps: r.rows };
}

const FLAG_FOR_PERMISSION: Record<string, Flag> = {
  'pr.update': 'can_update', 'pr.transition': 'can_transition', 'pr.approve': 'can_approve', 'pr.cancel': 'can_cancel',
};

export async function transitionPr(
  c: DbClient, p: Principal, id: string, body: { action: PrAction; comment?: string; version: number }, ctx: AuditCtx,
) {
  const pr = await loadPr(c, p, id, true);
  const from = pr.status as PrStatus;
  const plan = planTransition(from, body.action, pr.held_from_status);
  if (!pr[FLAG_FOR_PERMISSION[plan.permission]]) throw forbidden(`Missing permission ${plan.permission} on this record`);
  if (pr.version !== body.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: pr.version });
  const comment = body.comment?.trim() || null;
  if (plan.requiresComment && (!comment || comment.length < 3)) throw badRequest('COMMENT_REQUIRED', 'A comment/reason is required for this action');

  let to: PrStatus = plan.to;
  const extraSets: string[] = [];
  const extraVals: unknown[] = [];
  const addSet = (sql: string, v?: unknown) => {
    if (v === undefined) { extraSets.push(sql); return; }
    extraVals.push(v); extraSets.push(sql.replace('?', `$${extraVals.length + 4}`));
  };

  switch (body.action) {
    case 'submit': {
      // Đọc ngân sách trực tiếp (người nộp có thể không có quyền xem trường tài chính).
      const b = await c.query('SELECT budget_amount FROM purchase_requests WHERE id = $1', [id]);
      const missing: string[] = [];
      if (!pr.category_id) missing.push('category_id');
      if (!pr.deadline) missing.push('deadline');
      if (Number(b.rows[0].budget_amount) <= 0) missing.push('budget_amount');
      if (missing.length) throw unprocessable('PR_INCOMPLETE', 'PR is missing required fields for submission', missing);
      addSet('submitted_at = now()');
      if (!pr.received_date) addSet('received_date = CURRENT_DATE');
      break;
    }
    case 'submit_for_approval': {
      if (!pr.pic_id) throw unprocessable('PIC_REQUIRED', 'A PIC must be assigned before approval');
      const fin = await c.query('SELECT pr_type, budget_amount_vnd FROM purchase_requests WHERE id = $1', [id]);
      if (Number(fin.rows[0].budget_amount_vnd) <= 0) throw unprocessable('BUDGET_REQUIRED', 'Budget must be greater than 0 before approval');
      const matrix = (await c.query<MatrixRow>(
        'SELECT pr_type, min_amount_vnd, max_amount_vnd, step_no, required_role_code, level_name, approver_user_id FROM approval_matrix WHERE is_active')).rows;
      const steps = selectApprovalSteps(matrix, fin.rows[0].pr_type, String(fin.rows[0].budget_amount_vnd));
      const { round } = await currentRound(c, id);
      for (const s of steps) {
        await c.query('INSERT INTO pr_approvals (pr_id, round_no, step_no, required_role_code, level_name, designated_approver_id) VALUES ($1,$2,$3,$4,$5,$6)',
          [id, round + 1, s.step_no, s.required_role_code, s.level_name, s.approver_user_id]);
      }
      break;
    }
    case 'approve':
    case 'reject': {
      const { steps } = await currentRound(c, id);
      const pending = checkApprover({ id: p.id, roles: p.roles }, pr as any, steps);
      const step = steps.find((s) => s.step_no === pending.step_no)!;
      if (body.action === 'approve') {
        await c.query(`UPDATE pr_approvals SET status = 'approved', approver_id = $2, comment = $3, decided_at = now() WHERE id = $1`, [step.id, p.id, comment]);
        const remaining = steps.filter((s) => s.status === 'pending' && s.id !== step.id);
        if (remaining.length) to = 'APPROVAL';
      } else {
        await c.query(`UPDATE pr_approvals SET status = 'rejected', approver_id = $2, comment = $3, decided_at = now() WHERE id = $1`, [step.id, p.id, comment]);
        await c.query(`UPDATE pr_approvals SET status = 'superseded' WHERE pr_id = $1 AND status = 'pending'`, [id]);
      }
      break;
    }
    case 'advance':
      if (from === 'SUBMITTED') await assertIntakeAccepted(c, id);
      break;
    case 'hold':
      addSet('held_from_status = ?', from);
      break;
    case 'resume':
      addSet('held_from_status = NULL');
      break;
    case 'cancel':
      addSet('cancel_reason = ?', comment);
      addSet('held_from_status = NULL');
      await c.query(`UPDATE pr_approvals SET status = 'superseded' WHERE pr_id = $1 AND status = 'pending'`, [id]);
      break;
    default:
      break;
  }
  if (to === 'CLOSED' || body.action === 'cancel') await assertChildrenDone(c, id);
  if (to === 'CLOSED') addSet('closed_at = now()');

  const progress = to === from ? pr.progress : progressAfter(pr.progress, plan);
  const stageSql = to !== from ? ', stage_entered_at = now()' : '';
  await c.query(
    `UPDATE purchase_requests SET status = $2, progress = $3, updated_by = $4, updated_at = now(), version = version + 1${stageSql}
       ${extraSets.length ? ', ' + extraSets.join(', ') : ''} WHERE id = $1`,
    [id, to, progress, p.id, ...extraVals],
  );
  await c.query('INSERT INTO pr_status_history (pr_id, from_status, to_status, action, comment, actor_id) VALUES ($1,$2,$3,$4,$5,$6)',
    [id, from, to, body.action, comment, p.id]);
  if (body.action === 'submit') await onPrSubmitted(c, id, ctx);
  if (to === 'CANCELLED') await onPrTerminated(c, id, 'PR_CANCELLED');
  if (to === 'CLOSED') await onPrTerminated(c, id, 'PR_CLOSED', p.id);
  await writeAudit(c, {
    ...ctx, action: `pr.${body.action}`, entity: 'pr', entityId: id,
    before: { status: from, progress: pr.progress }, after: { status: to, progress, comment },
  });
  if (pr.parent_id) await rollupParentProgress(c, pr.parent_id, ctx);
  return loadPr(c, p, id);
}

/** Các action người dùng hiện tại thực sự làm được (trạng thái + quyền + vai trò phê duyệt + SoD). */
export async function allowedActions(c: DbClient, p: Principal, pr: PrRow): Promise<PrAction[]> {
  const candidates = actionsForStatus(pr.status, pr.held_from_status);
  const out: PrAction[] = [];
  let round: Awaited<ReturnType<typeof currentRound>> | null = null;
  for (const a of candidates) {
    const plan = planTransition(pr.status, a, pr.held_from_status);
    if (!pr[FLAG_FOR_PERMISSION[plan.permission]]) continue;
    if (a === 'approve' || a === 'reject') {
      round ??= await currentRound(c, pr.id);
      try { checkApprover({ id: p.id, roles: p.roles }, pr as any, round.steps); } catch { continue; }
    }
    if (pr.status !== 'DRAFT' && a === 'submit') continue;
    out.push(a);
  }
  return out;
}

export async function prDetail(c: DbClient, p: Principal, id: string) {
  const pr = await loadPr(c, p, id);
  const [history, approvals, deadlines, grants] = await Promise.all([
    c.query(`SELECT h.id, h.from_status, h.to_status, h.action, h.comment, h.created_at, u.full_name AS actor_name
               FROM pr_status_history h JOIN users u ON u.id = h.actor_id WHERE h.pr_id = $1 ORDER BY h.id`, [id]),
    c.query(`SELECT a.id, a.round_no, a.step_no, a.required_role_code, a.level_name, a.status, a.comment, a.decided_at, u.full_name AS approver_name
               FROM pr_approvals a LEFT JOIN users u ON u.id = a.approver_id WHERE a.pr_id = $1 ORDER BY a.round_no, a.step_no`, [id]),
    c.query(`SELECT dc.old_deadline, dc.new_deadline, dc.reason, dc.changed_at, u.full_name AS changed_by_name
               FROM deadline_changes dc JOIN users u ON u.id = dc.changed_by WHERE dc.entity = 'pr' AND dc.entity_id = $1 ORDER BY dc.id`, [id]),
    pr.can_assign
      ? c.query(`SELECT g.user_id, u.full_name, g.expires_at, g.created_at FROM record_grants g JOIN users u ON u.id = g.user_id
                  WHERE g.entity = 'pr' AND g.entity_id = $1 ORDER BY g.created_at`, [id])
      : Promise.resolve({ rows: [] as unknown[] }),
  ]);
  return {
    ...maskPr(pr),
    inherited_fields: pr.parent_id ? CHILD_INHERITED : [],
    ...(await prExtension(c, p, pr)),
    intake: { checklist: await checklistOf(c, id), latest_decision: await latestIntakeDecision(c, id), timeline: intakeTimeline(pr) },
    sla: await slaOf(c, id),
    assignment_history: (await c.query(
      `SELECT ah.id, ah.field, fu.full_name AS from_name, tu.full_name AS to_name, ah.assignment_type, ah.valid_until, ah.reason, ah.handover_id,
              ah.changed_at, cu.full_name AS changed_by_name, ah.reverted_at
         FROM assignment_history ah LEFT JOIN users fu ON fu.id = ah.from_user_id LEFT JOIN users tu ON tu.id = ah.to_user_id JOIN users cu ON cu.id = ah.changed_by
        WHERE ah.entity = 'pr' AND ah.entity_id = $1 ORDER BY ah.id`, [id])).rows,
    allowed_actions: await allowedActions(c, p, pr),
    history: history.rows, approvals: approvals.rows, deadline_changes: deadlines.rows, grants: grants.rows,
  };
}

export async function grantAccess(c: DbClient, p: Principal, id: string, userId: string, expiresAt: string | null, ctx: AuditCtx) {
  const pr = await loadPr(c, p, id);
  if (!pr.can_assign) throw forbidden('Missing permission pr.assign on this record');
  // Chia sẻ hồ sơ mật đòi hỏi người cấp có quyền xem hồ sơ mật.
  if (pr.is_confidential && !pr.can_read_confidential) throw forbidden('Sharing a confidential PR requires pr.read_confidential', 'CONFIDENTIAL_SHARE_NOT_ALLOWED');
  await assertActiveUser(c, userId, 'user_id');
  await c.query(
    `INSERT INTO record_grants (entity, entity_id, user_id, granted_by, expires_at) VALUES ('pr', $1, $2, $3, $4)
     ON CONFLICT (entity, entity_id, user_id) DO UPDATE SET expires_at = EXCLUDED.expires_at, granted_by = EXCLUDED.granted_by`,
    [id, userId, p.id, expiresAt]);
  await writeAudit(c, { ...ctx, action: 'pr.access_granted', entity: 'pr', entityId: id, after: { user_id: userId, expires_at: expiresAt } });
}

export async function revokeAccess(c: DbClient, p: Principal, id: string, userId: string, ctx: AuditCtx) {
  const pr = await loadPr(c, p, id);
  if (!pr.can_assign) throw forbidden('Missing permission pr.assign on this record');
  const r = await c.query(`DELETE FROM record_grants WHERE entity = 'pr' AND entity_id = $1 AND user_id = $2`, [id, userId]);
  if (!r.rowCount) throw new AppError(404, 'NOT_FOUND', 'Grant not found');
  await writeAudit(c, { ...ctx, action: 'pr.access_revoked', entity: 'pr', entityId: id, before: { user_id: userId } });
}
