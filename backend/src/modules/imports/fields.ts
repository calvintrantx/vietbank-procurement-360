/**
 * Từ điển trường cho Import kế hoạch năm (REQ-MN-009) và các hàm chuẩn hoá giá trị ô Excel.
 * Thuần (không truy cập DB) để kiểm thử đơn vị. Tiền / số lượng xử lý bằng chuỗi + BigInt, không dùng float.
 */

export type Target = 'PACKAGE' | 'LINE' | 'PAYMENT';
export type FieldType = 'text' | 'money' | 'qty' | 'pct' | 'month' | 'date' | 'period' | 'vnd' | 'enum' | 'code' | 'currency';

export interface FieldDef {
  key: string;
  vi: string;
  en: string;
  type: FieldType;
  required?: boolean;
  max?: number;
  enum?: Record<string, string>; // giá trị đã chuẩn hoá (không dấu) -> mã
  aliases: string[];             // tiêu đề cột (đã chuẩn hoá không dấu) để nhận diện file không theo mẫu
}

/** Chuẩn hoá chuỗi để so khớp: bỏ dấu tiếng Việt, đ -> d, chữ thường, ký tự khác chữ/số thành khoảng trắng. */
export function norm(s: unknown): string {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const PRIORITY = { low: 'low', thap: 'low', normal: 'normal', 'trung binh': 'normal', 'binh thuong': 'normal', medium: 'normal',
  high: 'high', cao: 'high', critical: 'critical', 'khan cap': 'critical', 'rat cao': 'critical', urgent: 'critical' };
const EXPENSE = { capex: 'CAPEX', opex: 'OPEX', 'chi phi dau tu': 'CAPEX', 'dau tu': 'CAPEX', 'chi phi hoat dong': 'OPEX', 'chi thuong xuyen': 'OPEX' };
const PLAN_TYPE = { planned: 'PLANNED', 'trong ke hoach': 'PLANNED', 'trong kh': 'PLANNED', additional: 'ADDITIONAL', unplanned: 'ADDITIONAL',
  'ngoai ke hoach': 'ADDITIONAL', 'ngoai kh': 'ADDITIONAL', 'bo sung': 'ADDITIONAL' };

export const PACKAGE_FIELDS: FieldDef[] = [
  { key: 'package_ref', vi: 'Mã gói (tham chiếu)', en: 'Package ref', type: 'text', max: 60, aliases: ['ma goi', 'package id', 'package ref', 'ma tham chieu', 'ma goi mua sam', 'ma goi tham chieu'] },
  { key: 'name', vi: 'Tên gói mua sắm', en: 'Package name', type: 'text', required: true, max: 300,
    aliases: ['ten goi', 'ten goi mua sam', 'package name', 'ten hang muc', 'noi dung', 'noi dung mua sam', 'hang muc', 'ten du an', 'ten goi thau', 'noi dung de xuat'] },
  { key: 'department_code', vi: 'Mã đơn vị đề xuất', en: 'Requesting unit code', type: 'code',
    aliases: ['ma don vi', 'don vi de xuat', 'don vi', 'requesting unit', 'organization', 'department', 'khoi', 'phong ban', 'don vi yeu cau', 'don vi su dung'] },
  { key: 'budget_code', vi: 'Mã ngân sách gốc', en: 'Budget ID', type: 'code', aliases: ['ma ngan sach', 'budget id', 'budget code', 'ma ns', 'ngan sach goc'] },
  { key: 'category_code', vi: 'Mã mảng / ngành hàng', en: 'Category code', type: 'code', aliases: ['ma nganh hang', 'nganh hang', 'mang mua sam', 'category', 'ma mang', 'linh vuc'] },
  { key: 'catalog_item_code', vi: 'Mã hàng hoá chuẩn', en: 'Catalogue item code', type: 'code', aliases: ['ma hang hoa chuan', 'catalog item', 'catalogue item', 'ma hang hoa'] },
  { key: 'purchase_type', vi: 'Loại mua sắm', en: 'Procurement type', type: 'code', max: 30, aliases: ['loai mua sam', 'procurement type', 'hinh thuc mua sam', 'purchase type'] },
  { key: 'expense_type', vi: 'CAPEX/OPEX', en: 'CAPEX/OPEX', type: 'enum', required: true, enum: EXPENSE, aliases: ['capex opex', 'loai chi phi', 'expense type', 'loai chi', 'tinh chat chi phi'] },
  { key: 'plan_type', vi: 'Trong/Ngoài kế hoạch', en: 'Planned/Unplanned', type: 'enum', enum: PLAN_TYPE, aliases: ['trong ngoai ke hoach', 'planned unplanned', 'loai ke hoach', 'plan type'] },
  { key: 'justification', vi: 'Sự cần thiết', en: 'Business justification', type: 'text', max: 1000, aliases: ['su can thiet', 'ly do', 'business justification', 'muc dich', 'can cu'] },
  { key: 'description', vi: 'Phạm vi', en: 'Scope', type: 'text', max: 5000, aliases: ['pham vi', 'scope', 'mo ta', 'mo ta pham vi'] },
  { key: 'planned_quantity', vi: 'Số lượng', en: 'Quantity', type: 'qty', aliases: ['so luong', 'quantity', 'sl', 'khoi luong'] },
  { key: 'currency', vi: 'Tiền tệ', en: 'Currency', type: 'currency', aliases: ['tien te', 'currency', 'loai tien', 'nguyen te'] },
  { key: 'vat_rate', vi: 'VAT (%)', en: 'VAT (%)', type: 'pct', aliases: ['vat', 'thue gtgt', 'thue suat', 'vat rate'] },
  { key: 'proposed_amount', vi: 'Ngân sách dự kiến', en: 'Estimated budget', type: 'money', required: true,
    aliases: ['ngan sach du kien', 'du toan', 'gia tri du kien', 'estimated budget', 'ngan sach de xuat', 'kinh phi', 'kinh phi du kien', 'tong gia tri',
      'so tien', 'gia tri', 'thanh tien', 'ngan sach', 'tong du toan', 'gia tri du toan', 'du toan vnd', 'amount'] },
  { key: 'planned_submit_month', vi: 'Tháng trình PR', en: 'Planned PR submission month', type: 'month', aliases: ['thang trinh pr', 'thang du kien trinh', 'planned pr submission', 'thang trinh', 'thang de xuat'] },
  { key: 'planned_pr_receive_date', vi: 'Ngày nhận PR dự kiến', en: 'Planned PR receipt date', type: 'date', aliases: ['ngay nhan pr', 'planned pr receipt'] },
  { key: 'planned_completion_date', vi: 'Ngày hoàn thành mua sắm', en: 'Planned procurement completion', type: 'date', aliases: ['ngay hoan thanh mua sam', 'planned procurement completion', 'hoan thanh mua sam'] },
  { key: 'planned_contract_date', vi: 'Ngày ký hợp đồng dự kiến', en: 'Planned contract date', type: 'date', aliases: ['ngay ky hop dong', 'planned contract', 'ky hop dong'] },
  { key: 'planned_delivery_date', vi: 'Ngày giao hàng dự kiến', en: 'Planned delivery date', type: 'date', aliases: ['ngay giao hang', 'planned delivery', 'giao hang'] },
  { key: 'priority', vi: 'Mức ưu tiên', en: 'Priority', type: 'enum', enum: PRIORITY, aliases: ['uu tien', 'priority', 'muc uu tien', 'muc do uu tien'] },
  { key: 'notes', vi: 'Ghi chú', en: 'Remarks', type: 'text', max: 5000, aliases: ['ghi chu', 'remarks', 'notes', 'note'] },
];

export const LINE_FIELDS: FieldDef[] = [
  { key: 'package_ref', vi: 'Mã gói (tham chiếu)', en: 'Package ref', type: 'text', required: true, max: 60, aliases: ['ma goi', 'package id', 'package ref', 'ma tham chieu', 'ma goi tham chieu'] },
  { key: 'description', vi: 'Tên hàng hoá / dịch vụ', en: 'Item name', type: 'text', required: true, max: 500,
    aliases: ['ten hang hoa', 'item name', 'ten hang hoa dich vu', 'hang hoa dich vu', 'mo ta hang hoa', 'ten thiet bi', 'ten vat tu', 'item description', 'noi dung'] },
  { key: 'brand', vi: 'Thương hiệu', en: 'Brand', type: 'text', max: 120, aliases: ['thuong hieu', 'brand', 'hang san xuat', 'oem manufacturer', 'nha san xuat'] },
  { key: 'model', vi: 'Model', en: 'Model', type: 'text', max: 120, aliases: ['model', 'ma model'] },
  { key: 'sku', vi: 'SKU / Part number', en: 'SKU / Part number', type: 'text', max: 120, aliases: ['sku', 'part number', 'ma hang', 'sku part number', 'p n'] },
  { key: 'specification', vi: 'Thông số kỹ thuật', en: 'Technical specification', type: 'text', max: 5000, aliases: ['thong so ky thuat', 'cau hinh', 'technical specification', 'specification', 'dac tinh ky thuat'] },
  { key: 'uom', vi: 'Đơn vị tính', en: 'Unit of measure', type: 'text', required: true, max: 30, aliases: ['dvt', 'don vi tinh', 'unit of measure', 'uom', 'unit'] },
  { key: 'quantity', vi: 'Số lượng', en: 'Quantity', type: 'qty', required: true, aliases: ['so luong', 'quantity', 'sl', 'qty'] },
  { key: 'unit_price', vi: 'Đơn giá dự kiến', en: 'Estimated unit price', type: 'money', required: true, aliases: ['don gia', 'unit price', 'don gia du kien', 'estimated unit price', 'gia'] },
  { key: 'discount_pct', vi: 'Chiết khấu (%)', en: 'Discount (%)', type: 'pct', aliases: ['chiet khau', 'discount', 'giam gia'] },
  { key: 'vat_rate', vi: 'VAT (%)', en: 'VAT (%)', type: 'pct', aliases: ['vat', 'thue gtgt', 'thue suat'] },
  { key: 'notes', vi: 'Ghi chú', en: 'Notes', type: 'text', max: 5000, aliases: ['ghi chu', 'notes', 'remarks'] },
];

export const PAYMENT_FIELDS: FieldDef[] = [
  { key: 'package_ref', vi: 'Mã gói (tham chiếu)', en: 'Package ref', type: 'text', required: true, max: 60, aliases: ['ma goi', 'package id', 'package ref', 'ma tham chieu'] },
  { key: 'period', vi: 'Kỳ thanh toán (YYYY-MM)', en: 'Payment period (YYYY-MM)', type: 'period', required: true, aliases: ['ky thanh toan', 'thang thanh toan', 'period', 'thang', 'ky'] },
  { key: 'amount_vnd', vi: 'Số tiền thanh toán (VND)', en: 'Payment amount (VND)', type: 'vnd', required: true, aliases: ['so tien thanh toan', 'so tien', 'amount', 'gia tri thanh toan', 'amount vnd'] },
];

export const FIELDS: Record<Target, FieldDef[]> = { PACKAGE: PACKAGE_FIELDS, LINE: LINE_FIELDS, PAYMENT: PAYMENT_FIELDS };

/** Tiêu đề / dòng tổng: không phải dữ liệu, được bỏ qua và ghi nhận. */
const TOTAL_EXACT = new Set(['tong', 'cong', 'total', 'sum', 'subtotal', 'sub total', 'grand total', 'tong cong', 'tong so', 'tong gia tri', 'tong phu', 'cong tong', 'tong ngan sach']);
const TOTAL_PREFIX = ['tong cong ', 'tong so ', 'tong phu ', 'tong gia tri ', 'grand total ', 'subtotal ', 'sub total ', 'cong nhom ', 'tong nhom ', 'tong muc ', 'total for ', 'total of '];
/** Nhãn dòng tổng. Khớp chặt để không nhầm tên gói như "Tổng đài IP" hay "Total cost study". */
export function isTotalLabel(s: unknown): boolean {
  const n = norm(s);
  if (TOTAL_EXACT.has(n) || TOTAL_PREFIX.some((x) => n.startsWith(x))) return true;
  return /^(tong|cong|total) ([ivx]{1,4}|[a-z]|[0-9]{1,2})$/.test(n);
}

// ------------------------------------------------------------------ chuẩn hoá giá trị

export class CellError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

/** Mở rộng số dạng mũ (1.5E+9) thành chuỗi thập phân thường, chính xác (không qua float). */
function expandExponent(s: string): string {
  const m = /^(-?)(\d*)(?:\.(\d*))?[eE]([+-]?\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, ip = '', fp = '', e] = m;
  let digits = ip + fp;
  let point = ip.length + Number(e);
  if (point <= 0) { digits = '0'.repeat(1 - point) + digits; point = 1; }
  if (point > digits.length) digits = digits + '0'.repeat(point - digits.length);
  const int = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const frac = digits.slice(point);
  return `${sign}${int || '0'}${frac ? '.' + frac : ''}`;
}

/** Chuỗi số từ ô Excel / văn bản ("1.500.000.000", "1,500,000.50", "1.5E+9", "10%") -> chuỗi thập phân "1500000000.5". */
export function parseDecimal(v: unknown, numericCell: boolean): string {
  if (v === null || v === undefined || v === '') throw new CellError('EMPTY', 'Empty value');
  if (typeof v === 'boolean') throw new CellError('NOT_A_NUMBER', 'Not a number');
  let s = String(v).trim();
  if (numericCell || typeof v === 'number') return normalizeDec(expandExponent(s));
  s = s.replace(/\s|₫|vnđ|vnd|đ|%/gi, '');
  if (/[eE]/.test(s)) return normalizeDec(expandExponent(s));
  const dots = (s.match(/\./g) ?? []).length;
  const commas = (s.match(/,/g) ?? []).length;
  if (dots && commas) {
    const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    const thou = dec === '.' ? ',' : '.';
    s = s.split(thou).join('').replace(dec, '.');
  } else if (dots > 1 || (dots === 1 && /^-?\d{1,3}\.\d{3}$/.test(s))) {
    s = s.replace(/\./g, ''); // dấu chấm phân cách nghìn kiểu Việt Nam
  } else if (commas > 1 || (commas === 1 && /^-?\d{1,3},\d{3}$/.test(s))) {
    s = s.replace(/,/g, '');
  } else if (commas === 1) {
    s = s.replace(',', '.');
  }
  return normalizeDec(s);
}

function normalizeDec(s: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(s) && !/^-?\.\d+$/.test(s)) throw new CellError('NOT_A_NUMBER', `Not a number: ${s.slice(0, 40)}`);
  if (s.startsWith('-')) throw new CellError('NEGATIVE', 'Negative values are not allowed');
  if (s.startsWith('.')) s = '0' + s;
  const [i, f = ''] = s.split('.');
  return `${i.replace(/^0+(?=\d)/, '')}${f.replace(/0+$/, '') ? '.' + f.replace(/0+$/, '') : ''}`;
}

