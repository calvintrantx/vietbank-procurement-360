// E2E smoke test (Playwright) cho bản Web chạy qua Docker Compose.
// Chạy: BASE_URL=http://localhost:8088 node e2e/smoke.mjs
// Lưu ý: API giới hạn 10 lần đăng nhập/phút/IP - chạy lại liên tục có thể nhận 429 (đúng thiết kế).
// Kiểm tra: tải app không lỗi CSP/console, đăng nhập sai/đúng, Dashboard, danh sách PR, chi tiết PR, Kanban, đổi ngôn ngữ, dark mode.
// Tuỳ chọn E2E_PSQL (lệnh psql -c tới DB của stack) để kiểm tra luồng bắt buộc đổi mật khẩu; không đặt thì bỏ qua (SKIP).
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright'); // dùng bản Playwright cài sẵn (NODE_PATH) hoặc npm i -D playwright

const BASE = process.env.BASE_URL ?? 'http://localhost:8088';
// Stack Docker phục vụ API cùng origin (/api/v1); stack dev tách cổng thì đặt API_URL.
const API = process.env.API_URL ?? `${BASE}/api/v1`;
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const OUT = process.env.SHOT_DIR ?? 'docs/screenshots';
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(String(e)));

// Flutter Web dùng 1 ô nhập DOM ẩn dùng chung: fill() trực tiếp đôi khi làm mất giá trị ô trước.
// Cách ổn định: click vào ô, chờ focus, xoá nội dung cũ, rồi gõ phím.
async function typeInto(pg, loc, value) {
  await loc.click();
  await pg.waitForTimeout(250);
  await pg.keyboard.press('ControlOrMeta+a');
  await pg.keyboard.press('Backspace');
  await pg.keyboard.type(value, { delay: 10 });
  await pg.waitForTimeout(150);
}

async function login(pg, user, pw) {
  const u = pg.getByRole('textbox', { name: 'Tên đăng nhập' });
  await u.waitFor({ timeout: 20000 });
  await typeInto(pg, u, user);
  await typeInto(pg, pg.getByRole('textbox', { name: 'Mật khẩu' }), pw);
  const resp = pg.waitForResponse((r) => r.url().includes('/api/v1/auth/login'), { timeout: 15000 });
  await pg.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  return (await resp).status();
}

async function enableSemantics() {
  await page.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
  await page.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
  await page.waitForTimeout(500);
}
const text = (t) => page.getByText(t, { exact: false }).first();
// Flutter Web đưa nội dung vào cây semantics dưới dạng text hoặc aria-label -> kiểm tra cả hai.
async function waitHas(pg, t, timeout = 15000) {
  try {
    await pg.waitForFunction((needle) => {
      const host = document.querySelector('flt-semantics-host') ?? document.body;
      if ((host.textContent ?? '').includes(needle)) return true;
      return [...host.querySelectorAll('[aria-label]')].some((e) => (e.getAttribute('aria-label') ?? '').includes(needle));
    }, t, { timeout });
    return true;
  } catch { return false; }
}

await page.goto(BASE, { waitUntil: 'networkidle' });
await enableSemantics();
check('Login screen loads', await waitHas(page, 'Tên đăng nhập', 30000));
check('Designer credit on Login', await waitHas(page, 'Designed by Calvin Tran'));
await page.screenshot({ path: `${OUT}/01-login.png` });

// Sai mật khẩu
check('Wrong password -> HTTP 401', (await login(page, 'manager', 'Wrong@Password1')) === 401);
check('Wrong password rejected with message', await waitHas(page, 'Sai tên đăng nhập hoặc mật khẩu'));

// Đúng mật khẩu
check('Correct password -> HTTP 200', (await login(page, 'manager', PASSWORD)) === 200);
check('Manager login opens Dashboard', await waitHas(page, 'PR đang xử lý'));
await page.waitForTimeout(800);
await page.screenshot({ path: `${OUT}/02-dashboard-manager.png` });
check('Designer credit in footer/sidebar', (await page.getByText('Designed by Calvin Tran').count()) >= 1);

