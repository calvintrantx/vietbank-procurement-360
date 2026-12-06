import { SignJWT, jwtVerify } from 'jose';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../../config.js';
import type { DbClient } from '../../db/pool.js';
import { randomToken, sha256Hex } from '../../core/crypto.js';

const key = (cfg: AppConfig) => new TextEncoder().encode(cfg.jwtSecret);

export type AuthMethod = 'password' | 'sso_entra';

/** Access token ngắn hạn (mặc định 15 phút), chỉ chứa sub (+ amr khi đăng nhập SSO); quyền luôn đọc lại từ DB. */
export async function signAccessToken(cfg: AppConfig, userId: string, method: AuthMethod = 'password'): Promise<string> {
  return new SignJWT(method === 'sso_entra' ? { typ: 'access', amr: ['sso_entra'] } : { typ: 'access' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(cfg.jwtIssuer)
    .setAudience('vbp360-api')
    .setIssuedAt()
    .setJti(randomUUID())
    .setExpirationTime(`${cfg.accessTokenTtlSec}s`)
    .sign(key(cfg));
}

export async function verifyAccessToken(cfg: AppConfig, token: string): Promise<string> {
  return (await verifyAccessTokenClaims(cfg, token)).sub;
}

export async function verifyAccessTokenClaims(cfg: AppConfig, token: string): Promise<{ sub: string; method: AuthMethod }> {
  const { payload } = await jwtVerify(token, key(cfg), {
    issuer: cfg.jwtIssuer, audience: 'vbp360-api', algorithms: ['HS256'],
  });
  if (payload.typ !== 'access' || typeof payload.sub !== 'string') throw new Error('Invalid token type');
  return { sub: payload.sub, method: Array.isArray(payload.amr) && payload.amr.includes('sso_entra') ? 'sso_entra' : 'password' };
}

/** Refresh token: chuỗi ngẫu nhiên, DB chỉ lưu SHA-256. Xoay vòng mỗi lần dùng; dùng lại token cũ -> thu hồi cả "family". */
export async function issueRefreshToken(
  db: DbClient, cfg: AppConfig, userId: string, meta: { ip?: string; userAgent?: string }, familyId: string = randomUUID(),
  method: AuthMethod = 'password',
): Promise<{ token: string; id: string }> {
  const token = randomToken(48);
  const r = await db.query<{ id: string }>(
    `INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, created_ip, user_agent, auth_method)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4), $5, $6, $7) RETURNING id`,
    [userId, familyId, sha256Hex(token), cfg.refreshTokenTtlSec, meta.ip ?? null, meta.userAgent?.slice(0, 300) ?? null, method],
  );
  return { token, id: r.rows[0].id };
}
