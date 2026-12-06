/**
 * Các loại cấu hình Low-code của Administration Studio và bộ kiểm tra (Configuration Validation) của từng loại.
 * Hàm ở đây là hàm thuần (không chạm DB) để unit test được; phần cần DB (impact assessment) nằm ở service.ts.
 *
 * Loại hỗ trợ ở Phase A:
 *  - CUSTOM_FIELD_SET : Dynamic Field / Form cho 1 đối tượng nghiệp vụ (PR, Task, Vendor, Contract, ...)
 *  - AUTOMATION_RULE  : WHEN sự kiện -> IF điều kiện -> THEN hành động (không có hành động phê duyệt / thanh toán)
 *  - WORKFLOW         : định nghĩa quy trình dạng đồ thị (bước, nhánh điều kiện, song song, SLA, trả lại / từ chối)
 */
import { checkExpression, evalCondition, evalExpr, ExprError, type Context } from './expression.js';
import { PERMISSIONS } from '../../core/rbac/catalog.js';
import { EVENTS, DYNAMIC_RECIPIENTS } from '../notifications/engine.js';
import { previewTemplate, validateDocumentTemplate, validateFinancePolicy } from './documents.js';
import { validateVendorScorecard, weightedTotal } from './vendor-scorecard.js';

export const CONFIG_KINDS = ['CUSTOM_FIELD_SET', 'AUTOMATION_RULE', 'WORKFLOW', 'FINANCE_POLICY', 'DOCUMENT_TEMPLATE', 'VENDOR_SCORECARD'] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

export interface ValidationIssue { level: 'error' | 'warning'; path: string; message: string }
export interface ValidationResult { valid: boolean; issues: ValidationIssue[] }

const err = (path: string, message: string): ValidationIssue => ({ level: 'error', path, message });
const warn = (path: string, message: string): ValidationIssue => ({ level: 'warning', path, message });
const done = (issues: ValidationIssue[]): ValidationResult => ({ valid: !issues.some((i) => i.level === 'error'), issues });
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

// ============================================================ Đối tượng nghiệp vụ
/** Đối tượng có thể gắn Custom Field và trường gốc được phép dùng trong công thức / điều kiện. */
export const ENTITIES: Record<string, { label: string; base: string[] }> = {
  pr: { label: 'PR/TTNS', base: ['code', 'title', 'pr_type', 'expense_type', 'priority', 'status', 'budget_amount', 'budget_amount_vnd', 'currency', 'deadline', 'received_date', 'progress', 'is_confidential', 'package_type'] },
  task: { label: 'Task', base: ['code', 'title', 'status', 'priority', 'deadline', 'progress', 'assigned_date', 'completed_date'] },
  ttms: { label: 'TTMS/PO', base: ['code', 'title', 'status', 'total_amount', 'currency'] },
  vendor: { label: 'Nhà cung cấp', base: ['code', 'name', 'tax_code', 'vendor_type', 'status', 'risk_rating'] },
  contract: { label: 'Hợp đồng', base: ['code', 'title', 'status', 'contract_value', 'currency', 'start_date', 'end_date'] },
  appendix: { label: 'Phụ lục hợp đồng', base: ['code', 'title', 'status', 'value'] },
  payment: { label: 'Thanh toán', base: ['code', 'amount', 'due_date', 'paid_date', 'status'] },
  plan: { label: 'Kế hoạch ngân sách', base: ['code', 'title', 'year', 'amount', 'status'] },
  employee: { label: 'Nhân sự', base: ['username', 'full_name', 'department_code', 'team_code'] },
};
/** Đối tượng đã nối API đọc/ghi dữ liệu Custom Field (có kiểm tra phạm vi). Các đối tượng khác: thiết kế được, chưa nhập liệu được. */
export const DATA_ENABLED_ENTITIES = ['pr', 'task'] as const;

// ============================================================ CUSTOM_FIELD_SET
export const FIELD_TYPES = [
  'TEXT', 'LONG_TEXT', 'NUMBER', 'CURRENCY', 'PERCENTAGE', 'DATE', 'DATETIME', 'DROPDOWN', 'MULTI_SELECT', 'CHECKBOX', 'RADIO',
  'ATTACHMENT', 'LOOKUP', 'CALCULATED', 'FORMULA', 'DYNAMIC_TABLE',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
const OPTION_TYPES = new Set(['DROPDOWN', 'MULTI_SELECT', 'RADIO']);
const COMPUTED_TYPES = new Set(['CALCULATED', 'FORMULA']);
const TABLE_COLUMN_TYPES = new Set(['TEXT', 'NUMBER', 'CURRENCY', 'PERCENTAGE', 'DATE', 'CHECKBOX', 'DROPDOWN']);
/** Mẫu kiểm tra định dạng dựng sẵn. Không nhận regex tuỳ ý từ người dùng (tránh ReDoS). */
export const VALIDATION_PRESETS: Record<string, RegExp> = {
  EMAIL: /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,24}$/,
  PHONE_VN: /^(\+84|0)\d{9,10}$/,
  TAX_CODE_VN: /^\d{10}(-\d{3})?$/,
  CODE: /^[A-Z0-9][A-Z0-9_.-]{0,49}$/,
};
export const LOOKUP_TARGETS = ['user', 'vendor', 'department', 'project', 'category', 'contract', 'pr'] as const;
const KEY_RE = /^[a-z][a-z0-9_]{1,49}$/;
const PERM_CODES = new Set(PERMISSIONS.map((p) => p.code));

