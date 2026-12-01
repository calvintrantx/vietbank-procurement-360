/**
 * Phân công lại / bàn giao công việc (hàng loạt, tạm thời, vĩnh viễn, thay thế khi nghỉ phép) và khối lượng công việc.
 * Nguyên tắc: bàn giao KHÔNG reset SLA (mốc SLA giữ nguyên ngày bắt đầu; người phụ trách được ghi nhận tại thời điểm hoàn thành mốc).
 */
import type pg from 'pg';
import { withTx, type DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { prAccessCond, scopeOf, SqlParams, taskAccessCond, type Principal } from '../../core/rbac/policy.js';
import { writeAudit } from '../../core/audit.js';
import { getSetting } from '../../core/codes.js';
import type { AuditCtx } from '../pr/service.js';
import { computeSla } from '../sla/calendar.js';
import { loadCalendar, today } from '../pr/intake-sla.js';
import { recordAssignment } from './history.js';
import { notifyHandover } from '../notifications/hooks.js';
import { assertNotTtnsBudgetApprover } from '../ttns/service.js';
export { recordAssignment };

export const ASSIGNMENT_TYPES = ['PERMANENT', 'TEMPORARY', 'LEAVE_COVER'] as const;
export type AssignmentType = (typeof ASSIGNMENT_TYPES)[number];
const OPEN_PR = `('CLOSED','CANCELLED')`;
const OPEN_TASK = `('todo','in_progress','blocked')`;

/** Người nhận phải còn hoạt động, có quyền xử lý PR (pr.transition) và nằm trong phạm vi phân công của người thực hiện. */
async function assertAssignee(c: DbClient, p: Principal, userId: string, needPr: boolean) {
  const u = await c.query(`SELECT id, team_id, department_id FROM users WHERE id = $1 AND deleted_at IS NULL AND status = 'active'`, [userId]);
  if (!u.rowCount) throw badRequest('INVALID_USER', 'The receiving user must be active');
  if (needPr) {
    const ok = await c.query(
      `SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = $1 AND rp.permission_code = 'pr.transition'`, [userId]);
    if (!ok.rowCount) throw unprocessable('ASSIGNEE_NOT_PROCUREMENT', 'The receiving user cannot process purchase requests (needs pr.transition)');
  }
  const scope = scopeOf(p, needPr ? 'pr.assign' : 'task.assign');
  const inScope = scope === 'all'
    || (scope === 'department' && (u.rows[0].department_id === p.departmentId || (!!p.teamId && u.rows[0].team_id === p.teamId)))
    || (scope === 'team' && !!p.teamId && u.rows[0].team_id === p.teamId);
  if (!inScope) throw forbidden('The receiving user is outside your assignment scope', 'ASSIGN_OUT_OF_SCOPE');
}

export interface HandoverInput {
  from_user_id: string; to_user_id: string; assignment_type: AssignmentType; valid_until?: string | null; reason: string;
  pr_ids?: string[]; include_tasks?: boolean; task_ids?: string[]; checklist?: { item: string; done: boolean }[];
}

/**
 * Bàn giao hàng loạt PR (vai trò PIC / Backup PIC) và Task đang mở từ người A sang người B.
 * - Mặc định: mọi PR đang mở mà A là PIC/Backup và nằm trong phạm vi pr.assign của người thực hiện; mọi task đang mở của A trong phạm vi task.assign.
 * - Nếu B đang là Backup của PR mà A là PIC: hoán đổi (B thành PIC, A thành Backup).
 * - TEMPORARY / LEAVE_COVER bắt buộc ngày trả lại; hệ thống tự hoàn nguyên khi quá hạn (nếu chưa ai đổi lại).
 */
export async function createHandover(c: DbClient, p: Principal, b: HandoverInput, ctx: AuditCtx) {
  if (!scopeOf(p, 'pr.assign') && !scopeOf(p, 'task.assign')) throw forbidden('Handover requires pr.assign or task.assign');
  if (b.from_user_id === b.to_user_id) throw badRequest('SAME_USER', 'Source and receiving user must differ');
  const reason = b.reason?.trim();
  if (!reason || reason.length < 5) throw badRequest('REASON_REQUIRED', 'A handover reason is required');
  if (b.assignment_type !== 'PERMANENT') {
    if (!b.valid_until) throw badRequest('VALID_UNTIL_REQUIRED', 'Temporary handovers need a return date');
    if (b.valid_until < today()) throw badRequest('INVALID_VALID_UNTIL', 'Return date cannot be in the past');
  }
  const validUntil = b.assignment_type === 'PERMANENT' ? null : b.valid_until!;
  const from = await c.query(`SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL`, [b.from_user_id]);
  if (!from.rowCount) throw badRequest('INVALID_USER', 'Unknown source user');

  // PR trong phạm vi pr.assign
  let prs: { id: string; pic_id: string | null; backup_pic_id: string | null }[] = [];
  if (scopeOf(p, 'pr.assign')) {
    const params = new SqlParams();
    const fromP = params.add(b.from_user_id);
    let filter = '';
    if (b.pr_ids?.length) filter = `AND pr.id = ANY(${params.add(b.pr_ids)}::uuid[])`;
    const r = await c.query(
      `SELECT pr.id, pr.pic_id, pr.backup_pic_id FROM purchase_requests pr
        WHERE pr.deleted_at IS NULL AND pr.status NOT IN ${OPEN_PR} AND (pr.pic_id = ${fromP} OR pr.backup_pic_id = ${fromP}) ${filter}
          AND ${prAccessCond(p, 'pr.assign', 'pr', params)}
        ORDER BY pr.code FOR UPDATE OF pr`, params.values);
    prs = r.rows;
    if (b.pr_ids?.length && prs.length !== new Set(b.pr_ids).size) throw notFound('One or more purchase requests');
  } else if (b.pr_ids?.length) throw forbidden('Handing over purchase requests requires pr.assign');

  let tasks: { id: string; assignee_id: string | null; backup_assignee_id: string | null }[] = [];
  if (b.include_tasks !== false && scopeOf(p, 'task.assign')) {
    const params = new SqlParams();
    const fromP = params.add(b.from_user_id);
    let filter = '';
    if (b.task_ids?.length) filter = `AND t.id = ANY(${params.add(b.task_ids)}::uuid[])`;
    const r = await c.query(
      `SELECT t.id, t.assignee_id, t.backup_assignee_id FROM tasks t
        WHERE t.deleted_at IS NULL AND t.status IN ${OPEN_TASK} AND (t.assignee_id = ${fromP} OR t.backup_assignee_id = ${fromP}) ${filter}
          AND ${taskAccessCond(p, 'task.assign', 't', params)}
        ORDER BY t.code FOR UPDATE OF t`, params.values);
    tasks = r.rows;
    if (b.task_ids?.length && tasks.length !== new Set(b.task_ids).size) throw notFound('One or more tasks');
  }
  if (!prs.length && !tasks.length) throw unprocessable('NOTHING_TO_HAND_OVER', 'No open purchase requests or tasks in your scope for this user');
  await assertAssignee(c, p, b.to_user_id, prs.length > 0);

  const h = await c.query(
    `INSERT INTO handovers (from_user_id, to_user_id, assignment_type, valid_until, reason, checklist, created_by)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING id`,
    [b.from_user_id, b.to_user_id, b.assignment_type, validUntil, reason, JSON.stringify(b.checklist ?? []), p.id]);
  const hid = h.rows[0].id as string;
  const base = { type: b.assignment_type, validUntil, reason, handoverId: hid, by: p.id } as const;
  let prCount = 0;
  for (const pr of prs) {
    let pic = pr.pic_id; let backup = pr.backup_pic_id;
    if (pr.pic_id === b.from_user_id) { pic = b.to_user_id; if (backup === b.to_user_id) backup = b.from_user_id; } else if (pr.backup_pic_id === b.from_user_id) { if (pic === b.to_user_id) continue; backup = b.to_user_id; }
    if (pic !== pr.pic_id) await recordAssignment(c, { ...base, entity: 'pr', entityId: pr.id, field: 'pic_id', from: pr.pic_id, to: pic });
    if (backup !== pr.backup_pic_id) await recordAssignment(c, { ...base, entity: 'pr', entityId: pr.id, field: 'backup_pic_id', from: pr.backup_pic_id, to: backup });
    await c.query(`UPDATE purchase_requests SET pic_id = $2, backup_pic_id = $3, updated_by = $4, updated_at = now(), version = version + 1 WHERE id = $1`, [pr.id, pic, backup, p.id]);
    await assertNotTtnsBudgetApprover(c, pr.id, p.id, 'ASSIGN');
    prCount++;
  }
  let taskCount = 0;
  for (const t of tasks) {
    let a = t.assignee_id; let bk = t.backup_assignee_id;
    if (t.assignee_id === b.from_user_id) { a = b.to_user_id; if (bk === b.to_user_id) bk = b.from_user_id; } else { if (a === b.to_user_id) continue; bk = b.to_user_id; }
    if (a !== t.assignee_id) await recordAssignment(c, { ...base, entity: 'task', entityId: t.id, field: 'assignee_id', from: t.assignee_id, to: a });
    if (bk !== t.backup_assignee_id) await recordAssignment(c, { ...base, entity: 'task', entityId: t.id, field: 'backup_assignee_id', from: t.backup_assignee_id, to: bk });
    await c.query(`UPDATE tasks SET assignee_id = $2, backup_assignee_id = $3, assigned_by = $4, updated_by = $4, updated_at = now(), version = version + 1 WHERE id = $1`, [t.id, a, bk, p.id]);
    taskCount++;
  }
  await c.query('UPDATE handovers SET pr_count = $2, task_count = $3 WHERE id = $1', [hid, prCount, taskCount]);
  await writeAudit(c, { ...ctx, action: 'assignment.handover_created', entity: 'handover', entityId: hid,
    after: { from_user_id: b.from_user_id, to_user_id: b.to_user_id, assignment_type: b.assignment_type, valid_until: validUntil, reason, pr_count: prCount, task_count: taskCount } });
  await notifyHandover(c, p, hid);
  return hid;
}

/**
 * Hoàn nguyên bàn giao tạm thời: chỉ trả lại những phân công chưa bị ai thay đổi tiếp (giá trị hiện tại vẫn là giá trị bàn giao).
 * actor = null: hệ thống tự hoàn nguyên khi quá hạn.
 */
export async function revertHandover(c: DbClient, p: Principal | null, handoverId: string, ctx: AuditCtx) {
  const params = new SqlParams();
  const idP = params.add(handoverId);
  const h = await c.query(`SELECT h.* FROM handovers h WHERE h.id = ${idP} AND ${p ? handoverCond(p, params) : 'TRUE'} FOR UPDATE OF h`, params.values);
  if (!h.rowCount) throw notFound('Handover');
  const ho = h.rows[0];
  if (p && !scopeOf(p, 'pr.assign') && !scopeOf(p, 'task.assign')) throw forbidden('Reverting a handover requires pr.assign or task.assign');
  if (ho.assignment_type === 'PERMANENT') throw conflict('HANDOVER_PERMANENT', 'A permanent handover cannot be reverted; create a new handover instead');
  const rows = (await c.query('SELECT * FROM assignment_history WHERE handover_id = $1 AND reverted_at IS NULL ORDER BY id', [handoverId])).rows;
  if (!rows.length) throw conflict('HANDOVER_REVERTED', 'This handover was already reverted');
  const byEntity = new Map<string, typeof rows>();
  for (const r of rows) byEntity.set(`${r.entity}:${r.entity_id}`, [...(byEntity.get(`${r.entity}:${r.entity_id}`) ?? []), r]);
  let reverted = 0; let skipped = 0;
  for (const [key, list] of byEntity) {
    const [entity, id] = key.split(':');
    const table = entity === 'pr' ? 'purchase_requests' : 'tasks';
    const [f1, f2] = entity === 'pr' ? ['pic_id', 'backup_pic_id'] : ['assignee_id', 'backup_assignee_id'];
    const cur = (await c.query(`SELECT ${f1} AS a, ${f2} AS b, status FROM ${table} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    const next = { [f1]: cur.a, [f2]: cur.b } as Record<string, string | null>;
    const ok = list.every((r) => next[r.field] === r.to_user_id);
    const closed = entity === 'pr' ? ['CLOSED', 'CANCELLED'].includes(cur.status) : ['done', 'cancelled'].includes(cur.status);
    if (!ok || closed) { skipped += list.length; continue; }
    for (const r of list) next[r.field] = r.from_user_id;
    await c.query(`UPDATE ${table} SET ${f1} = $2, ${f2} = $3, updated_at = now(), version = version + 1 WHERE id = $1`, [id, next[f1], next[f2]]);
    await c.query(`UPDATE assignment_history SET reverted_at = now() WHERE id = ANY($1::bigint[])`, [list.map((r) => r.id)]);
    reverted += list.length;
  }
  // Dòng bị bỏ qua cũng đánh dấu để không thử lại mãi
  await c.query('UPDATE assignment_history SET reverted_at = COALESCE(reverted_at, now()) WHERE handover_id = $1', [handoverId]);
  await writeAudit(c, { ...ctx, ...(p ? {} : { actorUsername: 'system' }), action: p ? 'assignment.handover_reverted' : 'assignment.handover_auto_reverted',
    entity: 'handover', entityId: handoverId, after: { reverted, skipped } });
  return { reverted, skipped };
}

/** Tự hoàn nguyên các bàn giao tạm thời đã quá ngày trả lại. Gọi định kỳ từ server; mỗi bàn giao một transaction. */
export async function revertExpiredHandovers(pool: pg.Pool, log?: (msg: string, err?: unknown) => void) {
  const r = await pool.query(
    `SELECT DISTINCT h.id FROM handovers h JOIN assignment_history ah ON ah.handover_id = h.id
      WHERE h.assignment_type <> 'PERMANENT' AND h.valid_until < CURRENT_DATE AND ah.reverted_at IS NULL`);
  let n = 0;
  for (const row of r.rows) {
    try {
      await withTx(pool, (c) => revertHandover(c, null, row.id, { actorUsername: 'system' } as AuditCtx));
      n++;
    } catch (err) { log?.(`Auto-revert of handover ${row.id} failed`, err); }
  }
  return n;
}

export async function acknowledgeHandover(c: DbClient, p: Principal, id: string, checklist: { item: string; done: boolean }[] | undefined, ctx: AuditCtx) {
  const h = await c.query('SELECT * FROM handovers WHERE id = $1 FOR UPDATE', [id]);
  if (!h.rowCount) throw notFound('Handover');
  if (h.rows[0].to_user_id !== p.id) throw notFound('Handover');
  if (h.rows[0].acknowledged_at) throw conflict('ALREADY_ACKNOWLEDGED', 'Already acknowledged');
  await c.query(`UPDATE handovers SET acknowledged_at = now(), checklist = COALESCE($2::jsonb, checklist) WHERE id = $1`, [id, checklist ? JSON.stringify(checklist) : null]);
  await writeAudit(c, { ...ctx, action: 'assignment.handover_acknowledged', entity: 'handover', entityId: id, after: { checklist: checklist ?? null } });
}

/** Danh sách bàn giao: người liên quan (giao / nhận / tạo) hoặc người có pr.assign theo phạm vi. */
function handoverCond(p: Principal, params: SqlParams): string {
  const scope = scopeOf(p, 'pr.assign');
  if (scope === 'all') return 'TRUE';
  const me = params.add(p.id);
  const cond = `(h.from_user_id = ${me} OR h.to_user_id = ${me} OR h.created_by = ${me})`;
  if (scope === 'department' && p.departmentId) {
    const dept = params.add(p.departmentId);
    return `(${cond} OR EXISTS (SELECT 1 FROM users tu WHERE tu.id IN (h.from_user_id, h.to_user_id) AND tu.department_id = ${dept}))`;
  }
  if ((scope === 'team' || scope === 'department') && p.teamId) {
    const team = params.add(p.teamId);
    return `(${cond} OR EXISTS (SELECT 1 FROM users tu WHERE tu.id IN (h.from_user_id, h.to_user_id) AND tu.team_id = ${team}))`;
  }
  return cond;
}

export async function listHandovers(c: DbClient, p: Principal) {
  const params = new SqlParams();
  const cond = handoverCond(p, params);
  const r = await c.query(
    `SELECT h.id, h.from_user_id, fu.full_name AS from_name, h.to_user_id, tu2.full_name AS to_name, h.assignment_type, h.valid_until, h.reason,
            h.checklist, h.pr_count, h.task_count, h.created_at, cu.full_name AS created_by_name, h.acknowledged_at,
            (SELECT count(*)::int FROM assignment_history ah WHERE ah.handover_id = h.id AND ah.reverted_at IS NULL) AS active_assignments,
            (h.assignment_type <> 'PERMANENT' AND h.valid_until < CURRENT_DATE) AS expired
       FROM handovers h JOIN users fu ON fu.id = h.from_user_id JOIN users tu2 ON tu2.id = h.to_user_id JOIN users cu ON cu.id = h.created_by
      WHERE ${cond} ORDER BY h.created_at DESC LIMIT 200`, params.values);
  return r.rows;
}

/** Lịch sử phân công của 1 PR / Task (người gọi đã được kiểm tra quyền đọc bản ghi). */
export async function assignmentHistory(c: DbClient, entity: 'pr' | 'task', id: string) {
  const r = await c.query(
    `SELECT ah.id, ah.field, ah.from_user_id, fu.full_name AS from_name, ah.to_user_id, tu.full_name AS to_name, ah.assignment_type, ah.valid_until,
            ah.reason, ah.handover_id, ah.changed_at, cu.full_name AS changed_by_name, ah.reverted_at
       FROM assignment_history ah LEFT JOIN users fu ON fu.id = ah.from_user_id LEFT JOIN users tu ON tu.id = ah.to_user_id JOIN users cu ON cu.id = ah.changed_by
      WHERE ah.entity = $1 AND ah.entity_id = $2 ORDER BY ah.id`, [entity, id]);
  return r.rows;
}

/**
 * Khối lượng công việc theo người (Phòng Mua sắm). Phạm vi: pr.assign all -> mọi người xử lý PR; team/department -> cùng team; còn lại -> chính mình.
 * Điểm tải = PR chủ trì x 1 + PR dự phòng x 0,3 + task mở x 0,5 (GIẢ LẬP, cấu hình tại workload.weights / workload.thresholds).
 */
export async function workload(c: DbClient, p: Principal) {
  const scope = scopeOf(p, 'pr.assign');
  const params = new SqlParams();
  let userCond: string;
  if (scope === 'all') userCond = 'TRUE';
  else if ((scope === 'team' || scope === 'department') && p.teamId) userCond = `u.team_id = ${params.add(p.teamId)}`;
  else userCond = `u.id = ${params.add(p.id)}`;
  const users = (await c.query(
    `SELECT u.id, u.full_name, u.username, u.team_id, t.code AS team_code FROM users u LEFT JOIN teams t ON t.id = u.team_id
      WHERE u.deleted_at IS NULL AND u.status = 'active' AND ${userCond}
        AND EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id AND rp.permission_code = 'pr.transition')
      ORDER BY t.code NULLS LAST, u.full_name`, params.values)).rows;
  if (!users.length) return { items: [], thresholds: null };
  const ids = users.map((u) => u.id);
  const [prs, tasks, slaRows, pauses, covers, cal, weights, thresholds] = await Promise.all([
    c.query(`SELECT pic_id, backup_pic_id, (deadline IS NOT NULL AND deadline < CURRENT_DATE) AS overdue FROM purchase_requests
              WHERE deleted_at IS NULL AND status NOT IN ${OPEN_PR} AND (pic_id = ANY($1::uuid[]) OR backup_pic_id = ANY($1::uuid[]))`, [ids]),
    c.query(`SELECT assignee_id, (deadline IS NOT NULL AND deadline < CURRENT_DATE) AS overdue FROM tasks
              WHERE deleted_at IS NULL AND status IN ${OPEN_TASK} AND assignee_id = ANY($1::uuid[])`, [ids]),
    c.query(`SELECT pr.pic_id, m.pr_id, m.milestone_code AS code, m.seq, m.target_days, m.status, m.actual_start, m.actual_end, m.planned_end
               FROM pr_sla_milestones m JOIN purchase_requests pr ON pr.id = m.pr_id
              WHERE m.status = 'IN_PROGRESS' AND pr.deleted_at IS NULL AND pr.status NOT IN ${OPEN_PR} AND pr.pic_id = ANY($1::uuid[])`, [ids]),
    c.query(`SELECT sp.pr_id, sp.milestone_code, sp.waiting_party, sp.start_date, sp.end_date, sp.status FROM sla_pauses sp
               JOIN purchase_requests pr ON pr.id = sp.pr_id WHERE sp.status = 'APPROVED' AND pr.pic_id = ANY($1::uuid[])`, [ids]),
    c.query(`SELECT h.from_user_id, h.to_user_id, h.assignment_type FROM handovers h
              WHERE h.assignment_type <> 'PERMANENT' AND h.valid_until >= CURRENT_DATE
                AND EXISTS (SELECT 1 FROM assignment_history ah WHERE ah.handover_id = h.id AND ah.reverted_at IS NULL)`),
    loadCalendar(c),
    getSetting<{ pic: number; backup: number; task: number }>(c, 'workload.weights', { pic: 1, backup: 0.3, task: 0.5 }),
    getSetting<{ normal: number; high: number; overload: number }>(c, 'workload.thresholds', { normal: 5, high: 10, overload: 15 }),
  ]);
  const t = today();
  const items = users.map((u) => {
    const mine = prs.rows.filter((r) => r.pic_id === u.id);
    const backup = prs.rows.filter((r) => r.backup_pic_id === u.id);
    const myTasks = tasks.rows.filter((r) => r.assignee_id === u.id);
    let slaOverdue = 0; let slaAtRisk = 0;
    for (const m of slaRows.rows.filter((r) => r.pic_id === u.id)) {
      const st = computeSla([m], pauses.rows.filter((x) => x.pr_id === m.pr_id), t, cal).milestones[0].state;
      if (st === 'OVERDUE') slaOverdue++; else if (st === 'AT_RISK') slaAtRisk++;
    }
    const score = Math.round((mine.length * weights.pic + backup.length * weights.backup + myTasks.length * weights.task) * 10) / 10;
    const level = score >= thresholds.overload ? 'OVERLOAD' : score >= thresholds.high ? 'HIGH' : score >= thresholds.normal ? 'NORMAL' : 'LOW';
    return {
      user_id: u.id, full_name: u.full_name, username: u.username, team_code: u.team_code,
      pr_pic_open: mine.length, pr_backup_open: backup.length, pr_overdue: mine.filter((r) => r.overdue).length,
      tasks_open: myTasks.length, tasks_overdue: myTasks.filter((r) => r.overdue).length,
      sla_overdue: slaOverdue, sla_at_risk: slaAtRisk,
      covering_for: covers.rows.filter((h) => h.to_user_id === u.id).length,
      on_leave: covers.rows.some((h) => h.from_user_id === u.id && h.assignment_type === 'LEAVE_COVER'),
      load_score: score, load_level: level,
    };
  });
  return { items, weights, thresholds };
}
