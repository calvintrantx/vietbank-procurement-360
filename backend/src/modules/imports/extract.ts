import { colIndex, colName, fillMerges, type CellValue, type SheetData } from '../../core/xlsx.js';
import { autoMap, CellError, FIELDS, headerScore, isTotalLabel, norm, parseField, type FieldDef, type Target } from './fields.js';

/**
 * Bước Extract + Map của Import (REQ-MN-009): từ các sheet đã đọc -> dòng dữ liệu theo trường, kèm ô nguồn.
 * - STANDARD: đúng file mẫu (tên sheet cố định, dòng 2 là mã trường, dữ liệu từ dòng 3).
 * - INTELLIGENT: file có cấu trúc riêng. Tự tìm sheet và dòng tiêu đề (hỗ trợ tiêu đề nhiều dòng, ô gộp), ánh xạ cột theo
 *   từ điển alias hoặc Mapping Profile, bỏ qua dòng nhóm / tổng phụ / tổng cộng (ghi nhận tổng khai báo để đối chiếu).
 * Không có bước nào tự tạo số tiền: mọi số tiền lấy nguyên từ ô nguồn.
 */

export const TEMPLATE_VERSION = 'VBP360-PLAN-1';
export const SHEETS = {
  instructions: 'Instructions', organization: 'Organization', packages: 'Procurement Packages', lines: 'Package Line Items',
  payments: 'Payment Plan', budgets: 'Budget Allocation', reference: 'Reference Data', summary: 'Summary',
} as const;
const TARGET_SHEET: Record<Target, string> = { PACKAGE: SHEETS.packages, LINE: SHEETS.lines, PAYMENT: SHEETS.payments };
const PROFILE_KEY: Record<Target, 'packages' | 'lines' | 'payments'> = { PACKAGE: 'packages', LINE: 'lines', PAYMENT: 'payments' };
/** Trường tối thiểu để một sheet được nhận là nguồn của đối tượng (Import thông minh). */
const ANCHORS: Record<Target, string[]> = { PACKAGE: ['name', 'proposed_amount'], LINE: ['description', 'quantity', 'unit_price'], PAYMENT: ['package_ref', 'period', 'amount_vnd'] };

export interface TargetProfile { sheet?: string; header_row?: number; columns?: Record<string, string> }
export interface MappingConfig { packages?: TargetProfile; lines?: TargetProfile; payments?: TargetProfile }

export interface Issue { field?: string; code: string; message: string; cell?: string }
export interface ExtractedRow {
  target: Target; seq: number; sheet: string; row_no: number;
  raw: Record<string, CellValue>; data: Record<string, unknown>; source: Record<string, string>;
  errors: Issue[]; warnings: Issue[];
}
export interface TargetMapping { sheet: string; header_row: number; columns: Record<string, string>; unmapped_headers: string[] }
export interface Extraction {
  mode: 'STANDARD' | 'INTELLIGENT';
  template_version: string | null;
  mappings: Partial<Record<Target, TargetMapping>>;
  skipped: { sheet: string; row_no: number; reason: 'TOTAL' | 'GROUP'; label: string }[];
  /** Tổng do file tự khai báo (dòng "Tổng cộng"), để đối chiếu với tổng các dòng. */
  declared_totals: { sheet: string; row_no: number; field: string; value: string }[];
  warnings: Issue[];
  rows: ExtractedRow[];
}

const cellRef = (sheet: string, r: number, c: number) => `${sheet}!${colName(c)}${r + 1}`;
const isEmpty = (v: CellValue | undefined) => v === null || v === undefined || (typeof v === 'string' && !v.trim());

function headerTexts(grid: CellValue[][], r: number, multi: boolean): string[] {
  const row = grid[r] ?? [];
  const prev = r > 0 ? grid[r - 1] ?? [] : [];
  const width = Math.max(row.length, multi ? prev.length : 0);
  const out: string[] = [];
  for (let c = 0; c < width; c++) {
    const cur = isEmpty(row[c]) ? '' : String(row[c]);
    const up = multi && !isEmpty(prev[c]) ? String(prev[c]) : '';
    out.push(up && norm(up) !== norm(cur) ? `${up} ${cur}`.trim() : cur);
  }
  return out;
}

function resolveColumns(fields: FieldDef[], headers: string[], override?: Record<string, string>): Record<string, number> {
  const map = autoMap(fields, headers);
  if (override) {
    for (const [field, spec] of Object.entries(override)) {
      if (!fields.some((f) => f.key === field)) continue;
      let c = -1;
      if (/^[A-Z]{1,3}$/.test(spec)) c = colIndex(spec);
      else c = headers.findIndex((h) => norm(h) === norm(spec));
      for (const [k, v] of Object.entries(map)) if (v === c) delete map[k];
      if (c >= 0) map[field] = c; else delete map[field];
    }
  }
  return map;
}