export interface FieldOption { value: string; label_vi: string; label_en?: string; active?: boolean }
export interface FieldDef {
  key: string; label_vi: string; label_en?: string; type: FieldType;
  required?: boolean; default?: unknown; help_vi?: string; help_en?: string;
  options?: FieldOption[];
  validation?: { min?: number | string; max?: number | string; min_length?: number; max_length?: number; preset?: string; max_files?: number };
  formula?: string; visible_if?: string; required_if?: string; read_only?: boolean;
  view_permission?: string; edit_permission?: string;
  order?: number; group?: string;
  /** Bố cục form: full (cả hàng, mặc định) hoặc half (nửa hàng trên màn hình rộng). */
  width?: 'full' | 'half';
  searchable?: boolean; filterable?: boolean; reportable?: boolean; exportable?: boolean; api_visible?: boolean;
  lookup?: { target: string };
  columns?: FieldDef[];
  deprecated?: boolean;
}
/** Nhóm trường trên form (thứ tự theo mảng). */
export interface FieldGroup { key: string; label_vi: string; label_en?: string; collapsed?: boolean }
export interface FieldSetPayload { entity: string; fields: FieldDef[]; groups?: FieldGroup[] }
export const FIELD_WIDTHS = ['full', 'half'] as const;

function validateField(f: any, path: string, issues: ValidationIssue[], inTable = false) {
  if (!isObj(f)) { issues.push(err(path, 'Trường phải là object')); return; }
  if (typeof f.key !== 'string' || !KEY_RE.test(f.key)) issues.push(err(`${path}.key`, 'Mã trường: chữ thường, số, gạch dưới; 2-50 ký tự; bắt đầu bằng chữ'));
  if (typeof f.label_vi !== 'string' || !f.label_vi.trim() || f.label_vi.length > 150) issues.push(err(`${path}.label_vi`, 'Cần nhãn tiếng Việt (tối đa 150 ký tự)'));
  if (f.label_en !== undefined && (typeof f.label_en !== 'string' || f.label_en.length > 150)) issues.push(err(`${path}.label_en`, 'Nhãn tiếng Anh tối đa 150 ký tự'));
  if (!FIELD_TYPES.includes(f.type)) { issues.push(err(`${path}.type`, `Loại trường không hỗ trợ: ${f.type}`)); return; }
  if (inTable && !TABLE_COLUMN_TYPES.has(f.type)) issues.push(err(`${path}.type`, `Cột của Dynamic Table chỉ nhận ${[...TABLE_COLUMN_TYPES].join(', ')}`));
  if (OPTION_TYPES.has(f.type) || (inTable && f.type === 'DROPDOWN')) {
    if (!Array.isArray(f.options) || f.options.length === 0) issues.push(err(`${path}.options`, 'Cần ít nhất 1 lựa chọn'));
    else {
      const seen = new Set<string>();
      f.options.forEach((o: any, j: number) => {
        if (!isObj(o) || typeof o.value !== 'string' || !o.value || o.value.length > 100) issues.push(err(`${path}.options[${j}]`, 'Giá trị lựa chọn không hợp lệ'));
        else if (seen.has(o.value)) issues.push(err(`${path}.options[${j}]`, `Trùng giá trị lựa chọn ${o.value}`));
        else seen.add(o.value);
        if (isObj(o) && (typeof o.label_vi !== 'string' || !o.label_vi)) issues.push(err(`${path}.options[${j}].label_vi`, 'Cần nhãn tiếng Việt'));
      });
      if (f.options.length > 500) issues.push(err(`${path}.options`, 'Tối đa 500 lựa chọn'));
    }
  }
  if (COMPUTED_TYPES.has(f.type)) {
    if (typeof f.formula !== 'string' || !f.formula.trim()) issues.push(err(`${path}.formula`, 'Trường tính toán cần công thức'));
    if (f.required) issues.push(warn(`${path}.required`, 'Trường tính toán không cần bắt buộc nhập (bỏ qua)'));
  } else if (f.formula !== undefined) issues.push(err(`${path}.formula`, 'Chỉ trường CALCULATED/FORMULA mới có công thức'));
  if (f.type === 'LOOKUP' && (!isObj(f.lookup) || !LOOKUP_TARGETS.includes(f.lookup.target))) issues.push(err(`${path}.lookup.target`, `Đối tượng tra cứu phải thuộc ${LOOKUP_TARGETS.join(', ')}`));
  if (f.type === 'DYNAMIC_TABLE') {
    if (inTable) issues.push(err(path, 'Không lồng Dynamic Table trong Dynamic Table'));
    else if (!Array.isArray(f.columns) || !f.columns.length || f.columns.length > 30) issues.push(err(`${path}.columns`, 'Dynamic Table cần 1-30 cột'));
    else {
      const keys = new Set<string>();
      f.columns.forEach((c: any, j: number) => {
        validateField(c, `${path}.columns[${j}]`, issues, true);
        if (isObj(c) && keys.has(c.key)) issues.push(err(`${path}.columns[${j}].key`, `Trùng mã cột ${c.key}`));
        if (isObj(c)) keys.add(c.key);
      });
    }
  }
  const v = f.validation;
  if (v !== undefined) {
    if (!isObj(v)) issues.push(err(`${path}.validation`, 'validation phải là object'));
    else {
      if (v.preset !== undefined && !(v.preset in VALIDATION_PRESETS)) issues.push(err(`${path}.validation.preset`, `Mẫu định dạng hỗ trợ: ${Object.keys(VALIDATION_PRESETS).join(', ')}`));
      if ('pattern' in v || 'regex' in v) issues.push(err(`${path}.validation`, 'Không hỗ trợ biểu thức chính quy tuỳ ý; dùng preset'));
      if (v.min !== undefined && v.max !== undefined && Number(v.min) > Number(v.max)) issues.push(err(`${path}.validation`, 'min lớn hơn max'));
      if (v.min_length !== undefined && v.max_length !== undefined && v.min_length > v.max_length) issues.push(err(`${path}.validation`, 'min_length lớn hơn max_length'));
    }
  }
  for (const perm of ['view_permission', 'edit_permission'] as const) {
    if (f[perm] !== undefined && !PERM_CODES.has(f[perm])) issues.push(err(`${path}.${perm}`, `Quyền không tồn tại: ${f[perm]}`));
  }
  if (f.width !== undefined && !(FIELD_WIDTHS as readonly string[]).includes(f.width)) issues.push(err(`${path}.width`, `Độ rộng hỗ trợ: ${FIELD_WIDTHS.join(', ')}`));
  if (f.group !== undefined && (typeof f.group !== 'string' || !f.group || f.group.length > 50)) issues.push(err(`${path}.group`, 'Mã nhóm tối đa 50 ký tự'));
}

