// E2E (Playwright, Chromium) cho Phase MN-4a/4b: RFx từ PR và RFx độc lập, NCC đủ điều kiện + mời ngoại lệ, mẫu / nhập báo giá Excel
// (nhiều phiên bản), so sánh, chọn NCC (SoD), Savings theo chính sách, thư mời PDF, Price Benchmark, duyệt ngành hàng NCC.
// Chạy (cần API + web build, xem HANDOVER.md "Lệnh môi trường cục bộ"):
//   cd backend && BASE_URL=http://localhost:8098 API_URL=http://localhost:8099/api/v1 SHOT_DIR=/tmp/shots npx tsx ../e2e/sourcing-mn4.mjs
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { readXlsx, writeXlsx } from '../backend/src/core/xlsx.ts';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:8098';
const API = process.env.API_URL ?? 'http://localhost:8099/api/v1';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const OUT = process.env.SHOT_DIR ?? new URL('../docs/screenshots/menu-e2e', import.meta.url).pathname;
const PR_CODE = process.env.PR_CODE ?? 'PR-2026-0011';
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
    // Menu thả xuống chỉ dựng phần đang hiển thị: DB E2E chạy nhiều lượt có nhiều PR, cuộn trong menu tới khi thấy mục.
    const item = page.getByRole('menuitem', { name: option }).first();
    // Giữ chuột ở một điểm cố định trong menu (lấy lúc vừa mở): mục đầu đã cuộn khỏi màn hình thì toạ độ của nó nằm ngoài menu.
    const box = await page.getByRole('menuitem').first().boundingBox();
    const at = box ? { x: box.x + box.width / 2, y: Math.min(box.y + 200, 800) } : { x: 720, y: 400 };
    for (let i = 0; i < 80 && (await item.count()) === 0; i++) {
      await page.mouse.move(at.x, at.y);
      await page.mouse.wheel(0, 400); await page.waitForTimeout(250);
    }
    await item.click(); await page.waitForTimeout(500);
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
// ListView của Flutter chỉ dựng phần đang hiển thị: cuộn dần vùng nội dung cho tới khi thấy chữ cần tìm.
async function hasScroll(page, t, steps = 10) {
  if (await has(page, t, 2500)) return true;
  await page.mouse.move(860, 600);
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, 500); await page.waitForTimeout(400);
    if (await has(page, t, 800)) return true;
  }
  return false;
}
async function scrollTop(page) { await page.mouse.move(860, 600); for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -800); await page.waitForTimeout(400); }
function fillQuote(tpl, vendorCode, price) {
  const sh = readXlsx(tpl)[0];
  const rows = sh.rows.map((r) => Array.from({ length: Math.max(8, r.length) }, (_, i) => r[i] ?? null));
  for (const r of rows) {
    const k = String(r[0] ?? '');
    if (k === 'vendor_code') r[2] = vendorCode;
    if (k === 'vat_rate') r[2] = 0;
    if (k === 'delivery_days') r[2] = 20;
    if (/^\d+$/.test(k)) r[7] = price;
  }
  return writeXlsx([{ name: 'Quote', rows }]);
}

// ---- Chuẩn bị: NCC mới chưa được duyệt ngành hàng (manager) ----
const nv = await api('manager', 'POST', '/vendors', { name: `NCC E2E chưa duyệt ngành ${TAG}`, vendor_type: 'DISTRIBUTOR' });
check('setup: manager tạo NCC chưa duyệt ngành hàng (201)', nv.status === 201, String(nv.status));
const NV = nv.body;
const vendors = (await api('buyer1', 'GET', '/vendors?status=ACTIVE&page_size=100')).body.items.filter((v) => /^NCC-0000[1-3]$/.test(v.code));
check('setup: 3 NCC demo đã được duyệt ngành gốc', vendors.length === 3);

