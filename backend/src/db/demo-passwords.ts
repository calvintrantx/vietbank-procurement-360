/**
 * Mật khẩu tài khoản DEMO (dữ liệu giả lập). Chỉ đụng tới người dùng có email @demo.vbp360.local,
 * không bao giờ áp cho tài khoản thật, và từ chối khi NODE_ENV=production.
 */
import type { DbClient } from './pool.js';
import { writeAudit } from '../core/audit.js';
import { DEFAULT_DEMO_PASSWORD, checkDemoPasswordPolicy, hashPassword } from '../core/password.js';

export const DEMO_EMAIL_SUFFIX = '@demo.vbp360.local';

/** SEED_DEMO_PASSWORD nếu có, nếu không dùng DEFAULT_DEMO_PASSWORD. Từ chối ở production hoặc khi quá ngắn. */
export function resolveDemoPassword(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NODE_ENV === 'production') throw new Error('Refusing to use demo passwords in production');
  const pw = env.SEED_DEMO_PASSWORD?.trim() || DEFAULT_DEMO_PASSWORD;
  if (checkDemoPasswordPolicy(pw).length) throw new Error('SEED_DEMO_PASSWORD must be 12-128 characters');
  return pw;
}

/** Đặt lại mật khẩu cho mọi tài khoản demo (cùng một mật khẩu), có ghi audit. Trả về số tài khoản đã đổi. */
export async function resetDemoPasswords(c: DbClient, password: string): Promise<number> {
  if (checkDemoPasswordPolicy(password).length) throw new Error('Demo password must be 12-128 characters');
  const hash = await hashPassword(password);
  const r = await c.query<{ username: string }>(
    `UPDATE users SET password_hash = $1, failed_login_count = 0, locked_until = NULL, updated_at = now()
      WHERE email LIKE '%' || $2 RETURNING username`,
    [hash, DEMO_EMAIL_SUFFIX]);
  const usernames = r.rows.map((x) => x.username).sort();
  await writeAudit(c, {
    actorUsername: 'system:seed-cli', action: 'auth.demo_passwords_reset', entity: 'users',
    after: { count: usernames.length, usernames, scope: DEMO_EMAIL_SUFFIX },
  });
  return usernames.length;
}