function validateGroups(groups: unknown, issues: ValidationIssue[]): Set<string> | null {
  if (groups === undefined) return null;
  const keys = new Set<string>();
  if (!Array.isArray(groups)) { issues.push(err('groups', 'groups phải là danh sách')); return keys; }
  if (groups.length > 30) issues.push(err('groups', 'Tối đa 30 nhóm'));
  groups.forEach((g: any, i: number) => {
    if (!isObj(g) || typeof g.key !== 'string' || !KEY_RE.test(g.key)) { issues.push(err(`groups[${i}].key`, 'Mã nhóm: chữ thường, số, gạch dưới; 2-50 ký tự; bắt đầu bằng chữ')); return; }
    if (keys.has(g.key)) issues.push(err(`groups[${i}].key`, `Trùng mã nhóm ${g.key}`));
    keys.add(g.key);
    if (typeof g.label_vi !== 'string' || !g.label_vi.trim() || g.label_vi.length > 150) issues.push(err(`groups[${i}].label_vi`, 'Cần nhãn nhóm tiếng Việt (tối đa 150 ký tự)'));
    if (g.label_en !== undefined && (typeof g.label_en !== 'string' || g.label_en.length > 150)) issues.push(err(`groups[${i}].label_en`, 'Nhãn tiếng Anh tối đa 150 ký tự'));
    if (g.collapsed !== undefined && typeof g.collapsed !== 'boolean') issues.push(err(`groups[${i}].collapsed`, 'collapsed phải là true/false'));
  });
  return keys;
}

/** Sắp xếp topo các trường tính toán; phát hiện vòng lặp công thức. */
export function formulaOrder(fields: FieldDef[]): { order: string[]; cycle: string[] | null } {
  const computed = new Map(fields.filter((f) => COMPUTED_TYPES.has(f.type) && f.formula).map((f) => [f.key, f]));
  const deps = new Map<string, string[]>();
  for (const [k, f] of computed) {
    const r = checkExpression(f.formula!);
    deps.set(k, r.refs.map((x) => (x.startsWith('cf.') ? x.slice(3) : x)).filter((x) => computed.has(x)));
  }
  const order: string[] = []; const state = new Map<string, 1 | 2>(); const stack: string[] = [];
  let cycle: string[] | null = null;
  const visit = (k: string) => {
    if (cycle) return;
    if (state.get(k) === 2) return;
    if (state.get(k) === 1) { cycle = [...stack.slice(stack.indexOf(k)), k]; return; }
    state.set(k, 1); stack.push(k);
    for (const d of deps.get(k) ?? []) visit(d);
    stack.pop(); state.set(k, 2); order.push(k);
  };
  for (const k of computed.keys()) visit(k);
  return { order, cycle };
}

export function validateFieldSet(payload: any): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isObj(payload)) return done([err('', 'Cấu hình phải là object')]);
  const ent = ENTITIES[payload.entity];
  if (!ent) issues.push(err('entity', `Đối tượng không hỗ trợ: ${payload.entity}`));
  if (!Array.isArray(payload.fields)) return done([...issues, err('fields', 'Cần danh sách trường')]);
  if (payload.fields.length > 200) issues.push(err('fields', 'Tối đa 200 trường cho một đối tượng'));
  const groupKeys = validateGroups(payload.groups, issues);
  const keys = new Set<string>();
  payload.fields.forEach((f: any, i: number) => {
    validateField(f, `fields[${i}]`, issues);
    if (groupKeys && isObj(f) && typeof f.group === 'string' && !groupKeys.has(f.group)) issues.push(err(`fields[${i}].group`, `Nhóm chưa khai báo trong groups: ${f.group}`));
    if (isObj(f) && typeof f.key === 'string') {
      if (keys.has(f.key)) issues.push(err(`fields[${i}].key`, `Trùng mã trường ${f.key}`));
      if (ent?.base.includes(f.key)) issues.push(err(`fields[${i}].key`, `Mã trường trùng trường gốc của ${ent.label}: ${f.key}`));
      keys.add(f.key);
    }
  });
  if (issues.some((i) => i.level === 'error')) return done(issues);
  const fields = payload.fields as FieldDef[];
  // tham chiếu trong công thức / điều kiện: cf.<key> (custom field) hoặc rec.<trường gốc> hoặc tên trường custom trực tiếp
  const active = new Set(fields.filter((f) => !f.deprecated).map((f) => f.key));
  const allow = (n: string) => {
    if (n.startsWith('cf.')) return active.has(n.slice(3));
    if (n.startsWith('rec.')) return !!ent?.base.includes(n.slice(4));
    return active.has(n);
  };
  fields.forEach((f, i) => {
    for (const prop of ['formula', 'visible_if', 'required_if'] as const) {
      if (typeof f[prop] === 'string') {
        const r = checkExpression(f[prop]!, allow);
        r.errors.forEach((m) => issues.push(err(`fields[${i}].${prop}`, m)));
        if (r.refs.some((x) => x === f.key || x === `cf.${f.key}`)) issues.push(err(`fields[${i}].${prop}`, 'Trường không được tham chiếu chính nó'));
      }
    }
  });
  const { cycle } = formulaOrder(fields);
  if (cycle) issues.push(err('fields', `Công thức tham chiếu vòng: ${cycle.join(' › ')}`));
  if (fields.some((f) => f.view_permission && !f.edit_permission && !f.read_only && !COMPUTED_TYPES.has(f.type))) {
    issues.push(warn('fields', 'Có trường giới hạn quyền xem nhưng không giới hạn quyền sửa'));
  }
  return done(issues);
}

// ---------- Kiểm tra & tính dữ liệu bản ghi theo bộ trường đã Publish ----------
export interface RecordCheck { data: Record<string, unknown>; errors: { field: string; message: string }[] }

