/**
 * Gói mua sắm, Phase MN-5b: các tab còn lại và Tổng quan gói.
 *
 * - Phê duyệt / Giao hàng & nghiệm thu / Công việc / Tài liệu: ĐỌC từ hồ sơ nguồn (PR, TTMS, hợp đồng) mà người xem đọc được.
 * - Mốc tiến độ / Rủi ro: dữ liệu quản lý của chính gói (package_milestones, package_risks), sửa theo package.manage.
 * - Savings của gói: tổng hợp từ các RFx đã trao thầu thuộc PR của gói (tính lúc đọc, không lưu bản sao), theo tiền tệ.
 * - Tài liệu: chỉ trả metadata; tải file vẫn đi qua /documents với kiểm tra quyền của hồ sơ gốc.
 */
import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import { SqlParams, taskAccessCond, type Principal } from '../../core/rbac/policy.js';
import { writeAudit } from '../../core/audit.js';
import { assertActiveUser, type AuditCtx } from '../pr/service.js';
import { rfqSavings } from '../rfq/routes.js';
import { costAvoidancePolicy } from '../rfq/eligibility.js';
import { DELAYED_SQL, packageScopeCond, PACKAGE_STATUSES, withFinancials } from './service.js';

type Row = Record<string, any>;
const cents = (v: unknown) => { const [i, f = ''] = String(v ?? '0').split('.'); const neg = i.startsWith('-'); const n = BigInt(i.replace('-', '') || '0') * 100n + BigInt((f + '00').slice(0, 2)); return neg ? -n : n; };
const money = (c: bigint) => `${c < 0n ? '-' : ''}${(c < 0n ? -c : c) / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`;

export interface TabSources { prIds: string[]; ttmsIds: string[]; contractIds: string[]; canFin: boolean }

