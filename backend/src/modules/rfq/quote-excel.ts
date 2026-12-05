import { readXlsx, STYLE, writeXlsx, type CellInput, type CellValue, type SheetData } from '../../core/xlsx.js';
import { CellError, parseDate, parseDecimal, roundDec } from '../imports/fields.js';
import type { QuoteInput } from './routes.js';

/**
 * Mẫu báo giá Excel theo RFx và đọc file NCC điền (REQ-MN-020, Phase MN-4b). Không AI, không suy đoán:
 * chỉ nhận đúng mẫu do hệ thống sinh (mã mẫu + mã RFx), dòng hàng khớp theo số thứ tự hạng mục.
 * Mẫu KHÔNG chứa ngân sách, giá benchmark hay báo giá NCC khác.
 */
export const QUOTE_TEMPLATE_ID = 'VBP360-RFX-QUOTE-1';

export interface TemplateItem { id: string; line_no: number; description: string; uom: string; quantity: string; sku: string | null; brand: string | null; model: string | null }

const META: { code: keyof Omit<QuoteInput, 'lines'> | 'vendor_code'; vi: string; en: string; required?: boolean }[] = [
  { code: 'vendor_code', vi: 'Mã nhà cung cấp', en: 'Vendor code', required: true },
  { code: 'quote_ref', vi: 'Số báo giá của NCC', en: 'Vendor quote reference' },
  { code: 'quote_date', vi: 'Ngày báo giá (dd/mm/yyyy)', en: 'Quote date (dd/mm/yyyy)' },
  { code: 'vat_rate', vi: 'Thuế suất VAT (%)', en: 'VAT rate (%)' },
  { code: 'other_costs', vi: 'Chi phí khác trong vòng đời (lắp đặt, bảo trì…)', en: 'Other lifecycle costs' },
  { code: 'other_costs_note', vi: 'Diễn giải chi phí khác', en: 'Other costs note' },
  { code: 'delivery_days', vi: 'Thời gian giao hàng (ngày)', en: 'Delivery time (days)' },
  { code: 'validity_days', vi: 'Hiệu lực báo giá (ngày)', en: 'Quote validity (days)' },
  { code: 'payment_terms', vi: 'Điều khoản thanh toán', en: 'Payment terms' },
  { code: 'notes', vi: 'Ghi chú', en: 'Notes' },
];
const ITEM_COLS = ['line_no', 'description', 'uom', 'quantity', 'sku', 'brand', 'model', 'unit_price'] as const;
const ITEM_LABELS: Record<string, [string, string]> = {
  line_no: ['STT', 'No.'], description: ['Hạng mục', 'Item'], uom: ['ĐVT', 'Unit'], quantity: ['Số lượng', 'Quantity'],
  sku: ['SKU', 'SKU'], brand: ['Hãng', 'Brand'], model: ['Model', 'Model'], unit_price: ['Đơn giá chưa VAT', 'Unit price before VAT'],
};

