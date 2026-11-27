/**
 * Lịch làm việc (thuần, không DB): ngày làm việc = thứ trong tuần thuộc `workingDays` và không phải ngày lễ.
 * Quy ước: businessDaysBetween(a, b) đếm số ngày làm việc trong (a, b] -> cùng ngày = 0.
 *          addBusinessDays(a, n) trả về ngày làm việc thứ n sau a (n = 0 -> a).
 */
export interface WorkCalendar { holidays: Set<string>; workingDays: Set<number> } // 0 = Chủ nhật ... 6 = Thứ bảy

export const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5];

const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);
const nextDay = (d: Date) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + 1); return x; };

export function isBusinessDay(day: string, cal: WorkCalendar): boolean {
  return cal.workingDays.has(toDate(day).getUTCDay()) && !cal.holidays.has(day);
}

export function addBusinessDays(start: string, n: number, cal: WorkCalendar): string {
  if (n < 0) throw new Error('n must be >= 0');
  let d = toDate(start);
  let left = n;
  for (let guard = 0; left > 0; guard++) {
    if (guard > 3700) throw new Error('Calendar has no working days');
    d = nextDay(d);
    if (isBusinessDay(fmt(d), cal)) left--;
  }
  return fmt(d);
}

export function businessDaysBetween(a: string, b: string, cal: WorkCalendar): number {
  if (b <= a) return 0;
  let n = 0;
  for (let d = nextDay(toDate(a)); fmt(d) <= b; d = nextDay(d)) if (isBusinessDay(fmt(d), cal)) n++;
  return n;
}

/** Số ngày làm việc của phần giao giữa (a, b] và hợp các khoảng tạm dừng (không đếm trùng khi các khoảng chồng nhau). */
export function overlapBusinessDays(a: string, b: string, intervals: { start: string; end: string }[], cal: WorkCalendar): number {
  if (b <= a || !intervals.length) return 0;
  let n = 0;
  for (let d = nextDay(toDate(a)); fmt(d) <= b; d = nextDay(d)) {
    const day = fmt(d);
    if (!isBusinessDay(day, cal)) continue;
    if (intervals.some((iv) => day > iv.start && day <= iv.end)) n++;
  }
  return n;
}

export type MilestoneState = 'NOT_STARTED' | 'ON_TRACK' | 'AT_RISK' | 'OVERDUE' | 'DONE_ON_TIME' | 'DONE_LATE' | 'SKIPPED';

export interface MilestoneInput {
  code: string; seq: number; target_days: number; status: string; actual_start: string | null; actual_end: string | null; planned_end: string | null;
}
export interface PauseInput { milestone_code: string; waiting_party: string; start_date: string; end_date: string | null; status: string }

/**
 * Tính SLA: thời gian thực tế từng mốc (ngày làm việc, đã trừ tạm dừng được duyệt), chênh lệch so với mục tiêu,
 * trạng thái, tổng lead time, thời gian chờ từng bên và thời gian xử lý của Phòng Mua sắm.
 */
export function computeSla(milestones: MilestoneInput[], pauses: PauseInput[], today: string, cal: WorkCalendar, atRiskRatio = 0.8) {
  const approved = pauses.filter((p) => p.status === 'APPROVED').map((p) => ({ ...p, end: p.end_date ?? today, start: p.start_date }));
  const rows = milestones.slice().sort((x, y) => x.seq - y.seq).map((m) => {
    if (m.status === 'SKIPPED') return { code: m.code, state: 'SKIPPED' as MilestoneState, elapsed_days: 0, paused_days: 0, variance_days: 0 };
    if (!m.actual_start) return { code: m.code, state: 'NOT_STARTED' as MilestoneState, elapsed_days: 0, paused_days: 0, variance_days: 0 };
    const end = m.actual_end ?? today;
    const gross = businessDaysBetween(m.actual_start, end, cal);
    const paused = overlapBusinessDays(m.actual_start, end, approved.filter((p) => p.milestone_code === m.code), cal);
    const elapsed = gross - paused;
    const variance = elapsed - m.target_days;
    let state: MilestoneState;
    if (m.actual_end) state = elapsed <= m.target_days ? 'DONE_ON_TIME' : 'DONE_LATE';
    else if (elapsed > m.target_days) state = 'OVERDUE';
    else if (m.target_days > 0 && elapsed >= Math.ceil(m.target_days * atRiskRatio)) state = 'AT_RISK';
    else state = 'ON_TRACK';
    return { code: m.code, state, elapsed_days: elapsed, paused_days: paused, variance_days: variance };
  });
  const started = milestones.filter((m) => m.actual_start).map((m) => m.actual_start!).sort();
  const first = started[0] ?? null;
  const allDone = milestones.every((m) => m.status === 'DONE' || m.status === 'SKIPPED');
  const lastEnd = allDone ? milestones.map((m) => m.actual_end).filter(Boolean).sort().at(-1) ?? today : today;
  const leadTime = first ? businessDaysBetween(first, lastEnd, cal) : 0;
  const waitingByParty: Record<string, number> = {};
  for (const p of approved) {
    const s = first && p.start < first ? first : p.start;
    const e = p.end > lastEnd ? lastEnd : p.end;
    waitingByParty[p.waiting_party] = (waitingByParty[p.waiting_party] ?? 0) + overlapBusinessDays(s, e, [p], cal);
  }
  const allPauses = first ? overlapBusinessDays(first, lastEnd, approved, cal) : 0;
  const done = rows.filter((r) => r.state === 'DONE_ON_TIME' || r.state === 'DONE_LATE');
  return {
    milestones: rows,
    total_lead_time_days: leadTime,
    waiting_days_by_party: waitingByParty,
    paused_days: allPauses,
    procurement_processing_days: leadTime - allPauses,
    target_total_days: milestones.filter((m) => m.status !== 'SKIPPED').reduce((a, m) => a + m.target_days, 0),
    compliance_pct: done.length ? Math.round((done.filter((r) => r.state === 'DONE_ON_TIME').length / done.length) * 1000) / 10 : null,
    overdue_count: rows.filter((r) => r.state === 'OVERDUE' || r.state === 'DONE_LATE').length,
    completed: allDone,
  };
}
