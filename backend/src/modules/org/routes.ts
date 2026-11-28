import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type pg from 'pg';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import { requirePerm } from '../../core/rbac/policy.js';
import { withTx } from '../../db/pool.js';

/**
 * Cơ cấu tổ chức động (REQ-MN-005).
 * Đơn vị lưu trong bảng departments (giữ nguyên để không phá liên kết users / PR / kế hoạch hiện hữu), loại đơn vị trong org_unit_types.
 * Mọi thay đổi ghi org_unit_history (có ngày hiệu lực) + audit_logs trong cùng transaction.
 */
const Code = Type.String({ pattern: '^[A-Z0-9_-]{2,30}$' });
const TypeCode = Type.String({ pattern: '^[A-Z0-9_]{2,30}$' });
const Uuid = Type.String({ format: 'uuid' });
const IsoDate = Type.String({ format: 'date' });
const Name = Type.String({ minLength: 2, maxLength: 200 });

const UNIT_COLS = `d.id, d.code, d.name_vi, d.name_en, d.unit_type, d.parent_id, d.sort_order, d.is_active, d.effective_from, d.effective_to, d.version, d.updated_at`;
const TYPE_COLS = 'code, name_vi, name_en, is_branch, is_system, sort_order, is_active';

/** true nếu candidateParent nằm trong cây con của unitId (hoặc chính nó) - di chuyển sẽ tạo vòng. */
async function wouldCycle(c: pg.PoolClient, unitId: string, candidateParent: string): Promise<boolean> {
  const r = await c.query(
    `WITH RECURSIVE sub AS (SELECT id FROM departments WHERE id = $1
                            UNION SELECT d.id FROM departments d JOIN sub ON d.parent_id = sub.id)
     SELECT 1 FROM sub WHERE id = $2`, [unitId, candidateParent]);
  return (r.rowCount ?? 0) > 0;
}

async function history(c: pg.PoolClient, deptId: string, type: string, oldV: unknown, newV: unknown, eff: string, reason: string | null, by: string) {
  await c.query(
    `INSERT INTO org_unit_history (department_id, change_type, old_values, new_values, effective_date, reason, changed_by)
     VALUES ($1,$2,$3::jsonb,$4::jsonb,$5,$6,$7)`,
    [deptId, type, oldV === null ? null : JSON.stringify(oldV), JSON.stringify(newV), eff, reason, by]);
}

