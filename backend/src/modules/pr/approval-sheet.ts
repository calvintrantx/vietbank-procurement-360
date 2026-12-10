import PDFDocument from 'pdfkit';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DbClient } from '../../db/pool.js';
import type { Principal } from '../../core/rbac/policy.js';
import { loadPr, maskPr } from './service.js';

const here = dirname(fileURLToPath(import.meta.url));
/** Tìm thư mục font: src/modules/pr → ../../../assets/fonts (cả khi chạy từ src lẫn dist). */
export function fontDir(): string {
  for (const rel of ['../../../assets/fonts', '../../../../assets/fonts', '../../assets/fonts']) {
    const d = join(here, rel);
    if (existsSync(join(d, 'BeVietnamPro-Regular.ttf'))) return d;
  }
  throw new Error('Không tìm thấy font BeVietnamPro cho phiếu trình ký');
}

export interface SheetApproval {
  step_no: number; round_no: number; required_role_code: string; role_name: string | null; level_name: string | null;
  status: string; comment: string | null; decided_at: Date | string | null; approver_name: string | null;
  stage?: string; seat?: string | null; on_behalf_of_name?: string | null;
}

export function fmtDateTime(v: Date | string | null | undefined): string {
  if (!v) return '';
  const d = new Date(v);
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d);
  const g = (t: string) => f.find((x) => x.type === t)?.value ?? '';
  return `${g('day')}/${g('month')}/${g('year')} ${g('hour')}:${g('minute')}`;
}
function fmtDate(v: unknown): string { return v ? fmtDateTime(v as string).slice(0, 10) : ''; }
function fmtMoney(v: unknown, cur: unknown): string {
  const s = String(v ?? '0'); const [i, f] = s.split('.');
  return `${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}${f && /[1-9]/.test(f) ? ',' + f : ''} ${cur ?? ''}`;
}

/** Dữ liệu phiếu: chỉ lấy vòng phê duyệt mới nhất. */
export async function approvalSheetData(c: DbClient, p: Principal, id: string) {
  const pr = maskPr(await loadPr(c, p, id)) as Record<string, any>;
  const rows = (await c.query(
    `SELECT a.step_no, a.round_no, a.required_role_code, r.name_vi AS role_name, a.level_name, a.status, a.comment, a.decided_at, u.full_name AS approver_name
       FROM pr_approvals a LEFT JOIN users u ON u.id = a.approver_id LEFT JOIN roles r ON r.code = a.required_role_code
      WHERE a.pr_id = $1 AND a.round_no = (SELECT max(round_no) FROM pr_approvals WHERE pr_id = $1)
      ORDER BY a.step_no`, [id])).rows as SheetApproval[];
  return { pr, approvals: rows };
}

const STATUS_LABEL: Record<string, string> = {
  approved: 'ĐÃ DUYỆT', rejected: 'TỪ CHỐI', pending: 'CHỜ DUYỆT', superseded: 'THAY THẾ', waiting: 'CHƯA TỚI BƯỚC', returned: 'TRẢ LẠI',
};

export function renderApprovalSheet(pr: Record<string, any>, approvals: SheetApproval[], printedBy: string): Promise<Buffer> {
  const info: [string, string][] = [
    ['Mã PR', String(pr.code ?? '')], ['Tiêu đề', String(pr.title ?? '')],
    ['Phòng/Ban đề nghị', String(pr.department_name ?? '')], ['Người đề nghị', String(pr.requester_name ?? '')],
    ['Loại chi phí', String(pr.expense_type ?? '')], ['Giá trị dự toán', fmtMoney(pr.budget_amount, pr.currency)],
    ['Trạng thái', String(pr.status ?? '')], ['Hạn xử lý', fmtDate(pr.deadline)],
    ['Mô tả', String(pr.description ?? '')],
  ];
  return renderSheet({ code: String(pr.code ?? ''), info, approvals, printedBy, emptyText: 'Chưa có bước phê duyệt nào được tạo cho PR này.' });
}

/** Dữ liệu phiếu TTMS (DEF-003): vòng phê duyệt mới nhất, gồm giai đoạn nội bộ và HĐQLMS theo ghế. */
export async function ttmsSheetData(c: DbClient, ttmsId: string): Promise<SheetApproval[]> {
  return (await c.query(
    `SELECT a.step_no, a.round_no, a.stage, a.seat, COALESCE(a.required_role_code, '') AS required_role_code, r.name_vi AS role_name, a.level_name, a.status, a.comment, a.decided_at,
            u.full_name AS approver_name, ob.full_name AS on_behalf_of_name
       FROM ttms_approvals a LEFT JOIN users u ON u.id = a.decided_by LEFT JOIN users ob ON ob.id = a.on_behalf_of
       LEFT JOIN roles r ON r.code = a.required_role_code
      WHERE a.ttms_id = $1 AND a.round_no = (SELECT max(round_no) FROM ttms_approvals WHERE ttms_id = $1)
      ORDER BY a.stage DESC, a.step_no, a.seat`, [ttmsId])).rows as SheetApproval[];
}

const SEAT_LABEL: Record<string, string> = {
  MEMBER_1: 'HĐQLMS · Thành viên 1', MEMBER_2: 'HĐQLMS · Thành viên 2', MEMBER_3: 'HĐQLMS · Thành viên 3',
  VICE_CHAIR: 'HĐQLMS · Phó Chủ tịch', CHAIR: 'HĐQLMS · Chủ tịch',
};

