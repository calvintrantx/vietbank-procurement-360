/**
 * "Việc cần chú ý" theo người dùng: trạng thái HIỆN TẠI (không phải lịch sử thông báo), lọc đúng phạm vi đọc của từng module.
 * Ngưỡng dùng chung khoá cấu hình với quét nhắc việc (runReminders) để hai nơi không lệch nhau.
 */
import type { DbClient } from '../../db/pool.js';
import { writeAudit } from '../../core/audit.js';
import { getSetting } from '../../core/codes.js';
import {
  can, contractReadCond, prAccessCond, SqlParams, taskAccessCond, ttmsAccessCond, type Principal,
} from '../../core/rbac/policy.js';
import { computeSla } from '../sla/calendar.js';
import { loadCalendar } from '../pr/intake-sla.js';
import type { AuditCtx } from '../pr/service.js';
import {
  dayDiff, deadlineSeverity, dueReason, reasonText, sortItems, vnClock, type AttentionKind, type Lang, type Severity,
} from './rules.js';

export interface AttentionItem {
  key: string;
  kind: AttentionKind;
  severity: Severity;
  group: 'MINE' | 'SCOPE';
  entity: 'pr' | 'task' | 'ttms' | 'contract';
  entity_id: string;
  code: string;
  title: string;
  status: string | null;
  due_date: string | null;
  days: number | null;
  reason_code: string;
  reason_args: Record<string, string | number>;
  owner_name: string | null;
  confidential: boolean;
  amount_due_vnd?: string;
  route: string;
}

export interface AttentionResult {
  as_of: string;
  date: string;
  counts: Record<Severity, number>;
  total: number;
  items: AttentionItem[];
  truncated: boolean;
}

const MAX_ITEMS = 200;
/** Hợp đồng / hạn báo trước còn <= số ngày này: "sắp đến hạn"; xa hơn (trong cửa sổ cảnh báo): "sắp tới". */
const CONTRACT_DUE_SOON_DAYS = 7;
/** Hợp đồng đã quá hạn báo trước / quá ngày hết hạn mà vẫn ACTIVE: còn hiện trong số ngày này. */
const CONTRACT_LOOKBACK_DAYS = 30;
const DEFAULT_ESCALATE_HOURS = 48;

const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const maxOf = (xs: number[], fb: number) => (xs.length ? Math.max(...xs) : fb);

const route = (entity: AttentionItem['entity'], id: string) =>
  entity === 'pr' ? `/prs/${id}` : entity === 'task' ? `/tasks?open=${id}` : entity === 'ttms' ? `/ttms?open=${id}` : `/contracts?open=${id}`;

function item(x: Omit<AttentionItem, 'route'>): AttentionItem {
  return { ...x, route: route(x.entity, x.entity_id) };
}

/** Danh sách việc cần chú ý của người gọi tại thời điểm `now`. */
export async function attentionFor(c: DbClient, p: Principal, now: Date = new Date()): Promise<AttentionResult> {
  const today = vnClock(now).date;
  const [dueSoon, ratio, expiryWin, noticeWin, payDays] = await Promise.all([
    getSetting<number>(c, 'attention.due_soon_days', 2),
    getSetting<number>(c, 'sla.at_risk_ratio', 0.8),
    getSetting<number[]>(c, 'notification.contract_expiry_days', [60, 30]),
    getSetting<number[]>(c, 'notification.contract_notice_days', [30, 14, 7]),
    getSetting<number>(c, 'notification.payment_upcoming_days', 7),
  ]);
  const out: AttentionItem[] = [];

  if (can(p, 'pr.read')) {
    out.push(...await slaItems(c, p, today, ratio));
    out.push(...await prDeadlineItems(c, p, today, dueSoon));
  }
  if (can(p, 'task.read')) out.push(...await taskItems(c, p, today, dueSoon));
  if (can(p, 'ttms.read')) out.push(...await approvalItems(c, p, now));
  // Không chặn theo contract.read: contractReadCond còn cho phép xem theo quyền cấp riêng từng hợp đồng.
  out.push(...await contractItems(c, p, today, maxOf(expiryWin, 60), maxOf(noticeWin, 30)));
  if (can(p, 'payment.read')) out.push(...await paymentItems(c, p, today, payDays, dueSoon));

  const sorted = sortItems(out);
  const counts: Record<Severity, number> = { OVERDUE: 0, DUE_SOON: 0, UPCOMING: 0 };
  for (const i of sorted) counts[i.severity] += 1;
  return { as_of: now.toISOString(), date: today, counts, total: sorted.length, items: sorted.slice(0, MAX_ITEMS), truncated: sorted.length > MAX_ITEMS };
}

/** Thêm câu lý do đã dịch (dùng cho API và Copilot). */
export function withReasons(r: AttentionResult, lang: Lang) {
  return { ...r, items: r.items.map((i) => ({ ...i, reason: reasonText(i.reason_code, i.reason_args, lang) })) };
}

