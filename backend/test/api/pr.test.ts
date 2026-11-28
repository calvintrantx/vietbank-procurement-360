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

/** Duyệt toàn bộ mục bắt buộc của checklist và ra quyết định ACCEPT (điều kiện để PR rời bước SUBMITTED). */
async function acceptIntake(user: string, pr: any) {
  for (const it of pr.intake.checklist.items.filter((x: any) => x.requirement === 'MANDATORY')) {
    const r = await ctx.api(user, 'PATCH', `${PR}/${pr.id}/checklist/${it.id}`, { status: 'ACCEPTED' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const fresh = (await ctx.api(user, 'GET', `${PR}/${pr.id}`)).body;
  const d = await ctx.api(user, 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'ACCEPT', version: fresh.version });
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  return d.body;
}
/** Chạy chuỗi action; 'accept' = tiếp nhận hồ sơ. */
async function flow(user: string, pr: any, actions: string[]) {
  for (const a of actions) {
    if (a === 'accept') { pr = await acceptIntake(user, pr); continue; }
    const r = await act(user, pr, a);
    expect(r.status, `${a}: ${JSON.stringify(r.body)}`).toBe(200);
    pr = r.body;
  }
  return pr;
}

async function newPr(user = 'buyer1', extra: Record<string, unknown> = {}) {
  const r = await ctx.api(user, 'POST', PR, {
    title: 'Mua sắm thiết bị kiểm thử', pr_type: 'it', expense_type: 'CAPEX', category_id: categoryId,
    budget_amount: '500000000', currency: 'VND', deadline: isoDate(30), pic_id: await ctx.userId(user), ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
}

describe('PR lifecycle with approval matrix and maker-checker', () => {
  it('creates a PR with a sequential code and DRAFT status', async () => {
    const pr = await newPr();
    expect(pr.code).toMatch(/^PR-\d{4}-\d{4}$/);
    expect(pr.status).toBe('DRAFT');
    expect(pr.budget_amount_vnd).toBe('500000000');
    expect(pr.allowed_actions).toContain('submit');
    expect(pr.history.map((h: any) => h.action)).toEqual(['create']);
  });

  it('validates required fields before submission', async () => {
    const r = await ctx.api('buyer1', 'POST', PR, { title: 'Thiếu thông tin', pr_type: 'it', expense_type: 'OPEX' });
    expect(r.status).toBe(201);
    const s = await act('buyer1', r.body, 'submit');
    expect(s.status).toBe(422);
    expect(s.body.error.details).toEqual(expect.arrayContaining(['category_id', 'deadline', 'budget_amount']));
  });

  it('runs the full flow DRAFT → CLOSED with 2-step approval (500M VND)', async () => {
    let pr = await newPr();
    pr = await act('buyer1', pr, 'submit').then((r) => r.body);
    // Chưa tiếp nhận hồ sơ thì không được chuyển bước
    const blocked = await act('buyer1', pr, 'advance');
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('INTAKE_NOT_ACCEPTED');
    pr = await flow('buyer1', pr, ['accept', 'advance', 'advance', 'advance', 'advance']);
    expect(pr.status).toBe('NEGOTIATION');
    expect(pr.received_date).toBeTruthy();
    // NEGOTIATION không được nhảy cóc sang CONTRACTING
    expect((await act('buyer1', pr, 'advance')).status).toBe(409);

    let r = await act('buyer1', pr, 'submit_for_approval');
    expect(r.status).toBe(200);
    pr = r.body;
    expect(pr.status).toBe('APPROVAL');
    expect(pr.approvals.map((a: any) => a.required_role_code)).toEqual(['MANAGER', 'DIRECTOR']);

    // Purchaser không có quyền phê duyệt
    expect((await act('buyer1', pr, 'approve')).status).toBe(403);
    // Giám đốc chưa thể duyệt khi bước 1 (Trưởng phòng) chưa xong
    const early = await act('director', pr, 'approve');
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe('APPROVER_ROLE_REQUIRED');

    const mgrView = await ctx.api('manager', 'GET', `${PR}/${pr.id}`);
    expect(mgrView.body.allowed_actions).toEqual(expect.arrayContaining(['approve', 'reject']));
    r = await act('manager', pr, 'approve');
    expect(r.status).toBe(200);
    pr = r.body;
    expect(pr.status).toBe('APPROVAL');

    // Ngân sách bị khoá sau khi trình duyệt
    const lock = await ctx.api('manager', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, budget_amount: '1' });
    expect(lock.status).toBe(409);
    expect(lock.body.error.code).toBe('FINANCIAL_LOCKED');

    r = await act('director', pr, 'approve');
    expect(r.status).toBe(200);
    pr = r.body;
    expect(pr.status).toBe('CONTRACTING');
    expect(pr.approvals.every((a: any) => a.status === 'approved')).toBe(true);

    for (const action of ['advance', 'advance', 'advance', 'advance']) {
      r = await act('buyer1', pr, action);
      expect(r.status).toBe(200);
      pr = r.body;
    }
    expect(pr.status).toBe('CLOSED');
    expect(pr.progress).toBe(100);
    expect(pr.closed_at).toBeTruthy();
    expect(pr.allowed_actions).toEqual([]);
    const edit = await ctx.api('buyer1', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, progress: 50 });
    expect(edit.status).toBe(409);
  });

  it('enforces maker-checker: the creator cannot approve their own PR', async () => {
    let pr = await newPr('manager', { budget_amount: '50000000' }); // < 100tr -> 1 bước MANAGER
    pr = await flow('manager', pr, ['submit', 'accept', 'advance', 'advance', 'advance', 'submit_for_approval']);
    expect(pr.status).toBe('APPROVAL');
    const r = await act('manager', pr, 'approve');
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('SOD_VIOLATION');
  });

  it('reject returns to NEGOTIATION, supersedes pending steps and opens a new round', async () => {
    let pr = await newPr('buyer2', { budget_amount: '2000000000' });
    pr = await flow('buyer2', pr, ['submit', 'accept', 'advance', 'advance', 'advance', 'submit_for_approval']);
    expect(pr.approvals).toHaveLength(3);
    expect((await act('manager', pr, 'reject')).status).toBe(400); // thiếu lý do
    let r = await act('manager', pr, 'reject', 'Cần bổ sung báo giá thứ 3');
    expect(r.status).toBe(200);
    pr = r.body;
    expect(pr.status).toBe('NEGOTIATION');
    expect(pr.approvals.map((a: any) => a.status)).toEqual(['rejected', 'superseded', 'superseded']);
    r = await act('buyer2', pr, 'submit_for_approval');
    expect(r.body.approvals.filter((a: any) => a.round_no === 2)).toHaveLength(3);
  });

  it('hold requires a reason and resume restores the previous status', async () => {
    let pr = await newPr();
    pr = await flow('buyer1', pr, ['submit', 'accept', 'advance']);
    expect(pr.status).toBe('RFQ');
    expect((await act('buyer1', pr, 'hold')).status).toBe(400);
    pr = (await act('buyer1', pr, 'hold', 'Chờ đơn vị yêu cầu xác nhận')).body;
    expect(pr.status).toBe('ON_HOLD');
    pr = (await act('buyer1', pr, 'resume')).body;
    expect(pr.status).toBe('RFQ');
  });

  it('only Manager/Director can cancel; reason required', async () => {
    let pr = await newPr();
    pr = (await act('buyer1', pr, 'submit')).body;
    expect((await act('buyer1', pr, 'cancel', 'Không còn nhu cầu')).status).toBe(403);
    expect((await act('manager', pr, 'cancel')).status).toBe(400);
    const r = await act('manager', pr, 'cancel', 'Không còn nhu cầu');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('CANCELLED');
    expect(r.body.cancel_reason).toBe('Không còn nhu cầu');
  });

  it('Requestor can create and submit but cannot edit after submission', async () => {
    let pr = (await ctx.api('requestor', 'POST', PR, {
      title: 'Đề nghị mua màn hình', pr_type: 'goods', expense_type: 'CAPEX', category_id: categoryId, budget_amount: '30000000', deadline: isoDate(20),
    })).body;
    expect(pr.status).toBe('DRAFT');
    const assign = await ctx.api('requestor', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, pic_id: await ctx.userId('buyer1') });
    expect(assign.status).toBe(403);
    pr = (await act('requestor', pr, 'submit')).body;
    expect(pr.status).toBe('SUBMITTED');
    const edit = await ctx.api('requestor', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, title: 'Đổi tên sau khi nộp' });
    expect(edit.status).toBe(403);
    expect(edit.body.error.code).toBe('PR_NOT_EDITABLE');
    expect((await act('requestor', pr, 'advance')).status).toBe(403);
  });
});

