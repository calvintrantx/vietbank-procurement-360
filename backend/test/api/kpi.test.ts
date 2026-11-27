import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { METRIC_KEYS, METRICS } from '../../src/modules/kpi/metrics.js';
import { loadCalendar } from '../../src/modules/pr/intake-sla.js';
import { closeCtx, createCtx, isoDate, type Ctx } from '../helpers.js';

/**
 * KPI Engine. Dữ liệu được dựng trong kỳ 2031-02 / 2031-03 (không trùng dữ liệu của các test khác) để kết quả xác định.
 */
let ctx: Ctx;
const K = '/api/v1/kpi';
const PR = '/api/v1/prs';
const T = '/api/v1/tasks';
let catHw: string;
let b1: string; let b2: string; let leadIt: string; let teamIt: string;
let parentCode: string; let childCodes: string[];
let mar: any; let feb: any;

const ev = async (user: string, periodId: string) => {
  const r = await ctx.api(user, 'GET', `${K}/evaluations?period_id=${periodId}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.items as any[];
};
const detail = async (user: string, id: string) => {
  const r = await ctx.api(user, 'GET', `${K}/evaluations/${id}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const result = (d: any, code: string) => d.results.find((r: any) => r.kpi_code === code);

beforeAll(async () => {
  ctx = await createCtx();
  catHw = (await ctx.pool.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  [b1, b2, leadIt] = await Promise.all(['buyer1', 'buyer2', 'lead.it'].map((u) => ctx.userId(u)));
  teamIt = (await ctx.pool.query(`SELECT id FROM teams WHERE code = 'PROC-IT'`)).rows[0].id;

  // 1 PR cha đã tách 2 PR con, cả 3 đóng trong tháng 03/2031, do buyer1 phụ trách
  const mk = async (title: string) => {
    const r = await ctx.api('lead.it', 'POST', PR, {
      title, pr_type: 'it', expense_type: 'OPEX', category_id: catHw, budget_amount: '10000000', currency: 'VND', deadline: isoDate(30), pic_id: b1,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body;
  };
  const parent = await mk('KPI PR cha');
  const c1 = await mk('KPI PR con 1');
  const c2 = await mk('KPI PR con 2');
  parentCode = parent.code; childCodes = [c1.code, c2.code].sort();
  await ctx.pool.query(`UPDATE purchase_requests SET parent_id = $1 WHERE id = ANY($2::uuid[])`, [parent.id, [c1.id, c2.id]]);
  await ctx.pool.query(
    `UPDATE purchase_requests SET status = 'CLOSED', closed_at = '2031-03-10T03:00:00Z', deadline = '2031-03-12', accepted_date = '2031-03-03'
      WHERE id = ANY($1::uuid[])`, [[parent.id, c1.id, c2.id]]);

  // 2 task của buyer1 có hạn trong tháng 03/2031: 1 hoàn thành đúng hạn, 1 chưa xong
  for (const [title, done] of [['KPI task đúng hạn', true], ['KPI task chưa xong', false]] as const) {
    const r = await ctx.api('lead.it', 'POST', T, { title, assignee_id: b1 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await ctx.pool.query(`UPDATE tasks SET deadline = '2031-03-20', status = $2, completed_date = $3 WHERE id = $1`,
      [r.body.id, done ? 'done' : 'in_progress', done ? '2031-03-18' : null]);
  }
});
afterAll(async () => { await closeCtx(ctx); });

describe('KPI configuration', () => {
  it('lists definitions with formula, unit, data source and the scorecards per role', async () => {
    const d = await ctx.api('buyer1', 'GET', `${K}/definitions`);
    expect(d.status).toBe(200);
    const doc = d.body.items.find((x: any) => x.code === 'DOC_QUALITY');
    expect(doc).toMatchObject({ assessment: 'MANUAL', kind: 'QUALITATIVE', unit: 'SCORE', metric: null });
    expect(d.body.items.find((x: any) => x.code === 'PR_COMPLETED')).toMatchObject({ assessment: 'AUTO', metric: 'PR_COMPLETED', unit: 'COUNT' });
    const s = await ctx.api('manager', 'GET', `${K}/scorecards`);
    expect(s.status).toBe(200);
    for (const card of s.body.items) {
      expect(card.items.reduce((a: number, i: any) => a + Number(i.weight), 0), card.code).toBe(100);
    }
    // Không đánh giá mọi vai trò theo số lượng PR
    const roleCards = s.body.items.filter((x: any) => x.subject_type === 'USER');
    expect(roleCards.map((x: any) => x.role_code).sort()).toEqual(['MANAGER', 'PAYMENT_ADMIN', 'PROC_ADMIN', 'PURCHASER', 'REPORT_ADMIN', 'TEAM_LEAD']);
    for (const role of ['PAYMENT_ADMIN', 'PROC_ADMIN', 'REPORT_ADMIN', 'MANAGER']) {
      const codes = roleCards.find((x: any) => x.role_code === role).items.map((i: any) => i.kpi_code);
      expect(codes, role).not.toContain('PR_COMPLETED');
    }
    expect((await ctx.api('admin', 'GET', `${K}/definitions`)).status).toBe(403);
  });

  it('validates scorecard weights, duplicates and unknown KPIs; only kpi.manage can change them', async () => {
    const card = (await ctx.api('manager', 'GET', `${K}/scorecards`)).body.items.find((x: any) => x.code === 'ROLE_REPORT_ADMIN');
    const items = card.items.map((i: any) => ({ kpi_code: i.kpi_code, target: Number(i.target), weight: Number(i.weight) }));
    const put = (user: string, body: unknown) => ctx.api(user, 'PUT', `${K}/scorecards/${card.id}/items`, body);
    let r = await put('manager', { version: card.version, items: items.map((i: any, n: number) => (n === 0 ? { ...i, weight: i.weight - 5 } : i)) });
    expect(r.status).toBe(400); expect(r.body.error.code).toBe('WEIGHTS_NOT_100'); expect(r.body.error.details.total).toBe(95);
    r = await put('manager', { version: card.version, items: [{ ...items[0], weight: 50 }, { ...items[0], weight: 50 }] });
    expect(r.body.error.code).toBe('DUPLICATE_KPI');
    r = await put('manager', { version: card.version, items: [{ kpi_code: 'NOPE', target: 1, weight: 100 }] });
    expect(r.body.error.code).toBe('UNKNOWN_KPI');
    expect((await put('lead.it', { version: card.version, items })).status).toBe(403);
    expect((await put('manager', { version: card.version + 9, items })).status).toBe(409);
    r = await put('manager', { version: card.version, items });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.version).toBe(card.version + 1);
    expect(r.body.items.map((i: any) => i.kpi_code)).toEqual(items.map((i: any) => i.kpi_code));
  });

  it('creates and updates definitions; automatic KPIs need a known metric', async () => {
    const base = { name_vi: 'Chỉ tiêu thử', name_en: 'Test KPI', definition: 'Chỉ tiêu dùng cho kiểm thử', formula: 'Điểm 1-5', data_source: 'Quản lý', unit: 'SCORE', direction: 'HIGHER_BETTER', kind: 'QUALITATIVE' };
    let r = await ctx.api('manager', 'PUT', `${K}/definitions/TEST_AUTO`, { ...base, assessment: 'AUTO', metric: 'MADE_UP' });
    expect(r.status).toBe(400); expect(r.body.error.code).toBe('UNKNOWN_METRIC');
    r = await ctx.api('manager', 'PUT', `${K}/definitions/TEST_MANUAL`, { ...base, assessment: 'MANUAL' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ code: 'TEST_MANUAL', metric: null, version: 1 });
    const upd = await ctx.api('manager', 'PUT', `${K}/definitions/TEST_MANUAL`, { version: 1, assessment: 'AUTO' });
    expect(upd.body.error.code).toBe('UNKNOWN_METRIC');
    const ok = await ctx.api('manager', 'PUT', `${K}/definitions/TEST_MANUAL`, { version: 1, name_en: 'Test KPI renamed', is_active: false });
    expect(ok.status).toBe(200); expect(ok.body).toMatchObject({ version: 2, name_en: 'Test KPI renamed', is_active: false });
    expect((await ctx.api('report.admin', 'PUT', `${K}/definitions/TEST_MANUAL`, { version: 2, is_active: true })).status).toBe(403);
  });
});

describe('KPI periods and calculation', () => {
  it('creates month / quarter periods with correct dates and refuses duplicates', async () => {
    let r = await ctx.api('manager', 'POST', `${K}/periods`, { period_type: 'MONTH', year: 2031, month: 3 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    mar = r.body;
    expect(mar).toMatchObject({ code: '2031-03', start_date: '2031-03-01', end_date: '2031-03-31', status: 'OPEN' });
    feb = (await ctx.api('manager', 'POST', `${K}/periods`, { period_type: 'MONTH', year: 2031, month: 2 })).body;
    expect(feb).toMatchObject({ code: '2031-02', start_date: '2031-02-01', end_date: '2031-02-28' });
    r = await ctx.api('manager', 'POST', `${K}/periods`, { period_type: 'QUARTER', year: 2031, quarter: 1 });
    expect(r.body).toMatchObject({ code: '2031-Q1', start_date: '2031-01-01', end_date: '2031-03-31' });
    r = await ctx.api('manager', 'POST', `${K}/periods`, { period_type: 'MONTH', year: 2031, month: 3 });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('PERIOD_EXISTS');
    r = await ctx.api('manager', 'POST', `${K}/periods`, { period_type: 'CUSTOM', year: 2031, code: 'BAD', start_date: '2031-05-10', end_date: '2031-05-01' });
    expect(r.body.error.code).toBe('INVALID_PERIOD');
    expect((await ctx.api('lead.it', 'POST', `${K}/periods`, { period_type: 'MONTH', year: 2031, month: 4 })).status).toBe(403);
  });

  it('calculates every scorecard from real data without double counting parent / child PRs', async () => {
    expect((await ctx.api('lead.it', 'POST', `${K}/periods/${mar.id}/calculate`)).status).toBe(403);
    const r = await ctx.api('manager', 'POST', `${K}/periods/${mar.id}/calculate`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.evaluations).toBeGreaterThanOrEqual(10);
    expect(r.body.skipped).toBe(0);
    expect((await ctx.api('manager', 'POST', `${K}/periods/${feb.id}/calculate`)).status).toBe(200);

    const all = await ev('manager', mar.id);
    const mine = all.find((e) => e.subject_type === 'USER' && e.subject_id === b1);
    expect(mine).toMatchObject({ scorecard_code: 'ROLE_PURCHASER', status: 'DRAFT' });
    const d = await detail('manager', mine.id);
    // PR cha không được đếm: chỉ 2 PR con
    expect(result(d, 'PR_COMPLETED')).toMatchObject({ auto_actual: '2.0000', actual: '2.0000', target: '3.0000', achievement_pct: '66.67', score: '10.00' });
    const evd = await ctx.api('buyer1', 'GET', `${K}/results/${result(d, 'PR_COMPLETED').id}/evidence`);
    expect(evd.status).toBe(200);
    expect(evd.body.items.map((x: any) => x.code).sort()).toEqual(childCodes);
    expect(evd.body.items.map((x: any) => x.code)).not.toContain(parentCode);
    // Task: 1/2 đúng hạn
    expect(result(d, 'TASK_ON_TIME')).toMatchObject({ numerator: '1.0000', denominator: '2.0000', actual: '50.0000', achievement_pct: '55.56' });
    // KPI định tính chưa nhập -> không có điểm, không bị tính 0
    expect(result(d, 'DOC_QUALITY')).toMatchObject({ actual: null, score: null });
    expect(Number(d.coverage_pct)).toBeLessThan(100);
    const withData = d.results.filter((x: any) => x.score !== null);
    const expected = Math.round((withData.reduce((a: number, x: any) => a + Number(x.score), 0) / withData.reduce((a: number, x: any) => a + Number(x.weight), 0)) * 10000) / 100;
    expect(Number(d.total_score)).toBeCloseTo(expected, 1);
    expect(d.rating).toBeTruthy();

    // Team / Phòng: tử số / mẫu số cộng từ việc của từng người, PR cha không tính
    const team = all.find((e) => e.subject_type === 'TEAM' && e.subject_id === teamIt);
    const td = await detail('manager', team.id);
    expect(result(td, 'PR_COMPLETION_RATE')).toMatchObject({ numerator: '2.0000', denominator: '2.0000', actual: '100.0000' });
    const dept = all.find((e) => e.subject_type === 'DEPARTMENT');
    const dd = await detail('manager', dept.id);
    expect(result(dd, 'PR_COMPLETION_RATE')).toMatchObject({ numerator: '2.0000', denominator: '2.0000' });
    // Trưởng nhóm: KPI quản lý tính theo kết quả Team
    const lead = all.find((e) => e.subject_type === 'USER' && e.subject_id === leadIt);
    expect(lead.scorecard_code).toBe('ROLE_TEAM_LEAD');
    expect(result(await detail('manager', lead.id), 'PR_COMPLETION_RATE')).toMatchObject({ scope: 'TEAM', numerator: '2.0000', denominator: '2.0000' });
    // Xếp hạng trong cùng scorecard
    const buyers = all.filter((e) => e.scorecard_code === 'ROLE_PURCHASER');
    expect(buyers.every((e) => e.rank_of === String(buyers.length) || e.rank_of === buyers.length)).toBe(true);
  });

  it('shows results only within the viewer\'s scope', async () => {
    const own = await ev('buyer1', mar.id);
    expect(own.map((e) => [e.subject_type, e.subject_id])).toEqual([['USER', b1]]);
    const team = await ev('lead.it', mar.id);
    const ids = team.map((e) => e.subject_id);
    expect(ids).toEqual(expect.arrayContaining([leadIt, teamIt, b1, b2]));
    expect(team.some((e) => e.subject_type === 'DEPARTMENT')).toBe(false);
    const leadGen = await ctx.userId('lead.gen');
    expect(ids).not.toContain(leadGen);
    const other = (await ev('manager', mar.id)).find((e) => e.subject_id === b2);
    expect((await ctx.api('buyer1', 'GET', `${K}/evaluations/${other.id}`)).status).toBe(404);
    expect((await ctx.api('admin', 'GET', `${K}/evaluations?period_id=${mar.id}`)).status).toBe(403);
    expect((await ctx.api('auditor', 'GET', `${K}/evaluations?period_id=${mar.id}`)).body.items.length).toBe((await ev('manager', mar.id)).length);
  });
});

describe('KPI manual entry, adjustment and approval', () => {
  it('enters qualitative KPIs and adjusts automatic ones with a reason and history', async () => {
    const id = (await ev('lead.it', mar.id)).find((e) => e.subject_id === b1).id;
    let d = await detail('lead.it', id);
    const doc = result(d, 'DOC_QUALITY'); const prc = result(d, 'PR_COMPLETED');
    // Chuyên viên không tự nhập / điều chỉnh KPI của mình
    expect((await ctx.api('buyer1', 'PATCH', `${K}/results/${doc.id}`, { version: doc.version, actual: 5, reason: 'Tự chấm điểm' })).status).toBe(403);
    let r = await ctx.api('lead.it', 'PATCH', `${K}/results/${doc.id}`, { version: doc.version, actual: 4, reason: 'ok' });
    expect(r.status).toBe(400); expect(r.body.error.code).toBe('REASON_REQUIRED');
    r = await ctx.api('lead.it', 'PATCH', `${K}/results/${doc.id}`, { version: doc.version, actual: 4, reason: 'Hồ sơ đầy đủ, ít sai sót' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(result(r.body, 'DOC_QUALITY')).toMatchObject({ actual: '4.0000', is_adjusted: false, achievement_pct: '100.00', score: '10.00' });
    // Điều chỉnh KPI tự động: ghi đè có lý do, rồi khôi phục giá trị hệ thống
    r = await ctx.api('lead.it', 'PATCH', `${K}/results/${prc.id}`, { version: prc.version, actual: 3, reason: 'Bổ sung PR đóng muộn trên hệ thống' });
    expect(result(r.body, 'PR_COMPLETED')).toMatchObject({ actual: '3.0000', auto_actual: '2.0000', is_adjusted: true, achievement_pct: '100.00' });
    const v = result(r.body, 'PR_COMPLETED').version;
    expect((await ctx.api('lead.it', 'PATCH', `${K}/results/${prc.id}`, { version: v - 1, actual: 1, reason: 'Phiên bản cũ' })).status).toBe(409);
    r = await ctx.api('lead.it', 'PATCH', `${K}/results/${prc.id}`, { version: v, actual: null, reason: 'Khôi phục số liệu hệ thống' });
    expect(result(r.body, 'PR_COMPLETED')).toMatchObject({ actual: '2.0000', is_adjusted: false });
    d = r.body;
    expect(d.adjustments.map((a: any) => [a.kpi_code, a.old_actual, a.new_actual])).toEqual([
      ['DOC_QUALITY', null, '4.0000'], ['PR_COMPLETED', '2.0000', '3.0000'], ['PR_COMPLETED', '3.0000', '2.0000'],
    ]);
    expect(d.adjustments[0].reason).toBe('Hồ sơ đầy đủ, ít sai sót');
    // Có dữ liệu: PR_COMPLETED 15 + MILESTONES_DONE 10 + AVG_PROCESSING_DAYS 10 + TASK_ON_TIME 5 + DOC_QUALITY 10 = 50 / 100 trọng số
    // (không có mốc SLA, TTMS trong kỳ nên SLA_COMPLIANCE, SAVINGS_VND, REWORK_RATE không có dữ liệu và không bị tính 0)
    expect(Number(d.coverage_pct)).toBe(50);
    expect(d.results.filter((x: any) => x.score === null).map((x: any) => x.kpi_code).sort()).toEqual(['REWORK_RATE', 'SAVINGS_VND', 'SLA_COMPLIANCE']);
    const audit = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'kpi.result_adjusted' AND entity_id = $1`, [id]);
    expect(audit.rows[0].n).toBe(3);
  });

  it('blocks self-evaluation and out-of-scope evaluators', async () => {
    const all = await ev('manager', mar.id);
    const leadEval = all.find((e) => e.subject_id === leadIt);
    const ld = await detail('lead.it', leadEval.id);
    const q = result(ld, 'DOC_QUALITY');
    const r = await ctx.api('lead.it', 'PATCH', `${K}/results/${q.id}`, { version: q.version, actual: 5, reason: 'Tự đánh giá bản thân' });
    expect(r.status).toBe(403); expect(r.body.error.code).toBe('SELF_EVALUATION');
    // Trưởng nhóm khác không thấy đánh giá ngoài nhóm (404)
    const b1Eval = all.find((e) => e.subject_id === b1);
    expect((await ctx.api('lead.gen', 'POST', `${K}/evaluations/${b1Eval.id}/actions`, { action: 'submit', version: b1Eval.version })).status).toBe(404);
  });

  it('submits, returns and approves with maker-checker, then locks the evaluation', async () => {
    const all = await ev('manager', mar.id);
    const b2Eval = all.find((e) => e.subject_id === b2);
    let r = await ctx.api('lead.it', 'POST', `${K}/evaluations/${b2Eval.id}/actions`, { action: 'submit', version: b2Eval.version });
    expect(r.status).toBe(400); expect(r.body.error.code).toBe('MANUAL_KPI_MISSING');

    let e = (await ev('lead.it', mar.id)).find((x) => x.subject_id === b1);
    r = await ctx.api('lead.it', 'POST', `${K}/evaluations/${e.id}/actions`, { action: 'submit', version: e.version, comment: 'Trình kết quả tháng 3' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe('SUBMITTED');
    // Đã trình: không sửa được
    const doc = result(r.body, 'DOC_QUALITY');
    expect((await ctx.api('lead.it', 'PATCH', `${K}/results/${doc.id}`, { version: doc.version, actual: 5, reason: 'Sửa sau khi trình' })).body.error.code).toBe('EVALUATION_LOCKED');
    // Trưởng nhóm không có quyền duyệt
    expect((await ctx.api('lead.it', 'POST', `${K}/evaluations/${e.id}/actions`, { action: 'approve', version: r.body.version })).status).toBe(403);
    // Trả lại phải có ý kiến
    let x = await ctx.api('manager', 'POST', `${K}/evaluations/${e.id}/actions`, { action: 'return', version: r.body.version });
    expect(x.body.error.code).toBe('COMMENT_REQUIRED');
    x = await ctx.api('manager', 'POST', `${K}/evaluations/${e.id}/actions`, { action: 'return', version: r.body.version, comment: 'Bổ sung minh chứng' });
    expect(x.body.status).toBe('RETURNED');
    x = await ctx.api('lead.it', 'POST', `${K}/evaluations/${e.id}/actions`, { action: 'submit', version: x.body.version });
    expect(x.body.status).toBe('SUBMITTED');
    x = await ctx.api('manager', 'POST', `${K}/evaluations/${e.id}/actions`, { action: 'approve', version: x.body.version, comment: 'Đồng ý' });
    expect(x.status, JSON.stringify(x.body)).toBe(200);
    expect(x.body.status).toBe('APPROVED');
    expect(x.body.approved_by).toBe(await ctx.userId('manager'));
    const n = await ctx.pool.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND event = 'KPI_REVIEW'`, [b1]);
    expect(n.rows[0].n).toBe(1);

    // Maker-checker: người trình không tự duyệt
    e = all.find((y) => y.subject_id === leadIt);
    const ld = await detail('manager', e.id);
    const q = result(ld, 'DOC_QUALITY');
    expect((await ctx.api('manager', 'PATCH', `${K}/results/${q.id}`, { version: q.version, actual: 4, reason: 'Đánh giá của Trưởng phòng' })).status).toBe(200);
    r = await ctx.api('manager', 'POST', `${K}/evaluations/${e.id}/actions`, { action: 'submit', version: e.version });
    expect(r.body.status).toBe('SUBMITTED');
    x = await ctx.api('manager', 'POST', `${K}/evaluations/${e.id}/actions`, { action: 'approve', version: r.body.version });
    expect(x.status).toBe(403); expect(x.body.error.code).toBe('MAKER_CHECKER');
    x = await ctx.api('director', 'POST', `${K}/evaluations/${e.id}/actions`, { action: 'approve', version: r.body.version });
    expect(x.body.status).toBe('APPROVED');

    // Tính lại kỳ: đánh giá đã duyệt giữ nguyên
    const before = await detail('manager', (await ev('manager', mar.id)).find((y) => y.subject_id === b1).id);
    const calc = await ctx.api('manager', 'POST', `${K}/periods/${mar.id}/calculate`);
    expect(calc.body.skipped).toBe(2);
    const after = await detail('manager', before.id);
    expect(after.total_score).toBe(before.total_score);
    expect(after.version).toBe(before.version);
  });

  it('returns a monthly trend for one KPI and refuses to close a period with unapproved results', async () => {
    const r = await ctx.api('buyer1', 'GET', `${K}/trend?subject_type=USER&subject_id=${b1}&kpi_code=PR_COMPLETED`);
    expect(r.status).toBe(200);
    const pts = r.body.items.filter((p: any) => p.period.startsWith('2031-'));
    expect(pts.map((p: any) => [p.period, p.actual])).toEqual([['2031-02', '0.0000'], ['2031-03', '2.0000']]);
    // Xem xu hướng của người khác ngoài phạm vi -> rỗng
    expect((await ctx.api('buyer2', 'GET', `${K}/trend?subject_type=USER&subject_id=${b1}&kpi_code=PR_COMPLETED`)).body.items).toEqual([]);

    const close = await ctx.api('manager', 'POST', `${K}/periods/${mar.id}/close`);
    expect(close.status).toBe(409); expect(close.body.error.code).toBe('EVALUATIONS_NOT_APPROVED');
    const p = (await ctx.api('manager', 'POST', `${K}/periods`, { period_type: 'CUSTOM', year: 2031, code: 'KPI-EMPTY', start_date: '2031-06-01', end_date: '2031-06-15' })).body;
    expect((await ctx.api('manager', 'POST', `${K}/periods/${p.id}/close`)).status).toBe(204);
    expect((await ctx.api('manager', 'POST', `${K}/periods/${p.id}/calculate`)).body.error.code).toBe('PERIOD_CLOSED');
    const list = (await ctx.api('buyer1', 'GET', `${K}/periods`)).body.items;
    expect(list.find((x: any) => x.code === '2031-03')).toMatchObject({ approved: 2 });
    expect(list.find((x: any) => x.code === 'KPI-EMPTY').status).toBe('CLOSED');
  });
});

describe('KPI metrics on the whole data set', () => {
  it('runs every automatic formula over all data with consistent numerator / denominator and evidence', async () => {
    const cal = await loadCalendar(ctx.pool as any);
    const withData: string[] = [];
    for (const key of METRIC_KEYS) {
      const all = await METRICS[key]({ c: ctx.pool as any, start: '2000-01-01', end: '2100-12-31', users: null, cal });
      const one = await METRICS[key]({ c: ctx.pool as any, start: '2000-01-01', end: '2100-12-31', users: [b1], cal });
      for (const r of [all, one]) {
        expect(Array.isArray(r.evidence), key).toBe(true);
        expect(r.evidence.length, key).toBeLessThanOrEqual(200);
        if (r.value !== null) expect(Number.isFinite(r.value), key).toBe(true);
        // Tỷ lệ = tử số / mẫu số
        if (r.value !== null && r.den && /RATE|COMPLIANCE|ON_TIME|COMPLETION|UTILIZATION/.test(key)) {
          expect(r.value, key).toBeCloseTo(Math.round((Number(r.num) / Number(r.den)) * 10000) / 100, 2);
        }
      }
      // Số đếm của 1 người không vượt tổng (không tính trùng)
      if (all.num !== null && one.num !== null && !['SAVINGS_VND'].includes(key)) expect(one.num, key).toBeLessThanOrEqual(all.num);
      if (all.value !== null && (all.den ?? all.num ?? 0) !== 0) withData.push(key);
    }
    // Dữ liệu mẫu + dữ liệu của test này phải đủ để chạy thật các công thức chính
    expect(withData).toEqual(expect.arrayContaining(['PR_COMPLETED', 'PR_COMPLETION_RATE', 'AVG_PROCESSING_DAYS', 'TASK_ON_TIME', 'TASKS_COMPLETED']));
    console.log('KPI metrics with data:', withData.join(', '));
  });
});
