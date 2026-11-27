import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { scopeOf, SqlParams, taskAccessCond, taskScopeCond, type Principal } from '../../core/rbac/policy.js';
import { diff, writeAudit } from '../../core/audit.js';
import { loadPr, nextCode, type AuditCtx } from '../pr/service.js';
import { recordAssignment } from '../assignments/history.js';
import { notifyTaskAssigned, notifyTaskCompleted } from '../notifications/hooks.js';

export const TASK_STATUSES = ['todo', 'in_progress', 'blocked', 'done', 'cancelled'] as const;

export const TASK_SELECT = `
  t.id, t.code, t.pr_id, pr.code AS pr_code, t.parent_task_id, pt.code AS parent_code, t.title, t.description, t.status, t.priority,
  t.assignee_id, au.full_name AS assignee_name, t.backup_assignee_id, bu.full_name AS backup_assignee_name,
  t.assigned_by, ab.full_name AS assigned_by_name, t.assigned_date, t.deadline, t.completed_date, t.progress,
  t.created_by, t.version, t.created_at, t.updated_at,
  (t.deadline IS NOT NULL AND t.deadline < CURRENT_DATE AND t.status NOT IN ('done','cancelled')) AS is_overdue,
  CASE WHEN t.deadline IS NOT NULL THEN t.deadline - CURRENT_DATE END AS days_to_deadline,
  (SELECT count(*) FROM tasks st WHERE st.parent_task_id = t.id AND st.deleted_at IS NULL)::int AS subtask_count,
  (SELECT count(*) FROM tasks st WHERE st.parent_task_id = t.id AND st.deleted_at IS NULL AND st.status IN ('done','cancelled'))::int AS subtask_done,
  (SELECT count(*) FROM task_checklist_items ci WHERE ci.task_id = t.id)::int AS checklist_count,
  (SELECT count(*) FROM task_checklist_items ci WHERE ci.task_id = t.id AND ci.is_done)::int AS checklist_done`;

export const TASK_JOINS = `
  FROM tasks t
  LEFT JOIN purchase_requests pr ON pr.id = t.pr_id
  LEFT JOIN tasks pt ON pt.id = t.parent_task_id
  LEFT JOIN users au ON au.id = t.assignee_id
  LEFT JOIN users bu ON bu.id = t.backup_assignee_id
  LEFT JOIN users ab ON ab.id = t.assigned_by`;

const FLAGS = { can_update: 'task.update', can_assign: 'task.assign', can_delete: 'task.delete', can_comment: 'task.comment' } as const;

export function normaliseTask(row: Record<string, any>): Record<string, any> {
  return { ...row, days_to_deadline: row.days_to_deadline == null ? null : Number(row.days_to_deadline) };
}

export async function loadTask(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const params = new SqlParams();
  const idP = params.add(id);
  const flags = Object.entries(FLAGS).map(([f, perm]) => `COALESCE(${taskScopeCond(p, perm, 't', params)}, false) AS ${f}`).join(', ');
  const r = await c.query(
    `SELECT ${TASK_SELECT}, ${flags} ${TASK_JOINS}
      WHERE t.id = ${idP} AND t.deleted_at IS NULL AND ${taskAccessCond(p, 'task.read', 't', params)} ${forUpdate ? 'FOR UPDATE OF t' : ''}`,
    params.values);
  if (!r.rowCount) throw notFound('Task');
  return normaliseTask(r.rows[0]);
}

/** Người được giao phải nằm trong phạm vi task.assign của người giao (own: chính mình; team: cùng team; department: cùng khối). */
async function assertCanAssignTo(c: DbClient, p: Principal, userId: string | null | undefined) {
  if (!userId) return;
  const u = await c.query(`SELECT team_id, department_id FROM users WHERE id = $1 AND deleted_at IS NULL AND status = 'active'`, [userId]);
  if (!u.rowCount) throw badRequest('INVALID_USER', 'Assignee must be an active user');
  if (userId === p.id) return;
  const scope = scopeOf(p, 'task.assign');
  const ok = scope === 'all'
    || (scope === 'department' && (u.rows[0].department_id === p.departmentId || (p.teamId && u.rows[0].team_id === p.teamId)))
    || (scope === 'team' && !!p.teamId && u.rows[0].team_id === p.teamId);
  if (!ok) throw forbidden('You cannot assign tasks to this user', 'ASSIGN_OUT_OF_SCOPE');
}

