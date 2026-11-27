import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

let ctx: Ctx;
let categoryId: string;
beforeAll(async () => {
  ctx = await createCtx();
  categoryId = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

const PR = '/api/v1/prs';
const act = (u: string, pr: any, action: string, comment?: string) =>
  ctx.api(u, 'POST', `${PR}/${pr.id}/transitions`, { action, version: pr.version, ...(comment ? { comment } : {}) });
const get = async (u: string, id: string) => (await ctx.api(u, 'GET', `${PR}/${id}`)).body;
const item = (pr: any, nameStart: string) => pr.intake.checklist.items.find((x: any) => x.name.startsWith(nameStart));
const ms = (pr: any, code: string) => pr.sla.milestones.find((x: any) => x.code === code);
const today = isoDate(0);

async function submittedPr(budget = '500000000', extra: Record<string, unknown> = {}) {
  const c = await ctx.api('buyer1', 'POST', PR, {
    title: 'Thiết bị kiểm thử tiếp nhận', pr_type: 'it', expense_type: 'CAPEX', category_id: categoryId,
    budget_amount: budget, currency: 'VND', deadline: isoDate(45), pic_id: await ctx.userId('buyer1'), ...extra,
  });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  const s = await act('buyer1', c.body, 'submit');
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  return s.body;
}

async function acceptAllMandatory(pr: any, user = 'buyer1') {
  for (const it of pr.intake.checklist.items.filter((x: any) => x.requirement === 'MANDATORY' && x.status !== 'ACCEPTED')) {
    const r = await ctx.api(user, 'PATCH', `${PR}/${pr.id}/checklist/${it.id}`, { status: 'ACCEPTED' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  return get(user, pr.id);
}

describe('Intake checklist and decision', () => {
  it('generates the checklist from matching templates and a 15-milestone SLA baseline on submit', async () => {
    const pr = await submittedPr();
    const names = pr.intake.checklist.items.map((x: any) => x.name);
    expect(names).toEqual(expect.arrayContaining([
      'Tờ trình nhu cầu (TTNS) đã được phê duyệt', 'Ý kiến thẩm định kỹ thuật của Khối CNTT',
    ]));
    expect(names).not.toContain('Phương án lựa chọn nhà cung cấp'); // < 1 tỷ: không áp mẫu giá trị lớn
    expect(pr.intake.checklist.missing_mandatory).toBe(4);           // 3 chung + 1 CNTT
    expect(pr.intake.checklist.complete).toBe(false);
    expect(pr.sla.milestones).toHaveLength(15);
    expect(ms(pr, 'INTAKE')).toMatchObject({ status: 'IN_PROGRESS', actual_start: today, target_days: 2 });
    expect(ms(pr, 'COMMITTEE_APPROVAL').status).toBe('SKIPPED');     // dưới ngưỡng HĐQLMS
    expect(pr.sla.summary.target_total_days).toBe(88);               // 95 - 7 (mốc HĐQLMS)

    const big = await submittedPr('1500000000');
    expect(big.intake.checklist.items.map((x: any) => x.name)).toContain('Phương án lựa chọn nhà cung cấp');
    expect(ms(big, 'COMMITTEE_APPROVAL').status).toBe('NOT_STARTED');
  });

  it('enforces who may set each checklist status', async () => {
    const pr = await submittedPr();
    const ttns = item(pr, 'Tờ trình nhu cầu');
    const url = `${PR}/${pr.id}/checklist/${ttns.id}`;
    expect((await ctx.api('buyer1', 'PATCH', url, { status: 'SUBMITTED' })).body.error.code).toBe('EVIDENCE_REQUIRED');
    expect((await ctx.api('buyer1', 'PATCH', url, { status: 'SUBMITTED', note: 'Bản scan gửi qua email' })).status).toBe(200);
    expect((await ctx.api('buyer1', 'PATCH', url, { status: 'NEED_REVISION' })).body.error.code).toBe('COMMENT_REQUIRED');
    const na = await ctx.api('buyer1', 'PATCH', url, { status: 'NOT_APPLICABLE' });
    expect(na.status).toBe(422);
    expect(na.body.error.code).toBe('MANDATORY_NOT_APPLICABLE');
    const waiveBuyer = await ctx.api('buyer1', 'PATCH', url, { status: 'WAIVED', note: 'Đã có phê duyệt chủ trương' });
    expect(waiveBuyer.status).toBe(403);
    expect(waiveBuyer.body.error.code).toBe('WAIVER_NOT_ALLOWED');
    expect((await ctx.api('lead.it', 'PATCH', url, { status: 'WAIVED' })).body.error.code).toBe('REASON_REQUIRED');
    expect((await ctx.api('lead.it', 'PATCH', url, { status: 'WAIVED', note: 'Đã có phê duyệt chủ trương' })).status).toBe(200);
    // Người ngoài nhóm không thấy PR -> 404
    expect((await ctx.api('buyer3', 'PATCH', url, { status: 'ACCEPTED' })).status).toBe(404);
    // Tài liệu phải thuộc chính PR này
    const other = await submittedPr();
    const up = await ctx.upload('buyer1', { entity: 'pr', entity_id: other.id, doc_kind: 'OTHER' }, 'x.pdf', Buffer.from('%PDF-1.4\n%%EOF\n'));
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const wrongDoc = await ctx.api('buyer1', 'PATCH', `${PR}/${pr.id}/checklist/${item(pr, 'Dự toán').id}`, { status: 'SUBMITTED', document_id: up.body.id });
    expect(wrongDoc.body.error.code).toBe('INVALID_DOCUMENT');
    // Mục bổ sung thủ công
    const add = await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/checklist`, { name: 'Giấy phép đặc thù', requirement: 'OPTIONAL' });
    expect(add.status).toBe(201);
    expect(item(add.body, 'Giấy phép đặc thù').status).toBe('MISSING');
  });

  it('blocks ACCEPT while mandatory items are open; ACCEPT completes the INTAKE milestone', async () => {
    let pr = await submittedPr();
    const early = await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'ACCEPT', version: pr.version });
    expect(early.status).toBe(422);
    expect(early.body.error.code).toBe('INTAKE_INCOMPLETE');
    expect((await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'ACCEPT_WITH_CONDITIONS', version: pr.version })).body.error.code)
      .toBe('CONDITIONS_REQUIRED');
    expect((await ctx.api('requestor', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'ACCEPT', version: pr.version })).status).toBe(404);

    pr = await acceptAllMandatory(pr);
    expect(pr.intake.checklist.complete).toBe(true);
    expect(pr.docs_complete_date).toBe(today);
    const stale = await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'ACCEPT', version: pr.version - 1 });
    expect(stale.status).toBe(409);
    const ok = await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'ACCEPT', comment: 'Đủ hồ sơ', version: pr.version });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    pr = ok.body;
    expect(pr.accepted_date).toBe(today);
    expect(pr.intake.latest_decision).toMatchObject({ decision: 'ACCEPT', missing_mandatory: 0 });
    expect(ms(pr, 'INTAKE')).toMatchObject({ status: 'DONE', actual_end: today, state: 'DONE_ON_TIME', elapsed_days: 0 });
    expect(ms(pr, 'REQUIREMENT_CLARIFY')).toMatchObject({ status: 'IN_PROGRESS', actual_start: today, state: 'ON_TRACK' });
    expect((await act('buyer1', pr, 'advance')).body.status).toBe('RFQ');
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY id`, [pr.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['pr.checklist_updated', 'pr.intake_decided', 'pr.sla_milestone_completed']));
  });

  it('ACCEPT_WITH_CONDITIONS allows open items and records the conditions', async () => {
    const pr = await submittedPr();
    const r = await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, {
      decision: 'ACCEPT_WITH_CONDITIONS', conditions: 'Bổ sung bản gốc TTNS trước khi trình TTMS', version: pr.version,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.intake.latest_decision).toMatchObject({ decision: 'ACCEPT_WITH_CONDITIONS', missing_mandatory: 4 });
    expect(r.body.docs_complete_date).toBeNull();
    expect((await act('buyer1', r.body, 'advance')).status).toBe(200);
  });

  it('RETURN sends the PR back to DRAFT with an automatic requester pause; resubmission ends it without duplicating the checklist', async () => {
    let pr = await submittedPr();
    const n = pr.intake.checklist.items.length;
    expect((await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'RETURN', version: pr.version })).body.error.code).toBe('COMMENT_REQUIRED');
    const r = await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'RETURN', comment: 'Thiếu đặc tả kỹ thuật', version: pr.version });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    pr = r.body;
    expect(pr.status).toBe('DRAFT');
    expect(pr.sla.pauses).toHaveLength(1);
    expect(pr.sla.pauses[0]).toMatchObject({ waiting_party: 'REQUESTOR', status: 'APPROVED', end_date: null, milestone_code: 'INTAKE' });
    pr = (await act('buyer1', pr, 'submit')).body;
    expect(pr.status).toBe('SUBMITTED');
    expect(pr.intake.checklist.items).toHaveLength(n);
    expect(pr.sla.pauses[0].end_date).toBe(today);
    expect(ms(pr, 'INTAKE').status).toBe('IN_PROGRESS'); // SLA không bị lập lại
  });

  it('REJECT needs pr.cancel and stops the SLA clock', async () => {
    const pr = await submittedPr();
    const body = { decision: 'REJECT', comment: 'Nhu cầu trùng với PR khác', version: pr.version };
    expect((await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, body)).status).toBe(403);
    const r = await ctx.api('manager', 'POST', `${PR}/${pr.id}/intake-decisions`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe('CANCELLED');
    expect(r.body.sla.milestones.every((m: any) => ['SKIPPED', 'DONE'].includes(m.status))).toBe(true);
    expect(r.body.sla.summary.completed).toBe(true);
    expect(ms(r.body, 'INTAKE').skip_reason).toBe('PR_CANCELLED');
    // Không còn quyết định được nữa
    expect((await ctx.api('manager', 'POST', `${PR}/${pr.id}/intake-decisions`, { ...body, version: r.body.version })).body.error.code).toBe('INTAKE_NOT_PENDING');
  });
});

