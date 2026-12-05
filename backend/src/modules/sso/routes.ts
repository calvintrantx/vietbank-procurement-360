/**
 * Đăng nhập một lần Microsoft Entra ID (OIDC Authorization Code + PKCE), chạy song song với đăng nhập username/mật khẩu.
 *
 * Luồng: web app -> GET /auth/sso/entra/start (302 tới Entra) -> người dùng đăng nhập Microsoft
 *        -> GET /auth/sso/entra/callback (backend đổi code, xác minh id_token, ánh xạ tài khoản)
 *        -> 302 về APP_BASE_URL/#/sso?ticket=... -> web app POST /auth/sso/exchange -> nhận access/refresh token như /auth/login.
 *
 * Token Entra không bao giờ tới trình duyệt; vé trao đổi dùng một lần, sống 60 giây, DB chỉ lưu hash.
 * SUPER_ADMIN không được đăng nhập SSO (D-22: tài khoản break-glass chỉ đăng nhập cục bộ + TOTP).
 * Không tạo tài khoản tự động: người dùng phải được Admin tạo trước trong ứng dụng (phân quyền vẫn do ứng dụng quản lý).
 */
import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { randomToken, sha256Hex } from '../../core/crypto.js';
import { AppError, unauthorized } from '../../core/errors.js';
import { loadPrincipal } from '../../core/rbac/policy.js';
import { withTx } from '../../db/pool.js';
import { userView } from '../auth/routes.js';
import { issueRefreshToken, signAccessToken } from '../auth/tokens.js';
import { appBaseUrl } from '../notifications/engine.js';
import { authorizeUrl, EntraError, exchangeCode, pkcePair, verifyIdToken, type EntraIdentity } from './entra.js';

const STATE_TTL_SEC = 600;
const TICKET_TTL_SEC = 60;

