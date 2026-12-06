/**
 * Gói mua sắm (Menu 06, Phase MN-5a, REQ-MN-029…034).
 *
 * Gói là đối tượng TỔNG HỢP: chỉ lưu thông tin quản lý gói và liên kết tới gói kế hoạch / PR.
 * Mọi số liệu PR, TTMS/PO, hợp đồng, thanh toán được đọc từ hồ sơ nguồn lúc truy vấn (không sao chép).
 *
 * Phạm vi xem (package.read):
 *  - all: mọi gói;
 *  - department: gói có đơn vị yêu cầu / tham gia / thụ hưởng là đơn vị của người dùng, cộng các gói "của mình";
 *  - team: gói có PIC / người tạo cùng tổ, cộng các gói "của mình";
 *  - own: gói mình là người tạo, PIC, quản lý mua sắm hoặc chuyên viên tham gia.
 *  Ngoài phạm vi trả 404 (chống IDOR).
 *
 * Số liệu tài chính (REQ-MN-034), không cộng trùng:
 *  - Ngân sách duyệt = tổng approved_amount_vnd của các gói kế hoạch liên kết (mỗi gói kế hoạch chỉ thuộc một gói).
 *  - Trong các PR liên kết, PR con có PR cha cũng liên kết thì không cộng thêm; mỗi PR "cao nhất" lấy cả cây con
 *    (PR con nằm trong ngân sách PR chính).
 *  - Giá trị TTMS/PO, hợp đồng, đã thanh toán lấy từ finance engine theo line item (mỗi đồng chỉ thuộc một line › một PR),
 *    nên TTMS, PO và hợp đồng không bị cộng như các khoản chi độc lập.
 *  - Chỉ hiện khi có pr.view_financial bao phủ gói (all; department/team cùng đơn vị yêu cầu; own khi là người của gói).
 */
import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import {
  contractReadCond, planScopeCond, prAccessCond, scopeOf, SqlParams, ttmsAccessCond, type Principal,
} from '../../core/rbac/policy.js';
import { diff, writeAudit } from '../../core/audit.js';
import type { AuditCtx } from '../pr/service.js';
import { rfqAccessCond } from '../rfq/access.js';
import { computeChain, figuresForPrSet, type ChainInput, type Figures } from '../finance/engine.js';
import { loadChainInput } from '../finance/loader.js';
import { packageTabs } from './tabs.js';

export const PACKAGE_NATURES = ['PROJECT', 'CENTRALIZED', 'CONSOLIDATED', 'STANDARD'] as const;
export const PACKAGE_STATUSES = ['PLANNING', 'IN_PROGRESS', 'ON_HOLD', 'AWAITING_CONTRACT', 'AWAITING_PAYMENT', 'COMPLETED', 'CANCELLED'] as const;
export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type PackageStatus = (typeof PACKAGE_STATUSES)[number];
/** Nhóm trạng thái dùng cho submenu. */
export const STAGES: Record<string, PackageStatus[]> = {
  ACTIVE: ['IN_PROGRESS', 'AWAITING_CONTRACT', 'AWAITING_PAYMENT', 'ON_HOLD'],
  AWAITING: ['AWAITING_CONTRACT', 'AWAITING_PAYMENT'],
};
/** Chậm tiến độ: chưa hoàn thành / huỷ mà đã quá ngày hoàn thành kế hoạch hoặc ngày go-live yêu cầu. */
export const DELAYED_SQL = (a: string) =>
  `(${a}.status NOT IN ('COMPLETED','CANCELLED') AND (${a}.planned_completion_date < CURRENT_DATE OR ${a}.required_golive_date < CURRENT_DATE))`;

const ownCond = (a: string, me: string) =>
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

type Row = Record<string, any>;

/** pr.view_financial có bao phủ gói không. */
export function canViewPackageFinancial(p: Principal, row: Row): boolean {
  const scope = scopeOf(p, 'pr.view_financial');
  if (!scope) return false;
  if (scope === 'all') return true;
  const mine = row.created_by === p.id || row.pic_id === p.id || row.procurement_manager_id === p.id
    || (row.purchaser_ids ?? []).includes(p.id);
  if (mine) return true;
  return (scope === 'department' || scope === 'team') && !!p.departmentId && p.departmentId === row.requesting_department_id;
}

export const PKG_SELECT = `g.id, g.code, g.name, g.package_type, pt.name_vi AS package_type_name, g.nature, g.fiscal_year,
  g.project_id, pj.code AS project_code, pj.name AS project_name, g.project_board, g.project_owner_id, po.full_name AS project_owner_name,
  g.budget_owner_department_id, bd.code AS budget_owner_department_code, bd.name_vi AS budget_owner_department_name,
  g.requesting_department_id, rd.code AS requesting_department_code, rd.name_vi AS requesting_department_name,
  g.participating_department_ids, g.beneficiary_department_ids, g.category_id, cat.code AS category_code, cat.name_vi AS category_name,
  g.purchase_type, g.expense_type, g.in_plan, g.scope, g.contingency_vnd, g.procurement_manager_id, pm.full_name AS procurement_manager_name,
  g.pic_id, pic.full_name AS pic_name, g.purchaser_ids, g.planned_start_date, g.actual_start_date, g.planned_completion_date,
  g.actual_completion_date, g.required_golive_date, g.progress_pct, g.sla_days, g.risk_level, g.status, g.remarks,
  ${DELAYED_SQL('g')} AS is_delayed,
  g.created_by, cb.full_name AS created_by_name, g.version, g.created_at, g.updated_at`;