describe('SLA milestones and pauses', () => {
  async function acceptedPr() {
    let pr = await submittedPr();
    pr = await acceptAllMandatory(pr);
    return (await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'ACCEPT', version: pr.version })).body;
  }

  it('pauses need a different approver (maker-checker) and must be ended before completing the milestone', async () => {
    let pr = await acceptedPr();
    const base = `${PR}/${pr.id}/sla`;
    const req = await ctx.api('buyer1', 'POST', `${base}/pauses`, { waiting_party: 'VENDOR', reason: 'Chờ NCC làm rõ phạm vi' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    expect((await ctx.api('buyer1', 'POST', `${base}/pauses`, { waiting_party: 'IT', reason: 'Chờ CNTT xác nhận' })).body.error.code).toBe('PAUSE_OPEN');
    const pauseId = req.body.sla.pauses[0].id;
    expect(req.body.sla.pauses[0]).toMatchObject({ milestone_code: 'REQUIREMENT_CLARIFY', status: 'PENDING' });
    expect((await ctx.api('buyer1', 'POST', `${base}/pauses/${pauseId}/decision`, { decision: 'approve' })).status).toBe(403);
    expect((await ctx.api('lead.it', 'POST', `${base}/pauses/${pauseId}/decision`, { decision: 'reject' })).body.error.code).toBe('COMMENT_REQUIRED');
    expect((await ctx.api('lead.it', 'POST', `${base}/pauses/${pauseId}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await ctx.api('lead.it', 'POST', `${base}/pauses/${pauseId}/decision`, { decision: 'approve' })).body.error.code).toBe('PAUSE_DECIDED');

    const blocked = await ctx.api('buyer1', 'POST', `${base}/milestones/REQUIREMENT_CLARIFY/complete`, {});
    expect(blocked.body.error.code).toBe('PAUSE_OPEN');
    expect((await ctx.api('buyer1', 'POST', `${base}/pauses/${pauseId}/end`, { end_date: isoDate(1) })).body.error.code).toBe('INVALID_END');
    expect((await ctx.api('buyer1', 'POST', `${base}/pauses/${pauseId}/end`, {})).status).toBe(200);
    expect((await ctx.api('buyer1', 'POST', `${base}/milestones/REQUIREMENT_CLARIFY/complete`, { date: isoDate(1) })).body.error.code).toBe('FUTURE_DATE');
    expect((await ctx.api('buyer1', 'POST', `${base}/milestones/RFQ/complete`, {})).body.error.code).toBe('MILESTONE_NOT_IN_PROGRESS');
    const done = await ctx.api('buyer1', 'POST', `${base}/milestones/REQUIREMENT_CLARIFY/complete`, {});
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    pr = done.body;
    expect(ms(pr, 'REQUIREMENT_CLARIFY')).toMatchObject({ status: 'DONE', owner_name: expect.any(String) });
    expect(ms(pr, 'SOURCING').status).toBe('IN_PROGRESS');
    expect(pr.sla.pauses[0]).toMatchObject({ status: 'APPROVED', end_date: today });

    // Tự phê duyệt tạm dừng của chính mình bị chặn
    const own = await ctx.api('lead.it', 'POST', `${base}/pauses`, { waiting_party: 'LEGAL', reason: 'Chờ Pháp chế góp ý' });
    expect(own.status).toBe(201);
    const ownId = own.body.sla.pauses.find((p: any) => p.status === 'PENDING').id;
    const self = await ctx.api('lead.it', 'POST', `${base}/pauses/${ownId}/decision`, { decision: 'approve' });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('MAKER_CHECKER');
  });

  it('skipping a milestone needs pr.assign and a reason; INTAKE cannot be skipped', async () => {
    const pr = await acceptedPr();
    const base = `${PR}/${pr.id}/sla/milestones`;
    expect((await ctx.api('buyer1', 'POST', `${base}/SOURCING/skip`, { reason: 'Mua lại từ NCC hiện hữu' })).status).toBe(403);
    expect((await ctx.api('lead.it', 'POST', `${base}/INTAKE/skip`, { reason: 'Không cần thiết' })).status).toBe(409); // đã DONE
    const r = await ctx.api('lead.it', 'POST', `${base}/SOURCING/skip`, { reason: 'Mua lại từ NCC hiện hữu' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(ms(r.body, 'SOURCING')).toMatchObject({ status: 'SKIPPED', skip_reason: 'Mua lại từ NCC hiện hữu', state: 'SKIPPED' });
    expect(ms(r.body, 'REQUIREMENT_CLARIFY').status).toBe('IN_PROGRESS');
    const r2 = await ctx.api('lead.it', 'POST', `${base}/REQUIREMENT_CLARIFY/skip`, { reason: 'Yêu cầu đã rõ ràng' });
    expect(ms(r2.body, 'RFQ').status).toBe('IN_PROGRESS'); // bỏ qua mốc SKIPPED, sang mốc kế tiếp chưa bắt đầu
  });

  it('demo data has consistent SLA records for every non-draft PR', async () => {
    const r = await ctx.pool.query(`
      SELECT pr.code, pr.status,
             count(*) FILTER (WHERE m.status = 'IN_PROGRESS') AS in_progress,
             count(*) AS total,
             bool_and(m.actual_end IS NULL OR m.actual_end <= CURRENT_DATE) AS no_future,
             bool_and(m.actual_end IS NULL OR m.actual_start IS NULL OR m.actual_end >= m.actual_start) AS ordered
        FROM purchase_requests pr JOIN pr_sla_milestones m ON m.pr_id = pr.id
       WHERE pr.code LIKE 'PR-%' GROUP BY pr.code, pr.status`);
    expect(r.rowCount).toBeGreaterThan(20);
    for (const row of r.rows) {
      expect(Number(row.total), row.code).toBe(15);
      expect(row.no_future && row.ordered, row.code).toBe(true);
      expect(Number(row.in_progress), row.code).toBe(['CLOSED', 'CANCELLED'].includes(row.status) ? 0 : 1);
    }
  });

  it('master SLA config: list, validation, permission', async () => {
    const r = await ctx.api('proc.admin', 'GET', '/api/v1/master/sla');
    expect(r.status).toBe(200);
    expect(r.body.milestones).toHaveLength(15);
    expect(r.body.milestones.find((m: any) => m.code === 'COMMITTEE_APPROVAL').committee_only).toBe(true);
    expect(r.body.rules.filter((x: any) => x.purchase_type === null && x.priority === null)).toHaveLength(15);
    const partial = [{ purchase_type: null, priority: null, milestone_code: 'INTAKE', target_days: 2 }];
    expect((await ctx.api('buyer1', 'PUT', '/api/v1/master/sla-rules', { items: partial })).status).toBe(403);
    const bad = await ctx.api('admin', 'PUT', '/api/v1/master/sla-rules', { items: partial });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('GENERIC_RULE_REQUIRED');
    const dup = await ctx.api('admin', 'PUT', '/api/v1/master/sla-rules', { items: [...partial, ...partial] });
    expect(dup.body.error.code).toBe('DUPLICATE_RULE');
    const tpl = await ctx.api('admin', 'GET', '/api/v1/master/checklist-templates');
    expect(tpl.body.items.find((t: any) => t.code === 'GENERAL').items).toHaveLength(5);
  });
});