const today = () => new Date().toISOString().slice(0, 10);

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  // ---------------- Loại đơn vị ----------------
  app.get('/unit-types', { schema: { tags: ['org'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const r = await db.query(
      `SELECT ${TYPE_COLS}, (SELECT count(*)::int FROM departments d WHERE d.unit_type = t.code AND d.is_active) AS unit_count
         FROM org_unit_types t ORDER BY sort_order, code`);
    return { items: r.rows };
  });

  app.post('/unit-types', {
    schema: { tags: ['org'], body: Type.Object({ code: TypeCode, name_vi: Name, name_en: Name, is_branch: Type.Optional(Type.Boolean()), sort_order: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000 })) }) },
  }, async (req, reply) => {
    requirePerm(me(req), 'org.manage');
    const b = req.body;
    const row = await withTx(db, async (c) => {
      if ((await c.query('SELECT 1 FROM org_unit_types WHERE code = $1', [b.code])).rowCount) throw conflict('UNIT_TYPE_EXISTS', `Unit type ${b.code} already exists`);
      const r = await c.query(`INSERT INTO org_unit_types (code, name_vi, name_en, is_branch, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING ${TYPE_COLS}`,
        [b.code, b.name_vi, b.name_en, b.is_branch ?? false, b.sort_order ?? 500]);
      await writeAudit(c, { ...auditCtx(req), action: 'org.unit_type_created', entity: 'org_unit_types', entityId: b.code, after: r.rows[0] });
      return r.rows[0];
    });
    return reply.status(201).send(row);
  });

  app.patch('/unit-types/:code', {
    schema: {
      tags: ['org'], params: Type.Object({ code: TypeCode }),
      body: Type.Object({ name_vi: Type.Optional(Name), name_en: Type.Optional(Name), is_branch: Type.Optional(Type.Boolean()), sort_order: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000 })), is_active: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    },
  }, async (req) => {
    requirePerm(me(req), 'org.manage');
    const b = req.body;
    return withTx(db, async (c) => {
      const cur = await c.query(`SELECT ${TYPE_COLS} FROM org_unit_types WHERE code = $1 FOR UPDATE`, [req.params.code]);
      if (!cur.rowCount) throw notFound('Unit type');
      if (b.is_active === false) {
        const used = await c.query('SELECT count(*)::int AS n FROM departments WHERE unit_type = $1 AND is_active', [req.params.code]);
        if (used.rows[0].n > 0) throw conflict('UNIT_TYPE_IN_USE', 'Active units still use this type; move them to another type first', { unit_count: used.rows[0].n });
      }
      const r = await c.query(
        `UPDATE org_unit_types SET name_vi = COALESCE($2, name_vi), name_en = COALESCE($3, name_en), is_branch = COALESCE($4, is_branch),
                sort_order = COALESCE($5, sort_order), is_active = COALESCE($6, is_active), updated_at = now()
          WHERE code = $1 RETURNING ${TYPE_COLS}`,
        [req.params.code, b.name_vi ?? null, b.name_en ?? null, b.is_branch ?? null, b.sort_order ?? null, b.is_active ?? null]);
      await writeAudit(c, { ...auditCtx(req), action: 'org.unit_type_updated', entity: 'org_unit_types', entityId: req.params.code, before: cur.rows[0], after: r.rows[0] });
      return r.rows[0];
    });
  });

  // ---------------- Đơn vị ----------------
  /** Danh sách phẳng (kèm path, depth, số người dùng) để dựng cây. as_of: chỉ đơn vị có hiệu lực tại ngày đó. */
  app.get('/units', {
    schema: { tags: ['org'], querystring: Type.Object({ as_of: Type.Optional(IsoDate), include_inactive: Type.Optional(Type.Boolean()) }) },
  }, async (req) => {
    requirePerm(me(req), 'master.read');
    const q = req.query;
    const params: unknown[] = [];
    const where: string[] = [];
    if (q.as_of) {
      params.push(q.as_of);
      where.push(`d.effective_from <= $${params.length}::date AND (d.effective_to IS NULL OR d.effective_to >= $${params.length}::date)`);
    } else if (!q.include_inactive) {
      where.push('d.is_active');
    }
    const r = await db.query(
      `WITH RECURSIVE tree AS (
         SELECT id, ARRAY[code]::text[] AS path, ARRAY[lpad(sort_order::text, 6, '0') || code]::text[] AS ord, 0 AS depth FROM departments WHERE parent_id IS NULL
         UNION ALL SELECT d.id, t.path || d.code::text, t.ord || (lpad(d.sort_order::text, 6, '0') || d.code), t.depth + 1
                     FROM departments d JOIN tree t ON d.parent_id = t.id WHERE t.depth < 20)
       SELECT ${UNIT_COLS}, t.path, t.depth, ut.name_vi AS type_name_vi, ut.name_en AS type_name_en,
              (SELECT count(*)::int FROM users u WHERE u.department_id = d.id AND u.status = 'active') AS user_count
         FROM departments d JOIN tree t ON t.id = d.id LEFT JOIN org_unit_types ut ON ut.code = d.unit_type
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY t.ord`, params);
    return { items: r.rows };
  });

  app.post('/units', {
    schema: {
      tags: ['org'],
      body: Type.Object({
        code: Code, name_vi: Name, name_en: Name, unit_type: TypeCode,
        parent_id: Type.Optional(Type.Union([Type.Null(), Uuid])),
        sort_order: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
        effective_from: Type.Optional(IsoDate),
        reason: Type.Optional(Type.String({ maxLength: 2000 })),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'org.manage');
    const b = req.body;
    const row = await withTx(db, async (c) => {
      if ((await c.query('SELECT 1 FROM departments WHERE code = $1', [b.code])).rowCount) throw conflict('ORG_UNIT_EXISTS', `Unit ${b.code} already exists`);
      const t = await c.query('SELECT is_active FROM org_unit_types WHERE code = $1', [b.unit_type]);
      if (!t.rowCount || !t.rows[0].is_active) throw badRequest('INVALID_UNIT_TYPE', `Unknown or inactive unit type ${b.unit_type}`);
      if (b.parent_id) {
        const par = await c.query('SELECT is_active FROM departments WHERE id = $1', [b.parent_id]);
        if (!par.rowCount || !par.rows[0].is_active) throw badRequest('INVALID_PARENT', 'The parent unit does not exist or is inactive');
      }
      const eff = b.effective_from ?? today();
      const r = await c.query(
        `INSERT INTO departments (code, name_vi, name_en, unit_type, parent_id, sort_order, effective_from)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, code, name_vi, name_en, unit_type, parent_id, sort_order, is_active, effective_from, effective_to, version`,
        [b.code, b.name_vi, b.name_en, b.unit_type, b.parent_id ?? null, b.sort_order ?? 0, eff]);
      const u = r.rows[0];
      await history(c, u.id, 'CREATE', null, u, eff, b.reason ?? null, p.id);
      await writeAudit(c, { ...auditCtx(req), action: 'org.unit_created', entity: 'departments', entityId: u.id, after: u });
      return u;
    });
    return reply.status(201).send(row);
  });

  app.patch('/units/:id', {
    schema: {
      tags: ['org'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Type.Integer({ minimum: 1 }),
        name_vi: Type.Optional(Name), name_en: Type.Optional(Name), unit_type: Type.Optional(TypeCode),
        parent_id: Type.Optional(Type.Union([Type.Null(), Uuid])),
        sort_order: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
        effective_date: Type.Optional(IsoDate),
        reason: Type.Optional(Type.String({ maxLength: 2000 })),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'org.manage');
    const b = req.body;
    return withTx(db, async (c) => {
      const cur = await c.query(`SELECT ${UNIT_COLS} FROM departments d WHERE d.id = $1 FOR UPDATE`, [req.params.id]);
      if (!cur.rowCount) throw notFound('Unit');
      const u = cur.rows[0];
      if (u.version !== b.version) throw conflict('VERSION_CONFLICT', 'The unit was changed by someone else; reload and try again', { current_version: u.version });
      if (!u.is_active) throw conflict('ORG_UNIT_INACTIVE', 'Reactivate the unit before changing it');
      const eff = b.effective_date ?? today();
      const reason = b.reason ?? null;
      const changes: [string, Record<string, unknown>, Record<string, unknown>][] = [];
      if ((b.name_vi && b.name_vi !== u.name_vi) || (b.name_en && b.name_en !== u.name_en)) {
        changes.push(['RENAME', { name_vi: u.name_vi, name_en: u.name_en }, { name_vi: b.name_vi ?? u.name_vi, name_en: b.name_en ?? u.name_en }]);
      }
      if (b.unit_type && b.unit_type !== u.unit_type) {
        const t = await c.query('SELECT is_active FROM org_unit_types WHERE code = $1', [b.unit_type]);
        if (!t.rowCount || !t.rows[0].is_active) throw badRequest('INVALID_UNIT_TYPE', `Unknown or inactive unit type ${b.unit_type}`);
        changes.push(['RETYPE', { unit_type: u.unit_type }, { unit_type: b.unit_type }]);
      }
      if (b.parent_id !== undefined && b.parent_id !== u.parent_id) {
        if (b.parent_id !== null) {
          const par = await c.query('SELECT is_active FROM departments WHERE id = $1', [b.parent_id]);
          if (!par.rowCount || !par.rows[0].is_active) throw badRequest('INVALID_PARENT', 'The parent unit does not exist or is inactive');
          if (await wouldCycle(c, u.id, b.parent_id)) throw badRequest('ORG_CYCLE', 'A unit cannot be moved under itself or one of its sub-units');
        }
        changes.push(['MOVE', { parent_id: u.parent_id }, { parent_id: b.parent_id }]);
      }
      if (b.sort_order !== undefined && b.sort_order !== u.sort_order) changes.push(['UPDATE', { sort_order: u.sort_order }, { sort_order: b.sort_order }]);
      if (!changes.length) return u;
      const r = await c.query(
        `UPDATE departments SET name_vi = COALESCE($2, name_vi), name_en = COALESCE($3, name_en), unit_type = COALESCE($4, unit_type),
                parent_id = CASE WHEN $5::boolean THEN $6::uuid ELSE parent_id END, sort_order = COALESCE($7, sort_order),
                version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING id, code, name_vi, name_en, unit_type, parent_id, sort_order, is_active, effective_from, effective_to, version`,
        [u.id, b.name_vi ?? null, b.name_en ?? null, b.unit_type ?? null, b.parent_id !== undefined, b.parent_id ?? null, b.sort_order ?? null]);
      for (const [type, o, n] of changes) await history(c, u.id, type, o, n, eff, reason, p.id);
      await writeAudit(c, { ...auditCtx(req), action: 'org.unit_updated', entity: 'departments', entityId: u.id, before: u, after: r.rows[0] });
      return r.rows[0];
    });
  });

  const StatusBody = Type.Object({ version: Type.Integer({ minimum: 1 }), effective_date: Type.Optional(IsoDate), reason: Type.String({ minLength: 3, maxLength: 2000 }) });

  app.post('/units/:id/deactivate', { schema: { tags: ['org'], params: Type.Object({ id: Uuid }), body: StatusBody } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'org.manage');
    const b = req.body;
    return withTx(db, async (c) => {
      const cur = await c.query(`SELECT ${UNIT_COLS} FROM departments d WHERE d.id = $1 FOR UPDATE`, [req.params.id]);
      if (!cur.rowCount) throw notFound('Unit');
      const u = cur.rows[0];
      if (u.version !== b.version) throw conflict('VERSION_CONFLICT', 'The unit was changed by someone else; reload and try again', { current_version: u.version });
      if (!u.is_active) throw conflict('ORG_UNIT_INACTIVE', 'The unit is already inactive');
      const kids = await c.query('SELECT count(*)::int AS n FROM departments WHERE parent_id = $1 AND is_active', [u.id]);
      if (kids.rows[0].n > 0) throw conflict('ORG_HAS_ACTIVE_CHILDREN', 'Move or deactivate the sub-units first', { child_count: kids.rows[0].n });
      const users = await c.query("SELECT count(*)::int AS n FROM users WHERE department_id = $1 AND status = 'active'", [u.id]);
      if (users.rows[0].n > 0) throw conflict('ORG_HAS_ACTIVE_USERS', 'Move the active users to another unit first', { user_count: users.rows[0].n });
      const eff = b.effective_date ?? today();
      if (eff < String(u.effective_from)) {
        throw badRequest('INVALID_EFFECTIVE_DATE', 'The end date cannot be before the unit started');
      }
      const r = await c.query(
        `UPDATE departments SET is_active = false, effective_to = $2, version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING id, code, name_vi, name_en, unit_type, parent_id, sort_order, is_active, effective_from, effective_to, version`, [u.id, eff]);
      await history(c, u.id, 'DEACTIVATE', { is_active: true }, { is_active: false, effective_to: eff }, eff, b.reason, p.id);
      await writeAudit(c, { ...auditCtx(req), action: 'org.unit_deactivated', entity: 'departments', entityId: u.id, before: u, after: r.rows[0] });
      return r.rows[0];
    });
  });

  app.post('/units/:id/reactivate', { schema: { tags: ['org'], params: Type.Object({ id: Uuid }), body: StatusBody } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'org.manage');
    const b = req.body;
    return withTx(db, async (c) => {
      const cur = await c.query(`SELECT ${UNIT_COLS} FROM departments d WHERE d.id = $1 FOR UPDATE`, [req.params.id]);
      if (!cur.rowCount) throw notFound('Unit');
      const u = cur.rows[0];
      if (u.version !== b.version) throw conflict('VERSION_CONFLICT', 'The unit was changed by someone else; reload and try again', { current_version: u.version });
      if (u.is_active) throw conflict('ORG_UNIT_ACTIVE', 'The unit is already active');
      if (u.parent_id) {
        const par = await c.query('SELECT is_active FROM departments WHERE id = $1', [u.parent_id]);
        if (!par.rows[0]?.is_active) throw conflict('ORG_PARENT_INACTIVE', 'Reactivate the parent unit first');
      }
      const eff = b.effective_date ?? today();
      const r = await c.query(
        `UPDATE departments SET is_active = true, effective_to = NULL, version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING id, code, name_vi, name_en, unit_type, parent_id, sort_order, is_active, effective_from, effective_to, version`, [u.id]);
      await history(c, u.id, 'REACTIVATE', { is_active: false }, { is_active: true }, eff, b.reason, p.id);
      await writeAudit(c, { ...auditCtx(req), action: 'org.unit_reactivated', entity: 'departments', entityId: u.id, before: u, after: r.rows[0] });
      return r.rows[0];
    });
  });

  app.get('/units/:id/history', { schema: { tags: ['org'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const exists = await db.query('SELECT 1 FROM departments WHERE id = $1', [req.params.id]);
    if (!exists.rowCount) throw notFound('Unit');
    const r = await db.query(
      `SELECT h.id, h.change_type, h.old_values, h.new_values, h.effective_date, h.reason, h.changed_at, u.full_name AS changed_by_name
         FROM org_unit_history h JOIN users u ON u.id = h.changed_by
        WHERE h.department_id = $1 ORDER BY h.changed_at DESC, h.id`, [req.params.id]);
    return { items: r.rows };
  });
};

export default routes;
