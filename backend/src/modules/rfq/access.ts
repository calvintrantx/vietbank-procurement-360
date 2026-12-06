import { prAccessCond, scopeOf, type Principal, type SqlParams } from '../../core/rbac/policy.js';

/**
 * Phạm vi xem RFx trên bảng rfqs alias `r` (Phase MN-4a):
 * - RFx gắn PR: theo quyền xem PR (prAccessCond), như trước.
 * - RFx độc lập (chưa gắn PR): rfq.read all; own = người tạo; team = người tạo cùng tổ; department = đơn vị của RFx hoặc người tạo cùng tổ.
 * - Người tạo luôn thấy RFx của mình.
 * - RFx đánh dấu mật: chỉ người tạo, rfq.read all hoặc pr.read_confidential all.
 * - PR gốc đã xoá mềm thì RFx gắn PR đó bị ẩn.
 */
export function rfqAccessCond(p: Principal, r: string, params: SqlParams): string {
  const scope = scopeOf(p, 'rfq.read');
  if (!scope) return 'FALSE';
  const me = params.add(p.id);
  const linked = `(${r}.pr_id IS NOT NULL AND EXISTS (SELECT 1 FROM purchase_requests lp WHERE lp.id = ${r}.pr_id AND lp.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'lp', params)}))`;
  let standalone: string;
  if (scope === 'all') {
    standalone = 'TRUE';
  } else {
    const parts = [`${r}.created_by = ${me}`];
    if ((scope === 'team' || scope === 'department') && p.teamId) {
      parts.push(`EXISTS (SELECT 1 FROM users tu WHERE tu.id = ${r}.created_by AND tu.team_id = ${params.add(p.teamId)})`);
    }
    if (scope === 'department' && p.departmentId) parts.push(`${r}.department_id = ${params.add(p.departmentId)}`);
    standalone = `(${parts.join(' OR ')})`;
  }
  const conf = scope === 'all' || scopeOf(p, 'pr.read_confidential') === 'all' ? 'TRUE' : `(NOT ${r}.is_confidential OR ${r}.created_by = ${me})`;
  const notDeleted = `NOT EXISTS (SELECT 1 FROM purchase_requests dp WHERE dp.id = ${r}.pr_id AND dp.deleted_at IS NOT NULL)`;
  return `((${r}.created_by = ${me} OR ${linked} OR (${r}.pr_id IS NULL AND ${standalone})) AND ${conf} AND ${notDeleted})`;
}