export const PKG_JOINS = `FROM procurement_packages g
  JOIN departments rd ON rd.id = g.requesting_department_id
  LEFT JOIN departments bd ON bd.id = g.budget_owner_department_id
  LEFT JOIN package_types pt ON pt.code = g.package_type
  LEFT JOIN projects pj ON pj.id = g.project_id
  LEFT JOIN categories cat ON cat.id = g.category_id
  LEFT JOIN users po ON po.id = g.project_owner_id
  LEFT JOIN users pm ON pm.id = g.procurement_manager_id
  LEFT JOIN users pic ON pic.id = g.pic_id
  JOIN users cb ON cb.id = g.created_by`;

export async function loadPackage(c: DbClient, p: Principal, id: string, forUpdate = false): Promise<Row> {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(`SELECT ${PKG_SELECT} ${PKG_JOINS}
    WHERE g.id = ${idP} AND g.deleted_at IS NULL AND ${packageScopeCond(p, 'package.read', 'g', params)} ${forUpdate ? 'FOR UPDATE OF g' : ''}`,
  params.values);
  if (!r.rowCount) throw notFound('Package');
  return r.rows[0];
}

async function canManage(c: DbClient, p: Principal, id: string): Promise<boolean> {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(`SELECT 1 FROM procurement_packages g WHERE g.id = ${idP} AND ${packageScopeCond(p, 'package.manage', 'g', params)}`, params.values);
  return !!r.rowCount;
}

// ---------------- Số liệu tài chính ----------------

export interface PackageFinancials {
  approved_budget_vnd: string; contingency_vnd: string; allocated_vnd: string; in_approval_vnd: string;
  committed_vnd: string; ordered_vnd: string; paid_vnd: string; remaining_vnd: string | null; unallocated_vnd: string | null;
  plan_count: number; pr_count: number; pr_counted: number;
}

interface LinkData { plans: Map<string, string[]>; prs: Map<string, string[]>; planVnd: Map<string, bigint>; prBudget: Map<string, { vnd: bigint; cancelled: boolean }> }

async function loadLinks(c: DbClient, packageIds: string[]): Promise<LinkData> {
  const out: LinkData = { plans: new Map(), prs: new Map(), planVnd: new Map(), prBudget: new Map() };
  if (!packageIds.length) return out;
  const [pl, pr] = await Promise.all([
    c.query(`SELECT l.package_id, l.plan_item_id, pi.approved_amount_vnd FROM package_plan_links l
               JOIN plan_items pi ON pi.id = l.plan_item_id AND pi.deleted_at IS NULL WHERE l.package_id = ANY($1::uuid[])`, [packageIds]),
    c.query(`SELECT l.package_id, l.pr_id, x.budget_amount_vnd, x.status FROM package_pr_links l
               JOIN purchase_requests x ON x.id = l.pr_id AND x.deleted_at IS NULL WHERE l.package_id = ANY($1::uuid[])`, [packageIds]),
  ]);
  for (const r of pl.rows) {
    (out.plans.get(r.package_id) ?? out.plans.set(r.package_id, []).get(r.package_id)!).push(r.plan_item_id);
    out.planVnd.set(r.plan_item_id, BigInt(r.approved_amount_vnd ?? 0));
  }
  for (const r of pr.rows) {
    (out.prs.get(r.package_id) ?? out.prs.set(r.package_id, []).get(r.package_id)!).push(r.pr_id);
    out.prBudget.set(r.pr_id, { vnd: BigInt(r.budget_amount_vnd ?? 0), cancelled: r.status === 'CANCELLED' });
  }
  return out;
}

export function packageFinancials(pkg: Row, links: LinkData, chain: ChainInput, byPrOwn: Map<string, Figures>): PackageFinancials {
  const planIds = links.plans.get(pkg.id) ?? [];
  const prIds = links.prs.get(pkg.id) ?? [];
  const approved = planIds.reduce((s, id) => s + (links.planVnd.get(id) ?? 0n), 0n);
  const { effective, total } = figuresForPrSet(chain.prParent, byPrOwn, prIds);
  let allocated = 0n;
  for (const id of effective) { const b = links.prBudget.get(id); if (b && !b.cancelled) allocated += b.vnd; }
  const hasBudget = planIds.length > 0;
  return {
    approved_budget_vnd: String(approved), contingency_vnd: String(pkg.contingency_vnd ?? 0), allocated_vnd: String(allocated),
    in_approval_vnd: String(total.inApproval), committed_vnd: String(total.committed), ordered_vnd: String(total.ordered), paid_vnd: String(total.paid),
    // Còn lại = ngân sách duyệt - giá trị TTMS/PO đã duyệt; chưa phân bổ = ngân sách duyệt - ngân sách PR. Không có kế hoạch thì không tính.
    remaining_vnd: hasBudget ? String(approved - total.committed) : null,
    unallocated_vnd: hasBudget ? String(approved - allocated) : null,
    plan_count: planIds.length, pr_count: prIds.length, pr_counted: effective.size,
  };
}

