import { describe, expect, it } from 'vitest';
import { canMoveTtns, TTNS_STATUSES } from '../../src/modules/ttns/service.js';
import { CHILD_INHERITED } from '../../src/modules/pr/service.js';

// Phase MN-3: máy trạng thái TTNS và danh sách trường PR con kế thừa.
describe('TTNS status machine', () => {
  it('allows only the documented moves', () => {
    expect(canMoveTtns('DRAFT', 'SUBMITTED')).toBe(true);
    expect(canMoveTtns('SUBMITTED', 'APPROVED')).toBe(true);
    expect(canMoveTtns('SUBMITTED', 'REJECTED')).toBe(true);
    expect(canMoveTtns('REJECTED', 'DRAFT')).toBe(true);
    expect(canMoveTtns('APPROVED', 'CANCELLED')).toBe(true);
    expect(canMoveTtns('DRAFT', 'APPROVED')).toBe(false);
    expect(canMoveTtns('APPROVED', 'DRAFT')).toBe(false);
    for (const s of TTNS_STATUSES) expect(canMoveTtns('CANCELLED', s)).toBe(s === 'CANCELLED');
  });
});

describe('Child PR inherited fields', () => {
  it('inherits classification, unit, confidentiality, TTNS and budget, but not the child own fields', () => {
    expect(CHILD_INHERITED).toEqual(expect.arrayContaining(['department_id', 'category_id', 'expense_type', 'is_confidential', 'ttns_id', 'ttns_ref', 'budget_id']));
    for (const own of ['title', 'budget_amount', 'pic_id', 'deadline', 'purchase_type', 'priority', 'pr_no', 'contact_name', 'split_criteria']) {
      expect(CHILD_INHERITED as readonly string[]).not.toContain(own);
    }
  });
});
