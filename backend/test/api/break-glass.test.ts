import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totp } from '../../src/core/crypto.js';
import { hashPassword } from '../../src/core/password.js';
import { closeCtx, createCtx, PASSWORD, type Ctx } from '../helpers.js';

let ctx: Ctx;
let prId: string;
let normalPrId: string;
const REASON = 'Điều tra sự cố dữ liệu theo yêu cầu ISS-001 của Ban kiểm soát';

const login = (username: string, otp?: string) =>
  ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password: PASSWORD, ...(otp ? { otp } : {}) } });

async function mkUser(username: string, role: string) {
  const u = await ctx.pool.query(
    `INSERT INTO users (username, email, full_name, password_hash, department_id)
     VALUES ($1, $2, $3, $4, (SELECT id FROM departments WHERE code = 'IT')) RETURNING id`,
    [username, `${username}@example.test`, `Test ${username}`, await hashPassword(PASSWORD)]);
  await ctx.pool.query(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = $2`, [u.rows[0].id, role]);
  return u.rows[0].id as string;
}

beforeAll(async () => {
  ctx = await createCtx();
  await mkUser('sa.test', 'SUPER_ADMIN');
  await mkUser('auditor.test', 'AUDITOR');
  prId = (await ctx.pool.query(`SELECT id FROM purchase_requests WHERE is_confidential AND deleted_at IS NULL LIMIT 1`)).rows[0].id;
  normalPrId = (await ctx.pool.query(`SELECT id FROM purchase_requests WHERE NOT is_confidential AND deleted_at IS NULL LIMIT 1`)).rows[0].id;
});
afterAll(async () => { await closeCtx(ctx); });

describe('D-22: SUPER_ADMIN bắt buộc MFA', () => {
  it('seed không có tài khoản SUPER_ADMIN demo', async () => {
    const r = await ctx.pool.query(
      `SELECT u.username FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
        WHERE r.code = 'SUPER_ADMIN' AND u.username <> 'sa.test'`);
    expect(r.rows).toEqual([]);
  });

  it('chưa bật MFA: chỉ được đăng ký MFA, mọi chức năng khác bị chặn; bật xong thì dùng bình thường', async () => {
    const t = (await login('sa.test')).json().accessToken as string;
    const call = (method: string, url: string, payload?: unknown) =>
      ctx.app.inject({ method: method as any, url, payload: payload as any, headers: { authorization: `Bearer ${t}` } });
    const me = await call('GET', '/api/v1/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json().mfaEnrollmentRequired).toBe(true);
    const blocked = await call('GET', '/api/v1/prs');
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe('MFA_ENROLLMENT_REQUIRED');
    expect((await call('POST', '/api/v1/break-glass', { entity: 'pr', entityId: prId, reason: REASON })).json().error.code).toBe('MFA_ENROLLMENT_REQUIRED');

    const setup = (await call('POST', '/api/v1/auth/mfa/setup')).json();
    expect((await call('POST', '/api/v1/auth/mfa/enable', { otp: totp(setup.secret) })).statusCode).toBe(204);
    expect((await call('GET', '/api/v1/prs')).statusCode).toBe(200);
    // Đăng nhập lại bắt buộc có OTP
    expect((await login('sa.test')).json().error.code).toBe('MFA_REQUIRED');
    // Không được tự tắt MFA
    const off = await call('POST', '/api/v1/auth/mfa/disable', { password: PASSWORD, otp: totp(setup.secret) });
    expect(off.statusCode).toBe(403);
    expect(off.json().error.code).toBe('MFA_MANDATORY');
    (globalThis as any).__saSecret = setup.secret;
  });

  it('người dùng thường không bị bắt buộc MFA', async () => {
    const r = await login('buyer1');
    expect(r.statusCode).toBe(200);
    expect(r.json().user.mfaEnrollmentRequired).toBe(false);
  });
});

describe('D-22: break-glass hồ sơ mật', () => {
  let t: string;
  const saCall = (method: string, url: string, payload?: unknown) =>
    ctx.app.inject({ method: method as any, url, payload: payload as any, headers: { authorization: `Bearer ${t}` } });
  const auditorCall = (method: string, url: string) => ctx.api('auditor.test', method, url);

  beforeAll(async () => {
    const secret = (globalThis as any).__saSecret as string;
    t = (await login('sa.test', totp(secret))).json().accessToken;
  });

  it('SUPER_ADMIN không mặc nhiên đọc được hồ sơ mật (404, không phải 403)', async () => {
    expect((await saCall('GET', `/api/v1/prs/${prId}`)).statusCode).toBe(404);
    expect((await saCall('GET', `/api/v1/prs/${normalPrId}`)).statusCode).toBe(200);
  });

  it('bắt buộc lý do đủ dài; hồ sơ không mật hoặc không tồn tại bị từ chối', async () => {
    expect((await saCall('POST', '/api/v1/break-glass', { entity: 'pr', entityId: prId, reason: 'ngắn' })).statusCode).toBe(400);
    expect((await saCall('POST', '/api/v1/break-glass', { entity: 'pr', entityId: prId })).statusCode).toBe(400);
    const nc = await saCall('POST', '/api/v1/break-glass', { entity: 'pr', entityId: normalPrId, reason: REASON });
    expect(nc.statusCode).toBe(422);
    expect(nc.json().error.code).toBe('NOT_CONFIDENTIAL');
    expect((await saCall('POST', '/api/v1/break-glass', { entity: 'pr', entityId: '00000000-0000-4000-8000-000000000000', reason: REASON })).statusCode).toBe(404);
    expect((await ctx.pool.query('SELECT 1 FROM break_glass_access')).rowCount).toBe(0);
  });

  it('người không phải SUPER_ADMIN không dùng được break-glass', async () => {
    expect((await ctx.api('buyer1', 'POST', '/api/v1/break-glass', { entity: 'pr', entityId: prId, reason: REASON })).status).toBe(403);
    expect((await ctx.api('admin', 'POST', '/api/v1/break-glass', { entity: 'pr', entityId: prId, reason: REASON })).status).toBe(403);
  });

  it('nhập lý do: truy cập được hồ sơ, ghi audit kèm lý do và báo cho Auditor', async () => {
    const r = await saCall('POST', '/api/v1/break-glass', { entity: 'pr', entityId: prId, reason: REASON });
    expect(r.statusCode).toBe(201);
    expect(new Date(r.json().expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect((await saCall('GET', `/api/v1/prs/${prId}`)).statusCode).toBe(200);

    const audit = await ctx.pool.query(`SELECT actor_username, after_data FROM audit_logs WHERE action = 'break_glass.access' AND entity_id = $1`, [prId]);
    expect(audit.rowCount).toBe(1);
    expect(audit.rows[0].actor_username).toBe('sa.test');
    expect(audit.rows[0].after_data.reason).toBe(REASON);

    const alerts = (await auditorCall('GET', '/api/v1/notifications/me')).body.items.filter((n: any) => n.event === 'BREAK_GLASS_ACCESS');
    expect(alerts.length).toBe(1);
    expect(alerts[0].body).toContain(REASON);
    // Người khác (không phải Auditor) không nhận cảnh báo
    const other = (await ctx.api('buyer1', 'GET', '/api/v1/notifications/me')).body.items.filter((n: any) => n.event === 'BREAK_GLASS_ACCESS');
    expect(other.length).toBe(0);
  });

  it('Auditor xem được nhật ký break-glass, người thường thì không', async () => {
    const r = await auditorCall('GET', '/api/v1/break-glass');
    expect(r.status).toBe(200);
    expect(r.body.items[0].username).toBe('sa.test');
    expect(r.body.items[0].reason).toBe(REASON);
    expect((await ctx.api('buyer1', 'GET', '/api/v1/break-glass')).status).toBe(403);
  });

  it('áp dụng cho TTMS và hợp đồng mật (cùng cơ chế, mỗi lần ghi audit riêng)', async () => {
    const tt = (await ctx.pool.query(`SELECT id FROM ttms WHERE is_confidential LIMIT 1`)).rows[0].id as string;
    const ctId = (await ctx.pool.query(`UPDATE contracts SET is_confidential = true WHERE id = (SELECT id FROM contracts ORDER BY code LIMIT 1) RETURNING id`)).rows[0].id as string;
    for (const [entity, id, url] of [['ttms', tt, 'ttms'], ['contract', ctId, 'contracts']] as const) {
      expect((await saCall('GET', `/api/v1/${url}/${id}`)).statusCode).toBe(404);
      expect((await saCall('POST', '/api/v1/break-glass', { entity, entityId: id, reason: REASON })).statusCode).toBe(201);
      expect((await saCall('GET', `/api/v1/${url}/${id}`)).statusCode).toBe(200);
    }
    expect((await ctx.pool.query(`SELECT 1 FROM audit_logs WHERE action = 'break_glass.access'`)).rowCount).toBe(3);
    await ctx.pool.query(`UPDATE contracts SET is_confidential = false WHERE id = $1`, [ctId]);
  });

  it('hết hạn thì mất quyền truy cập', async () => {
    await ctx.pool.query(`UPDATE break_glass_access SET expires_at = now() - interval '1 minute'`);
    expect((await saCall('GET', `/api/v1/prs/${prId}`)).statusCode).toBe(404);
    const tt = (await ctx.pool.query(`SELECT id FROM ttms WHERE is_confidential LIMIT 1`)).rows[0].id as string;
    expect((await saCall('GET', `/api/v1/ttms/${tt}`)).statusCode).toBe(404);
  });
});
