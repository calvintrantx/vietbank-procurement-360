import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';
import { resetDemoPasswords, resolveDemoPassword } from '../../src/db/demo-passwords.js';
import { DEFAULT_DEMO_PASSWORD, checkPasswordPolicy, verifyPassword } from '../../src/core/password.js';

// Mật khẩu demo mặc định demo123456789 (Calvin yêu cầu 10/12/2026): chỉ cho tài khoản @demo.vbp360.local, không cho production.
let ctx: Ctx;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

describe('demo passwords', () => {
  it('defaults to demo123456789, honours SEED_DEMO_PASSWORD, refuses production and too-short values', () => {
    expect(DEFAULT_DEMO_PASSWORD).toBe('demo123456789');
    expect(resolveDemoPassword({ NODE_ENV: 'development' })).toBe('demo123456789');
    expect(resolveDemoPassword({ NODE_ENV: 'development', SEED_DEMO_PASSWORD: 'another-demo-pw' })).toBe('another-demo-pw');
    expect(() => resolveDemoPassword({ NODE_ENV: 'production' })).toThrow(/production/);
    expect(() => resolveDemoPassword({ NODE_ENV: 'development', SEED_DEMO_PASSWORD: 'short' })).toThrow();
    // tài khoản thật vẫn bị chính sách đầy đủ chặn mật khẩu này
    expect(checkPasswordPolicy('demo123456789')).toEqual(expect.arrayContaining(['uppercase', 'special']));
  });

  it('reset changes only demo accounts, writes audit, and the demo password then logs in', async () => {
    const c = await ctx.pool.connect();
    try {
      await c.query('BEGIN');
      // một tài khoản "thật" (không phải email demo) không được đụng tới
      await c.query(`INSERT INTO users (username, email, full_name, password_hash) VALUES ('real.user', 'real.user@vietbank.test', 'Real User', 'scrypt$keep')`);
      await c.query(`UPDATE users SET locked_until = now() + interval '1 hour' WHERE username = 'buyer2'`);
      const n = await resetDemoPasswords(c, 'demo123456789');
      expect(n).toBeGreaterThanOrEqual(16);
      const rows = (await c.query(`SELECT username, email, password_hash, locked_until FROM users`)).rows;
      for (const u of rows) {
        const isDemo = String(u.email).endsWith('@demo.vbp360.local');
        expect(await verifyPassword('demo123456789', u.password_hash), u.username).toBe(isDemo);
        if (u.username === 'buyer2') expect(u.locked_until).toBeNull();
      }
      expect((await c.query(`SELECT password_hash FROM users WHERE username = 'real.user'`)).rows[0].password_hash).toBe('scrypt$keep');
      const a = await c.query(`SELECT after_data FROM audit_logs WHERE action = 'auth.demo_passwords_reset' ORDER BY id DESC LIMIT 1`);
      expect(a.rows[0].after_data.count).toBe(n);
      expect(a.rows[0].after_data.usernames).toContain('buyer1');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
