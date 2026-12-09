import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { requirePerm, SqlParams, ttmsAccessCond } from '../../core/rbac/policy.js';
import { Currency, DateStr, lit, Money, Paging, Pct, Qty, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { writeAudit } from '../../core/audit.js';
import { renderTtmsApprovalSheet, ttmsSheetData } from '../pr/approval-sheet.js';
import {
  addComment, cancelTtms, createDelegation, createTtms, DECISIONS, decideTtms, revokeDelegation, submitTtms, TTMS_JOINS, TTMS_SELECT,
  TTMS_STATUSES, ttmsDetail, updateTtms, loadTtms,
} from './service.js';

const LineBody = Type.Object({
  pr_line_id: Type.Optional(Uuid),
  pr_id: Type.Optional(Uuid),
  vendor_id: Uuid,
  quantity: Qty,
  unit_price: Money,
  currency: Type.Optional(Currency),
  vat_rate: Type.Optional(Pct),
  notes: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 1000 })])),
});

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['ttms'],
      querystring: Type.Object({
        status: Type.Optional(lit(TTMS_STATUSES)),
        q: Type.Optional(Type.String({ maxLength: 100 })),
        pending_my_approval: Type.Optional(Type.Boolean()),
        pr_id: Type.Optional(Uuid),
        ...Paging,
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'ttms.read');
    const q = req.query;
    const params = new SqlParams();
    const where = [ttmsAccessCond(p, 'ttms.read', 't', params)];
    if (q.status) where.push(`t.status = ${params.add(q.status)}`);
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(t.code ILIKE ${v} OR t.title ILIKE ${v})`); }
    if (q.pr_id) {
      where.push(`EXISTS (SELECT 1 FROM ttms_lines tl JOIN pr_line_items li ON li.id = tl.pr_line_id WHERE tl.ttms_id = t.id AND li.pr_id = ${params.add(q.pr_id)})`);
    }
    if (q.pending_my_approval) {
      // Bước đang chờ giao đích danh cho tôi (HĐQLMS) hoặc theo vai trò tôi đang giữ (nội bộ). Quyền thực tế kiểm tra lại khi duyệt.
      const meP = params.add(p.id);
      const roles = params.add(p.roles);
      where.push(`EXISTS (SELECT 1 FROM ttms_approvals a WHERE a.ttms_id = t.id AND a.status = 'pending'
                   AND (a.assigned_user_id = ${meP} OR (a.stage = 'INTERNAL' AND a.required_role_code = ANY(${roles}::text[]))))
                  AND t.prepared_by <> ${meP}`);
    }
    const size = q.page_size ?? 50;
    const r = await db.query(
      `SELECT ${TTMS_SELECT}, (SELECT count(*)::int FROM ttms_lines tl WHERE tl.ttms_id = t.id) AS line_count, COUNT(*) OVER() AS total_count
         ${TTMS_JOINS} WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC
        LIMIT ${params.add(size)} OFFSET ${params.add(((q.page ?? 1) - 1) * size)}`, params.values);
    return { items: r.rows.map(({ total_count, ...x }) => x), total: Number(r.rows[0]?.total_count ?? 0) };
  });

  app.get('/delegations', { schema: { tags: ['ttms'] } }, async (req) => {
    const p = me(req);
    const r = await db.query(
      `SELECT d.id, d.delegator_id, a.full_name AS delegator_name, d.delegate_id, b.full_name AS delegate_name, d.valid_from, d.valid_to,
              d.reason, d.is_active, d.created_at
         FROM approval_delegations d JOIN users a ON a.id = d.delegator_id JOIN users b ON b.id = d.delegate_id
        WHERE d.delegator_id = $1 OR d.delegate_id = $1 ORDER BY d.created_at DESC`, [p.id]);
    return { items: r.rows };
  });

  app.post('/delegations', {
    schema: {
      tags: ['ttms'],
      body: Type.Object({ delegate_id: Uuid, valid_from: DateStr, valid_to: DateStr, reason: Type.String({ minLength: 5, maxLength: 1000 }) }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const id = await withTx(db, (c) => createDelegation(c, p, req.body, auditCtx(req)));
    return reply.status(201).send({ id });
  });

  app.delete('/delegations/:id', { schema: { tags: ['ttms'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => revokeDelegation(c, p, req.params.id, auditCtx(req)));
    return reply.status(204).send();
  });

  app.get('/:id', { schema: { tags: ['ttms'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'ttms.read');
    return ttmsDetail(db, p, req.params.id);
  });

  // DEF-003: phiếu trình ký TTMS (stamp tên + giờ duyệt từng bước, ô ký tay), dùng chung khuôn với phiếu PR.
  app.get('/:id/approval-sheet', { schema: { tags: ['ttms'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'ttms.read');
    const { t, approvals } = await withTx(db, async (c) => {
      const t = await loadTtms(c, p, req.params.id);
      const approvals = await ttmsSheetData(c, t.id);
      await writeAudit(c, { ...auditCtx(req), action: 'ttms.approval_sheet_printed', entity: 'ttms', entityId: t.id, after: { steps: approvals.length } });
      return { t, approvals };
    });
    const pdf = await renderTtmsApprovalSheet(t, approvals, p.fullName ?? p.username);
    return reply.header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="phieu-trinh-ky-${String(t.code).replace(/[^A-Za-z0-9-]/g, '_')}.pdf"`)
      .header('Cache-Control', 'no-store').send(pdf);
  });

  app.post('/', {
    schema: {
      tags: ['ttms'],
      body: Type.Object({
        title: Type.String({ minLength: 3, maxLength: 300 }),
        description: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
        is_confidential: Type.Optional(Type.Boolean()),
        lines: Type.Array(LineBody, { minItems: 1, maxItems: 500 }),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const id = await withTx(db, (c) => createTtms(c, p, req.body, auditCtx(req)));
    return reply.status(201).send(await ttmsDetail(db, p, id));
  });

  app.patch('/:id', {
    schema: {
      tags: ['ttms'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Version,
        title: Type.Optional(Type.String({ minLength: 3, maxLength: 300 })),
        description: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
        lines: Type.Optional(Type.Array(LineBody, { minItems: 1, maxItems: 500 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updateTtms(c, p, req.params.id, req.body, auditCtx(req)));
    return ttmsDetail(db, p, req.params.id);
  });

  app.post('/:id/submit', { schema: { tags: ['ttms'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version }) } }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => submitTtms(c, p, req.params.id, req.body.version, auditCtx(req)));
    return ttmsDetail(db, p, req.params.id);
  });

  app.post('/:id/decision', {
    schema: {
      tags: ['ttms'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        action: lit(DECISIONS),
        version: Version,
        comment: Type.Optional(Type.String({ maxLength: 2000 })),
        conditions: Type.Optional(Type.String({ maxLength: 2000 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => decideTtms(c, p, req.params.id, req.body, auditCtx(req)));
    return ttmsDetail(db, p, req.params.id);
  });

  app.post('/:id/cancel', {
    schema: { tags: ['ttms'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version, reason: Type.String({ minLength: 5, maxLength: 1000 }) }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => cancelTtms(c, p, req.params.id, req.body, auditCtx(req)));
    return ttmsDetail(db, p, req.params.id);
  });

  app.post('/:id/comments', {
    schema: { tags: ['ttms'], params: Type.Object({ id: Uuid }), body: Type.Object({ body: Type.String({ minLength: 1, maxLength: 5000 }) }) },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => addComment(c, p, req.params.id, req.body.body, auditCtx(req)));
    return reply.status(201).send(await ttmsDetail(db, p, req.params.id));
  });
};

export default routes;