/** Gắn số liệu tài chính (đã che theo quyền) cho danh sách gói. */
export async function withFinancials(c: DbClient, p: Principal, rows: Row[]): Promise<Row[]> {
  if (!rows.length) return rows;
  const [links, chain] = await Promise.all([loadLinks(c, rows.map((r) => r.id)), loadChainInput(c)]);
  const { byPrOwn } = computeChain(chain);
  return rows.map((r) => {
    const fin = packageFinancials(r, links, chain, byPrOwn);
    const canFin = canViewPackageFinancial(p, r);
    return {
      ...r, contingency_vnd: canFin ? r.contingency_vnd : null, can_view_financial: canFin,
      financials: canFin ? fin : null, plan_count: fin.plan_count, pr_count: fin.pr_count,
    };
  });
}

// ---------------- Chi tiết ----------------

export async function packageDetail(c: DbClient, p: Principal, id: string) {
  const pkg = await loadPackage(c, p, id);
  const [withFin] = await withFinancials(c, p, [pkg]);
  const canFin = withFin.can_view_financial as boolean;
  const money = (v: unknown) => (canFin ? v : null);
  const chain = await loadChainInput(c);
  const links = await loadLinks(c, [id]);
  const linkedPrs = links.prs.get(id) ?? [];
  const effective = figuresForPrSet(chain.prParent, new Map(), linkedPrs).effective;

  // Tập PR của gói: các PR liên kết và toàn bộ PR con / cháu của PR liên kết.
  const inSet = new Map<string, string | null>(); // pr -> PR liên kết đại diện (null nếu chính nó được liên kết)
  const linkedSet = new Set(linkedPrs);
  for (const [pr] of chain.prParent) {
    let cur: string | null = pr;
    for (let guard = 0; cur && guard < 11; guard++) {
      if (linkedSet.has(cur)) { inSet.set(pr, cur === pr ? null : cur); break; }
      cur = chain.prParent.get(cur) ?? null;
    }
  }
  const prIds = [...inSet.keys()];

  // Gói kế hoạch
  const planIds = links.plans.get(id) ?? [];
  let plans: Row[] = [];
  if (planIds.length) {
    const params = new SqlParams();
    const ids = params.add(planIds);
    plans = (await c.query(`SELECT pi.id, pi.code, pi.name, pi.fiscal_year, pi.status, pi.expense_type, pi.approved_amount_vnd,
        pi.planned_completion_date, b.code AS budget_code, d.code AS department_code
        FROM plan_items pi JOIN departments d ON d.id = pi.department_id LEFT JOIN budgets b ON b.id = pi.budget_id
       WHERE pi.id = ANY(${ids}::uuid[]) AND pi.deleted_at IS NULL AND ${planScopeCond(p, 'plan.read', 'pi', params)} ORDER BY pi.code`, params.values)).rows
      .map((r) => ({ ...r, approved_amount_vnd: money(r.approved_amount_vnd) }));
  }

  // PR (TTNS/PR, PR chính / PR con)
  let prs: Row[] = [];
  if (prIds.length) {
    const params = new SqlParams();
    const ids = params.add(prIds);
    prs = (await c.query(`SELECT x.id, x.code, x.pr_no, COALESCE(t.ttns_no, x.ttns_ref) AS ttns_no, x.title, x.parent_id, pp.code AS parent_code,
        x.status, x.split_criteria, d.code AS department_code, pic.full_name AS pic_name, x.ttns_approved_date, x.received_date, x.accepted_date,
        (SELECT min(a.changed_at) FROM assignment_history a WHERE a.entity = 'pr' AND a.entity_id = x.id AND a.field = 'pic_id') AS assigned_at,
        x.budget_amount_vnd, x.progress
        FROM purchase_requests x JOIN departments d ON d.id = x.department_id LEFT JOIN users pic ON pic.id = x.pic_id
        LEFT JOIN purchase_requests pp ON pp.id = x.parent_id LEFT JOIN ttns_records t ON t.id = x.ttns_id
       WHERE x.id = ANY(${ids}::uuid[]) AND x.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'x', params)}
       ORDER BY COALESCE(pp.code, x.code), x.parent_id NULLS FIRST, x.code`, params.values)).rows.map((r) => ({
      ...r, budget_amount_vnd: money(r.budget_amount_vnd), linked: linkedSet.has(r.id), counted: effective.has(r.id),
      via_pr_id: inSet.get(r.id) ?? null,
    }));
  }
  const readablePr = new Set(prs.map((r) => r.id));

  // Hàng hoá / dịch vụ (line item của PR đọc được)
  let lines: Row[] = [];
  if (readablePr.size) {
    lines = (await c.query(`SELECT li.id, li.pr_id, x.code AS pr_code, li.line_no, li.item_name, li.uom, li.quantity, li.est_unit_price,
        li.est_amount_vnd, li.brand, li.model, li.sku
        FROM pr_line_items li JOIN purchase_requests x ON x.id = li.pr_id
       WHERE li.pr_id = ANY($1::uuid[]) AND li.deleted_at IS NULL ORDER BY x.code, li.line_no`, [[...readablePr]])).rows
      .map((r) => ({ ...r, est_unit_price: money(r.est_unit_price), est_amount_vnd: money(r.est_amount_vnd) }));
  }

  // RFx
  let rfx: Row[] = [];
  if (prIds.length) {
    const params = new SqlParams();
    const ids = params.add(prIds);
    rfx = (await c.query(`SELECT r.id, r.code, r.kind, r.title, r.status, r.due_date, x.code AS pr_code, v.name AS awarded_vendor_name
        FROM rfqs r JOIN purchase_requests x ON x.id = r.pr_id LEFT JOIN vendors v ON v.id = r.awarded_vendor_id
       WHERE r.pr_id = ANY(${ids}::uuid[]) AND ${rfqAccessCond(p, 'r', params)} ORDER BY r.created_at`, params.values)).rows;
  }

  // TTMS/PO: phần giá trị thuộc gói = tổng dòng TTMS trỏ tới line của PR trong gói.
  let ttms: Row[] = [];
  let ttmsHidden = 0;
  if (prIds.length) {
    const all = await c.query(`SELECT DISTINCT tl.ttms_id FROM ttms_lines tl JOIN pr_line_items li ON li.id = tl.pr_line_id
      WHERE li.pr_id = ANY($1::uuid[])`, [prIds]);
    const allIds = all.rows.map((r) => r.ttms_id);
    if (allIds.length) {
      const params = new SqlParams();
      const ids = params.add(allIds);
      const setP = params.add(prIds);
      ttms = (await c.query(`SELECT t.id, t.code, t.title, t.status, t.submitted_at, t.approved_at, t.total_vnd,
          (SELECT COALESCE(sum(tl.total_vnd),0) FROM ttms_lines tl JOIN pr_line_items li ON li.id = tl.pr_line_id
            WHERE tl.ttms_id = t.id AND li.pr_id = ANY(${setP}::uuid[])) AS package_vnd
          FROM ttms t WHERE t.id = ANY(${ids}::uuid[]) AND ${ttmsAccessCond(p, 'ttms.read', 't', params)} ORDER BY t.code`, params.values)).rows
        .map((r) => ({ ...r, total_vnd: money(r.total_vnd), package_vnd: money(r.package_vnd) }));
      ttmsHidden = allIds.length - ttms.length;
    }
  }

  // Hợp đồng / PO và lịch thanh toán
  let contracts: Row[] = [];
  let contractsHidden = 0;
  let payments: Row[] = [];
  const canValue = canFin && !!scopeOf(p, 'contract.view_value');
  if (prIds.length) {
    const all = await c.query(`SELECT DISTINCT cl.contract_id FROM contract_lines cl JOIN ttms_lines tl ON tl.id = cl.ttms_line_id
      JOIN pr_line_items li ON li.id = tl.pr_line_id JOIN contracts ct ON ct.id = cl.contract_id
      WHERE li.pr_id = ANY($1::uuid[]) AND ct.deleted_at IS NULL`, [prIds]);
    const allIds = all.rows.map((r) => r.contract_id);
    if (allIds.length) {
      const params = new SqlParams();
      const ids = params.add(allIds);
      const setP = params.add(prIds);
      contracts = (await c.query(`SELECT ct.id, ct.code, ct.contract_no, ct.title, ct.doc_type, ct.status, ct.signed_date, ct.effective_date,
          ct.expiry_date, v.id AS vendor_id, v.name AS vendor_name, ct.total_vnd,
          (SELECT COALESCE(sum(cl.total_vnd),0) FROM contract_lines cl JOIN ttms_lines tl ON tl.id = cl.ttms_line_id
             JOIN pr_line_items li ON li.id = tl.pr_line_id WHERE cl.contract_id = ct.id AND li.pr_id = ANY(${setP}::uuid[])) AS package_vnd
          FROM contracts ct JOIN vendors v ON v.id = ct.vendor_id
         WHERE ct.id = ANY(${ids}::uuid[]) AND ${contractReadCond(p, 'ct', params)} ORDER BY ct.code`, params.values)).rows
        .map((r) => ({ ...r, total_vnd: canValue ? r.total_vnd : null, package_vnd: canValue ? r.package_vnd : null }));
      contractsHidden = allIds.length - contracts.length;
      if (contracts.length && scopeOf(p, 'payment.read')) {
        payments = (await c.query(`SELECT m.id, m.code, m.contract_id, ct.code AS contract_code, m.seq, m.description, m.planned_date,
            m.planned_total_vnd, m.is_cancelled, m.trigger_type, m.due_basis, s.due_date,
            (SELECT COALESCE(sum(CASE WHEN py.payment_type = 'REFUND' THEN -py.amount_vnd ELSE py.amount_vnd END),0)
               FROM payments py WHERE py.milestone_id = m.id AND py.status = 'PAID') AS paid_vnd
            FROM payment_milestones m JOIN contracts ct ON ct.id = m.contract_id JOIN payment_milestone_schedule s ON s.milestone_id = m.id
           WHERE m.contract_id = ANY($1::uuid[]) ORDER BY ct.code, m.seq`, [contracts.map((r) => r.id)])).rows
          .map((r) => ({ ...r, planned_total_vnd: canValue ? r.planned_total_vnd : null, paid_vnd: canValue ? r.paid_vnd : null }));
      }
    }
  }

  // Nhà cung cấp: từ hợp đồng, dòng TTMS và RFx đã chọn (chỉ hồ sơ đọc được).
  const vendors = new Map<string, Row>();
  for (const ct of contracts) vendors.set(ct.vendor_id, { id: ct.vendor_id, name: ct.vendor_name, source: 'CONTRACT' });
  if (ttms.length) {
    const r = await c.query(`SELECT DISTINCT v.id, v.name FROM ttms_lines tl JOIN vendors v ON v.id = tl.vendor_id
      JOIN pr_line_items li ON li.id = tl.pr_line_id WHERE tl.ttms_id = ANY($1::uuid[]) AND li.pr_id = ANY($2::uuid[])`,
    [ttms.map((t) => t.id), prIds]);
    for (const v of r.rows) if (!vendors.has(v.id)) vendors.set(v.id, { id: v.id, name: v.name, source: 'TTMS' });
  }
  if (rfx.length) {
    const r = await c.query(`SELECT DISTINCT v.id, v.name FROM rfqs r JOIN vendors v ON v.id = r.awarded_vendor_id WHERE r.id = ANY($1::uuid[])`,
      [rfx.map((x) => x.id)]);
    for (const v of r.rows) if (!vendors.has(v.id)) vendors.set(v.id, { id: v.id, name: v.name, source: 'RFX' });
  }

  // Lịch sử thay đổi của chính gói (không hiện dữ liệu trước / sau để không lộ số liệu tài chính).
  const history = (await c.query(`SELECT occurred_at, actor_username, action FROM audit_logs
    WHERE entity = 'procurement_package' AND entity_id = $1 ORDER BY occurred_at DESC, id DESC LIMIT 200`, [id])).rows;

  const names = await c.query(`SELECT id, full_name FROM users WHERE id = ANY($1::uuid[])`, [pkg.purchaser_ids ?? []]);
  const deps = await c.query(`SELECT id, code, name_vi FROM departments WHERE id = ANY($1::uuid[])`,
    [[...(pkg.participating_department_ids ?? []), ...(pkg.beneficiary_department_ids ?? [])]]);
  const depOf = (ids: string[]) => ids.map((d) => deps.rows.find((x) => x.id === d)).filter(Boolean);

  const tabs = await packageTabs(c, p, pkg, {
    prIds: [...readablePr], ttmsIds: ttms.map((t) => t.id), contractIds: contracts.map((x) => x.id), canFin,
  });

  return {
    ...withFin,
    ...tabs,
    purchasers: (pkg.purchaser_ids ?? []).map((u: string) => names.rows.find((x) => x.id === u)).filter(Boolean),
    participating_departments: depOf(pkg.participating_department_ids ?? []),
    beneficiary_departments: depOf(pkg.beneficiary_department_ids ?? []),
    can_manage: await canManage(c, p, id),
    plans: { items: plans, hidden: planIds.length - plans.length },
    prs: { items: prs, hidden: prIds.length - prs.length },
    lines, rfx,
    ttms: { items: ttms, hidden: ttmsHidden },
    contracts: { items: contracts, hidden: contractsHidden },
    payments, vendors: [...vendors.values()], history,
  };
}

