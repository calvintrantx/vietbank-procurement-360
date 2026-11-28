import { describe, expect, it } from 'vitest';
import { checkApprover, selectApprovalSteps, type MatrixRow } from '../../src/modules/pr/approval.js';

const matrix: MatrixRow[] = [
  { pr_type: null, min_amount_vnd: '0', max_amount_vnd: '100000000', step_no: 1, required_role_code: 'MANAGER' },
  { pr_type: null, min_amount_vnd: '100000000', max_amount_vnd: '1000000000', step_no: 1, required_role_code: 'MANAGER' },
  { pr_type: null, min_amount_vnd: '100000000', max_amount_vnd: '1000000000', step_no: 2, required_role_code: 'DIRECTOR' },
  { pr_type: null, min_amount_vnd: '1000000000', max_amount_vnd: null, step_no: 1, required_role_code: 'MANAGER' },
  { pr_type: null, min_amount_vnd: '1000000000', max_amount_vnd: null, step_no: 3, required_role_code: 'COMMITTEE' },
  { pr_type: null, min_amount_vnd: '1000000000', max_amount_vnd: null, step_no: 2, required_role_code: 'DIRECTOR' },
  { pr_type: 'construction', min_amount_vnd: '0', max_amount_vnd: null, step_no: 1, required_role_code: 'DIRECTOR' },
];

describe('Approval matrix', () => {
  it('selects steps by amount with inclusive upper bound (≤ max)', () => {
    expect(selectApprovalSteps(matrix, 'it', '0').map((s) => s.required_role_code)).toEqual(['MANAGER']);
    expect(selectApprovalSteps(matrix, 'it', '100000000').map((s) => s.required_role_code)).toEqual(['MANAGER']);
    expect(selectApprovalSteps(matrix, 'it', '100000001').map((s) => s.required_role_code)).toEqual(['MANAGER', 'DIRECTOR']);
    expect(selectApprovalSteps(matrix, 'it', '1000000000').length).toBe(2);
    expect(selectApprovalSteps(matrix, 'goods', '1000000001').map((s) => s.required_role_code)).toEqual(['MANAGER', 'DIRECTOR', 'COMMITTEE']);
  });

  it('handles very large amounts without float errors (BigInt)', () => {
    expect(selectApprovalSteps(matrix, 'it', '900000000000000000').length).toBe(3);
  });

  it('prefers PR-type specific rules', () => {
    expect(selectApprovalSteps(matrix, 'construction', '5000000').map((s) => s.required_role_code)).toEqual(['DIRECTOR']);
  });

  it('fails clearly when nothing matches', () => {
    expect(() => selectApprovalSteps(matrix.slice(0, 1), 'it', '500000000')).toThrow(/No approval matrix rule/);
  });
});

describe('Maker-checker / SoD', () => {
  const pr = { created_by: 'u-maker', requester_id: 'u-req', pic_id: 'u-pic', backup_pic_id: 'u-bk' };
  const round = [
    { step_no: 1, required_role_code: 'MANAGER', status: 'approved', approver_id: 'u-mgr' },
    { step_no: 2, required_role_code: 'DIRECTOR', status: 'pending', approver_id: null },
  ];

  it('accepts the right role on the pending step', () => {
    expect(checkApprover({ id: 'u-dir', roles: ['DIRECTOR'] }, pr, round).step_no).toBe(2);
  });

  it('rejects creator / requester / PIC / backup PIC', () => {
    for (const id of ['u-maker', 'u-req', 'u-pic', 'u-bk']) {
      expect(() => checkApprover({ id, roles: ['DIRECTOR'] }, pr, round)).toThrow(/Maker-checker/);
    }
  });

  it('rejects wrong role', () => {
    expect(() => checkApprover({ id: 'u-x', roles: ['MANAGER'] }, pr, round)).toThrow(/requires role DIRECTOR/);
  });

  it('rejects the same person approving two steps', () => {
    expect(() => checkApprover({ id: 'u-mgr', roles: ['MANAGER', 'DIRECTOR'] }, pr, round)).toThrow(/more than one step/);
  });

  it('errors when nothing is pending', () => {
    expect(() => checkApprover({ id: 'u-dir', roles: ['DIRECTOR'] }, pr, [round[0]])).toThrow(/no pending/);
  });
});

describe('Designated approver (người duyệt chỉ định)', () => {
  const pr = { created_by: 'u-c', requester_id: 'u-r', pic_id: 'u-p', backup_pic_id: null };
  const round = [{ step_no: 1, required_role_code: 'MANAGER', status: 'pending', approver_id: null, designated_approver_id: 'u-m1' }];
  it('only the designated person may approve even if holding the role', () => {
    expect(() => checkApprover({ id: 'u-m2', roles: ['MANAGER'] }, pr, round)).toThrow(/specific approver/);
    expect(checkApprover({ id: 'u-m1', roles: ['MANAGER'] }, pr, round).step_no).toBe(1);
  });
  it('selectApprovalSteps carries level name and approver', () => {
    const rows: MatrixRow[] = [{ pr_type: null, min_amount_vnd: '0', max_amount_vnd: null, step_no: 1, required_role_code: 'MANAGER', level_name: 'Cấp 1', approver_user_id: 'u-m1' }];
    expect(selectApprovalSteps(rows, 'it', '10')[0]).toMatchObject({ level_name: 'Cấp 1', approver_user_id: 'u-m1' });
  });
});
