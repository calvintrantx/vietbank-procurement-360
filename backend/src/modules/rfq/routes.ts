import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { prAccessCond, requirePerm, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { Currency, DateStr, lit, Pct, Qty, Money, Uuid } from '../../core/schemas.js';
import { withTx, type DbClient } from '../../db/pool.js';

export const RFQ_STATUSES = ['DRAFT', 'ISSUED', 'CLOSED', 'AWARDED', 'CANCELLED'] as const;

async function nextRfqCode(c: DbClient): Promise<string> {
  const year = new Date().getFullYear();
  const n = await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ('rfq', $1, 1)
                           ON CONFLICT (kind, year) DO UPDATE SET last_no = code_counters.last_no + 1 RETURNING last_no`, [year]);
  return `RFQ-${year}-${String(n.rows[0].last_no).padStart(4, '0')}`;
}

/** Tải RFQ trong phạm vi quyền xem PR của người dùng (ngoài phạm vi: 404). */
async function loadRfq(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(
    `SELECT r.*, pr.code AS pr_code, pr.title AS pr_title, pr.status AS pr_status
       FROM rfqs r JOIN purchase_requests pr ON pr.id = r.pr_id
      WHERE r.id = ${idP} AND pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', params)} ${forUpdate ? 'FOR UPDATE OF r' : ''}`,
    params.values);
  if (!r.rowCount) throw notFound('RFQ');
  return r.rows[0];
}

async function activeVendor(c: DbClient, vendorId: string) {
  const v = await c.query('SELECT id, code, name, status FROM vendors WHERE id = $1', [vendorId]);
  if (!v.rowCount) throw badRequest('INVALID_VENDOR', 'Vendor not found');
  if (v.rows[0].status !== 'ACTIVE') throw unprocessable('VENDOR_NOT_ACTIVE', `Vendor ${v.rows[0].code} is ${v.rows[0].status} and cannot be selected`);
  return v.rows[0];
}

/** Bảng so sánh giá: theo từng hạng mục và tổng từng NCC (tính bằng numeric trong SQL). */
export async function comparison(c: DbClient, rfqId: string) {
  const items = (await c.query('SELECT id, line_no, description, uom, quantity FROM rfq_items WHERE rfq_id = $1 ORDER BY line_no', [rfqId])).rows;
  const quotes = (await c.query(
    `SELECT q.id, q.vendor_id, v.code AS vendor_code, v.name AS vendor_name, v.status AS vendor_status, q.vat_rate, q.amount_before_vat, q.vat_amount, q.total_amount,
            q.delivery_days, q.validity_days, q.payment_terms,
            RANK() OVER (ORDER BY q.total_amount) AS rank,
            ROUND((q.total_amount - MIN(q.total_amount) OVER ()) * 100 / NULLIF(MIN(q.total_amount) OVER (), 0), 2) AS delta_pct
       FROM rfq_quotes q JOIN vendors v ON v.id = q.vendor_id WHERE q.rfq_id = $1 ORDER BY q.total_amount, v.code`, [rfqId])).rows;
  const lines = (await c.query(
    `SELECT ql.quote_id, ql.rfq_item_id, ql.unit_price, ql.amount FROM rfq_quote_lines ql JOIN rfq_quotes q ON q.id = ql.quote_id WHERE q.rfq_id = $1`, [rfqId])).rows;
  const matrix = items.map((it) => {
    const prices = quotes.map((q) => {
      const l = lines.find((x) => x.quote_id === q.id && x.rfq_item_id === it.id);
      return { vendor_id: q.vendor_id, unit_price: l?.unit_price ?? null, amount: l?.amount ?? null };
    });
    const nums = prices.filter((x) => x.unit_price !== null).map((x) => Number(x.unit_price));
    const min = nums.length ? Math.min(...nums) : null;
    return { ...it, prices: prices.map((x) => ({ ...x, is_lowest: min !== null && x.unit_price !== null && Number(x.unit_price) === min })) };
  });
  return {
    quote_count: quotes.length,
    fewer_than_three: quotes.length < 3,
    lowest_vendor_id: quotes[0]?.vendor_id ?? null,
    quotes: quotes.map((q) => ({ ...q, rank: Number(q.rank) })),
    items: matrix,
  };
}

