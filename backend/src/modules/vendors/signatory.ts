/** Hiệu lực người ký / uỷ quyền phía NCC (Phase MN-6). Tách riêng để module hợp đồng dùng mà không tạo vòng import. */
import { badRequest, unprocessable } from '../../core/errors.js';
import type { DbClient } from '../../db/pool.js';

/** Trạng thái hiệu lực của người ký alias `s` tại ngày `on` (biểu thức SQL kiểu date). */
export const SIGNATORY_STATE = (s: string, on: string) => `CASE
    WHEN ${s}.status = 'REVOKED' THEN 'REVOKED'
    WHEN ${s}.valid_from > ${on}::date THEN 'NOT_YET_EFFECTIVE'
    WHEN ${s}.valid_to IS NOT NULL AND ${s}.valid_to < ${on}::date THEN 'EXPIRED'
    ELSE 'EFFECTIVE' END`;

/** Chuỗi tiền -> BigInt theo đơn vị xu (2 chữ số thập phân), không dùng float. */
export function toCents(v: string | number): bigint {
  const [i, f = ''] = String(v).split('.');
  return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
}
export const fromCents = (x: bigint) => `${x / 100n}.${String(x % 100n).padStart(2, '0')}`;

const isoDate = (d: unknown): string | null => {
  if (d === null || d === undefined) return null;
  if (d instanceof Date) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return String(d);
};

/**
 * Kiểm tra người ký phía NCC cho hợp đồng: cùng NCC, chưa thu hồi, hiệu lực tại ngày ký (chưa ký thì hôm nay),
 * hạn mức (VND) không nhỏ hơn giá trị hợp đồng.
 */
export async function assertSignatoryFor(c: DbClient, signatoryId: string, vendorId: string, signedDate: unknown, totalVnd: string | null) {
  const on = isoDate(signedDate) ?? isoDate(new Date())!;
  const r = await c.query(
    `SELECT s.vendor_id, s.max_amount_vnd, ${SIGNATORY_STATE('s', '$2')} AS state FROM vendor_signatories s WHERE s.id = $1 AND s.deleted_at IS NULL`, [signatoryId, on]);
  if (!r.rowCount || r.rows[0].vendor_id !== vendorId) throw badRequest('INVALID_SIGNATORY', 'Signatory does not belong to the contract vendor');
  const s = r.rows[0];
  if (s.state !== 'EFFECTIVE') throw unprocessable('SIGNATORY_NOT_EFFECTIVE', `Vendor signatory authorization is ${s.state} on ${on}`, { state: s.state, on });
  if (s.max_amount_vnd !== null && totalVnd !== null && toCents(totalVnd) > toCents(s.max_amount_vnd)) {
    throw unprocessable('SIGNATORY_LIMIT_EXCEEDED', 'Contract value exceeds the signatory authorization limit', { max_amount_vnd: s.max_amount_vnd, total_vnd: totalVnd });
  }
}

/** Kiểm tra lại người ký đã gán trên hợp đồng (sau khi đổi ngày ký / dòng hàng / người ký). */
export async function recheckContractSignatory(c: DbClient, contractId: string) {
  const r = await c.query('SELECT vendor_signatory_id, vendor_id, signed_date, total_vnd FROM contracts WHERE id = $1', [contractId]);
  const ct = r.rows[0];
  if (ct?.vendor_signatory_id) await assertSignatoryFor(c, ct.vendor_signatory_id, ct.vendor_id, ct.signed_date, ct.total_vnd);
}