// ---------------- Từng loại việc ----------------

async function slaItems(c: DbClient, p: Principal, today: string, ratio: number): Promise<AttentionItem[]> {
  const ps = new SqlParams();
  const me = ps.add(p.id);
  const rows = (await c.query(
    `SELECT m.pr_id, m.milestone_code AS code, m.seq, m.target_days, m.status, m.actual_start, m.actual_end, m.planned_end,
            pr.code AS pr_code, pr.title, pr.status AS pr_status, pr.is_confidential, u.full_name AS pic_name,
            (pr.pic_id = ${me} OR pr.backup_pic_id = ${me}) AS mine
       FROM pr_sla_milestones m JOIN purchase_requests pr ON pr.id = m.pr_id LEFT JOIN users u ON u.id = pr.pic_id
      WHERE m.status = 'IN_PROGRESS' AND pr.deleted_at IS NULL AND pr.status NOT IN ('CLOSED','CANCELLED')
        AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, ps.values)).rows;
  if (!rows.length) return [];
  const cal = await loadCalendar(c);
  const pauses = (await c.query(
    `SELECT pr_id, milestone_code, waiting_party, start_date, end_date, status FROM sla_pauses WHERE status = 'APPROVED' AND pr_id = ANY($1::uuid[])`,
    [[...new Set(rows.map((r) => r.pr_id))]])).rows;
  const out: AttentionItem[] = [];
  for (const r of rows) {
    const s = computeSla([r], pauses.filter((x) => x.pr_id === r.pr_id), today, cal, ratio).milestones[0];
    if (s.state !== 'OVERDUE' && s.state !== 'AT_RISK') continue;
    const overdue = s.state === 'OVERDUE';
    const n = overdue ? Math.max(1, s.variance_days) : Math.max(0, -s.variance_days);
    out.push(item({
      key: `SLA:${r.pr_id}:${r.code}`, kind: 'SLA', severity: overdue ? 'OVERDUE' : 'DUE_SOON', group: r.mine ? 'MINE' : 'SCOPE',
      entity: 'pr', entity_id: r.pr_id, code: r.pr_code, title: r.title, status: r.pr_status, due_date: r.planned_end ?? null,
      days: overdue ? -n : n, reason_code: overdue ? 'SLA_OVERDUE' : 'SLA_AT_RISK', reason_args: { milestone: r.code, n },
      owner_name: r.pic_name, confidential: !!r.is_confidential,
    }));
  }
  return out;
}

async function prDeadlineItems(c: DbClient, p: Principal, today: string, dueSoon: number): Promise<AttentionItem[]> {
  const ps = new SqlParams();
  const me = ps.add(p.id);
  const until = ps.add(addDays(today, dueSoon));
  const rows = (await c.query(
    `SELECT pr.id, pr.code, pr.title, pr.status, pr.deadline, pr.is_confidential, u.full_name AS pic_name,
            (pr.pic_id = ${me} OR pr.backup_pic_id = ${me}) AS mine
       FROM purchase_requests pr LEFT JOIN users u ON u.id = pr.pic_id
      WHERE pr.deleted_at IS NULL AND pr.status NOT IN ('CLOSED','CANCELLED') AND pr.deadline IS NOT NULL AND pr.deadline <= ${until}::date
        AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, ps.values)).rows;
  return rows.flatMap((r) => {
    const days = dayDiff(today, r.deadline);
    const sev = deadlineSeverity(days, dueSoon);
    if (!sev) return [];
    const why = dueReason('PR', days);
    return [item({
      key: `PR_DEADLINE:${r.id}`, kind: 'PR_DEADLINE', severity: sev, group: r.mine ? 'MINE' : 'SCOPE', entity: 'pr', entity_id: r.id,
      code: r.code, title: r.title, status: r.status, due_date: r.deadline, days, reason_code: why.code, reason_args: { n: why.n },
      owner_name: r.pic_name, confidential: !!r.is_confidential,
    })];
  });
}

