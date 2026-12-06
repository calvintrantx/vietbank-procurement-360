// E2E (Playwright, Chromium) cho Phase MN-6: hồ sơ NCC mở rộng, người liên hệ, người ký / uỷ quyền theo thời gian (REQ-MN-041, 042),
// lịch sử quan hệ tự tổng hợp (REQ-MN-043, AT-MN-27), loại NCC cấu hình được, người ký phía NCC trên hợp đồng, kho tài liệu (REQ-MN-037).
// Chạy (cần API + web build, xem HANDOVER.md "Lệnh môi trường cục bộ"; E2E_DATABASE_URL trỏ vào DB mà API đang dùng):
//   cd backend && E2E_DATABASE_URL=postgres://vbp:devpass_local_only@localhost:5432/vbp_e2e npx tsx ../e2e/vendors-documents-mn6.mjs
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
async function upload(user, fields, filename, content) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([content], { type: 'application/pdf' }), filename);
  const r = await fetch(`${API}/documents`, { method: 'POST', headers: { authorization: `Bearer ${await token(user)}` }, body: fd });
  return { status: r.status, body: await r.json().catch(() => null) };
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

// ---- Dữ liệu nguồn: NCC mới (quan hệ từ 2015), một hợp đồng 800 triệu ký hôm nay do Trưởng phòng quản lý, một tài liệu ----
const db = new pg.Pool({ connectionString: DB });
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const VNAME = `Công ty E2E MN6 ${TAG}`;
const vr = await api('proc.admin', 'POST', '/vendors', { name: VNAME, tax_code: String(Date.now()).slice(-10), vendor_type: 'SI', relationship_since: '2015-05-01', address: '12 Lê Lợi, Quận 1, TP.HCM' });
if (vr.status !== 201) throw new Error(`seed vendor: ${vr.status} ${JSON.stringify(vr.body)}`);
const V = vr.body;
const rep = await api('proc.admin', 'POST', `/vendors/${V.id}/signatories`, { full_name: 'Nguyễn Đại Diện', position: 'Tổng Giám đốc', authority_type: 'LEGAL_REPRESENTATIVE', valid_from: '2020-01-01' });
await api('proc.admin', 'POST', `/vendors/${V.id}/signatories`, { full_name: 'Hoàng Hết Hạn', authority_type: 'POWER_OF_ATTORNEY', authorization_no: 'UQ-2021', valid_from: '2021-01-01', valid_to: '2021-12-31' });
const mgr = await one(`SELECT id FROM users WHERE username = 'manager'`);
const CT = await one(
  `INSERT INTO contracts (code, doc_type, contract_no, title, vendor_id, currency, fx_rate_to_vnd, value_before_vat, total_value, total_vnd, status, signed_date, effective_date, expiry_date, owner_id, created_by)
   VALUES ($1,'CONTRACT',$1,'Hợp đồng bảo trì hệ thống E2E MN-6',$2,'VND',1,800000000,800000000,800000000,'ACTIVE',$3,$3,$4,$5,$5) RETURNING id, code`,
  [`HD-6E-${TAG}`, V.id, iso(0), iso(365), mgr.id]);
const DOC = `hop-dong-bao-tri-${TAG}.pdf`;
const up = await upload('manager', { entity: 'contract', entity_id: CT.id, doc_kind: 'CONTRACT_SIGNED' }, DOC, Buffer.from('%PDF-1.4\n%%EOF\n'));
check('Chuẩn bị dữ liệu: NCC, 2 người ký, hợp đồng, tài liệu', rep.status === 201 && up.status === 201, `${rep.status} ${up.status}`);

