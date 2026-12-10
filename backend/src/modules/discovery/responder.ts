/**
 * Tự tìm máy chủ trong mạng LAN (nút "Tìm máy chủ" của ứng dụng).
 *
 * Ứng dụng gửi một gói UDP broadcast "VBP360_DISCOVER v1" tới cổng DISCOVERY_PORT (mặc định 47360).
 * Máy chủ trả lời riêng (unicast) cho đúng máy hỏi một gói JSON nhỏ: tên máy chủ, phiên bản, cổng và đường dẫn API.
 * Không trả về dữ liệu nghiệp vụ, người dùng hay cấu hình nào khác.
 *
 * Tắt được bằng 2 lớp:
 *   - công tắc cứng .env DISCOVERY_ENABLED=false (không mở cổng UDP);
 *   - cài đặt kiểm soát network.discovery_enabled (đổi qua Maker-Checker) - máy chủ im lặng khi = false.
 */
import dgram from 'node:dgram';

export const DISCOVERY_PROBE = 'VBP360_DISCOVER v1';
export const DISCOVERY_APP_ID = 'vbp360';

export interface DiscoveryInfo {
  name: string;
  version: string;
  /** Cổng HTTP của API. */
  port: number;
  apiPath: string;
}

export interface DiscoveryResponderOptions {
  port: number;
  info: DiscoveryInfo;
  /** Kiểm tra cài đặt kiểm soát mỗi lần có gói hỏi (lỗi DB -> coi như tắt). */
  isEnabled: () => Promise<boolean>;
  log?: { info: (msg: string) => void; warn: (msg: string) => void };
  /** Mặc định 0.0.0.0. */
  address?: string;
}

/** Nội dung trả lời, giới hạn ký tự để không lộ gì ngoài tên/phiên bản. */
export function buildDiscoveryReply(info: DiscoveryInfo): Buffer {
  const clean = (s: string, max: number) => s.replace(/[^\p{L}\p{N} ._\-/()#]/gu, '').slice(0, max);
  return Buffer.from(JSON.stringify({
    app: DISCOVERY_APP_ID,
    name: clean(info.name, 64),
    version: clean(info.version, 32),
    port: info.port,
    apiPath: info.apiPath,
  }), 'utf8');
}

export function isDiscoveryProbe(msg: Buffer): boolean {
  return msg.length <= 64 && msg.toString('utf8').trim() === DISCOVERY_PROBE;
}

/** Cài đặt kiểm soát network.discovery_enabled (mặc định bật khi chưa có dòng). Lỗi DB -> false. */
export async function isDiscoverySettingOn(db: { query: (sql: string) => Promise<{ rows: any[] }> }): Promise<boolean> {
  try {
    const r = await db.query(`SELECT value FROM system_settings WHERE key = 'network.discovery_enabled'`);
    return r.rows.length === 0 ? true : r.rows[0].value !== false;
  } catch {
    return false;
  }
}

export interface DiscoveryResponder {
  close: () => Promise<void>;
  /** Cổng thực tế (khi port = 0 trong kiểm thử). */
  port: () => number;
}

export async function startDiscoveryResponder(opts: DiscoveryResponderOptions): Promise<DiscoveryResponder> {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const reply = buildDiscoveryReply(opts.info);
  // Chống bị dùng để khuếch đại: tối đa 20 trả lời / giây.
  let windowStart = Date.now();
  let sent = 0;
  sock.on('message', (msg, rinfo) => {
    if (!isDiscoveryProbe(msg)) return;
    const now = Date.now();
    if (now - windowStart > 1000) { windowStart = now; sent = 0; }
    if (sent >= 20) return;
    sent++;
    opts.isEnabled()
      .then((on) => { if (on) sock.send(reply, rinfo.port, rinfo.address); })
      .catch(() => { /* lỗi DB: im lặng */ });
  });
  sock.on('error', (err) => opts.log?.warn(`LAN discovery socket error: ${err.message}`));
  await new Promise<void>((resolve, reject) => {
    sock.once('error', reject);
    sock.bind(opts.port, opts.address ?? '0.0.0.0', () => { sock.off('error', reject); resolve(); });
  });
  opts.log?.info(`LAN discovery listening on UDP ${sock.address().port}`);
  return {
    port: () => sock.address().port,
    close: () => new Promise<void>((resolve) => sock.close(() => resolve())),
  };
}