function checkScalar(f: FieldDef, v: unknown): string | null {
  const val = f.validation ?? {};
  switch (f.type) {
    case 'TEXT': case 'LONG_TEXT': {
      if (typeof v !== 'string') return 'Cần chuỗi ký tự';
      const max = val.max_length ?? (f.type === 'TEXT' ? 500 : 10000);
      if (v.length > max) return `Tối đa ${max} ký tự`;
      if (val.min_length && v.length < val.min_length) return `Tối thiểu ${val.min_length} ký tự`;
      if (val.preset && !VALIDATION_PRESETS[val.preset]!.test(v)) return `Sai định dạng ${val.preset}`;
      return null;
    }
    case 'NUMBER': case 'CURRENCY': case 'PERCENTAGE': {
      const s = typeof v === 'number' ? String(v) : v;
      if (typeof s !== 'string' || !/^-?\d{1,18}(\.\d{1,6})?$/.test(s)) return 'Cần số (tối đa 18 chữ số nguyên, 6 chữ số lẻ)';
      if (f.type === 'CURRENCY' && /\.\d{3,}$/.test(s)) return 'Tiền tối đa 2 chữ số lẻ';
      const n = Number(s);
      if (val.min !== undefined && n < Number(val.min)) return `Không nhỏ hơn ${val.min}`;
      if (val.max !== undefined && n > Number(val.max)) return `Không lớn hơn ${val.max}`;
      if (f.type === 'PERCENTAGE' && (n < 0 || n > 100) && val.max === undefined) return 'Phần trăm trong khoảng 0-100';
      return null;
    }
    case 'DATE': return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? null : 'Cần ngày YYYY-MM-DD';
    case 'DATETIME': return typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v) ? null : 'Cần ngày giờ ISO 8601';
    case 'CHECKBOX': return typeof v === 'boolean' ? null : 'Cần true/false';
    case 'DROPDOWN': case 'RADIO': return typeof v === 'string' && (f.options ?? []).some((o) => o.value === v && o.active !== false) ? null : 'Giá trị không thuộc danh sách lựa chọn';
    case 'MULTI_SELECT': return Array.isArray(v) && v.length <= 100 && v.every((x) => (f.options ?? []).some((o) => o.value === x && o.active !== false)) && new Set(v).size === v.length ? null : 'Giá trị không thuộc danh sách lựa chọn';
    case 'LOOKUP': return typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? null : 'Cần mã định danh (uuid) của bản ghi tra cứu';
    case 'ATTACHMENT': {
      if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x))) return 'Cần danh sách mã tài liệu (uuid) trong Kho tài liệu';
      if (v.length > (val.max_files ?? 10)) return `Tối đa ${val.max_files ?? 10} tệp`;
      return null;
    }
    default: return null;
  }
}

/**
 * Kiểm tra dữ liệu nhập theo bộ trường và tính lại trường CALCULATED/FORMULA phía server (client không ghi đè được).
 * `rec` là trường gốc của bản ghi (dùng trong công thức qua rec.<tên>).
 */
export function checkRecordData(set: FieldSetPayload, input: Record<string, unknown>, rec: Record<string, unknown> = {}, opts: { today?: string } = {}): RecordCheck {
  const errors: RecordCheck['errors'] = [];
  const out: Record<string, unknown> = {};
  const byKey = new Map(set.fields.map((f) => [f.key, f]));
  for (const k of Object.keys(input)) {
    const f = byKey.get(k);
    if (!f) errors.push({ field: k, message: 'Trường không tồn tại trong cấu hình đang hiệu lực' });
    else if (f.deprecated && input[k] !== undefined) errors.push({ field: k, message: 'Trường đã ngừng sử dụng, không nhận dữ liệu mới' });
    else if (COMPUTED_TYPES.has(f.type)) { /* bỏ qua: server tự tính */ }
  }
  const ctxBase = () => ({ ...out, cf: out, rec });
  for (const f of set.fields) {
    if (COMPUTED_TYPES.has(f.type) || f.deprecated) continue;
    let v = input[f.key];
    if ((v === undefined || v === null || v === '') && f.default !== undefined) v = f.default;
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) { out[f.key] = null; continue; }
    if (f.type === 'DYNAMIC_TABLE') {
      if (!Array.isArray(v) || v.length > 500) { errors.push({ field: f.key, message: 'Cần danh sách dòng (tối đa 500)' }); continue; }
      const rows: Record<string, unknown>[] = [];
      v.forEach((row: any, i: number) => {
        if (!isObj(row)) { errors.push({ field: `${f.key}[${i}]`, message: 'Dòng phải là object' }); return; }
        const clean: Record<string, unknown> = {};
        for (const c of f.columns ?? []) {
          const cv = row[c.key];
          if (cv === undefined || cv === null || cv === '') { if (c.required) errors.push({ field: `${f.key}[${i}].${c.key}`, message: 'Bắt buộc nhập' }); clean[c.key] = null; continue; }
          const m = checkScalar(c, cv); if (m) errors.push({ field: `${f.key}[${i}].${c.key}`, message: m }); else clean[c.key] = cv;
        }
        for (const extra of Object.keys(row)) if (!(f.columns ?? []).some((c) => c.key === extra)) errors.push({ field: `${f.key}[${i}].${extra}`, message: 'Cột không tồn tại' });
        rows.push(clean);
      });
      out[f.key] = rows; continue;
    }
    const m = checkScalar(f, v);
    if (m) errors.push({ field: f.key, message: m }); else out[f.key] = typeof v === 'number' ? String(v) : v;
  }
  // trường tính toán theo thứ tự phụ thuộc
  const { order } = formulaOrder(set.fields);
  for (const k of order) {
    const f = byKey.get(k)!;
    if (f.deprecated) continue;
    try { out[k] = evalExpr(f.formula!, ctxBase(), opts); } catch (e) {
      out[k] = null;
      errors.push({ field: k, message: `Không tính được công thức: ${e instanceof ExprError ? e.message : 'lỗi'}` });
    }
  }
  // bắt buộc nhập / hiển thị có điều kiện
  for (const f of set.fields) {
    if (f.deprecated || COMPUTED_TYPES.has(f.type)) continue;
    let visible = true;
    if (f.visible_if) { try { visible = evalCondition(f.visible_if, ctxBase(), opts); } catch { visible = true; } }
    if (!visible) { out[f.key] = null; continue; } // trường ẩn không lưu giá trị
    let required = !!f.required;
    if (f.required_if) { try { required = evalCondition(f.required_if, ctxBase(), opts); } catch { /* giữ mặc định */ } }
    const v = out[f.key];
    if (required && (v === null || v === undefined || (Array.isArray(v) && v.length === 0))) errors.push({ field: f.key, message: 'Bắt buộc nhập' });
  }
  return { data: out, errors };
}

