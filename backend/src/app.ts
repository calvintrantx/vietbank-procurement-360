import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from './config.js';
import { AppError, unauthorized } from './core/errors.js';
import { loadPrincipal, type Principal } from './core/rbac/policy.js';
import { verifyAccessTokenClaims, type AuthMethod } from './modules/auth/tokens.js';
import authRoutes from './modules/auth/routes.js';
import userRoutes from './modules/users/routes.js';
import masterRoutes from './modules/master/routes.js';
import prRoutes from './modules/pr/routes.js';
import taskRoutes from './modules/tasks/routes.js';
import dashboardRoutes from './modules/dashboard/routes.js';
import breakGlassRoutes from './modules/breakglass/routes.js';
import auditRoutes from './modules/audit/routes.js';
import planRoutes from './modules/plans/routes.js';
import catalogueRoutes from './modules/catalogue/routes.js';
import assignmentRoutes from './modules/assignments/routes.js';
import notificationRoutes from './modules/notifications/routes.js';
import kpiRoutes from './modules/kpi/routes.js';
import analyticsRoutes from './modules/analytics/routes.js';
import vendorRoutes from './modules/vendors/routes.js';
import rfqRoutes from './modules/rfq/routes.js';
import rfqMn4bRoutes from './modules/rfq/routes-mn4b.js';
import ttmsRoutes from './modules/ttms/routes.js';
import contractRoutes from './modules/contracts/routes.js';
import packageRoutes from './modules/packages/routes.js';
import deliveryRoutes from './modules/deliveries/routes.js';
import documentRoutes, { sharedRoutes } from './modules/documents/routes.js';
import navigationRoutes from './modules/navigation/routes.js';
import orgRoutes from './modules/org/routes.js';
import budgetRoutes from './modules/budgets/routes.js';
import importRoutes from './modules/imports/routes.js';
import ttnsRoutes from './modules/ttns/routes.js';
import configRoutes from './modules/config/routes.js';
import ssoRoutes from './modules/sso/routes.js';
import copilotRoutes from './modules/copilot/routes.js';
import aiRoutes from './modules/ai/routes.js';
import attentionRoutes from './modules/attention/routes.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: pg.Pool;
    config: AppConfig;
    authenticate: (req: FastifyRequest) => Promise<void>;
  }
  interface FastifyRequest {
    principal: Principal | null;
  }
}

export const APP_VERSION = '0.2.0';

/** Route vẫn dùng được khi tài khoản bắt buộc đổi mật khẩu. */
const PASSWORD_CHANGE_ALLOWED = new Set(['/api/v1/auth/me', '/api/v1/auth/change-password']);
/** Route vẫn dùng được khi SUPER_ADMIN chưa bật MFA (D-22): chỉ để đăng ký MFA. */
const MFA_ENROLL_ALLOWED = new Set(['/api/v1/auth/me', '/api/v1/auth/change-password', '/api/v1/auth/mfa/setup', '/api/v1/auth/mfa/enable']);

/** Ngữ cảnh audit từ request. */
export function auditCtx(req: FastifyRequest) {
  return {
    actorId: req.principal?.id ?? null,
    actorUsername: req.principal?.username ?? null,
    ip: req.ip,
    userAgent: String(req.headers['user-agent'] ?? ''),
    requestId: String(req.id),
  };
}

export function me(req: FastifyRequest): Principal {
  if (!req.principal) throw unauthorized();
  return req.principal;
}

