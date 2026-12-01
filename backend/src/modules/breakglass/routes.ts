/**
 * Break-glass (D-22, REQ-SE-007): SUPER_ADMIN không mặc nhiên đọc được hồ sơ mật.
 * Muốn xem phải nhập lý do (>= 20 ký tự), được cấp quyền có thời hạn cho đúng hồ sơ đó;
 * mỗi lần đều ghi audit trong cùng transaction và gửi cảnh báo cho Auditor.
 */
import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { getSetting } from '../../core/codes.js';
import { forbidden, notFound, unprocessable } from '../../core/errors.js';
import { requirePerm } from '../../core/rbac/policy.js';
import { withTx } from '../../db/pool.js';
import { notifyBreakGlass } from '../notifications/hooks.js';

// Bảng được phép (whitelist cố định, không nhận tên bảng từ client).
const TABLES = { pr: 'purchase_requests', ttms: 'ttms', contract: 'contracts' } as const;

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.post('/', {
    schema: {
      tags: ['break-glass'],
      body: Type.Object({
        entity: Type.Union([Type.Literal('pr'), Type.Literal('ttms'), Type.Literal('contract')]),
        entityId: Type.String({ format: 'uuid' }),
        reason: Type.String({ minLength: 20, maxLength: 500 }),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    // Chỉ SUPER_ADMIN (MFA đã bật, do authenticate bắt buộc). Người có pr.read_confidential dùng quyền thường.
    if (!p.roles.includes('SUPER_ADMIN')) throw forbidden('Break-glass access is limited to super administrators', 'BREAK_GLASS_NOT_ALLOWED');
    const { entity, entityId } = req.body;
    const reason = req.body.reason.trim();
    if (reason.length < 20) throw unprocessable('REASON_TOO_SHORT', 'A reason of at least 20 characters is required');
    const row = await withTx(db, async (c) => {
      const rec = await c.query(`SELECT id, code, is_confidential FROM ${TABLES[entity]} WHERE id = $1`, [entityId]);
      if (!rec.rowCount) throw notFound('Record');
      if (!rec.rows[0].is_confidential) throw unprocessable('NOT_CONFIDENTIAL', 'The record is not confidential; use normal access');
      const minutes = Math.min(Math.max(Number(await getSetting<number>(c, 'break_glass.minutes', 30)) || 30, 5), 240);
      const ins = await c.query(
        `INSERT INTO break_glass_access (user_id, entity, entity_id, reason, expires_at, ip)
         VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5), $6) RETURNING id, granted_at, expires_at`,
        [p.id, entity, entityId, reason, minutes, req.ip ?? null]);
      const a = ins.rows[0];
      await writeAudit(c, {
        ...auditCtx(req), action: 'break_glass.access', entity, entityId,
        after: { code: rec.rows[0].code, reason, access_id: a.id, expires_at: a.expires_at },
      });
      await notifyBreakGlass(c, p, { id: a.id, entityLabel: entity, code: rec.rows[0].code, reason, expiresAt: new Date(a.expires_at).toISOString() });
      return { id: a.id, entity, entityId, code: rec.rows[0].code, grantedAt: a.granted_at, expiresAt: a.expires_at };
    });
    return reply.status(201).send(row);
  });

  /** Auditor / người có audit.read xem nhật ký break-glass. */
  app.get('/', {
    schema: { tags: ['break-glass'], querystring: Type.Object({ page_size: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })) }) },
  }, async (req) => {
    requirePerm(me(req), 'audit.read');
    const r = await db.query(
      `SELECT b.id, b.entity, b.entity_id, b.reason, b.granted_at, b.expires_at, u.username, u.full_name
         FROM break_glass_access b JOIN users u ON u.id = b.user_id
        ORDER BY b.granted_at DESC LIMIT $1`, [req.query.page_size ?? 50]);
    return { items: r.rows };
  });
};

export default routes;
