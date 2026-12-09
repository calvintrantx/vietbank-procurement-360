import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { loadPrincipal, prAccessCond, scopeOf, SqlParams, ttmsAccessCond, ttmsScopeCond, type Principal } from '../../core/rbac/policy.js';
import { writeAudit } from '../../core/audit.js';
import { fxRateOf, getSetting, nextSeqCode } from '../../core/codes.js';
import type { AuditCtx } from '../pr/service.js';
import { buildCommitteeSteps, nextAfterApproval, selectTtmsMatrixSteps } from './approval.js';
import type { MatrixRow } from '../pr/approval.js';
import { notifyPendingApproval, notifyTtmsApproved, notifyTtmsReturned } from '../notifications/hooks.js';
import { vendorCanTransact } from '../vendors/status.js';

export const TTMS_STATUSES = ['DRAFT', 'INTERNAL_REVIEW', 'RETURNED', 'INTERNAL_APPROVED', 'COMMITTEE_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export const DECISIONS = ['approve', 'reject', 'return', 'request_revision'] as const;
export type Decision = (typeof DECISIONS)[number];
const EDITABLE = ['DRAFT', 'RETURNED'];
const ACTIVE = `('DRAFT','INTERNAL_REVIEW','RETURNED','INTERNAL_APPROVED','COMMITTEE_REVIEW','APPROVED')`;

export const TTMS_SELECT = `
  t.id, t.code, t.title, t.description, t.status, t.total_vnd, t.doc_version, t.locked_at, t.final_document_id, t.is_confidential,
  t.committee_required, t.prepared_by, pu.full_name AS prepared_by_name, t.submitted_at, t.internal_approved_at, t.approved_at,
  t.cancel_reason, t.version, t.created_at, t.updated_at`;
export const TTMS_JOINS = `FROM ttms t JOIN users pu ON pu.id = t.prepared_by`;

export async function loadTtms(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(
    `SELECT ${TTMS_SELECT},
            ${ttmsScopeCond(p, 'ttms.update', 't', params)} AS can_update
       ${TTMS_JOINS}
      WHERE t.id = ${idP} AND ${ttmsAccessCond(p, 'ttms.read', 't', params)} ${forUpdate ? 'FOR UPDATE OF t' : ''}`, params.values);
  if (!r.rowCount) throw notFound('TTMS');
  return r.rows[0];
}

export interface TtmsLineInput {
  /** Một trong hai: pr_line_id (dòng hàng có đơn giá) hoặc pr_id (gói trọn gói, không có đơn giá từng hạng mục: lấy theo ngân sách PR). */
  pr_line_id?: string; pr_id?: string; vendor_id: string; quantity: string; unit_price: string; currency?: string; vat_rate?: string; notes?: string | null;
}

/**
 * PR / PR con dạng gói (thiết bị hạ tầng, dịch vụ tư vấn, dự án) không có đơn giá từng hạng mục:
 * dùng đúng một dòng "gói" (SL 1) có giá trị bằng ngân sách của PR. Tạo dòng này nếu PR chưa có dòng nào.
 */
async function packageLineOf(c: DbClient, p: Principal, prId: string, ctx: AuditCtx): Promise<string> {
  const params = new SqlParams();
  const idP = params.add(prId);
  const pr = await c.query(
    `SELECT pr.id, pr.status, pr.category_id, pr.budget_amount, pr.budget_amount_vnd,
            (SELECT pt.pricing_mode FROM package_types pt WHERE pt.code = pr.package_type) AS pricing_mode
       FROM purchase_requests pr
      WHERE pr.id = ${idP} AND pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', params)} FOR UPDATE OF pr`, params.values);
  if (!pr.rowCount) throw badRequest('INVALID_PR_LINE', 'Some PR lines do not exist or are not accessible');
  if (pr.rows[0].pricing_mode === 'ITEMIZED') throw conflict('PACKAGE_REQUIRES_ITEMS', 'This PR is an itemised package (unit price per item): select its item lines (pr_line_id)');
  const lines = await c.query('SELECT id, quantity FROM pr_line_items WHERE pr_id = $1 AND deleted_at IS NULL', [prId]);
  const pkg = await c.query(`SELECT id FROM pr_line_items WHERE pr_id = $1 AND deleted_at IS NULL AND uom = 'gói' AND quantity = 1 AND source_line_id IS NULL ORDER BY line_no LIMIT 1`, [prId]);
  if (pr.rows[0].pricing_mode === 'MIXED' && pkg.rowCount) return pkg.rows[0].id as string;
  if (pr.rows[0].pricing_mode !== 'MIXED' && lines.rowCount === 1 && Number(lines.rows[0].quantity) === 1) return lines.rows[0].id as string;
  if (lines.rowCount && pr.rows[0].pricing_mode !== 'MIXED') throw conflict('PR_HAS_LINES', 'This PR already has item lines; select the lines (pr_line_id) instead of the whole PR');
  const no = await c.query('SELECT COALESCE(MAX(line_no), 0) + 1 AS n FROM pr_line_items WHERE pr_id = $1', [prId]);
  const r = await c.query(
    `INSERT INTO pr_line_items (pr_id, line_no, item_name, uom, quantity, est_unit_price, est_amount, est_amount_vnd, category_id, created_by)
     VALUES ($1, $6, 'Gói theo ngân sách PR', 'gói', 1, $2::numeric, $2::numeric, $3::numeric, $4, $5) RETURNING id`,
    [prId, pr.rows[0].budget_amount, pr.rows[0].budget_amount_vnd, pr.rows[0].category_id, p.id, no.rows[0].n]);
  await writeAudit(c, { ...ctx, action: 'pr.package_line_created', entity: 'pr', entityId: prId, after: { line_id: r.rows[0].id, budget_amount: pr.rows[0].budget_amount } });
  return r.rows[0].id as string;
}

/** Thay toàn bộ dòng TTMS và kiểm tra: quyền xem PR, NCC hợp lệ, số lượng còn lại, ngân sách PR. */
async function writeLines(c: DbClient, p: Principal, ttmsId: string, rawLines: TtmsLineInput[], ctx: AuditCtx) {
  if (!rawLines.length) throw badRequest('LINES_REQUIRED', 'A TTMS needs at least one line');
  const lines: (TtmsLineInput & { pr_line_id: string })[] = [];
  for (const l of rawLines) {
    if (!!l.pr_line_id === !!l.pr_id) throw badRequest('LINE_REF_REQUIRED', 'Each line needs exactly one of pr_line_id or pr_id');
    lines.push({ ...l, pr_line_id: l.pr_line_id ?? await packageLineOf(c, p, l.pr_id!, ctx) });
  }
  const pairs = new Set<string>();
  for (const l of lines) {
    const k = `${l.pr_line_id}:${l.vendor_id}`;
    if (pairs.has(k)) throw badRequest('DUPLICATE_LINE', 'The same PR line and vendor appear twice');
    pairs.add(k);
    if (Number(l.quantity) <= 0) throw badRequest('INVALID_QUANTITY', 'Quantity must be greater than 0');
  }
  await c.query('DELETE FROM ttms_lines WHERE ttms_id = $1', [ttmsId]);
  const lineIds = [...new Set(lines.map((l) => l.pr_line_id))];
  const params = new SqlParams();
  const idsP = params.add(lineIds);
  const prLines = await c.query(
    `SELECT li.id, li.pr_id, li.quantity, pr.status, pr.is_confidential
       FROM pr_line_items li JOIN purchase_requests pr ON pr.id = li.pr_id
      WHERE li.id = ANY(${idsP}::uuid[]) AND li.deleted_at IS NULL AND pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', params)}
      FOR UPDATE OF li`, params.values);
  if (prLines.rowCount !== lineIds.length) throw badRequest('INVALID_PR_LINE', 'Some PR lines do not exist or are not accessible');
  for (const pl of prLines.rows) if (['CANCELLED', 'CLOSED'].includes(pl.status)) throw conflict('PR_LOCKED', 'Lines from closed/cancelled PRs cannot be used');
  const vendors = await c.query('SELECT id, status, code FROM vendors WHERE id = ANY($1::uuid[])', [[...new Set(lines.map((l) => l.vendor_id))]]);
  for (const l of lines) {
    const v = vendors.rows.find((x) => x.id === l.vendor_id);
    if (!v) throw badRequest('INVALID_VENDOR', 'Vendor not found');
    if (!vendorCanTransact(v.status)) throw unprocessable('VENDOR_NOT_ACTIVE', `Vendor ${v.code} is ${v.status} and cannot be selected`);
  }
  for (const l of lines) {
    const fx = await fxRateOf(c, l.currency ?? 'VND');
    await c.query(
      `INSERT INTO ttms_lines (ttms_id, pr_line_id, vendor_id, quantity, unit_price, currency, fx_rate_to_vnd, vat_rate,
                               amount_before_vat, vat_amount, total_amount, total_vnd, notes)
       SELECT $1, $2, $3, $4::numeric, $5::numeric, $6, $7::numeric, $8::numeric, abv, vat, abv + vat, ROUND((abv + vat) * $7::numeric, 0), $9
         FROM (SELECT ROUND($4::numeric * $5::numeric, 2) AS abv) a,
              LATERAL (SELECT ROUND(ROUND($4::numeric * $5::numeric, 2) * $8::numeric / 100, 2) AS vat) v`,
      [ttmsId, l.pr_line_id, l.vendor_id, l.quantity, l.unit_price, l.currency ?? 'VND', fx, l.vat_rate ?? '0', l.notes ?? null]);
  }
  // Số lượng: tổng (TTMS còn hiệu lực, kể cả TTMS này) + đã tách cho Child ≤ SL line
  const over = await c.query(
    `SELECT li.id, li.quantity,
            COALESCE((SELECT SUM(tl.quantity) FROM ttms_lines tl JOIN ttms t ON t.id = tl.ttms_id WHERE tl.pr_line_id = li.id AND t.status IN ${ACTIVE}), 0) AS in_ttms,
            COALESCE((SELECT SUM(ch.quantity) FROM pr_line_items ch JOIN purchase_requests cp ON cp.id = ch.pr_id
                       WHERE ch.source_line_id = li.id AND ch.deleted_at IS NULL AND cp.deleted_at IS NULL AND cp.status <> 'CANCELLED'), 0) AS split
       FROM pr_line_items li WHERE li.id = ANY($1::uuid[])`, [lineIds]);
  for (const o of over.rows) {
    const ok = await c.query('SELECT ($1::numeric + $2::numeric) <= $3::numeric AS ok, ($3::numeric - $2::numeric) AS avail', [o.in_ttms, o.split, o.quantity]);
    if (!ok.rows[0].ok) {
      const mine = await c.query('SELECT COALESCE(SUM(quantity),0) AS q FROM ttms_lines WHERE ttms_id = $1 AND pr_line_id = $2', [ttmsId, o.id]);
      const availForThis = await c.query('SELECT ($1::numeric - ($2::numeric - $3::numeric)) AS v', [ok.rows[0].avail, o.in_ttms, mine.rows[0].q]);
      throw unprocessable('QTY_EXCEEDS_AVAILABLE', 'TTMS quantity exceeds the available quantity of the PR line',
        { pr_line_id: o.id, available: String(availForThis.rows[0].v) });
    }
  }
  // Ngân sách: tổng giá trị TTMS còn hiệu lực trên mỗi PR ≤ ngân sách PR (VND)
  const budget = await c.query(
    `SELECT pr.id, pr.code, pr.budget_amount_vnd,
            COALESCE((SELECT SUM(tl.total_vnd) FROM ttms_lines tl JOIN ttms t ON t.id = tl.ttms_id JOIN pr_line_items x ON x.id = tl.pr_line_id
                       WHERE x.pr_id = pr.id AND t.status IN ${ACTIVE}), 0) AS used
       FROM purchase_requests pr WHERE pr.id = ANY($1::uuid[])`, [[...new Set(prLines.rows.map((x) => x.pr_id))]]);
  for (const b of budget.rows) {
    if (BigInt(b.used) > BigInt(b.budget_amount_vnd)) {
      throw unprocessable('PR_BUDGET_EXCEEDED', `TTMS value exceeds the budget of ${b.code}`, { pr_code: b.code, budget_vnd: String(b.budget_amount_vnd), ttms_total_vnd: String(b.used) });
    }
  }
  const conf = prLines.rows.some((x) => x.is_confidential);
  await c.query(`UPDATE ttms SET total_vnd = (SELECT COALESCE(SUM(total_vnd), 0) FROM ttms_lines WHERE ttms_id = $1),
                   is_confidential = is_confidential OR $2 WHERE id = $1`, [ttmsId, conf]);
}

export async function createTtms(c: DbClient, p: Principal, input: { title: string; description?: string | null; is_confidential?: boolean; lines: TtmsLineInput[] }, ctx: AuditCtx) {
  if (!scopeOf(p, 'ttms.create')) throw forbidden('Missing permission ttms.create');
  const code = await nextSeqCode(c, 'ttms', 'TTMS');
  const r = await c.query(
    `INSERT INTO ttms (code, title, description, is_confidential, prepared_by, updated_by) VALUES ($1,$2,$3,$4,$5,$5) RETURNING id`,
    [code, input.title, input.description ?? null, input.is_confidential ?? false, p.id]);
  const id = r.rows[0].id as string;
  await writeLines(c, p, id, input.lines, ctx);
  await writeAudit(c, { ...ctx, action: 'ttms.created', entity: 'ttms', entityId: id, after: { code, title: input.title, lines: input.lines } });
  return id;
}

function checkVersion(row: { version: number }, v: number) {
  if (row.version !== v) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: row.version });
}

