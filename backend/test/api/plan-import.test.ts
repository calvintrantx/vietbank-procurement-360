import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readXlsx, writeXlsx, type CellInput } from '../../src/core/xlsx.js';
import { SHEETS, TEMPLATE_VERSION } from '../../src/modules/imports/extract.js';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';

// Phase MN-2b (REQ-MN-009, AT-MN-04/05/06): Excel Template 8 sheet, Import chuẩn và thông minh, Mapping Profile, đối chiếu tổng.
let ctx: Ctx;
const YEAR = new Date().getUTCFullYear() + 3; // năm riêng, không đụng test kế hoạch khác
const I = '/api/v1/plan-imports';
let seq = 0;
const uniq = () => `${Date.now().toString(36)}${seq++}`;

beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

function standardFile(pkgs: CellInput[][], lines: CellInput[][] = [], pays: CellInput[][] = []) {
  return writeXlsx([
    { name: SHEETS.instructions, rows: [['Title'], ['Template version', TEMPLATE_VERSION]] },
    { name: SHEETS.packages, rows: [['labels'], ['package_ref', 'name', 'department_code', 'expense_type', 'proposed_amount', 'currency', 'cf.source_note'], ...pkgs] },
    { name: SHEETS.lines, rows: [['labels'], ['package_ref', 'description', 'uom', 'quantity', 'unit_price', 'discount_pct', 'vat_rate'], ...lines] },
    { name: SHEETS.payments, rows: [['labels'], ['package_ref', 'period', 'amount_vnd'], ...pays] },
  ]);
}
const upload = (user: string, buf: Buffer, fields: Record<string, string> = {}) =>
  ctx.upload(user, { fiscal_year: String(YEAR), mode: 'STANDARD', ...fields }, 'ke-hoach.xlsx', buf, I);

describe('Excel template (REQ-MN-009)', () => {
  it('downloads an 8-sheet template with field codes, dropdowns and formulas; needs plan.create', async () => {
    expect((await ctx.api('finance', 'GET', `${I}/template?year=${YEAR}`)).status).toBe(403);
    const t = await ctx.app.inject({ method: 'GET', url: `${I}/template?year=${YEAR}`, headers: { authorization: `Bearer ${await ctx.token('manager')}` } });
    expect(t.statusCode).toBe(200);
    expect(t.headers['content-disposition']).toContain('Vietbank_Annual_Procurement_Planning_Template.xlsx');
    const sheets = readXlsx(t.rawPayload);
    expect(sheets.map((s) => s.name)).toEqual(['Instructions', 'Organization', 'Procurement Packages', 'Package Line Items', 'Payment Plan', 'Budget Allocation', 'Reference Data', 'Summary']);
    expect(sheets[0].rows[1]).toEqual(['Template version', TEMPLATE_VERSION]);
    expect(sheets[2].rows[1]).toContain('proposed_amount');
    expect(sheets[1].rows.some((r) => r[0] === 'IT')).toBe(true);
    const xml = t.rawPayload.length;
    expect(xml).toBeGreaterThan(1000);
    // Mẫu trống: không có gói để nhập
    const blank = await upload('manager', t.rawPayload);
    expect(blank.body.error.code).toBe('NO_PACKAGES_FOUND');
  });
});

