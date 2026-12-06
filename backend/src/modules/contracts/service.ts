/**
 * Hợp đồng / Phụ lục / PO, quyền xem theo Access Level, Payment Milestone và thanh toán.
 *
 * Che giá phía server: mọi trường giá trị bị đặt null khi người xem không có quyền xem giá
 * (vai trò có contract.view_value trong phạm vi, hoặc quyền được cấp có show_price).
 */
import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import {
  breakGlassCond, contractReadCond, contractScopeCond, scopeOf, SqlParams, ttmsAccessCond, type Principal,
} from '../../core/rbac/policy.js';
import { writeAudit } from '../../core/audit.js';
import { recheckContractSignatory } from '../vendors/signatory.js';
import { getSetting, nextSeqCode } from '../../core/codes.js';
import { fromCents, toCents } from '../../core/money.js';
import { assertActiveUser, type AuditCtx } from '../pr/service.js';
import { vendorCanTransact } from '../vendors/status.js';

export const CONTRACT_STATUSES = ['DRAFT', 'ACTIVE', 'COMPLETED', 'TERMINATED', 'CANCELLED'] as const;
export const DOC_TYPES = ['CONTRACT', 'APPENDIX', 'PO'] as const;
export const PAYMENT_TYPES = ['ADVANCE', 'PARTIAL', 'FINAL', 'RETENTION', 'REFUND', 'ADJUSTMENT'] as const;
export const PAYMENT_STATUSES = ['REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'SUBMITTED_TO_FINANCE', 'PAID', 'ON_HOLD', 'REJECTED', 'CANCELLED'] as const;
export const PAYMENT_ACTIONS = ['submit_review', 'approve', 'submit_to_finance', 'mark_paid', 'hold', 'resume', 'reject', 'cancel'] as const;
export type PaymentAction = (typeof PAYMENT_ACTIONS)[number];

const PRICE_FIELDS = ['value_before_vat', 'vat_amount', 'total_value', 'total_vnd', 'fx_rate_to_vnd'] as const;

export const CONTRACT_SELECT = `
  ct.id, ct.code, ct.doc_type, ct.parent_contract_id, pc.code AS parent_code, ct.contract_no, ct.title, ct.vendor_id,
  v.code AS vendor_code, v.name AS vendor_name, ct.signed_date, ct.effective_date, ct.expiry_date, ct.currency, ct.fx_rate_to_vnd,
  ct.value_before_vat, ct.vat_amount, ct.total_value, ct.total_vnd, ct.payment_terms, ct.status, ct.owner_id, ou.full_name AS owner_name,
  ct.is_confidential, ct.created_by, cu.full_name AS created_by_name, ct.version, ct.created_at, ct.updated_at,
  ct.vendor_signatory_id, vsg.full_name AS vendor_signatory_name, vsg.position AS vendor_signatory_position,
  CASE WHEN ct.expiry_date IS NOT NULL THEN ct.expiry_date - CURRENT_DATE END AS days_to_expiry,
  ct.auto_renewal, ct.initial_term_months, ct.renewal_term_months, ct.max_renewals, ct.renewal_count, ct.renewal_notice_days,
  ct.termination_notice_days, ct.renewal_conditions, ct.renewal_decision, ct.renewal_decision_note, ct.renewal_owner_id,
  rou.full_name AS renewal_owner_name, ct.planned_renewal_date, ct.actual_renewal_date, ct.renewal_notice_deadline, ct.termination_notice_deadline,
  CASE WHEN ct.renewal_notice_deadline IS NOT NULL THEN ct.renewal_notice_deadline - CURRENT_DATE END AS days_to_notice,
  (ct.status = 'ACTIVE' AND ct.renewal_notice_deadline < CURRENT_DATE AND COALESCE(ct.renewal_decision, 'PENDING') = 'PENDING') AS notice_missed`;
export const CONTRACT_JOINS = `
  FROM contracts ct JOIN vendors v ON v.id = ct.vendor_id
  LEFT JOIN contracts pc ON pc.id = ct.parent_contract_id
  LEFT JOIN users ou ON ou.id = ct.owner_id
  LEFT JOIN users cu ON cu.id = ct.created_by
  LEFT JOIN users rou ON rou.id = ct.renewal_owner_id
  LEFT JOIN vendor_signatories vsg ON vsg.id = ct.vendor_signatory_id`;

/** Cột quyền hiệu lực của người xem trên hợp đồng alias `ct`. */
export function contractAccessColumns(p: Principal, params: SqlParams): string {
  const me = params.add(p.id);
  const grant = (col: string) => `COALESCE((SELECT bool_or(g.${col}) FROM contract_access_grants g
      WHERE g.user_id = ${me} AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()) AND g.can_view
        AND ((g.contract_id = ct.id AND g.access_level IN (1,2)) OR (g.contract_id = ct.parent_contract_id AND g.access_level = 3 AND ct.id = ANY(g.appendix_ids)))), false)`;
  const level = `(SELECT MIN(g.access_level) FROM contract_access_grants g
      WHERE g.user_id = ${me} AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()) AND g.can_view
        AND ((g.contract_id = ct.id AND g.access_level IN (1,2)) OR (g.contract_id = ct.parent_contract_id AND g.access_level = 3 AND ct.id = ANY(g.appendix_ids))))`;
  const conf = scopeOf(p, 'pr.read_confidential') === 'all' ? 'TRUE' : `(NOT ct.is_confidential OR ct.created_by = ${me} OR ct.owner_id = ${me} OR ${breakGlassCond('contract', 'ct', me)})`;
  const roleRead = `(${contractScopeCond(p, 'contract.read', 'ct', params)} AND ${conf})`;
  return `${roleRead} AS role_read,
    ${level} AS grant_level,
    (${roleRead} AND ${contractScopeCond(p, 'contract.view_value', 'ct', params)}) OR ${grant('show_price')} AS can_view_price,
    ${roleRead} OR ${grant('can_print')} AS can_print,
    ${roleRead} OR ${grant('can_download')} AS can_download,
    (${roleRead} AND ${contractScopeCond(p, 'contract.grant', 'ct', params)}) OR ${grant('can_share')} AS can_share,
    (${roleRead} AND ${contractScopeCond(p, 'contract.update', 'ct', params)}) AS can_update,
    (${roleRead} AND ${contractScopeCond(p, 'contract.grant', 'ct', params)}) AS can_grant,
    (${roleRead} AND ${contractScopeCond(p, 'payment.read', 'ct', params)}) OR ${level} = 1 AS can_read_payments,
    (${roleRead} AND ${contractScopeCond(p, 'payment.request', 'ct', params)}) AS can_request_payment,
    ${contractScopeCond(p, 'payment.confirm', 'ct', params)} AS can_confirm_payment`;
}

export function maskContract(row: Record<string, any>) {
  const out: Record<string, any> = { ...row };
  out.masked_fields = [];
  if (!row.can_view_price) for (const f of PRICE_FIELDS) { out[f] = null; out.masked_fields.push(f); }
  out.access_level = row.role_read ? 1 : row.grant_level;
  out.days_to_expiry = row.days_to_expiry === null || row.days_to_expiry === undefined ? null : Number(row.days_to_expiry);
  out.days_to_notice = row.days_to_notice === null || row.days_to_notice === undefined ? null : Number(row.days_to_notice);
  return out;
}

export async function loadContract(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(
    `SELECT ${CONTRACT_SELECT}, ${contractAccessColumns(p, params)} ${CONTRACT_JOINS}
      WHERE ct.id = ${idP} AND ct.deleted_at IS NULL AND ${contractReadCond(p, 'ct', params)} ${forUpdate ? 'FOR UPDATE OF ct' : ''}`, params.values);
  if (!r.rowCount) throw notFound('Contract');
  return r.rows[0];
}

function checkVersion(row: { version: number }, v: number) {
  if (row.version !== v) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: row.version });
}

