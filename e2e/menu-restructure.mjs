// E2E (Playwright) cho Phase MN-1: menu động 8 menu bắt buộc, submenu, Cấu hình Menu, Cơ cấu tổ chức.
// Chạy: BASE_URL=http://localhost:8098 SHOT_DIR=/tmp/shots node e2e/menu-restructure.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:8088';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const OUT = process.env.SHOT_DIR ?? 'docs/screenshots';
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };

const browser = await chromium.launch();

async function session(user) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const httpErrors = [];
  page.on('response', (r) => { if (r.status() >= 400 && r.url().includes('/api/v1/')) httpErrors.push(`${r.status()} ${r.url()}`); });
  page.on('pageerror', (e) => httpErrors.push(String(e)));
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
  await page.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
  await page.waitForTimeout(500);
  const type = async (loc, v) => { await loc.click(); await page.waitForTimeout(250); await page.keyboard.type(v, { delay: 10 }); await page.waitForTimeout(150); };
  await type(page.getByRole('textbox', { name: 'Tên đăng nhập' }), user);
  await type(page.getByRole('textbox', { name: 'Mật khẩu' }), PASSWORD);
  const nav = page.waitForResponse((r) => r.url().includes('/api/v1/navigation'), { timeout: 20000 });
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  const navResp = await nav;
  await page.waitForTimeout(1500);
  return { ctx, page, httpErrors, navStatus: navResp.status(), navBody: await navResp.json() };
}

const y = async (page, label) => (await page.getByText(label, { exact: true }).first().boundingBox())?.y ?? -1;

// ---- manager: thứ tự menu, submenu PR con ----
{
  const { ctx, page, httpErrors, navStatus, navBody } = await session('manager');
  check('manager: GET /navigation 200', navStatus === 200);
  const codes = navBody.items.map((x) => x.code);
  // Từ MN-5a, Menu 06 (Gói mua sắm) đã AVAILABLE: đủ 8 menu bắt buộc đúng thứ tự.
  check('manager: API trả 8 menu bắt buộc khả dụng đúng thứ tự',
    JSON.stringify(codes.slice(0, 8)) === JSON.stringify(['M01_OVERVIEW', 'M02_BUDGET', 'M03_PR', 'M04_RFX', 'M05_TTMS', 'M06_PACKAGE', 'M07_CONTRACT', 'M08_VENDOR']), codes.slice(0, 8).join(','));
  const labels = ['Tổng quan', 'Ngân sách / Kế hoạch', 'Yêu cầu mua sắm (YCMS) – TTNS/PR', 'Báo giá RFx – RFI/RFP/RFQ', 'Tờ trình mua sắm (TTMS) – PO', 'Gói mua sắm', 'Hợp đồng & Thanh toán', 'Nhà cung cấp'];
  const ys = [];
  for (const l of labels) ys.push(await y(page, l));
  check('manager: sidebar hiển thị đúng thứ tự từ trên xuống', ys.every((v, i) => v > 0 && (i === 0 || v > ys[i - 1])), ys.map(Math.round).join(','));
  await page.getByText('Yêu cầu mua sắm (YCMS) – TTNS/PR', { exact: true }).first().click();
  await page.waitForTimeout(1200);
  const prReq = page.waitForResponse((r) => r.url().includes('/api/v1/prs') && r.url().includes('children_only=true'), { timeout: 15000 });
  await page.getByText('Danh sách PR con', { exact: true }).first().click();
  const pr = await prReq;
  await page.waitForTimeout(1200);
  check('manager: submenu "Danh sách PR con" gọi /prs?children_only=true (200)', pr.status() === 200);
  const items = (await pr.json()).items;
  check('manager: mọi dòng trả về là PR con', items.length > 0 && items.every((x) => x.parent_id), `${items.length} dòng`);
  await page.screenshot({ path: `${OUT}/10-menu-manager-child-prs.png` });
  check('manager: không có lỗi HTTP >= 400 / lỗi trang', httpErrors.length === 0, httpErrors.join(' | '));
  await ctx.close();
}

// ---- admin: chỉ có nhóm Quản trị (không có menu nghiệp vụ), Cấu hình Menu, Cơ cấu tổ chức ----
{
  const { ctx, page, httpErrors, navBody } = await session('admin');
  const codes = navBody.items.map((x) => x.code);
  check('admin: không thấy menu nghiệp vụ PR / Hợp đồng', !codes.includes('M03_PR') && !codes.includes('M07_CONTRACT'), codes.join(','));
  // Trang chủ của admin là /users nên nhóm Quản trị đã mở sẵn; chỉ bấm mở khi submenu chưa hiện.
  if (!(await page.getByText('Cấu hình Menu', { exact: true }).count())) {
    await page.getByText('Quản trị hệ thống', { exact: true }).first().click();
    await page.waitForTimeout(800);
  }
  const cfgReq = page.waitForResponse((r) => r.url().includes('/api/v1/navigation/config'), { timeout: 15000 });
  await page.getByText('Cấu hình Menu', { exact: true }).first().click();
  const cfg = await cfgReq;
  check('admin: mở Cấu hình Menu (200)', cfg.status() === 200);
  const cfgItems = (await cfg.json()).items;
  check('admin: cấu hình có đúng 8 menu khoá', cfgItems.filter((x) => x.is_locked).length === 8);
  await page.waitForTimeout(1500);
  // Danh sách dựng lười (chỉ mục trong khung nhìn); Flutter gộp nhãn vào aria-label của dòng.
  const shown = await page.evaluate(() => [...document.querySelectorAll('flt-semantics-host *')]
    .some((e) => (e.textContent ?? '').includes('Bắt buộc') || (e.getAttribute('aria-label') ?? '').includes('Bắt buộc')));
  check('admin: nhãn "Bắt buộc" hiển thị trên màn hình', shown);
  await page.screenshot({ path: `${OUT}/11-menu-config.png` });
  const orgReq = page.waitForResponse((r) => r.url().includes('/api/v1/org/units'), { timeout: 15000 });
  await page.getByText('Cơ cấu tổ chức', { exact: true }).first().click();
  check('admin: mở Cơ cấu tổ chức (200)', (await orgReq).status() === 200);
  await page.waitForTimeout(1500);
  check('admin: có nút Thêm đơn vị', (await page.getByText('Thêm đơn vị', { exact: true }).count()) > 0);
  await page.screenshot({ path: `${OUT}/12-org-structure.png` });
  check('admin: không có lỗi HTTP >= 400 / lỗi trang', httpErrors.length === 0, httpErrors.join(' | '));
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} PASS`);
process.exit(failed ? 1 : 0);
