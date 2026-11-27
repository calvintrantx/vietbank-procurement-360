import { describe, expect, it } from 'vitest';
import {
  addBusinessDays, businessDaysBetween, computeSla, isBusinessDay, overlapBusinessDays, type MilestoneInput, type PauseInput, type WorkCalendar,
} from '../../src/modules/sla/calendar.js';

// Lịch: T2-T6, nghỉ lễ 01-02/09/2026 (Thứ Ba, Thứ Tư)
const cal: WorkCalendar = { workingDays: new Set([1, 2, 3, 4, 5]), holidays: new Set(['2026-09-01', '2026-09-02']) };
const TODAY = '2026-11-27'; // Thứ Sáu

const m = (code: string, seq: number, target: number, status: string, start: string | null, end: string | null = null): MilestoneInput =>
  ({ code, seq, target_days: target, status, actual_start: start, actual_end: end, planned_end: null });
const pause = (code: string, party: string, start: string, end: string | null, status = 'APPROVED'): PauseInput =>
  ({ milestone_code: code, waiting_party: party, start_date: start, end_date: end, status });

describe('Work calendar', () => {
  it('recognises weekends and holidays', () => {
    expect(isBusinessDay('2026-11-27', cal)).toBe(true);
    expect(isBusinessDay('2026-11-28', cal)).toBe(false); // Thứ Bảy
    expect(isBusinessDay('2026-11-29', cal)).toBe(false); // Chủ nhật
    expect(isBusinessDay('2026-09-01', cal)).toBe(false); // lễ
  });

  it('adds business days skipping weekends and holidays', () => {
    expect(addBusinessDays('2026-11-27', 0, cal)).toBe('2026-11-27');
    expect(addBusinessDays('2026-11-27', 1, cal)).toBe('2026-11-30');
    // T6 28/08 + 2: 31/08 (1), 01-02/09 lễ, 03/09 (2)
    expect(addBusinessDays('2026-08-28', 2, cal)).toBe('2026-09-03');
    expect(() => addBusinessDays('2026-11-27', -1, cal)).toThrow();
    expect(() => addBusinessDays('2026-11-27', 1, { workingDays: new Set(), holidays: new Set() })).toThrow('no working days');
  });

  it('counts business days in (a, b]', () => {
    expect(businessDaysBetween('2026-08-28', '2026-09-07', cal)).toBe(4); // 31/08, 03/09, 04/09, 07/09
    expect(businessDaysBetween('2026-11-27', '2026-11-27', cal)).toBe(0);
    expect(businessDaysBetween('2026-11-27', '2026-11-20', cal)).toBe(0);
    expect(businessDaysBetween('2026-11-02', '2026-11-27', cal)).toBe(19);
  });

  it('counts overlapping pause intervals only once', () => {
    const ivs = [{ start: '2026-11-04', end: '2026-11-06' }, { start: '2026-11-05', end: '2026-11-10' }];
    // (04,06] -> 05, 06 ; (05,10] -> 06, 09, 10 ; hợp = 05, 06, 09, 10
    expect(overlapBusinessDays('2026-11-02', '2026-11-13', ivs, cal)).toBe(4);
    expect(overlapBusinessDays('2026-11-02', '2026-11-13', [], cal)).toBe(0);
  });
});

describe('computeSla', () => {
  it('computes per-milestone states, pauses, waiting time by party and compliance', () => {
    const ms = [
      m('A', 1, 2, 'DONE', '2026-11-02', '2026-11-04'),
      m('B', 2, 3, 'DONE', '2026-11-04', '2026-11-12'),
      m('C', 3, 10, 'IN_PROGRESS', '2026-11-16'),
      m('D', 4, 5, 'NOT_STARTED', null),
      m('E', 5, 7, 'SKIPPED', null),
    ];
    const pauses = [
      pause('A', 'REQUESTOR', '2026-11-02', '2026-11-03'),
      pause('B', 'VENDOR', '2026-11-05', '2026-11-09'),
      pause('C', 'LEGAL', '2026-11-17', null, 'PENDING'),   // chưa duyệt -> không trừ
      pause('C', 'IT', '2026-11-17', '2026-11-20', 'REJECTED'),
    ];
    const r = computeSla(ms, pauses, TODAY, cal);
    const by = Object.fromEntries(r.milestones.map((x) => [x.code, x]));
    // A: gộp 2 ngày (03, 04), dừng 1 (03) -> 1 <= 2
    expect(by.A).toMatchObject({ state: 'DONE_ON_TIME', elapsed_days: 1, paused_days: 1, variance_days: -1 });
    // B: gộp 6 ngày (05,06,09,10,11,12), dừng 2 (06, 09) -> 4 > 3
    expect(by.B).toMatchObject({ state: 'DONE_LATE', elapsed_days: 4, paused_days: 2, variance_days: 1 });
    // C: (16/11, 27/11] = 9 ngày, ngưỡng nguy cơ ceil(10 * 0.8) = 8
    expect(by.C).toMatchObject({ state: 'AT_RISK', elapsed_days: 9, paused_days: 0, variance_days: -1 });
    expect(by.D.state).toBe('NOT_STARTED');
    expect(by.E.state).toBe('SKIPPED');
    expect(r.total_lead_time_days).toBe(19);
    expect(r.paused_days).toBe(3);
    expect(r.procurement_processing_days).toBe(16);
    expect(r.waiting_days_by_party).toEqual({ REQUESTOR: 1, VENDOR: 2 });
    expect(r.target_total_days).toBe(20); // 2 + 3 + 10 + 5 (bỏ mốc SKIPPED)
    expect(r.compliance_pct).toBe(50);
    expect(r.overdue_count).toBe(1);
    expect(r.completed).toBe(false);
  });

  it('flags OVERDUE and ON_TRACK, and honours the at-risk ratio', () => {
    const r = computeSla([m('X', 1, 3, 'IN_PROGRESS', '2026-11-02'), m('Y', 2, 10, 'IN_PROGRESS', '2026-11-23')], [], TODAY, cal);
    expect(r.milestones[0]).toMatchObject({ state: 'OVERDUE', elapsed_days: 19, variance_days: 16 });
    expect(r.milestones[1]).toMatchObject({ state: 'ON_TRACK', elapsed_days: 4 });
    expect(r.compliance_pct).toBeNull();
    const strict = computeSla([m('Y', 1, 10, 'IN_PROGRESS', '2026-11-23')], [], TODAY, cal, 0.4);
    expect(strict.milestones[0].state).toBe('AT_RISK'); // 4 >= ceil(10 * 0.4)
  });

  it('stops the clock when every milestone is done or skipped', () => {
    const r = computeSla([m('A', 1, 2, 'DONE', '2026-11-02', '2026-11-04'), m('B', 2, 3, 'SKIPPED', null)], [], TODAY, cal);
    expect(r.completed).toBe(true);
    expect(r.total_lead_time_days).toBe(2);
    expect(r.compliance_pct).toBe(100);
    expect(r.overdue_count).toBe(0);
  });
});
