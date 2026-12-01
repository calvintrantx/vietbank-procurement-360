import type { DbClient } from '../../db/pool.js';
import { forbidden } from '../errors.js';
import { SCOPE_RANK, type Scope } from './catalog.js';

/** Người dùng đã xác thực + quyền hiệu lực (đọc lại từ DB mỗi request, không tin vào claim trong token). */
export interface Principal {
  id: string;
  username: string;
  fullName: string;
  email: string;
  teamId: string | null;
  departmentId: string | null;
  roles: string[];
  perms: Record<string, Scope>;
  mustChangePassword: boolean;
  /** Đã bật MFA (TOTP). Dùng để bắt buộc MFA với SUPER_ADMIN. */
  mfaEnabled: boolean;
}

export async function loadPrincipal(db: DbClient, userId: string): Promise<Principal | null> {
  const u = await db.query(
    `SELECT id, username, full_name, email, team_id, department_id, must_change_password, mfa_enabled
       FROM users WHERE id = $1 AND deleted_at IS NULL AND status = 'active'`,
    [userId],
  );
  if (!u.rowCount) return null;
  const rp = await db.query(
    `SELECT r.code AS role, rp.permission_code, rp.scope
       FROM user_roles ur JOIN roles r ON r.id = ur.role_id
       LEFT JOIN role_permissions rp ON rp.role_id = r.id
      WHERE ur.user_id = $1`,
    [userId],
  );
  return buildPrincipal(u.rows[0], rp.rows);
}

export function buildPrincipal(
  user: { id: string; username: string; full_name: string; email: string; team_id: string | null; department_id: string | null; must_change_password?: boolean; mfa_enabled?: boolean },
  rows: { role: string; permission_code: string | null; scope: Scope | null }[],
): Principal {
  const roles = new Set<string>();
  const perms: Record<string, Scope> = {};
  for (const r of rows) {
    roles.add(r.role);
    if (!r.permission_code || !r.scope) continue;
    const cur = perms[r.permission_code];
    if (!cur || SCOPE_RANK[r.scope] > SCOPE_RANK[cur]) perms[r.permission_code] = r.scope; // lấy phạm vi rộng nhất
  }
  return {
    id: user.id, username: user.username, fullName: user.full_name, email: user.email,
    teamId: user.team_id, departmentId: user.department_id, roles: [...roles].sort(), perms,
    mustChangePassword: !!user.must_change_password, mfaEnabled: !!user.mfa_enabled,
  };
}

export const scopeOf = (p: Principal, perm: string): Scope | null => p.perms[perm] ?? null;
export const can = (p: Principal, perm: string): boolean => perm in p.perms;
export function requirePerm(p: Principal, perm: string): void {
  if (!can(p, perm)) throw forbidden(`Missing permission ${perm}`);
}