export interface ContractInput {
  doc_type: 'CONTRACT' | 'APPENDIX' | 'PO'; parent_contract_id?: string | null; title: string; contract_no?: string | null; vendor_id: string;
  signed_date?: string | null; effective_date?: string | null; expiry_date?: string | null; payment_terms?: string | null;
  owner_id?: string | null; is_confidential?: boolean; lines?: { ttms_line_id: string; quantity: string }[];
  /** Người ký phía NCC (MN-6): phải hiệu lực tại ngày ký và đủ hạn mức. */
  vendor_signatory_id?: string | null;
}

/** Trường tự gia hạn / hạn báo trước (§36E). */
export const RENEWAL_FIELDS = ['auto_renewal', 'initial_term_months', 'renewal_term_months', 'max_renewals', 'renewal_notice_days',
  'termination_notice_days', 'renewal_conditions', 'renewal_decision', 'renewal_decision_note', 'renewal_owner_id', 'planned_renewal_date'] as const;
export type RenewalInput = Partial<Record<(typeof RENEWAL_FIELDS)[number], any>>;
export const RENEWAL_DECISIONS = ['PENDING', 'RENEW', 'NOT_RENEW', 'RENEGOTIATE'] as const;

/** Kiểm tra nhất quán trường gia hạn sau khi gộp thay đổi với bản ghi hiện tại. */
function assertRenewal(r: Record<string, any>) {
  if (r.auto_renewal && !r.renewal_term_months) throw badRequest('RENEWAL_TERM_REQUIRED', 'Auto-renewal needs a renewal term (months)');
  if ((r.auto_renewal || r.renewal_notice_days != null) && !r.expiry_date) throw badRequest('EXPIRY_REQUIRED', 'Auto-renewal / notice period needs an expiry date');
  if (r.max_renewals != null && Number(r.renewal_count ?? 0) > Number(r.max_renewals)) throw unprocessable('RENEWAL_CAP', 'Max renewals is below the renewals already made');
  if (r.renewal_notice_days != null && r.expiry_date && r.effective_date) {
    const deadline = new Date(Date.parse(r.expiry_date) - Number(r.renewal_notice_days) * 86400000).toISOString().slice(0, 10);
    if (deadline < r.effective_date) throw badRequest('NOTICE_BEFORE_EFFECTIVE', 'Notice deadline falls before the effective date');
  }
}

/** Tạo dòng hợp đồng từ dòng TTMS đã APPROVED: cùng NCC, SL ≤ SL TTMS còn chưa ký hợp đồng; giá trị chia theo tỷ lệ SL. */
async function insertContractLines(c: DbClient, p: Principal, contractId: string, vendorId: string, lines: { ttms_line_id: string; quantity: string }[]) {
  const ids = [...new Set(lines.map((l) => l.ttms_line_id))];
  if (ids.length !== lines.length) throw badRequest('DUPLICATE_LINE', 'A TTMS line can appear only once');
  const params = new SqlParams();
  const idsP = params.add(ids);
  const src = await c.query(
    `SELECT tl.*, t.status AS ttms_status, t.is_confidential AS ttms_confidential,
            COALESCE((SELECT SUM(cl.quantity) FROM contract_lines cl JOIN contracts x ON x.id = cl.contract_id
                       WHERE cl.ttms_line_id = tl.id AND x.deleted_at IS NULL AND x.status <> 'CANCELLED'), 0) AS contracted
       FROM ttms_lines tl JOIN ttms t ON t.id = tl.ttms_id
      WHERE tl.id = ANY(${idsP}::uuid[]) AND ${ttmsAccessCond(p, 'ttms.read', 't', params)} FOR UPDATE OF tl`, params.values);
  if (src.rowCount !== ids.length) throw badRequest('INVALID_TTMS_LINE', 'Some TTMS lines do not exist or are not accessible');
  const currencies = new Set(src.rows.map((x) => x.currency));
  if (currencies.size > 1) throw unprocessable('MIXED_CURRENCY', 'All lines of a contract must share one currency');
  let confidential = false;
  for (const l of lines) {
    const s = src.rows.find((x) => x.id === l.ttms_line_id)!;
    if (s.ttms_status !== 'APPROVED') throw unprocessable('TTMS_NOT_APPROVED', 'Only lines of APPROVED TTMS can be contracted');
    if (s.vendor_id !== vendorId) throw unprocessable('VENDOR_MISMATCH', 'TTMS line vendor differs from the contract vendor');
    const ok = await c.query('SELECT ($1::numeric + $2::numeric) <= $3::numeric AS ok, ($3::numeric - $2::numeric) AS avail', [l.quantity, s.contracted, s.quantity]);
    if (!ok.rows[0].ok) throw unprocessable('QTY_EXCEEDS_TTMS', 'Contract quantity exceeds the remaining TTMS quantity', { ttms_line_id: s.id, available: String(ok.rows[0].avail) });
    confidential ||= s.ttms_confidential;
    await c.query(
      `INSERT INTO contract_lines (contract_id, ttms_line_id, quantity, amount_before_vat, vat_amount, total_amount, total_vnd)
       SELECT $1, $2, $3::numeric, abv, vat, abv + vat, ROUND((abv + vat) * $7::numeric, 0)
         FROM (SELECT CASE WHEN $3::numeric = $4::numeric THEN $5::numeric ELSE ROUND($5::numeric * $3::numeric / $4::numeric, 2) END AS abv,
                      CASE WHEN $3::numeric = $4::numeric THEN $6::numeric ELSE ROUND($6::numeric * $3::numeric / $4::numeric, 2) END AS vat) x`,
      [contractId, s.id, l.quantity, s.quantity, s.amount_before_vat, s.vat_amount, s.fx_rate_to_vnd]);
  }
  return { currency: [...currencies][0] as string, fx: src.rows[0].fx_rate_to_vnd as string, confidential };
}

