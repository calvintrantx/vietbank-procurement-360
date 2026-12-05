// E2E (Playwright, Chromium) cho Phase MN-5a: Gói mua sắm (Menu 06), REQ-MN-029…034, AT-MN-18 / AT-MN-19.
// Tạo gói dự án qua giao diện, liên kết gói kế hoạch và PR (PR chính + PR con, không cộng trùng), xem số liệu tài chính tự tổng hợp,
// truy xuất PR / TTMS / hợp đồng từ gói, chặn cùng cây PR ở hai gói, Kanban, phạm vi (đơn vị yêu cầu không thấy số liệu, chuyên viên khác 404).
// Chạy (cần API + web build, xem HANDOVER.md "Lệnh môi trường cục bộ"):
//   cd backend && npx tsx ../e2e/packages-mn5a.mjs
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:8098';
const API = process.env.API_URL ?? 'http://localhost:8099/api/v1';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const OUT = process.env.SHOT_DIR ?? new URL('../docs/screenshots/menu-e2e', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const TAG = Date.now().toString(36).toUpperCase();
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };

// ---- API trực tiếp (chỉ để chuẩn bị dữ liệu / đối chiếu, không thay cho thao tác giao diện) ----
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
  const field = (label) => page.getByRole('textbox', { name: label });
  const select = async (label, option) => {
    await page.getByRole('button', { name: label }).first().click(); await page.waitForTimeout(600);
    await page.getByRole('menuitem', { name: option }).first().click(); await page.waitForTimeout(500);
  };
  const button = async (name) => { await page.getByRole('button', { name, exact: false }).first().click(); await page.waitForTimeout(900); };
  const waitResp = (re, timeout = 20000) => page.waitForResponse((r) => re.test(`${r.request().method()} ${new URL(r.url()).pathname}`), { timeout });
  return { ctx, page, log, errors, type, field, select, button, waitResp };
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
async function hasScroll(page, t, steps = 10) {
  if (await has(page, t, 2500)) return true;
  await page.mouse.move(860, 600);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, 500); await page.waitForTimeout(400);
    if (await has(page, t, 800)) return true;
  }
  return false;
}
const vnd = (s) => BigInt(s).toLocaleString('de-DE');
function noErrors(s, who, allowed = []) {
  const bad = s.log.filter((l) => /\s[45]\d\d$/.test(l) && !allowed.some((a) => a.test(l)));
  check(`${who}: không có lỗi HTTP ngoài lỗi chủ ý / lỗi trang`, bad.length === 0 && s.errors.length === 0, [...bad, ...s.errors].join(' | '));
}

// ---- Dữ liệu nguồn: PR chính + PR con (buyer1), gói kế hoạch đã duyệt chưa thuộc gói nào, PR demo đã có TTMS / hợp đồng ----
const mkPr = await api('buyer1', 'POST', '/prs', { title: `PR gói E2E ${TAG}`, pr_type: 'it', expense_type: 'CAPEX', budget_amount: '600000000', currency: 'VND' });
const root = mkPr.body;
const withLine = await api('buyer1', 'POST', `/prs/${root.id}/lines`, { item_name: 'Máy chủ ứng dụng', uom: 'bộ', quantity: '6', est_unit_price: '100000000' });
const ch = await api('buyer1', 'POST', `/prs/${root.id}/children`, { title: `PR con gói E2E ${TAG}`, budget_amount: '200000000', split_criteria: 'DELIVERY', lines: [{ source_line_id: withLine.body.lines[0].id, quantity: '2' }] });
const child = ch.body;
check('Chuẩn bị: PR chính và PR con (API)', mkPr.status === 201 && ch.status === 201, `${root.code} / ${child.code}`);
const linked = new Set((await Promise.all(((await api('manager', 'GET', '/procurement-packages?page_size=200')).body.items).map((g) => api('manager', 'GET', `/procurement-packages/${g.id}`))))
  .flatMap((d) => [...d.body.plans.items.map((p) => p.id), ...d.body.prs.items.map((p) => p.id)]));
