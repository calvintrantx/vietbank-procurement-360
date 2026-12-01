import type { DbClient } from '../../db/pool.js';
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { planScopeCond, prAccessCond, scopeOf, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { writeAudit } from '../../core/audit.js';
import { fxRateOf, getSetting, nextSeqCode } from '../../core/codes.js';
import { fromCents, toCents } from '../../core/money.js';
import { loadChain } from '../finance/loader.js';
import { figuresToJson, type Figures } from '../finance/engine.js';
import type { AuditCtx } from '../pr/service.js';
import { notifyPlan } from '../notifications/hooks.js';
import { assertBudgetCeiling, assertBudgetLinkable } from '../budgets/service.js';

export const PLAN_STATUSES = ['DRAFT', 'UNIT_REVIEW', 'SUBMITTED', 'APPROVED', 'DEFERRED', 'CANCELLED', 'CARRIED_FORWARD', 'CLOSED'] as const;
export const CHANGE_TYPES = ['REVISE', 'ADDITIONAL_BUDGET', 'DEFER', 'CANCEL', 'CARRY_FORWARD'] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];

export const PLAN_SELECT = `
  pi.id, pi.code, pi.budget_code, pi.fiscal_year, pi.name, pi.description, pi.project_id, prj.name AS project_name,
  pi.department_id, d.name_vi AS department_name, d.name_en AS department_name_en,
  pi.category_id, c.name_vi AS category_name, c.name_en AS category_name_en,
  pi.purchase_type, pi.expense_type, pi.plan_type, pi.planned_quantity, pi.currency, pi.fx_rate_to_vnd, pi.vat_rate,
  pi.proposed_amount, pi.approved_amount, pi.approved_amount_vnd, pi.original_approved_vnd,
  pi.planned_submit_month, pi.planned_pr_receive_date, pi.planned_completion_date, pi.planned_contract_date, pi.planned_delivery_date,
  pi.priority, pi.pic_id, pu.full_name AS pic_name, pi.status, pi.carried_from_id, pi.notes, pi.custom_fields,
  pi.approved_by, ab.full_name AS approved_by_name, pi.approved_at, pi.created_by, cb.full_name AS created_by_name,
  pi.version, pi.created_at, pi.updated_at,
  pi.catalog_item_id, ci.code AS catalog_item_code, ci.uom AS catalog_uom, pi.unit_price, pi.justification,
  pi.cost_center_id, cc.name_vi AS cost_center_name, pi.asset_class, pi.purchase_mode,
  pi.last_return_reason, pi.returned_at, rb.full_name AS returned_by_name,
  pi.unit_confirmed_by, ub.full_name AS unit_confirmed_by_name, pi.unit_confirmed_at, pi.submitted_at,
  pi.budget_id, bg.code AS budget_master_code, bg.name AS budget_master_name`;

export const PLAN_JOINS = `
  FROM plan_items pi
  LEFT JOIN projects prj ON prj.id = pi.project_id
  LEFT JOIN departments d ON d.id = pi.department_id
  LEFT JOIN categories c ON c.id = pi.category_id
  LEFT JOIN users pu ON pu.id = pi.pic_id
  LEFT JOIN users ab ON ab.id = pi.approved_by
  LEFT JOIN users cb ON cb.id = pi.created_by
  LEFT JOIN catalog_items ci ON ci.id = pi.catalog_item_id
  LEFT JOIN departments cc ON cc.id = pi.cost_center_id
  LEFT JOIN users rb ON rb.id = pi.returned_by
  LEFT JOIN users ub ON ub.id = pi.unit_confirmed_by
  LEFT JOIN budgets bg ON bg.id = pi.budget_id`;

export interface PlanInput {
  budget_code?: string | null; fiscal_year?: number; name?: string; description?: string | null; project_id?: string | null;
  department_id?: string; category_id?: string | null; purchase_type?: string | null; expense_type?: 'CAPEX' | 'OPEX';
  plan_type?: 'PLANNED' | 'ADDITIONAL'; planned_quantity?: string | null; currency?: string; vat_rate?: string;
  proposed_amount?: string; planned_submit_month?: number | null; planned_pr_receive_date?: string | null;
  planned_completion_date?: string | null; planned_contract_date?: string | null; planned_delivery_date?: string | null;
  priority?: string; pic_id?: string | null; notes?: string | null; custom_fields?: Record<string, unknown>;
  catalog_item_id?: string | null; justification?: string | null; cost_center_id?: string | null;
  asset_class?: string | null; purchase_mode?: string | null; budget_id?: string | null;
}

export const ASSET_CLASSES = ['FIXED_ASSET', 'TOOLS_EQUIPMENT', 'MAJOR_REPAIR', 'SERVICE', 'SOFTWARE', 'OTHER'] as const;

/**
 * Hàng hoá chuẩn được phép đăng ký: phải nằm trong Hạng mục mua sắm ĐÃ DUYỆT của năm, đúng phạm vi đơn vị
 * (BU = đơn vị kinh doanh -> BRANCH; còn lại -> HEAD_OFFICE; ALL = toàn hàng). Trả về đơn giá theo hạng mục năm.
 */
export async function resolveCatalogueItem(c: DbClient, year: number, departmentId: string, catalogItemId: string) {
  const r = await c.query(
    `SELECT ci.id, ci.name, ci.category_id, ci.asset_class, ci.purchase_mode, ci.procurement_pic_id, pci.unit_price, pc.status
       FROM procurement_catalogues pc
       JOIN procurement_catalogue_items pci ON pci.catalogue_id = pc.id
       JOIN catalog_items ci ON ci.id = pci.catalog_item_id AND ci.is_active
       JOIN departments d ON d.id = $3
      WHERE pc.fiscal_year = $1 AND pci.catalog_item_id = $2
        AND (pci.unit_scope = 'ALL' OR pci.unit_scope = CASE WHEN EXISTS (SELECT 1 FROM org_unit_types ut WHERE ut.code = d.unit_type AND ut.is_branch) THEN 'BRANCH' ELSE 'HEAD_OFFICE' END)
      ORDER BY (pci.unit_scope = 'ALL') LIMIT 1`, [year, catalogItemId, departmentId]);
  if (!r.rowCount) throw unprocessable('ITEM_NOT_IN_CATALOGUE', 'The item is not in the procurement catalogue of this year for this unit level');
  if (r.rows[0].status !== 'APPROVED') throw unprocessable('CATALOGUE_NOT_APPROVED', 'The procurement catalogue of this year is not approved yet');
  return r.rows[0] as { id: string; name: string; category_id: string | null; asset_class: string; purchase_mode: string; procurement_pic_id: string | null; unit_price: string };
}

