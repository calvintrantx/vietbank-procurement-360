import { describe, expect, it } from 'vitest';
import { allocate, computeChain, rootOf, figuresForPrSet, topmostOf } from '../../src/modules/finance/engine.js';
import { fromCents, toCents } from '../../src/core/money.js';
import { buildCommitteeSteps, nextAfterApproval, selectInternalSteps, type RuleRow } from '../../src/modules/ttms/approval.js';
import { milestoneFigures } from '../../src/modules/contracts/service.js';
import { csvCell } from '../../src/modules/plans/routes.js';
import { detectMime } from '../../src/modules/documents/routes.js';

describe('allocate (largest remainder)', () => {
  it('always sums exactly to the total', () => {
    const cases: [bigint, bigint[]][] = [
      [100n, [1n, 1n, 1n]], [1_000_000_001n, [3n, 3n, 3n]], [7n, [5n, 0n, 2n]], [-10n, [1n, 2n]], [0n, [1n, 2n]], [999n, [1n]],
    ];
    for (const [total, w] of cases) {
      const parts = allocate(total, w);
      expect(parts.reduce((a, b) => a + b, 0n)).toBe(total);
      expect(parts).toHaveLength(w.length);
    }
    expect(allocate(100n, [1n, 1n, 1n])).toEqual([34n, 33n, 33n]);
    expect(allocate(10n, [0n, 0n])).toEqual([10n, 0n]);
    expect(allocate(5n, [])).toEqual([]);
  });
});

describe('computeChain: no double counting across plans, parents and children', () => {
  const prParent = new Map<string, string | null>([['P', null], ['C1', 'P'], ['C2', 'P'], ['U', null]]);
  const lineToPr = new Map([['lp', 'P'], ['l1', 'C1'], ['l2', 'C2'], ['lu', 'U']]);
  const input = {
    prParent, lineToPr,
    links: [{ prId: 'P', planId: 'A', allocated: 600n }, { prId: 'P', planId: 'B', allocated: 400n }],
    ttmsLines: [
      { id: 't1', prLineId: 'l1', totalVnd: 300n, status: 'APPROVED' },
      { id: 't2', prLineId: 'l2', totalVnd: 201n, status: 'APPROVED' },
      { id: 't3', prLineId: 'lp', totalVnd: 50n, status: 'INTERNAL_REVIEW' },
      { id: 't4', prLineId: 'lp', totalVnd: 999n, status: 'REJECTED' },
      { id: 't5', prLineId: 'lu', totalVnd: 70n, status: 'APPROVED' },
    ],
    contractLines: [
      { id: 'c1', contractId: 'K1', ttmsLineId: 't1', totalVnd: 300n },
      { id: 'c2', contractId: 'K1', ttmsLineId: 't2', totalVnd: 201n },
      { id: 'c3', contractId: 'K2', ttmsLineId: 't5', totalVnd: 70n },
    ],
    payments: [
      { contractId: 'K1', amountVnd: 251n, type: 'ADVANCE' },
      { contractId: 'K1', amountVnd: 1n, type: 'REFUND' },
      { contractId: 'K2', amountVnd: 70n, type: 'FINAL' },
    ],
  };
  const r = computeChain(input);

  it('rolls children up to the root PR', () => {
    expect(rootOf(prParent, 'C2')).toBe('P');
    expect(r.byRoot.get('P')).toEqual({ inApproval: 50n, committed: 501n, ordered: 501n, paid: 250n });
    expect(r.byPrOwn.get('C1')!.committed).toBe(300n);
  });

  it('splits root figures across plans exactly (sum of plans + unplanned = grand total)', () => {
    const a = r.byPlan.get('A')!; const b = r.byPlan.get('B')!;
    expect(a.allocated + b.allocated).toBe(1000n);
    expect(a.committed + b.committed).toBe(501n);
    expect(a.paid + b.paid).toBe(250n);
    expect(a.committed).toBe(301n); // 501 * 0.6 = 300.6 -> phần dư lớn nhất
    expect(r.unplanned).toEqual({ inApproval: 0n, committed: 70n, ordered: 70n, paid: 70n });
    const grandCommitted = [...r.byPlan.values()].reduce((s, x) => s + x.committed, 0n) + r.unplanned.committed;
    expect(grandCommitted).toBe(571n); // 300 + 201 + 70, REJECTED và đang duyệt không tính
  });
});

