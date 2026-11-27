/**
 * Kho tài liệu tối thiểu: upload (multipart), liệt kê, tải về. File lưu ngoài DB, có SHA-256.
 * Quyền đọc/ghi theo hồ sơ cha (PR, TTMS, hợp đồng, thanh toán).
 * Chưa có: quét mã độc, OCR, watermark động, link có thời hạn (kế hoạch giai đoạn Hợp đồng & Tài liệu).
 */
import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import multipart from '@fastify/multipart';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, forbidden, notFound } from '../../core/errors.js';
import type { Principal } from '../../core/rbac/policy.js';
import { lit, Uuid } from '../../core/schemas.js';
import type { DbClient } from '../../db/pool.js';
import { withTx } from '../../db/pool.js';
import { loadPr } from '../pr/service.js';
import { loadTtms } from '../ttms/service.js';
import { loadContract } from '../contracts/service.js';

export const ENTITIES = ['pr', 'ttms', 'contract', 'payment'] as const;
type Entity = (typeof ENTITIES)[number];

const KINDS: Record<Entity, string[]> = {
  pr: ['TTNS', 'SPEC', 'QUOTATION', 'INTAKE_DOC', 'OTHER'],
  ttms: ['TTMS_DRAFT', 'TTMS_APPROVED_PDF', 'TTMS_SIGNED', 'COMPARISON', 'OTHER'],
  contract: ['CONTRACT_SIGNED', 'APPENDIX_SIGNED', 'PO_SIGNED', 'GUARANTEE', 'ACCEPTANCE', 'OTHER'],
  payment: ['PAYMENT_EVIDENCE', 'INVOICE', 'ACCEPTANCE', 'OTHER'],
};

