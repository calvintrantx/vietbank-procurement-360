/**
 * Trạng thái NCC (MN-6b). Module thuần, không import gì, để service khác (TTMS, hợp đồng, RFQ) dùng
 * mà không tạo vòng import qua app.ts.
 */
export const VENDOR_STATUSES = ['ACTIVE', 'CONDITIONAL', 'RESTRICTED', 'SUSPENDED', 'BLACKLISTED', 'INACTIVE'] as const;
export type VendorStatus = (typeof VENDOR_STATUSES)[number];
/** Trạng thái được mời RFx, chọn trong TTMS, ký hợp đồng mới, duyệt ngành hàng. */
export const TRANSACTABLE_STATUSES: readonly string[] = ['ACTIVE', 'CONDITIONAL'];
export const vendorCanTransact = (status: string) => TRANSACTABLE_STATUSES.includes(status);
