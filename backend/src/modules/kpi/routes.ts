import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { requirePerm } from '../../core/rbac/policy.js';
import { lit, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import {
  adjustResult, calculatePeriod, closePeriod, createPeriod, evaluationAction, evaluationDetail, kpiTrend, listDefinitions, listEvaluations,
  listPeriods, listScorecards, replaceScorecardItems, resultEvidence, upsertDefinition,
} from './service.js';
import { METRIC_KEYS } from './metrics.js';

const DateStr = Type.String({ format: 'date' });
const Num = Type.Number({ minimum: 0, maximum: 1e15 });

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  // ---------- Cấu hình (kpi.manage), xem cấu hình (kpi.read) ----------
  app.get('/definitions', { schema: { tags: ['kpi'] } }, async (req) => {
    requirePerm(me(req), 'kpi.read');
    return { items: await listDefinitions(db), metrics: METRIC_KEYS };
  });

  app.put('/definitions/:code', {
    schema: {
      tags: ['kpi'], params: Type.Object({ code: Type.String({ pattern: '^[A-Z0-9_]{2,40}$' }) }),
      body: Type.Object({
        version: Type.Optional(Version),
        name_vi: Type.Optional(Type.String({ minLength: 2, maxLength: 200 })), name_en: Type.Optional(Type.String({ minLength: 2, maxLength: 200 })),
        definition: Type.Optional(Type.String({ minLength: 5, maxLength: 3000 })), formula: Type.Optional(Type.String({ minLength: 3, maxLength: 500 })),
        data_source: Type.Optional(Type.String({ minLength: 2, maxLength: 300 })),
        unit: Type.Optional(lit(['PERCENT', 'COUNT', 'DAYS', 'HOURS', 'VND', 'SCORE'] as const)),
        direction: Type.Optional(lit(['HIGHER_BETTER', 'LOWER_BETTER'] as const)),
        kind: Type.Optional(lit(['QUANTITATIVE', 'QUALITATIVE'] as const)),
        assessment: Type.Optional(lit(['AUTO', 'MANUAL'] as const)),
        metric: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 40 })])),
        is_active: Type.Optional(Type.Boolean()),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'kpi.manage');
    return withTx(db, (c) => upsertDefinition(c, p, { ...req.body, code: req.params.code }, auditCtx(req)));
  });

  app.get('/scorecards', { schema: { tags: ['kpi'] } }, async (req) => {
    requirePerm(me(req), 'kpi.read');
    return { items: await listScorecards(db) };
  });

  app.put('/scorecards/:id/items', {
    schema: {
      tags: ['kpi'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Version,
        items: Type.Array(Type.Object({ kpi_code: Type.String({ maxLength: 40 }), scope: Type.Optional(lit(['SELF', 'TEAM', 'DEPARTMENT'] as const)), target: Num, weight: Type.Number({ exclusiveMinimum: 0, maximum: 100 }) }), { minItems: 1, maxItems: 30 }),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'kpi.manage');
    return withTx(db, (c) => replaceScorecardItems(c, p, req.params.id, req.body, auditCtx(req)));
  });

  // ---------- Kỳ đánh giá ----------
  app.get('/periods', { schema: { tags: ['kpi'] } }, async (req) => {
    requirePerm(me(req), 'kpi.read');
    return { items: await listPeriods(db) };
  });

  app.post('/periods', {
    schema: {
      tags: ['kpi'],
      body: Type.Object({
        period_type: lit(['MONTH', 'QUARTER', 'YEAR', 'CUSTOM'] as const), year: Type.Integer({ minimum: 2000, maximum: 2100 }),
        month: Type.Optional(Type.Integer({ minimum: 1, maximum: 12 })), quarter: Type.Optional(Type.Integer({ minimum: 1, maximum: 4 })),
        code: Type.Optional(Type.String({ pattern: '^[A-Za-z0-9._-]{2,30}$' })), start_date: Type.Optional(DateStr), end_date: Type.Optional(DateStr),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'kpi.manage');
    return reply.status(201).send(await withTx(db, (c) => createPeriod(c, p, req.body, auditCtx(req))));
  });

  app.post('/periods/:id/calculate', { schema: { tags: ['kpi'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    return withTx(db, (c) => calculatePeriod(c, p, req.params.id, auditCtx(req)));
  });

  app.post('/periods/:id/close', { schema: { tags: ['kpi'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => closePeriod(c, p, req.params.id, auditCtx(req)));
    return reply.status(204).send();
  });

  // ---------- Kết quả ----------
  app.get('/evaluations', {
    schema: { tags: ['kpi'], querystring: Type.Object({ period_id: Uuid, subject_type: Type.Optional(lit(['DEPARTMENT', 'TEAM', 'USER'] as const)) }) },
  }, async (req) => {
    requirePerm(me(req), 'kpi.read');
    return { items: await listEvaluations(db, me(req), req.query) };
  });

  app.get('/evaluations/:id', { schema: { tags: ['kpi'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    requirePerm(me(req), 'kpi.read');
    return evaluationDetail(db, me(req), req.params.id);
  });

  app.post('/evaluations/:id/actions', {
    schema: {
      tags: ['kpi'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ action: lit(['submit', 'approve', 'return'] as const), version: Version, comment: Type.Optional(Type.String({ maxLength: 2000 })) }),
    },
  }, async (req) => {
    const p = me(req);
    return withTx(db, (c) => evaluationAction(c, p, req.params.id, req.body, auditCtx(req)));
  });

  app.patch('/results/:id', {
    schema: {
      tags: ['kpi'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ version: Version, actual: Type.Union([Type.Null(), Num]), reason: Type.String({ minLength: 1, maxLength: 1000 }), note: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])) }),
    },
  }, async (req) => {
    const p = me(req);
    return withTx(db, (c) => adjustResult(c, p, req.params.id, req.body, auditCtx(req)));
  });

  app.get('/results/:id/evidence', { schema: { tags: ['kpi'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    requirePerm(me(req), 'kpi.read');
    return resultEvidence(db, me(req), req.params.id);
  });

  app.get('/trend', {
    schema: {
      tags: ['kpi'],
      querystring: Type.Object({ subject_type: lit(['DEPARTMENT', 'TEAM', 'USER'] as const), subject_id: Uuid, kpi_code: Type.String({ maxLength: 40 }), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 36 })) }),
    },
  }, async (req) => {
    requirePerm(me(req), 'kpi.read');
    return { items: await kpiTrend(db, me(req), req.query) };
  });
};

export default routes;
