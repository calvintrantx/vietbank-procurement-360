import { describe, expect, it } from 'vitest';
import { readXlsx, writeXlsx, XlsxError } from '../../src/core/xlsx.js';
import { autoMap, isTotalLabel, lineTotal, PACKAGE_FIELDS, parseDecimal, parseField, roundDec } from '../../src/modules/imports/fields.js';
import { extract, SHEETS, TEMPLATE_VERSION } from '../../src/modules/imports/extract.js';

// Phase MN-2b (REQ-MN-009): bộ đọc/ghi XLSX nội bộ, chuẩn hoá giá trị, nhận diện tiêu đề, trích xuất file chuẩn và không chuẩn.
const f = (k: string) => PACKAGE_FIELDS.find((x) => x.key === k)!;

describe('XLSX reader / writer', () => {
  it('round-trips strings, numbers and keeps number text exact', () => {
    const buf = writeXlsx([{ name: 'Gói', rows: [['Tên', 'Số tiền'], ['Máy chủ & <x> "y"', 1234567.89], ['Ngân sách lớn', 999999999999999]] }]);
    const [s] = readXlsx(buf);
    expect(s.name).toBe('Gói');
    expect(s.rows[1]).toEqual(['Máy chủ & <x> "y"', '1234567.89']);
    expect(s.rows[2][1]).toBe('999999999999999');
    expect(s.numeric.has('1,1')).toBe(true);
  });

  it('rejects non-zip input, macro files and zip bombs', () => {
    expect(() => readXlsx(Buffer.from('not a zip'))).toThrow(XlsxError);
    const ok = writeXlsx([{ name: 'A', rows: [['x']] }]);
    expect(() => readXlsx(ok, { maxUncompressed: 100 })).toThrow(/expands/);
    // chèn vbaProject.bin bằng cách đổi tên một mục trong file hợp lệ
    const withMacro = Buffer.from(ok.toString('latin1').replace(/xl\/_rels\/workbook\.xml\.rels/g, 'xl/_rels/aa/vbaProject.bin'), 'latin1');
    expect(() => readXlsx(withMacro)).toThrow(/macro/i);
  });
});

describe('Value normalisation (no float for money)', () => {
  it('parses Vietnamese and English number formats and exponent notation exactly', () => {
    expect(parseDecimal('1.500.000.000', false)).toBe('1500000000');
    expect(parseDecimal('1,500,000,000.50', false)).toBe('1500000000.5');
    expect(parseDecimal('1.500.000,75', false)).toBe('1500000.75');
    expect(parseDecimal('2,5', false)).toBe('2.5');
    expect(parseDecimal('1.5E+9', true)).toBe('1500000000');
    expect(parseDecimal('12 000 000 đ', false)).toBe('12000000');
    expect(() => parseDecimal('-5', false)).toThrow();
    expect(() => parseDecimal('abc', false)).toThrow();
    expect(roundDec('1234567.8899999999', 2)).toBe('1234567.89');
    expect(roundDec('0.005', 2)).toBe('0.01');
  });

  it('computes line totals exactly like the SQL formula', () => {
    expect(lineTotal('3', '1234567.89', '0', '0')).toBe('3703703.67');
    expect(lineTotal('3', '1234567.89', '5', '10')).toBe('3870370.34'); // giống kết quả PostgreSQL trong budget-master.test
    expect(lineTotal('0.001', '0.01', '0', '0')).toBe('0.00');
  });

  it('parses enums, dates, months and percentages', () => {
    expect(parseField(f('expense_type'), 'capex', false, 2027).value).toBe('CAPEX');
    expect(parseField(f('plan_type'), 'Ngoài kế hoạch', false, 2027).value).toBe('ADDITIONAL');
    expect(parseField(f('priority'), 'Cao', false, 2027).value).toBe('high');
    expect(parseField(f('planned_contract_date'), '15/03/2027', false, 2027).value).toBe('2027-03-15');
    expect(parseField(f('planned_contract_date'), '46461', true, 2027).value).toBe('2027-03-15');
    expect(() => parseField(f('planned_contract_date'), '31/02/2027', false, 2027)).toThrow();
    expect(parseField(f('planned_submit_month'), 'Tháng 4', false, 2027).value).toBe(4);
    const pct = parseField(f('vat_rate'), '0.1', true, 2027);
    expect(pct).toEqual({ value: '10', warning: 'PCT_FRACTION' });
    expect(parseField(f('vat_rate'), '8%', false, 2027).value).toBe('8');
  });

  it('recognises total rows without catching package names that start with the same word', () => {
    expect(isTotalLabel('Tổng cộng')).toBe(true);
    expect(isTotalLabel('TỔNG I')).toBe(true);
    expect(isTotalLabel('Cộng nhóm A')).toBe(true);
    expect(isTotalLabel('Grand total')).toBe(true);
    expect(isTotalLabel('Tổng đài IP Contact Center')).toBe(false);
    expect(isTotalLabel('Total cost of ownership study')).toBe(false);
  });

  it('maps inconsistent headers to fields', () => {
    const m = autoMap(PACKAGE_FIELDS, ['STT', 'Nội dung mua sắm', 'Đơn vị đề xuất', 'Dự toán (VND)', 'Loại chi phí', 'Ghi chú']);
    expect(m).toMatchObject({ name: 1, department_code: 2, proposed_amount: 3, expense_type: 4, notes: 5 });
  });
});