/** Bộ gom tham số SQL ($1, $2...) - mọi giá trị đều tham số hoá, chống SQL Injection. */
export class SqlParams {
  readonly values: unknown[] = [];
  add(v: unknown): string {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

/** Break-glass (D-22): SUPER_ADMIN đã nhập lý do và còn trong thời hạn truy cập hồ sơ mật này. */
export const breakGlassCond = (entity: 'pr' | 'ttms' | 'contract', alias: string, me: string) =>
  `EXISTS (SELECT 1 FROM break_glass_access bg WHERE bg.entity = '${entity}' AND bg.entity_id = ${alias}.id AND bg.user_id = ${me} AND bg.expires_at > now())`;

const grantedCond = (entity: 'pr' | 'task', alias: string, me: string) =>
  `EXISTS (SELECT 1 FROM record_grants g WHERE g.entity = '${entity}' AND g.entity_id = ${alias}.id AND g.user_id = ${me}
            AND (g.expires_at IS NULL OR g.expires_at > now()))`;

const prOwnCond = (a: string, me: string) =>
  `(${a}.created_by = ${me} OR ${a}.requester_id = ${me} OR ${a}.pic_id = ${me} OR ${a}.backup_pic_id = ${me})`;

/** Điều kiện phạm vi (scope) của 1 quyền trên bảng purchase_requests alias `a`. */
export function prScopeCond(p: Principal, perm: string, a: string, params: SqlParams): string {
  const scope = scopeOf(p, perm);
  if (!scope) return 'FALSE';
  if (scope === 'all') return 'TRUE';
  const me = params.add(p.id);
  const parts = [grantedCond('pr', a, me)];
  if (scope === 'granted') return `(${parts.join(' OR ')})`;
  parts.push(prOwnCond(a, me));
  if ((scope === 'team' || scope === 'department') && p.teamId) {
    const team = params.add(p.teamId);
    parts.push(`EXISTS (SELECT 1 FROM users tu WHERE tu.id IN (${a}.pic_id, ${a}.backup_pic_id, ${a}.created_by) AND tu.team_id = ${team})`);
  }
  if (scope === 'department' && p.departmentId) {
    const dept = params.add(p.departmentId);
    parts.push(`${a}.department_id = ${dept}`);
  }
  return `(${parts.join(' OR ')})`;
}

/** Hồ sơ mật: chỉ người tham gia trực tiếp, người được cấp quyền tường minh, hoặc có pr.read_confidential mới thấy. Admin không mặc nhiên thấy. */
export function prConfidentialCond(p: Principal, a: string, params: SqlParams): string {
  const me = params.add(p.id);
  // Cấp quyền theo hồ sơ (record_grants) là quyết định tường minh của người có thẩm quyền -> được xem.
  return `(NOT ${a}.is_confidential OR ${prOwnCond(a, me)} OR ${grantedCond('pr', a, me)} OR ${breakGlassCond('pr', a, me)} OR ${prScopeCond(p, 'pr.read_confidential', a, params)})`;
}

/** Điều kiện đầy đủ để thực hiện `perm` trên PR: phải thấy được PR (pr.read + mật) VÀ có quyền perm trong phạm vi. */
export function prAccessCond(p: Principal, perm: string, a: string, params: SqlParams): string {
  const read = prScopeCond(p, 'pr.read', a, params);
  const conf = prConfidentialCond(p, a, params);
  if (perm === 'pr.read') return `(${read} AND ${conf})`;
  return `(${read} AND ${conf} AND ${prScopeCond(p, perm, a, params)})`;
}

const taskOwnCond = (t: string, me: string) =>
  `(${t}.assignee_id = ${me} OR ${t}.backup_assignee_id = ${me} OR ${t}.assigned_by = ${me} OR ${t}.created_by = ${me})`;

export function taskScopeCond(p: Principal, perm: string, t: string, params: SqlParams): string {
  const scope = scopeOf(p, perm);
  if (!scope) return 'FALSE';
  if (scope === 'all') return 'TRUE';
  const me = params.add(p.id);
  const parts = [grantedCond('task', t, me)];
  if (scope === 'granted') return `(${parts.join(' OR ')})`;
  parts.push(taskOwnCond(t, me));
  if ((scope === 'team' || scope === 'department') && p.teamId) {
    const team = params.add(p.teamId);
    parts.push(`EXISTS (SELECT 1 FROM users tu WHERE tu.id IN (${t}.assignee_id, ${t}.backup_assignee_id) AND tu.team_id = ${team})`);
  }
  if (scope === 'department' && p.departmentId) {
    const dept = params.add(p.departmentId);
    parts.push(`EXISTS (SELECT 1 FROM users du WHERE du.id = ${t}.assignee_id AND du.department_id = ${dept})`);
  }
  return `(${parts.join(' OR ')})`;
}

/** Task gắn với PR mật: chỉ người tham gia task hoặc người được xem PR mật đó. */
export function taskAccessCond(p: Principal, perm: string, t: string, params: SqlParams): string {
  const read = taskScopeCond(p, 'task.read', t, params);
  const me = params.add(p.id);
  const conf = `(${t}.pr_id IS NULL OR ${taskOwnCond(t, me)} OR EXISTS (SELECT 1 FROM purchase_requests cp WHERE cp.id = ${t}.pr_id AND ${prConfidentialCond(p, 'cp', params)}))`;
  if (perm === 'task.read') return `(${read} AND ${conf})`;
  return `(${read} AND ${conf} AND ${taskScopeCond(p, perm, t, params)})`;
}

// ---------------- v0.2: Kế hoạch, TTMS, Hợp đồng ----------------

/** Phạm vi trên plan_items alias `a`: own = người tạo/PIC; team = người tạo/PIC cùng team; department = đơn vị yêu cầu. */
export function planScopeCond(p: Principal, perm: string, a: string, params: SqlParams): string {
  const scope = scopeOf(p, perm);
  if (!scope) return 'FALSE';
  if (scope === 'all') return 'TRUE';
  if (scope === 'granted') return 'FALSE';
  const me = params.add(p.id);
  const parts = [`(${a}.created_by = ${me} OR ${a}.pic_id = ${me})`];
  if ((scope === 'team' || scope === 'department') && p.teamId) {
    const team = params.add(p.teamId);
    parts.push(`EXISTS (SELECT 1 FROM users tu WHERE tu.id IN (${a}.pic_id, ${a}.created_by) AND tu.team_id = ${team})`);
  }
  if (scope === 'department' && p.departmentId) parts.push(`${a}.department_id = ${params.add(p.departmentId)}`);
  return `(${parts.join(' OR ')})`;
}

const ttmsOwnCond = (t: string, me: string) =>
  `(${t}.prepared_by = ${me} OR EXISTS (SELECT 1 FROM ttms_approvals ta WHERE ta.ttms_id = ${t}.id AND (ta.assigned_user_id = ${me} OR ta.decided_by = ${me})))`;

/** Phạm vi trên ttms alias `t`: own = người lập / người được giao duyệt; team/department theo người lập. */
export function ttmsScopeCond(p: Principal, perm: string, t: string, params: SqlParams): string {
  const scope = scopeOf(p, perm);
  if (!scope) return 'FALSE';
  if (scope === 'all') return 'TRUE';
  const me = params.add(p.id);
  const parts = [ttmsOwnCond(t, me)];
  if (scope === 'granted') return `(${parts.join(' OR ')})`;
  if ((scope === 'team' || scope === 'department') && p.teamId) {
    parts.push(`EXISTS (SELECT 1 FROM users tu WHERE tu.id = ${t}.prepared_by AND tu.team_id = ${params.add(p.teamId)})`);
  }
  if (scope === 'department' && p.departmentId) {
    parts.push(`EXISTS (SELECT 1 FROM users du WHERE du.id = ${t}.prepared_by AND du.department_id = ${params.add(p.departmentId)})`);
  }
  return `(${parts.join(' OR ')})`;
}

/** TTMS mật: chỉ người lập, người duyệt, hoặc có pr.read_confidential toàn bộ. */
export function ttmsAccessCond(p: Principal, perm: string, t: string, params: SqlParams): string {
  const read = ttmsScopeCond(p, 'ttms.read', t, params);
  const conf = scopeOf(p, 'pr.read_confidential') === 'all' ? 'TRUE' : `(NOT ${t}.is_confidential OR ${ttmsOwnCond(t, params.add(p.id))} OR ${breakGlassCond('ttms', t, params.add(p.id))})`;
  if (perm === 'ttms.read') return `(${read} AND ${conf})`;
  return `(${read} AND ${conf} AND ${ttmsScopeCond(p, perm, t, params)})`;
}

/** Quyền xem hợp đồng được cấp theo hồ sơ (còn hiệu lực). Level 3 chỉ áp dụng cho các phụ lục được liệt kê. */
export const contractGrantCond = (ct: string, me: string) =>
  `(EXISTS (SELECT 1 FROM contract_access_grants g WHERE g.contract_id = ${ct}.id AND g.user_id = ${me} AND g.can_view
            AND g.access_level IN (1,2) AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()))
    OR EXISTS (SELECT 1 FROM contract_access_grants g WHERE g.contract_id = ${ct}.parent_contract_id AND g.user_id = ${me} AND g.can_view
            AND g.access_level = 3 AND ${ct}.id = ANY(g.appendix_ids) AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())))`;

const contractOwnCond = (ct: string, me: string) => `(${ct}.created_by = ${me} OR ${ct}.owner_id = ${me})`;

/** Phạm vi theo vai trò trên contracts alias `ct` (không gồm quyền cấp theo hồ sơ). */
export function contractScopeCond(p: Principal, perm: string, ct: string, params: SqlParams): string {
  const scope = scopeOf(p, perm);
  if (!scope) return 'FALSE';
  if (scope === 'all') return 'TRUE';
  if (scope === 'granted') return 'FALSE';
  const me = params.add(p.id);
  const parts = [contractOwnCond(ct, me)];
  if ((scope === 'team' || scope === 'department') && p.teamId) {
    parts.push(`EXISTS (SELECT 1 FROM users tu WHERE tu.id IN (${ct}.created_by, ${ct}.owner_id) AND tu.team_id = ${params.add(p.teamId)})`);
  }
  if (scope === 'department' && p.departmentId) {
    parts.push(`EXISTS (SELECT 1 FROM users du WHERE du.id IN (${ct}.created_by, ${ct}.owner_id) AND du.department_id = ${params.add(p.departmentId)})`);
  }
  return `(${parts.join(' OR ')})`;
}

/** Xem được hợp đồng: (phạm vi vai trò contract.read AND (không mật OR người tham gia OR pr.read_confidential all)) OR quyền cấp theo hồ sơ. */
export function contractReadCond(p: Principal, ct: string, params: SqlParams): string {
  const me = params.add(p.id);
  const byRole = contractScopeCond(p, 'contract.read', ct, params);
  const conf = scopeOf(p, 'pr.read_confidential') === 'all' ? 'TRUE' : `(NOT ${ct}.is_confidential OR ${contractOwnCond(ct, me)} OR ${breakGlassCond('contract', ct, me)})`;
  return `((${byRole} AND ${conf}) OR ${contractGrantCond(ct, me)})`;
}