/** Tìm (sheet, dòng tiêu đề) tốt nhất cho một đối tượng trong file không theo mẫu. */
function locate(sheets: { name: string; grid: CellValue[][] }[], target: Target, prof: TargetProfile | undefined, exclude: Set<string>) {
  const fields = FIELDS[target];
  let best: { sheet: string; grid: CellValue[][]; r: number; multi: boolean; map: Record<string, number>; headers: string[]; score: number } | null = null;
  const cands = sheets.filter((s) => prof?.sheet ? norm(s.name).includes(norm(prof.sheet)) : !exclude.has(s.name));
  for (const s of cands) {
    const rows = prof?.header_row ? [prof.header_row - 1] : [...Array(Math.min(25, s.grid.length)).keys()];
    for (const r of rows) {
      for (const multi of [false, true]) {
        if (multi && r === 0) continue;
        const headers = headerTexts(s.grid, r, multi);
        const map = resolveColumns(fields, headers, prof?.columns);
        if (!ANCHORS[target].every((k) => k in map)) continue;
        // Tiêu đề hai dòng chỉ được ưu tiên khi dòng trên là tiêu đề thật (nhiều giá trị khác nhau, không phải tên bảng gộp ô)
        // và dòng dưới cũng chứa tiêu đề nhận diện được.
        let bonus = multi ? 0 : 1;
        if (multi) {
          const upper = new Set((s.grid[r - 1] ?? []).filter((v) => !isEmpty(v)).map((v) => norm(v)));
          const lowerHasHeader = (s.grid[r] ?? []).some((v) => typeof v === 'string' && fields.some((f) => headerScore(f, v) > 0));
          if (upper.size >= 2 && lowerHasHeader) bonus = 2;
        }
        const score = Object.keys(map).length * 10 + bonus;
        if (!best || score > best.score) best = { sheet: s.name, grid: s.grid, r, multi, map, headers, score };
      }
    }
  }
  return best;
}

function parseRow(target: Target, sheet: string, grid: CellValue[][], numeric: Set<string>, r: number, map: Record<string, number>,
  extra: Record<string, number>, year: number): Omit<ExtractedRow, 'seq'> {
  const raw: Record<string, CellValue> = {};
  const data: Record<string, unknown> = {};
  const source: Record<string, string> = {};
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  for (const f of FIELDS[target]) {
    const c = map[f.key];
    const v = c === undefined ? undefined : grid[r]?.[c];
    if (c !== undefined) source[f.key] = cellRef(sheet, r, c);
    if (isEmpty(v)) {
      if (f.required) errors.push({ field: f.key, code: 'REQUIRED', message: `${f.en} is required`, cell: source[f.key] });
      continue;
    }
    raw[f.key] = v!;
    try {
      const p = parseField(f, v, numeric.has(`${r},${c}`), year);
      data[f.key] = p.value;
      if (p.warning) warnings.push({ field: f.key, code: p.warning, message: p.warning === 'ROUNDED' ? 'Value was rounded' : 'Fraction converted to percent', cell: source[f.key] });
    } catch (e) {
      const ce = e instanceof CellError ? e : new CellError('INVALID_VALUE', String(e));
      errors.push({ field: f.key, code: ce.code, message: ce.message, cell: source[f.key] });
    }
  }
  // Trường động (cột mã "cf.<key>" trong file mẫu) -> custom_fields
  for (const [key, c] of Object.entries(extra)) {
    const v = grid[r]?.[c];
    if (isEmpty(v)) continue;
    raw[`cf.${key}`] = v!;
    source[`cf.${key}`] = cellRef(sheet, r, c);
    ((data.custom_fields ??= {}) as Record<string, unknown>)[key] = typeof v === 'string' ? v.trim().slice(0, 1000) : v;
  }
  return { target, sheet, row_no: r + 1, raw, data, source, errors, warnings };
}