// ============================================================ AUTOMATION_RULE
export const AUTOMATION_ACTIONS = ['NOTIFY', 'CREATE_TASK', 'LOG'] as const;
/** Hành động thuộc thẩm quyền con người: luôn bị chặn (mục 6, 12). */
export const FORBIDDEN_ACTIONS = ['APPROVE', 'REJECT', 'PAY', 'CONFIRM_PAYMENT', 'COMMIT', 'SIGN', 'AWARD', 'PUBLISH_CONFIG', 'DELETE'];
export const AUTOMATION_EVENTS = [...EVENTS.filter((e) => e !== 'MANUAL'), 'CONFIG_PUBLISHED'] as const;

export function validateAutomation(p: any): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isObj(p)) return done([err('', 'Cấu hình phải là object')]);
  if (!isObj(p.trigger) || !(AUTOMATION_EVENTS as readonly string[]).includes(p.trigger.event)) issues.push(err('trigger.event', `Sự kiện không hỗ trợ. Chọn một trong: ${AUTOMATION_EVENTS.join(', ')}`));
  if (p.condition !== undefined && p.condition !== null && p.condition !== '') {
    const r = checkExpression(String(p.condition), (n) => /^(event|vars|entity|entity_id)(\.|$)/.test(n));
    r.errors.forEach((m) => issues.push(err('condition', m)));
    if (r.refs.some((x) => !/^(event|vars|entity|entity_id)(\.|$)/.test(x))) issues.push(err('condition', 'Điều kiện chỉ dùng vars.<biến>, event, entity, entity_id'));
  }
  if (!Array.isArray(p.actions) || !p.actions.length) issues.push(err('actions', 'Cần ít nhất 1 hành động'));
  else if (p.actions.length > 10) issues.push(err('actions', 'Tối đa 10 hành động'));
  else p.actions.forEach((a: any, i: number) => {
    const path = `actions[${i}]`;
    if (!isObj(a)) { issues.push(err(path, 'Hành động phải là object')); return; }
    if (FORBIDDEN_ACTIONS.includes(String(a.type).toUpperCase())) { issues.push(err(`${path}.type`, `Hành động "${a.type}" thuộc thẩm quyền con người, không được tự động hoá`)); return; }
    if (!(AUTOMATION_ACTIONS as readonly string[]).includes(a.type)) { issues.push(err(`${path}.type`, `Hành động hỗ trợ: ${AUTOMATION_ACTIONS.join(', ')}`)); return; }
    if (a.type === 'NOTIFY' || a.type === 'CREATE_TASK') {
      const rec = a.type === 'NOTIFY' ? a.recipients : a.assignee;
      const list = a.type === 'NOTIFY' ? rec : (rec ? [rec] : []);
      if (!Array.isArray(list) || !list.length) issues.push(err(`${path}.${a.type === 'NOTIFY' ? 'recipients' : 'assignee'}`, 'Cần người nhận'));
      else list.forEach((r: any, j: number) => {
        if (!isObj(r) || !['role', 'user', 'dynamic'].includes(r.type) || typeof r.value !== 'string' || !r.value) issues.push(err(`${path}.recipients[${j}]`, 'Người nhận: {type: role|user|dynamic, value}'));
        else if (r.type === 'dynamic' && !(DYNAMIC_RECIPIENTS as readonly string[]).includes(r.value)) issues.push(err(`${path}.recipients[${j}]`, `Người nhận động hỗ trợ: ${DYNAMIC_RECIPIENTS.join(', ')}`));
      });
      if (typeof a.title !== 'string' || !a.title.trim() || a.title.length > 200) issues.push(err(`${path}.title`, 'Cần tiêu đề (tối đa 200 ký tự)'));
      if (a.body !== undefined && (typeof a.body !== 'string' || a.body.length > 2000)) issues.push(err(`${path}.body`, 'Nội dung tối đa 2000 ký tự'));
      if (a.type === 'CREATE_TASK' && a.due_in_days !== undefined && !(Number.isInteger(a.due_in_days) && a.due_in_days >= 0 && a.due_in_days <= 365)) issues.push(err(`${path}.due_in_days`, 'Số ngày 0-365'));
    }
  });
  if (p.max_attempts !== undefined && !(Number.isInteger(p.max_attempts) && p.max_attempts >= 1 && p.max_attempts <= 10)) issues.push(err('max_attempts', 'Số lần thử 1-10'));
  return done(issues);
}

/** Thay {{biến}} trong tiêu đề / nội dung bằng giá trị vars (dạng văn bản thuần, không HTML). */
export function fillText(tpl: string, vars: Record<string, unknown>): string {
  return tpl.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k: string) => String(vars[k] ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300));
}

