/**
 * Bộ chuyển thư. Bản hiện tại chỉ có SIMULATED (Vietbank chưa cấp hộp thư / SMTP relay / Microsoft Graph).
 * Khi có hộp thư: thêm transport mới cài interface MailTransport, cấu hình qua biến môi trường (EMAIL_TRANSPORT, máy chủ, tài khoản,
 * mật khẩu / client secret lấy từ biến môi trường hoặc kho bí mật). Không hard-code thông tin đăng nhập.
 */
import { randomUUID } from 'node:crypto';

export interface OutgoingMail { from: string; to: string[]; cc: string[]; bcc: string[]; subject: string; html: string }
export interface MailTransport { name: string; send(m: OutgoingMail): Promise<{ messageId: string }> }

/**
 * Giả lập: không gửi ra ngoài, chỉ đánh dấu đã gửi. Địa chỉ có đuôi ".invalid" (RFC 2606) giả lập lỗi gửi để kiểm thử retry / Failed Alert.
 */
export const simulatedTransport: MailTransport = {
  name: 'SIMULATED',
  async send(m) {
    const bad = [...m.to, ...m.cc, ...m.bcc].find((a) => a.toLowerCase().endsWith('.invalid'));
    if (bad) throw new Error(`SIMULATED_DELIVERY_FAILURE: mailbox unavailable (${bad})`);
    return { messageId: `SIM-${randomUUID()}` };
  },
};

export function createTransport(env: NodeJS.ProcessEnv = process.env): MailTransport {
  const kind = (env.EMAIL_TRANSPORT ?? 'simulated').toLowerCase();
  if (kind === 'simulated') return simulatedTransport;
  throw new Error(`EMAIL_TRANSPORT=${kind} is not available in this build (only "simulated"). Configure SMTP relay / Microsoft Graph when the mailbox is provisioned.`);
}
