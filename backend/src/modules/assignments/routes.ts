import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { lit, NullableDate, Uuid } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { loadPr } from '../pr/service.js';
import { loadTask } from '../tasks/service.js';
import {
  acknowledgeHandover, ASSIGNMENT_TYPES, assignmentHistory, createHandover, listHandovers, revertHandover, workload,
} from './service.js';

const Checklist = Type.Array(Type.Object({ item: Type.String({ minLength: 1, maxLength: 300 }), done: Type.Boolean() }), { maxItems: 50 });

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  /** Danh sách bàn giao: của tôi (giao / nhận / tạo) hoặc trong phạm vi pr.assign. */
  app.get('/handovers', { schema: { tags: ['assignment'] } }, async (req) => ({ items: await listHandovers(db, me(req)) }));

  /** Bàn giao hàng loạt PR + task đang mở của một người sang người khác. */
  app.post('/handovers', {
    schema: {
      tags: ['assignment'],
      body: Type.Object({
        from_user_id: Uuid,
        to_user_id: Uuid,
        assignment_type: lit(ASSIGNMENT_TYPES),
        valid_until: Type.Optional(NullableDate),
        reason: Type.String({ minLength: 1, maxLength: 1000 }),
        pr_ids: Type.Optional(Type.Array(Uuid, { maxItems: 500 })),
        include_tasks: Type.Optional(Type.Boolean()),
        task_ids: Type.Optional(Type.Array(Uuid, { maxItems: 1000 })),
        checklist: Type.Optional(Checklist),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const id = await withTx(db, (c) => createHandover(c, p, req.body, auditCtx(req)));
    const h = (await listHandovers(db, p)).find((x) => x.id === id);
    return reply.status(201).send(h ?? { id });
  });

  app.post('/handovers/:id/revert', { schema: { tags: ['assignment'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    return withTx(db, (c) => revertHandover(c, p, req.params.id, auditCtx(req)));
  });

  /** Người nhận xác nhận đã nhận bàn giao (kèm checklist bàn giao). */
  app.post('/handovers/:id/acknowledge', {
    schema: { tags: ['assignment'], params: Type.Object({ id: Uuid }), body: Type.Object({ checklist: Type.Optional(Checklist) }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => acknowledgeHandover(c, p, req.params.id, req.body.checklist, auditCtx(req)));
    return (await listHandovers(db, p)).find((x) => x.id === req.params.id);
  });

  /** Lịch sử phân công của một PR / Task: chỉ khi người gọi xem được bản ghi (ngoài phạm vi -> 404). */
  app.get('/history/:entity/:id', {
    schema: { tags: ['assignment'], params: Type.Object({ entity: lit(['pr', 'task'] as const), id: Uuid }) },
  }, async (req) => {
    const p = me(req);
    if (req.params.entity === 'pr') await loadPr(db, p, req.params.id);
    else await loadTask(db, p, req.params.id);
    return { items: await assignmentHistory(db, req.params.entity, req.params.id) };
  });

  /** Khối lượng công việc theo người, theo phạm vi pr.assign (không có quyền -> chỉ bản thân). */
  app.get('/workload', { schema: { tags: ['assignment'] } }, async (req) => workload(db, me(req)));
};

export default routes;
