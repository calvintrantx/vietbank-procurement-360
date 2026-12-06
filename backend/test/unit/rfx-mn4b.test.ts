import { describe, expect, it } from 'vitest';
import { readXlsx, writeXlsx, type CellValue } from '../../src/core/xlsx.js';
import { fillTemplate, placeholdersIn, validateDocumentTemplate, validateFinancePolicy } from '../../src/modules/config/documents.js';
import { computeSavings } from '../../src/modules/rfq/evaluation.js';
import { buildQuoteTemplate, parseQuoteFile, QUOTE_TEMPLATE_ID, type TemplateItem } from '../../src/modules/rfq/quote-excel.js';
import { fmtAmount, fmtDateVi } from '../../src/modules/rfq/document-pdf.js';

// Phase MN-4b: mẫu văn bản, chính sách chi phí tránh được, mẫu báo giá Excel (hàm thuần).
describe('document templates', () => {
  it('accepts whitelisted placeholders only, per scope; rejects stray braces', () => {
    const ok = validateDocumentTemplate({ scope: 'RFX_INVITATION', title: 'Thư mời {{ rfx.code }}', sections: [{ body: 'Kính gửi {{vendor.name}}' }] });
    expect(ok.valid).toBe(true);
    const leak = validateDocumentTemplate({ scope: 'RFX_INVITATION', title: 'x', sections: [{ body: '{{ttms.total_vnd}} {{rfx.benchmark}}' }] });
    expect(leak.valid).toBe(false);
    expect(leak.issues.map((i) => i.message).join(' ')).toMatch(/ttms\.total_vnd.*rfx\.benchmark/);
    expect(validateDocumentTemplate({ scope: 'TTMS', title: 'TTMS {{ttms.code}}', sections: [{ body: '{{ttms.total_vnd}}' }] }).valid).toBe(true);
    expect(validateDocumentTemplate({ scope: 'TTMS', title: 'x {{ttms.code}', sections: [{ body: 'a' }] }).valid).toBe(false);
    expect(validateDocumentTemplate({ scope: 'OTHER', title: 'x', sections: [{ body: 'a' }] }).valid).toBe(false);
    expect(validateDocumentTemplate({ scope: 'TTMS', title: 'x', sections: [] }).valid).toBe(false);
    expect(placeholdersIn('{{a.b}} và {{ today }}')).toEqual(['a.b', 'today']);
  });

  it('fills placeholders as plain text; unknown keys become empty', () => {
    expect(fillTemplate('{{rfx.code}} - {{vendor.name}} {{x.y}}', { 'rfx.code': 'RFQ-1', 'vendor.name': '<b>A</b>' })).toBe('RFQ-1 - <b>A</b> ');
  });

  it('PDF helpers format Vietnamese dates and money without floats', () => {
    expect(fmtDateVi('2026-12-05')).toBe('05/12/2026');
    expect(fmtDateVi(null)).toBe('');
    expect(fmtAmount('1234567890123456.50')).toBe('1.234.567.890.123.456,5');
    expect(fmtAmount('10.000')).toBe('10');
    expect(fmtAmount('-2500.00')).toBe('-2.500');
  });
});

describe('finance policy (cost avoidance)', () => {
  it('validates basis and warns while Finance has not confirmed', () => {
    const v = validateFinancePolicy({ policy: 'COST_AVOIDANCE', cost_avoidance_basis: 'AVERAGE_INITIAL' });
    expect(v.valid).toBe(true);
    expect(v.issues).toEqual([expect.objectContaining({ level: 'warning', path: 'finance_confirmed' })]);
    expect(validateFinancePolicy({ policy: 'COST_AVOIDANCE', cost_avoidance_basis: 'BENCHMARK', finance_confirmed: true }).issues).toEqual([]);
    expect(validateFinancePolicy({ policy: 'COST_AVOIDANCE', cost_avoidance_basis: 'MEDIAN' }).valid).toBe(false);
    expect(validateFinancePolicy({ policy: 'COST_AVOIDANCE', cost_avoidance_basis: 'BENCHMARK', benchmark_fallback: 'MAX' }).valid).toBe(false);
  });

  it('computeSavings uses the configured baseline', () => {
    const base = { awarded_initial_total: '1000.00', awarded_final_total: '900.00', initial_totals: ['1000.00', '1300.00', '1600.00', '1100.00'], budget_vnd: null, currency: 'VND' };
    // tăng dần: 1000, 1100, 1300, 1600 › bình quân 1250, thấp thứ hai 1100, cao thứ hai 1300
    expect(computeSavings({ ...base }).cost_avoidance).toBe('350.00');
    expect(computeSavings({ ...base, basis: 'SECOND_LOWEST_INITIAL' })).toMatchObject({ cost_avoidance: '200.00', cost_avoidance_baseline: '1100.00' });
    expect(computeSavings({ ...base, basis: 'SECOND_HIGHEST_INITIAL' })).toMatchObject({ cost_avoidance: '400.00', cost_avoidance_baseline: '1300.00' });
    expect(computeSavings({ ...base, basis: 'BENCHMARK', benchmark: '950.00', finance_confirmed: true }))
      .toMatchObject({ cost_avoidance: '50.00', cost_avoidance_basis_used: 'BENCHMARK', cost_avoidance_finance_confirmed: true, negotiated_savings: '100.00' });
    // không có benchmark: dùng bình quân (mặc định) hoặc không tính
    expect(computeSavings({ ...base, basis: 'BENCHMARK', benchmark: null })).toMatchObject({ cost_avoidance: '350.00', cost_avoidance_basis_used: 'AVERAGE_INITIAL' });
    expect(computeSavings({ ...base, basis: 'BENCHMARK', benchmark: null, benchmark_fallback: 'NONE' }))
      .toMatchObject({ cost_avoidance: '0.00', cost_avoidance_basis_used: 'NONE', cost_avoidance_baseline: null });
    // chỉ một báo giá: không có "thấp thứ hai"
    expect(computeSavings({ ...base, initial_totals: ['1000.00'], basis: 'SECOND_LOWEST_INITIAL' }).cost_avoidance_basis_used).toBe('NONE');
    // mốc thấp hơn giá chốt: không âm
    expect(computeSavings({ ...base, basis: 'BENCHMARK', benchmark: '800.00' }).cost_avoidance).toBe('0.00');
  });
});