export function dryRunAutomation(p: any, sample: { event?: string; entity?: string; entity_id?: string; vars?: Record<string, unknown> }) {
  const matchedEvent = !sample.event || sample.event === p.trigger?.event;
  let conditionMet = true; let conditionError: string | null = null;
  if (p.condition) {
    try { conditionMet = evalCondition(p.condition, { event: sample.event ?? p.trigger?.event, entity: sample.entity ?? null, entity_id: sample.entity_id ?? null, vars: sample.vars ?? {} }); }
    catch (e) { conditionMet = false; conditionError = e instanceof Error ? e.message : String(e); }
  }
  const wouldRun = matchedEvent && conditionMet;
  return {
    matched_event: matchedEvent, condition_met: conditionMet, condition_error: conditionError, would_run: wouldRun,
    actions: wouldRun ? (p.actions ?? []).map((a: any) => ({ type: a.type, title: a.title ? fillText(a.title, sample.vars ?? {}) : null, recipients: a.recipients ?? (a.assignee ? [a.assignee] : []) })) : [],
    note: 'Chạy thử (dry run): không tạo thông báo hay task thật',
  };
}

// ============================================================ WORKFLOW
export const NODE_TYPES = ['START', 'TASK', 'APPROVAL', 'CONDITION', 'PARALLEL_SPLIT', 'PARALLEL_JOIN', 'END'] as const;
export const EDGE_KINDS = ['NORMAL', 'RETURN', 'REJECT'] as const;

export interface WfNode {
  id: string; type: (typeof NODE_TYPES)[number]; name: string; milestone?: string; sla_days?: number;
  assignee?: { type: 'role' | 'user' | 'dynamic'; value: string };
  approval?: { mode: 'SEQUENTIAL' | 'PARALLEL' | 'ANY'; approvers: { type: 'role' | 'user' | 'dynamic'; value: string }[] };
  maker_checker?: boolean; auto_assign?: 'ROUND_ROBIN' | 'LEAST_WORKLOAD' | 'FIXED';
  reminder_before_days?: number; escalation?: { after_days: number; to: { type: 'role' | 'user' | 'dynamic'; value: string } };
  on_exception?: 'HOLD' | 'RETURN' | 'ESCALATE';
}
export interface WfEdge { from: string; to: string; condition?: string; kind?: (typeof EDGE_KINDS)[number]; label?: string }
export interface WorkflowPayload {
  applies_to: { entity: 'pr'; purchase_types?: string[]; package_types?: string[]; min_amount_vnd?: string; max_amount_vnd?: string };
  nodes: WfNode[]; edges: WfEdge[];
}

