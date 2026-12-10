import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

// Phase MN-3 (REQ-MN-011…013): sổ TTNS ↔ nhiều PR, trường hồ sơ mở rộng, PR con kế thừa / riêng, tiến độ PR gốc, submenu.
let ctx: Ctx; let cat: string; let itDept: string;
const PR = '/api/v1/prs';
const T = '/api/v1/ttns';
const uniq = () => Math.random().toString(36).slice(2, 8).toUpperCase();

beforeAll(async () => {
  ctx = await createCtx();
  cat = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  itDept = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'IT'`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

const mkPr = async (user: string, budget: string, extra: Record<string, unknown> = {}) => {
  const r = await ctx.api(user, 'POST', PR, {
    title: 'PR kiểm thử TTNS', pr_type: 'it', expense_type: 'CAPEX', category_id: cat, budget_amount: budget, currency: 'VND',
    deadline: isoDate(40), ...extra,
  });
  return r;
};
const get = async (u: string, id: string) => (await ctx.api(u, 'GET', `${PR}/${id}`)).body;
const act = (u: string, pr: any, action: string) => ctx.api(u, 'POST', `${PR}/${pr.id}/transitions`, { action, version: pr.version });

describe('Migration 055: legacy TTNS numbers', () => {
  it('turns each distinct ttns_ref into one TTNS record and links the PRs (statements taken from the migration file)', async () => {
    const sql = readFileSync(path.resolve(__dirname, '../../migrations/055_ttns_pr_upgrade.sql'), 'utf8');
    const start = sql.indexOf('INSERT INTO ttns_records');
    const end = sql.indexOf('-- PR con đã có');
    expect(start).toBeGreaterThan(0);
    const convert = sql.slice(start, end);
    const c = await ctx.pool.connect();
    try {
      await c.query('BEGIN');
      const u = await ctx.userId('buyer1');
      const ref = `LEG-${uniq()}`;
      // created_at is explicit: inside one transaction now() is identical, and the migration keeps the earliest PR's spelling.
      for (const [i, r] of [ref, ` ${ref.toLowerCase()} `].entries()) {
        await c.query(`INSERT INTO purchase_requests (code, title, pr_type, expense_type, department_id, budget_amount, currency, fx_rate_to_vnd, budget_amount_vnd, created_by, requester_id, ttns_ref, ttns_approved_date, created_at)
                       VALUES ($1, 'Legacy', 'it', 'CAPEX', $2, 1, 'VND', 1, 1, $3, $3, $4, CURRENT_DATE, now() - make_interval(mins => $5::int))`, [`PR-LEG-${uniq()}`, itDept, u, r, 10 - i]);
      }
      await c.query(convert);
      const t = await c.query('SELECT id, ttns_no, status, is_legacy FROM ttns_records WHERE lower(ttns_no) = lower($1)', [ref]);
      expect(t.rowCount).toBe(1);
      expect(t.rows[0]).toMatchObject({ ttns_no: ref, status: 'SUBMITTED', is_legacy: true });
      const linked = await c.query('SELECT count(*)::int AS n FROM purchase_requests WHERE ttns_id = $1', [t.rows[0].id]);
      expect(linked.rows[0].n).toBe(2);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});

describe('TTNS register', () => {
  it('creates, enforces unique numbers, scope (404 outside) and hides the amount without pr.view_financial', async () => {
    const no = `TTNS-${uniq()}`;
    const r = await ctx.api('requestor', 'POST', T, { ttns_no: no, title: 'Nâng cấp máy chủ', approved_amount_vnd: '800000000', created_date: isoDate(-3) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ ttns_no: no, status: 'DRAFT', department_id: itDept, approved_amount_vnd: '800000000' });
    expect((await ctx.api('requestor', 'POST', T, { ttns_no: no.toLowerCase(), title: 'Trùng số' })).body.error.code).toBe('TTNS_NO_EXISTS');
    // Khách (chỉ PR được chia sẻ) không thấy; cán bộ mua sắm tra cứu được; pháp chế đọc được nhưng không thấy số tiền.
    expect((await ctx.api('guest', 'GET', `${T}/${r.body.id}`)).status).toBe(404);
    const buyer = await ctx.api('buyer3', 'GET', `${T}/${r.body.id}`);
    expect(buyer.status).toBe(200);
    expect(buyer.body.approved_amount_vnd).toBeNull();
    const legal = await ctx.api('legal', 'GET', `${T}/${r.body.id}`);
    expect(legal.status).toBe(200);
    expect(legal.body.approved_amount_vnd).toBeNull();
    expect(legal.body.figures).toBeNull();
    // Người lập không được tạo TTNS cho đơn vị khác.
    const proc = (await ctx.pool.query(`SELECT id FROM departments WHERE code = 'PROC'`)).rows[0].id;
    expect((await ctx.api('requestor', 'POST', T, { ttns_no: `X-${uniq()}`, title: 'Đơn vị khác', department_id: proc })).body.error.code).toBe('DEPARTMENT_NOT_ALLOWED');
    // Duyệt cần số tiền + ngày duyệt; sau duyệt không được đổi số tiền.
    const submitted = await ctx.api('requestor', 'PATCH', `${T}/${r.body.id}`, { version: r.body.version, status: 'APPROVED' });
    expect(submitted.body.error.code).toBe('INVALID_TRANSITION');
    let cur = (await ctx.api('requestor', 'PATCH', `${T}/${r.body.id}`, { version: r.body.version, status: 'SUBMITTED', submitted_date: isoDate(-1) })).body;
    cur = (await ctx.api('requestor', 'PATCH', `${T}/${r.body.id}`, { version: cur.version, status: 'APPROVED' })).body;
    expect(cur.status).toBe('APPROVED');
    expect(cur.approved_date).toBeTruthy();
    const locked = await ctx.api('requestor', 'PATCH', `${T}/${r.body.id}`, { version: cur.version, approved_amount_vnd: '900000000' });
    expect(locked.body.error.code).toBe('TTNS_APPROVED_LOCKED');
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'ttns' AND entity_id = $1 ORDER BY id`, [r.body.id]);
    expect(audit.rows.map((x) => x.action)).toEqual(['ttns.created', 'ttns.updated', 'ttns.updated']);
  });

  it('caps the total of linked root PRs at the TTNS amount, child PRs do not count twice, and syncs the TTNS number', async () => {
    const no = `TTNS-${uniq()}`;
    const t = (await ctx.api('manager', 'POST', T, { ttns_no: no, title: 'Trang bị PC', department_id: itDept, status: 'APPROVED', approved_amount_vnd: '1000000000', approved_date: isoDate(-1) })).body;
    expect(t.status).toBe('APPROVED');
    const a = await mkPr('buyer1', '600000000', { ttns_id: t.id, pic_id: await ctx.userId('buyer1') });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body).toMatchObject({ ttns_id: t.id, ttns_no: no, ttns_ref: no });
    const b = await mkPr('buyer1', '300000000', { ttns_id: t.id });
    expect(b.status).toBe(201);
    const over = await mkPr('buyer1', '200000000', { ttns_id: t.id });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('TTNS_AMOUNT_EXCEEDED');
    // Tăng ngân sách PR vượt trần cũng bị chặn.
    const up = await ctx.api('buyer1', 'PATCH', `${PR}/${b.body.id}`, { version: b.body.version, budget_amount: '450000000' });
    expect(up.body.error.code).toBe('TTNS_AMOUNT_EXCEEDED');
    // PR con nằm trong ngân sách PR gốc: không cộng thêm vào trần.
    await ctx.api('buyer1', 'POST', `${PR}/${a.body.id}/lines`, { item_name: 'PC', quantity: '10', est_unit_price: '60000000', brand: 'Dell', model: 'OptiPlex 7020', sku: 'DL-7020', warranty_term: '36 tháng' });
    const lineId = (await get('buyer1', a.body.id)).lines[0].id;
    const child = await ctx.api('buyer1', 'POST', `${PR}/${a.body.id}/children`, { title: 'PR con PC đợt 1', budget_amount: '300000000', split_criteria: 'DELIVERY', split_note: 'Giao quý 1', lines: [{ source_line_id: lineId, quantity: '5' }] });
    expect(child.status, JSON.stringify(child.body)).toBe(201);
    expect(child.body).toMatchObject({ ttns_id: t.id, ttns_ref: no, split_criteria: 'DELIVERY', split_note: 'Giao quý 1' });
    expect(child.body.lines[0]).toMatchObject({ brand: 'Dell', model: 'OptiPlex 7020', sku: 'DL-7020', warranty_term: '36 tháng' });
    const detail = (await ctx.api('manager', 'GET', `${T}/${t.id}`)).body;
    expect(detail.figures).toEqual({ linked_root_total_vnd: '900000000', remaining_vnd: '100000000' });
    expect(detail.prs).toHaveLength(3);
    // Danh sách PR lọc theo TTNS
    const list = await ctx.api('manager', 'GET', `${PR}?ttns_id=${t.id}&page_size=50`);
    expect(list.body.items).toHaveLength(3);
    // TTNS đã huỷ / từ chối không gắn được; huỷ TTNS khi còn PR mở bị chặn.
    expect((await ctx.api('manager', 'PATCH', `${T}/${t.id}`, { version: detail.version, status: 'CANCELLED' })).body.error.code).toBe('TTNS_HAS_OPEN_PRS');
    const rej = (await ctx.api('manager', 'POST', T, { ttns_no: `R-${uniq()}`, title: 'Bị từ chối', department_id: itDept, status: 'SUBMITTED' })).body;
    await ctx.api('manager', 'PATCH', `${T}/${rej.id}`, { version: rej.version, status: 'REJECTED' });
    expect((await mkPr('buyer1', '1000', { ttns_id: rej.id })).body.error.code).toBe('TTNS_CLOSED');
    // ttns_ref không sửa tay khi đã gắn TTNS
    const a2 = await get('buyer1', a.body.id);
    expect((await ctx.api('buyer1', 'PATCH', `${PR}/${a.body.id}`, { version: a2.version, ttns_ref: 'SAI' })).body.error.code).toBe('TTNS_REF_FROM_TTNS');
  });
});

