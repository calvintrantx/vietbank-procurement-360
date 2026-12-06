import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { requirePerm, SqlParams } from '../../core/rbac/policy.js';
import { DateStr, lit, NullableDate, NullableUuid, Paging, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import {
  createPackage, deletePackage, DELAYED_SQL, linkPlan, linkPr, packageDetail, packageScopeCond, PACKAGE_NATURES, PACKAGE_STATUSES,
  loadForWrite, PKG_JOINS, PKG_SELECT, RISK_LEVELS, STAGES, unlinkPlan, unlinkPr, updatePackage, withFinancials,
} from './service.js';
import { addPackageItem, deletePackageItem, packageOverview, updatePackageItem } from './tabs.js';

const Vnd = Type.String({ pattern: '^[0-9]{1,18}$', description: 'VND integer string' });
const NullableText = (max: number) => Type.Union([Type.Null(), Type.String({ maxLength: max })]);
const UuidList = Type.Array(Uuid, { maxItems: 50, uniqueItems: true });
const fields = {
  package_type: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: '^[A-Z0-9_]{2,30}$' })])),
  nature: Type.Optional(lit(PACKAGE_NATURES)),
  fiscal_year: Type.Optional(Type.Integer({ minimum: 2000, maximum: 2100 })),
  project_id: Type.Optional(NullableUuid),
  project_board: Type.Optional(NullableText(200)),
  project_owner_id: Type.Optional(NullableUuid),
  budget_owner_department_id: Type.Optional(NullableUuid),
  requesting_department_id: Type.Optional(Uuid),
  participating_department_ids: Type.Optional(UuidList),
  beneficiary_department_ids: Type.Optional(UuidList),
  category_id: Type.Optional(NullableUuid),
  purchase_type: Type.Optional(NullableText(30)),
  expense_type: Type.Optional(Type.Union([Type.Null(), lit(['CAPEX', 'OPEX'] as const)])),
  in_plan: Type.Optional(Type.Boolean()),
  scope: Type.Optional(NullableText(5000)),
  contingency_vnd: Type.Optional(Vnd),
  procurement_manager_id: Type.Optional(NullableUuid),
  pic_id: Type.Optional(NullableUuid),
  purchaser_ids: Type.Optional(UuidList),
  planned_start_date: Type.Optional(NullableDate),
  actual_start_date: Type.Optional(NullableDate),
  planned_completion_date: Type.Optional(NullableDate),
  actual_completion_date: Type.Optional(NullableDate),
  required_golive_date: Type.Optional(NullableDate),
  progress_pct: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
  sla_days: Type.Optional(Type.Union([Type.Null(), Type.Integer({ minimum: 1, maximum: 3650 })])),
  risk_level: Type.Optional(lit(RISK_LEVELS)),
  status: Type.Optional(lit(PACKAGE_STATUSES)),
  remarks: Type.Optional(NullableText(5000)),
};
const Name = Type.String({ minLength: 3, maxLength: 300 });
/** Cột sắp xếp: chỉ nhận từ whitelist. */
const SORTS: Record<string, string> = {
  code: 'g.code', name: 'g.name', status: 'g.status', planned_completion: 'g.planned_completion_date NULLS LAST',
  golive: 'g.required_golive_date NULLS LAST', created: 'g.created_at DESC', progress: 'g.progress_pct',
};

const packageRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['packages'],
      querystring: Type.Object({
        q: Type.Optional(Type.String({ maxLength: 100 })),
        nature: Type.Optional(lit(PACKAGE_NATURES)),
        status: Type.Optional(lit(PACKAGE_STATUSES)),
        stage: Type.Optional(lit(['ACTIVE', 'AWAITING'] as const)),
        delayed: Type.Optional(Type.Boolean()),
        department_id: Type.Optional(Uuid),
        category_id: Type.Optional(Uuid),
        project_id: Type.Optional(Uuid),
        package_type: Type.Optional(Type.String({ maxLength: 30 })),
        pic_id: Type.Optional(Uuid),
        fiscal_year: Type.Optional(Type.Integer({ minimum: 2000, maximum: 2100 })),
        risk_level: Type.Optional(lit(RISK_LEVELS)),
        in_plan: Type.Optional(Type.Boolean()),
        sort: Type.Optional(lit(Object.keys(SORTS))),
        ...Paging,
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'package.read');
    const q = req.query;
    const params = new SqlParams();
    const where = ['g.deleted_at IS NULL', packageScopeCond(p, 'package.read', 'g', params)];
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(g.code ILIKE ${v} OR g.name ILIKE ${v} OR g.project_board ILIKE ${v})`); }
    if (q.nature) where.push(`g.nature = ${params.add(q.nature)}`);
    if (q.status) where.push(`g.status = ${params.add(q.status)}`);
    if (q.stage) where.push(`g.status = ANY(${params.add(STAGES[q.stage])})`);
    if (q.delayed !== undefined) where.push(q.delayed ? DELAYED_SQL('g') : `NOT ${DELAYED_SQL('g')}`);
    if (q.department_id) where.push(`g.requesting_department_id = ${params.add(q.department_id)}`);
    if (q.category_id) where.push(`g.category_id = ${params.add(q.category_id)}`);
    if (q.project_id) where.push(`g.project_id = ${params.add(q.project_id)}`);
    if (q.package_type) where.push(`g.package_type = ${params.add(q.package_type)}`);
    if (q.pic_id) where.push(`g.pic_id = ${params.add(q.pic_id)}`);
    if (q.fiscal_year) where.push(`g.fiscal_year = ${params.add(q.fiscal_year)}`);
    if (q.risk_level) where.push(`g.risk_level = ${params.add(q.risk_level)}`);
    if (q.in_plan !== undefined) where.push(`g.in_plan = ${params.add(q.in_plan)}`);
    const size = q.page_size ?? 50;
    const order = SORTS[q.sort ?? 'created'];
    const r = await db.query(
      `SELECT ${PKG_SELECT}, COUNT(*) OVER() AS total_count ${PKG_JOINS} WHERE ${where.join(' AND ')}
        ORDER BY ${order}, g.code LIMIT ${params.add(size)} OFFSET ${params.add(((q.page ?? 1) - 1) * size)}`, params.values);
    const rows = r.rows.map(({ total_count, ...row }) => row);
    return {
      items: await withFinancials(db, p, rows),
      total: Number(r.rows[0]?.total_count ?? 0), page: q.page ?? 1, page_size: size,
    };
  });

  app.get('/overview', { schema: { tags: ['packages'], querystring: Type.Object({ fiscal_year: Type.Optional(Type.Integer({ minimum: 2000, maximum: 2100 })) }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'package.read');
    return packageOverview(db, p, req.query);
  });

  app.get('/:id', { schema: { tags: ['packages'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'package.read');
    return packageDetail(db, p, req.params.id);
  });

  app.post('/', { schema: { tags: ['packages'], body: Type.Object({ name: Name, ...fields }) } }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'package.manage');
    const row = await withTx(db, (c) => createPackage(c, p, req.body, auditCtx(req)));
    return reply.status(201).send(await packageDetail(db, p, row.id));
  });

  app.patch('/:id', {
    schema: { tags: ['packages'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version, name: Type.Optional(Name), ...fields }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'package.manage');
    await withTx(db, (c) => updatePackage(c, p, req.params.id, req.body, auditCtx(req)));
    return packageDetail(db, p, req.params.id);
  });

  app.delete('/:id', {
    schema: { tags: ['packages'], params: Type.Object({ id: Uuid }), querystring: Type.Object({ version: Version }) },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'package.manage');
    await withTx(db, (c) => deletePackage(c, p, req.params.id, req.query.version, auditCtx(req)));
    return reply.status(204).send();
  });

  app.put('/:id/plans/:planId', { schema: { tags: ['packages'], params: Type.Object({ id: Uuid, planId: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'package.manage');
    await withTx(db, (c) => linkPlan(c, p, req.params.id, req.params.planId, auditCtx(req)));
    return packageDetail(db, p, req.params.id);
  });

  app.delete('/:id/plans/:planId', { schema: { tags: ['packages'], params: Type.Object({ id: Uuid, planId: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'package.manage');
    await withTx(db, (c) => unlinkPlan(c, p, req.params.id, req.params.planId, auditCtx(req)));
    return packageDetail(db, p, req.params.id);
  });

  app.put('/:id/prs/:prId', { schema: { tags: ['packages'], params: Type.Object({ id: Uuid, prId: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'package.manage');
    await withTx(db, (c) => linkPr(c, p, req.params.id, req.params.prId, auditCtx(req)));
    return packageDetail(db, p, req.params.id);
  });

  app.delete('/:id/prs/:prId', { schema: { tags: ['packages'], params: Type.Object({ id: Uuid, prId: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'package.manage');
    await withTx(db, (c) => unlinkPr(c, p, req.params.id, req.params.prId, auditCtx(req)));
    return packageDetail(db, p, req.params.id);
  });

  // Mốc tiến độ / rủi ro của gói (package.manage trên gói).
  const MilestoneBody = {
    name: Type.String({ minLength: 2, maxLength: 200 }), planned_date: DateStr, actual_date: Type.Optional(NullableDate),
    owner_id: Type.Optional(NullableUuid), note: Type.Optional(NullableText(2000)),
  };
  const RiskBody = {
    title: Type.String({ minLength: 3, maxLength: 300 }), description: Type.Optional(NullableText(5000)),
    likelihood: Type.Integer({ minimum: 1, maximum: 5 }), impact: Type.Integer({ minimum: 1, maximum: 5 }),
    mitigation: Type.Optional(NullableText(5000)), owner_id: Type.Optional(NullableUuid), due_date: Type.Optional(NullableDate),
    status: Type.Optional(lit(['OPEN', 'MITIGATED', 'CLOSED', 'OCCURRED'] as const)),
  };
  for (const [kind, path, body] of [['milestone', 'milestones', MilestoneBody], ['risk', 'risks', RiskBody]] as const) {
    app.post(`/:id/${path}`, { schema: { tags: ['packages'], params: Type.Object({ id: Uuid }), body: Type.Object(body) } }, async (req, reply) => {
      const p = me(req);
      requirePerm(p, 'package.manage');
      const id = (req.params as { id: string }).id;
      await withTx(db, (c) => addPackageItem(c, p, id, kind, req.body as Record<string, unknown>, auditCtx(req), async () => { await loadForWrite(c, p, id); }));
      return reply.status(201).send(await packageDetail(db, p, id));
    });
    app.patch(`/:id/${path}/:itemId`, {
      schema: { tags: ['packages'], params: Type.Object({ id: Uuid, itemId: Uuid }), body: Type.Object({ version: Version, ...Type.Partial(Type.Object(body)).properties }) },
    }, async (req) => {
      const p = me(req);
      requirePerm(p, 'package.manage');
      const { id, itemId } = req.params as { id: string; itemId: string };
      await withTx(db, (c) => updatePackageItem(c, p, id, kind, itemId, req.body as Record<string, unknown> & { version: number }, auditCtx(req), async () => { await loadForWrite(c, p, id); }));
      return packageDetail(db, p, id);
    });
    app.delete(`/:id/${path}/:itemId`, { schema: { tags: ['packages'], params: Type.Object({ id: Uuid, itemId: Uuid }) } }, async (req) => {
      const p = me(req);
      requirePerm(p, 'package.manage');
      const { id, itemId } = req.params as { id: string; itemId: string };
      await withTx(db, (c) => deletePackageItem(c, p, id, kind, itemId, auditCtx(req), async () => { await loadForWrite(c, p, id); }));
      return packageDetail(db, p, id);
    });
  }
};

export default packageRoutes;