// Danh sách PR
await page.goto(`${BASE}/#/prs`);
await page.waitForTimeout(500);
await enableSemantics().catch(() => {});
check('PR list shows records', await waitHas(page, 'PR-20'));
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}/03-pr-list.png` });

// Chi tiết PR đang chờ phê duyệt
await page.goto(`${BASE}/#/prs?status=APPROVAL`);
await page.waitForTimeout(1200);
await enableSemantics().catch(() => {});
await page.getByRole('cell', { name: /PR-/ }).first().click();
check('PR detail with workflow & approval actions', (await waitHas(page, 'Quy trình mua sắm')) && (await waitHas(page, 'Phê duyệt')));
await page.waitForTimeout(600);
await page.screenshot({ path: `${OUT}/04-pr-detail.png` });

// Kanban
await page.goto(`${BASE}/#/tasks`);
await page.waitForTimeout(1200);
await enableSemantics().catch(() => {});
await text('Kanban').click();
await page.waitForTimeout(800);
check('Task Kanban renders', await waitHas(page, 'Đang làm'));
await page.screenshot({ path: `${OUT}/05-task-kanban.png` });

// Đổi ngôn ngữ + dark mode
await page.getByRole('button', { name: 'EN' }).click();
await page.waitForTimeout(400);
check('Switch to English', await waitHas(page, 'Tasks'));
await page.getByRole('button', { name: 'Toggle light/dark mode' }).click();
await page.goto(`${BASE}/#/dashboard`);
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}/06-dashboard-dark-en.png` });

// Mobile layout (Purchaser)
const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
const mp = await m.newPage();
mp.on('pageerror', (e) => consoleErrors.push(String(e)));
await mp.goto(BASE, { waitUntil: 'networkidle' });
await mp.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
await mp.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
await login(mp, 'buyer1', PASSWORD);
check('Mobile layout - Purchaser dashboard', await waitHas(mp, 'PR đang xử lý'));
await mp.waitForTimeout(600);
await mp.screenshot({ path: `${OUT}/07-mobile-purchaser.png` });

// Admin không có Dashboard -> vào Người dùng & Phân quyền
const a = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const ap = await a.newPage();
await ap.goto(BASE, { waitUntil: 'networkidle' });
await ap.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
await ap.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
await login(ap, 'admin', PASSWORD);
check('Admin lands on Users & Permissions', await waitHas(ap, 'Ma trận phân quyền'));
check('Admin menu hides PR module', (await ap.getByText('Yêu cầu mua sắm').count()) === 0);
await ap.getByRole('tab', { name: /Ma trận phân quyền/ }).click();
await ap.waitForTimeout(800);
await ap.screenshot({ path: `${OUT}/08-permission-matrix.png` });

// Bắt buộc đổi mật khẩu (cần E2E_PSQL để bật cờ must_change_password cho tài khoản demo)
const PSQL = process.env.E2E_PSQL;
if (PSQL) {
  const sql = (q) => execSync(`${PSQL} "${q}"`, { stdio: 'pipe' });
  sql("UPDATE users SET must_change_password = true WHERE username = 'contract.owner'");
  try {
    const c = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const cp = await c.newPage();
    cp.on('pageerror', (e) => consoleErrors.push(String(e)));
    await cp.goto(BASE, { waitUntil: 'networkidle' });
    await cp.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
    await cp.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
    await login(cp, 'contract.owner', PASSWORD);
    check('Must-change-password account is forced to Change password', await waitHas(cp, 'Bạn cần đổi mật khẩu trước khi sử dụng hệ thống'));
    await cp.waitForTimeout(500);
    await cp.screenshot({ path: `${OUT}/09-change-password.png` });
    const blocked = await cp.evaluate(async (api) => (await fetch(`${api}/prs`)).status, API);
    check('API without token is rejected (401)', blocked === 401);
    await c.close();
  } finally {
    sql("UPDATE users SET must_change_password = false WHERE username = 'contract.owner'");
  }
} else {
  console.log('SKIP  Must-change-password flow (set E2E_PSQL to enable)');
}

const csp = consoleErrors.filter((e) => /Content Security Policy|Refused to/i.test(e));
check('No CSP violations', csp.length === 0, csp.slice(0, 2).join(' | '));
check('No uncaught page errors', consoleErrors.filter((e) => !/Refused to|favicon|status of 401/i.test(e)) /* 401 = lần đăng nhập sai có chủ đích */.length === 0, consoleErrors.slice(0, 3).join(' | '));

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