function validateDates(assigned: string | null, completed: string | null) {
  const today = new Date().toISOString().slice(0, 10);
  if (completed && completed > today) throw badRequest('INVALID_COMPLETED_DATE', 'Completed date cannot be in the future');
  if (completed && assigned && completed < assigned) throw badRequest('INVALID_COMPLETED_DATE', 'Completed date cannot be before the assigned date');
}

export interface TaskInput {
  title?: string; description?: string | null; pr_id?: string | null; parent_task_id?: string | null;
  status?: (typeof TASK_STATUSES)[number]; priority?: string; assignee_id?: string | null; backup_assignee_id?: string | null;
  assigned_date?: string; deadline?: string | null; completed_date?: string | null; progress?: number;
}

export async function createTask(c: DbClient, p: Principal, input: TaskInput & { title: string }, ctx: AuditCtx) {
  if (!('task.create' in p.perms)) throw forbidden('Missing permission task.create');
  const assignee = input.assignee_id === undefined ? p.id : input.assignee_id;
  await assertCanAssignTo(c, p, assignee);
  await assertCanAssignTo(c, p, input.backup_assignee_id);
  if (assignee && input.backup_assignee_id && assignee === input.backup_assignee_id) throw badRequest('ASSIGNEE_EQUALS_BACKUP', 'Assignee and backup must differ');
  let prId = input.pr_id ?? null;
  if (input.parent_task_id) {
    const parent = await loadTask(c, p, input.parent_task_id);
    if (parent.parent_task_id) throw badRequest('MAX_DEPTH', 'Subtasks can only be one level deep');
    prId = prId ?? parent.pr_id;
  }
  if (prId) await loadPr(c, p, prId); // phải thấy được PR mới gắn task vào PR
  const status = input.status ?? 'todo';
  const assignedDate = input.assigned_date ?? new Date().toISOString().slice(0, 10);
  const completed = status === 'done' ? (input.completed_date ?? new Date().toISOString().slice(0, 10)) : null;
  validateDates(assignedDate, completed);
  if (input.deadline && input.deadline < assignedDate) throw badRequest('INVALID_DEADLINE', 'Deadline cannot be before the assigned date');
  const code = await nextCode(c, 'task');
  const r = await c.query(
    `INSERT INTO tasks (code, pr_id, parent_task_id, title, description, status, priority, assignee_id, backup_assignee_id, assigned_by,
                        assigned_date, deadline, completed_date, progress, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) RETURNING id`,
    [code, prId, input.parent_task_id ?? null, input.title, input.description ?? null, status, input.priority ?? 'normal',
     assignee, input.backup_assignee_id ?? null, assignee ? p.id : null, assignedDate, input.deadline ?? null, completed,
     status === 'done' ? 100 : (input.progress ?? 0), p.id]);
  for (const [f, v] of [['assignee_id', assignee], ['backup_assignee_id', input.backup_assignee_id ?? null]] as const) {
    if (v) await recordAssignment(c, { entity: 'task', entityId: r.rows[0].id, field: f, from: null, to: v, type: 'INITIAL', by: p.id });
  }
  await notifyTaskAssigned(c, p, r.rows[0].id);
  const task = await loadTask(c, p, r.rows[0].id);
  await writeAudit(c, { ...ctx, action: 'task.created', entity: 'task', entityId: task.id, after: strip(task) });
  return task;
}

const strip = (row: Record<string, any>) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('can_') && !k.endsWith('_name') && !k.endsWith('_count') && !k.endsWith('_done')));

