import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { revertExpiredHandovers } from '../../src/modules/assignments/service.js';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

let ctx: Ctx;
const A = '/api/v1/assignments';
const PR = '/api/v1/prs';
const T = '/api/v1/tasks';
let catHw: string;
let b1: string; let b2: string; let b4: string;

beforeAll(async () => {
  ctx = await createCtx();
  catHw = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  [b1, b2, b4] = await Promise.all(['buyer1', 'buyer2', 'buyer4'].map((u) => ctx.userId(u)));
});
afterAll(async () => { await closeCtx(ctx); });

const newPr = async (title: string, pic: string, backup?: string) => {
  const r = await ctx.api('lead.it', 'POST', PR, {
    title, pr_type: 'it', expense_type: 'OPEX', category_id: catHw, budget_amount: '10000000', currency: 'VND',
    deadline: isoDate(30), pic_id: pic, ...(backup ? { backup_pic_id: backup } : {}),
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const newTask = async (title: string, assignee: string) => {
  const r = await ctx.api('lead.it', 'POST', T, { title, assignee_id: assignee });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
const pic = async (id: string) => (await ctx.pool.query('SELECT pic_id, backup_pic_id FROM purchase_requests WHERE id = $1', [id])).rows[0];
const assignee = async (id: string) => (await ctx.pool.query('SELECT assignee_id, backup_assignee_id FROM tasks WHERE id = $1', [id])).rows[0];

describe('Assignment history', () => {
  it('records the initial assignee and every reassignment of a task, with the reason', async () => {
    const t = await newTask('Rà soát báo giá F1', b1);
    const upd = await ctx.api('lead.it', 'PATCH', `${T}/${t.id}`, { version: t.version, assignee_id: b2, assignment_reason: 'Cân bằng khối lượng công việc' });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    const h = await ctx.api('lead.it', 'GET', `${A}/history/task/${t.id}`);
    expect(h.status).toBe(200);
    expect(h.body.items.map((r: any) => [r.field, r.from_user_id, r.to_user_id, r.assignment_type, r.reason])).toEqual([
      ['assignee_id', null, b1, 'INITIAL', null],
      ['assignee_id', b1, b2, 'PERMANENT', 'Cân bằng khối lượng công việc'],
    ]);
    // Ngoài phạm vi -> 404, không lộ sự tồn tại
    expect((await ctx.api('requestor', 'GET', `${A}/history/task/${t.id}`)).status).toBe(404);
  });

  it('records PIC changes on a purchase request', async () => {
    const pr = await newPr('PR lịch sử phân công', b1);
    const upd = await ctx.api('lead.it', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, pic_id: b2, assignment_reason: 'Chuyển theo chuyên môn' });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    const h = (await ctx.api('lead.it', 'GET', `${A}/history/pr/${pr.id}`)).body.items.filter((r: any) => r.field === 'pic_id');
    expect(h.map((r: any) => [r.from_user_id, r.to_user_id, r.assignment_type])).toEqual([[null, b1, 'INITIAL'], [b1, b2, 'PERMANENT']]);
  });
});

describe('Handover', () => {
  it('validates the request and the receiving user', async () => {
    const pr = await newPr('PR kiểm tra bàn giao', b2);
    const base = { from_user_id: b2, to_user_id: b1, reason: 'Nghỉ phép năm', pr_ids: [pr.id], include_tasks: false };
    expect((await ctx.api('lead.it', 'POST', `${A}/handovers`, { ...base, assignment_type: 'TEMPORARY' })).body.error.code).toBe('VALID_UNTIL_REQUIRED');
    expect((await ctx.api('lead.it', 'POST', `${A}/handovers`, { ...base, assignment_type: 'TEMPORARY', valid_until: isoDate(-1) })).body.error.code).toBe('INVALID_VALID_UNTIL');
    expect((await ctx.api('lead.it', 'POST', `${A}/handovers`, { ...base, assignment_type: 'PERMANENT', reason: 'x' })).body.error.code).toBe('REASON_REQUIRED');
    expect((await ctx.api('lead.it', 'POST', `${A}/handovers`, { ...base, assignment_type: 'PERMANENT', to_user_id: b2 })).body.error.code).toBe('SAME_USER');
    const out = await ctx.api('lead.it', 'POST', `${A}/handovers`, { ...base, assignment_type: 'PERMANENT', to_user_id: b4 });
    expect(out.status).toBe(403);
    expect(out.body.error.code).toBe('ASSIGN_OUT_OF_SCOPE'); // buyer4 thuộc nhóm khác
    const notProc = await ctx.api('manager', 'POST', `${A}/handovers`, { ...base, assignment_type: 'PERMANENT', to_user_id: await ctx.userId('requestor') });
    expect(notProc.body.error.code).toBe('ASSIGNEE_NOT_PROCUREMENT');
    expect((await ctx.api('buyer1', 'POST', `${A}/handovers`, { ...base, assignment_type: 'PERMANENT' })).status).toBe(403); // chuyên viên không có quyền
    expect((await pic(pr.id)).pic_id).toBe(b2); // không có gì thay đổi
  });

  it('hands over PRs and tasks temporarily, swaps PIC/backup, and reverts only untouched assignments', async () => {
    const pr1 = await newPr('PR bàn giao 1', b2);
    const pr2 = await newPr('PR bàn giao 2', b2, b1); // buyer1 đang là backup -> hoán đổi
    const pr3 = await newPr('PR bàn giao 3', b2);
    const t1 = await newTask('Task bàn giao', b2);
    const r = await ctx.api('lead.it', 'POST', `${A}/handovers`, {
      from_user_id: b2, to_user_id: b1, assignment_type: 'LEAVE_COVER', valid_until: isoDate(7), reason: 'Nghỉ phép năm 1 tuần',
      pr_ids: [pr1.id, pr2.id, pr3.id], task_ids: [t1.id], checklist: [{ item: 'Bàn giao hồ sơ giấy', done: false }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ pr_count: 3, task_count: 1, assignment_type: 'LEAVE_COVER', expired: false });
    expect(await pic(pr1.id)).toEqual({ pic_id: b1, backup_pic_id: null });
    expect(await pic(pr2.id)).toEqual({ pic_id: b1, backup_pic_id: b2 });
    expect((await assignee(t1.id)).assignee_id).toBe(b1);
    const hist = (await ctx.api('lead.it', 'GET', `${A}/history/pr/${pr2.id}`)).body.items.filter((x: any) => x.handover_id === r.body.id);
    expect(hist.map((x: any) => [x.field, x.assignment_type])).toEqual([['pic_id', 'LEAVE_COVER'], ['backup_pic_id', 'LEAVE_COVER']]);

    // Workload: buyer1 đang làm thay, buyer2 nghỉ phép
    const wl = (await ctx.api('manager', 'GET', `${A}/workload`)).body.items;
    expect(wl.find((x: any) => x.user_id === b1)).toMatchObject({ covering_for: 1 });
    expect(wl.find((x: any) => x.user_id === b2)).toMatchObject({ on_leave: true });

    // Chỉ người nhận xác nhận được
    expect((await ctx.api('buyer2', 'POST', `${A}/handovers/${r.body.id}/acknowledge`, {})).status).toBe(404);
    const ack = await ctx.api('buyer1', 'POST', `${A}/handovers/${r.body.id}/acknowledge`, { checklist: [{ item: 'Bàn giao hồ sơ giấy', done: true }] });
    expect(ack.status, JSON.stringify(ack.body)).toBe(200);
    expect(ack.body.acknowledged_at).toBeTruthy();
    expect(ack.body.checklist).toEqual([{ item: 'Bàn giao hồ sơ giấy', done: true }]);
    expect((await ctx.api('buyer1', 'POST', `${A}/handovers/${r.body.id}/acknowledge`, {})).body.error.code).toBe('ALREADY_ACKNOWLEDGED');
    expect((await ctx.api('buyer1', 'GET', `${A}/handovers`)).body.items.some((x: any) => x.id === r.body.id)).toBe(true);
    expect((await ctx.api('buyer4', 'GET', `${A}/handovers`)).body.items.some((x: any) => x.id === r.body.id)).toBe(false);

    // pr3 được đổi PIC sau đó -> khi hoàn nguyên phải giữ nguyên
    const cur3 = (await ctx.api('lead.it', 'GET', `${PR}/${pr3.id}`)).body;
    expect((await ctx.api('lead.it', 'PATCH', `${PR}/${pr3.id}`, { version: cur3.version, pic_id: await ctx.userId('lead.it') })).status).toBe(200);

    expect((await ctx.api('buyer1', 'POST', `${A}/handovers/${r.body.id}/revert`)).status).toBe(403);
    const rev = await ctx.api('lead.it', 'POST', `${A}/handovers/${r.body.id}/revert`);
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    expect(rev.body).toEqual({ reverted: 4, skipped: 1 }); // pr1 (1) + pr2 (2) + task (1); pr3 bỏ qua
    expect(await pic(pr1.id)).toEqual({ pic_id: b2, backup_pic_id: null });
    expect(await pic(pr2.id)).toEqual({ pic_id: b2, backup_pic_id: b1 });
    expect((await pic(pr3.id)).pic_id).toBe(await ctx.userId('lead.it'));
    expect((await assignee(t1.id)).assignee_id).toBe(b2);
    expect((await ctx.api('lead.it', 'POST', `${A}/handovers/${r.body.id}/revert`)).body.error.code).toBe('HANDOVER_REVERTED');
  });

  it('cannot revert a permanent handover; temporary ones revert automatically after the return date', async () => {
    const prP = await newPr('PR bàn giao vĩnh viễn', b2);
    const perm = await ctx.api('lead.it', 'POST', `${A}/handovers`, { from_user_id: b2, to_user_id: b1, assignment_type: 'PERMANENT', reason: 'Điều chuyển công tác', pr_ids: [prP.id], include_tasks: false });
    expect(perm.status, JSON.stringify(perm.body)).toBe(201);
    expect((await ctx.api('lead.it', 'POST', `${A}/handovers/${perm.body.id}/revert`)).body.error.code).toBe('HANDOVER_PERMANENT');

    const prT = await newPr('PR tự hoàn nguyên', b2);
    const tmp = await ctx.api('lead.it', 'POST', `${A}/handovers`, { from_user_id: b2, to_user_id: b1, assignment_type: 'TEMPORARY', valid_until: isoDate(0), reason: 'Đi công tác', pr_ids: [prT.id], include_tasks: false });
    expect(tmp.status, JSON.stringify(tmp.body)).toBe(201);
    expect(await revertExpiredHandovers(ctx.pool)).toBe(0); // chưa quá hạn
    await ctx.pool.query(`UPDATE handovers SET valid_until = CURRENT_DATE - 1 WHERE id = $1`, [tmp.body.id]);
    expect(await revertExpiredHandovers(ctx.pool)).toBe(1);
    expect((await pic(prT.id)).pic_id).toBe(b2);
    expect((await pic(prP.id)).pic_id).toBe(b1); // vĩnh viễn: giữ nguyên
    const audit = await ctx.pool.query(`SELECT actor_username FROM audit_logs WHERE action = 'assignment.handover_auto_reverted' AND entity_id = $1`, [tmp.body.id]);
    expect(audit.rows).toEqual([{ actor_username: 'system' }]);
  });

  it('shows workload within scope only', async () => {
    const mine = (await ctx.api('buyer1', 'GET', `${A}/workload`)).body;
    expect(mine.items.map((x: any) => x.user_id)).toEqual([b1]);
    const team = (await ctx.api('lead.it', 'GET', `${A}/workload`)).body.items.map((x: any) => x.username);
    expect(team).toContain('buyer2');
    expect(team).not.toContain('buyer4');
    const all = (await ctx.api('manager', 'GET', `${A}/workload`)).body;
    expect(all.items.map((x: any) => x.username)).toEqual(expect.arrayContaining(['buyer1', 'buyer4']));
    for (const x of all.items) expect(['LOW', 'NORMAL', 'HIGH', 'OVERLOAD']).toContain(x.load_level);
    const u = all.items.find((x: any) => x.user_id === b1);
    expect(u.load_score).toBe(Math.round((u.pr_pic_open * 1 + u.pr_backup_open * 0.3 + u.tasks_open * 0.5) * 10) / 10);
  });
});