/** Làm tròn half-up chuỗi thập phân không âm về `scale` chữ số lẻ (BigInt). */
export function roundDec(s: string, scale: number): string {
  const [i, f = ''] = s.split('.');
  const keep = (f + '0'.repeat(scale)).slice(0, scale);
  let n = BigInt(i + keep);
  if (f.length > scale && Number(f[scale]) >= 5) n += 1n;
  if (scale === 0) return n.toString();
  const str = n.toString().padStart(scale + 1, '0');
  return `${str.slice(0, -scale)}.${str.slice(-scale)}`;
}

/** Thành tiền dòng = ROUND(q * giá * (100 - ck)/100 * (100 + vat)/100, 2), cùng công thức với LINE_TOTAL_SQL, tính chính xác bằng BigInt. */
export function lineTotal(q: string, price: string, disc: string, vat: string): string {
  const sc = (s: string, k: number) => BigInt(roundDec(s, k).replace('.', ''));
  // q: 3 lẻ, price: 2 lẻ, disc/vat: 2 lẻ -> tử số có 3+2+2+2 = 9 chữ số lẻ, chia thêm 100*100
  const num = sc(q, 3) * sc(price, 2) * (10000n - sc(disc, 2)) * (10000n + sc(vat, 2));
  // giá trị thật = num / 10^(3+2+2+2) / 10^4 ; cần làm tròn về 2 lẻ -> chia cho 10^(9+4-2) = 10^11
  const d = 10n ** 11n;
  const q2 = (num * 2n + d) / (2n * d); // half-up cho số dương
  const str = q2.toString().padStart(3, '0');
  return `${str.slice(0, -2)}.${str.slice(-2)}`;
}

