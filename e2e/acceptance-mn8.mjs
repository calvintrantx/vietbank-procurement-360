// E2E nghiệm thu bổ sung (MN-8): các AT-MN còn thiếu bằng chứng Web.
//   ttms     AT-MN-15 (một TTMS gộp dòng từ nhiều PR), AT-MN-16 (nhiều TTMS từ một PR, phần còn lại), AT-MN-17 (phê duyệt TTMS, bắt buộc bản PDF đã duyệt)
//   org      AT-MN-02 (cơ cấu tổ chức: tạo, thêm đơn vị con, đổi tên / chuyển cấp trên, chặn vòng lặp, ngừng hoạt động có lý do, lịch sử)
//   analysis AT-MN-07 (phân tích ngân sách đa chiều) và AT-MN-30 (drill-down tới hồ sơ nguồn)
//   ai       AT-MN-34 (AI không nhận / không trả số tiền cho người không có quyền tài chính)
//   preview  AT-MN-22 (xem trước PDF hợp đồng đã ký, có watermark và nhật ký)
// Chạy (cần API + web build, xem HANDOVER.md "Lệnh môi trường cục bộ"; E2E_DATABASE_URL trỏ vào DB mà API đang dùng):
//   cd backend && SECTIONS=ttms,org npx tsx ../e2e/acceptance-mn8.mjs     (mặc định chạy tất cả)
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const pg = createRequire(new URL('../backend/package.json', import.meta.url).pathname)('pg');

const BASE = process.env.BASE_URL ?? 'http://localhost:8098';
const API = process.env.API_URL ?? 'http://localhost:8099/api/v1';
const DB = process.env.E2E_DATABASE_URL ?? 'postgres://vbp:devpass_local_only@localhost:5432/vbp_e2e';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const OUT = process.env.SHOT_DIR ?? new URL('../docs/screenshots/menu-e2e', import.meta.url).pathname;
const SECTIONS = (process.env.SECTIONS ?? 'ttms,org,analysis,ai,preview').split(',').map((s) => s.trim());
mkdirSync(OUT, { recursive: true });
const TAG = Date.now().toString(36).toUpperCase();
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };
const iso = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); };
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

// ---- API trực tiếp: chỉ để chuẩn bị dữ liệu và đối chiếu, không thay cho thao tác giao diện ----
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
  return { status: r.status, body: json, headers: r.headers, text };
}
async function upload(user, fields, filename, content) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([content], { type: 'application/pdf' }), filename);
  const r = await fetch(`${API}/documents`, { method: 'POST', headers: { authorization: `Bearer ${await token(user)}` }, body: fd });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const db = new pg.Pool({ connectionString: DB });

const browser = await chromium.launch();
let lastPage = null; // để chụp màn hình khi một mục lỗi script
async function session(user) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
  const page = await ctx.newPage();
  lastPage = page;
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
  const field = (label, exact = false) => page.getByRole('textbox', { name: label, exact });
  /** Chọn trong dropdown; danh sách dài của Flutter dựng lười nên cuộn trong menu tới khi thấy mục. */
  const select = async (label, option) => {
    await page.getByRole('button', { name: label }).first().click(); await page.waitForTimeout(600);
    const item = page.getByRole('menuitem', { name: option }).first();
    for (let i = 0; i < 25 && (await item.count()) === 0; i++) {
      const box = await page.getByRole('menuitem').first().boundingBox();
      if (box) { await page.mouse.move(box.x + box.width / 2, box.y + 10); await page.mouse.wheel(0, 300); }
      await page.waitForTimeout(250);
    }
    await item.click(); await page.waitForTimeout(500);
  };
  const button = async (name, exact = false) => { await page.getByRole('button', { name, exact }).first().click(); await page.waitForTimeout(900); };
  const waitResp = (re, timeout = 20000) => page.waitForResponse((r) => re.test(`${r.request().method()} ${new URL(r.url()).pathname}`), { timeout });
  const go = async (hash) => { await page.goto(`${BASE}/#${hash}`); await page.waitForTimeout(2500); };
  const httpErrors = (allowed = []) => log.filter((l) => / (4|5)\d\d$/.test(l) && !allowed.some((re) => re.test(l)));
  return { ctx, page, log, errors, type, field, select, button, waitResp, go, httpErrors };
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
async function hasScroll(page, t, { x = 860, y = 600, steps = 10 } = {}) {
  if (await has(page, t, 2500)) return true;
  await page.mouse.move(x, y);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, 500); await page.waitForTimeout(400);
    if (await has(page, t, 800)) return true;
  }
  return false;
}

