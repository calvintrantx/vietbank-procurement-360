import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { requirePerm, SqlParams } from '../../core/rbac/policy.js';
import { lit, NullableUuid, Paging, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import {
  BUDGET_ACTIONS, BUDGET_JOINS, BUDGET_SELECT, BUDGET_STATUSES, budgetAction, budgetDetail, budgetScopeCond, committedByBudget,
  createBudget, decideBudgetRevision, requestBudgetRevision, updateBudget, withBudgetFigures,
} from './service.js';

/** Số tiền VND: số nguyên không âm (tối đa 18 chữ số). */
const Vnd = Type.String({ pattern: '^[0-9]{1,18}$', description: 'VND integer string' });
const Text60 = Type.Union([Type.Null(), Type.String({ maxLength: 60 })]);

const budgetFields = {
  beneficiary_department_id: Type.Optional(NullableUuid),
  cost_center: Type.Optional(Text60),
  funding_source: Type.Optional(Text60),
  approved_amount_vnd: Type.Optional(Vnd),
  contingency_vnd: Type.Optional(Vnd),
  notes: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
};
const Year = Type.Integer({ minimum: 2000, maximum: 2100 });
const Code = Type.String({ minLength: 1, maxLength: 60, pattern: '^[A-Za-z0-9._/-]+$' });
const Name = Type.String({ minLength: 3, maxLength: 300 });
const Expense = lit(['CAPEX', 'OPEX'] as const);
const SORT: Record<string, string> = { code: 'b.code', name: 'b.name', fiscal_year: 'b.fiscal_year', approved_amount_vnd: 'b.approved_amount_vnd', updated_at: 'b.updated_at' };

const budgetRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['budget'],
      querystring: Type.Object({
        ...Paging,
        year: Type.Optional(Year),
        status: Type.Optional(lit(BUDGET_STATUSES)),
        department_id: Type.Optional(Uuid),
        q: Type.Optional(Type.String({ maxLength: 100 })),
        sort: Type.Optional(lit(Object.keys(SORT) as [string, ...string[]])),
        dir: Type.Optional(lit(['asc', 'desc'] as const)),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'plan.read');
    const q = req.query;
    const params = new SqlParams();
    const where = ['b.deleted_at IS NULL', budgetScopeCond(p, 'plan.read', 'b', params)];
    if (q.year) where.push(`b.fiscal_year = ${params.add(q.year)}`);
    if (q.status) where.push(`b.status = ${params.add(q.status)}`);
    if (q.department_id) {
      const d = params.add(q.department_id);
      where.push(`(b.owner_department_id = ${d} OR b.beneficiary_department_id = ${d})`);
    }
    if (q.q) {
      const like = params.add(`%${q.q.replace(/[\\%_]/g, (m) => '\\' + m)}%`);
      where.push(`(b.code ILIKE ${like} OR b.name ILIKE ${like})`);
    }
    const page = q.page ?? 1;
    const size = q.page_size ?? 50;
    const order = `${SORT[q.sort ?? 'code']} ${q.dir === 'desc' ? 'DESC' : 'ASC'}, b.id`;
    const total = await db.query(`SELECT count(*)::int AS n FROM budgets b WHERE ${where.join(' AND ')}`, params.values);
    const rows = await db.query(
      `SELECT ${BUDGET_SELECT} ${BUDGET_JOINS} WHERE ${where.join(' AND ')} ORDER BY ${order}
        LIMIT ${params.add(size)} OFFSET ${params.add((page - 1) * size)}`, params.values);
    const figures = await committedByBudget(db, rows.rows.map((r) => r.id));
    return { items: withBudgetFigures(rows.rows, figures), total: total.rows[0].n, page, page_size: size };
  });

  app.get('/:id', { schema: { tags: ['budget'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'plan.read');
    return budgetDetail(db, p, req.params.id);
  });

  app.post('/', {
    schema: {
      tags: ['budget'],
      body: Type.Object({ code: Code, fiscal_year: Year, name: Name, owner_department_id: Uuid, expense_type: Expense, ...budgetFields }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const id = await withTx(db, (c) => createBudget(c, p, req.body, auditCtx(req)));
    return reply.status(201).send(await budgetDetail(db, p, id));
  });

  app.patch('/:id', {
    schema: {
      tags: ['budget'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Version, code: Type.Optional(Code), fiscal_year: Type.Optional(Year), name: Type.Optional(Name),
        owner_department_id: Type.Optional(Uuid), expense_type: Type.Optional(Expense), ...budgetFields,
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updateBudget(c, p, req.params.id, req.body, auditCtx(req)));
    return budgetDetail(db, p, req.params.id);
  });

  app.post('/:id/actions', {
    schema: { tags: ['budget'], params: Type.Object({ id: Uuid }), body: Type.Object({ action: lit(BUDGET_ACTIONS), version: Version }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => budgetAction(c, p, req.params.id, req.body, auditCtx(req)));
    return budgetDetail(db, p, req.params.id);
  });

  app.post('/:id/revisions', {
    schema: {
      tags: ['budget'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ new_amount_vnd: Vnd, new_contingency_vnd: Type.Optional(Vnd), reason: Type.String({ minLength: 5, maxLength: 2000 }) }),
    },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => requestBudgetRevision(c, p, req.params.id, req.body, auditCtx(req)));
    return reply.status(201).send(await budgetDetail(db, p, req.params.id));
  });

  app.post('/:id/revisions/:revisionId/decision', {
    schema: {
      tags: ['budget'], params: Type.Object({ id: Uuid, revisionId: Uuid }),
      body: Type.Object({ decision: lit(['approve', 'reject'] as const), note: Type.Optional(Type.String({ maxLength: 2000 })) }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => decideBudgetRevision(c, p, req.params.id, req.params.revisionId, req.body, auditCtx(req)));
    return budgetDetail(db, p, req.params.id);
  });
};

export default budgetRoutes;
