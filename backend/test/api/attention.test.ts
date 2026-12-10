import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { vnClock } from '../../src/modules/attention/rules.js';
import { runReminders } from '../../src/modules/notifications/service.js';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';

let ctx: Ctx;
const A = '/api/v1/attention';
const uniq = () => Math.random().toString(36).slice(2, 8).toUpperCase();
/** Ngày theo giờ Việt Nam (dịch vụ tính "hôm nay" theo UTC+7). */
const vn = (offset = 0) => {
  const d = new Date(`${vnClock(new Date()).date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10);
};

const ids: Record<string, string> = {};
const codes: Record<string, string> = {};

async function insertPr(key: string, o: { pic: string; backup?: string | null; deadline: string; confidential?: boolean }) {
  const dept = (await ctx.pool.query('SELECT department_id FROM users WHERE id = $1', [o.pic])).rows[0].department_id;
  codes[key] = `PR-ATT-${uniq()}`;
  ids[key] = (await ctx.pool.query(
    `INSERT INTO purchase_requests (code, title, pr_type, expense_type, department_id, budget_amount, currency, fx_rate_to_vnd, budget_amount_vnd,
                                    created_by, requester_id, pic_id, backup_pic_id, deadline, is_confidential)
     VALUES ($1, $2, 'it', 'CAPEX', $3, 1, 'VND', 1, 1, $4, $4, $4, $5, $6, $7) RETURNING id`,
    [codes[key], `Hồ sơ kiểm thử ${key}`, dept, o.pic, o.backup ?? null, o.deadline, !!o.confidential])).rows[0].id;
}

const get = async (user: string, lang = 'vi') => {
  const r = await ctx.api(user, 'GET', `${A}?lang=${lang}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { items: any[]; counts: Record<string, number>; total: number; date: string };
};
const find = (body: { items: any[] }, key: string) => body.items.find((i) => i.key === key);

beforeAll(async () => {
  ctx = await createCtx();
  const [b1, b2, b3, mgr, leadIt] = await Promise.all(['buyer1', 'buyer2', 'buyer3', 'manager', 'lead.it'].map((u) => ctx.userId(u)));
  await insertPr('mine', { pic: b1, deadline: vn(-2) });
  await insertPr('other', { pic: b3, backup: mgr, deadline: vn(1) });
  await insertPr('secret', { pic: b2, deadline: vn(0), confidential: true });
  await insertPr('later', { pic: b1, deadline: vn(10) });

  codes.task = `T-ATT-${uniq()}`;
  ids.task = (await ctx.pool.query(
    `INSERT INTO tasks (code, title, status, assignee_id, deadline, created_by) VALUES ($1, 'Gọi NCC xác nhận báo giá', 'todo', $2, $3, $4) RETURNING id`,
    [codes.task, b1, vn(-1), leadIt])).rows[0].id;

  codes.ttms = `TTMS-ATT-${uniq()}`;
  ids.ttms = (await ctx.pool.query(`INSERT INTO ttms (code, title, status, prepared_by) VALUES ($1, 'Tờ trình kiểm thử', 'INTERNAL_REVIEW', $2) RETURNING id`,
    [codes.ttms, b1])).rows[0].id;
  await ctx.pool.query(
    `INSERT INTO ttms_approvals (ttms_id, round_no, stage, step_no, required_role_code, status, doc_version, activated_at)
     VALUES ($1, 1, 'INTERNAL', 1, 'TEAM_LEAD', 'pending', 1, now() - interval '50 hours')`, [ids.ttms]);

  const vendor = (await ctx.pool.query(`SELECT id FROM vendors WHERE code = 'NCC-00001'`)).rows[0].id;
  codes.contract = `CT-ATT-${uniq()}`;
  ids.contract = (await ctx.pool.query(
    `INSERT INTO contracts (code, doc_type, title, vendor_id, currency, fx_rate_to_vnd, status, effective_date, expiry_date, owner_id, created_by)
     VALUES ($1, 'CONTRACT', 'Hợp đồng bảo trì kiểm thử', $2, 'VND', 1, 'ACTIVE', $3, $4, $5, $5) RETURNING id`,
    [codes.contract, vendor, vn(-300), vn(5), b1])).rows[0].id;
  ids.milestone = (await ctx.pool.query(
    `INSERT INTO payment_milestones (code, contract_id, seq, description, planned_amount_before_vat, planned_total, planned_total_vnd, planned_date, owner_id, created_by)
     VALUES ($1, $2, 1, 'Thanh toán đợt 1', 1500000, 1500000, 1500000, $3, $4, $4) RETURNING id`, [`PAY-ATT-${uniq()}`, ids.contract, vn(-3), b1])).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

describe('Needs attention: content', () => {
  it('lists a purchaser\'s own overdue PR, task, expiring contract and overdue payment, with reasons and routes', async () => {
    const r = await get('buyer1');
    const pr = find(r, `PR_DEADLINE:${ids.mine}`);
    expect(pr).toMatchObject({ kind: 'PR_DEADLINE', severity: 'OVERDUE', group: 'MINE', code: codes.mine, days: -2, reason: 'PR quá hạn 2 ngày', route: `/prs/${ids.mine}` });
    expect(find(r, `TASK_DEADLINE:${ids.task}`)).toMatchObject({ severity: 'OVERDUE', group: 'MINE', route: `/tasks?open=${ids.task}`, reason: 'Công việc quá hạn 1 ngày' });
    expect(find(r, `CONTRACT_EXPIRY:${ids.contract}`)).toMatchObject({ severity: 'DUE_SOON', group: 'MINE', days: 5, route: `/contracts?open=${ids.contract}` });
    expect(find(r, `PAYMENT_DUE:${ids.milestone}`)).toMatchObject({ severity: 'OVERDUE', amount_due_vnd: '1500000', days: -3 });
    // PR còn 10 ngày: chưa cần chú ý
    expect(find(r, `PR_DEADLINE:${ids.later}`)).toBeUndefined();
    // Sắp xếp: mọi mục OVERDUE đứng trước DUE_SOON
    const sev = r.items.map((i) => i.severity);
    expect(sev.lastIndexOf('OVERDUE')).toBeLessThan(Math.max(sev.indexOf('DUE_SOON'), sev.length));
    expect(r.counts.OVERDUE).toBeGreaterThanOrEqual(3);
  });

  it('flags an SLA milestone as late exactly when the reminder scan does', async () => {
    const ms = (await ctx.pool.query(`SELECT code, 5 AS target_days FROM sla_milestones ORDER BY seq LIMIT 1`)).rows[0];
    await ctx.pool.query(
      `INSERT INTO pr_sla_milestones (pr_id, milestone_code, seq, target_days, status, actual_start) VALUES ($1, $2, 1, $3, 'IN_PROGRESS', $4)`,
      [ids.mine, ms.code, ms.target_days, vn(-60)]);
    const item = find(await get('buyer1'), `SLA:${ids.mine}:${ms.code}`);
    expect(item).toMatchObject({ kind: 'SLA', severity: 'OVERDUE', group: 'MINE', route: `/prs/${ids.mine}` });
    expect(item.reason).toMatch(new RegExp(`^Mốc SLA ${ms.code} trễ \\d+ ngày làm việc$`));
    await runReminders(ctx.pool);
    const n = await ctx.pool.query(`SELECT count(*)::int AS n FROM notifications WHERE entity_id = $1 AND event = 'SLA_BREACH'`, [ids.mine]);
    expect(n.rows[0].n).toBeGreaterThanOrEqual(1);
  });

  it('renders reasons in English when asked', async () => {
    const r = await get('buyer1', 'en');
    expect(find(r, `PR_DEADLINE:${ids.mine}`).reason).toBe('PR deadline passed 2 day(s) ago');
  });

  it('shows a TTMS step waiting on a role to the role holders in scope, as overdue after the escalation threshold', async () => {
    const lead = await get('lead.it');
    expect(find(lead, `APPROVAL:${ids.ttms}`)).toMatchObject({ kind: 'APPROVAL', group: 'MINE', severity: 'OVERDUE', route: `/ttms?open=${ids.ttms}` });
    expect(find(lead, `APPROVAL:${ids.ttms}`).reason).toMatch(/^Chờ bạn duyệt bước 1, đã (49|50|51) giờ$/);
    // Cùng vai trò nhưng khác nhóm: không xem được TTMS -> không hiện
    expect(find(await get('lead.gen'), `APPROVAL:${ids.ttms}`)).toBeUndefined();
    // Người lập không phải người duyệt
    expect(find(await get('buyer1'), `APPROVAL:${ids.ttms}`)).toBeUndefined();
  });
});

describe('Needs attention: access control', () => {
  it('never shows records outside the caller\'s scope', async () => {
    const b1 = await get('buyer1');
    expect(find(b1, `PR_DEADLINE:${ids.other}`)).toBeUndefined();
    expect(find(b1, `PR_DEADLINE:${ids.secret}`)).toBeUndefined();
    const leadGen = await get('lead.gen');
    expect(find(leadGen, `PR_DEADLINE:${ids.mine}`)).toBeUndefined();
    expect(find(leadGen, `PR_DEADLINE:${ids.other}`)).toMatchObject({ group: 'SCOPE' });
  });

  it('shows a team member\'s item to the team lead in the scope group', async () => {
    expect(find(await get('lead.it'), `PR_DEADLINE:${ids.mine}`)).toMatchObject({ group: 'SCOPE', owner_name: 'Hoàng Văn Em' });
  });

  it('lists each record once, in the "mine" group when the caller is responsible and also has wide scope', async () => {
    const m = await get('manager');
    expect(find(m, `PR_DEADLINE:${ids.other}`)).toMatchObject({ group: 'MINE' });
    expect(find(m, `PR_DEADLINE:${ids.mine}`)).toMatchObject({ group: 'SCOPE' });
    const keys = m.items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('shows confidential records only to people allowed to read them, flagged as confidential', async () => {
    expect(find(await get('buyer2'), `PR_DEADLINE:${ids.secret}`)).toMatchObject({ confidential: true, group: 'MINE', severity: 'DUE_SOON', reason: 'PR đến hạn hôm nay' });
    expect(find(await get('lead.it'), `PR_DEADLINE:${ids.secret}`)).toBeUndefined();
    expect(find(await get('auditor'), `PR_DEADLINE:${ids.secret}`)).toMatchObject({ confidential: true, group: 'SCOPE' });
  });

  it('gives an empty list (not an error) to an administrator without business read rights', async () => {
    const r = await get('admin');
    expect(r.items).toEqual([]);
    expect(r.total).toBe(0);
  });

  it('shows contract dates but no payment amounts to someone who can read contracts but not payments', async () => {
    const r = await get('committee');
    expect(find(r, `CONTRACT_EXPIRY:${ids.contract}`)).toMatchObject({ group: 'SCOPE' });
    expect(find(r, `PAYMENT_DUE:${ids.milestone}`)).toBeUndefined();
    expect(r.items.some((i) => 'amount_due_vnd' in i)).toBe(false);
  });

  it('requires authentication', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: A });
    expect(r.statusCode).toBe(401);
  });
});

describe('Needs attention: preferences', () => {
  it('defaults to receiving the digest, lets users switch it off, and audits the change', async () => {
    expect((await ctx.api('buyer4', 'GET', `${A}/preferences`)).body).toEqual({ digest_enabled: true });
    const put = await ctx.api('buyer4', 'PUT', `${A}/preferences`, { digest_enabled: false });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toEqual({ digest_enabled: false });
    expect((await ctx.api('buyer4', 'GET', `${A}/preferences`)).body).toEqual({ digest_enabled: false });
    const audit = await ctx.pool.query(`SELECT before_data AS before, after_data AS after FROM audit_logs WHERE action = 'attention.preferences' AND entity_id = $1 ORDER BY id DESC LIMIT 1`,
      [await ctx.userId('buyer4')]);
    expect(audit.rows[0]).toMatchObject({ before: { digest_enabled: true }, after: { digest_enabled: false } });
    expect((await ctx.api('buyer4', 'PUT', `${A}/preferences`, { digest_enabled: 'no' })).status).toBe(400);
    expect((await ctx.api('buyer4', 'PUT', `${A}/preferences`, { digest_enabled: true })).body).toEqual({ digest_enabled: true });
  });
});
