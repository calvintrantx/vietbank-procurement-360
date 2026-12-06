import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';
import { runReminders } from '../../src/modules/notifications/service.js';

// Phase MN-5b: hợp đồng tự gia hạn + hạn báo trước (AT-MN-20, 21), lịch thanh toán theo sự kiện (AT-MN-23),
// thanh toán từng phần / Planned vs Actual / dòng tiền (AT-MN-24…26).
let ctx: Ctx; let mgr: string; let vendor: string;
const C = '/api/v1/contracts';
const uniq = () => Math.random().toString(36).slice(2, 8).toUpperCase();
const month = (offsetDays: number) => isoDate(offsetDays).slice(0, 7);

beforeAll(async () => {
  ctx = await createCtx();
  mgr = await ctx.userId('manager');
  vendor = (await ctx.pool.query(`SELECT id FROM vendors WHERE status = 'ACTIVE' ORDER BY code LIMIT 1`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

const mkContract = async (opts: { expiry?: string | null; total?: number; effective?: string } = {}) => (await ctx.pool.query(
  `INSERT INTO contracts (code, doc_type, contract_no, title, vendor_id, currency, fx_rate_to_vnd, value_before_vat, total_value, total_vnd, status,
                          signed_date, effective_date, expiry_date, owner_id, created_by)
   VALUES ($1,'CONTRACT',$1,'Hợp đồng dịch vụ kiểm thử MN-5b',$2,'VND',1,$3,$3,$3,'ACTIVE',$4,$4,$5,$6,$6) RETURNING id`,
  [`HD-5B-${uniq()}`, vendor, opts.total ?? 1_000_000_000, opts.effective ?? isoDate(-300), opts.expiry === undefined ? isoDate(40) : opts.expiry, mgr])).rows[0].id as string;

const detail = async (id: string, user = 'manager') => (await ctx.api(user, 'GET', `${C}/${id}`)).body;

describe('Contract auto-renewal and notice deadline (AT-MN-20, 21)', () => {
  it('validates renewal fields, computes the notice deadline, lists and alerts before the NOTICE deadline (not only expiry)', async () => {
    const id = await mkContract({ expiry: isoDate(40) });
    let ct = await detail(id);
    const noTerm = await ctx.api('manager', 'PATCH', `${C}/${id}`, { version: ct.version, auto_renewal: true });
    expect(noTerm.status).toBe(400);
    expect(noTerm.body.error.code).toBe('RENEWAL_TERM_REQUIRED');
    const ok = await ctx.api('manager', 'PATCH', `${C}/${id}`, {
      version: ct.version, auto_renewal: true, initial_term_months: 12, renewal_term_months: 12, max_renewals: 1, renewal_notice_days: 30,
      termination_notice_days: 45, renewal_conditions: 'Tự gia hạn 12 tháng nếu không bên nào thông báo', renewal_owner_id: await ctx.userId('buyer1'),
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    ct = ok.body;
    expect(ct).toMatchObject({
      auto_renewal: true, renewal_term_months: 12, renewal_notice_days: 30, renewal_notice_deadline: isoDate(10), termination_notice_deadline: isoDate(-5),
      days_to_notice: 10, days_to_expiry: 40, renewal_count: 0, notice_missed: false, renewal_owner_name: 'Hoàng Văn Em',
    });

    const list = await ctx.api('manager', 'GET', `${C}?notice_within_days=15&sort=renewal_notice_deadline&page_size=200`);
    expect(list.body.items.map((x: any) => x.id)).toContain(id);
    const auto = await ctx.api('manager', 'GET', `${C}?auto_renewal=true&page_size=200`);
    expect(auto.body.items.every((x: any) => x.auto_renewal)).toBe(true);

    // Cảnh báo theo HẠN BÁO TRƯỚC (còn 10 ngày, mốc 14), tách khỏi cảnh báo ngày hết hạn (còn 40 ngày).
    await runReminders(ctx.pool);
    const n = await ctx.pool.query(`SELECT user_id, event, title FROM notifications WHERE entity_id = $1 ORDER BY event`, [id]);
    expect(n.rows.map((r) => r.event)).toContain('CONTRACT_NOTICE_DEADLINE');
    expect(n.rows.find((r) => r.event === 'CONTRACT_NOTICE_DEADLINE').title).toContain('10 ngày');
    const recipients = new Set(n.rows.filter((r) => r.event === 'CONTRACT_NOTICE_DEADLINE').map((r) => r.user_id));
    expect(recipients.has(await ctx.userId('buyer1')) || recipients.has(mgr)).toBe(true);
    const before = n.rowCount;
    await runReminders(ctx.pool);
    expect((await ctx.pool.query(`SELECT 1 FROM notifications WHERE entity_id = $1`, [id])).rowCount).toBe(before);

    // Đã chốt quyết định thì không còn cảnh báo cho hạn này.
    const decided = await ctx.api('manager', 'PATCH', `${C}/${id}`, { version: ct.version, renewal_decision: 'RENEW', renewal_decision_note: 'Gia hạn theo đánh giá NCC' });
    expect(decided.body.renewal_decision).toBe('RENEW');
    ct = decided.body;

    // Gia hạn: hết hạn mới = cũ + 12 tháng, lưu lịch sử, audit; vượt số lần tối đa bị chặn.
    const renew = await ctx.api('manager', 'POST', `${C}/${id}/actions`, { action: 'renew', version: ct.version, reason: 'Ghi nhận tự gia hạn kỳ 2' });
    expect(renew.status, JSON.stringify(renew.body)).toBe(200);
    const next = new Date(`${isoDate(40)}T00:00:00Z`); next.setUTCMonth(next.getUTCMonth() + 12);
    expect(renew.body).toMatchObject({ expiry_date: next.toISOString().slice(0, 10), renewal_count: 1, actual_renewal_date: isoDate(0), renewal_decision: null });
    expect(renew.body.renewals).toHaveLength(1);
    expect(renew.body.renewals[0]).toMatchObject({ seq: 1, previous_expiry: isoDate(40), term_months: 12, is_automatic: true });
    const again = await ctx.api('manager', 'POST', `${C}/${id}/actions`, { action: 'renew', version: renew.body.version });
    expect(again.body.error.code).toBe('RENEWAL_CAP');
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'contract' AND entity_id = $1 ORDER BY occurred_at`, [id]);
    expect(audit.rows.map((a) => a.action)).toContain('contract.renewed');
  });

  it('manual renewal needs the RENEW decision; NOT_RENEW blocks it; a passed notice deadline without decision is flagged', async () => {
    const id = await mkContract({ expiry: isoDate(5) });
    let ct = await detail(id);
    const set = await ctx.api('manager', 'PATCH', `${C}/${id}`, { version: ct.version, renewal_term_months: 6, renewal_notice_days: 30 });
    ct = set.body;
    expect(ct).toMatchObject({ auto_renewal: false, renewal_notice_deadline: isoDate(-25), notice_missed: true });
    const missed = await ctx.api('manager', 'GET', `${C}?notice_missed=true&page_size=200`);
    expect(missed.body.items.map((x: any) => x.id)).toContain(id);
    const noDecision = await ctx.api('manager', 'POST', `${C}/${id}/actions`, { action: 'renew', version: ct.version });
    expect(noDecision.body.error.code).toBe('RENEWAL_DECISION_REQUIRED');
    const no = await ctx.api('manager', 'PATCH', `${C}/${id}`, { version: ct.version, renewal_decision: 'NOT_RENEW' });
    expect(no.body.notice_missed).toBe(false);
    const blocked = await ctx.api('manager', 'POST', `${C}/${id}/actions`, { action: 'renew', version: no.body.version });
    expect(blocked.body.error.code).toBe('RENEWAL_DECLINED');
    // Không có ngày hết hạn thì không đặt được hạn báo trước.
    const open = await mkContract({ expiry: null });
    const o = await detail(open);
    const bad = await ctx.api('manager', 'PATCH', `${C}/${open}`, { version: o.version, renewal_notice_days: 30 });
    expect(bad.body.error.code).toBe('EXPIRY_REQUIRED');
    // Người không có contract.update không sửa được trường gia hạn.
    const f = await ctx.api('finance', 'PATCH', `${C}/${id}`, { version: no.body.version, renewal_decision: 'RENEW' });
    expect(f.status).toBe(403);
  });
});

describe('Event-based payment schedule, partial payments and cash flow (AT-MN-23…26)', () => {
  let id: string; let msAcc: string; let msInv: string; let msFix: string;

  it('derives due dates from acceptance / invoice dates plus N days; event not yet happened = awaiting trigger', async () => {
    id = await mkContract({ expiry: isoDate(400), total: 1_000_000_000 });
    const ct = await detail(id);
    const fixedNoDate = await ctx.api('manager', 'POST', `${C}/${id}/milestones`, { description: 'Đợt thiếu ngày', planned_amount_before_vat: '1000000' });
    expect(fixedNoDate.body.error.code).toBe('PLANNED_DATE_REQUIRED');
    const a = await ctx.api('manager', 'POST', `${C}/${id}/milestones`, {
      description: 'Thanh toán sau nghiệm thu', planned_amount_before_vat: '400000000', planned_date: isoDate(30),
      trigger_type: 'ACCEPTANCE', due_basis: 'ACCEPTANCE', due_days: 15, required_documents: 'Biên bản nghiệm thu, hoá đơn',
    });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    msAcc = a.body.milestones.find((m: any) => m.description === 'Thanh toán sau nghiệm thu').id;
    let m = a.body.milestones.find((x: any) => x.id === msAcc);
    expect(m).toMatchObject({ trigger_type: 'ACCEPTANCE', due_basis: 'ACCEPTANCE', due_days: 15, basis_date: null, due_date: null, derived_status: 'AWAITING_TRIGGER' });

    // Biên bản nghiệm thu được chấp nhận 20 ngày trước › đến hạn = nghiệm thu + 15 = 5 ngày trước › quá hạn 5 ngày.
    await ctx.pool.query(`INSERT INTO acceptances (code, contract_id, milestone_id, acceptance_type, status, created_by, decided_by, decided_at)
      VALUES ($1,$2,$3,'SERVICE','ACCEPTED',$4,$4,($5::date + time '10:00'))`, [`ACC-5B-${uniq()}`, id, msAcc, mgr, isoDate(-20)]);
    m = (await detail(id)).milestones.find((x: any) => x.id === msAcc);
    expect(m).toMatchObject({ basis_date: isoDate(-20), due_date: isoDate(-5), derived_status: 'OVERDUE', delay_days: 5 });

    const i = await ctx.api('manager', 'POST', `${C}/${id}/milestones`, {
      description: 'Thanh toán theo hoá đơn', planned_amount_before_vat: '300000000', trigger_type: 'GO_LIVE', due_basis: 'INVOICE', due_days: 30,
    });
    msInv = i.body.milestones.find((x: any) => x.description === 'Thanh toán theo hoá đơn').id;
    let inv = i.body.milestones.find((x: any) => x.id === msInv);
    expect(inv.derived_status).toBe('AWAITING_TRIGGER');
    const upd = await ctx.api('manager', 'PATCH', `${C}/milestones/${msInv}`, { version: inv.version, invoice_date: isoDate(10) });
    inv = upd.body.milestones.find((x: any) => x.id === msInv);
    expect(inv).toMatchObject({ basis_date: isoDate(10), due_date: isoDate(40), derived_status: 'NOT_DUE' });

    const f = await ctx.api('manager', 'POST', `${C}/${id}/milestones`, { description: 'Tạm ứng', planned_amount_before_vat: '200000000', planned_date: isoDate(-40), trigger_type: 'ADVANCE' });
    msFix = f.body.milestones.find((x: any) => x.description === 'Tạm ứng').id;
    expect(f.body.milestones.find((x: any) => x.id === msFix)).toMatchObject({ due_basis: 'FIXED_DATE', due_date: isoDate(-40) });
    expect(ct.id).toBe(id);
  });

  it('records partial payments with evidence; planned vs actual and the monthly cash-flow forecast reconcile', async () => {
    // Tạm ứng: trả một phần 150tr (PAID, có chứng từ - ghi trực tiếp dữ liệu nguồn như luồng xác nhận).
    await ctx.pool.query(`INSERT INTO payments (code, milestone_id, payment_type, status, request_date, amount, currency, fx_rate_to_vnd, amount_vnd, actual_date,
        payment_ref, requested_by, confirmed_by, confirmed_at) VALUES ($1,$2,'ADVANCE','PAID',$3,150000000,'VND',1,150000000,$3,'UNC-5B',$4,$5,now())`,
    [`PMT-5B-${uniq()}`, msFix, isoDate(-35), await ctx.userId('buyer1'), await ctx.userId('finance')]);
    const d = await detail(id);
    expect(d.milestones.find((m: any) => m.id === msFix)).toMatchObject({ derived_status: 'OVERDUE', paid_to_date: '150000000.00', outstanding: '50000000.00' });

    const r = await ctx.api('manager', 'GET', `${C}/cash-flow?contract_id=${id}&from=${month(-40)}&months=3`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const cf = r.body;
    expect(cf.contracts).toBe(1);
    const row = (mm: string) => cf.months.find((x: any) => x.month === mm) ?? { planned: '0', actual: '0', forecast: '0' };
    // Kế hoạch theo tháng đến hạn: tạm ứng (T-40), nghiệm thu (T-5), hoá đơn (T+40).
    expect(row(month(-40)).planned).toBe('200000000');
    expect(row(month(-35)).actual).toBe('150000000');
    // Dự báo: phần còn lại của đợt quá hạn dồn vào tháng hiện tại (50tr tạm ứng + 400tr nghiệm thu).
    expect(row(month(0)).forecast).toBe(String(50_000_000 + 400_000_000 + (month(40) === month(0) ? 300_000_000 : 0)));
    expect(cf.totals).toMatchObject({ planned: '900000000', actual: '150000000', outstanding: '750000000' });
    expect(cf.overdue).toBe(2);
    const sch = cf.schedule.find((s: any) => s.milestone_id === msInv);
    expect(sch).toMatchObject({ due_basis: 'INVOICE', due_date: isoDate(40), planned_vnd: '300000000', outstanding_vnd: '300000000' });
    for (const x of cf.months) expect(BigInt(x.variance)).toBe(BigInt(x.actual) - BigInt(x.planned));
  });

  it('cash flow follows contract scope and price visibility', async () => {
    const req = await ctx.api('requestor', 'GET', `${C}/cash-flow?contract_id=${id}`);
    expect(req.status).toBe(200);
    expect(req.body).toMatchObject({ contracts: 0, totals: { planned: '0', actual: '0', outstanding: '0' }, schedule: [] });
    const fin = await ctx.api('finance', 'GET', `${C}/cash-flow?contract_id=${id}`);
    expect(fin.body.contracts).toBe(1);
    const bad = await ctx.api('manager', 'GET', `${C}/cash-flow?from=2026-13`);
    expect(bad.status).toBe(400);
  });
});
