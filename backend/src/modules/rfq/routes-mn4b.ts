import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import multipart from '@fastify/multipart';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { AppError, badRequest, conflict, notFound, unprocessable } from '../../core/errors.js';
import { requirePerm, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { lit, Uuid } from '../../core/schemas.js';
import { withTx, type DbClient } from '../../db/pool.js';
import { detectMime } from '../documents/routes.js';
import { scanUpload } from '../documents/security.js';
import { activePayload } from '../config/service.js';
import { validateDocumentTemplate, type TemplatePayload, type TemplateScope } from '../config/documents.js';
import { loadTtms } from '../ttms/service.js';
import { rfqAccessCond } from './access.js';
import { cents, comparison, loadRfq, recordInitialQuote, recordRevision } from './routes.js';
import { buildQuoteTemplate, parseQuoteFile, type TemplateItem } from './quote-excel.js';
import { DEFAULT_TEMPLATES, fmtAmount, fmtDateVi, renderTemplatePdf, todayVi, type DocTable } from './document-pdf.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const asciiName = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
const fromCents = (v: bigint) => { const neg = v < 0n; const a = neg ? -v : v; return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`; };

/** Mẫu văn bản: theo mã chỉ định (phải đúng phạm vi), nếu không thì mẫu đang hiệu lực của phạm vi, cuối cùng là mẫu mặc định. */
async function resolveTemplate(c: DbClient, scope: TemplateScope, code?: string): Promise<{ tpl: TemplatePayload; source: string }> {
  const a = code ? await activePayload(c, 'DOCUMENT_TEMPLATE', { code }) : await activePayload(c, 'DOCUMENT_TEMPLATE', { entity: scope });
  if (!a) {
    if (code) throw notFound('Document template');
    return { tpl: DEFAULT_TEMPLATES[scope], source: 'DEFAULT' };
  }
  const pl = a.payload as TemplatePayload;
  if (pl?.scope !== scope) throw notFound('Document template');
  // Kiểm tra lại trước khi in (phòng dữ liệu cũ / sửa tay): placeholder ngoài danh sách trắng thì từ chối.
  if (!validateDocumentTemplate(pl).valid) throw unprocessable('TEMPLATE_INVALID', `Template ${a.code} v${a.version_no} is not valid for ${scope}`);
  return { tpl: pl, source: `${a.code} v${a.version_no}` };
}

async function templateItems(c: DbClient, rfqId: string): Promise<(TemplateItem & { specification: string | null })[]> {
  return (await c.query(
    'SELECT id, line_no, description, uom, quantity, sku, brand, model, specification FROM rfq_items WHERE rfq_id = $1 ORDER BY line_no', [rfqId])).rows;
}

/** Lịch sử đơn giá trúng thầu (báo giá hiện hành của NCC trúng trên RFx đã chọn NCC), trong phạm vi xem RFx. */
function historySql(p: Principal, params: SqlParams) {
  return `SELECT r.id AS rfq_id, r.code AS rfq_code, r.title AS rfq_title, r.currency, r.awarded_at, v.code AS vendor_code, v.name AS vendor_name,
                 i.description, i.uom, i.sku, i.brand, i.model, i.quantity, ql.unit_price
            FROM rfqs r JOIN rfq_items i ON i.rfq_id = r.id
            JOIN rfq_quotes q ON q.rfq_id = r.id AND q.vendor_id = r.awarded_vendor_id AND q.is_current
            JOIN rfq_quote_lines ql ON ql.quote_id = q.id AND ql.rfq_item_id = i.id
            JOIN vendors v ON v.id = r.awarded_vendor_id
           WHERE r.status = 'AWARDED' AND ${rfqAccessCond(p, 'r', params)}`;
}

/**
 * Phase MN-4b (REQ-MN-019, 020, 021 benchmark, 028): mẫu báo giá Excel + nhập file NCC, thư mời RFx / TTMS (PDF theo mẫu Studio),
 * Price Benchmark (đơn giá trúng thầu lịch sử). Đăng ký không prefix vì phục vụ cả /rfqs và /ttms.
 */
const mn4bRoutes: FastifyPluginAsync = async (app) => {
  const { db, config } = app as any;
  const maxMb = Math.min(config.maxUploadMb ?? 10, 10);
  await app.register(multipart, { limits: { fileSize: maxMb * 1024 * 1024, files: 1, fields: 5 } });
  app.addHook('onRequest', app.authenticate);

  /** Mẫu báo giá Excel gửi NCC: chỉ hạng mục, số lượng, quy cách; không có ngân sách / benchmark / giá NCC khác. */
  app.get('/rfqs/:id/quote-template', {
    schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }), querystring: Type.Object({ lang: Type.Optional(lit(['vi', 'en'] as const)) }) },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    const rfq = await loadRfq(db, p, req.params.id);
    if (rfq.kind === 'RFI') throw unprocessable('RFI_NO_QUOTE', 'An RFI does not collect priced quotes');
    if (rfq.status === 'CANCELLED') throw conflict('RFQ_CANCELLED', 'The RFx is cancelled');
    const buf = buildQuoteTemplate(rfq, await templateItems(db, rfq.id), req.query.lang ?? 'vi');
    reply.header('content-type', XLSX_MIME);
    reply.header('content-disposition', `attachment; filename="Quote_${asciiName(rfq.code)}.xlsx"`);
    return reply.send(buf);
  });

  /**
   * Nhập báo giá NCC từ file Excel theo mẫu. Không có NCC báo giá: phiên bản INITIAL; đã có: REVISED (đang phát hành)
   * hoặc NEGOTIATED (đã đóng). `dry_run=true` chỉ kiểm tra và trả bản xem trước, không ghi.
   */
  app.post('/rfqs/:id/quotes/import', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }), consumes: ['multipart/form-data'] } }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    const part = await req.file();
    if (!part) throw badRequest('FILE_REQUIRED', 'A file is required');
    const field = (k: string) => { const f = (part.fields as any)[k]; return f && 'value' in f ? String(f.value) : undefined; };
    const dryRun = field('dry_run') === 'true';
    const kindIn = field('revision_kind');
    if (kindIn !== undefined && kindIn !== 'REVISED' && kindIn !== 'NEGOTIATED') throw badRequest('INVALID_REVISION_KIND', 'revision_kind must be REVISED or NEGOTIATED');
    const buf = await part.toBuffer();
    if (part.file.truncated) throw badRequest('FILE_TOO_LARGE', `Max ${maxMb} MB`);
    if (!buf.length) throw badRequest('FILE_EMPTY', 'File is empty');
    const fileName = path.basename(part.filename).replace(/[\u0000-\u001f]/g, '').slice(0, 255) || 'quote.xlsx';
    if (detectMime(fileName, buf) !== XLSX_MIME) throw badRequest('FILE_TYPE_NOT_ALLOWED', 'Only .xlsx files are accepted');
    let scan;
    try { scan = await scanUpload(XLSX_MIME, buf, config.clamav ?? null); }
    catch (e) { req.log.error({ err: e }, 'Malware scanner unavailable'); throw new AppError(503, 'SCAN_UNAVAILABLE', 'Malware scanner is unavailable, upload refused'); }
    if (!scan.ok) throw unprocessable('MALWARE_DETECTED', `File rejected by malware scan: ${scan.reason}`);
    const sha256 = createHash('sha256').update(buf).digest('hex');

    const result = await withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.kind === 'RFI') throw unprocessable('RFI_NO_QUOTE', 'An RFI does not collect priced quotes');
      if (rfq.status !== 'ISSUED' && rfq.status !== 'CLOSED') throw conflict('RFQ_NOT_ISSUED', 'Quotes can only be imported while the RFx is issued or closed (negotiation)');
      const items = await templateItems(c, rfq.id);
      const parsed = parseQuoteFile(buf, rfq.code, items);
      if (!parsed.ok) throw unprocessable('QUOTE_FILE_INVALID', `The file has ${parsed.issues.length} error(s)`, { issues: parsed.issues });
      const v = await c.query('SELECT id, code, name, status FROM vendors WHERE upper(code) = upper($1)', [parsed.quote.vendor_code]);
      if (!v.rowCount) throw unprocessable('QUOTE_FILE_INVALID', 'Unknown vendor code', { issues: [{ cell: 'C5', code: 'UNKNOWN_VENDOR', message: `Vendor ${parsed.quote.vendor_code} not found` }] });
      const vendor = v.rows[0];
      const dup = await c.query('SELECT 1 FROM rfq_quotes WHERE rfq_id = $1 AND source_file_sha256 = $2', [rfq.id, sha256]);
      if (dup.rowCount) throw conflict('FILE_ALREADY_IMPORTED', 'This exact file was already imported on this RFx');
      const cur = await c.query('SELECT id FROM rfq_quotes WHERE rfq_id = $1 AND vendor_id = $2 AND is_current', [rfq.id, vendor.id]);
      const kind = cur.rowCount ? (kindIn ?? (rfq.status === 'ISSUED' ? 'REVISED' : 'NEGOTIATED')) as 'REVISED' | 'NEGOTIATED' : 'INITIAL';
      if (!cur.rowCount && kindIn) throw unprocessable('NO_CURRENT_QUOTE', `Vendor ${vendor.code} has no quote yet; the first import is the initial quote`);
      if (dryRun) {
        const inv = await c.query('SELECT 1 FROM rfq_invitations WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, vendor.id]);
        if (!inv.rowCount) throw unprocessable('VENDOR_NOT_INVITED', 'Only invited vendors can quote');
        if (kind === 'INITIAL' && rfq.status !== 'ISSUED') throw conflict('RFQ_NOT_ISSUED', 'Initial quotes can only be recorded while the RFQ is issued');
        let sum = 0n;
        const lines = items.map((it) => {
          const price = parsed.quote.input.lines.find((l) => l.rfq_item_id === it.id)!.unit_price;
          // Thành tiền = làm tròn 2 số lẻ của SL (3 lẻ) x đơn giá (2 lẻ), tính bằng BigInt như SQL ROUND(quantity * price, 2).
          const [qi, qf = ''] = it.quantity.split('.');
          const div = 10n ** BigInt(qf.length);
          const amount = (BigInt(qi + qf) * cents(price) + div / 2n) / div;
          sum += amount;
          return { line_no: it.line_no, description: it.description, quantity: it.quantity, unit_price: price, amount: fromCents(amount) };
        });
        return { dry_run: true, vendor: { id: vendor.id, code: vendor.code, name: vendor.name }, kind, amount_before_vat: fromCents(sum), meta: { ...parsed.quote.input, lines: undefined }, lines };
      }
      const source = { kind: 'EXCEL' as const, file_name: fileName, sha256 };
      const qid = kind === 'INITIAL'
        ? await recordInitialQuote(c, rfq, vendor.id, parsed.quote.input, p.id, auditCtx(req), source)
        : await recordRevision(c, rfq, cur.rows[0].id, kind, parsed.quote.input, p.id, auditCtx(req), source);
      return { dry_run: false, quote_id: qid, kind, vendor: { id: vendor.id, code: vendor.code, name: vendor.name } };
    });
    if (result.dry_run) return result;
    return reply.status(201).send({ ...result, comparison: await comparison(db, req.params.id) });
  });

  /** Mẫu văn bản đang hiệu lực theo phạm vi (cho ô chọn mẫu khi in). */
  app.get('/rfqs/document-templates', {
    schema: { tags: ['rfq'], querystring: Type.Object({ scope: lit(['RFX_INVITATION', 'TTMS'] as const) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, req.query.scope === 'TTMS' ? 'ttms.read' : 'rfq.read');
    const its = (await db.query(`SELECT code, name FROM config_items WHERE kind = 'DOCUMENT_TEMPLATE' AND entity = $1 AND is_active ORDER BY code`, [req.query.scope])).rows;
    const items = [];
    for (const it of its) {
      const a = await activePayload(db, 'DOCUMENT_TEMPLATE', { code: it.code });
      if (a) items.push({ code: it.code, name: it.name, version_no: a.version_no });
    }
    return { items, default_available: true };
  });

  /** Thư mời báo giá (PDF) cho một NCC đã được mời. Không chứa ngân sách, benchmark hay thông tin NCC khác. */
  app.get('/rfqs/:id/invitation-document', {
    schema: {
      tags: ['rfq'], params: Type.Object({ id: Uuid }),
      querystring: Type.Object({ vendor_id: Uuid, template_code: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })) }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    const out = await withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id);
      if (rfq.status === 'CANCELLED') throw conflict('RFQ_CANCELLED', 'The RFx is cancelled');
      const v = await c.query(
        `SELECT v.id, v.code, v.name, v.contact_name FROM rfq_invitations i JOIN vendors v ON v.id = i.vendor_id WHERE i.rfq_id = $1 AND i.vendor_id = $2`, [rfq.id, req.query.vendor_id]);
      if (!v.rowCount) throw unprocessable('VENDOR_NOT_INVITED', 'The vendor is not invited to this RFx');
      const vendor = v.rows[0];
      const { tpl, source } = await resolveTemplate(c, 'RFX_INVITATION', req.query.template_code);
      const items = await templateItems(c, rfq.id);
      const table: DocTable = {
        headers: ['STT', 'Hạng mục', 'ĐVT', 'Số lượng', 'SKU / Hãng / Model', 'Yêu cầu kỹ thuật'],
        widths: [5, 30, 8, 9, 18, 30], align: ['right', 'left', 'left', 'right', 'left', 'left'],
        rows: items.map((it) => [String(it.line_no), it.description, it.uom, fmtAmount(it.quantity), [it.sku, it.brand, it.model].filter(Boolean).join(' / '), it.specification ?? '']),
      };
      const values = {
        'rfx.code': rfq.code, 'rfx.kind': rfq.kind, 'rfx.title': rfq.title, 'rfx.description': rfq.description ?? '',
        'rfx.due_date': fmtDateVi(rfq.due_date), 'rfx.clarification_deadline': fmtDateVi(rfq.clarification_deadline), 'rfx.currency': rfq.currency,
        'vendor.code': vendor.code, 'vendor.name': vendor.name, 'vendor.contact_name': vendor.contact_name ?? '', 'issuer.name': p.fullName, today: todayVi(),
      };
      const pdf = await renderTemplatePdf(tpl, values, table, { title: `Thư mời ${rfq.code} - ${vendor.code}`, printedBy: p.fullName, source });
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.invitation_document_generated', entity: 'rfq', entityId: rfq.id, after: { vendor_id: vendor.id, template: source } });
      return { pdf, name: `Invitation_${asciiName(rfq.code)}_${asciiName(vendor.code)}.pdf` };
    });
    reply.header('content-type', 'application/pdf');
    reply.header('content-disposition', `attachment; filename="${out.name}"`);
    return reply.send(out.pdf);
  });

  /** Tờ trình mua sắm (PDF) theo mẫu TTMS đang hiệu lực hoặc mẫu chỉ định. */
  app.get('/ttms/:id/document', {
    schema: { tags: ['ttms'], params: Type.Object({ id: Uuid }), querystring: Type.Object({ template_code: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })) }) },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'ttms.read');
    const out = await withTx(db, async (c) => {
      const t = await loadTtms(c, p, req.params.id);
      const { tpl, source } = await resolveTemplate(c, 'TTMS', req.query.template_code);
      const lines = (await c.query(
        `SELECT pr.code AS pr_code, li.line_no, li.item_name, li.uom, v.code AS vendor_code, tl.quantity, tl.unit_price, tl.currency, tl.total_amount, tl.total_vnd
           FROM ttms_lines tl JOIN pr_line_items li ON li.id = tl.pr_line_id JOIN purchase_requests pr ON pr.id = li.pr_id
           LEFT JOIN vendors v ON v.id = tl.vendor_id WHERE tl.ttms_id = $1 ORDER BY pr.code, li.line_no, v.code`, [t.id])).rows;
      const table: DocTable = {
        headers: ['PR', 'Hạng mục', 'NCC', 'Số lượng', 'Đơn giá', 'Thành tiền (gồm VAT)', 'Quy đổi VND'],
        widths: [12, 28, 10, 9, 13, 14, 14], align: ['left', 'left', 'left', 'right', 'right', 'right', 'right'],
        rows: lines.map((l) => [`${l.pr_code}/${l.line_no}`, l.item_name, l.vendor_code ?? '', `${fmtAmount(l.quantity)} ${l.uom ?? ''}`.trim(),
          `${fmtAmount(l.unit_price)} ${l.currency}`, `${fmtAmount(l.total_amount)} ${l.currency}`, fmtAmount(l.total_vnd)]),
      };
      const values = {
        'ttms.code': t.code, 'ttms.title': t.title, 'ttms.description': t.description ?? '', 'ttms.status': t.status,
        'ttms.total_vnd': `${fmtAmount(t.total_vnd)} VND`, 'ttms.prepared_by': t.prepared_by_name, 'ttms.doc_version': String(t.doc_version ?? ''),
        'issuer.name': p.fullName, today: todayVi(),
      };
      const pdf = await renderTemplatePdf(tpl, values, table, { title: `TTMS ${t.code}`, printedBy: p.fullName, source });
      await writeAudit(c, { ...auditCtx(req), action: 'ttms.document_generated', entity: 'ttms', entityId: t.id, after: { template: source, doc_version: t.doc_version } });
      return { pdf, name: `TTMS_${asciiName(t.code)}.pdf` };
    });
    reply.header('content-type', 'application/pdf');
    reply.header('content-disposition', `attachment; filename="${out.name}"`);
    return reply.send(out.pdf);
  });

  /** Price Benchmark: tra cứu đơn giá trúng thầu lịch sử theo từ khoá (mô tả / SKU / hãng / model) hoặc SKU chính xác. */
  app.get('/rfqs/benchmark', {
    schema: {
      tags: ['rfq'],
      querystring: Type.Object({ q: Type.Optional(Type.String({ minLength: 2, maxLength: 100 })), sku: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })) }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const { q, sku } = req.query;
    if (!q && !sku) throw badRequest('QUERY_REQUIRED', 'Enter a keyword (2+ characters) or a SKU');
    const params = new SqlParams();
    const conds: string[] = [];
    if (q) {
      const like = params.add(`%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`);
      conds.push(`(h.description ILIKE ${like} OR h.sku ILIKE ${like} OR h.brand ILIKE ${like} OR h.model ILIKE ${like})`);
    }
    if (sku) conds.push(`lower(h.sku) = lower(${params.add(sku)})`);
    const base = `WITH h AS (${historySql(p, params)}) SELECT * FROM h WHERE ${conds.join(' AND ')}`;
    const [rows, stats] = await Promise.all([
      db.query(`${base} ORDER BY awarded_at DESC, rfq_code LIMIT 200`, params.values),
      db.query(`SELECT currency, uom, count(*)::int AS n, min(unit_price) AS min_price, max(unit_price) AS max_price, ROUND(avg(unit_price), 2) AS avg_price,
                       (array_agg(unit_price ORDER BY awarded_at DESC))[1] AS latest_price, max(awarded_at) AS latest_at
                  FROM (${base}) s GROUP BY currency, uom ORDER BY n DESC`, params.values),
    ]);
    return { items: rows.rows, stats: stats.rows, basis: 'AWARDED_CURRENT_QUOTE', note: 'Đơn giá chưa VAT của NCC trúng thầu, trong phạm vi RFx bạn được xem.' };
  });

  /**
   * Benchmark cho từng hạng mục của một RFx: khớp theo SKU (nếu hạng mục có SKU) hoặc mô tả trùng khớp (không phân biệt hoa thường),
   * loại trừ chính RFx này. `estimated_total` chỉ có khi mọi hạng mục có lịch sử cùng tiền tệ và ĐVT với RFx.
   */
  app.get('/rfqs/:id/benchmark', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const rfq = await loadRfq(db, p, req.params.id);
    const params = new SqlParams();
    const idP = params.add(rfq.id);
    const curP = params.add(rfq.currency);
    const r = await db.query(
      `WITH h AS (${historySql(p, params)})
       SELECT cur.id AS item_id, cur.line_no, cur.description, cur.uom, cur.quantity, cur.sku,
              count(h.rfq_id)::int AS n, min(h.unit_price) AS min_price, max(h.unit_price) AS max_price, ROUND(avg(h.unit_price), 2) AS avg_price,
              (array_agg(h.unit_price ORDER BY h.awarded_at DESC))[1] AS latest_price,
              (array_agg(h.rfq_code ORDER BY h.awarded_at DESC))[1] AS latest_rfq_code,
              CASE WHEN count(h.rfq_id) > 0 THEN ROUND(cur.quantity * ROUND(avg(h.unit_price), 2), 2) END AS est_amount
         FROM rfq_items cur
         LEFT JOIN h ON h.rfq_id <> cur.rfq_id AND h.currency = ${curP} AND lower(h.uom) = lower(cur.uom)
               AND (CASE WHEN COALESCE(cur.sku, '') <> '' THEN lower(h.sku) = lower(cur.sku) ELSE lower(h.description) = lower(cur.description) END)
        WHERE cur.rfq_id = ${idP}
        GROUP BY cur.id, cur.line_no, cur.description, cur.uom, cur.quantity, cur.sku ORDER BY cur.line_no`, params.values);
    const rows = r.rows as Record<string, any>[];
    const complete = rows.length > 0 && rows.every((x) => x.n > 0);
    const est = complete ? fromCents(rows.reduce((s: bigint, x) => s + cents(String(x.est_amount)), 0n)) : null;
    return {
      rfq_id: rfq.id, currency: rfq.currency, benchmark_amount: rfq.benchmark_amount, benchmark_source: rfq.benchmark_source,
      items: rows, estimated_total: est, coverage: { items: rows.length, with_history: rows.filter((x) => x.n > 0).length },
      note: 'Ước tính = Σ số lượng x đơn giá trúng thầu bình quân (chưa VAT), chỉ khớp cùng tiền tệ và ĐVT. Người lập RFx tự quyết định nhập làm giá benchmark.',
    };
  });
};

export default mn4bRoutes;
