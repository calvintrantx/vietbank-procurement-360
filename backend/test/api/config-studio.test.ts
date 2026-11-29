import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';
import { processAutomation } from '../../src/modules/config/automation.js';
import { ROLES } from '../../src/core/rbac/catalog.js';

let ctx: Ctx;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

const C = '/api/v1/config';
const fieldSetV1 = {
  entity: 'pr',
  fields: [
    { key: 'qty', label_vi: 'Số lượng', type: 'NUMBER', required: true, validation: { min: 1 } },
    { key: 'unit_price', label_vi: 'Đơn giá', type: 'CURRENCY', required: true },
    { key: 'total', label_vi: 'Thành tiền', type: 'FORMULA', formula: 'qty * unit_price' },
    { key: 'over_budget', label_vi: 'Vượt ngân sách', type: 'CALCULATED', formula: 'total > rec.budget_amount' },
    { key: 'channel', label_vi: 'Hình thức', type: 'DROPDOWN', options: [{ value: 'NEW', label_vi: 'Mua mới' }, { value: 'URGENT', label_vi: 'Khẩn cấp' }] },
    { key: 'secret_note', label_vi: 'Ghi chú tài chính', type: 'TEXT', view_permission: 'pr.view_financial', edit_permission: 'pr.approve' },
  ],
};