const plans = (await api('manager', 'GET', '/plans?status=APPROVED&page_size=200')).body.items.filter((p) => !linked.has(p.id));
const plan = plans[0];
const demoPrs = (await api('manager', 'GET', '/prs?page_size=200')).body.items;
let chainPr = null;
for (const p of demoPrs) {
  if (linked.has(p.id) || p.parent_id) continue;
  const d = (await api('manager', 'GET', `/prs/${p.id}`)).body;
  if ((d.lines ?? []).length && (await api('manager', 'GET', `/ttms?pr_id=${p.id}`)).body?.items?.length) { chainPr = p; break; }
}
check('Chuẩn bị: gói kế hoạch đã duyệt và PR có TTMS / hợp đồng chưa thuộc gói nào', !!plan && !!chainPr, `${plan?.code} / ${chainPr?.code}`);

const NAME = `Hạ tầng trung tâm dữ liệu E2E ${TAG}`;
let pkgId = null;

// ================= manager: tạo gói, liên kết, xem tài chính và truy xuất =================
{
  const s = await session('manager');
  const { page } = s;
  check('Menu 06 Gói mua sắm hiện trên thanh điều hướng', await has(page, 'Gói mua sắm'));
  await page.goto(`${BASE}/#/procurement-packages`); await page.waitForTimeout(2000);
  check('Màn hình Gói mua sắm mở được', await has(page, 'Gói mua sắm tổng hợp các gói kế hoạch'));
  // Gói dự án thiếu dự án / Ban Dự án bị chặn (API trả lỗi, giao diện báo rõ).
  await s.button('Tạo gói mua sắm');
  await s.type(s.field('Tên gói *'), `${NAME} (thiếu Ban Dự án)`);
  await s.select(/Loại hình gói/, 'Dự án');
  const bad = s.waitResp(/^POST \/api\/v1\/procurement-packages$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  const badR = await bad;
  check('Gói dự án thiếu dự án / Ban Dự án bị chặn (422 PROJECT_REQUIRED)', badR.status() === 422 && (await badR.json()).error.code === 'PROJECT_REQUIRED');
  check('Thông báo lỗi tiếng Việt hiện trên giao diện', await has(page, 'Gói dự án cần chọn dự án hoặc nhập Ban Dự án'));
  await page.waitForTimeout(3000);

  await s.button('Tạo gói mua sắm');
  await s.type(s.field('Tên gói *'), NAME);
  await s.select(/Loại hình gói/, 'Dự án');
  await s.type(s.field('Ban Dự án'), 'Ban Dự án Data Center');
  await s.select(/Đơn vị yêu cầu/, /^IT · /);
  await s.select(/PIC gói/, /Hoàng Văn Em/);
  await s.type(s.field('Dự phòng (VND)'), '150000000');
  await s.select(/Mức rủi ro/, 'Cao');
  const cr = s.waitResp(/^POST \/api\/v1\/procurement-packages$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  const crr = await cr; const crb = await crr.json();
  pkgId = crb.id;
  check('AT-MN-18: tạo gói mua sắm dự án qua giao diện (201, mã PKG)', crr.status() === 201 && /^PKG-\d{4}-\d{4}$/.test(crb.code) && crb.nature === 'PROJECT'
    && crb.pic_name === 'Hoàng Văn Em' && crb.contingency_vnd === '150000000', `${crr.status()} ${crb.code}`);
  await page.waitForTimeout(1500);
  check('Mở chi tiết gói sau khi tạo', await has(page, `${crb.code} · ${NAME}`));

  // Liên kết gói kế hoạch
  await s.button('Liên kết gói kế hoạch');
  await s.type(page.getByRole('textbox', { name: /Tìm mã \/ tên/ }).last(), plan.code); await page.keyboard.press('Enter'); await page.waitForTimeout(1200);
  let lr = s.waitResp(/^PUT \/api\/v1\/procurement-packages\/[^/]+\/plans\//);
  await page.getByText(`${plan.code} · `, { exact: false }).first().click();
  check('Liên kết gói kế hoạch qua giao diện (200)', (await lr).status() === 200, plan.code);
  await page.waitForTimeout(1200);
  // Liên kết PR chính, PR con (cùng cây) và PR demo có TTMS / hợp đồng
  for (const p of [root, child, chainPr]) {
    await s.button('Liên kết PR');
    await s.type(page.getByRole('textbox', { name: /Tìm mã \/ tên/ }).last(), p.code); await page.keyboard.press('Enter'); await page.waitForTimeout(1200);
    lr = s.waitResp(/^PUT \/api\/v1\/procurement-packages\/[^/]+\/prs\//);
    await page.getByText(`${p.code} · `, { exact: false }).first().click();
    check(`Liên kết ${p === child ? 'PR con' : p === root ? 'PR chính' : 'PR có TTMS / hợp đồng'} qua giao diện (200)`, (await lr).status() === 200, p.code);
    await page.waitForTimeout(1200);
  }

  // Đối chiếu số liệu: tự tính lại từ API nguồn (PR, TTMS, gói kế hoạch) rồi so với gói.
  const d = (await api('manager', 'GET', `/procurement-packages/${pkgId}`)).body;
  const f = d.financials;
  const chainDetail = (await api('manager', 'GET', `/prs/${chainPr.id}`)).body;
  const expectAllocated = BigInt(root.budget_amount_vnd ?? '600000000') + BigInt(chainDetail.budget_amount_vnd);
  check('AT-MN-18 / REQ-MN-034: ngân sách duyệt = gói kế hoạch; đã phân bổ = PR chính + PR khác, PR con không cộng thêm',
    f.approved_budget_vnd === String(plan.approved_amount_vnd) && f.allocated_vnd === String(expectAllocated) && f.pr_count === 3 && f.pr_counted === 2,
    JSON.stringify({ approved: f.approved_budget_vnd, allocated: f.allocated_vnd, counted: f.pr_counted }));
  check('Giá trị TTMS / hợp đồng / thanh toán lấy từ hồ sơ nguồn, còn lại = duyệt - TTMS', BigInt(f.committed_vnd) > 0n
    && BigInt(f.remaining_vnd) === BigInt(f.approved_budget_vnd) - BigInt(f.committed_vnd), JSON.stringify(f));
  // Màn hình chi tiết đã cập nhật tại chỗ từ phản hồi của lần liên kết cuối (không cần tải lại).
  check('Tab Tổng quan hiện giá trị mua sắm và ghi chú không cộng trùng', await has(page, vnd(f.committed_vnd)) && await hasScroll(page, 'PR liên kết: 3, được tính: 2'));
  await page.screenshot({ path: `${OUT}/mn5-02-package-overview.png` });

  await page.getByRole('tab', { name: 'TTNS / PR' }).click(); await page.waitForTimeout(1200);
  check('AT-MN-19: tab TTNS / PR hiện PR chính, PR con (không cộng thêm) và PR khác', await has(page, root.code) && await has(page, child.code)
    && await has(page, 'Không cộng thêm') && await has(page, chainPr.code));
  await page.screenshot({ path: `${OUT}/mn5-03-package-prs.png` });
  await page.getByRole('tab', { name: 'TTMS / PO' }).click(); await page.waitForTimeout(1200);
  const ttmsCode = d.ttms.items[0]?.code;
  check('AT-MN-19: truy xuất TTMS / PO từ gói', !!ttmsCode && await has(page, ttmsCode), ttmsCode);
  await page.getByRole('tab', { name: 'Hợp đồng & thanh toán' }).click(); await page.waitForTimeout(1200);
  const ctCode = d.contracts.items[0]?.code;
  check('AT-MN-19: truy xuất hợp đồng / lịch thanh toán từ gói', !ctCode || await has(page, ctCode), ctCode ?? '(PR chưa có hợp đồng)');
  await page.getByRole('tab', { name: 'Hàng hoá & dịch vụ' }).click(); await page.waitForTimeout(1200);
  check('Tab Hàng hoá & dịch vụ hiện dòng hàng của PR trong gói', await has(page, 'Máy chủ ứng dụng'));
  await page.getByRole('tab', { name: 'Lịch sử' }).click(); await page.waitForTimeout(1200);
  check('Tab Lịch sử ghi nhận tạo gói và liên kết', await has(page, 'package.created') && await has(page, 'package.pr_linked'));

  // Sửa trạng thái gói
  await s.button('Sửa gói');
  await s.select(/^Trạng thái/, 'Đang triển khai');
  const pr2 = s.waitResp(/^PATCH \/api\/v1\/procurement-packages\//);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  const pr2r = await pr2;
  check('Sửa gói qua giao diện (PATCH 200, Đang triển khai)', pr2r.status() === 200 && (await pr2r.json()).status === 'IN_PROGRESS');
  await page.waitForTimeout(1200);

  // Gói thứ hai: không đưa được PR con của PR chính đang ở gói thứ nhất (chống cộng trùng giữa các gói).
  const other = (await api('manager', 'POST', '/procurement-packages', { name: `Gói thứ hai E2E ${TAG}` })).body;
  await page.goto(`${BASE}/#/procurement-packages/${other.id}`); await page.waitForTimeout(2500);
  await s.button('Liên kết PR');
  await s.type(page.getByRole('textbox', { name: /Tìm mã \/ tên/ }).last(), child.code); await page.keyboard.press('Enter'); await page.waitForTimeout(1200);
  lr = s.waitResp(/^PUT \/api\/v1\/procurement-packages\/[^/]+\/prs\//);
  await page.getByText(`${child.code} · `, { exact: false }).first().click();
  const clash = await lr;
  check('PR con thuộc cây PR đã ở gói khác bị chặn (422 PR_TREE_IN_OTHER_PACKAGE)', clash.status() === 422 && (await clash.json()).error.code === 'PR_TREE_IN_OTHER_PACKAGE');
  check('Thông báo chặn cộng trùng hiện trên giao diện', await has(page, 'đã thuộc gói mua sắm khác'));
  await page.waitForTimeout(2500);

  // Submenu "Gói mua sắm dự án" + Kanban
  await page.goto(`${BASE}/#/procurement-packages?nature=PROJECT`); await page.waitForTimeout(2500);
  check('REQ-MN-030: submenu Gói mua sắm dự án lọc đúng', await has(page, 'Gói mua sắm dự án') && await hasScroll(page, NAME)
    && s.log.some((l) => /^GET \/procurement-packages 200$/.test(l)));
  await page.screenshot({ path: `${OUT}/mn5-01-package-list.png` });
  await page.getByRole('button', { name: 'Kanban' }).first().click(); await page.waitForTimeout(1200);
  check('REQ-MN-033: chế độ Kanban theo trạng thái', await has(page, 'Đang triển khai ('));
  await page.screenshot({ path: `${OUT}/mn5-04-package-kanban.png` });
  noErrors(s, 'manager', [/^POST \/procurement-packages 422$/, /^PUT \/procurement-packages\/[^/]+\/prs\/[^/]+ 422$/]);
  await s.ctx.close();
}

// ================= requestor (đơn vị IT): xem gói của đơn vị, không có số liệu tài chính, không sửa =================
{
  const s = await session('requestor');
  const { page } = s;
  await page.goto(`${BASE}/#/procurement-packages/${pkgId}`); await page.waitForTimeout(2500);
  check('Đơn vị yêu cầu xem được gói của đơn vị mình', await has(page, NAME));
  check('Không có quyền tài chính: ẩn số liệu gói', await has(page, 'Bạn không có quyền xem số liệu tài chính của gói này'));
  check('Không có nút Sửa / Liên kết', (await page.getByRole('button', { name: 'Sửa gói' }).count()) === 0 && (await page.getByRole('button', { name: 'Liên kết PR' }).count()) === 0);
  await page.screenshot({ path: `${OUT}/mn5-05-package-requestor.png` });
  noErrors(s, 'requestor');
  await s.ctx.close();
}

// ================= buyer3 (khác tổ, không thuộc gói): 404; legal: không có menu =================
{
  const s = await session('buyer3');
  const { page } = s;
  const r = s.waitResp(/^GET \/api\/v1\/procurement-packages\/[^/]+$/);
  await page.goto(`${BASE}/#/procurement-packages/${pkgId}`);
  check('Chuyên viên ngoài phạm vi nhận 404 (chống IDOR)', (await r).status() === 404);
  check('Giao diện không hiện dữ liệu gói', !(await has(page, NAME, 3000)));
  noErrors(s, 'buyer3', [/^GET \/procurement-packages\/[^/]+ 404$/]);
  await s.ctx.close();
}
{
  const nav = (await api('legal', 'GET', '/navigation')).body.items.find((m) => m.code === 'M06_PACKAGE');
  check('Pháp chế (không có package.read) chỉ thấy Loại gói trong Menu 06', JSON.stringify(nav?.children?.map((c) => c.code)) === '["M06_TYPES"]');
}

await browser.close();
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
