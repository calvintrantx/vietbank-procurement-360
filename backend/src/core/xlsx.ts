import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

/**
 * Đọc / ghi XLSX tối giản, không phụ thuộc thư viện ngoài (giảm rủi ro chuỗi cung ứng trong môi trường ngân hàng).
 * - Ghi: nhiều sheet, chuỗi inline, số, công thức, style cơ bản, độ rộng cột, cố định dòng tiêu đề, Data Validation dạng danh sách,
 *   ẩn dòng, Defined Names.
 * - Đọc: giá trị ô (shared string, inline string, số, boolean, kết quả công thức), vùng gộp ô (merged cells).
 *   Số được giữ nguyên chuỗi gốc trong XML (không ép float) để tiền không bị sai số.
 * Giới hạn an toàn khi đọc: số mục zip, tổng dung lượng giải nén (chống zip bomb), số ô; từ chối file có macro.
 */

export type CellValue = string | number | boolean | null;
export type CellInput = CellValue | { v?: CellValue; f?: string; s?: number };

export interface SheetSpec {
  name: string;
  rows: CellInput[][];
  widths?: number[];
  freezeRows?: number;
  hiddenRows?: number[]; // chỉ số dòng 1-based
  validations?: { sqref: string; list?: string[]; formula?: string; prompt?: string }[];
}

/** Style: 0 mặc định, 1 tiêu đề đậm nền xám, 2 tiêu đề bắt buộc (đậm, nền vàng), 3 số #,##0.00, 4 chữ đậm, 5 chữ nghiêng xám (ghi chú). */
export const STYLE = { normal: 0, header: 1, required: 2, money: 3, bold: 4, note: 5 } as const;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
  // ký tự điều khiển không hợp lệ trong XML 1.0
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

