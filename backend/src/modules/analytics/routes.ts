import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { requirePerm } from '../../core/rbac/policy.js';
import { DateStr, lit, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { catalog, drill, FILTER_OPS, GRAINS, runQuery, toCsv } from './engine.js';
import {
  CHART_TYPES, createDashboard, createReport, dashboardData, dashboardDetail, deleteDashboard, deleteReport, listDashboards, listReports,
  reportRunDetail, reportRuns, runReport, updateDashboard, updateReport,
} from './service.js';

const Key = Type.String({ pattern: '^[a-z0-9_]{1,40}$' });
const Grain = lit(GRAINS);
const Val = Type.Union([Type.String({ maxLength: 300 }), Type.Number(), Type.Array(Type.Union([Type.String({ maxLength: 300 }), Type.Number()]), { maxItems: 500 })]);
const Filter = Type.Object({ field: Key, op: lit(FILTER_OPS), value: Type.Optional(Val), grain: Type.Optional(Grain) }, { additionalProperties: false });
const QuerySchema = Type.Object({
  dataset: Key,
  dimensions: Type.Optional(Type.Array(Type.Object({ key: Key, grain: Type.Optional(Grain) }, { additionalProperties: false }), { maxItems: 4 })),
  measures: Type.Array(Key, { minItems: 1, maxItems: 12 }),
  filters: Type.Optional(Type.Array(Filter, { maxItems: 20 })),
  having: Type.Optional(Type.Array(Type.Object({ measure: Key, op: lit(['gte', 'lte', 'gt', 'lt'] as const), value: Type.Number() }), { maxItems: 5 })),
  sort: Type.Optional(Type.Array(Type.Object({ field: Type.String({ maxLength: 60 }), dir: Type.Optional(lit(['asc', 'desc'] as const)) }), { maxItems: 5 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 5000 })),
  compare: Type.Optional(Type.Object({ field: Key, from: DateStr, to: DateStr, prev_from: DateStr, prev_to: DateStr })),
}, { additionalProperties: false });
const WidgetSchema = Type.Object({
  id: Type.String({ pattern: '^[A-Za-z0-9_-]{1,40}$' }), title_vi: Type.String({ minLength: 1, maxLength: 200 }), title_en: Type.String({ minLength: 1, maxLength: 200 }),
  chart: lit(CHART_TYPES), query: QuerySchema, note: Type.Optional(Type.String({ maxLength: 1000 })), hidden: Type.Optional(Type.Boolean()),
  layout: Type.Object({ x: Type.Integer({ minimum: 0, maximum: 11 }), y: Type.Integer({ minimum: 0, maximum: 500 }), w: Type.Integer({ minimum: 1, maximum: 12 }), h: Type.Integer({ minimum: 1, maximum: 12 }) }),
});

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);
  const reader = (req: any) => { const p = me(req); requirePerm(p, 'dashboard.read'); return p; };

  // ---------- Nguồn dữ liệu, truy vấn, drill-down, xuất ----------
  app.get('/datasets', { schema: { tags: ['analytics'] } }, async (req) => ({ items: catalog(reader(req)), chart_types: CHART_TYPES, grains: GRAINS, filter_ops: FILTER_OPS }));

  app.post('/query', { schema: { tags: ['analytics'], body: QuerySchema } }, async (req) => runQuery(db, reader(req), req.body as any));

  app.post('/drill', {
    schema: {
      tags: ['analytics'],
      body: Type.Object({
        dataset: Key, measure: Type.Optional(Key), filters: Type.Optional(Type.Array(Filter, { maxItems: 20 })),
        point: Type.Optional(Type.Array(Type.Object({ key: Key, grain: Type.Optional(Grain), value: Type.Union([Type.Null(), Type.String({ maxLength: 300 }), Type.Number()]) }), { maxItems: 4 })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })), offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 100000 })),
      }, { additionalProperties: false }),
    },
  }, async (req) => drill(db, reader(req), req.body as any));

  app.post('/export', {
    schema: { tags: ['analytics'], body: Type.Object({ ...QuerySchema.properties, lang: Type.Optional(lit(['vi', 'en'] as const)) }, { additionalProperties: false }) },
  }, async (req, reply) => {
    const p = reader(req);
    requirePerm(p, 'report.export');
    const { lang, ...q } = req.body as any;
    const res = await runQuery(db, p, q);
    await withTx(db, (c) => writeAudit(c, { ...auditCtx(req), action: 'analytics.export', entity: 'dataset', entityId: q.dataset,
      after: { dataset: q.dataset, dimensions: q.dimensions ?? [], measures: q.measures, filters: q.filters ?? [], rows: res.rows.length, financial: res.financial } }));
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${q.dataset}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return toCsv(res, lang ?? 'vi');
  });

  // ---------- Dashboard ----------
  app.get('/dashboards', { schema: { tags: ['analytics'] } }, async (req) => ({ items: await listDashboards(db, reader(req)) }));
  app.get('/dashboards/:id', { schema: { tags: ['analytics'], params: Type.Object({ id: Uuid }) } }, async (req) => dashboardDetail(db, reader(req), req.params.id));
  app.post('/dashboards/:id/data', {
    schema: { tags: ['analytics'], params: Type.Object({ id: Uuid }), body: Type.Object({ filters: Type.Optional(Type.Array(Filter, { maxItems: 20 })), widgets: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 40 })) }) },
  }, async (req) => dashboardData(db, reader(req), req.params.id, req.body as any));
  const DashBody = {
    name_vi: Type.String({ minLength: 2, maxLength: 200 }), name_en: Type.Optional(Type.String({ minLength: 2, maxLength: 200 })),
    description: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])), is_shared: Type.Optional(Type.Boolean()),
    widgets: Type.Optional(Type.Array(WidgetSchema, { maxItems: 40 })), filters: Type.Optional(Type.Array(Filter, { maxItems: 20 })),
  };
  app.post('/dashboards', { schema: { tags: ['analytics'], body: Type.Object({ ...DashBody, from_id: Type.Optional(Uuid) }) } }, async (req, reply) => {
    const p = reader(req);
    return reply.status(201).send(await withTx(db, (c) => createDashboard(c, p, req.body as any, auditCtx(req))));
  });
  app.patch('/dashboards/:id', {
    schema: { tags: ['analytics'], params: Type.Object({ id: Uuid }), body: Type.Object({ ...DashBody, name_vi: Type.Optional(DashBody.name_vi), version: Version }) },
  }, async (req) => {
    const p = reader(req);
    return withTx(db, (c) => updateDashboard(c, p, req.params.id, req.body as any, auditCtx(req)));
  });
  app.delete('/dashboards/:id', { schema: { tags: ['analytics'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = reader(req);
    await withTx(db, (c) => deleteDashboard(c, p, req.params.id, auditCtx(req)));
    return reply.status(204).send();
  });

  // ---------- Báo cáo tuỳ chỉnh ----------
  const Schedule = lit(['NONE', 'DAILY', 'WEEKLY', 'MONTHLY'] as const);
  app.get('/reports', { schema: { tags: ['analytics'] } }, async (req) => ({ items: await listReports(db, reader(req)) }));
  app.post('/reports', {
    schema: { tags: ['analytics'], body: Type.Object({ name: Type.String({ minLength: 2, maxLength: 200 }), definition: QuerySchema, schedule: Type.Optional(Schedule) }) },
  }, async (req, reply) => {
    const p = reader(req);
    return reply.status(201).send(await withTx(db, (c) => createReport(c, p, req.body as any, auditCtx(req))));
  });
  app.patch('/reports/:id', {
    schema: { tags: ['analytics'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version, name: Type.Optional(Type.String({ minLength: 2, maxLength: 200 })), definition: Type.Optional(QuerySchema), schedule: Type.Optional(Schedule) }) },
  }, async (req) => {
    const p = reader(req);
    return withTx(db, (c) => updateReport(c, p, req.params.id, req.body as any, auditCtx(req)));
  });
  app.delete('/reports/:id', { schema: { tags: ['analytics'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = reader(req);
    await withTx(db, (c) => deleteReport(c, p, req.params.id, auditCtx(req)));
    return reply.status(204).send();
  });
  app.post('/reports/:id/run', { schema: { tags: ['analytics'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = reader(req);
    return withTx(db, (c) => runReport(c, p, req.params.id, auditCtx(req)));
  });
  app.get('/reports/:id/runs', { schema: { tags: ['analytics'], params: Type.Object({ id: Uuid }) } }, async (req) => ({ items: await reportRuns(db, reader(req), req.params.id) }));
  app.get('/reports/:id/runs/:runId', { schema: { tags: ['analytics'], params: Type.Object({ id: Uuid, runId: Type.Integer({ minimum: 1 }) }) } }, async (req) =>
    reportRunDetail(db, reader(req), req.params.id, req.params.runId));
};

export default routes;
