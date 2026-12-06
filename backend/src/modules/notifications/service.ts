/**
 * Notification & Email: hộp thư cá nhân, hàng đợi email (xem trước / sửa / duyệt & gửi / huỷ / gửi lại), gửi thủ công,
 * xử lý hàng đợi (retry, Failed Alert), quét nhắc việc theo lịch (SLA, deadline 24/48h, chờ duyệt, hợp đồng hết hạn, thanh toán).
 */
import type pg from 'pg';
import { withTx, type DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { writeAudit } from '../../core/audit.js';
import { getSetting } from '../../core/codes.js';
import type { Principal } from '../../core/rbac/policy.js';
import type { AuditCtx } from '../pr/service.js';
import { computeSla } from '../sla/calendar.js';
import { loadCalendar, today } from '../pr/intake-sla.js';
import {
  buildVars, canSee, DYNAMIC_RECIPIENTS, dispatch, emit, layout, latestTemplate, prContext, render, type EmitInput, type RecipientSet, type RuleRow,
} from './engine.js';
import type { MailTransport } from './transport.js';

const SYSTEM: AuditCtx = { actorUsername: 'system' } as AuditCtx;

// ---------------- Hộp thư cá nhân ----------------
export async function myNotifications(c: DbClient, p: Principal, q: { unread?: boolean; limit?: number }) {
  const r = await c.query(
    `SELECT id, event, rule_code, title, body, entity, entity_id, link, read_at, task_id, created_at FROM notifications
      WHERE user_id = $1 ${q.unread ? 'AND read_at IS NULL' : ''} ORDER BY created_at DESC, id LIMIT $2`, [p.id, q.limit ?? 50]);
  const unread = (await c.query('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [p.id])).rows[0].n;
  return { items: r.rows, unread };
}

export async function markRead(c: DbClient, p: Principal, id: string | 'all') {
  if (id === 'all') {
    const r = await c.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [p.id]);
    return { updated: r.rowCount ?? 0 };
  }
  const r = await c.query('UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2', [id, p.id]);
  if (!r.rowCount) throw notFound('Notification');
  return { updated: 1 };
}

/** Tạo Task từ thông báo (chỉ chủ thông báo; một thông báo một task). */
export async function taskFromNotification(c: DbClient, p: Principal, id: string, input: { deadline?: string | null }, ctx: AuditCtx) {
  const n = (await c.query('SELECT * FROM notifications WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, p.id])).rows[0];
  if (!n) throw notFound('Notification');
  if (n.task_id) throw conflict('TASK_ALREADY_CREATED', 'A task was already created from this notification');
  const { createTask } = await import('../tasks/service.js');
  const task = await createTask(c, p, {
    title: n.title.slice(0, 300), description: [n.body, n.link].filter(Boolean).join('\n').slice(0, 5000) || null,
    pr_id: n.entity === 'pr' ? n.entity_id : null, deadline: input.deadline ?? null,
  }, ctx);
  await c.query('UPDATE notifications SET task_id = $2, read_at = COALESCE(read_at, now()) WHERE id = $1', [id, task.id]);
  return task;
}

// ---------------- Hàng đợi email ----------------
/** Hộp thư gửi mà người dùng được phép duyệt / gửi (Send As theo quyền). */
async function allowedSenders(c: DbClient, p: Principal): Promise<string[]> {
  const r = await c.query('SELECT key, send_permission FROM email_senders');
  return r.rows.filter((s) => s.send_permission in p.perms).map((s) => s.key);
}
async function requireOutboxAccess(c: DbClient, p: Principal) {
  const senders = await allowedSenders(c, p);
  if (!senders.length) throw forbidden('Missing permission to review or send email');
  return senders;
}

const OUTBOX_COLS = `o.id, o.rule_code, o.event, o.entity, o.entity_id, o.sender_key, o.from_address, o.to_addresses, o.cc_addresses, o.bcc_addresses,
  o.locale, o.template_code, o.template_version, o.subject, o.status, o.attempts, o.max_attempts, o.next_attempt_at, o.last_error, o.provider,
  o.provider_message_id, o.resend_of, o.created_by, cu.full_name AS created_by_name, o.reviewed_by, ru.full_name AS reviewed_by_name, o.reviewed_at,
  o.sent_at, o.created_at, o.version`;

export async function listOutbox(c: DbClient, p: Principal, q: { status?: string; entity?: string; entity_id?: string; limit?: number }) {
  const senders = await requireOutboxAccess(c, p);
  const vals: unknown[] = [senders];
  const where = ['o.sender_key = ANY($1::text[])'];
  if (q.status) { vals.push(q.status); where.push(`o.status = $${vals.length}`); }
  if (q.entity) { vals.push(q.entity); where.push(`o.entity = $${vals.length}`); }
  if (q.entity_id) { vals.push(q.entity_id); where.push(`o.entity_id = $${vals.length}`); }
  vals.push(q.limit ?? 100);
  const r = await c.query(
    `SELECT ${OUTBOX_COLS} FROM email_outbox o LEFT JOIN users cu ON cu.id = o.created_by LEFT JOIN users ru ON ru.id = o.reviewed_by
      WHERE ${where.join(' AND ')} ORDER BY o.created_at DESC LIMIT $${vals.length}`, vals);
  return r.rows;
}

export async function outboxDetail(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const senders = await requireOutboxAccess(c, p);
  const r = await c.query(
    `SELECT ${OUTBOX_COLS}, o.body_html, o.recipient_user_ids FROM email_outbox o LEFT JOIN users cu ON cu.id = o.created_by LEFT JOIN users ru ON ru.id = o.reviewed_by
      WHERE o.id = $1 AND o.sender_key = ANY($2::text[]) ${forUpdate ? 'FOR UPDATE OF o' : ''}`, [id, senders]);
  if (!r.rowCount) throw notFound('Email');
  return r.rows[0];
}

/** Loại bỏ nội dung nguy hiểm khi người duyệt sửa HTML (script, iframe, thuộc tính on*, javascript:). */
export function sanitizeHtml(html: string): string {
  return html
    .replace(/<\s*(script|iframe|object|embed|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|iframe|object|embed|link|meta)[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("|')?\s*javascript:[^"'\s>]*("|')?/gi, '$1="#"');
}

/** Địa chỉ người nhận phải là người dùng nội bộ đang hoạt động và xem được hồ sơ liên quan. */
async function validateRecipients(c: DbClient, addresses: string[], entity: EmitInput['entity'], entityId: string | null): Promise<string[]> {
  const ids: string[] = [];
  for (const a of addresses) {
    const u = (await c.query(`SELECT id FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL AND status = 'active'`, [a.trim()])).rows[0];
    if (!u) throw badRequest('INVALID_RECIPIENT', `Not an active internal user: ${a}`, { address: a });
    if (!(await canSee(c, u.id, entity, entityId))) throw forbidden(`Recipient ${a} has no access to this record`, 'RECIPIENT_NO_ACCESS');
    ids.push(u.id);
  }
  return ids;
}

export async function updateOutbox(c: DbClient, p: Principal, id: string, b: { version: number; subject?: string; body_html?: string; to?: string[]; cc?: string[] }, ctx: AuditCtx) {
  const o = await outboxDetail(c, p, id, true);
  if (o.version !== b.version) throw conflict('VERSION_CONFLICT', 'The email was modified by someone else. Reload and try again.', { currentVersion: o.version });
  if (o.status !== 'PENDING_REVIEW') throw conflict('INVALID_STATUS', 'Only emails waiting for review can be edited');
  const to = b.to ?? o.to_addresses; const cc = b.cc ?? o.cc_addresses;
  if (!to.length) throw badRequest('RECIPIENT_REQUIRED', 'At least one recipient is required');
  const ids = (b.to || b.cc) ? await validateRecipients(c, [...to, ...cc], o.entity, o.entity_id) : o.recipient_user_ids;
  const subject = (b.subject ?? o.subject).replace(/[\r\n]+/g, ' ').trim();
  if (!subject) throw badRequest('SUBJECT_REQUIRED', 'Subject is required');
  const body = b.body_html !== undefined ? sanitizeHtml(b.body_html) : o.body_html;
  await c.query(
    `UPDATE email_outbox SET subject = $2, body_html = $3, to_addresses = $4, cc_addresses = $5, recipient_user_ids = $6, updated_at = now(), version = version + 1 WHERE id = $1`,
    [id, subject, body, to, cc, ids]);
  await writeAudit(c, { ...ctx, action: 'email.edited', entity: 'email', entityId: id, before: { subject: o.subject, to: o.to_addresses, cc: o.cc_addresses }, after: { subject, to, cc, body_changed: b.body_html !== undefined } });
  return outboxDetail(c, p, id);
}

/** Duyệt & gửi. Email do chính người duyệt soạn thủ công cần người khác duyệt (maker-checker). */
export async function approveOutbox(c: DbClient, p: Principal, id: string, version: number, ctx: AuditCtx) {
  const o = await outboxDetail(c, p, id, true);
  if (o.version !== version) throw conflict('VERSION_CONFLICT', 'The email was modified by someone else. Reload and try again.', { currentVersion: o.version });
  if (o.status !== 'PENDING_REVIEW') throw conflict('INVALID_STATUS', 'Only emails waiting for review can be approved');
  if (o.created_by === p.id) throw forbidden('You cannot approve an email you composed', 'MAKER_CHECKER');
  await c.query(`UPDATE email_outbox SET status = 'QUEUED', reviewed_by = $2, reviewed_at = now(), next_attempt_at = now(), updated_at = now(), version = version + 1 WHERE id = $1`, [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'email.approved', entity: 'email', entityId: id, after: { subject: o.subject, from: o.from_address, to: o.to_addresses } });
  return outboxDetail(c, p, id);
}

export async function cancelOutbox(c: DbClient, p: Principal, id: string, b: { version: number; reason: string }, ctx: AuditCtx) {
  const o = await outboxDetail(c, p, id, true);
  if (o.version !== b.version) throw conflict('VERSION_CONFLICT', 'The email was modified by someone else. Reload and try again.', { currentVersion: o.version });
  if (!['PENDING_REVIEW', 'QUEUED', 'FAILED'].includes(o.status)) throw conflict('INVALID_STATUS', 'This email can no longer be cancelled');
  const reason = b.reason?.trim();
  if (!reason || reason.length < 3) throw badRequest('REASON_REQUIRED', 'A reason is required');
  await c.query(`UPDATE email_outbox SET status = 'CANCELLED', last_error = $2, reviewed_by = $3, reviewed_at = now(), updated_at = now(), version = version + 1 WHERE id = $1`,
    [id, `CANCELLED: ${reason}`, p.id]);
  await writeAudit(c, { ...ctx, action: 'email.cancelled', entity: 'email', entityId: id, after: { reason } });
  return outboxDetail(c, p, id);
}

/** Gửi lại email đã gửi / thất bại: tạo bản sao mới vào hàng đợi (giữ nguyên lịch sử bản cũ). */
export async function resendOutbox(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  const o = await outboxDetail(c, p, id, true);
  if (!['SENT', 'FAILED'].includes(o.status)) throw conflict('INVALID_STATUS', 'Only sent or failed emails can be resent');
  // Người nhận phải còn hoạt động và còn quyền xem hồ sơ tại thời điểm gửi lại
  await validateRecipients(c, [...o.to_addresses, ...o.cc_addresses, ...o.bcc_addresses], o.entity, o.entity_id);
  const r = await c.query(
    `INSERT INTO email_outbox (rule_code, event, entity, entity_id, sender_key, from_address, to_addresses, cc_addresses, bcc_addresses, recipient_user_ids,
                               locale, template_code, template_version, subject, body_html, status, resend_of, created_by, reviewed_by, reviewed_at)
     SELECT rule_code, event, entity, entity_id, sender_key, from_address, to_addresses, cc_addresses, bcc_addresses, recipient_user_ids,
            locale, template_code, template_version, subject, body_html, 'QUEUED', id, $2, $2, now() FROM email_outbox WHERE id = $1 RETURNING id`, [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'email.resent', entity: 'email', entityId: r.rows[0].id, after: { resend_of: id } });
  return outboxDetail(c, p, r.rows[0].id);
}

// ---------------- Gửi thủ công ----------------
/** Thông tin chung của hồ sơ để làm biến mẫu + người nhận động. */
export async function entityContext(c: DbClient, entity: NonNullable<EmitInput['entity']>, id: string) {
  if (entity === 'pr') return prContext(c, id);
  const q: Record<string, string> = {
    task: `SELECT code, title, status, deadline, false AS is_confidential, assignee_id AS owner, created_by FROM tasks WHERE id = $1 AND deleted_at IS NULL`,
    ttms: `SELECT code, title, status, NULL::date AS deadline, is_confidential, prepared_by AS owner, prepared_by AS created_by FROM ttms WHERE id = $1`,
    contract: `SELECT code, title, status, expiry_date AS deadline, is_confidential, owner_id AS owner, created_by FROM contracts WHERE id = $1 AND deleted_at IS NULL`,
    plan: `SELECT code, name AS title, status, NULL::date AS deadline, false AS is_confidential, pic_id AS owner, created_by FROM plan_items WHERE id = $1 AND deleted_at IS NULL`,
  };
  if (!q[entity]) throw badRequest('UNSUPPORTED_ENTITY', `Manual email is not supported for ${entity}`);
  const r = (await c.query(q[entity], [id])).rows[0];
  if (!r) throw notFound('Record');
  return {
    vars: { code: r.code, title: r.title, status: r.status, deadline: r.deadline ?? '' },
    dyn: { owner: r.owner, creator: r.created_by, assignee: entity === 'task' ? r.owner : null },
    confidential: !!r.is_confidential,
  };
}

/**
 * Gửi thủ công theo một quy tắc (thường là quy tắc MANUAL). Người gửi phải có quyền Send As của hộp thư và xem được hồ sơ.
 * review = true: đưa vào chờ duyệt (người khác duyệt); ngược lại vào hàng đợi gửi ngay.
 */
export async function manualSend(c: DbClient, p: Principal, b: { rule_code: string; entity: NonNullable<EmitInput['entity']>; entity_id: string; to_user_ids?: string[]; message?: string; review?: boolean }, ctx: AuditCtx) {
  const rule = (await c.query('SELECT * FROM notification_rules WHERE code = $1', [b.rule_code])).rows[0] as RuleRow | undefined;
  if (!rule) throw notFound('Notification rule');
  const senders = await allowedSenders(c, p);
  if (!senders.includes(rule.sender_key)) throw forbidden(`You cannot send email from the ${rule.sender_key} mailbox`, 'SENDER_NOT_ALLOWED');
  if (!(await canSee(c, p.id, b.entity, b.entity_id))) throw notFound('Record');
  const ctxData = await entityContext(c, b.entity, b.entity_id);
  let recipients: RecipientSet | undefined;
  if (b.to_user_ids?.length) {
    for (const uid of b.to_user_ids) {
      const ok = (await c.query(`SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL AND status = 'active'`, [uid])).rowCount;
      if (!ok) throw badRequest('INVALID_RECIPIENT', `Not an active internal user: ${uid}`);
      if (!(await canSee(c, uid, b.entity, b.entity_id))) throw forbidden('A recipient has no access to this record', 'RECIPIENT_NO_ACCESS');
    }
    recipients = { to: b.to_user_ids.map((value) => ({ type: 'user' as const, value })) };
  }
  const res = await dispatch(c, { ...rule, send_email: true, send_in_app: true }, {
    event: 'MANUAL', entity: b.entity, entityId: b.entity_id, vars: { ...ctxData.vars, message: b.message ?? '', actor_name: p.fullName },
    dyn: { ...ctxData.dyn, actor: p.id }, dedupe: `manual:${b.entity_id}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, confidential: ctxData.confidential,
  }, { createdBy: p.id, recipients, forceMode: b.review ? 'REVIEW' : 'AUTO' });
  if (!res.emails.length) throw badRequest('NO_RECIPIENTS', 'No recipient with access to this record');
  await writeAudit(c, { ...ctx, action: 'email.manual_created', entity: b.entity, entityId: b.entity_id, after: { rule_code: rule.code, emails: res.emails, review: !!b.review } });
  return { emails: res.emails, status: b.review ? 'PENDING_REVIEW' : 'QUEUED' };
}

// ---------------- Xử lý hàng đợi ----------------
/** Gửi các email đến hạn. Mỗi email một transaction; lỗi -> thử lại với độ trễ tăng dần; hết lượt -> FAILED + cảnh báo. */
export async function processOutbox(pool: pg.Pool, transport: MailTransport, limit = 50) {
  const stats = { sent: 0, retried: 0, failed: 0 };
  for (let i = 0; i < limit; i++) {
    let current: string | null = null;
    const done = await withTx(pool, async (c) => {
      const o = (await c.query(
        `SELECT * FROM email_outbox WHERE status = 'QUEUED' AND next_attempt_at <= now() ORDER BY next_attempt_at, created_at LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0];
      if (!o) return false;
      current = o.id;
      try {
        const r = await transport.send({ from: o.from_address, to: o.to_addresses, cc: o.cc_addresses, bcc: o.bcc_addresses, subject: o.subject, html: o.body_html });
        await c.query(`UPDATE email_outbox SET status = 'SENT', attempts = attempts + 1, sent_at = now(), provider = $2, provider_message_id = $3, last_error = NULL, updated_at = now() WHERE id = $1`,
          [o.id, transport.name, r.messageId]);
        await writeAudit(c, { ...SYSTEM, action: 'email.sent', entity: 'email', entityId: o.id, after: { from: o.from_address, to: o.to_addresses, subject: o.subject, provider: transport.name } });
        stats.sent++;
      } catch (err: any) {
        const attempts = o.attempts + 1;
        const msg = String(err?.message ?? err).slice(0, 1000);
        if (attempts >= o.max_attempts) {
          await c.query(`UPDATE email_outbox SET status = 'FAILED', attempts = $2, last_error = $3, provider = $4, updated_at = now() WHERE id = $1`, [o.id, attempts, msg, transport.name]);
          await writeAudit(c, { ...SYSTEM, action: 'email.failed', entity: 'email', entityId: o.id, after: { attempts, error: msg } });
          await emit(c, { event: 'EMAIL_FAILED', vars: { code: o.subject, title: o.subject, reason: msg, status: 'FAILED' }, dedupe: o.id });
          stats.failed++;
        } else {
          // 1, 4, 9, 16 phút...
          await c.query(`UPDATE email_outbox SET attempts = $2, last_error = $3, provider = $4, next_attempt_at = now() + make_interval(mins => $2::int * $2::int), updated_at = now() WHERE id = $1`,
            [o.id, attempts, msg, transport.name]);
          stats.retried++;
        }
      }
      return true;
    }).catch(async (err) => {
      // Lỗi ngoài dự kiến khi xử lý 1 email: ghi nhận và lùi lịch email đó 5 phút để không chặn cả hàng đợi
      if (!current) throw err;
      await pool.query(`UPDATE email_outbox SET attempts = attempts + 1, last_error = $2, next_attempt_at = now() + interval '5 minutes', updated_at = now(),
                          status = CASE WHEN attempts + 1 >= max_attempts THEN 'FAILED' ELSE status END WHERE id = $1`,
        [current, `PROCESSING_ERROR: ${String((err as Error)?.message ?? err).slice(0, 900)}`]);
      stats.failed++;
      return true;
    });
    if (!done) break;
  }
  return stats;
}

// ---------------- Quét nhắc việc theo lịch ----------------
const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Quét và phát sự kiện nhắc việc. Chống trùng bằng dedupe_key nên chạy lại nhiều lần trong ngày vẫn an toàn. */
export async function runReminders(pool: pg.Pool, now: string = today()) {
  const out = { sla: 0, deadline: 0, approval: 0, contract: 0, payment: 0 };
  const count = (r: { in_app: number; emails: string[] }) => (r.in_app || r.emails.length ? 1 : 0);

  // 1) SLA cảnh báo / vi phạm (mốc đang thực hiện)
  await withTx(pool, async (c) => {
    const cal = await loadCalendar(c);
    const ratio = await getSetting<number>(c, 'sla.at_risk_ratio', 0.8);
    const ms = (await c.query(
      `SELECT m.pr_id, m.milestone_code AS code, m.seq, m.target_days, m.status, m.actual_start, m.actual_end, m.planned_end
         FROM pr_sla_milestones m JOIN purchase_requests pr ON pr.id = m.pr_id
        WHERE m.status = 'IN_PROGRESS' AND pr.deleted_at IS NULL AND pr.status NOT IN ('CLOSED','CANCELLED')`)).rows;
    if (!ms.length) return;
    const pauses = (await c.query(`SELECT pr_id, milestone_code, waiting_party, start_date, end_date, status FROM sla_pauses WHERE status = 'APPROVED' AND pr_id = ANY($1::uuid[])`,
      [[...new Set(ms.map((m) => m.pr_id))]])).rows;
    for (const m of ms) {
      const state = computeSla([m], pauses.filter((x) => x.pr_id === m.pr_id), now, cal, ratio).milestones[0].state;
      if (state !== 'AT_RISK' && state !== 'OVERDUE') continue;
      const pc = await prContext(c, m.pr_id);
      out.sla += count(await emit(c, {
        event: state === 'OVERDUE' ? 'SLA_BREACH' : 'SLA_WARNING', entity: 'pr', entityId: m.pr_id, vars: { ...pc.vars, milestone: m.code },
        dyn: pc.dyn, dedupe: `${m.pr_id}:${m.code}:${m.actual_start}:${state}`, confidential: pc.confidential,
      }));
    }
  });

  // 2) Deadline còn 24h / 48h (PR và Task đang mở)
  await withTx(pool, async (c) => {
    const d1 = addDays(now, 1); const d2 = addDays(now, 2);
    const prs = (await c.query(`SELECT id, deadline FROM purchase_requests WHERE deleted_at IS NULL AND status NOT IN ('CLOSED','CANCELLED') AND deadline IN ($1::date, $2::date)`, [d1, d2])).rows;
    for (const r of prs) {
      const h = r.deadline === d1 ? 24 : 48;
      const pc = await prContext(c, r.id);
      out.deadline += count(await emit(c, { event: 'DEADLINE_DUE', entity: 'pr', entityId: r.id, vars: { ...pc.vars, hours: h }, dyn: pc.dyn, dedupe: `pr:${r.id}:${r.deadline}:${h}`, confidential: pc.confidential }));
    }
    const tasks = (await c.query(
      `SELECT id, code, title, status, deadline, assignee_id, backup_assignee_id, COALESCE(assigned_by, created_by) AS creator FROM tasks
        WHERE deleted_at IS NULL AND status IN ('todo','in_progress','blocked') AND deadline IN ($1::date, $2::date)`, [d1, d2])).rows;
    for (const t of tasks) {
      const h = t.deadline === d1 ? 24 : 48;
      out.deadline += count(await emit(c, {
        event: 'DEADLINE_DUE', entity: 'task', entityId: t.id, vars: { code: t.code, title: t.title, status: t.status, deadline: t.deadline, hours: h },
        dyn: { assignee: t.assignee_id, backup_assignee: t.backup_assignee_id, creator: t.creator }, dedupe: `task:${t.id}:${t.deadline}:${h}`,
      }));
    }
  });

  // 3) Chờ duyệt TTMS quá lâu: nhắc người duyệt, rồi leo thang
  await withTx(pool, async (c) => {
    const rules = (await c.query(`SELECT * FROM notification_rules WHERE event = 'PENDING_APPROVAL' AND is_active AND (remind_after_hours IS NOT NULL OR escalate_after_hours IS NOT NULL)`)).rows as RuleRow[];
    if (!rules.length) return;
    const steps = (await c.query(
      `SELECT a.id, a.ttms_id, a.stage, a.step_no, a.seat, a.activated_at, EXTRACT(EPOCH FROM (now() - a.activated_at)) / 3600 AS hours,
              t.code, t.title, t.status, t.is_confidential, t.prepared_by
         FROM ttms_approvals a JOIN ttms t ON t.id = a.ttms_id WHERE a.status = 'pending' AND a.activated_at IS NOT NULL`)).rows;
    for (const s of steps) {
      for (const rule of rules) {
        const input: EmitInput = {
          event: 'PENDING_APPROVAL', entity: 'ttms', entityId: s.ttms_id, vars: { code: s.code, title: s.title, status: s.status, stage: s.stage },
          dyn: { creator: s.prepared_by }, dedupe: `${s.ttms_id}:${s.id}`, confidential: !!s.is_confidential,
        };
        if (rule.remind_after_hours && Number(s.hours) >= rule.remind_after_hours) out.approval += count(await dispatch(c, rule, input, { dedupeSuffix: 'REMIND' }));
        if (rule.escalate_after_hours && rule.escalate_to && Number(s.hours) >= rule.escalate_after_hours) {
          out.approval += count(await dispatch(c, rule, input, { dedupeSuffix: 'ESCALATE', recipients: rule.escalate_to }));
        }
      }
    }
  });

  // 4) Hợp đồng sắp hết hạn: mỗi mốc cảnh báo một lần (mặc định 60 và 30 ngày)
  await withTx(pool, async (c) => {
    const windows = (await getSetting<number[]>(c, 'notification.contract_expiry_days', [60, 30])).slice().sort((a, b) => a - b);
    const max = windows[windows.length - 1] ?? 0;
    const rows = (await c.query(
      `SELECT id, code, title, status, expiry_date, is_confidential, owner_id, created_by FROM contracts
        WHERE deleted_at IS NULL AND status = 'ACTIVE' AND expiry_date BETWEEN $1::date AND $2::date`, [now, addDays(now, max)])).rows;
    for (const r of rows) {
      const left = daysBetween(now, r.expiry_date);
      const w = windows.find((x) => left <= x);
      if (w === undefined) continue;
      out.contract += count(await emit(c, {
        event: 'CONTRACT_EXPIRY', entity: 'contract', entityId: r.id, vars: { code: r.code, title: r.title, status: r.status, deadline: r.expiry_date, days_left: left },
        dyn: { owner: r.owner_id, creator: r.created_by }, dedupe: `${r.id}:${r.expiry_date}:${w}`, confidential: !!r.is_confidential,
      }));
    }
  });

  // 4b) Hạn báo trước gia hạn / chấm dứt (AT-MN-21): cảnh báo trước HẠN BÁO TRƯỚC, không chỉ trước ngày hết hạn.
  // Chỉ hợp đồng còn hiệu lực và chưa chốt quyết định (PENDING / chưa có). Mỗi mốc một lần.
  await withTx(pool, async (c) => {
    const windows = (await getSetting<number[]>(c, 'notification.contract_notice_days', [30, 14, 7])).slice().sort((a, b) => a - b);
    const max = windows[windows.length - 1] ?? 0;
    const rows = (await c.query(
      `SELECT id, code, title, auto_renewal, renewal_notice_deadline, is_confidential, owner_id, renewal_owner_id, created_by FROM contracts
        WHERE deleted_at IS NULL AND status = 'ACTIVE' AND COALESCE(renewal_decision, 'PENDING') = 'PENDING'
          AND renewal_notice_deadline BETWEEN $1::date AND $2::date`, [now, addDays(now, max)])).rows;
    for (const r of rows) {
      const left = daysBetween(now, r.renewal_notice_deadline);
      const w = windows.find((x) => left <= x);
      if (w === undefined) continue;
      out.contract += count(await emit(c, {
        event: 'CONTRACT_NOTICE_DEADLINE', entity: 'contract', entityId: r.id,
        vars: { code: r.code, title: r.title, status: r.auto_renewal ? 'AUTO' : 'MANUAL', deadline: r.renewal_notice_deadline, days_left: left },
        dyn: { owner: [r.renewal_owner_id, r.owner_id].filter(Boolean) as string[], creator: r.created_by },
        dedupe: `${r.id}:notice:${r.renewal_notice_deadline}:${w}`, confidential: !!r.is_confidential,
      }));
    }
  });

  // 5) Thanh toán sắp đến hạn / quá hạn (chưa trả đủ, không tạm dừng / huỷ). Ngày đến hạn theo lịch sự kiện (payment_milestone_schedule).
  //    Đợt theo sự kiện chưa xảy ra (chưa có ngày căn cứ) không cảnh báo.
  await withTx(pool, async (c) => {
    const upcoming = await getSetting<number>(c, 'notification.payment_upcoming_days', 7);
    const rows = (await c.query(
      `SELECT m.id, m.code, m.description, s.due_date AS planned_date, m.owner_id, ct.id AS contract_id, ct.code AS contract_code, ct.title, ct.owner_id AS contract_owner,
              ct.is_confidential, ct.created_by
         FROM payment_milestones m JOIN contracts ct ON ct.id = m.contract_id JOIN payment_milestone_schedule s ON s.milestone_id = m.id
        WHERE NOT m.is_cancelled AND NOT m.is_on_hold AND ct.deleted_at IS NULL AND ct.status = 'ACTIVE' AND s.due_date IS NOT NULL
          AND s.due_date <= $1::date
          AND m.planned_total_vnd > COALESCE((SELECT SUM(CASE WHEN p.payment_type = 'REFUND' THEN -p.amount_vnd ELSE p.amount_vnd END) FROM payments p
                                              WHERE p.milestone_id = m.id AND p.status = 'PAID'), 0)`, [addDays(now, upcoming)])).rows;
    for (const r of rows) {
      const overdue = r.planned_date < now;
      out.payment += count(await emit(c, {
        event: overdue ? 'PAYMENT_OVERDUE' : 'PAYMENT_UPCOMING', entity: 'payment_milestone', entityId: r.id,
        vars: { code: r.code, title: r.title, contract_code: r.contract_code, description: r.description, deadline: r.planned_date, status: overdue ? 'OVERDUE' : 'UPCOMING' },
        dyn: { owner: r.owner_id ?? r.contract_owner, creator: r.created_by }, dedupe: `${r.id}:${r.planned_date}:${overdue ? 'OVERDUE' : 'UPCOMING'}`, confidential: !!r.is_confidential,
      }));
    }
  });
  return out;
}

// ---------------- Cấu hình: hộp thư, mẫu, quy tắc ----------------
const SAMPLE_VARS = {
  code: 'PR-2026-0001', title: 'Mua sắm máy tính xách tay', status: 'SUBMITTED', deadline: '2026-12-31', pic_name: 'Nguyễn Văn A', actor_name: 'Trần Thị B',
  decision: 'ACCEPT', reason: 'Bổ sung báo giá tham chiếu', conditions: 'Bổ sung hồ sơ kỹ thuật trước 15/12', missing: 'Báo giá tham chiếu; Yêu cầu kỹ thuật',
  milestone: 'RFQ', hours: 24, days_left: 30, stage: 'INTERNAL', contract_code: 'CT-2026-0001', description: 'Thanh toán đợt 1', message: 'Nội dung bổ sung',
  from_name: 'Nguyễn Văn A', to_name: 'Trần Thị B', valid_until: '2026-12-31', assignment_type: 'TEMPORARY',
};

export async function listSenders(c: DbClient) {
  return (await c.query('SELECT key, address, display_name, send_permission, is_active, updated_at FROM email_senders ORDER BY key')).rows;
}
export async function updateSender(c: DbClient, p: Principal, key: string, b: { address?: string; display_name?: string; is_active?: boolean }, ctx: AuditCtx) {
  const s = (await c.query('SELECT * FROM email_senders WHERE key = $1 FOR UPDATE', [key])).rows[0];
  if (!s) throw notFound('Sender');
  const next = { address: b.address ?? s.address, display_name: b.display_name ?? s.display_name, is_active: b.is_active ?? s.is_active };
  await c.query('UPDATE email_senders SET address = $2, display_name = $3, is_active = $4, updated_by = $5, updated_at = now() WHERE key = $1', [key, next.address, next.display_name, next.is_active, p.id]);
  await writeAudit(c, { ...ctx, action: 'email.sender_updated', entity: 'email_sender', entityId: null, before: { key, address: s.address, is_active: s.is_active }, after: { key, ...next } });
  return (await c.query('SELECT key, address, display_name, send_permission, is_active FROM email_senders WHERE key = $1', [key])).rows[0];
}

export async function listTemplates(c: DbClient) {
  return (await c.query(
    `SELECT DISTINCT ON (code, locale) id, code, locale, version, subject, body_html, is_active, change_note, created_at
       FROM email_templates ORDER BY code, locale, version DESC`)).rows;
}
export async function templateVersions(c: DbClient, code: string) {
  return (await c.query(`SELECT t.id, t.code, t.locale, t.version, t.subject, t.body_html, t.is_active, t.change_note, t.created_at, u.full_name AS created_by_name
                           FROM email_templates t LEFT JOIN users u ON u.id = t.created_by WHERE t.code = $1 ORDER BY t.locale, t.version DESC`, [code])).rows;
}
/** Lưu mẫu = tạo phiên bản mới (không sửa đè phiên bản cũ). */
export async function saveTemplate(c: DbClient, p: Principal, b: { code: string; locale: 'vi' | 'en'; subject: string; body_html: string; change_note?: string }, ctx: AuditCtx) {
  const v = (await c.query('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM email_templates WHERE code = $1 AND locale = $2', [b.code, b.locale])).rows[0].v;
  const subject = b.subject.replace(/[\r\n]+/g, ' ').trim();
  const r = await c.query(
    `INSERT INTO email_templates (code, locale, version, subject, body_html, change_note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [b.code, b.locale, v, subject, sanitizeHtml(b.body_html), b.change_note ?? null, p.id]);
  await writeAudit(c, { ...ctx, action: 'email.template_saved', entity: 'email_template', entityId: r.rows[0].id, after: { code: b.code, locale: b.locale, version: v, change_note: b.change_note ?? null } });
  return { id: r.rows[0].id, code: b.code, locale: b.locale, version: v };
}
export async function previewTemplate(c: DbClient, code: string, locale: 'vi' | 'en', vars?: Record<string, string | number>) {
  const tpl = await latestTemplate(c, code, locale);
  if (!tpl) throw notFound('Template');
  const v = buildVars({ vars: { ...SAMPLE_VARS, ...(vars ?? {}) }, entity: 'pr', entityId: '00000000-0000-0000-0000-000000000000' }, tpl.locale, true);
  return { code, locale: tpl.locale, version: tpl.version, subject: render(tpl.subject, v, 'text'), body_html: layout(render(tpl.body_html, v, 'html'), tpl.locale) };
}
/** Gửi thử mẫu tới chính mình (dữ liệu mẫu, từ hộp thư SYSTEM). */
export async function testTemplate(c: DbClient, p: Principal, code: string, locale: 'vi' | 'en', ctx: AuditCtx) {
  const pv = await previewTemplate(c, code, locale);
  const sender = (await c.query(`SELECT key, address FROM email_senders WHERE key = 'SYSTEM'`)).rows[0];
  if (!sender) throw conflict('SENDER_MISSING', 'The SYSTEM sender is not configured');
  const r = await c.query(
    `INSERT INTO email_outbox (event, sender_key, from_address, to_addresses, recipient_user_ids, locale, template_code, template_version, subject, body_html, status, created_by, reviewed_by, reviewed_at)
     VALUES ('MANUAL','SYSTEM',$1,$2,$3,$4,$5,$6,$7,$8,'QUEUED',$9,$9,now()) RETURNING id`,
    [sender.address, [p.email], [p.id], pv.locale, code, pv.version, `[TEST] ${pv.subject}`.slice(0, 300), pv.body_html, p.id]);
  await writeAudit(c, { ...ctx, action: 'email.template_test', entity: 'email', entityId: r.rows[0].id, after: { code, locale } });
  return { id: r.rows[0].id };
}

export async function listRules(c: DbClient) {
  return (await c.query('SELECT * FROM notification_rules ORDER BY event, code')).rows;
}
function validateRecipientSet(set: RecipientSet | null | undefined, field: string) {
  if (!set) return;
  for (const k of ['to', 'cc', 'bcc'] as const) {
    for (const s of set[k] ?? []) {
      if (s.type === 'dynamic' && !(DYNAMIC_RECIPIENTS as readonly string[]).includes(s.value)) throw badRequest('INVALID_RECIPIENT_SPEC', `${field}: unknown dynamic recipient ${s.value}`);
    }
  }
}
export async function updateRule(c: DbClient, p: Principal, code: string, b: Partial<Omit<RuleRow, 'code' | 'event'>> & { version: number; name?: string }, ctx: AuditCtx) {
  const r = (await c.query('SELECT * FROM notification_rules WHERE code = $1 FOR UPDATE', [code])).rows[0];
  if (!r) throw notFound('Notification rule');
  if (r.version !== b.version) throw conflict('VERSION_CONFLICT', 'The rule was modified by someone else. Reload and try again.', { currentVersion: r.version });
  validateRecipientSet(b.recipients, 'recipients');
  validateRecipientSet(b.escalate_to, 'escalate_to');
  if (b.sender_key && !(await c.query('SELECT 1 FROM email_senders WHERE key = $1', [b.sender_key])).rowCount) throw badRequest('INVALID_SENDER', 'Unknown sender');
  if (b.template_code && !(await c.query('SELECT 1 FROM email_templates WHERE code = $1', [b.template_code])).rowCount) throw badRequest('INVALID_TEMPLATE', 'Unknown template');
  const fields = ['name', 'is_active', 'send_email', 'send_in_app', 'send_mode', 'sender_key', 'template_code', 'recipients', 'include_link', 'remind_after_hours', 'escalate_after_hours', 'escalate_to'] as const;
  const vals: unknown[] = [r.id]; const sets: string[] = []; const before: Record<string, unknown> = {}; const after: Record<string, unknown> = {};
  for (const f of fields) {
    if ((b as any)[f] === undefined) continue;
    const v = ['recipients', 'escalate_to'].includes(f) ? JSON.stringify((b as any)[f]) : (b as any)[f];
    vals.push(v); sets.push(`${f} = $${vals.length}${['recipients', 'escalate_to'].includes(f) ? '::jsonb' : ''}`);
    before[f] = r[f]; after[f] = (b as any)[f];
  }
  if (!sets.length) return r;
  vals.push(p.id);
  await c.query(`UPDATE notification_rules SET ${sets.join(', ')}, updated_by = $${vals.length}, updated_at = now(), version = version + 1 WHERE id = $1`, vals);
  await writeAudit(c, { ...ctx, action: 'notification.rule_updated', entity: 'notification_rule', entityId: r.id, before, after });
  return (await c.query('SELECT * FROM notification_rules WHERE id = $1', [r.id])).rows[0];
}