/** Số lượng đăng ký phải là số nguyên dương khi đăng ký theo hàng hoá chuẩn. */
export function catalogueQty(q: string | null | undefined): bigint {
  if (!q || !/^[0-9]+(\.0+)?$/.test(q) || BigInt(q.split('.')[0]) < 1n) throw badRequest('INVALID_QUANTITY', 'Quantity must be a whole number >= 1 for catalogue items');
  return BigInt(q.split('.')[0]);
}

export function validateCustomFields(cf: Record<string, unknown> | undefined) {
  if (!cf) return;
  const keys = Object.keys(cf);
  if (keys.length > 50) throw badRequest('CUSTOM_FIELDS_LIMIT', 'At most 50 custom fields');
  for (const k of keys) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(k)) throw badRequest('CUSTOM_FIELD_KEY', `Invalid custom field key ${k}`);
    const v = cf[k];
    const ok = v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 1000);
    if (!ok) throw badRequest('CUSTOM_FIELD_VALUE', `Invalid value for custom field ${k}`);
  }
}

async function planFlags(c: DbClient, p: Principal, id: string) {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(
    `SELECT ${planScopeCond(p, 'plan.update', 'pi', params)} AS can_update,
            ${planScopeCond(p, 'plan.approve', 'pi', params)} AS can_approve,
            ${planScopeCond(p, 'plan.unit_confirm', 'pi', params)} AS can_unit_confirm
       FROM plan_items pi WHERE pi.id = ${idP}`, params.values);
  return { can_update: !!r.rows[0]?.can_update, can_approve: !!r.rows[0]?.can_approve, can_unit_confirm: !!r.rows[0]?.can_unit_confirm };
}

export async function loadPlan(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(
    `SELECT ${PLAN_SELECT} ${PLAN_JOINS}
      WHERE pi.id = ${idP} AND pi.deleted_at IS NULL AND ${planScopeCond(p, 'plan.read', 'pi', params)}
      ${forUpdate ? 'FOR UPDATE OF pi' : ''}`, params.values);
  if (!r.rowCount) throw notFound('Plan item');
  return { ...r.rows[0], ...(await planFlags(c, p, id)) };
}

/** Tổng phân bổ đang hiệu lực (PR chưa huỷ) cho 1 hạng mục kế hoạch. */
export async function allocatedVnd(c: DbClient, planId: string): Promise<bigint> {
  const r = await c.query(
    `SELECT COALESCE(SUM(l.allocated_amount_vnd), 0) AS s FROM pr_plan_links l
       JOIN purchase_requests pr ON pr.id = l.pr_id AND pr.deleted_at IS NULL AND pr.status <> 'CANCELLED'
      WHERE l.plan_item_id = $1`, [planId]);
  return BigInt(r.rows[0].s);
}

/** Bổ sung số liệu tài chính (chuỗi end-to-end) cho danh sách hạng mục. */
export function withFigures(rows: Record<string, any>[], chain: Awaited<ReturnType<typeof loadChain>>): Record<string, any>[] {
  return rows.map((row) => {
    const f = chain.byPlan.get(row.id) ?? { allocated: 0n, inApproval: 0n, committed: 0n, ordered: 0n, paid: 0n };
    const approved = BigInt(row.approved_amount_vnd ?? 0);
    return {
      ...row,
      figures: {
        original_vnd: row.original_approved_vnd ?? null,
        approved_vnd: String(approved),
        ...figuresToJson(f as Figures & { allocated: bigint }),
        available_vnd: String(approved - f.allocated),
        remaining_vnd: String(approved - f.committed),
        variance_vnd: String(approved - f.paid),
      },
    };
  });
}

export async function assertDepartmentAllowed(p: Principal, perm: string, departmentId: string) {
  const scope = scopeOf(p, perm);
  if (scope === 'all') return;
  if (p.departmentId !== departmentId) throw forbidden('You can only create plan items for your own department', 'DEPARTMENT_NOT_ALLOWED');
}

export async function createPlan(c: DbClient, p: Principal, input0: PlanInput & { fiscal_year: number; name: string; expense_type: 'CAPEX' | 'OPEX' }, ctx: AuditCtx, opts: { status?: string; carriedFrom?: string; code?: string } = {}) {
  if (!scopeOf(p, 'plan.create')) throw forbidden('Missing permission plan.create');
  let input = input0;
  const departmentId = input.department_id ?? p.departmentId;
  if (!departmentId) throw badRequest('DEPARTMENT_REQUIRED', 'department_id is required');
  await assertDepartmentAllowed(p, 'plan.create', departmentId);
  validateCustomFields(input.custom_fields);
  let currency = input.currency ?? 'VND';
  let unitPrice: string | null = null;
  if (input.catalog_item_id) {
    const item = await resolveCatalogueItem(c, input.fiscal_year, departmentId, input.catalog_item_id);
    if (currency !== 'VND') throw badRequest('CATALOGUE_CURRENCY', 'Catalogue items are registered in VND');
    const qty = catalogueQty(input.planned_quantity);
    unitPrice = item.unit_price;
    const total = fromCents(toCents(item.unit_price) * qty);
    if (input.proposed_amount !== undefined && toCents(input.proposed_amount) !== toCents(total)) {
      throw badRequest('AMOUNT_MISMATCH', `For catalogue items the amount is unit price x quantity (${total})`);
    }
    input = { ...input, proposed_amount: total, category_id: input.category_id ?? item.category_id,
      asset_class: input.asset_class ?? item.asset_class, purchase_mode: input.purchase_mode ?? item.purchase_mode,
      pic_id: input.pic_id ?? item.procurement_pic_id };
    currency = 'VND';
  } else if (await getSetting<boolean>(c, 'plan.require_catalogue', false) && input.plan_type !== 'ADDITIONAL' && !input.project_id) {
    throw unprocessable('CATALOGUE_REQUIRED', 'Register a catalogue item, or link the line to a project');
  }
  if (input.cost_center_id) {
    const cc = await c.query('SELECT 1 FROM departments WHERE id = $1 AND is_active', [input.cost_center_id]);
    if (!cc.rowCount) throw badRequest('INVALID_COST_CENTER', 'Unknown cost center');
  }
  if (input.budget_id) await assertBudgetLinkable(c, p, input.budget_id, input.fiscal_year);
  const fx = await fxRateOf(c, currency);
  const code = opts.code ?? await nextSeqCode(c, 'plan', 'PL', input.fiscal_year);
  const r = await c.query(
    `INSERT INTO plan_items (code, budget_code, fiscal_year, name, description, project_id, department_id, category_id, purchase_type,
        expense_type, plan_type, planned_quantity, currency, fx_rate_to_vnd, vat_rate, proposed_amount,
        planned_submit_month, planned_pr_receive_date, planned_completion_date, planned_contract_date, planned_delivery_date,
        priority, pic_id, status, carried_from_id, notes, custom_fields, created_by, updated_by,
        catalog_item_id, unit_price, justification, cost_center_id, asset_class, purchase_mode, budget_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::numeric,$15,$16::numeric,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27::jsonb,$28,$28,
             $29,$30::numeric,$31,$32,$33,$34,$35)
     RETURNING id`,
    [code, input.budget_code ?? null, input.fiscal_year, input.name, input.description ?? null, input.project_id ?? null, departmentId,
     input.category_id ?? null, input.purchase_type ?? null, input.expense_type, input.plan_type ?? 'PLANNED', input.planned_quantity ?? null,
     currency, fx, input.vat_rate ?? '0', input.proposed_amount ?? '0', input.planned_submit_month ?? null,
     input.planned_pr_receive_date ?? null, input.planned_completion_date ?? null, input.planned_contract_date ?? null,
     input.planned_delivery_date ?? null, input.priority ?? 'normal', input.pic_id ?? null, opts.status ?? 'DRAFT',
     opts.carriedFrom ?? null, input.notes ?? null, JSON.stringify(input.custom_fields ?? {}), p.id,
     input.catalog_item_id ?? null, unitPrice, input.justification?.trim() || null, input.cost_center_id ?? null,
     input.asset_class ?? null, input.purchase_mode ?? null, input.budget_id ?? null]);
  const id = r.rows[0].id;
  await writeAudit(c, { ...ctx, action: 'plan.created', entity: 'plan', entityId: id, after: { code, ...input } });
  return id as string;
}

