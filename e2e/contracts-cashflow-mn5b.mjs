// E2E (Playwright, Chromium) cho Phase MN-5b: hợp đồng tự gia hạn và hạn báo trước (AT-MN-20, 21), lịch thanh toán theo sự kiện (AT-MN-23),
// xác nhận Đã thanh toán phải có chứng từ (AT-MN-24), dòng tiền kế hoạch / thực tế / dự báo (AT-MN-25, 26),
// tab Mốc tiến độ / Rủi ro của gói và màn hình Tổng quan gói.
// Chạy (cần API + web build, xem HANDOVER.md "Lệnh môi trường cục bộ"; E2E_DATABASE_URL trỏ vào DB mà API đang dùng):
//   cd backend && E2E_DATABASE_URL=postgres://vbp:devpass_local_only@localhost:5432/vbp_e2e npx tsx ../e2e/contracts-cashflow-mn5b.mjs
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
const addMonths = (s, m) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString().slice(0, 10); };
const vnd = (s) => BigInt(s).toLocaleString('de-DE');

// ---- API trực tiếp (chỉ để chuẩn bị dữ liệu / đối chiếu, không thay cho thao tác giao diện) ----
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
  const field = (label) => page.getByRole('textbox', { name: label });
  const select = async (label, option) => {
    await page.getByRole('button', { name: label }).last().click(); await page.waitForTimeout(600);
    await page.getByRole('menuitem', { name: option }).last().click(); await page.waitForTimeout(500);
  };
  const button = async (name) => { await page.getByRole('button', { name, exact: false }).last().click(); await page.waitForTimeout(900); };
  const save = async () => { await page.getByRole('button', { name: 'Lưu', exact: true }).last().click(); };
  const pickToday = async (label) => {
    await page.getByRole('textbox', { name: label }).last().click(); await page.waitForTimeout(900);
    await page.getByRole('button', { name: /^(OK|Đồng ý|Xác nhận)$/ }).last().click(); await page.waitForTimeout(500);
  };
  const waitResp = (re, timeout = 20000) => page.waitForResponse((r) => re.test(`${r.request().method()} ${new URL(r.url()).pathname}`), { timeout });
  return { ctx, page, log, errors, type, field, select, button, save, pickToday, waitResp };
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
function noErrors(s, who, allowed = []) {
  const bad = s.log.filter((l) => /\s[45]\d\d$/.test(l) && !allowed.some((a) => a.test(l)));
  check(`${who}: không có lỗi HTTP ngoài lỗi chủ ý / lỗi trang`, bad.length === 0 && s.errors.length === 0, [...bad, ...s.errors].join(' | '));
}

// ---- Dữ liệu nguồn: một hợp đồng đang hiệu lực, hết hạn sau 40 ngày, chưa có điều khoản gia hạn / đợt thanh toán ----
const db = new pg.Pool({ connectionString: DB });
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const vendor = await one(`SELECT id FROM vendors WHERE status = 'ACTIVE' ORDER BY code LIMIT 1`);
const mgr = await one(`SELECT id FROM users WHERE username = 'manager'`);
const CODE = `HD-5B-${TAG}`;
const EXPIRY = iso(40);
const ct = await one(`INSERT INTO contracts (code, doc_type, contract_no, title, vendor_id, currency, fx_rate_to_vnd, value_before_vat, total_value, total_vnd, status,
    signed_date, effective_date, expiry_date, owner_id, created_by)
  VALUES ($1,'CONTRACT',$1,$2,$3,'VND',1,1000000000,1000000000,1000000000,'ACTIVE',$4,$4,$5,$6,$6) RETURNING id`,
[CODE, `Dịch vụ bảo trì E2E ${TAG}`, vendor.id, iso(-300), EXPIRY, mgr.id]);
check('Chuẩn bị: hợp đồng đang hiệu lực, hết hạn sau 40 ngày (dữ liệu nguồn)', !!ct?.id, CODE);

const openContract = async (s) => {
  const { page } = s;
  await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  await page.goto(`${BASE}/#/contracts`); await page.waitForTimeout(2500);
  await page.getByText(CODE, { exact: false }).first().click(); await page.waitForTimeout(2000);
};