// ---------------- Ghi ----------------

export interface PackageInput {
  name?: string; package_type?: string | null; nature?: string; fiscal_year?: number; project_id?: string | null; project_board?: string | null;
  project_owner_id?: string | null; budget_owner_department_id?: string | null; requesting_department_id?: string;
  participating_department_ids?: string[]; beneficiary_department_ids?: string[]; category_id?: string | null; purchase_type?: string | null;
  expense_type?: string | null; in_plan?: boolean; scope?: string | null; contingency_vnd?: string; procurement_manager_id?: string | null;
  pic_id?: string | null; purchaser_ids?: string[]; planned_start_date?: string | null; actual_start_date?: string | null;
  planned_completion_date?: string | null; actual_completion_date?: string | null; required_golive_date?: string | null;
  progress_pct?: number; sla_days?: number | null; risk_level?: string; status?: string; remarks?: string | null;
}

const FIELDS: (keyof PackageInput)[] = ['name', 'package_type', 'nature', 'fiscal_year', 'project_id', 'project_board', 'project_owner_id',
  'budget_owner_department_id', 'requesting_department_id', 'participating_department_ids', 'beneficiary_department_ids', 'category_id',
  'purchase_type', 'expense_type', 'in_plan', 'scope', 'contingency_vnd', 'procurement_manager_id', 'pic_id', 'purchaser_ids',
  'planned_start_date', 'actual_start_date', 'planned_completion_date', 'actual_completion_date', 'required_golive_date', 'progress_pct',
  'sla_days', 'risk_level', 'status', 'remarks'];

