// E2E (Playwright, Chromium) cho Phase MN-7: Package Dashboard (Menu 06, mẫu PACKAGE_DASHBOARD trên Reporting Engine) và
// Dashboard tuỳ chỉnh: lưu bản sao, kéo-thả / lên-xuống, ẩn / hiện, đổi kích thước widget (AT-MN-28, 29).
// Chạy (cần API + web build, xem HANDOVER.md "Lệnh môi trường cục bộ"):
//   cd backend && E2E_DATABASE_URL=postgres://vbp:devpass_local_only@localhost:5432/vbp_e2e npx tsx ../e2e/dashboards-mn7.mjs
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

// ---- Dữ liệu nguồn: một gói chậm tiến độ có mốc quá hạn và rủi ro cao (năm ngân sách riêng để đối chiếu) ----
const db = new pg.Pool({ connectionString: DB });
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const YEAR = 2090 + (Date.now() % 9);
const mgr = await one(`SELECT id FROM users WHERE username = 'manager'`);
const it = await one(`SELECT id FROM departments WHERE code = 'IT'`);
const PKG = await one(
  `INSERT INTO procurement_packages (code, name, fiscal_year, requesting_department_id, contingency_vnd, planned_start_date, planned_completion_date, progress_pct, status, created_by, pic_id)
   VALUES ($1, $2, $3, $4, 50000000, $5, $6, 40, 'IN_PROGRESS', $7, $7) RETURNING id, code`,
  [`PKG-E7-${TAG}`, `Gói E2E MN-7 ${TAG}`, YEAR, it.id, iso(-60), iso(-5), mgr.id]);
await db.query(`INSERT INTO package_milestones (package_id, name, planned_date, created_by) VALUES ($1, 'Ký hợp đồng', $2, $3)`, [PKG.id, iso(-3), mgr.id]);
await db.query(`INSERT INTO package_risks (package_id, title, likelihood, impact, status, created_by) VALUES ($1, 'Chậm giao hàng', 4, 4, 'OPEN', $2)`, [PKG.id, mgr.id]);
const expected = (await api('manager', 'POST', '/analytics/query', { dataset: 'package', measures: ['active', 'delayed', 'overdue_milestones', 'high_risks'] })).body?.rows?.[0];
check('Chuẩn bị dữ liệu: gói chậm, mốc quá hạn, rủi ro cao; dataset package trả số liệu', !!expected && expected.delayed >= 1 && expected.high_risks >= 1, JSON.stringify(expected));

