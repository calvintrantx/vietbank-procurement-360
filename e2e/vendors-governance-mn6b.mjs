// E2E (Playwright, Chromium) cho Phase MN-6b: Due Diligence có nguồn / xác minh (người xác minh khác người nhập),
// 6 trạng thái NCC, đổi trạng thái qua đề nghị + phê duyệt, chặn giao dịch mới, Scorecard theo bộ tiêu chí đang hiệu lực (REQ-MN-044, 045).
// Chạy (cần API + web build, xem HANDOVER.md "Lệnh môi trường cục bộ"):
//   cd backend && E2E_DATABASE_URL=postgres://vbp:devpass_local_only@localhost:5432/vbp_e2e npx tsx ../e2e/vendors-governance-mn6b.mjs
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const pg = createRequire(new URL('../backend/package.json', import.meta.url).pathname)('pg');

const BASE = process.env.BASE_URL ?? 'http://localhost:8098';
const API = process.env.API_URL ?? 'http://localhost:8099/api/v1';
const DB = process.env.E2E_DATABASE_URL ?? 'postgres://vbp:devpass_local_only@localhost:5432/vbp_e2e';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const OUT = process.env.SHOT_DIR ?? new URL('../docs/screenshots/menu-e2e', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const TAG = Date.now().toString(36).toUpperCase();
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };
const iso = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ddmmyyyy = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;

// ---- API trực tiếp (chỉ để chuẩn bị dữ liệu / đối chiếu) ----
const tokens = {};
async function token(user) {
  if (!tokens[user]) {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: PASSWORD }) });
    tokens[user] = (await r.json()).accessToken;
  }
  return tokens[user];
}
async function api(user, method, path, body) {
  const r = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${await token(user)}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* không phải JSON */ }
  return { status: r.status, body: json };
}

const browser = await chromium.launch();
async function session(user) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const log = []; const errors = [];
  page.on('response', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/v1/')) log.push(`${r.request().method()} ${u.pathname.replace('/api/v1', '')} ${r.status()}`); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
  await page.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
  await page.waitForTimeout(500);
  const type = async (loc, v) => { await loc.click(); await page.waitForTimeout(250); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace'); await page.keyboard.type(v, { delay: 8 }); await page.waitForTimeout(150); };
  await type(page.getByRole('textbox', { name: 'Tên đăng nhập' }), user);
  await type(page.getByRole('textbox', { name: 'Mật khẩu' }), PASSWORD);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await page.waitForTimeout(2500);
  const field = (label) => page.getByRole('textbox', { name: label }).last();
  const select = async (label, option) => {
    await page.getByRole('button', { name: label }).last().click(); await page.waitForTimeout(600);
    await page.getByRole('menuitem', { name: option }).last().click(); await page.waitForTimeout(500);
  };
  const button = async (name) => { await page.getByRole('button', { name, exact: false }).last().click(); await page.waitForTimeout(900); };
  const save = async () => { await page.getByRole('button', { name: 'Lưu', exact: true }).last().click(); };
  const search = async (label, v) => { await type(page.getByRole('textbox', { name: label }).first(), v); await page.keyboard.press('Enter'); await page.waitForTimeout(1500); };
  const waitResp = (re, timeout = 20000) => page.waitForResponse((r) => re.test(`${r.request().method()} ${new URL(r.url()).pathname}`), { timeout });
  return { ctx, page, log, errors, type, field, select, button, save, search, waitResp };
}
async function has(page, t, timeout = 12000) {
  try {
    await page.waitForFunction((needle) => {
      const host = document.querySelector('flt-semantics-host') ?? document.body;
      if ((host.textContent ?? '').includes(needle)) return true;
      return [...host.querySelectorAll('[aria-label]')].some((e) => (e.getAttribute('aria-label') ?? '').includes(needle));
    }, t, { timeout });
    return true;
  } catch { return false; }
}
async function hasScroll(page, t, steps = 12, x = 720, y = 560) {
  if (await has(page, t, 2500)) return true;
  await page.mouse.move(x, y);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, 400); await page.waitForTimeout(400);
    if (await has(page, t, 800)) return true;
  }
  return false;
}
async function clickText(page, t) {
  const loc = page.getByText(t, { exact: false }).last();
  if (await loc.count()) { await loc.click(); return; }
  await page.locator(`[aria-label*="${t}"]`).last().click();
}
function noErrors(s, who, allowed = []) {
  const bad = s.log.filter((l) => /\s[45]\d\d$/.test(l) && !allowed.some((a) => a.test(l)));
  check(`${who}: không có lỗi HTTP ngoài lỗi chủ ý / lỗi trang`, bad.length === 0 && s.errors.length === 0, [...bad, ...s.errors].join(' | '));
}

