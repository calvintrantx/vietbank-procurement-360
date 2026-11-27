import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { me } from '../../app.js';
import { verifyAuditChain } from '../../core/audit.js';
import { requirePerm } from '../../core/rbac/policy.js';

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['audit'],
      querystring: Type.Object({
        entity: Type.Optional(Type.String({ maxLength: 40 })),
        entity_id: Type.Optional(Type.String({ maxLength: 64 })),
        actor_id: Type.Optional(Type.String({ format: 'uuid' })),
        action: Type.Optional(Type.String({ maxLength: 60 })),
        page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
        page_size: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
      }),
    },
  }, async (req) => {
    requirePerm(me(req), 'audit.read');
    const q = req.query;
    const vals: unknown[] = [];
    const where: string[] = [];
    for (const [col, v] of [['entity', q.entity], ['entity_id', q.entity_id], ['actor_id', q.actor_id], ['action', q.action]] as const) {
      if (v) { vals.push(v); where.push(`${col} = $${vals.length}`); }
    }
    const pageSize = q.page_size ?? 50;
    vals.push(pageSize, ((q.page ?? 1) - 1) * pageSize);
    const r = await db.query(
      `SELECT id::text, occurred_at, actor_id, actor_username, action, entity, entity_id, before_data, after_data, ip, request_id, hash,
              COUNT(*) OVER() AS total_count
         FROM audit_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY id DESC LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals);
    return { items: r.rows.map(({ total_count, ...x }) => x), total: Number(r.rows[0]?.total_count ?? 0) };
  });

  app.get('/verify', { schema: { tags: ['audit'] } }, async (req) => {
    requirePerm(me(req), 'audit.read');
    return verifyAuditChain(db);
  });
};

export default routes;