// ---- 1. Quản trị Mua sắm: hồ sơ NCC, người liên hệ, người ký ----
{
  const s = await session('proc.admin');
  const { page } = s;
  await page.goto(`${BASE}/#/vendors`); await page.waitForTimeout(2500);
  await s.search('Tìm theo mã, tên, MST', V.code);
  await clickText(page, V.name); await page.waitForTimeout(2000);
  check('Hồ sơ NCC hiện loại NCC từ danh mục và địa chỉ', await has(page, 'Tích hợp hệ thống (SI)') && await has(page, '12 Lê Lợi'));
  check('Ngày quan hệ do người dùng nhập hiện riêng', await has(page, '01/05/2015'));
  check('Người ký đang hiệu lực / hết hiệu lực hiển thị theo thời gian', await has(page, 'Nguyễn Đại Diện') && await has(page, 'Đang hiệu lực') && await has(page, 'Hết hiệu lực'));

  // Người liên hệ (đầu mối chính)
  await s.button('Thêm người liên hệ');
  await s.type(s.field('Họ tên'), 'Trần Thị Bán');
  await s.type(s.field('Chức vụ'), 'Giám đốc Kinh doanh');
  await s.type(s.field('Email'), 'ban@e2e-mn6.test');
  await s.select('Đầu mối chính', 'Có');
  let w = s.waitResp(/^POST \/api\/v1\/vendors\/[^/]+\/contacts$/);
  await s.save();
  let r = await w.catch(() => null);
  await page.waitForTimeout(1500);
  check('Thêm người liên hệ chính qua giao diện (201)', r?.status() === 201 && await has(page, 'Trần Thị Bán'));

  // Người ký theo giấy uỷ quyền, hạn mức 500 triệu
  await hasScroll(page, 'Thêm người ký');
  await s.button('Thêm người ký');
  check('Form người ký nhắc quy tắc hiệu lực và hạn mức', await has(page, 'Hợp đồng chỉ gán được người ký còn hiệu lực'));
  await s.type(s.field('Họ tên'), 'Phạm Uỷ Quyền');
  await s.type(s.field('Chức vụ'), 'Phó Giám đốc');
  // Thiếu số giấy uỷ quyền: máy chủ từ chối.
  w = s.waitResp(/^POST \/api\/v1\/vendors\/[^/]+\/signatories$/);
  await s.save();
  r = await w.catch(() => null);
  check('Uỷ quyền thiếu số giấy uỷ quyền bị từ chối (400 AUTHORIZATION_NO_REQUIRED)', r?.status() === 400 && (await r.json()).error?.code === 'AUTHORIZATION_NO_REQUIRED');
  await page.waitForTimeout(1500);
  // MN-6b: lỗi trong chi tiết NCC hiện bằng hộp thoại (snackbar bị lớp phủ che); đóng trước khi thao tác tiếp.
  await s.button('Đóng');
  await s.button('Thêm người ký');
  await s.type(s.field('Họ tên'), 'Phạm Uỷ Quyền');
  await s.type(s.field('Chức vụ'), 'Phó Giám đốc');
  await s.type(s.field('Số giấy uỷ quyền / quyết định'), `UQ-${TAG}`);
  await s.type(s.field('Hạn mức ký (VND)'), '500000000');
  w = s.waitResp(/^POST \/api\/v1\/vendors\/[^/]+\/signatories$/);
  await s.save();
  r = await w.catch(() => null);
  const sigBody = r ? await r.json() : null;
  await page.waitForTimeout(1500);
  check('Thêm người ký uỷ quyền, hạn mức lưu dạng chuỗi tiền', r?.status() === 201 && sigBody.max_amount_vnd === '500000000.00' && sigBody.state === 'EFFECTIVE', JSON.stringify(sigBody?.max_amount_vnd));
  await hasScroll(page, 'Phạm Uỷ Quyền');
  await page.screenshot({ path: `${OUT}/mn6-01-vendor-profile.png` });

  // Sổ người ký (Menu 08 › Người liên hệ & uỷ quyền)
  await page.keyboard.press('Escape'); await page.waitForTimeout(800);
  await page.goto(`${BASE}/#/vendors/contacts`); await page.waitForTimeout(2500);
  await s.search('Tìm theo mã, tên, MST', V.code);
  check('Sổ người ký liệt kê 3 người của NCC với trạng thái', await has(page, 'Phạm Uỷ Quyền') && await has(page, 'Hoàng Hết Hạn') && await has(page, 'Nguyễn Đại Diện'));
  w = s.waitResp(/^GET \/api\/v1\/vendors\/signatories$/);
  await s.select('Trạng thái', /^Hết hiệu lực$/);
  r = await w.catch(() => null);
  const exp = r ? await r.json() : null;
  check('Lọc Hết hiệu lực chỉ còn uỷ quyền 2021', exp?.items?.length === 1 && exp.items[0].full_name === 'Hoàng Hết Hạn', JSON.stringify(exp?.items?.map((x) => x.full_name)));
  await page.screenshot({ path: `${OUT}/mn6-02-signatory-register.png` });
  const nav = await api('proc.admin', 'GET', '/navigation');
  const routes = Object.fromEntries((nav.body?.items ?? []).flatMap((x) => [x, ...(x.children ?? [])]).map((x) => [x.code, x.route]));
  check('Menu 08 mở 3 mục mới (sổ người ký, lịch sử quan hệ, loại NCC)', routes.M08_CONTACTS === '/vendors/contacts' && routes.M08_HISTORY === '/vendors/history' && routes.M08_TYPES === '/vendor-types', JSON.stringify([routes.M08_CONTACTS, routes.M08_HISTORY, routes.M08_TYPES]));
  noErrors(s, 'proc.admin', [/POST \/vendors\/[^/]+\/signatories 400$/]);
  await s.ctx.close();
}