export function validateWorkflow(p: any): ValidationResult {
  const issues: ValidationIssue[] = [];
  if (!isObj(p)) return done([err('', 'Cấu hình phải là object')]);
  if (!isObj(p.applies_to) || p.applies_to.entity !== 'pr') issues.push(err('applies_to.entity', 'Phase A hỗ trợ quy trình cho PR/TTNS (entity = pr)'));
  for (const k of ['min_amount_vnd', 'max_amount_vnd']) {
    const v = p.applies_to?.[k];
    if (v !== undefined && !/^\d{1,18}$/.test(String(v))) issues.push(err(`applies_to.${k}`, 'Ngưỡng tiền VND phải là số nguyên không âm'));
  }
  if (p.applies_to?.min_amount_vnd !== undefined && p.applies_to?.max_amount_vnd !== undefined && BigInt(p.applies_to.min_amount_vnd) > BigInt(p.applies_to.max_amount_vnd)) issues.push(err('applies_to', 'Ngưỡng tối thiểu lớn hơn tối đa'));
  if (!Array.isArray(p.nodes) || !Array.isArray(p.edges)) return done([...issues, err('nodes', 'Cần danh sách bước (nodes) và liên kết (edges)')]);
  if (p.nodes.length > 100 || p.edges.length > 300) issues.push(err('nodes', 'Tối đa 100 bước, 300 liên kết'));
  const ids = new Map<string, WfNode>();
  p.nodes.forEach((n: any, i: number) => {
    const path = `nodes[${i}]`;
    if (!isObj(n) || typeof n.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(n.id)) { issues.push(err(`${path}.id`, 'Mã bước không hợp lệ')); return; }
    if (ids.has(n.id)) issues.push(err(`${path}.id`, `Trùng mã bước ${n.id}`));
    ids.set(n.id, n as WfNode);
    if (!(NODE_TYPES as readonly string[]).includes(n.type)) issues.push(err(`${path}.type`, `Loại bước hỗ trợ: ${NODE_TYPES.join(', ')}`));
    if (typeof n.name !== 'string' || !n.name.trim()) issues.push(err(`${path}.name`, 'Cần tên bước'));
    if (n.sla_days !== undefined && !(Number.isInteger(n.sla_days) && n.sla_days >= 0 && n.sla_days <= 365)) issues.push(err(`${path}.sla_days`, 'SLA (ngày làm việc) 0-365'));
    if (n.type === 'APPROVAL') {
      if (!isObj(n.approval) || !['SEQUENTIAL', 'PARALLEL', 'ANY'].includes(n.approval.mode) || !Array.isArray(n.approval.approvers) || !n.approval.approvers.length) issues.push(err(`${path}.approval`, 'Bước phê duyệt cần chế độ (SEQUENTIAL/PARALLEL/ANY) và người phê duyệt'));
      if (n.maker_checker === false) issues.push(warn(`${path}.maker_checker`, 'Tắt Maker-Checker ở bước phê duyệt: cần lý do được Kiểm soát nội bộ chấp thuận'));
    }
    if (n.type === 'TASK' && !n.assignee && !n.auto_assign) issues.push(warn(`${path}.assignee`, 'Bước xử lý chưa có người xử lý / quy tắc tự phân công'));
    if (n.escalation && !(Number.isInteger(n.escalation.after_days) && n.escalation.after_days > 0)) issues.push(err(`${path}.escalation.after_days`, 'Số ngày leo thang phải > 0'));
  });
  const starts = [...ids.values()].filter((n) => n.type === 'START');
  const ends = [...ids.values()].filter((n) => n.type === 'END');
  if (starts.length !== 1) issues.push(err('nodes', 'Quy trình phải có đúng 1 bước START'));
  if (!ends.length) issues.push(err('nodes', 'Quy trình phải có ít nhất 1 bước END'));
  const out = new Map<string, WfEdge[]>(); const inc = new Map<string, WfEdge[]>();
  p.edges.forEach((e: any, i: number) => {
    const path = `edges[${i}]`;
    if (!isObj(e) || !ids.has(e.from) || !ids.has(e.to)) { issues.push(err(path, `Liên kết tới bước không tồn tại (${e?.from} › ${e?.to})`)); return; }
    if (e.kind !== undefined && !(EDGE_KINDS as readonly string[]).includes(e.kind)) issues.push(err(`${path}.kind`, `Loại liên kết: ${EDGE_KINDS.join(', ')}`));
    if (e.condition) {
      const r = checkExpression(e.condition, (n) => /^(pr|cf)\.[a-z_][a-z0-9_]*$/.test(n) && (n.startsWith('cf.') || ENTITIES.pr!.base.includes(n.slice(3))));
      r.errors.forEach((m) => issues.push(err(`${path}.condition`, m)));
    }
    if (ids.get(e.from)?.type === 'END') issues.push(err(path, 'Bước END không có liên kết đi ra'));
    if (ids.get(e.to)?.type === 'START') issues.push(err(path, 'Không liên kết quay về START'));
    if (!out.has(e.from)) out.set(e.from, []); out.get(e.from)!.push(e as WfEdge);
    if (!inc.has(e.to)) inc.set(e.to, []); inc.get(e.to)!.push(e as WfEdge);
  });
  if (issues.some((i) => i.level === 'error')) return done(issues);
  for (const n of ids.values()) {
    const o = (out.get(n.id) ?? []).filter((e) => (e.kind ?? 'NORMAL') === 'NORMAL');
    if (n.type !== 'END' && !o.length) issues.push(err(`node:${n.id}`, `Bước "${n.name}" không có bước tiếp theo (ngõ cụt)`));
    if (n.type === 'CONDITION') {
      if (o.length < 2) issues.push(err(`node:${n.id}`, 'Bước điều kiện cần ít nhất 2 nhánh'));
      const defaults = o.filter((e) => !e.condition);
      if (defaults.length !== 1) issues.push(err(`node:${n.id}`, 'Bước điều kiện cần đúng 1 nhánh mặc định (không điều kiện) để tránh kẹt hồ sơ'));
    } else if (n.type !== 'PARALLEL_SPLIT' && o.length > 1) issues.push(err(`node:${n.id}`, 'Chỉ bước CONDITION hoặc PARALLEL_SPLIT mới có nhiều nhánh đi'));
    if (n.type === 'PARALLEL_SPLIT' && o.length < 2) issues.push(err(`node:${n.id}`, 'Tách song song cần ít nhất 2 nhánh'));
    if (n.type === 'PARALLEL_JOIN' && (inc.get(n.id) ?? []).filter((e) => (e.kind ?? 'NORMAL') === 'NORMAL').length < 2) issues.push(err(`node:${n.id}`, 'Hợp nhánh song song cần ít nhất 2 nhánh vào'));
    if (n.type !== 'START' && !(inc.get(n.id) ?? []).length) issues.push(err(`node:${n.id}`, `Bước "${n.name}" không có đường vào`));
    if ((out.get(n.id) ?? []).some((e) => e.kind === 'RETURN' || e.kind === 'REJECT') && !['APPROVAL', 'TASK'].includes(n.type)) issues.push(err(`node:${n.id}`, 'Chỉ bước xử lý / phê duyệt mới có Trả lại / Từ chối'));
  }
  // reachability: START -> mọi bước; mọi bước -> END (chống deadlock)
  const reach = (from: string[], adj: (id: string) => string[]) => {
    const seen = new Set(from); const q = [...from];
    while (q.length) for (const nx of adj(q.shift()!)) if (!seen.has(nx)) { seen.add(nx); q.push(nx); }
    return seen;
  };
  if (starts.length === 1) {
    const fwd = reach([starts[0]!.id], (id) => (out.get(id) ?? []).filter((e) => (e.kind ?? 'NORMAL') === 'NORMAL').map((e) => e.to));
    for (const n of ids.values()) if (!fwd.has(n.id)) issues.push(err(`node:${n.id}`, `Bước "${n.name}" không đi tới được từ START`));
  }
  const back = reach(ends.map((e) => e.id), (id) => (inc.get(id) ?? []).filter((e) => (e.kind ?? 'NORMAL') === 'NORMAL').map((e) => e.from));
  for (const n of ids.values()) if (!back.has(n.id)) issues.push(err(`node:${n.id}`, `Từ bước "${n.name}" không thể kết thúc quy trình (deadlock)`));
  // vòng lặp trên liên kết NORMAL (trả lại phải dùng kind = RETURN)
  const color = new Map<string, number>(); let loop: string | null = null;
  const dfs = (id: string) => {
    color.set(id, 1);
    for (const e of (out.get(id) ?? []).filter((x) => (x.kind ?? 'NORMAL') === 'NORMAL')) {
      if (color.get(e.to) === 1) { loop = `${id} › ${e.to}`; return; }
      if (!color.get(e.to)) dfs(e.to);
      if (loop) return;
    }
    color.set(id, 2);
  };
  if (starts.length === 1) dfs(starts[0]!.id);
  if (loop) issues.push(err('edges', `Vòng lặp vô hạn trên luồng chính (${loop}). Dùng liên kết RETURN cho Trả lại / Bổ sung`));
  return done(issues);
}

