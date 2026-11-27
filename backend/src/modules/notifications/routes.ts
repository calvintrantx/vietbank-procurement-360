import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { requirePerm } from '../../core/rbac/policy.js';
import { lit, NullableDate, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { DYNAMIC_RECIPIENTS } from './engine.js';
import {
  approveOutbox, cancelOutbox, listOutbox, listRules, listSenders, listTemplates, manualSend, markRead, myNotifications, outboxDetail,
  previewTemplate, resendOutbox, saveTemplate, taskFromNotification, templateVersions, testTemplate, updateOutbox, updateRule, updateSender,
} from './service.js';

const Locale = lit(['vi', 'en'] as const);
const Email = Type.String({ format: 'email', maxLength: 200 });
const Spec = Type.Object({ type: lit(['role', 'user', 'team', 'department', 'dynamic'] as const), value: Type.String({ minLength: 1, maxLength: 60 }) });
const SpecList = Type.Array(Spec, { maxItems: 30 });
const RecipientSet = Type.Object({ to: SpecList, cc: Type.Optional(SpecList), bcc: Type.Optional(SpecList) });
const ENTITIES = ['pr', 'task', 'ttms', 'contract', 'plan'] as const;
const OUTBOX_STATUSES = ['PENDING_REVIEW', 'QUEUED', 'SENT', 'FAILED', 'CANCELLED'] as const;

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  // ---------- Hộp thư cá nhân (mọi người dùng) ----------
  app.get('/me', {
    schema: { tags: ['notification'], querystring: Type.Object({ unread: Type.Optional(Type.Boolean()), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }) },
  }, async (req) => myNotifications(db, me(req), req.query));

  app.post('/me/read-all', { schema: { tags: ['notification'] } }, async (req) => markRead(db, me(req), 'all'));

  app.post('/me/:id/read', { schema: { tags: ['notification'], params: Type.Object({ id: Uuid }) } }, async (req) => markRead(db, me(req), req.params.id));

  app.post('/me/:id/task', {
    schema: { tags: ['notification'], params: Type.Object({ id: Uuid }), body: Type.Object({ deadline: Type.Optional(NullableDate) }) },
  }, async (req, reply) => {
    const p = me(req);
    const task = await withTx(db, (c) => taskFromNotification(c, p, req.params.id, req.body, auditCtx(req)));
    return reply.status(201).send(task);
  });

  // ---------- Hàng đợi email (người có quyền Send As của hộp thư) ----------
  app.get('/outbox', {
    schema: {
      tags: ['notification'],
      querystring: Type.Object({ status: Type.Optional(lit(OUTBOX_STATUSES)), entity: Type.Optional(Type.String({ maxLength: 30 })), entity_id: Type.Optional(Uuid), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })) }),
    },
  }, async (req) => ({ items: await listOutbox(db, me(req), req.query) }));

  app.get('/outbox/:id', { schema: { tags: ['notification'], params: Type.Object({ id: Uuid }) } }, async (req) => outboxDetail(db, me(req), req.params.id));

  app.patch('/outbox/:id', {
    schema: {
      tags: ['notification'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Version, subject: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })), body_html: Type.Optional(Type.String({ minLength: 1, maxLength: 100_000 })),
        to: Type.Optional(Type.Array(Email, { minItems: 1, maxItems: 50 })), cc: Type.Optional(Type.Array(Email, { maxItems: 50 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    return withTx(db, (c) => updateOutbox(c, p, req.params.id, req.body, auditCtx(req)));
  });

  app.post('/outbox/:id/approve', { schema: { tags: ['notification'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version }) } }, async (req) => {
    const p = me(req);
    return withTx(db, (c) => approveOutbox(c, p, req.params.id, req.body.version, auditCtx(req)));
  });

  app.post('/outbox/:id/cancel', {
    schema: { tags: ['notification'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version, reason: Type.String({ minLength: 1, maxLength: 500 }) }) },
  }, async (req) => {
    const p = me(req);
    return withTx(db, (c) => cancelOutbox(c, p, req.params.id, req.body, auditCtx(req)));
  });

  app.post('/outbox/:id/resend', { schema: { tags: ['notification'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    return reply.status(201).send(await withTx(db, (c) => resendOutbox(c, p, req.params.id, auditCtx(req))));
  });

  /** Gửi thủ công theo quy tắc (Manual Send / Preview-Edit-Approve & Send khi review = true). */
  app.post('/send', {
    schema: {
      tags: ['notification'],
      body: Type.Object({
        rule_code: Type.String({ minLength: 1, maxLength: 60 }), entity: lit(ENTITIES), entity_id: Uuid,
        to_user_ids: Type.Optional(Type.Array(Uuid, { minItems: 1, maxItems: 50 })), message: Type.Optional(Type.String({ maxLength: 2000 })), review: Type.Optional(Type.Boolean()),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    return reply.status(201).send(await withTx(db, (c) => manualSend(c, p, req.body, auditCtx(req))));
  });

  // ---------- Cấu hình (notification.manage) ----------
  app.get('/senders', { schema: { tags: ['notification'] } }, async (req) => {
    requirePerm(me(req), 'notification.manage');
    return { items: await listSenders(db) };
  });

  app.patch('/senders/:key', {
    schema: {
      tags: ['notification'], params: Type.Object({ key: Type.String({ maxLength: 30 }) }),
      body: Type.Object({ address: Type.Optional(Email), display_name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })), is_active: Type.Optional(Type.Boolean()) }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'notification.manage');
    return withTx(db, (c) => updateSender(c, p, req.params.key, req.body, auditCtx(req)));
  });

  app.get('/templates', { schema: { tags: ['notification'] } }, async (req) => {
    requirePerm(me(req), 'notification.manage');
    return { items: await listTemplates(db) };
  });

  app.get('/templates/:code/versions', { schema: { tags: ['notification'], params: Type.Object({ code: Type.String({ maxLength: 60 }) }) } }, async (req) => {
    requirePerm(me(req), 'notification.manage');
    return { items: await templateVersions(db, req.params.code) };
  });

  app.post('/templates', {
    schema: {
      tags: ['notification'],
      body: Type.Object({
        code: Type.String({ pattern: '^[A-Z0-9_]{2,60}$' }), locale: Locale, subject: Type.String({ minLength: 1, maxLength: 300 }),
        body_html: Type.String({ minLength: 1, maxLength: 100_000 }), change_note: Type.Optional(Type.String({ maxLength: 500 })),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'notification.manage');
    return reply.status(201).send(await withTx(db, (c) => saveTemplate(c, p, req.body, auditCtx(req))));
  });

  app.post('/templates/:code/preview', {
    schema: {
      tags: ['notification'], params: Type.Object({ code: Type.String({ maxLength: 60 }) }),
      body: Type.Object({ locale: Locale, vars: Type.Optional(Type.Record(Type.String({ maxLength: 40 }), Type.Union([Type.String({ maxLength: 500 }), Type.Number()]))) }),
    },
  }, async (req) => {
    requirePerm(me(req), 'notification.manage');
    return previewTemplate(db, req.params.code, req.body.locale, req.body.vars);
  });

  app.post('/templates/:code/test', {
    schema: { tags: ['notification'], params: Type.Object({ code: Type.String({ maxLength: 60 }) }), body: Type.Object({ locale: Locale }) },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'notification.manage');
    return reply.status(201).send(await withTx(db, (c) => testTemplate(c, p, req.params.code, req.body.locale, auditCtx(req))));
  });

  app.get('/rules', { schema: { tags: ['notification'] } }, async (req) => {
    requirePerm(me(req), 'notification.manage');
    return { items: await listRules(db), dynamic_recipients: DYNAMIC_RECIPIENTS };
  });

  app.patch('/rules/:code', {
    schema: {
      tags: ['notification'], params: Type.Object({ code: Type.String({ maxLength: 60 }) }),
      body: Type.Object({
        version: Version,
        name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
        is_active: Type.Optional(Type.Boolean()), send_email: Type.Optional(Type.Boolean()), send_in_app: Type.Optional(Type.Boolean()),
        send_mode: Type.Optional(lit(['AUTO', 'REVIEW', 'MANUAL'] as const)),
        sender_key: Type.Optional(Type.String({ maxLength: 30 })), template_code: Type.Optional(Type.String({ maxLength: 60 })),
        recipients: Type.Optional(RecipientSet), include_link: Type.Optional(Type.Boolean()),
        remind_after_hours: Type.Optional(Type.Union([Type.Null(), Type.Integer({ minimum: 1, maximum: 2000 })])),
        escalate_after_hours: Type.Optional(Type.Union([Type.Null(), Type.Integer({ minimum: 1, maximum: 2000 })])),
        escalate_to: Type.Optional(Type.Union([Type.Null(), RecipientSet])),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'notification.manage');
    return withTx(db, (c) => updateRule(c, p, req.params.code, req.body as any, auditCtx(req)));
  });
};

export default routes;
