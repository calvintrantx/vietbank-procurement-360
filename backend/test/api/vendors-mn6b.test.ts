import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';
import { DEFAULT_VENDOR_SCORECARD, periodAllowed, validateVendorScorecard, weightedTotal } from '../../src/modules/config/vendor-scorecard.js';

// Phase MN-6b: Due Diligence có nguồn / ngày / người xác minh (REQ-MN-044), Scorecard theo tiêu chí cấu hình trong Studio,
// 6 trạng thái NCC, đổi trạng thái cần lý do + phê duyệt (REQ-MN-045).
let ctx: Ctx;
const V = '/api/v1/vendors';
const C = '/api/v1/config';
const uniq = () => Math.random().toString(36).slice(2, 8).toUpperCase();
const taxCode = () => String(Math.floor(1e9 + Math.random() * 8.9e9)).slice(0, 10);
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

const dump = (name: string, body: unknown) => {
  if (process.env.DUMP_FIXTURES) writeFileSync(join(process.env.DUMP_FIXTURES, `mn6b_${name}.json`), JSON.stringify(body, null, 2) + '\n');
};
const newVendor = async () => {
  const r = await ctx.api('proc.admin', 'POST', V, { name: `Công ty MN6B ${uniq()}`, tax_code: taxCode() });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};
/** Maker (admin) › Checker (manager) › Approver (director). */
async function publish(versionId: string) {
  expect((await ctx.api('admin', 'POST', `${C}/versions/${versionId}/submit`)).status).toBe(200);
  expect((await ctx.api('manager', 'POST', `${C}/versions/${versionId}/review`, { decision: 'pass' })).status).toBe(200);
  const a = await ctx.api('director', 'POST', `${C}/versions/${versionId}/approve`, { decision: 'approve' });
  expect(a.status, JSON.stringify(a.body)).toBe(200);
}

describe('Scorecard configuration (pure)', () => {
  it('validates criteria, weights summing to 100, period types and evaluator roles; totals use integers', () => {
    expect(validateVendorScorecard(DEFAULT_VENDOR_SCORECARD).valid).toBe(true);
    const bad = validateVendorScorecard({ criteria: [{ code: 'a1', name_vi: 'A', weight: 60 }, { code: 'a1', name_vi: 'B', weight: 30 }] });
    expect(bad.valid).toBe(false);
    expect(bad.issues.map((i) => i.message).join(' ')).toContain('trùng');
    const sum = validateVendorScorecard({ criteria: [{ code: 'a1', name_vi: 'A', weight: 60 }, { code: 'b1', name_vi: 'B', weight: 30 }] });
    expect(sum.issues.map((i) => i.message)).toContain('Tổng trọng số phải bằng 100 (hiện 90)');
    expect(validateVendorScorecard({ ...DEFAULT_VENDOR_SCORECARD, evaluator_roles: ['ADMIN'] }).valid).toBe(false);
    expect(validateVendorScorecard({ ...DEFAULT_VENDOR_SCORECARD, period_types: ['M'] }).valid).toBe(false);
    expect(weightedTotal([{ weight: 30, score: 4 }, { weight: 25, score: 3 }, { weight: 20, score: 5 }, { weight: 15, score: 2 }, { weight: 10, score: 4 }])).toBe('73.00');
    expect(weightedTotal([{ weight: 33, score: 3 }, { weight: 67, score: 4 }])).toBe('73.40');
    expect(periodAllowed('2026-FY', ['FY'])).toBe(true);
    expect(periodAllowed('2026-Q1', ['FY'])).toBe(false);
    expect(periodAllowed('2026-Q5')).toBe(false);
  });
});

