import { describe, expect, it } from 'vitest';
import { canonicalJson, computeAuditHash, diff, GENESIS_HASH } from '../../src/core/audit.js';
import { base32Decode, base32Encode, decrypt, encrypt, totp, verifyTotp } from '../../src/core/crypto.js';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../../src/core/password.js';
import { findSodConflicts, PERMISSIONS, ROLES } from '../../src/core/rbac/catalog.js';
import { buildPrincipal, prAccessCond, prScopeCond, SqlParams } from '../../src/core/rbac/policy.js';
import { loadConfig } from '../../src/config.js';

describe('password hashing & policy', () => {
  it('hashes with scrypt and verifies', async () => {
    const h = await hashPassword('Correct#Horse9Battery');
    expect(h.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(await verifyPassword('Correct#Horse9Battery', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
    expect(await hashPassword('Correct#Horse9Battery')).not.toBe(h); // salt ngẫu nhiên
  });

  it('enforces the policy', () => {
    expect(checkPasswordPolicy('Short1!')).toContain('min_length_12');
    expect(checkPasswordPolicy('alllowercase123!')).toContain('uppercase');
    expect(checkPasswordPolicy('NoDigitsHere!!')).toContain('digit');
    expect(checkPasswordPolicy('NoSpecial12345')).toContain('special');
    expect(checkPasswordPolicy('Demo@Vbp360!2026')).toEqual([]);
  });
});

describe('TOTP (RFC 6238) & encryption', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it('matches RFC 6238 SHA-1 test vectors (last 6 digits)', () => {
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totp(secret, 59_000)).toBe('287082');
    expect(totp(secret, 1_111_111_109_000)).toBe('081804');
    expect(totp(secret, 1_234_567_890_000)).toBe('005924');
    expect(totp(secret, 2_000_000_000_000)).toBe('279037');
  });
  it('verifies with ±1 step drift only', () => {
    const t = 1_700_000_000_000;
    expect(verifyTotp(secret, totp(secret, t), t + 30_000)).toBe(true);
    expect(verifyTotp(secret, totp(secret, t), t + 90_000)).toBe(false);
    expect(verifyTotp(secret, 'abc123', t)).toBe(false);
  });
  it('base32 round-trips', () => {
    const b = Buffer.from([0, 1, 2, 250, 255]);
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
  });
  it('AES-256-GCM encrypts, decrypts and detects tampering', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const ct = encrypt('top-secret', key);
    expect(ct).not.toContain('top-secret');
    expect(decrypt(ct, key)).toBe('top-secret');
    const parts = ct.split(':');
    parts[3] = Buffer.from('tampered!!').toString('base64');
    expect(() => decrypt(parts.join(':'), key)).toThrow();
    expect(() => encrypt('x', Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
  });
});

describe('audit hash chain helpers', () => {
  it('canonical JSON is key-order independent', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } })).toBe(canonicalJson({ a: { c: [3, { e: 2, f: 1 }], d: 2 }, b: 1 }));
    expect(canonicalJson(undefined)).toBe('null');
  });
  it('hash changes when any field changes', () => {
    const e = { actorId: 'u1', action: 'pr.updated', entity: 'pr', entityId: 'x', before: { a: 1 }, after: { a: 2 } };
    const h1 = computeAuditHash(GENESIS_HASH, '2026-01-01T00:00:00.000Z', e);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(computeAuditHash(GENESIS_HASH, '2026-01-01T00:00:00.000Z', e)).toBe(h1);
    expect(computeAuditHash(GENESIS_HASH, '2026-01-01T00:00:00.000Z', { ...e, after: { a: 3 } })).not.toBe(h1);
    expect(computeAuditHash('1'.repeat(64), '2026-01-01T00:00:00.000Z', e)).not.toBe(h1);
  });
  it('diff keeps only changed fields', () => {
    expect(diff({ a: 1, b: 'x', c: null }, { a: 1, b: 'y', c: undefined })).toEqual({ before: { b: 'x' }, after: { b: 'y' } });
  });
});