export function buildQuoteTemplate(rfq: { code: string; title: string; currency: string; due_date: string | null }, items: TemplateItem[], lang: 'vi' | 'en' = 'vi'): Buffer {
  const L = (vi: string, en: string) => (lang === 'vi' ? vi : en);
  const rows: CellInput[][] = [
    [{ v: QUOTE_TEMPLATE_ID, s: STYLE.note }, { v: rfq.code, s: STYLE.note }],
    [{ v: `${L('BÁO GIÁ', 'QUOTATION')} · ${rfq.code} · ${rfq.title}`, s: STYLE.bold }],
    [{ v: `${L('Tiền tệ', 'Currency')}: ${rfq.currency}${rfq.due_date ? ` · ${L('Hạn nộp', 'Due')}: ${rfq.due_date}` : ''}`, s: STYLE.note }],
    [{ v: 'code', s: STYLE.header }, { v: L('Thông tin', 'Field'), s: STYLE.header }, { v: L('Giá trị', 'Value'), s: STYLE.header }],
  ];
  for (const m of META) rows.push([m.code, { v: L(m.vi, m.en), s: m.required ? STYLE.required : STYLE.normal }, null]);
  rows.push([]);
  const codeRow = rows.length + 1;
  rows.push([...ITEM_COLS]);
  rows.push(ITEM_COLS.map((c) => ({ v: L(...ITEM_LABELS[c]), s: c === 'unit_price' ? STYLE.required : STYLE.header })));
  for (const it of items) {
    rows.push([it.line_no, it.description, it.uom, Number(it.quantity), it.sku ?? '', it.brand ?? '', it.model ?? '', { v: null, s: STYLE.money }]);
  }
  rows.push([]);
  rows.push([{ v: L('Chỉ điền cột Giá trị và Đơn giá. Không đổi STT, không thêm / xoá dòng hạng mục. Giá chưa gồm VAT.', 'Fill only the Value column and unit prices. Do not change item numbers or add / remove item rows. Prices exclude VAT.'), s: STYLE.note }]);
  return writeXlsx([{ name: 'Quote', rows, widths: [16, 46, 22, 12, 16, 16, 16, 20], hiddenRows: [codeRow] }]);
}

export interface ParsedQuote { vendor_code: string; input: QuoteInput }
export interface ParseIssue { cell: string; code: string; message: string }

const cellRef = (r: number, c: number) => `${String.fromCharCode(65 + c)}${r + 1}`;
const text = (v: CellValue) => (v === null || v === undefined ? '' : String(v).trim());