/** Mô phỏng quy trình với dữ liệu mẫu: đi theo nhánh điều kiện, cộng SLA. Nhánh song song tính theo nhánh dài nhất. */
export function simulateWorkflow(p: WorkflowPayload, sample: { pr?: Record<string, unknown>; cf?: Record<string, unknown> }) {
  const byId = new Map(p.nodes.map((n) => [n.id, n]));
  const out = (id: string) => p.edges.filter((e) => e.from === id && (e.kind ?? 'NORMAL') === 'NORMAL');
  const ctx: Context = { pr: sample.pr ?? {}, cf: sample.cf ?? {} };
  const path: { id: string; name: string; type: string; sla_days: number; branch?: string }[] = [];
  let guard = 0;
  const walk = (id: string, stopAt?: string): number => {
    let total = 0; let cur: string | undefined = id;
    while (cur && cur !== stopAt) {
      if (++guard > 500) throw new ExprError('SIMULATION_LIMIT', 'Mô phỏng vượt giới hạn bước');
      const n: WfNode = byId.get(cur)!;
      const step: (typeof path)[number] = { id: n.id, name: n.name, type: n.type, sla_days: n.sla_days ?? 0 };
      path.push(step);
      total += n.sla_days ?? 0;
      if (n.type === 'END') return total;
      const edges = out(cur);
      if (n.type === 'CONDITION') {
        const hit = edges.find((e) => e.condition && evalCondition(e.condition, ctx)) ?? edges.find((e) => !e.condition);
        step.branch = hit?.label ?? hit?.condition ?? 'mặc định';
        cur = hit?.to;
      } else if (n.type === 'PARALLEL_SPLIT') {
        // tìm bước JOIN chung gần nhất, tính nhánh dài nhất
        const join = p.nodes.find((x) => x.type === 'PARALLEL_JOIN' && edges.every((e) => reaches(e.to, x.id)));
        const lens = edges.map((e) => walk(e.to, join?.id));
        total += Math.max(0, ...lens);
        cur = join?.id;
      } else cur = edges[0]?.to;
    }
    return total;
  };
  const reaches = (from: string, target: string) => {
    const seen = new Set([from]); const q = [from];
    while (q.length) { const x = q.shift()!; if (x === target) return true; for (const e of out(x)) if (!seen.has(e.to)) { seen.add(e.to); q.push(e.to); } }
    return false;
  };
  const start = p.nodes.find((n) => n.type === 'START')!;
  const total = walk(start.id);
  return { path, total_sla_days: total, reached_end: path[path.length - 1]?.type === 'END' };
}

/** Quy trình có áp dụng cho PR với loại / giá trị này không. */
export function workflowApplies(p: WorkflowPayload, pr: { pr_type?: string; package_type?: string | null; budget_amount_vnd?: string | number }): boolean {
  const a = p.applies_to;
  if (a.purchase_types?.length && !a.purchase_types.includes(String(pr.pr_type))) return false;
  if (a.package_types?.length && !a.package_types.includes(String(pr.package_type ?? ''))) return false;
  const amt = BigInt(String(pr.budget_amount_vnd ?? '0').split('.')[0]!);
  if (a.min_amount_vnd !== undefined && amt < BigInt(a.min_amount_vnd)) return false;
  if (a.max_amount_vnd !== undefined && amt > BigInt(a.max_amount_vnd)) return false;
  return true;
}

// ============================================================ Dispatcher
export function validatePayload(kind: ConfigKind, payload: unknown): ValidationResult {
  switch (kind) {
    case 'CUSTOM_FIELD_SET': return validateFieldSet(payload);
    case 'AUTOMATION_RULE': return validateAutomation(payload);
    case 'WORKFLOW': return validateWorkflow(payload);
    case 'FINANCE_POLICY': return validateFinancePolicy(payload);
    case 'DOCUMENT_TEMPLATE': return validateDocumentTemplate(payload);
    case 'VENDOR_SCORECARD': return validateVendorScorecard(payload);
  }
}

export function testPayload(kind: ConfigKind, payload: any, sample: any) {
  switch (kind) {
    case 'CUSTOM_FIELD_SET': return checkRecordData(payload, sample?.data ?? {}, sample?.rec ?? {}, { today: sample?.today });
    case 'AUTOMATION_RULE': return dryRunAutomation(payload, sample ?? {});
    case 'WORKFLOW': return simulateWorkflow(payload, sample ?? {});
    case 'FINANCE_POLICY': return { policy: payload, applies: 'GET /rfqs/savings, GET /rfqs/:id/savings' };
    case 'DOCUMENT_TEMPLATE': return previewTemplate(payload, sample ?? {});
    case 'VENDOR_SCORECARD': {
      // Chạy thử: chấm mọi tiêu chí theo điểm mẫu (mặc định 4) và trả tổng thang 100.
      const scores = (payload?.criteria ?? []).map((c: any) => ({ code: c.code, weight: c.weight, score: Number(sample?.scores?.[c.code] ?? 4) }));
      return { scores, total_score: weightedTotal(scores), applies: 'POST /vendors/:id/scorecards' };
    }
  }
}

/** Xem trước form theo bộ quyền của một vai trò: trường nào hiện, trường nào sửa được. Không đọc dữ liệu nghiệp vụ.
 *  Với đối tượng có nhập dữ liệu (PR, Task): cần quyền đọc hồ sơ (`<entity>.read`) mới thấy, quyền cập nhật (`<entity>.update`)
 *  mới sửa được, giống kiểm tra của API custom-data. Phạm vi (own / team / all) quyết định hồ sơ nào, nên trả kèm để hiển thị. */
export function previewForm(payload: FieldSetPayload, perms: Record<string, unknown>) {
  const has = (perm?: string) => !perm || perm in perms;
  const dataEnabled = (DATA_ENABLED_ENTITIES as readonly string[]).includes(payload.entity);
  const record = dataEnabled
    ? { read: `${payload.entity}.read` in perms, update: `${payload.entity}.update` in perms, read_scope: perms[`${payload.entity}.read`] ?? null, update_scope: perms[`${payload.entity}.update`] ?? null }
    : null;
  const fields = payload.fields
    .filter((f) => !f.deprecated)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((f) => {
      const visible = (!record || record.read) && has(f.view_permission);
      const editable = visible && (!record || record.update) && !f.read_only && !COMPUTED_TYPES.has(f.type) && has(f.edit_permission);
      return { ...f, visible, editable };
    });
  return { entity: payload.entity, groups: payload.groups ?? [], record_access: record, fields };
}
