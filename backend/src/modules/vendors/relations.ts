/**
 * Phase MN-6 (REQ-MN-041…043): loại NCC cấu hình được, người liên hệ, người ký / uỷ quyền theo thời gian,
 * lịch sử quan hệ tự tổng hợp từ hồ sơ nguồn (RFx, TTMS, hợp đồng, giao hàng, nghiệm thu, thanh toán).
 * Lịch sử chỉ gồm hồ sơ người xem được (điều kiện phạm vi của từng module gốc); số tiền chỉ hiện khi có quyền xem giá.
 */
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import { can, contractReadCond, requirePerm, SqlParams, ttmsAccessCond, type Principal } from '../../core/rbac/policy.js';
import { DateStr, lit, Money, NullableDate, Paging, Uuid, Version } from '../../core/schemas.js';
import type { DbClient } from '../../db/pool.js';
import { withTx } from '../../db/pool.js';
import { contractAccessColumns } from '../contracts/service.js';
import { fromCents, SIGNATORY_STATE, toCents } from './signatory.js';
import { rfqAccessCond } from '../rfq/access.js';

export const CONTACT_ROLES = ['SALES', 'TECHNICAL', 'BILLING', 'SUPPORT', 'MANAGEMENT', 'OTHER'] as const;
export const AUTHORITY_TYPES = ['LEGAL_REPRESENTATIVE', 'POWER_OF_ATTORNEY'] as const;

const Nullable = <T extends ReturnType<typeof Type.String>>(t: T) => Type.Optional(Type.Union([Type.Null(), t]));

/** Loại NCC phải có trong danh mục và đang dùng. */
export async function assertVendorType(c: DbClient, code: string) {
  const r = await c.query('SELECT is_active FROM vendor_types WHERE code = $1', [code]);
  if (!r.rowCount || !r.rows[0].is_active) throw badRequest('INVALID_VENDOR_TYPE', `Vendor type ${code} is not configured or inactive`);
}

async function vendorForWrite(c: DbClient, id: string) {
  const v = await c.query('SELECT id, status FROM vendors WHERE id = $1 FOR UPDATE', [id]);
  if (!v.rowCount) throw notFound('Vendor');
  return v.rows[0];
}

function checkVersion(row: { version: number }, v: number) {
  if (row.version !== v) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: row.version });
}

const SIGNATORY_COLS = `s.id, s.vendor_id, s.full_name, s.position, s.authority_type, s.authorization_no, s.authorized_by, s.scope, s.max_amount_vnd,
  s.valid_from, s.valid_to, s.status, s.revoked_reason, s.revoked_at, s.version, s.created_at,
  ${SIGNATORY_STATE('s', 'CURRENT_DATE')} AS state,
  CASE WHEN s.valid_to IS NULL THEN NULL ELSE (s.valid_to - CURRENT_DATE) END AS days_to_expiry`;

const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const shapeSignatory = (r: Record<string, any>) => ({ ...r, days_to_expiry: numOrNull(r.days_to_expiry) });

export async function vendorContacts(c: DbClient, vendorId: string) {
  const r = await c.query(
    `SELECT id, full_name, position, department, role, email, phone, is_primary, note, version, created_at FROM vendor_contacts
      WHERE vendor_id = $1 AND deleted_at IS NULL ORDER BY is_primary DESC, full_name`, [vendorId]);
  return r.rows;
}
export async function vendorSignatories(c: DbClient, vendorId: string) {
  const r = await c.query(`SELECT ${SIGNATORY_COLS} FROM vendor_signatories s WHERE s.vendor_id = $1 AND s.deleted_at IS NULL ORDER BY s.status, s.valid_from DESC`, [vendorId]);
  return r.rows.map(shapeSignatory);
}

