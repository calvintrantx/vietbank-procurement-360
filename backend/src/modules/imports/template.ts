import type { DbClient } from '../../db/pool.js';
import { SqlParams, type Principal } from '../../core/rbac/policy.js';
import { colName, STYLE, writeXlsx, type CellInput, type SheetSpec } from '../../core/xlsx.js';
import { BUDGET_JOINS, BUDGET_SELECT, budgetScopeCond, committedByBudget, withBudgetFigures } from '../budgets/service.js';
import { SHEETS, TEMPLATE_VERSION } from './extract.js';
import { LINE_FIELDS, PACKAGE_FIELDS, PAYMENT_FIELDS, type FieldDef } from './fields.js';

/**
 * File mẫu Vietbank_Annual_Procurement_Planning_Template.xlsx (REQ-MN-009), 8 sheet:
 * Instructions, Organization, Procurement Packages, Package Line Items, Payment Plan, Budget Allocation, Reference Data, Summary.
 * Dropdown / Data Validation theo danh mục hiện hành, cột bắt buộc tô vàng, dòng 2 (ẩn) là mã trường để Import chuẩn,
 * công thức tự tính Thành tiền và Tổng hợp. Có thể lọc theo đơn vị (Organization chỉ chứa đơn vị đó) hoặc mảng mua sắm.
 */

const DATA_ROWS = 1000; // dòng 3..1002
const FIRST = 3;
const LAST = FIRST + DATA_ROWS - 1;

const q = (sheet: string) => `'${sheet}'`;
const header = (fields: FieldDef[], lang: 'vi' | 'en'): CellInput[] =>
  fields.map((f) => ({ v: `${lang === 'vi' ? f.vi : f.en}${f.required ? ' *' : ''}`, s: f.required ? STYLE.required : STYLE.header }));
const keys = (fields: FieldDef[]): CellInput[] => fields.map((f) => f.key);
const col = (fields: FieldDef[], key: string) => colName(fields.findIndex((f) => f.key === key));
const range = (c: string) => `${c}${FIRST}:${c}${LAST}`;

export interface TemplateOptions { year: number; departmentId?: string | null; categoryId?: string | null; lang: 'vi' | 'en' }