describe('money helpers', () => {
  it('converts without floating point errors', () => {
    expect(toCents('1234567890123456.78')).toBe(123456789012345678n);
    expect(toCents('0.1') + toCents('0.2')).toBe(toCents('0.3'));
    expect(toCents('10.005')).toBe(1001n);
    expect(fromCents(-5n)).toBe('-0.05');
    expect(fromCents(123456n)).toBe('1234.56');
    expect(() => toCents('1e5')).toThrow();
  });
});

describe('TTMS approval planning', () => {
  const rules: RuleRow[] = [
    { stage: 'INTERNAL', category_id: null, purchase_type: null, min_amount_vnd: '0', max_amount_vnd: '500000000', step_no: 1, required_role_code: 'TEAM_LEAD' },
    { stage: 'INTERNAL', category_id: null, purchase_type: null, min_amount_vnd: '0', max_amount_vnd: '500000000', step_no: 2, required_role_code: 'MANAGER' },
    { stage: 'INTERNAL', category_id: null, purchase_type: null, min_amount_vnd: '500000000', max_amount_vnd: null, step_no: 1, required_role_code: 'TEAM_LEAD' },
    { stage: 'INTERNAL', category_id: null, purchase_type: null, min_amount_vnd: '500000000', max_amount_vnd: null, step_no: 2, required_role_code: 'MANAGER' },
    { stage: 'INTERNAL', category_id: null, purchase_type: null, min_amount_vnd: '500000000', max_amount_vnd: null, step_no: 3, required_role_code: 'DIRECTOR' },
    { stage: 'INTERNAL', category_id: 'cat-it', purchase_type: 'EMERGENCY', min_amount_vnd: '0', max_amount_vnd: null, step_no: 1, required_role_code: 'MANAGER' },
  ];
  it('selects by amount band (boundary goes to the upper band)', () => {
    expect(selectInternalSteps(rules, 499_999_999n, [], []).map((s) => s.required_role_code)).toEqual(['TEAM_LEAD', 'MANAGER']);
    expect(selectInternalSteps(rules, 500_000_000n, [], []).map((s) => s.required_role_code)).toEqual(['TEAM_LEAD', 'MANAGER', 'DIRECTOR']);
  });
  it('prefers the most specific rule set', () => {
    expect(selectInternalSteps(rules, 2_000_000_000n, ['cat-it'], ['EMERGENCY']).map((s) => s.required_role_code)).toEqual(['MANAGER']);
  });
  it('builds 5 committee seats, parallel or sequential members', () => {
    const seats = { MEMBER_1: 'a', MEMBER_2: 'b', MEMBER_3: 'c', VICE_CHAIR: 'v', CHAIR: 'ch' };
    expect(buildCommitteeSteps(seats, 'parallel').map((s) => `${s.seat}:${s.step_no}`)).toEqual(['MEMBER_1:1', 'MEMBER_2:1', 'MEMBER_3:1', 'VICE_CHAIR:2', 'CHAIR:3']);
    expect(buildCommitteeSteps(seats, 'sequential').map((s) => s.step_no)).toEqual([1, 2, 3, 4, 5]);
    expect(() => buildCommitteeSteps({ ...seats, CHAIR: '' }, 'parallel')).toThrow();
  });
  it('waits for parallel steps and then moves to the next stage', () => {
    const rows = [
      { id: 'i1', stage: 'INTERNAL', step_no: 1, status: 'approved' },
      { id: 'm1', stage: 'COMMITTEE', step_no: 1, status: 'pending' },
      { id: 'm2', stage: 'COMMITTEE', step_no: 1, status: 'pending' },
      { id: 'v', stage: 'COMMITTEE', step_no: 2, status: 'waiting' },
    ];
    expect(nextAfterApproval(rows, 'm1')).toEqual({ waitParallel: true, nextStage: null, nextStep: null });
    rows[1].status = 'approved';
    expect(nextAfterApproval(rows, 'm2')).toEqual({ waitParallel: false, nextStage: 'COMMITTEE', nextStep: 2 });
    expect(nextAfterApproval([{ id: 'x', stage: 'INTERNAL', step_no: 2, status: 'pending' }, { id: 'y', stage: 'COMMITTEE', step_no: 1, status: 'waiting' }], 'x'))
      .toEqual({ waitParallel: false, nextStage: 'COMMITTEE', nextStep: 1 });
  });
});

