/**
 * Điều kiện phạm vi gói mua sắm (SQL). Module thuần (chỉ import policy) để dataset Dashboard dùng được
 * mà không tạo vòng import qua app.ts (MN-7).
 */
import { scopeOf, type Principal, type SqlParams } from '../../core/rbac/policy.js';

export const ownCond = (a: string, me: string) =>
  `(${a}.created_by = ${me} OR ${a}.pic_id = ${me} OR ${a}.procurement_manager_id = ${me} OR ${me} = ANY(${a}.purchaser_ids))`;

/** Điều kiện phạm vi trên procurement_packages alias `a` cho quyền `perm`. */
export function packageScopeCond(p: Principal, perm: string, a: string, params: SqlParams): string {
  const scope = scopeOf(p, perm);
  if (!scope) return 'FALSE';
  if (scope === 'all') return 'TRUE';
  const me = params.add(p.id);
  // package.manage phạm vi own: chỉ người tạo, PIC, quản lý mua sắm (chuyên viên tham gia chỉ xem).
  const parts = [perm === 'package.manage'
    ? `(${a}.created_by = ${me} OR ${a}.pic_id = ${me} OR ${a}.procurement_manager_id = ${me})`
    : ownCond(a, me)];
  if ((scope === 'team' || scope === 'department') && p.teamId) {
    parts.push(`EXISTS (SELECT 1 FROM users tu WHERE tu.id IN (${a}.pic_id, ${a}.created_by) AND tu.team_id = ${params.add(p.teamId)})`);
  }
  if (scope === 'department' && p.departmentId) {
    const d = params.add(p.departmentId);
    parts.push(`(${a}.requesting_department_id = ${d} OR ${d} = ANY(${a}.participating_department_ids) OR ${d} = ANY(${a}.beneficiary_department_ids))`);
  }
  return `(${parts.join(' OR ')})`;
}


/** Bản SQL của canViewPackageFinancial trên alias `a` (dùng cho dataset Dashboard gói, MN-7). */
export function packageFinCond(p: Principal, a: string, params: SqlParams): string {
  const scope = scopeOf(p, 'pr.view_financial');
  if (!scope) return 'FALSE';
  if (scope === 'all') return 'TRUE';
  const me = params.add(p.id);
  const parts = [ownCond(a, me)];
  if ((scope === 'department' || scope === 'team') && p.departmentId) parts.push(`${a}.requesting_department_id = ${params.add(p.departmentId)}`);
  return `(${parts.join(' OR ')})`;
}