async function taskItems(c: DbClient, p: Principal, today: string, dueSoon: number): Promise<AttentionItem[]> {
  const ps = new SqlParams();
  const me = ps.add(p.id);
  const until = ps.add(addDays(today, dueSoon));
  const rows = (await c.query(
    `SELECT t.id, t.code, t.title, t.status, t.deadline, COALESCE(cp.is_confidential, false) AS is_confidential, u.full_name AS assignee_name,
            (t.assignee_id = ${me} OR t.backup_assignee_id = ${me}) AS mine
       FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id LEFT JOIN purchase_requests cp ON cp.id = t.pr_id
      WHERE t.deleted_at IS NULL AND t.status IN ('todo','in_progress','blocked') AND t.deadline IS NOT NULL AND t.deadline <= ${until}::date
        AND ${taskAccessCond(p, 'task.read', 't', ps)}`, ps.values)).rows;
  return rows.flatMap((r) => {
    const days = dayDiff(today, r.deadline);
    const sev = deadlineSeverity(days, dueSoon);
    if (!sev) return [];
    const why = dueReason('TASK', days);
    return [item({
      key: `TASK_DEADLINE:${r.id}`, kind: 'TASK_DEADLINE', severity: sev, group: r.mine ? 'MINE' : 'SCOPE', entity: 'task', entity_id: r.id,
      code: r.code, title: r.title, status: r.status, due_date: r.deadline, days, reason_code: why.code, reason_args: { n: why.n },
      owner_name: r.assignee_name, confidential: !!r.is_confidential,
    })];
  });
}

/** Bước duyệt TTMS đang chờ CHÍNH người dùng (được giao đích danh, hoặc theo vai trò mà người dùng có). Người lập không tự duyệt. */
async function approvalItems(c: DbClient, p: Principal, now: Date): Promise<AttentionItem[]> {
  const ps = new SqlParams();
  const me = ps.add(p.id);
  const roles = ps.add(p.roles);
  const rows = (await c.query(
    `SELECT DISTINCT ON (t.id) t.id, t.code, t.title, t.status, t.is_confidential, a.step_no, a.stage, a.activated_at,
            to_char((a.activated_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'YYYY-MM-DD') AS activated_date, u.full_name AS preparer_name
       FROM ttms_approvals a JOIN ttms t ON t.id = a.ttms_id LEFT JOIN users u ON u.id = t.prepared_by
      WHERE a.status = 'pending' AND a.activated_at IS NOT NULL
        AND (a.assigned_user_id = ${me} OR (a.assigned_user_id IS NULL AND a.required_role_code = ANY(${roles}::text[])))
        AND t.prepared_by IS DISTINCT FROM ${me}
        AND ${ttmsAccessCond(p, 'ttms.read', 't', ps)}
      ORDER BY t.id, a.activated_at`, ps.values)).rows;
  if (!rows.length) return [];
  const rule = (await c.query(`SELECT escalate_after_hours FROM notification_rules WHERE code = 'PENDING_APPROVAL'`)).rows[0];
  const escalate = Number(rule?.escalate_after_hours ?? DEFAULT_ESCALATE_HOURS) || DEFAULT_ESCALATE_HOURS;
  return rows.map((r) => {
    const hours = Math.max(0, Math.floor((now.getTime() - new Date(r.activated_at).getTime()) / 3_600_000));
    return item({
      key: `APPROVAL:${r.id}`, kind: 'APPROVAL', severity: hours >= escalate ? 'OVERDUE' : 'DUE_SOON', group: 'MINE', entity: 'ttms', entity_id: r.id,
      code: r.code, title: r.title, status: r.status, due_date: r.activated_date, days: null,
      reason_code: 'APPROVAL_WAITING', reason_args: { step: r.step_no, hours }, owner_name: r.preparer_name, confidential: !!r.is_confidential,
    });
  });
}

async function contractItems(c: DbClient, p: Principal, today: string, expiryMax: number, noticeMax: number): Promise<AttentionItem[]> {
  const ps = new SqlParams();
  const me = ps.add(p.id);
  const from = ps.add(addDays(today, -CONTRACT_LOOKBACK_DAYS));
  const expUntil = ps.add(addDays(today, expiryMax));
  const notUntil = ps.add(addDays(today, noticeMax));
  const rows = (await c.query(
    `SELECT ct.id, ct.code, ct.title, ct.status, ct.expiry_date, ct.renewal_notice_deadline, ct.renewal_decision, ct.is_confidential,
            u.full_name AS owner_name, (ct.owner_id = ${me} OR ct.renewal_owner_id = ${me} OR ct.created_by = ${me}) AS mine
       FROM contracts ct LEFT JOIN users u ON u.id = COALESCE(ct.renewal_owner_id, ct.owner_id)
      WHERE ct.deleted_at IS NULL AND ct.status = 'ACTIVE'
        AND ((ct.expiry_date BETWEEN ${from}::date AND ${expUntil}::date)
          OR (COALESCE(ct.renewal_decision, 'PENDING') = 'PENDING' AND ct.renewal_notice_deadline BETWEEN ${from}::date AND ${notUntil}::date))
        AND ${contractReadCond(p, 'ct', ps)}`, ps.values)).rows;
  const sev = (days: number): Severity => (days < 0 ? 'OVERDUE' : days <= CONTRACT_DUE_SOON_DAYS ? 'DUE_SOON' : 'UPCOMING');
  const out: AttentionItem[] = [];
  for (const r of rows) {
    const base = { entity: 'contract' as const, entity_id: r.id, code: r.code, title: r.title, status: r.status, group: (r.mine ? 'MINE' : 'SCOPE') as 'MINE' | 'SCOPE', owner_name: r.owner_name, confidential: !!r.is_confidential };
    if (r.expiry_date && r.expiry_date <= addDays(today, expiryMax)) {
      const days = dayDiff(today, r.expiry_date);
      const why = days < 0 ? { code: 'CONTRACT_EXPIRED', n: -days } : dueReason('CONTRACT_EXPIRY', days);
      out.push(item({ ...base, key: `CONTRACT_EXPIRY:${r.id}`, kind: 'CONTRACT_EXPIRY', severity: sev(days), due_date: r.expiry_date, days, reason_code: why.code, reason_args: { n: why.n } }));
    }
    if (r.renewal_notice_deadline && (r.renewal_decision ?? 'PENDING') === 'PENDING' && r.renewal_notice_deadline <= addDays(today, noticeMax)) {
      const days = dayDiff(today, r.renewal_notice_deadline);
      const why = days < 0 ? { code: 'CONTRACT_NOTICE_MISSED', n: -days } : dueReason('CONTRACT_NOTICE', days);
      out.push(item({ ...base, key: `CONTRACT_NOTICE:${r.id}`, kind: 'CONTRACT_NOTICE', severity: sev(days), due_date: r.renewal_notice_deadline, days, reason_code: why.code, reason_args: { n: why.n } }));
    }
  }
  return out;
}