/** Sự kiện lịch sử quan hệ (chỉ hồ sơ người xem được). */
export async function vendorHistory(c: DbClient, p: Principal, vendorId: string) {
  const v = await c.query('SELECT id, code, name, relationship_since, relationship_note, created_at FROM vendors WHERE id = $1', [vendorId]);
  if (!v.rowCount) throw notFound('Vendor');
  const params = new SqlParams();
  const vid = params.add(vendorId);
  const rfqCond = rfqAccessCond(p, 'r', params);
  const ttmsCond = can(p, 'ttms.read') ? ttmsAccessCond(p, 'ttms.read', 't', params) : 'FALSE';
  const ctCond = can(p, 'contract.read') ? contractReadCond(p, 'ct', params) : 'FALSE';
  const ctCols = contractAccessColumns(p, params);
  // Hợp đồng xem được kèm cột quyền (xem giá, xem thanh toán) - dùng lại cho giao hàng / nghiệm thu / thanh toán.
  const sql = `
    WITH vc AS (
      SELECT ct.id, ct.code, ct.title, ct.status, ct.doc_type, ct.signed_date, ct.effective_date, ct.expiry_date, ct.total_vnd, ct.created_at, ${ctCols}
        FROM contracts ct WHERE ct.vendor_id = ${vid} AND ct.deleted_at IS NULL AND ${ctCond}
    )
    SELECT * FROM (
      SELECT 'RFX_INVITED' AS kind, i.invited_at::date AS event_date, r.id AS ref_id, r.code AS ref_code, r.title, r.status, NULL::numeric AS amount_vnd, 'rfq' AS entity
        FROM rfq_invitations i JOIN rfqs r ON r.id = i.rfq_id WHERE i.vendor_id = ${vid} AND ${rfqCond}
      UNION ALL
      SELECT 'QUOTE_SUBMITTED', MIN(q.recorded_at)::date, r.id, r.code, r.title, r.status, NULL, 'rfq'
        FROM rfq_quotes q JOIN rfqs r ON r.id = q.rfq_id WHERE q.vendor_id = ${vid} AND ${rfqCond} GROUP BY r.id
      UNION ALL
      SELECT 'RFX_AWARDED', r.awarded_at::date, r.id, r.code, r.title, r.status, NULL, 'rfq'
        FROM rfqs r WHERE r.awarded_vendor_id = ${vid} AND r.awarded_at IS NOT NULL AND ${rfqCond}
      UNION ALL
      SELECT 'TTMS_APPROVED', t.approved_at::date, t.id, t.code, t.title, t.status, NULL, 'ttms'
        FROM ttms t WHERE t.status = 'APPROVED' AND t.approved_at IS NOT NULL AND ${ttmsCond}
         AND EXISTS (SELECT 1 FROM ttms_lines tl WHERE tl.ttms_id = t.id AND tl.vendor_id = ${vid})
      UNION ALL
      SELECT 'CONTRACT_SIGNED', COALESCE(vc.signed_date, vc.effective_date, vc.created_at::date), vc.id, vc.code, vc.title, vc.status,
             CASE WHEN vc.can_view_price THEN vc.total_vnd END, 'contract'
        FROM vc WHERE vc.status <> 'CANCELLED' AND (vc.signed_date IS NOT NULL OR vc.status <> 'DRAFT')
      UNION ALL
      SELECT 'DELIVERY', d.delivery_date, vc.id, vc.code, vc.title, d.status, NULL, 'contract'
        FROM deliveries d JOIN vc ON vc.id = d.contract_id WHERE d.status = 'RECORDED'
      UNION ALL
      SELECT 'ACCEPTANCE', a.decided_at::date, vc.id, vc.code, vc.title, a.status, NULL, 'contract'
        FROM acceptances a JOIN vc ON vc.id = a.contract_id WHERE a.status = 'ACCEPTED' AND a.decided_at IS NOT NULL
      UNION ALL
      SELECT 'PAYMENT_PAID', pm.actual_date, vc.id, vc.code, vc.title, pm.status, pm.amount_vnd, 'contract'
        FROM payments pm JOIN payment_milestones m ON m.id = pm.milestone_id JOIN vc ON vc.id = m.contract_id
       WHERE pm.status = 'PAID' AND pm.actual_date IS NOT NULL AND vc.can_read_payments AND vc.can_view_price
    ) e WHERE e.event_date IS NOT NULL ORDER BY e.event_date DESC, e.kind`;
  const [ev, cts] = await Promise.all([
    c.query(sql, params.values),
    (async () => {
      const p2 = new SqlParams();
      const v2 = p2.add(vendorId);
      const cond = can(p, 'contract.read') ? contractReadCond(p, 'ct', p2) : 'FALSE';
      return c.query(
        `SELECT ct.status, ct.total_vnd, ${contractAccessColumns(p, p2)} FROM contracts ct WHERE ct.vendor_id = ${v2} AND ct.deleted_at IS NULL AND ${cond}`, p2.values);
    })(),
  ]);
  // Chuẩn hoá số tiền về chuỗi 2 chữ số thập phân (cột nguồn khác scale).
  const events = ev.rows.map((e) => ({ ...e, amount_vnd: e.amount_vnd === null ? null : fromCents(toCents(e.amount_vnd)) }));
  const dates = events.map((e) => String(e.event_date instanceof Date ? e.event_date.toISOString().slice(0, 10) : e.event_date)).sort();
  const count = (k: string) => events.filter((e) => e.kind === k).length;
  let contractValue = 0n; let priced = 0; let paid = 0n;
  for (const r of cts.rows) if (r.can_view_price && r.total_vnd !== null && r.status !== 'CANCELLED') { contractValue += toCents(r.total_vnd); priced++; }
  for (const e of events) if (e.kind === 'PAYMENT_PAID' && e.amount_vnd !== null) paid += toCents(e.amount_vnd);
  const invited = new Set(events.filter((e) => e.kind === 'RFX_INVITED').map((e) => e.ref_id)).size;
  const quoted = new Set(events.filter((e) => e.kind === 'QUOTE_SUBMITTED').map((e) => e.ref_id)).size;
  const awarded = count('RFX_AWARDED');
  return {
    vendor: v.rows[0],
    summary: {
      // Ngày giao dịch đầu tiên có bằng chứng (hồ sơ nguồn) tách khỏi ngày quan hệ do người dùng nhập.
      first_evidence_date: dates[0] ?? null,
      last_evidence_date: dates[dates.length - 1] ?? null,
      relationship_since: v.rows[0].relationship_since,
      rfx_invited: invited, rfx_quoted: quoted, rfx_awarded: awarded,
      win_rate_pct: quoted ? Math.round((awarded / quoted) * 1000) / 10 : null,
      ttms_approved: count('TTMS_APPROVED'),
      contracts: cts.rowCount, contracts_active: cts.rows.filter((r) => r.status === 'ACTIVE').length,
      contract_value_vnd: priced ? fromCents(contractValue) : null, contracts_priced: priced,
      paid_vnd: count('PAYMENT_PAID') ? fromCents(paid) : null,
      deliveries: count('DELIVERY'), acceptances: count('ACCEPTANCE'),
    },
    events,
  };
}