const routes: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const entra = config.entra;

  /** Cho màn hình đăng nhập biết có hiển thị nút "Đăng nhập bằng Microsoft" không. Không lộ tenant/client id. */
  app.get('/config', { schema: { tags: ['auth'], security: [] } }, async () => ({
    enabled: !!entra, providers: entra ? [{ code: 'entra', label: 'Microsoft' }] : [],
  }));

  const loginRedirect = (code: string) => `${appBaseUrl()}/#/login?sso_error=${encodeURIComponent(code)}`;

  app.get('/entra/start', {
    config: { rateLimit: { max: config.loginRateLimitPerMinute * 3, timeWindow: '1 minute' } },
    schema: { tags: ['auth'], security: [], querystring: Type.Object({ login_hint: Type.Optional(Type.String({ maxLength: 200 })) }) },
  }, async (req, reply) => {
    if (!entra) throw new AppError(404, 'SSO_DISABLED', 'Single sign-on is not configured');
    const state = randomToken(32);
    const nonce = randomToken(24);
    const { verifier, challenge } = pkcePair();
    let url: string;
    try {
      url = await authorizeUrl(entra, { state, nonce, challenge, loginHint: req.query.login_hint });
    } catch (e) {
      req.log.warn({ code: (e as EntraError).code }, 'Entra discovery failed');
      return reply.redirect(loginRedirect('SSO_IDP_UNAVAILABLE'), 302);
    }
    await db.query('DELETE FROM sso_login_states WHERE expires_at < now()');
    await db.query(
      `INSERT INTO sso_login_states (state_hash, nonce, code_verifier, created_ip, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
      [sha256Hex(state), nonce, verifier, req.ip, STATE_TTL_SEC]);
    return reply.redirect(url, 302);
  });

  app.get('/entra/callback', {
    config: { rateLimit: { max: config.loginRateLimitPerMinute * 3, timeWindow: '1 minute' } },
    schema: {
      tags: ['auth'], security: [],
      querystring: Type.Object({
        code: Type.Optional(Type.String({ maxLength: 4000 })), state: Type.Optional(Type.String({ maxLength: 200 })),
        error: Type.Optional(Type.String({ maxLength: 200 })), error_description: Type.Optional(Type.String({ maxLength: 2000 })),
      }),
    },
  }, async (req, reply) => {
    if (!entra) throw new AppError(404, 'SSO_DISABLED', 'Single sign-on is not configured');
    const ctx = auditCtx(req);
    const fail = async (code: string, detail: Record<string, unknown> = {}, userId: string | null = null, username: string | null = null) => {
      await withTx(db, (c) => writeAudit(c, { ...ctx, actorId: userId, actorUsername: username, action: 'auth.sso_failed', entity: 'user', entityId: userId, after: { provider: 'entra', reason: code, ...detail } }));
      return reply.redirect(loginRedirect(code), 302);
    };
    const { code, state, error } = req.query;
    if (!state) return fail('SSO_INVALID_STATE');
    // State dùng một lần: xoá ngay khi đọc (chống replay callback).
    const st = (await db.query('DELETE FROM sso_login_states WHERE state_hash = $1 RETURNING nonce, code_verifier, expires_at > now() AS valid', [sha256Hex(state)])).rows[0];
    if (!st || !st.valid) return fail('SSO_INVALID_STATE');
    if (error) return fail('SSO_CANCELLED', { idp_error: error.slice(0, 60) });
    if (!code) return fail('SSO_INVALID_STATE');

    let id: EntraIdentity;
    try {
      const idToken = await exchangeCode(entra, code, st.code_verifier);
      id = await verifyIdToken(entra, idToken, st.nonce);
    } catch (e) {
      const ec = e instanceof EntraError ? e.code : 'UNKNOWN';
      req.log.warn({ code: ec }, 'Entra SSO verification failed');
      return fail(ec === 'IDP_UNREACHABLE' || ec === 'IDP_DISCOVERY_FAILED' ? 'SSO_IDP_UNAVAILABLE' : 'SSO_TOKEN_INVALID', { check: ec });
    }

    // Ánh xạ tài khoản: theo oid đã liên kết; lần đầu có thể liên kết theo email/UPN trong tenant đã ghim.
    const userSql = `SELECT id, username, status, entra_oid, (locked_until IS NOT NULL AND locked_until > now()) AS is_locked FROM users WHERE deleted_at IS NULL`;
    let u = (await db.query(`${userSql} AND entra_oid = $1`, [id.oid])).rows[0];
    let linked = false;
    if (!u && entra.autoLinkByEmail && id.email) {
      const cand = (await db.query(`${userSql} AND lower(email) = $1`, [id.email])).rows[0];
      if (cand && cand.entra_oid && cand.entra_oid !== id.oid) return fail('SSO_ACCOUNT_LINKED_ELSEWHERE', {}, cand.id, cand.username);
      if (cand) { u = cand; linked = true; }
    }
    if (!u) return fail('SSO_NO_ACCOUNT', { email_present: !!id.email });
    if (u.is_locked) return fail('SSO_ACCOUNT_LOCKED', {}, u.id, u.username);
    if (u.status !== 'active') return fail('SSO_ACCOUNT_INACTIVE', { status: u.status }, u.id, u.username);
    const principal = await loadPrincipal(db, u.id);
    if (!principal) return fail('SSO_ACCOUNT_INACTIVE', {}, u.id, u.username);
    if (principal.roles.includes('SUPER_ADMIN')) return fail('SSO_NOT_ALLOWED_FOR_ROLE', { role: 'SUPER_ADMIN' }, u.id, u.username);

    const ticket = randomToken(32);
    await withTx(db, async (c) => {
      if (linked) {
        await c.query('UPDATE users SET entra_oid = $2, entra_linked_at = now(), updated_at = now() WHERE id = $1 AND entra_oid IS NULL', [u.id, id.oid]);
        await writeAudit(c, { ...ctx, actorId: u.id, actorUsername: u.username, action: 'auth.sso_linked', entity: 'user', entityId: u.id, after: { provider: 'entra', oid: id.oid, matched_by: 'email' } });
      }
      await c.query('DELETE FROM sso_tickets WHERE expires_at < now() - interval \'1 hour\'');
      await c.query(`INSERT INTO sso_tickets (ticket_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))`, [sha256Hex(ticket), u.id, TICKET_TTL_SEC]);
    });
    return reply.redirect(`${appBaseUrl()}/#/sso?ticket=${encodeURIComponent(ticket)}`, 302);
  });

  app.post('/exchange', {
    config: { rateLimit: { max: config.loginRateLimitPerMinute, timeWindow: '1 minute' } },
    schema: { tags: ['auth'], security: [], body: Type.Object({ ticket: Type.String({ minLength: 20, maxLength: 200 }) }) },
  }, async (req) => {
    if (!entra) throw new AppError(404, 'SSO_DISABLED', 'Single sign-on is not configured');
    const ctx = auditCtx(req);
    const row = (await db.query(
      `UPDATE sso_tickets SET used_at = now() WHERE ticket_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
      [sha256Hex(req.body.ticket)])).rows[0];
    if (!row) throw new AppError(401, 'SSO_TICKET_INVALID', 'Sign-in link expired or already used; please sign in again');
    const principal = await loadPrincipal(db, row.user_id);
    if (!principal) throw unauthorized('Account is not active');
    if (principal.roles.includes('SUPER_ADMIN')) throw new AppError(403, 'SSO_NOT_ALLOWED_FOR_ROLE', 'Super administrators must sign in with password and MFA');
    const u = (await db.query('SELECT mfa_enabled, preferred_language, title FROM users WHERE id = $1', [principal.id])).rows[0];
    const refresh = await withTx(db, async (c) => {
      await c.query('UPDATE users SET failed_login_count = 0, last_login_at = now() WHERE id = $1', [principal.id]);
      await writeAudit(c, { ...ctx, actorId: principal.id, actorUsername: principal.username, action: 'auth.login_success', entity: 'user', entityId: principal.id, after: { method: 'sso_entra' } });
      return issueRefreshToken(c, config, principal.id, { ip: req.ip, userAgent: ctx.userAgent }, undefined, 'sso_entra');
    });
    return {
      accessToken: await signAccessToken(config, principal.id, 'sso_entra'), refreshToken: refresh.token, expiresIn: config.accessTokenTtlSec, tokenType: 'Bearer',
      user: userView({ ...principal, mustChangePassword: false }, { mfaEnabled: u.mfa_enabled, preferredLanguage: u.preferred_language, title: u.title }),
      authMethod: 'sso_entra',
    };
  });
};

export default routes;