export async function createContract(c: DbClient, p: Principal, input: ContractInput & RenewalInput, ctx: AuditCtx) {
  if (!scopeOf(p, 'contract.create')) throw forbidden('Missing permission contract.create');
  const v = await c.query('SELECT status, code FROM vendors WHERE id = $1', [input.vendor_id]);
  if (!v.rowCount) throw badRequest('INVALID_VENDOR', 'Vendor not found');
  if (!vendorCanTransact(v.rows[0].status)) throw unprocessable('VENDOR_NOT_ACTIVE', `Vendor ${v.rows[0].code} is ${v.rows[0].status}`);
  await assertActiveUser(c, input.owner_id, 'owner_id');
  await assertActiveUser(c, input.renewal_owner_id, 'renewal_owner_id');
  assertRenewal({ ...input, renewal_count: 0 });
  let parent: Record<string, any> | null = null;
  if (input.doc_type === 'APPENDIX') {
    if (!input.parent_contract_id) throw badRequest('PARENT_REQUIRED', 'An appendix needs parent_contract_id');
    const par = await loadContract(c, p, input.parent_contract_id, true);
    if (!par.can_update) throw forbidden('Adding an appendix requires contract.update on the parent contract');
    if (par.doc_type !== 'CONTRACT') throw unprocessable('INVALID_PARENT', 'An appendix must belong to a CONTRACT');
    if (par.vendor_id !== input.vendor_id) throw unprocessable('VENDOR_MISMATCH', 'Appendix vendor must match the contract');
    if (['CANCELLED', 'TERMINATED', 'COMPLETED'].includes(par.status)) throw conflict('PARENT_CLOSED', `Parent contract is ${par.status}`);
    parent = par;
  } else if (input.parent_contract_id) {
    throw badRequest('PARENT_NOT_ALLOWED', 'Only appendices have a parent contract');
  }
  if (input.doc_type !== 'APPENDIX' && !input.lines?.length) throw badRequest('LINES_REQUIRED', 'A contract/PO needs at least one approved TTMS line');
  if (input.effective_date && input.expiry_date && input.expiry_date < input.effective_date) throw badRequest('INVALID_DATES', 'Expiry date must be on or after the effective date');
  const prefix = input.doc_type === 'PO' ? 'PO' : input.doc_type === 'APPENDIX' ? 'PL-HD' : 'HD';
  const code = await nextSeqCode(c, `contract_${input.doc_type}`, prefix);
  const r = await c.query(
    `INSERT INTO contracts (code, doc_type, parent_contract_id, contract_no, title, vendor_id, signed_date, effective_date, expiry_date,
                            currency, fx_rate_to_vnd, payment_terms, owner_id, is_confidential, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) RETURNING id`,
    [code, input.doc_type, input.parent_contract_id ?? null, input.contract_no ?? null, input.title, input.vendor_id, input.signed_date ?? null,
     input.effective_date ?? null, input.expiry_date ?? null, parent?.currency ?? 'VND', parent ? (await c.query('SELECT fx_rate_to_vnd FROM contracts WHERE id = $1', [parent.id])).rows[0].fx_rate_to_vnd : '1',
     input.payment_terms ?? null, input.owner_id ?? null, (input.is_confidential ?? false) || !!parent?.is_confidential, p.id]);
  const id = r.rows[0].id as string;
  const ren = RENEWAL_FIELDS.filter((f) => input[f] !== undefined);
  if (ren.length) {
    await c.query(`UPDATE contracts SET ${ren.map((f, i) => `${f} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...ren.map((f) => input[f])]);
  }
  if (input.lines?.length) {
    const info = await insertContractLines(c, p, id, input.vendor_id, input.lines);
    if (parent && parent.currency !== info.currency) throw unprocessable('MIXED_CURRENCY', 'Appendix currency must match the contract');
    await c.query(`UPDATE contracts SET currency = $2, fx_rate_to_vnd = $3::numeric, is_confidential = is_confidential OR $4 WHERE id = $1`, [id, info.currency, info.fx, info.confidential]);
  }
  await recomputeContractTotals(c, id);
  if (input.vendor_signatory_id) {
    await c.query('UPDATE contracts SET vendor_signatory_id = $2 WHERE id = $1', [id, input.vendor_signatory_id]);
    await recheckContractSignatory(c, id);
  }
  await writeAudit(c, { ...ctx, action: 'contract.created', entity: 'contract', entityId: id, after: { code, ...input } });
  return id;
}

async function recomputeContractTotals(c: DbClient, id: string) {
  await c.query(
    `UPDATE contracts SET value_before_vat = s.abv, vat_amount = s.vat, total_value = s.total, total_vnd = s.vnd
       FROM (SELECT COALESCE(SUM(amount_before_vat),0) AS abv, COALESCE(SUM(vat_amount),0) AS vat, COALESCE(SUM(total_amount),0) AS total,
                    COALESCE(SUM(total_vnd),0) AS vnd FROM contract_lines WHERE contract_id = $1) s
      WHERE contracts.id = $1`, [id]);
}

export async function updateContract(c: DbClient, p: Principal, id: string, input: Partial<ContractInput> & RenewalInput & { version: number }, ctx: AuditCtx) {
  const ct = await loadContract(c, p, id, true);
  if (!ct.can_update) throw forbidden('Missing permission contract.update on this record');
  checkVersion(ct, input.version);
  if (['CANCELLED', 'TERMINATED', 'COMPLETED'].includes(ct.status)) throw conflict('CONTRACT_LOCKED', `Contract is ${ct.status}`);
  if (input.owner_id !== undefined) await assertActiveUser(c, input.owner_id, 'owner_id');
  if (input.renewal_owner_id !== undefined) await assertActiveUser(c, input.renewal_owner_id, 'renewal_owner_id');
  const fields = ['title', 'contract_no', 'signed_date', 'effective_date', 'expiry_date', 'payment_terms', 'owner_id', 'vendor_signatory_id', ...RENEWAL_FIELDS] as const;
  const changes: Record<string, unknown> = {};
  const cur = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
  for (const f of fields) if ((input as any)[f] !== undefined && (input as any)[f] !== cur(ct[f])) changes[f] = (input as any)[f];
  const eff = (changes.effective_date ?? ct.effective_date) as string | null;
  const exp = (changes.expiry_date ?? ct.expiry_date) as string | null;
  if (eff && exp && exp < eff) throw badRequest('INVALID_DATES', 'Expiry date must be on or after the effective date');
  assertRenewal({ ...ct, ...changes });
  if (input.lines) {
    if (ct.status !== 'DRAFT') throw conflict('CONTRACT_LOCKED', 'Contract lines can only change while DRAFT');
    await c.query('DELETE FROM contract_lines WHERE contract_id = $1', [id]);
    if (input.lines.length) {
      const info = await insertContractLines(c, p, id, ct.vendor_id, input.lines);
      await c.query(`UPDATE contracts SET currency = $2, fx_rate_to_vnd = $3::numeric, is_confidential = is_confidential OR $4 WHERE id = $1`, [id, info.currency, info.fx, info.confidential]);
    } else if (ct.doc_type !== 'APPENDIX') throw badRequest('LINES_REQUIRED', 'A contract/PO needs at least one line');
    await recomputeContractTotals(c, id);
    await assertMilestonesWithinTotal(c, id);
  }
  const vals: unknown[] = [id];
  const sets = Object.entries(changes).map(([k, v]) => { vals.push(v); return `${k} = $${vals.length}`; });
  vals.push(p.id);
  sets.push(`updated_by = $${vals.length}`, 'updated_at = now()', 'version = version + 1');
  await c.query(`UPDATE contracts SET ${sets.join(', ')} WHERE id = $1`, vals);
  if ('vendor_signatory_id' in changes || 'signed_date' in changes || input.lines) await recheckContractSignatory(c, id);
  await writeAudit(c, { ...ctx, action: 'contract.updated', entity: 'contract', entityId: id, before: Object.fromEntries(Object.keys(changes).map((k) => [k, ct[k]])), after: { ...changes, lines: input.lines } });
}

