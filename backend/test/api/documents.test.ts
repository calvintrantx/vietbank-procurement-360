import PDFDocument from 'pdfkit';
import { PDFDocument as PdfLib } from 'pdf-lib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { builtinScan, watermarkPdf } from '../../src/modules/documents/security.js';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';

let ctx: Ctx;
let contractId: string;
beforeAll(async () => {
  ctx = await createCtx();
  const cat = (await ctx.pool.query('SELECT id FROM categories ORDER BY id LIMIT 1')).rows[0];
  const d = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const pr = await ctx.api('buyer1', 'POST', '/api/v1/prs', { title: 'PR kiểm thử tài liệu', pr_type: 'it', expense_type: 'CAPEX', category_id: cat.id, budget_amount: '100000000', currency: 'VND', deadline: d, pic_id: await ctx.userId('buyer1') });
  expect(pr.status, JSON.stringify(pr.body)).toBe(201);
  contractId = pr.body.id;
});
afterAll(async () => { await closeCtx(ctx); });

function makePdf(text = 'Hop dong thu nghiem'): Promise<Buffer> {
  return new Promise((resolve) => {
    const doc = new PDFDocument(); const chunks: Buffer[] = [];
    doc.on('data', (d: Buffer) => chunks.push(d)); doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.text(text); doc.addPage().text('Trang 2'); doc.end();
  });
}
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
const fields = () => ({ entity: 'pr', entity_id: contractId, doc_kind: 'SPEC' });

