/**
 * SSO Microsoft Entra ID (OIDC) và API chỉ đọc cho Microsoft 365 Copilot, kiểm thử với IdP GIẢ LẬP (test/fake-idp.ts).
 * Chứng minh: luồng code + PKCE, xác minh chữ ký/tenant/audience/nonce/scope/hạn, ánh xạ tài khoản, chặn SUPER_ADMIN,
 * vé dùng một lần, RBAC theo người dùng (404 ngoài phạm vi), không trả tiền / hồ sơ mật, nhật ký ai_requests + audit.
 * KHÔNG chứng minh: cấu hình app registration, consent, Conditional Access hay Copilot trên tenant Vietbank thật.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/core/password.js';
import { resetEntraCaches } from '../../src/modules/sso/entra.js';
import { closeCtx, createCtx, PASSWORD, type Ctx } from '../helpers.js';
import { startFakeIdp, type FakeIdp } from '../fake-idp.js';

const TENANT = '11111111-2222-4333-8444-555555555555';
const OTHER_TENANT = '99999999-2222-4333-8444-555555555555';
const CLIENT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SECRET = 'fake-idp-client-secret-for-tests-only';
const AUD = `api://${CLIENT}`;
/** Khoá JSON mang số tiền (budget_amount, budgetAmountVnd, unit_price, ...). */
const MONEY_KEY = /"[a-zA-Z_]*(budget|amount|price|vnd|cost)[a-zA-Z_]*":/i;

let ctx: Ctx;
let idp: FakeIdp;
let savedSettings: any;
const oids: Record<string, string> = {};

const email = async (username: string) => (await ctx.pool.query('SELECT email FROM users WHERE username = $1', [username])).rows[0].email as string;