export function colName(i: number): string { // 0 -> A
  let s = '';
  let n = i + 1;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

export function colIndex(letters: string): number { // A -> 0
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function sheetXml(s: SheetSpec): string {
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'];
  if (s.freezeRows) {
    out.push(`<sheetViews><sheetView workbookViewId="0"><pane ySplit="${s.freezeRows}" topLeftCell="A${s.freezeRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`);
  }
  if (s.widths?.length) out.push(`<cols>${s.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`);
  out.push('<sheetData>');
  const hidden = new Set(s.hiddenRows ?? []);
  s.rows.forEach((row, ri) => {
    const r = ri + 1;
    out.push(`<row r="${r}"${hidden.has(r) ? ' hidden="1"' : ''}>`);
    row.forEach((cell, ci) => {
      if (cell === null || cell === undefined) return;
      const ref = `${colName(ci)}${r}`;
      const obj = typeof cell === 'object' ? cell : { v: cell };
      const st = obj.s ? ` s="${obj.s}"` : '';
      if (obj.f) { out.push(`<c r="${ref}"${st}><f>${esc(obj.f)}</f></c>`); return; }
      const v = obj.v;
      if (v === null || v === undefined || v === '') { if (obj.s) out.push(`<c r="${ref}"${st}/>`); return; }
      if (typeof v === 'number') out.push(`<c r="${ref}"${st}><v>${v}</v></c>`);
      else if (typeof v === 'boolean') out.push(`<c r="${ref}"${st} t="b"><v>${v ? 1 : 0}</v></c>`);
      else out.push(`<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`);
    });
    out.push('</row>');
  });
  out.push('</sheetData>');
  if (s.validations?.length) {
    out.push(`<dataValidations count="${s.validations.length}">`);
    for (const dv of s.validations) {
      const f = dv.formula ?? `"${(dv.list ?? []).join(',')}"`;
      const prompt = dv.prompt ? ` showInputMessage="1" prompt="${esc(dv.prompt)}"` : '';
      out.push(`<dataValidation type="list" allowBlank="1" showErrorMessage="1"${prompt} sqref="${dv.sqref}"><formula1>${esc(f)}</formula1></dataValidation>`);
    }
    out.push('</dataValidations>');
  }
  out.push('</worksheet>');
  return out.join('');
}

const STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>'
  + '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font>'
  + '<font><i/><sz val="10"/><color rgb="FF666666"/><name val="Calibri"/></font></fonts>'
  + '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
  + '<fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/><bgColor indexed="64"/></patternFill></fill>'
  + '<fill><patternFill patternType="solid"><fgColor rgb="FFFFE699"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
  + '<xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
  + '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

function zip(files: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  // Ngày giờ DOS cố định (1/1/2026) để file mẫu tái lập được.
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const comp = deflateRawSync(f.data);
    const crc = crc32(f.data) >>> 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export function writeXlsx(sheets: SheetSpec[], definedNames: { name: string; ref: string }[] = []): Buffer {
  const names = sheets.map((s) => s.name);
  for (const n of names) if (n.length > 31 || /[\\/?*[\]:]/.test(n)) throw new Error(`Invalid sheet name ${n}`);
  const files: { name: string; data: Buffer }[] = [];
  const b = (s: string) => Buffer.from(s, 'utf8');
  files.push({ name: '[Content_Types].xml', data: b('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '</Types>') });
  files.push({ name: '_rels/.rels', data: b('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
    + '</Relationships>') });
  files.push({ name: 'xl/workbook.xml', data: b('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
    + (definedNames.length ? `<definedNames>${definedNames.map((d) => `<definedName name="${esc(d.name)}">${esc(d.ref)}</definedName>`).join('')}</definedNames>` : '')
    + '</workbook>') });
  files.push({ name: 'xl/_rels/workbook.xml.rels', data: b('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + '</Relationships>') });
  files.push({ name: 'xl/styles.xml', data: b(STYLES_XML) });
  sheets.forEach((s, i) => files.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: b(sheetXml(s)) }));
  return zip(files);
}

// ------------------------------------------------------------------ đọc

export class XlsxError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export interface ReadLimits { maxEntries: number; maxUncompressed: number; maxCells: number }
const DEFAULT_LIMITS: ReadLimits = { maxEntries: 500, maxUncompressed: 60 * 1024 * 1024, maxCells: 300_000 };

function unzip(buf: Buffer, limits: ReadLimits): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new XlsxError('XLSX_INVALID', 'Not a valid XLSX (zip) file');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count > limits.maxEntries) throw new XlsxError('XLSX_TOO_COMPLEX', 'Too many parts in the file');
  const out = new Map<string, Buffer>();
  let p = cdOffset;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new XlsxError('XLSX_INVALID', 'Corrupt zip directory');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + elen + clen;
    if (name.endsWith('/')) continue;
    total += usize;
    if (total > limits.maxUncompressed) throw new XlsxError('XLSX_TOO_LARGE', 'The file expands to more data than allowed');
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) throw new XlsxError('XLSX_INVALID', 'Corrupt zip entry');
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(start, start + csize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) {
      try { data = inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) }); }
      catch { throw new XlsxError('XLSX_INVALID', `Cannot decompress ${name}`); }
    } else throw new XlsxError('XLSX_INVALID', 'Unsupported zip compression');
    if (data.length !== usize) throw new XlsxError('XLSX_INVALID', `Size mismatch in ${name}`);
    out.set(name, data);
  }
  return out;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unesc(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return ENT[e] ?? m;
  });
}
const attr = (attrs: string, name: string) => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  return m ? unesc(m[1]) : undefined;
};
/** Ghép mọi <t> trong một đoạn (rich text), bỏ phần phiên âm <rPh>. */
const textOf = (xml: string) => {
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let s = '';
  for (const m of clean.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += unesc(m[1]);
  return s;
};

export interface SheetData {
  name: string;
  /** Lưới giá trị, rows[r][c] (0-based). Số là chuỗi gốc trong XML. */
  rows: CellValue[][];
  /** Vùng gộp ô, dạng "A1:C2". */
  merges: string[];
  /** Ô có kiểu số (để phân biệt "123" nhập dạng chữ với số). key = "r,c". */
  numeric: Set<string>;
}

function resolveTarget(target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = ('xl/' + target).split('/');
  const out: string[] = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}

export function readXlsx(buf: Buffer, limits: Partial<ReadLimits> = {}): SheetData[] {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const files = unzip(buf, lim);
  for (const k of files.keys()) {
    if (/vbaProject\.bin$/i.test(k)) throw new XlsxError('XLSX_MACRO', 'Files with macros are not accepted');
  }
  const wb = files.get('xl/workbook.xml')?.toString('utf8');
  if (!wb) throw new XlsxError('XLSX_INVALID', 'Missing workbook');
  const relsXml = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const rels = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = attr(m[1], 'Id'); const t = attr(m[1], 'Target');
    if (id && t) rels.set(id, resolveTarget(t));
  }
  const shared: string[] = [];
  const ss = files.get('xl/sharedStrings.xml')?.toString('utf8');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(textOf(m[1]));

  const sheets: SheetData[] = [];
  let cells = 0;
  for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = attr(m[1], 'name') ?? `Sheet${sheets.length + 1}`;
    const rid = attr(m[1], 'r:id');
    const path = rid ? rels.get(rid) : undefined;
    const xml = path ? files.get(path)?.toString('utf8') : undefined;
    const rows: CellValue[][] = [];
    const numeric = new Set<string>();
    const merges: string[] = [];
    if (xml) {
      for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const a = c[1]; const body = c[2] ?? '';
        const ref = attr(a, 'r');
        if (!ref) continue;
        const rm = /^([A-Z]{1,3})([0-9]{1,7})$/.exec(ref);
        if (!rm) continue;
        const ci = colIndex(rm[1]); const ri = Number(rm[2]) - 1;
        if (ci > 16383 || ri > 1_048_575) continue;
        const t = attr(a, 't') ?? 'n';
        const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
        let v: CellValue = null;
        if (t === 's') v = vm ? (shared[Number(vm[1])] ?? null) : null;
        else if (t === 'inlineStr') { const im = /<is>([\s\S]*?)<\/is>/.exec(body); v = im ? textOf(im[1]) : null; }
        else if (t === 'str') v = vm ? unesc(vm[1]) : null;
        else if (t === 'b') v = vm ? vm[1] === '1' : null;
        else if (t === 'e') v = null;
        else if (vm) { v = vm[1].trim(); numeric.add(`${ri},${ci}`); }
        if (v === null || v === '') continue;
        if (++cells > lim.maxCells) throw new XlsxError('XLSX_TOO_COMPLEX', 'Too many cells in the file');
        (rows[ri] ??= [])[ci] = v;
      }
      for (const mc of xml.matchAll(/<mergeCell\b([^>]*)\/?>/g)) { const r = attr(mc[1], 'ref'); if (r) merges.push(r); }
    }
    for (let i = 0; i < rows.length; i++) rows[i] ??= [];
    sheets.push({ name, rows, merges, numeric });
  }
  return sheets;
}

/** Điền giá trị ô đầu vùng gộp vào các ô còn lại của vùng (merged cells). */
export function fillMerges(s: SheetData): CellValue[][] {
  const g = s.rows.map((r) => [...r]);
  for (const ref of s.merges) {
    const m = /^([A-Z]{1,3})([0-9]+):([A-Z]{1,3})([0-9]+)$/.exec(ref);
    if (!m) continue;
    const c1 = colIndex(m[1]); const r1 = Number(m[2]) - 1; const c2 = colIndex(m[3]); const r2 = Number(m[4]) - 1;
    if ((r2 - r1 + 1) * (c2 - c1 + 1) > 10_000) continue;
    const v = g[r1]?.[c1] ?? null;
    if (v === null) continue;
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) { if (r === r1 && c === c1) continue; (g[r] ??= [])[c] = v; }
  }
  return g;
}