describe('Standard import (AT-MN-04, 06)', () => {
  it('validates, previews, blocks errors, then imports packages + line items + payment plan with reconciliation and source cells', async () => {
    const ref = `IT-${uniq()}`;
    const name = `Máy chủ ứng dụng ${uniq()}`;
    const buf = standardFile(
      [[ref, name, 'IT', 'CAPEX', '1500000000', 'VND', 'KH-TC-01'], [`${ref}-B`, 'Gói lỗi', 'XX', 'CAPEX', 'abc']],
      [[ref, 'Máy chủ', 'Bộ', 3, '1234567.89', 5, 10], [ref, 'Tủ rack', 'Cái', 1, 50000000]],
      [[ref, `${YEAR}-03`, 500000000], [ref, `04/${YEAR}`, 1000000000]],
    );
    // Không có quyền plan.create
    expect((await upload('finance', buf)).status).toBe(403);
    const r = await upload('manager', buf);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const b = r.body;
    expect(b.status).toBe('VALIDATED');
    expect(b.summary.packages).toMatchObject({ total: 2, errors: 1, blocking: 1 });
    expect(b.summary.can_confirm).toBe(false);
    const bad = b.rows.find((x: any) => x.package_ref === `${ref}-B`);
    expect(bad.errors.map((e: any) => e.code).sort()).toEqual(['NOT_A_NUMBER', 'UNKNOWN_DEPARTMENT']);
    expect(bad.errors.find((e: any) => e.code === 'NOT_A_NUMBER').cell).toBe(`${SHEETS.packages}!E4`);
    const good = b.rows.find((x: any) => x.package_ref === ref && x.target === 'PACKAGE');
    expect(good.data.lines_total).toBe('53870370.34');
    expect(good.source.proposed_amount).toBe(`${SHEETS.packages}!E3`);
    expect(good.data.custom_fields).toEqual({ source_note: 'KH-TC-01' });
    // Confirm bị chặn khi còn lỗi
    const blocked = await ctx.api('manager', 'POST', `${I}/${b.id}/confirm`, { version: b.version });
    expect(blocked.body.error.code).toBe('IMPORT_HAS_ERRORS');
    // Người khác không xác nhận / xem được lô của mình (ngoài phạm vi -> 404)
    expect((await ctx.api('requestor', 'GET', `${I}/${b.id}`)).status).toBe(404);
    // Review: bỏ qua dòng lỗi
    const skip = await ctx.api('manager', 'PATCH', `${I}/${b.id}/rows/${bad.id}`, { action: 'SKIP', version: b.version });
    expect(skip.status, JSON.stringify(skip.body)).toBe(200);
    expect(skip.body.summary.can_confirm).toBe(true);
    expect(skip.body.summary.package_totals).toEqual({ VND: '1500000000.00' });
    expect((await ctx.api('manager', 'POST', `${I}/${b.id}/confirm`, { version: b.version })).body.error.code).toBe('VERSION_CONFLICT');
    // Director có plan.read all nhưng không phải người tải lên -> không xác nhận được
    expect((await ctx.api('director', 'POST', `${I}/${b.id}/confirm`, { version: skip.body.version })).body.error.code).toBe('NOT_BATCH_OWNER');
    const ok = await ctx.api('manager', 'POST', `${I}/${b.id}/confirm`, { version: skip.body.version });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('IMPORTED');
    expect(ok.body.reconciliation.packages).toMatchObject({ match: true, file: { VND: '1500000000.00' }, imported: { VND: '1500000000.00' }, count_imported: 1 });
    expect(ok.body.reconciliation.lines).toMatchObject({ match: true, count_imported: 2, imported: { VND: '53870370.34' } });
    expect(ok.body.reconciliation.payments).toMatchObject({ match: true, imported_vnd: '1500000000' });
    // Gói tạo ở DRAFT, ngân sách = cột ngân sách gói (không cộng tổng dòng)
    const planId = ok.body.rows.find((x: any) => x.package_ref === ref && x.target === 'PACKAGE').created_entity_id;
    const plan = (await ctx.api('manager', 'GET', `/api/v1/plans/${planId}`)).body;
    expect(plan).toMatchObject({ status: 'DRAFT', name, proposed_amount: '1500000000.00', lines_total: '53870370.34' });
    expect(plan.lines).toHaveLength(2);
    expect(plan.schedule ?? plan.payment_schedule).toHaveLength(2);
    // Lô đã nhập không xác nhận lại được; nhập lại cùng file -> cảnh báo trùng file và trùng kế hoạch đã có
    expect((await ctx.api('manager', 'POST', `${I}/${b.id}/confirm`, { version: ok.body.version })).body.error.code).toBe('BATCH_NOT_OPEN');
    const again = await upload('manager', buf);
    expect(again.body.extraction.warnings.map((w: any) => w.code)).toContain('FILE_ALREADY_IMPORTED');
    const dup = again.body.rows.find((x: any) => x.package_ref === ref && x.target === 'PACKAGE');
    expect(dup.warnings.map((w: any) => w.code)).toContain('DUPLICATE_EXISTING');
    expect(dup.action).toBe('SKIP');
    // File nguồn được lưu nguyên vẹn; audit đủ các bước
    const src = await ctx.app.inject({ method: 'GET', url: `${I}/${b.id}/source`, headers: { authorization: `Bearer ${await ctx.token('manager')}` } });
    expect(Buffer.compare(src.rawPayload, buf)).toBe(0);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'import_batch' AND entity_id = $1 ORDER BY id`, [b.id]);
    expect(audit.rows.map((x) => x.action)).toEqual(['plan.import_uploaded', 'plan.import_row_reviewed', 'plan.import_confirmed', 'plan.import_source_downloaded']);
  });

  it('rejects payment plans above the package budget, unknown package refs and non-xlsx files; restricts units by scope', async () => {
    const ref = `P-${uniq()}`;
    const buf = standardFile([[ref, `Bản quyền phần mềm ${uniq()}`, 'IT', 'OPEX', '100000000']],
      [[`${ref}-X`, 'Không có gói', 'Gói', 1, 1]], [[ref, `${YEAR}-01`, 100000001]]);
    const r = await upload('manager', buf);
    const codes = r.body.rows.flatMap((x: any) => x.errors.map((e: any) => e.code));
    expect(codes).toEqual(expect.arrayContaining(['UNKNOWN_PACKAGE_REF', 'SCHEDULE_EXCEEDS_BUDGET']));
    expect((await ctx.upload('manager', { fiscal_year: String(YEAR) }, 'a.xlsx', Buffer.from('%PDF-1.4'), I)).body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    // Requestor (plan.create own) chỉ nhập cho đơn vị mình
    const other = standardFile([[`F-${uniq()}`, 'Gói của Tài chính', 'FIN', 'OPEX', '1000000']]);
    const rq = await upload('requestor', other);
    expect(rq.body.rows[0].errors.map((e: any) => e.code)).toContain('DEPARTMENT_NOT_ALLOWED');
  });

  it('rolls back everything when a row fails at confirm time', async () => {
    const ref = `RB-${uniq()}`;
    const buf = standardFile([[ref, `Gói rollback ${uniq()}`, 'IT', 'CAPEX', '200000000'], [`${ref}-2`, `Gói 2 ${uniq()}`, 'IT', 'CAPEX', '1000']]);
    const b = (await upload('manager', buf)).body;
    expect(b.summary.can_confirm).toBe(true);
    // Đơn vị bị ngừng hoạt động sau bước kiểm tra -> createPlan vẫn chạy kiểm tra nghiệp vụ; ở đây giả lập lỗi bằng tiền tệ ngừng dùng
    await ctx.pool.query(`UPDATE import_rows SET data = jsonb_set(data, '{currency}', '"ZZZ"') WHERE batch_id = $1 AND package_ref = $2`, [b.id, `${ref}-2`]);
    const before = (await ctx.pool.query(`SELECT count(*)::int AS n FROM plan_items WHERE fiscal_year = $1`, [YEAR])).rows[0].n;
    const res = await ctx.api('manager', 'POST', `${I}/${b.id}/confirm`, { version: b.version });
    expect(res.body.error.code).toBe('IMPORT_ROW_FAILED');
    expect(res.body.error.details).toMatchObject({ sheet: SHEETS.packages, row: 4 });
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM plan_items WHERE fiscal_year = $1`, [YEAR])).rows[0].n).toBe(before);
    expect((await ctx.api('manager', 'GET', `${I}/${b.id}`)).body.status).toBe('VALIDATED');
    const cancel = await ctx.api('manager', 'POST', `${I}/${b.id}/cancel`, { version: b.version });
    expect(cancel.body.status).toBe('CANCELLED');
  });
});

