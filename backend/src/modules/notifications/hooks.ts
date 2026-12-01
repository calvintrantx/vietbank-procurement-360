/**
 * Điểm phát sự kiện từ các module nghiệp vụ. Mỗi hàm gọi TRONG transaction của nghiệp vụ, nên nếu nghiệp vụ rollback thì
 * thông báo / email cũng không được tạo.
 */
import type { DbClient } from '../../db/pool.js';
import type { Principal } from '../../core/rbac/policy.js';
import { emit, pendingApprovers, prContext } from './engine.js';

const DECISION_LABEL: Record<string, string> = {
  ACCEPT: 'Chấp nhận / Accepted', ACCEPT_WITH_CONDITIONS: 'Chấp nhận có điều kiện / Accepted with conditions',
  RETURN: 'Trả lại để làm rõ / Returned for clarification', REJECT: 'Từ chối / Rejected',
};
const ASSIGNMENT_LABEL: Record<string, string> = {
  PERMANENT: 'Vĩnh viễn / Permanent', TEMPORARY: 'Tạm thời / Temporary', LEAVE_COVER: 'Thay thế khi nghỉ phép / Leave cover',
};

export async function notifyPrReceived(c: DbClient, prId: string, actorId?: string | null) {
  const pc = await prContext(c, prId);
  return emit(c, { event: 'PR_RECEIVED', entity: 'pr', entityId: prId, vars: pc.vars, dyn: pc.dyn, actorId, dedupe: `${prId}:v${pc.pr.version}`, confidential: pc.confidential });
}

export async function notifyIntakeDecision(c: DbClient, p: Principal, prId: string, decision: string, info: { conditions?: string | null; comment?: string | null; missing?: string[] }) {
  const pc = await prContext(c, prId);
  const base = { entity: 'pr' as const, entityId: prId, dyn: pc.dyn, actorId: p.id, confidential: pc.confidential };
  const vars = { ...pc.vars, actor_name: p.fullName, decision: DECISION_LABEL[decision] ?? decision, conditions: info.conditions ?? '', reason: info.comment ?? '' };
  if (decision === 'RETURN') {
    return emit(c, { ...base, event: 'PR_MISSING_DOCUMENTS', vars: { ...vars, missing: (info.missing ?? []).join('; ') }, dedupe: `${prId}:v${pc.pr.version}:RETURN` });
  }
  return emit(c, { ...base, event: 'PR_INTAKE_DECISION', vars, dedupe: `${prId}:v${pc.pr.version}:${decision}` });
}

export async function notifyPrAssigned(c: DbClient, p: Principal, prId: string, fromUserId: string | null, reason?: string | null) {
  const pc = await prContext(c, prId);
  return emit(c, {
    event: 'PR_ASSIGNED', entity: 'pr', entityId: prId, vars: { ...pc.vars, reason: reason ?? '', actor_name: p.fullName },
    dyn: { ...pc.dyn, handover_from: fromUserId }, actorId: p.id, dedupe: `${prId}:v${pc.pr.version}:pic`, confidential: pc.confidential,
  });
}

export async function notifyPrSplit(c: DbClient, p: Principal, parentId: string, childId: string) {
  const pc = await prContext(c, parentId);
  const child = (await c.query('SELECT code FROM purchase_requests WHERE id = $1', [childId])).rows[0];
  return emit(c, {
    event: 'PR_SPLIT', entity: 'pr', entityId: parentId, vars: { ...pc.vars, child_code: child?.code ?? '' }, dyn: pc.dyn, actorId: p.id,
    dedupe: `${parentId}:split:${childId}`, confidential: pc.confidential,
  });
}

export async function notifyHandover(c: DbClient, p: Principal, handoverId: string) {
  const h = (await c.query(
    `SELECT h.*, fu.full_name AS from_name, fu.manager_id AS from_manager, tu.full_name AS to_name
       FROM handovers h JOIN users fu ON fu.id = h.from_user_id JOIN users tu ON tu.id = h.to_user_id WHERE h.id = $1`, [handoverId])).rows[0];
  return emit(c, {
    event: 'HANDOVER_CREATED', entity: 'handover', entityId: handoverId,
    vars: {
      from_name: h.from_name, to_name: h.to_name, assignment_type: ASSIGNMENT_LABEL[h.assignment_type] ?? h.assignment_type, valid_until: h.valid_until ?? '',
      pr_count: h.pr_count, task_count: h.task_count, reason: h.reason, code: '', title: `${h.from_name} / ${h.to_name}`,
    },
    dyn: { handover_from: h.from_user_id, handover_to: h.to_user_id, pic_manager: h.from_manager }, actorId: p.id, dedupe: handoverId,
  });
}

async function taskVars(c: DbClient, taskId: string) {
  const t = (await c.query('SELECT id, code, title, status, deadline, version, assignee_id, backup_assignee_id, assigned_by, created_by FROM tasks WHERE id = $1', [taskId])).rows[0];
  return t;
}
export async function notifyTaskAssigned(c: DbClient, p: Principal, taskId: string) {
  const t = await taskVars(c, taskId);
  if (!t.assignee_id && !t.backup_assignee_id) return null;
  return emit(c, {
    event: 'TASK_ASSIGNED', entity: 'task', entityId: taskId, vars: { code: t.code, title: t.title, status: t.status, deadline: t.deadline ?? '', actor_name: p.fullName },
    dyn: { assignee: t.assignee_id, backup_assignee: t.backup_assignee_id, creator: t.assigned_by ?? t.created_by }, actorId: p.id, dedupe: `${taskId}:v${t.version}:assign`,
  });
}
export async function notifyTaskCompleted(c: DbClient, p: Principal, taskId: string) {
  const t = await taskVars(c, taskId);
  return emit(c, {
    event: 'TASK_COMPLETED', entity: 'task', entityId: taskId, vars: { code: t.code, title: t.title, status: t.status, deadline: t.deadline ?? '', actor_name: p.fullName },
    dyn: { creator: t.assigned_by ?? t.created_by, assignee: t.assignee_id }, actorId: p.id, dedupe: `${taskId}:v${t.version}:done`,
  });
}

