import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { decrypt, encrypt, generateTotpSecret, sha256Hex, verifyTotp } from '../../core/crypto.js';
import { AppError, badRequest, forbidden, unauthorized } from '../../core/errors.js';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../../core/password.js';
import { loadPrincipal, type Principal } from '../../core/rbac/policy.js';
import { withTx } from '../../db/pool.js';
import { issueRefreshToken, signAccessToken } from './tokens.js';
import { notifySecurity } from '../notifications/hooks.js';

// Hash giả để cân bằng thời gian phản hồi khi username không tồn tại (chống dò tài khoản).
const DUMMY_HASH = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');

export function userView(p: Principal, extra: { mfaEnabled?: boolean; preferredLanguage?: string; title?: string | null } = {}) {
  return {
    id: p.id, username: p.username, fullName: p.fullName, email: p.email, teamId: p.teamId, departmentId: p.departmentId,
    roles: p.roles, permissions: p.perms, mustChangePassword: p.mustChangePassword,
    mfaEnrollmentRequired: p.roles.includes('SUPER_ADMIN') && !p.mfaEnabled, ...extra,
  };
}

const routes: FastifyPluginAsync = async (app) => {
  const { db, config } = app;

  async function tokensFor(userId: string, meta: { ip?: string; userAgent?: string }, familyId?: string) {
    const refresh = await issueRefreshToken(db, config, userId, meta, familyId);
    return { accessToken: await signAccessToken(config, userId), refreshToken: refresh.token, expiresIn: config.accessTokenTtlSec, tokenType: 'Bearer' };
  }

  async function registerFailure(userId: string, ip?: string) {
    const r = await db.query(
      `UPDATE users SET failed_login_count = CASE WHEN failed_login_count + 1 >= $2 THEN 0 ELSE failed_login_count + 1 END,
              locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
        WHERE id = $1 RETURNING username, locked_until, (locked_until > now()) AS locked`,
      [userId, config.loginMaxFailures, config.loginLockMinutes],
    );
    const u = r.rows[0];
    // Vừa bị khoá (locked_until mới trong khoảng thời gian khoá) -> cảnh báo bảo mật
    if (u?.locked && new Date(u.locked_until).getTime() - Date.now() > (config.loginLockMinutes * 60_000) - 60_000) {
      await notifySecurity(db, 'Tài khoản bị khoá do đăng nhập sai nhiều lần / Account locked after failed logins', u.username,
        `IP: ${ip ?? 'unknown'}`, `lock:${userId}:${new Date(u.locked_until).toISOString()}`);
    }
  }

  app.post('/login', {
    config: { rateLimit: { max: config.loginRateLimitPerMinute, timeWindow: '1 minute' } },
    schema: {
      tags: ['auth'], security: [],
      body: Type.Object({
        username: Type.String({ minLength: 1, maxLength: 60 }),
        password: Type.String({ minLength: 1, maxLength: 128 }),
        otp: Type.Optional(Type.String({ maxLength: 6 })),
      }),
    },
  }, async (req) => {
    const { username, password, otp } = req.body;
    const ctx = auditCtx(req);
    const r = await db.query(
      `SELECT id, username, password_hash, status, locked_until, mfa_enabled, mfa_secret, preferred_language, title,
              (locked_until IS NOT NULL AND locked_until > now()) AS is_locked
         FROM users WHERE lower(username) = lower($1) AND deleted_at IS NULL`,
      [username],
    );
    const u = r.rows[0];
    if (!u) {
      await verifyPassword(password, DUMMY_HASH);
      await writeAudit(db, { ...ctx, actorUsername: username.slice(0, 60), action: 'auth.login_failed', entity: 'user', after: { reason: 'unknown_user' } });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    }
    if (u.is_locked) {
      await writeAudit(db, { ...ctx, actorId: u.id, actorUsername: u.username, action: 'auth.login_blocked', entity: 'user', entityId: u.id, after: { reason: 'locked' } });
      throw new AppError(423, 'ACCOUNT_LOCKED', 'Account is temporarily locked. Please try again later or contact the administrator.');
    }
    const ok = await verifyPassword(password, u.password_hash);
    if (!ok || u.status !== 'active') {
      if (!ok) await registerFailure(u.id, req.ip);
      await writeAudit(db, { ...ctx, actorId: u.id, actorUsername: u.username, action: 'auth.login_failed', entity: 'user', entityId: u.id, after: { reason: ok ? `status_${u.status}` : 'bad_password' } });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    }
    if (u.mfa_enabled) {
      if (!otp) throw new AppError(401, 'MFA_REQUIRED', 'One-time code required');
      if (!config.dataEncryptionKey || !verifyTotp(decrypt(u.mfa_secret, config.dataEncryptionKey), otp)) {
        await registerFailure(u.id, req.ip);
        await writeAudit(db, { ...ctx, actorId: u.id, actorUsername: u.username, action: 'auth.login_failed', entity: 'user', entityId: u.id, after: { reason: 'bad_otp' } });
        throw new AppError(401, 'INVALID_OTP', 'Invalid one-time code');
      }
    }
    await db.query('UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [u.id]);
    const principal = await loadPrincipal(db, u.id);
    if (!principal) throw unauthorized();
    await writeAudit(db, { ...ctx, actorId: u.id, actorUsername: u.username, action: 'auth.login_success', entity: 'user', entityId: u.id });
    const tokens = await tokensFor(u.id, { ip: req.ip, userAgent: ctx.userAgent });
    return { ...tokens, user: userView(principal, { mfaEnabled: u.mfa_enabled, preferredLanguage: u.preferred_language, title: u.title }) };
  });

  app.post('/refresh', {
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    schema: { tags: ['auth'], security: [], body: Type.Object({ refreshToken: Type.String({ minLength: 20, maxLength: 200 }) }) },
  }, async (req) => {
    const hash = sha256Hex(req.body.refreshToken);
    const ctx = auditCtx(req);
    // Phát hiện dùng lại token: thu hồi được COMMIT trước khi trả lỗi (không bị rollback).
    const result = await withTx(db, async (c) => {
      const r = await c.query(
        'SELECT id, user_id, family_id, auth_method, revoked_at, expires_at < now() AS expired FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE',
        [hash],
      );
      const row = r.rows[0];
      if (!row) return { error: 'Invalid refresh token' } as const;
      if (row.revoked_at) {
        // Token đã xoay vòng bị dùng lại -> có thể bị đánh cắp: thu hồi toàn bộ phiên trong family.
        await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL', [row.family_id]);
        await writeAudit(c, { ...ctx, actorId: row.user_id, action: 'auth.refresh_reuse_detected', entity: 'user', entityId: row.user_id });
        return { error: 'Refresh token reuse detected; session revoked' } as const;
      }
      if (row.expired) return { error: 'Refresh token expired' } as const;
      const principal = await loadPrincipal(c, row.user_id);
      if (!principal) return { error: 'Account is not active' } as const;
      // SSO không áp dụng cho SUPER_ADMIN (D-22): nếu vai trò thay đổi sau khi đăng nhập SSO thì buộc đăng nhập lại.
      if (row.auth_method === 'sso_entra' && principal.roles.includes('SUPER_ADMIN')) return { error: 'Super administrators must sign in with password and MFA' } as const;
      const next = await issueRefreshToken(c, config, row.user_id, { ip: req.ip, userAgent: ctx.userAgent }, row.family_id, row.auth_method);
      await c.query('UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1', [row.id, next.id]);
      return { tokens: { accessToken: await signAccessToken(config, row.user_id, row.auth_method), refreshToken: next.token, expiresIn: config.accessTokenTtlSec, tokenType: 'Bearer' } } as const;
    });
    if ('error' in result) throw unauthorized(result.error);
    return result.tokens;
  });

  app.post('/logout', {
    schema: { tags: ['auth'], security: [], body: Type.Object({ refreshToken: Type.String({ minLength: 20, maxLength: 200 }) }) },
  }, async (req, reply) => {
    const r = await db.query(
      `UPDATE refresh_tokens SET revoked_at = now()
        WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1) AND revoked_at IS NULL
        RETURNING user_id`,
      [sha256Hex(req.body.refreshToken)],
    );
    if (r.rowCount) await writeAudit(db, { ...auditCtx(req), actorId: r.rows[0].user_id, action: 'auth.logout', entity: 'user', entityId: r.rows[0].user_id });
    return reply.status(204).send();
  });

  /**
   * Tuỳ chọn hiển thị ở màn hình đăng nhập (công khai, không cần đăng nhập, không lộ thông tin người dùng).
   * rememberPasswordAllowed = công tắc cứng .env ALLOW_REMEMBER_PASSWORD VÀ cài đặt kiểm soát auth.allow_remember_password.
   * Ứng dụng ẩn ô "Ghi nhớ mật khẩu" và xoá mật khẩu đã lưu khi giá trị là false.
   */
  app.get('/login-options', { schema: { tags: ['auth'], security: [] } }, async () => {
    let allowed = config.allowRememberPassword;
    if (allowed) {
      const r = await db.query(`SELECT value FROM system_settings WHERE key = 'auth.allow_remember_password'`);
      // Chưa có dòng cài đặt (DB cũ chưa chạy migration 018): mặc định cho phép như migration.
      allowed = r.rowCount ? r.rows[0].value === true : true;
    }
    return { rememberPasswordAllowed: allowed };
  });

  app.get('/me', { onRequest: [app.authenticate], schema: { tags: ['auth'] } }, async (req) => {
    const p = me(req);
    const u = (await db.query('SELECT mfa_enabled, preferred_language, title FROM users WHERE id = $1', [p.id])).rows[0];
    return userView(p, { mfaEnabled: u.mfa_enabled, preferredLanguage: u.preferred_language, title: u.title });
  });

  app.post('/change-password', {
    onRequest: [app.authenticate],
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      tags: ['auth'],
      body: Type.Object({ currentPassword: Type.String({ minLength: 1, maxLength: 128 }), newPassword: Type.String({ minLength: 1, maxLength: 128 }) }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const { currentPassword, newPassword } = req.body;
    const u = (await db.query('SELECT password_hash FROM users WHERE id = $1', [p.id])).rows[0];
    if (!(await verifyPassword(currentPassword, u.password_hash))) throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
    const problems = checkPasswordPolicy(newPassword);
    if (problems.length) throw badRequest('WEAK_PASSWORD', 'Password does not meet the policy', problems);
    if (currentPassword === newPassword) throw badRequest('PASSWORD_REUSE', 'New password must differ from the current password');
    const hash = await hashPassword(newPassword);
    await withTx(db, async (c) => {
      await c.query('UPDATE users SET password_hash = $2, must_change_password = false, updated_at = now() WHERE id = $1', [p.id, hash]);
      await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'auth.password_changed', entity: 'user', entityId: p.id });
    });
    return reply.status(204).send();
  });

  // ---------- MFA (TOTP) ----------
  function encKey(): string {
    if (!config.dataEncryptionKey) throw new AppError(503, 'MFA_NOT_CONFIGURED', 'MFA is not configured on this server (DATA_ENCRYPTION_KEY missing)');
    return config.dataEncryptionKey;
  }

  app.post('/mfa/setup', { onRequest: [app.authenticate], schema: { tags: ['auth'] } }, async (req) => {
    const p = me(req);
    const key = encKey();
    const secret = generateTotpSecret();
    await db.query('UPDATE users SET mfa_secret = $2 WHERE id = $1 AND mfa_enabled = false', [p.id, encrypt(secret, key)]);
    const label = encodeURIComponent(`Vietbank Procurement 360:${p.username}`);
    return { secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('Vietbank Procurement 360')}` };
  });

  app.post('/mfa/enable', {
    onRequest: [app.authenticate],
    schema: { tags: ['auth'], body: Type.Object({ otp: Type.String({ minLength: 6, maxLength: 6 }) }) },
  }, async (req, reply) => {
    const p = me(req);
    const key = encKey();
    const u = (await db.query('SELECT mfa_secret, mfa_enabled FROM users WHERE id = $1', [p.id])).rows[0];
    if (u.mfa_enabled) throw badRequest('MFA_ALREADY_ENABLED', 'MFA is already enabled');
    if (!u.mfa_secret) throw badRequest('MFA_SETUP_REQUIRED', 'Call /auth/mfa/setup first');
    if (!verifyTotp(decrypt(u.mfa_secret, key), req.body.otp)) throw new AppError(401, 'INVALID_OTP', 'Invalid one-time code');
    await withTx(db, async (c) => {
      await c.query('UPDATE users SET mfa_enabled = true, updated_at = now() WHERE id = $1', [p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'auth.mfa_enabled', entity: 'user', entityId: p.id });
    });
    return reply.status(204).send();
  });

  /** Tắt MFA: cần mật khẩu hiện tại VÀ mã OTP hợp lệ (tránh phiên bị chiếm quyền tự tắt MFA). */
  app.post('/mfa/disable', {
    onRequest: [app.authenticate],
    schema: { tags: ['auth'], body: Type.Object({ password: Type.String({ minLength: 1, maxLength: 200 }), otp: Type.String({ minLength: 6, maxLength: 6 }) }) },
  }, async (req, reply) => {
    const p = me(req);
    const key = encKey();
    if (p.roles.includes('SUPER_ADMIN')) throw forbidden('MFA is mandatory for super administrators and cannot be turned off', 'MFA_MANDATORY');
    const u = (await db.query('SELECT password_hash, mfa_secret, mfa_enabled FROM users WHERE id = $1', [p.id])).rows[0];
    if (!u.mfa_enabled) throw badRequest('MFA_NOT_ENABLED', 'MFA is not enabled');
    if (!(await verifyPassword(req.body.password, u.password_hash))) throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
    if (!verifyTotp(decrypt(u.mfa_secret, key), req.body.otp)) throw new AppError(401, 'INVALID_OTP', 'Invalid one-time code');
    await withTx(db, async (c) => {
      await c.query('UPDATE users SET mfa_enabled = false, mfa_secret = NULL, updated_at = now() WHERE id = $1', [p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'auth.mfa_disabled', entity: 'user', entityId: p.id });
    });
    return reply.status(204).send();
  });
};

export default routes;