export function extract(sheetsIn: SheetData[], mode: 'STANDARD' | 'INTELLIGENT', year: number, profile?: MappingConfig): Extraction {
  const sheets = sheetsIn.map((s) => ({ name: s.name, grid: fillMerges(s), numeric: s.numeric, merged: s.merges.length }));
  const out: Extraction = { mode, template_version: null, mappings: {}, skipped: [], declared_totals: [], warnings: [], rows: [] };
  const seq: Record<Target, number> = { PACKAGE: 0, LINE: 0, PAYMENT: 0 };
  const instr = sheets.find((s) => s.name === SHEETS.instructions);
  const ver = instr?.grid.slice(0, 10).find((r) => norm(r?.[0]) === 'template version')?.[1];
  out.template_version = ver ? String(ver) : null;

  if (mode === 'STANDARD') {
    if (!sheets.some((s) => s.name === SHEETS.packages)) {
      out.warnings.push({ code: 'TEMPLATE_SHEET_MISSING', message: `Sheet "${SHEETS.packages}" not found. Use the standard template or Intelligent import.` });
      return out;
    }
    if (out.template_version !== TEMPLATE_VERSION) {
      out.warnings.push({ code: 'TEMPLATE_VERSION', message: `Template version ${out.template_version ?? 'unknown'} differs from ${TEMPLATE_VERSION}` });
    }
  }

  const used = new Set<string>();
  for (const target of ['PACKAGE', 'LINE', 'PAYMENT'] as Target[]) {
    const fields = FIELDS[target];
    let sheet: (typeof sheets)[number] | undefined;
    let headerRow = 0;
    let map: Record<string, number> = {};
    let headers: string[] = [];
    const extra: Record<string, number> = {};
    if (mode === 'STANDARD') {
      sheet = sheets.find((s) => s.name === TARGET_SHEET[target]);
      if (!sheet) continue;
      headerRow = 1; // dòng 2: mã trường
      headers = (sheet.grid[1] ?? []).map((v) => (isEmpty(v) ? '' : String(v).trim()));
      headers.forEach((h, c) => {
        if (fields.some((f) => f.key === h)) map[h] = c;
        else if (target === 'PACKAGE' && /^cf\.[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(h)) extra[h.slice(3)] = c;
      });
      const missing = fields.filter((f) => f.required && !(f.key in map)).map((f) => f.key);
      if (missing.length) {
        out.warnings.push({ code: 'TEMPLATE_COLUMNS_MISSING', message: `Sheet "${sheet.name}" is missing columns: ${missing.join(', ')}` });
        continue;
      }
    } else {
      const loc = locate(sheets, target, profile?.[PROFILE_KEY[target]], used);
      if (!loc) {
        if (target === 'PACKAGE') out.warnings.push({ code: 'NO_PACKAGE_TABLE', message: 'No table with package name and amount columns was found' });
        continue;
      }
      sheet = sheets.find((s) => s.name === loc.sheet)!;
      headerRow = loc.r;
      map = loc.map;
      headers = loc.headers;
    }
    used.add(sheet.name);
    out.mappings[target] = {
      sheet: sheet.name, header_row: headerRow + 1,
      columns: Object.fromEntries(Object.entries(map).map(([k, c]) => [k, `${colName(c)}${headers[c] ? ' · ' + headers[c] : ''}`])),
      unmapped_headers: headers.filter((h, c) => h && !Object.values(map).includes(c) && !Object.values(extra).includes(c)),
    };
    const nameKey = target === 'PACKAGE' ? 'name' : target === 'LINE' ? 'description' : 'package_ref';
    const amountKey = target === 'PACKAGE' ? 'proposed_amount' : target === 'LINE' ? 'unit_price' : 'amount_vnd';
    const mappedCols = Object.values(map);
    for (let r = headerRow + 1; r < sheet.grid.length; r++) {
      const row = sheet.grid[r] ?? [];
      if (mappedCols.every((c) => isEmpty(row[c]))) continue;
      // Dòng tổng / tổng phụ: nhãn "Tổng", "Cộng", "Total" ở cột tên hoặc 3 cột đầu
      const labelCells = [map[nameKey], 0, 1, 2].filter((c) => c !== undefined) as number[];
      const label = labelCells.map((c) => row[c]).find((v) => typeof v === 'string' && isTotalLabel(v));
      if (label) {
        out.skipped.push({ sheet: sheet.name, row_no: r + 1, reason: 'TOTAL', label: String(label).slice(0, 80) });
        const tc = map[target === 'LINE' ? 'unit_price' : amountKey];
        if (target !== 'LINE' && tc !== undefined && !isEmpty(row[tc])) {
          try {
            const f = fields.find((x) => x.key === amountKey)!;
            out.declared_totals.push({ sheet: sheet.name, row_no: r + 1, field: amountKey, value: String(parseField(f, row[tc], sheet.numeric.has(`${r},${tc}`), year).value) });
          } catch { /* bỏ qua tổng không đọc được */ }
        }
        continue;
      }
      // Dòng nhóm (Import thông minh): chỉ có nhãn, không có số tiền
      if (mode === 'INTELLIGENT') {
        const filled = mappedCols.filter((c) => !isEmpty(row[c])).length;
        const amountCol = map[amountKey];
        if (amountCol !== undefined && isEmpty(row[amountCol]) && filled <= 2) {
          out.skipped.push({ sheet: sheet.name, row_no: r + 1, reason: 'GROUP', label: String(row.find((v) => !isEmpty(v)) ?? '').slice(0, 80) });
          continue;
        }
      }
      const parsed = parseRow(target, sheet.name, sheet.grid, sheet.numeric, r, map, extra, year);
      if (target === 'PACKAGE' && parsed.data.package_ref === undefined) {
        if (mode === 'STANDARD') parsed.errors.push({ field: 'package_ref', code: 'REQUIRED', message: 'Package ref is required', cell: parsed.source.package_ref });
        else parsed.data.package_ref = `R${r + 1}`;
      }
      out.rows.push({ ...parsed, seq: ++seq[target] });
      if (out.rows.length > 5000) { out.warnings.push({ code: 'TOO_MANY_ROWS', message: 'At most 5000 rows per import' }); return out; }
    }
  }
  return out;
}