export async function packageTabs(c: DbClient, p: Principal, pkg: Row, src: TabSources) {
  const id = pkg.id as string;
  const today = new Date().toISOString().slice(0, 10);

  // Phê duyệt: các bước duyệt PR và TTMS (đã lọc theo quyền đọc hồ sơ nguồn ở bước gọi).
  const approvals: Row[] = [];
  if (src.prIds.length) {
    approvals.push(...(await c.query(`SELECT 'PR' AS source, x.id AS source_id, x.code AS source_code, a.round_no, NULL::varchar AS stage, a.step_no,
        a.required_role_code, a.status, u.full_name AS approver_name, a.comment, a.decided_at, a.created_at
        FROM pr_approvals a JOIN purchase_requests x ON x.id = a.pr_id LEFT JOIN users u ON u.id = a.approver_id
       WHERE a.pr_id = ANY($1::uuid[]) AND a.status <> 'superseded' ORDER BY x.code, a.round_no, a.step_no`, [src.prIds])).rows);
  }
  if (src.ttmsIds.length) {
    approvals.push(...(await c.query(`SELECT 'TTMS' AS source, t.id AS source_id, t.code AS source_code, a.round_no, a.stage, a.step_no,
        a.required_role_code, a.status, u.full_name AS approver_name, a.comment, a.decided_at, a.created_at
        FROM ttms_approvals a JOIN ttms t ON t.id = a.ttms_id LEFT JOIN users u ON u.id = a.decided_by
       WHERE a.ttms_id = ANY($1::uuid[]) AND a.status <> 'superseded' ORDER BY t.code, a.round_no, a.stage, a.step_no`, [src.ttmsIds])).rows);
  }

  // Giao hàng & nghiệm thu
  let deliveries: Row[] = [];
  let acceptances: Row[] = [];
  if (src.contractIds.length) {
    deliveries = (await c.query(`SELECT d.id, d.code, d.contract_id, ct.code AS contract_code, d.delivery_date, d.delivered_by, d.status,
        (SELECT count(*)::int FROM delivery_lines dl WHERE dl.delivery_id = d.id) AS line_count
        FROM deliveries d JOIN contracts ct ON ct.id = d.contract_id WHERE d.contract_id = ANY($1::uuid[]) ORDER BY d.delivery_date, d.code`, [src.contractIds])).rows;
    acceptances = (await c.query(`SELECT a.id, a.code, a.contract_id, ct.code AS contract_code, a.milestone_id, m.code AS milestone_code, a.acceptance_type,
        a.status, a.created_at, a.decided_at, u.full_name AS decided_by_name
        FROM acceptances a JOIN contracts ct ON ct.id = a.contract_id LEFT JOIN payment_milestones m ON m.id = a.milestone_id
        LEFT JOIN users u ON u.id = a.decided_by WHERE a.contract_id = ANY($1::uuid[]) ORDER BY a.created_at`, [src.contractIds])).rows;
  }

  // Công việc: task gắn PR của gói, lọc thêm theo quyền đọc task.
  let tasks: Row[] = [];
  if (src.prIds.length) {
    const params = new SqlParams();
    const ids = params.add(src.prIds);
    tasks = (await c.query(`SELECT t.id, t.code, t.title, t.status, t.priority, t.deadline, t.completed_date, t.progress, x.code AS pr_code,
        u.full_name AS assignee_name, (t.deadline < CURRENT_DATE AND t.status NOT IN ('done','cancelled')) AS overdue
        FROM tasks t JOIN purchase_requests x ON x.id = t.pr_id LEFT JOIN users u ON u.id = t.assignee_id
       WHERE t.pr_id = ANY(${ids}::uuid[]) AND t.deleted_at IS NULL AND ${taskAccessCond(p, 'task.read', 't', params)}
       ORDER BY t.deadline NULLS LAST, t.code`, params.values)).rows;
  }

  // Mốc tiến độ: mốc của gói + mốc hệ thống suy ra từ hồ sơ nguồn (chỉ đọc).
  const manual = (await c.query(`SELECT m.id, m.name, m.planned_date, m.actual_date, m.owner_id, u.full_name AS owner_name, m.note, m.version,
      (m.actual_date IS NULL AND m.planned_date < CURRENT_DATE) AS overdue,
      CASE WHEN m.actual_date IS NOT NULL THEN GREATEST(m.actual_date - m.planned_date, 0) WHEN m.planned_date < CURRENT_DATE THEN CURRENT_DATE - m.planned_date ELSE 0 END AS delay_days
      FROM package_milestones m LEFT JOIN users u ON u.id = m.owner_id WHERE m.package_id = $1 AND m.deleted_at IS NULL ORDER BY m.planned_date, m.name`, [id])).rows;
  const system: Row[] = [
    { key: 'PACKAGE_START', planned_date: pkg.planned_start_date ?? null, actual_date: pkg.actual_start_date ?? null },
    { key: 'PACKAGE_GOLIVE', planned_date: pkg.required_golive_date ?? null, actual_date: null },
    { key: 'PACKAGE_COMPLETION', planned_date: pkg.planned_completion_date ?? null, actual_date: pkg.actual_completion_date ?? null },
  ];
  if (src.prIds.length) {
    const r = (await c.query(`SELECT min(received_date) AS received, min(accepted_date) AS accepted FROM purchase_requests WHERE id = ANY($1::uuid[])`, [src.prIds])).rows[0];
    system.push({ key: 'PR_RECEIVED', planned_date: null, actual_date: r.received }, { key: 'PR_ACCEPTED', planned_date: null, actual_date: r.accepted });
  }
  if (src.ttmsIds.length) {
    const r = (await c.query(`SELECT max(approved_at)::date AS approved FROM ttms WHERE id = ANY($1::uuid[]) AND status = 'APPROVED'`, [src.ttmsIds])).rows[0];
    system.push({ key: 'TTMS_APPROVED', planned_date: null, actual_date: r.approved });
  }
  if (src.contractIds.length) {
    const r = (await c.query(`SELECT min(signed_date) AS signed, max(expiry_date) AS expiry FROM contracts WHERE id = ANY($1::uuid[])`, [src.contractIds])).rows[0];
    const acc = acceptances.filter((a) => a.status === 'ACCEPTED').map((a) => String(a.decided_at ?? '').slice(0, 10)).sort().at(-1) ?? null;
    system.push({ key: 'CONTRACT_SIGNED', planned_date: null, actual_date: r.signed }, { key: 'ACCEPTED', planned_date: null, actual_date: acc },
      { key: 'CONTRACT_EXPIRY', planned_date: r.expiry, actual_date: null });
  }

  // Rủi ro: điểm = khả năng x tác động (1..25); mức theo ngưỡng 15 / 8 / 4.
  const risks = (await c.query(`SELECT r.id, r.title, r.description, r.likelihood, r.impact, r.likelihood * r.impact AS score, r.mitigation, r.owner_id,
      u.full_name AS owner_name, r.due_date, r.status, r.version, (r.status = 'OPEN' AND r.due_date < CURRENT_DATE) AS overdue
      FROM package_risks r LEFT JOIN users u ON u.id = r.owner_id WHERE r.package_id = $1 AND r.deleted_at IS NULL
      ORDER BY (r.status = 'OPEN') DESC, r.likelihood * r.impact DESC, r.created_at`, [id])).rows
    .map((r) => ({ ...r, level: r.score >= 15 ? 'CRITICAL' : r.score >= 8 ? 'HIGH' : r.score >= 4 ? 'MEDIUM' : 'LOW' }));

  // Tài liệu (metadata): của gói, PR, TTMS, hợp đồng đọc được.
  const docs = (await c.query(`SELECT d.id, d.entity, d.entity_id, d.doc_kind, d.filename, d.mime_type, d.size_bytes, d.uploaded_at, u.full_name AS uploaded_by_name,
      COALESCE(x.code, t.code, ct.code, g.code) AS source_code
      FROM documents d JOIN users u ON u.id = d.uploaded_by
      LEFT JOIN purchase_requests x ON d.entity = 'pr' AND x.id = d.entity_id
      LEFT JOIN ttms t ON d.entity = 'ttms' AND t.id = d.entity_id
      LEFT JOIN contracts ct ON d.entity = 'contract' AND ct.id = d.entity_id
      LEFT JOIN procurement_packages g ON d.entity = 'procurement_package' AND g.id = d.entity_id
     WHERE d.deleted_at IS NULL AND ((d.entity = 'pr' AND d.entity_id = ANY($1::uuid[])) OR (d.entity = 'ttms' AND d.entity_id = ANY($2::uuid[]))
        OR (d.entity = 'contract' AND d.entity_id = ANY($3::uuid[])) OR (d.entity = 'procurement_package' AND d.entity_id = $4))
     ORDER BY d.uploaded_at DESC LIMIT 500`, [src.prIds, src.ttmsIds, src.contractIds, id])).rows;

  // Savings của gói: RFx đã trao thầu thuộc PR của gói, cộng theo tiền tệ (chỉ khi xem được số liệu tài chính).
  let savings: Row | null = null;
  if (src.canFin && src.prIds.length) {
    const rfqs = (await c.query(`SELECT id, code, awarded_vendor_id, currency, pr_id, benchmark_amount FROM rfqs
      WHERE pr_id = ANY($1::uuid[]) AND status = 'AWARDED' AND awarded_vendor_id IS NOT NULL ORDER BY code`, [src.prIds])).rows;
    const policy = await costAvoidancePolicy(c);
    const totals = new Map<string, { currency: string; rfq_count: number; initial: bigint; final: bigint; negotiated: bigint; avoidance: bigint }>();
    const items: Row[] = [];
    for (const r of rfqs) {
      const s = await rfqSavings(c, r, policy);
      if (!s) continue;
      items.push({ rfq_id: r.id, code: r.code, ...s });
      const t = totals.get(r.currency) ?? { currency: r.currency, rfq_count: 0, initial: 0n, final: 0n, negotiated: 0n, avoidance: 0n };
      t.rfq_count += 1; t.initial += cents(s.initial_quote); t.final += cents(s.final_price);
      t.negotiated += cents(s.negotiated_savings); t.avoidance += cents(s.cost_avoidance);
      totals.set(r.currency, t);
    }
    savings = {
      items, finance_confirmed: policy.finance_confirmed, basis: policy.cost_avoidance_basis,
      totals: [...totals.values()].map((t) => ({ currency: t.currency, rfq_count: t.rfq_count, initial_quote: money(t.initial), final_price: money(t.final),
        negotiated_savings: money(t.negotiated), cost_avoidance: money(t.avoidance) })),
    };
  }

  return {
    approvals, deliveries, acceptances, tasks, documents: docs, savings,
    milestones: { items: manual, system: system.filter((s) => s.planned_date || s.actual_date), today },
    risks: { items: risks, open: risks.filter((r) => r.status === 'OPEN').length, high_open: risks.filter((r) => r.status === 'OPEN' && ['HIGH', 'CRITICAL'].includes(r.level)).length },
  };
}