export async function contractAction(c: DbClient, p: Principal, id: string, body: { action: 'activate' | 'complete' | 'terminate' | 'cancel' | 'renew'; version: number; reason?: string }, ctx: AuditCtx) {
  const ct = await loadContract(c, p, id, true);
  if (!ct.can_update) throw forbidden('Missing permission contract.update on this record');
  checkVersion(ct, body.version);
  if (body.action === 'renew') return renewContract(c, p, ct, body.reason ?? null, ctx);
  const map: Record<string, [string[], string]> = {
    activate: [['DRAFT'], 'ACTIVE'], complete: [['ACTIVE'], 'COMPLETED'], terminate: [['ACTIVE'], 'TERMINATED'], cancel: [['DRAFT'], 'CANCELLED'],
  };
  const [from, to] = map[body.action];
  if (!from.includes(ct.status)) throw conflict('INVALID_TRANSITION', `Cannot ${body.action} from ${ct.status}`);
  if (body.action === 'activate') {
    const missing = [];
    if (!ct.contract_no) missing.push('contract_no');
    if (!ct.signed_date) missing.push('signed_date');
    if (missing.length) throw unprocessable('CONTRACT_INCOMPLETE', 'Contract number and signed date are required to activate', missing);
  }
  if (['terminate', 'cancel'].includes(body.action) && (!body.reason || body.reason.trim().length < 5)) throw badRequest('REASON_REQUIRED', 'A reason is required');
  if (body.action === 'complete') {
    const open = await c.query(
      `SELECT 1 FROM payments pm JOIN payment_milestones m ON m.id = pm.milestone_id
        WHERE m.contract_id = $1 AND pm.status NOT IN ('PAID','REJECTED','CANCELLED') LIMIT 1`, [id]);
    if (open.rowCount) throw conflict('PAYMENTS_OPEN', 'Close or cancel open payment requests before completing the contract');
  }
  if (body.action === 'cancel') {
    const paid = await c.query(`SELECT 1 FROM payments pm JOIN payment_milestones m ON m.id = pm.milestone_id WHERE m.contract_id = $1 AND pm.status = 'PAID' LIMIT 1`, [id]);
    if (paid.rowCount) throw conflict('CONTRACT_HAS_PAYMENTS', 'A contract with payments cannot be cancelled');
  }
  await c.query(`UPDATE contracts SET status = $2, updated_by = $3, updated_at = now(), version = version + 1 WHERE id = $1`, [id, to, p.id]);
  await writeAudit(c, { ...ctx, action: `contract.${body.action}`, entity: 'contract', entityId: id, before: { status: ct.status }, after: { status: to, reason: body.reason ?? null } });
}

/**
 * Ghi nhận một lần gia hạn: ngày hết hạn mới = ngày hết hạn hiện tại + kỳ gia hạn (tháng).
 * Không tự chạy theo lịch: gia hạn là cam kết, người phụ trách ghi nhận (kể cả hợp đồng tự gia hạn theo điều khoản).
 */
