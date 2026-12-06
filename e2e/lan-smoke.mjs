// E2E MN-8: bộ cài LAN trên "máy văn phòng" (stack Docker cài từ bộ cài offline, chỉ có admin ban đầu).
// Mở web bằng địa chỉ LAN của máy cài (không phải localhost), đăng nhập admin, bắt buộc đổi mật khẩu, kiểm tra
// web gọi API cùng origin qua nginx, header bảo mật, không lỗi CSP / trang, dòng "Designed by Calvin Tran".
// Chạy: LAN_URL=http://<IP-LAN>:8088 ADMIN_PASSWORD='<mật khẩu ban đầu>' NEW_PASSWORD='<mật khẩu mới>' node e2e/lan-smoke.mjs
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.LAN_URL ?? 'http://192.0.2.2:8088';
const PW1 = process.env.ADMIN_PASSWORD;
const PW2 = process.env.NEW_PASSWORD;
if (!PW1 || !PW2) { console.error('Cần ADMIN_PASSWORD và NEW_PASSWORD'); process.exit(2); }
const OUT = process.env.SHOT_DIR ?? new URL('../docs/screenshots/menu-e2e', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };

const origin = new URL(BASE).origin;
check('Địa chỉ thử là địa chỉ LAN, không phải localhost', !/localhost|127\.0\.0\.1/.test(origin), origin);

// Header bảo mật và health qua nginx.
const idx = await fetch(`${BASE}/`);
check('Trang web 200 qua địa chỉ LAN', idx.status === 200);
check('Có Content-Security-Policy và X-Frame-Options', !!idx.headers.get('content-security-policy') && !!idx.headers.get('x-frame-options'),
  `${(idx.headers.get('content-security-policy') ?? '').slice(0, 60)}… | ${idx.headers.get('x-frame-options')}`);
const health = await (await fetch(`${BASE}/health`)).json();
check('/health qua nginx trả ok và đúng phiên bản bộ cài', health.status === 'ok' && !!health.version, JSON.stringify(health));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const apiHosts = new Set(); const httpErrors = []; const errors = []; const csp = [];
page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) apiHosts.add(u.origin); });
page.on('response', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/') && r.status() >= 400) httpErrors.push(`${r.request().method()} ${u.pathname} ${r.status()}`); });
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) csp.push(m.text()); });

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
await page.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
await page.waitForTimeout(800);
const has = async (t, timeout = 15000) => {
  try {
    await page.waitForFunction((needle) => {
      const host = document.querySelector('flt-semantics-host') ?? document.body;
      if ((host.textContent ?? '').includes(needle)) return true;
      return [...host.querySelectorAll('[aria-label]')].some((e) => (e.getAttribute('aria-label') ?? '').includes(needle));
    }, t, { timeout });
    return true;
  } catch { return false; }
};
const type = async (loc, v) => { await loc.click(); await page.waitForTimeout(250); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace'); await page.keyboard.type(v, { delay: 8 }); await page.waitForTimeout(150); };

check('Màn hình đăng nhập hiện "Designed by Calvin Tran"', await has('Designed by Calvin Tran'));
await page.screenshot({ path: `${OUT}/mn8-01-lan-login.png` });
await type(page.getByRole('textbox', { name: 'Tên đăng nhập' }), 'admin');
await type(page.getByRole('textbox', { name: 'Mật khẩu' }), PW1);
const login = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/login'), { timeout: 20000 });
await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
const lr = await login;
check('Đăng nhập admin ban đầu qua địa chỉ LAN (200)', lr.status() === 200, String(lr.status()));
await page.waitForTimeout(2500);
check('Bắt buộc đổi mật khẩu ở lần đăng nhập đầu', await has('Đổi mật khẩu'));
await page.screenshot({ path: `${OUT}/mn8-02-force-change.png` });

await type(page.getByRole('textbox', { name: 'Mật khẩu hiện tại' }), PW1);
await type(page.getByRole('textbox', { name: 'Mật khẩu mới', exact: true }), PW2);
await type(page.getByRole('textbox', { name: 'Nhập lại mật khẩu mới' }), PW2);
const ch = page.waitForResponse((r) => /\/api\/v1\/auth\/(change-password|password)/.test(r.url()), { timeout: 20000 }).catch(() => null);
await page.getByRole('button', { name: 'Lưu', exact: true }).click();
const cr = await ch;
check('Đổi mật khẩu thành công', !!cr && cr.status() < 300, String(cr?.status()));
await page.waitForTimeout(3000);
check('Đổi xong quay về đăng nhập, yêu cầu đăng nhập lại', await has('Vui lòng đăng nhập lại'));
const beforeRelogin = httpErrors.length;
await type(page.getByRole('textbox', { name: 'Tên đăng nhập' }), 'admin');
await type(page.getByRole('textbox', { name: 'Mật khẩu' }), PW2);
const nav = page.waitForResponse((r) => r.url().endsWith('/api/v1/navigation'), { timeout: 20000 }).catch(() => null);
await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
const nr = await nav;
await page.waitForTimeout(3000);
check('Đăng nhập lại bằng mật khẩu mới, tải menu (200), vào khung ứng dụng có "Designed by Calvin Tran"',
  nr?.status() === 200 && await has('Designed by Calvin Tran') && await has('Quản trị hệ thống'), String(nr?.status())); // admin: menu Quản trị hệ thống
check('Sau khi đăng nhập lại không có lỗi HTTP', httpErrors.length === beforeRelogin, httpErrors.slice(beforeRelogin).join(', '));
await page.screenshot({ path: `${OUT}/mn8-03-lan-home.png` });

// Đăng nhập lại bằng API với mật khẩu mới (xác nhận đã lưu).
const re = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PW2 }) });
check('Mật khẩu mới dùng được, mật khẩu cũ bị từ chối', re.status === 200
  && (await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PW1 }) })).status === 401);

check('Web chỉ gọi API cùng origin (qua nginx, không gọi localhost)', apiHosts.size === 1 && apiHosts.has(origin), [...apiHosts].join(','));
check('Không lỗi CSP / lỗi trang', csp.length === 0 && errors.length === 0, [...csp, ...errors].join(' | '));
const unexpected = httpErrors.filter((l) => !/auth\/(refresh|me) 401/.test(l));
check('Không lỗi HTTP ngoài 401 làm mới phiên trước khi đăng nhập', unexpected.length === 0, httpErrors.join(', '));
await browser.close();
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