async function ttmsRow(c: DbClient, id: string) {
  return (await c.query('SELECT id, code, title, status, is_confidential, prepared_by FROM ttms WHERE id = $1', [id])).rows[0];
}
/** Bước duyệt đang chờ (sau khi trình hoặc sau mỗi lần duyệt chuyển bước). */
export async function notifyPendingApproval(c: DbClient, p: Principal, ttmsId: string) {
  const t = await ttmsRow(c, ttmsId);
  const steps = (await c.query(`SELECT id, stage FROM ttms_approvals WHERE ttms_id = $1 AND status = 'pending' ORDER BY id`, [ttmsId])).rows;
  if (!steps.length) return null;
  return emit(c, {
    event: 'PENDING_APPROVAL', entity: 'ttms', entityId: ttmsId, vars: { code: t.code, title: t.title, status: t.status, stage: steps[0].stage },
    dyn: { approvers: await pendingApprovers(c, ttmsId), creator: t.prepared_by }, actorId: p.id,
    dedupe: `${ttmsId}:${steps.map((s) => s.id).join(',')}`, confidential: !!t.is_confidential,
  });
}

/** Thông báo kết quả phê duyệt TTMS tới các PR liên quan (đơn vị yêu cầu xem được PR của mình). */
export async function notifyTtmsApproved(c: DbClient, p: Principal, ttmsId: string, kind: 'INTERNAL' | 'COMMITTEE', nextStatus: string) {
  const t = await ttmsRow(c, ttmsId);
  const prs = (await c.query(
    `SELECT DISTINCT l.pr_id FROM ttms_lines tl JOIN pr_line_items l ON l.id = tl.pr_line_id WHERE tl.ttms_id = $1`, [ttmsId])).rows;
  const next = nextStatus === 'COMMITTEE_REVIEW' ? 'Trình HĐQLMS / Procurement Committee approval' : 'Phát hành hợp đồng / PO - Contract / PO issuance';
  for (const r of prs) {
    const pc = await prContext(c, r.pr_id);
    await emit(c, {
      event: kind === 'INTERNAL' ? 'TTMS_INTERNAL_APPROVED' : 'TTMS_COMMITTEE_APPROVED', entity: 'pr', entityId: r.pr_id,
      vars: { ...pc.vars, ttms_code: t.code, next_step: next }, dyn: pc.dyn, actorId: p.id, dedupe: `${ttmsId}:${r.pr_id}:${kind}`,
      confidential: pc.confidential || !!t.is_confidential,
    });
  }
}

export async function notifyTtmsReturned(c: DbClient, p: Principal, ttmsId: string, comment: string | null) {
  const t = await ttmsRow(c, ttmsId);
  return emit(c, {
    event: 'TTMS_RETURNED', entity: 'ttms', entityId: ttmsId, vars: { code: t.code, title: t.title, status: t.status, reason: comment ?? '', actor_name: p.fullName },
    dyn: { creator: t.prepared_by }, actorId: p.id, dedupe: `${ttmsId}:${t.status}:${Date.now()}`, confidential: !!t.is_confidential,
  });
}

/** Kế hoạch: status mới sau thao tác. */
export async function notifyPlan(c: DbClient, p: Principal, planId: string, action: string, comment?: string | null) {
  const r = (await c.query('SELECT id, code, name, status, version, created_by FROM plan_items WHERE id = $1', [planId])).rows[0];
  const vars = { code: r.code, title: r.name, status: r.status, actor_name: p.fullName, reason: comment ?? '' };
  const base = { entity: 'plan' as const, entityId: planId, vars, dyn: { creator: r.created_by }, actorId: p.id };
  if ((action === 'submit' || action === 'unit_confirm') && r.status === 'UNIT_REVIEW') return emit(c, { ...base, event: 'PLAN_UNIT_REVIEW', dedupe: `${planId}:v${r.version}` });
  if ((action === 'submit' || action === 'unit_confirm') && r.status === 'SUBMITTED') return emit(c, { ...base, event: 'PLAN_SUBMITTED', dedupe: `${planId}:v${r.version}` });
  if (action === 'return' || action === 'unit_return') return emit(c, { ...base, event: 'PLAN_RETURNED', dedupe: `${planId}:v${r.version}` });
  return null;
}

/** Cảnh báo bảo mật (khoá tài khoản, truy cập bất thường...). */
export async function notifySecurity(c: DbClient, title: string, account: string, detail: string, dedupe: string) {
  return emit(c, { event: 'SECURITY_ALERT', vars: { title, code: account, reason: detail }, dedupe });
}

/** D-22: mỗi lần SUPER_ADMIN truy cập hồ sơ mật kiểu break-glass đều báo cho Auditor (người nhận cấu hình ở quy tắc BREAK_GLASS_ACCESS). */
export async function notifyBreakGlass(c: DbClient, p: Principal, access: { id: string; entityLabel: string; code: string; reason: string; expiresAt: string }) {
  return emit(c, {
    event: 'BREAK_GLASS_ACCESS', actorId: p.id, confidential: true,
    vars: { code: access.code, title: access.entityLabel, actor_name: p.fullName, reason: access.reason, deadline: access.expiresAt },
    dedupe: access.id,
  });
}