/** Đọc file báo giá. Ném lỗi danh sách ô sai (không ghi gì nếu có lỗi). */
export function parseQuoteFile(buf: Buffer, rfqCode: string, items: TemplateItem[]): { ok: true; quote: ParsedQuote } | { ok: false; issues: ParseIssue[] } {
  let sheets: SheetData[];
  try { sheets = readXlsx(buf, { maxCells: 50_000 }); } catch (e) { return { ok: false, issues: [{ cell: '', code: (e as any).code ?? 'XLSX_INVALID', message: (e as Error).message }] }; }
  const sh = sheets.find((s) => text(s.rows[0]?.[0] ?? null) === QUOTE_TEMPLATE_ID);
  if (!sh) return { ok: false, issues: [{ cell: 'A1', code: 'NOT_QUOTE_TEMPLATE', message: `Not a quote template (${QUOTE_TEMPLATE_ID}); download the template from this RFx` }] };
  if (text(sh.rows[0][1] ?? null) !== rfqCode) return { ok: false, issues: [{ cell: 'B1', code: 'RFX_MISMATCH', message: `The file belongs to ${text(sh.rows[0][1] ?? null) || '?'}, not ${rfqCode}` }] };
  const issues: ParseIssue[] = [];
  const num = (r: number, c: number) => sh.numeric.has(`${r},${c}`);
  const meta: Record<string, string> = {};
  let itemHeader = -1;
  for (let r = 1; r < sh.rows.length; r++) {
    const a = text(sh.rows[r]?.[0] ?? null);
    if (a === 'line_no' && text(sh.rows[r]?.[7] ?? null) === 'unit_price') { itemHeader = r; break; }
    const m = META.find((x) => x.code === a);
    if (!m) continue;
    const raw = sh.rows[r]?.[2] ?? null;
    if (raw === null || raw === '') { if (m.required) issues.push({ cell: cellRef(r, 2), code: 'REQUIRED', message: `${m.en} is required` }); continue; }
    try {
      switch (m.code) {
        case 'vat_rate': {
          const v = roundDec(parseDecimal(raw, num(r, 2)), 3);
          if (Number(v) > 100) throw new CellError('OUT_OF_RANGE', 'VAT must be 0-100');
          meta[m.code] = v; break;
        }
        case 'other_costs': meta[m.code] = roundDec(parseDecimal(raw, num(r, 2)), 2); break;
        case 'delivery_days': case 'validity_days': {
          const v = parseDecimal(raw, num(r, 2));
          if (!/^\d{1,4}$/.test(v) || Number(v) > 3650) throw new CellError('INVALID_DAYS', 'Whole number of days 0-3650');
          meta[m.code] = v; break;
        }
        case 'quote_date': meta[m.code] = parseDate(raw, num(r, 2)); break;
        default: {
          const max = m.code === 'notes' ? 2000 : m.code === 'vendor_code' ? 30 : m.code === 'quote_ref' ? 100 : 500;
          const s = text(raw);
          if (s.length > max) throw new CellError('TOO_LONG', `Max ${max} characters`);
          meta[m.code] = s;
        }
      }
    } catch (e) {
      issues.push({ cell: cellRef(r, 2), code: e instanceof CellError ? e.code : 'INVALID', message: (e as Error).message });
    }
  }
  if (itemHeader < 0) return { ok: false, issues: [...issues, { cell: '', code: 'ITEMS_NOT_FOUND', message: 'Item table header not found; use the template from this RFx' }] };
  const byNo = new Map(items.map((it) => [it.line_no, it]));
  const seen = new Map<number, string>();
  const rowsSeen = new Set<number>();
  for (let r = itemHeader + 2; r < sh.rows.length; r++) {
    const row = sh.rows[r] ?? [];
    const noRaw = row[0] ?? null;
    if (noRaw === null || noRaw === '') { if (row.slice(1).some((v) => v !== null && v !== '') && text(row[7] ?? null)) issues.push({ cell: cellRef(r, 0), code: 'LINE_NO_REQUIRED', message: 'Item number is required' }); continue; }
    if (!/^\d{1,4}$/.test(text(noRaw))) continue; // dòng ghi chú cuối bảng
    const no = Number(text(noRaw));
    const it = byNo.get(no);
    if (!it) { issues.push({ cell: cellRef(r, 0), code: 'UNKNOWN_ITEM', message: `Item ${no} is not in this RFx` }); continue; }
    if (rowsSeen.has(no)) { issues.push({ cell: cellRef(r, 0), code: 'DUPLICATE_ITEM', message: `Item ${no} appears twice` }); continue; }
    rowsSeen.add(no);
    const priceRaw = row[7] ?? null;
    try {
      const v = roundDec(parseDecimal(priceRaw, num(r, 7)), 2);
      if (v.replace('.', '').length > 20) throw new CellError('TOO_LARGE', 'Price too large');
      seen.set(no, v);
    } catch (e) {
      issues.push({ cell: cellRef(r, 7), code: e instanceof CellError && e.code !== 'EMPTY' ? e.code : 'PRICE_REQUIRED', message: e instanceof CellError && e.code !== 'EMPTY' ? e.message : `Unit price is required for item ${no}` });
    }
  }
  for (const it of items) if (!rowsSeen.has(it.line_no)) {
    issues.push({ cell: '', code: 'ITEM_MISSING', message: `Item ${it.line_no} (${it.description}) has no row in the file` });
  }
  if (issues.length) return { ok: false, issues };
  const input: QuoteInput = {
    lines: items.map((it) => ({ rfq_item_id: it.id, unit_price: seen.get(it.line_no)! })),
    ...(meta.vat_rate !== undefined && { vat_rate: meta.vat_rate }),
    ...(meta.other_costs !== undefined && { other_costs: meta.other_costs }),
    ...(meta.other_costs_note && { other_costs_note: meta.other_costs_note }),
    ...(meta.quote_ref && { quote_ref: meta.quote_ref }),
    ...(meta.quote_date && { quote_date: meta.quote_date }),
    ...(meta.delivery_days !== undefined && { delivery_days: Number(meta.delivery_days) }),
    ...(meta.validity_days !== undefined && { validity_days: Number(meta.validity_days) }),
    ...(meta.payment_terms && { payment_terms: meta.payment_terms }),
    ...(meta.notes && { notes: meta.notes }),
  };
  return { ok: true, quote: { vendor_code: meta.vendor_code, input } };
}