// ============================================================================================
// AT-MN-15 / 16 / 17: TTMS / PO
// ============================================================================================
async function sectionTtms() {
  const cat = (await db.query(`SELECT id FROM categories WHERE code = 'IT-HW'`)).rows[0].id;
  const vend = (await db.query(`SELECT id, code, name FROM vendors WHERE status = 'ACTIVE' ORDER BY code LIMIT 1`)).rows[0];
  const buyerId = (await db.query(`SELECT id FROM users WHERE username = 'buyer1'`)).rows[0].id;
  async function prWithLine(title, budget, qty, price) {
    const r = await api('buyer1', 'POST', '/prs', { title, pr_type: 'it', expense_type: 'CAPEX', category_id: cat, budget_amount: budget, currency: 'VND', deadline: iso(30), pic_id: buyerId });
    if (r.status !== 201) throw new Error(`PR: ${r.status} ${r.text}`);
    const l = await api('buyer1', 'POST', `/prs/${r.body.id}/lines`, { item_name: `Máy trạm ${TAG}`, quantity: qty, est_unit_price: price });
    if (l.status !== 201) throw new Error(`PR line: ${l.status} ${l.text}`);
    return l.body; // PR kèm lines
  }
  // PR A: 10 máy x 10tr (ngân sách 200tr); PR B: 2 máy x 20tr (ngân sách 100tr)
  const prA = await prWithLine(`AT15 PR A ${TAG}`, '200000000', '10', '10000000');
  const prB = await prWithLine(`AT15 PR B ${TAG}`, '100000000', '2', '20000000');

  const s = await session('buyer1');
  const { page } = s;
  /** Thêm một dòng TTMS từ PR (tìm theo mã), giữ số lượng mặc định (phần còn lại) hoặc nhập số lượng. */
  async function addLine(prCode, qty) {
    await s.button('Thêm dòng'); await page.waitForTimeout(800);
    await s.type(s.field('Tìm PR (mã hoặc tên)'), prCode); await page.keyboard.press('Enter'); await page.waitForTimeout(1500);
    await page.getByText(new RegExp(`^${prCode} · `)).first().click().catch(async () => {
      await page.getByRole('button', { name: new RegExp(prCode) }).first().click();
    });
    await page.waitForTimeout(1500);
    await s.select('Nhà cung cấp *', `${vend.code} · ${vend.name}`);
    if (qty) await s.type(s.field('Số lượng'), qty);
    await page.getByRole('button', { name: 'Đồng ý', exact: true }).click(); await page.waitForTimeout(800);
  }

  // ---- AT-MN-15: một TTMS gộp dòng từ hai PR ----
  await s.go('/ttms');
  await s.button('Lập TTMS / PO');
  await s.type(s.field('Tiêu đề *'), `AT15 TTMS gộp ${TAG}`);
  await addLine(prA.code, '6');
  await addLine(prB.code);
  check('AT-MN-15: editor hiện hai dòng từ hai PR khác nhau', await has(page, `${prA.code} · Máy trạm`) && await has(page, `${prB.code} · Máy trạm`));
  await page.screenshot({ path: `${OUT}/acc-01-ttms-multi-pr.png` });
  let resp = s.waitResp(/^POST \/api\/v1\/ttms$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  let r = await resp;
  const t1 = await r.json();
  check('AT-MN-15: lưu TTMS gộp nhiều PR (201)', r.status() === 201, `${r.status()} ${t1.code ?? JSON.stringify(t1)}`);
  const prIds = new Set((t1.lines ?? []).map((l) => l.pr_id ?? l.pr_code));
  check('AT-MN-15: TTMS có 2 dòng thuộc 2 PR, tổng = 6x10tr + 2x20tr + VAT 10% = 110.000.000',
    (t1.lines ?? []).length === 2 && prIds.size === 2 && t1.total_vnd === '110000000', `${(t1.lines ?? []).length} dòng, ${prIds.size} PR, ${t1.total_vnd}`);

  // ---- AT-MN-16: TTMS thứ hai lấy phần còn lại của PR A ----
  // Lưu xong màn hình mở chi tiết TTMS vừa lập: kiểm tra rồi đóng.
  await page.waitForTimeout(1500);
  check('AT-MN-15: sau khi lưu mở chi tiết TTMS, hiện cả hai PR', await has(page, t1.code) && await has(page, prA.code) && await has(page, prB.code));
  await page.screenshot({ path: `${OUT}/acc-01b-ttms-detail.png` });
  await page.getByRole('button', { name: 'Đóng', exact: true }).last().click(); await page.waitForTimeout(800);
  await s.button('Lập TTMS / PO');
  await s.type(s.field('Tiêu đề *'), `AT16 TTMS phần còn lại ${TAG}`);
  await s.button('Thêm dòng'); await page.waitForTimeout(800);
  await s.type(s.field('Tìm PR (mã hoặc tên)'), prA.code); await page.keyboard.press('Enter'); await page.waitForTimeout(1500);
  await page.getByText(new RegExp(`^${prA.code} · `)).first().click();
  await page.waitForTimeout(1500);
  check('AT-MN-16: chọn lại PR A, dòng hàng hiện phần còn lại 4 (10 - 6 đã vào TTMS trước)', await has(page, '(4.000') || await has(page, '(4 ') || await has(page, '(4,'),
    'dropdown dòng hàng');
  // Thử vượt phần còn lại: backend chặn
  await s.select('Nhà cung cấp *', `${vend.code} · ${vend.name}`);
  await s.type(s.field('Số lượng'), '5');
  await page.getByRole('button', { name: 'Đồng ý', exact: true }).click(); await page.waitForTimeout(800);
  resp = s.waitResp(/^POST \/api\/v1\/ttms$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  r = await resp;
  check('AT-MN-16: vượt phần còn lại (5 > 4) bị từ chối, báo lỗi rõ', r.status() === 422 && await has(page, 'vượt phần còn lại'), String(r.status()));
  await page.screenshot({ path: `${OUT}/acc-02-ttms-qty-exceeded.png` });
  // Sửa dòng: xoá rồi thêm lại với 4
  await page.getByRole('button', { name: /Xoá|Xóa/ }).first().click().catch(() => {});
  await page.waitForTimeout(500);
  if (await has(page, `${prA.code} · Máy trạm`, 1500)) {
    // Không có nút xoá có nhãn: đóng editor và lập lại
    await page.getByRole('button', { name: 'Huỷ', exact: true }).click().catch(() => page.getByRole('button', { name: 'Hủy', exact: true }).click());
    await page.waitForTimeout(800);
    await s.button('Lập TTMS / PO');
    await s.type(s.field('Tiêu đề *'), `AT16 TTMS phần còn lại ${TAG}`);
  }
  await addLine(prA.code);
  resp = s.waitResp(/^POST \/api\/v1\/ttms$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  r = await resp;
  const t2 = await r.json();
  check('AT-MN-16: TTMS thứ hai từ cùng PR A với 4 máy còn lại (201)', r.status() === 201 && t2.lines?.[0]?.quantity?.startsWith('4'), `${r.status()} ${t2.code ?? JSON.stringify(t2)}`);
  const ttmsOfA = await api('buyer1', 'GET', `/ttms?q=${encodeURIComponent(TAG)}`);
  check('AT-MN-16: hai TTMS cùng tham chiếu PR A', (ttmsOfA.body?.items ?? []).filter((x) => x.code === t1.code || x.code === t2.code).length === 2);

  // ---- AT-MN-17: gửi duyệt và phê duyệt TTMS (Approval Matrix dải 100–200 triệu: Approver 1 Trưởng phòng › Approver 2 Giám đốc, bắt buộc PDF đã duyệt) ----
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Đóng', exact: true }).last().click(); await page.waitForTimeout(800);
  await page.getByText(t1.code).first().click(); await page.waitForTimeout(1500);
  resp = s.waitResp(/^POST \/api\/v1\/ttms\/[^/]+\/submit$/);
  await page.getByRole('button', { name: 'Gửi duyệt', exact: true }).click();
  r = await resp;
  check('AT-MN-17: người lập gửi duyệt TTMS (200, chờ Trưởng phòng)', r.status() === 200 && (await r.json()).status === 'INTERNAL_REVIEW', String(r.status()));
  await s.ctx.close();

  const lead = await session('manager');
  await lead.go('/ttms');
  await lead.page.getByText(t1.code).first().click(); await lead.page.waitForTimeout(1500);
  await lead.page.getByRole('button', { name: 'Phê duyệt', exact: true }).click(); await lead.page.waitForTimeout(800);
  resp = lead.waitResp(/^POST \/api\/v1\/ttms\/[^/]+\/decision$/);
  await lead.page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  r = await resp;
  check('AT-MN-17: Trưởng phòng (Approver 1) phê duyệt bước 1 (200)', r.status() === 200, String(r.status()));
  await lead.ctx.close();

  const mgr = await session('director');
  await mgr.go('/ttms');
  await mgr.page.getByText(t1.code).first().click(); await mgr.page.waitForTimeout(1500);
  await mgr.page.getByRole('button', { name: 'Phê duyệt', exact: true }).click(); await mgr.page.waitForTimeout(800);
  resp = mgr.waitResp(/^POST \/api\/v1\/ttms\/[^/]+\/decision$/);
  await mgr.page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  r = await resp;
  await mgr.page.waitForTimeout(800);
  check('AT-MN-17: Giám đốc (Approver 2) duyệt bước cuối khi chưa có PDF đã duyệt bị chặn (422) và thấy được lý do',
    r.status() === 422 && await has(mgr.page, 'Cần tải lên bản TTMS đã duyệt'), String(r.status()));
  await mgr.page.screenshot({ path: `${OUT}/acc-03-ttms-final-doc-required.png` });
  await mgr.ctx.close();

  // Người lập tải bản PDF đã duyệt lên qua giao diện
  const b2 = await session('buyer1');
  await b2.go('/ttms');
  await b2.page.getByText(t1.code).first().click(); await b2.page.waitForTimeout(1500);
  const fc = b2.page.waitForEvent('filechooser', { timeout: 15000 });
  await b2.page.getByRole('button', { name: 'Tải lên', exact: true }).first().click();
  await (await fc).setFiles({ name: `ttms-da-duyet-${TAG}.pdf`, mimeType: 'application/pdf', buffer: PDF });
  await b2.page.waitForTimeout(1200);
  await b2.select('Loại tài liệu', 'TTMS đã duyệt (PDF)');
  resp = b2.waitResp(/^POST \/api\/v1\/documents$/);
  await b2.page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  r = await resp;
  check('AT-MN-17: người lập tải bản TTMS đã duyệt (PDF) lên khi đang chờ duyệt (201)', r.status() === 201, String(r.status()));
  await b2.ctx.close();

  // Giám đốc duyệt lại: thành công
  const mgr2 = await session('director');
  await mgr2.go('/ttms');
  await mgr2.page.getByText(t1.code).first().click(); await mgr2.page.waitForTimeout(1500);
  await mgr2.page.getByRole('button', { name: 'Phê duyệt', exact: true }).click(); await mgr2.page.waitForTimeout(800);
  resp = mgr2.waitResp(/^POST \/api\/v1\/ttms\/[^/]+\/decision$/);
  await mgr2.page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  r = await resp;
  const fin = await r.json();
  check('AT-MN-17: Giám đốc phê duyệt bước cuối, TTMS chuyển APPROVED và bị khoá', r.status() === 200 && fin.status === 'APPROVED' && !!fin.locked_at, `${r.status()} ${fin.status}`);
  await mgr2.page.waitForTimeout(800);
  await mgr2.page.screenshot({ path: `${OUT}/acc-04-ttms-approved.png` });
  const steps = (fin.approvals ?? []).map((a) => `${a.required_role_code}:${a.status}`).join(',');
  check('AT-MN-17: lịch sử duyệt hai bước MANAGER › DIRECTOR (Approval Matrix) đều approved', steps === 'MANAGER:approved,DIRECTOR:approved', steps);
  check('AT-MN-15..17: không lỗi trang', mgr2.errors.length === 0, mgr2.errors.join(' | '));
  await mgr2.ctx.close();
}


// ============================================================================================
// AT-MN-02: Cơ cấu tổ chức (Admin)
// ============================================================================================
/** Bấm nút icon (theo tooltip) trên cùng hàng với chữ [rowText]: các hàng dùng chung tooltip nên chọn theo toạ độ dọc. */
async function rowButton(page, rowText, tooltip) {
  // Hàng ListTile gộp semantics: chữ có thể nằm trong textContent hoặc aria-label.
  const find = () => page.evaluate((needle) => {
    const host = document.querySelector('flt-semantics-host') ?? document.body;
    const els = [...host.querySelectorAll('*')].filter((e) => (e.getAttribute('aria-label') ?? '').includes(needle) || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.includes(needle)));
    const r = els.map((e) => e.getBoundingClientRect()).find((x) => x.height > 0 && x.height < 120 && x.top >= 0 && x.bottom <= window.innerHeight);
    return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
  }, rowText);
  // Hàng có thể nằm dưới mép hộp thoại (Flutter vẫn dựng semantics cho phần ngoài màn hình): cuộn tới khi hàng nằm trong khung nhìn.
  let rb = await find();
  for (let i = 0; !rb && i < 16; i++) {
    await page.mouse.move(720, 500); await page.mouse.wheel(0, 300); await page.waitForTimeout(350);
    rb = await find();
  }
  if (!rb) throw new Error(`Không thấy hàng ${rowText}`);
  const btns = page.getByRole('button', { name: tooltip, exact: true });
  const n = await btns.count();
  let best = null; let dist = Infinity;
  for (let i = 0; i < n; i++) {
    const b = await btns.nth(i).boundingBox();
    if (!b) continue;
    const d = Math.abs((b.y + b.height / 2) - (rb.y + rb.height / 2));
    if (d < dist) { dist = d; best = btns.nth(i); }
  }
  if (!best || dist > 40) throw new Error(`Không thấy nút "${tooltip}" trên hàng ${rowText} (lệch ${dist})`);
  await best.click(); await page.waitForTimeout(900);
}

async function sectionOrg() {
  const P = `AT02P${TAG}`.slice(0, 30); const C = `AT02C${TAG}`.slice(0, 30);
  const s = await session('admin');
  const { page } = s;
  await s.go('/org-structure');
  check('AT-MN-02: Admin mở màn hình Cơ cấu tổ chức', await has(page, 'Cơ cấu tổ chức') && await has(page, 'Thêm đơn vị'));

  // 1. Tạo đơn vị cấp cao nhất
  await s.button('Thêm đơn vị', true);
  await s.type(s.field('Mã *'), P);
  await s.type(s.field('Tên tiếng Việt *'), `Khối nghiệm thu ${TAG}`);
  await s.type(s.field('Tên tiếng Anh *'), `Acceptance division ${TAG}`);
  await s.select('Loại đơn vị *', 'Khối');
  await s.type(s.field('Lý do / căn cứ'), 'Quyết định thành lập (nghiệm thu AT-MN-02)');
  let resp = s.waitResp(/^POST \/api\/v1\/org\/units$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  let r = await resp;
  const unitP = await r.json();
  check('AT-MN-02: tạo đơn vị cấp cao nhất (201)', r.status() === 201, `${r.status()} ${unitP.code ?? JSON.stringify(unitP)}`);
  await page.waitForTimeout(1500);

  // 2. Thêm đơn vị trực thuộc từ hàng của đơn vị cha
  check('AT-MN-02: đơn vị mới hiện trong cây', await hasScroll(page, `${P} · `));
  await rowButton(page, `${P} · `, 'Thêm đơn vị trực thuộc');
  await s.type(s.field('Mã *'), C);
  await s.type(s.field('Tên tiếng Việt *'), `Phòng nghiệm thu ${TAG}`);
  await s.type(s.field('Tên tiếng Anh *'), `Acceptance department ${TAG}`);
  await s.select('Loại đơn vị *', 'Phòng');
  resp = s.waitResp(/^POST \/api\/v1\/org\/units$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  r = await resp;
  const unitC = await r.json();
  check('AT-MN-02: thêm đơn vị trực thuộc, cấp trên là đơn vị vừa tạo', r.status() === 201 && unitC.parent_id === unitP.id, `${r.status()} parent=${unitC.parent_id === unitP.id}`);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/acc-05-org-tree.png` });

  // 3. Sửa đơn vị cha: đổi tên; danh sách cấp trên không cho chọn đơn vị con (chặn vòng lặp)
  await hasScroll(page, `${P} · `);
  await rowButton(page, `${P} · `, 'Sửa');
  await page.getByRole('button', { name: 'Đơn vị cấp trên *' }).first().click(); await page.waitForTimeout(600);
  const childOffered = await page.getByRole('menuitem', { name: new RegExp(C) }).count();
  check('AT-MN-02: khi sửa đơn vị cha, danh sách cấp trên không có đơn vị con (không tạo vòng lặp)', childOffered === 0, `${childOffered} mục`);
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  await s.type(s.field('Tên tiếng Việt *'), `Khối nghiệm thu (đổi tên) ${TAG}`);
  await s.type(s.field('Lý do / căn cứ'), 'Quyết định đổi tên khối');
  resp = s.waitResp(/^PATCH \/api\/v1\/org\/units\/[^/]+$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  r = await resp;
  check('AT-MN-02: đổi tên đơn vị (200)', r.status() === 200 && (await r.json()).name_vi.includes('đổi tên'), String(r.status()));
  // API cũng chặn vòng lặp nếu ai đó gửi thẳng
  const curP = ((await api('admin', 'GET', '/org/units?include_inactive=true')).body?.items ?? []).find((u) => u.id === unitP.id);
  const cyc = await api('admin', 'PATCH', `/org/units/${unitP.id}`, { version: curP?.version, parent_id: unitC.id });
  check('AT-MN-02: API từ chối chuyển đơn vị cha vào dưới đơn vị con (ORG_CYCLE)', cyc.status === 400 && cyc.body?.error?.code === 'ORG_CYCLE', `${cyc.status} ${cyc.body?.error?.code ?? ''}`);
  await page.waitForTimeout(1500);

  // 3b. Không ngừng được đơn vị còn đơn vị con đang hoạt động
  await hasScroll(page, `${P} · `);
  await rowButton(page, `${P} · `, 'Ngừng hoạt động');
  await s.type(s.field('Lý do / căn cứ'), 'Thử ngừng khi còn đơn vị con');
  resp = s.waitResp(/^POST \/api\/v1\/org\/units\/[^/]+\/deactivate$/);
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  r = await resp;
  const blockCode = (await r.json())?.error?.code;
  check('AT-MN-02: không ngừng được đơn vị còn đơn vị con đang hoạt động (4xx)', r.status() >= 400 && r.status() < 500, `${r.status()} ${blockCode}`);
  await page.waitForTimeout(1500);

  // 4. Di chuyển đơn vị con lên cấp cao nhất
  await hasScroll(page, `${C} · `);
  await rowButton(page, `${C} · `, 'Sửa');
  await s.select('Đơn vị cấp trên *', '(Cấp cao nhất)');
  await s.type(s.field('Lý do / căn cứ'), 'Điều chuyển trực thuộc Ban điều hành');
  resp = s.waitResp(/^PATCH \/api\/v1\/org\/units\/[^/]+$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  r = await resp;
  check('AT-MN-02: di chuyển đơn vị con sang cấp khác (200, parent = null)', r.status() === 200 && (await r.json()).parent_id === null, String(r.status()));
  await page.waitForTimeout(1500);

  // 5. Ngừng hoạt động có lý do
  await hasScroll(page, `${C} · `);
  await rowButton(page, `${C} · `, 'Ngừng hoạt động');
  await s.type(s.field('Lý do / căn cứ'), 'Sáp nhập theo quyết định tái cơ cấu');
  resp = s.waitResp(/^POST \/api\/v1\/org\/units\/[^/]+\/deactivate$/);
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  r = await resp;
  check('AT-MN-02: ngừng hoạt động đơn vị kèm lý do (200)', r.status() === 200, String(r.status()));
  await page.waitForTimeout(1500);

  // 6. Lịch sử thay đổi của đơn vị con: Tạo mới, Di chuyển, Ngừng
  await page.mouse.move(860, 600); for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -800); await page.waitForTimeout(400);
  const inc = s.waitResp(/^GET \/api\/v1\/org\/units$/).catch(() => null);
  const chip = page.getByRole('checkbox', { name: 'Gồm đơn vị đã ngừng' }).or(page.getByRole('button', { name: 'Gồm đơn vị đã ngừng' })).first();
  await chip.click();
  check('AT-MN-02: bật "Gồm đơn vị đã ngừng" tải lại danh sách', !!(await inc));
  await page.waitForTimeout(1500);
  check('AT-MN-02: đơn vị đã ngừng hiện nhãn "Đã ngừng"', await hasScroll(page, `${C} · `) && await has(page, 'Đã ngừng'));
  await hasScroll(page, `${C} · `);
  await rowButton(page, `${C} · `, 'Lịch sử thay đổi');
  const hist = await has(page, 'Tạo mới') && await has(page, 'Di chuyển') && await has(page, 'Ngừng ·');
  check('AT-MN-02: lịch sử đơn vị có Tạo mới, Di chuyển, Ngừng (kèm ngày hiệu lực)', hist);
  await page.screenshot({ path: `${OUT}/acc-06-org-history.png` });
  const h = await api('admin', 'GET', `/org/units/${unitC.id}/history`);
  const types = (h.body?.items ?? []).map((x) => x.change_type);
  check('AT-MN-02: API lịch sử khớp (CREATE, MOVE, DEACTIVATE)', ['CREATE', 'MOVE', 'DEACTIVATE'].every((t) => types.includes(t)), types.join(','));
  check('AT-MN-02: không lỗi trang / HTTP ngoài dự kiến', s.errors.length === 0 && s.httpErrors([/deactivate 4\d\d$/]).length === 0, [...s.errors, ...s.httpErrors()].join(' | '));
  await s.ctx.close();
}

// ============================================================================================
// AT-MN-07: phân tích ngân sách đa chiều; AT-MN-30: drill-down tới hồ sơ nguồn
// ============================================================================================
async function sectionAnalysis() {
  const YEAR = 2026;
  const s = await session('manager');
  const { page } = s;
  await s.go('/analytics');
  await s.button('Tạo dashboard', true);
  await s.type(s.field('Tên dashboard *').or(s.field('Tên dashboard')).first(), `AT07 Ngân sách đa chiều ${TAG}`);
  let resp = s.waitResp(/^POST \/api\/v1\/analytics\/dashboards$/);
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
  let r = await resp;
  const dash = await r.json();
  check('AT-MN-07: tạo dashboard phân tích (201)', r.status() === 201, String(r.status()));
  await page.waitForTimeout(2500);

  // Biểu đồ bảng tổng hợp chéo: ngân sách duyệt / còn lại theo Đơn vị × CAPEX/OPEX
  await s.button('Sửa dashboard', true);
  await s.button('Thêm biểu đồ', true);
  await s.type(s.field('Tiêu đề (tiếng Việt) *').or(s.field('Tiêu đề (tiếng Việt)')).first(), `Ngân sách theo đơn vị và CAPEX/OPEX ${TAG}`);
  await s.select('Nguồn dữ liệu', 'Kế hoạch ngân sách & mua sắm');
  await s.select('Loại biểu đồ', 'Bảng tổng hợp chéo');
  await page.getByRole('checkbox', { name: 'Ngân sách được duyệt (VND)' }).or(page.getByRole('button', { name: 'Ngân sách được duyệt (VND)' })).first().click(); await page.waitForTimeout(300);
  await page.getByRole('checkbox', { name: 'Ngân sách còn lại (VND)' }).or(page.getByRole('button', { name: 'Ngân sách còn lại (VND)' })).first().click(); await page.waitForTimeout(300);
  await s.select('Nhóm theo', 'Đơn vị');
  await s.select('Nhóm theo (cấp 2)', 'CAPEX / OPEX');
  await page.screenshot({ path: `${OUT}/acc-07-analysis-editor.png` });
  resp = s.waitResp(/^PATCH \/api\/v1\/analytics\/dashboards\/[^/]+$/);
  const data1 = s.waitResp(/^POST \/api\/v1\/analytics\/dashboards\/[^/]+\/data$/).catch(() => null);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  r = await resp;
  check('AT-MN-07: lưu biểu đồ 2 chiều, 2 chỉ số (200)', r.status() === 200, String(r.status()));
  const d1 = await data1;
  const body1 = d1 ? await d1.json().catch(() => null) : null;
  const rows1 = body1?.widgets?.[0]?.result?.rows ?? [];
  const depts = new Set(rows1.map((x) => x.department));
  const kinds = new Set(rows1.map((x) => x.expense_type));
  check('AT-MN-07: dữ liệu nhóm theo hai chiều (nhiều đơn vị × CAPEX/OPEX)', depts.size >= 2 && kinds.size >= 2, `${rows1.length} dòng, ${depts.size} đơn vị, ${[...kinds].join('/')}; mẫu ${JSON.stringify(rows1[0] ?? {})}`);
  await page.waitForTimeout(2500);
  check('AT-MN-07: bảng chéo hiện đơn vị và cột CAPEX / OPEX', await has(page, 'Khối Công nghệ Thông tin') && await has(page, 'CAPEX') && await has(page, 'OPEX'));
  await page.screenshot({ path: `${OUT}/acc-08-analysis-pivot.png` });

  // Lọc theo năm ngân sách
  await page.getByRole('button', { name: 'Thêm bộ lọc', exact: true }).click(); await page.waitForTimeout(800);
  await s.select('Trường', 'Năm ngân sách');
  await s.type(s.field('Giá trị *').or(s.field('Giá trị')).first(), String(YEAR));
  const data2 = s.waitResp(/^POST \/api\/v1\/analytics\/dashboards\/[^/]+\/data$/);
  await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
  r = await data2;
  const req2 = JSON.parse(r.request().postData() ?? '{}');
  check('AT-MN-07: bộ lọc Năm ngân sách áp vào truy vấn', r.status() === 200 && JSON.stringify(req2.filters ?? []).includes(String(YEAR)), JSON.stringify(req2.filters));
  await page.waitForTimeout(2000);

  // Đối chiếu số liệu với API (cùng phạm vi người xem)
  const q = await api('manager', 'POST', '/analytics/query', { dataset: 'plan', measures: ['approved_vnd'], dimensions: [{ key: 'department' }, { key: 'expense_type' }], filters: [{ field: 'fiscal_year', op: 'eq', value: YEAR }] });
  check('AT-MN-07: API phân tích đa chiều trả nhóm Đơn vị × CAPEX/OPEX', q.status === 200 && (q.body?.rows ?? []).length >= 2, `${q.status} ${(q.body?.rows ?? []).length} dòng`);

  // AT-MN-30: drill-down tới hồ sơ gốc rồi mở hồ sơ
  await page.getByRole('button', { name: 'Tuỳ chọn', exact: true }).first().click(); await page.waitForTimeout(600);
  const drill = s.waitResp(/^POST \/api\/v1\/analytics\/drill$/);
  await page.getByRole('menuitem', { name: 'Xem hồ sơ gốc' }).click();
  r = await drill;
  const dr = await r.json();
  check('AT-MN-30: drill-down trả danh sách hạng mục kế hoạch nguồn theo bộ lọc', r.status() === 200 && dr.entity === 'plan' && (dr.items ?? []).length > 0, `${r.status()} ${dr.entity} ${dr.total}`);
  await page.waitForTimeout(1000);
  check('AT-MN-30: hộp thoại Hồ sơ gốc hiện tổng số và mã hạng mục', await has(page, 'Hồ sơ gốc') && await has(page, `${dr.total} hồ sơ`) && await has(page, dr.items[0].code));
  await page.screenshot({ path: `${OUT}/acc-09-drill.png` });
  const target = dr.items[0];
  const open = s.waitResp(new RegExp(`^GET /api/v1/plans/${target.id}$`)).catch(() => null);
  await page.getByRole('button', { name: new RegExp(target.code) }).first().click();
  r = await open;
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/acc-10-drill-source.png` });
  check('AT-MN-30: bấm hồ sơ mở đúng hạng mục kế hoạch nguồn (/plans?open=…)', !!r && r.status() === 200 && page.url().includes(`open=${target.id}`) && await has(page, target.code), page.url());
  await page.screenshot({ path: `${OUT}/acc-10-drill-source.png` });
  check('AT-MN-07/30: không lỗi trang / HTTP', s.errors.length === 0 && s.httpErrors().length === 0, [...s.errors, ...s.httpErrors()].join(' | '));
  await s.ctx.close();
  await api('manager', 'DELETE', `/analytics/dashboards/${dash.id}`);
}

// ============================================================================================
// AT-MN-34: AI Data Governance. "Provider" là máy chủ HTTP cục bộ nói giao thức OpenAI-compatible, trả lời theo kịch bản
// (KHÔNG phải mô hình AI thật) để kiểm tra Gateway: dữ liệu tài chính không gửi cho provider chưa được duyệt cấp CONFIDENTIAL,
// người không có quyền tài chính chỉ thấy số tiền bị che. Cấu hình AI được khôi phục sau khi chạy.
// ============================================================================================
async function sectionAi() {
  const llm = { requests: [], queue: [] };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      llm.requests.push(body);
      const next = llm.queue.shift();
      const r = next ? next(body) : { status: 500, body: { error: 'no scripted reply' } };
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  const text = (content) => ({ body: { choices: [{ finish_reason: 'stop', message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 20 } } });
  const tool = (name, args) => ({ body: { choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 50, completion_tokens: 10 } } });
  const toolMsg = (body) => (body?.messages ?? []).filter((m) => m.role === 'tool').map((m) => m.content).join('\n');

  const before = (await api('admin', 'GET', '/ai/admin/settings')).body.settings;
  const restore = async () => {
    const cur = (await api('admin', 'GET', '/ai/admin/settings')).body.settings;
    await api('admin', 'PUT', '/ai/admin/settings', { version: cur.version, enabled: before.enabled, features: before.features, active_provider_id: before.active_provider_id ?? null, fallback_provider_id: before.fallback_provider_id ?? null });
  };
  try {
    // Provider nội bộ chỉ được duyệt tới dữ liệu INTERNAL (không nhận CONFIDENTIAL như ngân sách), maker-checker admin › director
    const c = await api('admin', 'POST', '/ai/admin/providers', {
      code: `E2E_${TAG}`.slice(0, 40), name: `E2E scripted ${TAG}`, kind: 'openai_compatible', hosting: 'on_premise', endpoint: url, model: 'scripted-test-model', max_data_class: 'INTERNAL',
      security_approval_ref: 'E2E-ONLY', price_input_per_1k: '0.001', price_output_per_1k: '0.002', price_currency: 'USD',
    });
    const sub = await api('admin', 'POST', `/ai/admin/providers/${c.body.id}/submit`, { version: c.body.version });
    const dec = await api('director', 'POST', `/ai/admin/providers/${c.body.id}/decide`, { decision: 'approve', version: sub.body?.version });
    check('AT-MN-34: provider AI phải qua duyệt maker-checker (admin lập, director duyệt)', c.status === 200 && sub.status === 200 && dec.status === 200, `${c.status}/${sub.status}/${dec.status}`);
    const cur = (await api('admin', 'GET', '/ai/admin/settings')).body.settings;
    const put = await api('admin', 'PUT', '/ai/admin/settings', { version: cur.version, enabled: true, features: { ...cur.features, USER_GUIDE: true, DATA_QUERY: true }, active_provider_id: c.body.id, fallback_provider_id: null });
    check('AT-MN-34: bật AI với provider đã duyệt', put.status === 200, String(put.status));

    async function ask(user, question) {
      const s = await session(user);
      const { page } = s;
      await page.getByRole('button', { name: /^Mở AI Copilot/ }).first().click(); await page.waitForTimeout(1000);
      await s.type(page.getByRole('textbox', { name: /Nhập câu hỏi/ }).first(), question);
      const resp = s.waitResp(/^POST \/api\/v1\/ai\/chat$/, 30000);
      await page.getByRole('button', { name: 'Gửi', exact: true }).click();
      const r = await resp;
      const body = await r.json();
      await page.waitForTimeout(1500);
      return { s, page, r, body };
    }
    const direct = await api('manager', 'POST', '/analytics/query', { dataset: 'pr', measures: ['pr_count', 'budget_vnd'] });
    const total = String(direct.body?.rows?.[0]?.budget_vnd ?? '');

    // 1) Trưởng phòng (có quyền tài chính): số liệu hiện cho người dùng nhưng KHÔNG gửi cho provider chưa duyệt CONFIDENTIAL
    let sentToAi = '';
    llm.queue.push(() => tool('query_data', { dataset: 'pr', measures: ['pr_count', 'budget_vnd'] }));
    llm.queue.push((b) => { sentToAi = toolMsg(b); return text('Số liệu ngân sách ở bảng bên dưới [1].'); });
    const m = await ask('manager', 'Tổng ngân sách PR là bao nhiêu?');
    const mc = m.body.message?.cards?.[0];
    check('AT-MN-34: câu hỏi dữ liệu đi qua Gateway, chế độ LLM (200)', m.r.status() === 200 && m.body.mode === 'LLM', `${m.r.status()} ${m.body.mode}`);
    check('AT-MN-34: số tiền KHÔNG gửi cho AI (provider chỉ duyệt INTERNAL): bản tin công cụ ghi withheld', /"withheld":\s*true/.test(sentToAi) && !!total && !sentToAi.includes(total), sentToAi.slice(0, 160));
    check('AT-MN-34: người dùng có quyền vẫn thấy số liệu đúng như Dashboard, thẻ ghi "Không gửi cho AI"',
      mc?.withheld_from_ai === true && mc?.financial === 'FULL' && String(mc?.rows?.[0]?.budget_vnd) === total && await has(m.page, 'Không gửi cho AI'), `${mc?.financial} ${mc?.rows?.[0]?.budget_vnd}`);
    await m.page.screenshot({ path: `${OUT}/acc-11-ai-withheld.png` });
    check('AT-MN-34 (manager): không lỗi trang', m.s.errors.length === 0, m.s.errors.join(' | '));
    await m.s.ctx.close();

    // 2) Người không có quyền xem tài chính (proc.admin): số tiền bị che cả trên thẻ lẫn trong dữ liệu gửi AI
    let sent2 = '';
    llm.queue.push(() => tool('query_data', { dataset: 'pr', measures: ['pr_count', 'budget_vnd'] }));
    llm.queue.push((b) => { sent2 = toolMsg(b); return text('Xem bảng [1].'); });
    const pa = await ask('proc.admin', 'Tổng ngân sách PR?');
    const pc = pa.body.message?.cards?.[0];
    const col = (pc?.columns ?? []).find((x) => x.key === 'budget_vnd');
    check('AT-MN-34: người không có quyền tài chính nhận thẻ financial NONE, cột ngân sách bị che (null)',
      pc?.financial === 'NONE' && col?.masked === true && (pc?.rows ?? []).every((row) => row.budget_vnd === null || row.budget_vnd === undefined), `${pc?.financial} masked=${col?.masked}`);
    check('AT-MN-34: giao diện hiện "•••" thay cho số tiền', await has(pa.page, '•••'));
    check('AT-MN-34: dữ liệu gửi AI không chứa số tiền', !!total && !sent2.includes(total));
    await pa.page.screenshot({ path: `${OUT}/acc-12-ai-masked.png` });
    check('AT-MN-34 (proc.admin): không lỗi trang', pa.s.errors.length === 0, pa.s.errors.join(' | '));
    await pa.s.ctx.close();
  } finally {
    await restore();
    server.close();
  }
}

// ============================================================================================
// AT-MN-22: xem trước PDF hợp đồng đã ký ngay trong ứng dụng (đóng dấu người xem, không cache, ghi nhật ký)
// ============================================================================================
async function sectionPreview() {
  const ct = (await db.query(`SELECT id, code FROM contracts WHERE deleted_at IS NULL AND status = 'ACTIVE' ORDER BY code LIMIT 1`)).rows[0];
  const name = `hop-dong-da-ky-${TAG}.pdf`;
  // Nội dung riêng cho mỗi lượt chạy (tệp trùng nội dung được dùng lại bản đã lưu)
  const SIGNED = Buffer.from(PDF.toString('latin1').replace('%PDF-1.4\n', `%PDF-1.4\n%${TAG}\n`), 'latin1');
  const up = await upload('manager', { entity: 'contract', entity_id: ct.id, doc_kind: 'CONTRACT_SIGNED' }, name, SIGNED);
  check('AT-MN-22: chuẩn bị: tải bản HĐ đã ký (PDF) lên hợp đồng', up.status === 201, `${up.status} ${ct.code}`);
  const docId = up.body.id;
  const audits = async () => (await db.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'document.previewed' AND entity_id = $1`, [docId])).rows[0].n;

  const s = await session('manager');
  const { page } = s;
  await s.go(`/contracts?open=${ct.id}`);
  check('AT-MN-22: mở hợp đồng từ liên kết, thấy tài liệu đã ký', await has(page, ct.code) && await hasScroll(page, name, { x: 720, y: 500, steps: 14 }));
  const btn = page.getByRole('button', { name: 'Xem trước', exact: true }).first();
  check('AT-MN-22: tài liệu PDF có nút "Xem trước"', (await btn.count()) > 0);
  let dl = Promise.resolve(null);
  // Gắn bộ nghe tải ngay khi tab mở để không lỡ sự kiện
  const popupP = page.waitForEvent('popup', { timeout: 15000 }).then((pp) => { dl = pp.waitForEvent('download', { timeout: 15000 }).catch(() => null); return pp; });
  const prev = s.waitResp(/^GET \/api\/v1\/documents\/[^/]+\/preview$/);
  await rowButton(page, name, 'Xem trước');
  const [popup, r] = await Promise.all([popupP, prev]);
  check('AT-MN-22: gọi API xem trước (200, application/pdf, inline, no-store)', r.status() === 200 && r.headers()['content-type'] === 'application/pdf'
    && /^inline;/.test(r.headers()['content-disposition'] ?? '') && r.headers()['cache-control'] === 'no-store', `${r.status()} ${r.headers()['content-disposition']}`);
  // Chromium headless không có trình xem PDF nên chuyển blob PDF thành sự kiện tải; trình duyệt thật hiển thị trong tab.
  await popup.waitForURL(/^blob:/, { timeout: 15000 }).catch(() => {});
  const d = popup.url().startsWith('blob:') ? null : await dl;
  check('AT-MN-22: tab mới nhận PDF từ blob trong bộ nhớ (không gọi URL có token, không lưu sẵn tệp)',
    popup.url().startsWith('blob:') || (!!d && d.url().startsWith('blob:')), `${popup.url()} ${d?.url() ?? ''}`);
  const bytes = await r.body();
  check('AT-MN-22: bản xem trước đã đóng dấu (khác tệp gốc, vẫn là PDF)', !bytes.equals(SIGNED) && bytes.subarray(0, 5).toString() === '%PDF-');
  await page.screenshot({ path: `${OUT}/acc-13-contract-preview.png` });
  const nAud = await audits();
  check('AT-MN-22: mỗi lần xem trước ghi nhật ký document.previewed', nAud === 1, `${nAud} bản ghi`);
  // Người không có quyền với hợp đồng: không xem trước được (404 chống IDOR)
  const deny = await api('requestor', 'GET', `/documents/${docId}/preview`);
  check('AT-MN-22: người ngoài phạm vi hợp đồng không xem trước được (404 / 403)', deny.status === 404 || deny.status === 403, String(deny.status));
  check('AT-MN-22: không lỗi trang / HTTP', s.errors.length === 0 && s.httpErrors().length === 0, [...s.errors, ...s.httpErrors()].join(' | '));
  await s.ctx.close();
}

const SECTION_FNS = { ttms: sectionTtms, org: sectionOrg, analysis: sectionAnalysis, ai: sectionAi, preview: sectionPreview };
for (const name of SECTIONS) {
  const fn = SECTION_FNS[name];
  if (!fn) { console.log(`(bỏ qua mục chưa có: ${name})`); continue; }
  console.log(`\n== ${name} ==`);
  try { await fn(); } catch (e) {
    check(`${name}: chạy hết mục không lỗi script`, false, String(e).slice(0, 300));
    await lastPage?.screenshot({ path: `${OUT}/acc-error-${name}.png` }).catch(() => {});
  }
}
await browser.close();
await db.end();
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
