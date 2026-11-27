import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { badRequest } from '../../core/errors.js';
import { lit, Money, NullableUuid, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { ASSET_CLASSES } from '../plans/service.js';
import {
  availableItems, CATALOGUE_ACTIONS, catalogueAction, catalogueDetail, copyCatalogue, createCatalogue, createItem, deleteCatalogue,
  importCatalogueRows, listCatalogues, listItems, replaceCatalogueItems, requireRead, UNIT_SCOPES, updateItem,
} from './service.js';

const Year = Type.Integer({ minimum: 2000, maximum: 2100 });
const itemFields = {
  category_id: Type.Optional(NullableUuid),
  uom: Type.Optional(Type.String({ minLength: 1, maxLength: 30 })),
  reference_price: Type.Optional(Money),
  asset_class: Type.Optional(lit(ASSET_CLASSES)),
  purchase_mode: Type.Optional(lit(['CENTRALIZED', 'UNIT_SELF'] as const)),
  default_vendor_id: Type.Optional(NullableUuid),
  procurement_pic_id: Type.Optional(NullableUuid),
  specification: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
};
const Line = Type.Object({ catalog_item_id: Uuid, unit_scope: lit(UNIT_SCOPES), unit_price: Type.Optional(Money) });

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  // ---------- Hàng hoá chuẩn ----------
  app.get('/items', {
    schema: { tags: ['catalogue'], querystring: Type.Object({ q: Type.Optional(Type.String({ maxLength: 100 })), category_id: Type.Optional(Uuid), active: Type.Optional(Type.Boolean()) }) },
  }, async (req) => {
    requireRead(me(req));
    return { items: await listItems(db, req.query) };
  });

  app.post('/items', {
    schema: { tags: ['catalogue'], body: Type.Object({ code: Type.String({ pattern: '^[A-Za-z0-9._-]{2,40}$' }), name: Type.String({ minLength: 2, maxLength: 300 }), ...itemFields }) },
  }, async (req, reply) => {
    const p = me(req);
    const id = await withTx(db, (c) => createItem(c, p, req.body, auditCtx(req)));
    return reply.status(201).send({ id });
  });

  app.patch('/items/:id', {
    schema: {
      tags: ['catalogue'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ version: Version, name: Type.Optional(Type.String({ minLength: 2, maxLength: 300 })), is_active: Type.Optional(Type.Boolean()), ...itemFields }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updateItem(c, p, req.params.id, req.body, auditCtx(req)));
    return (await listItems(db, {})).find((x) => x.id === req.params.id);
  });

  // ---------- Hạng mục mua sắm theo năm ----------
  app.get('/years', {
    schema: { tags: ['catalogue'], querystring: Type.Object({ year: Type.Optional(Year), status: Type.Optional(lit(['DRAFT', 'SUBMITTED', 'APPROVED'] as const)) }) },
  }, async (req) => {
    requireRead(me(req));
    return { items: await listCatalogues(db, req.query) };
  });

  /** Hàng hoá đơn vị được phép đăng ký trong năm (mặc định: đơn vị của người dùng). */
  app.get('/available', {
    schema: { tags: ['catalogue'], querystring: Type.Object({ year: Year, department_id: Type.Optional(Uuid) }) },
  }, async (req) => {
    const p = me(req);
    requireRead(p);
    const dept = req.query.department_id ?? p.departmentId;
    if (!dept) throw badRequest('DEPARTMENT_REQUIRED', 'department_id is required');
    return { items: await availableItems(db, req.query.year, dept) };
  });

  app.get('/years/:id', { schema: { tags: ['catalogue'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    requireRead(me(req));
    return catalogueDetail(db, req.params.id);
  });

  app.post('/years', {
    schema: {
      tags: ['catalogue'],
      body: Type.Object({ fiscal_year: Year, name: Type.Optional(Type.String({ maxLength: 200 })), notes: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])), items: Type.Array(Line, { maxItems: 5000 }) }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const r = await withTx(db, (c) => createCatalogue(c, p, req.body, auditCtx(req)));
    return reply.status(201).send({ ...(await catalogueDetail(db, r.id)), duplicates_removed: r.duplicates_removed });
  });

  app.put('/years/:id/items', {
    schema: {
      tags: ['catalogue'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ version: Version, name: Type.Optional(Type.String({ maxLength: 200 })), notes: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])), items: Type.Array(Line, { maxItems: 5000 }) }),
    },
  }, async (req) => {
    const p = me(req);
    const r = await withTx(db, (c) => replaceCatalogueItems(c, p, req.params.id, req.body, auditCtx(req)));
    return { ...(await catalogueDetail(db, req.params.id)), duplicates_removed: r.duplicates_removed };
  });

  app.post('/years/:id/import', {
    schema: {
      tags: ['catalogue'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Version,
        rows: Type.Array(Type.Object({ item_code: Type.String({ minLength: 1, maxLength: 40 }), unit_scope: lit(UNIT_SCOPES), unit_price: Type.Optional(Money) }), { minItems: 1, maxItems: 5000 }),
      }),
    },
  }, async (req) => {
    const p = me(req);
    const r = await withTx(db, (c) => importCatalogueRows(c, p, req.params.id, req.body, auditCtx(req)));
    return { ...r, catalogue: await catalogueDetail(db, req.params.id) };
  });

  app.post('/years/:id/actions', {
    schema: { tags: ['catalogue'], params: Type.Object({ id: Uuid }), body: Type.Object({ action: lit(CATALOGUE_ACTIONS), version: Version, comment: Type.Optional(Type.String({ maxLength: 2000 })) }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => catalogueAction(c, p, req.params.id, req.body, auditCtx(req)));
    return catalogueDetail(db, req.params.id);
  });

  app.post('/years/:id/copy', {
    schema: { tags: ['catalogue'], params: Type.Object({ id: Uuid }), body: Type.Object({ to_year: Year }) },
  }, async (req, reply) => {
    const p = me(req);
    const id = await withTx(db, (c) => copyCatalogue(c, p, req.params.id, req.body.to_year, auditCtx(req)));
    return reply.status(201).send(await catalogueDetail(db, id));
  });

  app.delete('/years/:id', { schema: { tags: ['catalogue'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => deleteCatalogue(c, p, req.params.id, auditCtx(req)));
    return reply.status(204).send();
  });
};

export default routes;