export async function updateTask(c: DbClient, p: Principal, id: string, input: TaskInput & { version: number; deadline_change_reason?: string; assignment_reason?: string }, ctx: AuditCtx) {
  const t = await loadTask(c, p, id, true);
  if (!t.can_update && !t.can_assign) throw forbidden('Missing permission task.update on this task');
  if (t.version !== input.version) throw conflict('VERSION_CONFLICT', 'The task was modified by someone else. Reload and try again.', { currentVersion: t.version });

  const selfManaged = t.created_by === p.id && t.assignee_id === p.id;
  const changes: Record<string, unknown> = {};
  // Trường người thực hiện được cập nhật hằng ngày
  for (const f of ['status', 'progress', 'completed_date', 'description'] as const) {
    if (input[f] !== undefined && input[f] !== t[f]) {
      if (!t.can_update) throw forbidden(`Updating ${f} requires task.update`);
      changes[f] = input[f];
    }
  }
  // Trường điều phối: chỉ người có task.assign (hoặc task tự quản của chính mình)
  for (const f of ['title', 'priority', 'deadline', 'assigned_date', 'pr_id'] as const) {
    if (input[f] !== undefined && input[f] !== t[f]) {
      if (!t.can_assign && !selfManaged) throw forbidden(`Changing ${f} requires task.assign`, 'ASSIGN_NOT_ALLOWED');
      changes[f] = input[f];
    }
  }
  for (const f of ['assignee_id', 'backup_assignee_id'] as const) {
    if (input[f] !== undefined && input[f] !== t[f]) {
      if (!t.can_assign) throw forbidden(`Changing ${f} requires task.assign`, 'ASSIGN_NOT_ALLOWED');
      await assertCanAssignTo(c, p, input[f]);
      changes[f] = input[f];
    }
  }
  const nextAssignee = ('assignee_id' in changes ? changes.assignee_id : t.assignee_id) as string | null;
  const nextBackup = ('backup_assignee_id' in changes ? changes.backup_assignee_id : t.backup_assignee_id) as string | null;
  if (nextAssignee && nextBackup && nextAssignee === nextBackup) throw badRequest('ASSIGNEE_EQUALS_BACKUP', 'Assignee and backup must differ');
  if ('assignee_id' in changes) changes.assigned_by = p.id;
  if (changes.pr_id) await loadPr(c, p, changes.pr_id as string);

  const nextStatus = (changes.status ?? t.status) as string;
  if (changes.status === 'done') {
    const open = await c.query(`SELECT count(*)::int AS n FROM tasks WHERE parent_task_id = $1 AND deleted_at IS NULL AND status NOT IN ('done','cancelled')`, [id]);
    if (open.rows[0].n > 0) throw conflict('SUBTASKS_OPEN', 'All subtasks must be done or cancelled first');
    changes.completed_date ??= t.completed_date ?? new Date().toISOString().slice(0, 10);
    changes.progress = 100;
  } else if (changes.status && t.status === 'done') {
    changes.completed_date = null;
  }
  if (nextStatus !== 'done' && changes.completed_date) throw badRequest('INVALID_COMPLETED_DATE', 'Completed date is only allowed when status is done');
  validateDates((changes.assigned_date ?? t.assigned_date) as string, (changes.completed_date === undefined ? t.completed_date : changes.completed_date) as string | null);
  const nextDeadline = (changes.deadline === undefined ? t.deadline : changes.deadline) as string | null;
  if (nextDeadline && nextDeadline < ((changes.assigned_date ?? t.assigned_date) as string)) throw badRequest('INVALID_DEADLINE', 'Deadline cannot be before the assigned date');

  if ('deadline' in changes && t.deadline) {
    const reason = input.deadline_change_reason?.trim();
    if (!reason || reason.length < 5) throw badRequest('DEADLINE_REASON_REQUIRED', 'A reason (min 5 characters) is required to change the deadline');
    await c.query(`INSERT INTO deadline_changes (entity, entity_id, old_deadline, new_deadline, reason, changed_by) VALUES ('task',$1,$2,$3,$4,$5)`,
      [id, t.deadline, changes.deadline, reason, p.id]);
  }
  if (!Object.keys(changes).length) return t;
  const vals: unknown[] = [id];
  const sets = Object.entries(changes).map(([k, v]) => { vals.push(v); return `${k} = $${vals.length}`; });
  vals.push(p.id);
  await c.query(`UPDATE tasks SET ${sets.join(', ')}, updated_by = $${vals.length}, updated_at = now(), version = version + 1 WHERE id = $1`, vals);
  for (const f of ['assignee_id', 'backup_assignee_id'] as const) {
    if (f in changes) {
      await recordAssignment(c, { entity: 'task', entityId: id, field: f, from: t[f] ?? null, to: (changes[f] as string | null) ?? null,
        type: t[f] ? 'PERMANENT' : 'INITIAL', reason: input.assignment_reason?.trim() || null, by: p.id });
    }
  }
  if ('assignee_id' in changes || 'backup_assignee_id' in changes) await notifyTaskAssigned(c, p, id);
  if (changes.status === 'done' && t.status !== 'done') await notifyTaskCompleted(c, p, id);
  const after = await loadTask(c, p, id);
  const d = diff(strip(t), strip(after));
  delete d.before.version; delete d.after.version; delete d.before.updated_at; delete d.after.updated_at;
  await writeAudit(c, { ...ctx, action: 'task.updated', entity: 'task', entityId: id, before: d.before, after: d.after });
  return after;
}