async function validateRefs(c: DbClient, input: PackageInput) {
  const users = [input.project_owner_id, input.procurement_manager_id, input.pic_id, ...(input.purchaser_ids ?? [])].filter((x): x is string => !!x);
  if (users.length) {
    const r = await c.query(`SELECT count(DISTINCT id)::int AS n FROM users WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL AND status = 'active'`, [users]);
    if (r.rows[0].n !== new Set(users).size) throw badRequest('INVALID_USER', 'Every person on the package must be an active user');
  }
  const deps = [input.budget_owner_department_id, input.requesting_department_id, ...(input.participating_department_ids ?? []),
    ...(input.beneficiary_department_ids ?? [])].filter((x): x is string => !!x);
  if (deps.length) {
    const r = await c.query(`SELECT count(DISTINCT id)::int AS n FROM departments WHERE id = ANY($1::uuid[])`, [deps]);
    if (r.rows[0].n !== new Set(deps).size) throw badRequest('INVALID_DEPARTMENT', 'Unknown department');
  }
  if (input.package_type) {
    const r = await c.query('SELECT 1 FROM package_types WHERE code = $1 AND is_active', [input.package_type]);
    if (!r.rowCount) throw badRequest('INVALID_PACKAGE_TYPE', 'Unknown or inactive package type');
  }
  if (input.project_id) {
    const r = await c.query('SELECT 1 FROM projects WHERE id = $1', [input.project_id]);
    if (!r.rowCount) throw badRequest('INVALID_PROJECT', 'Unknown project');
  }
  if (input.category_id) {
    const r = await c.query('SELECT 1 FROM categories WHERE id = $1', [input.category_id]);
    if (!r.rowCount) throw badRequest('INVALID_CATEGORY', 'Unknown category');
  }
}

