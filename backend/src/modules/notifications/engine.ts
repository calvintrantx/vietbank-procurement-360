/**
 * Notification Engine: sự kiện nghiệp vụ -> quy tắc -> người nhận -> thông báo trong ứng dụng + email vào hàng đợi.
 *
 * Kiểm soát an toàn:
 * - Người nhận chỉ là người dùng nội bộ đang hoạt động; người không xem được hồ sơ (theo đúng RBAC/phạm vi) bị loại.
 * - Không đính kèm file: email chỉ có liên kết tới hồ sơ (phải đăng nhập + có quyền mới mở được).
 * - Hồ sơ mật: tiêu đề hồ sơ được thay bằng "(Hồ sơ mật)".
 * - Chống trùng bằng dedupe_key (UNIQUE) cho cả email và thông báo.
 * - Biến trong mẫu được escape HTML; tiêu đề loại bỏ ký tự xuống dòng (chống header injection).
 */
import type { DbClient } from '../../db/pool.js';
import { loadPrincipal } from '../../core/rbac/policy.js';
import { publishDomainEvent } from '../config/events.js';

export const EVENTS = [
  'PLAN_UNIT_REVIEW', 'PLAN_SUBMITTED', 'PLAN_RETURNED', 'PR_RECEIVED', 'PR_MISSING_DOCUMENTS', 'PR_INTAKE_DECISION', 'PR_ASSIGNED', 'HANDOVER_CREATED',
  'PR_SPLIT', 'TASK_ASSIGNED', 'TASK_COMPLETED', 'SLA_WARNING', 'SLA_BREACH', 'DEADLINE_DUE', 'PENDING_APPROVAL',
  'TTMS_INTERNAL_APPROVED', 'TTMS_COMMITTEE_APPROVED', 'TTMS_RETURNED', 'CONTRACT_EXPIRY', 'CONTRACT_NOTICE_DEADLINE', 'PAYMENT_UPCOMING', 'PAYMENT_OVERDUE',
  'KPI_REVIEW', 'SECURITY_ALERT', 'BREAK_GLASS_ACCESS', 'EMAIL_FAILED', 'ATTENTION_DIGEST', 'MANUAL',
] as const;
export type EventName = (typeof EVENTS)[number];

/** Người nhận động mà nơi phát sự kiện có thể cung cấp. */
export const DYNAMIC_RECIPIENTS = [
  'actor', 'pic', 'backup_pic', 'requester', 'team_lead', 'pic_manager', 'assignee', 'backup_assignee', 'handover_from', 'handover_to',
  'approvers', 'owner', 'creator', 'notification_admins',
] as const;
export type RecipientSpec = { type: 'role' | 'user' | 'team' | 'department' | 'dynamic'; value: string };
export interface RecipientSet { to: RecipientSpec[]; cc?: RecipientSpec[]; bcc?: RecipientSpec[] }

export interface EmitInput {
  event: EventName;
  entity?: 'pr' | 'task' | 'ttms' | 'contract' | 'plan' | 'handover' | 'payment_milestone' | null;
  entityId?: string | null;
  vars: Record<string, string | number | null | undefined>;
  dyn?: Partial<Record<(typeof DYNAMIC_RECIPIENTS)[number], string | string[] | null | undefined>>;
  actorId?: string | null;
  /** Khoá chống trùng cho lần phát này (vd. `${prId}:v${version}`). */
  dedupe: string;
  confidential?: boolean;
}

const LINK_PATH: Record<string, string> = {
  pr: 'prs', task: 'tasks', ttms: 'ttms', contract: 'contracts', plan: 'plans', handover: 'assignments', payment_milestone: 'contracts',
};
export const appBaseUrl = () => (process.env.APP_BASE_URL ?? 'http://localhost').replace(/\/+$/, '');

export function escapeHtml(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}
/**
 * Thay {{bien}}: body escape HTML, subject bỏ xuống dòng. Biến không có -> chuỗi rỗng.
 * Khối điều kiện {{#bien}}...{{/bien}}: chỉ giữ khi biến có giá trị.
 */