describe('Due diligence with source and independent verification (REQ-MN-044)', () => {
  it('records source / date, verification by a different user only, VERIFIED needs a source, audit and register', async () => {
    const v = await newVendor();
    const noSrc = await ctx.api('proc.admin', 'POST', `${V}/${v.id}/due-diligence`, { check_type: 'TAX', result: 'PASS', ai_assisted: true });
    expect(noSrc.status, JSON.stringify(noSrc.body)).toBe(201);
    expect(noSrc.body).toMatchObject({ verification_status: 'UNVERIFIED', ai_assisted: true });
    const dd = await ctx.api('proc.admin', 'POST', `${V}/${v.id}/due-diligence`, {
      check_type: 'LEGAL', result: 'PASS', valid_until: isoDate(20), source: 'Cổng thông tin quốc gia về đăng ký doanh nghiệp', source_ref: 'MSDN 0312345678', source_date: isoDate(-2),
    });
    expect(dd.status, JSON.stringify(dd.body)).toBe(201);

    // Người nhập không tự xác minh; thiếu nguồn không xác minh được; AI hỗ trợ soạn không làm mục DD thành đã xác minh.
    expect((await ctx.api('proc.admin', 'POST', `${V}/due-diligence/${dd.body.id}/verify`, { decision: 'VERIFIED' })).body.error.code).toBe('SELF_VERIFICATION');
    expect((await ctx.api('manager', 'POST', `${V}/due-diligence/${noSrc.body.id}/verify`, { decision: 'VERIFIED' })).body.error.code).toBe('SOURCE_REQUIRED');
    expect((await ctx.api('buyer1', 'POST', `${V}/due-diligence/${dd.body.id}/verify`, { decision: 'VERIFIED' })).status).toBe(403);
    expect((await ctx.api('manager', 'POST', `${V}/due-diligence/${noSrc.body.id}/verify`, { decision: 'REJECTED' })).body.error.code).toBe('REASON_REQUIRED');
    const ok = await ctx.api('manager', 'POST', `${V}/due-diligence/${dd.body.id}/verify`, { decision: 'VERIFIED', note: 'Đối chiếu trên cổng ĐKKD' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ verification_status: 'VERIFIED', verified_by_name: expect.any(String), source_date: isoDate(-2) });
    expect((await ctx.api('manager', 'POST', `${V}/due-diligence/${dd.body.id}/verify`, { decision: 'REJECTED', note: 'Đổi ý sau khi duyệt' })).body.error.code).toBe('ALREADY_VERIFIED');
    const rej = await ctx.api('manager', 'POST', `${V}/due-diligence/${noSrc.body.id}/verify`, { decision: 'REJECTED', note: 'Chưa có nguồn đối chiếu' });
    expect(rej.body.verification_status).toBe('REJECTED');

    // DB chặn người xác minh trùng người nhập kể cả khi ghi thẳng.
    const pa = await ctx.userId('proc.admin');
    const n = await ctx.api('proc.admin', 'POST', `${V}/${v.id}/due-diligence`, { check_type: 'FINANCIAL', result: 'CONDITIONAL', source: 'BCTC kiểm toán 2025', source_date: isoDate(-30) });
    await expect(ctx.pool.query(`UPDATE vendor_due_diligence SET verification_status = 'VERIFIED', verified_by = $2, verified_at = now() WHERE id = $1`, [n.body.id, pa])).rejects.toThrow(/vendor_dd_sod/);

    const reg = await ctx.api('buyer1', 'GET', `${V}/due-diligence?vendor_id=${v.id}&verification_status=UNVERIFIED`);
    expect(reg.status).toBe(200);
    expect(reg.body.items.map((x: any) => x.check_type)).toEqual(['FINANCIAL']);
    expect(reg.body.items[0]).toMatchObject({ vendor_code: v.code, checked_by_name: expect.any(String) });
    expect(reg.body.items[0].checked_by).toBeUndefined();
    const exp = await ctx.api('buyer1', 'GET', `${V}/due-diligence?vendor_id=${v.id}&expiring_within_days=30`);
    expect(exp.body.items.map((x: any) => x.check_type)).toEqual(['LEGAL']);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'vendor' AND entity_id = $1`, [v.id]);
    expect(audit.rows.map((x) => x.action)).toEqual(expect.arrayContaining(['vendor.due_diligence_verified', 'vendor.due_diligence_rejected']));
    const d = (await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body;
    expect(d.due_diligence.find((x: any) => x.id === dd.body.id)).toMatchObject({ verification_status: 'VERIFIED', source: 'Cổng thông tin quốc gia về đăng ký doanh nghiệp' });
    dump('due_diligence', (await ctx.api('buyer1', 'GET', `${V}/due-diligence?vendor_id=${v.id}`)).body);
  });
});

describe('Vendor status: 6 states, reason and approval (REQ-MN-045)', () => {
  it('changes only through an approved request by another user; restricted vendors cannot take new contracts', async () => {
    const v = await newVendor();
    expect((await ctx.api('proc.admin', 'PATCH', `${V}/${v.id}`, { status: 'CONDITIONAL', status_reason: 'Thiếu chứng chỉ ISO' })).body.error.code).toBe('STATUS_APPROVAL_REQUIRED');
    expect((await ctx.api('buyer1', 'POST', `${V}/${v.id}/status-requests`, { to_status: 'CONDITIONAL', reason: 'Thiếu chứng chỉ ISO' })).status).toBe(403);
    expect((await ctx.api('proc.admin', 'POST', `${V}/${v.id}/status-requests`, { to_status: 'ACTIVE', reason: 'Không đổi gì' })).body.error.code).toBe('SAME_STATUS');
    expect((await ctx.api('proc.admin', 'POST', `${V}/${v.id}/status-requests`, { to_status: 'CONDITIONAL', reason: 'x' })).status).toBe(400);
    const rq = await ctx.api('manager', 'POST', `${V}/${v.id}/status-requests`, { to_status: 'CONDITIONAL', reason: 'Thiếu chứng chỉ ISO 27001, bổ sung trong 90 ngày' });
    expect(rq.status, JSON.stringify(rq.body)).toBe(201);
    expect(rq.body).toMatchObject({ from_status: 'ACTIVE', to_status: 'CONDITIONAL', status: 'PENDING', vendor_code: v.code });
    expect((await ctx.api('proc.admin', 'POST', `${V}/${v.id}/status-requests`, { to_status: 'SUSPENDED', reason: 'Đề nghị thứ hai' })).body.error.code).toBe('PENDING_REQUEST_EXISTS');
    expect((await ctx.api('proc.admin', 'POST', `${V}/status-requests/${rq.body.id}/decision`, { decision: 'APPROVE' })).status).toBe(403); // không có quyền duyệt
    expect((await ctx.api('manager', 'POST', `${V}/status-requests/${rq.body.id}/decision`, { decision: 'APPROVE' })).body.error.code).toBe('SELF_APPROVAL');
    expect((await ctx.api('proc.admin', 'POST', `${V}/status-requests/${rq.body.id}/cancel`)).status).toBe(403); // chỉ người đề nghị huỷ
    expect((await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body.pending_status_request).toMatchObject({ id: rq.body.id, to_status: 'CONDITIONAL' });
    expect((await ctx.api('director', 'POST', `${V}/status-requests/${rq.body.id}/decision`, { decision: 'REJECT' })).body.error.code).toBe('REASON_REQUIRED');
    const ok = await ctx.api('director', 'POST', `${V}/status-requests/${rq.body.id}/decision`, { decision: 'APPROVE', note: 'Đồng ý, theo dõi bổ sung ISO' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'APPROVED', decided_by_name: expect.any(String) });
    const d = (await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body;
    expect(d).toMatchObject({ status: 'CONDITIONAL', status_reason: 'Thiếu chứng chỉ ISO 27001, bổ sung trong 90 ngày', can_transact: true, pending_status_request: null, version: 2 });
    expect((await ctx.api('director', 'POST', `${V}/status-requests/${rq.body.id}/decision`, { decision: 'APPROVE' })).body.error.code).toBe('REQUEST_CLOSED');

    // CONDITIONAL vẫn giao dịch; RESTRICTED thì không ký hợp đồng mới.
    const ct1 = await ctx.api('manager', 'POST', '/api/v1/contracts', { doc_type: 'PO', title: 'PO NCC có điều kiện', vendor_id: v.id, lines: [] });
    expect(ct1.body.error?.code).not.toBe('VENDOR_NOT_ACTIVE');
    const rq2 = await ctx.api('proc.admin', 'POST', `${V}/${v.id}/status-requests`, { to_status: 'RESTRICTED', reason: 'Quá hạn bổ sung ISO 27001' });
    // Trạng thái NCC đổi sau khi đề nghị (giả lập ghi thẳng) › không duyệt đề nghị đã cũ.
    await ctx.pool.query(`UPDATE vendors SET status = 'SUSPENDED' WHERE id = $1`, [v.id]);
    expect((await ctx.api('manager', 'POST', `${V}/status-requests/${rq2.body.id}/decision`, { decision: 'APPROVE' })).body.error.code).toBe('STATUS_CHANGED');
    await ctx.pool.query(`UPDATE vendors SET status = 'CONDITIONAL' WHERE id = $1`, [v.id]);
    const ok2 = await ctx.api('manager', 'POST', `${V}/status-requests/${rq2.body.id}/decision`, { decision: 'APPROVE' });
    expect(ok2.status, JSON.stringify(ok2.body)).toBe(200);
    const ct2 = await ctx.api('manager', 'POST', '/api/v1/contracts', { doc_type: 'PO', title: 'PO NCC hạn chế', vendor_id: v.id, lines: [] });
    expect(ct2.body.error.code).toBe('VENDOR_NOT_ACTIVE');
    expect((await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body.can_transact).toBe(false);

    // DB chặn người duyệt trùng người đề nghị.
    const mgr = await ctx.userId('manager');
    await expect(ctx.pool.query(
      `INSERT INTO vendor_status_requests (vendor_id, from_status, to_status, reason, requested_by, status, decided_by, decided_at) VALUES ($1,'RESTRICTED','ACTIVE','Ghi thẳng','${mgr}','APPROVED','${mgr}',now())`, [v.id],
    )).rejects.toThrow(/vendor_status_requests_sod/);

    const list = await ctx.api('buyer1', 'GET', `${V}/status-requests?vendor_id=${v.id}`);
    expect(list.body.items.map((x: any) => x.status)).toEqual(['APPROVED', 'APPROVED']);
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity = 'vendor' AND entity_id = $1 ORDER BY occurred_at`, [v.id]);
    expect(audit.rows.filter((x) => x.action === 'vendor.status_changed')).toHaveLength(2);
    // Đề nghị chờ duyệt để làm fixture giao diện
    const v3 = await newVendor();
    await ctx.api('proc.admin', 'POST', `${V}/${v3.id}/status-requests`, { to_status: 'SUSPENDED', reason: 'Tạm ngừng do chậm giao hàng 3 lần' });
    dump('status_requests', (await ctx.api('manager', 'GET', `${V}/status-requests?vendor_id=${v3.id}`)).body);
  });
});

