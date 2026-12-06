import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import { requirePerm, SqlParams } from '../../core/rbac/policy.js';
import { DateStr, lit, Paging, Uuid } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { assertVendorType, registerVendorRelations, vendorContacts, vendorSignatories } from './relations.js';

/** Loại NCC mặc định (seed). Từ MN-6 danh mục cấu hình trong bảng vendor_types (`/vendors/types`). */
export const VENDOR_TYPES = ['OEM', 'DISTRIBUTOR', 'SI', 'SERVICE', 'CONTRACTOR', 'OTHER'] as const;
export const DD_TYPES = ['LEGAL', 'FINANCIAL', 'TAX', 'REFERENCE', 'SECURITY', 'OTHER'] as const;
export const DD_RESULTS = ['PASS', 'CONDITIONAL', 'FAIL'] as const;
/** Trọng số scorecard (tổng 100): chất lượng 30, giao hàng 25, giá 20, dịch vụ 15, tuân thủ 10. */
export const SCORE_WEIGHTS = { quality: 30, delivery: 25, price: 20, service: 15, compliance: 10 } as const;
export function scorecardTotal(s: Record<keyof typeof SCORE_WEIGHTS, number>): number {
  const t = (Object.keys(SCORE_WEIGHTS) as (keyof typeof SCORE_WEIGHTS)[]).reduce((a, k) => a + (s[k] / 5) * SCORE_WEIGHTS[k], 0);
  return Math.round(t * 100) / 100;
}
export const VENDOR_STATUSES = ['ACTIVE', 'BLACKLISTED', 'INACTIVE'] as const;