// ---------------- Mốc tiến độ / rủi ro của gói ----------------
export interface MilestoneInput { name?: string; planned_date?: string; actual_date?: string | null; owner_id?: string | null; note?: string | null }
export interface RiskInput {
  title?: string; description?: string | null; likelihood?: number; impact?: number; mitigation?: string | null; owner_id?: string | null;
  due_date?: string | null; status?: 'OPEN' | 'MITIGATED' | 'CLOSED' | 'OCCURRED';
}

type Kind = 'milestone' | 'risk';
const TABLE: Record<Kind, string> = { milestone: 'package_milestones', risk: 'package_risks' };
const COLS: Record<Kind, string[]> = {
  milestone: ['name', 'planned_date', 'actual_date', 'owner_id', 'note'],
  risk: ['title', 'description', 'likelihood', 'impact', 'mitigation', 'owner_id', 'due_date', 'status'],
};

async function touchPkg(c: DbClient, p: Principal, id: string) {
  await c.query('UPDATE procurement_packages SET version = version + 1, updated_at = now(), updated_by = $2 WHERE id = $1', [id, p.id]);
}

export async function addPackageItem(c: DbClient, p: Principal, packageId: string, kind: Kind, input: Row, ctx: AuditCtx, assertManage: () => Promise<void>) {
  await assertManage();
  if (input.owner_id) await assertActiveUser(c, input.owner_id, 'owner_id');
  const cols = COLS[kind].filter((k) => input[k] !== undefined);
  const r = await c.query(`INSERT INTO ${TABLE[kind]} (package_id, created_by, ${cols.join(', ')}) VALUES ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING id`,
    [packageId, p.id, ...cols.map((k) => input[k])]);
  await touchPkg(c, p, packageId);
  await writeAudit(c, { ...ctx, action: `package.${kind}_added`, entity: 'procurement_package', entityId: packageId, after: { id: r.rows[0].id, ...input } });
  return r.rows[0].id as string;
}

