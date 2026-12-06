// E2E Form động (Playwright, Flutter Web): bộ Custom Field cho PR được phát hành qua Maker › Checker › Approver,
// rồi hiện trong màn hình chi tiết PR để nhập liệu thật; server tự tính trường công thức.
// Chạy: BASE_URL=http://localhost:8901 API_URL=http://localhost:3901/api/v1 node e2e/dynamic-form.mjs  (API + DB có dữ liệu demo)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
import { publishFieldSet } from './lib/fieldset.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:8901';
const API = process.env.API_URL ?? 'http://localhost:3901/api/v1';
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo@Vbp360!2026';
const EDITOR = process.env.EDITOR_USER ?? 'manager';
const OUT = process.env.SHOT_DIR ?? 'docs/screenshots';
const results = [];
// giá trị mới mỗi lần chạy: nếu trùng dữ liệu cũ, form không gửi PUT (đúng thiết kế: không đổi thì không lưu)
const CC = `CC-E2E-${Date.now().toString().slice(-5)}`;
const QTY = 10 + (Date.now() % 80);
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' - ' + extra : ''}`); };

async function login(user) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: user, password: PASSWORD }) });
  if (!r.ok) throw new Error(`login ${user}: ${r.status}`);
  const token = (await r.json()).accessToken;
  return async (method, path, body) => {
    const res = await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}

// 1. Chuẩn bị qua API: admin soạn và trình, manager kiểm tra, director phê duyệt bộ trường cho PR.
const admin = await login('admin');
const manager = await login('manager');
const director = await login('director');
const payload = {
  entity: 'pr',
  fields: [
    { key: 'e2e_cost_center', label_vi: 'Trung tâm chi phí E2E', label_en: 'Cost centre E2E', type: 'TEXT', order: 10 },
    { key: 'e2e_qty', label_vi: 'Số lượng E2E', type: 'NUMBER', order: 20 },
    { key: 'e2e_total', label_vi: 'Gấp đôi số lượng E2E', type: 'FORMULA', formula: 'e2e_qty * 2', order: 30 },
  ],
};
const { steps } = await publishFieldSet({ admin, manager, director }, 'pr', { fields: payload.fields, name: 'Trường PR (E2E)', note: 'E2E form động' });
check('Admin saves field set draft', steps.created, `status ${steps.createdStatus}`);
check('Admin submits', steps.submit);
check('Manager reviews', steps.review);
check('Director publishes (effective now)', steps.approve);

// PR trong phạm vi của người nhập.
const editor = await login(EDITOR);
const list = await editor('GET', '/prs?pageSize=20');
const prs = list.body?.items ?? list.body?.data ?? [];
let pr = null;
for (const p of prs) {
  const cd = await editor('GET', `/config/custom-data/pr/${p.id}`);
  if (cd.status === 200 && cd.body.fields.some((f) => f.key === 'e2e_cost_center' && f.editable)) { pr = { ...p, cd: cd.body }; break; }
}
check(`${EDITOR} has an in-scope PR whose new fields are editable`, !!pr, `${prs.length} PRs checked`);
if (!pr) { console.log(JSON.stringify(results)); process.exit(1); }

// 2. Giao diện: mở chi tiết PR, thấy khối "Thông tin bổ sung", nhập và lưu.
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(BASE, { waitUntil: 'networkidle' });
await page.waitForSelector('flt-semantics-placeholder', { state: 'attached', timeout: 30000 });
await page.evaluate(() => document.querySelector('flt-semantics-placeholder')?.click());
await page.waitForTimeout(500);
const typeInto = async (loc, value) => {
  await loc.click(); await page.waitForTimeout(250);
  await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('Backspace');
  await page.keyboard.type(value, { delay: 10 }); await page.waitForTimeout(150);
};
async function has(t, timeout = 15000) {
  try {
    await page.waitForFunction((needle) => {
      const host = document.querySelector('flt-semantics-host') ?? document.body;
      if ((host.textContent ?? '').includes(needle)) return true;
      return [...host.querySelectorAll('[aria-label]')].some((e) => (e.getAttribute('aria-label') ?? '').includes(needle));
    }, t, { timeout });
    return true;
  } catch { return false; }
}
// Chi tiết PR (từ MN-3) dài hơn và ListView của Flutter chỉ dựng phần đang hiển thị: cuộn dần tới khi thấy chữ cần tìm.
async function hasScroll(t, steps = 14) {
  if (await has(t, 2500)) return true;
  await page.mouse.move(640, 600);
  for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, 450); await page.waitForTimeout(350); if (await has(t, 800)) return true; }
  return false;
}
await page.getByRole('textbox', { name: 'Tên đăng nhập' }).waitFor({ timeout: 20000 });
await typeInto(page.getByRole('textbox', { name: 'Tên đăng nhập' }), EDITOR);
await typeInto(page.getByRole('textbox', { name: 'Mật khẩu' }), PASSWORD);
await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
await page.waitForTimeout(2000);

await page.goto(`${BASE}/#/prs/${pr.id}`); await page.waitForTimeout(2500);
check('PR detail shows the custom-field section', await hasScroll('Thông tin bổ sung'));
check('Section lists the configured field label', await has('Trung tâm chi phí E2E'));
await page.screenshot({ path: `${OUT}/dynamic-form-pr-detail.png` });

// Nút "Sửa" của khối Thông tin bổ sung nằm sau nút Sửa PR (nếu có) trong cây semantics.
await page.getByRole('button', { name: 'Sửa', exact: true }).last().click().catch(() => {});
await page.waitForTimeout(1200);
const dialogOpen = await has('Hệ thống tự tính khi lưu', 5000);
check('Edit dialog opens; formula field marked as system-calculated', dialogOpen);
if (dialogOpen) {
  await typeInto(page.getByRole('textbox', { name: /Trung tâm chi phí E2E/ }), CC);
  await typeInto(page.getByRole('textbox', { name: /Số lượng E2E/ }), String(QTY));
  await page.screenshot({ path: `${OUT}/dynamic-form-edit.png` });
  const put = page.waitForResponse((r) => r.url().includes(`/custom-data/pr/${pr.id}`) && r.request().method() === 'PUT', { timeout: 15000 }).catch(() => null);
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  const resp = await put;
  check('Save sends PUT and server accepts', resp?.status() === 200, `status ${resp?.status()}`);
  await page.waitForTimeout(2000);
  check('Panel shows the saved value', await has(CC));
  check(`Panel shows the server-computed formula (${QTY} * 2 = ${QTY * 2})`, await has(String(QTY * 2)));
}

// 3. Đối chiếu qua API: dữ liệu đã lưu, công thức do server tính, version tăng.
const after = await editor('GET', `/config/custom-data/pr/${pr.id}`);
check('API: value stored', after.body?.data?.e2e_cost_center === CC);
check('API: formula computed by server', String(after.body?.data?.e2e_total) === String(QTY * 2), `got ${after.body?.data?.e2e_total}`);
check('API: version incremented', after.body?.version === (pr.cd.version ?? 0) + 1, `${pr.cd.version} -> ${after.body?.version}`);
check('No page errors', errors.length === 0, errors.join(' | '));

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