// ================= manager: gia hạn, hạn báo trước, đợt thanh toán theo sự kiện =================
let advanceId = null;
{
  const s = await session('manager');
  const { page } = s;
  await openContract(s);
  check('Chi tiết hợp đồng có mục Gia hạn & hạn báo trước', await has(page, 'Gia hạn & hạn báo trước') && await has(page, 'Tự động gia hạn'));

  // AT-MN-20: khai báo tự gia hạn 12 tháng, tối đa 1 lần, báo trước 30 ngày.
  await s.button('Cập nhật gia hạn');
  await s.select(/^Tự động gia hạn/, 'Có');
  await s.type(s.field('Kỳ gia hạn (tháng)'), '12');
  await s.type(s.field('Số lần gia hạn tối đa'), '1');
  await s.type(s.field('Báo trước gia hạn (ngày)'), '30');
  let w = s.waitResp(/^PATCH \/api\/v1\/contracts\/[^/]+$/);
  await s.save();
  let r = await w; let b = await r.json();
  check('AT-MN-20: lưu điều khoản tự gia hạn qua giao diện (PATCH 200)', r.status() === 200 && b.auto_renewal === true && b.renewal_term_months === 12 && b.max_renewals === 1, `${r.status()}`);
  check('AT-MN-21: hạn báo trước = ngày hết hạn - 30 ngày (còn 10 ngày)', b.renewal_notice_deadline === iso(10) && b.days_to_notice === 10, `${b.renewal_notice_deadline} / ${b.days_to_notice}`);
  await page.waitForTimeout(1200);
  check('Giao diện hiện hạn báo trước và số ngày còn lại', await has(page, `${ddmmyyyy(iso(10))} (còn 10 ngày)`));
  await page.screenshot({ path: `${OUT}/mn5b-01-contract-renewal.png` });

  // AT-MN-21: màn hình Gia hạn & hạn báo trước liệt kê theo hạn báo trước.
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  const lr = s.waitResp(/^GET \/api\/v1\/contracts$/);
  await page.goto(`${BASE}/#/contracts/renewals`);
  const lrr = await lr;
  const q = new URL(lrr.url()).searchParams;
  check('Màn hình Gia hạn lọc theo hạn báo trước (sort=renewal_notice_deadline, ACTIVE, trong 90 ngày)', q.get('sort') === 'renewal_notice_deadline' && q.get('status') === 'ACTIVE' && q.get('notice_within_days') === '90', lrr.url());
  check('Hợp đồng vừa khai báo xuất hiện trên màn hình Gia hạn', await hasScroll(page, CODE));
  await page.screenshot({ path: `${OUT}/mn5b-02-renewals.png` });

  // Gia hạn thủ công cần quyết định RENEW với HĐ không tự gia hạn; HĐ tự gia hạn thì ghi nhận được ngay - kiểm tra luồng có quyết định.
  await page.getByText(CODE, { exact: false }).first().click(); await page.waitForTimeout(2000);
  await s.button('Cập nhật gia hạn');
  await s.select(/^Quyết định gia hạn/, /^Gia hạn$/);
  w = s.waitResp(/^PATCH \/api\/v1\/contracts\/[^/]+$/);
  await s.save();
  r = await w; b = await r.json();
  check('Chốt quyết định Gia hạn qua giao diện', r.status() === 200 && b.renewal_decision === 'RENEW', `${r.status()} ${JSON.stringify(b.error ?? b.renewal_decision)}`);
  await page.waitForTimeout(1000);
  await s.button('Ghi nhận gia hạn');
  await s.type(s.field('Ghi chú lần gia hạn'), `Gia hạn kỳ 2 E2E ${TAG}`);
  w = s.waitResp(/^POST \/api\/v1\/contracts\/[^/]+\/actions$/);
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).last().click();
  r = await w; b = await r.json();
  check('AT-MN-20: ghi nhận gia hạn: hết hạn mới = cũ + 12 tháng, đếm 1/1, lưu lịch sử', r.status() === 200 && b.expiry_date === addMonths(EXPIRY, 12)
    && b.renewal_count === 1 && b.renewals?.length === 1 && b.renewal_decision === null, `${r.status()} ${b.expiry_date}`);
  await page.waitForTimeout(1200);
  check('Giao diện hiện lịch sử gia hạn và ẩn nút gia hạn khi đã đạt số lần tối đa',
    await has(page, `Lần 1: ${ddmmyyyy(EXPIRY)}`) && (await page.getByRole('button', { name: 'Ghi nhận gia hạn' }).count()) === 0);
  await page.screenshot({ path: `${OUT}/mn5b-03-renewal-history.png` });

  // AT-MN-23: đợt thanh toán theo hoá đơn + 15 ngày; chưa có hoá đơn thì "chờ sự kiện".
  await page.getByRole('button', { name: 'Thêm mốc thanh toán' }).last().scrollIntoViewIfNeeded().catch(() => {});
  await s.button('Thêm mốc thanh toán');
  await s.type(s.field('Nội dung mốc *'), 'Thanh toán theo hoá đơn E2E');
  await s.type(s.field('Số tiền (trước VAT) *'), '300000000');
  await s.select(/^Căn cứ ngày đến hạn/, 'Ngày hoá đơn + N ngày');
  await s.type(s.field('Số ngày sau căn cứ (N)'), '15');
  w = s.waitResp(/^POST \/api\/v1\/contracts\/[^/]+\/milestones$/);
  await s.save();
  r = await w; b = await r.json();
  const inv = b.milestones?.find((m) => m.description === 'Thanh toán theo hoá đơn E2E');
  check('AT-MN-23: tạo đợt theo hoá đơn + 15 ngày, chưa có hoá đơn: chờ sự kiện', [200, 201].includes(r.status()) && inv?.due_basis === 'INVOICE' && inv?.due_date === null
    && inv?.derived_status === 'AWAITING_TRIGGER', `${r.status()} ${inv?.derived_status}`);
  await page.waitForTimeout(1200);
  check('Giao diện hiện "chờ sự kiện" cho đợt chưa có hoá đơn', await hasScroll(page, 'chờ sự kiện'));

  // Nhập ngày hoá đơn (hôm nay) qua "Ngày sự kiện": đến hạn = hôm nay + 15.
  await s.button('Ngày sự kiện');
  await s.pickToday('Ngày hoá đơn');
  w = s.waitResp(/^PATCH \/api\/v1\/contracts\/milestones\/[^/]+$/);
  await s.save();
  r = await w;
  const d1 = (await api('manager', 'GET', `/contracts/${ct.id}`)).body.milestones.find((m) => m.id === inv?.id);
  check('AT-MN-23: có ngày hoá đơn thì đến hạn = ngày hoá đơn + 15 ngày', r.status() === 200 && d1?.invoice_date === iso(0) && d1?.due_date === iso(15), `${d1?.invoice_date} › ${d1?.due_date}`);
  await page.waitForTimeout(1200);
  check('Giao diện hiện ngày đến hạn tính từ sự kiện', await hasScroll(page, `Đến hạn: ${ddmmyyyy(iso(15))}`));

  // Đợt tạm ứng ngày cố định (hôm nay) 200tr - dùng cho thanh toán từng phần.
  await s.button('Thêm mốc thanh toán');
  await s.type(s.field('Nội dung mốc *'), 'Tạm ứng E2E');
  await s.select(/^Loại đợt/, 'Tạm ứng');
  await s.type(s.field('Số tiền (trước VAT) *'), '200000000');
  await s.pickToday('Ngày dự kiến');
  w = s.waitResp(/^POST \/api\/v1\/contracts\/[^/]+\/milestones$/);
  await s.save();
  r = await w; b = await r.json();
  const adv = b.milestones?.find((m) => m.description === 'Tạm ứng E2E');
  advanceId = adv?.id;
  check('Tạo đợt tạm ứng ngày cố định qua giao diện', [200, 201].includes(r.status()) && adv?.due_basis === 'FIXED_DATE' && adv?.due_date === iso(0), `${r.status()} ${adv?.due_date}`);
  await page.waitForTimeout(1000);
  await page.screenshot({ path: `${OUT}/mn5b-04-event-schedule.png` });
  noErrors(s, 'manager');
  await s.ctx.close();
}