describe('Extraction', () => {
  it('standard template: reads by field codes in row 2 and records the source cell', () => {
    const buf = writeXlsx([
      { name: SHEETS.instructions, rows: [['Title'], ['Template version', TEMPLATE_VERSION]] },
      { name: SHEETS.packages, rows: [['Mã gói', 'Tên', 'CAPEX/OPEX', 'Ngân sách'], ['package_ref', 'name', 'expense_type', 'proposed_amount'],
        ['IT-01', 'Máy chủ', 'CAPEX', 1500000000], [], ['IT-02', 'Bản quyền', 'OPEX', '250.000.000']] },
    ]);
    const ex = extract(readXlsx(buf), 'STANDARD', 2027);
    expect(ex.warnings).toEqual([]);
    const rows = ex.rows.filter((r) => r.target === 'PACKAGE');
    expect(rows.map((r) => r.data.proposed_amount)).toEqual(['1500000000.00', '250000000.00']);
    expect(rows[1].source.proposed_amount).toBe(`${SHEETS.packages}!D5`);
    expect(rows[1].row_no).toBe(5);
  });

  it('intelligent: finds the table under a merged title, two-row header, skips group / subtotal / total rows and keeps the declared total', () => {
    const buf = writeXlsx([
      { name: 'Ghi chú', rows: [['Bảng do Khối Tài chính lập']] },
      { name: 'KH 2027', rows: [
        ['KẾ HOẠCH MUA SẮM NĂM 2027 – KHỐI CNTT'],
        [],
        ['STT', 'Nội dung', 'Đơn vị', 'Giá trị', null, 'Loại chi phí'],
        [null, null, null, 'Dự toán (VND)', 'Đã duyệt', null],
        ['I', 'Hạ tầng'],
        [1, 'Máy chủ ứng dụng', 'IT', 1500000000, null, 'CAPEX'],
        [2, 'Tổng đài IP', 'IT', 300000000, null, 'OPEX'],
        [null, 'Cộng nhóm I', null, 1800000000],
        [null, 'Tổng cộng', null, 1800000000],
      ] },
    ]);
    const sheets = readXlsx(buf);
    sheets[1].merges.push('A1:F1');
    const ex = extract(sheets, 'INTELLIGENT', 2027);
    expect(ex.mappings.PACKAGE?.sheet).toBe('KH 2027');
    expect(ex.mappings.PACKAGE?.header_row).toBe(4);
    const rows = ex.rows.filter((r) => r.target === 'PACKAGE');
    expect(rows.map((r) => r.data.name)).toEqual(['Máy chủ ứng dụng', 'Tổng đài IP']);
    expect(rows[0].data.package_ref).toBe('R6');
    expect(ex.skipped.map((s) => s.reason)).toEqual(['GROUP', 'TOTAL', 'TOTAL']);
    expect(ex.declared_totals.at(-1)?.value).toBe('1800000000.00');
  });

  it('intelligent: a mapping profile overrides auto-detection', () => {
    const buf = writeXlsx([{ name: 'Data', rows: [['A', 'B', 'C'], ['Gói X', 'OPEX', 1000]] }]);
    const none = extract(readXlsx(buf), 'INTELLIGENT', 2027);
    expect(none.rows).toHaveLength(0);
    const ex = extract(readXlsx(buf), 'INTELLIGENT', 2027, { packages: { sheet: 'data', header_row: 1, columns: { name: 'A', expense_type: 'B', proposed_amount: 'C' } } });
    expect(ex.rows[0].data).toMatchObject({ name: 'Gói X', expense_type: 'OPEX', proposed_amount: '1000.00' });
  });
});
