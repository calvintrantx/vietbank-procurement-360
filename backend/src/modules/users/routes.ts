import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, forbidden, notFound } from '../../core/errors.js';
import { checkPasswordPolicy, hashPassword } from '../../core/password.js';
import { findSodConflicts } from '../../core/rbac/catalog.js';
import { can, requirePerm } from '../../core/rbac/policy.js';
import { withTx, type DbClient } from '../../db/pool.js';

const Uuid = Type.String({ format: 'uuid' });

async function roleIdsFor(c: DbClient, codes: string[]): Promise<Map<string, string>> {
  const r = await c.query('SELECT id, code FROM roles WHERE code = ANY($1::text[])', [codes]);
  const map = new Map<string, string>(r.rows.map((x) => [x.code, x.id]));
  const missing = codes.filter((c2) => !map.has(c2));
  if (missing.length) throw badRequest('UNKNOWN_ROLE', 'Unknown role(s)', missing);
  return map;
}

function assertSod(codes: string[]) {
  const conflicts = findSodConflicts(codes);
  if (conflicts.length) throw badRequest('SOD_CONFLICT', 'Role combination violates Segregation of Duties', conflicts);
}

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/users', {
    schema: {
      tags: ['users'],
      querystring: Type.Object({
        q: Type.Optional(Type.String({ maxLength: 100 })),
        team_id: Type.Optional(Uuid),
        include_inactive: Type.Optional(Type.Boolean()),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'user.read');
    const manage = can(p, 'user.manage');
    const params: unknown[] = [];
    const where = ['u.deleted_at IS NULL'];
    if (!(manage && req.query.include_inactive)) where.push(`u.status = 'active'`);
    if (req.query.q) { params.push(`%${req.query.q}%`); where.push(`(u.full_name ILIKE $${params.length} OR u.username ILIKE $${params.length})`); }
    if (req.query.team_id) { params.push(req.query.team_id); where.push(`u.team_id = $${params.length}`); }
    const r = await db.query(
      `SELECT u.id, u.username, u.full_name, u.title, u.team_id, t.name_vi AS team_name, u.department_id, d.name_vi AS department_name,
              u.status, ${manage ? 'u.email, u.last_login_at, u.mfa_enabled,' : ''}
              COALESCE((SELECT array_agg(r.code ORDER BY r.code) FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id), '{}') AS roles
         FROM users u LEFT JOIN teams t ON t.id = u.team_id LEFT JOIN departments d ON d.id = u.department_id
        WHERE ${where.join(' AND ')} ORDER BY u.full_name LIMIT 500`,
      params,
    );
    return { items: r.rows };
  });

  app.post('/users', {
    schema: {
      tags: ['users'],
      body: Type.Object({
        username: Type.String({ minLength: 3, maxLength: 60, pattern: '^[A-Za-z0-9._-]+$' }),
        email: Type.String({ format: 'email', maxLength: 200 }),
        full_name: Type.String({ minLength: 1, maxLength: 200 }),
        title: Type.Optional(Type.String({ maxLength: 200 })),
        password: Type.String({ minLength: 1, maxLength: 128 }),
        department_id: Type.Optional(Uuid),
        team_id: Type.Optional(Uuid),
        roles: Type.Array(Type.String({ maxLength: 40 }), { minItems: 1, maxItems: 10 }),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'user.manage');
    const b = req.body;
    const problems = checkPasswordPolicy(b.password);
    if (problems.length) throw badRequest('WEAK_PASSWORD', 'Password does not meet the policy', problems);
    assertSod(b.roles);
    const hash = await hashPassword(b.password);
    const user = await withTx(db, async (c) => {
      const roleMap = await roleIdsFor(c, b.roles);
      const r = await c.query(
        `INSERT INTO users (username, email, full_name, title, password_hash, department_id, team_id, must_change_password)
         VALUES ($1,$2,$3,$4,$5,$6,$7,true) RETURNING id, username, email, full_name, title, department_id, team_id, status`,
        [b.username, b.email, b.full_name, b.title ?? null, hash, b.department_id ?? null, b.team_id ?? null],
      );
      for (const id of roleMap.values()) {
        await c.query('INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ($1,$2,$3)', [r.rows[0].id, id, p.id]);
      }
      await writeAudit(c, { ...auditCtx(req), action: 'user.created', entity: 'user', entityId: r.rows[0].id, after: { ...r.rows[0], roles: b.roles } });
      return r.rows[0];
    });
    return reply.status(201).send({ ...user, roles: b.roles });
  });

  /** Quản trị đặt lại MFA khi người dùng mất thiết bị. Không tự đặt lại cho mình; chỉ SUPER_ADMIN mới đặt lại cho SUPER_ADMIN. */
  app.post('/users/:id/mfa-reset', {
    schema: { tags: ['users'], params: Type.Object({ id: Uuid }), body: Type.Object({ reason: Type.String({ minLength: 5, maxLength: 300 }) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'user.manage');
    const { id } = req.params;
    if (id === p.id) throw forbidden('Use the account security page to turn off your own MFA', 'SELF_MFA_RESET');
    return withTx(db, async (c) => {
      const cur = await c.query(
        `SELECT u.id, u.mfa_enabled, EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.code = 'SUPER_ADMIN') AS is_super
           FROM users u WHERE u.id = $1 AND u.deleted_at IS NULL FOR UPDATE`, [id]);
      if (!cur.rowCount) throw notFound('User');
      if (cur.rows[0].is_super && !p.roles.includes('SUPER_ADMIN')) throw forbidden('Only a super administrator can reset the MFA of a super administrator', 'SUPER_ADMIN_PROTECTED');
      if (!cur.rows[0].mfa_enabled) throw badRequest('MFA_NOT_ENABLED', 'MFA is not enabled for this user');
      await c.query('UPDATE users SET mfa_enabled = false, mfa_secret = NULL, updated_at = now() WHERE id = $1', [id]);
      await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
      await writeAudit(c, { ...auditCtx(req), action: 'user.mfa_reset', entity: 'user', entityId: id, after: { reason: req.body.reason } });
      return { ok: true };
    });
  });

  app.patch('/users/:id', {
    schema: {
      tags: ['users'],
      params: Type.Object({ id: Uuid }),
      body: Type.Object({
        full_name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        title: Type.Optional(Type.String({ maxLength: 200 })),
        status: Type.Optional(Type.Union([Type.Literal('active'), Type.Literal('locked'), Type.Literal('disabled')])),
        department_id: Type.Optional(Uuid),
        team_id: Type.Optional(Uuid),
        roles: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { minItems: 1, maxItems: 10 })),
        unlock: Type.Optional(Type.Boolean()),
      }, { minProperties: 1 }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'user.manage');
    const { id } = req.params;
    const b = req.body;
    if (id === p.id && (b.roles || b.status)) throw forbidden('You cannot change your own roles or status', 'SELF_PRIVILEGE_CHANGE');
    if (b.roles) assertSod(b.roles);
    return withTx(db, async (c) => {
      const cur = await c.query(
        `SELECT id, full_name, title, status, department_id, team_id,
                COALESCE((SELECT array_agg(r.code ORDER BY r.code) FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = users.id), '{}') AS roles
           FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!cur.rowCount) throw notFound('User');
      const before = cur.rows[0];
      const sets: string[] = [], vals: unknown[] = [id];
      for (const f of ['full_name', 'title', 'status', 'department_id', 'team_id'] as const) {
        if (b[f] !== undefined) { vals.push(b[f]); sets.push(`${f} = $${vals.length}`); }
      }
      if (b.unlock) sets.push('locked_until = NULL', 'failed_login_count = 0');
      if (sets.length) await c.query(`UPDATE users SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
      if (b.status && b.status !== 'active') await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
      if (b.roles) {
        const roleMap = await roleIdsFor(c, b.roles);
        await c.query('DELETE FROM user_roles WHERE user_id = $1', [id]);
        for (const rid of roleMap.values()) await c.query('INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ($1,$2,$3)', [id, rid, p.id]);
      }
      const after = { ...before, ...Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'unlock')) };
      await writeAudit(c, { ...auditCtx(req), action: 'user.updated', entity: 'user', entityId: id, before, after: { ...after, unlocked: !!b.unlock } });
      return after;
    });
  });

  /** Ma trận quyền hiện hành (Permission Matrix) từ DB. */
  app.get('/roles', { schema: { tags: ['users'] } }, async (req) => {
    requirePerm(me(req), 'user.read');
    const roles = await db.query(
      `SELECT r.code, r.name_vi, r.name_en, r.description, r.is_system,
              COALESCE(json_object_agg(rp.permission_code, rp.scope) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions
         FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id GROUP BY r.id ORDER BY r.code`);
    const perms = await db.query('SELECT code, module, action, description FROM permissions ORDER BY module, code');
    return { roles: roles.rows, permissions: perms.rows };
  });
};

export default routes;
