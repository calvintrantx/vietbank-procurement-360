import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

// Phase MN-4a: RFI, RFx độc lập (liên kết PR sau), phiên bản báo giá, đánh giá TCO / trọng số, Savings / Cost Avoidance.
let ctx: Ctx;
let catHw: string;
let vendors: string[] = [];
let legDept: string;
beforeAll(async () => {
  ctx = await createCtx();
  catHw = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  vendors = (await ctx.pool.query(`SELECT id FROM vendors WHERE status = 'ACTIVE' ORDER BY code LIMIT 3`)).rows.map((r) => r.id);
  legDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'LEG'`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

const R = '/api/v1/rfqs';
const item = { description: 'Tường lửa thế hệ mới', quantity: '10', uom: 'bộ', oem: 'OEM-A', brand: 'Hãng A', model: 'FW-9000', sku: 'SKU-1', specification: '10Gbps', compliance_requirement: 'Chứng nhận NIAP' };
const lines = (rfq: any, price: string) => rfq.items.map((it: any) => ({ rfq_item_id: it.id, unit_price: price }));

describe('MN-4a RFI and standalone RFx', () => {
  it('standalone RFI: items required, own-department only, scoped visibility, confidentiality, closes without quotes, never awarded', async () => {
    expect((await ctx.api('buyer1', 'POST', R, { kind: 'RFI', title: 'Khảo sát thị trường tường lửa' })).body.error.code).toBe('ITEMS_REQUIRED');
    expect((await ctx.api('buyer1', 'POST', R, { kind: 'RFI', title: 'Khảo sát', items: [item], department_id: legDept })).body.error.code).toBe('DEPARTMENT_OUT_OF_SCOPE');
    expect((await ctx.api('buyer1', 'POST', R, { kind: 'RFI', title: 'Khảo sát', items: [item], evaluation_method: 'WEIGHTED', technical_weight: '50', commercial_weight: '50' })).body.error.code).toBe('RFI_NO_EVALUATION');

    const rfi = await ctx.api('buyer1', 'POST', R, { kind: 'RFI', title: 'Khảo sát thị trường tường lửa', items: [item], vendor_ids: [vendors[0]] });
    expect(rfi.status, JSON.stringify(rfi.body)).toBe(201);
    expect(rfi.body.code).toMatch(/^RFI-\d{4}-\d{4}$/);
    const d = (await ctx.api('buyer1', 'GET', `${R}/${rfi.body.id}`)).body;
    expect(d.pr_id).toBeNull();
    expect(d.department_id).toBeTruthy();
    expect(d.items[0]).toMatchObject({ oem: 'OEM-A', brand: 'Hãng A', model: 'FW-9000', sku: 'SKU-1', compliance_requirement: 'Chứng nhận NIAP' });
    expect(d.can_award).toBe(false);

    // phạm vi: người tạo, trưởng nhóm cùng tổ, trưởng phòng (all) thấy; chuyên viên khác (own) không thấy
    expect((await ctx.api('lead.it', 'GET', `${R}/${rfi.body.id}`)).status).toBe(200);
    expect((await ctx.api('manager', 'GET', `${R}/${rfi.body.id}`)).status).toBe(200);
    expect((await ctx.api('buyer2', 'GET', `${R}/${rfi.body.id}`)).status).toBe(404);
    expect((await ctx.api('lead.gen', 'GET', `${R}/${rfi.body.id}`)).status).toBe(404);
    expect((await ctx.api('buyer1', 'GET', `${R}?kind=RFI&standalone=true`)).body.items.map((x: any) => x.id)).toContain(rfi.body.id);
    expect((await ctx.api('buyer2', 'GET', `${R}?kind=RFI`)).body.items.map((x: any) => x.id)).not.toContain(rfi.body.id);

    // RFx mật: trưởng nhóm không thấy, trưởng phòng (rfq.read all) vẫn thấy
    const conf = (await ctx.api('buyer1', 'POST', R, { kind: 'RFI', title: 'Khảo sát mật', items: [item], is_confidential: true })).body;
    expect((await ctx.api('lead.it', 'GET', `${R}/${conf.id}`)).status).toBe(404);
    expect((await ctx.api('manager', 'GET', `${R}/${conf.id}`)).status).toBe(200);
    expect((await ctx.api('buyer1', 'GET', `${R}/${conf.id}`)).status).toBe(200);

    expect((await ctx.api('buyer1', 'POST', `${R}/${rfi.body.id}/issue`)).status).toBe(200);
    expect((await ctx.api('buyer1', 'POST', `${R}/${rfi.body.id}/close`)).status).toBe(200);
    expect((await ctx.api('director', 'POST', `${R}/${rfi.body.id}/award`, { vendor_id: vendors[0], reason: 'Không được chọn NCC cho RFI' })).body.error.code).toBe('RFI_NO_AWARD');
  });

  it('weighted RFQ: weights and deadlines validated, master fields lock after issue, quote revisions, technical scores, TCO ranking, savings, link PR later', async () => {
    const base = { kind: 'RFQ', title: 'RFQ tường lửa độc lập', items: [item], evaluation_method: 'WEIGHTED', due_date: isoDate(20) };
    expect((await ctx.api('buyer1', 'POST', R, { ...base, technical_weight: '70', commercial_weight: '20' })).body.error.code).toBe('WEIGHTS_SUM');
    expect((await ctx.api('buyer1', 'POST', R, { ...base })).body.error.code).toBe('WEIGHTS_REQUIRED');
    expect((await ctx.api('buyer1', 'POST', R, { ...base, technical_weight: '40', commercial_weight: '60', clarification_deadline: isoDate(25) })).body.error.code).toBe('CLARIFICATION_AFTER_DUE');
    const created = await ctx.api('buyer1', 'POST', R, { ...base, technical_weight: '40', commercial_weight: '60', clarification_deadline: isoDate(10), vendor_ids: vendors });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id;

    expect((await ctx.api('buyer1', 'PATCH', `${R}/${id}`, { version: 99, title: 'Sửa sai phiên bản' })).body.error.code).toBe('VERSION_CONFLICT');
    const patched = await ctx.api('buyer1', 'PATCH', `${R}/${id}`, { version: 1, title: 'RFQ tường lửa độc lập (sửa)' });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(patched.body.version).toBe(2);
    expect((await ctx.api('buyer1', 'PATCH', `${R}/${id}`, { version: 2, technical_weight: '30' })).body.error.code).toBe('WEIGHTS_SUM');
    expect((await ctx.api('buyer1', 'POST', `${R}/${id}/issue`)).status).toBe(200);
    let rfq = (await ctx.api('buyer1', 'GET', `${R}/${id}`)).body;
    expect((await ctx.api('buyer1', 'PATCH', `${R}/${id}`, { version: rfq.version, technical_weight: '50', commercial_weight: '50' })).body.error.code).toBe('RFQ_NOT_DRAFT');

    // Báo giá ban đầu (10 bộ): V0 1.000, V1 900 + chi phí khác 300 (TCO 1.200), V2 1.100
    expect((await ctx.api('buyer1', 'POST', `${R}/${id}/quotes`, { vendor_id: vendors[0], lines: lines(rfq, '100'), quote_ref: 'BG-01', quote_date: isoDate(0) })).status).toBe(201);
    expect((await ctx.api('buyer1', 'POST', `${R}/${id}/quotes`, { vendor_id: vendors[1], lines: lines(rfq, '90'), other_costs: '300', other_costs_note: 'Bảo trì 3 năm' })).status).toBe(201);
    let cmp = (await ctx.api('buyer1', 'POST', `${R}/${id}/quotes`, { vendor_id: vendors[2], lines: lines(rfq, '110') })).body;
    expect(cmp.evaluation.complete).toBe(false);
    expect((await ctx.api('buyer1', 'POST', `${R}/${id}/quotes`, { vendor_id: vendors[0], lines: lines(rfq, '1') })).body.error.code).toBe('QUOTE_EXISTS');

    // Phiên bản REVISED khi đang phát hành: V0 còn 950. NEGOTIATED chỉ sau khi đóng.
    rfq = (await ctx.api('buyer1', 'GET', `${R}/${id}`)).body;
    const q0 = rfq.invitations.find((i: any) => i.vendor_id === vendors[0]).current_quote_id;
    expect((await ctx.api('buyer1', 'POST', `${R}/${id}/quotes/${q0}/revisions`, { kind: 'NEGOTIATED', lines: lines(rfq, '90') })).body.error.code).toBe('RFQ_NOT_CLOSED');
    const rev = await ctx.api('buyer1', 'POST', `${R}/${id}/quotes/${q0}/revisions`, { kind: 'REVISED', lines: lines(rfq, '95') });
    expect(rev.status, JSON.stringify(rev.body)).toBe(201);
    expect(rev.body.quotes.find((q: any) => q.vendor_id === vendors[0])).toMatchObject({ total_amount: '950.00', revision: 2, revision_kind: 'REVISED' });
    expect(rev.body.quote_count).toBe(3);
    expect((await ctx.api('buyer1', 'POST', `${R}/${id}/quotes/${q0}/revisions`, { kind: 'REVISED', lines: lines(rfq, '94') })).body.error.code).toBe('QUOTE_NOT_CURRENT');
    const hist = (await ctx.api('buyer1', 'GET', `${R}/${id}/quotes/history`)).body.items.filter((h: any) => h.vendor_id === vendors[0]);
    expect(hist.map((h: any) => [h.revision, h.revision_kind, h.is_current])).toEqual([[1, 'INITIAL', false], [2, 'REVISED', true]]);
    expect(hist[1].supersedes_id).toBe(hist[0].id);

    // Điểm kỹ thuật
    expect((await ctx.api('buyer1', 'PUT', `${R}/${id}/evaluations/${vendors[0]}`, { technical_score: '101' })).status).toBe(400);
    expect((await ctx.api('buyer2', 'PUT', `${R}/${id}/evaluations/${vendors[0]}`, { technical_score: '50' })).status).toBe(404);
    expect((await ctx.api('buyer1', 'PUT', `${R}/${id}/evaluations/${vendors[0]}`, { technical_score: '50', note: 'Thiếu chứng nhận' })).status).toBe(200);
    expect((await ctx.api('buyer1', 'PUT', `${R}/${id}/evaluations/${vendors[1]}`, { technical_score: '90' })).status).toBe(200);
    expect((await ctx.api('buyer1', 'POST', `${R}/${id}/close`)).status).toBe(200);
    expect((await ctx.api('director', 'POST', `${R}/${id}/award`, { vendor_id: vendors[0] })).body.error.code).toBe('EVALUATION_INCOMPLETE');
    expect((await ctx.api('buyer1', 'PUT', `${R}/${id}/evaluations/${vendors[2]}`, { technical_score: '80' })).status).toBe(200);

    // Đàm phán sau khi đóng: V2 còn 1.050
    rfq = (await ctx.api('buyer1', 'GET', `${R}/${id}`)).body;
    const q2 = rfq.invitations.find((i: any) => i.vendor_id === vendors[2]).current_quote_id;
    cmp = (await ctx.api('buyer1', 'POST', `${R}/${id}/quotes/${q2}/revisions`, { kind: 'NEGOTIATED', lines: lines(rfq, '105') })).body;
    // TCO: V0 950, V1 1.200, V2 1.050. Điểm tổng (40/60): V2 86.29, V1 83.50, V0 80.00. Giá báo thấp nhất là V1 (900), TCO thấp nhất là V0, nhưng đề xuất V2.
    expect(cmp.lowest_vendor_id).toBe(vendors[1]);
    expect(cmp.evaluation.complete).toBe(true);
    expect(cmp.evaluation.rows.map((x: any) => [x.vendor_id, x.tco, x.weighted_score])).toEqual([
      [vendors[2], '1050.00', '86.29'], [vendors[1], '1200.00', '83.50'], [vendors[0], '950.00', '80.00'],
    ]);
    expect(cmp.recommended_vendor_id).toBe(vendors[2]);

    // Chọn NCC TCO thấp nhất (không phải NCC đề xuất) cần lý do; chọn NCC đề xuất với 3 báo giá thì không cần
    expect((await ctx.api('director', 'POST', `${R}/${id}/award`, { vendor_id: vendors[0] })).body.error.code).toBe('AWARD_REASON_REQUIRED');
    const award = await ctx.api('director', 'POST', `${R}/${id}/award`, { vendor_id: vendors[2] });
    expect(award.status, JSON.stringify(award.body)).toBe(200);

    // Savings: báo giá ban đầu V2 1.100, giá chốt 1.050 -> tiết giảm 50 (4,55%); bình quân ban đầu 1.000 < 1.050 -> cost avoidance 0
    let sv = (await ctx.api('buyer1', 'GET', `${R}/${id}/savings`)).body;
    expect(sv).toMatchObject({ initial_quote: '1100.00', final_price: '1050.00', negotiated_savings: '50.00', negotiated_savings_pct: '4.55', average_initial_quote: '1000.00', cost_avoidance: '0.00', budget_variance: null });

    // TTMS cần PR: liên kết PR sau
    expect((await ctx.api('buyer1', 'GET', `${R}/${id}/ttms-draft`)).body.error.code).toBe('RFQ_NO_PR');
    const pr = (await ctx.api('buyer1', 'POST', '/api/v1/prs', {
      title: 'PR cho RFQ độc lập', pr_type: 'it', expense_type: 'CAPEX', category_id: catHw, budget_amount: '500000000', currency: 'VND', deadline: isoDate(30), pic_id: await ctx.userId('buyer1'),
    })).body;
    rfq = (await ctx.api('buyer1', 'GET', `${R}/${id}`)).body;
    expect((await ctx.api('buyer1', 'POST', `${R}/${id}/link-pr`, { pr_id: pr.id, version: rfq.version - 1 })).body.error.code).toBe('VERSION_CONFLICT');
    expect((await ctx.api('buyer3', 'POST', `${R}/${id}/link-pr`, { pr_id: pr.id, version: rfq.version })).status).toBe(404);
    const link = await ctx.api('buyer1', 'POST', `${R}/${id}/link-pr`, { pr_id: pr.id, version: rfq.version });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    expect((await ctx.api('buyer1', 'POST', `${R}/${id}/link-pr`, { pr_id: pr.id, version: link.body.version })).body.error.code).toBe('RFQ_ALREADY_LINKED');
    expect((await ctx.api('buyer1', 'GET', `${R}?pr_id=${pr.id}`)).body.items.map((x: any) => x.id)).toEqual([id]);
    sv = (await ctx.api('buyer1', 'GET', `${R}/${id}/savings`)).body;
    expect(sv.budget_variance).toBe('499998950.00');
    const draft = await ctx.api('buyer1', 'GET', `${R}/${id}/ttms-draft`);
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body.lines[0]).toMatchObject({ pr_id: pr.id, vendor_id: vendors[2], unit_price: '1050.00' });

    // Báo cáo Savings: trưởng phòng thấy, tổng theo tiền tệ; chuyên viên khác tổ không thấy RFx này
    const report = (await ctx.api('manager', 'GET', `${R}/savings`)).body;
    expect(report.items.map((x: any) => x.id)).toContain(id);
    const vnd = report.totals.find((t: any) => t.currency === 'VND');
    expect(vnd.rfq_count).toBeGreaterThanOrEqual(1);
    expect((await ctx.api('buyer3', 'GET', `${R}/savings`)).body.items.map((x: any) => x.id)).not.toContain(id);
    expect((await ctx.api('buyer1', 'GET', `${R}/financial-dictionary`)).body.items).toHaveLength(8);

    const audit = (await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'rfq' AND entity_id = $1`, [id])).rows.map((r) => r.action);
    expect(audit).toEqual(expect.arrayContaining(['rfq.created', 'rfq.updated', 'rfq.quote_revised', 'rfq.evaluation_scored', 'rfq.awarded', 'rfq.pr_linked']));
  });

  it('migration 056 keeps one current revision per vendor and legacy quotes as revision 1', async () => {
    const legacy = await ctx.pool.query(`SELECT count(*)::int AS n FROM rfq_quotes WHERE revision = 1 AND revision_kind = 'INITIAL' AND supersedes_id IS NOT NULL`);
    expect(legacy.rows[0].n).toBe(0);
    const q = (await ctx.pool.query(`SELECT rfq_id, vendor_id FROM rfq_quotes WHERE is_current LIMIT 1`)).rows[0];
    await expect(ctx.pool.query(
      `INSERT INTO rfq_quotes (rfq_id, vendor_id, amount_before_vat, vat_amount, total_amount, recorded_by, revision)
       SELECT $1, $2, 0, 0, 0, created_by, 99 FROM rfqs WHERE id = $1`, [q.rfq_id, q.vendor_id])).rejects.toThrow(/rfq_quotes_current_uq/);
    const menus = (await ctx.pool.query(`SELECT code, route, availability FROM nav_menus WHERE code IN ('M04_RFI', 'M05_SAVINGS') ORDER BY code`)).rows;
    expect(menus).toEqual([{ code: 'M04_RFI', route: '/rfqs?kind=RFI', availability: 'AVAILABLE' }, { code: 'M05_SAVINGS', route: '/savings', availability: 'AVAILABLE' }]);
  });
});
