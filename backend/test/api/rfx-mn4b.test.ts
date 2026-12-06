import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readXlsx, writeXlsx, type CellValue } from '../../src/core/xlsx.js';
import { QUOTE_TEMPLATE_ID } from '../../src/modules/rfq/quote-excel.js';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

// Phase MN-4b (REQ-MN-018, 019, 020, 021, 026, 028): NCC đủ điều kiện theo ngành hàng + mời ngoại lệ, chính sách chi phí tránh được,
// mẫu báo giá Excel + nhập file, thư mời RFx / TTMS (PDF theo mẫu Studio), Price Benchmark.
let ctx: Ctx;
let catNet: string;
let vendors: string[] = [];
let vendorCodes: string[] = [];
const R = '/api/v1/rfqs';
const C = '/api/v1/config';
const tag = Date.now().toString(36).toUpperCase();
const SKU = `SKU-MN4B-${tag}`;
const CABLE = `Cáp mạng MN4B ${tag}`;

beforeAll(async () => {
  ctx = await createCtx();
  catNet = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW-NET'`)).rows[0].id;
  const v = (await ctx.pool.query(`SELECT id, code FROM vendors WHERE status = 'ACTIVE' AND code LIKE 'NCC-%' ORDER BY code LIMIT 3`)).rows;
  vendors = v.map((r) => r.id); vendorCodes = v.map((r) => r.code);
});
afterAll(async () => { await closeCtx(ctx); });