async function renewContract(c: DbClient, p: Principal, ct: Record<string, any>, note: string | null, ctx: AuditCtx) {
  if (ct.status !== 'ACTIVE') throw conflict('INVALID_TRANSITION', `Cannot renew from ${ct.status}`);
  if (ct.doc_type === 'APPENDIX') throw unprocessable('RENEWAL_NOT_APPLICABLE', 'Appendices follow their parent contract');
  if (!ct.expiry_date || !ct.renewal_term_months) throw unprocessable('RENEWAL_TERM_REQUIRED', 'Expiry date and renewal term are required to renew');
  if (ct.max_renewals != null && ct.renewal_count >= ct.max_renewals) throw unprocessable('RENEWAL_CAP', 'Maximum number of renewals reached');
  if (ct.renewal_decision === 'NOT_RENEW') throw conflict('RENEWAL_DECLINED', 'Renewal decision is NOT_RENEW');
  if (!ct.auto_renewal && ct.renewal_decision !== 'RENEW') throw unprocessable('RENEWAL_DECISION_REQUIRED', 'A manual renewal needs the decision RENEW first');
  const r = await c.query(
    `UPDATE contracts SET expiry_date = (expiry_date + make_interval(months => renewal_term_months))::date, renewal_count = renewal_count + 1,
            actual_renewal_date = CURRENT_DATE, renewal_decision = NULL, renewal_decision_note = NULL, planned_renewal_date = NULL,
            updated_by = $2, updated_at = now(), version = version + 1
      WHERE id = $1 RETURNING expiry_date, renewal_count`, [ct.id, p.id]);
  const next = r.rows[0];
  await c.query(
    `INSERT INTO contract_renewals (contract_id, seq, previous_expiry, new_expiry, term_months, is_automatic, note, renewed_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [ct.id, next.renewal_count, ct.expiry_date, next.expiry_date, ct.renewal_term_months, !!ct.auto_renewal, note, p.id]);
  await writeAudit(c, { ...ctx, action: 'contract.renewed', entity: 'contract', entityId: ct.id,
    before: { expiry_date: ct.expiry_date, renewal_count: ct.renewal_count, renewal_decision: ct.renewal_decision },
    after: { expiry_date: next.expiry_date, renewal_count: next.renewal_count, automatic: !!ct.auto_renewal, note } });
}

// ---------------- Quyền xem theo hồ sơ ----------------
export interface GrantInput {
  access_level: 1 | 2 | 3; show_price?: boolean; can_view?: boolean; can_print?: boolean; can_download?: boolean; can_share?: boolean;
  appendix_ids?: string[]; expires_at?: string | null;
}

export async function grantContractAccess(c: DbClient, p: Principal, id: string, userId: string, g: GrantInput, ctx: AuditCtx) {
  const ct = await loadContract(c, p, id, true);
  if (!ct.can_grant) throw forbidden('Missing permission contract.grant on this record');
  if (g.show_price && !ct.can_view_price) throw forbidden('You cannot share prices you are not allowed to see', 'PRICE_SHARE_NOT_ALLOWED');
  await assertActiveUser(c, userId, 'user_id');
  if (userId === p.id) throw badRequest('SELF_GRANT', 'Cannot grant access to yourself');
  const appendixIds = g.appendix_ids ?? [];
  if (g.access_level === 3) {
    if (!appendixIds.length) throw badRequest('APPENDIX_REQUIRED', 'Level 3 access needs at least one appendix');
    const ok = await c.query(`SELECT count(*)::int AS n FROM contracts WHERE id = ANY($1::uuid[]) AND parent_contract_id = $2 AND doc_type = 'APPENDIX' AND deleted_at IS NULL`, [appendixIds, id]);
    if (ok.rows[0].n !== appendixIds.length) throw badRequest('INVALID_APPENDIX', 'All appendices must belong to this contract');
  } else if (appendixIds.length) throw badRequest('APPENDIX_NOT_ALLOWED', 'appendix_ids only apply to Level 3');
  const before = await c.query('SELECT * FROM contract_access_grants WHERE contract_id = $1 AND user_id = $2', [id, userId]);
  await c.query(
    `INSERT INTO contract_access_grants (contract_id, user_id, access_level, show_price, can_view, can_print, can_download, can_share, appendix_ids, expires_at, granted_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::uuid[],$10,$11)
     ON CONFLICT (contract_id, user_id) DO UPDATE SET access_level = EXCLUDED.access_level, show_price = EXCLUDED.show_price, can_view = EXCLUDED.can_view,
       can_print = EXCLUDED.can_print, can_download = EXCLUDED.can_download, can_share = EXCLUDED.can_share, appendix_ids = EXCLUDED.appendix_ids,
       expires_at = EXCLUDED.expires_at, granted_by = EXCLUDED.granted_by, revoked_at = NULL, created_at = now()`,
    [id, userId, g.access_level, g.show_price ?? false, g.can_view ?? true, g.can_print ?? false, g.can_download ?? false, g.can_share ?? false,
     appendixIds, g.expires_at ?? null, p.id]);
  await writeAudit(c, { ...ctx, action: 'contract.access_granted', entity: 'contract', entityId: id, before: before.rows[0] ?? null, after: { user_id: userId, ...g } });
}

export async function revokeContractAccess(c: DbClient, p: Principal, id: string, userId: string, ctx: AuditCtx) {
  const ct = await loadContract(c, p, id, true);
  if (!ct.can_grant) throw forbidden('Missing permission contract.grant on this record');
  const r = await c.query('UPDATE contract_access_grants SET revoked_at = now() WHERE contract_id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id', [id, userId]);
  if (!r.rowCount) throw notFound('Grant');
  await writeAudit(c, { ...ctx, action: 'contract.access_revoked', entity: 'contract', entityId: id, before: { user_id: userId } });
}

export async function requestContractAccess(c: DbClient, p: Principal, body: { contract_code: string; access_level: 1 | 2 | 3; reason: string }, ctx: AuditCtx) {
  const r = await c.query(`SELECT id FROM contracts WHERE code = $1 AND deleted_at IS NULL`, [body.contract_code]);
  // Không lộ sự tồn tại: mã sai vẫn trả về thành công nhưng không tạo yêu cầu.
  if (!r.rowCount) return null;
  const dup = await c.query(`SELECT 1 FROM contract_access_requests WHERE contract_id = $1 AND requester_id = $2 AND status = 'PENDING'`, [r.rows[0].id, p.id]);
  if (dup.rowCount) return null;
  const ins = await c.query(
    `INSERT INTO contract_access_requests (contract_id, requester_id, access_level, reason) VALUES ($1,$2,$3,$4) RETURNING id`,
    [r.rows[0].id, p.id, body.access_level, body.reason]);
  await writeAudit(c, { ...ctx, action: 'contract.access_requested', entity: 'contract', entityId: r.rows[0].id, after: { access_level: body.access_level, reason: body.reason } });
  return ins.rows[0].id as string;
}

export async function decideAccessRequest(c: DbClient, p: Principal, id: string, requestId: string, body: { decision: 'approve' | 'reject'; note?: string; grant?: GrantInput }, ctx: AuditCtx) {
  const ct = await loadContract(c, p, id, true);
  if (!ct.can_grant) throw forbidden('Missing permission contract.grant on this record');
  const r = await c.query(`SELECT * FROM contract_access_requests WHERE id = $1 AND contract_id = $2 FOR UPDATE`, [requestId, id]);
  if (!r.rowCount) throw notFound('Access request');
  const req = r.rows[0];
  if (req.status !== 'PENDING') throw conflict('REQUEST_DECIDED', 'This request was already decided');
  if (body.decision === 'approve') {
    await grantContractAccess(c, p, id, req.requester_id, body.grant ?? { access_level: req.access_level }, ctx);
  } else if (!body.note || body.note.trim().length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required to reject');
  await c.query(`UPDATE contract_access_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1`,
    [requestId, body.decision === 'approve' ? 'APPROVED' : 'REJECTED', p.id, body.note ?? null]);
  await writeAudit(c, { ...ctx, action: `contract.access_request_${body.decision}d`, entity: 'contract', entityId: id, after: { request_id: requestId, note: body.note ?? null } });
}

// ---------------- Payment Milestone ----------------
export interface MilestoneInput {
  description: string; payment_condition?: string | null; planned_percentage?: string | null; planned_amount_before_vat: string;
  vat_amount?: string; planned_date?: string | null; required_documents?: string | null; acceptance_ref?: string | null; owner_id?: string | null;
  trigger_type?: string; due_basis?: string; due_days?: number; invoice_date?: string | null; documents_complete_date?: string | null; go_live_date?: string | null;
}

export const TRIGGER_TYPES = ['ADVANCE', 'MILESTONE', 'DELIVERY', 'ACCEPTANCE', 'GO_LIVE', 'SUBSCRIPTION', 'PERIODIC', 'WARRANTY', 'RETENTION', 'FINAL'] as const;
export const DUE_BASES = ['FIXED_DATE', 'ACCEPTANCE', 'INVOICE', 'DOCUMENTS_COMPLETE', 'GO_LIVE', 'DELIVERY'] as const;
const SCHEDULE_FIELDS = ['trigger_type', 'due_basis', 'due_days', 'invoice_date', 'documents_complete_date', 'go_live_date'] as const;

/** Ghi các trường lịch theo sự kiện có mặt trong input (cho phép đặt null với ngày). */
async function applySchedule(c: DbClient, milestoneId: string, input: Partial<MilestoneInput>) {
  const f = SCHEDULE_FIELDS.filter((k) => input[k] !== undefined);
  if (f.length) await c.query(`UPDATE payment_milestones SET ${f.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [milestoneId, ...f.map((k) => input[k])]);
  const m = (await c.query('SELECT due_basis, planned_date FROM payment_milestones WHERE id = $1', [milestoneId])).rows[0];
  if (m.due_basis === 'FIXED_DATE' && !m.planned_date) throw badRequest('PLANNED_DATE_REQUIRED', 'A fixed-date milestone needs a planned date');
}

async function assertMilestonesWithinTotal(c: DbClient, contractId: string) {
  const r = await c.query(
    `SELECT ct.total_value, COALESCE(SUM(m.planned_total) FILTER (WHERE NOT m.is_cancelled), 0) AS planned
       FROM contracts ct LEFT JOIN payment_milestones m ON m.contract_id = ct.id WHERE ct.id = $1 GROUP BY ct.total_value`, [contractId]);
  const x = r.rows[0];
  const ok = await c.query('SELECT $1::numeric <= $2::numeric AS ok', [x.planned, x.total_value]);
  if (!ok.rows[0].ok) throw unprocessable('MILESTONES_EXCEED_CONTRACT', 'Total of payment milestones exceeds the contract value', { contract_total: x.total_value, milestones_total: x.planned });
}

export async function addMilestone(c: DbClient, p: Principal, contractId: string, input: MilestoneInput, ctx: AuditCtx) {
  const ct = await loadContract(c, p, contractId, true);
  if (!ct.can_update || !ct.can_view_price) throw forbidden('Managing payment milestones requires contract.update and contract.view_value');
  if (['CANCELLED', 'TERMINATED', 'COMPLETED'].includes(ct.status)) throw conflict('CONTRACT_LOCKED', `Contract is ${ct.status}`);
  await assertActiveUser(c, input.owner_id, 'owner_id');
  const seq = (await c.query('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM payment_milestones WHERE contract_id = $1', [contractId])).rows[0].n;
  const code = await nextSeqCode(c, 'pay_milestone', 'PAY');
  const r = await c.query(
    `INSERT INTO payment_milestones (code, contract_id, seq, description, payment_condition, planned_percentage, planned_amount_before_vat, vat_amount,
                                     planned_total, planned_total_vnd, planned_date, required_documents, acceptance_ref, owner_id, created_by)
     SELECT $1,$2,$3,$4,$5,$6::numeric,$7::numeric,$8::numeric, $7::numeric + $8::numeric, ROUND(($7::numeric + $8::numeric) * ct.fx_rate_to_vnd, 0),
            $9,$10,$11,$12,$13 FROM contracts ct WHERE ct.id = $2 RETURNING id`,
    [code, contractId, seq, input.description, input.payment_condition ?? null, input.planned_percentage ?? null, input.planned_amount_before_vat,
     input.vat_amount ?? '0', input.planned_date ?? null, input.required_documents ?? null, input.acceptance_ref ?? null, input.owner_id ?? null, p.id]);
  await assertMilestonesWithinTotal(c, contractId);
  await applySchedule(c, r.rows[0].id, input);
  await writeAudit(c, { ...ctx, action: 'contract.milestone_added', entity: 'contract', entityId: contractId, after: { milestone_id: r.rows[0].id, code, ...input } });
  return r.rows[0].id as string;
}

async function loadMilestone(c: DbClient, p: Principal, milestoneId: string, forUpdate = false) {
  const m = await c.query(`SELECT * FROM payment_milestones WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`, [milestoneId]);
  if (!m.rowCount) throw notFound('Payment milestone');
  const ct = await loadContract(c, p, m.rows[0].contract_id, forUpdate);
  return { m: m.rows[0], ct };
}

export async function updateMilestone(c: DbClient, p: Principal, milestoneId: string, input: Partial<MilestoneInput> & { version: number; is_on_hold?: boolean; is_cancelled?: boolean; reason?: string }, ctx: AuditCtx) {
  const { m, ct } = await loadMilestone(c, p, milestoneId, true);
  if (!ct.can_update || !ct.can_view_price) throw forbidden('Managing payment milestones requires contract.update and contract.view_value');
  checkVersion(m, input.version);
  if (m.is_cancelled) throw conflict('MILESTONE_CANCELLED', 'Milestone is cancelled');
  if ((input.is_cancelled || input.is_on_hold !== undefined) && (!input.reason || input.reason.trim().length < 5)) throw badRequest('REASON_REQUIRED', 'A reason is required');
  if (input.is_cancelled) {
    const used = await c.query(`SELECT 1 FROM payments WHERE milestone_id = $1 AND status NOT IN ('REJECTED','CANCELLED') LIMIT 1`, [milestoneId]);
    if (used.rowCount) throw conflict('MILESTONE_HAS_PAYMENTS', 'Cancel or reject its payment requests first');
  }
  if (input.owner_id !== undefined) await assertActiveUser(c, input.owner_id, 'owner_id');
  await c.query(
    `UPDATE payment_milestones SET description = COALESCE($2, description), payment_condition = COALESCE($3, payment_condition),
            planned_percentage = COALESCE($4::numeric, planned_percentage), planned_amount_before_vat = COALESCE($5::numeric, planned_amount_before_vat),
            vat_amount = COALESCE($6::numeric, vat_amount), planned_date = COALESCE($7::date, planned_date),
            required_documents = COALESCE($8, required_documents), acceptance_ref = COALESCE($9, acceptance_ref),
            owner_id = CASE WHEN $10::boolean THEN $11::uuid ELSE owner_id END,
            is_on_hold = COALESCE($12, is_on_hold), is_cancelled = COALESCE($13, is_cancelled), updated_at = now(), version = version + 1
      WHERE id = $1`,
    [milestoneId, input.description ?? null, input.payment_condition ?? null, input.planned_percentage ?? null, input.planned_amount_before_vat ?? null,
     input.vat_amount ?? null, input.planned_date ?? null, input.required_documents ?? null, input.acceptance_ref ?? null,
     input.owner_id !== undefined, input.owner_id ?? null, input.is_on_hold ?? null, input.is_cancelled ?? null]);
  await applySchedule(c, milestoneId, input);
  await c.query(`UPDATE payment_milestones m SET planned_total = m.planned_amount_before_vat + m.vat_amount,
                   planned_total_vnd = ROUND((m.planned_amount_before_vat + m.vat_amount) * ct.fx_rate_to_vnd, 0)
                   FROM contracts ct WHERE ct.id = m.contract_id AND m.id = $1`, [milestoneId]);
  await assertMilestonesWithinTotal(c, m.contract_id);
  // Không cho kế hoạch thấp hơn số đã thanh toán
  const paid = await c.query(
    `SELECT m.planned_total, COALESCE(SUM(CASE WHEN p.payment_type = 'REFUND' THEN -p.amount ELSE p.amount END) FILTER (WHERE p.status = 'PAID'), 0) AS paid
       FROM payment_milestones m LEFT JOIN payments p ON p.milestone_id = m.id WHERE m.id = $1 GROUP BY m.planned_total`, [milestoneId]);
  const chk = await c.query('SELECT $1::numeric >= $2::numeric AS ok', [paid.rows[0].planned_total, paid.rows[0].paid]);
  if (!chk.rows[0].ok && !input.is_cancelled) throw unprocessable('BELOW_PAID', 'Planned amount cannot be lower than the amount already paid');
  await writeAudit(c, { ...ctx, action: 'contract.milestone_updated', entity: 'contract', entityId: m.contract_id, before: m, after: { milestone_id: milestoneId, ...input } });
}

// ---------------- Thanh toán ----------------
export async function requestPayment(c: DbClient, p: Principal, milestoneId: string, input: { payment_type: string; request_date: string; amount: string; invoice_no?: string | null; notes?: string | null; variance_reason?: string | null }, ctx: AuditCtx) {
  const { m, ct } = await loadMilestone(c, p, milestoneId, true);
  if (!ct.can_request_payment || !ct.can_view_price) throw forbidden('Missing permission payment.request on this contract');
  if (ct.status !== 'ACTIVE') throw conflict('CONTRACT_NOT_ACTIVE', 'Payments can only be requested on ACTIVE contracts');
  if (m.is_cancelled) throw conflict('MILESTONE_CANCELLED', 'Milestone is cancelled');
  if (m.is_on_hold) throw conflict('MILESTONE_ON_HOLD', 'Milestone is on hold');
  // Chặn thanh toán khi mốc chưa nghiệm thu: PARTIAL / FINAL / RETENTION cần biên bản nghiệm thu ĐÃ CHẤP NHẬN gắn đúng mốc này.
  // Biên bản chung của cả hợp đồng (không gắn mốc) chỉ mở khoá mốc thanh toán cuối FINAL. ADVANCE / REFUND / ADJUSTMENT không cần.
  // Cài đặt payment.require_acceptance chỉ đổi được qua đề xuất Maker-Checker (master /control-settings), có audit.
  if (['PARTIAL', 'FINAL', 'RETENTION'].includes(input.payment_type) && (await getSetting<boolean>(c, 'payment.require_acceptance', true))) {
    const acc = await c.query(
      `SELECT 1 FROM acceptances WHERE contract_id = $1 AND status = 'ACCEPTED' AND (milestone_id = $2 OR (milestone_id IS NULL AND $3::boolean)) LIMIT 1`,
      [ct.id, milestoneId, input.payment_type === 'FINAL']);
    if (!acc.rowCount) throw unprocessable('ACCEPTANCE_REQUIRED', 'This milestone has no accepted acceptance record; payment cannot be requested yet');
  }
  // Kiểm soát vượt kế hoạch: tổng ròng (yêu cầu còn hiệu lực + yêu cầu mới) ≤ giá trị mốc, trừ ADJUSTMENT có lý do
  const net = await c.query(
    `SELECT COALESCE(SUM(CASE WHEN payment_type = 'REFUND' THEN -amount ELSE amount END), 0) AS net
       FROM payments WHERE milestone_id = $1 AND status NOT IN ('REJECTED','CANCELLED')`, [milestoneId]);
  const sign = input.payment_type === 'REFUND' ? '-' : '';
  const over = await c.query(`SELECT ($1::numeric + ${sign}$2::numeric) > $3::numeric AS over, ($1::numeric + ${sign}$2::numeric) < 0 AS negative`, [net.rows[0].net, input.amount, m.planned_total]);
  if (over.rows[0].negative) throw unprocessable('REFUND_EXCEEDS_PAID', 'Refund exceeds the net amount of this milestone');
  if (over.rows[0].over) {
    if (input.payment_type !== 'ADJUSTMENT' || !input.variance_reason || input.variance_reason.trim().length < 5) {
      throw unprocessable('MILESTONE_EXCEEDED', 'Requested amount exceeds the planned milestone amount (use ADJUSTMENT with a variance reason)');
    }
  }
  const code = await nextSeqCode(c, 'payment', 'PMT');
  const r = await c.query(
    `INSERT INTO payments (code, milestone_id, payment_type, request_date, amount, currency, fx_rate_to_vnd, amount_vnd, invoice_no, notes, variance_reason, requested_by)
     SELECT $1, $2, $3, $4, $5::numeric, ct.currency, ct.fx_rate_to_vnd, ROUND($5::numeric * ct.fx_rate_to_vnd, 0), $6, $7, $8, $9
       FROM contracts ct WHERE ct.id = $10 RETURNING id`,
    [code, milestoneId, input.payment_type, input.request_date, input.amount, input.invoice_no ?? null, input.notes ?? null, input.variance_reason ?? null, p.id, ct.id]);
  await writeAudit(c, { ...ctx, action: 'payment.requested', entity: 'payment', entityId: r.rows[0].id, after: { code, milestone_id: milestoneId, ...input } });
  return r.rows[0].id as string;
}

const PAYMENT_FLOW: Record<PaymentAction, { from: string[]; to: string }> = {
  submit_review: { from: ['REQUESTED'], to: 'UNDER_REVIEW' },
  approve: { from: ['UNDER_REVIEW'], to: 'APPROVED' },
  submit_to_finance: { from: ['APPROVED'], to: 'SUBMITTED_TO_FINANCE' },
  mark_paid: { from: ['SUBMITTED_TO_FINANCE'], to: 'PAID' },
  hold: { from: ['REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'SUBMITTED_TO_FINANCE'], to: 'ON_HOLD' },
  resume: { from: ['ON_HOLD'], to: 'REQUESTED' },
  reject: { from: ['UNDER_REVIEW', 'APPROVED', 'SUBMITTED_TO_FINANCE'], to: 'REJECTED' },
  cancel: { from: ['REQUESTED', 'UNDER_REVIEW', 'ON_HOLD'], to: 'CANCELLED' },
};

export async function paymentAction(c: DbClient, p: Principal, paymentId: string, body: {
  action: PaymentAction; version: number; comment?: string; actual_date?: string; payment_ref?: string; evidence_document_id?: string; invoice_no?: string;
}, ctx: AuditCtx) {
  const pr = await c.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [paymentId]);
  if (!pr.rowCount) throw notFound('Payment');
  const pm = pr.rows[0];
  const { ct } = await loadMilestone(c, p, pm.milestone_id);
  if (!ct.can_read_payments || !ct.can_view_price) throw notFound('Payment');
  checkVersion(pm, body.version);
  const flow = PAYMENT_FLOW[body.action];
  if (!flow.from.includes(pm.status)) throw conflict('INVALID_TRANSITION', `Cannot ${body.action} from ${pm.status}`);
  const comment = body.comment?.trim() || null;
  const sets: string[] = [];
  const vals: unknown[] = [paymentId, flow.to];
  switch (body.action) {
    case 'approve':
    case 'reject':
      if (!ct.can_request_payment || !['all', 'team', 'department'].includes(scopeOf(p, 'payment.request') ?? '')) {
        if (!ct.can_confirm_payment) throw forbidden('Reviewing payments requires payment.request (team/all) or payment.confirm');
      }
      if (pm.requested_by === p.id) throw forbidden('Maker-checker: the requester cannot approve/reject their own payment', 'MAKER_CHECKER');
      if (body.action === 'reject' && (!comment || comment.length < 3)) throw badRequest('COMMENT_REQUIRED', 'A reason is required');
      break;
    case 'mark_paid': {
      if (!ct.can_confirm_payment) throw forbidden('Missing permission payment.confirm');
      if (pm.requested_by === p.id) throw forbidden('Maker-checker: the requester cannot confirm their own payment', 'MAKER_CHECKER');
      const missing = [];
      if (!body.actual_date) missing.push('actual_date');
      if (!body.payment_ref) missing.push('payment_ref');
      if (!body.evidence_document_id) missing.push('evidence_document_id');
      if (missing.length) throw unprocessable('PAYMENT_EVIDENCE_REQUIRED', 'Actual date, payment reference and evidence document are required', missing);
      const doc = await c.query(`SELECT 1 FROM documents WHERE id = $1 AND entity = 'payment' AND entity_id = $2 AND deleted_at IS NULL`, [body.evidence_document_id, paymentId]);
      if (!doc.rowCount) throw unprocessable('INVALID_EVIDENCE', 'Evidence document must be uploaded to this payment');
      vals.push(body.actual_date); sets.push(`actual_date = $${vals.length}`);
      vals.push(body.payment_ref); sets.push(`payment_ref = $${vals.length}`);
      vals.push(body.evidence_document_id); sets.push(`evidence_document_id = $${vals.length}`);
      if (body.invoice_no) { vals.push(body.invoice_no); sets.push(`invoice_no = $${vals.length}`); }
      vals.push(p.id); sets.push(`confirmed_by = $${vals.length}`, 'confirmed_at = now()');
      // Không vượt giá trị hợp đồng (tổng ròng đã PAID)
      const tot = await c.query(
        `SELECT ct.total_value, COALESCE(SUM(CASE WHEN x.payment_type = 'REFUND' THEN -x.amount ELSE x.amount END) FILTER (WHERE x.status = 'PAID' OR x.id = $2), 0) AS paid
           FROM contracts ct JOIN payment_milestones m ON m.contract_id = ct.id LEFT JOIN payments x ON x.milestone_id = m.id
          WHERE ct.id = $1 GROUP BY ct.total_value`, [ct.id, paymentId]);
      const chk = await c.query('SELECT $1::numeric > $2::numeric AS over', [tot.rows[0].paid, tot.rows[0].total_value]);
      if (chk.rows[0].over && pm.payment_type !== 'ADJUSTMENT') throw unprocessable('CONTRACT_EXCEEDED', 'Total paid would exceed the contract value');
      break;
    }
    case 'cancel':
      if (pm.requested_by !== p.id && !ct.can_update) throw forbidden('Only the requester or contract managers can cancel');
      if (!comment || comment.length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required');
      break;
    case 'hold':
      if (!comment || comment.length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required');
      if (!ct.can_request_payment && !ct.can_confirm_payment) throw forbidden('Missing payment permission');
      break;
    default:
      if (!ct.can_request_payment) throw forbidden('Missing permission payment.request on this contract');
      break;
  }
  if (comment) { vals.push(comment); sets.push(`notes = COALESCE(notes || E'\\n', '') || $${vals.length}`); }
  await c.query(`UPDATE payments SET status = $2, updated_at = now(), version = version + 1 ${sets.length ? ', ' + sets.join(', ') : ''} WHERE id = $1`, vals);
  await writeAudit(c, { ...ctx, action: `payment.${body.action}`, entity: 'payment', entityId: paymentId, before: { status: pm.status }, after: { status: flow.to, comment, actual_date: body.actual_date, payment_ref: body.payment_ref, evidence_document_id: body.evidence_document_id } });
}

// ---------------- Chi tiết + số liệu ----------------
const monthOf = (d: string) => d.slice(0, 7);

/** Trạng thái và số liệu từng mốc: đã trả ròng, còn lại, chênh lệch, số ngày trễ, trạng thái suy diễn. */
export function milestoneFigures(m: Record<string, any>, payments: Record<string, any>[], today: string) {
  const mine = payments.filter((x) => x.milestone_id === m.id);
  const paidRows = mine.filter((x) => x.status === 'PAID');
  const paid = paidRows.reduce((a, x) => a + (x.payment_type === 'REFUND' ? -toCents(x.amount) : toCents(x.amount)), 0n);
  const planned = toCents(m.planned_total);
  const outstanding = planned - paid;
  const lastPaid = paidRows.map((x) => x.actual_date as string).sort().at(-1) ?? null;
  // Ngày đến hạn: theo sự kiện (căn cứ + N ngày) nếu có; đợt theo sự kiện chưa xảy ra thì chưa đến hạn (planned_date chỉ là dự kiến).
  const eventBased = !!m.due_basis && m.due_basis !== 'FIXED_DATE';
  const due: string | null = eventBased ? (m.due_date ?? null) : (m.due_date ?? m.planned_date ?? null);
  let status: string;
  if (m.is_cancelled) status = 'CANCELLED';
  else if (m.is_on_hold) status = 'ON_HOLD';
  else if (planned > 0n && paid >= planned) status = 'PAID';
  else if (paid > 0n) status = due && due < today ? 'OVERDUE' : 'PARTIALLY_PAID';
  else if (due && due < today) status = 'OVERDUE';
  else if (eventBased && !due) status = 'AWAITING_TRIGGER';
  else status = 'NOT_DUE';
  const endDate = status === 'PAID' ? lastPaid : today;
  const delay = due && endDate && endDate > due ? Math.round((Date.parse(endDate) - Date.parse(due)) / 86400000) : 0;
  return {
    paid_to_date: fromCents(paid), outstanding: fromCents(m.is_cancelled ? 0n : outstanding), variance: fromCents(paid - planned), delay_days: delay,
    derived_status: status, last_paid_date: lastPaid, due_date: due, forecast_date: due ?? m.planned_date ?? null,
  };
}

export async function contractDetail(c: DbClient, p: Principal, id: string) {
  const ct = await loadContract(c, p, id);
  const today = new Date().toISOString().slice(0, 10);
  const price = !!ct.can_view_price;
  const full = ct.role_read || ct.grant_level === 1;
  const renewals = (await c.query(`SELECT r.seq, r.previous_expiry, r.new_expiry, r.term_months, r.is_automatic, r.note, r.renewed_at, u.full_name AS renewed_by_name
      FROM contract_renewals r JOIN users u ON u.id = r.renewed_by WHERE r.contract_id = $1 ORDER BY r.seq`, [id])).rows;
  const [lines, milestones, payments, appendices, docs, grants, requests] = await Promise.all([
    full ? c.query(`SELECT cl.id, cl.ttms_line_id, t.code AS ttms_code, li.item_name, li.uom, pr.code AS pr_code, cl.quantity, cl.amount_before_vat,
                           cl.vat_amount, cl.total_amount, cl.total_vnd
                      FROM contract_lines cl JOIN ttms_lines tl ON tl.id = cl.ttms_line_id JOIN ttms t ON t.id = tl.ttms_id
                      JOIN pr_line_items li ON li.id = tl.pr_line_id JOIN purchase_requests pr ON pr.id = li.pr_id
                     WHERE cl.contract_id = $1 ORDER BY pr.code, li.line_no`, [id]) : Promise.resolve({ rows: [] as any[] }),
    c.query(`SELECT m.*, u.full_name AS owner_name, s.basis_date, s.due_date FROM payment_milestones m LEFT JOIN users u ON u.id = m.owner_id
               JOIN payment_milestone_schedule s ON s.milestone_id = m.id WHERE m.contract_id = $1 ORDER BY m.seq`, [id]),
    ct.can_read_payments && price
      ? c.query(`SELECT pm.*, ru.full_name AS requested_by_name, cu.full_name AS confirmed_by_name FROM payments pm
                   JOIN payment_milestones m ON m.id = pm.milestone_id JOIN users ru ON ru.id = pm.requested_by LEFT JOIN users cu ON cu.id = pm.confirmed_by
                  WHERE m.contract_id = $1 ORDER BY pm.request_date, pm.code`, [id])
      : Promise.resolve({ rows: [] as any[] }),
    (async () => {
      const params = new SqlParams();
      const idP = params.add(id);
      return c.query(`SELECT ct.id, ct.code, ct.title, ct.status, ct.total_value FROM contracts ct
                       WHERE ct.parent_contract_id = ${idP} AND ct.deleted_at IS NULL AND ${contractReadCond(p, 'ct', params)} ORDER BY ct.code`, params.values);
    })(),
    c.query(`SELECT d.id, d.doc_kind, d.filename, d.mime_type, d.size_bytes, d.sha256, d.uploaded_at, u.full_name AS uploaded_by_name
               FROM documents d JOIN users u ON u.id = d.uploaded_by WHERE d.entity = 'contract' AND d.entity_id = $1 AND d.deleted_at IS NULL ORDER BY d.uploaded_at`, [id]),
    ct.can_grant
      ? c.query(`SELECT g.user_id, u.full_name, g.access_level, g.show_price, g.can_view, g.can_print, g.can_download, g.can_share, g.appendix_ids,
                        g.expires_at, g.revoked_at, g.created_at FROM contract_access_grants g JOIN users u ON u.id = g.user_id WHERE g.contract_id = $1 ORDER BY g.created_at`, [id])
      : Promise.resolve({ rows: [] as any[] }),
    ct.can_grant
      ? c.query(`SELECT r.id, r.requester_id, u.full_name AS requester_name, r.access_level, r.reason, r.status, r.created_at
                   FROM contract_access_requests r JOIN users u ON u.id = r.requester_id WHERE r.contract_id = $1 ORDER BY r.created_at DESC`, [id])
      : Promise.resolve({ rows: [] as any[] }),
  ]);
  const ms = milestones.rows.map((m) => {
    const f = milestoneFigures(m, payments.rows, today);
    const base = { ...m, ...f };
    if (!price) for (const k of ['planned_amount_before_vat', 'vat_amount', 'planned_total', 'planned_total_vnd', 'planned_percentage', 'paid_to_date', 'outstanding', 'variance']) base[k] = null;
    return base;
  });
  let summary: Record<string, unknown> | null = null;
  if (price) {
    const live = ms.filter((m) => !m.is_cancelled);
    const sum = (k: string) => live.reduce((a, m) => a + toCents(m[k]), 0n);
    const forecast = new Map<string, bigint>();
    for (const m of live) {
      const out = toCents(m.outstanding);
      if (out <= 0n) continue;
      const month = !m.forecast_date || m.forecast_date < today ? monthOf(today) : monthOf(m.forecast_date);
      forecast.set(month, (forecast.get(month) ?? 0n) + out);
    }
    const total = toCents(ct.total_value);
    summary = {
      contract_total: fromCents(total),
      milestones_planned_total: fromCents(sum('planned_total')),
      paid_to_date: fromCents(sum('paid_to_date')),
      outstanding: fromCents(total - sum('paid_to_date')),
      unscheduled: fromCents(total - sum('planned_total')),
      overdue_milestones: ms.filter((m) => m.derived_status === 'OVERDUE').length,
      cash_flow_forecast: [...forecast.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, amount]) => ({ month, amount: fromCents(amount) })),
    };
  }
  return {
    ...maskContract(ct),
    lines: price ? lines.rows : lines.rows.map((l) => ({ ...l, amount_before_vat: null, vat_amount: null, total_amount: null, total_vnd: null })),
    milestones: ms,
    payments: payments.rows,
    appendices: appendices.rows.map((a) => ({ ...a, total_value: price ? a.total_value : null })),
    documents: ct.can_download || ct.role_read ? docs.rows : docs.rows.map((d) => ({ id: d.id, doc_kind: d.doc_kind, filename: d.filename, downloadable: false })),
    grants: grants.rows,
    access_requests: requests.rows,
    renewals,
    summary,
  };
}
