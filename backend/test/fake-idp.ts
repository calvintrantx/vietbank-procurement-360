/**
 * IdP giả lập Microsoft Entra ID (chỉ dùng cho kiểm thử): discovery v2.0, JWKS, token endpoint (authorization_code + PKCE).
 * Mô phỏng cấu trúc URL và claim của Entra (iss .../{tid}/v2.0, tid, oid, preferred_username, scp). KHÔNG phải tenant thật:
 * kết quả test với IdP này không chứng minh cấu hình app registration / consent / Copilot trên tenant Vietbank.
 */
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type JWK, type CryptoKey } from 'jose';

export interface FakeIdp {
  authority: string;
  tenantId: string;
  issuer: string;
  /** Đăng ký code cho lần đổi tiếp theo; id_token sẽ mang claims + nonce. */
  registerCode(code: string, v: { challenge: string; nonce: string; claims: Record<string, unknown>; redirectUri: string }): void;
  /** Ký token tuỳ ý (access token API hoặc id_token) bằng khoá của tenant, hoặc khoá lạ (rogue). */
  sign(claims: Record<string, unknown>, opts?: { rogue?: boolean; expiresIn?: string | number; issuer?: string }): Promise<string>;
  tokenRequests: Record<string, string>[];
  close(): Promise<void>;
}

export async function startFakeIdp(tenantId: string, clientId: string, clientSecret: string): Promise<FakeIdp> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  const rogue = await generateKeyPair('RS256', { extractable: true });
  const kid = randomUUID();
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  const codes = new Map<string, { challenge: string; nonce: string; claims: Record<string, unknown>; redirectUri: string }>();
  const tokenRequests: Record<string, string>[] = [];
  let base = '';

  const signWith = async (key: CryptoKey, k: string, claims: Record<string, unknown>, expiresIn: string | number = '1h', issuer?: string) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: k, typ: 'JWT' }).setIssuer(issuer ?? `${base}/${tenantId}/v2.0`)
      .setIssuedAt().setExpirationTime(expiresIn).sign(key);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', base);
    const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && url.pathname === `/${tenantId}/v2.0/.well-known/openid-configuration`) {
      return send(200, {
        issuer: `${base}/${tenantId}/v2.0`,
        authorization_endpoint: `${base}/${tenantId}/oauth2/v2.0/authorize`,
        token_endpoint: `${base}/${tenantId}/oauth2/v2.0/token`,
        jwks_uri: `${base}/${tenantId}/discovery/v2.0/keys`,
      });
    }
    if (req.method === 'GET' && url.pathname === `/${tenantId}/discovery/v2.0/keys`) return send(200, { keys: [jwk] });
    if (req.method === 'POST' && url.pathname === `/${tenantId}/oauth2/v2.0/token`) {
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', async () => {
        const f = Object.fromEntries(new URLSearchParams(raw));
        tokenRequests.push(f);
        if (f.client_id !== clientId || f.client_secret !== clientSecret) return send(401, { error: 'invalid_client' });
        const c = codes.get(f.code);
        codes.delete(f.code);
        if (!c || f.grant_type !== 'authorization_code') return send(400, { error: 'invalid_grant' });
        if (f.redirect_uri !== c.redirectUri) return send(400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' });
        const challenge = createHash('sha256').update(f.code_verifier ?? '').digest('base64url');
        if (challenge !== c.challenge) return send(400, { error: 'invalid_grant', error_description: 'PKCE verification failed' });
        const idToken = await signWith(privateKey, kid, { aud: clientId, tid: tenantId, nonce: c.nonce, ...c.claims });
        send(200, { token_type: 'Bearer', id_token: idToken, access_token: 'opaque-not-used', expires_in: 3600 });
      });
      return;
    }
    send(404, { error: 'not_found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    authority: base, tenantId, issuer: `${base}/${tenantId}/v2.0`, tokenRequests,
    registerCode: (code, v) => { codes.set(code, v); },
    sign: (claims, opts = {}) => opts.rogue
      ? signWith(rogue.privateKey, kid, claims, opts.expiresIn, opts.issuer)
      : signWith(privateKey, kid, claims, opts.expiresIn, opts.issuer),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