export async function updateTtms(c: DbClient, p: Principal, id: string, input: { version: number; title?: string; description?: string | null; lines?: TtmsLineInput[] }, ctx: AuditCtx) {
  const t = await loadTtms(c, p, id, true);
  if (!t.can_update) throw forbidden('Missing permission ttms.update on this record');
  checkVersion(t, input.version);
  if (!EDITABLE.includes(t.status)) throw conflict('TTMS_LOCKED', `TTMS is ${t.status}; content is locked`);
  await c.query(`UPDATE ttms SET title = COALESCE($2, title), description = CASE WHEN $3::boolean THEN $4 ELSE description END,
                   updated_by = $5, updated_at = now(), version = version + 1 WHERE id = $1`,
    [id, input.title ?? null, input.description !== undefined, input.description ?? null, p.id]);
  if (input.lines) await writeLines(c, p, id, input.lines, ctx);
  await writeAudit(c, { ...ctx, action: 'ttms.updated', entity: 'ttms', entityId: id, before: { title: t.title, total_vnd: t.total_vnd }, after: input });
}

async function activeSeats(c: DbClient): Promise<Record<string, string>> {
  const r = await c.query('SELECT seat, user_id FROM committee_members');
  return Object.fromEntries(r.rows.map((x) => [x.seat, x.user_id]));
}