export async function updatePackageItem(c: DbClient, p: Principal, packageId: string, kind: Kind, itemId: string, input: Row & { version: number }, ctx: AuditCtx, assertManage: () => Promise<void>) {
  await assertManage();
  const cur = (await c.query(`SELECT * FROM ${TABLE[kind]} WHERE id = $1 AND package_id = $2 AND deleted_at IS NULL FOR UPDATE`, [itemId, packageId])).rows[0];
  if (!cur) throw notFound(kind === 'risk' ? 'Risk' : 'Milestone');
  if (cur.version !== input.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: cur.version });
  if (input.owner_id) await assertActiveUser(c, input.owner_id, 'owner_id');
  const cols = COLS[kind].filter((k) => input[k] !== undefined);
  if (!cols.length) throw badRequest('NO_CHANGES', 'Nothing to update');
  await c.query(`UPDATE ${TABLE[kind]} SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now(), version = version + 1 WHERE id = $1`,
    [itemId, ...cols.map((k) => input[k])]);
  await touchPkg(c, p, packageId);
  await writeAudit(c, { ...ctx, action: `package.${kind}_updated`, entity: 'procurement_package', entityId: packageId,
    before: Object.fromEntries(cols.map((k) => [k, cur[k]])), after: { id: itemId, ...Object.fromEntries(cols.map((k) => [k, input[k]])) } });
}