function assertConsistent(row: Row) {
  if (row.nature === 'PROJECT' && !row.project_id && !row.project_board) {
    throw unprocessable('PROJECT_REQUIRED', 'A project package needs a project or a project board');
  }
  if (row.status === 'COMPLETED' && !row.actual_completion_date) {
    throw unprocessable('COMPLETION_DATE_REQUIRED', 'A completed package needs the actual completion date');
  }
  const before = (a?: string | null, b?: string | null) => !!a && !!b && String(b) < String(a);
  if (before(row.planned_start_date, row.planned_completion_date) || before(row.actual_start_date, row.actual_completion_date)) {
    throw unprocessable('INVALID_DATES', 'The completion date is before the start date');
  }
}

const dateStr = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);

export async function createPackage(c: DbClient, p: Principal, input: PackageInput & { name: string }, ctx: AuditCtx) {
  const scope = scopeOf(p, 'package.manage');
  if (!scope) throw forbidden('Missing permission package.manage');
  const departmentId = input.requesting_department_id ?? p.departmentId;
  if (!departmentId) throw badRequest('DEPARTMENT_REQUIRED', 'requesting_department_id is required');
  if (input.contingency_vnd && BigInt(input.contingency_vnd) > 0n && !scopeOf(p, 'pr.view_financial')) {
    throw forbidden('Setting the contingency requires pr.view_financial', 'FINANCIAL_NOT_ALLOWED');
  }
  const status = input.status ?? 'PLANNING';
  if (status === 'CANCELLED') throw badRequest('INVALID_STATUS', 'A new package cannot be cancelled');
  const row = { ...input, requesting_department_id: departmentId, status, nature: input.nature ?? 'STANDARD' };
  assertConsistent(row);
  await validateRefs(c, row);
  const year = input.fiscal_year ?? new Date().getFullYear();
  const n = await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ('package', $1, 1)
    ON CONFLICT (kind, year) DO UPDATE SET last_no = code_counters.last_no + 1 RETURNING last_no`, [year]);
  const code = `PKG-${year}-${String(n.rows[0].last_no).padStart(4, '0')}`;
  const r = await c.query(
    `INSERT INTO procurement_packages (code, name, package_type, nature, fiscal_year, project_id, project_board, project_owner_id,
       budget_owner_department_id, requesting_department_id, participating_department_ids, beneficiary_department_ids, category_id,
       purchase_type, expense_type, in_plan, scope, contingency_vnd, procurement_manager_id, pic_id, purchaser_ids, planned_start_date,
       actual_start_date, planned_completion_date, actual_completion_date, required_golive_date, progress_pct, sla_days, risk_level,
       status, remarks, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::numeric,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$32)
     RETURNING id`,
    [code, input.name.trim(), input.package_type ?? null, row.nature, year, input.project_id ?? null, input.project_board ?? null,
     input.project_owner_id ?? null, input.budget_owner_department_id ?? null, departmentId, input.participating_department_ids ?? [],
     input.beneficiary_department_ids ?? [], input.category_id ?? null, input.purchase_type ?? null, input.expense_type ?? null,
     input.in_plan ?? true, input.scope ?? null, input.contingency_vnd ?? '0', input.procurement_manager_id ?? null,
     // Người tạo có phạm vi own thì mặc định là PIC để còn quản lý được gói.
     input.pic_id ?? (scope === 'all' ? null : p.id), input.purchaser_ids ?? [], input.planned_start_date ?? null,
     input.actual_start_date ?? null, input.planned_completion_date ?? null, input.actual_completion_date ?? null,
     input.required_golive_date ?? null, input.progress_pct ?? 0, input.sla_days ?? null, input.risk_level ?? 'LOW', status,
     input.remarks ?? null, p.id]);
  const id = r.rows[0].id as string;
  if (!(await canManage(c, p, id))) throw forbidden('You cannot create a package outside your scope', 'PACKAGE_SCOPE');
  const saved = await loadPackage(c, p, id);
  await writeAudit(c, { ...ctx, action: 'package.created', entity: 'procurement_package', entityId: id, after: auditRow(saved) });
  return saved;
}

function auditRow(row: Row) {
  const out: Row = {};
  for (const f of ['code', ...FIELDS] as string[]) out[f] = dateStr(row[f]);
  return out;
}

export async function loadForWrite(c: DbClient, p: Principal, id: string) {
  const cur = await loadPackage(c, p, id, true);
  if (!(await canManage(c, p, id))) throw forbidden('Missing permission package.manage on this package');
  return cur;
}

export async function updatePackage(c: DbClient, p: Principal, id: string, input: PackageInput & { version: number }, ctx: AuditCtx) {
  const cur = await loadForWrite(c, p, id);
  if (cur.version !== input.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: cur.version });
  if (cur.status === 'CANCELLED') throw conflict('PACKAGE_LOCKED', 'A cancelled package can no longer be edited');
  const changes: Row = {};
  for (const f of FIELDS) {
    const v = input[f];
    if (v === undefined) continue;
    const old = dateStr(cur[f]);
    const same = Array.isArray(v) ? JSON.stringify(v) === JSON.stringify(old ?? [])
      : f === 'contingency_vnd' ? BigInt(v as string) === BigInt(cur.contingency_vnd ?? 0) : v === old;
    if (!same) changes[f] = v;
  }
  if ('contingency_vnd' in changes && !canViewPackageFinancial(p, cur)) {
    throw forbidden('Changing the contingency requires pr.view_financial on this package', 'FINANCIAL_NOT_ALLOWED');
  }
  if (!Object.keys(changes).length) return cur;
  const next = { ...cur, ...changes };
  assertConsistent(next);
  await validateRefs(c, changes);
  const params = new SqlParams();
  const sets = Object.entries(changes).map(([k, v]) => `${k} = ${params.add(v)}${k === 'contingency_vnd' ? '::numeric' : ''}`);
  sets.push(`updated_by = ${params.add(p.id)}`, 'version = version + 1', 'updated_at = now()');
  await c.query(`UPDATE procurement_packages SET ${sets.join(', ')} WHERE id = ${params.add(id)}`, params.values);
  const saved = await loadPackage(c, p, id);
  await writeAudit(c, { ...ctx, action: 'package.updated', entity: 'procurement_package', entityId: id, ...diff(auditRow(cur), auditRow(saved)) });
  return saved;
}

export async function deletePackage(c: DbClient, p: Principal, id: string, version: number, ctx: AuditCtx) {
  const cur = await loadForWrite(c, p, id);
  if (cur.version !== version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: cur.version });
  const links = await c.query(`SELECT (SELECT count(*) FROM package_plan_links WHERE package_id = $1)::int
    + (SELECT count(*) FROM package_pr_links WHERE package_id = $1)::int AS n`, [id]);
  if (cur.status !== 'PLANNING' || links.rows[0].n > 0) {
    throw unprocessable('PACKAGE_IN_USE', 'Only a package in planning without linked plans or PRs can be deleted; cancel it instead');
  }
  await c.query('UPDATE procurement_packages SET deleted_at = now(), deleted_by = $2, version = version + 1 WHERE id = $1', [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'package.deleted', entity: 'procurement_package', entityId: id, before: auditRow(cur) });
}

// ---------------- Liên kết ----------------

export async function linkPlan(c: DbClient, p: Principal, id: string, planId: string, ctx: AuditCtx) {
  const cur = await loadForWrite(c, p, id);
  if (cur.status === 'CANCELLED') throw conflict('PACKAGE_LOCKED', 'A cancelled package can no longer be edited');
  const params = new SqlParams();
  const idP = params.add(planId);
  const plan = await c.query(`SELECT pi.code, pi.status FROM plan_items pi WHERE pi.id = ${idP} AND pi.deleted_at IS NULL
    AND ${planScopeCond(p, 'plan.read', 'pi', params)} FOR UPDATE OF pi`, params.values);
  if (!plan.rowCount) throw badRequest('INVALID_PLAN', 'Unknown plan package');
  if (['REJECTED', 'CANCELLED'].includes(plan.rows[0].status)) throw unprocessable('PLAN_CLOSED', `The plan package is ${plan.rows[0].status}`);
  const other = await c.query(`SELECT g.code FROM package_plan_links l JOIN procurement_packages g ON g.id = l.package_id
    WHERE l.plan_item_id = $1 AND l.package_id <> $2`, [planId, id]);
  if (other.rowCount) {
    throw unprocessable('PLAN_IN_OTHER_PACKAGE', 'The plan package already belongs to another procurement package', { package_code: other.rows[0].code });
  }
  const r = await c.query(`INSERT INTO package_plan_links (package_id, plan_item_id, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, planId, p.id]);
  if (r.rowCount) {
    await touch(c, p, id);
    await writeAudit(c, { ...ctx, action: 'package.plan_linked', entity: 'procurement_package', entityId: id, after: { plan_item_id: planId, plan_code: plan.rows[0].code } });
  }
}

