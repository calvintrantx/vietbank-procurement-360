import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { badRequest } from '../../core/errors.js';
import { requirePerm, SqlParams, taskAccessCond } from '../../core/rbac/policy.js';
import { withTx } from '../../db/pool.js';
import {
  addChecklistItem, addComment, createTask, deleteTask, normaliseTask, TASK_JOINS, TASK_SELECT, TASK_STATUSES,
  taskDetail, updateChecklistItem, updateTask,
} from './service.js';

const Uuid = Type.String({ format: 'uuid' });
const NullableUuid = Type.Union([Type.Null(), Uuid]);
const DateStr = Type.String({ format: 'date' });
const lit = <T extends string>(vals: readonly T[]) => Type.Union(vals.map((v) => Type.Literal(v)));
const PRIORITY = ['low', 'normal', 'high', 'critical'] as const;

const common = {
  description: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
  pr_id: Type.Optional(NullableUuid),
  status: Type.Optional(lit(TASK_STATUSES)),
  priority: Type.Optional(lit(PRIORITY)),
  assignee_id: Type.Optional(NullableUuid),
  backup_assignee_id: Type.Optional(NullableUuid),
  assigned_date: Type.Optional(DateStr),
  deadline: Type.Optional(Type.Union([Type.Null(), DateStr])),
  completed_date: Type.Optional(Type.Union([Type.Null(), DateStr])),
  progress: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
};

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['task'],
      querystring: Type.Object({
        q: Type.Optional(Type.String({ maxLength: 100 })),
        status: Type.Optional(Type.String({ maxLength: 100 })),
        assignee_id: Type.Optional(Uuid),
        pr_id: Type.Optional(Uuid),
        mine: Type.Optional(Type.Boolean()),
        overdue: Type.Optional(Type.Boolean()),
        top_level: Type.Optional(Type.Boolean()),
        page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
        page_size: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, default: 50 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'task.read');
    const q = req.query;
    const params = new SqlParams();
    const where = ['t.deleted_at IS NULL', taskAccessCond(p, 'task.read', 't', params)];
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(t.code ILIKE ${v} OR t.title ILIKE ${v})`); }
    if (q.status) {
      const s = q.status.split(',').map((x) => x.trim()).filter(Boolean);
      if (s.some((x) => !(TASK_STATUSES as readonly string[]).includes(x))) throw badRequest('INVALID_STATUS', 'Unknown task status');
      where.push(`t.status = ANY(${params.add(s)}::text[])`);
    }
    if (q.assignee_id) where.push(`t.assignee_id = ${params.add(q.assignee_id)}`);
    if (q.pr_id) where.push(`t.pr_id = ${params.add(q.pr_id)}`);
    if (q.mine) { const v = params.add(p.id); where.push(`(t.assignee_id = ${v} OR t.backup_assignee_id = ${v})`); }
    if (q.overdue) where.push(`t.deadline < CURRENT_DATE AND t.status NOT IN ('done','cancelled')`);
    if (q.top_level) where.push('t.parent_task_id IS NULL');
    const pageSize = q.page_size ?? 50;
    const r = await db.query(
      `SELECT ${TASK_SELECT}, COUNT(*) OVER() AS total_count ${TASK_JOINS} WHERE ${where.join(' AND ')}
        ORDER BY (t.status IN ('done','cancelled')), t.deadline ASC NULLS LAST, t.code DESC
        LIMIT ${params.add(pageSize)} OFFSET ${params.add(((q.page ?? 1) - 1) * pageSize)}`, params.values);
    return {
      items: r.rows.map(({ total_count, ...rest }) => normaliseTask(rest)),
      total: Number(r.rows[0]?.total_count ?? 0), page: q.page ?? 1, page_size: pageSize,
    };
  });

  app.get('/:id', { schema: { tags: ['task'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'task.read');
    return taskDetail(db, p, req.params.id);
  });

  app.post('/', {
    schema: {
      tags: ['task'],
      body: Type.Object({ title: Type.String({ minLength: 3, maxLength: 300 }), parent_task_id: Type.Optional(NullableUuid), ...common }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const t = await withTx(db, (c) => createTask(c, p, req.body, auditCtx(req)));
    return reply.status(201).send(await taskDetail(db, p, t.id));
  });

  app.patch('/:id', {
    schema: {
      tags: ['task'],
      params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Type.Integer({ minimum: 1 }),
        title: Type.Optional(Type.String({ minLength: 3, maxLength: 300 })),
        deadline_change_reason: Type.Optional(Type.String({ maxLength: 1000 })),
        assignment_reason: Type.Optional(Type.String({ maxLength: 1000 })),
        ...common,
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updateTask(c, p, req.params.id, req.body, auditCtx(req)));
    return taskDetail(db, p, req.params.id);
  });

  app.delete('/:id', { schema: { tags: ['task'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => deleteTask(c, p, req.params.id, auditCtx(req)));
    return reply.status(204).send();
  });

  app.post('/:id/checklist', {
    schema: { tags: ['task'], params: Type.Object({ id: Uuid }), body: Type.Object({ content: Type.String({ minLength: 1, maxLength: 500 }) }) },
  }, async (req, reply) => {
    const p = me(req);
    const item = await withTx(db, (c) => addChecklistItem(c, p, req.params.id, req.body.content, auditCtx(req)));
    return reply.status(201).send(item);
  });

  app.patch('/:id/checklist/:itemId', {
    schema: {
      tags: ['task'],
      params: Type.Object({ id: Uuid, itemId: Uuid }),
      body: Type.Object({ is_done: Type.Optional(Type.Boolean()), content: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })) }, { minProperties: 1 }),
    },
  }, async (req) => {
    const p = me(req);
    return withTx(db, (c) => updateChecklistItem(c, p, req.params.id, req.params.itemId, req.body, auditCtx(req)));
  });

  app.post('/:id/comments', {
    schema: { tags: ['task'], params: Type.Object({ id: Uuid }), body: Type.Object({ body: Type.String({ minLength: 1, maxLength: 5000 }) }) },
  }, async (req, reply) => {
    const p = me(req);
    const cmt = await withTx(db, (c) => addComment(c, p, req.params.id, req.body.body, auditCtx(req)));
    return reply.status(201).send(cmt);
  });
};

export default routes;