const fields = {
  name: Type.String({ minLength: 2, maxLength: 300 }),
  tax_code: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: '^[0-9]{10}(-[0-9]{3})?$' })])),
  vendor_type: Type.Optional(Type.String({ pattern: '^[A-Z][A-Z0-9_]{1,29}$' })),
  contact_name: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 200 })])),
  email: Type.Optional(Type.Union([Type.Null(), Type.String({ format: 'email', maxLength: 200 })])),
  phone: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 50 })])),
  short_name: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 100 })])),
  address: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 500 })])),
  website: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 200 })])),
  legal_representative: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 200 })])),
  relationship_since: Type.Optional(Type.Union([Type.Null(), DateStr])),
  relationship_note: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 1000 })])),
};
/** Trường tuỳ chọn cập nhật được bằng PATCH (null = xoá). */
const OPTIONAL_FIELDS = ['tax_code', 'contact_name', 'email', 'phone', 'short_name', 'address', 'website', 'legal_representative', 'relationship_since', 'relationship_note'] as const;
const VENDOR_COLS = `v.id, v.code, v.name, v.short_name, v.tax_code, v.vendor_type, vt.name_vi AS vendor_type_name_vi, vt.name_en AS vendor_type_name_en, v.status,
  v.contact_name, v.email, v.phone, v.address, v.website, v.legal_representative, v.relationship_since, v.relationship_note, v.version, v.created_at`;

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);
  registerVendorRelations(app as any);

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
      `SELECT ${VENDOR_COLS}, COUNT(*) OVER() AS total_count
         FROM vendors v LEFT JOIN vendor_types vt ON vt.code = v.vendor_type WHERE ${where.join(' AND ')} ORDER BY v.name LIMIT ${params.add(size)} OFFSET ${params.add(((req.query.page ?? 1) - 1) * size)}`,
      params.values);
    return { items: r.rows.map(({ total_count, ...x }) => x), total: Number(r.rows[0]?.total_count ?? 0) };
  });

  app.get('/:id', { schema: { tags: ['vendor'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    requirePerm(me(req), 'vendor.read');
    const v = await db.query(`SELECT ${VENDOR_COLS} FROM vendors v LEFT JOIN vendor_types vt ON vt.code = v.vendor_type WHERE v.id = $1`, [req.params.id]);
    if (!v.rowCount) throw notFound('Vendor');
    const [dd, sc, cats, contacts, signatories] = await Promise.all([
      db.query(`SELECT d.id, d.check_type, d.result, d.valid_until, d.notes, d.checked_at, u.full_name AS checked_by_name
                  FROM vendor_due_diligence d JOIN users u ON u.id = d.checked_by WHERE d.vendor_id = $1 ORDER BY d.checked_at DESC`, [req.params.id]),
      db.query(`SELECT s.id, s.period, s.quality, s.delivery, s.price, s.service, s.compliance, s.total_score, s.comment, s.evaluated_at, u.full_name AS evaluated_by_name
                  FROM vendor_scorecards s JOIN users u ON u.id = s.evaluated_by WHERE s.vendor_id = $1 ORDER BY s.period DESC`, [req.params.id]),
      db.query(`SELECT vc.category_id, cat.code AS category_code, cat.name_vi AS category_name, vc.status, vc.valid_until, vc.note, vc.approved_at, u.full_name AS approved_by_name,
                       (vc.status = 'APPROVED' AND (vc.valid_until IS NULL OR vc.valid_until >= CURRENT_DATE)) AS is_effective
                  FROM vendor_categories vc JOIN categories cat ON cat.id = vc.category_id JOIN users u ON u.id = vc.approved_by
                 WHERE vc.vendor_id = $1 ORDER BY cat.code`, [req.params.id]),
      vendorContacts(db, req.params.id),
      vendorSignatories(db, req.params.id),
    ]);
    const scores = sc.rows.map((r) => Number(r.total_score));
    return {
      ...v.rows[0], due_diligence: dd.rows, scorecards: sc.rows, categories: cats.rows, contacts, signatories,
      average_score: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100 : null,
    };
  });

  app.post('/:id/due-diligence', {
    schema: {
      tags: ['vendor'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        check_type: lit(DD_TYPES), result: lit(DD_RESULTS),
        valid_until: Type.Optional(Type.String({ format: 'date' })), notes: Type.Optional(Type.String({ maxLength: 2000 })),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    const row = await withTx(db, async (c) => {
      const v = await c.query('SELECT id FROM vendors WHERE id = $1', [req.params.id]);
      if (!v.rowCount) throw notFound('Vendor');
      const r = await c.query(
        `INSERT INTO vendor_due_diligence (vendor_id, check_type, result, valid_until, notes, checked_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [req.params.id, req.body.check_type, req.body.result, req.body.valid_until ?? null, req.body.notes ?? null, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.due_diligence_recorded', entity: 'vendor', entityId: req.params.id, after: r.rows[0] });
      return r.rows[0];
    });
    return reply.status(201).send(row);
  });

  const Score = Type.Integer({ minimum: 1, maximum: 5 });
  app.post('/:id/scorecards', {
    schema: {
      tags: ['vendor'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        period: Type.String({ pattern: '^[0-9]{4}-(Q[1-4]|H[12]|FY)$' }),
        quality: Score, delivery: Score, price: Score, service: Score, compliance: Score,
        comment: Type.Optional(Type.String({ maxLength: 2000 })),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    const b = req.body;
    const total = scorecardTotal(b);
    const row = await withTx(db, async (c) => {
      const v = await c.query('SELECT id FROM vendors WHERE id = $1', [req.params.id]);
      if (!v.rowCount) throw notFound('Vendor');
      const dup = await c.query('SELECT 1 FROM vendor_scorecards WHERE vendor_id = $1 AND period = $2', [req.params.id, b.period]);
      if (dup.rowCount) throw conflict('DUPLICATE_SCORECARD', `A scorecard for ${b.period} already exists`);
      const r = await c.query(
        `INSERT INTO vendor_scorecards (vendor_id, period, quality, delivery, price, service, compliance, total_score, comment, evaluated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [req.params.id, b.period, b.quality, b.delivery, b.price, b.service, b.compliance, total, b.comment ?? null, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.scorecard_recorded', entity: 'vendor', entityId: req.params.id, after: r.rows[0] });
      return r.rows[0];
    });
    return reply.status(201).send(row);
  });

  app.post('/', { schema: { tags: ['vendor'], body: Type.Object(fields) } }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    const row = await withTx(db, async (c) => {
      await assertVendorType(c, req.body.vendor_type ?? 'OTHER');
      if (req.body.tax_code) {
        const dup = await c.query('SELECT code FROM vendors WHERE tax_code = $1', [req.body.tax_code]);
        if (dup.rowCount) throw conflict('DUPLICATE_TAX_CODE', `Vendor with this tax code already exists (${dup.rows[0].code})`);
      }
      const n = await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ('vendor', 0, 1)
                               ON CONFLICT (kind, year) DO UPDATE SET last_no = code_counters.last_no + 1 RETURNING last_no`);
      const code = `NCC-${String(n.rows[0].last_no).padStart(5, '0')}`;
      const r = await c.query(
        `INSERT INTO vendors (code, name, tax_code, vendor_type, contact_name, email, phone, short_name, address, website, legal_representative,
                              relationship_since, relationship_note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [code, req.body.name, req.body.tax_code ?? null, req.body.vendor_type ?? 'OTHER', req.body.contact_name ?? null,
         req.body.email ?? null, req.body.phone ?? null, req.body.short_name ?? null, req.body.address ?? null, req.body.website ?? null,
         req.body.legal_representative ?? null, req.body.relationship_since ?? null, req.body.relationship_note ?? null, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.created', entity: 'vendor', entityId: r.rows[0].id, after: r.rows[0] });
      return r.rows[0];
    });
    return reply.status(201).send(row);
  });

  app.patch('/:id', {
    schema: {
      tags: ['vendor'], params: Type.Object({ id: Uuid }),
      body: Type.Partial(Type.Object({ ...fields, status: lit(VENDOR_STATUSES), status_reason: Type.String({ minLength: 5, maxLength: 1000 }), version: Type.Integer({ minimum: 1 }) })),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    return withTx(db, async (c) => {
      const cur = await c.query('SELECT * FROM vendors WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!cur.rowCount) throw notFound('Vendor');
      const b = req.body;
      if (b.version !== undefined && b.version !== cur.rows[0].version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: cur.rows[0].version });
      if (b.status && b.status !== cur.rows[0].status && !b.status_reason) throw conflict('REASON_REQUIRED', 'A reason is required to change vendor status');
      if (b.vendor_type && b.vendor_type !== cur.rows[0].vendor_type) await assertVendorType(c, b.vendor_type);
      if (b.tax_code && b.tax_code !== cur.rows[0].tax_code) {
        const dup = await c.query('SELECT code FROM vendors WHERE tax_code = $1 AND id <> $2', [b.tax_code, req.params.id]);
        if (dup.rowCount) throw conflict('DUPLICATE_TAX_CODE', `Vendor with this tax code already exists (${dup.rows[0].code})`);
      }
      const params: unknown[] = [req.params.id, b.name ?? null, b.vendor_type ?? null, b.status ?? null];
      const sets = ['name = COALESCE($2, name)', 'vendor_type = COALESCE($3, vendor_type)', 'status = COALESCE($4, status)'];
      for (const f of OPTIONAL_FIELDS) {
        if ((b as any)[f] !== undefined) { params.push((b as any)[f]); sets.push(`${f} = $${params.length}`); }
      }
      const r = await c.query(`UPDATE vendors SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`, params);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.updated', entity: 'vendor', entityId: req.params.id, before: cur.rows[0], after: { ...b } });
      return r.rows[0];
    });
  });

  /**
   * Ngành hàng được duyệt của NCC (REQ-MN-018, Phase MN-4b): điều kiện mời NCC vào RFx theo ngành hàng (gồm ngành hàng con).
   * Không xoá: tạm dừng bằng status = SUSPENDED để giữ lịch sử.
   */
  app.put('/:id/categories/:categoryId', {
    schema: {
      tags: ['vendor'], params: Type.Object({ id: Uuid, categoryId: Uuid }),
      body: Type.Object({
        status: lit(['APPROVED', 'SUSPENDED'] as const), valid_until: Type.Optional(Type.Union([Type.Null(), DateStr])),
        note: Type.Optional(Type.String({ maxLength: 1000 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    return withTx(db, async (c) => {
      const v = await c.query('SELECT id, status FROM vendors WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!v.rowCount) throw notFound('Vendor');
      const cat = await c.query('SELECT id FROM categories WHERE id = $1', [req.params.categoryId]);
      if (!cat.rowCount) throw badRequest('INVALID_CATEGORY', 'Category not found');
      if (req.body.status === 'APPROVED' && v.rows[0].status !== 'ACTIVE') throw conflict('VENDOR_NOT_ACTIVE', 'Only an active vendor can be approved for a category');
      if (req.body.status === 'SUSPENDED' && !(req.body.note ?? '').trim()) throw conflict('REASON_REQUIRED', 'A note is required to suspend a category approval');
      const before = (await c.query('SELECT status, valid_until, note FROM vendor_categories WHERE vendor_id = $1 AND category_id = $2', [req.params.id, req.params.categoryId])).rows[0] ?? null;
      const r = await c.query(
        `INSERT INTO vendor_categories (vendor_id, category_id, status, valid_until, note, approved_by) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (vendor_id, category_id) DO UPDATE SET status = EXCLUDED.status, valid_until = EXCLUDED.valid_until, note = EXCLUDED.note,
                approved_by = EXCLUDED.approved_by, approved_at = CASE WHEN EXCLUDED.status = 'APPROVED' THEN now() ELSE vendor_categories.approved_at END, updated_at = now()
         RETURNING vendor_id, category_id, status, valid_until, note`,
        [req.params.id, req.params.categoryId, req.body.status, req.body.valid_until ?? null, req.body.note ?? null, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.category_set', entity: 'vendor', entityId: req.params.id, before, after: r.rows[0] });
      return r.rows[0];
    });
  });
};

export default routes;
