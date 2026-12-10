import os from 'node:os';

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
  /** Microsoft Entra ID (OIDC SSO + token cho Microsoft 365 Copilot). null = tắt. Xem docs/16. */
  entra: EntraConfig | null;
  /**
   * Công tắc cứng phía máy chủ cho ô "Ghi nhớ mật khẩu" của ứng dụng cài đặt (ALLOW_REMEMBER_PASSWORD, mặc định true).
   * false: tắt hẳn, không phụ thuộc cài đặt kiểm soát auth.allow_remember_password trong DB.
   */
  allowRememberPassword: boolean;
  /**
   * Tự tìm máy chủ trong LAN (UDP, nút "Tìm máy chủ" của ứng dụng). DISCOVERY_ENABLED=false: không mở cổng UDP.
   * Chỉ trả lời tên máy chủ (SERVER_NAME, mặc định tên máy) và phiên bản. Xem src/modules/discovery/responder.ts.
   */
  discovery: { enabled: boolean; port: number; serverName: string };
}

export interface EntraConfig {
  /** Tenant ID (GUID) của Vietbank. Chỉ chấp nhận token của đúng tenant này. */
  tenantId: string;
  /** Application (client) ID của app registration dùng cho đăng nhập web. */
  clientId: string;
  /** Client secret: chỉ lấy từ biến môi trường ENTRA_CLIENT_SECRET (không bao giờ ghi DB/log). */
  clientSecret: string;
  /** Mặc định https://login.microsoftonline.com. Đổi khi dùng cloud riêng hoặc IdP giả lập khi kiểm thử. */
  authority: string;
  /** URL callback đã đăng ký trong Entra. Mặc định APP_BASE_URL + /api/v1/auth/sso/entra/callback. */
  redirectUri: string;
  /** Tự liên kết lần đầu theo email/UPN khi tài khoản chưa có entra_oid (chỉ trong tenant đã ghim). */
  autoLinkByEmail: boolean;
  /** Audience hợp lệ của access token Copilot gọi API (vd. api://<client-id>). Rỗng = tắt API Copilot. */
  apiAudiences: string[];
  /** Scope bắt buộc trong claim scp của token Copilot. */
  copilotScope: string;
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
    allowRememberPassword: (env.ALLOW_REMEMBER_PASSWORD ?? 'true').trim().toLowerCase() !== 'false',
    discovery: {
      enabled: (env.DISCOVERY_ENABLED ?? 'true').trim().toLowerCase() !== 'false',
      port: Number(env.DISCOVERY_PORT ?? 47360),
      serverName: env.SERVER_NAME?.trim() || os.hostname(),
    },
    clamav: env.CLAMAV_HOST?.trim() ? { host: env.CLAMAV_HOST.trim(), port: Number(env.CLAMAV_PORT ?? 3310) } : null,
    entra: loadEntra(env, nodeEnv),
  };
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** SSO Entra chỉ bật khi đủ ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET. Thiếu một phần -> báo lỗi rõ thay vì chạy nửa vời. */
function loadEntra(env: NodeJS.ProcessEnv, nodeEnv: AppConfig['env']): EntraConfig | null {
  const tenantId = env.ENTRA_TENANT_ID?.trim();
  const clientId = env.ENTRA_CLIENT_ID?.trim();
  const clientSecret = env.ENTRA_CLIENT_SECRET?.trim();
  if (!tenantId && !clientId && !clientSecret) return null;
  if (!tenantId || !clientId || !clientSecret) {
    throw new Error('Entra SSO needs ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET together');
  }
  if (!GUID.test(tenantId)) throw new Error('ENTRA_TENANT_ID must be the tenant GUID (not "common" or "organizations")');
  if (!GUID.test(clientId)) throw new Error('ENTRA_CLIENT_ID must be a GUID');
  const authority = (env.ENTRA_AUTHORITY?.trim() || 'https://login.microsoftonline.com').replace(/\/+$/, '');
  if (nodeEnv === 'production' && !authority.startsWith('https://')) throw new Error('ENTRA_AUTHORITY must use https in production');
  const base = (env.APP_BASE_URL ?? 'http://localhost').replace(/\/+$/, '');
  const redirectUri = env.ENTRA_REDIRECT_URI?.trim() || `${base}/api/v1/auth/sso/entra/callback`;
  if (nodeEnv === 'production' && !redirectUri.startsWith('https://')) throw new Error('ENTRA_REDIRECT_URI must use https in production');
  return {
    tenantId: tenantId.toLowerCase(), clientId: clientId.toLowerCase(), clientSecret, authority, redirectUri,
    autoLinkByEmail: (env.SSO_ENTRA_AUTO_LINK_EMAIL ?? 'true') === 'true',
    apiAudiences: (env.ENTRA_API_AUDIENCE ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    copilotScope: env.ENTRA_COPILOT_SCOPE?.trim() || 'Procurement.Read',
  };
}
