import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emit } from '../../src/modules/notifications/engine.js';
import { processOutbox, runReminders } from '../../src/modules/notifications/service.js';
import { simulatedTransport } from '../../src/modules/notifications/transport.js';
import { withTx } from '../../src/db/pool.js';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

let ctx: Ctx;
const N = '/api/v1/notifications';
const T = '/api/v1/tasks';
const PR = '/api/v1/prs';
let b1: string; let b2: string; let b1Email: string; let catHw: string;

beforeAll(async () => {
  ctx = await createCtx();
  [b1, b2] = await Promise.all([ctx.userId('buyer1'), ctx.userId('buyer2')]);
  b1Email = (await ctx.pool.query('SELECT email FROM users WHERE id = $1', [b1])).rows[0].email;
  catHw = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

const outboxFor = async (entityId: string) => (await ctx.pool.query('SELECT * FROM email_outbox WHERE entity_id = $1 ORDER BY created_at', [entityId])).rows;
const mine = async (u: string) => (await ctx.api(u, 'GET', `${N}/me?limit=200`)).body;

describe('Configuration and permissions', () => {
  it('seeds the two official mailboxes, bilingual templates and rules; only authorised roles can configure or send', async () => {
    const senders = await ctx.api('manager', 'GET', `${N}/senders`);
    expect(senders.status).toBe(200);
    expect(Object.fromEntries(senders.body.items.map((s: any) => [s.key, s.address]))).toMatchObject({
      PROCUREMENT: 'muasam@vietbank.com.vn', COMMITTEE: 'hoidongquanlymuasam@vietbank.com.vn',
    });
    const tpl = (await ctx.api('manager', 'GET', `${N}/templates`)).body.items;
    for (const code of ['TASK_ASSIGNED', 'TTMS_INTERNAL_APPROVED', 'TTMS_COMMITTEE_APPROVED', 'PAYMENT_OVERDUE']) {
      expect(tpl.filter((x: any) => x.code === code).map((x: any) => x.locale).sort()).toEqual(['en', 'vi']);
    }
    const rules = (await ctx.api('manager', 'GET', `${N}/rules`)).body.items;
    expect(rules.find((r: any) => r.code === 'TTMS_COMMITTEE_APPROVED')).toMatchObject({ sender_key: 'COMMITTEE', send_mode: 'REVIEW' });
    expect((await ctx.api('buyer1', 'GET', `${N}/rules`)).status).toBe(403);
    // System Admin cấu hình được mẫu nhưng không xem / duyệt email nghiệp vụ
    expect((await ctx.api('admin', 'GET', `${N}/templates`)).status).toBe(200);
    expect((await ctx.api('admin', 'GET', `${N}/outbox`)).status).toBe(403);
    expect((await ctx.api('buyer1', 'GET', `${N}/outbox`)).status).toBe(403);
  });

  it('versions templates, escapes variables and hides empty sections in the preview', async () => {
    const save = await ctx.api('manager', 'POST', `${N}/templates`, {
      code: 'TASK_COMPLETED', locale: 'vi', subject: '[Task] {{code}} xong\r\nBcc: x@y', body_html: '<p>{{title}}</p>{{#reason}}<p>Lý do: {{reason}}</p>{{/reason}}<script>alert(1)</script>', change_note: 'Rút gọn',
    });
    expect(save.status, JSON.stringify(save.body)).toBe(201);
    expect(save.body.version).toBe(2);
    const versions = (await ctx.api('manager', 'GET', `${N}/templates/TASK_COMPLETED/versions`)).body.items.filter((v: any) => v.locale === 'vi');
    expect(versions.map((v: any) => v.version)).toEqual([2, 1]);
    expect(versions[0].body_html).not.toContain('<script>');
    const pv = await ctx.api('manager', 'POST', `${N}/templates/TASK_COMPLETED/preview`, { locale: 'vi', vars: { title: '<b>Laptop</b>', reason: '' } });
    expect(pv.body.version).toBe(2);
    expect(pv.body.subject).toBe('[Task] PR-2026-0001 xong Bcc: x@y'); // không có xuống dòng -> không chèn được header
    expect(pv.body.body_html).toContain('&lt;b&gt;Laptop&lt;/b&gt;');
    expect(pv.body.body_html).not.toContain('Lý do');
    expect(pv.body.body_html).toContain('VIETBANK PROCUREMENT 360');
    const test = await ctx.api('manager', 'POST', `${N}/templates/TASK_COMPLETED/test`, { locale: 'en' });
    expect(test.status).toBe(201);
    const row = (await ctx.pool.query('SELECT to_addresses, status, subject FROM email_outbox WHERE id = $1', [test.body.id])).rows[0];
    expect(row.status).toBe('QUEUED');
    expect(row.subject.startsWith('[TEST] ')).toBe(true);
    expect(row.to_addresses).toEqual([(await ctx.pool.query(`SELECT email FROM users WHERE username = 'manager'`)).rows[0].email]);
  });
});

describe('Events, in-app notifications and the email queue', () => {
  let taskId: string;

  it('notifies the assignee (not the actor) in-app and queues an email; the queue sends it and audits', async () => {
    const t = await ctx.api('lead.it', 'POST', T, { title: 'Chuẩn bị hồ sơ RFQ', assignee_id: b1, deadline: isoDate(10) });
    expect(t.status).toBe(201);
    taskId = t.body.id;
    const n = (await mine('buyer1')).items.filter((x: any) => x.entity_id === taskId);
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ event: 'TASK_ASSIGNED', read_at: null });
    expect(n[0].title).toContain(t.body.code);
    expect(n[0].link).toMatch(new RegExp(`/#/tasks/${taskId}$`));
    expect((await mine('lead.it')).items.some((x: any) => x.entity_id === taskId)).toBe(false);
    const mails = await outboxFor(taskId);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ status: 'QUEUED', to_addresses: [b1Email], from_address: 'muasam@vietbank.com.vn', locale: 'vi' });

    const stats = await processOutbox(ctx.pool, simulatedTransport, 500);
    expect(stats.sent).toBeGreaterThanOrEqual(1);
    const sent = (await outboxFor(taskId))[0];
    expect(sent).toMatchObject({ status: 'SENT', provider: 'SIMULATED', attempts: 1 });
    expect(sent.provider_message_id).toMatch(/^SIM-/);
    const audit = await ctx.pool.query(`SELECT 1 FROM audit_logs WHERE action = 'email.sent' AND entity_id = $1`, [sent.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('marks notifications read and creates a task from a notification once', async () => {
    const before = await mine('buyer1');
    const n = before.items.find((x: any) => x.entity_id === taskId);
    expect((await ctx.api('buyer2', 'POST', `${N}/me/${n.id}/read`)).status).toBe(404); // không phải của mình
    expect((await ctx.api('buyer1', 'POST', `${N}/me/${n.id}/read`)).status).toBe(200);
    expect((await mine('buyer1')).unread).toBe(before.unread - 1);
    const task = await ctx.api('buyer1', 'POST', `${N}/me/${n.id}/task`, { deadline: isoDate(3) });
    expect(task.status, JSON.stringify(task.body)).toBe(201);
    expect(task.body.assignee_id).toBe(b1);
    expect((await ctx.api('buyer1', 'POST', `${N}/me/${n.id}/task`, {})).body.error.code).toBe('TASK_ALREADY_CREATED');
    await ctx.api('buyer1', 'POST', `${N}/me/read-all`);
    expect((await mine('buyer1')).unread).toBe(0);
  });

  it('never notifies people who cannot see the record, even if a rule targets their role', async () => {
    const rule = (await ctx.api('manager', 'GET', `${N}/rules`)).body.items.find((r: any) => r.code === 'TASK_ASSIGNED');
    const upd = await ctx.api('manager', 'PATCH', `${N}/rules/TASK_ASSIGNED`, { version: rule.version, recipients: { ...rule.recipients, cc: [{ type: 'role', value: 'REQUESTOR' }] } });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    expect((await ctx.api('manager', 'PATCH', `${N}/rules/TASK_ASSIGNED`, { version: rule.version, is_active: false })).body.error.code).toBe('VERSION_CONFLICT');
    expect((await ctx.api('manager', 'PATCH', `${N}/rules/TASK_ASSIGNED`, { version: upd.body.version, recipients: { to: [{ type: 'dynamic', value: 'nobody' }] } })).body.error.code).toBe('INVALID_RECIPIENT_SPEC');
    const t = await ctx.api('lead.it', 'POST', T, { title: 'Task nội bộ Mua sắm', assignee_id: b2 });
    expect((await mine('buyer2')).items.some((x: any) => x.entity_id === t.body.id)).toBe(true);
    expect((await mine('requestor')).items.some((x: any) => x.entity_id === t.body.id)).toBe(false);
    expect((await outboxFor(t.body.id)).flatMap((m: any) => m.cc_addresses)).toEqual([]);
    const back = await ctx.api('manager', 'PATCH', `${N}/rules/TASK_ASSIGNED`, { version: upd.body.version, recipients: rule.recipients });
    expect(back.status).toBe(200);
  });

  it('prevents duplicates with the dedupe key', async () => {
    const input = { event: 'TASK_ASSIGNED' as const, entity: 'task' as const, entityId: taskId, vars: { code: 'X', title: 'Y' }, dyn: { assignee: b1 }, dedupe: 'dup-test' };
    const first = await withTx(ctx.pool, (c) => emit(c, input));
    const second = await withTx(ctx.pool, (c) => emit(c, input));
    expect(first.emails).toHaveLength(1);
    expect(first.in_app).toBe(1);
    expect(second).toEqual({ in_app: 0, emails: [] });
  });

  it('retries failed deliveries with back-off, then marks FAILED and alerts the notification admins', async () => {
    const orig = (await ctx.pool.query('SELECT email FROM users WHERE id = $1', [b2])).rows[0].email;
    await ctx.pool.query(`UPDATE users SET email = 'buyer2@mail.invalid' WHERE id = $1`, [b2]);
    try {
      const t = await ctx.api('lead.it', 'POST', T, { title: 'Task gửi lỗi', assignee_id: b2 });
      let [m] = await outboxFor(t.body.id);
      expect(m.to_addresses).toEqual(['buyer2@mail.invalid']);
      await processOutbox(ctx.pool, simulatedTransport, 500);
      [m] = await outboxFor(t.body.id);
      expect(m).toMatchObject({ status: 'QUEUED', attempts: 1 });
      expect(m.last_error).toContain('SIMULATED_DELIVERY_FAILURE');
      expect(new Date(m.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
      await ctx.pool.query(`UPDATE email_outbox SET attempts = max_attempts - 1, next_attempt_at = now() WHERE id = $1`, [m.id]);
      await processOutbox(ctx.pool, simulatedTransport, 500);
      [m] = await outboxFor(t.body.id);
      expect(m).toMatchObject({ status: 'FAILED', attempts: 5 });
      const alert = (await mine('manager')).items.filter((x: any) => x.event === 'EMAIL_FAILED' && x.title.includes(m.subject.slice(0, 20)));
      expect(alert.length).toBeGreaterThanOrEqual(1);
      expect((await ctx.pool.query(`SELECT 1 FROM email_outbox WHERE event = 'EMAIL_FAILED'`)).rowCount).toBe(0); // chỉ thông báo trong ứng dụng
    } finally {
      await ctx.pool.query(`UPDATE users SET email = $2 WHERE id = $1`, [b2, orig]);
    }
  });
});

describe('Email queue robustness', () => {
  it('does not let one broken email block the queue', async () => {
    const t = await ctx.api('lead.it', 'POST', T, { title: 'Task kiểm tra hàng đợi', assignee_id: b1 });
    const [m] = await outboxFor(t.body.id);
    // Máy chủ thư trả mã quá dài -> lỗi khi lưu kết quả (ngoài nhánh retry thông thường)
    const odd = { name: 'ODD', send: async () => ({ messageId: 'x'.repeat(500) }) };
    const stats = await processOutbox(ctx.pool, odd, 500);
    expect(stats.failed).toBeGreaterThanOrEqual(1);
    const after = (await outboxFor(t.body.id))[0];
    expect(after).toMatchObject({ id: m.id, status: 'QUEUED', attempts: 1 });
    expect(after.last_error).toContain('PROCESSING_ERROR');
    expect(new Date(after.next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    await ctx.pool.query(`UPDATE email_outbox SET next_attempt_at = now() WHERE id = $1`, [m.id]);
    await processOutbox(ctx.pool, simulatedTransport, 500);
    expect((await outboxFor(t.body.id))[0].status).toBe('SENT');
  });
});

describe('Manual send, preview / edit / approve & send', () => {
  let prId: string; let emailId: string;

  beforeAll(async () => {
    const pr = await ctx.api('lead.it', 'POST', PR, {
      title: 'PR gửi email thủ công', pr_type: 'it', expense_type: 'OPEX', category_id: catHw, budget_amount: '10000000', currency: 'VND', deadline: isoDate(30), pic_id: b1,
    });
    expect(pr.status).toBe(201);
    prId = pr.body.id;
  });

  it('lets a sender compose for review; the composer cannot approve; reviewers edit safely; approval queues and sends', async () => {
    const r = await ctx.api('proc.admin', 'POST', `${N}/send`, { rule_code: 'MANUAL_PROCUREMENT', entity: 'pr', entity_id: prId, to_user_ids: [b1], message: 'Đề nghị bổ sung báo giá', review: true });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.status).toBe('PENDING_REVIEW');
    emailId = r.body.emails[0];
    let m = (await ctx.api('manager', 'GET', `${N}/outbox/${emailId}`)).body;
    expect(m).toMatchObject({ status: 'PENDING_REVIEW', from_address: 'muasam@vietbank.com.vn', to_addresses: [b1Email] });
    expect(m.body_html).toContain('Đề nghị bổ sung báo giá');
    expect((await ctx.api('proc.admin', 'POST', `${N}/outbox/${emailId}/approve`, { version: m.version })).body.error.code).toBe('MAKER_CHECKER');

    expect((await ctx.api('manager', 'PATCH', `${N}/outbox/${emailId}`, { version: m.version, to: ['someone@gmail.com'] })).body.error.code).toBe('INVALID_RECIPIENT');
    const reqEmail = (await ctx.pool.query(`SELECT email FROM users WHERE username = 'requestor'`)).rows[0].email;
    expect((await ctx.api('manager', 'PATCH', `${N}/outbox/${emailId}`, { version: m.version, cc: [reqEmail] })).body.error.code).toBe('RECIPIENT_NO_ACCESS');
    const ed = await ctx.api('manager', 'PATCH', `${N}/outbox/${emailId}`, { version: m.version, subject: 'Bổ sung báo giá\nBcc: x', body_html: '<p onclick="x()">Nội dung</p><script>alert(1)</script><a href="javascript:alert(1)">x</a>' });
    expect(ed.status, JSON.stringify(ed.body)).toBe(200);
    expect(ed.body.subject).toBe('Bổ sung báo giá Bcc: x');
    expect(ed.body.body_html).toBe('<p>Nội dung</p><a href="#">x</a>');
    m = ed.body;
    const ap = await ctx.api('manager', 'POST', `${N}/outbox/${emailId}/approve`, { version: m.version });
    expect(ap.status, JSON.stringify(ap.body)).toBe(200);
    expect(ap.body).toMatchObject({ status: 'QUEUED', reviewed_by: await ctx.userId('manager') });
    await processOutbox(ctx.pool, simulatedTransport, 500);
    expect((await ctx.api('manager', 'GET', `${N}/outbox/${emailId}`)).body.status).toBe('SENT');
    expect((await ctx.api('manager', 'POST', `${N}/outbox/${emailId}/cancel`, { version: ap.body.version, reason: 'Không cần' })).body.error.code).toBe('INVALID_STATUS');
    const rs = await ctx.api('manager', 'POST', `${N}/outbox/${emailId}/resend`);
    expect(rs.status).toBe(201);
    expect(rs.body).toMatchObject({ status: 'QUEUED', resend_of: emailId });
  });

  it('enforces Send As per mailbox and record access for manual email', async () => {
    const c = await ctx.api('manager', 'POST', `${N}/send`, { rule_code: 'MANUAL_COMMITTEE', entity: 'pr', entity_id: prId, to_user_ids: [b1] });
    expect(c.status).toBe(403);
    expect(c.body.error.code).toBe('SENDER_NOT_ALLOWED');
    const ok = await ctx.api('proc.admin', 'POST', `${N}/send`, { rule_code: 'MANUAL_COMMITTEE', entity: 'pr', entity_id: prId, to_user_ids: [b1] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.status).toBe('QUEUED');
    // Trưởng phòng không có quyền hộp thư HĐQLMS -> không thấy email đó trong hàng đợi
    expect((await ctx.api('manager', 'GET', `${N}/outbox/${ok.body.emails[0]}`)).status).toBe(404);
    expect((await ctx.api('proc.admin', 'GET', `${N}/outbox/${ok.body.emails[0]}`)).body.from_address).toBe('hoidongquanlymuasam@vietbank.com.vn');
    const noAccess = await ctx.api('proc.admin', 'POST', `${N}/send`, { rule_code: 'MANUAL_PROCUREMENT', entity: 'pr', entity_id: prId, to_user_ids: [await ctx.userId('requestor')] });
    expect(noAccess.body.error.code).toBe('RECIPIENT_NO_ACCESS');
    const cancel = await ctx.api('proc.admin', 'POST', `${N}/send`, { rule_code: 'MANUAL_PROCUREMENT', entity: 'pr', entity_id: prId, to_user_ids: [b1] });
    const m = (await ctx.api('manager', 'GET', `${N}/outbox/${cancel.body.emails[0]}`)).body;
    const cx = await ctx.api('manager', 'POST', `${N}/outbox/${m.id}/cancel`, { version: m.version, reason: 'Gửi nhầm' });
    expect(cx.body.status).toBe('CANCELLED');
  });
});

describe('Scheduled reminders', () => {
  it('sends 24h / 48h deadline reminders once, and every scan is idempotent', async () => {
    const t1 = await ctx.api('lead.it', 'POST', T, { title: 'Hạn ngày mai', assignee_id: b1, deadline: isoDate(1) });
    const t2 = await ctx.api('lead.it', 'POST', T, { title: 'Hạn ngày kia', assignee_id: b1, deadline: isoDate(2) });
    const first = await runReminders(ctx.pool);
    expect(first.deadline).toBeGreaterThanOrEqual(2);
    const n = (await mine('buyer1')).items.filter((x: any) => x.event === 'DEADLINE_DUE');
    expect(n.find((x: any) => x.entity_id === t1.body.id).title).toContain('24');
    expect(n.find((x: any) => x.entity_id === t2.body.id).title).toContain('48');
    const second = await runReminders(ctx.pool);
    expect(second).toEqual({ sla: 0, deadline: 0, approval: 0, contract: 0, payment: 0 });
  });

  it('warns about SLA breaches, expiring contracts and overdue payments, to people who can see them', async () => {
    const mgr = await ctx.userId('manager');
    const vendor = (await ctx.pool.query(`SELECT id FROM vendors WHERE code = 'NCC-00001'`)).rows[0].id;
    const ct = (await ctx.pool.query(
      `INSERT INTO contracts (code, doc_type, title, vendor_id, currency, fx_rate_to_vnd, status, effective_date, expiry_date, owner_id, created_by)
       VALUES ('CT-T-REM', 'CONTRACT', 'Hợp đồng kiểm thử nhắc hạn', $1, 'VND', 1, 'ACTIVE', $2, $3, $4, $4) RETURNING id`, [vendor, isoDate(-300), isoDate(20), mgr])).rows[0].id;
    const ms = (await ctx.pool.query(
      `INSERT INTO payment_milestones (code, contract_id, seq, description, planned_amount_before_vat, planned_total, planned_total_vnd, planned_date, owner_id, created_by)
       VALUES ('PAY-T-REM', $1, 1, 'Thanh toán đợt 1', 100, 100, 100, $2, $3, $3) RETURNING id`, [ct, isoDate(-3), mgr])).rows[0].id;
    const sla = (await ctx.pool.query(
      `SELECT m.pr_id, m.milestone_code, pr.pic_id FROM pr_sla_milestones m JOIN purchase_requests pr ON pr.id = m.pr_id
        WHERE m.status = 'IN_PROGRESS' AND pr.pic_id IS NOT NULL AND pr.status NOT IN ('CLOSED','CANCELLED') LIMIT 1`)).rows[0];
    await ctx.pool.query(`UPDATE pr_sla_milestones SET actual_start = $3 WHERE pr_id = $1 AND milestone_code = $2`, [sla.pr_id, sla.milestone_code, isoDate(-90)]);

    const r = await runReminders(ctx.pool);
    expect(r.contract).toBeGreaterThanOrEqual(1);
    expect(r.payment).toBeGreaterThanOrEqual(1);
    expect(r.sla).toBeGreaterThanOrEqual(1);
    const m = (await mine('manager')).items;
    const exp = m.find((x: any) => x.event === 'CONTRACT_EXPIRY' && x.entity_id === ct);
    expect(exp.title).toContain('20');
    expect(m.some((x: any) => x.event === 'PAYMENT_OVERDUE' && x.entity_id === ms)).toBe(true);
    // Quản trị thanh toán được nhận (có quyền xem thanh toán); người không có quyền xem hợp đồng thì không
    const pay = (await mine('payment.admin')).items;
    expect(pay.some((x: any) => x.event === 'PAYMENT_OVERDUE' && x.entity_id === ms)).toBe(true);
    expect((await mine('requestor')).items.some((x: any) => x.entity_id === ms || x.entity_id === ct)).toBe(false);
    const picUser = (await ctx.pool.query('SELECT username FROM users WHERE id = $1', [sla.pic_id])).rows[0].username;
    expect((await mine(picUser)).items.some((x: any) => x.event === 'SLA_BREACH' && x.entity_id === sla.pr_id)).toBe(true);
    expect(await runReminders(ctx.pool)).toEqual({ sla: 0, deadline: 0, approval: 0, contract: 0, payment: 0 });
  });
});