// ---- 2. Quản trị hệ thống: danh mục loại NCC (không đọc hồ sơ NCC) ----
{
  const s = await session('admin');
  const { page } = s;
  await page.goto(`${BASE}/#/vendor-types`); await page.waitForTimeout(2500);
  check('Danh mục loại NCC hiện 6 loại gốc', await has(page, 'Tích hợp hệ thống (SI)') && await has(page, 'Nhà phân phối'));
  await s.button('Thêm loại NCC');
  const code = `FIN${TAG}`.slice(0, 20);
  await s.type(s.field('Mã (A-Z, 0-9, _)'), code.toLowerCase());
  await s.type(s.field('Tên tiếng Việt'), `Công nghệ tài chính ${TAG}`);
  await s.type(s.field('Tên tiếng Anh'), 'Fintech');
  const w = s.waitResp(/^POST \/api\/v1\/vendors\/types$/);
  await s.save();
  const r = await w.catch(() => null);
  await page.waitForTimeout(1500);
  check('Thêm loại NCC: mã tự viết hoa, hiện trong danh mục', r?.status() === 201 && (await r.json()).code === code && await has(page, `Công nghệ tài chính ${TAG}`));
  await page.screenshot({ path: `${OUT}/mn6-03-vendor-types.png` });
  const audit = await one(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'vendor_type.created' AND entity = 'vendor_type' AND entity_id = $1 AND after_data->>'name_en' = 'Fintech'`, [code]);
  check('Thêm loại NCC ghi nhật ký kiểm toán', audit.n === 1);
  const vread = await api('admin', 'GET', `/vendors/${V.id}`);
  check('Quản trị hệ thống không đọc được hồ sơ NCC (403)', vread.status === 403);
  noErrors(s, 'admin');
  await s.ctx.close();
}

// ---- 3. Trưởng phòng: người ký phía NCC trên hợp đồng, lịch sử quan hệ, kho tài liệu ----
{
  const s = await session('manager');
  const { page } = s;
  await page.goto(`${BASE}/#/contracts`); await page.waitForTimeout(2500);
  await clickText(page, CT.code); await page.waitForTimeout(2500);
  check('Hợp đồng hiện dòng Người ký phía NCC (chưa chọn)', await has(page, 'Người ký phía NCC') && await has(page, 'Chưa chọn'));
  await s.button('Chọn người ký phía NCC');
  await page.getByRole('button', { name: 'Người ký phía NCC' }).last().click(); await page.waitForTimeout(600);
  check('Danh sách chọn không gồm người đã hết hiệu lực', !(await has(page, 'Hoàng Hết Hạn', 1500)));
  await page.getByRole('menuitem', { name: /Phạm Uỷ Quyền/ }).last().click(); await page.waitForTimeout(500);
  let w = s.waitResp(/^PATCH \/api\/v1\/contracts\/[^/]+$/);
  await s.save();
  let r = await w.catch(() => null);
  check('Người ký hạn mức 500 triệu cho hợp đồng 800 triệu bị chặn (422 SIGNATORY_LIMIT_EXCEEDED)', r?.status() === 422 && (await r.json()).error?.code === 'SIGNATORY_LIMIT_EXCEEDED');
  check('Lý do hiện ngay trong hộp thoại', await has(page, 'Giá trị hợp đồng vượt hạn mức ký của người ký phía NCC.'));
  await page.screenshot({ path: `${OUT}/mn6-04-signatory-limit.png` });
  await s.button('Đóng');
  await s.button('Chọn người ký phía NCC');
  await s.select('Người ký phía NCC', /Nguyễn Đại Diện/);
  w = s.waitResp(/^PATCH \/api\/v1\/contracts\/[^/]+$/);
  await s.save();
  r = await w.catch(() => null);
  await page.waitForTimeout(1500);
  check('Đại diện theo pháp luật (không giới hạn) được gán (200)', r?.status() === 200 && await has(page, 'Nguyễn Đại Diện · Tổng Giám đốc'));
  const ctRow = await one(`SELECT vendor_signatory_id FROM contracts WHERE id = $1`, [CT.id]);
  check('DB lưu người ký phía NCC trên hợp đồng', ctRow.vendor_signatory_id === rep.body.id);
  await page.screenshot({ path: `${OUT}/mn6-05-contract-signatory.png` });
  await page.keyboard.press('Escape'); await page.waitForTimeout(800);

  // Lịch sử quan hệ Vendor
  await page.goto(`${BASE}/#/vendors/history`); await page.waitForTimeout(2500);
  await s.search('Tìm theo mã, tên, MST', V.code);
  await clickText(page, `${V.code} · ${V.name}`); await page.waitForTimeout(2500);
  check('Lịch sử: ngày giao dịch đầu tiên có bằng chứng = ngày ký hợp đồng', await has(page, 'Giao dịch đầu tiên có bằng chứng') && await has(page, ddmmyyyy(iso(0))));
  check('Lịch sử: ngày quan hệ người dùng nhập 01/05/2015 hiện tách riêng', await has(page, 'Quan hệ từ (người dùng nhập)') && await has(page, '01/05/2015'));
  check('Lịch sử: sự kiện Ký hợp đồng với giá trị', await has(page, `Ký hợp đồng · ${CT.code}`) && await has(page, '800.000.000'));
  await page.screenshot({ path: `${OUT}/mn6-06-relationship-history.png` });
  await page.keyboard.press('Escape'); await page.waitForTimeout(800);

  // Kho tài liệu
  await page.goto(`${BASE}/#/documents`); await page.waitForTimeout(2500);
  w = s.waitResp(/^GET \/api\/v1\/documents\/library$/);
  await s.search('Tìm theo tên file / mã hồ sơ', CT.code);
  r = await w.catch(() => null);
  const lib = r ? await r.json() : null;
  check('Kho tài liệu tìm theo mã hợp đồng ra đúng 1 file, không lộ storage_key', lib?.total === 1 && lib.items[0].filename === DOC && lib.items[0].storage_key === undefined && await has(page, DOC));
  w = s.waitResp(/^GET \/api\/v1\/documents\/[^/]+\/download$/);
  await page.getByRole('button', { name: 'Tải về' }).last().click();
  r = await w.catch(() => null);
  check('Tải về từ kho vẫn đi qua kiểm tra quyền hồ sơ gốc (200)', r?.status() === 200);
  await page.screenshot({ path: `${OUT}/mn6-07-document-library.png` });
  noErrors(s, 'manager', [/PATCH \/contracts\/[^/]+ 422$/]);
  await s.ctx.close();
}

// ---- 4. Chuyên viên khác nhóm: không thấy hợp đồng / tài liệu ngoài phạm vi ----
{
  const s = await session('buyer3');
  const { page } = s;
  await page.goto(`${BASE}/#/documents`); await page.waitForTimeout(2500);
  const w = s.waitResp(/^GET \/api\/v1\/documents\/library$/);
  await s.search('Tìm theo tên file / mã hồ sơ', DOC);
  const r = await w.catch(() => null);
  const lib = r ? await r.json() : null;
  check('Chuyên viên khác: kho tài liệu không có file của hợp đồng ngoài phạm vi', lib?.total === 0 && await has(page, 'Không có tài liệu phù hợp.'));
  const h = await api('buyer3', 'GET', `/vendors/${V.id}/history`);
  check('Chuyên viên khác: lịch sử NCC không gồm hợp đồng ngoài phạm vi', h.status === 200 && h.body.summary.contracts === 0 && h.body.events.length === 0);
  noErrors(s, 'buyer3');
  await s.ctx.close();
}

await browser.close();
await db.end();
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