async function mkUser(username: string, role: string) {
  const u = await ctx.pool.query(
    `INSERT INTO users (username, email, full_name, password_hash, department_id)
     VALUES ($1, $2, $3, $4, (SELECT id FROM departments WHERE code = 'PROC')) RETURNING id`,
    [username, `${username}@example.test`, `Test ${username}`, await hashPassword(PASSWORD)]);
  await ctx.pool.query(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = $2`, [u.rows[0].id, role]);
  return u.rows[0].id as string;
}

/** Chạy luồng SSO: start -> (IdP) -> callback. Trả Location cuối cùng. */
async function ssoFlow(claims: Record<string, unknown>, opts: { badPkce?: boolean } = {}) {
  const start = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/sso/entra/start' });
  expect(start.statusCode).toBe(302);
  const auth = new URL(String(start.headers.location));
  const code = randomUUID();
  idp.registerCode(code, {
    challenge: opts.badPkce ? 'not-the-right-challenge' : auth.searchParams.get('code_challenge')!,
    nonce: auth.searchParams.get('nonce')!, claims, redirectUri: auth.searchParams.get('redirect_uri')!,
  });
  const cb = await ctx.app.inject({ method: 'GET', url: `/api/v1/auth/sso/entra/callback?code=${code}&state=${encodeURIComponent(auth.searchParams.get('state')!)}` });
  expect(cb.statusCode).toBe(302);
  return { location: String(cb.headers.location), state: auth.searchParams.get('state')!, auth };
}
const ticketOf = (loc: string) => decodeURIComponent(/#\/sso\?ticket=([^&]+)/.exec(loc)?.[1] ?? '');
const errorOf = (loc: string) => /sso_error=([A-Z_]+)/.exec(loc)?.[1] ?? null;

const apiToken = (oid: string, extra: Record<string, unknown> = {}, opts: Parameters<FakeIdp['sign']>[1] = {}) =>
  idp.sign({ aud: AUD, tid: TENANT, oid, scp: 'Procurement.Read', azp: randomUUID(), ...extra }, opts);
const copilot = async (token: string | null, url: string, method = 'GET') => {
  const r = await ctx.app.inject({ method: method as any, url: `/api/v1/copilot${url}`, headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, raw: r.body };
};
async function settings(patch: Record<string, unknown>) {
  const cur = await ctx.api('admin', 'GET', '/api/v1/ai/admin/settings');
  const r = await ctx.api('admin', 'PUT', '/api/v1/ai/admin/settings', { version: cur.body.settings.version, ...patch });
  if (r.status !== 200) throw new Error(`settings ${r.status} ${JSON.stringify(r.body)}`);
}

beforeAll(async () => {
  resetEntraCaches();
  idp = await startFakeIdp(TENANT, CLIENT, SECRET);
  ctx = await createCtx({
    ENTRA_TENANT_ID: TENANT, ENTRA_CLIENT_ID: CLIENT, ENTRA_CLIENT_SECRET: SECRET, ENTRA_AUTHORITY: idp.authority,
    ENTRA_API_AUDIENCE: AUD, ENTRA_COPILOT_SCOPE: 'Procurement.Read',
  });
  savedSettings = (await ctx.api('admin', 'GET', '/api/v1/ai/admin/settings')).body.settings;
  await mkUser('sa.sso', 'SUPER_ADMIN');
});
afterAll(async () => {
  // Không để lại tài khoản SUPER_ADMIN thử nghiệm (break-glass.test.ts kiểm tra seed không có SUPER_ADMIN).
  await ctx.pool.query(`DELETE FROM user_roles WHERE user_id = (SELECT id FROM users WHERE username = 'sa.sso')`);
  if (savedSettings) await settings({ enabled: savedSettings.enabled, features: savedSettings.features, allowed_roles: savedSettings.allowed_roles });
  await closeCtx(ctx);
  await idp.close();
});

describe('Cấu hình SSO qua biến môi trường', () => {
  it('/auth/sso/config báo bật khi đủ biến, tắt khi không cấu hình; không lộ tenant/client id', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/sso/config' });
    expect(r.json()).toEqual({ enabled: true, providers: [{ code: 'entra', label: 'Microsoft' }] });
    expect(r.body).not.toContain(TENANT);
    const plain = await createCtx();
    try {
      expect((await plain.app.inject({ method: 'GET', url: '/api/v1/auth/sso/config' })).json().enabled).toBe(false);
      expect((await plain.app.inject({ method: 'GET', url: '/api/v1/auth/sso/entra/start' })).statusCode).toBe(404);
      expect((await plain.app.inject({ method: 'GET', url: '/api/v1/copilot/me' })).statusCode).toBe(404);
    } finally { await closeCtx(plain); }
  });

  it('thiếu một biến hoặc tenant không phải GUID thì từ chối khởi động', async () => {
    const { loadConfig } = await import('../../src/config.js');
    const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(40) };
    expect(() => loadConfig({ ...base, ENTRA_TENANT_ID: TENANT, ENTRA_CLIENT_ID: CLIENT })).toThrow(/ENTRA_CLIENT_SECRET/);
    expect(() => loadConfig({ ...base, ENTRA_TENANT_ID: 'common', ENTRA_CLIENT_ID: CLIENT, ENTRA_CLIENT_SECRET: 's' })).toThrow(/GUID/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', JWT_SECRET: 'Zq'.repeat(20), ENTRA_TENANT_ID: TENANT, ENTRA_CLIENT_ID: CLIENT, ENTRA_CLIENT_SECRET: 's', ENTRA_AUTHORITY: 'http://idp' })).toThrow(/https/);
  });
});

describe('Đăng nhập Microsoft Entra (OIDC + PKCE) với IdP giả lập', () => {
  it('luồng đầy đủ: liên kết lần đầu theo email, vé dùng một lần, token dùng được, refresh giữ phương thức SSO', async () => {
    oids.buyer1 = randomUUID();
    const { location, auth } = await ssoFlow({ oid: oids.buyer1, preferred_username: (await email('buyer1')).toUpperCase(), name: 'Buyer One' });
    expect(auth.origin + auth.pathname).toBe(`${idp.authority}/${TENANT}/oauth2/v2.0/authorize`);
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
    expect(auth.searchParams.get('client_id')).toBe(CLIENT);
    expect(location).not.toContain('sso_error');
    // Backend đổi code bằng client secret + PKCE verifier; secret không bao giờ ra trình duyệt.
    const tr = idp.tokenRequests.at(-1)!;
    expect(tr.client_secret).toBe(SECRET);
    expect(tr.code_verifier.length).toBeGreaterThan(40);
    expect(location).not.toContain(SECRET);

    const ticket = ticketOf(location);
    const ex = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/sso/exchange', payload: { ticket } });
    expect(ex.statusCode).toBe(200);
    const tokens = ex.json();
    expect(tokens.user.username).toBe('buyer1');
    expect(tokens.authMethod).toBe('sso_entra');
    const again = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/sso/exchange', payload: { ticket } });
    expect(again.statusCode).toBe(401);
    expect(again.json().error.code).toBe('SSO_TICKET_INVALID');

    const meR = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: `Bearer ${tokens.accessToken}` } });
    expect(meR.json().username).toBe('buyer1');
    const u = (await ctx.pool.query(`SELECT entra_oid FROM users WHERE username = 'buyer1'`)).rows[0];
    expect(u.entra_oid).toBe(oids.buyer1);
    const audit = (await ctx.pool.query(`SELECT action, after_data FROM audit_logs WHERE entity_id = (SELECT id::text FROM users WHERE username='buyer1') AND action IN ('auth.sso_linked','auth.login_success') ORDER BY id DESC LIMIT 2`)).rows;
    expect(audit.map((a) => a.action).sort()).toEqual(['auth.login_success', 'auth.sso_linked']);
    expect(audit.find((a) => a.action === 'auth.login_success').after_data.method).toBe('sso_entra');

    const rf = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: tokens.refreshToken } });
    expect(rf.statusCode).toBe(200);
    const m = (await ctx.pool.query(`SELECT auth_method FROM refresh_tokens WHERE user_id = (SELECT id FROM users WHERE username='buyer1') ORDER BY created_at DESC LIMIT 1`)).rows[0];
    expect(m.auth_method).toBe('sso_entra');
  });

  it('lần sau ánh xạ theo oid (không cần email); state không dùng lại được', async () => {
    const { location, state } = await ssoFlow({ oid: oids.buyer1 });
    expect(ticketOf(location)).not.toBe('');
    const replay = await ctx.app.inject({ method: 'GET', url: `/api/v1/auth/sso/entra/callback?code=x&state=${encodeURIComponent(state)}` });
    expect(errorOf(String(replay.headers.location))).toBe('SSO_INVALID_STATE');
  });

  it('từ chối: tenant khác, nonce sai, PKCE sai, chưa có tài khoản, SUPER_ADMIN, tài khoản bị khoá', async () => {
    expect(errorOf((await ssoFlow({ oid: randomUUID(), tid: OTHER_TENANT, preferred_username: await email('buyer2') })).location)).toBe('SSO_TOKEN_INVALID');
    expect(errorOf((await ssoFlow({ oid: randomUUID(), nonce: 'forged', preferred_username: await email('buyer2') })).location)).toBe('SSO_TOKEN_INVALID');
    expect(errorOf((await ssoFlow({ oid: randomUUID(), preferred_username: await email('buyer2') }, { badPkce: true })).location)).toBe('SSO_TOKEN_INVALID');
    expect(errorOf((await ssoFlow({ oid: randomUUID(), preferred_username: 'nobody@vietbank.example' })).location)).toBe('SSO_NO_ACCOUNT');
    expect(errorOf((await ssoFlow({ oid: randomUUID(), preferred_username: 'sa.sso@example.test' })).location)).toBe('SSO_NOT_ALLOWED_FOR_ROLE');
    await ctx.pool.query(`UPDATE users SET status = 'disabled' WHERE username = 'buyer4'`);
    try {
      expect(errorOf((await ssoFlow({ oid: randomUUID(), preferred_username: await email('buyer4') })).location)).toBe('SSO_ACCOUNT_INACTIVE');
    } finally { await ctx.pool.query(`UPDATE users SET status = 'active' WHERE username = 'buyer4'`); }
    // buyer2 không bị liên kết bởi các lần thất bại
    expect((await ctx.pool.query(`SELECT entra_oid FROM users WHERE username = 'buyer2'`)).rows[0].entra_oid).toBeNull();
    const reasons = (await ctx.pool.query(`SELECT after_data->>'reason' AS r, after_data->>'check' AS c FROM audit_logs WHERE action = 'auth.sso_failed' ORDER BY id DESC LIMIT 8`)).rows;
    expect(reasons.map((x) => x.c)).toEqual(expect.arrayContaining(['WRONG_TENANT', 'NONCE_MISMATCH', 'IDP_CODE_REJECTED']));
  });

  it('email đã liên kết với oid khác thì không tự liên kết lại', async () => {
    const { location } = await ssoFlow({ oid: randomUUID(), preferred_username: await email('buyer1') });
    expect(errorOf(location)).toBe('SSO_ACCOUNT_LINKED_ELSEWHERE');
  });

  it('phiên SSO không bị chặn bởi cờ bắt buộc đổi mật khẩu; đăng nhập mật khẩu vẫn bị chặn như cũ', async () => {
    await mkUser('newbie.sso', 'PURCHASER');
    await ctx.pool.query(`UPDATE users SET must_change_password = true WHERE username = 'newbie.sso'`);
    const { location } = await ssoFlow({ oid: randomUUID(), preferred_username: 'newbie.sso@example.test' });
    const t = (await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/sso/exchange', payload: { ticket: ticketOf(location) } })).json();
    expect(t.user.mustChangePassword).toBe(false);
    const r = await ctx.app.inject({ method: 'GET', url: '/api/v1/tasks', headers: { authorization: `Bearer ${t.accessToken}` } });
    expect(r.statusCode).toBe(200);
    const pw = (await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'newbie.sso', password: PASSWORD } })).json();
    const r2 = await ctx.app.inject({ method: 'GET', url: '/api/v1/tasks', headers: { authorization: `Bearer ${pw.accessToken}` } });
    expect(r2.json().error.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });
});

describe('API chỉ đọc cho Microsoft 365 Copilot', () => {
  let hiddenFromBuyer3: string; let confidentialCode: string; let visibleToBuyer1: string;

  beforeAll(async () => {
    for (const u of ['manager', 'buyer3', 'guest']) {
      oids[u] = randomUUID();
      await ctx.pool.query('UPDATE users SET entra_oid = $2 WHERE username = $1', [u, oids[u]]);
    }
    // Hồ sơ buyer1 xem được trong ứng dụng nhưng buyer3 (nhóm khác) không xem được.
    const prs = (await ctx.pool.query(`SELECT id, code FROM purchase_requests WHERE deleted_at IS NULL AND NOT is_confidential ORDER BY code`)).rows;
    for (const pr of prs) {
      const a = await ctx.api('buyer1', 'GET', `/api/v1/prs/${pr.id}`);
      const b = await ctx.api('buyer3', 'GET', `/api/v1/prs/${pr.id}`);
      if (a.status === 200 && !visibleToBuyer1) visibleToBuyer1 = pr.code;
      if (a.status === 200 && b.status === 404) { hiddenFromBuyer3 = pr.code; break; }
    }
    const conf = (await ctx.pool.query(`SELECT id, code FROM purchase_requests WHERE deleted_at IS NULL AND is_confidential ORDER BY code`)).rows;
    for (const pr of conf) {
      if ((await ctx.api('manager', 'GET', `/api/v1/prs/${pr.id}`)).status === 200) { confidentialCode = pr.code; break; }
    }
    expect(hiddenFromBuyer3 && visibleToBuyer1 && confidentialCode).toBeTruthy();
  });

  it('AI tắt / tính năng M365_COPILOT tắt -> 403 COPILOT_DISABLED và ghi nhật ký', async () => {
    await settings({ enabled: true, features: { USER_GUIDE: true, M365_COPILOT: false }, allowed_roles: [] });
    const r = await copilot(await apiToken(oids.buyer1), '/me');
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('COPILOT_DISABLED');
    const log = (await ctx.pool.query(`SELECT status, block_reason FROM ai_requests WHERE feature = 'M365_COPILOT' ORDER BY occurred_at DESC LIMIT 1`)).rows[0];
    expect(log).toEqual({ status: 'DISABLED', block_reason: 'FEATURE_OFF' });
    await settings({ features: { USER_GUIDE: true, M365_COPILOT: true } });
    expect((await copilot(await apiToken(oids.buyer1), '/me')).body.username).toBe('buyer1');
  });

  it('từ chối token: thiếu, sai chữ ký, sai audience, sai tenant, hết hạn, thiếu scope, token ứng dụng; nhận iss dạng v1', async () => {
    const cases: [string | null, string][] = [
      [null, 'UNAUTHORIZED'],
      [await apiToken(oids.buyer1, {}, { rogue: true }), 'BAD_SIGNATURE'],
      [await apiToken(oids.buyer1, { aud: 'api://someone-else' }), 'WRONG_AUDIENCE'],
      [await apiToken(oids.buyer1, { tid: OTHER_TENANT }), 'WRONG_TENANT'],
      [await apiToken(oids.buyer1, {}, { expiresIn: Math.floor(Date.now() / 1000) - 600 }), 'TOKEN_EXPIRED'],
      [await apiToken(oids.buyer1, { scp: 'User.Read' }), 'MISSING_SCOPE'],
      [await apiToken(oids.buyer1, { scp: undefined, roles: ['Procurement.Read.All'] }), 'APP_ONLY_TOKEN'],
      [await apiToken(oids.buyer1, {}, { issuer: `https://evil.example/${TENANT}/v2.0` }), 'WRONG_ISSUER'],
    ];
    for (const [tok, code] of cases) {
      const r = await copilot(tok, '/me');
      expect(r.status, code).toBe(401);
      if (code !== 'UNAUTHORIZED') expect(r.body.error.details.check, code).toBe(code);
    }
    const v1 = await copilot(await apiToken(oids.buyer1, {}, { issuer: `https://sts.windows.net/${TENANT}/` }), '/me');
    expect(v1.status).toBe(200);
  });

  it('tài khoản Microsoft chưa liên kết -> 403; SUPER_ADMIN bị chặn', async () => {
    const r = await copilot(await apiToken(randomUUID()), '/me');
    expect(r.body.error.code).toBe('COPILOT_ACCOUNT_NOT_LINKED');
    const saOid = randomUUID();
    await ctx.pool.query(`UPDATE users SET entra_oid = $1 WHERE username = 'sa.sso'`, [saOid]);
    expect((await copilot(await apiToken(saOid), '/me')).body.error.code).toBe('COPILOT_NOT_ALLOWED_FOR_ROLE');
  });

  it('RBAC theo người dùng: hồ sơ ngoài phạm vi và hồ sơ mật trả 404; không có số tiền', async () => {
    const ok = await copilot(await apiToken(oids.buyer1), `/prs/${encodeURIComponent(hiddenFromBuyer3)}`);
    expect(ok.status).toBe(200);
    expect(ok.body.code).toBe(hiddenFromBuyer3);
    expect(ok.body.link).toMatch(/\/#\/prs\/[0-9a-f-]{36}$/);
    expect(ok.raw).not.toMatch(MONEY_KEY);
    expect((await copilot(await apiToken(oids.buyer3), `/prs/${encodeURIComponent(hiddenFromBuyer3)}`)).status).toBe(404);
    expect((await copilot(await apiToken(oids.manager), `/prs/${encodeURIComponent(confidentialCode)}`)).status).toBe(404);

    const list = await copilot(await apiToken(oids.manager), '/prs?limit=20');
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThan(0);
    expect(list.body.items.map((x: any) => x.code)).not.toContain(confidentialCode);
    expect(list.raw).not.toMatch(MONEY_KEY);
    const search = await copilot(await apiToken(oids.buyer3), `/prs?q=${encodeURIComponent(hiddenFromBuyer3)}`);
    expect(search.body.items).toEqual([]);
    // Ký tự đại diện LIKE được escape
    expect((await copilot(await apiToken(oids.manager), '/prs?q=%25')).body.items).toEqual([]);

    const audit = (await ctx.pool.query(`SELECT actor_username, after_data FROM audit_logs WHERE action = 'copilot.pr_viewed' ORDER BY id DESC LIMIT 1`)).rows[0];
    expect(audit.actor_username).toBe('buyer1');
    expect(audit.after_data).toEqual({ code: hiddenFromBuyer3, channel: 'm365_copilot' });
  });

  it('công việc của tôi chỉ gồm việc giao cho chính người dùng, không có việc thuộc hồ sơ mật', async () => {
    const r = await copilot(await apiToken(oids.buyer1), '/my-tasks?status=open&limit=30');
    expect(r.status).toBe(200);
    const codes = r.body.items.map((x: any) => x.code);
    if (codes.length) {
      const rows = (await ctx.pool.query(`SELECT t.code, u.username, COALESCE(pr.is_confidential, false) AS conf FROM tasks t JOIN users u ON u.id = t.assignee_id LEFT JOIN purchase_requests pr ON pr.id = t.pr_id WHERE t.code = ANY($1)`, [codes])).rows;
      expect(rows.every((x) => x.username === 'buyer1' && !x.conf)).toBe(true);
    }
    const expected = (await ctx.pool.query(`SELECT count(*)::int AS n FROM tasks t LEFT JOIN purchase_requests pr ON pr.id = t.pr_id
      WHERE t.deleted_at IS NULL AND t.assignee_id = (SELECT id FROM users WHERE username='buyer1') AND t.status IN ('todo','in_progress','blocked') AND NOT COALESCE(pr.is_confidential, false)`)).rows[0].n;
    expect(codes.length).toBe(Math.min(expected, 30));
  });

  it('Knowledge Base chỉ trả bài PUBLIC/INTERNAL', async () => {
    const r = await copilot(await apiToken(oids.buyer1), `/kb/search?q=${encodeURIComponent('tạo PR')}`);
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeGreaterThan(0);
    const codes = r.body.items.map((x: any) => x.code);
    const cls = (await ctx.pool.query(`SELECT classification FROM ai_kb_articles WHERE code = ANY($1)`, [codes])).rows.map((x) => x.classification);
    expect(cls.every((c) => c === 'PUBLIC' || c === 'INTERNAL')).toBe(true);
  });

  it('vai trò không nằm trong allowed_roles bị chặn; không có endpoint ghi', async () => {
    await settings({ allowed_roles: ['MANAGER'] });
    const r = await copilot(await apiToken(oids.buyer1), '/me');
    expect(r.body.error.code).toBe('AI_ROLE_NOT_ALLOWED');
    expect((await copilot(await apiToken(oids.manager), '/me')).status).toBe(200);
    await settings({ allowed_roles: [] });
    expect((await copilot(await apiToken(oids.manager), '/prs', 'POST')).status).toBe(404);
    expect((await copilot(await apiToken(oids.manager), `/prs/${visibleToBuyer1}`, 'PATCH')).status).toBe(404);
  });

  it('mỗi lần gọi ghi ai_requests với feature M365_COPILOT, mode NONE (không gọi LLM)', async () => {
    const rows = (await ctx.pool.query(`SELECT mode, tool_calls FROM ai_requests WHERE feature = 'M365_COPILOT' AND status = 'OK'`)).rows;
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.every((x) => x.mode === 'NONE')).toBe(true);
    expect(rows.flatMap((x) => x.tool_calls)).toEqual(expect.arrayContaining(['me', 'prs.search', 'prs.get', 'tasks.mine', 'kb.search']));
  });

  it('lượt gọi Copilot không tính vào quota chat trong ứng dụng', async () => {
    const cur = (await ctx.api('admin', 'GET', '/api/v1/ai/admin/settings')).body.settings;
    await settings({ quotas: { ...cur.quotas, user_per_minute: 2 } });
    // Người dùng mới chưa từng chat (tránh lượt chat của các file test khác trong cùng phút).
    const qid = await mkUser('quota.sso', 'PURCHASER');
    const qoid = randomUUID();
    await ctx.pool.query('UPDATE users SET entra_oid = $2 WHERE id = $1', [qid, qoid]);
    try {
      for (let i = 0; i < 3; i++) expect((await copilot(await apiToken(qoid), '/me')).status).toBe(200);
      const r = await ctx.api('quota.sso', 'POST', '/api/v1/ai/chat', { message: 'Làm sao để tạo PR?', lang: 'vi' });
      expect(r.status).toBe(200);
    } finally {
      await settings({ quotas: cur.quotas });
    }
  });
});
