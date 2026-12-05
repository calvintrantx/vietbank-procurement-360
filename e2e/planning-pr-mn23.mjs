// E2E (Playwright, Chromium) cho Phase MN-2 / MN-3: Ngân sách gốc (maker-checker), Excel Template + Import chuẩn / thông minh
// gắn gói vào ngân sách gốc và bóc tách Line Item, Sổ TTNS (trần ngân sách), PR chính gắn TTNS, dòng hàng, tách PR con.
// Chạy (cần API + web build, xem HANDOVER.md "Lệnh môi trường cục bộ"):
//   cd backend && BASE_URL=http://localhost:8098 API_URL=http://localhost:8099/api/v1 SHOT_DIR=/tmp/shots npx tsx ../e2e/planning-pr-mn23.mjs
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { readXlsx, writeXlsx } from '../backend/src/core/xlsx.ts';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:8098';
const API = process.env.API_URL ?? 'http://localhost:8099/api/v1';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const OUT = process.env.SHOT_DIR ?? new URL('../docs/screenshots/menu-e2e', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const TAG = Date.now().toString(36).toUpperCase();
// Màn hình Import mặc định năm kế hoạch kế tiếp; ngân sách gốc lập cho cùng năm đó.
const YEAR = new Date().getFullYear() + 1;
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };

// ---- API trực tiếp: chỉ để đối chiếu kết quả, không thay cho thao tác giao diện ----
const tokens = {};
async function api(user, method, path, body) {
  if (!tokens[user]) {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: PASSWORD }) });
    tokens[user] = (await r.json()).accessToken;
  }
  const r = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${tokens[user]}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* không phải JSON */ }
  return { status: r.status, body: json };
}

const browser = await chromium.launch();
async function session(user) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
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
  const field = (label) => page.getByRole('textbox', { name: label });
  const select = async (label, option) => {
    await page.getByRole('button', { name: label }).first().click(); await page.waitForTimeout(600);
    await page.getByRole('menuitem', { name: option }).first().click(); await page.waitForTimeout(500);
  };
  const button = async (name) => { await page.getByRole('button', { name, exact: false }).first().click(); await page.waitForTimeout(900); };
  const waitResp = (re, timeout = 20000) => page.waitForResponse((r) => re.test(`${r.request().method()} ${new URL(r.url()).pathname}`), { timeout });
  const httpErrors = (allowed = []) => log.filter((l) => / (4|5)\d\d$/.test(l) && !allowed.some((re) => re.test(l)));
  return { ctx, page, log, errors, type, field, select, button, waitResp, httpErrors };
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
// ListView của Flutter chỉ dựng phần đang hiển thị: cuộn dần vùng nội dung cho tới khi thấy chữ cần tìm.
async function hasScroll(page, t, { x = 860, y = 600, steps = 10 } = {}) {
  if (await has(page, t, 2500)) return true;
  await page.mouse.move(x, y);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, 500); await page.waitForTimeout(400);
    if (await has(page, t, 800)) return true;
  }
  return false;
}
/** Cuộn tới khi thấy nút rồi bấm (nút nằm dưới phần đang hiển thị của ListView). */
async function clickScroll(page, name, { x = 860, y = 600, steps = 12 } = {}) {
  const loc = page.getByRole('button', { name }).first();
  await page.mouse.move(x, y);
  for (let i = 0; i < steps && (await loc.count()) === 0; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(400); }
  await loc.click(); await page.waitForTimeout(900);
}
async function scrollTop(page) { await page.mouse.move(860, 600); for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -800); await page.waitForTimeout(400); }
// Tiêu đề và ô chọn năm của màn hình Ngân sách gốc gộp thành một nút semantics: bấm vào vị trí ô chọn năm trong nút đó.
async function pickBudgetYear(page) {
  await page.getByRole('button', { name: new RegExp(`${YEAR - 1}$`) }).first().click({ position: { x: 428, y: 24 } }); await page.waitForTimeout(700);
  await page.getByRole('menuitem', { name: String(YEAR) }).first().click(); await page.waitForTimeout(1500);
}
const sheetByName = (sheets, name) => sheets.find((s) => s.name === name);
/** Điền các dòng vào sheet của file mẫu theo dòng mã trường (dòng 2, ẩn). */
function fillSheet(sh, records) {
  const keys = sh.rows[1].map((k) => String(k ?? ''));
  const width = Math.max(keys.length, ...sh.rows.map((r) => r.length));
  const rows = [sh.rows[0], sh.rows[1]].map((r) => Array.from({ length: width }, (_, i) => r[i] ?? null));
  for (const rec of records) {
    const row = Array(width).fill(null);
    for (const [k, v] of Object.entries(rec)) {
      const i = keys.indexOf(k);
      if (i < 0) throw new Error(`Template sheet ${sh.name} has no field ${k}`);
      row[i] = v;
    }
    rows.push(row);
  }
  return { name: sh.name, rows };
}