// Đề nghị thanh toán một phần 120tr đã qua kiểm tra / duyệt, đang ở Tài chính (dữ liệu nguồn của luồng duyệt có sẵn).
const fin = await one(`SELECT id FROM users WHERE username = 'finance'`);
const buyer = await one(`SELECT id FROM users WHERE username = 'buyer1'`);
const PAY = `PMT-5B-${TAG}`;
const pay = advanceId ? await one(`INSERT INTO payments (code, milestone_id, payment_type, status, request_date, amount, currency, fx_rate_to_vnd, amount_vnd, requested_by)
  VALUES ($1,$2,'ADVANCE','SUBMITTED_TO_FINANCE',$3,120000000,'VND',1,120000000,$4) RETURNING id`, [PAY, advanceId, iso(0), buyer.id]) : null;
check('Chuẩn bị: đề nghị thanh toán một phần 120tr đang ở Tài chính', !!pay?.id, PAY);

// ================= finance: không xác nhận Đã thanh toán khi chưa có chứng từ; có chứng từ thì được; dòng tiền =================
{
  const s = await session('finance');
  const { page } = s;
  await openContract(s);
  check('Tài chính thấy đề nghị thanh toán', await hasScroll(page, PAY));
  await s.button('Xác nhận đã trả');
  check('AT-MN-24: chưa có chứng từ thì không cho xác nhận, giao diện yêu cầu tải chứng từ', await has(page, `Chứng từ thanh toán · ${PAY}`) && await has(page, 'Cần tải chứng từ thanh toán'));
  check('Không gửi lệnh mark_paid khi chưa có chứng từ', !s.log.some((l) => /^POST \/contracts\/payments\/[^/]+\/actions/.test(l)));
  await page.screenshot({ path: `${OUT}/mn5b-05-evidence-required.png` });
  await page.getByRole('button', { name: 'Đóng', exact: true }).last().click(); await page.waitForTimeout(600);

  const up = await upload('finance', { entity: 'payment', entity_id: pay.id, doc_kind: 'PAYMENT_EVIDENCE' }, `unc-${TAG}.pdf`, Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'));
  check('Tải chứng từ UNC lên đề nghị (API tài liệu)', up.status === 201, `${up.status} ${JSON.stringify(up.body?.error ?? '')}`);

  await openContract(s);
  await hasScroll(page, PAY);
  await s.button('Xác nhận đã trả');
  await s.type(s.field('Mã tham chiếu thanh toán *'), `UNC-${TAG}`);
  const w = s.waitResp(/^POST \/api\/v1\/contracts\/payments\/[^/]+\/actions$/);
  await s.save();
  const r = await w; const b = await r.json();
  const m = b.milestones?.find((x) => x.id === advanceId);
  check('AT-MN-24: có chứng từ thì xác nhận Đã thanh toán (200), đợt còn lại 80tr (thanh toán từng phần)', r.status() === 200
    && b.payments?.find((p) => p.code === PAY)?.status === 'PAID' && m?.paid_to_date === '120000000.00' && m?.outstanding === '80000000.00', `${r.status()} ${m?.paid_to_date}/${m?.outstanding}`);
  await page.waitForTimeout(1000);

  // AT-MN-25/26: dòng tiền - số trên giao diện khớp đúng phản hồi API, kế hoạch / thực tế / còn phải trả.
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  const cw = s.waitResp(/^GET \/api\/v1\/contracts\/cash-flow$/);
  await page.goto(`${BASE}/#/cash-flow`);
  const cr = await cw; const cf = await cr.json();
  check('Màn hình Lịch thanh toán & dòng tiền mở được (GET 200)', cr.status() === 200 && await has(page, 'Lịch thanh toán & dòng tiền'));
  check('AT-MN-25: tổng kế hoạch / đã trả / còn phải trả hiện đúng số API',
    await has(page, vnd(cf.totals.planned)) && await has(page, vnd(cf.totals.actual)) && await has(page, vnd(cf.totals.outstanding)), JSON.stringify(cf.totals));
  const cur = cf.months.find((x) => x.month === iso(0).slice(0, 7));
  check('AT-MN-26: tháng hiện tại có thực tế >= 120tr và chênh lệch = thực tế - kế hoạch', !!cur && BigInt(cur.actual) >= 120000000n
    && cf.months.every((x) => BigInt(x.variance) === BigInt(x.actual) - BigInt(x.planned)), JSON.stringify(cur));
  check('Đợt của hợp đồng E2E có trong lịch thanh toán', cf.schedule.some((x) => x.contract_code === CODE || x.code === CODE) || await hasScroll(page, CODE));
  await page.screenshot({ path: `${OUT}/mn5b-06-cash-flow.png`, fullPage: true });
  noErrors(s, 'finance');
  await s.ctx.close();
}

// ================= manager: tab Mốc tiến độ / Rủi ro của gói, Tổng quan gói =================
{
  const pkg = (await api('manager', 'POST', '/procurement-packages', { name: `Gói MN-5b E2E ${TAG}` })).body;
  check('Chuẩn bị: gói mua sắm (API)', !!pkg?.id, pkg?.code);
  const s = await session('manager');
  const { page } = s;
  await page.goto(`${BASE}/#/procurement-packages/${pkg.id}`); await page.waitForTimeout(2500);
  const tab = async (name) => { const t = page.getByRole('tab', { name }); await t.scrollIntoViewIfNeeded().catch(() => {}); await t.click(); await page.waitForTimeout(1200); };
  await tab('Mốc tiến độ');
  check('Tab Mốc tiến độ hiện mốc hệ thống từ hồ sơ nguồn', await has(page, 'Mốc từ hồ sơ nguồn (chỉ đọc)'));
  await s.button('Thêm mốc');
  await s.type(s.field('Tên mốc *'), `Chốt phạm vi E2E ${TAG}`);
  await s.pickToday('Ngày kế hoạch *');
  let w = s.waitResp(/^POST \/api\/v1\/procurement-packages\/[^/]+\/milestones$/);
  await s.save();
  let r = await w;
  check('Thêm mốc tiến độ của gói qua giao diện (201)', r.status() === 201);
  await page.waitForTimeout(1200);
  check('Mốc mới hiện trên tab', await hasScroll(page, `Chốt phạm vi E2E ${TAG}`));
  await page.screenshot({ path: `${OUT}/mn5b-07-package-milestones.png` });

  await tab('Rủi ro');
  await s.button('Thêm rủi ro');
  await s.type(s.field('Rủi ro *'), `Chậm giao thiết bị E2E ${TAG}`);
  await s.select(/^Khả năng/, '4');
  await s.select(/^Tác động/, '4');
  w = s.waitResp(/^POST \/api\/v1\/procurement-packages\/[^/]+\/risks$/);
  await s.save();
  r = await w; const rb = await r.json();
  const risk = rb.risks?.items?.find((x) => x.title === `Chậm giao thiết bị E2E ${TAG}`);
  check('Thêm rủi ro qua giao diện: điểm 16 = mức nghiêm trọng', r.status() === 201 && risk?.score === 16 && risk?.level === 'CRITICAL', `${r.status()} ${risk?.score} ${risk?.level}`);
  await page.waitForTimeout(1200);
  check('Tóm tắt rủi ro: 1 đang mở, 1 mức cao / nghiêm trọng', await has(page, 'Đang mở: 1 · mức cao / nghiêm trọng: 1'));
  await page.screenshot({ path: `${OUT}/mn5b-08-package-risks.png` });

  await tab('Savings');
  check('Tab Savings hiện được với người có quyền tài chính', await has(page, 'Chưa có RFx đã trao thầu thuộc gói') || await has(page, 'Tiết kiệm đàm phán'));

  const ow = s.waitResp(/^GET \/api\/v1\/procurement-packages\/overview$/);
  await page.goto(`${BASE}/#/package-overview`);
  const orr = await ow; const ov = await orr.json();
  check('Màn hình Tổng quan gói mở được (GET 200)', orr.status() === 200 && await has(page, 'Tổng quan gói mua sắm'));
  check('Tổng số gói và số gói rủi ro cao trên giao diện khớp API', ov.total >= 1 && await has(page, String(ov.total)) && ov.high_risk.some((x) => x.id === pkg.id || x.code === pkg.code), `total=${ov.total}`);
  await page.screenshot({ path: `${OUT}/mn5b-09-package-overview.png`, fullPage: true });
  noErrors(s, 'manager (gói)');
  await s.ctx.close();
}

// ================= requestor: không có quyền xem thanh toán / giá: dòng tiền rỗng =================
{
  const s = await session('requestor');
  const { page } = s;
  const cw = s.waitResp(/^GET \/api\/v1\/contracts\/cash-flow$/);
  await page.goto(`${BASE}/#/cash-flow`);
  const cr = await cw.catch(() => null);
  const cf = cr ? await cr.json() : null;
  check('Đơn vị yêu cầu: dòng tiền không gồm hợp đồng nào (theo quyền thanh toán + giá)', cr?.status() === 200 && cf.contracts === 0 && cf.totals.planned === '0', JSON.stringify(cf?.totals));
  check('Giao diện báo chưa có đợt thanh toán trong phạm vi xem', await has(page, 'Chưa có đợt thanh toán nào trong phạm vi xem.'));
  noErrors(s, 'requestor');
  await s.ctx.close();
}

await browser.close();
await db.end();
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