/** Đi hết luồng Maker (admin) -> Checker (manager) -> Approver (director). */
async function publish(versionId: string) {
  const s = await ctx.api('admin', 'POST', `${C}/versions/${versionId}/submit`);
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  const r = await ctx.api('manager', 'POST', `${C}/versions/${versionId}/review`, { decision: 'pass', comment: 'Đã kiểm tra' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const a = await ctx.api('director', 'POST', `${C}/versions/${versionId}/approve`, { decision: 'approve', comment: 'Duyệt' });
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  return a.body;
}

describe('Administration Studio - Configuration Governance', () => {
  let itemId = '';
  let v1 = '';

  it('permissions: only config.design can create; guest/buyer cannot read the studio', async () => {
    expect((await ctx.api('buyer1', 'GET', `${C}/items`)).status).toBe(403);
    expect((await ctx.api('guest', 'GET', `${C}/catalog`)).status).toBe(403);
    expect((await ctx.api('auditor', 'GET', `${C}/items`)).status).toBe(200);
    expect((await ctx.api('manager', 'POST', `${C}/items`, { kind: 'CUSTOM_FIELD_SET', code: 'PR_FIELDS', name: 'xx', payload: fieldSetV1 })).status).toBe(403);
    const cat = await ctx.api('admin', 'GET', `${C}/catalog`);
    expect(cat.status).toBe(200);
    expect(cat.body.automation.forbidden_actions).toContain('PAY');
  });

  it('draft is created with validation; invalid draft cannot be submitted', async () => {
    const bad = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'CUSTOM_FIELD_SET', code: 'TASK_FIELDS', name: 'Task fields', payload: { entity: 'task', fields: [{ key: 'xx', label_vi: 'X', type: 'FORMULA', formula: 'yy + 1' }] } });
    expect(bad.status, JSON.stringify(bad.body)).toBe(201);
    expect(bad.body.version.validation.valid).toBe(false);
    const sub = await ctx.api('admin', 'POST', `${C}/versions/${bad.body.version.id}/submit`);
    expect(sub.status).toBe(422);
    expect(sub.body.error.code).toBe('CONFIG_INVALID');

    const r = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'CUSTOM_FIELD_SET', code: 'PR_FIELDS', name: 'Trường bổ sung PR', payload: fieldSetV1, change_note: 'Bản đầu' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.version.validation.valid).toBe(true);
    itemId = r.body.item.id; v1 = r.body.version.id;
    // một đối tượng chỉ có 1 bộ trường
    const dup = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'CUSTOM_FIELD_SET', code: 'PR_FIELDS_2', name: 'xx', payload: fieldSetV1 });
    expect(dup.body.error.code).toBe('FIELDSET_EXISTS');
  });

  it('sandbox test computes formulas without writing business data', async () => {
    const t = await ctx.api('admin', 'POST', `${C}/versions/${v1}/test`, { sample: { data: { qty: '2', unit_price: '1500000' }, rec: { budget_amount: '2000000' } } });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect(t.body.result.data.total).toBe('3000000');
    expect(t.body.result.data.over_budget).toBe(true);
  });

  it('Maker-Checker: maker cannot review; reviewer cannot approve; approve before review is refused', async () => {
    expect((await ctx.api('admin', 'POST', `${C}/versions/${v1}/submit`)).status).toBe(200);
    // không sửa được bản đang chờ duyệt
    expect((await ctx.api('admin', 'PUT', `${C}/versions/${v1}`, { payload: fieldSetV1 })).body.error.code).toBe('NOT_DRAFT');
    // admin không có config.review
    expect((await ctx.api('admin', 'POST', `${C}/versions/${v1}/review`, { decision: 'pass' })).status).toBe(403);
    // chưa qua kiểm tra -> không phê duyệt được
    expect((await ctx.api('director', 'POST', `${C}/versions/${v1}/approve`, { decision: 'approve' })).body.error.code).toBe('NOT_REVIEWED');
    // director (có mọi quyền) kiểm tra -> sau đó director không được tự phê duyệt
    expect((await ctx.api('director', 'POST', `${C}/versions/${v1}/review`, { decision: 'pass' })).status).toBe(200);
    const self = await ctx.api('director', 'POST', `${C}/versions/${v1}/approve`, { decision: 'approve' });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SELF_APPROVAL');
    // manager không có config.approve
    expect((await ctx.api('manager', 'POST', `${C}/versions/${v1}/approve`, { decision: 'approve' })).status).toBe(403);
    // từ chối cần lý do -> chưa có người phê duyệt hợp lệ khác trong dữ liệu demo nên rút lại và đi luồng chuẩn
    expect((await ctx.api('admin', 'POST', `${C}/versions/${v1}/withdraw`)).status).toBe(409); // REVIEWED không rút được
    const rej = await ctx.api('director', 'POST', `${C}/versions/${v1}/approve`, { decision: 'reject' });
    expect(rej.status).toBe(403); // director là người kiểm tra -> cũng không được từ chối ở bước phê duyệt
  });

  it('a rejected version cannot be published; a new draft follows the standard 3-person flow', async () => {
    // dùng SQL để đưa phiên bản v1 về REJECTED như thể người phê duyệt khác đã từ chối (dữ liệu demo chỉ có 1 người có config.approve ngoài reviewer)
    await ctx.pool.query(`UPDATE config_versions SET status = 'REJECTED', reject_reason = 'test' WHERE id = $1`, [v1]);
    const d = await ctx.api('admin', 'POST', `${C}/items/${itemId}/drafts`, { payload: fieldSetV1, change_note: 'Trình lại' });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(d.body.version_no).toBe(2);
    // chỉ 1 bản mở / hạng mục
    expect((await ctx.api('admin', 'POST', `${C}/items/${itemId}/drafts`, { payload: fieldSetV1 })).body.error.code).toBe('OPEN_VERSION_EXISTS');
    const pub = await publish(d.body.id);
    expect(pub.status).toBe('PUBLISHED');
    const detail = await ctx.api('auditor', 'GET', `${C}/items/${itemId}`);
    expect(detail.body.active_version_id).toBe(d.body.id);
    // nội dung đã publish là bất biến (trigger DB)
    await expect(ctx.pool.query(`UPDATE config_versions SET payload = '{}'::jsonb WHERE id = $1`, [d.body.id])).rejects.toThrow(/immutable/);
    await expect(ctx.pool.query(`DELETE FROM config_versions WHERE id = $1`, [d.body.id])).rejects.toThrow(/cannot be deleted/);
    // audit có đủ các bước
    const acts = (await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity IN ('config_version','config_item') AND (entity_id = $1 OR entity_id = $2) ORDER BY occurred_at`, [d.body.id, itemId])).rows.map((r) => r.action);
    expect(acts).toEqual(expect.arrayContaining(['config.item_created', 'config.draft_created', 'config.submitted', 'config.reviewed', 'config.published']));
  });

  let prId = '';
  it('custom data: scope (404 outside scope), field-level permission, server-side formulas, optimistic lock, audit', async () => {
    prId = (await ctx.pool.query(`SELECT pr.id FROM purchase_requests pr JOIN users u ON u.id = pr.pic_id WHERE u.username = 'buyer1' AND pr.deleted_at IS NULL AND NOT pr.is_confidential ORDER BY pr.code LIMIT 1`)).rows[0].id;
    const other = (await ctx.pool.query(`SELECT pr.id FROM purchase_requests pr WHERE pr.deleted_at IS NULL AND pr.created_by <> (SELECT id FROM users WHERE username='buyer2')
      AND COALESCE(pr.pic_id::text,'') NOT IN (SELECT id::text FROM users WHERE username='buyer2') AND COALESCE(pr.backup_pic_id::text,'') NOT IN (SELECT id::text FROM users WHERE username='buyer2')
      AND COALESCE(pr.requester_id::text,'') NOT IN (SELECT id::text FROM users WHERE username='buyer2') AND pr.id = $1`, [prId])).rows[0]?.id;
    const form = await ctx.api('buyer1', 'GET', `${C}/fields/pr`);
    expect(form.status).toBe(200);
    expect(form.body.fields.find((f: any) => f.key === 'total').editable).toBe(false);
    expect(form.body.fields.find((f: any) => f.key === 'secret_note').editable).toBe(false); // buyer1 không có pr.approve
    const save = await ctx.api('buyer1', 'PUT', `${C}/custom-data/pr/${prId}`, { version: 0, data: { qty: '3', unit_price: '1000000', channel: 'NEW', total: '1' } });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    expect(save.body.data.total).toBe('3000000'); // server tự tính, bỏ giá trị client gửi
    expect(save.body.version).toBe(1);
    // xung đột phiên bản
    expect((await ctx.api('buyer1', 'PUT', `${C}/custom-data/pr/${prId}`, { version: 0, data: { qty: '4' } })).body.error.code).toBe('VERSION_CONFLICT');
    // trường không có quyền sửa
    const noEdit = await ctx.api('buyer1', 'PUT', `${C}/custom-data/pr/${prId}`, { version: 1, data: { secret_note: 'x' } });
    expect(noEdit.status).toBe(403);
    // dữ liệu sai
    const invalid = await ctx.api('buyer1', 'PUT', `${C}/custom-data/pr/${prId}`, { version: 1, data: { qty: '0', channel: 'BOGUS' } });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.details.map((e: any) => e.field)).toEqual(expect.arrayContaining(['qty', 'channel']));
    // manager (có pr.approve, pr.view_financial) sửa được trường giới hạn; buyer1 đọc thấy (có pr.view_financial own)
    const m = await ctx.api('manager', 'PUT', `${C}/custom-data/pr/${prId}`, { version: 1, data: { secret_note: 'Đã đàm phán giảm 5%' } });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.body.data.qty).toBe('3'); // giữ dữ liệu cũ
    // ngoài phạm vi -> 404
    if (other) expect((await ctx.api('buyer2', 'GET', `${C}/custom-data/pr/${prId}`)).status).toBe(404);
    // phạm vi đọc custom data phải trùng khớp phạm vi đọc PR (dùng chung prAccessCond); ít nhất một người ngoài phạm vi nhận 404
    const statuses: number[] = [];
    for (const u of ['buyer3', 'lead.gen', 'guest', 'requestor', 'legal']) {
      const prS = (await ctx.api(u, 'GET', `/api/v1/prs/${prId}`)).status;
      const cdS = (await ctx.api(u, 'GET', `${C}/custom-data/pr/${prId}`)).status;
      expect(cdS, u).toBe(prS === 200 ? 200 : 404);
      statuses.push(cdS);
    }
    expect(statuses).toContain(404);
    expect((await ctx.api('lead.gen', 'PUT', `${C}/custom-data/pr/${prId}`, { version: 2, data: { qty: '9' } })).status).toBe(404);
    const audit = await ctx.pool.query(`SELECT before_data AS before, after_data AS after FROM audit_logs WHERE action = 'custom_data.updated' AND entity_id = $1 ORDER BY occurred_at`, [prId]);
    expect(audit.rowCount).toBe(2);
    expect(audit.rows[0].after.total).toBe('3000000');
  });

  it('impact assessment blocks removing a field that has data; deprecate keeps history; rollback restores', async () => {
    const without = { ...fieldSetV1, fields: fieldSetV1.fields.filter((f) => f.key !== 'channel') };
    const d = await ctx.api('admin', 'POST', `${C}/items/${itemId}/drafts`, { payload: without, change_note: 'Bỏ trường hình thức' });
    const sub = await ctx.api('admin', 'POST', `${C}/versions/${d.body.id}/submit`);
    expect(sub.status).toBe(422);
    expect(sub.body.error.code).toBe('CONFIG_IMPACT_BLOCKED');
    expect(JSON.stringify(sub.body.error.details)).toMatch(/channel/);
    // sửa bản nháp: đánh dấu deprecated thay vì xoá
    const dep = { ...fieldSetV1, fields: fieldSetV1.fields.map((f) => (f.key === 'channel' ? { ...f, deprecated: true } : f)) };
    expect((await ctx.api('admin', 'PUT', `${C}/versions/${d.body.id}`, { payload: dep })).status).toBe(200);
    const pub = await publish(d.body.id);
    expect(pub.status).toBe('PUBLISHED');
    const after = await ctx.api('buyer1', 'GET', `${C}/custom-data/pr/${prId}`);
    expect(after.body.data.channel).toBe('NEW'); // lịch sử còn
    const write = await ctx.api('buyer1', 'PUT', `${C}/custom-data/pr/${prId}`, { version: after.body.version, data: { channel: 'URGENT' } });
    expect(write.status).toBe(403); // trường ngừng sử dụng không sửa được
    const keep = await ctx.api('buyer1', 'PUT', `${C}/custom-data/pr/${prId}`, { version: after.body.version, data: { qty: '5' } });
    expect(keep.status, JSON.stringify(keep.body)).toBe(200);
    expect(keep.body.data.channel).toBe('NEW');
    expect(keep.body.data.total).toBe('5000000');

    // rollback về v2 (cần config.approve + lý do), tạo v4, không sửa lịch sử
    const hist = (await ctx.api('admin', 'GET', `${C}/items/${itemId}`)).body.versions;
    const v2 = hist.find((x: any) => x.version_no === 2);
    expect((await ctx.api('admin', 'POST', `${C}/versions/${v2.id}/rollback`, { reason: 'Khôi phục' })).status).toBe(403);
    const rb = await ctx.api('director', 'POST', `${C}/versions/${v2.id}/rollback`, { reason: 'Khôi phục cấu hình trước' });
    expect(rb.status, JSON.stringify(rb.body)).toBe(200);
    expect(rb.body.restored_from).toBe(2);
    const now = await ctx.api('admin', 'GET', `${C}/items/${itemId}`);
    expect(now.body.versions[0].version_no).toBe(4);
    expect(now.body.active_version_id).toBe(rb.body.id);
  });

  it('scheduled effective date: published version is not active before its date', async () => {
    const d = await ctx.api('admin', 'POST', `${C}/items/${itemId}/drafts`, { change_note: 'Bản hẹn ngày' });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    await ctx.api('admin', 'POST', `${C}/versions/${d.body.id}/submit`);
    await ctx.api('manager', 'POST', `${C}/versions/${d.body.id}/review`, { decision: 'pass' });
    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const a = await ctx.api('director', 'POST', `${C}/versions/${d.body.id}/approve`, { decision: 'approve', effective_from: future });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const it2 = await ctx.api('admin', 'GET', `${C}/items/${itemId}`);
    expect(it2.body.active_version_id).not.toBe(d.body.id);
    expect((await ctx.api('admin', 'GET', `${C}/items`)).body.items.find((x: any) => x.id === itemId).scheduled).toBe(1);
    const past = await ctx.api('director', 'POST', `${C}/versions/${d.body.id}/approve`, { decision: 'approve' });
    expect(past.status).toBe(409);
  });

  it('export / import: checksum verified, import creates drafts only', async () => {
    const ex = await ctx.api('admin', 'GET', `${C}/export`);
    expect(ex.status).toBe(200);
    expect(ex.body.items.some((x: any) => x.code === 'PR_FIELDS')).toBe(true);
    const tampered = { ...ex.body, items: ex.body.items.map((x: any) => ({ ...x, name: x.name + ' (sửa)' })) };
    expect((await ctx.api('admin', 'POST', `${C}/import`, { bundle: tampered })).body.error.code).toBe('CHECKSUM_MISMATCH');
    const same = await ctx.api('admin', 'POST', `${C}/import`, { bundle: ex.body });
    expect(same.status, JSON.stringify(same.body)).toBe(200);
    expect(same.body.results.find((x: any) => x.code === 'PR_FIELDS').action).toBe('unchanged');
  });
});

describe('Automation Engine - WHEN / IF / THEN', () => {
  let ruleItem = '';
  it('rule with forbidden action cannot be submitted', async () => {
    const r = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'AUTOMATION_RULE', code: 'AUTO_PAY', name: 'Tự thanh toán', payload: { trigger: { event: 'PAYMENT_UPCOMING' }, actions: [{ type: 'PAY' }] } });
    expect(r.status).toBe(201);
    expect(r.body.version.validation.valid).toBe(false);
    expect((await ctx.api('admin', 'POST', `${C}/versions/${r.body.version.id}/submit`)).status).toBe(422);
  });

  it('a real business event (task assigned) flows through outbox -> rule -> notification + task, idempotent, condition respected', async () => {
    const rule = {
      trigger: { event: 'TASK_ASSIGNED' },
      condition: 'CONTAINS(vars.title, "[AUTO]")',
      actions: [
        { type: 'NOTIFY', recipients: [{ type: 'role', value: 'MANAGER' }, { type: 'dynamic', value: 'assignee' }], title: 'Đã giao task {{code}}', body: '{{title}}' },
        { type: 'CREATE_TASK', assignee: { type: 'dynamic', value: 'assignee' }, title: 'Kiểm tra checklist cho {{code}}', due_in_days: 1 },
      ],
    };
    const r = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'AUTOMATION_RULE', code: 'TASK_ASSIGNED_FOLLOWUP', name: 'Nhắc khi giao task', payload: rule });
    expect(r.body.version.validation.valid, JSON.stringify(r.body.version.validation)).toBe(true);
    ruleItem = r.body.item.id;
    const dry = await ctx.api('admin', 'POST', `${C}/versions/${r.body.version.id}/test`, { sample: { event: 'TASK_ASSIGNED', vars: { title: '[AUTO] x', code: 'T-1' } } });
    expect(dry.body.result.would_run).toBe(true);
    await publish(r.body.version.id);
    await processAutomation(ctx.pool); // xả các sự kiện cũ (vd. CONFIG_PUBLISHED)

    const buyer1 = await ctx.userId('buyer1');
    const t1 = await ctx.api('manager', 'POST', '/api/v1/tasks', { title: '[AUTO] Chuẩn bị hồ sơ RFQ', assignee_id: buyer1 });
    expect(t1.status, JSON.stringify(t1.body)).toBe(201);
    const t2 = await ctx.api('manager', 'POST', '/api/v1/tasks', { title: 'Task thường không khớp điều kiện', assignee_id: buyer1 });
    expect(t2.status).toBe(201);
    const evs = await ctx.pool.query(`SELECT id, status FROM domain_events WHERE event = 'TASK_ASSIGNED' AND entity_id = ANY($1)`, [[t1.body.id, t2.body.id]]);
    expect(evs.rowCount).toBe(2); // ghi cùng transaction với nghiệp vụ

    const s1 = await processAutomation(ctx.pool);
    expect(s1.events).toBeGreaterThanOrEqual(2);
    expect(s1.succeeded).toBeGreaterThanOrEqual(1);
    expect(s1.skipped).toBeGreaterThanOrEqual(1);
    const runs = await ctx.pool.query(`SELECT ar.status, ar.results, e.entity_id FROM automation_runs ar JOIN domain_events e ON e.id = ar.event_id WHERE ar.rule_item_id = $1`, [ruleItem]);
    const ok = runs.rows.find((x) => x.entity_id === t1.body.id);
    expect(ok.status).toBe('SUCCEEDED');
    expect(ok.results[0].created).toBeGreaterThanOrEqual(2); // manager + buyer1
    expect(ok.results[1].task_id).toBeTruthy();
    expect(runs.rows.find((x) => x.entity_id === t2.body.id).status).toBe('SKIPPED');
    const notes = await ctx.pool.query(`SELECT count(*)::int AS n FROM notifications WHERE rule_code = 'AUTOMATION' AND entity_id = $1`, [t1.body.id]);
    // idempotency: chạy lại không tạo trùng
    await ctx.pool.query(`UPDATE domain_events SET status = 'PENDING' WHERE entity_id = $1 AND event = 'TASK_ASSIGNED'`, [t1.body.id]);
    await processAutomation(ctx.pool);
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM automation_runs WHERE rule_item_id = $1`, [ruleItem])).rows[0].n).toBe(runs.rowCount);
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM notifications WHERE rule_code = 'AUTOMATION' AND entity_id = $1`, [t1.body.id])).rows[0].n).toBe(notes.rows[0].n);
    // task tự tạo -> sự kiện TASK_ASSIGNED mới nhưng tiêu đề không có [AUTO] -> không lặp vô hạn
  });

  it('failure -> retry with backoff -> FAILED after max attempts, visible in monitor, manual retry, audit', async () => {
    const r = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'AUTOMATION_RULE', code: 'FAILING_RULE', name: 'Quy tắc lỗi', payload: {
      trigger: { event: 'MANUAL_TEST' as any }, actions: [{ type: 'LOG' }], max_attempts: 2,
    } });
    expect(r.body.version.validation.valid).toBe(false); // sự kiện không hỗ trợ
    const good = await ctx.api('admin', 'PUT', `${C}/versions/${r.body.version.id}`, { payload: {
      trigger: { event: 'SECURITY_ALERT' }, condition: 'vars.n / vars.zero > 1', actions: [{ type: 'LOG' }], max_attempts: 2,
    } });
    expect(good.body.validation.valid).toBe(true);
    await publish(r.body.version.id);
    await ctx.pool.query(`INSERT INTO domain_events (event, payload, dedupe_key) VALUES ('SECURITY_ALERT', '{"n": 1, "zero": 0}', 'test:fail:1')`);
    const s1 = await processAutomation(ctx.pool);
    expect(s1.retry).toBe(1);
    const run = (await ctx.pool.query(`SELECT * FROM automation_runs WHERE rule_item_id = $1`, [r.body.item.id])).rows[0];
    expect(run.status).toBe('RETRY');
    expect(run.last_error).toMatch(/Chia cho 0/);
    expect(new Date(run.next_attempt_at).getTime()).toBeGreaterThan(Date.now()); // backoff
    await ctx.pool.query(`UPDATE automation_runs SET next_attempt_at = now() WHERE id = $1`, [run.id]);
    const s2 = await processAutomation(ctx.pool);
    expect(s2.failed).toBe(1);
    const mon = await ctx.api('auditor', 'GET', `${C}/automation/runs?status=FAILED`);
    expect(mon.status).toBe(200);
    expect(mon.body.items.some((x: any) => x.id === run.id)).toBe(true);
    expect(mon.body.stats.FAILED).toBeGreaterThanOrEqual(1);
    expect((await ctx.pool.query(`SELECT 1 FROM audit_logs WHERE action = 'automation.run_failed' AND entity_id = $1`, [run.id])).rowCount).toBe(1);
    expect((await ctx.api('admin', 'POST', `${C}/automation/runs/${run.id}/retry`)).status).toBe(403);
    const rt = await ctx.api('director', 'POST', `${C}/automation/runs/${run.id}/retry`);
    expect(rt.status).toBe(200);
    // tắt khẩn cấp quy tắc
    expect((await ctx.api('director', 'PATCH', `${C}/items/${r.body.item.id}`, { is_active: false, reason: 'Tắt quy tắc lỗi' })).status).toBe(200);
  });
});

describe('Workflow designer (definition, validation, simulation)', () => {
  it('validates and simulates a workflow through the API; deadlock is rejected', async () => {
    const wf = {
      applies_to: { entity: 'pr', purchase_types: ['it'] },
      nodes: [
        { id: 'start', type: 'START', name: 'Bắt đầu' },
        { id: 'intake', type: 'TASK', name: 'Tiếp nhận', sla_days: 2, assignee: { type: 'role', value: 'TEAM_LEAD' } },
        { id: 'route', type: 'CONDITION', name: 'Theo giá trị' },
        { id: 'director', type: 'APPROVAL', name: 'Giám đốc duyệt', sla_days: 3, approval: { mode: 'SEQUENTIAL', approvers: [{ type: 'role', value: 'DIRECTOR' }] } },
        { id: 'manager', type: 'APPROVAL', name: 'Trưởng phòng duyệt', sla_days: 1, approval: { mode: 'ANY', approvers: [{ type: 'role', value: 'MANAGER' }] } },
        { id: 'end', type: 'END', name: 'Kết thúc' },
      ],
      edges: [
        { from: 'start', to: 'intake' }, { from: 'intake', to: 'route' },
        { from: 'route', to: 'director', condition: 'pr.budget_amount_vnd > 1000000000' }, { from: 'route', to: 'manager' },
        { from: 'director', to: 'end' }, { from: 'manager', to: 'end' }, { from: 'director', to: 'intake', kind: 'RETURN' },
      ],
    };
    const r = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'WORKFLOW', code: 'WF_IT', name: 'Quy trình mua sắm CNTT', payload: wf });
    expect(r.status).toBe(201);
    expect(r.body.version.validation.valid, JSON.stringify(r.body.version.validation)).toBe(true);
    const sim = await ctx.api('admin', 'POST', `${C}/versions/${r.body.version.id}/test`, { sample: { pr: { budget_amount_vnd: '2000000000' } } });
    expect(sim.body.result.path.map((s: any) => s.id)).toEqual(['start', 'intake', 'route', 'director', 'end']);
    expect(sim.body.result.total_sla_days).toBe(5);
    const broken = { ...wf, edges: wf.edges.filter((e) => !(e.from === 'manager')) };
    const v = await ctx.api('admin', 'PUT', `${C}/versions/${r.body.version.id}`, { payload: broken });
    expect(v.body.validation.valid).toBe(false);
    expect(JSON.stringify(v.body.validation.issues)).toMatch(/ngõ cụt|deadlock/);
    expect((await ctx.api('admin', 'POST', `${C}/versions/${r.body.version.id}/test`, { sample: {} })).status).toBe(422);
  });

  it('form preview by role: visibility / editability follow the role permissions in DB; layout groups pass through; no business data', async () => {
    const payload = {
      entity: 'pr',
      groups: [{ key: 'commercial', label_vi: 'Thương mại' }, { key: 'finance', label_vi: 'Tài chính', collapsed: true }],
      fields: [
        { key: 'qty', label_vi: 'Số lượng', type: 'NUMBER', group: 'commercial', width: 'half', order: 10 },
        { key: 'total', label_vi: 'Thành tiền', type: 'FORMULA', formula: 'qty * 2', group: 'commercial', width: 'half', order: 20 },
        { key: 'secret_note', label_vi: 'Ghi chú tài chính', type: 'TEXT', group: 'finance', view_permission: 'pr.view_financial', edit_permission: 'pr.approve', order: 30 },
      ],
    };
    // chỉ người có config.read
    expect((await ctx.api('buyer1', 'POST', `${C}/form-preview`, { payload, role: 'PURCHASER' })).status).toBe(403);
    const roles = await ctx.api('auditor', 'GET', `${C}/form-preview/roles`);
    expect(roles.status).toBe(200);
    expect(roles.body.map((r: any) => r.code)).toEqual(expect.arrayContaining(['DIRECTOR', 'GUEST', 'PURCHASER']));
    expect(ROLES.find((r) => r.code === 'PURCHASER')!.permissions).toHaveProperty('pr.update');
    for (const code of ['DIRECTOR', 'GUEST', 'PURCHASER']) {
      const perms = ROLES.find((r) => r.code === code)!.permissions;
      const r = await ctx.api('admin', 'POST', `${C}/form-preview`, { payload, role: code });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.groups.map((g: any) => g.key)).toEqual(['commercial', 'finance']);
      const by = Object.fromEntries(r.body.fields.map((f: any) => [f.key, f]));
      const read = 'pr.read' in perms; const update = 'pr.update' in perms;
      expect(r.body.record_access).toMatchObject({ read, update });
      expect(by.qty).toMatchObject({ visible: read, editable: read && update, width: 'half', group: 'commercial' });
      expect(by.total).toMatchObject({ visible: read, editable: false });
      expect(by.secret_note.visible).toBe(read && 'pr.view_financial' in perms);
      expect(by.secret_note.editable).toBe(read && update && 'pr.view_financial' in perms && 'pr.approve' in perms);
      expect(r.body).not.toHaveProperty('data');
    }
    // vai trò không tồn tại -> 404; bộ trường sai (nhóm chưa khai báo) -> 422
    expect((await ctx.api('admin', 'POST', `${C}/form-preview`, { payload, role: 'NO_SUCH_ROLE' })).status).toBe(404);
    const bad = await ctx.api('admin', 'POST', `${C}/form-preview`, { payload: { ...payload, groups: [{ key: 'commercial', label_vi: 'Thương mại' }] }, role: 'DIRECTOR' });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toMatch(/finance/);
  });

  it('formula builder endpoint evaluates safely', async () => {
    const ok = await ctx.api('admin', 'POST', `${C}/expressions/evaluate`, { expression: 'ROUND(a * 1.1, 0)', context: { a: 1000 } });
    expect(ok.body).toEqual({ ok: true, refs: ['a'], value: '1100' });
    const bad = await ctx.api('admin', 'POST', `${C}/expressions/evaluate`, { expression: 'require("child_process")' });
    expect(bad.body.ok).toBe(false);
  });
});