export async function submitTtms(c: DbClient, p: Principal, id: string, version: number, ctx: AuditCtx) {
  const t = await loadTtms(c, p, id, true);
  if (!t.can_update) throw forbidden('Missing permission ttms.update on this record');
  checkVersion(t, version);
  if (!EDITABLE.includes(t.status)) throw conflict('INVALID_TRANSITION', `Cannot submit from ${t.status}`);
  const lines = await c.query(
    `SELECT tl.total_vnd, pr.pr_type FROM ttms_lines tl JOIN pr_line_items li ON li.id = tl.pr_line_id
       JOIN purchase_requests pr ON pr.id = li.pr_id WHERE tl.ttms_id = $1`, [id]);
  if (!lines.rowCount) throw unprocessable('LINES_REQUIRED', 'A TTMS needs at least one line');
  const total = BigInt(t.total_vnd);
  const threshold = BigInt(await getSetting<string>(c, 'committee.threshold_vnd', '1000000000'));
  const committeeRequired = total >= threshold;
  // DEF-002: một nguồn thẩm quyền duy nhất là Approval Matrix cấu hình (Maker-Checker), dùng chung với PR.
  const matrix = (await c.query<MatrixRow>(
    'SELECT pr_type, min_amount_vnd, max_amount_vnd, step_no, required_role_code, level_name, approver_user_id FROM approval_matrix WHERE is_active')).rows;
  const steps = selectTtmsMatrixSteps(matrix, lines.rows.map((x) => x.pr_type).filter(Boolean), total, committeeRequired);
  if (!steps.length && !committeeRequired) throw unprocessable('NO_APPROVAL_RULE', 'The approval matrix has no internal level for this TTMS; configure the approval matrix first');
  if (committeeRequired) {
    const seats = await activeSeats(c);
    const mode = await getSetting<'parallel' | 'sequential'>(c, 'committee.members_mode', 'parallel');
    try { steps.push(...buildCommitteeSteps(seats, mode)); } catch { throw unprocessable('COMMITTEE_NOT_CONFIGURED', 'All 5 committee seats must be configured before submitting'); }
  }
  const round = (await c.query('SELECT COALESCE(MAX(round_no), 0) + 1 AS n FROM ttms_approvals WHERE ttms_id = $1', [id])).rows[0].n;
  const docVersion = t.status === 'RETURNED' ? t.doc_version + 1 : t.doc_version;
  // Không còn cấp nội bộ (mọi cấp của dải là HĐQLMS) thì kích hoạt ngay bước HĐQLMS đầu tiên.
  const firstStage = steps.some((s) => s.stage === 'INTERNAL') ? 'INTERNAL' : 'COMMITTEE';
  const firstStep = Math.min(...steps.filter((s) => s.stage === firstStage).map((s) => s.step_no));
  for (const s of steps) {
    const active = s.stage === firstStage && s.step_no === firstStep;
    await c.query(
      `INSERT INTO ttms_approvals (ttms_id, round_no, stage, step_no, required_role_code, assigned_user_id, seat, level_name, status, doc_version, activated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, round, s.stage, s.step_no, s.required_role_code, s.assigned_user_id ?? null, s.seat ?? null, s.level_name ?? null, active ? 'pending' : 'waiting', docVersion, active ? new Date() : null]);
  }
  const toStatus = firstStage === 'INTERNAL' ? 'INTERNAL_REVIEW' : 'COMMITTEE_REVIEW';
  await c.query(`UPDATE ttms SET status = $5::varchar, doc_version = $2, committee_required = $3, submitted_at = now(),
                   internal_approved_at = CASE WHEN $5::varchar = 'COMMITTEE_REVIEW' THEN now() ELSE internal_approved_at END,
                   locked_at = CASE WHEN $5::varchar = 'COMMITTEE_REVIEW' THEN now() ELSE locked_at END,
                   updated_by = $4, updated_at = now(), version = version + 1 WHERE id = $1`, [id, docVersion, committeeRequired, p.id, toStatus]);
  await writeAudit(c, { ...ctx, action: 'ttms.submitted', entity: 'ttms', entityId: id, before: { status: t.status }, after: { status: toStatus, round, doc_version: docVersion, committee_required: committeeRequired, approval_source: 'approval_matrix', steps } });
  await notifyPendingApproval(c, p, id);
}

/** Người được uỷ quyền đang hiệu lực (hôm nay) của p. */
async function delegatorsOf(c: DbClient, userId: string): Promise<string[]> {
  const r = await c.query(
    `SELECT delegator_id FROM approval_delegations WHERE delegate_id = $1 AND is_active AND CURRENT_DATE BETWEEN valid_from AND valid_to`, [userId]);
  return r.rows.map((x) => x.delegator_id);
}

interface Actable { approvalId: string; onBehalfOf: string | null }

/** Tìm bước đang chờ mà p được quyền xử lý (trực tiếp hoặc theo uỷ quyền), áp dụng Maker-Checker và SoD. */
export async function findActableStep(c: DbClient, p: Principal, t: Record<string, any>): Promise<Actable | null> {
  if (!['INTERNAL_REVIEW', 'COMMITTEE_REVIEW'].includes(t.status)) return null;
  const round = (await c.query('SELECT MAX(round_no) AS r FROM ttms_approvals WHERE ttms_id = $1', [t.id])).rows[0].r;
  const rows = (await c.query('SELECT * FROM ttms_approvals WHERE ttms_id = $1 AND round_no = $2 ORDER BY stage DESC, step_no', [t.id, round])).rows;
  const pending = rows.filter((r) => r.status === 'pending');
  if (!pending.length) return null;
  // SoD: 1 người không duyệt 2 bước trong cùng vòng (kể cả duyệt thay)
  const alreadyActed = new Set(rows.filter((r) => r.decided_by).flatMap((r) => [r.decided_by, r.on_behalf_of].filter(Boolean)));
  const candidates: { id: string; principal: Principal; onBehalf: string | null }[] = [{ id: p.id, principal: p, onBehalf: null }];
  for (const d of await delegatorsOf(c, p.id)) {
    const dp = await loadPrincipal(c, d);
    if (dp) candidates.push({ id: d, principal: dp, onBehalf: d });
  }
  for (const cand of candidates) {
    if (cand.id === t.prepared_by || p.id === t.prepared_by) continue; // Maker-Checker
    if (alreadyActed.has(cand.id) || alreadyActed.has(p.id)) continue;
    for (const a of pending) {
      if (a.stage === 'COMMITTEE') {
        if (a.assigned_user_id !== cand.id) continue;
        if (!scopeOf(cand.principal, 'ttms.committee')) continue;
      } else {
        if (!cand.principal.roles.includes(a.required_role_code)) continue;
        // Cấp có người phê duyệt chỉ định trong Approval Matrix: chỉ người đó (hoặc người được người đó uỷ quyền) duyệt.
        if (a.assigned_user_id && a.assigned_user_id !== cand.id) continue;
        const params = new SqlParams();
        const idP = params.add(t.id);
        const ok = await c.query(`SELECT ${ttmsScopeCond(cand.principal, 'ttms.approve', 't', params)} AS ok FROM ttms t WHERE t.id = ${idP}`, params.values);
        if (!ok.rows[0]?.ok) continue;
      }
      return { approvalId: a.id, onBehalfOf: cand.onBehalf };
    }
  }
  return null;
}

async function hasFinalDocument(c: DbClient, t: Record<string, any>): Promise<boolean> {
  const r = await c.query(
    `SELECT 1 FROM documents WHERE entity = 'ttms' AND entity_id = $1 AND deleted_at IS NULL
        AND doc_kind IN ('TTMS_APPROVED_PDF','TTMS_SIGNED') AND uploaded_at >= $2`, [t.id, t.submitted_at]);
  return !!r.rowCount;
}

export async function decideTtms(c: DbClient, p: Principal, id: string, body: { action: Decision; version: number; comment?: string; conditions?: string }, ctx: AuditCtx) {
  const t = await loadTtms(c, p, id, true);
  checkVersion(t, body.version);
  const actable = await findActableStep(c, p, t);
  if (!actable) throw forbidden('You have no pending approval step on this TTMS', 'NOT_APPROVER');
  const comment = body.comment?.trim() || null;
  if (body.action !== 'approve' && (!comment || comment.length < 3)) throw badRequest('COMMENT_REQUIRED', 'A comment is required');
  const step = (await c.query('SELECT * FROM ttms_approvals WHERE id = $1', [actable.approvalId])).rows[0];
  const rows = (await c.query('SELECT id, stage, step_no, status FROM ttms_approvals WHERE ttms_id = $1 AND round_no = $2', [id, step.round_no])).rows;
  let to = t.status as string;
  const sets: string[] = [];

  if (body.action === 'approve') {
    const nx = nextAfterApproval(rows, step.id);
    const isFinal = !nx.waitParallel && nx.nextStage === null;
    const requireDoc = await getSetting<boolean>(c, 'ttms.require_final_document', true);
    if (isFinal && requireDoc && !(await hasFinalDocument(c, t))) {
      throw unprocessable('FINAL_DOCUMENT_REQUIRED', 'Upload the approved TTMS PDF / signed copy before the final approval');
    }
    await c.query(`UPDATE ttms_approvals SET status = 'approved', decided_by = $2, on_behalf_of = $3, comment = $4, conditions = $5, decided_at = now() WHERE id = $1`,
      [step.id, p.id, actable.onBehalfOf, comment, body.conditions ?? null]);
    if (!nx.waitParallel) {
      if (nx.nextStage) {
        await c.query(`UPDATE ttms_approvals SET status = 'pending', activated_at = now()
                        WHERE ttms_id = $1 AND round_no = $2 AND stage = $3 AND step_no = $4 AND status = 'waiting'`, [id, step.round_no, nx.nextStage, nx.nextStep]);
        if (step.stage === 'INTERNAL' && nx.nextStage === 'COMMITTEE') {
          to = 'COMMITTEE_REVIEW';
          sets.push('internal_approved_at = now()', 'locked_at = now()');
        }
      } else {
        to = 'APPROVED';
        sets.push('approved_at = now()', 'locked_at = COALESCE(locked_at, now())');
        if (step.stage === 'INTERNAL') sets.push('internal_approved_at = now()');
      }
    }
  } else {
    const status = body.action === 'reject' ? 'rejected' : 'returned';
    await c.query(`UPDATE ttms_approvals SET status = $2, decided_by = $3, on_behalf_of = $4, comment = $5, decided_at = now() WHERE id = $1`,
      [step.id, status, p.id, actable.onBehalfOf, comment]);
    await c.query(`UPDATE ttms_approvals SET status = 'superseded' WHERE ttms_id = $1 AND round_no = $2 AND status IN ('pending','waiting')`, [id, step.round_no]);
    to = body.action === 'reject' ? 'REJECTED' : 'RETURNED';
    if (to === 'RETURNED') sets.push('locked_at = NULL');
  }
  await c.query(`UPDATE ttms SET status = $2, updated_by = $3, updated_at = now(), version = version + 1 ${sets.length ? ', ' + sets.join(', ') : ''} WHERE id = $1`,
    [id, to, p.id]);
  await writeAudit(c, {
    ...ctx, action: `ttms.${body.action}`, entity: 'ttms', entityId: id,
    before: { status: t.status }, after: { status: to, stage: step.stage, step_no: step.step_no, seat: step.seat, on_behalf_of: actable.onBehalfOf, comment, conditions: body.conditions ?? null },
  });
  if (body.action === 'approve') {
    if (step.stage === 'INTERNAL' && t.status === 'INTERNAL_REVIEW' && (to === 'COMMITTEE_REVIEW' || to === 'APPROVED')) await notifyTtmsApproved(c, p, id, 'INTERNAL', to);
    if (step.stage === 'COMMITTEE' && to === 'APPROVED') await notifyTtmsApproved(c, p, id, 'COMMITTEE', to);
    if (to === 'INTERNAL_REVIEW' || to === 'COMMITTEE_REVIEW') await notifyPendingApproval(c, p, id);
  } else {
    await notifyTtmsReturned(c, p, id, comment);
  }
}

export async function cancelTtms(c: DbClient, p: Principal, id: string, body: { version: number; reason: string }, ctx: AuditCtx) {
  const t = await loadTtms(c, p, id, true);
  if (!t.can_update) throw forbidden('Missing permission ttms.update on this record');
  checkVersion(t, body.version);
  if (['APPROVED', 'REJECTED', 'CANCELLED'].includes(t.status)) throw conflict('INVALID_TRANSITION', `Cannot cancel from ${t.status}`);
  if (!body.reason || body.reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason is required');
  await c.query(`UPDATE ttms_approvals SET status = 'superseded' WHERE ttms_id = $1 AND status IN ('pending','waiting')`, [id]);
  await c.query(`UPDATE ttms SET status = 'CANCELLED', cancel_reason = $2, updated_by = $3, updated_at = now(), version = version + 1 WHERE id = $1`, [id, body.reason, p.id]);
  await writeAudit(c, { ...ctx, action: 'ttms.cancelled', entity: 'ttms', entityId: id, before: { status: t.status }, after: { status: 'CANCELLED', reason: body.reason } });
}

export async function ttmsDetail(c: DbClient, p: Principal, id: string) {
  const t = await loadTtms(c, p, id);
  const [lines, approvals, comments, docs] = await Promise.all([
    c.query(`SELECT tl.id, tl.pr_line_id, li.line_no, li.item_name, li.uom, pr.id AS pr_id, pr.code AS pr_code, tl.vendor_id, v.code AS vendor_code,
                    v.name AS vendor_name, tl.quantity, tl.unit_price, tl.currency, tl.fx_rate_to_vnd, tl.vat_rate, tl.amount_before_vat,
                    tl.vat_amount, tl.total_amount, tl.total_vnd, tl.notes,
                    COALESCE((SELECT SUM(cl.quantity) FROM contract_lines cl JOIN contracts ct ON ct.id = cl.contract_id
                               WHERE cl.ttms_line_id = tl.id AND ct.deleted_at IS NULL AND ct.status <> 'CANCELLED'), 0) AS qty_contracted
               FROM ttms_lines tl JOIN pr_line_items li ON li.id = tl.pr_line_id JOIN purchase_requests pr ON pr.id = li.pr_id
               LEFT JOIN vendors v ON v.id = tl.vendor_id WHERE tl.ttms_id = $1 ORDER BY pr.code, li.line_no, v.code`, [id]),
    c.query(`SELECT a.id, a.round_no, a.stage, a.step_no, a.required_role_code, a.level_name, a.seat, a.status, a.comment, a.conditions, a.doc_version,
                    a.activated_at, a.decided_at, au.full_name AS assigned_user_name, du.full_name AS decided_by_name, ob.full_name AS on_behalf_of_name
               FROM ttms_approvals a LEFT JOIN users au ON au.id = a.assigned_user_id LEFT JOIN users du ON du.id = a.decided_by
               LEFT JOIN users ob ON ob.id = a.on_behalf_of WHERE a.ttms_id = $1 ORDER BY a.round_no, a.stage DESC, a.step_no, a.seat`, [id]),
    c.query(`SELECT ec.id, ec.body, ec.created_at, u.full_name AS author_name FROM entity_comments ec JOIN users u ON u.id = ec.author_id
              WHERE ec.entity = 'ttms' AND ec.entity_id = $1 ORDER BY ec.id`, [id]),
    c.query(`SELECT d.id, d.doc_kind, d.filename, d.mime_type, d.size_bytes, d.sha256, d.uploaded_at, u.full_name AS uploaded_by_name
               FROM documents d JOIN users u ON u.id = d.uploaded_by WHERE d.entity = 'ttms' AND d.entity_id = $1 AND d.deleted_at IS NULL ORDER BY d.uploaded_at`, [id]),
  ]);
  const actable = await findActableStep(c, p, t);
  const actions: string[] = [];
  if (t.can_update && EDITABLE.includes(t.status)) actions.push('edit', 'submit');
  if (t.can_update && !['APPROVED', 'REJECTED', 'CANCELLED'].includes(t.status)) actions.push('cancel');
  if (actable) actions.push(...DECISIONS);
  return { ...t, lines: lines.rows, approvals: approvals.rows, comments: comments.rows, documents: docs.rows, allowed_actions: actions, acting_on_behalf_of: actable?.onBehalfOf ?? null };
}

export async function addComment(c: DbClient, p: Principal, id: string, body: string, ctx: AuditCtx) {
  await loadTtms(c, p, id);
  await c.query(`INSERT INTO entity_comments (entity, entity_id, author_id, body) VALUES ('ttms', $1, $2, $3)`, [id, p.id, body]);
  await writeAudit(c, { ...ctx, action: 'ttms.commented', entity: 'ttms', entityId: id, after: { body } });
}

export async function createDelegation(c: DbClient, p: Principal, body: { delegate_id: string; valid_from: string; valid_to: string; reason: string }, ctx: AuditCtx) {
  if (!scopeOf(p, 'ttms.approve') && !scopeOf(p, 'ttms.committee')) throw forbidden('Only approvers can delegate approval authority');
  if (body.delegate_id === p.id) throw badRequest('SELF_DELEGATION', 'Cannot delegate to yourself');
  if (body.valid_to < body.valid_from) throw badRequest('INVALID_RANGE', 'valid_to must be on or after valid_from');
  const u = await c.query(`SELECT 1 FROM users WHERE id = $1 AND status = 'active' AND deleted_at IS NULL`, [body.delegate_id]);
  if (!u.rowCount) throw badRequest('INVALID_USER', 'Delegate must be an active user');
  const r = await c.query(
    `INSERT INTO approval_delegations (delegator_id, delegate_id, valid_from, valid_to, reason, created_by) VALUES ($1,$2,$3,$4,$5,$1) RETURNING id`,
    [p.id, body.delegate_id, body.valid_from, body.valid_to, body.reason]);
  await writeAudit(c, { ...ctx, action: 'approval.delegated', entity: 'delegation', entityId: r.rows[0].id, after: body });
  return r.rows[0].id as string;
}

export async function revokeDelegation(c: DbClient, p: Principal, delegationId: string, ctx: AuditCtx) {
  const r = await c.query(`UPDATE approval_delegations SET is_active = false WHERE id = $1 AND delegator_id = $2 AND is_active RETURNING id`, [delegationId, p.id]);
  if (!r.rowCount) throw notFound('Delegation');
  await writeAudit(c, { ...ctx, action: 'approval.delegation_revoked', entity: 'delegation', entityId: delegationId });
}
