/**
 * Tiếp nhận hồ sơ (Checklist động + quyết định tiếp nhận) và SLA 15 mốc cho PR.
 */
import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import type { Principal } from '../../core/rbac/policy.js';
import { writeAudit } from '../../core/audit.js';
import { getSetting } from '../../core/codes.js';
import { addBusinessDays, computeSla, DEFAULT_WORKING_DAYS, type WorkCalendar } from '../sla/calendar.js';
import { loadPr, transitionPr, type AuditCtx, type PrRow } from './service.js';
import { notifyIntakeDecision, notifyPrReceived } from '../notifications/hooks.js';
import { assertNotTtnsBudgetApprover } from '../ttns/service.js';

export const ITEM_STATUSES = ['MISSING', 'SUBMITTED', 'UNDER_REVIEW', 'ACCEPTED', 'NEED_REVISION', 'WAIVED', 'NOT_APPLICABLE'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export const INTAKE_DECISIONS = ['ACCEPT', 'ACCEPT_WITH_CONDITIONS', 'RETURN', 'REJECT'] as const;
export type IntakeDecision = (typeof INTAKE_DECISIONS)[number];
const DONE_ITEM: ItemStatus[] = ['ACCEPTED', 'WAIVED', 'NOT_APPLICABLE'];

export const today = () => new Date().toISOString().slice(0, 10);

// ---------------- Checklist ----------------

/** Sinh checklist từ các mẫu khớp loại mua sắm / ngành hàng (kể cả ngành hàng cha) / giá trị. Không trùng mục đã có. */
export async function generateChecklist(c: DbClient, prId: string): Promise<number> {
  const pr = (await c.query('SELECT purchase_type, category_id, budget_amount_vnd FROM purchase_requests WHERE id = $1', [prId])).rows[0];
  const r = await c.query(
    `INSERT INTO pr_checklist_items (pr_id, template_item_id, sort_order, name, requirement, condition_note)
     SELECT $1, ti.id, ti.sort_order + (CASE WHEN t.purchase_type IS NULL AND t.category_id IS NULL THEN 0 ELSE 100 END),
            ti.name_vi, ti.requirement, ti.condition_note
       FROM checklist_templates t JOIN checklist_template_items ti ON ti.template_id = t.id
      WHERE t.is_active
        AND (t.purchase_type IS NULL OR t.purchase_type = $2)
        AND (t.category_id IS NULL OR t.category_id = $3 OR t.category_id = (SELECT parent_id FROM categories WHERE id = $3))
        AND t.min_amount_vnd <= $4
     ON CONFLICT (pr_id, template_item_id) DO NOTHING`,
    [prId, pr.purchase_type, pr.category_id, pr.budget_amount_vnd]);
  return r.rowCount ?? 0;
}

export async function checklistOf(c: DbClient, prId: string) {
  const r = await c.query(
    `SELECT ci.id, ci.name, ci.requirement, ci.condition_note, ci.status, ci.note, ci.document_id, d.filename AS document_name,
            ci.updated_at, u.full_name AS updated_by_name
       FROM pr_checklist_items ci LEFT JOIN documents d ON d.id = ci.document_id LEFT JOIN users u ON u.id = ci.updated_by
      WHERE ci.pr_id = $1 ORDER BY ci.sort_order, ci.name`, [prId]);
  const missingMandatory = r.rows.filter((x) => x.requirement === 'MANDATORY' && !DONE_ITEM.includes(x.status)).length;
  return { items: r.rows, missing_mandatory: missingMandatory, complete: missingMandatory === 0 && r.rows.length > 0 };
}

/**
 * Cập nhật 1 mục checklist. Phân quyền theo hành động:
 *  - Đơn vị yêu cầu / PIC (pr.update): MISSING, SUBMITTED (đính kèm tài liệu).
 *  - Phòng Mua sắm (pr.transition): UNDER_REVIEW, ACCEPTED, NEED_REVISION, NOT_APPLICABLE (chỉ mục không bắt buộc).
 *  - Miễn trừ (WAIVED) mục bắt buộc: người có pr.assign (Trưởng nhóm / Trưởng phòng), bắt buộc lý do.
 */
export async function updateChecklistItem(c: DbClient, p: Principal, pr: PrRow, itemId: string, body: { status: ItemStatus; note?: string; document_id?: string | null }, ctx: AuditCtx) {
  const cur = await c.query('SELECT * FROM pr_checklist_items WHERE id = $1 AND pr_id = $2 FOR UPDATE', [itemId, pr.id]);
  if (!cur.rowCount) throw notFound('Checklist item');
  const item = cur.rows[0];
  if (['CLOSED', 'CANCELLED'].includes(pr.status)) throw conflict('PR_LOCKED', `PR is ${pr.status}`);
  const note = body.note?.trim() || null;
  switch (body.status) {
    case 'MISSING':
    case 'SUBMITTED':
      if (!pr.can_update && !pr.can_transition) throw forbidden('Missing permission to update this checklist');
      break;
    case 'UNDER_REVIEW':
    case 'ACCEPTED':
    case 'NEED_REVISION':
      if (!pr.can_transition) throw forbidden('Only procurement staff can review intake documents');
      if (body.status === 'NEED_REVISION' && (!note || note.length < 3)) throw badRequest('COMMENT_REQUIRED', 'Explain what needs revision');
      break;
    case 'NOT_APPLICABLE':
      if (!pr.can_transition) throw forbidden('Only procurement staff can mark items not applicable');
      if (item.requirement === 'MANDATORY') throw unprocessable('MANDATORY_NOT_APPLICABLE', 'A mandatory item cannot be marked not applicable; request a waiver instead');
      break;
    case 'WAIVED':
      if (!pr.can_assign) throw forbidden('Waivers require pr.assign (Team Lead / Manager)', 'WAIVER_NOT_ALLOWED');
      if (!note || note.length < 5) throw badRequest('REASON_REQUIRED', 'A waiver reason is required');
      break;
  }
  if (body.document_id) {
    const d = await c.query(`SELECT 1 FROM documents WHERE id = $1 AND entity = 'pr' AND entity_id = $2 AND deleted_at IS NULL`, [body.document_id, pr.id]);
    if (!d.rowCount) throw badRequest('INVALID_DOCUMENT', 'The document must be attached to this PR');
  }
  if (body.status === 'SUBMITTED' && !body.document_id && !item.document_id && !note) {
    throw badRequest('EVIDENCE_REQUIRED', 'Attach a document or add a note when submitting an item');
  }
  await c.query(
    `UPDATE pr_checklist_items SET status = $3, note = COALESCE($4, note), document_id = COALESCE($5, document_id), updated_by = $6, updated_at = now()
      WHERE id = $1 AND pr_id = $2`, [itemId, pr.id, body.status, note, body.document_id ?? null, p.id]);
  // Ngày hồ sơ đầy đủ = lần đầu tất cả mục bắt buộc hoàn tất
  const cl = await checklistOf(c, pr.id);
  if (cl.complete) await c.query('UPDATE purchase_requests SET docs_complete_date = COALESCE(docs_complete_date, CURRENT_DATE) WHERE id = $1', [pr.id]);
  await writeAudit(c, { ...ctx, action: 'pr.checklist_updated', entity: 'pr', entityId: pr.id, before: { item_id: itemId, status: item.status }, after: { item_id: itemId, status: body.status, note, document_id: body.document_id ?? null } });
}

export async function addChecklistItem(c: DbClient, p: Principal, pr: PrRow, body: { name: string; requirement: 'MANDATORY' | 'OPTIONAL' | 'CONDITIONAL'; condition_note?: string }, ctx: AuditCtx) {
  if (!pr.can_transition) throw forbidden('Only procurement staff can add checklist items');
  const r = await c.query(
    `INSERT INTO pr_checklist_items (pr_id, sort_order, name, requirement, condition_note, updated_by)
     VALUES ($1, 900, $2, $3, $4, $5) RETURNING id`, [pr.id, body.name, body.requirement, body.condition_note ?? null, p.id]);
  await writeAudit(c, { ...ctx, action: 'pr.checklist_item_added', entity: 'pr', entityId: pr.id, after: { item_id: r.rows[0].id, ...body } });
}

export async function latestIntakeDecision(c: DbClient, prId: string) {
  const r = await c.query(
    `SELECT d.id, d.decision, d.conditions, d.comment, d.missing_mandatory, d.decided_at, u.full_name AS decided_by_name
       FROM pr_intake_decisions d JOIN users u ON u.id = d.decided_by WHERE d.pr_id = $1 ORDER BY d.decided_at DESC, d.id DESC LIMIT 1`, [prId]);
  return r.rows[0] ?? null;
}

/** PR đã được chấp nhận hồ sơ (ACCEPT / ACCEPT_WITH_CONDITIONS) - điều kiện để chuyển khỏi bước SUBMITTED. */
export async function assertIntakeAccepted(c: DbClient, prId: string) {
  if (!(await getSetting<boolean>(c, 'intake.require_acceptance', true))) return;
  const d = await latestIntakeDecision(c, prId);
  if (!d || !['ACCEPT', 'ACCEPT_WITH_CONDITIONS'].includes(d.decision)) {
    throw unprocessable('INTAKE_NOT_ACCEPTED', 'The intake documents must be accepted (or accepted with conditions) before moving forward');
  }
}

/**
 * Quyết định tiếp nhận hồ sơ (PR phải ở SUBMITTED, người quyết định cần pr.transition):
 *  - ACCEPT: mọi mục bắt buộc đã ACCEPTED/WAIVED/NOT_APPLICABLE.
 *  - ACCEPT_WITH_CONDITIONS: cho phép còn thiếu, bắt buộc ghi điều kiện.
 *  - RETURN: trả về DRAFT (bắt buộc lý do), mở tạm dừng SLA tự động chờ Đơn vị yêu cầu.
 *  - REJECT: huỷ PR (bắt buộc lý do; cần pr.cancel).
 * Chấp nhận -> ghi accepted_date và tự động hoàn thành mốc SLA INTAKE.
 */
export async function decideIntake(c: DbClient, p: Principal, prId: string,
  body: { decision: IntakeDecision; conditions?: string; comment?: string; version: number }, ctx: AuditCtx) {
  const pr = await loadPr(c, p, prId, true);
  if (pr.status !== 'SUBMITTED') throw conflict('INTAKE_NOT_PENDING', `Intake decisions are only possible while the PR is SUBMITTED (now ${pr.status})`);
  if (!pr.can_transition) throw forbidden('Only procurement staff can decide on intake');
  if (pr.version !== body.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: pr.version });
  if (body.decision === 'ACCEPT' || body.decision === 'ACCEPT_WITH_CONDITIONS') await assertNotTtnsBudgetApprover(c, prId, p.id, 'INTAKE');
  const comment = body.comment?.trim() || null;
  const conditions = body.conditions?.trim() || null;
  const cl = await checklistOf(c, prId);
  if (!cl.items.length && body.decision !== 'REJECT' && body.decision !== 'RETURN') {
    throw unprocessable('CHECKLIST_EMPTY', 'Generate the intake checklist before accepting');
  }
  switch (body.decision) {
    case 'ACCEPT':
      if (cl.missing_mandatory > 0) throw unprocessable('INTAKE_INCOMPLETE', `${cl.missing_mandatory} mandatory item(s) are not accepted yet`, { missing_mandatory: cl.missing_mandatory });
      break;
    case 'ACCEPT_WITH_CONDITIONS':
      if (!conditions || conditions.length < 5) throw badRequest('CONDITIONS_REQUIRED', 'Describe the conditions of acceptance');
      break;
    case 'RETURN':
    case 'REJECT':
      if (!comment || comment.length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required');
      break;
  }
  await c.query(
    `INSERT INTO pr_intake_decisions (pr_id, decision, conditions, comment, missing_mandatory, decided_by) VALUES ($1,$2,$3,$4,$5,$6)`,
    [prId, body.decision, conditions, comment, cl.missing_mandatory, p.id]);
  await writeAudit(c, { ...ctx, action: 'pr.intake_decided', entity: 'pr', entityId: prId,
    after: { decision: body.decision, conditions, comment, missing_mandatory: cl.missing_mandatory } });
  await notifyIntakeDecision(c, p, prId, body.decision, {
    conditions, comment, missing: cl.items.filter((x) => x.requirement === 'MANDATORY' && !DONE_ITEM.includes(x.status)).map((x) => x.name),
  });

  if (body.decision === 'RETURN') {
    const out = await transitionPr(c, p, prId, { action: 'return_to_draft', comment: comment!, version: body.version }, ctx);
    await openAutoPause(c, p, prId, 'REQUESTOR', `Returned to requester: ${comment}`, ctx);
    return out;
  }
  if (body.decision === 'REJECT') return transitionPr(c, p, prId, { action: 'cancel', comment: comment!, version: body.version }, ctx);

  await c.query(`UPDATE purchase_requests SET accepted_date = CURRENT_DATE, updated_by = $2, updated_at = now(), version = version + 1 WHERE id = $1`, [prId, p.id]);
  const intake = await c.query(`SELECT 1 FROM pr_sla_milestones WHERE pr_id = $1 AND milestone_code = 'INTAKE' AND status = 'IN_PROGRESS'`, [prId]);
  if (intake.rowCount) {
    await closeAutoPauses(c, prId, today(), ctx);
    await completeMilestone(c, p, pr, 'INTAKE', {}, ctx, { system: true });
  }
  return loadPr(c, p, prId);
}

/** Tạm dừng do hệ thống mở (vd. trả hồ sơ cho Đơn vị yêu cầu): được duyệt tự động theo quy tắc, ghi rõ AUTO. */
async function openAutoPause(c: DbClient, p: Principal, prId: string, party: string, reason: string, ctx: AuditCtx) {
  const cur = await c.query(`SELECT milestone_code FROM pr_sla_milestones WHERE pr_id = $1 AND status = 'IN_PROGRESS'`, [prId]);
  if (!cur.rowCount) return;
  const open = await c.query(`SELECT 1 FROM sla_pauses WHERE pr_id = $1 AND status IN ('PENDING','APPROVED') AND end_date IS NULL`, [prId]);
  if (open.rowCount) return;
  const r = await c.query(
    `INSERT INTO sla_pauses (pr_id, milestone_code, waiting_party, reason, start_date, status, requested_by, decided_by, decided_at, decision_note)
     VALUES ($1,$2,$3,$4,CURRENT_DATE,'APPROVED',$5,$5,now(),'AUTO') RETURNING id`,
    [prId, cur.rows[0].milestone_code, party, reason.slice(0, 1000), p.id]);
  await writeAudit(c, { ...ctx, action: 'pr.sla_pause_auto_opened', entity: 'pr', entityId: prId, after: { pause_id: r.rows[0].id, waiting_party: party, milestone: cur.rows[0].milestone_code } });
}

async function closeAutoPauses(c: DbClient, prId: string, date: string, ctx: AuditCtx) {
  const r = await c.query(
    `UPDATE sla_pauses SET end_date = GREATEST(start_date, $2::date) WHERE pr_id = $1 AND decision_note = 'AUTO' AND end_date IS NULL RETURNING id`, [prId, date]);
  for (const row of r.rows) await writeAudit(c, { ...ctx, action: 'pr.sla_pause_auto_closed', entity: 'pr', entityId: prId, after: { pause_id: row.id, end_date: date } });
}

/** Gọi từ transitionPr sau khi PR được nộp (lần đầu hoặc nộp lại). */
export async function onPrSubmitted(c: DbClient, prId: string, ctx: AuditCtx) {
  const added = await generateChecklist(c, prId);
  const created = await ensureSla(c, prId);
  await closeAutoPauses(c, prId, today(), ctx);
  await notifyPrReceived(c, prId, ctx.actorId);
  return { checklist_items_added: added, sla_created: created };
}

/** Gọi từ transitionPr khi PR bị huỷ / đóng: dừng SLA (mốc còn mở -> SKIPPED, đóng tạm dừng đang mở). */
export async function onPrTerminated(c: DbClient, prId: string, reason: 'PR_CANCELLED' | 'PR_CLOSED', actorId?: string) {
  if (reason === 'PR_CLOSED') {
    // Đóng PR = hoàn thành mốc CLOSURE nếu đang thực hiện; các mốc khác chưa xong không bị coi là hoàn thành.
    await c.query(
      `UPDATE pr_sla_milestones m SET status = 'DONE', actual_end = GREATEST(m.actual_start, CURRENT_DATE), completed_by = $2,
              owner_id = (SELECT pic_id FROM purchase_requests WHERE id = m.pr_id)
        WHERE m.pr_id = $1 AND m.milestone_code = 'CLOSURE' AND m.status = 'IN_PROGRESS'`, [prId, actorId ?? null]);
  }
  await c.query(
    `UPDATE pr_sla_milestones SET status = 'SKIPPED', skip_reason = $2,
            actual_end = CASE WHEN actual_start IS NOT NULL THEN GREATEST(actual_start, CURRENT_DATE) END
      WHERE pr_id = $1 AND status IN ('NOT_STARTED','IN_PROGRESS')`, [prId, reason]);
  await c.query(`UPDATE sla_pauses SET end_date = GREATEST(start_date, CURRENT_DATE) WHERE pr_id = $1 AND end_date IS NULL AND status = 'APPROVED'`, [prId]);
  await c.query(`UPDATE sla_pauses SET status = 'REJECTED', decision_note = 'AUTO: PR terminated', decided_at = now() WHERE pr_id = $1 AND status = 'PENDING'`, [prId]);
}

// ---------------- SLA ----------------

export async function loadCalendar(c: DbClient): Promise<WorkCalendar> {
  const [h, wd] = await Promise.all([
    c.query(`SELECT to_char(holiday_date, 'YYYY-MM-DD') AS d FROM holidays`),
    getSetting<number[]>(c, 'calendar.working_days', DEFAULT_WORKING_DAYS),
  ]);
  return { holidays: new Set(h.rows.map((x) => x.d)), workingDays: new Set(wd) };
}

/** Số ngày mục tiêu cho từng mốc: quy tắc (loại + ưu tiên) > (loại) > (ưu tiên) > (chung). */
export async function resolveTargets(c: DbClient, purchaseType: string | null, priority: string | null) {
  const ms = (await c.query('SELECT code, seq, committee_only FROM sla_milestones WHERE is_active ORDER BY seq')).rows;
  const rules = (await c.query('SELECT purchase_type, priority, milestone_code, target_days FROM sla_rules WHERE is_active')).rows;
  return ms.map((m) => {
    const cands = rules.filter((r) => r.milestone_code === m.code
      && (r.purchase_type === null || r.purchase_type === purchaseType) && (r.priority === null || r.priority === priority));
    cands.sort((a, b) => ((b.purchase_type ? 2 : 0) + (b.priority ? 1 : 0)) - ((a.purchase_type ? 2 : 0) + (a.priority ? 1 : 0)));
    return { code: m.code as string, seq: m.seq as number, committee_only: m.committee_only as boolean, target_days: Number(cands[0]?.target_days ?? 0) };
  });
}

/** Lập kế hoạch SLA (baseline) khi PR được nộp. Không lập lại khi đã có (đổi người phụ trách không reset SLA). */
export async function ensureSla(c: DbClient, prId: string, startDate?: string): Promise<boolean> {
  const has = await c.query('SELECT 1 FROM pr_sla_milestones WHERE pr_id = $1 LIMIT 1', [prId]);
  if (has.rowCount) return false;
  const pr = (await c.query('SELECT purchase_type, priority, received_date, budget_amount_vnd FROM purchase_requests WHERE id = $1', [prId])).rows[0];
  const targets = await resolveTargets(c, pr.purchase_type, pr.priority);
  const cal = await loadCalendar(c);
  // Mốc HĐQLMS chỉ áp dụng khi giá trị PR đạt ngưỡng trình Hội đồng (dự kiến; TTMS sẽ quyết định cuối cùng).
  const threshold = BigInt(await getSetting<string>(c, 'committee.threshold_vnd', '1000000000'));
  const needsCommittee = BigInt(String(pr.budget_amount_vnd ?? '0').split('.')[0]) >= threshold;
  let start: string = startDate ?? pr.received_date ?? today();
  if (start > today()) start = today(); // ngày nhận ở tương lai không hợp lệ cho baseline
  for (const [i, t] of targets.entries()) {
    const skip = t.committee_only && !needsCommittee;
    const end = skip ? start : addBusinessDays(start, t.target_days, cal);
    await c.query(
      `INSERT INTO pr_sla_milestones (pr_id, milestone_code, seq, target_days, planned_start, planned_end, actual_start, status, skip_reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [prId, t.code, t.seq, t.target_days, skip ? null : start, skip ? null : end, i === 0 ? start : null,
        skip ? 'SKIPPED' : i === 0 ? 'IN_PROGRESS' : 'NOT_STARTED', skip ? 'Below committee threshold (auto)' : null]);
    start = end;
  }
  return true;
}

async function startNext(c: DbClient, prId: string, afterSeq: number, date: string) {
  await c.query(
    `UPDATE pr_sla_milestones SET status = 'IN_PROGRESS', actual_start = $3
      WHERE id = (SELECT id FROM pr_sla_milestones WHERE pr_id = $1 AND seq > $2 AND status = 'NOT_STARTED' ORDER BY seq LIMIT 1)`,
    [prId, afterSeq, date]);
}

/** Hoàn thành mốc đang thực hiện (tuần tự). Ghi nhận người phụ trách tại thời điểm hoàn thành để tính KPI theo giai đoạn. */
export async function completeMilestone(c: DbClient, p: Principal, pr: PrRow, code: string, body: { date?: string }, ctx: AuditCtx, opts: { system?: boolean } = {}) {
  if (!opts.system && !pr.can_transition) throw forbidden('Missing permission pr.transition on this record');
  const cur = await c.query(`SELECT * FROM pr_sla_milestones WHERE pr_id = $1 AND milestone_code = $2 FOR UPDATE`, [pr.id, code]);
  if (!cur.rowCount) throw notFound('SLA milestone');
  const m = cur.rows[0];
  if (m.status !== 'IN_PROGRESS') throw conflict('MILESTONE_NOT_IN_PROGRESS', `Milestone ${code} is ${m.status}`);
  if (code === 'INTAKE' && !opts.system) await assertIntakeAccepted(c, pr.id);
  const date = body.date ?? today();
  if (date > today()) throw badRequest('FUTURE_DATE', 'Completion date cannot be in the future');
  if (date < m.actual_start) throw badRequest('DATE_BEFORE_START', 'Completion date cannot be before the start date');
  const open = await c.query(`SELECT 1 FROM sla_pauses WHERE pr_id = $1 AND milestone_code = $2 AND status IN ('PENDING','APPROVED') AND end_date IS NULL`, [pr.id, code]);
  if (open.rowCount) throw conflict('PAUSE_OPEN', 'End the open SLA pause before completing this milestone');
  await c.query(`UPDATE pr_sla_milestones SET status = 'DONE', actual_end = $2, owner_id = $3, completed_by = $4 WHERE id = $1`, [m.id, date, pr.pic_id ?? null, p.id]);
  await startNext(c, pr.id, m.seq, date);
  await writeAudit(c, { ...ctx, action: 'pr.sla_milestone_completed', entity: 'pr', entityId: pr.id, after: { milestone: code, date, owner_id: pr.pic_id ?? null } });
}

export async function skipMilestone(c: DbClient, p: Principal, pr: PrRow, code: string, reason: string, ctx: AuditCtx) {
  if (!pr.can_assign) throw forbidden('Skipping a milestone requires pr.assign');
  if (!reason || reason.trim().length < 5) throw badRequest('REASON_REQUIRED', 'A reason is required');
  const cur = await c.query(`SELECT * FROM pr_sla_milestones WHERE pr_id = $1 AND milestone_code = $2 FOR UPDATE`, [pr.id, code]);
  if (!cur.rowCount) throw notFound('SLA milestone');
  const m = cur.rows[0];
  if (!['NOT_STARTED', 'IN_PROGRESS'].includes(m.status)) throw conflict('MILESTONE_CLOSED', `Milestone ${code} is ${m.status}`);
  if (code === 'INTAKE') throw unprocessable('INTAKE_REQUIRED', 'The intake milestone cannot be skipped');
  await c.query(`UPDATE pr_sla_milestones SET status = 'SKIPPED', skip_reason = $2, completed_by = $3, actual_end = CASE WHEN actual_start IS NOT NULL THEN CURRENT_DATE END WHERE id = $1`, [m.id, reason, p.id]);
  if (m.status === 'IN_PROGRESS') await startNext(c, pr.id, m.seq, today());
  await writeAudit(c, { ...ctx, action: 'pr.sla_milestone_skipped', entity: 'pr', entityId: pr.id, after: { milestone: code, reason } });
}

export async function requestPause(c: DbClient, p: Principal, pr: PrRow, body: { waiting_party: string; reason: string; start_date?: string; evidence_document_id?: string | null }, ctx: AuditCtx) {
  if (!pr.can_transition) throw forbidden('Missing permission pr.transition on this record');
  const cur = await c.query(`SELECT milestone_code, actual_start FROM pr_sla_milestones WHERE pr_id = $1 AND status = 'IN_PROGRESS'`, [pr.id]);
  if (!cur.rowCount) throw conflict('NO_ACTIVE_MILESTONE', 'There is no milestone in progress');
  const open = await c.query(`SELECT 1 FROM sla_pauses WHERE pr_id = $1 AND status IN ('PENDING','APPROVED') AND end_date IS NULL`, [pr.id]);
  if (open.rowCount) throw conflict('PAUSE_OPEN', 'An SLA pause is already open');
  const start = body.start_date ?? today();
  if (start > today() || start < cur.rows[0].actual_start) throw badRequest('INVALID_START', 'Pause must start within the current milestone and not in the future');
  if (body.evidence_document_id) {
    const d = await c.query(`SELECT 1 FROM documents WHERE id = $1 AND entity = 'pr' AND entity_id = $2 AND deleted_at IS NULL`, [body.evidence_document_id, pr.id]);
    if (!d.rowCount) throw badRequest('INVALID_DOCUMENT', 'Evidence must be attached to this PR');
  }
  const r = await c.query(
    `INSERT INTO sla_pauses (pr_id, milestone_code, waiting_party, reason, evidence_document_id, start_date, requested_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [pr.id, cur.rows[0].milestone_code, body.waiting_party, body.reason.trim(), body.evidence_document_id ?? null, start, p.id]);
  await writeAudit(c, { ...ctx, action: 'pr.sla_pause_requested', entity: 'pr', entityId: pr.id, after: { pause_id: r.rows[0].id, ...body, milestone: cur.rows[0].milestone_code } });
  return r.rows[0].id as string;
}

export async function decidePause(c: DbClient, p: Principal, pr: PrRow, pauseId: string, body: { decision: 'approve' | 'reject'; note?: string }, ctx: AuditCtx) {
  if (!pr.can_assign) throw forbidden('Approving SLA pauses requires pr.assign');
  const r = await c.query('SELECT * FROM sla_pauses WHERE id = $1 AND pr_id = $2 FOR UPDATE', [pauseId, pr.id]);
  if (!r.rowCount) throw notFound('SLA pause');
  const pause = r.rows[0];
  if (pause.status !== 'PENDING') throw conflict('PAUSE_DECIDED', 'This pause was already decided');
  if (pause.requested_by === p.id) throw forbidden('Maker-checker: the requester cannot approve their own pause', 'MAKER_CHECKER');
  if (body.decision === 'reject' && (!body.note || body.note.trim().length < 3)) throw badRequest('COMMENT_REQUIRED', 'A reason is required to reject');
  await c.query(`UPDATE sla_pauses SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1`,
    [pauseId, body.decision === 'approve' ? 'APPROVED' : 'REJECTED', p.id, body.note ?? null]);
  await writeAudit(c, { ...ctx, action: `pr.sla_pause_${body.decision}d`, entity: 'pr', entityId: pr.id, after: { pause_id: pauseId, note: body.note ?? null } });
}

export async function endPause(c: DbClient, p: Principal, pr: PrRow, pauseId: string, endDate: string | undefined, ctx: AuditCtx) {
  if (!pr.can_transition) throw forbidden('Missing permission pr.transition on this record');
  const r = await c.query('SELECT * FROM sla_pauses WHERE id = $1 AND pr_id = $2 FOR UPDATE', [pauseId, pr.id]);
  if (!r.rowCount) throw notFound('SLA pause');
  const pause = r.rows[0];
  if (pause.end_date) throw conflict('PAUSE_ENDED', 'This pause has already ended');
  if (pause.status === 'REJECTED') throw conflict('PAUSE_REJECTED', 'A rejected pause cannot be ended');
  const end = endDate ?? today();
  if (end < pause.start_date || end > today()) throw badRequest('INVALID_END', 'End date must be between the start date and today');
  await c.query('UPDATE sla_pauses SET end_date = $2 WHERE id = $1', [pauseId, end]);
  await writeAudit(c, { ...ctx, action: 'pr.sla_pause_ended', entity: 'pr', entityId: pr.id, after: { pause_id: pauseId, end_date: end } });
}

export async function slaOf(c: DbClient, prId: string) {
  const [ms, pauses, cal] = await Promise.all([
    c.query(`SELECT m.milestone_code AS code, m.seq, s.name_vi, s.name_en, s.committee_only, m.target_days, m.planned_start, m.planned_end,
                    m.actual_start, m.actual_end, m.status, m.skip_reason, u.full_name AS owner_name
               FROM pr_sla_milestones m JOIN sla_milestones s ON s.code = m.milestone_code LEFT JOIN users u ON u.id = m.owner_id
              WHERE m.pr_id = $1 ORDER BY m.seq`, [prId]),
    c.query(`SELECT sp.id, sp.milestone_code, sp.waiting_party, sp.reason, sp.evidence_document_id, sp.start_date, sp.end_date, sp.status,
                    sp.decision_note, rq.full_name AS requested_by_name, sp.requested_by, dc.full_name AS decided_by_name
               FROM sla_pauses sp JOIN users rq ON rq.id = sp.requested_by LEFT JOIN users dc ON dc.id = sp.decided_by
              WHERE sp.pr_id = $1 ORDER BY sp.created_at`, [prId]),
    loadCalendar(c),
  ]);
  if (!ms.rowCount) return null;
  const ratio = Number(await getSetting<number>(c, 'sla.at_risk_ratio', 0.8));
  const metrics = computeSla(ms.rows, pauses.rows, today(), cal, ratio > 0 && ratio <= 1 ? ratio : 0.8);
  const byCode = new Map(metrics.milestones.map((m) => [m.code, m]));
  return {
    milestones: ms.rows.map((m) => ({ ...m, ...byCode.get(m.code) })),
    pauses: pauses.rows,
    summary: { ...metrics, milestones: undefined },
  };
}

export function intakeTimeline(pr: Record<string, any>, cal?: WorkCalendar) {
  void cal;
  const days = (a: string | null, b: string | null) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 86400000) : null);
  return {
    ttns_submitted_date: pr.ttns_submitted_date, received_date: pr.received_date, docs_complete_date: pr.docs_complete_date, accepted_date: pr.accepted_date,
    days_to_complete_documents: days(pr.received_date, pr.docs_complete_date),
    days_to_accept: days(pr.docs_complete_date ?? pr.received_date, pr.accepted_date),
  };
}
