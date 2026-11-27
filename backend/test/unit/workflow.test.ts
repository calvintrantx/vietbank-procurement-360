import { describe, expect, it } from 'vitest';
import { actionsForStatus, MAIN_SEQUENCE, nextInSequence, planTransition, progressAfter, STAGE_PROGRESS } from '../../src/modules/pr/workflow.js';

describe('PR workflow state machine', () => {
  it('follows the main procurement sequence', () => {
    expect(MAIN_SEQUENCE).toEqual(['DRAFT', 'SUBMITTED', 'RFQ', 'QUOTATION', 'EVALUATION', 'NEGOTIATION', 'APPROVAL',
      'CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT', 'CLOSED']);
    expect(nextInSequence('RFQ')).toBe('QUOTATION');
    expect(nextInSequence('PAYMENT')).toBe('CLOSED');
    expect(() => nextInSequence('CLOSED')).toThrow();
  });

  it('submit only from DRAFT and needs pr.update', () => {
    expect(planTransition('DRAFT', 'submit')).toMatchObject({ to: 'SUBMITTED', permission: 'pr.update' });
    expect(() => planTransition('RFQ', 'submit')).toThrow(/not allowed/);
  });

  it('advance cannot skip approval', () => {
    expect(() => planTransition('NEGOTIATION', 'advance')).toThrow();
    expect(() => planTransition('APPROVAL', 'advance')).toThrow();
    expect(planTransition('EVALUATION', 'advance').to).toBe('NEGOTIATION');
    expect(planTransition('CONTRACTING', 'advance').to).toBe('DELIVERY');
  });

  it('submit_for_approval from EVALUATION or NEGOTIATION', () => {
    expect(planTransition('EVALUATION', 'submit_for_approval').to).toBe('APPROVAL');
    expect(planTransition('NEGOTIATION', 'submit_for_approval').to).toBe('APPROVAL');
    expect(() => planTransition('RFQ', 'submit_for_approval')).toThrow();
  });

  it('approve/reject only in APPROVAL with pr.approve; reject needs a comment', () => {
    expect(planTransition('APPROVAL', 'approve')).toMatchObject({ to: 'CONTRACTING', permission: 'pr.approve' });
    expect(planTransition('APPROVAL', 'reject')).toMatchObject({ to: 'NEGOTIATION', requiresComment: true });
    expect(() => planTransition('NEGOTIATION', 'approve')).toThrow();
  });

  it('hold/resume returns to the previous status', () => {
    expect(planTransition('QUOTATION', 'hold')).toMatchObject({ to: 'ON_HOLD', requiresComment: true });
    expect(planTransition('ON_HOLD', 'resume', 'QUOTATION').to).toBe('QUOTATION');
    expect(() => planTransition('ON_HOLD', 'resume', null)).toThrow();
    expect(() => planTransition('DRAFT', 'hold')).toThrow();
    expect(() => planTransition('APPROVAL', 'hold')).toThrow();
  });

  it('cancel from any non-terminal status, never from CLOSED/CANCELLED', () => {
    expect(planTransition('DELIVERY', 'cancel')).toMatchObject({ to: 'CANCELLED', permission: 'pr.cancel', requiresComment: true });
    expect(() => planTransition('CLOSED', 'cancel')).toThrow();
    expect(() => planTransition('CANCELLED', 'cancel')).toThrow();
  });

  it('lists valid actions per status', () => {
    expect(actionsForStatus('DRAFT')).toEqual(['submit', 'cancel']);
    expect(actionsForStatus('APPROVAL')).toEqual(['approve', 'reject', 'cancel']);
    expect(actionsForStatus('CLOSED')).toEqual([]);
    expect(actionsForStatus('ON_HOLD', 'RFQ')).toEqual(['resume', 'cancel']);
  });

  it('computes progress after transitions', () => {
    expect(progressAfter(10, planTransition('SUBMITTED', 'advance'))).toBe(STAGE_PROGRESS.RFQ);
    expect(progressAfter(40, planTransition('SUBMITTED', 'advance'))).toBe(40); // không giảm khi tiến
    expect(progressAfter(60, planTransition('APPROVAL', 'reject'))).toBe(STAGE_PROGRESS.NEGOTIATION);
    expect(progressAfter(33, planTransition('RFQ', 'hold'))).toBe(33);
    expect(progressAfter(80, planTransition('PAYMENT', 'advance'))).toBe(100);
  });
});