async function raw(user: string, url: string) {
  const r = await ctx.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${await ctx.token(user)}` } });
  return { status: r.statusCode, headers: r.headers, buf: r.rawPayload, body: r.body };
}
/** Maker (admin) › Checker (manager) › Approver (director). */
async function publish(versionId: string) {
  expect((await ctx.api('admin', 'POST', `${C}/versions/${versionId}/submit`)).status).toBe(200);
  expect((await ctx.api('manager', 'POST', `${C}/versions/${versionId}/review`, { decision: 'pass' })).status).toBe(200);
  const a = await ctx.api('director', 'POST', `${C}/versions/${versionId}/approve`, { decision: 'approve' });
  expect(a.status, JSON.stringify(a.body)).toBe(200);
}
/** Điền mẫu báo giá như NCC: mã NCC, VAT, đơn giá theo STT. */
function fillQuote(tpl: Buffer, vendorCode: string, prices: Record<number, number | null>, extra: Record<string, CellValue> = {}, rfxCode?: string) {
  const sh = readXlsx(tpl)[0];
  const rows = sh.rows.map((r) => Array.from({ length: Math.max(8, r.length) }, (_, i) => r[i] ?? null));
  if (rfxCode) rows[0][1] = rfxCode;
  const meta: Record<string, CellValue> = { vendor_code: vendorCode, vat_rate: 0, delivery_days: 30, quote_date: isoDate(0), ...extra };
  for (const r of rows) {
    const k = String(r[0] ?? '');
    if (k in meta) r[2] = meta[k];
    if (/^\d+$/.test(k) && Number(k) in prices) r[7] = prices[Number(k)];
  }
  return writeXlsx([{ name: 'Quote', rows }]);
}
const importQuote = (buf: Buffer, rfqId: string, fields: Record<string, string> = {}) => ctx.upload('buyer1', fields, 'bao-gia.xlsx', buf, `${R}/${rfqId}/quotes/import`);

describe('MN-4b sourcing', () => {
  let rfqId = '';
  let rfqCode = '';
  let newVendor = '';
  let tpl: Buffer;

  it('vendor eligibility by approved category (incl. parent category), exception invite needs a reason and is flagged', async () => {
    const nv = await ctx.api('manager', 'POST', '/api/v1/vendors', { name: `NCC chưa duyệt ngành hàng ${tag}`, vendor_type: 'DISTRIBUTOR' });
    expect(nv.status, JSON.stringify(nv.body)).toBe(201);
    newVendor = nv.body.id;
    const body = {
      kind: 'RFQ', title: `RFQ thiết bị mạng ${tag}`, category_id: catNet, due_date: isoDate(14), benchmark_amount: '2500', benchmark_source: 'Báo giá tham khảo thị trường Q3',
      items: [{ description: 'Thiết bị chuyển mạch lõi', quantity: '2', uom: 'bộ', sku: SKU, brand: 'Hãng B' }, { description: CABLE, quantity: '10.5', uom: 'm' }],
    };
    expect((await ctx.api('buyer1', 'POST', R, { ...body, vendor_ids: [...vendors, newVendor] })).body.error.code).toBe('VENDOR_NOT_ELIGIBLE');
    // NCC demo được duyệt ngành gốc IT-HW: đủ điều kiện cho ngành con IT-HW-NET
    const created = await ctx.api('buyer1', 'POST', R, { ...body, vendor_ids: vendors });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    rfqId = created.body.id; rfqCode = created.body.code;
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfqId}/invitations`, { vendor_id: newVendor })).body.error.code).toBe('VENDOR_NOT_ELIGIBLE');
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfqId}/invitations`, { vendor_id: newVendor, exception_reason: 'ngắn' })).body.error.code).toBe('VENDOR_NOT_ELIGIBLE');
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfqId}/invitations`, { vendor_id: newVendor, exception_reason: 'NCC độc quyền phân phối dòng thiết bị này tại VN' })).status).toBe(201);
    const d = (await ctx.api('buyer1', 'GET', `${R}/${rfqId}`)).body;
    expect(d.benchmark_amount).toBe('2500.00');
    expect(d.invitations.find((i: any) => i.vendor_id === newVendor)).toMatchObject({ is_exception: true, exception_reason: 'NCC độc quyền phân phối dòng thiết bị này tại VN' });
    expect(d.invitations.find((i: any) => i.vendor_id === vendors[0]).is_exception).toBe(false);
    const audit = (await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'rfq' AND entity_id = $1`, [rfqId])).rows.map((r) => r.action);
    expect(audit).toContain('rfq.vendor_invited_exception');

    // Duyệt ngành hàng cho NCC: cần vendor.manage; tạm ngưng phải có ghi chú
    const U = `/api/v1/vendors/${newVendor}/categories/${catNet}`;
    expect((await ctx.api('buyer1', 'PUT', U, { status: 'APPROVED' })).status).toBe(403);
    expect((await ctx.api('manager', 'PUT', U, { status: 'SUSPENDED' })).body.error.code).toBe('REASON_REQUIRED');
    expect((await ctx.api('manager', 'PUT', U, { status: 'APPROVED', valid_until: isoDate(365) })).status).toBe(200);
    const vd = (await ctx.api('buyer1', 'GET', `/api/v1/vendors/${newVendor}`)).body;
    expect(vd.categories.find((c: any) => c.category_id === catNet)).toMatchObject({ status: 'APPROVED', is_effective: true });
  });

  it('Excel quote template carries no budget / benchmark; import validates cells, previews, records INITIAL then REVISED with file fingerprint', async () => {
    expect((await raw('finance', `${R}/${rfqId}/quote-template`)).status).toBe(403);
    const t = await raw('buyer1', `${R}/${rfqId}/quote-template`);
    expect(t.status).toBe(200);
    expect(t.headers['content-disposition']).toContain(`Quote_${rfqCode}.xlsx`);
    tpl = t.buf;
    const sh = readXlsx(tpl)[0];
    expect(sh.rows[0].slice(0, 2)).toEqual([QUOTE_TEMPLATE_ID, rfqCode]);
    const flat = JSON.stringify(sh.rows);
    expect(flat).not.toMatch(/2500|benchmark|Báo giá tham khảo/i);
    expect(flat).toContain(SKU);

    expect((await ctx.api('buyer1', 'POST', `${R}/${rfqId}/issue`)).status).toBe(200);
    // Lỗi theo ô: thiếu đơn giá dòng 2, file của RFx khác
    const missing = await importQuote(fillQuote(tpl, vendorCodes[0], { 1: 1000 }), rfqId);
    expect(missing.status).toBe(422);
    expect(missing.body.error.code).toBe('QUOTE_FILE_INVALID');
    expect(missing.body.error.details.issues).toEqual([expect.objectContaining({ code: 'PRICE_REQUIRED', cell: expect.stringMatching(/^H\d+$/) })]);
    expect((await importQuote(fillQuote(tpl, vendorCodes[0], { 1: 1000, 2: 20 }, {}, 'RFQ-1999-0001'), rfqId)).body.error.details.issues[0].code).toBe('RFX_MISMATCH');
    expect((await importQuote(fillQuote(tpl, 'NCC-KHONG-CO', { 1: 1000, 2: 20 }), rfqId)).body.error.details.issues[0].code).toBe('UNKNOWN_VENDOR');
    expect((await ctx.upload('buyer1', {}, 'x.pdf', Buffer.from('%PDF-1.4\n%%EOF'), `${R}/${rfqId}/quotes/import`)).body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');

    // Xem trước (không ghi): 2 x 1.000 + 10,5 x 20 = 2.210
    const file1 = fillQuote(tpl, vendorCodes[0], { 1: 1000, 2: 20 }, { quote_ref: 'BG-XLS-01', payment_terms: '30 ngày' });
    const dry = await importQuote(file1, rfqId, { dry_run: 'true' });
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body).toMatchObject({ dry_run: true, kind: 'INITIAL', amount_before_vat: '2210.00', vendor: { code: vendorCodes[0] } });
    expect(dry.body.lines.map((l: any) => l.amount)).toEqual(['2000.00', '210.00']);
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM rfq_quotes WHERE rfq_id = $1', [rfqId])).rows[0].n).toBe(0);

    const imp = await importQuote(file1, rfqId);
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    expect(imp.body.kind).toBe('INITIAL');
    expect(imp.body.comparison.quotes.find((q: any) => q.vendor_id === vendors[0]).total_amount).toBe('2210.00');
    expect((await importQuote(file1, rfqId)).body.error.code).toBe('FILE_ALREADY_IMPORTED');
    const q = (await ctx.pool.query('SELECT source, source_file_name, source_file_sha256, quote_ref, payment_terms FROM rfq_quotes WHERE id = $1', [imp.body.quote_id])).rows[0];
    expect(q).toMatchObject({ source: 'EXCEL', source_file_name: 'bao-gia.xlsx', quote_ref: 'BG-XLS-01', payment_terms: '30 ngày' });
    expect(q.source_file_sha256).toMatch(/^[0-9a-f]{64}$/);

    // File thứ hai của cùng NCC khi RFx đang phát hành: REVISED (2 x 950 + 210 = 2.110)
    const rev = await importQuote(fillQuote(tpl, vendorCodes[0], { 1: 950, 2: 20 }), rfqId);
    expect(rev.status, JSON.stringify(rev.body)).toBe(201);
    expect(rev.body.kind).toBe('REVISED');
    expect(rev.body.comparison.quotes.find((q: any) => q.vendor_id === vendors[0])).toMatchObject({ total_amount: '2110.00', revision: 2 });
    const audit = (await ctx.pool.query(`SELECT action, after_data FROM audit_logs WHERE entity = 'rfq' AND entity_id = $1 AND action IN ('rfq.quote_recorded', 'rfq.quote_revised')`, [rfqId])).rows;
    expect(audit.every((a) => a.after_data.source === 'EXCEL' && /^[0-9a-f]{64}$/.test(a.after_data.file_sha256))).toBe(true);
  });

  it('invitation PDF from default or published template; template placeholders are whitelisted per scope', async () => {
    expect((await raw('buyer1', `${R}/${rfqId}/invitation-document?vendor_id=${await ctx.userId('buyer1')}`)).status).toBe(422);
    const def = await raw('buyer1', `${R}/${rfqId}/invitation-document?vendor_id=${vendors[0]}`);
    expect(def.status, def.body.slice(0, 300)).toBe(200);
    expect(def.headers['content-type']).toBe('application/pdf');
    expect(def.buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await raw('buyer1', `${R}/${rfqId}/invitation-document?vendor_id=${vendors[0]}&template_code=KHONG_CO`)).status).toBe(404);

    // Placeholder ngân sách / benchmark không được phép trong thư mời gửi NCC
    const badTpl = { scope: 'RFX_INVITATION', title: 'Thư mời {{rfx.code}}', sections: [{ body: 'Ngân sách {{rfx.benchmark}}' }] };
    const bad = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'DOCUMENT_TEMPLATE', code: `INV_BAD_${tag}`, name: 'Mẫu lỗi', payload: badTpl });
    expect(bad.status, JSON.stringify(bad.body)).toBe(201);
    expect((await ctx.api('admin', 'POST', `${C}/versions/${bad.body.version.id}/submit`)).status).toBe(422);

    const code = `INV_${tag}`;
    const good = { scope: 'RFX_INVITATION', title: 'THƯ MỜI CHÀO GIÁ {{rfx.code}}', sections: [{ heading: 'Kính gửi', body: '{{vendor.name}}' }, { body: 'Hạn nộp {{rfx.due_date}}' }], include_items_table: true, footer: '{{issuer.name}} · {{today}}' };
    const it1 = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'DOCUMENT_TEMPLATE', code, name: 'Thư mời chào giá', payload: good });
    expect(it1.status, JSON.stringify(it1.body)).toBe(201);
    const test = await ctx.api('admin', 'POST', `${C}/versions/${it1.body.version.id}/test`, { sample: { 'rfx.code': 'RFQ-2026-0001', 'vendor.name': 'Cty A' } });
    expect(test.status, JSON.stringify(test.body)).toBe(200);
    expect(test.body.result.title).toBe('THƯ MỜI CHÀO GIÁ RFQ-2026-0001');
    await publish(it1.body.version.id);
    const list = (await ctx.api('buyer1', 'GET', `${R}/document-templates?scope=RFX_INVITATION`)).body.items;
    expect(list.map((x: any) => x.code)).toContain(code);
    expect((await raw('buyer1', `${R}/${rfqId}/invitation-document?vendor_id=${vendors[1]}&template_code=${code}`)).status).toBe(200);
    const aud = (await ctx.pool.query(`SELECT after_data FROM audit_logs WHERE action = 'rfq.invitation_document_generated' AND entity_id = $1 ORDER BY id`, [rfqId])).rows.map((r) => r.after_data.template);
    expect(aud).toEqual(['DEFAULT', `${code} v1`]);

    // TTMS: mẫu mặc định, cần ttms.read; mẫu RFX_INVITATION không dùng được cho TTMS
    const ttms = (await ctx.pool.query(`SELECT id FROM ttms ORDER BY code LIMIT 1`)).rows[0].id;
    const td = await raw('manager', `/api/v1/ttms/${ttms}/document`);
    expect(td.status, td.body.slice(0, 300)).toBe(200);
    expect(td.buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await raw('manager', `/api/v1/ttms/${ttms}/document?template_code=${code}`)).status).toBe(404);
    expect((await raw('guest', `/api/v1/ttms/${ttms}/document`)).status).toBe(403);
  });

  it('cost avoidance follows the published FINANCE_POLICY (default average of initial quotes, flagged until Finance confirms)', async () => {
    let d = (await ctx.api('buyer1', 'GET', `${R}/${rfqId}`)).body;
    const ln = (a: string, b: string) => d.items.map((it: any) => ({ rfq_item_id: it.id, unit_price: it.sku === SKU ? a : b }));
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfqId}/quotes`, { vendor_id: vendors[1], lines: ln('1100', '25') })).status).toBe(201);
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfqId}/quotes`, { vendor_id: vendors[2], lines: ln('1200', '30') })).status).toBe(201);
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfqId}/close`)).status).toBe(200);
    const award = await ctx.api('director', 'POST', `${R}/${rfqId}/award`, { vendor_id: vendors[0] });
    expect(award.status, JSON.stringify(award.body)).toBe(200);

    // Ban đầu: 2.210 / 2.462,50 / 2.715 (bình quân 2.462,50); giá chốt 2.110
    let sv = (await ctx.api('buyer1', 'GET', `${R}/${rfqId}/savings`)).body;
    expect(sv).toMatchObject({
      initial_quote: '2210.00', final_price: '2110.00', negotiated_savings: '100.00', cost_avoidance: '352.50',
      cost_avoidance_basis: 'AVERAGE_INITIAL', cost_avoidance_baseline: '2462.50', cost_avoidance_finance_confirmed: false,
    });
    const dict = (await ctx.api('buyer1', 'GET', `${R}/financial-dictionary`)).body;
    expect(dict.cost_avoidance_policy).toMatchObject({ basis: 'AVERAGE_INITIAL', finance_confirmed: false, source: 'DEFAULT' });

    // Chính sách BENCHMARK được Tài chính xác nhận › mốc = giá benchmark 2.500
    const pol = await ctx.api('admin', 'POST', `${C}/items`, {
      kind: 'FINANCE_POLICY', code: `CA_${tag}`, name: 'Chi phí tránh được', payload: { policy: 'COST_AVOIDANCE', cost_avoidance_basis: 'BENCHMARK', benchmark_fallback: 'NONE', finance_confirmed: true },
    });
    expect(pol.status, JSON.stringify(pol.body)).toBe(201);
    await publish(pol.body.version.id);
    sv = (await ctx.api('buyer1', 'GET', `${R}/${rfqId}/savings`)).body;
    expect(sv).toMatchObject({ cost_avoidance: '390.00', cost_avoidance_basis: 'BENCHMARK', cost_avoidance_basis_used: 'BENCHMARK', cost_avoidance_baseline: '2500.00', cost_avoidance_finance_confirmed: true });
    expect((await ctx.api('buyer1', 'GET', `${R}/financial-dictionary`)).body.cost_avoidance_policy.source).toBe(`CA_${tag} v1`);
    // Một chính sách cho mỗi loại: đổi bằng phiên bản mới
    expect((await ctx.api('admin', 'POST', `${C}/items`, { kind: 'FINANCE_POLICY', code: `CA2_${tag}`, name: 'Chính sách trùng', payload: { policy: 'COST_AVOIDANCE', cost_avoidance_basis: 'AVERAGE_INITIAL' } })).body.error.code).toBe('POLICY_EXISTS');
    // Trả về mặc định (phiên bản 2) để không ảnh hưởng test khác
    const v2 = await ctx.api('admin', 'POST', `${C}/items/${pol.body.item.id}/drafts`, { payload: { policy: 'COST_AVOIDANCE', cost_avoidance_basis: 'AVERAGE_INITIAL' }, change_note: 'Về mặc định' });
    expect(v2.status, JSON.stringify(v2.body)).toBe(201);
    await publish(v2.body.id);
    sv = (await ctx.api('buyer1', 'GET', `${R}/${rfqId}/savings`)).body;
    expect(sv).toMatchObject({ cost_avoidance: '352.50', cost_avoidance_basis: 'AVERAGE_INITIAL', cost_avoidance_finance_confirmed: false });
  });

  it('price benchmark: awarded unit prices by keyword / SKU within RFx scope, per-item benchmark for a new RFx', async () => {
    expect((await ctx.api('buyer1', 'GET', `${R}/benchmark`)).body.error.code).toBe('QUERY_REQUIRED');
    expect((await ctx.api('buyer1', 'GET', `${R}/benchmark?q=a`)).status).toBe(400);
    const bySku = (await ctx.api('buyer1', 'GET', `${R}/benchmark?sku=${SKU.toLowerCase()}`)).body;
    expect(bySku.items).toEqual([expect.objectContaining({ rfq_id: rfqId, unit_price: '950.00', vendor_code: vendorCodes[0] })]);
    expect(bySku.stats[0]).toMatchObject({ n: 1, min_price: '950.00', max_price: '950.00', avg_price: '950.00', latest_price: '950.00' });
    const byKw = (await ctx.api('buyer1', 'GET', `${R}/benchmark?q=${encodeURIComponent(`mn4b ${tag}`)}`)).body;
    expect(byKw.items.map((x: any) => x.unit_price)).toEqual(['20.00']);
    // ký tự đại diện LIKE được coi là chữ thường
    expect((await ctx.api('buyer1', 'GET', `${R}/benchmark?q=${encodeURIComponent('%%')}`)).body.items).toEqual([]);
    expect((await ctx.api('buyer3', 'GET', `${R}/benchmark?sku=${SKU}`)).body.items).toEqual([]);
    expect((await ctx.api('guest', 'GET', `${R}/benchmark?sku=${SKU}`)).status).toBe(403);

    const n = await ctx.api('buyer1', 'POST', R, {
      kind: 'RFQ', title: `RFQ mua thêm ${tag}`, category_id: catNet,
      items: [{ description: 'Chuyển mạch lõi (mua thêm)', quantity: '3', uom: 'bộ', sku: SKU }, { description: CABLE.toUpperCase(), quantity: '5', uom: 'M' }],
    });
    expect(n.status, JSON.stringify(n.body)).toBe(201);
    const bm = (await ctx.api('buyer1', 'GET', `${R}/${n.body.id}/benchmark`)).body;
    expect(bm.items.map((x: any) => [x.n, x.avg_price, x.latest_rfq_code])).toEqual([[1, '950.00', rfqCode], [1, '20.00', rfqCode]]);
    expect(bm.estimated_total).toBe('2950.00');
    expect(bm.coverage).toEqual({ items: 2, with_history: 2 });
    expect((await ctx.api('buyer3', 'GET', `${R}/${n.body.id}/benchmark`)).status).toBe(404);
  });

  it('migration 057 opens the template and benchmark menus', async () => {
    const menus = (await ctx.pool.query(`SELECT code, route, availability FROM nav_menus WHERE code IN ('M04_TEMPLATES', 'M05_TEMPLATES', 'M04_BENCHMARK') ORDER BY code`)).rows;
    expect(menus).toEqual([
      { code: 'M04_BENCHMARK', route: '/benchmark', availability: 'AVAILABLE' },
      { code: 'M04_TEMPLATES', route: '/studio?kind=DOCUMENT_TEMPLATE', availability: 'AVAILABLE' },
      { code: 'M05_TEMPLATES', route: '/studio?kind=DOCUMENT_TEMPLATE', availability: 'AVAILABLE' },
    ]);
    const other = (await ctx.pool.query(`SELECT id FROM vendors WHERE id NOT IN (SELECT vendor_id FROM rfq_invitations WHERE rfq_id = $1) LIMIT 1`, [rfqId])).rows[0].id;
    await expect(ctx.pool.query(`INSERT INTO rfq_invitations (rfq_id, vendor_id, invited_by, is_exception) SELECT id, $2, created_by, true FROM rfqs WHERE id = $1`, [rfqId, other]))
      .rejects.toThrow(/rfq_invitations_exception_reason/);
  });
});