export async function deleteTask(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  const t = await loadTask(c, p, id, true);
  if (!t.can_delete) throw forbidden('Missing permission task.delete on this task');
  await c.query('UPDATE tasks SET deleted_at = now(), deleted_by = $2 WHERE id = $1 OR parent_task_id = $1', [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'task.deleted', entity: 'task', entityId: id, before: strip(t) });
}

export async function taskDetail(c: DbClient, p: Principal, id: string) {
  const t = await loadTask(c, p, id);
  const params = new SqlParams();
  const parentP = params.add(id);
  const [subtasks, checklist, comments, deadlines] = await Promise.all([
    c.query(`SELECT ${TASK_SELECT} ${TASK_JOINS} WHERE t.parent_task_id = ${parentP} AND t.deleted_at IS NULL
               AND ${taskAccessCond(p, 'task.read', 't', params)} ORDER BY t.code`, params.values),
    c.query('SELECT id, content, is_done, sort_order, done_at FROM task_checklist_items WHERE task_id = $1 ORDER BY sort_order, id', [id]),
    c.query(`SELECT tc.id, tc.body, tc.created_at, u.full_name AS author_name, tc.author_id FROM task_comments tc
               JOIN users u ON u.id = tc.author_id WHERE tc.task_id = $1 ORDER BY tc.created_at`, [id]),
    c.query(`SELECT dc.old_deadline, dc.new_deadline, dc.reason, dc.changed_at, u.full_name AS changed_by_name FROM deadline_changes dc
               JOIN users u ON u.id = dc.changed_by WHERE dc.entity = 'task' AND dc.entity_id = $1 ORDER BY dc.id`, [id]),
  ]);
  return { ...t, subtasks: subtasks.rows.map(normaliseTask), checklist: checklist.rows, comments: comments.rows, deadline_changes: deadlines.rows };
}

export async function addChecklistItem(c: DbClient, p: Principal, taskId: string, content: string, ctx: AuditCtx) {
  const t = await loadTask(c, p, taskId);
  if (!t.can_update && !t.can_assign) throw forbidden('Missing permission task.update on this task');
  const r = await c.query(
    `INSERT INTO task_checklist_items (task_id, content, sort_order)
     VALUES ($1, $2, COALESCE((SELECT max(sort_order) + 1 FROM task_checklist_items WHERE task_id = $1), 0)) RETURNING id, content, is_done, sort_order`,
    [taskId, content]);
  await writeAudit(c, { ...ctx, action: 'task.checklist_added', entity: 'task', entityId: taskId, after: r.rows[0] });
  return r.rows[0];
}

export async function updateChecklistItem(c: DbClient, p: Principal, taskId: string, itemId: string, input: { is_done?: boolean; content?: string }, ctx: AuditCtx) {
  const t = await loadTask(c, p, taskId);
  if (!t.can_update && !t.can_assign) throw forbidden('Missing permission task.update on this task');
  const cur = await c.query('SELECT id, content, is_done FROM task_checklist_items WHERE id = $1 AND task_id = $2 FOR UPDATE', [itemId, taskId]);
  if (!cur.rowCount) throw notFound('Checklist item');
  const r = await c.query(
    `UPDATE task_checklist_items SET content = COALESCE($3, content), is_done = COALESCE($4, is_done),
            done_by = CASE WHEN COALESCE($4, is_done) THEN $5::uuid ELSE NULL END,
            done_at = CASE WHEN COALESCE($4, is_done) THEN COALESCE(done_at, now()) ELSE NULL END
      WHERE id = $1 AND task_id = $2 RETURNING id, content, is_done, sort_order, done_at`,
    [itemId, taskId, input.content ?? null, input.is_done ?? null, p.id]);
  await writeAudit(c, { ...ctx, action: 'task.checklist_updated', entity: 'task', entityId: taskId, before: cur.rows[0], after: r.rows[0] });
  return r.rows[0];
}

export async function addComment(c: DbClient, p: Principal, taskId: string, body: string, ctx: AuditCtx) {
  const t = await loadTask(c, p, taskId);
  if (!t.can_comment) throw forbidden('Missing permission task.comment on this task');
  const r = await c.query('INSERT INTO task_comments (task_id, author_id, body) VALUES ($1,$2,$3) RETURNING id, body, created_at', [taskId, p.id, body]);
  await writeAudit(c, { ...ctx, action: 'task.commented', entity: 'task', entityId: taskId, after: { comment_id: r.rows[0].id } });
  return { ...r.rows[0], author_name: p.fullName, author_id: p.id };
}
