// E2E AI Copilot (Playwright) trên bản Web + API thật, chế độ RETRIEVAL_ONLY (chưa có provider LLM được duyệt).
// Chạy: BASE_URL=http://localhost:8088 node e2e/ai-copilot.mjs
// Kiểm tra: admin bật AI ở Admin Console; admin chạy bộ đánh giá (Giai đoạn 5); manager mở Copilot, hỏi, nhận trích đoạn Knowledge Base có nguồn; màn hình hẹp; tắt AI thì nút biến mất.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:8088';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const OUT = process.env.SHOT_DIR ?? 'docs/screenshots/ai';
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };

async function typeInto(pg, loc, value) {
  await loc.click();
  await pg.waitForTimeout(250);
  await pg.keyboard.press('ControlOrMeta+a');
  await pg.keyboard.press('Backspace');
  await pg.keyboard.type(value, { delay: 10 });
  await pg.waitForTimeout(150);
}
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
async function open(browser, user, viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const pg = await ctx.newPage();
  const errors = [];
  pg.on('pageerror', (e) => errors.push(String(e)));
  pg.on('response', (r) => { if (r.url().includes('/api/v1/') && r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
  await pg.goto(BASE, { waitUntil: 'networkidle' });
  await pg.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
  await pg.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
  const u = pg.getByRole('textbox', { name: 'Tên đăng nhập' });
  await u.waitFor({ timeout: 20000 });
  await typeInto(pg, u, user);
  await typeInto(pg, pg.getByRole('textbox', { name: 'Mật khẩu' }), PASSWORD);
  const resp = pg.waitForResponse((r) => r.url().includes('/api/v1/auth/login'), { timeout: 15000 });
  await pg.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  check(`${user}: đăng nhập`, (await resp).status() === 200);
  await pg.waitForTimeout(2500);
  return { ctx, pg, errors };
}
async function setEnabled(browser, on) {
  const { ctx, pg, errors } = await open(browser, 'admin');
  await pg.goto(`${BASE}/#/ai-admin`);
  check('admin: mở Quản trị AI', await waitHas(pg, 'Bật AI Copilot'));
  await pg.waitForTimeout(800);
  const sw = pg.getByRole('switch', { name: /Bật AI Copilot/ }).or(pg.getByRole('checkbox', { name: /Bật AI Copilot/ })).first();
  const checked = (await sw.getAttribute('aria-checked')) === 'true';
  if (checked !== on) {
    const put = pg.waitForResponse((r) => r.url().includes('/api/v1/ai/admin/settings') && r.request().method() === 'PUT', { timeout: 15000 });
    await sw.click();
    check(`admin: ${on ? 'bật' : 'tắt'} AI (PUT settings)`, (await put).status() === 200);
  } else check(`admin: AI đã ở trạng thái ${on ? 'bật' : 'tắt'}`, true);
  await pg.waitForTimeout(1200);
  await pg.screenshot({ path: `${OUT}/admin-settings-${on ? 'on' : 'off'}.png` });
  check('admin: không lỗi trang / HTTP 5xx', errors.length === 0, errors.join('; '));
  await ctx.close();
}

const browser = await chromium.launch();
await setEnabled(browser, true);

{
  const { ctx, pg, errors } = await open(browser, 'manager');
  check('manager: thấy nút AI Copilot', await waitHas(pg, 'Mở AI Copilot'));
  await pg.getByRole('button', { name: /^Mở AI Copilot/ }).first().click(); // menu "AI Copilot – Quản trị" (MN-1) cũng khớp /AI Copilot/
  check('manager: thông báo chế độ tra cứu', await waitHas(pg, 'Chế độ tra cứu'));
  await pg.screenshot({ path: `${OUT}/copilot-welcome.png` });
  const input = pg.getByRole('textbox', { name: /Nhập câu hỏi/ }).first();
  await typeInto(pg, input, 'Làm sao để tạo yêu cầu mua sắm?');
  const chat = pg.waitForResponse((r) => r.url().includes('/api/v1/ai/chat'), { timeout: 20000 });
  await pg.getByRole('button', { name: 'Gửi' }).click();
  const r = await chat;
  const body = await r.json();
  check('manager: POST /ai/chat 200', r.status() === 200, `mode=${body.mode} status=${body.status}`);
  check('manager: chế độ RETRIEVAL_ONLY, có trích dẫn KB', body.mode === 'RETRIEVAL_ONLY' && (body.message?.citations?.length ?? 0) > 0, `${body.message?.citations?.length ?? 0} trích dẫn`);
  check('manager: hiển thị nguồn', await waitHas(pg, 'Nguồn'));
  await pg.waitForTimeout(800);
  await pg.screenshot({ path: `${OUT}/copilot-answer.png` });
  check('manager: không lỗi trang / HTTP 5xx', errors.length === 0, errors.join('; '));
  await ctx.close();
}
{
  // Giai đoạn 5: admin chạy bộ đánh giá khởi tạo ở chế độ tra cứu
  const { ctx, pg, errors } = await open(browser, 'admin');
  await pg.goto(`${BASE}/#/ai-admin`);
  await waitHas(pg, 'Bật AI Copilot');
  await pg.getByRole('tab', { name: 'Đánh giá' }).click();
  check('admin: mở tab Đánh giá, thấy bộ câu hỏi khởi tạo', await waitHas(pg, 'Bộ câu hỏi đang dùng'));
  const run = pg.waitForResponse((r) => r.url().includes('/api/v1/ai/admin/eval/runs') && r.request().method() === 'POST', { timeout: 15000 });
  await pg.getByRole('button', { name: /Chạy đánh giá/ }).click();
  check('admin: POST eval/runs 202', (await run).status() === 202);
  check('admin: lần chạy hoàn tất, hiển thị kết quả', await waitHas(pg, 'Đạt:', 30000));
  await pg.waitForTimeout(800);
  await pg.screenshot({ path: `${OUT}/admin-eval.png` });
  check('admin (đánh giá): không lỗi trang / HTTP 5xx', errors.length === 0, errors.join('; '));
  await ctx.close();
}
{
  const { ctx, pg, errors } = await open(browser, 'buyer1', { width: 390, height: 844 });
  await pg.getByRole('button', { name: /^Mở AI Copilot/ }).first().click(); // menu "AI Copilot – Quản trị" (MN-1) cũng khớp /AI Copilot/
  check('buyer1 (390px): mở Copilot toàn màn hình', await waitHas(pg, 'Nhập câu hỏi'));
  await pg.screenshot({ path: `${OUT}/copilot-narrow.png` });
  check('buyer1: không lỗi trang / HTTP 5xx', errors.length === 0, errors.join('; '));
  await ctx.close();
}

await setEnabled(browser, false);
{
  const { ctx, pg } = await open(browser, 'manager');
  await pg.waitForTimeout(1500);
  check('manager: AI tắt thì không có nút Copilot, Dashboard vẫn chạy', !(await waitHas(pg, 'Mở AI Copilot', 3000)) && (await waitHas(pg, 'Dashboard', 5000) || await waitHas(pg, 'Tổng quan', 5000)));
  await ctx.close();
}
await browser.close();
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} PASS`);
process.exit(failed ? 1 : 0);
