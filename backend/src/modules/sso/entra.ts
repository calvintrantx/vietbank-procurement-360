/**
 * Microsoft Entra ID (OIDC v2.0): discovery, đổi authorization code (PKCE + client secret), xác minh id_token và access token
 * (token Microsoft 365 Copilot gửi tới API plugin). Không có secret trong mã: tất cả đến từ AppConfig.entra (biến môi trường).
 *
 * Quy tắc xác minh (fail closed):
 *  - Chữ ký RS256 theo JWKS của tenant (lấy từ discovery, tự xoay khoá theo `kid`).
 *  - `iss` đúng tenant đã ghim; `tid` == ENTRA_TENANT_ID (không nhận tenant khác, không nhận "common").
 *  - id_token: `aud` == client id, `nonce` khớp phiên đăng nhập.
 *  - access token API: `aud` thuộc ENTRA_API_AUDIENCE, bắt buộc là token uỷ quyền (có `scp`) chứa ENTRA_COPILOT_SCOPE;
 *    token ứng dụng (app-only, chỉ có `roles`) bị từ chối vì không gắn với một người dùng cụ thể.
 *  - `oid` (GUID) là khoá liên kết người dùng; không dùng email/UPN làm khoá lâu dài.
 */
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { createHash } from 'node:crypto';
import type { EntraConfig } from '../../config.js';
import { randomToken } from '../../core/crypto.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const HTTP_TIMEOUT_MS = 10_000;

export class EntraError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

export interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }

const discoveryCache = new Map<string, { at: number; doc: Discovery }>();
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** Xoá cache (dùng trong test khi IdP giả lập đổi cổng). */
export function resetEntraCaches() { discoveryCache.clear(); jwksCache.clear(); }

export const tenantBase = (cfg: EntraConfig) => `${cfg.authority}/${cfg.tenantId}`;

export async function discovery(cfg: EntraConfig): Promise<Discovery> {
  const url = `${tenantBase(cfg)}/v2.0/.well-known/openid-configuration`;
  const hit = discoveryCache.get(url);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL_MS) return hit.doc;
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS), headers: { accept: 'application/json' } });
  } catch {
    throw new EntraError('IDP_UNREACHABLE', 'Cannot reach the identity provider');
  }
  if (!res.ok) throw new EntraError('IDP_DISCOVERY_FAILED', `Discovery returned HTTP ${res.status}`);
  const doc = await res.json() as Partial<Discovery>;
  for (const k of ['issuer', 'authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    if (typeof doc[k] !== 'string' || !doc[k]) throw new EntraError('IDP_DISCOVERY_FAILED', `Discovery document lacks ${k}`);
  }
  // Issuer phải thuộc đúng tenant đã ghim (chống trỏ discovery sang tenant khác).
  if (!doc.issuer!.toLowerCase().includes(cfg.tenantId)) throw new EntraError('IDP_DISCOVERY_FAILED', 'Discovery issuer does not match the configured tenant');
  const out = doc as Discovery;
  discoveryCache.set(url, { at: Date.now(), doc: out });
  return out;
}

function jwks(uri: string) {
  let set = jwksCache.get(uri);
  if (!set) {
    set = createRemoteJWKSet(new URL(uri), { timeoutDuration: HTTP_TIMEOUT_MS, cooldownDuration: 30_000, cacheMaxAge: DISCOVERY_TTL_MS });
    jwksCache.set(uri, set);
  }
  return set;
}