describe('PR record fields and parent / child rules', () => {
  it('stores PR number, beneficiary, technical owner and contact; PR number is unique', async () => {
    const prNo = `PRNO-${uniq()}`;
    const r = await mkPr('buyer1', '50000000', {
      pr_no: prNo, beneficiary_department_id: itDept, technical_owner_id: await ctx.userId('requestor'),
      contact_name: 'Trịnh Văn Phúc', contact_email: 'phuc@example.test', contact_phone: '+84 28 1234 5678',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ pr_no: prNo, beneficiary_department_id: itDept, technical_owner_name: 'Trịnh Văn Phúc', contact_phone: '+84 28 1234 5678' });
    expect(r.body.pr_no).not.toBe(r.body.code);
    expect((await mkPr('buyer1', '1000', { pr_no: prNo.toLowerCase() })).body.error.code).toBe('PR_NO_EXISTS');
    expect((await mkPr('buyer1', '1000', { contact_email: 'not-an-email' })).status).toBe(400);
    expect((await ctx.api('buyer1', 'PATCH', `${PR}/${r.body.id}`, { version: r.body.version, split_criteria: 'VENDOR' })).body.error.code).toBe('NOT_A_CHILD');
  });

  it('child PRs keep inherited fields in sync with the parent, own fields stay editable, parent progress rolls up', async () => {
    const parent = (await mkPr('buyer1', '900000000', { pic_id: await ctx.userId('buyer1') })).body;
    await ctx.api('buyer1', 'POST', `${PR}/${parent.id}/lines`, { item_name: 'Switch', quantity: '9', est_unit_price: '100000000', oem: 'Cisco' });
    const lineId = (await get('buyer1', parent.id)).lines[0].id;
    const c1 = (await ctx.api('buyer1', 'POST', `${PR}/${parent.id}/children`, { title: 'PR con 1', budget_amount: '600000000', lines: [{ source_line_id: lineId, quantity: '6' }] })).body;
    const c2 = (await ctx.api('buyer1', 'POST', `${PR}/${parent.id}/children`, { title: 'PR con 2', budget_amount: '300000000', lines: [{ source_line_id: lineId, quantity: '3' }] })).body;
    expect(c1.inherited_fields).toContain('department_id');
    expect(c1.split_criteria).toBe('LINE');
    expect(c1.lines[0].oem).toBe('Cisco');

    // Trường kế thừa: không sửa ở PR con
    const bad = await ctx.api('buyer1', 'PATCH', `${PR}/${c1.id}`, { version: c1.version, technical_owner_id: await ctx.userId('requestor') });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe('CHILD_FIELD_INHERITED');
    expect((await ctx.api('buyer1', 'PATCH', `${PR}/${c1.id}/lines/${c1.lines[0].id}`, { brand: 'Khác' })).body.error.code).toBe('CHILD_ITEM_FROM_PARENT');
    // Trường riêng: sửa được
    const own = await ctx.api('buyer1', 'PATCH', `${PR}/${c1.id}`, { version: c1.version, contact_name: 'Đầu mối riêng', split_criteria: 'VENDOR', progress: 50 });
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    // Sửa ở PR gốc thì lan xuống PR con
    const p1 = await get('buyer1', parent.id);
    const prop = await ctx.api('buyer1', 'PATCH', `${PR}/${parent.id}`, { version: p1.version, technical_owner_id: await ctx.userId('requestor'), beneficiary_department_id: itDept });
    expect(prop.status, JSON.stringify(prop.body)).toBe(200);
    const c1b = await get('buyer1', c1.id);
    expect(c1b).toMatchObject({ technical_owner_id: await ctx.userId('requestor'), beneficiary_department_id: itDept, contact_name: 'Đầu mối riêng' });
    // Sửa thông tin hàng hoá ở dòng PR gốc thì dòng PR con theo
    await ctx.api('buyer1', 'PATCH', `${PR}/${parent.id}/lines/${lineId}`, { brand: 'Cisco Catalyst' });
    expect((await get('buyer1', c2.id)).lines[0].brand).toBe('Cisco Catalyst');

    // Tiến độ PR gốc = bình quân gia quyền theo ngân sách: (600*50 + 300*0) / 900 = 33
    const p2 = await get('buyer1', parent.id);
    expect(p2.progress).toBe(33);
    expect((await ctx.api('buyer1', 'PATCH', `${PR}/${parent.id}`, { version: p2.version, progress: 90 })).body.error.code).toBe('PROGRESS_FROM_CHILDREN');
    const roll = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE entity = 'pr' AND entity_id = $1 AND action = 'pr.progress_rolled_up'`, [parent.id]);
    expect(roll.rows[0].n).toBeGreaterThanOrEqual(1);
    const propAudit = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE entity = 'pr' AND entity_id = $1 AND action = 'pr.inherited_propagated'`, [parent.id]);
    expect(propAudit.rows[0].n).toBe(1);

    // Hoàn thành một phần: một PR con đóng, PR con còn lại đang mở (đặt trạng thái trực tiếp để dựng dữ liệu kiểm thử)
    await ctx.pool.query(`UPDATE purchase_requests SET status = 'CLOSED', progress = 100 WHERE id = $1`, [c2.id]);
    const partial = await ctx.api('manager', 'GET', `${PR}?partial=true&page_size=200`);
    expect(partial.body.items.map((x: any) => x.id)).toContain(parent.id);
    expect(partial.body.items.map((x: any) => x.id)).not.toContain(c1.id);
  });
});