/** Định dạng cho phép, kiểm tra cả chữ ký file (magic bytes), không tin vào phần mở rộng/Content-Type của client. */
const MIME: Record<string, { ext: string[]; magic: (b: Buffer) => boolean }> = {
  'application/pdf': { ext: ['.pdf'], magic: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  'image/png': { ext: ['.png'], magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/jpeg': { ext: ['.jpg', '.jpeg'], magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { ext: ['.docx'], magic: (b) => b[0] === 0x50 && b[1] === 0x4b },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { ext: ['.xlsx'], magic: (b) => b[0] === 0x50 && b[1] === 0x4b },
};

export function detectMime(filename: string, buf: Buffer): string | null {
  const ext = path.extname(filename).toLowerCase();
  for (const [mime, def] of Object.entries(MIME)) if (def.ext.includes(ext) && def.magic(buf)) return mime;
  return null;
}

/** Kiểm tra quyền trên hồ sơ cha. write=true: được đính kèm tài liệu. Ngoài phạm vi -> 404. */
async function checkEntity(c: DbClient, p: Principal, entity: Entity, id: string, write: boolean): Promise<{ confidential: boolean; canDownload: boolean }> {
  switch (entity) {
    case 'pr': {
      const pr = await loadPr(c, p, id);
      if (write && !pr.can_update && !pr.can_transition) throw forbidden('Missing permission to attach documents to this PR');
      return { confidential: pr.is_confidential, canDownload: true };
    }
    case 'ttms': {
      const t = await loadTtms(c, p, id);
      if (write && !t.can_update) throw forbidden('Missing permission ttms.update on this TTMS');
      return { confidential: t.is_confidential, canDownload: true };
    }
    case 'contract': {
      const ct = await loadContract(c, p, id);
      if (write && !ct.can_update) throw forbidden('Missing permission contract.update on this contract');
      return { confidential: ct.is_confidential, canDownload: !!ct.can_download };
    }
    case 'payment': {
      const r = await c.query('SELECT m.contract_id FROM payments x JOIN payment_milestones m ON m.id = x.milestone_id WHERE x.id = $1', [id]);
      if (!r.rowCount) throw notFound('Payment');
      const ct = await loadContract(c, p, r.rows[0].contract_id);
      if (!ct.can_read_payments || !ct.can_view_price) throw notFound('Payment');
      if (write && !ct.can_request_payment && !ct.can_confirm_payment) throw forbidden('Missing payment permission');
      return { confidential: ct.is_confidential, canDownload: true };
    }
  }
}

const routes: FastifyPluginAsync = async (app) => {
  const { db, config } = app as any;
  const maxBytes = config.maxUploadMb * 1024 * 1024;
  await app.register(multipart, { limits: { fileSize: maxBytes, files: 1, fields: 10 } });
  app.addHook('onRequest', app.authenticate);
  const root = path.resolve(config.documentStorageDir);

  app.post('/', { schema: { tags: ['document'], consumes: ['multipart/form-data'] } }, async (req, reply) => {
    const p = me(req);
    const part = await req.file();
    if (!part) throw badRequest('FILE_REQUIRED', 'A file is required');
    const field = (k: string) => { const f = (part.fields as any)[k]; return f && 'value' in f ? String(f.value) : undefined; };
    const entity = field('entity') as Entity | undefined;
    const entityId = field('entity_id');
    const kind = field('doc_kind') ?? 'OTHER';
    if (!entity || !(ENTITIES as readonly string[]).includes(entity)) throw badRequest('INVALID_ENTITY', `entity must be one of ${ENTITIES.join(', ')}`);
    if (!entityId || !/^[0-9a-f-]{36}$/i.test(entityId)) throw badRequest('INVALID_ENTITY_ID', 'entity_id must be a UUID');
    if (!KINDS[entity].includes(kind)) throw badRequest('INVALID_DOC_KIND', `doc_kind must be one of ${KINDS[entity].join(', ')}`);
    const buf = await part.toBuffer();
    if (part.file.truncated) throw badRequest('FILE_TOO_LARGE', `Max ${config.maxUploadMb} MB`);
    if (!buf.length) throw badRequest('FILE_EMPTY', 'File is empty');
    const filename = path.basename(part.filename).replace(/[\u0000-\u001f]/g, '').slice(0, 255) || 'file';
    const mime = detectMime(filename, buf);
    if (!mime) throw badRequest('FILE_TYPE_NOT_ALLOWED', 'Allowed: PDF, PNG, JPEG, DOCX, XLSX (content must match the extension)');
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const key = randomUUID();
    const doc = await withTx(db, async (c) => {
      const info = await checkEntity(c, p, entity, entityId, true);
      const r = await c.query(
        `INSERT INTO documents (entity, entity_id, doc_kind, filename, mime_type, size_bytes, sha256, storage_key, is_confidential, uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, entity, entity_id, doc_kind, filename, mime_type, size_bytes, sha256, uploaded_at`,
        [entity, entityId, kind, filename, mime, buf.length, sha256, key, info.confidential, p.id]);
      // Ghi file sau khi INSERT thành công; nếu ghi file lỗi thì transaction rollback.
      await mkdir(root, { recursive: true });
      await writeFile(path.join(root, key), buf, { flag: 'wx' });
      await writeAudit(c, { ...auditCtx(req), action: 'document.uploaded', entity: 'document', entityId: r.rows[0].id, after: { entity, entity_id: entityId, doc_kind: kind, filename, sha256, size: buf.length } });
      return r.rows[0];
    });
    return reply.status(201).send(doc);
  });

  app.get('/', {
    schema: { tags: ['document'], querystring: Type.Object({ entity: lit(ENTITIES), entity_id: Uuid }) },
  }, async (req) => {
    const p = me(req);
    const info = await checkEntity(db, p, req.query.entity, req.query.entity_id, false);
    const r = await db.query(
      `SELECT d.id, d.doc_kind, d.filename, d.mime_type, d.size_bytes, d.sha256, d.uploaded_at, u.full_name AS uploaded_by_name
         FROM documents d JOIN users u ON u.id = d.uploaded_by WHERE d.entity = $1 AND d.entity_id = $2 AND d.deleted_at IS NULL ORDER BY d.uploaded_at`,
      [req.query.entity, req.query.entity_id]);
    return { items: r.rows, can_download: info.canDownload };
  });

  app.get('/:id/download', { schema: { tags: ['document'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    const r = await db.query('SELECT * FROM documents WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
    if (!r.rowCount) throw notFound('Document');
    const d = r.rows[0];
    const info = await checkEntity(db, p, d.entity, d.entity_id, false);
    if (!info.canDownload) throw forbidden('You are not allowed to download this document', 'DOWNLOAD_NOT_ALLOWED');
    const buf = await readFile(path.join(root, d.storage_key));
    const sha = createHash('sha256').update(buf).digest('hex');
    if (sha !== d.sha256) {
      req.log.error({ documentId: d.id }, 'Document integrity check failed');
      throw badRequest('INTEGRITY_FAILED', 'Stored file does not match its recorded hash');
    }
    await withTx(db, (c) => writeAudit(c, { ...auditCtx(req), action: 'document.downloaded', entity: 'document', entityId: d.id, after: { entity: d.entity, entity_id: d.entity_id } }));
    reply.header('content-type', d.mime_type);
    reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(buf);
  });
};

export default routes;
