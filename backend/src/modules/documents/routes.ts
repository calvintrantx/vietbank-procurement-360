/**
 * Kho tài liệu tối thiểu: upload (multipart), liệt kê, tải về. File lưu ngoài DB, có SHA-256.
 * Quyền đọc/ghi theo hồ sơ cha (PR, TTMS, hợp đồng, thanh toán).
 * Quét mã độc khi upload (security.ts), watermark động cho PDF mật và PDF tải qua link, link chia sẻ có thời hạn.
 * Chưa có: OCR, watermark cho ảnh/Office.
 */
import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import type { FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import multipart from '@fastify/multipart';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { AppError, badRequest, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { scanUpload, watermarkPdf } from './security.js';
import { can, contractReadCond, contractScopeCond, prAccessCond, SqlParams, ttmsAccessCond, type Principal } from '../../core/rbac/policy.js';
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
    let scan;
    try { scan = await scanUpload(mime, buf, config.clamav ?? null); }
    catch (e) { req.log.error({ err: e }, 'Malware scanner unavailable'); throw new AppError(503, 'SCAN_UNAVAILABLE', 'Malware scanner is unavailable, upload refused'); }
    if (!scan.ok) {
      await withTx(db, async (c) => {
        await checkEntity(c, p, entity, entityId, true);
        await writeAudit(c, { ...auditCtx(req), action: 'document.upload_blocked', entity: 'document', entityId: null, after: { entity, entity_id: entityId, filename, reason: scan.reason, engine: scan.engine } });
      });
      throw unprocessable('MALWARE_DETECTED', `File rejected by malware scan: ${scan.reason}`);
    }
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const key = randomUUID();
    const doc = await withTx(db, async (c) => {
      const info = await checkEntity(c, p, entity, entityId, true);
      const r = await c.query(
        `INSERT INTO documents (entity, entity_id, doc_kind, filename, mime_type, size_bytes, sha256, storage_key, is_confidential, uploaded_by, scan_status, scan_engine, scanned_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'CLEAN',$11, now()) RETURNING id, entity, entity_id, doc_kind, filename, mime_type, size_bytes, sha256, uploaded_at, scan_status, scan_engine`,
        [entity, entityId, kind, filename, mime, buf.length, sha256, key, info.confidential, p.id, scan.engine]);
      // Ghi file sau khi INSERT thành công; nếu ghi file lỗi thì transaction rollback.
      await mkdir(root, { recursive: true });
      await writeFile(path.join(root, key), buf, { flag: 'wx' });
      await writeAudit(c, { ...auditCtx(req), action: 'document.uploaded', entity: 'document', entityId: r.rows[0].id, after: { entity, entity_id: entityId, doc_kind: kind, filename, sha256, size: buf.length, scan_engine: scan.engine } });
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
      `SELECT d.id, d.doc_kind, d.filename, d.mime_type, d.size_bytes, d.sha256, d.uploaded_at, d.scan_status, d.scan_engine, d.is_confidential, u.full_name AS uploaded_by_name
         FROM documents d JOIN users u ON u.id = d.uploaded_by WHERE d.entity = $1 AND d.entity_id = $2 AND d.deleted_at IS NULL ORDER BY d.uploaded_at`,
      [req.query.entity, req.query.entity_id]);
    return { items: r.rows, can_download: info.canDownload };
  });

  /**
   * Kho tài liệu tập trung (Menu 13, Phase MN-6, REQ-MN-037): liệt kê metadata tài liệu của mọi hồ sơ người xem được.
   * Điều kiện phạm vi lấy lại của từng module gốc (PR, TTMS, hợp đồng, thanh toán); không trả nội dung file.
   * Tải về vẫn qua `/documents/:id/download` (kiểm tra lại quyền hồ sơ cha, watermark).
   */
  app.get('/library', {
    schema: {
      tags: ['document'],
      querystring: Type.Object({
        q: Type.Optional(Type.String({ maxLength: 100 })), entity: Type.Optional(lit(ENTITIES)), doc_kind: Type.Optional(Type.String({ maxLength: 30 })),
        from: Type.Optional(Type.String({ format: 'date' })), to: Type.Optional(Type.String({ format: 'date' })),
        page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })), page_size: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    const q = req.query;
    const params = new SqlParams();
    const prCond = can(p, 'pr.read') ? prAccessCond(p, 'pr.read', 'pr', params) : 'FALSE';
    const ttCond = can(p, 'ttms.read') ? ttmsAccessCond(p, 'ttms.read', 't', params) : 'FALSE';
    const ctCond = can(p, 'contract.read') ? contractReadCond(p, 'ct', params) : 'FALSE';
    // Chứng từ thanh toán: cần xem thanh toán VÀ xem giá hợp đồng theo vai trò (cùng điều kiện với /documents?entity=payment).
    const payCond = can(p, 'contract.read') && can(p, 'payment.read')
      ? `(${contractReadCond(p, 'pc', params)} AND ${contractScopeCond(p, 'payment.read', 'pc', params)} AND ${contractScopeCond(p, 'contract.view_value', 'pc', params)})` : 'FALSE';
    const where = ['d.deleted_at IS NULL', `(
      (d.entity = 'pr' AND EXISTS (SELECT 1 FROM purchase_requests pr WHERE pr.id = d.entity_id AND pr.deleted_at IS NULL AND ${prCond}))
      OR (d.entity = 'ttms' AND EXISTS (SELECT 1 FROM ttms t WHERE t.id = d.entity_id AND ${ttCond}))
      OR (d.entity = 'contract' AND EXISTS (SELECT 1 FROM contracts ct WHERE ct.id = d.entity_id AND ct.deleted_at IS NULL AND ${ctCond}))
      OR (d.entity = 'payment' AND EXISTS (SELECT 1 FROM payments x JOIN payment_milestones m ON m.id = x.milestone_id JOIN contracts pc ON pc.id = m.contract_id
                                            WHERE x.id = d.entity_id AND pc.deleted_at IS NULL AND ${payCond})))`];
    if (q.entity) where.push(`d.entity = ${params.add(q.entity)}`);
    if (q.doc_kind) where.push(`d.doc_kind = ${params.add(q.doc_kind)}`);
    if (q.from) where.push(`d.uploaded_at >= ${params.add(q.from)}::date`);
    if (q.to) where.push(`d.uploaded_at < ${params.add(q.to)}::date + 1`);
    const ref = `COALESCE(rpr.code, rt.code, rct.code, rpm.code)`;
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(d.filename ILIKE ${v} OR ${ref} ILIKE ${v} OR COALESCE(rpr.title, rt.title, rct.title, rpc.title) ILIKE ${v})`); }
    const size = q.page_size ?? 50;
    const r = await db.query(
      `SELECT d.id, d.entity, d.entity_id, d.doc_kind, d.filename, d.mime_type, d.size_bytes, d.uploaded_at, d.scan_status, d.is_confidential,
              u.full_name AS uploaded_by_name, ${ref} AS ref_code, COALESCE(rpr.title, rt.title, rct.title, rpc.title) AS ref_title,
              CASE WHEN d.entity = 'payment' THEN rpc.id END AS contract_id, COUNT(*) OVER() AS total_count
         FROM documents d JOIN users u ON u.id = d.uploaded_by
         LEFT JOIN purchase_requests rpr ON d.entity = 'pr' AND rpr.id = d.entity_id
         LEFT JOIN ttms rt ON d.entity = 'ttms' AND rt.id = d.entity_id
         LEFT JOIN contracts rct ON d.entity = 'contract' AND rct.id = d.entity_id
         LEFT JOIN payments rpm ON d.entity = 'payment' AND rpm.id = d.entity_id
         LEFT JOIN payment_milestones rms ON rms.id = rpm.milestone_id
         LEFT JOIN contracts rpc ON rpc.id = rms.contract_id
        WHERE ${where.join(' AND ')}
        ORDER BY d.uploaded_at DESC LIMIT ${params.add(size)} OFFSET ${params.add(((q.page ?? 1) - 1) * size)}`, params.values);
    const kinds = Object.fromEntries(ENTITIES.map((e) => [e, KINDS[e]]));
    return { items: r.rows.map(({ total_count, ...x }: any) => x), total: Number(r.rows[0]?.total_count ?? 0), kinds };
  });

  /** Đọc tài liệu sau khi kiểm tra lại quyền tải trên hồ sơ cha (ngoài phạm vi: 404) và đối chiếu hash đã lưu. */
  async function readChecked(req: FastifyRequest<{ Params: { id: string } }>) {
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
    return { p, d, buf };
  }
  const stamp = () => `${new Date().toISOString().slice(0, 16).replace('T', ' ')}Z`;

  app.get('/:id/download', { schema: { tags: ['document'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const { p, d, buf } = await readChecked(req);
    // PDF mật: luôn đóng dấu người tải + thời điểm. Không đóng dấu được thì không trả file (fail closed).
    let out: Buffer = buf; let watermarked = false;
    if (d.is_confidential && d.mime_type === 'application/pdf') {
      try { out = await watermarkPdf(buf, `CONFIDENTIAL - ${p.username} - ${stamp()} - ${String(d.id).slice(0, 8)}`); watermarked = true; }
      catch (e) { req.log.error({ err: e, documentId: d.id }, 'Watermark failed'); throw unprocessable('WATERMARK_FAILED', 'Cannot apply watermark to this confidential PDF'); }
    }
    await withTx(db, (c) => writeAudit(c, { ...auditCtx(req), action: 'document.downloaded', entity: 'document', entityId: d.id, after: { entity: d.entity, entity_id: d.entity_id, watermarked } }));
    reply.header('content-type', d.mime_type);
    reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', 'no-store');
    return reply.send(out);
  });

  /**
   * Xem trước PDF (AT-MN-22, vd. hợp đồng đã ký) mà không lưu file: cùng quyền với tải về, chỉ PDF,
   * LUÔN đóng dấu người xem + thời điểm (mọi tài liệu, không riêng tài liệu mật), không cho cache, ghi nhật ký riêng.
   * Không đóng dấu được thì không trả nội dung (fail closed).
   */
  app.get('/:id/preview', { schema: { tags: ['document'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const { p, d, buf } = await readChecked(req);
    if (d.mime_type !== 'application/pdf') throw unprocessable('PREVIEW_PDF_ONLY', 'Only PDF documents can be previewed; download the file instead');
    let out: Buffer;
    try { out = await watermarkPdf(buf, `${d.is_confidential ? 'CONFIDENTIAL - ' : ''}XEM TRUOC - ${p.username} - ${stamp()} - ${String(d.id).slice(0, 8)}`); }
    catch (e) { req.log.error({ err: e, documentId: d.id }, 'Watermark failed'); throw unprocessable('WATERMARK_FAILED', 'Cannot apply watermark to this PDF'); }
    await withTx(db, (c) => writeAudit(c, { ...auditCtx(req), action: 'document.previewed', entity: 'document', entityId: d.id, after: { entity: d.entity, entity_id: d.entity_id, watermarked: true } }));
    reply.header('content-type', 'application/pdf');
    reply.header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', 'no-store');
    return reply.send(out);
  });

  // ---------- Link chia sẻ có thời hạn (chỉ PDF, luôn đóng dấu) ----------
  async function docForShare(c: DbClient, p: Principal, id: string) {
    const r = await c.query('SELECT * FROM documents WHERE id = $1 AND deleted_at IS NULL', [id]);
    if (!r.rowCount) throw notFound('Document');
    const d = r.rows[0];
    const info = await checkEntity(c, p, d.entity, d.entity_id, true);
    if (!info.canDownload) throw forbidden('You are not allowed to share this document', 'DOWNLOAD_NOT_ALLOWED');
    return d;
  }

  app.post('/:id/share-links', {
    schema: { tags: ['document'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ ttl_hours: Type.Optional(Type.Integer({ minimum: 1, maximum: 168 })), max_downloads: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })), note: Type.Optional(Type.String({ maxLength: 200 })) }) },
  }, async (req, reply) => {
    const p = me(req);
    const ttl = req.body.ttl_hours ?? 24; const max = req.body.max_downloads ?? 3;
    const token = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(token).digest('hex');
    const link = await withTx(db, async (c) => {
      const d = await docForShare(c, p, req.params.id);
      if (d.mime_type !== 'application/pdf') throw unprocessable('SHARE_TYPE_NOT_SUPPORTED', 'Only PDF documents can be shared by link (watermark required)');
      const r = await c.query(
        `INSERT INTO document_share_links (document_id, token_hash, expires_at, max_downloads, note, created_by)
         VALUES ($1,$2, now() + make_interval(hours => $3), $4, $5, $6) RETURNING id, expires_at, max_downloads`,
        [d.id, hash, ttl, max, req.body.note ?? null, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'document.share_link_created', entity: 'document', entityId: d.id, after: { link_id: r.rows[0].id, expires_at: r.rows[0].expires_at, max_downloads: max } });
      return r.rows[0];
    });
    // Token chỉ trả một lần; DB chỉ lưu hash.
    return reply.status(201).send({ ...link, token, path: `/api/v1/shared-documents/${token}` });
  });

  app.get('/:id/share-links', { schema: { tags: ['document'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    const d = await docForShare(db, p, req.params.id);
    const r = await db.query(
      `SELECT l.id, l.expires_at, l.max_downloads, l.download_count, l.note, l.created_at, l.revoked_at, u.full_name AS created_by_name,
              (l.revoked_at IS NULL AND l.expires_at > now() AND l.download_count < l.max_downloads) AS active
         FROM document_share_links l JOIN users u ON u.id = l.created_by WHERE l.document_id = $1 ORDER BY l.created_at DESC`, [d.id]);
    return { items: r.rows };
  });

  app.delete('/:id/share-links/:linkId', { schema: { tags: ['document'], params: Type.Object({ id: Uuid, linkId: Uuid }) } }, async (req) => {
    const p = me(req);
    return withTx(db, async (c) => {
      const d = await docForShare(c, p, req.params.id);
      const r = await c.query('UPDATE document_share_links SET revoked_at = now(), revoked_by = $3 WHERE id = $1 AND document_id = $2 AND revoked_at IS NULL RETURNING id', [req.params.linkId, d.id, p.id]);
      if (!r.rowCount) throw notFound('Share link');
      await writeAudit(c, { ...auditCtx(req), action: 'document.share_link_revoked', entity: 'document', entityId: d.id, after: { link_id: req.params.linkId } });
      return { ok: true };
    });
  });
};

/** Route công khai (không đăng nhập): chỉ có token hợp lệ, chưa hết hạn/chưa thu hồi/chưa hết lượt mới tải được. */
export const sharedRoutes: FastifyPluginAsync = async (app) => {
  const { db, config } = app as any;
  const root = path.resolve(config.documentStorageDir);
  app.get('/:token', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { tags: ['document'], params: Type.Object({ token: Type.String({ minLength: 20, maxLength: 100, pattern: '^[A-Za-z0-9_-]+$' }) }) },
  }, async (req, reply) => {
    const hash = createHash('sha256').update(req.params.token).digest('hex');
    const out = await withTx(db, async (c) => {
      const u = await c.query(
        `UPDATE document_share_links l SET download_count = download_count + 1
           FROM documents d
          WHERE l.token_hash = $1 AND d.id = l.document_id AND d.deleted_at IS NULL
            AND l.revoked_at IS NULL AND l.expires_at > now() AND l.download_count < l.max_downloads
        RETURNING l.id AS link_id, l.download_count, l.max_downloads, d.id, d.storage_key, d.sha256, d.filename, d.mime_type`, [hash]);
      if (!u.rowCount) throw notFound('Share link');
      const d = u.rows[0];
      const buf = await readFile(path.join(root, d.storage_key));
      if (createHash('sha256').update(buf).digest('hex') !== d.sha256) throw badRequest('INTEGRITY_FAILED', 'Stored file does not match its recorded hash');
      let marked: Buffer;
      try { marked = await watermarkPdf(buf, `SHARED LINK - ${req.ip} - ${new Date().toISOString().slice(0, 16).replace('T', ' ')}Z - ${String(d.id).slice(0, 8)}`); }
      catch { throw unprocessable('WATERMARK_FAILED', 'Cannot apply watermark to this PDF'); }
      await writeAudit(c, { ...auditCtx(req), action: 'document.downloaded_via_link', entity: 'document', entityId: d.id, after: { link_id: d.link_id, download_count: d.download_count, max_downloads: d.max_downloads } });
      return { marked, d };
    });
    reply.header('content-type', 'application/pdf');
    reply.header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(out.d.filename)}`);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', 'no-store');
    return reply.send(out.marked);
  });
};

export default routes;