export async function deletePackageItem(c: DbClient, p: Principal, packageId: string, kind: Kind, itemId: string, ctx: AuditCtx, assertManage: () => Promise<void>) {
  await assertManage();
  const r = await c.query(`UPDATE ${TABLE[kind]} SET deleted_at = now() WHERE id = $1 AND package_id = $2 AND deleted_at IS NULL RETURNING id`, [itemId, packageId]);
  if (!r.rowCount) throw notFound(kind === 'risk' ? 'Risk' : 'Milestone');
  await touchPkg(c, p, packageId);
  await writeAudit(c, { ...ctx, action: `package.${kind}_deleted`, entity: 'procurement_package', entityId: packageId, before: { id: itemId } });
}

// ---------------- Tổng quan gói (M06_OVERVIEW) ----------------
/** Số liệu tổng hợp trên các gói trong phạm vi xem. Số tiền chỉ cộng các gói người xem được xem tài chính. */
export async function packageOverview(c: DbClient, p: Principal, q: { fiscal_year?: number }) {
  const params = new SqlParams();
  const where = ['g.deleted_at IS NULL', packageScopeCond(p, 'package.read', 'g', params)];
  if (q.fiscal_year) where.push(`g.fiscal_year = ${params.add(q.fiscal_year)}`);
  const rows = (await c.query(`SELECT g.id, g.code, g.name, g.status, g.nature, g.risk_level, g.fiscal_year, g.requesting_department_id,
      g.pic_id, g.procurement_manager_id, g.created_by, g.purchaser_ids, g.contingency_vnd, g.planned_completion_date, d.code AS department_code,
      ${DELAYED_SQL('g')} AS is_delayed,
      (SELECT count(*)::int FROM package_risks r WHERE r.package_id = g.id AND r.deleted_at IS NULL AND r.status = 'OPEN' AND r.likelihood * r.impact >= 8) AS high_risks
      FROM procurement_packages g JOIN departments d ON d.id = g.requesting_department_id WHERE ${where.join(' AND ')}`, params.values)).rows;
  const fin = await withFinancials(c, p, rows);
  const by = (k: string) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r[k], (m.get(r[k]) ?? 0) + 1);
    return [...m.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
  };
  const keys = ['approved_budget_vnd', 'allocated_vnd', 'committed_vnd', 'ordered_vnd', 'paid_vnd', 'remaining_vnd'] as const;
  const totals: Record<string, bigint> = Object.fromEntries(keys.map((k) => [k, 0n]));
  let finCount = 0;
  let withPlan = 0;
  const over: Row[] = [];
  for (const r of fin) {
    if (!r.financials) continue;
    finCount += 1;
    if (r.financials.remaining_vnd != null) withPlan += 1;
    for (const k of keys) totals[k] += BigInt(String(r.financials[k] ?? '0').split('.')[0] || '0');
    if (r.financials.unallocated_vnd != null && BigInt(String(r.financials.unallocated_vnd).split('.')[0]) < 0n) {
      over.push({ id: r.id, code: r.code, name: r.name, unallocated_vnd: r.financials.unallocated_vnd });
    }
  }
  return {
    total: rows.length,
    by_status: PACKAGE_STATUSES.map((s) => ({ key: s, count: rows.filter((r) => r.status === s).length })),
    by_nature: by('nature'), by_department: by('department_code'), by_risk: by('risk_level'),
    delayed: rows.filter((r) => r.is_delayed).map((r) => ({ id: r.id, code: r.code, name: r.name, planned_completion_date: r.planned_completion_date, status: r.status })),
    high_risk: rows.filter((r) => r.high_risks > 0).map((r) => ({ id: r.id, code: r.code, name: r.name, high_risks: r.high_risks })),
    over_allocated: over,
    // Còn lại chỉ cộng các gói có gói kế hoạch (gói chưa có kế hoạch không có "ngân sách duyệt" để trừ).
    financials: finCount ? {
      packages_counted: finCount, hidden: rows.length - finCount, packages_with_plan: withPlan,
      ...Object.fromEntries(keys.map((k) => [k, totals[k].toString()])), remaining_vnd: withPlan ? totals.remaining_vnd.toString() : null,
    } : null,
  };
}