const excelDate = (serial: number) => {
  // Hệ 1900 của Excel (gốc 30/12/1899, đã tính lỗi năm nhuận 1900)
  const ms = Math.round((serial - 25569) * 86400000);
  return new Date(ms);
};
const iso = (d: Date) => d.toISOString().slice(0, 10);
const validYmd = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt : null;
};

export function parseDate(v: unknown, numericCell: boolean): string {
  if (numericCell || typeof v === 'number') {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 1 || n > 2958465) throw new CellError('INVALID_DATE', 'Invalid date');
    return iso(excelDate(Math.floor(n)));
  }
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) { const d = validYmd(+m[1], +m[2], +m[3]); if (d) return iso(d); }
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s); // dd/mm/yyyy (chuẩn Việt Nam)
  if (m) { const d = validYmd(+m[3], +m[2], +m[1]); if (d) return iso(d); }
  throw new CellError('INVALID_DATE', `Invalid date: ${s.slice(0, 30)} (use dd/mm/yyyy or yyyy-mm-dd)`);
}

export function parseMonth(v: unknown, numericCell: boolean): number {
  const s = String(v).trim();
  const n = Number(s.replace(/^(thang|tháng|t|m)\s*/i, ''));
  if (Number.isInteger(n) && n >= 1 && n <= 12) return n;
  if (numericCell && Number(s) > 31) return Number(parseDate(v, true).slice(5, 7));
  try { return Number(parseDate(v, false).slice(5, 7)); } catch { /* tiếp */ }
  throw new CellError('INVALID_MONTH', 'Month must be 1-12');
}