const ItemBody = Type.Object({
  pr_line_id: Type.Optional(Uuid),
  description: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  uom: Type.Optional(Type.String({ maxLength: 30 })),
  quantity: Type.Optional(Qty),
});

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['rfq'],
      querystring: Type.Object({ pr_id: Type.Optional(Uuid), status: Type.Optional(lit(RFQ_STATUSES)) }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const params = new SqlParams();
    const where = [`pr.deleted_at IS NULL`, prAccessCond(p, 'pr.read', 'pr', params)];
    if (req.query.pr_id) where.push(`r.pr_id = ${params.add(req.query.pr_id)}`);
    if (req.query.status) where.push(`r.status = ${params.add(req.query.status)}`);
    const r = await db.query(
      `SELECT r.id, r.code, r.kind, r.title, r.status, r.pr_id, pr.code AS pr_code, r.due_date, r.created_at,
              (SELECT count(*)::int FROM rfq_invitations i WHERE i.rfq_id = r.id) AS invited_count,
              (SELECT count(*)::int FROM rfq_quotes q WHERE q.rfq_id = r.id) AS quote_count
         FROM rfqs r JOIN purchase_requests pr ON pr.id = r.pr_id WHERE ${where.join(' AND ')} ORDER BY r.created_at DESC LIMIT 200`, params.values);
    return { items: r.rows };
  });

  app.get('/:id', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const rfq = await loadRfq(db, p, req.params.id);
    const [items, inv] = await Promise.all([
      db.query('SELECT id, line_no, pr_line_id, description, uom, quantity FROM rfq_items WHERE rfq_id = $1 ORDER BY line_no', [rfq.id]),
      db.query(`SELECT i.vendor_id, v.code AS vendor_code, v.name AS vendor_name, v.status AS vendor_status, i.invited_at,
                       EXISTS (SELECT 1 FROM rfq_quotes q WHERE q.rfq_id = i.rfq_id AND q.vendor_id = i.vendor_id) AS has_quote
                  FROM rfq_invitations i JOIN vendors v ON v.id = i.vendor_id WHERE i.rfq_id = $1 ORDER BY v.code`, [rfq.id]),
    ]);
    const cmp = await comparison(db, rfq.id);
    return { ...rfq, items: items.rows, invitations: inv.rows, comparison: cmp, can_manage: p.perms['rfq.manage'] !== undefined, can_award: p.perms['rfq.award'] !== undefined && rfq.created_by !== p.id };
  });

  app.post('/', {
    schema: {
      tags: ['rfq'],
      body: Type.Object({
        pr_id: Uuid, kind: Type.Optional(lit(['RFQ', 'RFP'] as const)), title: Type.String({ minLength: 3, maxLength: 300 }),
        description: Type.Optional(Type.String({ maxLength: 5000 })), due_date: Type.Optional(DateStr), currency: Type.Optional(Currency),
        items: Type.Optional(Type.Array(ItemBody, { minItems: 1, maxItems: 300 })), vendor_ids: Type.Optional(Type.Array(Uuid, { maxItems: 50 })),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    const b = req.body;
    const id = await withTx(db, async (c) => {
      const params = new SqlParams();
      const prRow = await c.query(
        `SELECT pr.id, pr.status FROM purchase_requests pr WHERE pr.id = ${params.add(b.pr_id)} AND pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', params)}`, params.values);
      if (!prRow.rowCount) throw notFound('Purchase request');
      if (['CANCELLED', 'CLOSED'].includes(prRow.rows[0].status)) throw conflict('PR_LOCKED', 'RFQ cannot be created for a closed or cancelled PR');
      const code = await nextRfqCode(c);
      const r = await c.query(
        `INSERT INTO rfqs (code, pr_id, kind, title, description, currency, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [code, b.pr_id, b.kind ?? 'RFQ', b.title, b.description ?? null, b.currency ?? 'VND', b.due_date ?? null, p.id]);
      const rfqId = r.rows[0].id as string;
      // Hạng mục: theo danh sách gửi lên, nếu không thì lấy toàn bộ dòng PR, nếu PR không có dòng thì 1 hạng mục "toàn gói".
      let items: { pr_line_id: string | null; description: string; uom: string; quantity: string }[] = [];
      if (b.items) {
        for (const it of b.items) {
          if (it.pr_line_id) {
            const l = await c.query('SELECT id, item_name, uom, quantity FROM pr_line_items WHERE id = $1 AND pr_id = $2 AND deleted_at IS NULL', [it.pr_line_id, b.pr_id]);
            if (!l.rowCount) throw badRequest('INVALID_PR_LINE', 'PR line does not belong to this PR');
            items.push({ pr_line_id: it.pr_line_id, description: it.description ?? l.rows[0].item_name, uom: it.uom ?? l.rows[0].uom, quantity: it.quantity ?? String(l.rows[0].quantity) });
          } else {
            if (!it.description || !it.quantity) throw badRequest('INVALID_ITEM', 'description and quantity are required for a free item');
            items.push({ pr_line_id: null, description: it.description, uom: it.uom ?? 'unit', quantity: it.quantity });
          }
        }
      } else {
        const lines = await c.query('SELECT id, item_name, uom, quantity FROM pr_line_items WHERE pr_id = $1 AND deleted_at IS NULL ORDER BY line_no', [b.pr_id]);
        items = lines.rows.length
          ? lines.rows.map((l) => ({ pr_line_id: l.id, description: l.item_name, uom: l.uom, quantity: String(l.quantity) }))
          : [{ pr_line_id: null, description: b.title, uom: 'gói', quantity: '1' }];
      }
      for (const [i, it] of items.entries()) {
        await c.query('INSERT INTO rfq_items (rfq_id, line_no, pr_line_id, description, uom, quantity) VALUES ($1,$2,$3,$4,$5,$6)', [rfqId, i + 1, it.pr_line_id, it.description, it.uom, it.quantity]);
      }
      for (const vid of new Set(b.vendor_ids ?? [])) {
        await activeVendor(c, vid);
        await c.query('INSERT INTO rfq_invitations (rfq_id, vendor_id, invited_by) VALUES ($1,$2,$3)', [rfqId, vid, p.id]);
      }
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.created', entity: 'rfq', entityId: rfqId, after: { code, pr_id: b.pr_id, items: items.length, vendors: b.vendor_ids?.length ?? 0 } });
      return rfqId;
    });
    return reply.status(201).send(await (async () => { const rfq = await loadRfq(db, p, id); return { id: rfq.id, code: rfq.code, status: rfq.status }; })());
  });

  app.post('/:id/invitations', {
    schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }), body: Type.Object({ vendor_id: Uuid }) },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    await withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (!['DRAFT', 'ISSUED'].includes(rfq.status)) throw conflict('RFQ_NOT_OPEN', 'Vendors can only be invited while the RFQ is draft or issued');
      await activeVendor(c, req.body.vendor_id);
      const dup = await c.query('SELECT 1 FROM rfq_invitations WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, req.body.vendor_id]);
      if (dup.rowCount) throw conflict('ALREADY_INVITED', 'Vendor is already invited');
      await c.query('INSERT INTO rfq_invitations (rfq_id, vendor_id, invited_by) VALUES ($1,$2,$3)', [rfq.id, req.body.vendor_id, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.vendor_invited', entity: 'rfq', entityId: rfq.id, after: { vendor_id: req.body.vendor_id } });
    });
    return reply.status(201).send({ ok: true });
  });

  app.post('/:id/issue', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.status !== 'DRAFT') throw conflict('RFQ_NOT_DRAFT', 'Only a draft RFQ can be issued');
      const n = await c.query('SELECT count(*)::int AS n FROM rfq_invitations WHERE rfq_id = $1', [rfq.id]);
      if (n.rows[0].n < 1) throw unprocessable('NO_VENDOR_INVITED', 'Invite at least one vendor before issuing');
      await c.query(`UPDATE rfqs SET status = 'ISSUED', issued_at = now(), updated_at = now() WHERE id = $1`, [rfq.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.issued', entity: 'rfq', entityId: rfq.id, before: { status: 'DRAFT' }, after: { status: 'ISSUED' } });
      return { id: rfq.id, status: 'ISSUED' };
    });
  });

  app.post('/:id/quotes', {
    schema: {
      tags: ['rfq'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        vendor_id: Uuid, vat_rate: Type.Optional(Pct), delivery_days: Type.Optional(Type.Integer({ minimum: 0, maximum: 3650 })),
        validity_days: Type.Optional(Type.Integer({ minimum: 0, maximum: 3650 })), payment_terms: Type.Optional(Type.String({ maxLength: 300 })),
        notes: Type.Optional(Type.String({ maxLength: 2000 })),
        lines: Type.Array(Type.Object({ rfq_item_id: Uuid, unit_price: Money }), { minItems: 1, maxItems: 300 }),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    const b = req.body;
    await withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.status !== 'ISSUED') throw conflict('RFQ_NOT_ISSUED', 'Quotes can only be recorded while the RFQ is issued');
      await activeVendor(c, b.vendor_id);
      const inv = await c.query('SELECT 1 FROM rfq_invitations WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, b.vendor_id]);
      if (!inv.rowCount) throw unprocessable('VENDOR_NOT_INVITED', 'Only invited vendors can quote');
      const dup = await c.query('SELECT 1 FROM rfq_quotes WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, b.vendor_id]);
      if (dup.rowCount) throw conflict('QUOTE_EXISTS', 'This vendor already has a quote on this RFQ');
      const items = (await c.query('SELECT id, quantity FROM rfq_items WHERE rfq_id = $1', [rfq.id])).rows;
      const ids = b.lines.map((l) => l.rfq_item_id);
      if (new Set(ids).size !== ids.length || ids.length !== items.length || items.some((i) => !ids.includes(i.id))) {
        throw unprocessable('QUOTE_INCOMPLETE', 'A quote must price every RFQ item exactly once');
      }
      const q = await c.query(
        `INSERT INTO rfq_quotes (rfq_id, vendor_id, vat_rate, amount_before_vat, vat_amount, total_amount, delivery_days, validity_days, payment_terms, notes, recorded_by)
         VALUES ($1,$2,$3::numeric,0,0,0,$4,$5,$6,$7,$8) RETURNING id`,
        [rfq.id, b.vendor_id, b.vat_rate ?? '0', b.delivery_days ?? null, b.validity_days ?? null, b.payment_terms ?? null, b.notes ?? null, p.id]);
      for (const l of b.lines) {
        await c.query(
          `INSERT INTO rfq_quote_lines (quote_id, rfq_item_id, unit_price, amount)
           SELECT $1, i.id, $3::numeric, ROUND(i.quantity * $3::numeric, 2) FROM rfq_items i WHERE i.id = $2`, [q.rows[0].id, l.rfq_item_id, l.unit_price]);
      }
      await c.query(
        `UPDATE rfq_quotes SET amount_before_vat = s.sum, vat_amount = ROUND(s.sum * vat_rate / 100, 2), total_amount = s.sum + ROUND(s.sum * vat_rate / 100, 2)
           FROM (SELECT COALESCE(SUM(amount), 0) AS sum FROM rfq_quote_lines WHERE quote_id = $1) s WHERE id = $1`, [q.rows[0].id]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.quote_recorded', entity: 'rfq', entityId: rfq.id, after: { vendor_id: b.vendor_id, quote_id: q.rows[0].id } });
    });
    return reply.status(201).send(await comparison(db, req.params.id));
  });

  app.get('/:id/comparison', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const rfq = await loadRfq(db, p, req.params.id);
    return comparison(db, rfq.id);
  });

  app.post('/:id/close', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.status !== 'ISSUED') throw conflict('RFQ_NOT_ISSUED', 'Only an issued RFQ can be closed');
      const n = await c.query('SELECT count(*)::int AS n FROM rfq_quotes WHERE rfq_id = $1', [rfq.id]);
      if (n.rows[0].n < 1) throw unprocessable('NO_QUOTES', 'Record at least one quote before closing');
      await c.query(`UPDATE rfqs SET status = 'CLOSED', closed_at = now(), updated_at = now() WHERE id = $1`, [rfq.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.closed', entity: 'rfq', entityId: rfq.id, before: { status: 'ISSUED' }, after: { status: 'CLOSED' } });
      return { id: rfq.id, status: 'CLOSED' };
    });
  });

  /** Chọn NCC trúng. Maker-Checker: người tạo RFQ không được tự chọn. Cần lý do nếu không phải giá thấp nhất hoặc có dưới 3 báo giá. */
  app.post('/:id/award', {
    schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }), body: Type.Object({ vendor_id: Uuid, reason: Type.Optional(Type.String({ maxLength: 2000 })) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.award');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.status !== 'CLOSED') throw conflict('RFQ_NOT_CLOSED', 'Close the RFQ before awarding');
      if (rfq.created_by === p.id) throw forbidden('Maker-checker: the creator of an RFQ cannot award it', 'SOD_VIOLATION');
      await activeVendor(c, req.body.vendor_id);
      const cmp = await comparison(c, rfq.id);
      if (!cmp.quotes.some((q) => q.vendor_id === req.body.vendor_id)) throw unprocessable('NO_QUOTE_FOR_VENDOR', 'The selected vendor has no quote');
      const needReason = req.body.vendor_id !== cmp.lowest_vendor_id || cmp.fewer_than_three;
      if (needReason && (req.body.reason ?? '').trim().length < 10) {
        throw unprocessable('AWARD_REASON_REQUIRED', 'A reason (at least 10 characters) is required when the winner is not the lowest price or fewer than 3 quotes were received');
      }
      await c.query(`UPDATE rfqs SET status = 'AWARDED', awarded_vendor_id = $2, award_reason = $3, awarded_by = $4, awarded_at = now(), updated_at = now() WHERE id = $1`,
        [rfq.id, req.body.vendor_id, req.body.reason ?? null, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.awarded', entity: 'rfq', entityId: rfq.id, before: { status: 'CLOSED' }, after: { status: 'AWARDED', vendor_id: req.body.vendor_id, reason: req.body.reason ?? null, lowest: cmp.lowest_vendor_id } });
      return { id: rfq.id, status: 'AWARDED', awarded_vendor_id: req.body.vendor_id };
    });
  });

  /** Dữ liệu điền sẵn để lập TTMS từ RFQ đã chọn NCC (dùng với POST /ttms). */
  app.get('/:id/ttms-draft', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const rfq = await loadRfq(db, p, req.params.id);
    if (rfq.status !== 'AWARDED') throw conflict('RFQ_NOT_AWARDED', 'Award a vendor before creating a TTMS draft');
    const q = await db.query('SELECT id, vat_rate, amount_before_vat FROM rfq_quotes WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, rfq.awarded_vendor_id]);
    const lines = await db.query(
      `SELECT i.pr_line_id, i.quantity, ql.unit_price, ql.amount FROM rfq_items i JOIN rfq_quote_lines ql ON ql.rfq_item_id = i.id AND ql.quote_id = $1 WHERE i.rfq_id = $2 ORDER BY i.line_no`,
      [q.rows[0].id, rfq.id]);
    const vat = String(q.rows[0].vat_rate);
    return {
      title: `TTMS ${rfq.pr_title}`,
      source_rfq: rfq.code,
      lines: lines.rows.map((l) => l.pr_line_id
        ? { pr_line_id: l.pr_line_id, vendor_id: rfq.awarded_vendor_id, quantity: String(l.quantity), unit_price: String(l.unit_price), vat_rate: vat }
        : { pr_id: rfq.pr_id, vendor_id: rfq.awarded_vendor_id, quantity: '1', unit_price: String(l.amount), vat_rate: vat }),
    };
  });

  app.post('/:id/cancel', {
    schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }), body: Type.Object({ reason: Type.String({ minLength: 5, maxLength: 1000 }) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (['AWARDED', 'CANCELLED'].includes(rfq.status)) throw conflict('RFQ_FINAL', 'An awarded or cancelled RFQ cannot be cancelled');
      await c.query(`UPDATE rfqs SET status = 'CANCELLED', cancel_reason = $2, updated_at = now() WHERE id = $1`, [rfq.id, req.body.reason]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.cancelled', entity: 'rfq', entityId: rfq.id, before: { status: rfq.status }, after: { status: 'CANCELLED', reason: req.body.reason } });
      return { id: rfq.id, status: 'CANCELLED' };
    });
  });
};

export default routes;
