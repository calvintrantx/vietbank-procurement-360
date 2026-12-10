import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, PDF, type Ctx } from '../helpers.js';

let ctx: Ctx;
let catHw: string; let itDept: string;
let vendor: string; let vendor2: string; let blacklisted: string;
const YEAR = new Date().getUTCFullYear();
const PR = '/api/v1/prs';
const T = '/api/v1/ttms';
const CT = '/api/v1/contracts';
const PLANS = '/api/v1/plans';

beforeAll(async () => {
  ctx = await createCtx();
  catHw = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  itDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'IT'`)).rows[0].id;
  const v = await ctx.pool.query(`SELECT id, code, status FROM vendors ORDER BY code`);
  vendor = v.rows.find((x) => x.code === 'NCC-00001').id;
  vendor2 = v.rows.find((x) => x.code === 'NCC-00002').id;
  blacklisted = v.rows.find((x) => x.status === 'BLACKLISTED').id;
});
afterAll(async () => { await closeCtx(ctx); });

async function prWithLine(user: string, budget: string, qty: string, price: string) {
  const r = await ctx.api(user, 'POST', PR, {
    title: 'PR kiểm thử TTMS', pr_type: 'it', expense_type: 'CAPEX', category_id: catHw, budget_amount: budget, currency: 'VND',
    deadline: isoDate(30), pic_id: await ctx.userId(user),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const l = await ctx.api(user, 'POST', `${PR}/${r.body.id}/lines`, { item_name: 'Máy chủ', quantity: qty, est_unit_price: price });
  expect(l.status, JSON.stringify(l.body)).toBe(201);
  return l.body;
}

const decide = (user: string, t: any, action: string, comment?: string) =>
  ctx.api(user, 'POST', `${T}/${t.id}/decision`, { action, version: t.version, ...(comment ? { comment } : {}) });

async function uploadFinal(user: string, ttmsId: string) {
  const u = await ctx.upload(user, { entity: 'ttms', entity_id: ttmsId, doc_kind: 'TTMS_APPROVED_PDF' }, 'ttms-approved.pdf', PDF);
  expect(u.status, JSON.stringify(u.body)).toBe(201);
  return u.body;
}

let approvedTtms: any; let approvedPr: any; let linkedPlanId: string;

describe('TTMS: line-level controls', () => {
  it('validates vendor, quantity, budget and PR visibility', async () => {
    const pr = await prWithLine('buyer1', '300000000', '10', '30000000');
    const line = pr.lines[0];
    const base = { title: 'TTMS kiểm thử', lines: [{ pr_line_id: line.id, vendor_id: vendor, quantity: '10', unit_price: '25000000', vat_rate: '10' }] };
    const black = await ctx.api('buyer1', 'POST', T, { ...base, lines: [{ ...base.lines[0], vendor_id: blacklisted }] });
    expect(black.status).toBe(422);
    expect(black.body.error.code).toBe('VENDOR_NOT_ACTIVE');
    const qty = await ctx.api('buyer1', 'POST', T, { ...base, lines: [{ ...base.lines[0], quantity: '11' }] });
    expect(qty.body.error.code).toBe('QTY_EXCEEDS_AVAILABLE');
    const budget = await ctx.api('buyer1', 'POST', T, { ...base, lines: [{ ...base.lines[0], unit_price: '30000000' }] }); // 330tr > 300tr
    expect(budget.body.error.code).toBe('PR_BUDGET_EXCEEDED');
    const foreign = await ctx.api('buyer3', 'POST', T, base);
    expect(foreign.body.error.code).toBe('INVALID_PR_LINE');

    const ok = await ctx.api('buyer1', 'POST', T, base);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.code).toMatch(/^TTMS-\d{4}-\d{4}$/);
    expect(ok.body.lines[0]).toMatchObject({ amount_before_vat: '250000000.00', vat_amount: '25000000.00', total_amount: '275000000.00', total_vnd: '275000000' });
    expect(ok.body.total_vnd).toBe('275000000');
    // Line đã nằm hết trong TTMS -> TTMS khác không lấy thêm được
    const again = await ctx.api('buyer1', 'POST', T, { ...base, lines: [{ ...base.lines[0], quantity: '1' }] });
    expect(again.body.error.code).toBe('QTY_EXCEEDS_AVAILABLE');
    expect(again.body.error.details.available).toBe('0.000');
    approvedTtms = ok.body;
    approvedPr = pr;
  });
});

describe('TTMS: internal approval uses the shared Approval Matrix (200–300M band: Approver 1 Manager -> Approver 2 Director)', () => {
  it('runs sequential steps with maker-checker, scope and final-document checks', async () => {
    let t = approvedTtms;
    const sub = await ctx.api('buyer1', 'POST', `${T}/${t.id}/submit`, { version: t.version });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    t = sub.body;
    expect(t.status).toBe('INTERNAL_REVIEW');
    expect(t.committee_required).toBe(false);
    expect(t.approvals.map((a: any) => `${a.required_role_code}:${a.level_name}:${a.status}`)).toEqual(['MANAGER:Approver 1:pending', 'DIRECTOR:Approver 2:waiting']);

    expect((await decide('buyer1', t, 'approve')).body.error.code).toBe('NOT_APPROVER'); // người lập
    expect((await decide('director', t, 'approve')).body.error.code).toBe('NOT_APPROVER'); // chưa tới bước
    expect((await decide('lead.gen', t, 'approve')).status).toBe(404); // khác team: không thấy TTMS
    const pending = await ctx.api('manager', 'GET', `${T}?pending_my_approval=true`);
    expect(pending.body.items.map((x: any) => x.id)).toContain(t.id);

    const s1 = await decide('manager', t, 'approve');
    expect(s1.status, JSON.stringify(s1.body)).toBe(200);
    t = s1.body;
    expect(t.approvals.map((a: any) => a.status)).toEqual(['approved', 'pending']);
    const noDoc = await decide('director', t, 'approve');
    expect(noDoc.status).toBe(422);
    expect(noDoc.body.error.code).toBe('FINAL_DOCUMENT_REQUIRED');
    await uploadFinal('buyer1', t.id);
    const fin = await decide('director', t, 'approve');
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    expect(fin.body.status).toBe('APPROVED');
    expect(fin.body.locked_at).toBeTruthy();
    expect(fin.body.documents).toHaveLength(1);
    const edit = await ctx.api('buyer1', 'PATCH', `${T}/${t.id}`, { version: fin.body.version, title: 'Sửa sau duyệt' });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('TTMS_LOCKED');
    approvedTtms = fin.body;
  });

  it('returns for revision, unlocks, and increments the document version on resubmit', async () => {
    const pr = await prWithLine('buyer1', '100000000', '2', '40000000');
    let t = (await ctx.api('buyer1', 'POST', T, { title: 'TTMS trả lại', lines: [{ pr_line_id: pr.lines[0].id, vendor_id: vendor, quantity: '2', unit_price: '40000000' }] })).body;
    t = (await ctx.api('buyer1', 'POST', `${T}/${t.id}/submit`, { version: t.version })).body;
    expect((await decide('manager', t, 'return')).body.error.code).toBe('COMMENT_REQUIRED');
    t = (await decide('manager', t, 'return', 'Bổ sung bảng so sánh giá')).body;
    expect(t.status).toBe('RETURNED');
    expect(t.approvals.map((a: any) => a.status)).toEqual(['returned']); // dải ≤ 100 triệu: 1 cấp
    const edited = await ctx.api('buyer1', 'PATCH', `${T}/${t.id}`, { version: t.version, lines: [{ pr_line_id: pr.lines[0].id, vendor_id: vendor2, quantity: '2', unit_price: '39000000' }] });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    t = (await ctx.api('buyer1', 'POST', `${T}/${t.id}/submit`, { version: edited.body.version })).body;
    expect(t.doc_version).toBe(2);
    expect(t.approvals.filter((a: any) => a.round_no === 2)).toHaveLength(1);
    t = (await decide('manager', t, 'reject', 'Không còn nhu cầu')).body;
    expect(t.status).toBe('REJECTED');
    // TTMS bị từ chối trả lại số lượng cho line
    const prAfter = (await ctx.api('buyer1', 'GET', `${PR}/${pr.id}`)).body;
    expect(prAfter.lines[0].qty_available).toBe('2.000');
  });

  it('lets a delegate approve on behalf of the delegator', async () => {
    const del = await ctx.api('manager', 'POST', `${T}/delegations`, { delegate_id: await ctx.userId('director'), valid_from: isoDate(-1), valid_to: isoDate(3), reason: 'Nghỉ phép' });
    expect(del.status, JSON.stringify(del.body)).toBe(201);
    const pr = await prWithLine('buyer2', '50000000', '1', '50000000');
    let t = (await ctx.api('buyer2', 'POST', T, { title: 'TTMS uỷ quyền', lines: [{ pr_line_id: pr.lines[0].id, vendor_id: vendor, quantity: '1', unit_price: '45000000' }] })).body;
    t = (await ctx.api('buyer2', 'POST', `${T}/${t.id}/submit`, { version: t.version })).body;
    await uploadFinal('buyer2', t.id);
    // Giám đốc không có vai trò MANAGER nhưng được Trưởng phòng uỷ quyền
    const r = await decide('director', t, 'approve');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe('APPROVED');
    const step = r.body.approvals.find((a: any) => a.required_role_code === 'MANAGER');
    expect(step).toMatchObject({ decided_by_name: 'Nguyễn Văn An', on_behalf_of_name: 'Trần Thị Bình' });
    expect((await ctx.api('manager', 'DELETE', `${T}/delegations/${del.body.id}`)).status).toBe(204);
  });
});

describe('DEF-002: one approval authority', () => {
  it('no longer lets a single admin replace the legacy TTMS approval rules', async () => {
    const r = await ctx.api('admin', 'PUT', '/api/v1/master/approval-rules', { items: [{ category_id: null, purchase_type: null, min_amount_vnd: '0', max_amount_vnd: null, step_no: 1, required_role_code: 'MANAGER' }] });
    expect(r.status).toBe(410);
    expect(r.body.error.code).toBe('APPROVAL_RULES_DEPRECATED');
  });
});

describe('TTMS: HĐQLMS (>= 1 billion VND, 5 seats)', () => {
  it('requires internal approval, then 3 members in parallel, vice chair, chair', async () => {
    const pr = await prWithLine('buyer1', '2000000000', '1', '2000000000');
    let t = (await ctx.api('buyer1', 'POST', T, { title: 'TTMS trình Hội đồng', lines: [{ pr_line_id: pr.lines[0].id, vendor_id: vendor, quantity: '1', unit_price: '1500000000', vat_rate: '10' }] })).body;
    expect(t.total_vnd).toBe('1650000000');
    t = (await ctx.api('buyer1', 'POST', `${T}/${t.id}/submit`, { version: t.version })).body;
    expect(t.committee_required).toBe(true);
    expect(t.approvals.map((a: any) => `${a.stage}:${a.step_no}:${a.seat ?? a.required_role_code}`)).toEqual([
      // Dải 1,5–2 tỷ có 4 cấp; cấp 3–4 (vai trò HĐQLMS) do giai đoạn HĐQLMS theo ghế đảm nhận
      'INTERNAL:1:MANAGER', 'INTERNAL:2:DIRECTOR',
      'COMMITTEE:1:MEMBER_1', 'COMMITTEE:1:MEMBER_2', 'COMMITTEE:1:MEMBER_3', 'COMMITTEE:2:VICE_CHAIR', 'COMMITTEE:3:CHAIR',
    ]);
    for (const u of ['manager', 'director']) {
      const r = await decide(u, t, 'approve');
      expect(r.status, `${u}: ${JSON.stringify(r.body)}`).toBe(200);
      t = r.body;
    }
    expect(t.status).toBe('COMMITTEE_REVIEW');
    expect(t.locked_at).toBeTruthy();
    expect((await ctx.api('buyer1', 'PATCH', `${T}/${t.id}`, { version: t.version, title: 'Sửa khi trình HĐ' })).body.error.code).toBe('TTMS_LOCKED');
    expect((await decide('chair', t, 'approve')).body.error.code).toBe('NOT_APPROVER');
    t = (await decide('committee', t, 'approve')).body;
    t = (await decide('committee2', t, 'approve')).body;
    expect((await decide('vice.chair', t, 'approve')).body.error.code).toBe('NOT_APPROVER'); // còn thành viên 3
    t = (await decide('committee3', t, 'approve')).body;
    t = (await decide('vice.chair', t, 'approve')).body;
    expect(t.status).toBe('COMMITTEE_REVIEW');
    expect((await decide('chair', t, 'approve')).body.error.code).toBe('FINAL_DOCUMENT_REQUIRED');
    await uploadFinal('buyer1', t.id);
    const fin = await decide('chair', t, 'approve');
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    expect(fin.body.status).toBe('APPROVED');
    expect(fin.body.approvals.every((a: any) => a.status === 'approved')).toBe(true);

    // DEF-003: phiếu trình ký TTMS có stamp từng bước (nội bộ + 5 ghế HĐQLMS), có kiểm soát phạm vi và nhật ký
    const sheet = await ctx.app.inject({ method: 'GET', url: `${T}/${t.id}/approval-sheet`, headers: { authorization: `Bearer ${await ctx.token('buyer1')}` } });
    expect(sheet.statusCode).toBe(200);
    expect(sheet.headers['content-type']).toBe('application/pdf');
    expect(sheet.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(sheet.rawPayload.length).toBeGreaterThan(4000);
    expect((await ctx.app.inject({ method: 'GET', url: `${T}/${t.id}/approval-sheet` })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: 'GET', url: `${T}/${t.id}/approval-sheet`, headers: { authorization: `Bearer ${await ctx.token('lead.gen')}` } })).statusCode).toBe(404);
    expect((await ctx.pool.query(`SELECT 1 FROM audit_logs WHERE action = 'ttms.approval_sheet_printed' AND entity_id = $1`, [t.id])).rowCount).toBe(1);

    // Email chính thức: sau phê duyệt nội bộ gửi từ muasam@, sau HĐQLMS gửi từ hoidongquanlymuasam@ (chờ xem trước / duyệt & gửi)
    const mails = (await ctx.pool.query(
      `SELECT event, from_address, status, to_addresses FROM email_outbox WHERE entity = 'pr' AND entity_id = $1 AND event LIKE 'TTMS_%' ORDER BY created_at`, [pr.id])).rows;
    const buyer1Email = (await ctx.pool.query(`SELECT email FROM users WHERE username = 'buyer1'`)).rows[0].email;
    expect(mails).toEqual([
      { event: 'TTMS_INTERNAL_APPROVED', from_address: 'muasam@vietbank.com.vn', status: 'PENDING_REVIEW', to_addresses: [buyer1Email] },
      { event: 'TTMS_COMMITTEE_APPROVED', from_address: 'hoidongquanlymuasam@vietbank.com.vn', status: 'PENDING_REVIEW', to_addresses: [buyer1Email] },
    ]);
    // Thành viên HĐQLMS nhận thông báo chờ duyệt
    const pending = await ctx.api('committee', 'GET', '/api/v1/notifications/me');
    expect(pending.body.items.some((n: any) => n.event === 'PENDING_APPROVAL' && n.entity_id === t.id)).toBe(true);
  });

  it('only accepts committee seats held by users with the matching role', async () => {
    const ids = Object.fromEntries(await Promise.all(['committee', 'committee2', 'committee3', 'vice.chair', 'chair'].map(async (u) => [u, await ctx.userId(u)])));
    const wrong = await ctx.api('admin', 'PUT', '/api/v1/master/committee', {
      seats: { MEMBER_1: ids.committee, MEMBER_2: ids.committee2, MEMBER_3: ids.committee3, VICE_CHAIR: ids.chair, CHAIR: ids['vice.chair'] },
      members_mode: 'parallel', threshold_vnd: '1000000000',
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('SEAT_ROLE_MISMATCH');
    const dup = await ctx.api('admin', 'PUT', '/api/v1/master/committee', {
      seats: { MEMBER_1: ids.committee, MEMBER_2: ids.committee, MEMBER_3: ids.committee3, VICE_CHAIR: ids['vice.chair'], CHAIR: ids.chair },
      members_mode: 'parallel', threshold_vnd: '1000000000',
    });
    expect(dup.body.error.code).toBe('DUPLICATE_SEAT_HOLDER');
    // Admin không phải người phê duyệt và không đọc được TTMS
    expect((await ctx.api('admin', 'GET', T)).status).toBe(403);
  });
});

describe('Contract, payment milestones and payments', () => {
  let contract: any;

  it('creates a contract only from approved TTMS lines of the same vendor', async () => {
    const tl = approvedTtms.lines[0];
    const wrongVendor = await ctx.api('buyer1', 'POST', CT, { doc_type: 'CONTRACT', title: 'HĐ sai NCC', vendor_id: vendor2, lines: [{ ttms_line_id: tl.id, quantity: '10' }] });
    expect(wrongVendor.body.error.code).toBe('VENDOR_MISMATCH');
    const tooMany = await ctx.api('buyer1', 'POST', CT, { doc_type: 'CONTRACT', title: 'HĐ vượt SL', vendor_id: vendor, lines: [{ ttms_line_id: tl.id, quantity: '11' }] });
    expect(tooMany.body.error.code).toBe('QTY_EXCEEDS_TTMS');
    const noLines = await ctx.api('buyer1', 'POST', CT, { doc_type: 'PO', title: 'PO rỗng', vendor_id: vendor });
    expect(noLines.body.error.code).toBe('LINES_REQUIRED');
    const r = await ctx.api('buyer1', 'POST', CT, { doc_type: 'CONTRACT', title: 'Hợp đồng mua máy chủ', vendor_id: vendor, lines: [{ ttms_line_id: tl.id, quantity: '10' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: 'DRAFT', value_before_vat: '250000000.00', vat_amount: '25000000.00', total_value: '275000000.00', total_vnd: '275000000' });
    const act = await ctx.api('buyer1', 'POST', `${CT}/${r.body.id}/actions`, { action: 'activate', version: r.body.version });
    expect(act.body.error.code).toBe('CONTRACT_INCOMPLETE');
    const upd = await ctx.api('buyer1', 'PATCH', `${CT}/${r.body.id}`, { version: r.body.version, contract_no: '01/2026/HĐMB', signed_date: isoDate(-1), effective_date: isoDate(0), expiry_date: isoDate(365) });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    const ok = await ctx.api('buyer1', 'POST', `${CT}/${r.body.id}/actions`, { action: 'activate', version: upd.body.version });
    expect(ok.body.status).toBe('ACTIVE');
    contract = ok.body;
  });

  it('keeps milestones within the contract value and payments within milestones', async () => {
    const m1 = await ctx.api('buyer1', 'POST', `${CT}/${contract.id}/milestones`, { description: 'Tạm ứng 30%', planned_percentage: '30', planned_amount_before_vat: '75000000', vat_amount: '7500000', planned_date: isoDate(-5) });
    expect(m1.status, JSON.stringify(m1.body)).toBe(201);
    const over = await ctx.api('buyer1', 'POST', `${CT}/${contract.id}/milestones`, { description: 'Vượt', planned_amount_before_vat: '200000000', vat_amount: '20000000' });
    expect(over.body.error.code).toBe('MILESTONES_EXCEED_CONTRACT');
    const m2 = await ctx.api('buyer1', 'POST', `${CT}/${contract.id}/milestones`, { description: 'Thanh toán 70%', planned_amount_before_vat: '175000000', vat_amount: '17500000', planned_date: isoDate(60) });
    expect(m2.status).toBe(201);
    contract = m2.body;
    expect(contract.summary).toMatchObject({ contract_total: '275000000.00', milestones_planned_total: '275000000.00', unscheduled: '0.00', paid_to_date: '0.00' });
    expect(contract.milestones[0]).toMatchObject({ planned_total: '82500000.00', derived_status: 'OVERDUE' });

    const ms = contract.milestones[0];
    const tooMuch = await ctx.api('buyer1', 'POST', `${CT}/milestones/${ms.id}/payments`, { payment_type: 'ADVANCE', request_date: isoDate(0), amount: '82500000.01' });
    expect(tooMuch.body.error.code).toBe('MILESTONE_EXCEEDED');
    const req = await ctx.api('buyer1', 'POST', `${CT}/milestones/${ms.id}/payments`, { payment_type: 'ADVANCE', request_date: isoDate(0), amount: '82500000', invoice_no: 'HD0001' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    let pay = req.body.contract.payments.find((x: any) => x.id === req.body.payment_id);
    expect(pay).toMatchObject({ status: 'REQUESTED', amount_vnd: '82500000' });
    const step = async (user: string, action: string, extra: Record<string, unknown> = {}) => {
      const r = await ctx.api(user, 'POST', `${CT}/payments/${pay.id}/actions`, { action, version: pay.version, ...extra });
      if (r.status === 200) pay = r.body.payments.find((x: any) => x.id === pay.id);
      return r;
    };
    expect((await step('buyer1', 'submit_review')).status).toBe(200);
    expect((await step('buyer1', 'approve')).status).toBe(403);
    expect((await step('manager', 'approve')).status).toBe(200);
    expect((await step('payment.admin', 'submit_to_finance')).status).toBe(200);
    const noEvidence = await step('finance', 'mark_paid', { actual_date: isoDate(0), payment_ref: 'UNC-001' });
    expect(noEvidence.status).toBe(422);
    expect(noEvidence.body.error.code).toBe('PAYMENT_EVIDENCE_REQUIRED');
    const ev = await ctx.upload('finance', { entity: 'payment', entity_id: pay.id, doc_kind: 'PAYMENT_EVIDENCE' }, 'unc.pdf', PDF);
    expect(ev.status, JSON.stringify(ev.body)).toBe(201);
    expect(ev.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    const otherDoc = approvedTtms.documents[0].id; // tài liệu không thuộc khoản thanh toán này
    expect((await step('finance', 'mark_paid', { actual_date: isoDate(0), payment_ref: 'UNC-001', evidence_document_id: otherDoc })).body.error.code).toBe('INVALID_EVIDENCE');
    const paid = await step('finance', 'mark_paid', { actual_date: isoDate(0), payment_ref: 'UNC-001', evidence_document_id: ev.body.id });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(pay).toMatchObject({ status: 'PAID', confirmed_by_name: 'Mai Thị Minh' });
    expect(paid.body.summary).toMatchObject({ paid_to_date: '82500000.00', outstanding: '192500000.00' });
    expect(paid.body.milestones[0]).toMatchObject({ derived_status: 'PAID', outstanding: '0.00' });
    // Không huỷ mốc đã có thanh toán; không huỷ hợp đồng đã thanh toán
    const cancelMs = await ctx.api('buyer1', 'PATCH', `${CT}/milestones/${ms.id}`, { version: paid.body.milestones[0].version, is_cancelled: true, reason: 'Thử huỷ mốc' });
    expect(cancelMs.body.error.code).toBe('MILESTONE_HAS_PAYMENTS');
    contract = paid.body;
  });

  it('carries committed / ordered / paid back to the PR and the plan without double counting', async () => {
    const plan = await ctx.api('manager', 'POST', PLANS, { fiscal_year: YEAR, name: 'Kế hoạch cho chuỗi TTMS', expense_type: 'CAPEX', department_id: itDept, proposed_amount: '500000000', justification: 'Ngân sách cho chuỗi TTMS kiểm thử' });
    const s = await ctx.api('manager', 'POST', `${PLANS}/${plan.body.id}/actions`, { action: 'submit', version: plan.body.version });
    await ctx.api('director', 'POST', `${PLANS}/${plan.body.id}/actions`, { action: 'approve', version: s.body.version });
    linkedPlanId = plan.body.id;
    const link = await ctx.api('buyer1', 'PUT', `${PR}/${approvedPr.id}/plan-links/${linkedPlanId}`, { allocated_amount_vnd: '300000000' });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    expect(link.body.figures).toMatchObject({ budget_vnd: '300000000', committed_vnd: '275000000', ordered_vnd: '275000000', paid_vnd: '82500000' });
    const p = (await ctx.api('director', 'GET', `${PLANS}/${linkedPlanId}`)).body;
    expect(p.figures).toMatchObject({ allocated_vnd: '300000000', committed_vnd: '275000000', ordered_vnd: '275000000', paid_vnd: '82500000', remaining_vnd: '225000000', available_vnd: '200000000' });
  });

  it('masks prices server-side and enforces access levels', async () => {
    // Pháp chế: Level 2, không xem giá
    const g = await ctx.api('buyer1', 'PUT', `${CT}/${contract.id}/grants/${await ctx.userId('legal')}`, { access_level: 2 });
    expect(g.status).toBe(403); // Purchaser không có contract.grant
    const g2 = await ctx.api('manager', 'PUT', `${CT}/${contract.id}/grants/${await ctx.userId('legal')}`, { access_level: 2, can_download: false });
    expect(g2.status, JSON.stringify(g2.body)).toBe(200);
    const legal = (await ctx.api('legal', 'GET', `${CT}/${contract.id}`)).body;
    expect(legal).toMatchObject({ total_value: null, value_before_vat: null, total_vnd: null, can_view_price: false });
    expect(legal.masked_fields).toEqual(expect.arrayContaining(['total_value', 'vat_amount']));
    expect(legal.milestones[0].planned_total).toBeNull();
    expect(legal.payments).toEqual([]);
    expect(legal.summary).toBeNull();
    expect((await ctx.api('guest', 'GET', `${CT}/${contract.id}`)).status).toBe(404);
    expect((await ctx.api('buyer3', 'GET', `${CT}/${contract.id}`)).status).toBe(404);
    // Người không có quyền hợp đồng theo vai trò: chỉ thấy qua quyền cấp theo hồ sơ (Level 2, không tải file)
    expect((await ctx.api('requestor', 'GET', `${CT}/${contract.id}`)).status).toBe(404);
    expect((await ctx.api('manager', 'PUT', `${CT}/${contract.id}/grants/${await ctx.userId('requestor')}`, { access_level: 2, can_download: false })).status).toBe(200);
    const rq = (await ctx.api('requestor', 'GET', `${CT}/${contract.id}`)).body;
    expect(rq).toMatchObject({ access_level: 2, total_value: null, can_download: false, lines: [] });
    // Không chia sẻ giá khi chính mình không xem được giá (legal không có contract.grant)
    expect((await ctx.api('legal', 'PUT', `${CT}/${contract.id}/grants/${await ctx.userId('guest')}`, { access_level: 2, show_price: true })).status).toBe(403);

    // Yêu cầu cấp quyền: luôn 202, kể cả mã không tồn tại
    expect((await ctx.api('buyer3', 'POST', `${CT}/access-requests`, { contract_code: 'HD-0000-9999', access_level: 1, reason: 'Kiểm tra mã giả' })).status).toBe(202);
    expect((await ctx.api('buyer3', 'POST', `${CT}/access-requests`, { contract_code: contract.code, access_level: 1, reason: 'Cần đối chiếu hợp đồng' })).status).toBe(202);
    const withReq = (await ctx.api('manager', 'GET', `${CT}/${contract.id}`)).body;
    const req = withReq.access_requests.find((x: any) => x.status === 'PENDING');
    expect(req.requester_name).toBe('Vũ Quốc Huy');
    const ok = await ctx.api('manager', 'POST', `${CT}/${contract.id}/access-requests/${req.id}/decision`, { decision: 'approve', grant: { access_level: 1, show_price: true, expires_at: new Date(Date.now() + 86400000).toISOString() } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const b3 = (await ctx.api('buyer3', 'GET', `${CT}/${contract.id}`)).body;
    expect(b3).toMatchObject({ access_level: 1, total_value: '275000000.00' });
    expect((await ctx.api('manager', 'DELETE', `${CT}/${contract.id}/grants/${await ctx.userId('buyer3')}`)).status).toBe(200);
    expect((await ctx.api('buyer3', 'GET', `${CT}/${contract.id}`)).status).toBe(404);
  });

  it('downloads documents only with permission, verifying the stored hash', async () => {
    const doc = await ctx.upload('buyer1', { entity: 'contract', entity_id: contract.id, doc_kind: 'CONTRACT_SIGNED' }, 'hop-dong.pdf', PDF);
    expect(doc.status, JSON.stringify(doc.body)).toBe(201);
    const bad = await ctx.upload('buyer1', { entity: 'contract', entity_id: contract.id, doc_kind: 'CONTRACT_SIGNED' }, 'virus.pdf', Buffer.from('MZ not a pdf'));
    expect(bad.body.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    const legalUpload = await ctx.upload('legal', { entity: 'contract', entity_id: contract.id, doc_kind: 'OTHER' }, 'x.pdf', PDF);
    expect(legalUpload.status).toBe(403);
    const dl = await ctx.app.inject({ method: 'GET', url: `/api/v1/documents/${doc.body.id}/download`, headers: { authorization: `Bearer ${await ctx.token('manager')}` } });
    expect(dl.statusCode).toBe(200);
    expect(dl.rawPayload.equals(PDF)).toBe(true);
    const rqDl = await ctx.app.inject({ method: 'GET', url: `/api/v1/documents/${doc.body.id}/download`, headers: { authorization: `Bearer ${await ctx.token('requestor')}` } });
    expect(rqDl.statusCode).toBe(403);
    expect(JSON.parse(rqDl.body).error.code).toBe('DOWNLOAD_NOT_ALLOWED');
    const guestDl = await ctx.app.inject({ method: 'GET', url: `/api/v1/documents/${doc.body.id}/download`, headers: { authorization: `Bearer ${await ctx.token('guest')}` } });
    expect(guestDl.statusCode).toBe(404);
    const audit = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'document.downloaded' AND entity_id = $1`, [doc.body.id]);
    expect(audit.rows[0].n).toBe(1);
  });

  it('records deliveries within ordered quantity and accepts them under maker-checker, linking the payment milestone', async () => {
    const D = '/api/v1/deliveries';
    const lineId = contract.lines[0].id;
    const detail = (await ctx.api('buyer1', 'GET', `${D}/contract/${contract.id}`)).body;
    expect(detail.lines[0]).toMatchObject({ contract_line_id: lineId, ordered: '10.000', received: '0.000', remaining: '10.000' });
    // quyền và phạm vi
    expect((await ctx.api('requestor', 'GET', `${D}/contract/${contract.id}`)).status).toBe(403);
    expect((await ctx.api('buyer3', 'GET', `${D}/contract/${contract.id}`)).status).toBe(404);
    expect((await ctx.api('auditor', 'POST', `${D}/contract/${contract.id}/deliveries`, { delivery_date: isoDate(-1), lines: [{ contract_line_id: lineId, quantity: '1' }] })).status).toBe(403);
    // kiểm tra dữ liệu
    const future = await ctx.api('buyer1', 'POST', `${D}/contract/${contract.id}/deliveries`, { delivery_date: isoDate(5), lines: [{ contract_line_id: lineId, quantity: '1' }] });
    expect(future.body.error.code).toBe('DELIVERY_DATE_IN_FUTURE');
    const zero = await ctx.api('buyer1', 'POST', `${D}/contract/${contract.id}/deliveries`, { delivery_date: isoDate(-1), lines: [{ contract_line_id: lineId, quantity: '0' }] });
    expect(zero.body.error.code).toBe('INVALID_QUANTITY');
    const foreign = await ctx.api('buyer1', 'POST', `${D}/contract/${contract.id}/deliveries`, { delivery_date: isoDate(-1), lines: [{ contract_line_id: '00000000-0000-4000-8000-000000000000', quantity: '1' }] });
    expect(foreign.body.error.code).toBe('INVALID_CONTRACT_LINE');
    // giao 6/10 rồi 5 nữa thì vượt
    const d1 = await ctx.api('buyer1', 'POST', `${D}/contract/${contract.id}/deliveries`, { delivery_date: isoDate(-2), delivered_by: 'NCC giao hàng', lines: [{ contract_line_id: lineId, quantity: '6', condition: 'GOOD' }] });
    expect(d1.status, JSON.stringify(d1.body)).toBe(201);
    expect(d1.body.code).toMatch(/^DLV-\d{4}-\d{4}$/);
    const over = await ctx.api('buyer1', 'POST', `${D}/contract/${contract.id}/deliveries`, { delivery_date: isoDate(-1), lines: [{ contract_line_id: lineId, quantity: '5' }] });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('OVER_DELIVERY');
    // nghiệm thu hàng hoá phải có phiếu giao
    const milestoneId = contract.milestones[0].id;
    const none = await ctx.api('buyer1', 'POST', `${D}/contract/${contract.id}/acceptances`, { acceptance_type: 'GOODS' });
    expect(none.body.error.code).toBe('NO_DELIVERY');
    const a1 = await ctx.api('manager', 'POST', `${D}/contract/${contract.id}/acceptances`, { acceptance_type: 'GOODS', delivery_ids: [d1.body.id], milestone_id: milestoneId, note: 'Nghiệm thu đợt 1' });
    expect(a1.status, JSON.stringify(a1.body)).toBe(201);
    expect(a1.body).toMatchObject({ status: 'SUBMITTED' });
    expect((await ctx.api('manager', 'POST', `${D}/contract/${contract.id}/acceptances`, { acceptance_type: 'GOODS', delivery_ids: [d1.body.id] })).body.error.code).toBe('DELIVERY_ALREADY_IN_ACCEPTANCE');
    expect((await ctx.api('buyer1', 'POST', `${D}/${d1.body.id}/cancel`, { reason: 'Nhập nhầm' })).body.error.code).toBe('DELIVERY_IN_ACCEPTANCE');
    // Maker-Checker
    const sod = await ctx.api('manager', 'POST', `${D}/acceptances/${a1.body.id}/decision`, { decision: 'accept' });
    expect(sod.status).toBe(403);
    expect(sod.body.error.code).toBe('SOD_VIOLATION');
    expect((await ctx.api('buyer1', 'POST', `${D}/acceptances/${a1.body.id}/decision`, { decision: 'accept' })).status).toBe(403);
    expect((await ctx.api('director', 'POST', `${D}/acceptances/${a1.body.id}/decision`, { decision: 'reject' })).body.error.code).toBe('COMMENT_REQUIRED');
    const ok = await ctx.api('director', 'POST', `${D}/acceptances/${a1.body.id}/decision`, { decision: 'accept', comment: 'Đạt yêu cầu' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('ACCEPTED');
    expect((await ctx.api('director', 'POST', `${D}/acceptances/${a1.body.id}/decision`, { decision: 'accept' })).body.error.code).toBe('ACCEPTANCE_NOT_PENDING');
    const ref = await ctx.pool.query('SELECT acceptance_ref FROM payment_milestones WHERE id = $1', [milestoneId]);
    expect(ref.rows[0].acceptance_ref).toBe(a1.body.code);
    // phiếu chưa nghiệm thu thì huỷ được và số lượng còn lại được hoàn
    const d2 = await ctx.api('buyer1', 'POST', `${D}/contract/${contract.id}/deliveries`, { delivery_date: isoDate(-1), lines: [{ contract_line_id: lineId, quantity: '4', condition: 'DAMAGED' }] });
    expect(d2.status).toBe(201);
    expect((await ctx.api('buyer1', 'POST', `${D}/${d2.body.id}/cancel`, { reason: 'Hàng hư hỏng, trả lại NCC' })).status).toBe(200);
    const after = (await ctx.api('buyer1', 'GET', `${D}/contract/${contract.id}`)).body;
    expect(after.lines[0]).toMatchObject({ received: '6.000', remaining: '4.000' });
    expect(after.deliveries.map((x: any) => x.status).sort()).toEqual(['CANCELLED', 'RECORDED']);
    // chặn thanh toán khi mốc chưa nghiệm thu: mốc 2 chưa có biên bản đã chấp nhận
    const m2Id = contract.milestones[1].id;
    const pay = { payment_type: 'PARTIAL', request_date: isoDate(0), amount: '1000' };
    const blocked = await ctx.api('buyer1', 'POST', `${CT}/milestones/${m2Id}/payments`, pay);
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(422);
    expect(blocked.body.error.code).toBe('ACCEPTANCE_REQUIRED');
    // hoàn tiền không bị chặn bởi nghiệm thu (bị chặn vì lý do khác)
    expect((await ctx.api('buyer1', 'POST', `${CT}/milestones/${m2Id}/payments`, { ...pay, payment_type: 'REFUND' })).body.error.code).toBe('REFUND_EXCEEDS_PAID');
    // đổi cài đặt qua Maker-Checker: người đề xuất không tự duyệt, người khác duyệt mới có hiệu lực
    const MS = '/api/v1/master/control-settings';
    expect((await ctx.api('buyer1', 'POST', `${MS}/proposals`, { setting_key: 'payment.require_acceptance', new_value: false, reason: 'Thử nghiệm' })).status).toBe(403);
    expect((await ctx.api('admin', 'POST', `${MS}/proposals`, { setting_key: 'committee.threshold_vnd', new_value: false, reason: 'Không được phép' })).body.error.code).toBe('SETTING_NOT_CONTROLLED');
    expect((await ctx.api('admin', 'POST', `${MS}/proposals`, { setting_key: 'payment.require_acceptance', new_value: true, reason: 'Không đổi gì' })).body.error.code).toBe('NO_CHANGE');
    const prop = await ctx.api('admin', 'POST', `${MS}/proposals`, { setting_key: 'payment.require_acceptance', new_value: false, reason: 'Kiểm thử luồng tắt kiểm soát' });
    expect(prop.status, JSON.stringify(prop.body)).toBe(200);
    expect((await ctx.api('admin', 'POST', `${MS}/proposals/${prop.body.id}/decision`, { decision: 'approve' })).status).toBe(403);
    expect((await ctx.api('buyer1', 'POST', `${CT}/milestones/${m2Id}/payments`, pay)).body.error.code).toBe('ACCEPTANCE_REQUIRED');
    const okp = await ctx.api('director', 'POST', `${MS}/proposals/${prop.body.id}/decision`, { decision: 'approve', comment: 'Đồng ý để thử' });
    expect(okp.status, JSON.stringify(okp.body)).toBe(200);
    const allowed = await ctx.api('buyer1', 'POST', `${CT}/milestones/${m2Id}/payments`, pay);
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(201);
    // bật lại qua Maker-Checker
    const back = await ctx.api('admin', 'POST', `${MS}/proposals`, { setting_key: 'payment.require_acceptance', new_value: true, reason: 'Bật lại kiểm soát' });
    expect((await ctx.api('director', 'POST', `${MS}/proposals/${back.body.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await ctx.api('buyer1', 'POST', `${CT}/milestones/${m2Id}/payments`, pay)).body.error.code).toBe('ACCEPTANCE_REQUIRED');
    // huỷ yêu cầu thử nghiệm để không ảnh hưởng bước đóng hợp đồng
    const pid = allowed.body.payment_id;
    const pv = (await ctx.pool.query('SELECT version FROM payments WHERE id = $1', [pid])).rows[0].version;
    expect((await ctx.api('buyer1', 'POST', `${CT}/payments/${pid}/actions`, { action: 'cancel', version: pv, comment: 'Huỷ yêu cầu thử nghiệm' })).status).toBe(200);
    // biên bản chung (không gắn mốc) chỉ mở khoá thanh toán FINAL, không mở PARTIAL
    const d3 = await ctx.api('buyer1', 'POST', `${D}/contract/${contract.id}/deliveries`, { delivery_date: isoDate(-1), lines: [{ contract_line_id: lineId, quantity: '4', condition: 'GOOD' }] });
    expect(d3.status, JSON.stringify(d3.body)).toBe(201);
    const a3 = await ctx.api('manager', 'POST', `${D}/contract/${contract.id}/acceptances`, { acceptance_type: 'GOODS', delivery_ids: [d3.body.id], note: 'Nghiệm thu chung' });
    expect(a3.status, JSON.stringify(a3.body)).toBe(201);
    expect((await ctx.api('director', 'POST', `${D}/acceptances/${a3.body.id}/decision`, { decision: 'accept', comment: 'Đạt' })).status).toBe(200);
    expect((await ctx.api('buyer1', 'POST', `${CT}/milestones/${m2Id}/payments`, pay)).body.error.code).toBe('ACCEPTANCE_REQUIRED');
    const fin = await ctx.api('buyer1', 'POST', `${CT}/milestones/${m2Id}/payments`, { ...pay, payment_type: 'FINAL' });
    expect(fin.status, JSON.stringify(fin.body)).toBe(201);
    const fv = (await ctx.pool.query('SELECT version FROM payments WHERE id = $1', [fin.body.payment_id])).rows[0].version;
    expect((await ctx.api('buyer1', 'POST', `${CT}/payments/${fin.body.payment_id}/actions`, { action: 'cancel', version: fv, comment: 'Huỷ yêu cầu thử nghiệm' })).status).toBe(200);
    const sa = await ctx.pool.query(`SELECT action FROM audit_logs WHERE action LIKE 'config.control_setting%' ORDER BY id`);
    expect(sa.rows.map((x) => x.action)).toEqual(expect.arrayContaining(['config.control_setting_proposed', 'config.control_setting_changed', 'config.control_setting_proposal_approved']));
    // audit
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity_id IN ($1,$2) ORDER BY id`, [d1.body.id, a1.body.id]);
    expect(audit.rows.map((x) => x.action)).toEqual(['delivery.recorded', 'acceptance.submitted', 'acceptance.accepted']);
  });

  it('closes the contract only after payments are settled and keeps the audit chain valid', async () => {
    const r = await ctx.api('buyer1', 'POST', `${CT}/${contract.id}/actions`, { action: 'cancel', version: contract.version, reason: 'Thử huỷ' });
    expect(r.status).toBe(409);
    const chain = await ctx.api('auditor', 'GET', '/api/v1/audit-logs/verify');
    expect(chain.status).toBe(200);
    expect(chain.body.valid).toBe(true);
  });
});

describe('TTMS / PO: one TTMS can cover several PRs and child PRs', () => {
  it('combines lines from different PRs (including a child PR) in one TTMS and checks each PR separately', async () => {
    const a = (await prWithLine('buyer1', '100000000', '2', '40000000')).lines[0];
    const bFull = await prWithLine('buyer1', '200000000', '4', '40000000');
    const b = bFull.lines[0];
    const childFull = await prWithLine('buyer1', '60000000', '1', '50000000');
    const child = childFull.lines[0];
    await ctx.pool.query('UPDATE purchase_requests SET parent_id = $1 WHERE id = $2', [bFull.id, childFull.id]);
    const mk = (l: any, q: string, price: string) => ({ pr_line_id: l.id, vendor_id: vendor, quantity: q, unit_price: price, vat_rate: '10' });
    // PR a: 2 x 40tr = 80tr (+VAT 88tr <= 100tr); PR b: 4 x 40tr = 160tr (+VAT 176tr <= 200tr); child: 1 x 50tr (+VAT 55tr <= 60tr)
    const ok = await ctx.api('buyer1', 'POST', T, { title: 'TTMS gộp nhiều PR', lines: [mk(a, '2', '40000000'), mk(b, '4', '40000000'), mk(child, '1', '50000000')] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.lines).toHaveLength(3);
    expect(new Set(ok.body.lines.map((l: any) => l.pr_line_id))).toEqual(new Set([a.id, b.id, child.id]));
    expect(ok.body.total_vnd).toBe(String(88_000_000 + 176_000_000 + 55_000_000));
    // Ngân sách kiểm tra riêng từng PR: một PR vượt thì cả TTMS bị từ chối, dù PR kia hợp lệ
    const okPr = (await prWithLine('buyer1', '100000000', '1', '40000000')).lines[0];
    const overPr = (await prWithLine('buyer1', '100000000', '3', '40000000')).lines[0]; // 3 x 40tr + VAT = 132tr > 100tr
    const over = await ctx.api('buyer1', 'POST', T, { title: 'TTMS vượt ngân sách một PR', lines: [mk(okPr, '1', '40000000'), mk(overPr, '3', '40000000')] });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('PR_BUDGET_EXCEEDED');
  });
});

describe('TTMS / PO: lump-sum PRs without unit cost per item', () => {
  const newPr = async (budget: string) => {
    const r = await ctx.api('buyer1', 'POST', PR, {
      title: 'PR gói trọn gói', pr_type: 'it', expense_type: 'CAPEX', category_id: catHw, budget_amount: budget, currency: 'VND',
      deadline: isoDate(30), pic_id: await ctx.userId('buyer1'),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body;
  };

  it('uses the PR budget as the package value: no item lines or unit cost needed, budget still enforced per PR', async () => {
    const pr = await newPr('500000000');
    const child = await newPr('300000000');
    await ctx.pool.query('UPDATE purchase_requests SET parent_id = $1 WHERE id = $2', [pr.id, child.id]);
    const body = (lines: any[]) => ({ title: 'TTMS gói hạ tầng', lines });
    // Vượt ngân sách PR: 600tr > 500tr
    const over = await ctx.api('buyer1', 'POST', T, body([{ pr_id: pr.id, vendor_id: vendor, quantity: '1', unit_price: '600000000' }]));
    expect(over.body.error.code).toBe('PR_BUDGET_EXCEEDED');
    // Gói của PR (500tr) và của PR con (300tr) trong một TTMS, không VAT
    const ok = await ctx.api('buyer1', 'POST', T, body([
      { pr_id: pr.id, vendor_id: vendor, quantity: '1', unit_price: '500000000' },
      { pr_id: child.id, vendor_id: vendor, quantity: '1', unit_price: '300000000' },
    ]));
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.total_vnd).toBe('800000000');
    const lines = await ctx.pool.query('SELECT pr_id, item_name, quantity::text AS q, est_unit_price::text AS p, est_amount::text AS a FROM pr_line_items WHERE pr_id = ANY($1::uuid[]) ORDER BY pr_id', [[pr.id, child.id]]);
    expect(lines.rowCount).toBe(2);
    for (const l of lines.rows) expect(l.q).toBe('1.000');
    // Tạo dòng gói được ghi audit
    const audit = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'pr.package_line_created' AND entity_id = ANY($1::text[])`, [[pr.id, child.id]]);
    expect(audit.rows[0].n).toBe(2);
    // Gói đã dùng hết số lượng: không lập TTMS thứ hai trên cùng gói
    const again = await ctx.api('buyer1', 'POST', T, body([{ pr_id: pr.id, vendor_id: vendor, quantity: '1', unit_price: '1000' }]));
    expect(again.body.error.code).toBe('QTY_EXCEEDS_AVAILABLE');
  });

  it('rejects a whole-PR reference when the PR already has item lines, and ambiguous line references', async () => {
    const withLines = await prWithLine('buyer1', '100000000', '2', '10000000');
    const r1 = await ctx.api('buyer1', 'POST', T, { title: 'TTMS thử', lines: [{ pr_id: withLines.id, vendor_id: vendor, quantity: '2', unit_price: '10000000' }] });
    expect(r1.status, JSON.stringify(r1.body)).toBe(409);
    expect(r1.body.error.code).toBe('PR_HAS_LINES');
    const r2 = await ctx.api('buyer1', 'POST', T, { title: 'TTMS thử', lines: [{ pr_id: withLines.id, pr_line_id: withLines.lines[0].id, vendor_id: vendor, quantity: '2', unit_price: '10000000' }] });
    expect(r2.body.error.code).toBe('LINE_REF_REQUIRED');
    const foreign = await ctx.api('buyer3', 'POST', T, { title: 'TTMS thử', lines: [{ pr_id: withLines.id, vendor_id: vendor, quantity: '1', unit_price: '1' }] });
    expect(foreign.body.error.code).toBe('INVALID_PR_LINE');
  });
});