// ---- 1. Trưởng phòng: Package Dashboard từ Menu 06, lưu bản sao, sắp xếp / ẩn hiện ----
let copyId;
{
  const s = await session('manager');
  const { page } = s;
  const nav = await api('manager', 'GET', '/navigation');
  const m06 = (nav.body?.items ?? []).find((x) => x.code === 'M06_PACKAGE');
  const item = (m06?.children ?? []).find((x) => x.code === 'M06_DASHBOARD');
  check('Menu 06 có Package Dashboard (AVAILABLE, /package-dashboard)', item?.route === '/package-dashboard', JSON.stringify(item));

  let w = s.waitResp(/^POST \/api\/v1\/analytics\/dashboards\/[^/]+\/data$/);
  await page.goto(`${BASE}/#/package-dashboard`);
  let r = await w.catch(() => null);
  await page.waitForTimeout(2500);
  const data = r ? await r.json() : null;
  const byId = Object.fromEntries((data?.widgets ?? []).map((x) => [x.id, x]));
  check('Package Dashboard tải 10 widget, tất cả OK', data?.widgets?.length === 10 && data.widgets.every((x) => x.status === 'OK'), JSON.stringify(data?.widgets?.map((x) => x.status)));
  check('Số gói chậm / mốc quá hạn / rủi ro cao khớp truy vấn dataset', byId.w2?.result?.rows?.[0]?.delayed === expected.delayed && byId.w3?.result?.rows?.[0]?.overdue_milestones === expected.overdue_milestones
    && byId.w4?.result?.rows?.[0]?.high_risks === expected.high_risks);
  check('Màn hình hiện tiêu đề và các widget gói', await has(page, 'Package Dashboard') && await has(page, 'Gói chậm tiến độ') && await has(page, 'Mốc quá hạn') && await hasScroll(page, 'Gói theo người phụ trách'));
  await page.mouse.move(720, 500); for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -500);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/mn7-01-package-dashboard.png` });

  // Lưu thành dashboard của tôi rồi tuỳ chỉnh.
  await page.getByRole('button', { name: 'Thao tác khác', exact: true }).click();
  await page.waitForTimeout(700);
  await page.getByRole('menuitem', { name: 'Lưu thành dashboard của tôi' }).click(); await page.waitForTimeout(800);
  w = s.waitResp(/^POST \/api\/v1\/analytics\/dashboards$/);
  await s.type(page.getByRole('textbox').last(), `Gói của tôi ${TAG}`);
  await page.getByRole('button', { name: /^(OK|Lưu|Xác nhận)$/ }).last().click();
  r = await w.catch(() => null);
  const copy = r ? await r.json() : null;
  copyId = copy?.id;
  await page.waitForTimeout(3000);
  check('Lưu bản sao Package Dashboard (201, 10 widget)', r?.status() === 201 && copy.widgets.length === 10);

  await page.getByRole('button', { name: 'Sửa dashboard' }).click(); await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Sắp xếp & ẩn / hiện' }).click(); await page.waitForTimeout(1000);
  check('Hộp thoại sắp xếp có hướng dẫn kéo-thả và ẩn / hiện', await has(page, 'Kéo biểu tượng ở đầu dòng'));
  await page.screenshot({ path: `${OUT}/mn7-02-arrange-dialog.png` });
  // Kéo-thả: dòng thứ 2 (Gói chậm tiến độ) lên trên dòng 1, bằng chuột trên biểu tượng kéo.
  // Toạ độ dòng lấy theo công tắc của dòng (biểu tượng kéo ở mép trái dòng, cách công tắc ~573 px).
  const sw0 = await page.getByRole('switch').nth(0).boundingBox();
  const sw1 = await page.getByRole('switch').nth(1).boundingBox();
  let dragged = false;
  if (sw0 && sw1) {
    const hx = sw0.x - 573; const y0 = sw0.y + sw0.height / 2; const y1 = sw1.y + sw1.height / 2;
    await page.mouse.move(hx, y1); await page.mouse.down();
    for (let k = 1; k <= 12; k++) { await page.mouse.move(hx, y1 - (y1 - y0 + 25) * k / 12); await page.waitForTimeout(40); }
    await page.mouse.up(); await page.waitForTimeout(800); dragged = true;
  }
  // Ẩn "Mốc quá hạn": công tắc của dòng thứ 3.
  const switches = page.getByRole('switch');
  const nSw = await switches.count();
  await switches.nth(2).click(); await page.waitForTimeout(500);
  w = s.waitResp(/^PATCH \/api\/v1\/analytics\/dashboards\/[^/]+$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  r = await w.catch(() => null);
  const saved = r ? await r.json() : null;
  await page.waitForTimeout(2500);
  const order = saved?.widgets?.map((x) => x.id) ?? [];
  check('Lưu bố cục (200), đủ 10 widget, có công tắc ẩn / hiện từng dòng', r?.status() === 200 && saved.widgets.length === 10 && nSw >= 8, `${r?.status()} ${nSw}`);
  check('Kéo-thả đưa "Gói chậm tiến độ" (w2) lên đầu', dragged && order[0] === 'w2' && order[1] === 'w1', JSON.stringify(order));
  const hidden = (saved?.widgets ?? []).filter((x) => x.hidden).map((x) => x.id);
  check('Widget "Mốc quá hạn" (w3) được ẩn, chỉ 1 widget ẩn', hidden.length === 1 && hidden[0] === 'w3', JSON.stringify(hidden));
  const dbRow = await one(`SELECT widgets FROM dashboards WHERE id = $1`, [copyId]);
  const lay = Object.fromEntries(dbRow.widgets.map((x) => [x.id, x.layout]));
  check('DB: bố cục xếp lại trên lưới 12 cột theo thứ tự mới', lay.w2.x === 0 && lay.w2.y === 0 && lay.w1.x === 3 && dbRow.widgets.every((x) => x.layout.x + x.layout.w <= 12), JSON.stringify([lay.w2, lay.w1]));
  check('Khi đang sửa, widget ẩn vẫn hiện mờ với nút Hiện lại', await has(page, 'Đang ẩn') && await has(page, 'Hiện lại'));
  await page.screenshot({ path: `${OUT}/mn7-03-editing-hidden.png` });
  await page.getByRole('button', { name: 'Xong' }).click(); await page.waitForTimeout(800);
  w = s.waitResp(/^POST \/api\/v1\/analytics\/dashboards\/[^/]+\/data$/);
  await page.getByRole('button', { name: 'Tải lại' }).click().catch(() => {});
  r = await w.catch(() => null);
  const d2 = r ? await r.json() : null;
  await page.waitForTimeout(1500);
  check('Khi xem, widget ẩn không hiện và không truy vấn (HIDDEN)', !(await has(page, 'Mốc quá hạn', 1500)) && d2?.widgets?.find((x) => x.id === 'w3')?.status === 'HIDDEN');
  await page.screenshot({ path: `${OUT}/mn7-04-custom-view.png` });
  const tpl = await one(`SELECT version, widgets->0->>'id' AS first FROM dashboards WHERE code = 'PACKAGE_DASHBOARD'`);
  check('Mẫu hệ thống không bị đổi (version 1, w1 đầu)', tpl.version === 1 && tpl.first === 'w1');
  noErrors(s, 'manager');
  await s.ctx.close();
}

// ---- 2. Quản trị Mua sắm (không có pr.view_financial) và Quản trị hệ thống ----
{
  const d = await one(`SELECT id FROM dashboards WHERE code = 'PACKAGE_DASHBOARD'`);
  const pa = await api('proc.admin', 'POST', `/analytics/dashboards/${d.id}/data`, {});
  const w9 = pa.body?.widgets?.find((x) => x.id === 'w9');
  check('Quản trị Mua sắm: thấy gói nhưng số tiền ẩn (null), không lộ số', pa.status === 200 && w9?.status === 'OK' && (w9.result.rows ?? []).every((x) => x.plan_budget_vnd === null && x.contingency_vnd === null));
  const nav = await api('admin', 'GET', '/navigation');
  const m06 = (nav.body?.items ?? []).find((x) => x.code === 'M06_PACKAGE');
  check('Quản trị hệ thống không thấy Package Dashboard', !(m06?.children ?? []).some((x) => x.code === 'M06_DASHBOARD'));
  check('Người khác không mở được dashboard riêng của Trưởng phòng (404)', (await api('director', 'GET', `/analytics/dashboards/${copyId}`)).status === 404);
}

await browser.close();
await db.end();
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