describe('Intelligent import + mapping profile (AT-MN-05)', () => {
  it('imports a finance-style sheet, checks the declared grand total, and reuses a saved mapping profile', async () => {
    const n1 = `Hệ thống camera ${uniq()}`;
    const n2 = `Tổng đài IP ${uniq()}`;
    const buf = writeXlsx([{ name: 'KH CNTT', rows: [
      ['KẾ HOẠCH MUA SẮM – KHỐI CNTT'],
      ['STT', 'Nội dung', 'Đơn vị đề xuất', 'Dự toán (VND)', 'Loại chi phí', 'Ghi chú'],
      ['A', 'Thiết bị'],
      [1, n1, 'Khối Công nghệ Thông tin', '1.200.000.000', 'CAPEX', 'Thay mới'],
      [2, n2, 'IT', 300000000, 'opex'],
      [null, 'Tổng cộng', null, 1600000000],
    ] }]);
    const r = await upload('manager', buf, { mode: 'INTELLIGENT' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const b = r.body;
    expect(b.extraction.mappings.PACKAGE).toMatchObject({ sheet: 'KH CNTT', header_row: 2 });
    expect(b.rows.filter((x: any) => x.target === 'PACKAGE').map((x: any) => x.data.name)).toEqual([n1, n2]);
    expect(b.rows[0].data.department_id).toBeTruthy(); // nhận diện theo tên đơn vị
    // Tổng file khai báo 1.6 tỷ nhưng tổng dòng 1.5 tỷ -> cảnh báo, không tự sửa số
    expect(b.summary.declared_total_check).toMatchObject({ declared: '1600000000.00', computed: '1500000000.00', match: false });
    expect(b.extraction.warnings.map((w: any) => w.code)).toContain('DECLARED_TOTAL_MISMATCH');
    const ok = await ctx.api('manager', 'POST', `${I}/${b.id}/confirm`, { version: b.version });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.reconciliation.packages.match).toBe(true);

    // Mapping Profile cho file có tiêu đề không nhận diện được
    const odd = writeXlsx([{ name: 'Sheet1', rows: [['Col1', 'Col2', 'Col3', 'Col4'], [`Gói theo profile ${uniq()}`, 'IT', 'OPEX', 75000000]] }]);
    expect((await upload('manager', odd, { mode: 'INTELLIGENT' })).body.error.code).toBe('NO_PACKAGES_FOUND');
    const bad = await ctx.api('manager', 'POST', `${I}/profiles`, { name: `Sai ${uniq()}`, config: { packages: { columns: { amount: 'D' } } } });
    expect(bad.body.error.code).toBe('PROFILE_INVALID');
    const pname = `Mẫu Khối Tài chính ${uniq()}`;
    const prof = await ctx.api('manager', 'POST', `${I}/profiles`, { name: pname, config: { packages: { sheet: 'sheet1', header_row: 1, columns: { name: 'A', department_code: 'B', expense_type: 'C', proposed_amount: 'D' } } } });
    expect(prof.status, JSON.stringify(prof.body)).toBe(201);
    expect((await ctx.api('manager', 'POST', `${I}/profiles`, { name: pname.toUpperCase(), config: {} })).body.error.code).toBe('PROFILE_NAME_EXISTS');
    const withProf = await upload('manager', odd, { mode: 'INTELLIGENT', profile_id: prof.body.id });
    expect(withProf.status, JSON.stringify(withProf.body)).toBe(201);
    expect(withProf.body.rows[0].data).toMatchObject({ expense_type: 'OPEX', proposed_amount: '75000000.00' });
    expect(withProf.body.mapping_profile_name).toBe(pname);
    // Chỉ người tạo (hoặc budget.manage) sửa / xoá profile, có version
    expect((await ctx.api('requestor', 'PATCH', `${I}/profiles/${prof.body.id}`, { version: 1, name: 'Đổi tên' })).status).toBe(403);
    const upd = await ctx.api('manager', 'PATCH', `${I}/profiles/${prof.body.id}`, { version: 1, description: 'Dùng cho file KH của Tài chính' });
    expect(upd.body.version).toBe(2);
    expect((await ctx.api('manager', 'DELETE', `${I}/profiles/${prof.body.id}?version=1`)).body.error.code).toBe('VERSION_CONFLICT');
    expect((await ctx.api('manager', 'DELETE', `${I}/profiles/${prof.body.id}?version=2`)).status).toBe(204);
  });
});