export async function buildApp(config: AppConfig, db: pg.Pool): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.env === 'test' ? false : {
      level: config.env === 'production' ? 'info' : 'debug',
      redact: ['req.headers.authorization', 'req.body.password', 'req.body.refreshToken'],
    },
    trustProxy: config.trustProxy,
    genReqId: () => randomUUID(),
    bodyLimit: 1024 * 1024,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: 'array', allErrors: false } },
  }).withTypeProvider<TypeBoxTypeProvider>();

  app.decorate('db', db);
  app.decorate('config', config);
  app.decorateRequest('principal', null);

  await app.register(helmet, { contentSecurityPolicy: config.enableApiDocs ? false : undefined });
  await app.register(cors, {
    origin: config.corsOrigins.length ? config.corsOrigins : false,
    credentials: false,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  });
  await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute' });

  if (config.enableApiDocs) {
    await app.register(swagger, {
      openapi: {
        info: { title: 'VIETBANK PROCUREMENT 360 API', version: APP_VERSION, description: 'REST API - Designed by Calvin Tran' },
        components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
        security: [{ bearerAuth: [] }],
      },
    });
    await app.register(swaggerUi, { routePrefix: '/docs' });
  }

  app.decorate('authenticate', async (req: FastifyRequest) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    let userId: string;
    let method: AuthMethod;
    try {
      ({ sub: userId, method } = await verifyAccessTokenClaims(config, header.slice(7)));
    } catch {
      throw unauthorized('Invalid or expired token');
    }
    const principal = await loadPrincipal(db, userId);
    if (!principal) throw unauthorized('Account is not active');
    // Tài khoản phải đổi mật khẩu (Admin ban đầu, user mới tạo): chỉ cho phép xem hồ sơ và đổi mật khẩu.
    // Phiên SSO Entra không dùng mật khẩu ứng dụng nên không bị chặn bởi cờ này.
    if (principal.mustChangePassword && method !== 'sso_entra' && !PASSWORD_CHANGE_ALLOWED.has(req.routeOptions.url ?? '')) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'You must change your password before using the system');
    }
    // D-22: SUPER_ADMIN không dùng phiên SSO (tài khoản break-glass chỉ đăng nhập cục bộ + TOTP).
    if (method === 'sso_entra' && principal.roles.includes('SUPER_ADMIN')) throw unauthorized('Super administrators must sign in with password and MFA');
    // D-22: SUPER_ADMIN bắt buộc MFA. Chưa bật MFA thì chỉ được đăng ký MFA, không dùng được chức năng nào khác.
    if (principal.roles.includes('SUPER_ADMIN') && !principal.mfaEnabled && !MFA_ENROLL_ALLOWED.has(req.routeOptions.url ?? '')) {
      throw new AppError(403, 'MFA_ENROLLMENT_REQUIRED', 'Multi-factor authentication is mandatory for super administrators; enable it before using the system');
    }
    req.principal = method === 'sso_entra' ? { ...principal, mustChangePassword: false } : principal;
  });

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown; code?: string }, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err.validation) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: err.message } });
    }
    if (err.statusCode === 429) {
      return reply.status(429).send({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } });
    }
    // Lỗi ràng buộc DB -> 409/400 không lộ chi tiết nội bộ
    if (err.code === '23505') return reply.status(409).send({ error: { code: 'DUPLICATE', message: 'Duplicate value' } });
    if (err.code === '23503') return reply.status(400).send({ error: { code: 'INVALID_REFERENCE', message: 'Referenced record does not exist' } });
    if (err.code === '23514' || err.code === '22P02') return reply.status(400).send({ error: { code: 'INVALID_VALUE', message: 'Invalid value' } });
    if (err.statusCode && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ error: { code: 'BAD_REQUEST', message: err.message } });
    }
    req.log.error({ err }, 'Unhandled error'); if (process.env.TEST_LOG_ERRORS) console.error('UNHANDLED', err);
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId: req.id } });
  });

  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));

  app.get('/health', { schema: { hide: true } }, async () => ({ status: 'ok', version: APP_VERSION }));
  app.get('/ready', { schema: { hide: true } }, async (_req, reply) => {
    try {
      await db.query('SELECT 1');
      return { status: 'ready' };
    } catch {
      return reply.status(503).send({ status: 'unavailable' });
    }
  });

  await app.register(async (api) => {
    await api.register(authRoutes, { prefix: '/auth' });
    await api.register(ssoRoutes, { prefix: '/auth/sso' });
    await api.register(userRoutes);
    await api.register(masterRoutes, { prefix: '/master' });
    await api.register(prRoutes, { prefix: '/prs' });
    await api.register(taskRoutes, { prefix: '/tasks' });
    await api.register(dashboardRoutes, { prefix: '/dashboard' });
    await api.register(auditRoutes, { prefix: '/audit-logs' });
    await api.register(breakGlassRoutes, { prefix: '/break-glass' });
    await api.register(planRoutes, { prefix: '/plans' });
    await api.register(catalogueRoutes, { prefix: '/catalogue' });
    await api.register(assignmentRoutes, { prefix: '/assignments' });
    await api.register(notificationRoutes, { prefix: '/notifications' });
    await api.register(kpiRoutes, { prefix: '/kpi' });
    await api.register(analyticsRoutes, { prefix: '/analytics' });
    await api.register(vendorRoutes, { prefix: '/vendors' });
    await api.register(rfqRoutes, { prefix: '/rfqs' });
    await api.register(rfqMn4bRoutes);
    await api.register(ttmsRoutes, { prefix: '/ttms' });
    await api.register(contractRoutes, { prefix: '/contracts' });
    await api.register(packageRoutes, { prefix: '/procurement-packages' });
    await api.register(deliveryRoutes, { prefix: '/deliveries' });
    await api.register(documentRoutes, { prefix: '/documents' });
    await api.register(sharedRoutes, { prefix: '/shared-documents' });
    await api.register(navigationRoutes, { prefix: '/navigation' });
    await api.register(orgRoutes, { prefix: '/org' });
    await api.register(budgetRoutes, { prefix: '/budgets' });
    await api.register(importRoutes, { prefix: '/plan-imports' });
    await api.register(ttnsRoutes, { prefix: '/ttns' });
    await api.register(configRoutes, { prefix: '/config' });
    // AI Copilot: module tuỳ chọn, tách biệt; AI tắt hoặc lỗi không ảnh hưởng các route nghiệp vụ khác.
    await api.register(aiRoutes, { prefix: '/ai' });
    await api.register(attentionRoutes, { prefix: '/attention' });
    // Microsoft 365 Copilot (D-35, docs/16): API chỉ đọc, xác thực bằng access token Entra của chính người dùng.
    await api.register(copilotRoutes, { prefix: '/copilot' });
  }, { prefix: '/api/v1' });

  return app;
}