let rfqId = ''; let rfqCode = '';
// ================= buyer1: tạo RFx từ PR, mời, phát hành, báo giá Excel =================
{
  const s = await session('buyer1');
  const { page } = s;
  // AT-MN-10: RFx từ PR (hạng mục lấy từ dòng PR), kèm giá benchmark nội bộ
  await page.goto(`${BASE}/#/rfqs`); await page.waitForTimeout(1800);
  await s.button('Tạo RFQ/RFP');
  await s.select(/Yêu cầu mua sắm \(PR\)/, new RegExp(PR_CODE));
  await s.type(s.field('Tiêu đề *'), `E2E RFQ máy in ${TAG}`);
  await s.type(s.field('Giá benchmark (nội bộ, chưa VAT)'), '120000000');
  await s.type(s.field('Nguồn giá benchmark'), 'Báo giá tham khảo E2E');
  const created = s.waitResp(/^POST \/api\/v1\/rfqs$/);
  await s.button('Lưu');
  const cr = await created;
  check('AT-MN-10: tạo RFx từ PR qua giao diện (201)', cr.status() === 201, String(cr.status()));
  const crBody = await cr.json(); rfqId = crBody.id; rfqCode = crBody.code;
  await page.waitForTimeout(1800);
  if (!page.url().includes(rfqId)) { await page.goto(`${BASE}/#/rfqs/${rfqId}`); await page.waitForTimeout(2200); }
  check('AT-MN-10: chi tiết RFx mở đúng mã', await has(page, rfqCode), page.url());
  check('AT-MN-10: chi tiết RFx có hạng mục lấy từ PR', await hasScroll(page, 'Máy in đa năng A3'));
  await page.screenshot({ path: `${OUT}/mn4-00-created.png`, fullPage: true });
  await scrollTop(page);
  check('MN-4b: giá benchmark nội bộ hiện trên RFx', await hasScroll(page, 'Giá benchmark (nội bộ, chưa VAT)'));
  await scrollTop(page);

  // AT-MN-12: mời NCC đủ điều kiện; NCC chưa duyệt bị chặn nếu không có lý do, mời ngoại lệ có lý do
  for (const v of vendors) {
    await s.button('Mời nhà cung cấp');
    await s.select(/Nhà cung cấp/, new RegExp(v.code));
    const inv = s.waitResp(/^POST \/api\/v1\/rfqs\/.+\/invitations$/);
    await s.button('Lưu');
    check(`AT-MN-12: mời ${v.code} (đủ điều kiện) -> 201`, (await inv).status() === 201);
    await page.waitForTimeout(800);
  }
  await s.button('Mời nhà cung cấp');
  check('AT-MN-12: hộp thoại mời nêu quy tắc ngành hàng', await has(page, 'Chỉ mời NCC đã được duyệt ngành hàng'));
  await s.select(/Nhà cung cấp/, new RegExp(NV.code));
  let inv = s.waitResp(/^POST \/api\/v1\/rfqs\/.+\/invitations$/);
  await s.button('Lưu');
  const blocked = await inv;
  check('AT-MN-12: mời NCC chưa duyệt không có lý do bị chặn (422 VENDOR_NOT_ELIGIBLE)', blocked.status() === 422 && (await blocked.json()).error.code === 'VENDOR_NOT_ELIGIBLE');
  await page.waitForTimeout(1500);
  await s.button('Mời nhà cung cấp');
  await s.select(/Nhà cung cấp/, new RegExp(NV.code));
  await s.type(s.field('Lý do mời ngoại lệ (nếu NCC chưa được duyệt ngành hàng)'), 'NCC phân phối độc quyền dòng máy in này (E2E)');
  inv = s.waitResp(/^POST \/api\/v1\/rfqs\/.+\/invitations$/);
  await s.button('Lưu');
  check('AT-MN-12: mời ngoại lệ có lý do -> 201', (await inv).status() === 201);
  await page.waitForTimeout(1500);
  check('AT-MN-12: lời mời hiện nhãn "Mời ngoại lệ" + lý do', await has(page, 'Mời ngoại lệ: NCC phân phối độc quyền'));
  await page.screenshot({ path: `${OUT}/mn4-01-invitations.png` });

  const issue = s.waitResp(/^POST \/api\/v1\/rfqs\/.+\/issue$/);
  await s.button('Phát hành');
  check('RFx phát hành (200)', (await issue).status() === 200);
  await page.waitForTimeout(1500);

  // REQ-MN-020: tải mẫu báo giá Excel từ giao diện
  const dl = page.waitForEvent('download', { timeout: 20000 });
  await s.button('Mẫu báo giá Excel');
  const d = await dl;
  const tpl = readFileSync(await d.path());
  const sheet = readXlsx(tpl)[0];
  check('AT-MN-13: tải mẫu báo giá Excel (đúng mã RFx, không có benchmark)', sheet.rows[0][1] === rfqCode && !JSON.stringify(sheet.rows).includes('120000000'), d.suggestedFilename());

  // AT-MN-13: nhập báo giá Excel cho 3 NCC (xem trước › xác nhận), rồi phiên bản điều chỉnh của NCC thứ nhất
  const importFile = async (buf, label) => {
    const fc = page.waitForEvent('filechooser', { timeout: 15000 });
    await s.button('Nhập báo giá Excel');
    const chooser = await fc;
    const preview = s.waitResp(/^POST \/api\/v1\/rfqs\/.+\/quotes\/import$/);
    await chooser.setFiles({ name: `${label}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: buf });
    const p = await preview;
    await page.waitForTimeout(1000);
    if (p.status() !== 200) return { preview: p.status() };
    const pv = await p.json();
    const okDialog = await has(page, 'Kiểm tra file báo giá', 5000);
    const save = s.waitResp(/^POST \/api\/v1\/rfqs\/.+\/quotes\/import$/);
    await s.button('Ghi nhận báo giá');
    const r = await save;
    await page.waitForTimeout(1500);
    return { preview: p.status(), kind: pv.kind, amount: pv.amount_before_vat, okDialog, saved: r.status() };
  };
  const prices = [1100000, 1000000, 1250000];
  for (let i = 0; i < 3; i++) {
    const r = await importFile(fillQuote(tpl, vendors[i].code, prices[i]), `bao-gia-${vendors[i].code}`);
    check(`AT-MN-13: nhập Excel ${vendors[i].code}: xem trước INITIAL rồi ghi (201)`, r.preview === 200 && r.okDialog && r.kind === 'INITIAL' && r.saved === 201, JSON.stringify(r));
  }
  const rev = await importFile(fillQuote(tpl, vendors[0].code, 950000), `bao-gia-${vendors[0].code}-v2`);
  check('AT-MN-13: file thứ hai của cùng NCC -> REVISED (201)', rev.kind === 'REVISED' && rev.saved === 201, JSON.stringify(rev));
  // file lỗi (không điền đơn giá): hiện danh sách lỗi theo ô, không ghi
  const fc = page.waitForEvent('filechooser', { timeout: 15000 });
  await s.button('Nhập báo giá Excel');
  const bad = s.waitResp(/^POST \/api\/v1\/rfqs\/.+\/quotes\/import$/);
  await (await fc).setFiles({ name: 'loi.xlsx', mimeType: 'application/octet-stream', buffer: fillQuote(tpl, vendors[1].code, null) });
  const br = await bad;
  await page.waitForTimeout(1200);
  check('REQ-MN-020: file thiếu đơn giá -> 422 và hộp thoại lỗi theo ô', br.status() === 422 && await has(page, 'chưa ghi nhận') && await has(page, 'Unit price is required'));
  await page.screenshot({ path: `${OUT}/mn4-02-import-errors.png` });
  await s.button('Đóng');

  const hist = (await api('buyer1', 'GET', `/rfqs/${rfqId}/quotes/history`)).body.items.filter((h) => h.vendor_id === vendors[0].id);
  check('AT-MN-13: lịch sử NCC thứ nhất có 2 phiên bản (INITIAL cũ, REVISED hiện hành)', JSON.stringify(hist.map((h) => [h.revision_kind, h.is_current])) === JSON.stringify([['INITIAL', false], ['REVISED', true]]));

  // AT-MN-14: bảng so sánh chỉ dùng phiên bản hiện hành
  await page.goto(`${BASE}/#/rfqs/${rfqId}`); await page.waitForTimeout(2000);
  check('AT-MN-14: bảng so sánh hiện đủ 3 NCC', await has(page, 'So sánh báo giá') && await has(page, vendors[0].code) && await has(page, vendors[2].code));
  check('AT-MN-14: khối đánh giá TCO hiện NCC đề xuất', await has(page, 'Đề xuất'));
  await page.screenshot({ path: `${OUT}/mn4-03-comparison.png`, fullPage: true });

  // Thư mời PDF cho một NCC (mẫu mặc định khi chưa có mẫu Studio)
  const pdfDl = page.waitForEvent('download', { timeout: 20000 });
  await page.getByRole('button', { name: 'Thư mời báo giá (PDF)' }).first().click();
  const pdf = await pdfDl;
  const pdfBuf = readFileSync(await pdf.path());
  check('REQ-MN-019: tải thư mời PDF từ giao diện', pdfBuf.subarray(0, 5).toString() === '%PDF-', pdf.suggestedFilename());

  const close = s.waitResp(/^POST \/api\/v1\/rfqs\/.+\/close$/);
  await s.button('Đóng nhận báo giá');
  check('Đóng nhận báo giá (200)', (await close).status() === 200);
  await page.waitForTimeout(1200);
  check('SoD: người tạo RFx không thấy nút chọn NCC', (await page.getByRole('button', { name: 'Chọn nhà cung cấp' }).count()) === 0);

  // AT-MN-11: RFI / khảo sát độc lập
  await page.goto(`${BASE}/#/rfqs?kind=RFI`); await page.waitForTimeout(1800);
  await s.button('Tạo RFQ/RFP');
  await s.select(/^Loại/, /^RFI$/);
  await s.type(s.field('Tiêu đề *'), `E2E khảo sát thị trường ${TAG}`);
  await s.type(s.field('Hạng mục đầu tiên (RFx độc lập)'), 'Khảo sát giải pháp in ấn tập trung');
  await s.type(s.field('Số lượng'), '1');
  await s.type(s.field('Đơn vị tính'), 'gói');
  const rfi = s.waitResp(/^POST \/api\/v1\/rfqs$/);
  await s.button('Lưu');
  const rfiR = await rfi;
  const rfiBody = await rfiR.json();
  check('AT-MN-11: tạo RFI độc lập qua giao diện (201, mã RFI-, không PR)', rfiR.status() === 201 && /^RFI-/.test(rfiBody.code) && (await api('buyer1', 'GET', `/rfqs/${rfiBody.id}`)).body.pr_id === null, rfiBody.code);
  await page.waitForTimeout(1500);
  check('AT-MN-11: chi tiết RFI ghi "Độc lập" và ghi chú RFI', await has(page, 'Độc lập') && await has(page, 'RFI chỉ để thu thập thông tin'));

  const unexpected = s.log.filter((l) => / (4|5)\d\d$/.test(l) && !/invitations 422$/.test(l) && !/quotes\/import 422$/.test(l));
  check('buyer1: không có lỗi HTTP ngoài 2 lỗi chủ ý / lỗi trang', unexpected.length === 0 && s.errors.length === 0, [...unexpected, ...s.errors].join(' | '));
  await s.ctx.close();
}

// ================= director: chọn NCC đề xuất, Savings theo chính sách =================
{
  const s = await session('director');
  const { page } = s;
  await page.goto(`${BASE}/#/rfqs/${rfqId}`); await page.waitForTimeout(2200);
  await s.button('Chọn nhà cung cấp');
  const aw = s.waitResp(/^POST \/api\/v1\/rfqs\/.+\/award$/);
  await s.button('Lưu');
  const awr = await aw;
  check('Chọn NCC đề xuất (TCO thấp nhất, đủ 3 báo giá, không cần lý do) -> 200', awr.status() === 200, String(awr.status()));
  await page.waitForTimeout(2000);
  const sv = (await api('director', 'GET', `/rfqs/${rfqId}/savings`)).body;
  // ban đầu: 1.100.000 / 1.000.000 / 1.250.000 x 5 cái; giá chốt NCC thứ nhất 950.000 x 5
  check('AT-MN-32: savings tách negotiated / avoidance, mốc bình quân, chờ Tài chính',
    sv.negotiated_savings === '750000.00' && sv.cost_avoidance === '833333.33' && sv.cost_avoidance_basis_used === 'AVERAGE_INITIAL' && sv.cost_avoidance_finance_confirmed === false,
    JSON.stringify({ n: sv.negotiated_savings, a: sv.cost_avoidance, b: sv.cost_avoidance_basis_used }));
  check('AT-MN-32: khối Savings hiện mốc + cờ "chờ Khối Tài chính xác nhận"', await hasScroll(page, 'Bình quân báo giá ban đầu') && await hasScroll(page, 'chờ Khối Tài chính xác nhận'));
  await page.screenshot({ path: `${OUT}/mn4-04-savings.png`, fullPage: true });
  await page.goto(`${BASE}/#/savings`); await page.waitForTimeout(2000);
  check('Màn hình Savings hiện RFx và chính sách đang hiệu lực', await has(page, rfqCode) && await has(page, 'Chính sách: DEFAULT'));
  const unexpected = s.log.filter((l) => / (4|5)\d\d$/.test(l));
  check('director: không có lỗi HTTP / lỗi trang', unexpected.length === 0 && s.errors.length === 0, [...unexpected, ...s.errors].join(' | '));
  await s.ctx.close();
}

// ================= buyer1: Price Benchmark =================
{
  const s = await session('buyer1');
  const { page } = s;
  await page.goto(`${BASE}/#/benchmark`); await page.waitForTimeout(1800);
  check('Menu Price Benchmark mở được', await has(page, 'Price Benchmark'));
  // Nút semantics của ô nhập trải rộng sang hai chip chế độ (Flutter web): bấm vào phần đầu ô.
  await page.getByRole('textbox', { name: /Từ khoá/ }).click({ position: { x: 40, y: 12 } }); await page.waitForTimeout(250);
  await page.keyboard.type('Máy in đa năng', { delay: 8 }); await page.waitForTimeout(150);
  const bm = s.waitResp(/^GET \/api\/v1\/rfqs\/benchmark$/);
  await s.button('Tra cứu');
  const bmr = await bm;
  const bmb = await bmr.json();
  check('REQ-MN-021: tra cứu benchmark trả đơn giá trúng 950.000 của RFx vừa chọn', bmr.status() === 200 && bmb.items.some((x) => x.rfq_code === rfqCode && x.unit_price === '950000.00'));
  await page.waitForTimeout(1200);
  check('Màn hình benchmark hiện dòng của RFx', await has(page, rfqCode));
  await page.screenshot({ path: `${OUT}/mn4-05-benchmark.png` });
  check('buyer1 (benchmark): không có lỗi HTTP / lỗi trang', s.log.every((l) => !/ (4|5)\d\d$/.test(l)) && s.errors.length === 0, s.log.filter((l) => / (4|5)\d\d$/.test(l)).join(' | '));
  await s.ctx.close();
}

// ================= manager: duyệt ngành hàng cho NCC mới trong hộp thoại NCC =================
{
  const s = await session('manager');
  const { page } = s;
  await page.goto(`${BASE}/#/vendors`); await page.waitForTimeout(1800);
  await s.type(page.getByRole('textbox', { name: /Tìm/ }).last(), NV.code);
  await page.keyboard.press('Enter'); await page.waitForTimeout(1500);
  await page.getByText(NV.code, { exact: false }).first().click(); await page.waitForTimeout(1500);
  check('Hộp thoại NCC có mục ngành hàng (chưa có)', await has(page, 'Ngành hàng được duyệt') && await has(page, 'chỉ mời được theo diện ngoại lệ'));
  await s.button('Duyệt / tạm ngưng ngành hàng');
  await s.select(/Ngành hàng/, /IT-HW · /);
  const put = s.waitResp(/^PUT \/api\/v1\/vendors\/.+\/categories\/.+$/);
  await page.getByRole('button', { name: 'Lưu', exact: true }).last().click();
  const pr = await put;
  await page.waitForTimeout(1500);
  check('AT-MN-12: manager duyệt ngành hàng IT-HW cho NCC qua giao diện (200)', pr.status() === 200, String(pr.status()));
  check('NCC hiện ngành hàng "Đang hiệu lực"', await has(page, 'Đang hiệu lực'));
  await page.screenshot({ path: `${OUT}/mn4-06-vendor-category.png` });
  check('manager: không có lỗi HTTP / lỗi trang', s.log.every((l) => !/ (4|5)\d\d$/.test(l)) && s.errors.length === 0, s.log.filter((l) => / (4|5)\d\d$/.test(l)).join(' | '));
  await s.ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
