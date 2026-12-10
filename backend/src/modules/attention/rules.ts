/**
 * "Việc cần chú ý": logic thuần (không truy cập DB) dùng chung cho API, tóm tắt hằng ngày và công cụ Copilot.
 * Thiết kế: docs/superpowers/specs/2026-12-10-attention-digest-design.md
 */

export type Severity = 'OVERDUE' | 'DUE_SOON' | 'UPCOMING';
export const SEVERITIES: Severity[] = ['OVERDUE', 'DUE_SOON', 'UPCOMING'];
export type AttentionKind = 'SLA' | 'PR_DEADLINE' | 'TASK_DEADLINE' | 'APPROVAL' | 'CONTRACT_EXPIRY' | 'CONTRACT_NOTICE' | 'PAYMENT_DUE';
export const KINDS: AttentionKind[] = ['SLA', 'PR_DEADLINE', 'TASK_DEADLINE', 'APPROVAL', 'CONTRACT_EXPIRY', 'CONTRACT_NOTICE', 'PAYMENT_DUE'];
export type Lang = 'vi' | 'en';

const VN_OFFSET_MIN = 7 * 60;
const DEFAULT_DIGEST_MINUTES = 7 * 60 + 30;

/** Ngày (YYYY-MM-DD) và số phút trong ngày theo giờ Việt Nam (UTC+7, không có giờ mùa hè). */
export function vnClock(now: Date): { date: string; minutes: number } {
  const local = new Date(now.getTime() + VN_OFFSET_MIN * 60_000);
  return { date: local.toISOString().slice(0, 10), minutes: local.getUTCHours() * 60 + local.getUTCMinutes() };
}

/** "HH:MM" (00:00–23:59) -> số phút trong ngày; giá trị không hợp lệ trả về fallback. */
export function parseHhmm(v: unknown, fallback = DEFAULT_DIGEST_MINUTES): number {
  if (typeof v !== 'string') return fallback;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
}

/** Số ngày lịch từ `from` tới `to` (âm nếu `to` ở trước). */
export function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Hạn chót: đã qua -> OVERDUE; còn <= dueSoonDays ngày -> DUE_SOON; còn lại không cần chú ý. */
export function deadlineSeverity(daysLeft: number, dueSoonDays: number): Severity | null {
  if (daysLeft < 0) return 'OVERDUE';
  if (daysLeft <= dueSoonDays) return 'DUE_SOON';
  return null;
}

const RANK: Record<Severity, number> = { OVERDUE: 0, DUE_SOON: 1, UPCOMING: 2 };

/** Sắp xếp: mức độ (trễ trước), rồi ngày hạn tăng dần; không có ngày đứng cuối nhóm. */
export function sortItems<T extends { severity: Severity; due_date: string | null }>(items: T[]): T[] {
  return items.slice().sort((a, b) => {
    const r = RANK[a.severity] - RANK[b.severity];
    if (r) return r;
    if (a.due_date === b.due_date) return 0;
    if (!a.due_date) return 1;
    if (!b.due_date) return -1;
    return a.due_date < b.due_date ? -1 : 1;
  });
}