describe('Malware scan (built-in layer)', () => {
  it('flags EICAR, PDF launch actions and Office macros; passes clean files', () => {
    expect(builtinScan('application/pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), EICAR])).ok).toBe(false);
    expect(builtinScan('application/pdf', Buffer.from('%PDF-1.4\n<< /S /Launch /F (cmd.exe) >>')).ok).toBe(false);
    expect(builtinScan('application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from('PK..word/vbaProject.bin')).ok).toBe(false);
    expect(builtinScan('application/pdf', Buffer.from('%PDF-1.4\nbinh thuong')).ok).toBe(true);
  });
});

describe('Document upload scan', () => {
  it('rejects infected uploads with 422, writes an audit entry and stores nothing', async () => {
    const before = (await ctx.pool.query('SELECT count(*)::int AS n FROM documents')).rows[0].n;
    const r = await ctx.upload('buyer1', fields(), 'eicar.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), EICAR]));
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('MALWARE_DETECTED');
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM documents')).rows[0].n).toBe(before);
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'document.upload_blocked'`)).rows[0].n).toBeGreaterThan(0);
  });

  it('records the scan result for clean uploads', async () => {
    const r = await ctx.upload('buyer1', fields(), 'sach.pdf', await makePdf());
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ scan_status: 'CLEAN', scan_engine: 'builtin' });
  });
});

describe('Watermark', () => {
  it('stamps every page and leaves a loadable PDF', async () => {
    const src = await makePdf();
    const out = await watermarkPdf(src, 'CONFIDENTIAL - tran.van.a - 2026-11-28 10:00Z - abcd1234');
    expect(out.equals(src)).toBe(false);
    expect((await PdfLib.load(out)).getPageCount()).toBe(2);
  });

  it('confidential PDFs are watermarked on download, normal ones are served unchanged', async () => {
    const pdf = await makePdf();
    const normal = (await ctx.upload('buyer1', fields(), 'thuong.pdf', pdf)).body;
    const secret = (await ctx.upload('buyer1', fields(), 'mat.pdf', pdf)).body;
    await ctx.pool.query('UPDATE documents SET is_confidential = true WHERE id = $1', [secret.id]);
    const get = async (id: string) => ctx.app.inject({ method: 'GET', url: `/api/v1/documents/${id}/download`, headers: { authorization: `Bearer ${await ctx.token('manager')}` } });
    const n = await get(normal.id); const s = await get(secret.id);
    expect(n.statusCode).toBe(200); expect(n.rawPayload.equals(pdf)).toBe(true);
    expect(s.statusCode).toBe(200); expect(s.rawPayload.equals(pdf)).toBe(false);
    expect(s.headers['cache-control']).toBe('no-store');
    const audit = (await ctx.pool.query(`SELECT after_data FROM audit_logs WHERE action = 'document.downloaded' AND entity_id = $1`, [secret.id])).rows[0];
    expect(audit.after_data.watermarked).toBe(true);
  });
});

describe('Expiring share links', () => {
  it('needs write access and a PDF; token is shown once and only its hash is stored', async () => {
    const pdf = await makePdf();
    const d = (await ctx.upload('buyer1', fields(), 'chiase.pdf', pdf)).body;
        expect((await ctx.api('guest', 'POST', `/api/v1/documents/${d.id}/share-links`, {})).status).toBe(404);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('x')]);
    const img = (await ctx.upload('buyer1', { ...fields(), doc_kind: 'OTHER' }, 'a.png', png)).body;
    const bad = await ctx.api('buyer1', 'POST', `/api/v1/documents/${img.id}/share-links`, {});
    expect(bad.status).toBe(422); expect(bad.body.error.code).toBe('SHARE_TYPE_NOT_SUPPORTED');
    expect((await ctx.api('buyer1', 'POST', `/api/v1/documents/${d.id}/share-links`, { ttl_hours: 1000 })).status).toBe(400);
    const ok = await ctx.api('buyer1', 'POST', `/api/v1/documents/${d.id}/share-links`, { ttl_hours: 2, max_downloads: 2 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const stored = (await ctx.pool.query('SELECT token_hash FROM document_share_links WHERE id = $1', [ok.body.id])).rows[0];
    expect(stored.token_hash).not.toContain(ok.body.token);
    expect(JSON.stringify((await ctx.api('buyer1', 'GET', `/api/v1/documents/${d.id}/share-links`)).body)).not.toContain(ok.body.token);
  });

  it('serves a watermarked PDF without login, limited by count, expiry and revocation', async () => {
    const pdf = await makePdf();
    const d = (await ctx.upload('buyer1', fields(), 'link.pdf', pdf)).body;
    const mk = async (body: object) => (await ctx.api('buyer1', 'POST', `/api/v1/documents/${d.id}/share-links`, body)).body;
    const anon = (t: string) => ctx.app.inject({ method: 'GET', url: `/api/v1/shared-documents/${t}` });

    const a = await mk({ max_downloads: 2 });
    const r1 = await anon(a.token);
    expect(r1.statusCode).toBe(200);
    expect(r1.headers['content-type']).toBe('application/pdf');
    expect(r1.rawPayload.equals(pdf)).toBe(false);
    expect((await anon(a.token)).statusCode).toBe(200);
    expect((await anon(a.token)).statusCode).toBe(404); // hết lượt
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'document.downloaded_via_link' AND entity_id = $1`, [d.id])).rows[0].n).toBe(2);

    const b = await mk({});
    await ctx.pool.query(`UPDATE document_share_links SET expires_at = now() - interval '1 minute' WHERE id = $1`, [b.id]);
    expect((await anon(b.token)).statusCode).toBe(404); // hết hạn

    const c = await mk({});
    expect((await ctx.api('guest', 'DELETE', `/api/v1/documents/${d.id}/share-links/${c.id}`)).status).toBe(404);
    expect((await ctx.api('buyer1', 'DELETE', `/api/v1/documents/${d.id}/share-links/${c.id}`)).status).toBe(200);
    expect((await anon(c.token)).statusCode).toBe(404); // đã thu hồi
    expect((await anon('x'.repeat(43))).statusCode).toBe(404); // token sai
    expect((await anon('bad token!')).statusCode).toBe(400);
  });
});

describe('PDF preview in the app (AT-MN-22)', () => {
  const preview = async (user: string, id: string) =>
    ctx.app.inject({ method: 'GET', url: `/api/v1/documents/${id}/preview`, headers: { authorization: `Bearer ${await ctx.token(user)}` } });

  it('serves an inline, always-watermarked, uncached PDF with the same access rules as download, and audits it', async () => {
    const pdf = await makePdf('Hop dong da ky');
    const doc = (await ctx.upload('buyer1', fields(), 'hop-dong-da-ky.pdf', pdf)).body;
    const r = await preview('manager', doc.id);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(String(r.headers['content-disposition'])).toMatch(/^inline;/);
    expect(r.headers['cache-control']).toBe('no-store');
    // Tài liệu thường cũng được đóng dấu khi xem trước (khác với tải về), PDF vẫn đọc được đủ trang
    expect(r.rawPayload.equals(pdf)).toBe(false);
    expect((await PdfLib.load(r.rawPayload)).getPageCount()).toBe(2);
    const audit = (await ctx.pool.query(`SELECT actor_username, after_data FROM audit_logs WHERE action = 'document.previewed' AND entity_id = $1`, [doc.id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_username: 'manager', after_data: { watermarked: true, entity: 'pr' } });
    // Ngoài phạm vi hồ sơ cha: 404 (chống IDOR), không ghi nhật ký xem trước
    expect((await preview('guest', doc.id)).statusCode).toBe(404);
    expect((await preview('lead.gen', doc.id)).statusCode).toBe(404);
    const n = (await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'document.previewed' AND entity_id = $1`, [doc.id])).rows[0].n;
    expect(n).toBe(1);
  });

  it('previews PDF only and fails closed when the PDF cannot be stamped', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const img = await ctx.upload('buyer1', fields(), 'anh.png', png);
    expect(img.status, JSON.stringify(img.body)).toBe(201);
    const r = await preview('manager', img.body.id);
    expect(r.statusCode).toBe(422);
    expect(JSON.parse(r.body).error.code).toBe('PREVIEW_PDF_ONLY');
    // PDF hỏng (qua được kiểm tra định dạng nhưng pdf-lib không đọc được): không trả nội dung chưa đóng dấu
    const broken = await ctx.upload('buyer1', fields(), 'hong.pdf', Buffer.from('%PDF-1.4\nkhong phai pdf hop le'));
    expect(broken.status).toBe(201);
    const b = await preview('manager', broken.body.id);
    expect(b.statusCode).toBe(422);
    expect(JSON.parse(b.body).error.code).toBe('WATERMARK_FAILED');
  });
});
