import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { conflict, notFound } from '../../core/errors.js';
import { requirePerm, SqlParams } from '../../core/rbac/policy.js';
import { lit, Paging, Uuid } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';

export const VENDOR_TYPES = ['OEM', 'DISTRIBUTOR', 'SI', 'SERVICE', 'CONTRACTOR', 'OTHER'] as const;
export const VENDOR_STATUSES = ['ACTIVE', 'BLACKLISTED', 'INACTIVE'] as const;

const fields = {
  name: Type.String({ minLength: 2, maxLength: 300 }),
  tax_code: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: '^[0-9]{10}(-[0-9]{3})?$' })])),
  vendor_type: Type.Optional(lit(VENDOR_TYPES)),
  contact_name: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 200 })])),
  email: Type.Optional(Type.Union([Type.Null(), Type.String({ format: 'email', maxLength: 200 })])),
  phone: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 50 })])),
};

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['vendor'],
      querystring: Type.Object({ q: Type.Optional(Type.String({ maxLength: 100 })), status: Type.Optional(lit(VENDOR_STATUSES)), ...Paging }),
    },
  }, async (req) => {
    requirePerm(me(req), 'vendor.read');
    const params = new SqlParams();
    const where = ['TRUE'];
    if (req.query.q) { const v = params.add(`%${req.query.q}%`); where.push(`(v.code ILIKE ${v} OR v.name ILIKE ${v} OR v.tax_code ILIKE ${v})`); }
    if (req.query.status) where.push(`v.status = ${params.add(req.query.status)}`);
    const size = req.query.page_size ?? 50;
    const r = await db.query(
      `SELECT v.id, v.code, v.name, v.tax_code, v.vendor_type, v.status, v.contact_name, v.email, v.phone, v.created_at, COUNT(*) OVER() AS total_count
         FROM vendors v WHERE ${where.join(' AND ')} ORDER BY v.name LIMIT ${params.add(size)} OFFSET ${params.add(((req.query.page ?? 1) - 1) * size)}`,
      params.values);
    return { items: r.rows.map(({ total_count, ...x }) => x), total: Number(r.rows[0]?.total_count ?? 0) };
  });

  app.post('/', { schema: { tags: ['vendor'], body: Type.Object(fields) } }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    const row = await withTx(db, async (c) => {
      if (req.body.tax_code) {
        const dup = await c.query('SELECT code FROM vendors WHERE tax_code = $1', [req.body.tax_code]);
        if (dup.rowCount) throw conflict('DUPLICATE_TAX_CODE', `Vendor with this tax code already exists (${dup.rows[0].code})`);
      }
      const n = await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ('vendor', 0, 1)
                               ON CONFLICT (kind, year) DO UPDATE SET last_no = code_counters.last_no + 1 RETURNING last_no`);
      const code = `NCC-${String(n.rows[0].last_no).padStart(5, '0')}`;
      const r = await c.query(
        `INSERT INTO vendors (code, name, tax_code, vendor_type, contact_name, email, phone, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [code, req.body.name, req.body.tax_code ?? null, req.body.vendor_type ?? 'OTHER', req.body.contact_name ?? null,
         req.body.email ?? null, req.body.phone ?? null, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.created', entity: 'vendor', entityId: r.rows[0].id, after: r.rows[0] });
      return r.rows[0];
    });
    return reply.status(201).send(row);
  });

  app.patch('/:id', {
    schema: {
      tags: ['vendor'], params: Type.Object({ id: Uuid }),
      body: Type.Partial(Type.Object({ ...fields, status: lit(VENDOR_STATUSES), status_reason: Type.String({ minLength: 5, maxLength: 1000 }) })),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    return withTx(db, async (c) => {
      const cur = await c.query('SELECT * FROM vendors WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!cur.rowCount) throw notFound('Vendor');
      const b = req.body;
      if (b.status && b.status !== cur.rows[0].status && !b.status_reason) throw conflict('REASON_REQUIRED', 'A reason is required to change vendor status');
      const r = await c.query(
        `UPDATE vendors SET name = COALESCE($2, name), tax_code = CASE WHEN $3::boolean THEN $4 ELSE tax_code END,
                vendor_type = COALESCE($5, vendor_type), contact_name = CASE WHEN $6::boolean THEN $7 ELSE contact_name END,
                email = CASE WHEN $8::boolean THEN $9 ELSE email END, phone = CASE WHEN $10::boolean THEN $11 ELSE phone END,
                status = COALESCE($12, status)
          WHERE id = $1 RETURNING *`,
        [req.params.id, b.name ?? null, b.tax_code !== undefined, b.tax_code ?? null, b.vendor_type ?? null,
         b.contact_name !== undefined, b.contact_name ?? null, b.email !== undefined, b.email ?? null, b.phone !== undefined, b.phone ?? null,
         b.status ?? null]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.updated', entity: 'vendor', entityId: req.params.id, before: cur.rows[0], after: { ...b } });
      return r.rows[0];
    });
  });
};

export default routes;