const EDITABLE = ['budget_code', 'fiscal_year', 'name', 'description', 'project_id', 'department_id', 'category_id', 'purchase_type',
  'expense_type', 'plan_type', 'planned_quantity', 'vat_rate', 'planned_submit_month', 'planned_pr_receive_date',
  'planned_completion_date', 'planned_contract_date', 'planned_delivery_date', 'priority', 'pic_id', 'notes',
  'justification', 'cost_center_id', 'asset_class', 'purchase_mode', 'budget_id'] as const;
/** Trường kế hoạch được sửa trực tiếp kể cả khi đã duyệt (không ảnh hưởng ngân sách). */
const FREE_AFTER_APPROVAL = new Set(['description', 'notes', 'pic_id', 'priority', 'budget_code', 'project_id', 'justification']);

export async function updatePlan(c: DbClient, p: Principal, id: string, input0: PlanInput & { version: number }, ctx: AuditCtx) {
  let input = input0;
  const plan = await loadPlan(c, p, id, true);
  if (!plan.can_update) throw forbidden('Missing permission plan.update on this record');
  if (plan.version !== input.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: plan.version });
  const draft = ['DRAFT', 'UNIT_REVIEW', 'SUBMITTED'].includes(plan.status);
  const changes: Record<string, unknown> = {};
  for (const f of EDITABLE) if (input[f] !== undefined && String(input[f]) !== String(plan[f])) changes[f] = input[f];
  if (plan.catalog_item_id) {
    // Hàng hoá chuẩn: đơn giá theo hạng mục năm, chỉ đổi số lượng -> tự tính lại giá trị; không đổi năm / đơn vị / tiền tệ.
    for (const f of ['fiscal_year', 'department_id'] as const) if (f in changes) throw conflict('CATALOGUE_LINE_FIXED', `${f} cannot change on a catalogue line; create a new line instead`);
    if (input.currency !== undefined && input.currency !== 'VND') throw badRequest('CATALOGUE_CURRENCY', 'Catalogue items are registered in VND');
    if ('planned_quantity' in changes) {
      const total = fromCents(toCents(plan.unit_price) * catalogueQty(changes.planned_quantity as string));
      if (input.proposed_amount !== undefined && toCents(input.proposed_amount) !== toCents(total)) throw badRequest('AMOUNT_MISMATCH', `Amount must be unit price x quantity (${total})`);
      input = { ...input, proposed_amount: total };
    } else if (input.proposed_amount !== undefined && toCents(input.proposed_amount) !== toCents(plan.proposed_amount)) {
      throw badRequest('AMOUNT_MISMATCH', 'For catalogue lines change the quantity, not the amount');
    }
  }
  if (input.custom_fields !== undefined) { validateCustomFields(input.custom_fields); changes.custom_fields = JSON.stringify(input.custom_fields); }
  const moneyChange = (input.proposed_amount !== undefined && Number(input.proposed_amount) !== Number(plan.proposed_amount))
    || (input.currency !== undefined && input.currency !== plan.currency);
  if (!draft) {
    // Gói đã duyệt từ trước khi có ngân sách gốc được gắn lần đầu (kiểm tra trần ngay); đổi sang ngân sách khác thì không.
    const firstLink = 'budget_id' in changes && !plan.budget_id && changes.budget_id !== null;
    const blocked = Object.keys(changes).filter((k) => !FREE_AFTER_APPROVAL.has(k) && k !== 'custom_fields' && !(k === 'budget_id' && firstLink));
    if (blocked.length || moneyChange) {
      throw conflict('PLAN_LOCKED', 'Approved plan items can only change budget/schedule through an approved revision', blocked);
    }
  }
  if (changes.department_id) await assertDepartmentAllowed(p, 'plan.update', changes.department_id as string);
  const linkBudget = (changes.budget_id ?? (('fiscal_year' in changes) ? plan.budget_id : null)) as string | null;
  if (linkBudget) await assertBudgetLinkable(c, p, linkBudget, Number(changes.fiscal_year ?? plan.fiscal_year));
  if (!Object.keys(changes).length && !moneyChange) return;
  const vals: unknown[] = [id];
  const sets: string[] = [];
  for (const [k, v] of Object.entries(changes)) { vals.push(v); sets.push(`${k} = $${vals.length}${k === 'custom_fields' ? '::jsonb' : ''}`); }
  if (moneyChange) {
    const currency = input.currency ?? plan.currency;
    vals.push(currency); sets.push(`currency = $${vals.length}`);
    vals.push(await fxRateOf(c, currency)); sets.push(`fx_rate_to_vnd = $${vals.length}::numeric`);
    vals.push(input.proposed_amount ?? plan.proposed_amount); sets.push(`proposed_amount = $${vals.length}::numeric`);
  }
  vals.push(p.id);
  sets.push(`updated_by = $${vals.length}`, 'updated_at = now()', 'version = version + 1');
  await c.query(`UPDATE plan_items SET ${sets.join(', ')} WHERE id = $1`, vals);
  if ('budget_id' in changes && ['APPROVED', 'CLOSED'].includes(plan.status)) await assertBudgetCeiling(c, id);
  await writeAudit(c, { ...ctx, action: 'plan.updated', entity: 'plan', entityId: id, before: pick(plan, Object.keys(changes)), after: { ...changes, ...(moneyChange ? { proposed_amount: input.proposed_amount, currency: input.currency } : {}) } });
}

const pick = (o: Record<string, any>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, o[k]]));