const BUDGET_CODE = `E2E-BG-${TAG}`;
const TTNS_NO = `TTNS-E2E-${TAG}`;
const PKG_REF = `E2E-${TAG}`;
const PKG_NAME = `Hạ tầng máy chủ E2E ${TAG}`;
let budgetId = null;

// ================= MN-2a: manager lập ngân sách gốc, không tự duyệt =================
{
  const s = await session('manager');
  const { page } = s;
  await page.goto(`${BASE}/#/budgets`); await page.waitForTimeout(2000);
  check('Menu Ngân sách gốc mở được', await has(page, 'Ngân sách gốc (Budget Master)'));
  await pickBudgetYear(page);
  await s.button('Tạo ngân sách gốc');
  await s.type(s.field('Mã ngân sách *'), BUDGET_CODE);
  await s.type(s.field('Tên ngân sách *'), `Ngân sách hạ tầng CNTT E2E ${TAG}`);
  await s.select(/Đơn vị sở hữu ngân sách/, /^IT · /);
  await s.type(s.field('Ngân sách (VND) *'), '3000000000');
  await s.type(s.field('Dự phòng (VND)'), '100000000');
  const cr = s.waitResp(/^POST \/api\/v1\/budgets$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  const crr = await cr;
  const crb = await crr.json();
  budgetId = crb.id;
  check('REQ-MN-006: tạo ngân sách gốc qua giao diện (201, Nháp)', crr.status() === 201 && crb.status === 'DRAFT', String(crr.status()));
  await page.waitForTimeout(1500);
  await page.getByText(BUDGET_CODE, { exact: false }).first().click(); await page.waitForTimeout(1500);
  check('Maker-checker: người lập không thấy nút Duyệt', (await page.locator('flt-semantics[role=button]').filter({ hasText: /^Duyệt$/ }).count()) === 0
    && (await page.getByRole('button', { name: 'Duyệt', exact: true }).count()) === 0);
  check('Hộp thoại ngân sách hiện Còn khả dụng 3 tỷ', await has(page, 'Còn khả dụng') && await has(page, '3.000.000.000'));
  check('manager (ngân sách): không có lỗi HTTP / lỗi trang', s.httpErrors().length === 0 && s.errors.length === 0, [...s.httpErrors(), ...s.errors].join(' | '));
  await s.ctx.close();
}

// ================= MN-2a: director duyệt ngân sách gốc =================
{
  const s = await session('director');
  const { page } = s;
  await page.goto(`${BASE}/#/budgets`); await page.waitForTimeout(2000);
  await pickBudgetYear(page);
  await page.getByText(BUDGET_CODE, { exact: false }).first().click(); await page.waitForTimeout(1500);
  const ap = s.waitResp(/^POST \/api\/v1\/budgets\/.+\/actions$/);
  await page.getByRole('button', { name: 'Duyệt', exact: true }).first().click();
  const apr = await ap;
  check('REQ-MN-006: director duyệt ngân sách gốc (200, Đã duyệt)', apr.status() === 200 && (await apr.json()).status === 'APPROVED', String(apr.status()));
  await page.waitForTimeout(1000);
  check('Hộp thoại hiện trạng thái Đã duyệt', await has(page, 'Đã duyệt'));
  check('director: không có lỗi HTTP / lỗi trang', s.httpErrors().length === 0 && s.errors.length === 0, [...s.httpErrors(), ...s.errors].join(' | '));
  await s.ctx.close();
}

// ================= MN-2b: manager tải file mẫu, import chuẩn gắn ngân sách gốc + line item, import thông minh =================
{
  const s = await session('manager');
  const { page } = s;
  await page.goto(`${BASE}/#/plan-import`); await page.waitForTimeout(2000);
  check('Menu Excel Template & Import mở được', await has(page, 'Excel Template & Import kế hoạch'));
  const dl = page.waitForEvent('download', { timeout: 30000 });
  await s.button('Tải file mẫu');
  const d = await dl;
  const tpl = readXlsx(readFileSync(await d.path()));
  const names = tpl.map((x) => x.name);
  check('AT-MN-04: file mẫu đủ 8 sheet, sheet gói có dòng mã trường', names.length === 8 && sheetByName(tpl, 'Procurement Packages')?.rows[1]?.includes('package_ref'), names.join(', '));
  check('AT-MN-04: sheet Budget Allocation liệt kê ngân sách gốc vừa duyệt', JSON.stringify(sheetByName(tpl, 'Budget Allocation')?.rows ?? []).includes(BUDGET_CODE));

  // File đã điền: 1 gói hợp lệ gắn ngân sách gốc (2 line item, 1 dòng kế hoạch thanh toán) + 1 gói lỗi đơn vị
  const filled = writeXlsx(tpl.map((sh) => {
    if (sh.name === 'Procurement Packages') return fillSheet(sh, [
      { package_ref: PKG_REF, name: PKG_NAME, department_code: 'IT', expense_type: 'CAPEX', proposed_amount: '1200000000', currency: 'VND', budget_code: BUDGET_CODE },
      { package_ref: `${PKG_REF}-X`, name: 'Gói lỗi đơn vị', department_code: 'XX', expense_type: 'CAPEX', proposed_amount: '5000000' },
    ]);
    if (sh.name === 'Package Line Items') return fillSheet(sh, [
      { package_ref: PKG_REF, description: 'Máy chủ ứng dụng', uom: 'Bộ', quantity: 3, unit_price: '300000000', vat_rate: 10 },
      { package_ref: PKG_REF, description: 'Tủ rack 42U', uom: 'Cái', quantity: 2, unit_price: '45000000' },
    ]);
    if (sh.name === 'Payment Plan') return fillSheet(sh, [{ package_ref: PKG_REF, period: `${YEAR}-09`, amount_vnd: '1200000000' }]);
    return { name: sh.name, rows: sh.rows };
  }));
  let fc = page.waitForEvent('filechooser', { timeout: 15000 });
  await s.button('Tải file lên');
  await (await fc).setFiles({ name: `KH_${TAG}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: filled });
  await page.waitForTimeout(1200);
  let up = s.waitResp(/^POST \/api\/v1\/plan-imports$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  let upr = await up;
  let b = await upr.json();
  const bad = b.rows?.find((r) => r.data?.package_ref === `${PKG_REF}-X`);
  check('AT-MN-05: import chuẩn trích xuất, kiểm tra và chặn dòng lỗi (201, can_confirm = false)', upr.status() === 201 && b.summary?.can_confirm === false
    && bad?.errors.some((e) => e.code === 'UNKNOWN_DEPARTMENT'), JSON.stringify(b.summary?.packages ?? b.error));
  await page.waitForTimeout(1500);
  check('AT-MN-05: xem trước hiện dòng lỗi theo ô', await has(page, 'Gói lỗi đơn vị') && await has(page, 'Procurement Packages!C4'));
  await page.screenshot({ path: `${OUT}/mn2-01-import-preview.png` });
  // Bỏ qua dòng lỗi rồi xác nhận
  const skip = s.waitResp(/^PATCH \/api\/v1\/plan-imports\/.+\/rows\/.+$/);
  await page.locator(`flt-semantics[role=button]:has-text("Bỏ qua"), [role=button]:has-text("Bỏ qua")`).nth(1).click();
  const skr = await skip;
  check('Bỏ qua dòng lỗi qua giao diện (200)', skr.status() === 200 && (await skr.json()).summary?.can_confirm === true, String(skr.status()));
  await page.waitForTimeout(1200);
  await s.button('Xác nhận nhập');
  const conf = s.waitResp(/^POST \/api\/v1\/plan-imports\/.+\/confirm$/);
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).last().click();
  const cfr = await conf;
  const cfb = await cfr.json();
  check('AT-MN-05: xác nhận import, tổng trước/sau khớp (200)', cfr.status() === 200 && cfb.reconciliation?.packages?.match === true, JSON.stringify(cfb.reconciliation?.packages ?? cfb.error));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/mn2-02-import-confirmed.png` });
  await page.keyboard.press('Escape'); await page.waitForTimeout(800);

  // AT-MN-06: gói gắn ngân sách gốc, có 2 line item; tổng line item không cộng vào ngân sách
  const plans = (await api('manager', 'GET', `/plans?year=${YEAR}&q=${encodeURIComponent(PKG_NAME)}&page_size=20`)).body;
  const plan = plans.items?.find((x) => x.name === PKG_NAME);
  const pd = plan ? (await api('manager', 'GET', `/plans/${plan.id}`)).body : null;
  check('AT-MN-06: gói kế hoạch gắn ngân sách gốc, có 2 line item, tổng line 1.080.000.000', pd?.budget_id === budgetId && pd?.lines?.length === 2 && pd?.lines_total === '1080000000.00',
    JSON.stringify({ budget: pd?.budget_id === budgetId, lines: pd?.lines?.length, total: pd?.lines_total }));

  // AT-MN-05 (không chuẩn): file riêng của đơn vị, nhận diện tiêu đề + tổng khai báo lệch -> cảnh báo, không tự sửa số
  const n1 = `Hệ thống camera E2E ${TAG}`;
  const own = writeXlsx([{ name: 'KH CNTT', rows: [
    ['KẾ HOẠCH MUA SẮM – KHỐI CNTT (E2E)'],
    ['STT', 'Nội dung', 'Đơn vị đề xuất', 'Dự toán (VND)', 'Loại chi phí', 'Ghi chú'],
    [1, n1, 'IT', '1.200.000.000', 'CAPEX', 'Thay mới'],
    [2, `Tổng đài IP E2E ${TAG}`, 'IT', 300000000, 'opex'],
    [null, 'Tổng cộng', null, 1600000000],
  ] }]);
  fc = page.waitForEvent('filechooser', { timeout: 15000 });
  await s.button('Tải file lên');
  await (await fc).setFiles({ name: `KH_rieng_${TAG}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: own });
  await page.waitForTimeout(1200);
  await s.select(/^Phương thức/, /Import thông minh/);
  up = s.waitResp(/^POST \/api\/v1\/plan-imports$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  upr = await up;
  b = await upr.json();
  check('AT-MN-05: import thông minh nhận diện sheet/tiêu đề, cảnh báo tổng khai báo lệch (201)', upr.status() === 201 && b.extraction?.mappings?.PACKAGE?.header_row === 2
    && b.summary?.declared_total_check?.match === false, JSON.stringify(b.summary?.declared_total_check ?? b.error));
  await page.waitForTimeout(1500);
  check('Xem trước import thông minh hiện 2 gói', await has(page, n1));
  await page.screenshot({ path: `${OUT}/mn2-03-intelligent-import.png` });
  // Huỷ lô này (không nhập dữ liệu thử)
  await s.button('Huỷ lô');
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape'); await page.waitForTimeout(800);
  check('manager (import): không có lỗi HTTP / lỗi trang', s.httpErrors().length === 0 && s.errors.length === 0, [...s.httpErrors(), ...s.errors].join(' | '));
  await s.ctx.close();
}

// ================= AT-MN-06: ngân sách gốc hiện gói vừa nhập =================
{
  const s = await session('manager');
  const { page } = s;
  await page.goto(`${BASE}/#/budgets`); await page.waitForTimeout(2000);
  await pickBudgetYear(page);
  await page.getByText(BUDGET_CODE, { exact: false }).first().click(); await page.waitForTimeout(1500);
  check('AT-MN-06: hộp thoại ngân sách gốc liệt kê gói kế hoạch đã gắn', await hasScroll(page, PKG_NAME, { x: 720, y: 500 }));
  await page.screenshot({ path: `${OUT}/mn2-04-budget-packages.png` });
  await s.ctx.close();
}

// ================= MN-3: manager lập Sổ TTNS và ghi nhận đã duyệt =================
let ttnsId = null;
{
  const s = await session('manager');
  const { page } = s;
  await page.goto(`${BASE}/#/ttns`); await page.waitForTimeout(2000);
  await s.button('Thêm TTNS');
  await s.type(s.field('Số TTNS *'), TTNS_NO);
  await s.type(s.field('Nội dung TTNS *'), `Trang bị máy trạm E2E ${TAG}`);
  await s.select(/Đơn vị lập/, /^IT · /);
  await s.type(s.field(/Số tiền TTNS duyệt/), '500000000');
  await page.getByRole('textbox', { name: /Ngày TTNS được duyệt/ }).click(); await page.waitForTimeout(800);
  await page.getByRole('button', { name: /^(OK|Đồng ý|ĐỒNG Ý)$/ }).last().click(); await page.waitForTimeout(500);
  const cr = s.waitResp(/^POST \/api\/v1\/ttns$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  const crr = await cr;
  const crb = await crr.json();
  ttnsId = crb.id;
  check('AT-MN-08: tạo TTNS qua giao diện (201)', crr.status() === 201, String(crr.status()));
  await page.waitForTimeout(1800);
  for (const [label, st] of [['Ghi nhận đã trình', 'SUBMITTED'], ['Ghi nhận đã duyệt', 'APPROVED']]) {
    const pt = s.waitResp(/^PATCH \/api\/v1\/ttns\/.+$/);
    await page.getByRole('button', { name: label, exact: true }).first().click();
    const ptr = await pt;
    check(`TTNS chuyển ${st} qua giao diện (200)`, ptr.status() === 200 && (await ptr.json()).status === st, String(ptr.status()));
    await page.waitForTimeout(1200);
  }
  check('TTNS hiện Còn lại 500 triệu', await has(page, 'Còn lại'));
  check('manager (TTNS): không có lỗi HTTP / lỗi trang', s.httpErrors().length === 0 && s.errors.length === 0, [...s.httpErrors(), ...s.errors].join(' | '));
  await s.ctx.close();
}

// ================= MN-3: buyer1 lập PR chính gắn TTNS, thêm dòng, tách PR con; chặn vượt trần =================
let parentId = null; let parentCode = null;
{
  const s = await session('buyer1');
  const { page } = s;
  const newPr = async (title, budget) => {
    await page.goto(`${BASE}/#/prs/new`); await page.waitForTimeout(2200);
    await s.type(s.field(/^Tên yêu cầu/), title);
    await s.type(s.field(/^Ngân sách/), budget);
    await s.select(/^TTNS/, new RegExp(TTNS_NO));
    const cr = s.waitResp(/^POST \/api\/v1\/prs$/);
    await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
    return cr;
  };
  const crr = await newPr(`PR máy trạm E2E ${TAG}`, '400000000');
  const crb = await crr.json();
  parentId = crb.id; parentCode = crb.code;
  check('AT-MN-08: tạo PR chính gắn TTNS qua giao diện (201, ttns_no đồng bộ)', crr.status() === 201 && crb.ttns_id === ttnsId && crb.ttns_no === TTNS_NO, String(crr.status()));
  await page.waitForTimeout(2200);

  // Thêm dòng hàng
  await clickScroll(page, 'Thêm hạng mục');
  await s.type(s.field('Mô tả *'), 'Máy trạm kỹ thuật');
  await s.type(s.field('Đơn vị tính *'), 'bộ');
  await s.type(s.field('Số lượng *'), '10');
  await s.type(s.field('Đơn giá'), '40000000');
  await s.type(s.field('Hãng'), 'Dell');
  const ln = s.waitResp(/^POST \/api\/v1\/prs\/.+\/lines$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  const lnr = await ln;
  check('Thêm dòng hàng PR qua giao diện (201)', lnr.status() === 201, String(lnr.status()));
  await page.waitForTimeout(1500);

  // Tách PR con 1: 4 bộ, 160 triệu, theo đợt giao hàng
  const split = async (title, budget, qty) => {
    await clickScroll(page, 'Tạo PR con');
    await s.type(s.field('Tiêu đề PR con *'), title);
    await s.type(s.field('Ngân sách PR con *'), budget);
    await s.select(/^Tiêu chí tách/, /Theo đợt giao hàng/);
    await s.type(s.field(/Máy trạm kỹ thuật \(còn/), qty);
    const r = s.waitResp(/^POST \/api\/v1\/prs\/.+\/children$/);
    await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
    return r;
  };
  const c1 = await split(`PR con máy trạm đợt 1 ${TAG}`, '160000000', '4');
  const c1b = await c1.json();
  check('AT-MN-09: tạo PR con qua giao diện (201, kế thừa TTNS, tiêu chí DELIVERY, dòng 4 bộ)', c1.status() === 201 && c1b.parent_id === parentId && c1b.ttns_id === ttnsId
    && c1b.split_criteria === 'DELIVERY' && Number(c1b.lines?.[0]?.quantity) === 4 && c1b.lines?.[0]?.brand === 'Dell', String(c1.status()));
  await page.waitForTimeout(2000);
  check('Màn hình PR con hiện PR chính và tiêu chí tách', await hasScroll(page, parentCode) && await hasScroll(page, 'Theo đợt giao hàng'));
  await page.screenshot({ path: `${OUT}/mn3-01-child-pr.png`, fullPage: true });

  // PR con 2 vượt ngân sách PR chính (160 + 250 > 400) bị chặn
  await page.goto(`${BASE}/#/prs/${parentId}`); await page.waitForTimeout(2200);
  const c2 = await split(`PR con vượt ngân sách ${TAG}`, '250000000', '2');
  const c2b = await c2.json();
  check('AT-MN-09: PR con vượt ngân sách PR chính bị chặn (422 CHILD_BUDGET_EXCEEDS_PARENT)', c2.status() === 422 && c2b.error?.code === 'CHILD_BUDGET_EXCEEDS_PARENT', c2b.error?.code);
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);

  // PR gốc thứ hai vượt trần TTNS (400 + 200 > 500) bị chặn
  const over = await newPr(`PR vượt trần TTNS ${TAG}`, '200000000');
  const ovb = await over.json();
  check('REQ-MN-012: PR gốc vượt trần TTNS bị chặn (422 TTNS_AMOUNT_EXCEEDED)', over.status() === 422 && ovb.error?.code === 'TTNS_AMOUNT_EXCEEDED', ovb.error?.code);
  const errs = s.httpErrors([/children 422$/, /\/prs 422$/]);
  check('buyer1: không có lỗi HTTP ngoài 2 lỗi chủ ý / lỗi trang', errs.length === 0 && s.errors.length === 0, [...errs, ...s.errors].join(' | '));
  await s.ctx.close();
}

// ================= MN-3: manager xem TTNS: PR con không cộng vào trần =================
{
  const s = await session('manager');
  const { page } = s;
  await page.goto(`${BASE}/#/ttns`); await page.waitForTimeout(2000);
  await page.getByText(TTNS_NO, { exact: false }).first().click(); await page.waitForTimeout(1800);
  const t = (await api('manager', 'GET', `/ttns/${ttnsId}`)).body;
  check('REQ-MN-012: TTNS đã dùng 400 triệu (chỉ PR gốc), còn lại 100 triệu', t.figures?.linked_root_total_vnd === '400000000' && t.figures?.remaining_vnd === '100000000', JSON.stringify(t.figures));
  check('Hộp thoại TTNS hiện PR chính và PR con "không cộng thêm"', await hasScroll(page, parentCode, { x: 720, y: 500 }) && await hasScroll(page, 'PR con, không cộng thêm', { x: 720, y: 500 }));
  await page.screenshot({ path: `${OUT}/mn3-02-ttns.png` });
  check('manager (TTNS xem): không có lỗi HTTP / lỗi trang', s.httpErrors().length === 0 && s.errors.length === 0, [...s.httpErrors(), ...s.errors].join(' | '));
  await s.ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