export function registerVendorRelations(app: FastifyInstance) {
  const db = (app as any).db as DbClient & { query: DbClient['query'] };
  const r = app.withTypeProvider<any>();

  // ---------- Loại NCC ----------
  r.get('/types', { schema: { tags: ['vendor'], querystring: Type.Object({ include_inactive: Type.Optional(Type.Boolean()) }) } }, async (req: any) => {
    const p = me(req);
    // Danh mục loại NCC là master data: master.read / master.manage đọc được mà không cần quyền đọc hồ sơ NCC.
    if (!can(p, 'master.manage') && !can(p, 'master.read')) requirePerm(p, 'vendor.read');
    const rows = await db.query(
      `SELECT t.code, t.name_vi, t.name_en, t.is_active, t.sort_order, (SELECT COUNT(*)::int FROM vendors v WHERE v.vendor_type = t.code) AS vendor_count
         FROM vendor_types t ${req.query.include_inactive ? '' : 'WHERE t.is_active'} ORDER BY t.sort_order, t.code`);
    return { items: rows.rows };
  });
  const TypeBody = { name_vi: Type.String({ minLength: 2, maxLength: 200 }), name_en: Type.String({ minLength: 2, maxLength: 200 }), sort_order: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000 })) };
  r.post('/types', { schema: { tags: ['vendor'], body: Type.Object({ code: Type.String({ pattern: '^[A-Z][A-Z0-9_]{1,29}$' }), ...TypeBody }) } }, async (req: any, reply: any) => {
    requirePerm(me(req), 'master.manage');
    const row = await withTx(db as any, async (c) => {
      const dup = await c.query('SELECT 1 FROM vendor_types WHERE code = $1', [req.body.code]);
      if (dup.rowCount) throw conflict('DUPLICATE_CODE', 'Vendor type code already exists');
      const ins = await c.query('INSERT INTO vendor_types (code, name_vi, name_en, sort_order) VALUES ($1,$2,$3,$4) RETURNING *',
        [req.body.code, req.body.name_vi, req.body.name_en, req.body.sort_order ?? 100]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor_type.created', entity: 'vendor_type', entityId: ins.rows[0].code, after: ins.rows[0] });
      return ins.rows[0];
    });
    return reply.status(201).send(row);
  });
  r.patch('/types/:code', {
    schema: { tags: ['vendor'], params: Type.Object({ code: Type.String({ maxLength: 30 }) }), body: Type.Partial(Type.Object({ ...TypeBody, is_active: Type.Boolean() })) },
  }, async (req: any) => {
    requirePerm(me(req), 'master.manage');
    return withTx(db as any, async (c) => {
      const cur = await c.query('SELECT * FROM vendor_types WHERE code = $1 FOR UPDATE', [req.params.code]);
      if (!cur.rowCount) throw notFound('Vendor type');
      const b = req.body;
      const up = await c.query(
        `UPDATE vendor_types SET name_vi = COALESCE($2, name_vi), name_en = COALESCE($3, name_en), sort_order = COALESCE($4, sort_order),
                is_active = COALESCE($5, is_active), updated_at = now() WHERE code = $1 RETURNING *`,
        [req.params.code, b.name_vi ?? null, b.name_en ?? null, b.sort_order ?? null, b.is_active ?? null]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor_type.updated', entity: 'vendor_type', entityId: req.params.code, before: cur.rows[0], after: up.rows[0] });
      return up.rows[0];
    });
  });

  // ---------- Sổ người ký / uỷ quyền toàn bộ NCC ----------
  r.get('/signatories', {
    schema: {
      tags: ['vendor'],
      querystring: Type.Object({
        q: Type.Optional(Type.String({ maxLength: 100 })), state: Type.Optional(lit(['EFFECTIVE', 'EXPIRED', 'REVOKED', 'NOT_YET_EFFECTIVE'] as const)),
        expiring_within_days: Type.Optional(Type.Integer({ minimum: 0, maximum: 365 })), vendor_id: Type.Optional(Uuid), ...Paging,
      }),
    },
  }, async (req: any) => {
    requirePerm(me(req), 'vendor.read');
    const params = new SqlParams();
    const where = ['s.deleted_at IS NULL'];
    const q = req.query;
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(s.full_name ILIKE ${v} OR vd.name ILIKE ${v} OR vd.code ILIKE ${v} OR s.authorization_no ILIKE ${v})`); }
    if (q.state) where.push(`${SIGNATORY_STATE('s', 'CURRENT_DATE')} = ${params.add(q.state)}`);
    if (q.expiring_within_days !== undefined) {
      where.push(`s.status = 'ACTIVE' AND s.valid_to IS NOT NULL AND s.valid_to BETWEEN CURRENT_DATE AND CURRENT_DATE + ${params.add(q.expiring_within_days)}::int`);
    }
    if (q.vendor_id) where.push(`s.vendor_id = ${params.add(q.vendor_id)}`);
    const size = q.page_size ?? 50;
    const rows = await db.query(
      `SELECT ${SIGNATORY_COLS}, vd.code AS vendor_code, vd.name AS vendor_name, COUNT(*) OVER() AS total_count
         FROM vendor_signatories s JOIN vendors vd ON vd.id = s.vendor_id WHERE ${where.join(' AND ')}
        ORDER BY s.valid_to NULLS LAST, vd.name, s.full_name LIMIT ${params.add(size)} OFFSET ${params.add(((q.page ?? 1) - 1) * size)}`, params.values);
    return { items: rows.rows.map(({ total_count, ...x }: any) => shapeSignatory(x)), total: Number(rows.rows[0]?.total_count ?? 0) };
  });

  // ---------- Danh sách quan hệ NCC (Menu 08 › Lịch sử quan hệ) ----------
  r.get('/relationships', {
    schema: { tags: ['vendor'], querystring: Type.Object({ q: Type.Optional(Type.String({ maxLength: 100 })), ...Paging }) },
  }, async (req: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.read');
    const params = new SqlParams();
    const where = ['TRUE'];
    if (req.query.q) { const v = params.add(`%${req.query.q}%`); where.push(`(v.code ILIKE ${v} OR v.name ILIKE ${v})`); }
    const ctCond = can(p, 'contract.read') ? contractReadCond(p, 'ct', params) : 'FALSE';
    const rfqCond = rfqAccessCond(p, 'r', params);
    const size = req.query.page_size ?? 50;
    const rows = await db.query(
      `SELECT v.id, v.code, v.name, v.vendor_type, v.status, v.relationship_since,
              (SELECT COUNT(*)::int FROM rfq_invitations i JOIN rfqs r ON r.id = i.rfq_id WHERE i.vendor_id = v.id AND ${rfqCond}) AS rfx_invited,
              (SELECT COUNT(*)::int FROM rfqs r WHERE r.awarded_vendor_id = v.id AND r.awarded_at IS NOT NULL AND ${rfqCond}) AS rfx_awarded,
              (SELECT COUNT(*)::int FROM contracts ct WHERE ct.vendor_id = v.id AND ct.deleted_at IS NULL AND ${ctCond}) AS contracts,
              (SELECT COUNT(*)::int FROM contracts ct WHERE ct.vendor_id = v.id AND ct.deleted_at IS NULL AND ct.status = 'ACTIVE' AND ${ctCond}) AS contracts_active,
              LEAST((SELECT MIN(i.invited_at)::date FROM rfq_invitations i JOIN rfqs r ON r.id = i.rfq_id WHERE i.vendor_id = v.id AND ${rfqCond}),
                    (SELECT MIN(COALESCE(ct.signed_date, ct.effective_date, ct.created_at::date)) FROM contracts ct
                      WHERE ct.vendor_id = v.id AND ct.deleted_at IS NULL AND ct.status <> 'CANCELLED' AND ${ctCond})) AS first_evidence_date,
              (SELECT AVG(s.total_score)::numeric(5,2) FROM vendor_scorecards s WHERE s.vendor_id = v.id) AS average_score,
              COUNT(*) OVER() AS total_count
         FROM vendors v WHERE ${where.join(' AND ')} ORDER BY v.name LIMIT ${params.add(size)} OFFSET ${params.add(((req.query.page ?? 1) - 1) * size)}`, params.values);
    return { items: rows.rows.map(({ total_count, ...x }: any) => x), total: Number(rows.rows[0]?.total_count ?? 0) };
  });

  r.get('/:id/history', { schema: { tags: ['vendor'], params: Type.Object({ id: Uuid }) } }, async (req: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.read');
    return vendorHistory(db, p, req.params.id);
  });

  // ---------- Người liên hệ ----------
  const ContactBody = {
    full_name: Type.String({ minLength: 2, maxLength: 200 }), position: Nullable(Type.String({ maxLength: 200 })), department: Nullable(Type.String({ maxLength: 200 })),
    role: Type.Optional(lit(CONTACT_ROLES)), email: Nullable(Type.String({ format: 'email', maxLength: 200 })), phone: Nullable(Type.String({ maxLength: 50 })),
    is_primary: Type.Optional(Type.Boolean()), note: Nullable(Type.String({ maxLength: 1000 })),
  };
  r.post('/:id/contacts', { schema: { tags: ['vendor'], params: Type.Object({ id: Uuid }), body: Type.Object(ContactBody) } }, async (req: any, reply: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    const row = await withTx(db as any, async (c) => {
      await vendorForWrite(c, req.params.id);
      const b = req.body;
      if (b.is_primary) await c.query('UPDATE vendor_contacts SET is_primary = false, version = version + 1, updated_at = now() WHERE vendor_id = $1 AND is_primary AND deleted_at IS NULL', [req.params.id]);
      const ins = await c.query(
        `INSERT INTO vendor_contacts (vendor_id, full_name, position, department, role, email, phone, is_primary, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [req.params.id, b.full_name, b.position ?? null, b.department ?? null, b.role ?? 'SALES', b.email ?? null, b.phone ?? null, b.is_primary ?? false, b.note ?? null, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.contact_added', entity: 'vendor', entityId: req.params.id, after: ins.rows[0] });
      return ins.rows[0];
    });
    return reply.status(201).send(row);
  });
  r.patch('/:id/contacts/:contactId', {
    schema: { tags: ['vendor'], params: Type.Object({ id: Uuid, contactId: Uuid }), body: Type.Object({ version: Version, ...Object.fromEntries(Object.entries(ContactBody).map(([k, v]) => [k, Type.Optional(v as any)])) }) },
  }, async (req: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    return withTx(db as any, async (c) => {
      await vendorForWrite(c, req.params.id);
      const cur = await c.query('SELECT * FROM vendor_contacts WHERE id = $1 AND vendor_id = $2 AND deleted_at IS NULL FOR UPDATE', [req.params.contactId, req.params.id]);
      if (!cur.rowCount) throw notFound('Contact');
      checkVersion(cur.rows[0], req.body.version);
      const b = req.body;
      if (b.is_primary) await c.query('UPDATE vendor_contacts SET is_primary = false, version = version + 1, updated_at = now() WHERE vendor_id = $1 AND is_primary AND id <> $2 AND deleted_at IS NULL', [req.params.id, req.params.contactId]);
      const next = { ...cur.rows[0], ...Object.fromEntries(Object.entries(b).filter(([k, v]) => k !== 'version' && v !== undefined)) };
      const up = await c.query(
        `UPDATE vendor_contacts SET full_name = $2, position = $3, department = $4, role = $5, email = $6, phone = $7, is_primary = $8, note = $9,
                version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
        [req.params.contactId, next.full_name, next.position, next.department, next.role, next.email, next.phone, next.is_primary, next.note]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.contact_updated', entity: 'vendor', entityId: req.params.id, before: cur.rows[0], after: up.rows[0] });
      return up.rows[0];
    });
  });
  r.delete('/:id/contacts/:contactId', { schema: { tags: ['vendor'], params: Type.Object({ id: Uuid, contactId: Uuid }) } }, async (req: any, reply: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    await withTx(db as any, async (c) => {
      await vendorForWrite(c, req.params.id);
      const del = await c.query('UPDATE vendor_contacts SET deleted_at = now(), is_primary = false WHERE id = $1 AND vendor_id = $2 AND deleted_at IS NULL RETURNING id, full_name', [req.params.contactId, req.params.id]);
      if (!del.rowCount) throw notFound('Contact');
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.contact_deleted', entity: 'vendor', entityId: req.params.id, before: del.rows[0] });
    });
    return reply.status(204).send();
  });

  // ---------- Người ký / uỷ quyền ----------
  const SignatoryBody = {
    full_name: Type.String({ minLength: 2, maxLength: 200 }), position: Nullable(Type.String({ maxLength: 200 })), authority_type: lit(AUTHORITY_TYPES),
    authorization_no: Nullable(Type.String({ maxLength: 100 })), authorized_by: Nullable(Type.String({ maxLength: 200 })), scope: Nullable(Type.String({ maxLength: 2000 })),
    max_amount_vnd: Type.Optional(Type.Union([Type.Null(), Money])), valid_from: DateStr, valid_to: Type.Optional(NullableDate),
  };
  const validateSignatory = (s: Record<string, any>) => {
    if (s.authority_type === 'POWER_OF_ATTORNEY' && !String(s.authorization_no ?? '').trim()) throw badRequest('AUTHORIZATION_NO_REQUIRED', 'A power of attorney needs its document number');
    if (s.valid_to && String(s.valid_to) < String(s.valid_from)) throw badRequest('INVALID_PERIOD', 'valid_to must not be before valid_from');
    if (s.max_amount_vnd !== null && s.max_amount_vnd !== undefined && toCents(s.max_amount_vnd) <= 0n) throw badRequest('INVALID_LIMIT', 'Signing limit must be positive');
  };
  const iso = (d: unknown) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : d);
  r.post('/:id/signatories', { schema: { tags: ['vendor'], params: Type.Object({ id: Uuid }), body: Type.Object(SignatoryBody) } }, async (req: any, reply: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    const b = req.body;
    validateSignatory(b);
    const row = await withTx(db as any, async (c) => {
      await vendorForWrite(c, req.params.id);
      const ins = await c.query(
        `INSERT INTO vendor_signatories (vendor_id, full_name, position, authority_type, authorization_no, authorized_by, scope, max_amount_vnd, valid_from, valid_to, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [req.params.id, b.full_name, b.position ?? null, b.authority_type, b.authorization_no ?? null, b.authorized_by ?? null, b.scope ?? null,
         b.max_amount_vnd ?? null, b.valid_from, b.valid_to ?? null, p.id]);
      const out = (await c.query(`SELECT ${SIGNATORY_COLS} FROM vendor_signatories s WHERE s.id = $1`, [ins.rows[0].id])).rows[0];
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.signatory_added', entity: 'vendor', entityId: req.params.id, after: out });
      return shapeSignatory(out);
    });
    return reply.status(201).send(row);
  });
  r.patch('/:id/signatories/:sigId', {
    schema: {
      tags: ['vendor'], params: Type.Object({ id: Uuid, sigId: Uuid }),
      body: Type.Object({
        version: Version, ...Object.fromEntries(Object.entries(SignatoryBody).map(([k, v]) => [k, Type.Optional(v as any)])),
        status: Type.Optional(lit(['ACTIVE', 'REVOKED'] as const)), revoked_reason: Type.Optional(Type.String({ minLength: 5, maxLength: 1000 })),
      }),
    },
  }, async (req: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    return withTx(db as any, async (c) => {
      await vendorForWrite(c, req.params.id);
      const cur = await c.query('SELECT * FROM vendor_signatories WHERE id = $1 AND vendor_id = $2 AND deleted_at IS NULL FOR UPDATE', [req.params.sigId, req.params.id]);
      if (!cur.rowCount) throw notFound('Signatory');
      const s0 = cur.rows[0];
      checkVersion(s0, req.body.version);
      const b = req.body;
      if (s0.status === 'REVOKED') throw conflict('SIGNATORY_REVOKED', 'A revoked authorization cannot be changed; add a new one');
      if (b.status === 'REVOKED' && !b.revoked_reason) throw badRequest('REASON_REQUIRED', 'A reason is required to revoke an authorization');
      const next: Record<string, any> = { ...s0, valid_from: iso(s0.valid_from), valid_to: iso(s0.valid_to),
        ...Object.fromEntries(Object.entries(b).filter(([k, v]) => k !== 'version' && v !== undefined)) };
      validateSignatory(next);
      await c.query(
        `UPDATE vendor_signatories SET full_name = $2, position = $3, authority_type = $4, authorization_no = $5, authorized_by = $6, scope = $7,
                max_amount_vnd = $8, valid_from = $9, valid_to = $10, status = $11::varchar, revoked_reason = $12,
                revoked_at = CASE WHEN $11::varchar = 'REVOKED' THEN now() ELSE NULL END, version = version + 1, updated_at = now() WHERE id = $1`,
        [req.params.sigId, next.full_name, next.position, next.authority_type, next.authorization_no, next.authorized_by, next.scope,
         next.max_amount_vnd, next.valid_from, next.valid_to, next.status, next.status === 'REVOKED' ? next.revoked_reason : null]);
      const out = (await c.query(`SELECT ${SIGNATORY_COLS} FROM vendor_signatories s WHERE s.id = $1`, [req.params.sigId])).rows[0];
      await writeAudit(c, { ...auditCtx(req), action: b.status === 'REVOKED' ? 'vendor.signatory_revoked' : 'vendor.signatory_updated', entity: 'vendor', entityId: req.params.id, before: s0, after: out });
      return shapeSignatory(out);
    });
  });
}