type Args = Record<string, string | number>;
const REASONS: Record<string, [string, string]> = {
  SLA_OVERDUE: ['Mốc SLA {milestone} trễ {n} ngày làm việc', 'SLA milestone {milestone} is {n} working day(s) late'],
  SLA_AT_RISK: ['Mốc SLA {milestone} sắp trễ, còn {n} ngày làm việc', 'SLA milestone {milestone} at risk, {n} working day(s) left'],
  PR_OVERDUE: ['PR quá hạn {n} ngày', 'PR deadline passed {n} day(s) ago'],
  PR_DUE: ['PR đến hạn sau {n} ngày', 'PR due in {n} day(s)'],
  PR_DUE_TODAY: ['PR đến hạn hôm nay', 'PR due today'],
  TASK_OVERDUE: ['Công việc quá hạn {n} ngày', 'Task overdue by {n} day(s)'],
  TASK_DUE: ['Công việc đến hạn sau {n} ngày', 'Task due in {n} day(s)'],
  TASK_DUE_TODAY: ['Công việc đến hạn hôm nay', 'Task due today'],
  APPROVAL_WAITING: ['Chờ bạn duyệt bước {step}, đã {hours} giờ', 'Waiting for your approval at step {step} for {hours} hour(s)'],
  CONTRACT_EXPIRY: ['Hợp đồng hết hạn sau {n} ngày', 'Contract expires in {n} day(s)'],
  CONTRACT_EXPIRY_TODAY: ['Hợp đồng hết hạn hôm nay', 'Contract expires today'],
  CONTRACT_EXPIRED: ['Hợp đồng đã hết hạn {n} ngày nhưng vẫn ở trạng thái hiệu lực', 'Contract expired {n} day(s) ago but is still active'],
  CONTRACT_NOTICE_MISSED: ['Đã quá hạn báo trước gia hạn / chấm dứt {n} ngày, chưa có quyết định', 'Renewal / termination notice deadline passed {n} day(s) ago with no decision'],
  CONTRACT_NOTICE: ['Hạn báo trước gia hạn / chấm dứt còn {n} ngày', 'Renewal / termination notice due in {n} day(s)'],
  CONTRACT_NOTICE_TODAY: ['Hạn báo trước gia hạn / chấm dứt là hôm nay', 'Renewal / termination notice due today'],
  PAYMENT_OVERDUE: ['Đợt thanh toán {milestone} quá hạn {n} ngày', 'Payment {milestone} overdue by {n} day(s)'],
  PAYMENT_DUE: ['Đợt thanh toán {milestone} đến hạn sau {n} ngày', 'Payment {milestone} due in {n} day(s)'],
  PAYMENT_DUE_TODAY: ['Đợt thanh toán {milestone} đến hạn hôm nay', 'Payment {milestone} due today'],
};

/** Câu lý do theo ngôn ngữ; mã lạ trả về chính mã đó. */
export function reasonText(code: string, args: Args, lang: Lang): string {
  const t = REASONS[code];
  if (!t) return code;
  return t[lang === 'en' ? 1 : 0].replace(/\{(\w+)\}/g, (_, k: string) => (args[k] === undefined ? '' : String(args[k])));
}

/** Mã lý do cho hạn chót theo ngày: quá hạn / hôm nay / sau N ngày. */
const DUE_CODES = {
  PR: ['PR_OVERDUE', 'PR_DUE_TODAY', 'PR_DUE'],
  TASK: ['TASK_OVERDUE', 'TASK_DUE_TODAY', 'TASK_DUE'],
  PAYMENT: ['PAYMENT_OVERDUE', 'PAYMENT_DUE_TODAY', 'PAYMENT_DUE'],
  CONTRACT_EXPIRY: ['CONTRACT_EXPIRY_TODAY', 'CONTRACT_EXPIRY_TODAY', 'CONTRACT_EXPIRY'],
  CONTRACT_NOTICE: ['CONTRACT_NOTICE_TODAY', 'CONTRACT_NOTICE_TODAY', 'CONTRACT_NOTICE'],
} as const;
export function dueReason(kind: keyof typeof DUE_CODES, days: number): { code: string; n: number } {
  const [over, today, due] = DUE_CODES[kind];
  if (days < 0) return { code: over, n: -days };
  return days === 0 ? { code: today, n: 0 } : { code: due, n: days };
}

export interface Summarizable {
  severity: Severity; group: 'MINE' | 'SCOPE'; code: string; title: string; confidential: boolean;
  reason_code: string; reason_args: Args; due_date: string | null;
}

const shorten = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * Tóm tắt cho thông báo: số đếm theo mức, số việc "của tôi", tối đa `max` dòng khẩn nhất.
 * Hồ sơ mật chỉ được đếm, không ghi mã / tiêu đề (thông báo được lưu lại, quyền có thể bị thu hồi sau đó).
 */
export function summarize(items: Summarizable[], lang: Lang, max = 5) {
  const counts: Record<Severity, number> = { OVERDUE: 0, DUE_SOON: 0, UPCOMING: 0 };
  for (const i of items) counts[i.severity] += 1;
  const visible = sortItems(items).filter((i) => !i.confidential);
  const top = visible.slice(0, max).map((i) => `${i.code} - ${shorten(i.title, 60)}: ${reasonText(i.reason_code, i.reason_args, lang)}`);
  return { counts, total: items.length, mine: items.filter((i) => i.group === 'MINE').length, top, more: items.length - top.length };
}
