import { describe, expect, it } from 'vitest';
import { dayDiff, deadlineSeverity, parseHhmm, reasonText, sortItems, summarize, vnClock } from '../../src/modules/attention/rules.js';

describe('attention rules', () => {
  it('uses Vietnam time (UTC+7) for the digest date and clock', () => {
    expect(vnClock(new Date('2026-12-10T00:30:00Z'))).toEqual({ date: '2026-12-10', minutes: 7 * 60 + 30 });
    expect(vnClock(new Date('2026-12-10T17:05:00Z'))).toEqual({ date: '2026-12-11', minutes: 5 });
  });

  it('parses HH:MM and falls back on invalid values', () => {
    expect(parseHhmm('07:30')).toBe(450);
    expect(parseHhmm('23:59')).toBe(1439);
    expect(parseHhmm('24:00')).toBe(450);
    expect(parseHhmm('7h')).toBe(450);
    expect(parseHhmm(null, 600)).toBe(600);
  });

  it('classifies deadlines', () => {
    expect(dayDiff('2026-12-10', '2026-12-08')).toBe(-2);
    expect(deadlineSeverity(-1, 2)).toBe('OVERDUE');
    expect(deadlineSeverity(0, 2)).toBe('DUE_SOON');
    expect(deadlineSeverity(2, 2)).toBe('DUE_SOON');
    expect(deadlineSeverity(3, 2)).toBeNull();
  });

  it('sorts by severity, then due date (missing dates last)', () => {
    const s = sortItems([
      { key: 'a', severity: 'UPCOMING' as const, due_date: '2026-12-11' },
      { key: 'b', severity: 'DUE_SOON' as const, due_date: null },
      { key: 'c', severity: 'OVERDUE' as const, due_date: '2026-12-09' },
      { key: 'd', severity: 'DUE_SOON' as const, due_date: '2026-12-11' },
      { key: 'e', severity: 'OVERDUE' as const, due_date: '2026-12-01' },
    ]);
    expect(s.map((x) => x.key)).toEqual(['e', 'c', 'd', 'b', 'a']);
  });

  it('summarises counts and lists the most urgent non-confidential items only', () => {
    const base = { group: 'MINE' as const, reason_code: 'PR_OVERDUE', reason_args: { n: 3 }, title: 'Mua máy chủ', days: -3, due_date: '2026-12-07' };
    const items = [
      { ...base, key: '1', severity: 'OVERDUE' as const, code: 'PR-SECRET', confidential: true },
      { ...base, key: '2', severity: 'OVERDUE' as const, code: 'PR-0002', confidential: false },
      { ...base, key: '3', severity: 'DUE_SOON' as const, code: 'PR-0003', confidential: false, group: 'SCOPE' as const },
      { ...base, key: '4', severity: 'UPCOMING' as const, code: 'PR-0004', confidential: false },
    ];
    const s = summarize(items, 'vi', 2);
    expect(s.counts).toEqual({ OVERDUE: 2, DUE_SOON: 1, UPCOMING: 1 });
    expect(s.total).toBe(4);
    expect(s.mine).toBe(3);
    expect(s.top).toHaveLength(2);
    expect(s.top.join(' ')).not.toContain('PR-SECRET');
    expect(s.top[0]).toContain('PR-0002');
    expect(s.more).toBe(2);
  });

  it('renders reasons in both languages', () => {
    expect(reasonText('SLA_OVERDUE', { milestone: 'EVALUATION', n: 2 }, 'vi')).toBe('Mốc SLA EVALUATION trễ 2 ngày làm việc');
    expect(reasonText('SLA_OVERDUE', { milestone: 'EVALUATION', n: 2 }, 'en')).toBe('SLA milestone EVALUATION is 2 working day(s) late');
    expect(reasonText('APPROVAL_WAITING', { step: 2, hours: 30 }, 'vi')).toBe('Chờ bạn duyệt bước 2, đã 30 giờ');
    expect(reasonText('UNKNOWN', {}, 'vi')).toBe('UNKNOWN');
  });
});
