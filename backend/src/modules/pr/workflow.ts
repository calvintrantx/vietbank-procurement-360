/**
 * Máy trạng thái quy trình mua sắm (thuần logic, không phụ thuộc DB -> dễ unit test).
 * PR/TTNS -> RFQ/RFP -> Quotation -> Evaluation -> Negotiation -> Approval -> TTMS/PO/Contract
 *        -> Delivery -> Acceptance -> Payment -> Closed. Thêm ON_HOLD, CANCELLED.
 */
import { AppError } from '../../core/errors.js';

export const PR_STATUSES = [
  'DRAFT', 'SUBMITTED', 'RFQ', 'QUOTATION', 'EVALUATION', 'NEGOTIATION', 'APPROVAL',
  'CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT', 'CLOSED', 'ON_HOLD', 'CANCELLED',
] as const;
export type PrStatus = (typeof PR_STATUSES)[number];

/** Chuỗi bước chính theo thứ tự. */
export const MAIN_SEQUENCE: PrStatus[] = [
  'DRAFT', 'SUBMITTED', 'RFQ', 'QUOTATION', 'EVALUATION', 'NEGOTIATION', 'APPROVAL',
  'CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT', 'CLOSED',
];

/** Tiến độ gợi ý theo bước (%). */
export const STAGE_PROGRESS: Record<PrStatus, number> = {
  DRAFT: 0, SUBMITTED: 5, RFQ: 15, QUOTATION: 25, EVALUATION: 35, NEGOTIATION: 45, APPROVAL: 55,
  CONTRACTING: 65, DELIVERY: 75, ACCEPTANCE: 85, PAYMENT: 95, CLOSED: 100, ON_HOLD: 0, CANCELLED: 0,
};

export const PR_ACTIONS = [
  'submit', 'return_to_draft', 'advance', 'submit_for_approval', 'approve', 'reject', 'hold', 'resume', 'cancel',
] as const;
export type PrAction = (typeof PR_ACTIONS)[number];

export const TERMINAL: PrStatus[] = ['CLOSED', 'CANCELLED'];

/** Bước có thể "advance" sang bước kế tiếp. NEGOTIATION/EVALUATION -> APPROVAL dùng submit_for_approval; APPROVAL -> CONTRACTING chỉ qua approve. */
const ADVANCEABLE: PrStatus[] = ['SUBMITTED', 'RFQ', 'QUOTATION', 'EVALUATION', 'CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT'];
const HOLDABLE: PrStatus[] = ['SUBMITTED', 'RFQ', 'QUOTATION', 'EVALUATION', 'NEGOTIATION', 'CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT'];

export interface TransitionPlan {
  to: PrStatus;               // với approve: 'APPROVAL' (còn bước) hoặc 'CONTRACTING' (bước cuối) do service quyết định
  permission: string;
  requiresComment: boolean;
  direction: 'forward' | 'backward' | 'side';
}

export function nextInSequence(s: PrStatus): PrStatus {
  const i = MAIN_SEQUENCE.indexOf(s);
  if (i < 0 || i === MAIN_SEQUENCE.length - 1) throw invalid(s, 'advance');
  return MAIN_SEQUENCE[i + 1];
}

function invalid(from: PrStatus, action: string): AppError {
  return new AppError(409, 'INVALID_TRANSITION', `Action "${action}" is not allowed from status ${from}`);
}

export function planTransition(from: PrStatus, action: PrAction, heldFrom?: PrStatus | null): TransitionPlan {
  switch (action) {
    case 'submit':
      if (from !== 'DRAFT') throw invalid(from, action);
      return { to: 'SUBMITTED', permission: 'pr.update', requiresComment: false, direction: 'forward' };
    case 'return_to_draft':
      if (from !== 'SUBMITTED') throw invalid(from, action);
      return { to: 'DRAFT', permission: 'pr.transition', requiresComment: true, direction: 'backward' };
    case 'advance':
      if (!ADVANCEABLE.includes(from)) throw invalid(from, action);
      return { to: nextInSequence(from), permission: 'pr.transition', requiresComment: false, direction: 'forward' };
    case 'submit_for_approval':
      if (from !== 'EVALUATION' && from !== 'NEGOTIATION') throw invalid(from, action);
      return { to: 'APPROVAL', permission: 'pr.transition', requiresComment: false, direction: 'forward' };
    case 'approve':
      if (from !== 'APPROVAL') throw invalid(from, action);
      return { to: 'CONTRACTING', permission: 'pr.approve', requiresComment: false, direction: 'forward' };
    case 'reject':
      if (from !== 'APPROVAL') throw invalid(from, action);
      return { to: 'NEGOTIATION', permission: 'pr.approve', requiresComment: true, direction: 'backward' };
    case 'hold':
      if (!HOLDABLE.includes(from)) throw invalid(from, action);
      return { to: 'ON_HOLD', permission: 'pr.transition', requiresComment: true, direction: 'side' };
    case 'resume':
      if (from !== 'ON_HOLD' || !heldFrom) throw invalid(from, action);
      return { to: heldFrom, permission: 'pr.transition', requiresComment: false, direction: 'side' };
    case 'cancel':
      if (TERMINAL.includes(from)) throw invalid(from, action);
      return { to: 'CANCELLED', permission: 'pr.cancel', requiresComment: true, direction: 'side' };
    default:
      throw invalid(from, String(action));
  }
}

/** Danh sách action hợp lệ về mặt trạng thái (chưa xét quyền). */
export function actionsForStatus(from: PrStatus, heldFrom?: PrStatus | null): PrAction[] {
  return PR_ACTIONS.filter((a) => {
    try { planTransition(from, a, heldFrom); return true; } catch { return false; }
  });
}

/** Tiến độ sau chuyển bước: tiến -> max(hiện tại, gợi ý); lùi -> theo gợi ý của bước đích; side -> giữ nguyên (CLOSED = 100). */
export function progressAfter(current: number, plan: TransitionPlan): number {
  if (plan.to === 'CLOSED') return 100;
  if (plan.direction === 'side') return current;
  if (plan.direction === 'backward') return STAGE_PROGRESS[plan.to];
  return Math.max(current, STAGE_PROGRESS[plan.to]);
}

/** Trường tài chính bị khoá sau khi đã trình phê duyệt (bảo toàn tính toàn vẹn của phê duyệt). */
export const FINANCIAL_LOCKED_STATUSES: PrStatus[] = ['APPROVAL', 'CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT', 'CLOSED', 'CANCELLED'];