describe('PR editing rules', () => {
  it('detects concurrent edits with optimistic locking', async () => {
    const pr = await newPr();
    const [a, b] = await Promise.all([
      ctx.api('buyer1', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, progress: 10 }),
      ctx.api('buyer1', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, progress: 20 }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('generates unique codes under concurrent creation', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => newPr()));
    expect(new Set(results.map((r) => r.code)).size).toBe(10);
  });

  it('requires a reason to change an existing deadline and keeps history', async () => {
    const pr = await newPr();
    const noReason = await ctx.api('buyer1', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, deadline: isoDate(45) });
    expect(noReason.status).toBe(400);
    expect(noReason.body.error.code).toBe('DEADLINE_REASON_REQUIRED');
    const ok = await ctx.api('buyer1', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, deadline: isoDate(45), deadline_change_reason: 'Nhà cung cấp gia hạn báo giá' });
    expect(ok.status).toBe(200);
    expect(ok.body.deadline_changes).toHaveLength(1);
    expect(ok.body.deadline_changes[0].reason).toBe('Nhà cung cấp gia hạn báo giá');
  });

  it('converts foreign currency to VND with the snapshot rate (exact decimals)', async () => {
    const pr = await newPr('buyer1', { budget_amount: '1000.50', currency: 'USD' });
    expect(pr.fx_rate_to_vnd).toBe('26300.000000');
    expect(pr.budget_amount_vnd).toBe('26313150');
    expect((await ctx.api('buyer1', 'POST', PR, { title: 'Sai tiền tệ', pr_type: 'it', expense_type: 'OPEX', currency: 'XYZ' })).status).toBe(400);
  });

  it('Purchaser cannot reassign PIC; Team Lead can', async () => {
    const pr = await newPr();
    const b2 = await ctx.userId('buyer2');
    expect((await ctx.api('buyer1', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, pic_id: b2 })).status).toBe(403);
    const r = await ctx.api('lead.it', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, pic_id: b2, backup_pic_id: await ctx.userId('buyer1') });
    expect(r.status).toBe(200);
    expect(r.body.pic_id).toBe(b2);
    expect((await ctx.api('lead.it', 'PATCH', `${PR}/${pr.id}`, { version: r.body.version, backup_pic_id: b2 })).body.error.code).toBe('PIC_EQUALS_BACKUP');
  });

  it('deletes (soft) only DRAFT PRs', async () => {
    const pr = await newPr();
    expect((await ctx.api('buyer1', 'DELETE', `${PR}/${pr.id}`)).status).toBe(204);
    expect((await ctx.api('buyer1', 'GET', `${PR}/${pr.id}`)).status).toBe(404);
    const row = await ctx.pool.query('SELECT deleted_at FROM purchase_requests WHERE id = $1', [pr.id]);
    expect(row.rows[0].deleted_at).not.toBeNull(); // soft delete, dữ liệu còn
    let p2 = await newPr();
    p2 = (await act('buyer1', p2, 'submit')).body;
    expect((await ctx.api('buyer1', 'DELETE', `${PR}/${p2.id}`)).status).toBe(409);
  });

  it('grants and revokes record-level access for a Guest', async () => {
    const pr = await newPr('lead.it');
    const guest = await ctx.userId('guest');
    expect((await ctx.api('guest', 'GET', `${PR}/${pr.id}`)).status).toBe(404);
    expect((await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/grants`, { user_id: guest })).status).toBe(404); // buyer1 không thấy PR này
    expect((await ctx.api('lead.it', 'POST', `${PR}/${pr.id}/grants`, { user_id: guest })).status).toBe(204);
    const seen = await ctx.api('guest', 'GET', `${PR}/${pr.id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.budget_amount).toBeNull();
    expect((await ctx.api('lead.it', 'DELETE', `${PR}/${pr.id}/grants/${guest}`)).status).toBe(204);
    expect((await ctx.api('guest', 'GET', `${PR}/${pr.id}`)).status).toBe(404);
  });

  it('filters and paginates lists', async () => {
    const r = await ctx.api('manager', 'GET', `${PR}?status=RFQ,QUOTATION&page_size=2&page=1&sort=deadline&order=asc`);
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeLessThanOrEqual(2);
    expect(r.body.items.every((p: any) => ['RFQ', 'QUOTATION'].includes(p.status))).toBe(true);
    const overdue = await ctx.api('manager', 'GET', `${PR}?overdue=true&page_size=200`);
    expect(overdue.body.items.every((p: any) => p.is_overdue)).toBe(true);
  });
});

describe('Phiếu trình ký (PDF)', () => {
  it('returns a PDF with approval stamp; scope and audit enforced', async () => {
    let pr = await newPr('manager', { budget_amount: '50000000' });
    pr = await flow('manager', pr, ['submit', 'accept', 'advance', 'advance', 'advance', 'submit_for_approval']);
    const pending = await ctx.app.inject({ method: 'GET', url: `${PR}/${pr.id}/approval-sheet`, headers: { authorization: `Bearer ${await ctx.token('manager')}` } });
    expect(pending.statusCode).toBe(200);
    expect(pending.headers['content-type']).toBe('application/pdf');
    expect(pending.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pending.rawPayload.length).toBeGreaterThan(2000);
    expect((await ctx.app.inject({ method: 'GET', url: `${PR}/${pr.id}/approval-sheet` })).statusCode).toBe(401);
    const a = await ctx.pool.query(`SELECT 1 FROM audit_logs WHERE action = 'pr.approval_sheet_printed' AND entity_id = $1`, [pr.id]);
    expect(a.rowCount).toBeGreaterThan(0);
  });
});
