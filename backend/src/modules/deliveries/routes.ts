/**
 * Giao hàng và nghiệm thu theo hợp đồng.
 * - Ghi nhận giao hàng theo dòng hợp đồng; tổng đã nhận không vượt số lượng đặt (OVER_DELIVERY).
 * - Nghiệm thu theo Maker-Checker: người lập biên bản khác người quyết định (SOD_VIOLATION).
 * - Nghiệm thu được duyệt gắn mã biên bản vào mốc thanh toán (payment_milestones.acceptance_ref).
 * Phạm vi truy cập đi theo quyền xem hợp đồng (ngoài phạm vi: 404).
 */
import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { requirePerm } from '../../core/rbac/policy.js';
import { DateStr, lit, Qty, Uuid } from '../../core/schemas.js';
import { withTx, type DbClient } from '../../db/pool.js';
import { loadContract } from '../contracts/service.js';

async function nextCode(c: DbClient, kind: 'delivery' | 'acceptance', prefix: string): Promise<string> {
  const year = new Date().getFullYear();
  const n = await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ($1, $2, 1)
                           ON CONFLICT (kind, year) DO UPDATE SET last_no = code_counters.last_no + 1 RETURNING last_no`, [kind, year]);
  return `${prefix}-${year}-${String(n.rows[0].last_no).padStart(4, '0')}`;
}

/** Số lượng đặt / đã nhận / còn lại theo từng dòng hợp đồng (không tính phiếu đã huỷ). */
async function lineProgress(c: DbClient, contractId: string) {
  const r = await c.query(
    `SELECT x.contract_line_id, x.item_name, x.uom, x.ordered, x.received, (x.ordered - x.received) AS remaining FROM (
       SELECT cl.id AS contract_line_id, li.item_name, li.uom, cl.quantity AS ordered,
              COALESCE((SELECT SUM(dl.quantity) FROM delivery_lines dl JOIN deliveries d ON d.id = dl.delivery_id
                         WHERE dl.contract_line_id = cl.id AND d.status = 'RECORDED'), 0)::numeric(18,3) AS received
         FROM contract_lines cl JOIN ttms_lines tl ON tl.id = cl.ttms_line_id LEFT JOIN pr_line_items li ON li.id = tl.pr_line_id
        WHERE cl.contract_id = $1) x ORDER BY x.item_name NULLS LAST, x.contract_line_id`, [contractId]);
  return r.rows;
}

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app as any;
  app.addHook('onRequest', app.authenticate);

  app.get('/contract/:contractId', { schema: { tags: ['delivery'], params: Type.Object({ contractId: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'delivery.read');
    const ct = await loadContract(db, p, req.params.contractId);
    const [lines, deliveries, acceptances] = await Promise.all([
      lineProgress(db, ct.id),
      db.query(
        `SELECT d.id, d.code, d.delivery_date, d.delivered_by, d.note, d.status, d.cancel_reason, d.recorded_at, u.full_name AS recorded_by_name,
                COALESCE((SELECT json_agg(json_build_object('contract_line_id', dl.contract_line_id, 'quantity', dl.quantity, 'condition', dl.condition, 'note', dl.note) ORDER BY dl.contract_line_id)
                            FROM delivery_lines dl WHERE dl.delivery_id = d.id), '[]'::json) AS lines
           FROM deliveries d JOIN users u ON u.id = d.recorded_by WHERE d.contract_id = $1 ORDER BY d.delivery_date DESC, d.recorded_at DESC`, [ct.id]),
      db.query(
        `SELECT a.id, a.code, a.acceptance_type, a.status, a.note, a.milestone_id, a.created_at, a.decided_at, a.decision_comment,
                cu.full_name AS created_by_name, a.created_by, du.full_name AS decided_by_name,
                COALESCE((SELECT json_agg(ad.delivery_id) FROM acceptance_deliveries ad WHERE ad.acceptance_id = a.id), '[]'::json) AS delivery_ids
           FROM acceptances a JOIN users cu ON cu.id = a.created_by LEFT JOIN users du ON du.id = a.decided_by
          WHERE a.contract_id = $1 ORDER BY a.created_at DESC`, [ct.id]),
    ]);
    return { contract_id: ct.id, contract_code: ct.code, contract_status: ct.status, lines, deliveries: deliveries.rows, acceptances: acceptances.rows };
  });

  app.post('/contract/:contractId/deliveries', {
    schema: {
      tags: ['delivery'], params: Type.Object({ contractId: Uuid }),
      body: Type.Object({
        delivery_date: DateStr, delivered_by: Type.Optional(Type.String({ maxLength: 200 })), note: Type.Optional(Type.String({ maxLength: 1000 })),
        lines: Type.Array(Type.Object({
          contract_line_id: Uuid, quantity: Qty, condition: Type.Optional(lit(['GOOD', 'DAMAGED', 'SHORT_SHIPPED'])), note: Type.Optional(Type.String({ maxLength: 300 })),
        }), { minItems: 1, maxItems: 200 }),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'delivery.record');
    const b = req.body;
    const out = await withTx(db, async (c) => {
      const ct = await loadContract(c, p, req.params.contractId, true);
      if (ct.status !== 'ACTIVE') throw unprocessable('CONTRACT_NOT_ACTIVE', 'Deliveries can only be recorded on an ACTIVE contract');
      const future = await c.query(`SELECT $1::date > (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS f`, [b.delivery_date]);
      if (future.rows[0].f) throw badRequest('DELIVERY_DATE_IN_FUTURE', 'Delivery date cannot be in the future');
      if (b.lines.some((l) => !(Number(l.quantity) > 0))) throw badRequest('INVALID_QUANTITY', 'Quantity must be greater than zero');
      const ids = b.lines.map((l) => l.contract_line_id);
      if (new Set(ids).size !== ids.length) throw badRequest('DUPLICATE_LINE', 'A contract line can appear only once per delivery');
      const progress = await lineProgress(c, ct.id);
      for (const l of b.lines) {
        const row = progress.find((x) => x.contract_line_id === l.contract_line_id);
        if (!row) throw badRequest('INVALID_CONTRACT_LINE', 'Line does not belong to this contract');
        const ok = await c.query('SELECT ($1::numeric + $2::numeric) <= $3::numeric AS ok', [l.quantity, row.received, row.ordered]);
        if (!ok.rows[0].ok) throw unprocessable('OVER_DELIVERY', 'Received quantity would exceed the ordered quantity', { contract_line_id: l.contract_line_id, ordered: String(row.ordered), received: String(row.received) });
      }
      const code = await nextCode(c, 'delivery', 'DLV');
      const d = await c.query(
        `INSERT INTO deliveries (code, contract_id, delivery_date, delivered_by, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, code, delivery_date, status`,
        [code, ct.id, b.delivery_date, b.delivered_by ?? null, b.note ?? null, p.id]);
      for (const l of b.lines) {
        await c.query('INSERT INTO delivery_lines (delivery_id, contract_line_id, quantity, condition, note) VALUES ($1,$2,$3,$4,$5)',
          [d.rows[0].id, l.contract_line_id, l.quantity, l.condition ?? 'GOOD', l.note ?? null]);
      }
      await writeAudit(c, { ...auditCtx(req), action: 'delivery.recorded', entity: 'delivery', entityId: d.rows[0].id,
        after: { code, contract_id: ct.id, delivery_date: b.delivery_date, lines: b.lines.map((l) => ({ contract_line_id: l.contract_line_id, quantity: l.quantity, condition: l.condition ?? 'GOOD' })) } });
      return d.rows[0];
    });
    return reply.status(201).send(out);
  });

  app.post('/:id/cancel', {
    schema: { tags: ['delivery'], params: Type.Object({ id: Uuid }), body: Type.Object({ reason: Type.String({ minLength: 3, maxLength: 500 }) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'delivery.record');
    return withTx(db, async (c) => {
      const d = await c.query('SELECT * FROM deliveries WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!d.rowCount) throw notFound('Delivery');
      const ct = await loadContract(c, p, d.rows[0].contract_id, true);
      if (d.rows[0].status !== 'RECORDED') throw conflict('ALREADY_CANCELLED', 'Delivery is already cancelled');
      const used = await c.query(`SELECT a.code FROM acceptance_deliveries ad JOIN acceptances a ON a.id = ad.acceptance_id
                                   WHERE ad.delivery_id = $1 AND a.status IN ('SUBMITTED','ACCEPTED') LIMIT 1`, [d.rows[0].id]);
      if (used.rowCount) throw conflict('DELIVERY_IN_ACCEPTANCE', `Delivery is part of acceptance ${used.rows[0].code}`);
      await c.query(`UPDATE deliveries SET status = 'CANCELLED', cancel_reason = $2, cancelled_by = $3, cancelled_at = now() WHERE id = $1`, [d.rows[0].id, req.body.reason, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'delivery.cancelled', entity: 'delivery', entityId: d.rows[0].id, after: { code: d.rows[0].code, contract_id: ct.id, reason: req.body.reason } });
      return { ok: true };
    });
  });

  app.post('/contract/:contractId/acceptances', {
    schema: {
      tags: ['delivery'], params: Type.Object({ contractId: Uuid }),
      body: Type.Object({
        acceptance_type: lit(['GOODS', 'SERVICE']), delivery_ids: Type.Optional(Type.Array(Uuid, { maxItems: 100 })),
        milestone_id: Type.Optional(Uuid), note: Type.Optional(Type.String({ maxLength: 1000 })),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'delivery.record');
    const b = req.body;
    const out = await withTx(db, async (c) => {
      const ct = await loadContract(c, p, req.params.contractId, true);
      if (ct.status !== 'ACTIVE') throw unprocessable('CONTRACT_NOT_ACTIVE', 'Acceptance can only be raised on an ACTIVE contract');
      const dIds = [...new Set(b.delivery_ids ?? [])];
      if (b.acceptance_type === 'GOODS' && !dIds.length) throw unprocessable('NO_DELIVERY', 'Goods acceptance must reference at least one recorded delivery');
      if (dIds.length) {
        const d = await c.query(`SELECT id, status, contract_id FROM deliveries WHERE id = ANY($1::uuid[])`, [dIds]);
        if (d.rowCount !== dIds.length || d.rows.some((x) => x.contract_id !== ct.id)) throw badRequest('INVALID_DELIVERY', 'Some deliveries do not belong to this contract');
        if (d.rows.some((x) => x.status !== 'RECORDED')) throw unprocessable('DELIVERY_CANCELLED', 'A cancelled delivery cannot be accepted');
        const taken = await c.query(`SELECT a.code FROM acceptance_deliveries ad JOIN acceptances a ON a.id = ad.acceptance_id
                                      WHERE ad.delivery_id = ANY($1::uuid[]) AND a.status IN ('SUBMITTED','ACCEPTED') LIMIT 1`, [dIds]);
        if (taken.rowCount) throw conflict('DELIVERY_ALREADY_IN_ACCEPTANCE', `A delivery is already covered by acceptance ${taken.rows[0].code}`);
      }
      if (b.milestone_id) {
        const m = await c.query('SELECT id, is_cancelled FROM payment_milestones WHERE id = $1 AND contract_id = $2', [b.milestone_id, ct.id]);
        if (!m.rowCount || m.rows[0].is_cancelled) throw badRequest('INVALID_MILESTONE', 'Milestone does not belong to this contract or is cancelled');
      }
      const code = await nextCode(c, 'acceptance', 'ACC');
      const a = await c.query(
        `INSERT INTO acceptances (code, contract_id, milestone_id, acceptance_type, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, code, status`,
        [code, ct.id, b.milestone_id ?? null, b.acceptance_type, b.note ?? null, p.id]);
      for (const id of dIds) await c.query('INSERT INTO acceptance_deliveries (acceptance_id, delivery_id) VALUES ($1,$2)', [a.rows[0].id, id]);
      await writeAudit(c, { ...auditCtx(req), action: 'acceptance.submitted', entity: 'acceptance', entityId: a.rows[0].id,
        after: { code, contract_id: ct.id, acceptance_type: b.acceptance_type, milestone_id: b.milestone_id ?? null, delivery_ids: dIds } });
      return a.rows[0];
    });
    return reply.status(201).send(out);
  });

  app.post('/acceptances/:id/decision', {
    schema: {
      tags: ['delivery'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ decision: lit(['accept', 'reject']), comment: Type.Optional(Type.String({ maxLength: 500 })) }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'delivery.accept');
    const { decision, comment } = req.body;
    return withTx(db, async (c) => {
      const a = await c.query('SELECT * FROM acceptances WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!a.rowCount) throw notFound('Acceptance');
      const ct = await loadContract(c, p, a.rows[0].contract_id, true);
      if (a.rows[0].status !== 'SUBMITTED') throw conflict('ACCEPTANCE_NOT_PENDING', 'Acceptance has already been decided');
      if (a.rows[0].created_by === p.id) throw forbidden('The person who raised the acceptance cannot decide it', 'SOD_VIOLATION');
      if (decision === 'reject' && (comment ?? '').trim().length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required to reject');
      const status = decision === 'accept' ? 'ACCEPTED' : 'REJECTED';
      await c.query('UPDATE acceptances SET status = $2, decided_by = $3, decided_at = now(), decision_comment = $4 WHERE id = $1', [a.rows[0].id, status, p.id, comment ?? null]);
      if (status === 'ACCEPTED' && a.rows[0].milestone_id) {
        await c.query('UPDATE payment_milestones SET acceptance_ref = $2, updated_at = now() WHERE id = $1', [a.rows[0].milestone_id, a.rows[0].code]);
      }
      await writeAudit(c, { ...auditCtx(req), action: status === 'ACCEPTED' ? 'acceptance.accepted' : 'acceptance.rejected', entity: 'acceptance', entityId: a.rows[0].id,
        before: { status: 'SUBMITTED' }, after: { status, code: a.rows[0].code, contract_id: ct.id, milestone_id: a.rows[0].milestone_id, comment: comment ?? null } });
      return { id: a.rows[0].id, code: a.rows[0].code, status };
    });
  });
};

export default routes;
