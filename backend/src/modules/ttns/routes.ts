import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { requirePerm, SqlParams } from '../../core/rbac/policy.js';
import { lit, NullableDate, NullableUuid, Paging, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { createTtns, deleteTtns, maskTtns, TTNS_JOINS, TTNS_SELECT, TTNS_STATUSES, ttnsDetail, ttnsReadCond, updateTtns } from './service.js';

const Vnd = Type.String({ pattern: '^[0-9]{1,18}$', description: 'VND integer string' });
const TtnsNo = Type.String({ minLength: 1, maxLength: 80, pattern: '^[^\\s].*$' });
const fields = {
  department_id: Type.Optional(Uuid),
  budget_id: Type.Optional(NullableUuid),
  approved_amount_vnd: Type.Optional(Type.Union([Type.Null(), Vnd])),
  created_date: Type.Optional(NullableDate),
  submitted_date: Type.Optional(NullableDate),
  unit_approved_date: Type.Optional(NullableDate),
  approved_date: Type.Optional(NullableDate),
  budget_approver_id: Type.Optional(NullableUuid),
  status: Type.Optional(lit(TTNS_STATUSES)),
  notes: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
};

const ttnsRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['ttns'],
      querystring: Type.Object({
        q: Type.Optional(Type.String({ maxLength: 100 })),
        status: Type.Optional(lit(TTNS_STATUSES)),
        department_id: Type.Optional(Uuid),
        linkable: Type.Optional(Type.Boolean({ description: 'Only TTNS that PRs can still be linked to' })),
        ...Paging,
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'pr.read');
    const q = req.query;
    const params = new SqlParams();
    const where = ['t.deleted_at IS NULL', ttnsReadCond(p, 't', params)];
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(t.ttns_no ILIKE ${v} OR t.title ILIKE ${v})`); }
    if (q.status) where.push(`t.status = ${params.add(q.status)}`);
    if (q.department_id) where.push(`t.department_id = ${params.add(q.department_id)}`);
    if (q.linkable) where.push(`t.status NOT IN ('REJECTED','CANCELLED')`);
    const size = q.page_size ?? 50;
    const r = await db.query(
      `SELECT ${TTNS_SELECT},
              (SELECT count(*)::int FROM purchase_requests x WHERE x.ttns_id = t.id AND x.deleted_at IS NULL) AS pr_count,
              COUNT(*) OVER() AS total_count
         ${TTNS_JOINS} WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC, t.ttns_no
        LIMIT ${params.add(size)} OFFSET ${params.add(((q.page ?? 1) - 1) * size)}`, params.values);
    return {
      items: r.rows.map(({ total_count, ...row }) => maskTtns(p, row)),
      total: Number(r.rows[0]?.total_count ?? 0), page: q.page ?? 1, page_size: size,
    };
  });

  app.get('/:id', { schema: { tags: ['ttns'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'pr.read');
    return ttnsDetail(db, p, req.params.id);
  });

  app.post('/', {
    schema: { tags: ['ttns'], body: Type.Object({ ttns_no: TtnsNo, title: Type.String({ minLength: 3, maxLength: 300 }), ...fields }) },
  }, async (req, reply) => {
    const p = me(req);
    const row = await withTx(db, (c) => createTtns(c, p, req.body, auditCtx(req)));
    return reply.status(201).send(await ttnsDetail(db, p, row.id));
  });

  app.patch('/:id', {
    schema: {
      tags: ['ttns'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ version: Version, ttns_no: Type.Optional(TtnsNo), title: Type.Optional(Type.String({ minLength: 3, maxLength: 300 })), ...fields }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updateTtns(c, p, req.params.id, req.body, auditCtx(req)));
    return ttnsDetail(db, p, req.params.id);
  });

  app.delete('/:id', { schema: { tags: ['ttns'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => deleteTtns(c, p, req.params.id, auditCtx(req)));
    return reply.status(204).send();
  });
};

export default ttnsRoutes;
