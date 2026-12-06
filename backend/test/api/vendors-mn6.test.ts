import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';
import { toCents } from '../../src/modules/vendors/signatory.js';

// Phase MN-6: loại NCC cấu hình được, người liên hệ, người ký / uỷ quyền theo thời gian (REQ-MN-041, 042),
// lịch sử quan hệ tự tổng hợp (REQ-MN-043, AT-MN-27), kho tài liệu tập trung (REQ-MN-037).
let ctx: Ctx;
const V = '/api/v1/vendors';
const uniq = () => Math.random().toString(36).slice(2, 8).toUpperCase();
const taxCode = () => String(Math.floor(1e9 + Math.random() * 8.9e9)).slice(0, 10);
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

// DUMP_FIXTURES=<thư mục> ghi phản hồi API thật làm fixture cho widget test Flutter (frontend/test/fixtures/mn6_*.json).
const dump = (name: string, body: unknown) => {
  if (process.env.DUMP_FIXTURES) writeFileSync(join(process.env.DUMP_FIXTURES, `mn6_${name}.json`), JSON.stringify(body, null, 2) + '\n');
};

const newVendor = async (extra: Record<string, unknown> = {}) => {
  const r = await ctx.api('proc.admin', 'POST', V, { name: `Công ty MN6 ${uniq()}`, tax_code: taxCode(), ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};

describe('Money helper', () => {
  it('converts decimal strings to cents without floats', () => {
    expect(toCents('1000000000')).toBe(100000000000n);
    expect(toCents('12.5')).toBe(1250n);
    expect(toCents('0.07')).toBe(7n);
  });
});

describe('Configurable vendor types (REQ-MN-041)', () => {
  it('system admin manages the type catalogue without reading vendors; vendors only use active configured types', async () => {
    const code = `CLOUD_${uniq()}`;
    expect((await ctx.api('admin', 'GET', `${V}/types?include_inactive=true`)).status).toBe(200);
    expect((await ctx.api('admin', 'GET', V)).status).toBe(403);
    expect((await ctx.api('buyer1', 'POST', `${V}/types`, { code, name_vi: 'Điện toán đám mây', name_en: 'Cloud' })).status).toBe(403);
    const t = await ctx.api('admin', 'POST', `${V}/types`, { code, name_vi: 'Điện toán đám mây', name_en: 'Cloud', sort_order: 7 });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    expect((await ctx.api('admin', 'POST', `${V}/types`, { code, name_vi: 'Trùng', name_en: 'Dup' })).body.error.code).toBe('DUPLICATE_CODE');
    const v = await newVendor({ vendor_type: code });
    const d = await ctx.api('buyer1', 'GET', `${V}/${v.id}`);
    expect(d.body).toMatchObject({ vendor_type: code, vendor_type_name_vi: 'Điện toán đám mây', contacts: [], signatories: [] });
    expect((await ctx.api('buyer1', 'GET', `${V}/types`)).body.items.find((x: any) => x.code === code)).toMatchObject({ vendor_count: 1 });

    expect((await ctx.api('admin', 'PATCH', `${V}/types/${code}`, { is_active: false })).status).toBe(200);
    const off = await ctx.api('proc.admin', 'POST', V, { name: `Công ty MN6 ${uniq()}`, vendor_type: code });
    expect(off.status).toBe(400);
    expect(off.body.error.code).toBe('INVALID_VENDOR_TYPE');
    expect((await ctx.api('proc.admin', 'POST', V, { name: `Công ty MN6 ${uniq()}`, vendor_type: 'NOT_A_TYPE' })).body.error.code).toBe('INVALID_VENDOR_TYPE');
    expect((await ctx.api('buyer1', 'GET', `${V}/types`)).body.items.map((x: any) => x.code)).not.toContain(code);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'vendor_type' AND entity_id = $1 ORDER BY occurred_at`, [code]);
    expect(audit.rows.map((a) => a.action)).toEqual(expect.arrayContaining(['vendor_type.created', 'vendor_type.updated']));
  });

  it('stores extended profile fields and enforces version on PATCH', async () => {
    const v = await newVendor({ short_name: 'MN6', address: '1 Lê Duẩn, Q1, TP.HCM', legal_representative: 'Nguyễn Văn A', relationship_since: '2019-03-01' });
    const d = (await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body;
    expect(d).toMatchObject({ short_name: 'MN6', legal_representative: 'Nguyễn Văn A', relationship_since: '2019-03-01', version: 1 });
    const ok = await ctx.api('proc.admin', 'PATCH', `${V}/${v.id}`, { version: 1, website: 'https://mn6.example', relationship_note: 'Đối tác từ dự án core banking' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ website: 'https://mn6.example', version: 2, short_name: 'MN6' });
    const stale = await ctx.api('proc.admin', 'PATCH', `${V}/${v.id}`, { version: 1, website: null });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    expect((await ctx.api('proc.admin', 'PATCH', `${V}/${v.id}`, { version: 2, website: null })).body.website).toBeNull();
  });
});

describe('Vendor contacts and signatories (REQ-MN-041, 042)', () => {
  it('keeps several contacts with one primary, versioned updates, soft delete and audit', async () => {
    const v = await newVendor();
    const C = `${V}/${v.id}/contacts`;
    expect((await ctx.api('buyer1', 'POST', C, { full_name: 'Không được' })).status).toBe(403);
    const a = await ctx.api('proc.admin', 'POST', C, { full_name: 'Trần Thị Bán', role: 'SALES', email: 'ban@mn6.test', is_primary: true });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const b = await ctx.api('proc.admin', 'POST', C, { full_name: 'Lê Văn Kỹ', role: 'TECHNICAL', phone: '0909000000', is_primary: true });
    expect(b.status).toBe(201);
    let d = (await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body;
    expect(d.contacts).toHaveLength(2);
    expect(d.contacts.filter((x: any) => x.is_primary).map((x: any) => x.full_name)).toEqual(['Lê Văn Kỹ']);
    const stale = await ctx.api('proc.admin', 'PATCH', `${C}/${a.body.id}`, { version: 1, position: 'Giám đốc KD' });
    expect(stale.status).toBe(409); // đã bị bỏ đầu mối chính nên version tăng
    const cur = d.contacts.find((x: any) => x.id === a.body.id);
    const up = await ctx.api('proc.admin', 'PATCH', `${C}/${a.body.id}`, { version: cur.version, position: 'Giám đốc KD', is_primary: true });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    d = (await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body;
    expect(d.contacts[0]).toMatchObject({ full_name: 'Trần Thị Bán', position: 'Giám đốc KD', is_primary: true });
    expect((await ctx.api('proc.admin', 'DELETE', `${C}/${b.body.id}`)).status).toBe(204);
    expect((await ctx.api('proc.admin', 'DELETE', `${C}/${b.body.id}`)).status).toBe(404);
    expect((await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body.contacts).toHaveLength(1);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'vendor' AND entity_id = $1`, [v.id]);
    expect(audit.rows.map((x) => x.action)).toEqual(expect.arrayContaining(['vendor.contact_added', 'vendor.contact_updated', 'vendor.contact_deleted']));
  });

  it('records signatories over time, validates, reports effective / expired / revoked, and filters the register', async () => {
    const v = await newVendor();
    const S = `${V}/${v.id}/signatories`;
    const poaNoNumber = await ctx.api('proc.admin', 'POST', S, { full_name: 'Phạm Uỷ Quyền', authority_type: 'POWER_OF_ATTORNEY', valid_from: isoDate(-10) });
    expect(poaNoNumber.body.error.code).toBe('AUTHORIZATION_NO_REQUIRED');
    const badPeriod = await ctx.api('proc.admin', 'POST', S, { full_name: 'Sai Kỳ', authority_type: 'LEGAL_REPRESENTATIVE', valid_from: isoDate(0), valid_to: isoDate(-1) });
    expect(badPeriod.body.error.code).toBe('INVALID_PERIOD');
    const rep = await ctx.api('proc.admin', 'POST', S, { full_name: 'Nguyễn Đại Diện', position: 'Tổng Giám đốc', authority_type: 'LEGAL_REPRESENTATIVE', valid_from: '2020-01-01' });
    expect(rep.status, JSON.stringify(rep.body)).toBe(201);
    expect(rep.body).toMatchObject({ state: 'EFFECTIVE', max_amount_vnd: null, days_to_expiry: null });
    const poa = await ctx.api('proc.admin', 'POST', S, {
      full_name: 'Phạm Uỷ Quyền', position: 'GĐ Kinh doanh', authority_type: 'POWER_OF_ATTORNEY', authorization_no: `UQ-${uniq()}`, authorized_by: 'Nguyễn Đại Diện',
      scope: 'Ký hợp đồng dịch vụ', max_amount_vnd: '500000000', valid_from: isoDate(-30), valid_to: isoDate(20),
    });
    expect(poa.status).toBe(201);
    expect(poa.body).toMatchObject({ state: 'EFFECTIVE', max_amount_vnd: '500000000.00', days_to_expiry: 20 });
    const old = await ctx.api('proc.admin', 'POST', S, { full_name: 'Hoàng Hết Hạn', authority_type: 'POWER_OF_ATTORNEY', authorization_no: 'UQ-OLD', valid_from: '2021-01-01', valid_to: '2021-12-31' });
    expect(old.body.state).toBe('EXPIRED');

    const exp = await ctx.api('buyer1', 'GET', `${V}/signatories?expiring_within_days=30&vendor_id=${v.id}`);
    expect(exp.body.items.map((x: any) => x.full_name)).toEqual(['Phạm Uỷ Quyền']);
    expect((await ctx.api('buyer1', 'GET', `${V}/signatories?state=EXPIRED&vendor_id=${v.id}`)).body.items.map((x: any) => x.full_name)).toEqual(['Hoàng Hết Hạn']);
    const all = await ctx.api('buyer1', 'GET', `${V}/signatories?q=${encodeURIComponent(v.code)}`);
    expect(all.body.total).toBe(3);
    expect(all.body.items[0]).toMatchObject({ vendor_code: v.code });

    const noReason = await ctx.api('proc.admin', 'PATCH', `${S}/${poa.body.id}`, { version: 1, status: 'REVOKED' });
    expect(noReason.body.error.code).toBe('REASON_REQUIRED');
    const rev = await ctx.api('proc.admin', 'PATCH', `${S}/${poa.body.id}`, { version: 1, status: 'REVOKED', revoked_reason: 'NCC thu hồi giấy uỷ quyền' });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    expect(rev.body).toMatchObject({ state: 'REVOKED', version: 2 });
    expect((await ctx.api('proc.admin', 'PATCH', `${S}/${poa.body.id}`, { version: 2, status: 'ACTIVE' })).body.error.code).toBe('SIGNATORY_REVOKED');
    expect((await ctx.api('buyer1', 'PATCH', `${S}/${rep.body.id}`, { version: 1, position: 'Chủ tịch' })).status).toBe(403);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'vendor' AND entity_id = $1`, [v.id]);
    expect(audit.rows.map((x) => x.action)).toEqual(expect.arrayContaining(['vendor.signatory_added', 'vendor.signatory_revoked']));
    dump('signatories', (await ctx.api('buyer1', 'GET', `${V}/signatories?q=${encodeURIComponent(v.code)}`)).body);
    await ctx.api('proc.admin', 'POST', `${V}/${v.id}/contacts`, { full_name: 'Trần Thị Bán', role: 'SALES', email: 'ban@mn6.test', is_primary: true });
    dump('vendor_detail', (await ctx.api('proc.admin', 'GET', `${V}/${v.id}`)).body);
  });

  it('a contract can only name a vendor signatory who is effective on the signing date and within the signing limit', async () => {
    const v = await newVendor();
    const other = await newVendor();
    const S = `${V}/${v.id}/signatories`;
    const limited = (await ctx.api('proc.admin', 'POST', S, { full_name: 'Hạn Mức Thấp', authority_type: 'POWER_OF_ATTORNEY', authorization_no: 'UQ-1', max_amount_vnd: '500000000', valid_from: '2024-01-01' })).body;
    const expired = (await ctx.api('proc.admin', 'POST', S, { full_name: 'Đã Hết Hạn', authority_type: 'POWER_OF_ATTORNEY', authorization_no: 'UQ-2', valid_from: '2024-01-01', valid_to: isoDate(-40) })).body;
    const rep = (await ctx.api('proc.admin', 'POST', S, { full_name: 'Đại Diện Pháp Luật', authority_type: 'LEGAL_REPRESENTATIVE', valid_from: '2020-01-01' })).body;
    const foreign = (await ctx.api('proc.admin', 'POST', `${V}/${other.id}/signatories`, { full_name: 'NCC Khác', authority_type: 'LEGAL_REPRESENTATIVE', valid_from: '2020-01-01' })).body;
    const mgr = await ctx.userId('manager');
    const ct = (await ctx.pool.query(
      `INSERT INTO contracts (code, doc_type, contract_no, title, vendor_id, currency, fx_rate_to_vnd, value_before_vat, total_value, total_vnd, status, signed_date, effective_date, expiry_date, owner_id, created_by)
       VALUES ($1,'CONTRACT',$1,'Hợp đồng MN-6',$2,'VND',1,1000000000,1000000000,1000000000,'ACTIVE',$3,$3,$4,$5,$5) RETURNING id, version`,
      [`HD-6-${uniq()}`, v.id, isoDate(-5), isoDate(300), mgr])).rows[0];
    const patch = (body: Record<string, unknown>, version: number) => ctx.api('manager', 'PATCH', `/api/v1/contracts/${ct.id}`, { version, ...body });
    expect((await patch({ vendor_signatory_id: limited.id }, ct.version)).body.error.code).toBe('SIGNATORY_LIMIT_EXCEEDED');
    expect((await patch({ vendor_signatory_id: expired.id }, ct.version)).body.error.code).toBe('SIGNATORY_NOT_EFFECTIVE');
    const wrong = await patch({ vendor_signatory_id: foreign.id }, ct.version);
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.code).toBe('INVALID_SIGNATORY');
    const ok = await patch({ vendor_signatory_id: rep.id }, ct.version);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ vendor_signatory_id: rep.id, vendor_signatory_name: 'Đại Diện Pháp Luật' });
    // Lùi ngày ký về trước khi người ký có hiệu lực -> bị chặn (kiểm tra lại khi đổi ngày ký).
    const before = await patch({ signed_date: '2019-06-01' }, ok.body.version);
    expect(before.body.error.code).toBe('SIGNATORY_NOT_EFFECTIVE');
    expect((await ctx.api('manager', 'GET', `/api/v1/contracts/${ct.id}`)).body.signed_date).toBe(isoDate(-5));
  });
});

describe('Vendor relationship history (REQ-MN-043, AT-MN-27)', () => {
  it('aggregates RFx, contracts and payments from source records, separating evidence date from the user-entered date, within scope', async () => {
    // Dữ liệu nguồn riêng cho NCC mới: RFx mời 400 ngày trước, RFx trao thầu 300 ngày trước, hợp đồng ký 200 ngày trước, thanh toán 100tr.
    const v = await newVendor({ relationship_since: '2015-05-01' });
    const mgr = await ctx.userId('manager');
    const mkRfq = async (status: string, daysAgo: number, awarded: boolean) => (await ctx.pool.query(
      `INSERT INTO rfqs (code, title, status, created_by, awarded_vendor_id, awarded_at, issued_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, code`,
      [`RFQ-6-${uniq()}`, 'RFx kiểm thử lịch sử NCC', status, mgr, awarded ? v.id : null, awarded ? `${isoDate(-daysAgo)}T03:00:00Z` : null, `${isoDate(-daysAgo)}T02:00:00Z`])).rows[0];
    const r1 = await mkRfq('CLOSED', 400, false);
    const r2 = await mkRfq('AWARDED', 300, true);
    for (const [r, d] of [[r1, 400], [r2, 310]] as const) {
      await ctx.pool.query(`INSERT INTO rfq_invitations (rfq_id, vendor_id, invited_by, invited_at) VALUES ($1,$2,$3,$4)`, [r.id, v.id, mgr, `${isoDate(-d)}T02:30:00Z`]);
    }
    const ct = (await ctx.pool.query(
      `INSERT INTO contracts (code, doc_type, contract_no, title, vendor_id, currency, fx_rate_to_vnd, value_before_vat, total_value, total_vnd, status, signed_date, effective_date, expiry_date, owner_id, created_by)
       VALUES ($1,'CONTRACT',$1,'Hợp đồng lịch sử NCC',$2,'VND',1,300000000,300000000,300000000,'ACTIVE',$3,$3,$4,$5,$5) RETURNING id, code, version`,
      [`HD-6H-${uniq()}`, v.id, isoDate(-200), isoDate(165), mgr])).rows[0];
    const ms = await ctx.api('manager', 'POST', `/api/v1/contracts/${ct.id}/milestones`, { description: 'Tạm ứng', planned_amount_before_vat: '100000000', planned_date: isoDate(-150), trigger_type: 'ADVANCE' });
    expect(ms.status, JSON.stringify(ms.body)).toBe(201);
    await ctx.pool.query(`INSERT INTO payments (code, milestone_id, payment_type, status, request_date, amount, currency, fx_rate_to_vnd, amount_vnd, actual_date,
        payment_ref, requested_by, confirmed_by, confirmed_at) VALUES ($1,$2,'ADVANCE','PAID',$3,100000000,'VND',1,100000000,$3,'UNC-6H',$4,$5,now())`,
    [`PMT-6H-${uniq()}`, ms.body.milestones[0].id, isoDate(-140), mgr, await ctx.userId('finance')]);

    const h = await ctx.api('manager', 'GET', `${V}/${v.id}/history`);
    expect(h.status, JSON.stringify(h.body)).toBe(200);
    const { summary, events } = h.body;
    expect(events.map((e: any) => e.kind)).toEqual(['PAYMENT_PAID', 'CONTRACT_SIGNED', 'RFX_AWARDED', 'RFX_INVITED', 'RFX_INVITED']);
    expect(summary).toMatchObject({
      first_evidence_date: isoDate(-400), last_evidence_date: isoDate(-140), relationship_since: '2015-05-01',
      rfx_invited: 2, rfx_quoted: 0, rfx_awarded: 1, win_rate_pct: null, contracts: 1, contracts_active: 1,
      contract_value_vnd: '300000000.00', contracts_priced: 1, paid_vnd: '100000000.00',
    });
    expect(events.find((e: any) => e.kind === 'CONTRACT_SIGNED')).toMatchObject({ ref_code: ct.code, amount_vnd: '300000000.00' });

    // Phạm vi: chuyên viên khác (rfq.read / contract.read own) không thấy RFx / hợp đồng của Trưởng phòng.
    const b3 = (await ctx.api('buyer3', 'GET', `${V}/${v.id}/history`)).body;
    expect(b3.events).toHaveLength(0);
    expect(b3.summary).toMatchObject({ contracts: 0, contract_value_vnd: null, paid_vnd: null, first_evidence_date: null, relationship_since: '2015-05-01' });
    expect((await ctx.api('admin', 'GET', `${V}/${v.id}/history`)).status).toBe(403);
    expect((await ctx.api('manager', 'GET', `${V}/00000000-0000-0000-0000-000000000000/history`)).status).toBe(404);

    const rel = await ctx.api('manager', 'GET', `${V}/relationships?q=${encodeURIComponent(v.code)}`);
    expect(rel.status).toBe(200);
    expect(rel.body.items[0]).toMatchObject({ code: v.code, rfx_invited: 2, rfx_awarded: 1, contracts: 1, contracts_active: 1, first_evidence_date: isoDate(-400), relationship_since: '2015-05-01' });
    expect((await ctx.api('buyer3', 'GET', `${V}/relationships?q=${encodeURIComponent(v.code)}`)).body.items[0]).toMatchObject({ rfx_invited: 0, contracts: 0, first_evidence_date: null });
    dump('history', h.body);
    dump('relationships', rel.body);
  });
});
describe('Central document library (REQ-MN-037)', () => {
  it('lists documents across PR / contract / payment only within each source module scope, metadata only', async () => {
    const vendor = (await ctx.pool.query(`SELECT id FROM vendors WHERE status = 'ACTIVE' ORDER BY code LIMIT 1`)).rows[0].id;
    const mgr = await ctx.userId('manager');
    const ct = (await ctx.pool.query(
      `INSERT INTO contracts (code, doc_type, contract_no, title, vendor_id, currency, fx_rate_to_vnd, value_before_vat, total_value, total_vnd, status, signed_date, effective_date, owner_id, created_by)
       VALUES ($1,'CONTRACT',$1,'Hợp đồng kho tài liệu MN-6',$2,'VND',1,100000000,100000000,100000000,'ACTIVE',$3,$3,$4,$4) RETURNING id, code`,
      [`HD-6D-${uniq()}`, vendor, isoDate(-3), mgr])).rows[0];
    const name = `hop-dong-${uniq()}.pdf`;
    const up = await ctx.upload('manager', { entity: 'contract', entity_id: ct.id, doc_kind: 'CONTRACT_SIGNED' }, name, Buffer.from('%PDF-1.4\n%%EOF\n'));
    expect(up.status, JSON.stringify(up.body)).toBe(201);

    const lib = await ctx.api('manager', 'GET', `/api/v1/documents/library?q=${encodeURIComponent(ct.code)}`);
    expect(lib.status, JSON.stringify(lib.body)).toBe(200);
    expect(lib.body.items).toHaveLength(1);
    expect(lib.body.items[0]).toMatchObject({ filename: name, entity: 'contract', ref_code: ct.code, doc_kind: 'CONTRACT_SIGNED', uploaded_by_name: expect.any(String) });
    expect(lib.body.items[0].storage_key).toBeUndefined();
    expect(lib.body.items[0].sha256).toBeUndefined();
    expect(lib.body.kinds.contract).toContain('CONTRACT_SIGNED');
    dump('library', lib.body);
    dump('types', (await ctx.api('admin', 'GET', `${V}/types?include_inactive=true`)).body);
    expect((await ctx.api('manager', 'GET', `/api/v1/documents/library?entity=pr&q=${encodeURIComponent(ct.code)}`)).body.items).toHaveLength(0);

    // Ngoài phạm vi hợp đồng: không thấy trong kho (chống IDOR), dù biết tên file.
    expect((await ctx.api('buyer3', 'GET', `/api/v1/documents/library?q=${encodeURIComponent(name)}`)).body.items).toHaveLength(0);
    const adm = await ctx.api('admin', 'GET', `/api/v1/documents/library`);
    expect(adm.status).toBe(200);
    expect(adm.body.total).toBe(0); // Quản trị hệ thống không đọc hồ sơ nghiệp vụ
    expect((await ctx.api('manager', 'GET', `/api/v1/documents/library?from=2026-13-01`)).status).toBe(400);
  });
});