export function parsePeriod(v: unknown, numericCell: boolean, year: number): string {
  const s = String(v).trim();
  let m = /^(\d{4})[-/.](\d{1,2})$/.exec(s);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2].padStart(2, '0')}`;
  m = /^(?:t|thang|tháng)?\s*(\d{1,2})[-/.](\d{4})$/i.exec(s);
  if (m && +m[1] >= 1 && +m[1] <= 12) return `${m[2]}-${m[1].padStart(2, '0')}`;
  if (numericCell && Number(s) > 31) return parseDate(v, true).slice(0, 7);
  const n = Number(s.replace(/^(thang|tháng|t|m)\s*/i, ''));
  if (Number.isInteger(n) && n >= 1 && n <= 12) return `${year}-${String(n).padStart(2, '0')}`;
  try { return parseDate(v, false).slice(0, 7); } catch { /* tiếp */ }
  throw new CellError('INVALID_PERIOD', 'Period must be YYYY-MM');
}

/** Nhân 100 bằng cách dời dấu thập phân (0.1 -> 10). */
function shift2(s: string): string {
  const [i, f = ''] = s.split('.');
  const f2 = f + '00';
  const rest = f2.slice(2);
  return normalizeDec(`${i}${f2.slice(0, 2)}${rest ? '.' + rest : ''}`);
}

export interface Parsed { value: unknown; warning?: string }

/** Chuẩn hoá một giá trị theo kiểu trường. Ném CellError nếu sai. */
export function parseField(f: FieldDef, v: unknown, numericCell: boolean, year: number): Parsed {
  switch (f.type) {
    case 'text': case 'code': {
      const s = String(v).replace(/\s+/g, ' ').trim();
      if (f.max && s.length > f.max) throw new CellError('TOO_LONG', `At most ${f.max} characters`);
      // số nguyên lưu dạng số trong Excel (mã gói "1") -> "1"
      return { value: numericCell ? normalizeDec(expandExponent(s)) : s };
    }
    case 'money': {
      const d = parseDecimal(v, numericCell);
      const r = roundDec(d, 2);
      if (r.split('.')[0].length > 18) throw new CellError('TOO_LARGE', 'Amount is too large');
      return { value: r, warning: (d.split('.')[1]?.length ?? 0) > 2 ? 'ROUNDED' : undefined };
    }
    case 'vnd': {
      const d = parseDecimal(v, numericCell);
      const r = roundDec(d, 0);
      if (r.length > 18) throw new CellError('TOO_LARGE', 'Amount is too large');
      return { value: r, warning: d.includes('.') ? 'ROUNDED' : undefined };
    }
    case 'qty': {
      const r = roundDec(parseDecimal(v, numericCell), 3);
      if (r.split('.')[0].length > 15) throw new CellError('TOO_LARGE', 'Quantity is too large');
      return { value: r.replace(/\.?0+$/, '') || '0' };
    }
    case 'pct': {
      const raw = String(v);
      let d = parseDecimal(v, numericCell);
      let warning: string | undefined;
      // 0.1 trong ô định dạng % của Excel nghĩa là 10%
      if (numericCell && !raw.includes('%') && Number(d) > 0 && Number(d) < 1) { d = shift2(d); warning = 'PCT_FRACTION'; }
      const r = roundDec(d, 2);
      if (Number(r) > 100) throw new CellError('OUT_OF_RANGE', 'Percentage must be 0-100');
      return { value: r.replace(/\.?0+$/, '') || '0', warning };
    }
    case 'month': return { value: parseMonth(v, numericCell) };
    case 'date': return { value: parseDate(v, numericCell) };
    case 'period': return { value: parsePeriod(v, numericCell, year) };
    case 'currency': {
      const s = String(v).trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(s)) throw new CellError('INVALID_CURRENCY', 'Currency must be a 3-letter code');
      return { value: s };
    }
    case 'enum': {
      const n = norm(v);
      const hit = f.enum?.[n] ?? Object.values(f.enum ?? {}).find((x) => x.toLowerCase() === n);
      if (!hit) throw new CellError('INVALID_VALUE', `Allowed: ${[...new Set(Object.values(f.enum ?? {}))].join(', ')}`);
      return { value: hit };
    }
  }
}

// ------------------------------------------------------------------ nhận diện tiêu đề

/** Điểm khớp một tiêu đề cột với một trường: trùng hẳn > chứa alias (theo từ) ; alias dài hơn được ưu tiên. */
export function headerScore(f: FieldDef, header: string): number {
  const h = norm(header);
  if (!h) return 0;
  if (h === f.key || h === norm(f.vi) || h === norm(f.en)) return 1000;
  let best = 0;
  for (const a of f.aliases) {
    if (h === a) best = Math.max(best, 500 + a.length);
    else if (` ${h} `.includes(` ${a} `)) best = Math.max(best, 100 + a.length);
  }
  return best;
}

/** Gán cột -> trường theo điểm cao nhất, mỗi cột và mỗi trường dùng một lần. */
export function autoMap(fields: FieldDef[], headers: string[]): Record<string, number> {
  const cand: { f: string; c: number; s: number }[] = [];
  headers.forEach((h, c) => { for (const f of fields) { const s = headerScore(f, h); if (s) cand.push({ f: f.key, c, s }); } });
  cand.sort((a, b) => b.s - a.s || a.c - b.c);
  const used = new Set<number>();
  const out: Record<string, number> = {};
  for (const x of cand) {
    if (x.f in out || used.has(x.c)) continue;
    out[x.f] = x.c; used.add(x.c);
  }
  return out;
}