// ---- Dữ liệu nguồn: một NCC mới; một mục DD đủ nguồn + ngày nhập qua API (để Trưởng phòng xác minh) ----
const db = new pg.Pool({ connectionString: DB });
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const VNAME = `Công ty E2E MN6B ${TAG}`;
const vr = await api('proc.admin', 'POST', '/vendors', { name: VNAME, tax_code: String(Date.now()).slice(-10), vendor_type: 'SI' });
if (vr.status !== 201) throw new Error(`seed vendor: ${vr.status} ${JSON.stringify(vr.body)}`);
const V = vr.body;
const dd2 = await api('proc.admin', 'POST', `/vendors/${V.id}/due-diligence`, { check_type: 'LEGAL', result: 'PASS', source: 'Cổng thông tin quốc gia về đăng ký doanh nghiệp', source_ref: `MSDN ${V.tax_code}`, source_date: iso(-3), valid_until: iso(365) });
check('Chuẩn bị dữ liệu: NCC mới + mục DD pháp lý có nguồn và ngày', dd2.status === 201 && dd2.body.verification_status === 'UNVERIFIED', `${dd2.status}`);

// ---- 1. Quản trị Mua sắm: nhập DD có nguồn, không tự xác minh, đề nghị đổi trạng thái, chấm Scorecard ----
{
  const s = await session('proc.admin');
  const { page } = s;
  await page.goto(`${BASE}/#/vendors`); await page.waitForTimeout(2500);
  await s.search('Tìm theo mã, tên, MST', V.code);
  await clickText(page, V.name); await page.waitForTimeout(2000);
  check('Chi tiết NCC hiện trạng thái Đủ điều kiện và nút Đề nghị đổi trạng thái', await has(page, 'Đủ điều kiện') && await has(page, 'Đề nghị đổi trạng thái'));

  // DD tài chính có nguồn nhưng chưa có ngày của nguồn
  await hasScroll(page, 'Ghi nhận thẩm định');
  await s.button('Ghi nhận thẩm định');
  check('Form DD nhắc quy tắc xác minh và AI chỉ hỗ trợ', await has(page, 'Người xác minh phải khác người nhập') && await has(page, 'AI chỉ hỗ trợ soạn'));
  await s.select('Nội dung thẩm định', 'Tài chính');
  await s.select('Kết quả', 'Có điều kiện');
  await s.type(s.field('Nguồn thông tin'), 'BCTC kiểm toán 2025');
  await s.type(s.field('Số / mã tra cứu / đường dẫn'), `BCTC-${TAG}`);
  let w = s.waitResp(/^POST \/api\/v1\/vendors\/[^/]+\/due-diligence$/);
  await s.save();
  let r = await w.catch(() => null);
  const ddBody = r ? await r.json() : null;
  await page.waitForTimeout(1500);
  check('Thêm DD có nguồn qua giao diện (201, Chưa xác minh)', r?.status() === 201 && ddBody.source === 'BCTC kiểm toán 2025' && ddBody.verification_status === 'UNVERIFIED' && await has(page, 'Chưa xác minh'));

  // Tự xác minh mục mình nhập: bị chặn, lý do hiện trong hộp thoại
  w = s.waitResp(/^POST \/api\/v1\/vendors\/due-diligence\/[^/]+\/verify$/);
  await page.getByRole('button', { name: 'Xác minh', exact: true }).last().click(); await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Xác nhận|Gửi|OK/ }).last().click();
  r = await w.catch(() => null);
  await page.waitForTimeout(1200);
  check('Người nhập tự xác minh bị chặn (409 SELF_VERIFICATION), lý do hiện trong hộp thoại', r?.status() === 409 && (await r.json()).error?.code === 'SELF_VERIFICATION' && await has(page, 'Người xác minh phải khác người nhập mục thẩm định.'));
  await s.button('Đóng'); await page.waitForTimeout(600);

  // Đề nghị tạm ngừng
  await hasScroll(page, 'Đề nghị đổi trạng thái', 12, 720, 300);
  await page.mouse.move(720, 400);
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -400);
  await page.waitForTimeout(600);
  await s.button('Đề nghị đổi trạng thái');
  check('Form đề nghị nêu hệ quả chặn giao dịch', await has(page, 'không mời RFx, không chọn trong TTMS, không ký hợp đồng mới'));
  await s.select('Trạng thái mới', 'Tạm ngừng');
  await s.type(s.field('Lý do'), `Chậm giao hàng 3 lần liên tiếp ${TAG}`);
  w = s.waitResp(/^POST \/api\/v1\/vendors\/[^/]+\/status-requests$/);
  await s.save();
  r = await w.catch(() => null);
  await page.waitForTimeout(1500);
  check('Gửi đề nghị Tạm ngừng (201), thẻ chờ duyệt hiện trong chi tiết', r?.status() === 201 && await has(page, 'Đang chờ duyệt: Đủ điều kiện › Tạm ngừng'));
  const st = await one('SELECT status FROM vendors WHERE id = $1', [V.id]);
  check('Trạng thái NCC chưa đổi khi chưa duyệt', st.status === 'ACTIVE');
  check('Người đề nghị không thấy nút Duyệt / Từ chối, chỉ thấy Huỷ đề nghị', (await page.getByRole('button', { name: 'Duyệt', exact: true }).count()) === 0 && (await page.getByRole('button', { name: 'Từ chối', exact: true }).count()) === 0 && await has(page, 'Huỷ đề nghị'));
  await page.screenshot({ path: `${OUT}/mn6b-01-request-status.png` });

  // Scorecard theo bộ tiêu chí đang hiệu lực
  await hasScroll(page, 'Chấm điểm kỳ mới');
  await s.button('Chấm điểm kỳ mới');
  const cfg = (await api('proc.admin', 'GET', '/vendors/scorecard-config')).body;
  const cfgLabel = cfg.source === 'STUDIO' ? `Studio ${cfg.code} v${cfg.version_no}` : 'Mặc định (chưa cấu hình trong Studio)';
  check('Form Scorecard nêu bộ tiêu chí đang dùng và trọng số', await has(page, cfgLabel) && await has(page, `trọng số ${cfg.payload.criteria[0].weight}`), cfgLabel);
  const period = (cfg.payload.period_types ?? ['Q'])[0] === 'FY' ? '2026-FY' : (cfg.payload.period_types ?? ['Q']).includes('Q') ? '2026-Q4' : '2026-H2';
  await s.type(s.field('Kỳ đánh giá'), period);
  w = s.waitResp(/^POST \/api\/v1\/vendors\/[^/]+\/scorecards$/);
  await s.save();
  r = await w.catch(() => null);
  const sc = r ? await r.json() : null;
  await page.waitForTimeout(1500);
  check('Chấm Scorecard (201): điểm 3 mọi tiêu chí = 60.00, lưu ảnh chụp tiêu chí', r?.status() === 201 && sc.total_score === '60.00' && sc.scores?.length === cfg.payload.criteria.length, JSON.stringify(sc?.total_score));
  check('Scorecard hiện trong chi tiết NCC', await hasScroll(page, `${period} · 60.00/100`));
  await page.screenshot({ path: `${OUT}/mn6b-02-scorecard.png` });
  noErrors(s, 'proc.admin', [/POST \/vendors\/due-diligence\/[^/]+\/verify 409$/]);
  await s.ctx.close();
}

