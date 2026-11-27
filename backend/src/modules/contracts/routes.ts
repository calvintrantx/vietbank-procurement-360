import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { contractReadCond, requirePerm, SqlParams } from '../../core/rbac/policy.js';
import { DateStr, lit, Money, NullableDate, NullableUuid, Paging, Pct, Qty, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import {
  addMilestone, CONTRACT_JOINS, CONTRACT_SELECT, CONTRACT_STATUSES, contractAccessColumns, contractAction, contractDetail, createContract,
  decideAccessRequest, DOC_TYPES, grantContractAccess, maskContract, PAYMENT_ACTIONS, PAYMENT_TYPES, paymentAction, requestContractAccess,
  requestPayment, revokeContractAccess, updateContract, updateMilestone,
} from './service.js';

const LinesBody = Type.Array(Type.Object({ ttms_line_id: Uuid, quantity: Qty }), { maxItems: 500 });
const header = {
  title: Type.String({ minLength: 3, maxLength: 300 }),
  contract_no: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 100 })])),
  signed_date: Type.Optional(NullableDate),
  effective_date: Type.Optional(NullableDate),
  expiry_date: Type.Optional(NullableDate),
  payment_terms: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
  owner_id: Type.Optional(NullableUuid),
};
const GrantBody = Type.Object({
  access_level: Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)]),
  show_price: Type.Optional(Type.Boolean()),
  can_view: Type.Optional(Type.Boolean()),
  can_print: Type.Optional(Type.Boolean()),
  can_download: Type.Optional(Type.Boolean()),
  can_share: Type.Optional(Type.Boolean()),
  appendix_ids: Type.Optional(Type.Array(Uuid, { maxItems: 100 })),
  expires_at: Type.Optional(Type.Union([Type.Null(), Type.String({ format: 'date-time' })])),
});
const MilestoneBody = {
  description: Type.String({ minLength: 3, maxLength: 300 }),
  payment_condition: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])),
  planned_percentage: Type.Optional(Type.Union([Type.Null(), Pct])),
  planned_amount_before_vat: Money,
  vat_amount: Type.Optional(Money),
  planned_date: Type.Optional(NullableDate),
  required_documents: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])),
  acceptance_ref: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 100 })])),
  owner_id: Type.Optional(NullableUuid),
};

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['contract'],
      querystring: Type.Object({
        status: Type.Optional(lit(CONTRACT_STATUSES)),
        doc_type: Type.Optional(lit(DOC_TYPES)),
        vendor_id: Type.Optional(Uuid),
        expiring_within_days: Type.Optional(Type.Integer({ minimum: 1, maximum: 730 })),
        q: Type.Optional(Type.String({ maxLength: 100 })),
        ...Paging,
      }),
    },
  }, async (req) => {
    const p = me(req);
    const q = req.query;
    const params = new SqlParams();
    const where = ['ct.deleted_at IS NULL', contractReadCond(p, 'ct', params)];
    if (q.status) where.push(`ct.status = ${params.add(q.status)}`);
    if (q.doc_type) where.push(`ct.doc_type = ${params.add(q.doc_type)}`);
    if (q.vendor_id) where.push(`ct.vendor_id = ${params.add(q.vendor_id)}`);
    if (q.expiring_within_days) where.push(`ct.expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + ${params.add(q.expiring_within_days)}::int AND ct.status = 'ACTIVE'`);
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(ct.code ILIKE ${v} OR ct.title ILIKE ${v} OR ct.contract_no ILIKE ${v})`); }
    const size = q.page_size ?? 50;
    const r = await db.query(
      `SELECT ${CONTRACT_SELECT}, ${contractAccessColumns(p, params)}, COUNT(*) OVER() AS total_count ${CONTRACT_JOINS}
        WHERE ${where.join(' AND ')} ORDER BY ct.created_at DESC LIMIT ${params.add(size)} OFFSET ${params.add(((q.page ?? 1) - 1) * size)}`, params.values);
    return { items: r.rows.map(({ total_count, ...x }) => maskContract(x)), total: Number(r.rows[0]?.total_count ?? 0) };
  });

  app.post('/access-requests', {
    schema: {
      tags: ['contract'],
      body: Type.Object({ contract_code: Type.String({ minLength: 3, maxLength: 30 }), access_level: Type.Union([Type.Literal(1), Type.Literal(2), Type.Literal(3)]), reason: Type.String({ minLength: 5, maxLength: 1000 }) }),
    },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => requestContractAccess(c, p, req.body, auditCtx(req)));
    // Luôn trả 202 để không lộ việc mã hợp đồng có tồn tại hay không.
    return reply.status(202).send({ status: 'submitted' });
  });

  app.get('/:id', { schema: { tags: ['contract'], params: Type.Object({ id: Uuid }) } }, async (req) => contractDetail(db, me(req), req.params.id));

  app.post('/', {
    schema: {
      tags: ['contract'],
      body: Type.Object({
        doc_type: lit(DOC_TYPES), parent_contract_id: Type.Optional(NullableUuid), vendor_id: Uuid,
        is_confidential: Type.Optional(Type.Boolean()), lines: Type.Optional(LinesBody), ...header,
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const id = await withTx(db, (c) => createContract(c, p, req.body, auditCtx(req)));
    return reply.status(201).send(await contractDetail(db, p, id));
  });

  app.patch('/:id', {
    schema: {
      tags: ['contract'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ version: Version, lines: Type.Optional(LinesBody), ...Type.Partial(Type.Object(header)).properties }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updateContract(c, p, req.params.id, req.body, auditCtx(req)));
    return contractDetail(db, p, req.params.id);
  });

  app.post('/:id/actions', {
    schema: {
      tags: ['contract'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ action: lit(['activate', 'complete', 'terminate', 'cancel'] as const), version: Version, reason: Type.Optional(Type.String({ maxLength: 2000 })) }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => contractAction(c, p, req.params.id, req.body, auditCtx(req)));
    return contractDetail(db, p, req.params.id);
  });

  app.put('/:id/grants/:userId', { schema: { tags: ['contract'], params: Type.Object({ id: Uuid, userId: Uuid }), body: GrantBody } }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => grantContractAccess(c, p, req.params.id, req.params.userId, req.body, auditCtx(req)));
    return contractDetail(db, p, req.params.id);
  });

  app.delete('/:id/grants/:userId', { schema: { tags: ['contract'], params: Type.Object({ id: Uuid, userId: Uuid }) } }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => revokeContractAccess(c, p, req.params.id, req.params.userId, auditCtx(req)));
    return contractDetail(db, p, req.params.id);
  });

  app.post('/:id/access-requests/:requestId/decision', {
    schema: {
      tags: ['contract'], params: Type.Object({ id: Uuid, requestId: Uuid }),
      body: Type.Object({ decision: lit(['approve', 'reject'] as const), note: Type.Optional(Type.String({ maxLength: 1000 })), grant: Type.Optional(GrantBody) }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => decideAccessRequest(c, p, req.params.id, req.params.requestId, req.body, auditCtx(req)));
    return contractDetail(db, p, req.params.id);
  });

  app.post('/:id/milestones', { schema: { tags: ['contract'], params: Type.Object({ id: Uuid }), body: Type.Object(MilestoneBody) } }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => addMilestone(c, p, req.params.id, req.body, auditCtx(req)));
    return reply.status(201).send(await contractDetail(db, p, req.params.id));
  });

  app.patch('/milestones/:milestoneId', {
    schema: {
      tags: ['contract'], params: Type.Object({ milestoneId: Uuid }),
      body: Type.Object({
        version: Version, is_on_hold: Type.Optional(Type.Boolean()), is_cancelled: Type.Optional(Type.Literal(true)),
        reason: Type.Optional(Type.String({ maxLength: 1000 })), ...Type.Partial(Type.Object(MilestoneBody)).properties,
      }),
    },
  }, async (req) => {
    const p = me(req);
    const contractId = await withTx(db, async (c) => {
      await updateMilestone(c, p, req.params.milestoneId, req.body, auditCtx(req));
      return (await c.query('SELECT contract_id FROM payment_milestones WHERE id = $1', [req.params.milestoneId])).rows[0].contract_id as string;
    });
    return contractDetail(db, p, contractId);
  });

  app.post('/milestones/:milestoneId/payments', {
    schema: {
      tags: ['payment'], params: Type.Object({ milestoneId: Uuid }),
      body: Type.Object({
        payment_type: lit(PAYMENT_TYPES), request_date: DateStr, amount: Money,
        invoice_no: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 100 })])),
        notes: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])),
        variance_reason: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'payment.request');
    if (Number(req.body.amount) <= 0) return reply.status(400).send({ error: { code: 'INVALID_AMOUNT', message: 'Amount must be greater than 0' } });
    const out = await withTx(db, async (c) => {
      const id = await requestPayment(c, p, req.params.milestoneId, req.body, auditCtx(req));
      const ct = (await c.query('SELECT contract_id FROM payment_milestones WHERE id = $1', [req.params.milestoneId])).rows[0].contract_id as string;
      return { id, ct };
    });
    return reply.status(201).send({ payment_id: out.id, contract: await contractDetail(db, p, out.ct) });
  });

  app.post('/payments/:paymentId/actions', {
    schema: {
      tags: ['payment'], params: Type.Object({ paymentId: Uuid }),
      body: Type.Object({
        action: lit(PAYMENT_ACTIONS), version: Version,
        comment: Type.Optional(Type.String({ maxLength: 2000 })),
        actual_date: Type.Optional(DateStr),
        payment_ref: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
        evidence_document_id: Type.Optional(Uuid),
        invoice_no: Type.Optional(Type.String({ maxLength: 100 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    const ct = await withTx(db, async (c) => {
      await paymentAction(c, p, req.params.paymentId, req.body, auditCtx(req));
      return (await c.query('SELECT m.contract_id FROM payments x JOIN payment_milestones m ON m.id = x.milestone_id WHERE x.id = $1', [req.params.paymentId])).rows[0].contract_id as string;
    });
    return contractDetail(db, p, ct);
  });
};

export default routes;
