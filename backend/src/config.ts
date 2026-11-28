/**
 * Cấu hình ứng dụng - chỉ đọc từ biến môi trường (không hard-code secrets).
 */
export interface AppConfig {
  env: 'development' | 'test' | 'production';
  port: number;
  host: string;
  databaseUrl: string;
  jwtSecret: string;
  jwtIssuer: string;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
  corsOrigins: string[];
  enableApiDocs: boolean;
  loginMaxFailures: number;
  loginLockMinutes: number;
  loginRateLimitPerMinute: number;
  trustProxy: boolean;
  /** Khoá AES-256 (base64, 32 byte) mã hoá dữ liệu nhạy cảm at-rest (MFA secret). Bắt buộc khi bật MFA. */
  dataEncryptionKey: string | null;
  /** Thư mục lưu file tài liệu (ngoài DB). */
  documentStorageDir: string;
  /** Dung lượng tối đa 1 file upload (MB). */
  maxUploadMb: number;
  /** ClamAV (tuỳ chọn): nếu có thì mọi file upload được quét qua clamd; nếu không kết nối được thì từ chối upload. */
  clamav: { host: string; port: number } | null;
}

function required(name: string, value: string | undefined): string {
  if (!value || value.trim() === '') throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = (env.NODE_ENV ?? 'development') as AppConfig['env'];
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    throw new Error(`Invalid NODE_ENV: ${nodeEnv}`);
  }
  const jwtSecret = required('JWT_SECRET', env.JWT_SECRET);
  if (jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
  if (nodeEnv === 'production' && /change|example|placeholder/i.test(jwtSecret)) {
    throw new Error('JWT_SECRET looks like a placeholder; set a strong random secret in production');
  }
  return {
    env: nodeEnv,
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    databaseUrl: required('DATABASE_URL', env.DATABASE_URL),
    jwtSecret,
    jwtIssuer: env.JWT_ISSUER ?? 'vietbank-procurement-360',
    accessTokenTtlSec: Number(env.ACCESS_TOKEN_TTL_SEC ?? 900),
    refreshTokenTtlSec: Number(env.REFRESH_TOKEN_TTL_SEC ?? 7 * 24 * 3600),
    corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    enableApiDocs: (env.ENABLE_API_DOCS ?? (nodeEnv === 'production' ? 'false' : 'true')) === 'true',
    loginMaxFailures: Number(env.LOGIN_MAX_FAILURES ?? 5),
    loginLockMinutes: Number(env.LOGIN_LOCK_MINUTES ?? 15),
    loginRateLimitPerMinute: Number(env.LOGIN_RATE_LIMIT_PER_MIN ?? 10),
    trustProxy: (env.TRUST_PROXY ?? 'false') === 'true',
    dataEncryptionKey: env.DATA_ENCRYPTION_KEY?.trim() || null,
    documentStorageDir: env.DOCUMENT_STORAGE_DIR ?? './data/documents',
    maxUploadMb: Number(env.MAX_UPLOAD_MB ?? 25),
    clamav: env.CLAMAV_HOST?.trim() ? { host: env.CLAMAV_HOST.trim(), port: Number(env.CLAMAV_PORT ?? 3310) } : null,
  };
}
