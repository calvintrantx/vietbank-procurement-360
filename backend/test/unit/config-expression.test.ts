import { describe, expect, it } from 'vitest';
import { checkExpression, evalCondition, evalExpr, ExprError, LIMITS, parse, references } from '../../src/modules/config/expression.js';

describe('Safe Expression Engine', () => {
  it('arithmetic uses fixed-point decimals (no float drift)', () => {
    expect(evalExpr('0.1 + 0.2', {})).toBe('0.3');
    expect(evalExpr('1000000000 * 1.1', {})).toBe('1100000000');
    expect(evalExpr('10 / 3', {})).toBe('3.333333');
    expect(evalExpr('ROUND(10 / 3, 2)', {})).toBe('3.33');
    expect(evalExpr('ROUND(2.5)', {})).toBe('3');
    expect(evalExpr('-ROUND(2.5)', {})).toBe('-3');
    expect(evalExpr('7 % 3', {})).toBe('1');
    expect(evalExpr('(1 + 2) * 3 - 4 / 2', {})).toBe('7');
  });

  it('VAT / budget style formulas with field references', () => {
    const ctx = { cf: { qty: '3', unit_price: '1500000.50', vat_rate: '10' }, rec: { budget_amount: '10000000' } };
    expect(evalExpr('cf.qty * cf.unit_price', ctx)).toBe('4500001.5');
    expect(evalExpr('ROUND(cf.qty * cf.unit_price * (1 + cf.vat_rate / 100), 0)', ctx)).toBe('4950002');
    expect(evalExpr('rec.budget_amount - cf.qty * cf.unit_price', ctx)).toBe('5499998.5');
    expect(evalExpr('missing_field + 1', ctx)).toBe('1'); // null -> 0 trong phép cộng
  });

  it('comparisons, AND/OR/NOT, IN, IF, threshold rules', () => {
    const ctx = { pr: { budget_amount_vnd: '1500000000', pr_type: 'it', priority: 'urgent' } };
    expect(evalCondition('pr.budget_amount_vnd >= 1000000000 AND pr.pr_type = "it"', ctx)).toBe(true);
    expect(evalCondition('pr.budget_amount_vnd < 1000000000 OR pr.priority IN ["urgent", "high"]', ctx)).toBe(true);
    expect(evalCondition('NOT (pr.pr_type == "goods")', ctx)).toBe(true);
    expect(evalCondition('pr.pr_type <> "it"', ctx)).toBe(false);
    expect(evalExpr('IF(pr.budget_amount_vnd > 5000000000, "HĐQLMS", IF(pr.budget_amount_vnd > 1000000000, "Giám đốc", "Trưởng phòng"))', ctx)).toBe('Giám đốc');
    expect(evalCondition('ISBLANK(pr.delay_reason)', ctx)).toBe(true);
  });

  it('string and date functions', () => {
    expect(evalExpr('UPPER("vb") & "-" & LEN("abcd")', {})).toBe('VB-4');
    expect(evalExpr('CONCAT("PR", "-", 2026)', {})).toBe('PR-2026');
    expect(evalExpr('DAYS_BETWEEN("2026-11-01", "2026-11-28")', {})).toBe('27');
    expect(evalExpr('DAYS_BETWEEN(TODAY(), "2026-12-31")', {}, { today: '2026-12-01' })).toBe('30');
    expect(evalCondition('CONTAINS(tags, "urgent")', { tags: ['a', 'urgent'] })).toBe(true);
    expect(evalExpr('SUM(items)', { items: ['1.5', '2.5', null] })).toBe('4');
    expect(evalExpr('MAX(1, 5, 3)', {})).toBe('5');
    expect(evalExpr('COALESCE(a, b, "x")', { a: null, b: '' })).toBe('x');
  });

  it('rejects code execution / unknown functions / prototype access', () => {
    expect(() => parse('constructor.constructor("return process")()')).toThrow(ExprError);
    expect(() => parse('process.exit(1)')).toThrow(/Hàm không được hỗ trợ|Cú pháp/);
    expect(() => parse('eval("1")')).toThrow(/Hàm không được hỗ trợ/);
    expect(() => parse('a.__proto__.b')).toThrow(/Tham chiếu không hợp lệ/);
    expect(() => parse('require("fs")')).toThrow(/Hàm không được hỗ trợ/);
    expect(() => parse('x; y')).toThrow(/Ký tự không hợp lệ/);
    expect(() => parse('`x`')).toThrow(/Ký tự không hợp lệ/);
    expect(() => parse('a => 1')).toThrow();
    // không đọc được thuộc tính kế thừa
    expect(evalExpr('toString', {})).toBe(null);
    expect(evalExpr('a.toString', { a: {} })).toBe(null);
  });

  it('enforces size / depth / complexity limits', () => {
    expect(() => parse('1+'.repeat(LIMITS.maxLength))).toThrow(/dài quá/);
    expect(() => parse('('.repeat(60) + '1' + ')'.repeat(60))).toThrow(/lồng quá sâu/);
    expect(() => parse(Array.from({ length: 450 }, () => '1').join('+'))).toThrow(/quá phức tạp/);
    expect(() => evalExpr('1 / 0', {})).toThrow(/Chia cho 0/);
    expect(() => evalExpr('"a" * 2', {})).toThrow(/cần giá trị số/);
  });

  it('syntax errors are reported, references extracted', () => {
    expect(checkExpression('1 +').ok).toBe(false);
    expect(checkExpression('IF(a, b)').errors[0]).toMatch(/IF cần 3/);
    expect(checkExpression('"abc').errors[0]).toMatch(/chưa đóng/);
    const r = checkExpression('cf.a + rec.b * IF(c > 1, d, 0)');
    expect(r.ok).toBe(true);
    expect([...references(parse('cf.a + rec.b * IF(c > 1, d, 0)'))].sort()).toEqual(['c', 'cf.a', 'd', 'rec.b']);
    expect(checkExpression('x + y', new Set(['x'])).errors).toEqual(['Trường không tồn tại: y']);
  });
});
