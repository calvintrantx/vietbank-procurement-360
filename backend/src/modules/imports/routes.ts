import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import multipart from '@fastify/multipart';
import path from 'node:path';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { AppError, badRequest, unprocessable } from '../../core/errors.js';
import { requirePerm } from '../../core/rbac/policy.js';
import { lit, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { detectMime } from '../documents/routes.js';
import { scanUpload } from '../documents/security.js';
import {
  batchDetail, cancelBatch, confirmBatch, createProfile, deleteProfile, listBatches, listProfiles, setRowAction, sourceFile, updateProfile, uploadBatch,
} from './service.js';
import { buildTemplate } from './template.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const Year = Type.Integer({ minimum: 2000, maximum: 2100 });
const TargetProfile = Type.Object({
  sheet: Type.Optional(Type.String({ maxLength: 64 })),
  header_row: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
  columns: Type.Optional(Type.Record(Type.String({ maxLength: 40 }), Type.String({ minLength: 1, maxLength: 120 }))),
}, { additionalProperties: false });
const ProfileConfig = Type.Object({
  packages: Type.Optional(TargetProfile), lines: Type.Optional(TargetProfile), payments: Type.Optional(TargetProfile),
}, { additionalProperties: false });
const ProfileName = Type.String({ minLength: 3, maxLength: 120 });
const ProfileDesc = Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 1000 })]));

/** Import kế hoạch năm từ Excel (REQ-MN-009). Prefix /plan-imports. */
const importRoutes: FastifyPluginAsync = async (app) => {
  const { db, config } = app as any;
  const maxMb = Math.min(config.maxUploadMb ?? 10, 20);
  await app.register(multipart, { limits: { fileSize: maxMb * 1024 * 1024, files: 1, fields: 10 } });
  app.addHook('onRequest', app.authenticate);

  app.get('/template', {
    schema: { tags: ['plan-import'], querystring: Type.Object({ year: Year, department_id: Type.Optional(Uuid), category_id: Type.Optional(Uuid), lang: Type.Optional(lit(['vi', 'en'] as const)) }) },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'plan.create');
    const q = req.query;
    const buf = await buildTemplate(db, p, { year: q.year, departmentId: q.department_id ?? null, categoryId: q.category_id ?? null, lang: q.lang ?? 'vi' });
    reply.header('content-type', XLSX_MIME);
    reply.header('content-disposition', 'attachment; filename="Vietbank_Annual_Procurement_Planning_Template.xlsx"');
    return reply.send(buf);
  });

  app.get('/', { schema: { tags: ['plan-import'], querystring: Type.Object({ year: Type.Optional(Year) }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'plan.read');
    return { items: await listBatches(db, p, req.query.year) };
  });

  app.post('/', { schema: { tags: ['plan-import'], consumes: ['multipart/form-data'] } }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'plan.create');
    const part = await req.file();
    if (!part) throw badRequest('FILE_REQUIRED', 'A file is required');
    const field = (k: string) => { const f = (part.fields as any)[k]; return f && 'value' in f ? String(f.value) : undefined; };
    const mode = field('mode') ?? 'STANDARD';
    if (mode !== 'STANDARD' && mode !== 'INTELLIGENT') throw badRequest('INVALID_MODE', 'mode must be STANDARD or INTELLIGENT');
    const year = Number(field('fiscal_year'));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest('INVALID_YEAR', 'fiscal_year is required (2000-2100)');
    const uuid = (k: string) => { const v = field(k); if (v && !/^[0-9a-f-]{36}$/i.test(v)) throw badRequest('INVALID_ID', `${k} must be a UUID`); return v || null; };
    const departmentId = uuid('department_id');
    const profileId = uuid('profile_id');
    const buf = await part.toBuffer();
    if (part.file.truncated) throw badRequest('FILE_TOO_LARGE', `Max ${maxMb} MB`);
    if (!buf.length) throw badRequest('FILE_EMPTY', 'File is empty');
    const fileName = path.basename(part.filename).replace(/[\u0000-\u001f]/g, '').slice(0, 255) || 'import.xlsx';
    if (detectMime(fileName, buf) !== XLSX_MIME) throw badRequest('FILE_TYPE_NOT_ALLOWED', 'Only .xlsx files are accepted');
    let scan;
    try { scan = await scanUpload(XLSX_MIME, buf, config.clamav ?? null); }
    catch (e) { req.log.error({ err: e }, 'Malware scanner unavailable'); throw new AppError(503, 'SCAN_UNAVAILABLE', 'Malware scanner is unavailable, upload refused'); }
    if (!scan.ok) throw unprocessable('MALWARE_DETECTED', `File rejected by malware scan: ${scan.reason}`);
    const id = await withTx(db, (c) => uploadBatch(c, p, { fileName, buf, mode, fiscalYear: year, departmentId, profileId }, auditCtx(req)));
    return reply.status(201).send(await batchDetail(db, p, id));
  });

  app.get('/profiles', { schema: { tags: ['plan-import'] } }, async (req) => {
    requirePerm(me(req), 'plan.read');
    return { items: await listProfiles(db) };
  });

  app.post('/profiles', {
    schema: { tags: ['plan-import'], body: Type.Object({ name: ProfileName, description: ProfileDesc, config: ProfileConfig }) },
  }, async (req, reply) => {
    const p = me(req);
    const id = await withTx(db, (c) => createProfile(c, p, req.body, auditCtx(req)));
    return reply.status(201).send((await listProfiles(db)).find((x) => x.id === id));
  });

  app.patch('/profiles/:id', {
    schema: { tags: ['plan-import'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version, name: Type.Optional(ProfileName), description: ProfileDesc, config: Type.Optional(ProfileConfig) }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updateProfile(c, p, req.params.id, req.body, auditCtx(req)));
    return (await listProfiles(db)).find((x) => x.id === req.params.id);
  });

  app.delete('/profiles/:id', {
    schema: { tags: ['plan-import'], params: Type.Object({ id: Uuid }), querystring: Type.Object({ version: Type.Integer({ minimum: 1 }) }) },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => deleteProfile(c, p, req.params.id, req.query.version, auditCtx(req)));
    return reply.status(204).send();
  });

  app.get('/:id', { schema: { tags: ['plan-import'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'plan.read');
    return batchDetail(db, p, req.params.id);
  });

  app.get('/:id/source', { schema: { tags: ['plan-import'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'plan.read');
    const f = await withTx(db, (c) => sourceFile(c, p, req.params.id, auditCtx(req)));
    reply.header('content-type', XLSX_MIME);
    reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    return reply.send(f.buf);
  });

  app.patch('/:id/rows/:rowId', {
    schema: { tags: ['plan-import'], params: Type.Object({ id: Uuid, rowId: Uuid }), body: Type.Object({ action: lit(['CREATE', 'SKIP'] as const), version: Version }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => setRowAction(c, p, req.params.id, req.params.rowId, req.body.action, req.body.version, auditCtx(req)));
    return batchDetail(db, p, req.params.id);
  });

  app.post('/:id/cancel', { schema: { tags: ['plan-import'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version }) } }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => cancelBatch(c, p, req.params.id, req.body.version, auditCtx(req)));
    return batchDetail(db, p, req.params.id);
  });

  app.post('/:id/confirm', { schema: { tags: ['plan-import'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'plan.create');
    await withTx(db, (c) => confirmBatch(c, p, req.params.id, req.body.version, auditCtx(req)));
    return batchDetail(db, p, req.params.id);
  });
};

export default importRoutes;