describe('Submenu filters and segregation of duties', () => {
  it('pending=docs / assignment find submitted PRs that are not accepted or have no PIC', async () => {
    const noPic = (await mkPr('buyer1', '10000000')).body;
    const sub = await act('buyer1', noPic, 'submit');
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    const draft = (await mkPr('buyer1', '10000000')).body;
    const ids = async (q: string) => (await ctx.api('manager', 'GET', `${PR}?${q}&page_size=200`)).body.items.map((x: any) => x.id);
    expect(await ids('pending=assignment')).toContain(noPic.id);
    expect(await ids('pending=docs')).toContain(noPic.id);
    expect(await ids('pending=any')).toContain(noPic.id);
    expect(await ids('pending=any')).not.toContain(draft.id);
    expect((await ctx.api('manager', 'GET', `${PR}?pending=wrong`)).status).toBe(400);
  });

  it('the TTNS budget approver cannot accept the documents or assign the PIC of a linked PR', async () => {
    const t = (await ctx.api('manager', 'POST', T, { ttns_no: `SOD-${uniq()}`, title: 'Kiểm tra SoD', department_id: itDept, budget_approver_id: await ctx.userId('lead.it') })).body;
    let pr = (await mkPr('buyer1', '20000000', { ttns_id: t.id, pic_id: await ctx.userId('buyer1') })).body;
    // Phân công lại PIC bởi người duyệt ngân sách
    const assign = await ctx.api('lead.it', 'PATCH', `${PR}/${pr.id}`, { version: pr.version, pic_id: await ctx.userId('buyer2') });
    expect(assign.status, JSON.stringify(assign.body)).toBe(403);
    expect(assign.body.error.code).toBe('SOD_TTNS_BUDGET_APPROVER');
    pr = (await act('buyer1', pr, 'submit')).body;
    for (const it of pr.intake.checklist.items.filter((x: any) => x.requirement === 'MANDATORY')) {
      expect((await ctx.api('buyer1', 'PATCH', `${PR}/${pr.id}/checklist/${it.id}`, { status: 'ACCEPTED' })).status).toBe(200);
    }
    pr = await get('buyer1', pr.id);
    const accept = await ctx.api('lead.it', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'ACCEPT', version: pr.version });
    expect(accept.status).toBe(403);
    expect(accept.body.error.code).toBe('SOD_TTNS_BUDGET_APPROVER');
    expect((await ctx.api('buyer1', 'POST', `${PR}/${pr.id}/intake-decisions`, { decision: 'ACCEPT', version: pr.version })).status).toBe(200);
  });
});