async function paymentItems(c: DbClient, p: Principal, today: string, upcomingDays: number, dueSoon: number): Promise<AttentionItem[]> {
  const ps = new SqlParams();
  const me = ps.add(p.id);
  const until = ps.add(addDays(today, upcomingDays));
  const rows = (await c.query(
    `SELECT m.id, m.code AS milestone_code, s.due_date, ct.id AS contract_id, ct.code AS contract_code, ct.title, ct.status, ct.is_confidential,
            u.full_name AS owner_name, (m.owner_id = ${me} OR ct.owner_id = ${me}) AS mine,
            (m.planned_total_vnd - COALESCE(pd.paid, 0))::text AS amount_due_vnd
       FROM payment_milestones m JOIN contracts ct ON ct.id = m.contract_id JOIN payment_milestone_schedule s ON s.milestone_id = m.id
       LEFT JOIN users u ON u.id = COALESCE(m.owner_id, ct.owner_id)
       LEFT JOIN LATERAL (SELECT SUM(CASE WHEN py.payment_type = 'REFUND' THEN -py.amount_vnd ELSE py.amount_vnd END) AS paid
                            FROM payments py WHERE py.milestone_id = m.id AND py.status = 'PAID') pd ON true
      WHERE NOT m.is_cancelled AND NOT m.is_on_hold AND ct.deleted_at IS NULL AND ct.status = 'ACTIVE'
        AND s.due_date IS NOT NULL AND s.due_date <= ${until}::date
        AND m.planned_total_vnd > COALESCE(pd.paid, 0)
        AND ${contractReadCond(p, 'ct', ps)}`, ps.values)).rows;
  return rows.map((r) => {
    const days = dayDiff(today, r.due_date);
    const why = dueReason('PAYMENT', days);
    return item({
      key: `PAYMENT_DUE:${r.id}`, kind: 'PAYMENT_DUE', severity: days < 0 ? 'OVERDUE' : days <= dueSoon ? 'DUE_SOON' : 'UPCOMING',
      group: r.mine ? 'MINE' : 'SCOPE', entity: 'contract', entity_id: r.contract_id, code: r.contract_code, title: r.title, status: r.status,
      due_date: r.due_date, days, reason_code: why.code, reason_args: { n: why.n, milestone: r.milestone_code }, owner_name: r.owner_name,
      confidential: !!r.is_confidential, amount_due_vnd: r.amount_due_vnd,
    });
  });
}

// ---------------- Tuỳ chọn người dùng ----------------

export async function getPrefs(c: DbClient, p: Principal) {
  const r = await c.query('SELECT digest_enabled FROM attention_prefs WHERE user_id = $1', [p.id]);
  return { digest_enabled: r.rowCount ? !!r.rows[0].digest_enabled : true };
}

export async function setPrefs(c: DbClient, p: Principal, b: { digest_enabled: boolean }, ctx: AuditCtx) {
  const before = await getPrefs(c, p);
  await c.query(
    `INSERT INTO attention_prefs (user_id, digest_enabled) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET digest_enabled = EXCLUDED.digest_enabled, updated_at = now()`, [p.id, b.digest_enabled]);
  const after = { digest_enabled: b.digest_enabled };
  await writeAudit(c, { ...ctx, action: 'attention.preferences', entity: 'user', entityId: p.id, before, after });
  return after;
}