export function render(tpl: string, vars: Record<string, unknown>, mode: 'html' | 'text'): string {
  const has = (k: string) => vars[k] !== undefined && vars[k] !== null && String(vars[k]) !== '';
  const sectioned = tpl.replace(/\{\{#\s*([a-zA-Z0-9_]+)\s*\}\}([\s\S]*?)\{\{\/\s*\1\s*\}\}/g, (_, k: string, inner: string) => (has(k) ? inner : ''));
  return sectioned.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k: string) => {
    const v = vars[k];
    return mode === 'html' ? escapeHtml(v) : String(v ?? '').replace(/[\r\n]+/g, ' ');
  });
}
export function layout(bodyHtml: string, locale: 'vi' | 'en'): string {
  const foot = locale === 'vi'
    ? 'Email được gửi tự động từ VIETBANK PROCUREMENT 360. Vui lòng không trả lời email này.'
    : 'This email was sent automatically by VIETBANK PROCUREMENT 360. Please do not reply.';
  return `<!doctype html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:8px;overflow:hidden">
<tr><td style="background:#00539b;color:#ffffff;padding:16px 24px;font-size:18px;font-weight:bold">
<span style="display:inline-block;background:#ffffff;color:#00539b;border-radius:4px;padding:2px 8px;margin-right:8px">VB</span>VIETBANK PROCUREMENT 360</td></tr>
<tr><td style="padding:24px;font-size:14px;line-height:1.6">${bodyHtml}</td></tr>
<tr><td style="padding:12px 24px;background:#f9fafb;color:#6b7280;font-size:12px">${foot}</td></tr>
</table></td></tr></table></body></html>`;
}
export const stripTags = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/** Người dùng xem được bản ghi hay không, theo đúng hàm kiểm tra phạm vi của từng module (lazy import để tránh vòng phụ thuộc). */
export async function canSee(c: DbClient, userId: string, entity: EmitInput['entity'], id: string | null | undefined): Promise<boolean> {
  if (!entity || !id || entity === 'handover') return true;
  const p = await loadPrincipal(c, userId);
  if (!p) return false;
  try {
    if (entity === 'pr') await (await import('../pr/service.js')).loadPr(c, p, id);
    else if (entity === 'task') await (await import('../tasks/service.js')).loadTask(c, p, id);
    else if (entity === 'ttms') await (await import('../ttms/service.js')).loadTtms(c, p, id);
    else if (entity === 'plan') await (await import('../plans/service.js')).loadPlan(c, p, id);
    else if (entity === 'contract' || entity === 'payment_milestone') {
      let contractId = id;
      if (entity === 'payment_milestone') {
        if (!('payment.read' in p.perms)) return false;
        const m = await c.query('SELECT contract_id FROM payment_milestones WHERE id = $1', [id]);
        if (!m.rowCount) return false;
        contractId = m.rows[0].contract_id;
      }
      await (await import('../contracts/service.js')).loadContract(c, p, contractId);
    }
    return true;
  } catch {
    return false;
  }
}

async function resolveSpecs(c: DbClient, specs: RecipientSpec[] | undefined, dyn: EmitInput['dyn'], entity: EmitInput['entity'], entityId: string | null | undefined): Promise<string[]> {
  const ids = new Set<string>();
  for (const s of specs ?? []) {
    if (s.type === 'user') ids.add(s.value);
    else if (s.type === 'role') {
      (await c.query(`SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.code = $1`, [s.value])).rows.forEach((r) => ids.add(r.user_id));
    } else if (s.type === 'team') {
      (await c.query(`SELECT u.id FROM users u JOIN teams t ON t.id = u.team_id WHERE t.code = $1`, [s.value])).rows.forEach((r) => ids.add(r.id));
    } else if (s.type === 'department') {
      (await c.query(`SELECT u.id FROM users u JOIN departments d ON d.id = u.department_id WHERE d.code = $1`, [s.value])).rows.forEach((r) => ids.add(r.id));
    } else if (s.type === 'dynamic') {
      if (s.value === 'notification_admins') {
        (await c.query(`SELECT DISTINCT ur.user_id FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE rp.permission_code = 'notification.manage'`))
          .rows.forEach((r) => ids.add(r.user_id));
      } else if (s.value === 'approvers' && entity === 'ttms' && entityId && !dyn?.approvers) {
        (await pendingApprovers(c, entityId)).forEach((u) => ids.add(u));
      } else {
        const v = dyn?.[s.value as keyof NonNullable<EmitInput['dyn']>];
        for (const x of Array.isArray(v) ? v : [v]) if (x) ids.add(x);
      }
    }
  }
  if (!ids.size) return [];
  const active = await c.query(`SELECT id FROM users WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL AND status = 'active' AND email IS NOT NULL`, [[...ids]]);
  const out: string[] = [];
  for (const r of active.rows) if (await canSee(c, r.id, entity, entityId)) out.push(r.id);
  return out;
}

/** Người đang phải duyệt TTMS: ghế HĐQLMS cụ thể hoặc người có vai trò của bước nội bộ đang chờ. */
export async function pendingApprovers(c: DbClient, ttmsId: string): Promise<string[]> {
  const r = await c.query(
    `SELECT DISTINCT COALESCE(a.assigned_user_id, ur.user_id) AS uid
       FROM ttms_approvals a LEFT JOIN roles r ON r.code = a.required_role_code AND a.assigned_user_id IS NULL
       LEFT JOIN user_roles ur ON ur.role_id = r.id
      WHERE a.ttms_id = $1 AND a.status = 'pending'`, [ttmsId]);
  return r.rows.map((x) => x.uid).filter(Boolean);
}

export interface RuleRow {
  code: string; event: string; is_active: boolean; send_email: boolean; send_in_app: boolean; send_mode: 'AUTO' | 'REVIEW' | 'MANUAL';
  sender_key: string; template_code: string; recipients: RecipientSet; include_link: boolean;
  remind_after_hours: number | null; escalate_after_hours: number | null; escalate_to: RecipientSet | null;
}

export async function latestTemplate(c: DbClient, code: string, locale: 'vi' | 'en') {
  const r = await c.query(
    `SELECT code, locale, version, subject, body_html FROM email_templates WHERE code = $1 AND is_active
      ORDER BY (locale = $2) DESC, version DESC LIMIT 1`, [code, locale]);
  return r.rows[0] as { code: string; locale: 'vi' | 'en'; version: number; subject: string; body_html: string } | undefined;
}

/** Ghép biến hệ thống (link, ẩn tiêu đề hồ sơ mật). */
export function buildVars(input: Pick<EmitInput, 'vars' | 'entity' | 'entityId' | 'confidential'>, locale: 'vi' | 'en', includeLink: boolean) {
  const vars: Record<string, unknown> = { ...input.vars, app_url: appBaseUrl() };
  if (input.confidential) vars.title = locale === 'vi' ? '(Hồ sơ mật)' : '(Confidential record)';
  vars.link = includeLink && input.entity && input.entityId ? `${appBaseUrl()}/#/${LINK_PATH[input.entity] ?? ''}/${input.entityId}` : '';
  return vars;
}

export interface DispatchResult { in_app: number; emails: string[] }

/**
 * Áp 1 quy tắc cho 1 sự kiện. `override` dùng cho nhắc việc / leo thang (người nhận khác, khoá chống trùng khác).
 * createdBy = null: hệ thống tạo. Trả về danh sách id email đã tạo.
 */
export async function dispatch(c: DbClient, rule: RuleRow, input: EmitInput, opts: { createdBy?: string | null; recipients?: RecipientSet; dedupeSuffix?: string; forceMode?: 'AUTO' | 'REVIEW' } = {}): Promise<DispatchResult> {
  const set = opts.recipients ?? rule.recipients;
  const exclude = new Set<string>(input.actorId ? [input.actorId] : []);
  // Người thực hiện không nhận thông báo về chính hành động của mình, trừ khi quy tắc chỉ định rõ 'actor'
  const explicitActor = [...(set.to ?? []), ...(set.cc ?? [])].some((s) => s.type === 'dynamic' && s.value === 'actor');
  const filter = (ids: string[]) => (explicitActor ? ids : ids.filter((x) => !exclude.has(x)));
  const to = filter(await resolveSpecs(c, set.to, input.dyn, input.entity, input.entityId));
  const cc = filter(await resolveSpecs(c, set.cc, input.dyn, input.entity, input.entityId)).filter((x) => !to.includes(x));
  const bcc = filter(await resolveSpecs(c, set.bcc, input.dyn, input.entity, input.entityId)).filter((x) => !to.includes(x) && !cc.includes(x));
  const result: DispatchResult = { in_app: 0, emails: [] };
  if (!to.length && !cc.length) return result;
  const users = new Map<string, { email: string; lang: 'vi' | 'en' }>(
    (await c.query(`SELECT id, email, COALESCE(preferred_language, 'vi') AS lang FROM users WHERE id = ANY($1::uuid[])`, [[...to, ...cc, ...bcc]]))
      .rows.map((r) => [r.id, { email: r.email, lang: r.lang === 'en' ? 'en' : 'vi' }]));
  const key = `${rule.code}:${input.dedupe}${opts.dedupeSuffix ? ':' + opts.dedupeSuffix : ''}`.slice(0, 280);

  if (rule.send_in_app) {
    for (const uid of [...to, ...cc]) {
      const lang = users.get(uid)?.lang ?? 'vi';
      const tpl = await latestTemplate(c, rule.template_code, lang);
      if (!tpl) continue;
      const vars = buildVars(input, tpl.locale, rule.include_link);
      const r = await c.query(
        `INSERT INTO notifications (user_id, event, rule_code, title, body, entity, entity_id, link, dedupe_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
        [uid, input.event, rule.code, render(tpl.subject, vars, 'text').slice(0, 300), stripTags(render(tpl.body_html, vars, 'html')).slice(0, 1000),
         input.entity ?? null, input.entityId ?? null, (vars.link as string) || null, key]);
      result.in_app += r.rowCount ?? 0;
    }
  }

  const mode = opts.forceMode ?? rule.send_mode;
  if (rule.send_email && mode !== 'MANUAL') {
    const sender = (await c.query('SELECT key, address FROM email_senders WHERE key = $1 AND is_active', [rule.sender_key])).rows[0];
    if (sender) {
      // Mỗi ngôn ngữ một email (người nhận đọc đúng ngôn ngữ đã chọn)
      for (const lang of ['vi', 'en'] as const) {
        const pick = (ids: string[]) => ids.filter((x) => users.get(x)?.lang === lang);
        const t = pick(to); const cC = pick(cc); const b = pick(bcc);
        if (!t.length && !cC.length) continue;
        const tpl = await latestTemplate(c, rule.template_code, lang);
        if (!tpl) continue;
        const vars = buildVars(input, tpl.locale, rule.include_link);
        const toAddr = (t.length ? t : cC).map((x) => users.get(x)!.email);
        const ccAddr = (t.length ? cC : []).map((x) => users.get(x)!.email);
        const r = await c.query(
          `INSERT INTO email_outbox (rule_code, event, entity, entity_id, sender_key, from_address, to_addresses, cc_addresses, bcc_addresses,
                                     recipient_user_ids, locale, template_code, template_version, subject, body_html, status, dedupe_key, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
           ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
          [rule.code, input.event, input.entity ?? null, input.entityId ?? null, sender.key, sender.address, toAddr, ccAddr,
           b.map((x) => users.get(x)!.email), [...t, ...cC, ...b], lang, tpl.code, tpl.version,
           render(tpl.subject, vars, 'text').slice(0, 300), layout(render(tpl.body_html, vars, 'html'), lang),
           mode === 'REVIEW' ? 'PENDING_REVIEW' : 'QUEUED', `${key}:${lang}`, opts.createdBy ?? null]);
        if (r.rowCount) result.emails.push(r.rows[0].id);
      }
    }
  }
  return result;
}

/** Phát sự kiện: áp mọi quy tắc đang hoạt động (trừ MANUAL) của sự kiện. Gọi TRONG transaction của nghiệp vụ. */
export async function emit(c: DbClient, input: EmitInput): Promise<DispatchResult> {
  // Administration Studio: mọi sự kiện nghiệp vụ cũng được ghi vào outbox (cùng transaction) cho Automation Engine.
  await publishDomainEvent(c, {
    event: input.event, entity: input.entity ?? null, entityId: input.entityId ?? null, actorId: input.actorId ?? null,
    confidential: input.confidential, payload: { ...input.vars, _dyn: input.dyn ?? {} }, dedupe: `${input.event}:${input.dedupe}`,
  });
  const rules = (await c.query(`SELECT * FROM notification_rules WHERE event = $1 AND is_active AND send_mode <> 'MANUAL' ORDER BY code`, [input.event])).rows as RuleRow[];
  const total: DispatchResult = { in_app: 0, emails: [] };
  for (const rule of rules) {
    const r = await dispatch(c, rule, input);
    total.in_app += r.in_app; total.emails.push(...r.emails);
  }
  return total;
}

/** Thông tin người liên quan của PR để làm người nhận động. */
export async function prContext(c: DbClient, prId: string) {
  const r = await c.query(
    `SELECT pr.id, pr.code, pr.title, pr.status, pr.deadline, pr.is_confidential, pr.version, pr.pic_id, pr.backup_pic_id, pr.requester_id, pr.team_lead_id, pr.created_by,
            pu.manager_id AS pic_manager, pu.full_name AS pic_name
       FROM purchase_requests pr LEFT JOIN users pu ON pu.id = pr.pic_id WHERE pr.id = $1`, [prId]);
  const pr = r.rows[0];
  return {
    pr,
    vars: { code: pr.code, title: pr.title, status: pr.status, deadline: pr.deadline ?? '', pic_name: pr.pic_name ?? '' },
    dyn: { pic: pr.pic_id, backup_pic: pr.backup_pic_id, requester: pr.requester_id ?? pr.created_by, team_lead: pr.team_lead_id, pic_manager: pr.pic_manager, creator: pr.created_by },
    confidential: !!pr.is_confidential,
  };
}