describe('Excel quote template', () => {
  const items: TemplateItem[] = [
    { id: 'i1', line_no: 1, description: 'Máy chủ', uom: 'bộ', quantity: '2.000', sku: 'SRV-1', brand: 'H', model: 'M' },
    { id: 'i2', line_no: 2, description: 'Cáp', uom: 'm', quantity: '10.500', sku: null, brand: null, model: null },
  ];
  const rfq = { code: 'RFQ-2026-0042', title: 'Máy chủ', currency: 'VND', due_date: '2026-12-31' };
  const fill = (edit: (rows: CellValue[][]) => void) => {
    const rows = readXlsx(buildQuoteTemplate(rfq, items))[0].rows.map((r) => Array.from({ length: 8 }, (_, i) => r[i] ?? null));
    edit(rows);
    return writeXlsx([{ name: 'Quote', rows }]);
  };
  const set = (rows: CellValue[][], code: string, v: CellValue) => { rows.find((r) => r[0] === code)![2] = v; };
  const price = (rows: CellValue[][], no: string, v: CellValue) => { rows.find((r) => String(r[0]) === no)![7] = v; };

  it('template has id, RFx code, items, and no internal amounts', () => {
    const sh = readXlsx(buildQuoteTemplate(rfq, items, 'en'))[0];
    expect(sh.rows[0].slice(0, 2)).toEqual([QUOTE_TEMPLATE_ID, 'RFQ-2026-0042']);
    expect(sh.rows.some((r) => r[0] === 'line_no' && r[7] === 'unit_price')).toBe(true);
    expect(JSON.stringify(sh.rows)).not.toMatch(/budget|benchmark/i);
  });

  it('parses a filled file into a quote input', () => {
    const buf = fill((rows) => {
      set(rows, 'vendor_code', 'NCC-00001'); set(rows, 'vat_rate', 8); set(rows, 'quote_date', '05/12/2026'); set(rows, 'delivery_days', 45);
      set(rows, 'other_costs', '1.500.000'); set(rows, 'payment_terms', 'Trả sau 30 ngày');
      price(rows, '1', 125000000); price(rows, '2', '35000,5');
    });
    const r = parseQuoteFile(buf, 'RFQ-2026-0042', items);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(r.quote.vendor_code).toBe('NCC-00001');
    expect(r.quote.input).toMatchObject({ vat_rate: '8.000', quote_date: '2026-12-05', delivery_days: 45, other_costs: '1500000.00', payment_terms: 'Trả sau 30 ngày' });
    expect(r.quote.input.lines).toEqual([{ rfq_item_id: 'i1', unit_price: '125000000.00' }, { rfq_item_id: 'i2', unit_price: '35000.50' }]);
  });

  it('reports cell-level errors and writes nothing', () => {
    const buf = fill((rows) => {
      set(rows, 'vat_rate', 120); set(rows, 'delivery_days', 2.5);
      price(rows, '1', 'abc');
      rows.push([7, 'Thêm dòng', 'cái', 1, null, null, null, 10]);
      rows.push([1, 'Trùng', 'bộ', 2, null, null, null, 10]);
    });
    const r = parseQuoteFile(buf, 'RFQ-2026-0042', items);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const codes = r.issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['REQUIRED', 'OUT_OF_RANGE', 'INVALID_DAYS', 'UNKNOWN_ITEM', 'PRICE_REQUIRED', 'DUPLICATE_ITEM']));
    expect(r.issues.find((i) => i.code === 'REQUIRED')!.cell).toBe('C5');
    // dòng 2 thiếu giá
    expect(r.issues.filter((i) => i.code === 'PRICE_REQUIRED').length).toBe(1);
  });

  it('rejects other files and other RFx', () => {
    const other = writeXlsx([{ name: 'Sheet1', rows: [['hello']] }]);
    expect(parseQuoteFile(other, 'RFQ-2026-0042', items)).toMatchObject({ ok: false, issues: [{ code: 'NOT_QUOTE_TEMPLATE' }] });
    expect(parseQuoteFile(buildQuoteTemplate(rfq, items), 'RFQ-2026-0043', items)).toMatchObject({ ok: false, issues: [{ code: 'RFX_MISMATCH' }] });
    expect(parseQuoteFile(Buffer.from('not a zip'), 'RFQ-2026-0042', items).ok).toBe(false);
    // xoá một dòng hạng mục: báo thiếu
    const removed = fill((rows) => { set(rows, 'vendor_code', 'NCC-1'); price(rows, '1', 10); const i = rows.findIndex((r) => String(r[0]) === '2'); rows.splice(i, 1); });
    const r = parseQuoteFile(removed, 'RFQ-2026-0042', items);
    expect(r).toMatchObject({ ok: false, issues: [{ code: 'ITEM_MISSING' }] });
  });
});
