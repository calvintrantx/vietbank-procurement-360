/**
 * Approval Matrix & Maker-Checker (thuần logic).
 */
import { AppError } from '../../core/errors.js';

export interface MatrixRow {
  pr_type: string | null;
  min_amount_vnd: string;
  max_amount_vnd: string | null;
  step_no: number;
  required_role_code: string;
  level_name?: string | null;
  approver_user_id?: string | null;
}

export interface ApprovalStep { step_no: number; required_role_code: string; level_name: string | null; approver_user_id: string | null }

/** Chọn các bước phê duyệt theo loại PR và giá trị (VND). Ưu tiên cấu hình riêng cho loại PR, nếu không có thì dùng cấu hình chung (pr_type NULL). */
export function selectApprovalSteps(rows: MatrixRow[], prType: string, amountVnd: string): ApprovalStep[] {
  const amount = BigInt(amountVnd.split('.')[0]);
  // Dải "≤ max": giá trị đúng bằng ngưỡng thuộc dải thấp hơn (VD 50 triệu thuộc dải ≤ 50 triệu). Dải đầu (min = 0) gồm cả 0.
  const inRange = (r: MatrixRow) => {
    const min = BigInt(r.min_amount_vnd.split('.')[0]);
    return (amount > min || min === 0n) && (r.max_amount_vnd === null || amount <= BigInt(r.max_amount_vnd.split('.')[0]));
  };
  const specific = rows.filter((r) => r.pr_type === prType && inRange(r));
  const chosen = specific.length ? specific : rows.filter((r) => r.pr_type === null && inRange(r));
  if (!chosen.length) {
    throw new AppError(422, 'APPROVAL_MATRIX_NOT_CONFIGURED', `No approval matrix rule for type ${prType} and amount ${amountVnd} VND`);
  }
  const steps = chosen
    .map((r) => ({ step_no: Number(r.step_no), required_role_code: r.required_role_code, level_name: r.level_name ?? null, approver_user_id: r.approver_user_id ?? null }))
    .sort((a, b) => a.step_no - b.step_no);
  const nos = steps.map((s) => s.step_no);
  if (new Set(nos).size !== nos.length) throw new AppError(422, 'APPROVAL_MATRIX_INVALID', 'Duplicate step numbers in approval matrix');
  return steps;
}

export interface ApprovalRecord { step_no: number; required_role_code: string; status: string; approver_id: string | null; designated_approver_id?: string | null }
export interface PrParticipants { created_by: string; requester_id: string | null; pic_id: string | null; backup_pic_id: string | null }

/**
 * Kiểm tra người phê duyệt (Maker-Checker, SoD):
 *  - phải có vai trò yêu cầu ở bước đang chờ;
 *  - không được là người tạo/đề nghị/PIC/Backup PIC của PR;
 *  - không được phê duyệt 2 bước trong cùng vòng.
 * Trả về bước đang chờ nếu hợp lệ.
 */
export function checkApprover(actor: { id: string; roles: string[] }, pr: PrParticipants, round: ApprovalRecord[]): ApprovalRecord {
  const pending = round.filter((r) => r.status === 'pending').sort((a, b) => a.step_no - b.step_no)[0];
  if (!pending) throw new AppError(409, 'NO_PENDING_APPROVAL', 'There is no pending approval step');
  if ([pr.created_by, pr.requester_id, pr.pic_id, pr.backup_pic_id].includes(actor.id)) {
    throw new AppError(403, 'SOD_VIOLATION', 'Maker-checker: the creator, requester or PIC of a PR cannot approve it');
  }
  if (!actor.roles.includes(pending.required_role_code)) {
    throw new AppError(403, 'APPROVER_ROLE_REQUIRED', `Step ${pending.step_no} requires role ${pending.required_role_code}`);
  }
  if (pending.designated_approver_id && pending.designated_approver_id !== actor.id) {
    throw new AppError(403, 'APPROVER_NOT_DESIGNATED', `Step ${pending.step_no} is assigned to a specific approver`);
  }
  if (round.some((r) => r.status === 'approved' && r.approver_id === actor.id)) {
    throw new AppError(403, 'DUPLICATE_APPROVER', 'The same person cannot approve more than one step');
  }
  return pending;
}
