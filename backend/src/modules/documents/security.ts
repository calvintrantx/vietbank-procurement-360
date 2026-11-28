/**
 * Quét mã độc và watermark cho kho tài liệu.
 *
 * Quét mã độc có 2 lớp:
 *  1. Tích hợp sẵn (luôn chạy): chữ ký EICAR, PDF có hành động /Launch, DOCX/XLSX có macro (vbaProject.bin).
 *     Đây chỉ là lớp kiểm tra cơ bản, KHÔNG thay thế phần mềm diệt virus.
 *  2. ClamAV (tuỳ chọn): nếu cấu hình CLAMAV_HOST thì gửi nội dung tới clamd (INSTREAM). Nếu đã cấu hình mà
 *     không kết nối được thì từ chối upload (fail closed), không âm thầm bỏ qua.
 */
import net from 'node:net';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

export type ScanResult = { ok: true; engine: 'builtin' | 'clamav' } | { ok: false; reason: string; engine: 'builtin' | 'clamav' };

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

export function builtinScan(mime: string, buf: Buffer): ScanResult {
  const text = buf.toString('latin1');
  if (text.includes(EICAR)) return { ok: false, engine: 'builtin', reason: 'EICAR test signature' };
  if (mime === 'application/pdf' && /\/Launch\b/.test(text)) return { ok: false, engine: 'builtin', reason: 'PDF launch action' };
  if (mime.includes('openxmlformats') && text.includes('vbaProject.bin')) return { ok: false, engine: 'builtin', reason: 'Office macro' };
  return { ok: true, engine: 'builtin' };
}

/** clamd INSTREAM. Trả về chuỗi kết quả, ví dụ "stream: OK" hoặc "stream: Eicar-Signature FOUND". */
export function clamdScan(host: string, port: number, buf: Buffer, timeoutMs = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    let out = '';
    const fail = (e: Error) => { sock.destroy(); reject(e); };
    sock.setTimeout(timeoutMs, () => fail(new Error('clamd timeout')));
    sock.on('error', fail);
    sock.on('data', (d) => { out += d.toString('utf8'); });
    sock.on('end', () => resolve(out.replace(/\0/g, '').trim()));
    sock.on('connect', () => {
      sock.write('zINSTREAM\0');
      for (let i = 0; i < buf.length; i += 65536) {
        const chunk = buf.subarray(i, i + 65536);
        const len = Buffer.alloc(4); len.writeUInt32BE(chunk.length);
        sock.write(len); sock.write(chunk);
      }
      sock.write(Buffer.alloc(4));
    });
  });
}

export async function scanUpload(mime: string, buf: Buffer, clam: { host: string; port: number } | null): Promise<ScanResult> {
  const b = builtinScan(mime, buf);
  if (!b.ok) return b;
  if (!clam) return b;
  const res = await clamdScan(clam.host, clam.port, buf); // lỗi kết nối: để caller xử lý fail closed
  if (/OK$/.test(res)) return { ok: true, engine: 'clamav' };
  return { ok: false, engine: 'clamav', reason: res || 'clamd reported a problem' };
}

/** Đóng dấu chéo trên mọi trang PDF: người tải, thời điểm, mã định danh. Không sửa file gốc đã lưu. */
export async function watermarkPdf(src: Buffer, text: string): Promise<Buffer> {
  const pdf = await PDFDocument.load(src, { updateMetadata: false });
  // Helvetica chuẩn không có dấu tiếng Việt: bỏ dấu để hiển thị đúng, nội dung tra cứu đầy đủ nằm trong audit.
  const ascii = text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\x20-\x7e]/g, '?');
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    const size = Math.max(12, Math.min(22, width / (ascii.length * 0.32)));
    page.drawText(ascii, { x: width * 0.08, y: height * 0.25, size, font, color: rgb(0.75, 0.1, 0.1), opacity: 0.28, rotate: degrees(40) });
    page.drawText(ascii, { x: 24, y: 14, size: 7, font, color: rgb(0.4, 0.4, 0.4), opacity: 0.8 });
  }
  return Buffer.from(await pdf.save());
}