export function renderTtmsApprovalSheet(t: Record<string, any>, approvals: SheetApproval[], printedBy: string): Promise<Buffer> {
  const info: [string, string][] = [
    ['Mã TTMS / PO', String(t.code ?? '')], ['Tiêu đề', String(t.title ?? '')],
    ['Người lập', String(t.prepared_by_name ?? '')], ['Tổng giá trị (gồm VAT)', t.total_vnd == null ? '—' : fmtMoney(t.total_vnd, 'VND')],
    ['Trình HĐQLMS', t.committee_required ? 'Có' : 'Không'], ['Phiên bản hồ sơ', String(t.doc_version ?? '')],
    ['Trạng thái', String(t.status ?? '')], ['Mô tả', String(t.description ?? '')],
  ];
  return renderSheet({ code: String(t.code ?? ''), info, approvals, printedBy, emptyText: 'TTMS chưa được trình duyệt nên chưa có bước phê duyệt.' });
}

function renderSheet(o: { code: string; info: [string, string][]; approvals: SheetApproval[]; printedBy: string; emptyText: string }): Promise<Buffer> {
  const { info, approvals, printedBy } = o;
  return new Promise((resolve, reject) => {
    const dir = fontDir();
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Phiếu trình ký ${o.code}`, Author: 'VIETBANK PROCUREMENT 360' } });
    const chunks: Buffer[] = [];
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont('R', join(dir, 'BeVietnamPro-Regular.ttf'));
    doc.registerFont('B', join(dir, 'BeVietnamPro-Bold.ttf'));
    doc.registerFont('S', join(dir, 'BeVietnamPro-SemiBold.ttf'));
    const W = doc.page.width - 80;

    doc.font('B').fontSize(15).text('PHIẾU TRÌNH KÝ PHÊ DUYỆT', { align: 'center' });
    doc.font('R').fontSize(10).text('Phòng Mua sắm · VIETBANK PROCUREMENT 360', { align: 'center' });
    doc.moveDown(0.8);

    for (const [k, v] of info) {
      const y = doc.y;
      doc.font('S').fontSize(10).text(k, 40, y, { width: 140 });
      doc.font('R').text(v || '—', 185, y, { width: W - 145 });
      doc.y = Math.max(doc.y, y + 14) + 3;
    }
    doc.moveDown(0.6);
    doc.font('B').fontSize(11).text('Các bước phê duyệt', 40);
    doc.moveDown(0.4);

    for (const a of approvals) {
      if (doc.y > 640) doc.addPage();
      const top = doc.y; const h = 110;
      doc.rect(40, top, W, h).strokeColor('#888').lineWidth(0.7).stroke();
      const label = a.seat ? SEAT_LABEL[a.seat] ?? a.seat
        : a.level_name && a.role_name && a.level_name !== a.role_name ? `${a.level_name} (${a.role_name})` : (a.level_name ?? a.role_name ?? a.required_role_code);
      doc.font('B').fontSize(10).fillColor('#000').text(`Bước ${a.step_no}: ${label}`, 48, top + 6, { width: W - 16 });
      // Khung stamp xác nhận (ghi tên + ngày giờ)
      const sx = 48, sy = top + 26, sw = 240, sh = 76;
      const decided = a.status === 'approved' || a.status === 'rejected' || a.status === 'returned';
      const color = a.status === 'approved' ? '#1b6e2f' : a.status === 'rejected' || a.status === 'returned' ? '#a31515' : '#777';
      doc.save().lineWidth(1.6).strokeColor(color).roundedRect(sx, sy, sw, sh, 4).stroke().restore();
      doc.font('B').fontSize(11).fillColor(color).text(STATUS_LABEL[a.status] ?? a.status.toUpperCase(), sx + 6, sy + 6, { width: sw - 12, align: 'center' });
      const who = decided ? `${a.approver_name ?? ''}${a.on_behalf_of_name ? ` (thay ${a.on_behalf_of_name})` : ''}` : '(chưa có xác nhận)';
      doc.font('S').fontSize(9.5).text(who, sx + 6, sy + 24, { width: sw - 12, align: 'center' });
      doc.font('R').fontSize(9).text(decided ? fmtDateTime(a.decided_at) : '', sx + 6, sy + 40, { width: sw - 12, align: 'center' });
      if (a.comment) doc.fontSize(8).text(`Ý kiến: ${a.comment}`, sx + 6, sy + 54, { width: sw - 12, height: 20, ellipsis: true });
      // Ô ký tay
      const wx = sx + sw + 14, ww = W - sw - 38;
      doc.fillColor('#000').rect(wx, sy, ww, sh).strokeColor('#888').lineWidth(0.7).dash(3, { space: 2 }).stroke().undash();
      doc.font('R').fontSize(8).fillColor('#666').text('Chữ ký tay / Họ tên', wx + 4, sy + 3, { width: ww - 8 });
      doc.fillColor('#000');
      doc.y = top + h + 8;
    }
    if (approvals.length === 0) doc.font('R').fontSize(10).text(o.emptyText);

    doc.moveDown(1);
    doc.font('R').fontSize(8).fillColor('#555').text(
      'Stamp xác nhận do hệ thống ghi nhận tên người duyệt và thời điểm duyệt (nhật ký kiểm toán). Bản in dùng để ký tay theo quy định nội bộ; giá trị pháp lý của stamp do Pháp chế Vietbank xác nhận.',
      40, doc.y, { width: W });
    doc.moveDown(0.4);
    doc.text(`In bởi: ${printedBy} · ${fmtDateTime(new Date())} · Designed by Calvin Tran`, 40, doc.y, { width: W });
    doc.end();
  });
}