export const PLAN_ACTIONS = ['submit', 'unit_confirm', 'unit_return', 'approve', 'return', 'close', 'reopen'] as const;
export type PlanActionName = (typeof PLAN_ACTIONS)[number];

/**
 * Kế hoạch do đơn vị lập phải qua Trưởng đơn vị xác nhận (UNIT_REVIEW) trước khi tới Phòng Mua sắm.
 * Bỏ qua bước này khi: tắt cấu hình plan.unit_review_required; người nộp là Phòng Mua sắm (plan.create toàn hàng / plan.approve);
 * hoặc người nộp chính là người có quyền xác nhận của đơn vị.
 */
async function needsUnitReview(c: DbClient, p: Principal, plan: Record<string, any>) {
  if (!(await getSetting<boolean>(c, 'plan.unit_review_required', true))) return false;
  if (scopeOf(p, 'plan.create') === 'all' || scopeOf(p, 'plan.approve')) return false;
  if (plan.can_unit_confirm) return false;
  return true;
}

export async function planAction(c: DbClient, p: Principal, id: string, body: { action: PlanActionName; version: number; approved_amount?: string; comment?: string }, ctx: AuditCtx) {
  const plan = await loadPlan(c, p, id, true);
  if (plan.version !== body.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: plan.version });
  const from = plan.status;
  let to = from;
  const extra: string[] = [];
  const vals: unknown[] = [id];
  switch (body.action) {
    case 'submit':
      if (!plan.can_update) throw forbidden('Missing permission plan.update on this record');
      if (from !== 'DRAFT') throw conflict('INVALID_TRANSITION', `Cannot submit from ${from}`);
      {
        const missing: string[] = [];
        if (Number(plan.proposed_amount) <= 0) missing.push('proposed_amount');
        if (!plan.justification || plan.justification.trim().length < 5) missing.push('justification');
        if (missing.length) throw unprocessable('PLAN_INCOMPLETE', 'The plan line is missing required information', missing);
      }
      to = (await needsUnitReview(c, p, plan)) ? 'UNIT_REVIEW' : 'SUBMITTED';
      extra.push('submitted_at = now()');
      break;
    case 'unit_confirm':
      if (!plan.can_unit_confirm) throw forbidden('Only the head of the requesting unit can confirm this plan', 'UNIT_CONFIRM_NOT_ALLOWED');
      if (from !== 'UNIT_REVIEW') throw conflict('INVALID_TRANSITION', `Cannot confirm from ${from}`);
      if (plan.created_by === p.id) throw forbidden('Maker-checker: the creator cannot confirm their own plan line', 'MAKER_CHECKER');
      vals.push(p.id); extra.push(`unit_confirmed_by = $${vals.length}`, 'unit_confirmed_at = now()');
      to = 'SUBMITTED';
      break;
    case 'unit_return':
    case 'return': {
      const unit = body.action === 'unit_return';
      if (unit ? !plan.can_unit_confirm : !plan.can_approve) throw forbidden(`Missing permission ${unit ? 'plan.unit_confirm' : 'plan.approve'} on this record`);
      if (from !== (unit ? 'UNIT_REVIEW' : 'SUBMITTED')) throw conflict('INVALID_TRANSITION', `Cannot return from ${from}`);
      if (!body.comment || body.comment.trim().length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required');
      vals.push(body.comment.trim()); extra.push(`last_return_reason = $${vals.length}`, 'returned_at = now()');
      vals.push(p.id); extra.push(`returned_by = $${vals.length}`, 'unit_confirmed_by = NULL', 'unit_confirmed_at = NULL');
      to = 'DRAFT';
      break;
    }
    case 'approve': {
      if (!plan.can_approve) throw forbidden('Missing permission plan.approve on this record');
      if (from !== 'SUBMITTED') throw conflict('INVALID_TRANSITION', `Cannot approve from ${from}`);
      if (plan.created_by === p.id) throw forbidden('Maker-checker: the creator cannot approve their own plan item', 'MAKER_CHECKER');
      const amount = body.approved_amount ?? plan.proposed_amount;
      if (Number(amount) <= 0) throw unprocessable('AMOUNT_REQUIRED', 'Approved amount must be greater than 0');
      vals.push(amount);
      const a = `$${vals.length}::numeric`;
      extra.push(`approved_amount = ${a}`, `approved_amount_vnd = ROUND(${a} * fx_rate_to_vnd, 0)`,
        `original_approved_vnd = COALESCE(original_approved_vnd, ROUND(${a} * fx_rate_to_vnd, 0))`, 'approved_at = now()');
      vals.push(p.id); extra.push(`approved_by = $${vals.length}`);
      to = 'APPROVED';
      break;
    }
    case 'close':
      if (!plan.can_approve) throw forbidden('Missing permission plan.approve on this record');
      if (from !== 'APPROVED') throw conflict('INVALID_TRANSITION', `Cannot close from ${from}`);
      to = 'CLOSED';
      break;
    case 'reopen':
      if (!plan.can_approve) throw forbidden('Missing permission plan.approve on this record');
      if (from !== 'CLOSED') throw conflict('INVALID_TRANSITION', `Cannot reopen from ${from}`);
      to = 'APPROVED';
      break;
  }
  vals.push(to);
  const toP = `$${vals.length}`;
  vals.push(p.id);
  await c.query(`UPDATE plan_items SET status = ${toP}, updated_by = $${vals.length}, updated_at = now(), version = version + 1
                 ${extra.length ? ', ' + extra.join(', ') : ''} WHERE id = $1`, vals);
  if (body.action === 'approve' || body.action === 'reopen') await assertBudgetCeiling(c, id);
  await writeAudit(c, { ...ctx, action: `plan.${body.action}`, entity: 'plan', entityId: id, before: { status: from }, after: { status: to, approved_amount: body.approved_amount, comment: body.comment } });
  await notifyPlan(c, p, id, body.action, body.comment);
}

export interface RevisionInput {
  change_type: ChangeType; reason: string;
  approved_amount?: string; additional_amount?: string; target_year?: number; carry_amount?: string;
  planned_completion_date?: string | null; planned_contract_date?: string | null; planned_delivery_date?: string | null; planned_submit_month?: number | null;
}