// ---- 2. Trưởng phòng: duyệt đổi trạng thái, xác minh DD ----
{
  const s = await session('manager');
  const { page } = s;
  const nav = await api('manager', 'GET', '/navigation');
  const routes = Object.fromEntries((nav.body?.items ?? []).flatMap((x) => [x, ...(x.children ?? [])]).map((x) => [x.code, x.route]));
  check('Menu 08 có Due Diligence, Đánh giá & Scorecard, Đổi trạng thái chờ duyệt', routes.M08_DD === '/vendors/due-diligence' && routes.M08_PERFORMANCE === '/vendors/scorecards' && routes.M08_STATUS === '/vendors/status-requests', JSON.stringify([routes.M08_DD, routes.M08_PERFORMANCE, routes.M08_STATUS]));

  await page.goto(`${BASE}/#/vendors/status-requests`); await page.waitForTimeout(2500);
  check('Hàng chờ duyệt hiện đề nghị của NCC', await has(page, `${V.code} · ${VNAME} · Đang chờ duyệt: Đủ điều kiện › Tạm ngừng`));
  let w = s.waitResp(/^POST \/api\/v1\/vendors\/status-requests\/[^/]+\/decision$/);
  await page.getByRole('button', { name: 'Duyệt', exact: true }).last().click(); await page.waitForTimeout(800);
  await s.type(page.getByRole('textbox').last(), 'Đồng ý tạm ngừng, rà soát lại sau 90 ngày');
  await page.getByRole('button', { name: /Xác nhận|Gửi|OK/ }).last().click();
  let r = await w.catch(() => null);
  await page.waitForTimeout(1500);
  check('Duyệt đề nghị (200 APPROVED)', r?.status() === 200 && (await r.json()).status === 'APPROVED');
  const v2 = await one('SELECT status, status_reason, version FROM vendors WHERE id = $1', [V.id]);
  check('NCC chuyển Tạm ngừng, lý do lưu kèm, version tăng', v2.status === 'SUSPENDED' && v2.status_reason.startsWith('Chậm giao hàng') && v2.version === 2, JSON.stringify(v2));
  const au = await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'vendor.status_changed' AND entity_id = $1`, [V.id]);
  check('Đổi trạng thái ghi nhật ký kiểm toán', au.n === 1);
  check('Hàng chờ duyệt (mặc định Chờ duyệt) không còn đề nghị', !(await has(page, `${V.code} · ${VNAME}`, 2000)));
  await page.screenshot({ path: `${OUT}/mn6b-03-status-approvals.png` });

  const ct = await api('manager', 'POST', '/contracts', { doc_type: 'PO', title: `PO E2E MN6B ${TAG}`, vendor_id: V.id, lines: [] });
  check('NCC Tạm ngừng: tạo hợp đồng / PO mới bị chặn (422 VENDOR_NOT_ACTIVE)', ct.status === 422 && ct.body?.error?.code === 'VENDOR_NOT_ACTIVE', `${ct.status}`);

  // Danh sách Due Diligence
  await page.goto(`${BASE}/#/vendors/due-diligence`); await page.waitForTimeout(2500);
  await s.search('Tìm theo mã, tên, MST', V.code);
  check('Danh sách DD hiện 2 mục của NCC kèm nguồn', await has(page, `MSDN ${V.tax_code}`) && await has(page, 'BCTC kiểm toán 2025'));
  // Mục tài chính chưa có ngày nguồn: không xác minh được
  w = s.waitResp(/^POST \/api\/v1\/vendors\/due-diligence\/[^/]+\/verify$/);
  await page.getByRole('button', { name: 'Xác minh', exact: true }).first().click(); await page.waitForTimeout(800);
  await page.getByRole('button', { name: /Xác nhận|Gửi|OK/ }).last().click();
  r = await w.catch(() => null);
  const firstCode = r ? (await r.json()).error?.code ?? 'OK' : null;
  await page.waitForTimeout(1500);
  // Thứ tự hiển thị: mục mới nhập trước (tài chính, thiếu ngày nguồn).
  check('Xác minh mục thiếu ngày nguồn bị từ chối (422 SOURCE_REQUIRED)', r?.status() === 422 && firstCode === 'SOURCE_REQUIRED', `${r?.status()} ${firstCode}`);
  w = s.waitResp(/^POST \/api\/v1\/vendors\/due-diligence\/[^/]+\/verify$/);
  await page.getByRole('button', { name: 'Xác minh', exact: true }).last().click(); await page.waitForTimeout(800);
  await s.type(page.getByRole('textbox').last(), 'Đã tra cứu cổng ĐKKD');
  await page.getByRole('button', { name: /Xác nhận|Gửi|OK/ }).last().click();
  r = await w.catch(() => null);
  const vb = r ? await r.json() : null;
  await page.waitForTimeout(1500);
  check('Trưởng phòng xác minh mục pháp lý (200 VERIFIED)', r?.status() === 200 && vb.verification_status === 'VERIFIED' && await has(page, 'Đã xác minh'), JSON.stringify(vb?.verification_status));
  const dv = await one(`SELECT verified_by <> checked_by AS sod, verification_note FROM vendor_due_diligence WHERE id = $1`, [dd2.body.id]);
  check('DB: người xác minh khác người nhập, ghi chú lưu', dv.sod === true && dv.verification_note === 'Đã tra cứu cổng ĐKKD');
  await page.screenshot({ path: `${OUT}/mn6b-04-due-diligence.png` });

  // Đánh giá & Scorecard
  await page.goto(`${BASE}/#/vendors/scorecards`); await page.waitForTimeout(2500);
  await s.search('Tìm theo mã, tên, MST', V.code);
  check('Danh sách Scorecard hiện bộ tiêu chí đang dùng và điểm của NCC', await has(page, 'Bộ tiêu chí đang dùng') && await has(page, '60.00/100'));
  await page.screenshot({ path: `${OUT}/mn6b-05-scorecards.png` });
  noErrors(s, 'manager', [/POST \/vendors\/due-diligence\/[^/]+\/verify 422$/]);
  await s.ctx.close();
}

// ---- 3. Chuyên viên: chỉ đọc, không có quyền duyệt ----
{
  const r = await api('buyer1', 'POST', `/vendors/${V.id}/status-requests`, { to_status: 'ACTIVE', reason: 'Thử đề nghị không có quyền' });
  check('Chuyên viên không đề nghị đổi trạng thái được (403)', r.status === 403);
  const d = await api('buyer1', 'GET', `/vendors/${V.id}`);
  check('Chuyên viên đọc chi tiết: Tạm ngừng, can_transact = false, DD không lộ checked_by', d.status === 200 && d.body.status === 'SUSPENDED' && d.body.can_transact === false && d.body.due_diligence.every((x) => x.checked_by === undefined));
  const p = await api('proc.admin', 'PATCH', `/vendors/${V.id}`, { status: 'ACTIVE', version: 2 });
  check('PATCH đổi trạng thái trực tiếp bị chặn (409 STATUS_APPROVAL_REQUIRED)', p.status === 409 && p.body?.error?.code === 'STATUS_APPROVAL_REQUIRED');
}

await browser.close();
await db.end();
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