describe('RBAC catalog & policy', () => {
  it('every role permission exists in the catalog', () => {
    const codes = new Set(PERMISSIONS.map((p) => p.code));
    for (const r of ROLES) for (const p of Object.keys(r.permissions)) expect(codes.has(p), `${r.code}:${p}`).toBe(true);
  });
  it('Admin cannot approve, read confidential records or see financial fields by default', () => {
    const admin = ROLES.find((r) => r.code === 'ADMIN')!;
    expect(admin.permissions['pr.approve']).toBeUndefined();
    expect(admin.permissions['pr.read_confidential']).toBeUndefined();
    expect(admin.permissions['pr.view_financial']).toBeUndefined();
  });
  it('Director holds every permission at ALL scope; Super Admin too except pr.read_confidential (break-glass only, D-22); Super Admin cannot be combined with Auditor', () => {
    for (const code of ['DIRECTOR', 'SUPER_ADMIN']) {
      const r = ROLES.find((x) => x.code === code)!;
      const expected = PERMISSIONS.map((p) => p.code).filter((c) => code === 'DIRECTOR' || c !== 'pr.read_confidential');
      expect(Object.keys(r.permissions).sort(), code).toEqual(expected.sort());
      expect(new Set(Object.values(r.permissions)), code).toEqual(new Set(['all']));
    }
    expect(findSodConflicts(['SUPER_ADMIN', 'AUDITOR'])).toEqual([['SUPER_ADMIN', 'AUDITOR']]);
  });
  it('Guest only has granted-scope reads', () => {
    const guest = ROLES.find((r) => r.code === 'GUEST')!;
    // ai.use (AI Copilot) không mở rộng quyền dữ liệu: công cụ AI vẫn chỉ đọc hồ sơ được cấp (yêu cầu AI mục 10: Guest chỉ hỏi đáp)
    expect(guest.permissions).toEqual({ 'pr.read': 'granted', 'task.read': 'granted', 'master.read': 'all', 'ai.use': 'all' });
  });
  it('detects SoD conflicts', () => {
    expect(findSodConflicts(['ADMIN', 'DIRECTOR'])).toEqual([['ADMIN', 'DIRECTOR']]);
    expect(findSodConflicts(['PURCHASER', 'TEAM_LEAD'])).toEqual([]);
  });
  it('merges permissions across roles using the widest scope', () => {
    const p = buildPrincipal(
      { id: 'u', username: 'x', full_name: 'X', email: 'x@x', team_id: 't', department_id: 'd' },
      [{ role: 'A', permission_code: 'pr.read', scope: 'own' }, { role: 'B', permission_code: 'pr.read', scope: 'team' },
       { role: 'B', permission_code: null, scope: null }],
    );
    expect(p.perms['pr.read']).toBe('team');
    expect(p.roles).toEqual(['A', 'B']);
  });
  it('builds parameterised scope SQL (no user values inlined)', () => {
    const p = buildPrincipal({ id: "x' OR 1=1 --", username: 'x', full_name: 'X', email: 'x', team_id: 'team1', department_id: null },
      [{ role: 'TL', permission_code: 'pr.read', scope: 'team' }]);
    const params = new SqlParams();
    const sql = prScopeCond(p, 'pr.read', 'pr', params);
    expect(sql).not.toContain("OR 1=1");
    expect(params.values).toContain("x' OR 1=1 --");
    expect(params.values).toContain('team1');
    expect(prScopeCond(p, 'pr.approve', 'pr', new SqlParams())).toBe('FALSE');
    const all = buildPrincipal({ id: 'u', username: 'x', full_name: 'X', email: 'x', team_id: null, department_id: null },
      [{ role: 'M', permission_code: 'pr.read', scope: 'all' }]);
    expect(prScopeCond(all, 'pr.read', 'pr', new SqlParams())).toBe('TRUE');
    expect(prAccessCond(all, 'pr.read', 'pr', new SqlParams())).toContain('is_confidential');
  });
});

describe('configuration', () => {
  const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'a'.repeat(40) };
  it('requires secrets from the environment', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...base, JWT_SECRET: 'short' })).toThrow(/at least 32/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', JWT_SECRET: 'please-change-me-please-change-me-123' })).toThrow(/placeholder/);
  });
  it('disables API docs in production by default', () => {
    expect(loadConfig({ ...base, NODE_ENV: 'production' }).enableApiDocs).toBe(false);
    expect(loadConfig({ ...base }).enableApiDocs).toBe(true);
  });
});
