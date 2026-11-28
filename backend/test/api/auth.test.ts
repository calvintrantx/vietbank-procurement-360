import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totp } from '../../src/core/crypto.js';
import { hashPassword } from '../../src/core/password.js';
import { closeCtx, createCtx, PASSWORD, type Ctx } from '../helpers.js';

let ctx: Ctx;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

const login = (username: string, password: string, otp?: string) =>
  ctx.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password, ...(otp ? { otp } : {}) } });

describe('authentication', () => {
  it('logs in with valid credentials and returns roles & permissions', async () => {
    const r = await login('buyer1', PASSWORD);
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.accessToken).toBeTruthy();
    expect(b.refreshToken).toBeTruthy();
    expect(b.user.roles).toEqual(['PURCHASER']);
    expect(b.user.permissions['pr.read']).toBe('own');
    expect(b.user).not.toHaveProperty('password_hash');
  });

  it('username is case-insensitive', async () => {
    expect((await login('BUYER1', PASSWORD)).statusCode).toBe(200);
  });

  it('returns the same error for unknown user and wrong password (no account enumeration)', async () => {
    const a = await login('nobody', PASSWORD);
    const b = await login('buyer2', 'Wrong@Password123');
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().error.code).toBe('INVALID_CREDENTIALS');
    expect(b.json().error.code).toBe('INVALID_CREDENTIALS');
    expect(a.json().error.message).toBe(b.json().error.message);
  });

  it('locks the account after 5 failures and records audit', async () => {
    for (let i = 0; i < 5; i++) expect((await login('buyer4', 'Wrong@Password123')).statusCode).toBe(401);
    const locked = await login('buyer4', PASSWORD);
    expect(locked.statusCode).toBe(423);
    expect(locked.json().error.code).toBe('ACCOUNT_LOCKED');
    const audit = await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE actor_username = 'buyer4' AND action = 'auth.login_failed'`);
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(5);
    // Cảnh báo bảo mật tới Quản trị hệ thống và Kiểm toán (một lần cho mỗi lần khoá)
    for (const u of ['admin', 'auditor']) {
      const alerts = (await ctx.api(u, 'GET', '/api/v1/notifications/me')).body.items.filter((n: any) => n.event === 'SECURITY_ALERT' && n.body.includes('buyer4'));
      expect(alerts, u).toHaveLength(1);
    }
    // Admin mở khoá
    const id = await ctx.userId('buyer4');
    const un = await ctx.api('admin', 'PATCH', `/api/v1/users/${id}`, { unlock: true });
    expect(un.status).toBe(200);
    expect((await login('buyer4', PASSWORD)).statusCode).toBe(200);
  });

  it('rejects requests without or with a tampered token', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/v1/prs' })).statusCode).toBe(401);
    const t = await ctx.token('buyer1');
    const tampered = t.slice(0, -3) + (t.endsWith('aaa') ? 'bbb' : 'aaa');
    const r = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: `Bearer ${tampered}` } });
    expect(r.statusCode).toBe(401);
  });

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const first = (await login('buyer2', PASSWORD)).json();
    const r1 = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: first.refreshToken } });
    expect(r1.statusCode).toBe(200);
    const second = r1.json();
    expect(second.refreshToken).not.toBe(first.refreshToken);
    // dùng lại token cũ -> bị phát hiện, toàn bộ phiên bị thu hồi
    const reuse = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: first.refreshToken } });
    expect(reuse.statusCode).toBe(401);
    const after = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: second.refreshToken } });
    expect(after.statusCode).toBe(401);
  });

  it('logout revokes the refresh token', async () => {
    const s = (await login('buyer3', PASSWORD)).json();
    expect((await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/logout', payload: { refreshToken: s.refreshToken } })).statusCode).toBe(204);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: s.refreshToken } })).statusCode).toBe(401);
  });

  it('change password enforces policy and revokes sessions', async () => {
    const weak = await ctx.api('legal', 'POST', '/api/v1/auth/change-password', { currentPassword: PASSWORD, newPassword: 'weak' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('WEAK_PASSWORD');
    const wrong = await ctx.api('legal', 'POST', '/api/v1/auth/change-password', { currentPassword: 'Nope@12345678', newPassword: 'New@Password2027' });
    expect(wrong.status).toBe(401);
    const ok = await ctx.api('legal', 'POST', '/api/v1/auth/change-password', { currentPassword: PASSWORD, newPassword: 'New@Password2027' });
    expect(ok.status).toBe(204);
    expect((await login('legal', 'New@Password2027')).statusCode).toBe(200);
    expect((await login('legal', PASSWORD)).statusCode).toBe(401);
    // khôi phục cho các bộ test khác
    await ctx.pool.query(`UPDATE users SET password_hash = $1 WHERE username = 'legal'`, [await hashPassword(PASSWORD)]);
  });

  it('blocks a must-change-password account until the password is changed', async () => {
    await ctx.pool.query(`UPDATE users SET must_change_password = true WHERE username = 'contract.owner'`);
    try {
      const blocked = await ctx.api('contract.owner', 'GET', '/api/v1/prs');
      expect(blocked.status).toBe(403);
      expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
      const meRes = await ctx.api('contract.owner', 'GET', '/api/v1/auth/me');
      expect(meRes.status).toBe(200);
      expect(meRes.body.mustChangePassword).toBe(true);
      const changed = await ctx.api('contract.owner', 'POST', '/api/v1/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Changed@Pass2027' });
      expect(changed.status).toBe(204);
      expect((await ctx.api('contract.owner', 'GET', '/api/v1/prs')).status).toBe(200);
    } finally {
      await ctx.pool.query(`UPDATE users SET must_change_password = false, password_hash = $1 WHERE username = 'contract.owner'`, [await hashPassword(PASSWORD)]);
    }
  });

  it('supports TOTP MFA end to end', async () => {
    const setup = await ctx.api('finance', 'POST', '/api/v1/auth/mfa/setup');
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const stored = await ctx.pool.query(`SELECT mfa_secret FROM users WHERE username = 'finance'`);
    expect(stored.rows[0].mfa_secret).not.toContain(setup.body.secret); // mã hoá at-rest
    expect((await ctx.api('finance', 'POST', '/api/v1/auth/mfa/enable', { otp: '000000' })).status).toBe(401);
    expect((await ctx.api('finance', 'POST', '/api/v1/auth/mfa/enable', { otp: totp(setup.body.secret) })).status).toBe(204);
    const noOtp = await login('finance', PASSWORD);
    expect(noOtp.statusCode).toBe(401);
    expect(noOtp.json().error.code).toBe('MFA_REQUIRED');
    expect((await login('finance', PASSWORD, '123456')).statusCode).toBe(401);
    expect((await login('finance', PASSWORD, totp(setup.body.secret))).statusCode).toBe(200);
    await ctx.pool.query(`UPDATE users SET mfa_enabled = false, mfa_secret = NULL WHERE username = 'finance'`);
  });

  it('turns MFA off only with the password and a valid code; admin can reset a user who lost the device', async () => {
    const setup = await ctx.api('finance', 'POST', '/api/v1/auth/mfa/setup');
    expect((await ctx.api('finance', 'POST', '/api/v1/auth/mfa/enable', { otp: totp(setup.body.secret) })).status).toBe(204);
    expect((await ctx.api('finance', 'POST', '/api/v1/auth/mfa/disable', { password: 'sai-mat-khau', otp: totp(setup.body.secret) })).body.error.code).toBe('INVALID_CREDENTIALS');
    expect((await ctx.api('finance', 'POST', '/api/v1/auth/mfa/disable', { password: PASSWORD, otp: '000000' })).body.error.code).toBe('INVALID_OTP');
    expect((await ctx.api('finance', 'POST', '/api/v1/auth/mfa/disable', { password: PASSWORD, otp: totp(setup.body.secret) })).status).toBe(204);
    expect((await ctx.api('finance', 'POST', '/api/v1/auth/mfa/disable', { password: PASSWORD, otp: totp(setup.body.secret) })).body.error.code).toBe('MFA_NOT_ENABLED');
    expect((await login('finance', PASSWORD)).statusCode).toBe(200);
    // đặt lại do quản trị
    const s2 = await ctx.api('finance', 'POST', '/api/v1/auth/mfa/setup');
    await ctx.api('finance', 'POST', '/api/v1/auth/mfa/enable', { otp: totp(s2.body.secret) });
    const fid = await ctx.userId('finance');
    expect((await ctx.api('finance', 'POST', `/api/v1/users/${fid}/mfa-reset`, { reason: 'Tự đặt lại' })).status).toBe(403);
    expect((await ctx.api('buyer1', 'POST', `/api/v1/users/${fid}/mfa-reset`, { reason: 'Không có quyền' })).status).toBe(403);
    const ok = await ctx.api('admin', 'POST', `/api/v1/users/${fid}/mfa-reset`, { reason: 'Mất điện thoại, đã xác minh qua trưởng phòng' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await login('finance', PASSWORD)).statusCode).toBe(200);
    expect((await ctx.api('admin', 'POST', `/api/v1/users/${fid}/mfa-reset`, { reason: 'Lần hai' })).body.error.code).toBe('MFA_NOT_ENABLED');
    const audit = await ctx.pool.query(`SELECT action FROM audit_logs WHERE entity_id = $1 AND action IN ('auth.mfa_disabled','user.mfa_reset') ORDER BY id`, [fid]);
    expect(audit.rows.map((r) => r.action)).toEqual(['auth.mfa_disabled', 'user.mfa_reset']);
  });

  it('applies security headers', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/health' });
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBeDefined();
  });

  it('rate-limits login attempts', async () => {
    const strict = await createCtx({ LOGIN_RATE_LIMIT_PER_MIN: '3' });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await strict.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'x', password: 'y' } })).statusCode);
    }
    expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
    expect(codes[4]).toBe(429);
    await closeCtx(strict);
  });
});