export async function requestRevision(c: DbClient, p: Principal, id: string, input: RevisionInput, ctx: AuditCtx) {
  const plan = await loadPlan(c, p, id, true);
  if (!plan.can_update) throw forbidden('Missing permission plan.update on this record');
  const allowedFrom: Record<ChangeType, string[]> = {
    REVISE: ['APPROVED'], ADDITIONAL_BUDGET: ['APPROVED'], DEFER: ['APPROVED'], CANCEL: ['APPROVED', 'DEFERRED'], CARRY_FORWARD: ['APPROVED', 'DEFERRED'],
  };
  if (!allowedFrom[input.change_type].includes(plan.status)) throw conflict('INVALID_REVISION', `${input.change_type} is not allowed when the item is ${plan.status}`);
  if (!input.reason || input.reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason (min 5 characters) is required');
  const pending = await c.query(`SELECT 1 FROM plan_item_revisions WHERE plan_item_id = $1 AND status = 'PENDING'`, [id]);
  if (pending.rowCount) throw conflict('REVISION_PENDING', 'Another revision is waiting for approval');
  const oldValues: Record<string, unknown> = { status: plan.status, approved_amount: plan.approved_amount, approved_amount_vnd: plan.approved_amount_vnd };
  const newValues: Record<string, unknown> = {};
  switch (input.change_type) {
    case 'REVISE':
      for (const k of ['approved_amount', 'planned_completion_date', 'planned_contract_date', 'planned_delivery_date', 'planned_submit_month'] as const) {
        if (input[k] !== undefined) { newValues[k] = input[k]; oldValues[k] = plan[k]; }
      }
      if (!Object.keys(newValues).length) throw badRequest('NOTHING_TO_REVISE', 'Provide at least one value to revise');
      break;
    case 'ADDITIONAL_BUDGET':
      if (!input.additional_amount || Number(input.additional_amount) <= 0) throw badRequest('AMOUNT_REQUIRED', 'additional_amount must be greater than 0');
      newValues.additional_amount = input.additional_amount;
      break;
    case 'CARRY_FORWARD':
      if (!input.target_year || input.target_year <= plan.fiscal_year) throw badRequest('TARGET_YEAR', 'target_year must be after the current fiscal year');
      newValues.target_year = input.target_year;
      if (input.carry_amount !== undefined) newValues.carry_amount = input.carry_amount;
      break;
    default:
      break;
  }
  const no = await c.query('SELECT COALESCE(MAX(revision_no), 0) + 1 AS n FROM plan_item_revisions WHERE plan_item_id = $1', [id]);
  const r = await c.query(
    `INSERT INTO plan_item_revisions (plan_item_id, revision_no, change_type, old_values, new_values, reason, requested_by)
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7) RETURNING id`,
    [id, no.rows[0].n, input.change_type, JSON.stringify(oldValues), JSON.stringify(newValues), input.reason.trim(), p.id]);
  await writeAudit(c, { ...ctx, action: 'plan.revision_requested', entity: 'plan', entityId: id, after: { revision_id: r.rows[0].id, change_type: input.change_type, ...newValues, reason: input.reason } });
  return r.rows[0].id as string;
}

export async function decideRevision(c: DbClient, p: Principal, id: string, revisionId: string, body: { decision: 'approve' | 'reject'; note?: string }, ctx: AuditCtx) {
  const plan = await loadPlan(c, p, id, true);
  if (!plan.can_approve) throw forbidden('Missing permission plan.approve on this record');
  const rev = await c.query(`SELECT * FROM plan_item_revisions WHERE id = $1 AND plan_item_id = $2 FOR UPDATE`, [revisionId, id]);
  if (!rev.rowCount) throw notFound('Revision');
  const r = rev.rows[0];
  if (r.status !== 'PENDING') throw conflict('REVISION_DECIDED', 'This revision was already decided');
  if (r.requested_by === p.id) throw forbidden('Maker-checker: the requester cannot approve their own revision', 'MAKER_CHECKER');
  if (body.decision === 'reject') {
    if (!body.note || body.note.trim().length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required to reject');
    await c.query(`UPDATE plan_item_revisions SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [revisionId, p.id, body.note]);
    await writeAudit(c, { ...ctx, action: 'plan.revision_rejected', entity: 'plan', entityId: id, after: { revision_id: revisionId, note: body.note } });
    return;
  }
  const nv = r.new_values as Record<string, any>;
  const allocated = await allocatedVnd(c, id);
  const fx = plan.fx_rate_to_vnd as string;
  let newPlanId: string | null = null;
  switch (r.change_type as ChangeType) {
    case 'REVISE': {
      const sets: string[] = [];
      const vals: unknown[] = [id];
      if (nv.approved_amount !== undefined) {
        const q = await c.query('SELECT ROUND($1::numeric * $2::numeric, 0) AS v', [nv.approved_amount, fx]);
        if (BigInt(q.rows[0].v) < allocated) throw unprocessable('BELOW_ALLOCATED', 'Approved amount cannot be lower than the amount already allocated to PRs', { allocated_vnd: String(allocated) });
        vals.push(nv.approved_amount);
        sets.push(`approved_amount = $${vals.length}::numeric`, `approved_amount_vnd = ROUND($${vals.length}::numeric * fx_rate_to_vnd, 0)`);
      }
      for (const k of ['planned_completion_date', 'planned_contract_date', 'planned_delivery_date', 'planned_submit_month']) {
        if (nv[k] !== undefined) { vals.push(nv[k]); sets.push(`${k} = $${vals.length}`); }
      }
      await c.query(`UPDATE plan_items SET ${sets.join(', ')}, updated_at = now(), version = version + 1 WHERE id = $1`, vals);
      break;
    }
    case 'ADDITIONAL_BUDGET':
      await c.query(`UPDATE plan_items SET approved_amount = approved_amount + $2::numeric,
                       approved_amount_vnd = ROUND((approved_amount + $2::numeric) * fx_rate_to_vnd, 0),
                       updated_at = now(), version = version + 1 WHERE id = $1`, [id, nv.additional_amount]);
      break;
    case 'DEFER':
    case 'CANCEL':
      if (allocated > 0n) throw unprocessable('PLAN_HAS_ALLOCATIONS', 'Remove PR allocations before deferring/cancelling this item', { allocated_vnd: String(allocated) });
      await c.query(`UPDATE plan_items SET status = $2, updated_at = now(), version = version + 1 WHERE id = $1`, [id, r.change_type === 'DEFER' ? 'DEFERRED' : 'CANCELLED']);
      break;
    case 'CARRY_FORWARD': {
      // Phần chuyển năm = ngân sách còn chưa phân bổ (hoặc số nhỏ hơn được chỉ định). Năm cũ giảm tương ứng -> không tính trùng giữa 2 năm.
      const available = BigInt(plan.approved_amount_vnd) - allocated;
      const carryVnd = nv.carry_amount !== undefined
        ? BigInt((await c.query('SELECT ROUND($1::numeric * $2::numeric, 0) AS v', [nv.carry_amount, fx])).rows[0].v)
        : available;
      if (carryVnd <= 0n || carryVnd > available) throw unprocessable('CARRY_EXCEEDS_AVAILABLE', 'Carry-forward amount must be > 0 and not exceed the unallocated budget', { available_vnd: String(available) });
      await c.query(`UPDATE plan_items SET approved_amount_vnd = approved_amount_vnd - $2::numeric,
                       approved_amount = ROUND((approved_amount_vnd - $2::numeric) / fx_rate_to_vnd, 2),
                       status = CASE WHEN approved_amount_vnd - $2::numeric = 0 THEN 'CARRIED_FORWARD' ELSE status END,
                       updated_at = now(), version = version + 1 WHERE id = $1`, [id, String(carryVnd)]);
      const src = (await c.query('SELECT * FROM plan_items WHERE id = $1', [id])).rows[0];
      const code = await nextSeqCode(c, 'plan', 'PL', nv.target_year);
      const ins = await c.query(
        `INSERT INTO plan_items (code, budget_code, fiscal_year, name, description, project_id, department_id, category_id, purchase_type,
            expense_type, plan_type, planned_quantity, currency, fx_rate_to_vnd, vat_rate, proposed_amount, approved_amount, approved_amount_vnd,
            original_approved_vnd, priority, pic_id, status, carried_from_id, notes, custom_fields, approved_by, approved_at, created_by, updated_by)
         SELECT $2, budget_code, $3, name, description, project_id, department_id, category_id, purchase_type, expense_type, plan_type,
                planned_quantity, currency, fx_rate_to_vnd, vat_rate, ROUND($4::numeric / fx_rate_to_vnd, 2), ROUND($4::numeric / fx_rate_to_vnd, 2),
                $4::numeric, $4::numeric, priority, pic_id, 'APPROVED', id, $5, custom_fields, $6, now(), $6, $6
           FROM plan_items WHERE id = $1 RETURNING id`,
        [id, code, nv.target_year, String(carryVnd), `Chuyển từ ${src.code} (${src.fiscal_year})`, p.id]);
      newPlanId = ins.rows[0].id;
      break;
    }
  }
  if (r.change_type === 'REVISE' || r.change_type === 'ADDITIONAL_BUDGET') await assertBudgetCeiling(c, id);
  await c.query(`UPDATE plan_item_revisions SET status = 'APPROVED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [revisionId, p.id, body.note ?? null]);
  await writeAudit(c, { ...ctx, action: 'plan.revision_approved', entity: 'plan', entityId: id, before: r.old_values, after: { revision_id: revisionId, change_type: r.change_type, ...nv, new_plan_id: newPlanId } });
}

export async function setSchedule(c: DbClient, p: Principal, id: string, items: { period: string; amount_vnd: string }[], ctx: AuditCtx) {
  const plan = await loadPlan(c, p, id, true);
  if (!plan.can_update) throw forbidden('Missing permission plan.update on this record');
  if (['CANCELLED', 'CLOSED', 'CARRIED_FORWARD'].includes(plan.status)) throw conflict('PLAN_LOCKED', `Plan item is ${plan.status}`);
  const periods = new Set<string>();
  let total = 0n;
  for (const it of items) {
    if (periods.has(it.period)) throw badRequest('DUPLICATE_PERIOD', `Duplicate period ${it.period}`);
    periods.add(it.period);
    total += BigInt(it.amount_vnd);
  }
  const ceiling = plan.status === 'DRAFT' || plan.status === 'SUBMITTED'
    ? BigInt((await c.query('SELECT ROUND($1::numeric * $2::numeric, 0) AS v', [plan.proposed_amount, plan.fx_rate_to_vnd])).rows[0].v)
    : BigInt(plan.approved_amount_vnd);
  if (total > ceiling) throw unprocessable('SCHEDULE_EXCEEDS_BUDGET', 'Payment schedule total exceeds the plan budget', { total_vnd: String(total), budget_vnd: String(ceiling) });
  const before = (await c.query('SELECT period, amount_vnd FROM plan_payment_schedule WHERE plan_item_id = $1 ORDER BY period', [id])).rows;
  await c.query('DELETE FROM plan_payment_schedule WHERE plan_item_id = $1', [id]);
  for (const it of items) {
    await c.query('INSERT INTO plan_payment_schedule (plan_item_id, period, amount_vnd) VALUES ($1,$2,$3)', [id, it.period, it.amount_vnd]);
  }
  await writeAudit(c, { ...ctx, action: 'plan.schedule_set', entity: 'plan', entityId: id, before, after: items });
}

export async function planDetail(c: DbClient, p: Principal, id: string) {
  const plan = await loadPlan(c, p, id);
  const chain = await loadChain(c);
  const [withFig] = withFigures([plan], chain);
  const params = new SqlParams();
  const idP = params.add(id);
  const readable = prAccessCond(p, 'pr.read', 'pr', params);
  const [schedule, revisions, links, lines] = await Promise.all([
    c.query('SELECT period, amount_vnd FROM plan_payment_schedule WHERE plan_item_id = $1 ORDER BY period', [id]),
    c.query(`SELECT r.id, r.revision_no, r.change_type, r.old_values, r.new_values, r.reason, r.status, r.requested_at, r.decided_at, r.decision_note,
                    rq.full_name AS requested_by_name, r.requested_by, dc.full_name AS decided_by_name
               FROM plan_item_revisions r JOIN users rq ON rq.id = r.requested_by LEFT JOIN users dc ON dc.id = r.decided_by
              WHERE r.plan_item_id = $1 ORDER BY r.revision_no`, [id]),
    c.query(`SELECT l.pr_id, l.allocated_amount_vnd, ${readable} AS readable, pr.code, pr.title, pr.status
               FROM pr_plan_links l JOIN purchase_requests pr ON pr.id = l.pr_id
              WHERE l.plan_item_id = ${idP} AND pr.deleted_at IS NULL ORDER BY pr.code`, params.values),
    c.query(`SELECT id, line_no, description, brand, model, sku, specification, uom, quantity, unit_price, discount_pct, vat_rate, line_total, notes, version
               FROM plan_item_lines WHERE plan_item_id = $1 AND deleted_at IS NULL ORDER BY line_no`, [id]),
  ]);
  const linesTotal = lines.rows.reduce((acc, l) => acc + toCents(l.line_total), 0n);
  const qty = plan.catalog_item_id ? (await planQuantities(c, [id])).get(id) ?? null : null;
  return {
    ...withFig,
    quantities: qty,
    // Chi tiết hạng mục: ước tính theo nguyên tệ của gói, không cộng vào ngân sách gói (tránh tính trùng).
    lines: lines.rows,
    lines_total: fromCents(linesTotal),
    lines_exceed_budget: lines.rowCount ? linesTotal > toCents(String(plan.status === 'APPROVED' || plan.status === 'CLOSED' ? plan.approved_amount : plan.proposed_amount)) : false,
    schedule: schedule.rows,
    revisions: revisions.rows,
    // PR ngoài phạm vi: chỉ hiện số tiền phân bổ (thuộc kế hoạch), ẩn mã/tên PR.
    pr_links: links.rows.map((l) => (l.readable
      ? { pr_id: l.pr_id, code: l.code, title: l.title, status: l.status, allocated_amount_vnd: l.allocated_amount_vnd }
      : { pr_id: null, code: null, title: null, status: null, allocated_amount_vnd: l.allocated_amount_vnd, hidden: true })),
  };
}

export async function copyYear(c: DbClient, p: Principal, body: { from_year: number; to_year: number; department_id?: string }, ctx: AuditCtx) {
  if (scopeOf(p, 'plan.create') !== 'all') throw forbidden('Copying a whole year requires plan.create with scope all');
  if (body.to_year <= body.from_year) throw badRequest('TARGET_YEAR', 'to_year must be after from_year');
  const vals: unknown[] = [body.from_year];
  let deptCond = '';
  if (body.department_id) { vals.push(body.department_id); deptCond = `AND department_id = $${vals.length}`; }
  const src = await c.query(
    `SELECT * FROM plan_items WHERE fiscal_year = $1 AND deleted_at IS NULL AND status NOT IN ('CANCELLED','CARRIED_FORWARD') ${deptCond} ORDER BY code`, vals);
  const created: string[] = [];
  for (const s of src.rows) {
    const amount = Number(s.approved_amount) > 0 ? s.approved_amount : s.proposed_amount;
    const id = await createPlan(c, p, {
      budget_code: s.budget_code, fiscal_year: body.to_year, name: s.name, description: s.description, project_id: s.project_id,
      department_id: s.department_id, category_id: s.category_id, purchase_type: s.purchase_type, expense_type: s.expense_type,
      plan_type: 'PLANNED', planned_quantity: s.planned_quantity, currency: s.currency, vat_rate: s.vat_rate, proposed_amount: amount,
      planned_submit_month: s.planned_submit_month, priority: s.priority, pic_id: s.pic_id, notes: `Sao chép từ ${s.code}`,
      custom_fields: s.custom_fields,
    }, ctx);
    created.push(id);
  }
  await writeAudit(c, { ...ctx, action: 'plan.copied_year', entity: 'plan', after: { ...body, count: created.length } });
  return created;
}

/** Tổng hợp theo năm: Original / Approved (Revised) / Allocated / Committed / Ordered / Actual / Remaining, không tính trùng. */
export async function planSummary(c: DbClient, p: Principal, year: number) {
  const params = new SqlParams();
  const y = params.add(year);
  const rows = (await c.query(`SELECT ${PLAN_SELECT} ${PLAN_JOINS}
      WHERE pi.fiscal_year = ${y} AND pi.deleted_at IS NULL AND ${planScopeCond(p, 'plan.read', 'pi', params)}`, params.values)).rows;
  const chain = await loadChain(c);
  const items = withFigures(rows, chain);
  const sum = (key: string, filter: (r: any) => boolean = () => true) =>
    String(items.filter(filter).reduce((a, r) => a + BigInt(r.figures[key] ?? 0), 0n));
  const active = (r: any) => !['CANCELLED', 'DRAFT', 'SUBMITTED'].includes(r.status);
  const byStatus: Record<string, number> = {};
  for (const r of items) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  const byType: Record<string, { count: number; approved_vnd: string }> = {};
  for (const t of ['PLANNED', 'ADDITIONAL']) {
    const f = (r: any) => r.plan_type === t && active(r);
    byType[t] = { count: items.filter(f).length, approved_vnd: sum('approved_vnd', f) };
  }
  const original = String(items.filter(active).reduce((a, r) => a + BigInt(r.original_approved_vnd ?? 0), 0n));
  const out: Record<string, unknown> = {
    year,
    items: items.length,
    by_status: byStatus,
    by_plan_type: byType,
    original_vnd: original,
    approved_vnd: sum('approved_vnd', active),
    allocated_vnd: sum('allocated_vnd'),
    available_vnd: sum('available_vnd', active),
    in_approval_vnd: sum('in_approval_vnd'),
    committed_vnd: sum('committed_vnd'),
    ordered_vnd: sum('ordered_vnd'),
    paid_vnd: sum('paid_vnd'),
    remaining_vnd: sum('remaining_vnd', active),
  };
  // PR không thuộc kế hoạch (Unplanned): chỉ hiển thị khi được xem tài chính toàn bộ PR (tránh lộ số liệu vượt quyền).
  if (scopeOf(p, 'pr.view_financial') === 'all') out.unplanned_all_years = figuresToJson(chain.unplanned);
  return out;
}

/**
 * Số lượng đã thực hiện / còn lại của dòng kế hoạch theo hàng hoá chuẩn:
 * Đã thực hiện = số lượng trên hợp đồng/PO (chưa huỷ) của các dòng PR cùng hàng hoá chuẩn, thuộc PR (và PR con) đã liên kết kế hoạch.
 * Nếu 1 PR liên kết nhiều dòng kế hoạch cùng hàng hoá, số lượng được chia theo tỷ lệ phân bổ ngân sách.
 */
export async function planQuantities(c: DbClient, planIds: string[]) {
  const out = new Map<string, { planned: string; ordered: string; remaining: string }>();
  if (!planIds.length) return out;
  const plans = (await c.query(
    `SELECT id, catalog_item_id, COALESCE(planned_quantity, 0) AS planned FROM plan_items WHERE id = ANY($1::uuid[]) AND catalog_item_id IS NOT NULL`, [planIds])).rows;
  if (!plans.length) return out;
  const items = [...new Set(plans.map((x) => x.catalog_item_id))];
  // Liên kết: mọi dòng kế hoạch (kể cả ngoài danh sách) cùng hàng hoá trên cùng PR gốc -> để chia tỷ lệ
  const links = (await c.query(
    `SELECT l.pr_id, l.plan_item_id, l.allocated_amount_vnd, pi.catalog_item_id
       FROM pr_plan_links l JOIN plan_items pi ON pi.id = l.plan_item_id
       JOIN purchase_requests pr ON pr.id = l.pr_id AND pr.deleted_at IS NULL AND pr.status <> 'CANCELLED'
      WHERE pi.catalog_item_id = ANY($1::uuid[])`, [items])).rows;
  const ordered = (await c.query(
    `SELECT COALESCE(pr.parent_id, pr.id) AS root_id, pl.catalog_item_id, SUM(cl.quantity) AS qty
       FROM contract_lines cl
       JOIN contracts ct ON ct.id = cl.contract_id AND ct.status <> 'CANCELLED'
       JOIN ttms_lines tl ON tl.id = cl.ttms_line_id
       JOIN pr_line_items pl ON pl.id = tl.pr_line_id AND pl.deleted_at IS NULL
       JOIN purchase_requests pr ON pr.id = pl.pr_id AND pr.deleted_at IS NULL
      WHERE pl.catalog_item_id = ANY($1::uuid[])
      GROUP BY 1, 2`, [items])).rows;
  const toMilli = (v: string | number) => BigInt(Math.round(Number(v) * 1000));
  const fmt = (m: bigint) => { const neg = m < 0n; const a = neg ? -m : m; const w = a / 1000n; const f = a % 1000n; return `${neg ? '-' : ''}${w}${f ? '.' + String(f).padStart(3, '0').replace(/0+$/, '') : ''}`; };
  for (const pl of plans) {
    let got = 0n;
    for (const o of ordered.filter((x) => x.catalog_item_id === pl.catalog_item_id)) {
      const same = links.filter((l) => l.pr_id === o.root_id && l.catalog_item_id === pl.catalog_item_id);
      const mine = same.find((l) => l.plan_item_id === pl.id);
      if (!mine) continue;
      const total = same.reduce((a, l) => a + BigInt(l.allocated_amount_vnd), 0n);
      got += total > 0n ? (toMilli(o.qty) * BigInt(mine.allocated_amount_vnd)) / total : 0n;
    }
    const planned = toMilli(pl.planned);
    out.set(pl.id, { planned: fmt(planned), ordered: fmt(got), remaining: fmt(planned - got) });
  }
  return out;
}

/**
 * Thao tác hàng loạt (Trưởng đơn vị xác nhận / trả lại, Phòng Mua sắm duyệt / trả lại): tất cả hoặc không.
 * Mọi dòng phải đang ở đúng trạng thái; nếu có dòng sai trạng thái thì từ chối cả lô và liệt kê mã dòng.
 */
export async function batchPlanAction(c: DbClient, p: Principal, body: { action: 'unit_confirm' | 'unit_return' | 'approve' | 'return'; ids: string[]; comment?: string }, ctx: AuditCtx) {
  const ids = [...new Set(body.ids)];
  const need = body.action.startsWith('unit_') ? 'UNIT_REVIEW' : 'SUBMITTED';
  const plans = [];
  for (const id of ids) plans.push(await loadPlan(c, p, id, true));
  const wrong = plans.filter((x) => x.status !== need).map((x) => x.code);
  if (wrong.length) throw conflict('BATCH_INVALID_STATUS', `All selected lines must be ${need}`, wrong);
  for (const pl of plans) {
    try {
      await planAction(c, p, pl.id, { action: body.action, version: pl.version, comment: body.comment }, ctx);
    } catch (err: any) {
      throw new AppError(err.statusCode ?? 400, err.code ?? 'BATCH_FAILED', `${pl.code}: ${err.message}`, { code: pl.code, details: err.details ?? null });
    }
  }
  await writeAudit(c, { ...ctx, action: `plan.batch_${body.action}`, entity: 'plan', after: { count: plans.length, codes: plans.map((x) => x.code) } });
  return { count: plans.length };
}

/**
 * Tổng hợp kế hoạch theo đơn vị trong năm (màn hình duyệt theo lô): số dòng theo trạng thái, giá trị đề xuất / được duyệt theo phân loại tài sản,
 * ngày hiệu lực (lần duyệt gần nhất), giá trị đã đặt hàng và còn lại. Chỉ tính các dòng người xem có quyền đọc.
 * include_children = true: gộp cả đơn vị con của department_id.
 */
export async function plansByUnit(c: DbClient, p: Principal, q: { year: number; department_id?: string; include_children?: boolean }) {
  const params = new SqlParams();
  const where = ['pi.deleted_at IS NULL', `pi.fiscal_year = ${params.add(q.year)}`, planScopeCond(p, 'plan.read', 'pi', params)];
  if (q.department_id) where.push(departmentFilter(params, q.department_id, q.include_children));
  const rows = (await c.query(
    `SELECT pi.id, pi.department_id, d.code AS department_code, d.name_vi AS department_name, pi.status, pi.asset_class, pi.expense_type,
            ROUND(pi.proposed_amount * pi.fx_rate_to_vnd, 0) AS proposed_vnd, pi.approved_amount_vnd, pi.approved_at
       FROM plan_items pi JOIN departments d ON d.id = pi.department_id
      WHERE ${where.join(' AND ')}`, params.values)).rows;
  const chain = await loadChain(c);
  const units = new Map<string, any>();
  for (const r of rows) {
    const u = units.get(r.department_id) ?? {
      department_id: r.department_id, department_code: r.department_code, department_name: r.department_name,
      lines: 0, by_status: {} as Record<string, number>, proposed_vnd: 0n, approved_vnd: 0n, ordered_vnd: 0n,
      approved_by_class: {} as Record<string, bigint>, effective_date: null as string | null,
    };
    u.lines++;
    u.by_status[r.status] = (u.by_status[r.status] ?? 0) + 1;
    if (!['CANCELLED', 'CARRIED_FORWARD'].includes(r.status)) {
      u.proposed_vnd += BigInt(r.proposed_vnd);
      const appr = BigInt(r.approved_amount_vnd ?? 0);
      u.approved_vnd += appr;
      const cls = r.asset_class ?? (r.expense_type === 'CAPEX' ? 'FIXED_ASSET' : 'OTHER');
      u.approved_by_class[cls] = (u.approved_by_class[cls] ?? 0n) + appr;
      u.ordered_vnd += chain.byPlan.get(r.id)?.ordered ?? 0n;
    }
    if (r.approved_at) { const d = new Date(r.approved_at).toISOString().slice(0, 10); if (!u.effective_date || d > u.effective_date) u.effective_date = d; }
    units.set(r.department_id, u);
  }
  const items = [...units.values()].sort((a, b) => a.department_code.localeCompare(b.department_code)).map((u) => ({
    ...u, proposed_vnd: String(u.proposed_vnd), approved_vnd: String(u.approved_vnd), ordered_vnd: String(u.ordered_vnd),
    remaining_vnd: String(u.approved_vnd - u.ordered_vnd),
    approved_by_class: Object.fromEntries(Object.entries(u.approved_by_class as Record<string, bigint>).map(([k, v]) => [k, String(v)])),
    pending_unit_review: u.by_status.UNIT_REVIEW ?? 0, pending_approval: u.by_status.SUBMITTED ?? 0,
  }));
  const sum = (k: string) => String(items.reduce((a, x: any) => a + BigInt(x[k]), 0n));
  return { year: q.year, items, totals: { proposed_vnd: sum('proposed_vnd'), approved_vnd: sum('approved_vnd'), ordered_vnd: sum('ordered_vnd'), remaining_vnd: sum('remaining_vnd') } };
}

/** Lọc theo đơn vị; includeChildren = true gồm cả các cấp đơn vị con (cây departments.parent_id). */
export function departmentFilter(params: SqlParams, departmentId: string, includeChildren?: boolean, col = 'pi.department_id') {
  const d = params.add(departmentId);
  if (!includeChildren) return `${col} = ${d}`;
  return `${col} IN (WITH RECURSIVE t AS (SELECT id FROM departments WHERE id = ${d} UNION ALL SELECT ch.id FROM departments ch JOIN t ON ch.parent_id = t.id) SELECT id FROM t)`;
}
