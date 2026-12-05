import PDFDocument from 'pdfkit';
import { join } from 'node:path';
import { fontDir, fmtDateTime } from '../pr/approval-sheet.js';
import { fillTemplate, type TemplatePayload } from '../config/documents.js';

/**
 * Sinh PDF từ mẫu văn bản (DOCUMENT_TEMPLATE) đã publish hoặc mẫu mặc định (REQ-MN-026, 028, Phase MN-4b).
 * Nội dung chỉ là văn bản thuần sau khi thay placeholder theo danh sách trắng; không chạy mã, không HTML.
 */

export interface DocTable { headers: string[]; widths: number[]; align?: ('left' | 'right')[]; rows: string[][] }

/** Mẫu mặc định khi chưa có mẫu được publish trong Administration Studio. */
export const DEFAULT_TEMPLATES: Record<'RFX_INVITATION' | 'TTMS', TemplatePayload> = {
  RFX_INVITATION: {
    scope: 'RFX_INVITATION',
    title: 'THƯ MỜI BÁO GIÁ {{rfx.code}}',
    sections: [
      { body: 'Kính gửi: {{vendor.name}} ({{vendor.code}})\nNgười liên hệ: {{vendor.contact_name}}' },
      { body: 'Ngân hàng TMCP Việt Nam Thương Tín (Vietbank) trân trọng mời Quý Công ty tham gia chào giá cho yêu cầu {{rfx.kind}} "{{rfx.title}}".' },
      { heading: 'Nội dung yêu cầu', body: '{{rfx.description}}' },
      { heading: 'Thời hạn', body: 'Hạn làm rõ: {{rfx.clarification_deadline}}\nHạn nộp báo giá: {{rfx.due_date}}\nĐồng tiền chào giá: {{rfx.currency}}' },
      { heading: 'Hướng dẫn', body: 'Vui lòng chào giá theo đúng mẫu báo giá Excel đính kèm (không thêm / xoá dòng hạng mục). Đơn giá chưa gồm VAT; ghi rõ thuế suất VAT, thời gian giao hàng, hiệu lực báo giá và điều khoản thanh toán.' },
    ],
    include_items_table: true,
    footer: 'Phòng Mua sắm Vietbank · Người phát hành: {{issuer.name}} · Ngày {{today}}',
  },
  TTMS: {
    scope: 'TTMS',
    title: 'TỜ TRÌNH MUA SẮM {{ttms.code}}',
    sections: [
      { body: 'Kính trình: Cấp có thẩm quyền phê duyệt' },
      { heading: 'Nội dung', body: '{{ttms.title}}\n{{ttms.description}}' },
      { heading: 'Giá trị đề xuất', body: 'Tổng giá trị (quy đổi VND): {{ttms.total_vnd}}\nTrạng thái: {{ttms.status}} · Phiên bản hồ sơ: {{ttms.doc_version}}' },
    ],
    include_items_table: true,
    footer: 'Người lập: {{ttms.prepared_by}} · In bởi {{issuer.name}} · Ngày {{today}}',
  },
};

export function fmtDateVi(v: unknown): string {
  if (!v) return '';
  const s = typeof v === 'string' ? v : new Date(v as Date).toISOString();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** Số tiền dạng chuỗi numeric › hiển thị kiểu Việt Nam (1.234.567,5). Không đổi sang float. */
export function fmtAmount(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  const s = String(v); const neg = s.startsWith('-'); const [i, f] = (neg ? s.slice(1) : s).split('.');
  const frac = f ? f.replace(/0+$/, '') : '';
  return `${neg ? '-' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}${frac ? ',' + frac : ''}`;
}

export function todayVi(): string {
  return fmtDateTime(new Date()).slice(0, 10);
}

export function renderTemplatePdf(tpl: TemplatePayload, values: Record<string, string | null | undefined>, table: DocTable | null, meta: { title: string; printedBy: string; source: string }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const dir = fontDir();
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: meta.title, Author: 'VIETBANK PROCUREMENT 360' } });
    const chunks: Buffer[] = [];
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont('R', join(dir, 'BeVietnamPro-Regular.ttf'));
    doc.registerFont('B', join(dir, 'BeVietnamPro-Bold.ttf'));
    doc.registerFont('S', join(dir, 'BeVietnamPro-SemiBold.ttf'));
    const W = doc.page.width - 80;
    const bottom = doc.page.height - 60;

    doc.font('R').fontSize(9).fillColor('#555').text('NGÂN HÀNG TMCP VIỆT NAM THƯƠNG TÍN · PHÒNG MUA SẮM', 40, 40, { width: W });
    doc.moveDown(0.8);
    doc.font('B').fontSize(14).fillColor('#000').text(fillTemplate(tpl.title, values), { align: 'center', width: W });
    doc.moveDown(0.8);
    for (const s of tpl.sections) {
      if (s.heading) { doc.font('S').fontSize(11).text(fillTemplate(s.heading, values), 40, doc.y, { width: W }); doc.moveDown(0.2); }
      doc.font('R').fontSize(10).text(fillTemplate(s.body, values), 40, doc.y, { width: W, align: 'justify' });
      doc.moveDown(0.6);
    }

    if (table && tpl.include_items_table) {
      const total = table.widths.reduce((a, b) => a + b, 0);
      const ws = table.widths.map((w) => (w / total) * W);
      const drawRow = (cells: string[], font: string, fill?: string) => {
        doc.font(font).fontSize(8.5);
        const h = Math.max(16, ...cells.map((c, i) => doc.heightOfString(c || '', { width: ws[i] - 6 }) + 6));
        if (doc.y + h > bottom) doc.addPage();
        const y = doc.y; let x = 40;
        if (fill) doc.save().rect(40, y, W, h).fill(fill).restore();
        cells.forEach((c, i) => {
          doc.rect(x, y, ws[i], h).strokeColor('#999').lineWidth(0.5).stroke();
          doc.fillColor('#000').text(c || '', x + 3, y + 3, { width: ws[i] - 6, align: table.align?.[i] ?? 'left' });
          x += ws[i];
        });
        doc.x = 40; doc.y = y + h;
      };
      drawRow(table.headers, 'S', '#eef2f7');
      for (const r of table.rows) drawRow(r, 'R');
      doc.moveDown(0.8);
    }

    if (tpl.footer) { doc.font('R').fontSize(9).fillColor('#000').text(fillTemplate(tpl.footer, values), 40, doc.y, { width: W }); doc.moveDown(0.6); }
    doc.font('R').fontSize(7.5).fillColor('#777').text(`Mẫu: ${meta.source} · In bởi ${meta.printedBy} lúc ${fmtDateTime(new Date())} · VIETBANK PROCUREMENT 360 · Designed by Calvin Tran`, 40, doc.y, { width: W });
    doc.end();
  });
}