describe('Scorecard by configurable criteria (REQ-MN-045)', () => {
  it('uses the default criteria until a Studio config is published, then that config (criteria, weights, periods, evaluators)', async () => {
    const v = await newVendor();
    const def = await ctx.api('buyer1', 'GET', `${V}/scorecard-config`);
    expect(def.body).toMatchObject({ source: 'DEFAULT', code: null });
    const s0 = await ctx.api('proc.admin', 'POST', `${V}/${v.id}/scorecards`, { period: '2025-Q4', scores: { quality: 4, delivery: 3, price: 5, service: 2, compliance: 4 } });
    expect(s0.status, JSON.stringify(s0.body)).toBe(201);
    expect(s0.body.total_score).toBe('73.00');

    const tag = uniq();
    const payload = {
      criteria: [
        { code: 'quality', name_vi: 'Chất lượng', weight: 50 }, { code: 'sla', name_vi: 'Đáp ứng SLA', weight: 30 }, { code: 'innovation', name_vi: 'Đổi mới', weight: 20 },
      ],
      period_types: ['FY'], evaluator_roles: ['MANAGER', 'PROC_ADMIN'],
    };
    const bad = await ctx.api('admin', 'POST', `${C}/items`, { kind: 'VENDOR_SCORECARD', code: `SCX_${tag}`, name: 'Sai', payload: { criteria: [{ code: 'quality', name_vi: 'A', weight: 50 }, { code: 'sla', name_vi: 'B', weight: 40 }] } });
    expect(bad.status).toBe(201);
    expect(bad.body.version.validation.valid).toBe(false);
    expect((await ctx.api('admin', 'POST', `${C}/versions/${bad.body.version.id}/submit`)).status).toBeGreaterThanOrEqual(400);
    // Một cấu hình Scorecard cho cả hệ thống
    expect((await ctx.api('admin', 'POST', `${C}/items`, { kind: 'VENDOR_SCORECARD', code: `SC_${tag}`, name: 'Scorecard', payload })).body.error.code).toBe('SCORECARD_CONFIG_EXISTS');
    // Sửa bản nháp không hợp lệ thành bộ tiêu chí đúng rồi trình duyệt.
    const fix = await ctx.api('admin', 'PUT', `${C}/versions/${bad.body.version.id}`, { payload, change_note: 'Bộ tiêu chí 2026' });
    expect(fix.status, JSON.stringify(fix.body)).toBe(200);
    await publish(bad.body.version.id);
    try {
      const cfg = (await ctx.api('buyer1', 'GET', `${V}/scorecard-config`)).body;
      expect(cfg).toMatchObject({ source: 'STUDIO', code: `SCX_${tag}`, version_no: 1 });
      dump('scorecard_config', cfg);
      expect((await ctx.api('proc.admin', 'POST', `${V}/${v.id}/scorecards`, { period: '2026-FY', quality: 5, delivery: 5, price: 5, service: 5, compliance: 5 })).body.error.code).toBe('SCORES_MISMATCH');
      expect((await ctx.api('proc.admin', 'POST', `${V}/${v.id}/scorecards`, { period: '2026-Q1', scores: { quality: 5, sla: 4, innovation: 3 } })).body.error.code).toBe('PERIOD_NOT_ALLOWED');
      expect((await ctx.api('director', 'POST', `${V}/${v.id}/scorecards`, { period: '2026-FY', scores: { quality: 5, sla: 4, innovation: 3 } })).body.error.code).toBe('EVALUATOR_NOT_ALLOWED');
      const s1 = await ctx.api('proc.admin', 'POST', `${V}/${v.id}/scorecards`, { period: '2026-FY', scores: { quality: 5, sla: 4, innovation: 3 }, comment: 'Năm 2026' });
      expect(s1.status, JSON.stringify(s1.body)).toBe(201);
      expect(s1.body).toMatchObject({ total_score: '86.00', config_code: `SCX_${tag}`, config_version: 1 });
      expect(s1.body.scores.map((x: any) => [x.criterion_code, x.weight, x.score])).toEqual([['quality', 50, 5], ['sla', 30, 4], ['innovation', 20, 3]]);
    } finally {
      // Trả về bộ tiêu chí mặc định để không ảnh hưởng test khác.
      const back = await ctx.api('admin', 'POST', `${C}/items/${bad.body.item.id}/drafts`, { payload: DEFAULT_VENDOR_SCORECARD, change_note: 'Về mặc định' });
      await publish(back.body.id);
    }
    // Bản cũ giữ tên / trọng số đã chụp dù cấu hình đổi.
    const d = (await ctx.api('buyer1', 'GET', `${V}/${v.id}`)).body;
    expect(d.scorecards.map((x: any) => x.period)).toEqual(['2026-FY', '2025-Q4']);
    expect(d.scorecards[0].scores.map((x: any) => x.criterion_name)).toEqual(['Chất lượng', 'Đáp ứng SLA', 'Đổi mới']);
    expect(d.scorecards[1].scores).toHaveLength(5);
    const list = await ctx.api('buyer1', 'GET', `${V}/scorecards?q=${encodeURIComponent(v.code)}&period=2026`);
    expect(list.body.items.map((x: any) => x.period)).toEqual(['2026-FY']);
    expect(list.body.items[0]).toMatchObject({ vendor_code: v.code, total_score: '86.00' });
    dump('vendor_detail', d);
    dump('scorecards', (await ctx.api('buyer1', 'GET', `${V}/scorecards?q=${encodeURIComponent(v.code)}`)).body);
    expect((await ctx.api('admin', 'GET', `${V}/scorecards`)).status).toBe(403);
  });
});
