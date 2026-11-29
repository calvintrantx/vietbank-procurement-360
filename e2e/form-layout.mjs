// E2E Bố cục form + xem trước theo vai trò (Playwright, Flutter Web):
// bộ Custom Field có nhóm trường, độ rộng nửa hàng và trường giới hạn quyền được phát hành qua Maker › Checker › Approver;
// chi tiết PR hiển thị theo nhóm; Studio xem trước form theo vai trò, khớp với API xem trước.
// Chạy: BASE_URL=http://localhost:8901 API_URL=http://localhost:3901/api/v1 node e2e/form-layout.mjs  (API + DB có dữ liệu demo)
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


const admin = await login('admin');
const manager = await login('manager');
const director = await login('director');
const editor = await login(EDITOR);
const payload = {
  entity: 'pr',
  groups: [{ key: 'general', label_vi: 'Thông tin chung E2E' }, { key: 'finance', label_vi: 'Tài chính E2E', collapsed: true }],
  fields: [
    { key: 'e2e_l_cc', label_vi: 'Trung tâm chi phí L', type: 'TEXT', group: 'general', width: 'half', order: 10 },
    { key: 'e2e_l_qty', label_vi: 'Số lượng L', type: 'NUMBER', group: 'general', width: 'half', order: 20 },
    { key: 'e2e_l_fin', label_vi: 'Ghi chú tài chính L', type: 'TEXT', group: 'finance', view_permission: 'pr.view_financial', edit_permission: 'pr.approve', order: 30 },
  ],
};

// 1. Phát hành qua 3 người
const { versionId: vid, steps } = await publishFieldSet({ admin, manager, director }, 'pr', { fields: payload.fields, groups: payload.groups, name: 'Trường PR (E2E)', note: 'E2E bố cục form' });
check('Admin saves grouped field set; server validation passes', steps.created, `status ${steps.createdStatus}`);
check('Admin submits', steps.submit);
check('Manager reviews', steps.review);
check('Director publishes', steps.approve);

// 2. API xem trước theo vai trò
const pv = {};
for (const role of ['PURCHASER', 'DIRECTOR', 'GUEST']) {
  const r = await admin('POST', '/config/form-preview', { payload, role });
  pv[role] = r.body;
  check(`API preview ${role} returns groups and field flags`, r.status === 200 && r.body.groups.length === 2 && r.body.fields.length === 3, `status ${r.status}`);
}
const fin = (role) => pv[role].fields.find((f) => f.key === 'e2e_l_fin');
check('API preview: DIRECTOR sees and edits the finance field', fin('DIRECTOR').visible && fin('DIRECTOR').editable);
check('API preview: GUEST does not see the finance field', fin('GUEST').visible === false);
check('API preview: buyer cannot call it (403)', (await (await login('buyer1'))('POST', '/config/form-preview', { payload, role: 'GUEST' })).status === 403);

// 3. Giao diện
const browser = await chromium.launch();
async function session(user) {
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
  await page.getByRole('textbox', { name: 'Tên đăng nhập' }).waitFor({ timeout: 20000 });
  await typeInto(page.getByRole('textbox', { name: 'Tên đăng nhập' }), user);
  await typeInto(page.getByRole('textbox', { name: 'Mật khẩu' }), PASSWORD);
  await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
  await page.waitForTimeout(2000);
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
  return { ctx, page, errors, has };
}