// ---------------- PKCE / state ----------------
export function pkcePair() {
  const verifier = randomToken(48);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export async function authorizeUrl(cfg: EntraConfig, p: { state: string; nonce: string; challenge: string; loginHint?: string }) {
  const d = await discovery(cfg);
  const u = new URL(d.authorization_endpoint);
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', cfg.redirectUri);
  u.searchParams.set('response_mode', 'query');
  u.searchParams.set('scope', 'openid profile email');
  u.searchParams.set('state', p.state);
  u.searchParams.set('nonce', p.nonce);
  u.searchParams.set('code_challenge', p.challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  if (p.loginHint) u.searchParams.set('login_hint', p.loginHint);
  return u.toString();
}

/** Đổi authorization code lấy id_token (server-to-server, kèm client secret và PKCE verifier). */
export async function exchangeCode(cfg: EntraConfig, code: string, verifier: string): Promise<string> {
  const d = await discovery(cfg);
  const body = new URLSearchParams({
    client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: 'authorization_code',
    code, redirect_uri: cfg.redirectUri, code_verifier: verifier, scope: 'openid profile email',
  });
  let res: Response;
  try {
    res = await fetch(d.token_endpoint, {
      method: 'POST', body, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    });
  } catch {
    throw new EntraError('IDP_UNREACHABLE', 'Cannot reach the identity provider token endpoint');
  }
  const json = await res.json().catch(() => ({})) as { id_token?: unknown; error?: unknown };
  // Không đưa nguyên văn lỗi IdP ra ngoài (có thể chứa trace id nội bộ); chỉ mã lỗi chuẩn OAuth.
  if (!res.ok) throw new EntraError('IDP_CODE_REJECTED', `Token endpoint rejected the code (${typeof json.error === 'string' ? json.error.slice(0, 60) : res.status})`);
  if (typeof json.id_token !== 'string') throw new EntraError('IDP_CODE_REJECTED', 'Token endpoint returned no id_token');
  return json.id_token;
}

export interface EntraIdentity {
  oid: string;
  tid: string;
  /** email hoặc UPN (preferred_username), chữ thường; chỉ dùng cho liên kết lần đầu. */
  email: string | null;
  name: string | null;
}

function identityOf(cfg: EntraConfig, payload: JWTPayload): EntraIdentity {
  const tid = String(payload.tid ?? '').toLowerCase();
  if (tid !== cfg.tenantId) throw new EntraError('WRONG_TENANT', 'Token was issued for another tenant');
  const oid = String(payload.oid ?? '');
  if (!GUID.test(oid)) throw new EntraError('NO_OBJECT_ID', 'Token has no valid oid claim');
  const mail = [payload.email, payload.preferred_username, payload.upn].find((v) => typeof v === 'string' && v.includes('@')) as string | undefined;
  return { oid: oid.toLowerCase(), tid, email: mail ? mail.trim().toLowerCase() : null, name: typeof payload.name === 'string' ? payload.name : null };
}

function mapJoseError(e: unknown, fallback: string): never {
  if (e instanceof EntraError) throw e;
  const code = (e as { code?: string })?.code ?? '';
  if (code === 'ERR_JWT_EXPIRED') throw new EntraError('TOKEN_EXPIRED', 'Token expired');
  if (code === 'ERR_JWT_CLAIM_VALIDATION_FAILED') {
    const claim = (e as { claim?: string }).claim;
    throw new EntraError(claim === 'aud' ? 'WRONG_AUDIENCE' : claim === 'iss' ? 'WRONG_ISSUER' : 'INVALID_CLAIM', `Token claim ${claim ?? ''} is invalid`);
  }
  if (code === 'ERR_JWKS_NO_MATCHING_KEY' || code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED') throw new EntraError('BAD_SIGNATURE', 'Token signature is not valid for this tenant');
  if (code === 'ERR_JWKS_TIMEOUT') throw new EntraError('IDP_UNREACHABLE', 'Cannot load the identity provider keys');
  throw new EntraError(fallback, 'Token is not valid');
}

/** Xác minh id_token sau khi đổi code. */
export async function verifyIdToken(cfg: EntraConfig, idToken: string, nonce: string): Promise<EntraIdentity> {
  const d = await discovery(cfg);
  try {
    const { payload } = await jwtVerify(idToken, jwks(d.jwks_uri), {
      issuer: d.issuer, audience: cfg.clientId, algorithms: ['RS256'], clockTolerance: 60,
    });
    if (payload.nonce !== nonce) throw new EntraError('NONCE_MISMATCH', 'id_token nonce does not match the login request');
    return identityOf(cfg, payload);
  } catch (e) {
    mapJoseError(e, 'INVALID_ID_TOKEN');
  }
}

export interface ApiIdentity extends EntraIdentity { scopes: string[]; appId: string | null }

/** Xác minh access token do Microsoft 365 Copilot (qua OAuth plugin vault) gửi tới /copilot/*. */
export async function verifyApiToken(cfg: EntraConfig, token: string): Promise<ApiIdentity> {
  if (!cfg.apiAudiences.length) throw new EntraError('COPILOT_API_NOT_CONFIGURED', 'ENTRA_API_AUDIENCE is not configured');
  const d = await discovery(cfg);
  // Entra phát token API ở dạng v2 (iss .../v2.0) hoặc v1 (iss https://sts.windows.net/<tid>/) tuỳ accessTokenAcceptedVersion của app.
  const issuers = [d.issuer, `https://sts.windows.net/${cfg.tenantId}/`];
  try {
    const { payload } = await jwtVerify(token, jwks(d.jwks_uri), {
      issuer: issuers, audience: cfg.apiAudiences, algorithms: ['RS256'], clockTolerance: 60,
    });
    const scp = typeof payload.scp === 'string' ? payload.scp.split(' ').filter(Boolean) : [];
    if (!scp.length) throw new EntraError('APP_ONLY_TOKEN', 'Delegated user token required (app-only tokens are not accepted)');
    if (!scp.includes(cfg.copilotScope)) throw new EntraError('MISSING_SCOPE', `Token lacks the ${cfg.copilotScope} scope`);
    const id = identityOf(cfg, payload);
    const appId = typeof payload.azp === 'string' ? payload.azp : typeof payload.appid === 'string' ? payload.appid : null;
    return { ...id, scopes: scp, appId };
  } catch (e) {
    mapJoseError(e, 'INVALID_ACCESS_TOKEN');
  }
}