describe('payment milestone figures', () => {
  const m = { id: 'm', planned_total: '1000.00', planned_date: '2026-01-10', is_cancelled: false, is_on_hold: false };
  it('derives status, outstanding, variance and delay', () => {
    const pays = [
      { milestone_id: 'm', status: 'PAID', payment_type: 'PARTIAL', amount: '600.00', actual_date: '2026-01-12' },
      { milestone_id: 'm', status: 'REQUESTED', payment_type: 'PARTIAL', amount: '400.00', actual_date: null },
    ];
    const f = milestoneFigures(m, pays, '2026-01-20');
    expect(f).toMatchObject({ paid_to_date: '600.00', outstanding: '400.00', variance: '-400.00', derived_status: 'OVERDUE', delay_days: 10 });
    const done = milestoneFigures(m, [...pays.slice(0, 1), { milestone_id: 'm', status: 'PAID', payment_type: 'FINAL', amount: '400.00', actual_date: '2026-01-15' }], '2026-02-01');
    expect(done).toMatchObject({ derived_status: 'PAID', outstanding: '0.00', delay_days: 5, last_paid_date: '2026-01-15' });
    const refund = milestoneFigures(m, [{ milestone_id: 'm', status: 'PAID', payment_type: 'ADVANCE', amount: '300.00', actual_date: '2026-01-01' },
      { milestone_id: 'm', status: 'PAID', payment_type: 'REFUND', amount: '50.00', actual_date: '2026-01-02' }], '2026-01-05');
    expect(refund).toMatchObject({ paid_to_date: '250.00', derived_status: 'PARTIALLY_PAID', delay_days: 0 });
    expect(milestoneFigures({ ...m, planned_date: '2026-12-31' }, [], '2026-01-05').derived_status).toBe('NOT_DUE');
  });

  it('uses the event-based due date (basis + N days); an event not yet happened is awaiting trigger, not overdue (MN-5b)', () => {
    const ev = { ...m, due_basis: 'ACCEPTANCE', planned_date: '2026-01-01' };
    expect(milestoneFigures({ ...ev, due_date: null }, [], '2026-02-01')).toMatchObject({ derived_status: 'AWAITING_TRIGGER', due_date: null, forecast_date: '2026-01-01', delay_days: 0 });
    expect(milestoneFigures({ ...ev, due_date: '2026-01-25' }, [], '2026-02-01')).toMatchObject({ derived_status: 'OVERDUE', due_date: '2026-01-25', delay_days: 7 });
    expect(milestoneFigures({ ...ev, due_date: '2026-02-10' }, [], '2026-02-01')).toMatchObject({ derived_status: 'NOT_DUE', forecast_date: '2026-02-10' });
    // Đợt ngày cố định: view trả due_date = planned_date; dữ liệu cũ không có due_date vẫn dùng planned_date.
    expect(milestoneFigures({ ...m, due_basis: 'FIXED_DATE', due_date: '2026-01-10' }, [], '2026-01-20').delay_days).toBe(10);
  });
});

describe('export & upload hardening', () => {
  it('neutralises CSV formula injection', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('-1+2')).toBe("'-1+2");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell(null)).toBe('');
  });
  it('accepts files only when the content matches the extension', () => {
    expect(detectMime('a.pdf', Buffer.from('%PDF-1.7 ...'))).toBe('application/pdf');
    expect(detectMime('a.pdf', Buffer.from('MZ\x90\x00'))).toBeNull();
    expect(detectMime('evil.exe', Buffer.from('%PDF-1.7'))).toBeNull();
    expect(detectMime('x.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe('image/png');
  });
});

describe('Package aggregation over a PR set (MN-5a)', () => {
  // R gốc › C1 con › G cháu; C2 con khác; X PR gốc khác.
  const prParent = new Map<string, string | null>([['R', null], ['C1', 'R'], ['G', 'C1'], ['C2', 'R'], ['X', null]]);
  const f = (n: number) => ({ inApproval: 0n, committed: BigInt(n), ordered: 0n, paid: 0n });
  const own = new Map([['R', f(100)], ['C1', f(40)], ['G', f(10)], ['C2', f(30)], ['X', f(7)]]);

  it('keeps only the topmost PRs of the set', () => {
    expect([...topmostOf(prParent, ['G', 'R', 'C1'])]).toEqual(['R']);
    expect([...topmostOf(prParent, ['G', 'C2'])].sort()).toEqual(['C2', 'G']);
  });

  it('counts each PR once, with its whole subtree, whatever children are linked too', () => {
    expect(figuresForPrSet(prParent, own, ['R', 'C1', 'G']).total.committed).toBe(180n);
    expect(figuresForPrSet(prParent, own, ['C1']).total.committed).toBe(50n);
    const r = figuresForPrSet(prParent, own, ['C1', 'X']);
    expect(r.total.committed).toBe(57n);
    expect(r.byPr.get('C1')!.committed).toBe(50n);
    expect(figuresForPrSet(prParent, own, []).total.committed).toBe(0n);
  });
});