export async function unlinkPlan(c: DbClient, p: Principal, id: string, planId: string, ctx: AuditCtx) {
  await loadForWrite(c, p, id);
  const r = await c.query('DELETE FROM package_plan_links WHERE package_id = $1 AND plan_item_id = $2', [id, planId]);
  if (!r.rowCount) throw notFound('Link');
  await touch(c, p, id);
  await writeAudit(c, { ...ctx, action: 'package.plan_unlinked', entity: 'procurement_package', entityId: id, before: { plan_item_id: planId } });
}

export async function linkPr(c: DbClient, p: Principal, id: string, prId: string, ctx: AuditCtx) {
  const cur = await loadForWrite(c, p, id);
  if (cur.status === 'CANCELLED') throw conflict('PACKAGE_LOCKED', 'A cancelled package can no longer be edited');
  const params = new SqlParams();
  const idP = params.add(prId);
  const pr = await c.query(`SELECT x.code, x.status FROM purchase_requests x WHERE x.id = ${idP} AND x.deleted_at IS NULL
    AND ${prAccessCond(p, 'pr.read', 'x', params)}`, params.values);
  if (!pr.rowCount) throw badRequest('INVALID_PR', 'Unknown PR');
  if (pr.rows[0].status === 'CANCELLED') throw unprocessable('PR_CANCELLED', 'A cancelled PR cannot be linked');
  // Khoá theo cây PR (PR gốc) để hai giao dịch không cùng đưa PR cha và PR con vào hai gói khác nhau.
  const root = await c.query(`WITH RECURSIVE up AS (
      SELECT id, parent_id, 0 AS d FROM purchase_requests WHERE id = $1
      UNION ALL SELECT x.id, x.parent_id, up.d + 1 FROM purchase_requests x JOIN up ON x.id = up.parent_id WHERE up.d < 10)
    SELECT id FROM up WHERE parent_id IS NULL LIMIT 1`, [prId]);
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('package-pr-tree:' || $1))`, [root.rows[0]?.id ?? prId]);
  const clash = await c.query(`WITH RECURSIVE up AS (
      SELECT id, parent_id, 0 AS d FROM purchase_requests WHERE id = $1
      UNION ALL SELECT x.id, x.parent_id, up.d + 1 FROM purchase_requests x JOIN up ON x.id = up.parent_id WHERE up.d < 10),
    down AS (
      SELECT id, 0 AS d FROM purchase_requests WHERE id = $1
      UNION ALL SELECT x.id, down.d + 1 FROM purchase_requests x JOIN down ON x.parent_id = down.id WHERE down.d < 10)
    SELECT g.code AS package_code, x.code AS pr_code FROM package_pr_links l
      JOIN procurement_packages g ON g.id = l.package_id JOIN purchase_requests x ON x.id = l.pr_id
     WHERE l.package_id <> $2 AND l.pr_id IN (SELECT id FROM up UNION SELECT id FROM down) LIMIT 1`, [prId, id]);
  if (clash.rowCount) {
    // Không nêu mã gói / PR khác vì người dùng có thể không có quyền xem chúng.
    throw unprocessable('PR_TREE_IN_OTHER_PACKAGE',
      'This PR, its parent PR or one of its child PRs already belongs to another procurement package (no double counting)');
  }
  const r = await c.query('INSERT INTO package_pr_links (package_id, pr_id, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, prId, p.id]);
  if (r.rowCount) {
    await touch(c, p, id);
    await writeAudit(c, { ...ctx, action: 'package.pr_linked', entity: 'procurement_package', entityId: id, after: { pr_id: prId, pr_code: pr.rows[0].code } });
  }
}

export async function unlinkPr(c: DbClient, p: Principal, id: string, prId: string, ctx: AuditCtx) {
  await loadForWrite(c, p, id);
  const r = await c.query('DELETE FROM package_pr_links WHERE package_id = $1 AND pr_id = $2', [id, prId]);
  if (!r.rowCount) throw notFound('Link');
  await touch(c, p, id);
  await writeAudit(c, { ...ctx, action: 'package.pr_unlinked', entity: 'procurement_package', entityId: id, before: { pr_id: prId } });
}

async function touch(c: DbClient, p: Principal, id: string) {
  await c.query('UPDATE procurement_packages SET version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1', [id, p.id]);
}
