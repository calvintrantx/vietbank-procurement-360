import { randomBytes, scrypt as _scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, keylen: number, opts: object) => Promise<Buffer>;
const N = 16384, R = 8, P = 1, KEYLEN = 64;
const MAXMEM = 64 * 1024 * 1024;

/** Hash mật khẩu bằng scrypt (memory-hard). Định dạng: scrypt$N$r$p$saltB64$hashB64 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return ['scrypt', N, R, P, salt.toString('base64'), hash.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: MAXMEM,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Mật khẩu mặc định của TÀI KHOẢN DEMO (dữ liệu giả lập, email @demo.vbp360.local), theo yêu cầu của Calvin 10/12/2026
 * để team dễ đăng nhập thử. Rủi ro đã được chấp nhận, xem SECURITY_REVIEW.md (RSK-DEMO-PWD). Chỉ dùng khi nạp dữ liệu demo
 * (seed-cli --demo / --reset-demo-passwords), bị từ chối khi NODE_ENV=production. Tài khoản thật vẫn theo checkPasswordPolicy.
 */
export const DEFAULT_DEMO_PASSWORD = 'demo123456789';

/** Chính sách nới lỏng chỉ cho tài khoản demo: 12-128 ký tự (không bắt buộc chữ hoa / ký tự đặc biệt). */
export function checkDemoPasswordPolicy(password: string): string[] {
  const problems: string[] = [];
  if (password.length < 12) problems.push('min_length_12');
  if (password.length > 128) problems.push('max_length_128');
  return problems;
}

/** Chính sách mật khẩu (OWASP ASVS V2.1): 12-128 ký tự, có chữ hoa, chữ thường, số, ký tự đặc biệt. */
export function checkPasswordPolicy(password: string): string[] {
  const problems: string[] = [];
  if (password.length < 12) problems.push('min_length_12');
  if (password.length > 128) problems.push('max_length_128');
  if (!/[a-z]/.test(password)) problems.push('lowercase');
  if (!/[A-Z]/.test(password)) problems.push('uppercase');
  if (!/[0-9]/.test(password)) problems.push('digit');
  if (!/[^A-Za-z0-9]/.test(password)) problems.push('special');
  return problems;
}