// 3a. Chi tiết PR (manager): nhóm, nửa hàng, nhóm thu gọn
{
  const s = await session(EDITOR);
  const list = await editor('GET', '/prs?pageSize=1');
  const prId = (list.body?.items ?? list.body?.data ?? [])[0]?.id;
  await s.page.goto(`${BASE}/#/prs/${prId}`); await s.page.waitForTimeout(2500);
  // khối Thông tin bổ sung nằm dưới phần thông tin PR: cuộn xuống để Flutter dựng semantics cho nó
  await s.page.mouse.move(620, 700);
  for (let i = 0; i < 8 && !(await s.has('Tài chính E2E', 500)); i++) { await s.page.mouse.wheel(0, 350); await s.page.waitForTimeout(400); }
  check('PR detail shows group "Thông tin chung E2E"', await s.has('Thông tin chung E2E'));
  check('PR detail shows collapsed group header "Tài chính E2E"', await s.has('Tài chính E2E'));
  const boxes = await s.page.evaluate(() => {
    // nút semantics nhỏ nhất có nhãn / nội dung bắt đầu bằng tên trường
    const els = [...document.querySelectorAll('flt-semantics-host *')];
    const find = (t) => els.filter((e) => ((e.getAttribute('aria-label') ?? '') || (e.textContent ?? '')).trim().startsWith(t))
      .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0).sort((x, y) => x.width * x.height - y.width * y.height)[0];
    const a = find('Trung tâm chi phí L'); const b = find('Số lượng L');
    return a && b ? [a.toJSON(), b.toJSON()] : null;
  });
  if (!boxes) console.log('debug:', await s.page.evaluate(() => [...document.querySelectorAll('flt-semantics-host *')].filter((e) => (e.textContent ?? '').includes('L') && (e.textContent ?? '').length < 40).map((e) => `${e.tagName}|${e.getAttribute('aria-label')}|${e.textContent}`).slice(0, 15)));
  check('Two half-width fields sit on the same row', !!boxes && Math.abs(boxes[0].y - boxes[1].y) < 4 && boxes[1].x > boxes[0].x, JSON.stringify(boxes?.map((b) => [Math.round(b.x), Math.round(b.y)])));
  const finVisibleBefore = await s.has('Ghi chú tài chính L', 1500);
  check('Collapsed group hides its field until opened', !finVisibleBefore);
  await s.page.getByRole('button', { name: /Tài chính E2E/ }).first().click().catch(() => {});
  await s.page.waitForTimeout(800);
  check('Opening the group shows the finance field (manager has pr.view_financial)', await s.has('Ghi chú tài chính L', 5000));
  await s.page.screenshot({ path: `${OUT}/form-layout-pr-detail.png` });
  check('No page errors (PR detail)', s.errors.length === 0, s.errors.join(' | '));
  await s.ctx.close();
}

// 3b. Studio (admin): xem trước theo vai trò
{
  const s = await session('admin');
  await s.page.goto(`${BASE}/#/studio/versions/${vid}`); await s.page.waitForTimeout(2500);
  await s.page.getByRole('button', { name: /Xem trước theo vai trò/ }).first().click();
  await s.page.waitForTimeout(1200);
  check('Preview dialog opens', await s.has('Xem trước form theo vai trò'));
  await s.page.getByRole('button', { name: /Vai trò/ }).last().click().catch(() => {});
  await s.page.waitForTimeout(800);
  await s.page.getByRole('menuitem', { name: /\(GUEST\)/ }).first().click().catch(async () => { await s.page.getByText(/\(GUEST\)/).first().click(); });
  await s.page.waitForTimeout(1500);
  const published = (await admin('GET', `/config/versions/${vid}`)).body.payload;
  const g = (await admin('POST', '/config/form-preview', { payload: published, role: 'GUEST' })).body.fields; const vis = g.filter((f) => f.visible); const ed = vis.filter((f) => f.editable);
  const summary = `${vis.length} trường hiển thị, ${ed.length} trường sửa được, ${g.length - vis.length} trường bị ẩn`;
  check(`UI summary for GUEST matches API (${summary})`, await s.has(summary));
  check('UI lists the hidden finance field for GUEST', await s.has('Ẩn với vai trò này'));
  await s.page.screenshot({ path: `${OUT}/form-layout-preview.png` });
  check('No page errors (Studio)', s.errors.length === 0, s.errors.join(' | '));
  await s.ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
