// E2E Administration Studio (Playwright, Flutter Web): luồng Maker › Checker › Approver qua giao diện thật.
// Chạy: BASE_URL=http://localhost:8901 node e2e/admin-studio.mjs   (API + DB có dữ liệu demo)
// admin soạn và trình › manager kiểm tra › director phê duyệt; kiểm tra admin không thấy nút phê duyệt; thử công thức.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:8901';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const OUT = process.env.SHOT_DIR ?? 'docs/screenshots';
const CODE = process.env.STUDIO_CODE ?? `E2E_RULE_${Date.now().toString().slice(-6)}`;
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };

const browser = await chromium.launch();

async function session(user) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const api = [];
  page.on('response', (r) => { if (r.url().includes('/api/v1/config')) api.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); });
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
  await page.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
  await page.waitForTimeout(500);
  const typeInto = async (loc, value) => {
    await loc.click(); await page.waitForTimeout(250);
    await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace');
    await page.keyboard.type(value, { delay: 10 }); await page.waitForTimeout(150);
  };
  await page.getByRole('textbox', { name: 'Tên đăng nhập' }).waitFor({ timeout: 20000 });
  await typeInto(page.getByRole('textbox', { name: 'Tên đăng nhập' }), user);
  await typeInto(page.getByRole('textbox', { name: 'Mật khẩu' }), PASSWORD);
  const resp = page.waitForResponse((r) => r.url().includes('/api/v1/auth/login'));
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  const status = (await resp).status();
  await page.waitForTimeout(1500);
  return { ctx, page, errors, api, typeInto, status };
}

async function has(page, t, timeout = 15000) {
  try {
    await page.waitForFunction((needle) => {
      const host = document.querySelector('flt-semantics-host') ?? document.body;
      if ((host.textContent ?? '').includes(needle)) return true;
      return [...host.querySelectorAll('[aria-label]')].some((e) => (e.getAttribute('aria-label') ?? '').includes(needle));
    }, t, { timeout });
    return true;
  } catch { return false; }
}
const click = async (page, name) => { await page.getByRole('button', { name, exact: false }).first().click(); await page.waitForTimeout(700); };
async function openVersion(page, versionNo) {
  await page.goto(`${BASE}/#/studio`); await page.waitForTimeout(1200);
  await page.getByRole('button', { name: new RegExp(CODE) }).first().click(); await page.waitForTimeout(1200);
  await page.getByRole('button', { name: new RegExp(`\\bv${versionNo}\\b`) }).first().click(); await page.waitForTimeout(1200);
}

// 1. Admin (Maker): tạo quy tắc Automation từ mẫu, trình kiểm tra
{
  const s = await session('admin');
  check('admin login', s.status === 200);
  await s.page.goto(`${BASE}/#/studio`); await s.page.waitForTimeout(1500);
  check('Studio opens for admin', await has(s.page, 'Administration Studio'));
  await click(s.page, 'Tạo cấu hình');
  await s.page.getByText('Quy tắc Automation', { exact: true }).click(); await s.page.waitForTimeout(600);
  await s.typeInto(s.page.getByRole('textbox', { name: 'Mã (chữ HOA, số, _) *' }), CODE);
  await s.typeInto(s.page.getByRole('textbox', { name: 'Tên *' }), 'E2E báo Trưởng phòng khi nhận PR');
  await click(s.page, 'Lưu');
  check('Create item via UI -> 201', s.api.some((l) => l.startsWith('POST /api/v1/config/items 201')), s.api.filter((l) => l.startsWith('POST')).join(', '));
  check('Item page shows draft v1', await has(s.page, 'Bản nháp'));
  await s.page.screenshot({ path: `${OUT}/studio-01-item-draft.png` });
  await s.page.getByRole('button', { name: /\bv1\b/ }).first().click(); await s.page.waitForTimeout(1200);
  check('Admin sees no approve button', !(await s.page.getByRole('button', { name: 'Phê duyệt & phát hành' }).count()));
  await click(s.page, 'Kiểm tra');
  check('Validate shows valid', await has(s.page, 'Cấu hình hợp lệ'));
  await click(s.page, 'Trình kiểm tra');
  check('Submit -> 200', s.api.some((l) => /POST \/api\/v1\/config\/versions\/.+\/submit 200/.test(l)));
  check('Status becomes Chờ kiểm tra', await has(s.page, 'Chờ kiểm tra'));
  await s.page.screenshot({ path: `${OUT}/studio-02-submitted.png` });
  check('No page errors (admin)', s.errors.length === 0, s.errors.join(' | '));
  await s.ctx.close();
}

// 2. Manager (Checker): kiểm tra đạt
{
  const s = await session('manager');
  check('manager login', s.status === 200);
  await openVersion(s.page, 1);
  await click(s.page, 'Kiểm tra đạt');
  await s.page.getByRole('button', { name: 'Xác nhận' }).click(); await s.page.waitForTimeout(1200);
  check('Review pass -> 200', s.api.some((l) => /POST \/api\/v1\/config\/versions\/.+\/review 200/.test(l)), s.api.filter((l) => l.includes('review')).join(', '));
  check('Status becomes Chờ phê duyệt', await has(s.page, 'Chờ phê duyệt'));
  check('No page errors (manager)', s.errors.length === 0, s.errors.join(' | '));
  await s.ctx.close();
}

// 3. Director (Approver): phê duyệt, hiệu lực ngay; thử công thức
{
  const s = await session('director');
  check('director login', s.status === 200);
  await openVersion(s.page, 1);
  await click(s.page, 'Phê duyệt & phát hành');
  await s.page.getByRole('button', { name: 'Lưu' }).click(); await s.page.waitForTimeout(1500);
  check('Approve -> 200', s.api.some((l) => /POST \/api\/v1\/config\/versions\/.+\/approve 200/.test(l)), s.api.filter((l) => l.includes('approve')).join(', '));
  check('Status becomes Đã phát hành', await has(s.page, 'Đã phát hành'));
  await s.page.screenshot({ path: `${OUT}/studio-03-published.png` });
  await s.page.goto(`${BASE}/#/studio`); await s.page.waitForTimeout(1200);
  // Danh sách dựng lười: nếu quy tắc nằm dưới khung nhìn thì cuộn tìm; chụp ảnh khi không thấy để chẩn đoán.
  let active = await has(s.page, 'Đang hiệu lực: v1', 8000);
  for (let i = 0; !active && i < 8; i++) {
    await s.page.mouse.move(860, 600); await s.page.mouse.wheel(0, 500); await s.page.waitForTimeout(400);
    active = await has(s.page, 'Đang hiệu lực: v1', 1500);
  }
  if (!active) await s.page.screenshot({ path: `${OUT}/studio-03b-list-missing-active.png` });
  check('List shows active v1', active);
  await s.page.getByRole('tab', { name: 'Thử công thức' }).click(); await s.page.waitForTimeout(1000);
  await click(s.page, 'Tính thử');
  check('Formula evaluates ROUND(3*125000*1.1) = 412500', await has(s.page, '412500'));
  await s.page.screenshot({ path: `${OUT}/studio-04-formula.png` });
  await s.page.getByRole('tab', { name: 'Giám sát Automation' }).click(); await s.page.waitForTimeout(1200);
  check('Automation monitor loads', await has(s.page, 'Sự kiện chờ xử lý'));
  check('No page errors (director)', s.errors.length === 0, s.errors.join(' | '));
  await s.ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