export async function buildTemplate(c: DbClient, p: Principal, o: TemplateOptions): Promise<Buffer> {
  const vi = o.lang === 'vi';
  const depts = (await c.query(
    `SELECT d.code, d.name_vi, d.name_en, d.unit_type, pd.code AS parent_code FROM departments d LEFT JOIN departments pd ON pd.id = d.parent_id
      WHERE d.is_active ${o.departmentId ? 'AND d.id = $1' : ''} ORDER BY d.sort_order, d.code`, o.departmentId ? [o.departmentId] : [])).rows;
  const cats = (await c.query(
    `SELECT code, name_vi, name_en FROM categories WHERE is_active ${o.categoryId ? 'AND (id = $1 OR parent_id = $1)' : ''} ORDER BY sort_order, code`,
    o.categoryId ? [o.categoryId] : [])).rows;
  const ptypes = (await c.query('SELECT code, name_vi, name_en FROM purchase_types WHERE is_active ORDER BY sort_order, code')).rows;
  const curs = (await c.query('SELECT code, rate_to_vnd FROM currencies WHERE is_active ORDER BY is_base DESC, code')).rows;
  const params = new SqlParams();
  const where = ['b.deleted_at IS NULL', `b.fiscal_year = ${params.add(o.year)}`, `b.status <> 'CLOSED'`, budgetScopeCond(p, 'plan.read', 'b', params)];
  if (o.departmentId) { const d = params.add(o.departmentId); where.push(`(b.owner_department_id = ${d} OR b.beneficiary_department_id = ${d})`); }
  const brows = (await c.query(`SELECT ${BUDGET_SELECT} ${BUDGET_JOINS} WHERE ${where.join(' AND ')} ORDER BY b.code`, params.values)).rows;
  const budgets = withBudgetFigures(brows, await committedByBudget(c, brows.map((b) => b.id)));

  const T = (a: string, b: string) => (vi ? a : b);
  const instructions: SheetSpec = {
    name: SHEETS.instructions, widths: [28, 110],
    rows: [
      [{ v: T('MẪU ĐĂNG KÝ KẾ HOẠCH MUA SẮM NĂM', 'ANNUAL PROCUREMENT PLANNING TEMPLATE'), s: STYLE.bold }],
      ['Template version', TEMPLATE_VERSION],
      [T('Năm kế hoạch', 'Fiscal year'), o.year],
      [T('Đơn vị', 'Unit'), o.departmentId && depts[0] ? `${depts[0].code} · ${vi ? depts[0].name_vi : depts[0].name_en}` : T('Tất cả', 'All')],
      [],
      [{ v: T('Cách điền', 'How to fill in'), s: STYLE.bold }],
      ['1', T(`Sheet "${SHEETS.packages}": mỗi dòng một gói mua sắm. "Mã gói (tham chiếu)" do đơn vị tự đặt, duy nhất trong file (ví dụ IT-01).`,
        `Sheet "${SHEETS.packages}": one row per package. "Package ref" is your own key, unique in the file (e.g. IT-01).`)],
      ['2', T(`Sheet "${SHEETS.lines}": chi tiết hạng mục (BOM/BOQ) của từng gói, ghi đúng Mã gói (tham chiếu). Có thể để trống và bổ sung sau.`,
        `Sheet "${SHEETS.lines}": line items (BOM/BOQ) per package, using the same Package ref. Optional, can be added later.`)],
      ['3', T(`Sheet "${SHEETS.payments}": kế hoạch thanh toán theo tháng (YYYY-MM), số tiền VND.`, `Sheet "${SHEETS.payments}": monthly payment plan (YYYY-MM), amounts in VND.`)],
      ['4', T('Cột tô vàng và có dấu * là bắt buộc. Chọn giá trị từ danh sách thả xuống khi có.', 'Yellow columns marked * are mandatory. Pick values from the dropdowns where available.')],
      ['5', T('Không đổi tên sheet, không xoá dòng 1-2 (dòng 2 ẩn chứa mã trường dùng cho Import chuẩn).', 'Do not rename sheets or delete rows 1-2 (hidden row 2 holds the field codes used by the standard import).')],
      ['6', T('Số tiền ghi số, không ghi chữ; ngày theo dd/mm/yyyy hoặc yyyy-mm-dd.', 'Enter amounts as numbers; dates as dd/mm/yyyy or yyyy-mm-dd.')],
      [],
      [{ v: T('Quy tắc ngân sách', 'Budget rules'), s: STYLE.bold }],
      ['A', T('Ngân sách của gói là cột "Ngân sách dự kiến". Tổng thành tiền chi tiết hạng mục chỉ là ước tính chi tiết, KHÔNG cộng thêm vào ngân sách (không tính trùng).',
        'The package budget is the "Estimated budget" column. Line item totals are detailed estimates and are NOT added to the budget (no double counting).')],
      ['B', T(`"${SHEETS.budgets}" chỉ để tham khảo số còn lại của ngân sách gốc đã lập; Import không tạo hay sửa ngân sách gốc.`,
        `"${SHEETS.budgets}" is for reference only; the import never creates or changes master budgets.`)],
      ['C', T('Sau Import, các gói ở trạng thái Nháp và đi theo quy trình duyệt kế hoạch như nhập tay.', 'After import, packages are Draft and follow the normal plan approval workflow.')],
      ['D', T('Hệ thống đối chiếu tổng giá trị trước và sau Import; lệch thì không nhập gì.', 'Totals are reconciled before and after import; nothing is imported if they differ.')],
      [{ v: T('Designed by Calvin Tran', 'Designed by Calvin Tran'), s: STYLE.note }],
    ],
  };

  const organization: SheetSpec = {
    name: SHEETS.organization, widths: [16, 44, 18, 16], freezeRows: 2,
    rows: [
      [{ v: T('DANH SÁCH ĐƠN VỊ', 'ORGANIZATION UNITS'), s: STYLE.bold }],
      [{ v: T('Mã đơn vị', 'Unit code'), s: STYLE.header }, { v: T('Tên đơn vị', 'Unit name'), s: STYLE.header }, { v: T('Loại', 'Type'), s: STYLE.header }, { v: T('Đơn vị cha', 'Parent'), s: STYLE.header }],
      ...depts.map((d) => [d.code, vi ? d.name_vi : d.name_en, d.unit_type, d.parent_code]),
    ],
  };
  const orgRange = `${q(SHEETS.organization)}!$A$3:$A$${Math.max(3, depts.length + 2)}`;

  // Reference Data: A-B ngành hàng, D loại mua sắm, F tiền tệ, H CAPEX/OPEX, J trong/ngoài kế hoạch, L mức ưu tiên
  const refRows: CellInput[][] = [
    [{ v: T('DANH MỤC THAM CHIẾU', 'REFERENCE DATA'), s: STYLE.bold }],
    [{ v: T('Mã ngành hàng', 'Category code'), s: STYLE.header }, { v: T('Tên', 'Name'), s: STYLE.header }, null,
     { v: T('Loại mua sắm', 'Procurement type'), s: STYLE.header }, null, { v: T('Tiền tệ', 'Currency'), s: STYLE.header }, null,
     { v: 'CAPEX/OPEX', s: STYLE.header }, null, { v: T('Trong/Ngoài KH', 'Planned/Unplanned'), s: STYLE.header }, null, { v: T('Ưu tiên', 'Priority'), s: STYLE.header }],
  ];
  const lists = [cats.map((x) => x.code), [], ptypes.map((x) => x.code), [], curs.map((x) => x.code), [], ['CAPEX', 'OPEX'], [], ['PLANNED', 'ADDITIONAL'], [], ['low', 'normal', 'high', 'critical']];
  const height = Math.max(...lists.map((l) => l.length), 1);
  for (let i = 0; i < height; i++) {
    refRows.push([cats[i]?.code ?? null, cats[i] ? (vi ? cats[i].name_vi : cats[i].name_en) : null, null, ptypes[i]?.code ?? null, null,
      curs[i]?.code ?? null, null, lists[6][i] ?? null, null, lists[8][i] ?? null, null, lists[10][i] ?? null]);
  }
  const refRange = (c: string, n: number) => `${q(SHEETS.reference)}!$${c}$3:$${c}$${Math.max(3, n + 2)}`;
  const reference: SheetSpec = { name: SHEETS.reference, widths: [16, 36, 3, 18, 3, 10, 3, 12, 3, 16, 3, 10], freezeRows: 2, rows: refRows };

  const budgetSheet: SheetSpec = {
    name: SHEETS.budgets, widths: [18, 40, 28, 12, 18, 18, 18, 18, 18], freezeRows: 2,
    rows: [
      [{ v: T(`NGÂN SÁCH GỐC NĂM ${o.year} (THAM KHẢO, VND)`, `MASTER BUDGETS ${o.year} (REFERENCE, VND)`), s: STYLE.bold }],
      [T('Mã ngân sách', 'Budget ID'), T('Tên ngân sách', 'Budget name'), T('Đơn vị sở hữu', 'Budget owner'), T('Trạng thái', 'Status'),
        T('Ngân sách duyệt', 'Approved'), T('Dự phòng', 'Contingency'), T('Đã phân bổ', 'Allocated'), T('Đang chờ', 'Pending'), T('Còn lại', 'Available')]
        .map((v) => ({ v, s: STYLE.header })),
      ...budgets.map((b: any) => [b.code, b.name, b.owner_department_name, b.status,
        { v: Number(b.figures.approved_vnd), s: STYLE.money }, { v: Number(b.figures.contingency_vnd), s: STYLE.money },
        { v: Number(b.figures.allocated_vnd), s: STYLE.money }, { v: Number(b.figures.pending_vnd), s: STYLE.money },
        { v: Number(b.figures.available_vnd), s: STYLE.money }]),
    ],
  };
  const budgetRange = `${q(SHEETS.budgets)}!$A$3:$A$${Math.max(3, budgets.length + 2)}`;

  const P = PACKAGE_FIELDS;
  const pv = [
    { k: 'department_code', f: orgRange }, { k: 'budget_code', f: budgetRange }, { k: 'category_code', f: refRange('A', cats.length) },
    { k: 'purchase_type', f: refRange('D', ptypes.length) }, { k: 'currency', f: refRange('F', curs.length) },
    { k: 'expense_type', f: refRange('H', 2) }, { k: 'plan_type', f: refRange('J', 2) }, { k: 'priority', f: refRange('L', 4) },
  ];
  const packages: SheetSpec = {
    name: SHEETS.packages, freezeRows: 2, hiddenRows: [2],
    widths: P.map((f) => (f.key === 'name' || f.key === 'justification' || f.key === 'description' ? 40 : f.type === 'money' ? 20 : 16)),
    rows: [header(P, o.lang), keys(P)],
    validations: pv.map((x) => ({ sqref: range(col(P, x.k)), formula: x.f })),
  };

  const L = LINE_FIELDS;
  const calc = colName(L.length); // cột Thành tiền (công thức, chỉ để xem; máy chủ tự tính lại)
  const lineRows: CellInput[][] = [
    [...header(L, o.lang), { v: T('Thành tiền (tự tính)', 'Line total (calculated)'), s: STYLE.header }],
    [...keys(L), '_calc_line_total'],
  ];
  const [cq, cp, cd, cv] = ['quantity', 'unit_price', 'discount_pct', 'vat_rate'].map((k) => col(L, k));
  for (let r = FIRST; r <= Math.min(LAST, FIRST + 299); r++) {
    const row: CellInput[] = Array(L.length).fill(null);
    row.push({ f: `IF(OR(${cq}${r}="",${cp}${r}=""),"",ROUND(${cq}${r}*${cp}${r}*(100-N(${cd}${r}))/100*(100+N(${cv}${r}))/100,2))`, s: STYLE.money });
    lineRows.push(row);
  }
  const pkgRefRange = `${q(SHEETS.packages)}!$A$${FIRST}:$A$${LAST}`;
  const lines: SheetSpec = {
    name: SHEETS.lines, freezeRows: 2, hiddenRows: [2], rows: lineRows,
    widths: [...L.map((f) => (f.key === 'description' || f.key === 'specification' ? 40 : 14)), 20],
    validations: [{ sqref: range(col(L, 'package_ref')), formula: pkgRefRange }],
  };

  const Y = PAYMENT_FIELDS;
  const payments: SheetSpec = {
    name: SHEETS.payments, freezeRows: 2, hiddenRows: [2], widths: [20, 24, 24],
    rows: [header(Y, o.lang), keys(Y)],
    validations: [{ sqref: range(col(Y, 'package_ref')), formula: pkgRefRange }],
  };

  const pk = (k: string) => `${q(SHEETS.packages)}!${col(P, k)}${FIRST}:${col(P, k)}${LAST}`;
  const summary: SheetSpec = {
    name: SHEETS.summary, widths: [52, 24],
    rows: [
      [{ v: T('TỔNG HỢP (TỰ TÍNH)', 'SUMMARY (CALCULATED)'), s: STYLE.bold }],
      [T('Số gói', 'Packages'), { f: `COUNTA(${pk('name')})` }],
      [T('Tổng ngân sách dự kiến của gói', 'Total package estimated budget'), { f: `SUM(${pk('proposed_amount')})`, s: STYLE.money }],
      [T('  trong đó CAPEX', '  of which CAPEX'), { f: `SUMIF(${pk('expense_type')},"CAPEX",${pk('proposed_amount')})`, s: STYLE.money }],
      [T('  trong đó OPEX', '  of which OPEX'), { f: `SUMIF(${pk('expense_type')},"OPEX",${pk('proposed_amount')})`, s: STYLE.money }],
      [T('Số dòng chi tiết hạng mục', 'Line items'), { f: `COUNTA(${q(SHEETS.lines)}!${col(L, 'description')}${FIRST}:${col(L, 'description')}${LAST})` }],
      [T('Tổng thành tiền chi tiết (ước tính, không cộng vào ngân sách)', 'Line item total (estimate, not added to budget)'),
        { f: `SUM(${q(SHEETS.lines)}!${calc}${FIRST}:${calc}${LAST})`, s: STYLE.money }],
      [T('Tổng kế hoạch thanh toán (VND)', 'Payment plan total (VND)'), { f: `SUM(${q(SHEETS.payments)}!${col(Y, 'amount_vnd')}${FIRST}:${col(Y, 'amount_vnd')}${LAST})`, s: STYLE.money }],
      [{ v: T('Chỉ tính ngân sách một lần ở cấp gói. Số liệu chính thức do hệ thống tính lại khi Import.', 'The budget is counted once, at package level. Official figures are recalculated by the system on import.'), s: STYLE.note }],
    ],
  };

  return writeXlsx([instructions, organization, packages, lines, payments, budgetSheet, reference, summary],
    [{ name: 'TemplateVersion', ref: `${q(SHEETS.instructions)}!$B$2` }]);
}
