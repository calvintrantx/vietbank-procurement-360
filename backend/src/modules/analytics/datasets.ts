/**
 * Lớp ngữ nghĩa (semantic layer) cho Dashboard / Report Builder.
 *
 * Mỗi nguồn dữ liệu (dataset) khai báo: quyền cần có, câu FROM + điều kiện phạm vi theo người xem (tái dùng điều kiện của
 * từng module nên không thể thấy vượt quyền), các chiều phân tích (dimension), các chỉ số (measure) kèm định nghĩa,
 * công thức, đơn vị, và cách truy xuất về hồ sơ gốc (drill-down). Người dùng chỉ chọn KHOÁ chiều / chỉ số; biểu thức SQL
 * nằm cố định ở đây (không nhận SQL từ client).
 *
 * Quy tắc không tính trùng:
 *  - PR: số đầu việc chỉ đếm PR lá (PR cha đã tách PR con không đếm); ngân sách chỉ cộng PR gốc (PR con là phần tách từ PR cha).
 *  - Dòng hàng: phạm vi gốc là dòng của PR gốc; số lượng đã đưa vào TTMS / hợp đồng cộng cả dòng con trỏ về dòng gốc.
 *  - Thanh toán: số đã trả ròng theo đợt thanh toán (trừ hoàn tiền); hợp đồng chính và phụ lục là các giá trị riêng.
 *  - Ngân sách kế hoạch: mỗi hạng mục cộng 1 lần; số đã phân bổ lấy từ liên kết PR gốc (không cộng PR con).
 */
import { scopeOf, prAccessCond, prScopeCond, taskAccessCond, planScopeCond, ttmsAccessCond, contractReadCond, contractScopeCond, type Principal, type SqlParams } from '../../core/rbac/policy.js';
import { evalScope } from '../kpi/service.js';
import { packageFinCond, packageScopeCond } from '../packages/access.js';

export type DimType = 'string' | 'date' | 'number' | 'boolean';
export type Unit = 'COUNT' | 'VND' | 'PERCENT' | 'DAYS' | 'HOURS' | 'NUMBER' | 'SCORE';
export interface Dim { label: [string, string]; expr: string; type: DimType }
export interface Measure { label: [string, string]; expr: string; unit: Unit; definition: string; formula: string; financial?: boolean }
/** fin: điều kiện được xem tiền; dạng hàm để chỉ thêm tham số SQL khi truy vấn có chỉ số tiền. */
export interface Base { from: string; where: string; fin: string | (() => string) }
export interface Dataset {
  key: string; label: [string, string]; description: string; source: string; perm: string;
  base(p: Principal, ps: SqlParams): Base;
  dims: Record<string, Dim>;
  measures: Record<string, Measure>;
  drill: { entity: string; id: string; code: string; title: string; status: string; order: string };
}

const d = (vi: string, en: string, expr: string, type: DimType = 'string'): Dim => ({ label: [vi, en], expr, type });
const m = (vi: string, en: string, expr: string, unit: Unit, definition: string, formula: string, financial = false): Measure =>
  ({ label: [vi, en], expr, unit, definition, formula, financial });
const pct = (num: string, den: string) => `ROUND(100.0 * (${num}) / NULLIF(${den}, 0), 2)`;
const avg = (expr: string, filter: string) => `ROUND(AVG(${expr}) FILTER (WHERE ${filter}), 2)`;

// ---------------- PR / TTNS ----------------
const PR_LEAF = 'NOT hc.has_children';
const PR_ACTIVE = `${PR_LEAF} AND pr.status NOT IN ('DRAFT','CLOSED','CANCELLED')`;
const PR_FROM = `purchase_requests pr
  LEFT JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM purchase_requests ch WHERE ch.parent_id = pr.id AND ch.deleted_at IS NULL) AS has_children,
                            EXISTS (SELECT 1 FROM pr_plan_links k WHERE k.pr_id = COALESCE(pr.parent_id, pr.id)) AS planned) hc ON true
  LEFT JOIN categories cat ON cat.id = pr.category_id LEFT JOIN departments dep ON dep.id = pr.department_id
  LEFT JOIN projects prj ON prj.id = pr.project_id LEFT JOIN users pic ON pic.id = pr.pic_id LEFT JOIN teams tm ON tm.id = pic.team_id
  LEFT JOIN vendors vd ON vd.id = pr.vendor_id`;
const PR_DIMS: Record<string, Dim> = {
  code: d('Mã PR', 'PR code', 'pr.code'),
  status: d('Trạng thái', 'Status', 'pr.status'),
  priority: d('Mức ưu tiên', 'Priority', 'pr.priority'),
  pr_type: d('Loại PR', 'PR type', 'pr.pr_type'),
  purchase_type: d('Loại mua sắm', 'Purchase type', `COALESCE(pr.purchase_type, '—')`),
  expense_type: d('CAPEX / OPEX', 'CAPEX / OPEX', 'pr.expense_type'),
  category: d('Mảng mua sắm', 'Procurement category', `COALESCE(cat.name_vi, '—')`),
  department: d('Đơn vị yêu cầu', 'Requesting unit', `COALESCE(dep.name_vi, '—')`),
  project: d('Dự án', 'Project', `COALESCE(prj.name, '—')`),
  pic: d('Người phụ trách', 'PIC', `COALESCE(pic.full_name, '—')`),
  team: d('Team', 'Team', `COALESCE(tm.name_vi, '—')`),
  vendor: d('Nhà cung cấp', 'Vendor', `COALESCE(vd.name, '—')`),
  hierarchy: d('Cha / con', 'Parent / child', `CASE WHEN hc.has_children THEN 'PARENT' WHEN pr.parent_id IS NOT NULL THEN 'CHILD' ELSE 'STANDALONE' END`),
  plan_link: d('Trong / ngoài kế hoạch', 'Planned / unplanned', `CASE WHEN hc.planned THEN 'PLANNED' ELSE 'UNPLANNED' END`),
  delay_responsibility: d('Trách nhiệm chậm', 'Delay responsibility', `COALESCE(pr.delay_responsibility, '—')`),
  deadline_status: d('Tình trạng hạn', 'Deadline status', `CASE WHEN pr.status IN ('CLOSED','CANCELLED') THEN 'DONE' WHEN pr.deadline IS NULL THEN 'NO_DEADLINE'
    WHEN pr.deadline < CURRENT_DATE THEN 'OVERDUE' WHEN pr.deadline <= CURRENT_DATE + 7 THEN 'DUE_7D' ELSE 'ON_TRACK' END`),
  aging_bucket: d('Tuổi PR (ngày làm việc)', 'Aging (business days)', `CASE WHEN pr.status IN ('DRAFT','CLOSED','CANCELLED') THEN 'N/A' ELSE (CASE
    WHEN vb_business_days(COALESCE(pr.received_date, pr.submitted_at::date, pr.created_at::date), CURRENT_DATE) <= 10 THEN '00-10'
    WHEN vb_business_days(COALESCE(pr.received_date, pr.submitted_at::date, pr.created_at::date), CURRENT_DATE) <= 20 THEN '11-20'
    WHEN vb_business_days(COALESCE(pr.received_date, pr.submitted_at::date, pr.created_at::date), CURRENT_DATE) <= 40 THEN '21-40' ELSE '>40' END) END`),
  created_at: d('Ngày tạo', 'Created', 'pr.created_at', 'date'),
  ttns_approved_date: d('Ngày TTNS được duyệt', 'TTNS approved', 'pr.ttns_approved_date', 'date'),
  received_date: d('Ngày Procurement nhận', 'Received', 'pr.received_date', 'date'),
  accepted_date: d('Ngày chấp nhận PR', 'Accepted', 'pr.accepted_date', 'date'),
  deadline: d('Hạn hoàn thành', 'Deadline', 'pr.deadline', 'date'),
  closed_at: d('Ngày đóng', 'Closed', 'pr.closed_at', 'date'),
};
const PR_MEASURES: Record<string, Measure> = {
  pr_count: m('Số PR (gồm cha và con)', 'PRs (parent + child)', 'count(*)', 'COUNT', 'Tổng số bản ghi PR trong phạm vi, gồm cả PR cha và PR con.', 'count(PR)'),
  work_items: m('Số đầu việc PR', 'PR work items', `count(*) FILTER (WHERE ${PR_LEAF})`, 'COUNT',
    'Số PR lá: PR cha đã tách PR con không được đếm, để không tính trùng Parent / Child.', 'count(PR không có PR con)'),
  active: m('PR đang xử lý', 'Active PRs', `count(*) FILTER (WHERE ${PR_ACTIVE})`, 'COUNT', 'PR lá chưa đóng / huỷ, không gồm nháp.', 'count(PR lá, trạng thái ∉ {DRAFT, CLOSED, CANCELLED})'),
  overdue: m('PR quá hạn', 'Overdue PRs', `count(*) FILTER (WHERE ${PR_ACTIVE} AND pr.deadline < CURRENT_DATE)`, 'COUNT', 'PR lá đang xử lý có hạn hoàn thành trước hôm nay.', 'count(PR đang xử lý, deadline < hôm nay)'),
  closed: m('PR đã đóng', 'Closed PRs', `count(*) FILTER (WHERE ${PR_LEAF} AND pr.status = 'CLOSED')`, 'COUNT', 'PR lá đã đóng.', 'count(PR lá, CLOSED)'),
  completion_rate_pct: m('Tỷ lệ hoàn thành đúng hạn', 'On-time completion rate',
    pct(`count(*) FILTER (WHERE ${PR_LEAF} AND pr.status = 'CLOSED' AND pr.deadline IS NOT NULL AND pr.closed_at::date <= pr.deadline)`,
      `count(*) FILTER (WHERE ${PR_LEAF} AND pr.status <> 'CANCELLED' AND pr.deadline IS NOT NULL)`), 'PERCENT',
    'Trong các PR lá có hạn (trừ PR huỷ), tỷ lệ PR đã đóng không muộn hơn hạn. Lọc theo "Hạn hoàn thành" trong kỳ sẽ ra đúng KPI PR_COMPLETION_RATE.',
    'PR lá đóng ≤ hạn ÷ PR lá có hạn (trừ huỷ) × 100'),
  avg_processing_days: m('Thời gian xử lý TB (ngày LV)', 'Avg processing time (business days)',
    avg('vb_business_days(pr.accepted_date, pr.closed_at::date)', `${PR_LEAF} AND pr.status = 'CLOSED' AND pr.accepted_date IS NOT NULL`), 'DAYS',
    'Số ngày làm việc trung bình từ ngày chấp nhận PR đến ngày đóng, với PR lá đã đóng (cùng công thức KPI AVG_PROCESSING_DAYS).', 'Σ ngày LV (accepted_date → closed_at) ÷ số PR'),
  avg_aging_days: m('Tuổi TB PR đang xử lý (ngày LV)', 'Avg age of active PRs (business days)',
    avg('vb_business_days(COALESCE(pr.received_date, pr.submitted_at::date, pr.created_at::date), CURRENT_DATE)', PR_ACTIVE), 'DAYS',
    'Số ngày làm việc từ ngày Procurement nhận PR (hoặc ngày gửi / tạo) đến hôm nay, với PR đang xử lý.', 'Σ ngày LV (received_date → hôm nay) ÷ số PR đang xử lý'),
  avg_receive_wait_days: m('TTNS duyệt → Procurement nhận (ngày LV)', 'TTNS approval → received (business days)',
    avg('vb_business_days(pr.ttns_approved_date, pr.received_date)', 'pr.ttns_approved_date IS NOT NULL AND pr.received_date IS NOT NULL AND pr.parent_id IS NULL'), 'DAYS',
    'Thời gian chờ từ ngày TTNS được duyệt đến ngày Procurement nhận hồ sơ lần đầu (không thuộc thời gian xử lý của Procurement). Chỉ tính PR gốc.', 'Σ ngày LV (ttns_approved_date → received_date) ÷ số PR gốc'),
  avg_doc_completion_days: m('Thời gian bổ sung hồ sơ (ngày LV)', 'Document completion time (business days)',
    avg('vb_business_days(pr.received_date, pr.docs_complete_date)', 'pr.received_date IS NOT NULL AND pr.docs_complete_date IS NOT NULL AND pr.parent_id IS NULL'), 'DAYS',
    'Từ ngày nhận PR lần đầu đến ngày nhận đủ hồ sơ hợp lệ. Chỉ tính PR gốc.', 'Σ ngày LV (received_date → docs_complete_date) ÷ số PR gốc'),
  budget_vnd: m('Ngân sách PR (VND)', 'PR budget (VND)',
    `COALESCE(SUM(pr.budget_amount_vnd) FILTER (WHERE {FIN} AND pr.parent_id IS NULL AND pr.status <> 'CANCELLED'), 0)`, 'VND',
    'Ngân sách được duyệt của PR gốc (không cộng PR con vì PR con là phần tách từ ngân sách PR cha), trừ PR huỷ.', 'Σ budget_amount_vnd (PR gốc, ≠ CANCELLED)', true),
  unplanned_pct: m('Tỷ lệ mua sắm ngoài kế hoạch', 'Unplanned procurement ratio',
    pct(`count(*) FILTER (WHERE pr.parent_id IS NULL AND pr.status <> 'CANCELLED' AND NOT hc.planned)`, `count(*) FILTER (WHERE pr.parent_id IS NULL AND pr.status <> 'CANCELLED')`), 'PERCENT',
    'Tỷ lệ PR gốc (trừ huỷ) không liên kết hạng mục kế hoạch nào.', 'PR gốc không có liên kết kế hoạch ÷ PR gốc × 100'),
};
const prBase = (p: Principal, ps: SqlParams): Base => ({
  from: PR_FROM, where: `pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, fin: () => prScopeCond(p, 'pr.view_financial', 'pr', ps),
});
const PR_DRILL = { entity: 'pr', id: 'pr.id', code: 'pr.code', title: 'pr.title', status: 'pr.status', order: 'pr.code' };

// ---------------- Dataset registry ----------------
export const DATASETS: Record<string, Dataset> = {
  pr: {
    key: 'pr', label: ['PR / TTNS', 'Purchase requests'], perm: 'pr.read', source: 'purchase_requests, pr_plan_links, categories, departments, projects, users, teams, vendors',
    description: 'Danh mục PR / TTNS theo phạm vi người xem; hồ sơ mật chỉ hiện với người có quyền.',
    base: prBase, dims: PR_DIMS, measures: PR_MEASURES, drill: PR_DRILL,
  },

  pr_line: {
    key: 'pr_line', label: ['Dòng hàng PR → TTMS → Hợp đồng', 'PR lines → TTMS → contract'], perm: 'pr.read',
    source: 'pr_line_items, ttms_lines, ttms, contract_lines, contracts',
    description: 'Mỗi dòng hàng của PR gốc và số lượng / giá trị đã đưa vào TTMS và hợp đồng (cộng cả dòng của PR con trỏ về dòng gốc).',
    base: (p, ps) => ({
      from: `pr_line_items l JOIN purchase_requests pr ON pr.id = l.pr_id
        LEFT JOIN categories cat ON cat.id = COALESCE(l.category_id, pr.category_id) LEFT JOIN departments dep ON dep.id = pr.department_id
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(cl.quantity), 0) AS split_qty FROM pr_line_items cl WHERE cl.source_line_id = l.id AND cl.deleted_at IS NULL) sp ON true
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(tl.quantity), 0) AS qty, COALESCE(SUM(tl.total_vnd), 0) AS vnd, count(DISTINCT tl.ttms_id) AS n
                             FROM ttms_lines tl JOIN ttms t ON t.id = tl.ttms_id
                            WHERE t.status NOT IN ('CANCELLED','REJECTED')
                              AND tl.pr_line_id IN (SELECT l.id UNION ALL SELECT x.id FROM pr_line_items x WHERE x.source_line_id = l.id)) tq ON true
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(cl.quantity), 0) AS qty, COALESCE(SUM(cl.total_vnd), 0) AS vnd, count(DISTINCT cl.contract_id) AS n
                             FROM contract_lines cl JOIN ttms_lines tl ON tl.id = cl.ttms_line_id JOIN contracts ct ON ct.id = cl.contract_id
                            WHERE ct.deleted_at IS NULL AND ct.status <> 'CANCELLED'
                              AND tl.pr_line_id IN (SELECT l.id UNION ALL SELECT x.id FROM pr_line_items x WHERE x.source_line_id = l.id)) cq ON true`,
      where: `l.deleted_at IS NULL AND pr.deleted_at IS NULL AND pr.parent_id IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`,
      fin: () => prScopeCond(p, 'pr.view_financial', 'pr', ps),
    }),
    dims: {
      pr: d('PR gốc', 'Root PR', 'pr.code'),
      item: d('Hàng hoá / dịch vụ', 'Item', 'l.item_name'),
      category: d('Mảng mua sắm', 'Category', `COALESCE(cat.name_vi, '—')`),
      department: d('Đơn vị yêu cầu', 'Requesting unit', `COALESCE(dep.name_vi, '—')`),
      mapping_status: d('Tình trạng đặt hàng', 'Ordering status', `CASE WHEN tq.qty <= 0 THEN 'NOT_ORDERED' WHEN tq.qty < l.quantity THEN 'PARTIAL' ELSE 'FULL' END`),
      contract_status: d('Tình trạng hợp đồng', 'Contract status', `CASE WHEN cq.qty <= 0 THEN 'NO_CONTRACT' WHEN cq.qty < l.quantity THEN 'PARTIAL' ELSE 'FULL' END`),
      created_at: d('Ngày tạo dòng', 'Line created', 'l.created_at', 'date'),
    },
    measures: {
      lines: m('Số dòng hàng', 'Lines', 'count(*)', 'COUNT', 'Số dòng hàng của PR gốc (phạm vi mua sắm gốc).', 'count(dòng PR gốc)'),
      quantity: m('Số lượng yêu cầu', 'Requested qty', 'SUM(l.quantity)', 'NUMBER', 'Tổng số lượng yêu cầu trên dòng gốc.', 'Σ quantity'),
      split_qty: m('Số lượng đã tách PR con', 'Qty split to child PRs', 'SUM(sp.split_qty)', 'NUMBER', 'Tổng số lượng đã chuyển sang các dòng PR con.', 'Σ quantity dòng con'),
      ordered_qty: m('Số lượng đã đưa vào TTMS', 'Qty in TTMS', 'SUM(tq.qty)', 'NUMBER', 'Số lượng trên các TTMS chưa huỷ / từ chối, của dòng gốc và dòng con.', 'Σ ttms_lines.quantity'),
      remaining_qty: m('Số lượng còn lại', 'Remaining qty', 'SUM(GREATEST(l.quantity - tq.qty, 0))', 'NUMBER', 'Số lượng yêu cầu chưa đưa vào TTMS.', 'Σ max(quantity − đã đặt, 0)'),
      contracted_qty: m('Số lượng đã ký hợp đồng', 'Contracted qty', 'SUM(cq.qty)', 'NUMBER', 'Số lượng trên dòng hợp đồng chưa huỷ.', 'Σ contract_lines.quantity'),
      ttms_count: m('Số TTMS liên quan', 'Linked TTMS', 'SUM(tq.n)', 'COUNT', 'Tổng số lượt TTMS gắn với từng dòng (1 TTMS gom nhiều dòng sẽ được đếm theo từng dòng).', 'Σ số TTMS của dòng'),
      est_vnd: m('Dự toán (VND)', 'Estimate (VND)', 'COALESCE(SUM(l.est_amount_vnd) FILTER (WHERE {FIN}), 0)', 'VND', 'Dự toán dòng gốc.', 'Σ est_amount_vnd', true),
      awarded_vnd: m('Giá trị TTMS (VND)', 'TTMS value (VND)', 'COALESCE(SUM(tq.vnd) FILTER (WHERE {FIN}), 0)', 'VND', 'Giá trị (gồm VAT) trên TTMS chưa huỷ.', 'Σ ttms_lines.total_vnd', true),
      contracted_vnd: m('Giá trị hợp đồng (VND)', 'Contracted value (VND)', 'COALESCE(SUM(cq.vnd) FILTER (WHERE {FIN}), 0)', 'VND', 'Giá trị dòng hợp đồng chưa huỷ.', 'Σ contract_lines.total_vnd', true),
    },
    drill: PR_DRILL,
  },

  checklist: {
    key: 'checklist', label: ['Checklist hồ sơ PR', 'PR document checklist'], perm: 'pr.read', source: 'pr_checklist_items, purchase_requests',
    description: 'Từng hồ sơ trong checklist tiếp nhận của PR.',
    base: (p, ps) => ({
      from: `pr_checklist_items ci JOIN purchase_requests pr ON pr.id = ci.pr_id LEFT JOIN categories cat ON cat.id = pr.category_id LEFT JOIN departments dep ON dep.id = pr.department_id`,
      where: `pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, fin: 'FALSE',

    }),
    dims: {
      status: d('Trạng thái hồ sơ', 'Document status', 'ci.status'),
      requirement: d('Bắt buộc / tuỳ chọn', 'Requirement', 'ci.requirement'),
      document: d('Hồ sơ', 'Document', 'ci.name'),
      category: d('Mảng mua sắm', 'Category', `COALESCE(cat.name_vi, '—')`),
      department: d('Đơn vị yêu cầu', 'Requesting unit', `COALESCE(dep.name_vi, '—')`),
      pr_status: d('Trạng thái PR', 'PR status', 'pr.status'),
      updated_at: d('Ngày cập nhật', 'Updated', 'ci.updated_at', 'date'),
    },
    measures: {
      items: m('Số hồ sơ', 'Documents', 'count(*)', 'COUNT', 'Số mục checklist.', 'count(mục)'),
      missing_mandatory: m('Hồ sơ bắt buộc còn thiếu', 'Missing mandatory', `count(*) FILTER (WHERE ci.requirement = 'MANDATORY' AND ci.status IN ('MISSING','NEED_REVISION'))`, 'COUNT',
        'Mục bắt buộc đang thiếu hoặc phải bổ sung.', 'count(MANDATORY, status ∈ {MISSING, NEED_REVISION})'),
      readiness_pct: m('Mức sẵn sàng hồ sơ', 'Document readiness', pct(`count(*) FILTER (WHERE ci.status IN ('ACCEPTED','WAIVED','NOT_APPLICABLE'))`, 'count(*)'), 'PERCENT',
        'Tỷ lệ mục đã được chấp nhận, miễn hoặc không áp dụng.', 'mục ACCEPTED / WAIVED / NOT_APPLICABLE ÷ tổng mục × 100'),
      prs: m('Số PR', 'PRs', 'count(DISTINCT pr.id)', 'COUNT', 'Số PR có mục checklist.', 'count(distinct PR)'),
    },
    drill: PR_DRILL,
  },

  intake_decision: {
    key: 'intake_decision', label: ['Quyết định tiếp nhận PR', 'PR intake decisions'], perm: 'pr.read', source: 'pr_intake_decisions, purchase_requests',
    description: 'Các quyết định Accept / Accept with Conditions / Return / Reject.',
    base: (p, ps) => ({
      from: `pr_intake_decisions idc JOIN purchase_requests pr ON pr.id = idc.pr_id LEFT JOIN users dby ON dby.id = idc.decided_by LEFT JOIN departments dep ON dep.id = pr.department_id`,
      where: `pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, fin: 'FALSE',

    }),
    dims: {
      decision: d('Quyết định', 'Decision', 'idc.decision'),
      decided_by: d('Người quyết định', 'Decided by', `COALESCE(dby.full_name, '—')`),
      department: d('Đơn vị yêu cầu', 'Requesting unit', `COALESCE(dep.name_vi, '—')`),
      decided_at: d('Ngày quyết định', 'Decided', 'idc.decided_at', 'date'),
    },
    measures: {
      decisions: m('Số quyết định', 'Decisions', 'count(*)', 'COUNT', 'Số lượt quyết định tiếp nhận.', 'count(quyết định)'),
      prs: m('Số PR', 'PRs', 'count(DISTINCT pr.id)', 'COUNT', 'Số PR có quyết định.', 'count(distinct PR)'),
      avg_missing: m('Hồ sơ bắt buộc thiếu TB', 'Avg missing mandatory', 'ROUND(AVG(idc.missing_mandatory), 2)', 'NUMBER', 'Số hồ sơ bắt buộc còn thiếu trung bình tại thời điểm quyết định.', 'Σ missing_mandatory ÷ số quyết định'),
    },
    drill: PR_DRILL,
  },

  sla: {
    key: 'sla', label: ['SLA & Milestone', 'SLA & milestones'], perm: 'pr.read', source: 'v_pr_sla (pr_sla_milestones, sla_pauses, lịch làm việc), purchase_requests',
    description: 'Từng mốc SLA của PR: số ngày làm việc đã dùng (đã trừ tạm dừng được duyệt), chênh lệch so với mục tiêu và trạng thái tại hôm nay.',
    base: (p, ps) => ({
      from: `v_pr_sla s JOIN purchase_requests pr ON pr.id = s.pr_id JOIN sla_milestones sm ON sm.code = s.milestone_code
        LEFT JOIN users ow ON ow.id = COALESCE(s.completed_by, s.owner_id, pr.pic_id) LEFT JOIN teams tm ON tm.id = ow.team_id
        LEFT JOIN categories cat ON cat.id = pr.category_id`,
      where: `pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, fin: 'FALSE',

    }),
    dims: {
      milestone: d('Mốc', 'Milestone', `lpad(s.seq::text, 2, '0') || '. ' || sm.name_vi`),
      milestone_code: d('Mã mốc', 'Milestone code', 's.milestone_code'),
      state: d('Trạng thái SLA', 'SLA state', 's.state'),
      owner: d('Người thực hiện', 'Owner', `COALESCE(ow.full_name, '—')`),
      team: d('Team', 'Team', `COALESCE(tm.name_vi, '—')`),
      priority: d('Mức ưu tiên', 'Priority', 'pr.priority'),
      purchase_type: d('Loại mua sắm', 'Purchase type', `COALESCE(pr.purchase_type, '—')`),
      category: d('Mảng mua sắm', 'Category', `COALESCE(cat.name_vi, '—')`),
      actual_end: d('Ngày hoàn thành mốc', 'Milestone completed', 's.actual_end', 'date'),
      planned_end: d('Ngày kết thúc kế hoạch', 'Planned end', 's.planned_end', 'date'),
    },
    measures: {
      milestones: m('Số mốc', 'Milestones', `count(*) FILTER (WHERE s.state <> 'SKIPPED')`, 'COUNT', 'Số mốc SLA (không gồm mốc bỏ qua).', 'count(mốc ≠ SKIPPED)'),
      done: m('Mốc hoàn thành', 'Completed', `count(*) FILTER (WHERE s.state IN ('DONE_ON_TIME','DONE_LATE'))`, 'COUNT', 'Mốc đã có ngày hoàn thành.', 'count(DONE_ON_TIME + DONE_LATE)'),
      compliance_pct: m('Tuân thủ SLA', 'SLA compliance', pct(`count(*) FILTER (WHERE s.state = 'DONE_ON_TIME')`, `count(*) FILTER (WHERE s.state IN ('DONE_ON_TIME','DONE_LATE'))`), 'PERCENT',
        'Tỷ lệ mốc hoàn thành trong số ngày làm việc mục tiêu, đã trừ tạm dừng được duyệt (lọc "Ngày hoàn thành mốc" theo kỳ sẽ ra đúng KPI SLA_COMPLIANCE).', 'mốc đúng hạn ÷ mốc hoàn thành × 100'),
      overdue: m('Mốc quá hạn đang mở', 'Open overdue', `count(*) FILTER (WHERE s.state = 'OVERDUE')`, 'COUNT', 'Mốc đang thực hiện đã vượt số ngày mục tiêu.', 'count(OVERDUE)'),
      at_risk: m('Mốc có nguy cơ trễ', 'At risk', `count(*) FILTER (WHERE s.state = 'AT_RISK')`, 'COUNT', 'Mốc đang thực hiện đã dùng ≥ ngưỡng cảnh báo (sla.at_risk_ratio) số ngày mục tiêu.', 'count(AT_RISK)'),
      avg_elapsed_days: m('Ngày thực hiện TB', 'Avg elapsed days', avg('s.elapsed_days', `s.state NOT IN ('SKIPPED','NOT_STARTED')`), 'DAYS', 'Số ngày làm việc đã dùng trung bình (trừ tạm dừng).', 'Σ elapsed_days ÷ số mốc đã bắt đầu'),
      avg_variance_days: m('Chênh lệch TB so với mục tiêu', 'Avg variance vs target', avg('s.variance_days', `s.state NOT IN ('SKIPPED','NOT_STARTED')`), 'DAYS', 'Ngày đã dùng trừ ngày mục tiêu; dương là chậm.', 'Σ (elapsed − target) ÷ số mốc đã bắt đầu'),
      paused_days: m('Ngày tạm dừng', 'Paused days', 'COALESCE(SUM(s.paused_days), 0)', 'DAYS', 'Tổng ngày làm việc tạm dừng SLA đã được duyệt (chờ đơn vị yêu cầu, nhà cung cấp...).', 'Σ paused_days'),
    },
    drill: PR_DRILL,
  },

  sla_pause: {
    key: 'sla_pause', label: ['Tạm dừng SLA / nguyên nhân chờ', 'SLA pauses / waiting causes'], perm: 'pr.read', source: 'sla_pauses, purchase_requests',
    description: 'Các yêu cầu tạm dừng SLA theo bên phải chờ; dùng phân tích điểm nghẽn và nguyên nhân gốc.',
    base: (p, ps) => ({
      from: `sla_pauses sp JOIN purchase_requests pr ON pr.id = sp.pr_id`,
      where: `pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, fin: 'FALSE',

    }),
    dims: {
      waiting_party: d('Bên phải chờ', 'Waiting party', 'sp.waiting_party'),
      milestone_code: d('Mốc', 'Milestone', 'sp.milestone_code'),
      status: d('Trạng thái duyệt', 'Approval status', 'sp.status'),
      start_date: d('Ngày bắt đầu', 'Start', 'sp.start_date', 'date'),
    },
    measures: {
      pauses: m('Số lần tạm dừng', 'Pauses', 'count(*)', 'COUNT', 'Số yêu cầu tạm dừng SLA.', 'count(tạm dừng)'),
      approved_days: m('Ngày chờ được duyệt (ngày LV)', 'Approved waiting days', `COALESCE(SUM(vb_business_days(sp.start_date, COALESCE(sp.end_date, CURRENT_DATE))) FILTER (WHERE sp.status = 'APPROVED'), 0)`, 'DAYS',
        'Tổng ngày làm việc của các khoảng tạm dừng đã duyệt (khoảng chưa kết thúc tính đến hôm nay).', 'Σ ngày LV (start_date → end_date)'),
    },
    drill: PR_DRILL,
  },

  task: {
    key: 'task', label: ['Công việc (Task)', 'Tasks'], perm: 'task.read', source: 'tasks, users, teams',
    description: 'Mọi công việc (gắn PR hoặc hành chính / báo cáo / thanh toán...), theo phạm vi người xem.',
    base: (p, ps) => ({
      from: `tasks t LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN teams tm ON tm.id = a.team_id`,
      where: `t.deleted_at IS NULL AND ${taskAccessCond(p, 'task.read', 't', ps)}`, fin: 'FALSE',

    }),
    dims: {
      status: d('Trạng thái', 'Status', 't.status'),
      priority: d('Mức ưu tiên', 'Priority', 't.priority'),
      assignee: d('Người thực hiện', 'Assignee', `COALESCE(a.full_name, '—')`),
      team: d('Team', 'Team', `COALESCE(tm.name_vi, '—')`),
      work_type: d('Gắn PR / việc khác', 'PR-related / other', `CASE WHEN t.pr_id IS NULL THEN 'NON_PR' ELSE 'PR' END`),
      deadline_status: d('Tình trạng hạn', 'Deadline status', `CASE WHEN t.status IN ('done','cancelled') THEN 'DONE' WHEN t.deadline IS NULL THEN 'NO_DEADLINE'
        WHEN t.deadline < CURRENT_DATE THEN 'OVERDUE' WHEN t.deadline <= CURRENT_DATE + 7 THEN 'DUE_7D' ELSE 'ON_TRACK' END`),
      deadline: d('Hạn', 'Deadline', 't.deadline', 'date'),
      completed_date: d('Ngày hoàn thành', 'Completed', 't.completed_date', 'date'),
      created_at: d('Ngày tạo', 'Created', 't.created_at', 'date'),
    },
    measures: {
      tasks: m('Số task', 'Tasks', 'count(*)', 'COUNT', 'Số task trong phạm vi.', 'count(task)'),
      active: m('Task đang mở', 'Open tasks', `count(*) FILTER (WHERE t.status NOT IN ('done','cancelled'))`, 'COUNT', 'Task chưa hoàn thành / huỷ.', 'count(status ∉ {done, cancelled})'),
      overdue: m('Task quá hạn', 'Overdue tasks', `count(*) FILTER (WHERE t.status NOT IN ('done','cancelled') AND t.deadline < CURRENT_DATE)`, 'COUNT', 'Task đang mở có hạn trước hôm nay.', 'count(đang mở, deadline < hôm nay)'),
      done: m('Task hoàn thành', 'Completed tasks', `count(*) FILTER (WHERE t.status = 'done')`, 'COUNT', 'Task đã hoàn thành.', 'count(done)'),
      on_time_pct: m('Hoàn thành đúng hạn', 'On-time completion',
        pct(`count(*) FILTER (WHERE t.status = 'done' AND t.deadline IS NOT NULL AND t.completed_date <= t.deadline)`, `count(*) FILTER (WHERE t.status <> 'cancelled' AND t.deadline IS NOT NULL)`), 'PERCENT',
        'Trong các task có hạn (trừ huỷ), tỷ lệ đã hoàn thành không muộn hơn hạn (lọc "Hạn" theo kỳ sẽ ra đúng KPI TASK_ON_TIME).', 'task done ≤ hạn ÷ task có hạn × 100'),
    },
    drill: { entity: 'task', id: 't.id', code: 't.code', title: 't.title', status: 't.status', order: 't.code' },
  },

  ttms: {
    key: 'ttms', label: ['TTMS / PO', 'TTMS / PO'], perm: 'ttms.read', source: 'ttms, ttms_lines, ttms_approvals, pr_line_items',
    description: 'Tờ trình mua sắm: giá trị, thời gian duyệt nội bộ và HĐQLMS, tiết kiệm.',
    base: (p, ps) => ({
      from: `ttms t LEFT JOIN users pb ON pb.id = t.prepared_by LEFT JOIN teams tm ON tm.id = pb.team_id
        LEFT JOIN LATERAL (SELECT ROUND(SUM(l.est_amount_vnd * tl.quantity / NULLIF(l.quantity, 0)), 0) AS baseline, SUM(tl.total_vnd) AS awarded
                             FROM ttms_lines tl JOIN pr_line_items l ON l.id = tl.pr_line_id WHERE tl.ttms_id = t.id) sv ON true
        LEFT JOIN LATERAL (SELECT bool_or(a.status IN ('returned','rejected')) AS rework FROM ttms_approvals a WHERE a.ttms_id = t.id) rw ON true`,
      where: ttmsAccessCond(p, 'ttms.read', 't', ps), fin: () => scopeOf(p, 'pr.view_financial') === 'all' ? 'TRUE' : finViaPr(p, ps),
    }),
    dims: {
      status: d('Trạng thái', 'Status', 't.status'),
      route: d('Cấp duyệt', 'Approval route', `CASE WHEN t.committee_required THEN 'COMMITTEE' ELSE 'INTERNAL_ONLY' END`),
      prepared_by: d('Người lập', 'Prepared by', `COALESCE(pb.full_name, '—')`),
      team: d('Team', 'Team', `COALESCE(tm.name_vi, '—')`),
      submitted_at: d('Ngày trình', 'Submitted', 't.submitted_at', 'date'),
      internal_approved_at: d('Ngày duyệt nội bộ', 'Internal approval', 't.internal_approved_at', 'date'),
      approved_at: d('Ngày duyệt cuối', 'Final approval', 't.approved_at', 'date'),
    },
    measures: {
      ttms: m('Số TTMS', 'TTMS', 'count(*)', 'COUNT', 'Số tờ trình mua sắm.', 'count(TTMS)'),
      approved: m('TTMS đã duyệt', 'Approved TTMS', `count(*) FILTER (WHERE t.status = 'APPROVED')`, 'COUNT', 'TTMS đã được duyệt cuối.', 'count(APPROVED)'),
      value_vnd: m('Giá trị TTMS (VND)', 'TTMS value (VND)', `COALESCE(SUM(t.total_vnd) FILTER (WHERE {FIN} AND t.status NOT IN ('CANCELLED','REJECTED')), 0)`, 'VND',
        'Giá trị gồm VAT của TTMS chưa huỷ / từ chối.', 'Σ ttms.total_vnd', true),
      savings_vnd: m('Tiết kiệm (VND)', 'Savings (VND)', `COALESCE(SUM(sv.baseline - sv.awarded) FILTER (WHERE {FIN} AND t.status = 'APPROVED'), 0)`, 'VND',
        'Dự toán phần số lượng đưa vào TTMS trừ giá trị TTMS được duyệt (cùng công thức KPI SAVINGS_VND).', 'Σ (dự toán × SL TTMS ÷ SL dòng − giá trị TTMS)', true),
      savings_pct: m('Tỷ lệ tiết kiệm', 'Savings rate', `ROUND(100.0 * SUM(sv.baseline - sv.awarded) FILTER (WHERE {FIN} AND t.status = 'APPROVED') / NULLIF(SUM(sv.baseline) FILTER (WHERE {FIN} AND t.status = 'APPROVED'), 0), 2)`, 'PERCENT',
        'Tiết kiệm ÷ dự toán tương ứng.', 'Σ tiết kiệm ÷ Σ dự toán × 100', true),
      avg_cycle_days: m('Thời gian trình → duyệt cuối (ngày LV)', 'Submit → final approval (business days)', avg('vb_business_days(t.submitted_at::date, t.approved_at::date)', `t.status = 'APPROVED' AND t.submitted_at IS NOT NULL`), 'DAYS',
        'Ngày làm việc từ ngày trình đến ngày duyệt cuối.', 'Σ ngày LV ÷ số TTMS đã duyệt'),
      avg_internal_days: m('Thời gian duyệt nội bộ (ngày LV)', 'Internal approval time (business days)', avg('vb_business_days(t.submitted_at::date, t.internal_approved_at::date)', 't.internal_approved_at IS NOT NULL AND t.submitted_at IS NOT NULL'), 'DAYS',
        'Ngày làm việc từ ngày trình đến khi Procurement duyệt nội bộ xong.', 'Σ ngày LV ÷ số TTMS'),
      avg_committee_days: m('Thời gian duyệt HĐQLMS (ngày LV)', 'Committee approval time (business days)', avg('vb_business_days(t.internal_approved_at::date, t.approved_at::date)', `t.committee_required AND t.status = 'APPROVED' AND t.internal_approved_at IS NOT NULL`), 'DAYS',
        'Ngày làm việc từ duyệt nội bộ đến duyệt cuối của HĐQLMS.', 'Σ ngày LV ÷ số TTMS cấp HĐQLMS'),
      rework_pct: m('Tỷ lệ bị trả lại / từ chối', 'Rework rate', pct('count(*) FILTER (WHERE rw.rework)', 'count(*) FILTER (WHERE t.submitted_at IS NOT NULL)'), 'PERCENT',
        'Tỷ lệ TTMS đã trình có ít nhất 1 lần bị trả lại hoặc từ chối.', 'TTMS bị trả lại / từ chối ÷ TTMS đã trình × 100'),
    },
    drill: { entity: 'ttms', id: 't.id', code: 't.code', title: 't.title', status: 't.status', order: 't.code' },
  },

  approval: {
    key: 'approval', label: ['Lượt phê duyệt TTMS', 'TTMS approval steps'], perm: 'ttms.read', source: 'ttms_approvals, ttms, users',
    description: 'Từng bước duyệt nội bộ và HĐQLMS: người duyệt, kết quả, thời gian xử lý.',
    base: (p, ps) => ({
      from: `ttms_approvals a JOIN ttms t ON t.id = a.ttms_id LEFT JOIN users dby ON dby.id = a.decided_by LEFT JOIN users asg ON asg.id = a.assigned_user_id`,
      where: `a.status <> 'superseded' AND ${ttmsAccessCond(p, 'ttms.read', 't', ps)}`, fin: 'FALSE',

    }),
    dims: {
      stage: d('Cấp duyệt', 'Stage', 'a.stage'),
      level: d('Bước / ghế', 'Step / seat', `CASE WHEN a.stage = 'COMMITTEE' THEN COALESCE(a.seat, a.required_role_code) ELSE 'STEP ' || a.step_no || ' · ' || a.required_role_code END`),
      approver: d('Người duyệt', 'Approver', `COALESCE(dby.full_name, asg.full_name, a.required_role_code)`),
      status: d('Kết quả', 'Result', 'a.status'),
      decided_at: d('Ngày quyết định', 'Decided', 'a.decided_at', 'date'),
      activated_at: d('Ngày nhận hồ sơ duyệt', 'Activated', 'a.activated_at', 'date'),
    },
    measures: {
      steps: m('Số lượt duyệt', 'Approval steps', 'count(*)', 'COUNT', 'Số bước duyệt (không gồm bước bị thay thế khi trình lại).', 'count(bước)'),
      decided: m('Đã quyết định', 'Decided', 'count(*) FILTER (WHERE a.decided_at IS NOT NULL)', 'COUNT', 'Bước đã có quyết định.', 'count(decided_at ≠ ∅)'),
      pending: m('Đang chờ duyệt', 'Pending', `count(*) FILTER (WHERE a.status = 'pending')`, 'COUNT', 'Bước đang chờ người duyệt.', 'count(pending)'),
      returned: m('Trả lại / từ chối', 'Returned / rejected', `count(*) FILTER (WHERE a.status IN ('returned','rejected'))`, 'COUNT', 'Bước có quyết định trả lại hoặc từ chối.', 'count(returned + rejected)'),
      avg_turnaround_hours: m('Thời gian duyệt TB (giờ)', 'Avg turnaround (hours)', 'ROUND(AVG(EXTRACT(EPOCH FROM (a.decided_at - a.activated_at)) / 3600) FILTER (WHERE a.decided_at IS NOT NULL AND a.activated_at IS NOT NULL)::numeric, 2)', 'HOURS',
        'Số giờ trung bình từ khi bước duyệt được kích hoạt đến khi có quyết định (cùng công thức KPI APPROVAL_TURNAROUND_HOURS).', 'Σ (decided_at − activated_at) ÷ số bước'),
      avg_pending_hours: m('Thời gian đang chờ TB (giờ)', 'Avg waiting (hours)', `ROUND(AVG(EXTRACT(EPOCH FROM (now() - a.activated_at)) / 3600) FILTER (WHERE a.status = 'pending' AND a.activated_at IS NOT NULL)::numeric, 2)`, 'HOURS',
        'Số giờ trung bình các bước đang chờ đã nằm ở người duyệt.', 'Σ (hiện tại − activated_at) ÷ số bước đang chờ'),
    },
    drill: { entity: 'ttms', id: 't.id', code: 't.code', title: 't.title', status: 't.status', order: 't.code' },
  },

  spend: {
    key: 'spend', label: ['Chi tiêu theo TTMS được duyệt', 'Approved spend'], perm: 'ttms.read', source: 'ttms_lines, ttms, pr_line_items, purchase_requests, vendors, catalog_items',
    description: 'Từng dòng của TTMS đã duyệt cuối: nhà cung cấp, mảng, đơn vị, đơn giá; dùng phân tích chi tiêu, tiết kiệm và lịch sử giá.',
    base: (p, ps) => ({
      from: `ttms_lines tl JOIN ttms t ON t.id = tl.ttms_id JOIN pr_line_items l ON l.id = tl.pr_line_id JOIN purchase_requests pr ON pr.id = l.pr_id
        LEFT JOIN vendors vd ON vd.id = tl.vendor_id LEFT JOIN categories cat ON cat.id = COALESCE(l.category_id, pr.category_id)
        LEFT JOIN departments dep ON dep.id = pr.department_id LEFT JOIN projects prj ON prj.id = pr.project_id LEFT JOIN catalog_items ci ON ci.id = l.catalog_item_id`,
      where: `t.status = 'APPROVED' AND ${ttmsAccessCond(p, 'ttms.read', 't', ps)}`, fin: () => prScopeCond(p, 'pr.view_financial', 'pr', ps),
    }),
    dims: {
      vendor: d('Nhà cung cấp', 'Vendor', `COALESCE(vd.name, '—')`),
      vendor_type: d('Loại NCC (OEM / NPP / SI...)', 'Vendor type', `COALESCE(vd.vendor_type, '—')`),
      vendor_status: d('Tình trạng NCC', 'Vendor status', `COALESCE(vd.status, '—')`),
      category: d('Mảng mua sắm', 'Category', `COALESCE(cat.name_vi, '—')`),
      department: d('Đơn vị yêu cầu', 'Requesting unit', `COALESCE(dep.name_vi, '—')`),
      project: d('Dự án', 'Project', `COALESCE(prj.name, '—')`),
      expense_type: d('CAPEX / OPEX', 'CAPEX / OPEX', 'pr.expense_type'),
      item: d('Hàng hoá / dịch vụ', 'Item', `COALESCE(ci.name, l.item_name)`),
      approved_at: d('Ngày duyệt TTMS', 'TTMS approved', 't.approved_at', 'date'),
    },
    measures: {
      lines: m('Số dòng', 'Lines', 'count(*)', 'COUNT', 'Số dòng TTMS đã duyệt.', 'count(dòng)'),
      ttms: m('Số TTMS', 'TTMS', 'count(DISTINCT t.id)', 'COUNT', 'Số TTMS đã duyệt.', 'count(distinct TTMS)'),
      spend_vnd: m('Chi tiêu (VND)', 'Spend (VND)', 'COALESCE(SUM(tl.total_vnd) FILTER (WHERE {FIN}), 0)', 'VND', 'Giá trị gồm VAT của dòng TTMS được duyệt.', 'Σ ttms_lines.total_vnd', true),
      baseline_vnd: m('Dự toán tương ứng (VND)', 'Baseline (VND)', 'COALESCE(ROUND(SUM(l.est_amount_vnd * tl.quantity / NULLIF(l.quantity, 0)) FILTER (WHERE {FIN}), 0), 0)', 'VND',
        'Dự toán của phần số lượng đưa vào TTMS.', 'Σ est_amount_vnd × SL TTMS ÷ SL dòng', true),
      savings_vnd: m('Tiết kiệm (VND)', 'Savings (VND)', 'COALESCE(ROUND(SUM(l.est_amount_vnd * tl.quantity / NULLIF(l.quantity, 0) - tl.total_vnd) FILTER (WHERE {FIN}), 0), 0)', 'VND',
        'Dự toán tương ứng trừ giá trị TTMS (cùng công thức KPI SAVINGS_VND).', 'Σ (dự toán tương ứng − giá trị TTMS)', true),
      avg_unit_price_vnd: m('Đơn giá TB (VND)', 'Avg unit price (VND)', 'ROUND(AVG(tl.unit_price * tl.fx_rate_to_vnd) FILTER (WHERE {FIN}), 0)', 'VND', 'Đơn giá trước VAT quy đổi VND, trung bình theo dòng.', 'Σ unit_price × tỷ giá ÷ số dòng', true),
      min_unit_price_vnd: m('Đơn giá thấp nhất (VND)', 'Min unit price (VND)', 'ROUND(MIN(tl.unit_price * tl.fx_rate_to_vnd) FILTER (WHERE {FIN}), 0)', 'VND', 'Đơn giá thấp nhất đã mua.', 'min(unit_price × tỷ giá)', true),
      max_unit_price_vnd: m('Đơn giá cao nhất (VND)', 'Max unit price (VND)', 'ROUND(MAX(tl.unit_price * tl.fx_rate_to_vnd) FILTER (WHERE {FIN}), 0)', 'VND', 'Đơn giá cao nhất đã mua.', 'max(unit_price × tỷ giá)', true),
      reference_price_vnd: m('Giá tham chiếu danh mục (VND)', 'Catalogue reference price (VND)', 'ROUND(AVG(ci.reference_price) FILTER (WHERE {FIN}), 0)', 'VND', 'Giá tham chiếu của hàng hoá trong danh mục chuẩn (benchmark).', 'avg(catalog_items.reference_price)', true),
    },
    drill: { entity: 'ttms', id: 't.id', code: 't.code', title: 't.title', status: 't.status', order: 't.code' },
  },

  plan: {
    key: 'plan', label: ['Kế hoạch ngân sách & mua sắm', 'Budget & procurement plan'], perm: 'plan.read', source: 'plan_items, pr_plan_links, purchase_requests',
    description: 'Hạng mục kế hoạch năm và mức thực hiện: ngân sách duyệt, đã phân bổ cho PR, còn lại, tiến độ nộp PR.',
    base: (p, ps) => ({
      from: `plan_items pi LEFT JOIN departments dep ON dep.id = pi.department_id LEFT JOIN categories cat ON cat.id = pi.category_id
        LEFT JOIN projects prj ON prj.id = pi.project_id LEFT JOIN users pic ON pic.id = pi.pic_id
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(k.allocated_amount_vnd), 0) AS allocated, count(*) AS prs, MIN(pr.submitted_at) AS first_submit
                             FROM pr_plan_links k JOIN purchase_requests pr ON pr.id = k.pr_id
                            WHERE k.plan_item_id = pi.id AND pr.deleted_at IS NULL AND pr.status <> 'CANCELLED') al ON true`,
      where: `pi.deleted_at IS NULL AND ${planScopeCond(p, 'plan.read', 'pi', ps)}`, fin: 'TRUE',

    }),
    dims: {
      fiscal_year: d('Năm ngân sách', 'Fiscal year', 'pi.fiscal_year', 'number'),
      status: d('Trạng thái', 'Status', 'pi.status'),
      plan_type: d('Loại kế hoạch', 'Plan type', 'pi.plan_type'),
      department: d('Đơn vị', 'Unit', `COALESCE(dep.name_vi, '—')`),
      category: d('Mảng mua sắm', 'Category', `COALESCE(cat.name_vi, '—')`),
      project: d('Dự án', 'Project', `COALESCE(prj.name, '—')`),
      expense_type: d('CAPEX / OPEX', 'CAPEX / OPEX', `COALESCE(pi.expense_type, '—')`),
      purchase_type: d('Loại mua sắm', 'Purchase type', `COALESCE(pi.purchase_type, '—')`),
      priority: d('Mức ưu tiên', 'Priority', `COALESCE(pi.priority, '—')`),
      pic: d('Người phụ trách', 'PIC', `COALESCE(pic.full_name, '—')`),
      planned_quarter: d('Quý dự kiến trình', 'Planned quarter', `CASE WHEN pi.planned_submit_month IS NULL THEN '—' ELSE 'Q' || ((pi.planned_submit_month - 1) / 3 + 1) END`),
      progress: d('Tiến độ nộp PR', 'PR submission progress', `CASE WHEN pi.status NOT IN ('APPROVED','CLOSED') THEN 'NOT_APPROVED' WHEN al.prs > 0 THEN 'PR_SUBMITTED'
        WHEN pi.planned_pr_receive_date < CURRENT_DATE THEN 'DELAYED' ELSE 'NOT_DUE' END`),
      planned_pr_receive_date: d('Ngày dự kiến nhận PR', 'Planned PR receipt', 'pi.planned_pr_receive_date', 'date'),
      planned_completion_date: d('Ngày dự kiến hoàn thành', 'Planned completion', 'pi.planned_completion_date', 'date'),
    },
    measures: {
      items: m('Số hạng mục', 'Plan items', 'count(*)', 'COUNT', 'Số hạng mục kế hoạch.', 'count(hạng mục)'),
      approved_vnd: m('Ngân sách được duyệt (VND)', 'Approved budget (VND)', `COALESCE(SUM(pi.approved_amount_vnd) FILTER (WHERE pi.status IN ('APPROVED','CLOSED')), 0)`, 'VND',
        'Ngân sách được duyệt hiện hành của hạng mục đã duyệt.', 'Σ approved_amount_vnd (APPROVED, CLOSED)'),
      original_vnd: m('Ngân sách duyệt ban đầu (VND)', 'Original approved (VND)', `COALESCE(SUM(COALESCE(pi.original_approved_vnd, pi.approved_amount_vnd)) FILTER (WHERE pi.status IN ('APPROVED','CLOSED')), 0)`, 'VND',
        'Ngân sách duyệt lần đầu (Original plan), trước các lần điều chỉnh.', 'Σ original_approved_vnd'),
      allocated_vnd: m('Đã phân bổ cho PR (VND)', 'Allocated to PRs (VND)', 'COALESCE(SUM(al.allocated), 0)', 'VND',
        'Tổng số tiền phân bổ từ hạng mục cho PR gốc chưa huỷ (không cộng PR con).', 'Σ pr_plan_links.allocated_amount_vnd'),
      remaining_vnd: m('Ngân sách còn lại (VND)', 'Remaining budget (VND)', `COALESCE(SUM(pi.approved_amount_vnd - al.allocated) FILTER (WHERE pi.status IN ('APPROVED','CLOSED')), 0)`, 'VND',
        'Ngân sách duyệt trừ số đã phân bổ.', 'Σ (approved − allocated)'),
      utilization_pct: m('Sử dụng ngân sách', 'Budget utilization', pct(`SUM(al.allocated) FILTER (WHERE pi.status IN ('APPROVED','CLOSED'))`, `SUM(pi.approved_amount_vnd) FILTER (WHERE pi.status IN ('APPROVED','CLOSED'))`), 'PERCENT',
        'Đã phân bổ ÷ ngân sách duyệt (cùng công thức KPI BUDGET_UTILIZATION).', 'Σ allocated ÷ Σ approved × 100'),
      completion_pct: m('Hoàn thành kế hoạch (đã có PR)', 'Plan completion (PR submitted)', pct(`count(*) FILTER (WHERE pi.status IN ('APPROVED','CLOSED') AND al.prs > 0)`, `count(*) FILTER (WHERE pi.status IN ('APPROVED','CLOSED'))`), 'PERCENT',
        'Tỷ lệ hạng mục đã duyệt có PR được nộp (cùng ý nghĩa KPI PLAN_COMPLETION).', 'hạng mục có PR ÷ hạng mục đã duyệt × 100'),
      delayed_items: m('Hạng mục chậm nộp PR', 'Delayed / unsubmitted items', `count(*) FILTER (WHERE pi.status = 'APPROVED' AND al.prs = 0 AND pi.planned_pr_receive_date < CURRENT_DATE)`, 'COUNT',
        'Hạng mục đã duyệt, quá ngày dự kiến nhận PR mà chưa có PR.', 'count(APPROVED, chưa có PR, planned_pr_receive_date < hôm nay)'),
      forecast_vnd: m('Dự báo chi tiêu cuối năm (VND)', 'Year-end spending forecast (VND)',
        `COALESCE(SUM(CASE WHEN pi.status NOT IN ('APPROVED','CLOSED') THEN 0 WHEN al.prs > 0 THEN al.allocated
                           WHEN pi.planned_completion_date IS NULL OR EXTRACT(YEAR FROM pi.planned_completion_date) = pi.fiscal_year THEN pi.approved_amount_vnd ELSE 0 END), 0)`, 'VND',
        'Đã phân bổ của hạng mục có PR + ngân sách duyệt của hạng mục chưa có PR nhưng còn dự kiến thực hiện trong năm.', 'Σ allocated (có PR) + Σ approved (chưa có PR, hoàn thành dự kiến trong năm)'),
    },
    drill: { entity: 'plan', id: 'pi.id', code: 'pi.code', title: 'pi.name', status: 'pi.status', order: 'pi.code' },
  },

  package: {
    key: 'package', label: ['Gói mua sắm', 'Procurement packages'], perm: 'package.read', source: 'procurement_packages, package_plan_links, plan_items, package_milestones, package_risks',
    description: 'Gói mua sắm theo phạm vi xem gói (Menu 06): trạng thái, tiến độ, chậm, mốc quá hạn, rủi ro; ngân sách kế hoạch liên kết và dự phòng chỉ cộng gói người xem được xem tài chính (pr.view_financial).',
    base: (p, ps) => ({
      from: `procurement_packages g LEFT JOIN package_types pt ON pt.code = g.package_type LEFT JOIN departments dep ON dep.id = g.requesting_department_id
        LEFT JOIN users pic ON pic.id = g.pic_id
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(pi.approved_amount_vnd) FILTER (WHERE pi.status IN ('APPROVED','CLOSED')), 0) AS plan_vnd
                             FROM package_plan_links l JOIN plan_items pi ON pi.id = l.plan_item_id WHERE l.package_id = g.id AND pi.deleted_at IS NULL) pb ON true
        LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE m.actual_date IS NULL AND m.planned_date < CURRENT_DATE) AS overdue
                             FROM package_milestones m WHERE m.package_id = g.id AND m.deleted_at IS NULL) ms ON true
        LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE r.status = 'OPEN') AS open, count(*) FILTER (WHERE r.status = 'OPEN' AND r.likelihood * r.impact >= 8) AS high_open
                             FROM package_risks r WHERE r.package_id = g.id AND r.deleted_at IS NULL) rk ON true`,
      where: `g.deleted_at IS NULL AND ${packageScopeCond(p, 'package.read', 'g', ps)}`, fin: () => packageFinCond(p, 'g', ps),
    }),
    dims: {
      code: d('Mã gói', 'Package code', 'g.code'),
      status: d('Trạng thái', 'Status', 'g.status'),
      nature: d('Tính chất gói', 'Nature', 'g.nature'),
      package_type: d('Loại gói', 'Package type', `COALESCE(pt.name_vi, g.package_type, '—')`),
      fiscal_year: d('Năm ngân sách', 'Fiscal year', 'g.fiscal_year', 'number'),
      department: d('Đơn vị đề xuất', 'Requesting unit', `COALESCE(dep.name_vi, '—')`),
      pic: d('Người phụ trách', 'PIC', `COALESCE(pic.full_name, '—')`),
      risk_level: d('Mức rủi ro', 'Risk level', 'g.risk_level'),
      expense_type: d('CAPEX / OPEX', 'CAPEX / OPEX', `COALESCE(g.expense_type, '—')`),
      schedule: d('Tình trạng tiến độ', 'Schedule state', `CASE WHEN g.status IN ('COMPLETED','CANCELLED') THEN g.status
        WHEN g.planned_completion_date < CURRENT_DATE OR g.required_golive_date < CURRENT_DATE THEN 'DELAYED' ELSE 'ON_TRACK' END`),
      planned_completion_date: d('Ngày dự kiến hoàn thành', 'Planned completion', 'g.planned_completion_date', 'date'),
    },
    measures: {
      packages: m('Số gói', 'Packages', 'count(*)', 'COUNT', 'Số gói mua sắm xem được (không gồm gói đã xoá).', 'count(gói)'),
      active: m('Gói đang thực hiện', 'Open packages', `count(*) FILTER (WHERE g.status NOT IN ('COMPLETED','CANCELLED'))`, 'COUNT',
        'Gói chưa hoàn thành và chưa huỷ.', 'count(status ∉ {COMPLETED, CANCELLED})'),
      delayed: m('Gói chậm tiến độ', 'Delayed packages', `count(*) FILTER (WHERE g.status NOT IN ('COMPLETED','CANCELLED') AND (g.planned_completion_date < CURRENT_DATE OR g.required_golive_date < CURRENT_DATE))`, 'COUNT',
        'Gói chưa xong đã quá ngày dự kiến hoàn thành hoặc ngày go-live yêu cầu (cùng quy tắc danh sách gói).', 'count(chưa xong, planned_completion < hôm nay hoặc golive < hôm nay)'),
      completed: m('Gói hoàn thành', 'Completed packages', `count(*) FILTER (WHERE g.status = 'COMPLETED')`, 'COUNT', 'Gói trạng thái COMPLETED.', 'count(COMPLETED)'),
      on_time_pct: m('Hoàn thành đúng hạn', 'Completed on time', pct(`count(*) FILTER (WHERE g.status = 'COMPLETED' AND (g.planned_completion_date IS NULL OR g.actual_completion_date <= g.planned_completion_date))`, `count(*) FILTER (WHERE g.status = 'COMPLETED')`), 'PERCENT',
        'Tỷ lệ gói hoàn thành không muộn hơn ngày dự kiến (gói không có ngày dự kiến tính là đúng hạn).', 'hoàn thành ≤ dự kiến ÷ hoàn thành × 100'),
      avg_progress: m('Tiến độ bình quân', 'Average progress', avg('g.progress_pct', `g.status NOT IN ('COMPLETED','CANCELLED')`), 'PERCENT',
        'Bình quân % tiến độ khai báo của gói đang thực hiện.', 'AVG(progress_pct) gói chưa xong'),
      overdue_milestones: m('Mốc quá hạn', 'Overdue milestones', 'COALESCE(SUM(ms.overdue), 0)', 'COUNT',
        'Mốc tiến độ của gói chưa có ngày thực tế mà đã qua ngày kế hoạch.', 'Σ mốc (actual_date trống, planned_date < hôm nay)'),
      open_risks: m('Rủi ro đang mở', 'Open risks', 'COALESCE(SUM(rk.open), 0)', 'COUNT', 'Rủi ro trạng thái OPEN của gói.', 'Σ rủi ro OPEN'),
      high_risks: m('Rủi ro cao đang mở', 'Open high risks', 'COALESCE(SUM(rk.high_open), 0)', 'COUNT',
        'Rủi ro OPEN có điểm (khả năng × tác động) từ 8 trở lên, tức mức Cao / Nghiêm trọng như tab Rủi ro.', 'Σ rủi ro OPEN, likelihood × impact ≥ 8'),
      plan_budget_vnd: m('Ngân sách kế hoạch liên kết (VND)', 'Linked plan budget (VND)', `COALESCE(SUM(pb.plan_vnd) FILTER (WHERE {FIN}), 0)`, 'VND',
        'Ngân sách duyệt của các gói kế hoạch liên kết với gói (mỗi gói kế hoạch thuộc tối đa một gói nên không cộng trùng); chỉ cộng gói người xem được xem tài chính.', 'Σ approved_amount_vnd (gói kế hoạch APPROVED / CLOSED liên kết)', true),
      contingency_vnd: m('Dự phòng của gói (VND)', 'Package contingency (VND)', `COALESCE(SUM(g.contingency_vnd) FILTER (WHERE {FIN} AND g.status <> 'CANCELLED'), 0)`, 'VND',
        'Dự phòng khai báo trên gói chưa huỷ; chỉ cộng gói người xem được xem tài chính.', 'Σ contingency_vnd (≠ CANCELLED)', true),
    },
    drill: { entity: 'package', id: 'g.id', code: 'g.code', title: 'g.name', status: 'g.status', order: 'g.code' },
  },

  contract: {
    key: 'contract', label: ['Hợp đồng / phụ lục', 'Contracts / appendices'], perm: 'contract.read', source: 'contracts, vendors, v_payment_milestones',
    description: 'Danh mục hợp đồng, phụ lục theo quyền xem (gồm quyền được cấp theo hồ sơ); giá trị chỉ cộng khi người xem được xem giá.',
    base: (p, ps) => ({
      from: `contracts ct JOIN vendors vd ON vd.id = ct.vendor_id LEFT JOIN users ow ON ow.id = ct.owner_id
        LEFT JOIN LATERAL (SELECT COALESCE(SUM(v.paid_vnd), 0) AS paid_vnd FROM v_payment_milestones v WHERE v.contract_id = ct.id AND NOT v.is_cancelled) py ON true`,
      where: `ct.deleted_at IS NULL AND ${contractReadCond(p, 'ct', ps)}`, fin: () => contractPriceCond(p, ps),
    }),
    dims: {
      status: d('Trạng thái', 'Status', 'ct.status'),
      doc_type: d('Loại hồ sơ', 'Document type', 'ct.doc_type'),
      vendor: d('Nhà cung cấp', 'Vendor', 'vd.name'),
      vendor_type: d('Loại NCC', 'Vendor type', `COALESCE(vd.vendor_type, '—')`),
      vendor_status: d('Tình trạng NCC', 'Vendor status', 'vd.status'),
      owner: d('Người quản lý', 'Owner', `COALESCE(ow.full_name, '—')`),
      expiry_bucket: d('Thời hạn còn lại', 'Time to expiry', `CASE WHEN ct.expiry_date IS NULL THEN 'NO_EXPIRY' WHEN ct.expiry_date < CURRENT_DATE THEN 'EXPIRED'
        WHEN ct.expiry_date <= CURRENT_DATE + 30 THEN '≤30' WHEN ct.expiry_date <= CURRENT_DATE + 60 THEN '31-60' WHEN ct.expiry_date <= CURRENT_DATE + 90 THEN '61-90' ELSE '>90' END`),
      signed_date: d('Ngày ký', 'Signed', 'ct.signed_date', 'date'),
      expiry_date: d('Ngày hết hạn', 'Expiry', 'ct.expiry_date', 'date'),
    },
    measures: {
      contracts: m('Số hợp đồng / phụ lục', 'Contracts / appendices', 'count(*)', 'COUNT', 'Số hồ sơ hợp đồng và phụ lục xem được.', 'count(hồ sơ)'),
      active: m('Đang hiệu lực', 'Active', `count(*) FILTER (WHERE ct.status = 'ACTIVE')`, 'COUNT', 'Hồ sơ trạng thái ACTIVE.', 'count(ACTIVE)'),
      expiring_90: m('Sắp hết hạn (≤90 ngày)', 'Expiring ≤90 days', `count(*) FILTER (WHERE ct.status = 'ACTIVE' AND ct.expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 90)`, 'COUNT',
        'Hợp đồng đang hiệu lực hết hạn trong 90 ngày tới.', 'count(ACTIVE, hôm nay ≤ expiry ≤ hôm nay + 90)'),
      value_vnd: m('Giá trị (VND)', 'Value (VND)', `COALESCE(SUM(ct.total_vnd) FILTER (WHERE {FIN} AND ct.status <> 'CANCELLED'), 0)`, 'VND',
        'Giá trị gồm VAT; hợp đồng chính và phụ lục là các giá trị riêng (phụ lục là phần bổ sung), chỉ cộng hồ sơ người xem được xem giá.', 'Σ total_vnd (≠ CANCELLED)', true),
      paid_vnd: m('Đã thanh toán (VND)', 'Paid (VND)', `COALESCE(SUM(py.paid_vnd) FILTER (WHERE {FIN} AND ct.status <> 'CANCELLED'), 0)`, 'VND',
        'Số đã trả ròng (trừ hoàn tiền) trên các đợt thanh toán của hồ sơ.', 'Σ paid_vnd', true),
      outstanding_vnd: m('Giá trị còn lại (VND)', 'Outstanding (VND)', `COALESCE(SUM(ct.total_vnd - py.paid_vnd) FILTER (WHERE {FIN} AND ct.status <> 'CANCELLED'), 0)`, 'VND',
        'Giá trị hồ sơ trừ số đã trả.', 'Σ (total_vnd − paid_vnd)', true),
    },
    drill: { entity: 'contract', id: 'ct.id', code: 'ct.code', title: 'ct.title', status: 'ct.status', order: 'ct.code' },
  },

  payment_milestone: {
    key: 'payment_milestone', label: ['Đợt thanh toán (kế hoạch vs thực tế)', 'Payment milestones (planned vs actual)'], perm: 'payment.read',
    source: 'v_payment_milestones (payment_milestones, payments), contracts, vendors',
    description: 'Đợt thanh toán theo hợp đồng: kế hoạch, đã trả ròng, còn lại, trễ hạn, dự báo dòng tiền.',
    base: (p, ps) => ({
      from: `v_payment_milestones ms JOIN contracts ct ON ct.id = ms.contract_id JOIN vendors vd ON vd.id = ct.vendor_id LEFT JOIN users ow ON ow.id = ms.owner_id`,
      where: `ct.deleted_at IS NULL AND ${contractReadCond(p, 'ct', ps)} AND (${contractScopeCond(p, 'payment.read', 'ct', ps)} OR ${contractLevel1(p, ps)})`,
      fin: () => contractPriceCond(p, ps),
    }),
    dims: {
      status: d('Trạng thái thanh toán', 'Payment status', 'ms.derived_status'),
      contract: d('Hợp đồng', 'Contract', 'ct.code'),
      vendor: d('Nhà cung cấp', 'Vendor', 'vd.name'),
      owner: d('Người phụ trách thanh toán', 'Payment owner', `COALESCE(ow.full_name, '—')`),
      planned_date: d('Ngày thanh toán dự kiến', 'Planned date', 'ms.planned_date', 'date'),
      forecast_month: d('Tháng dự báo chi', 'Forecast month', `to_char(GREATEST(COALESCE(ms.planned_date, CURRENT_DATE), CURRENT_DATE), 'YYYY-MM')`),
      last_paid_date: d('Ngày trả gần nhất', 'Last paid', 'ms.last_paid_date', 'date'),
    },
    measures: {
      milestones: m('Số đợt thanh toán', 'Milestones', 'count(*) FILTER (WHERE NOT ms.is_cancelled)', 'COUNT', 'Số đợt chưa huỷ.', 'count(đợt ≠ huỷ)'),
      planned_vnd: m('Kế hoạch (VND)', 'Planned (VND)', 'COALESCE(SUM(ms.planned_total_vnd) FILTER (WHERE {FIN} AND NOT ms.is_cancelled), 0)', 'VND', 'Số tiền dự kiến (gồm VAT) của các đợt chưa huỷ.', 'Σ planned_total_vnd', true),
      paid_vnd: m('Thực tế đã trả (VND)', 'Actual paid (VND)', 'COALESCE(SUM(ms.paid_vnd) FILTER (WHERE {FIN} AND NOT ms.is_cancelled), 0)', 'VND', 'Đã trả ròng = chi − hoàn tiền, chỉ tính khoản đã xác nhận PAID.', 'Σ paid_vnd', true),
      outstanding_vnd: m('Còn phải trả (VND)', 'Outstanding (VND)', 'COALESCE(SUM(ms.outstanding_vnd) FILTER (WHERE {FIN} AND NOT ms.is_cancelled), 0)', 'VND', 'Kế hoạch trừ đã trả của các đợt chưa huỷ.', 'Σ (planned − paid)', true),
      variance_vnd: m('Chênh lệch thực tế − kế hoạch (VND)', 'Variance (VND)', 'COALESCE(SUM(ms.variance_vnd) FILTER (WHERE {FIN} AND NOT ms.is_cancelled), 0)', 'VND', 'Đã trả trừ kế hoạch.', 'Σ (paid − planned)', true),
      overdue: m('Đợt quá hạn', 'Overdue milestones', `count(*) FILTER (WHERE ms.derived_status = 'OVERDUE')`, 'COUNT', 'Đợt đã qua ngày dự kiến mà chưa trả đủ.', 'count(OVERDUE)'),
      overdue_vnd: m('Số tiền quá hạn (VND)', 'Overdue amount (VND)', `COALESCE(SUM(ms.outstanding_vnd) FILTER (WHERE {FIN} AND ms.derived_status = 'OVERDUE'), 0)`, 'VND', 'Còn phải trả của các đợt quá hạn.', 'Σ outstanding (OVERDUE)', true),
      upcoming_30: m('Sắp đến hạn 30 ngày', 'Due in 30 days', `count(*) FILTER (WHERE ms.derived_status IN ('NOT_DUE','PARTIALLY_PAID') AND ms.planned_date <= CURRENT_DATE + 30)`, 'COUNT', 'Đợt chưa trả đủ, đến hạn trong 30 ngày tới.', 'count(chưa đủ, planned_date ≤ hôm nay + 30)'),
      avg_delay_days: m('Số ngày trễ TB', 'Avg delay days', avg('ms.delay_days', 'NOT ms.is_cancelled AND ms.planned_date IS NOT NULL'), 'DAYS', 'Ngày trả cuối (hoặc hôm nay nếu chưa trả đủ) trừ ngày dự kiến, không âm.', 'Σ delay_days ÷ số đợt'),
    },
    drill: { entity: 'contract', id: 'ct.id', code: `ct.code || ' / ' || ms.code`, title: 'ms.description', status: 'ms.derived_status', order: 'ct.code, ms.seq' },
  },

  payment: {
    key: 'payment', label: ['Khoản thanh toán', 'Payments'], perm: 'payment.read', source: 'payments, payment_milestones, contracts',
    description: 'Từng đề nghị / khoản thanh toán (gồm tạm ứng, giữ lại, hoàn tiền, điều chỉnh).',
    base: (p, ps) => ({
      from: `payments py JOIN payment_milestones ms ON ms.id = py.milestone_id JOIN contracts ct ON ct.id = ms.contract_id JOIN vendors vd ON vd.id = ct.vendor_id
        LEFT JOIN users rq ON rq.id = py.requested_by`,
      where: `ct.deleted_at IS NULL AND ${contractReadCond(p, 'ct', ps)} AND (${contractScopeCond(p, 'payment.read', 'ct', ps)} OR ${contractLevel1(p, ps)})`,
      fin: () => contractPriceCond(p, ps),
    }),
    dims: {
      status: d('Trạng thái', 'Status', 'py.status'),
      payment_type: d('Loại thanh toán', 'Payment type', 'py.payment_type'),
      vendor: d('Nhà cung cấp', 'Vendor', 'vd.name'),
      requested_by: d('Người lập đề nghị', 'Requested by', `COALESCE(rq.full_name, '—')`),
      request_date: d('Ngày đề nghị', 'Request date', 'py.request_date', 'date'),
      actual_date: d('Ngày chi thực tế', 'Paid date', 'py.actual_date', 'date'),
    },
    measures: {
      payments: m('Số khoản', 'Payments', 'count(*)', 'COUNT', 'Số đề nghị / khoản thanh toán.', 'count(khoản)'),
      paid: m('Khoản đã chi', 'Paid', `count(*) FILTER (WHERE py.status = 'PAID')`, 'COUNT', 'Khoản đã xác nhận chi (PAID).', 'count(PAID)'),
      amount_vnd: m('Số tiền (VND)', 'Amount (VND)', `COALESCE(SUM(CASE WHEN py.payment_type = 'REFUND' THEN -py.amount_vnd ELSE py.amount_vnd END) FILTER (WHERE {FIN} AND py.status = 'PAID'), 0)`, 'VND',
        'Số đã chi ròng (hoàn tiền mang dấu âm) của khoản PAID.', 'Σ amount_vnd (PAID, hoàn tiền âm)', true),
      on_time_pct: m('Chi đúng hạn', 'Paid on time', pct(`count(*) FILTER (WHERE py.status = 'PAID' AND py.payment_type <> 'REFUND' AND ms.planned_date IS NOT NULL AND py.actual_date <= ms.planned_date)`,
        `count(*) FILTER (WHERE py.status = 'PAID' AND py.payment_type <> 'REFUND' AND ms.planned_date IS NOT NULL)`), 'PERCENT',
        'Trong các khoản đã chi (trừ hoàn tiền), tỷ lệ chi không muộn hơn ngày dự kiến của đợt (cùng công thức KPI PAYMENT_ON_TIME).', 'khoản chi ≤ ngày dự kiến ÷ khoản đã chi × 100'),
      avg_processing_days: m('Đề nghị → chi (ngày LV)', 'Request → paid (business days)', avg('vb_business_days(py.request_date, py.actual_date)', `py.status = 'PAID' AND py.request_date IS NOT NULL`), 'DAYS',
        'Ngày làm việc từ ngày đề nghị đến ngày chi.', 'Σ ngày LV ÷ số khoản đã chi'),
    },
    drill: { entity: 'contract', id: 'ct.id', code: `ct.code || ' / ' || py.code`, title: 'ms.description', status: 'py.status', order: 'py.code' },
  },

  kpi: {
    key: 'kpi', label: ['Kết quả KPI', 'KPI results'], perm: 'kpi.read', source: 'kpi_results, kpi_evaluations, kpi_definitions, kpi_periods',
    description: 'Kết quả từng KPI theo kỳ và đối tượng (Phòng / Team / nhân viên) trong phạm vi được xem.',
    base: (p, ps) => ({
      from: `kpi_results r JOIN kpi_evaluations e ON e.id = r.evaluation_id JOIN kpi_definitions kd ON kd.id = r.kpi_id JOIN kpi_periods pe ON pe.id = e.period_id
        JOIN kpi_scorecards sc ON sc.id = e.scorecard_id JOIN LATERAL (SELECT count(*) AS n FROM kpi_results r2 WHERE r2.evaluation_id = e.id) ec ON true
        LEFT JOIN users su ON e.subject_type = 'USER' AND su.id = e.subject_id LEFT JOIN teams st ON e.subject_type = 'TEAM' AND st.id = e.subject_id
        LEFT JOIN departments sd ON e.subject_type = 'DEPARTMENT' AND sd.id = e.subject_id`,
      where: evalScope(p, ps.values), fin: 'FALSE',

    }),
    dims: {
      period: d('Kỳ', 'Period', 'pe.code'),
      period_type: d('Loại kỳ', 'Period type', 'pe.period_type'),
      kpi: d('KPI', 'KPI', 'kd.name_vi'),
      kpi_code: d('Mã KPI', 'KPI code', 'kd.code'),
      subject_type: d('Loại đối tượng', 'Subject type', 'e.subject_type'),
      subject: d('Đối tượng', 'Subject', 'COALESCE(su.full_name, st.name_vi, sd.name_vi)'),
      scorecard: d('Bộ chỉ tiêu', 'Scorecard', 'sc.name'),
      status: d('Trạng thái đánh giá', 'Evaluation status', 'e.status'),
      rating: d('Xếp loại', 'Rating', `COALESCE(e.rating, '—')`),
      period_start: d('Ngày bắt đầu kỳ', 'Period start', 'pe.start_date', 'date'),
    },
    measures: {
      results: m('Số kết quả KPI', 'KPI results', 'count(*)', 'COUNT', 'Số dòng kết quả (1 KPI × 1 đối tượng × 1 kỳ).', 'count(kết quả)'),
      evaluations: m('Số đánh giá', 'Evaluations', 'count(DISTINCT e.id)', 'COUNT', 'Số bản đánh giá (đối tượng × kỳ).', 'count(distinct đánh giá)'),
      avg_total_score: m('Tổng điểm TB', 'Avg total score', 'ROUND(SUM(e.total_score / ec.n) FILTER (WHERE e.total_score IS NOT NULL) / NULLIF(count(DISTINCT e.id) FILTER (WHERE e.total_score IS NOT NULL), 0), 2)', 'SCORE',
        'Tổng điểm trung bình của các bản đánh giá (mỗi bản tính 1 lần).', 'Σ total_score ÷ số đánh giá'),
      avg_achievement: m('% đạt TB', 'Avg achievement', 'ROUND(AVG(r.achievement_pct), 2)', 'PERCENT', 'Mức đạt trung bình của các KPI có dữ liệu.', 'Σ achievement_pct ÷ số KPI có dữ liệu'),
      target: m('Chỉ tiêu TB', 'Avg target', 'ROUND(AVG(r.target), 2)', 'NUMBER', 'Chỉ tiêu trung bình (đã quy đổi theo số tháng của kỳ với đơn vị đếm / VND).', 'avg(target)'),
      actual: m('Thực tế TB', 'Avg actual', 'ROUND(AVG(r.actual), 2)', 'NUMBER', 'Giá trị thực tế dùng chấm điểm (sau điều chỉnh / nhập tay).', 'avg(actual)'),
      score: m('Điểm KPI', 'KPI score', 'ROUND(SUM(r.score), 2)', 'SCORE', 'Tổng điểm có trọng số của các KPI có dữ liệu.', 'Σ score'),
      adjusted: m('KPI được điều chỉnh', 'Adjusted KPIs', 'count(*) FILTER (WHERE r.is_adjusted)', 'COUNT', 'Số KPI tự động đã được điều chỉnh tay (có lý do).', 'count(is_adjusted)'),
    },
    drill: { entity: 'kpi_evaluation', id: 'e.id', code: `pe.code || ' · ' || kd.code`, title: 'COALESCE(su.full_name, st.name_vi, sd.name_vi)', status: 'e.status', order: 'pe.code, kd.code' },
  },

  workload: {
    key: 'workload', label: ['Khối lượng công việc & năng lực', 'Workload & capacity'], perm: 'task.read', source: 'users, purchase_requests, tasks, ttms_approvals, system_settings',
    description: 'Mỗi nhân sự Phòng Mua sắm trong phạm vi: PR / PR con đang xử lý, task đang mở / quá hạn, việc chờ duyệt, khối lượng theo độ phức tạp và năng lực còn trống.',
    base: (p, ps) => ({
      from: `users u LEFT JOIN teams tm ON tm.id = u.team_id
        LEFT JOIN LATERAL (SELECT count(*) AS prs,
                                  COALESCE(SUM(CASE pr.priority WHEN 'urgent' THEN 3 WHEN 'high' THEN 2 WHEN 'low' THEN 0.5 ELSE 1 END), 0) AS pr_points,
                                  count(*) FILTER (WHERE pr.deadline < CURRENT_DATE) AS prs_overdue
                             FROM purchase_requests pr
                            WHERE pr.pic_id = u.id AND pr.deleted_at IS NULL AND pr.status NOT IN ('DRAFT','CLOSED','CANCELLED')
                              AND NOT EXISTS (SELECT 1 FROM purchase_requests ch WHERE ch.parent_id = pr.id AND ch.deleted_at IS NULL)) wp ON true
        LEFT JOIN LATERAL (SELECT count(*) AS tasks, count(*) FILTER (WHERE t.deadline < CURRENT_DATE) AS overdue,
                                  count(*) FILTER (WHERE t.deadline BETWEEN CURRENT_DATE AND CURRENT_DATE + 7) AS due7,
                                  count(*) FILTER (WHERE t.pr_id IS NULL) AS non_pr,
                                  COALESCE(SUM(CASE t.priority WHEN 'urgent' THEN 1.5 WHEN 'high' THEN 1 WHEN 'low' THEN 0.25 ELSE 0.5 END), 0) AS task_points
                             FROM tasks t WHERE t.assignee_id = u.id AND t.deleted_at IS NULL AND t.status NOT IN ('done','cancelled')) wt ON true
        LEFT JOIN LATERAL (SELECT count(*) AS pending FROM ttms_approvals a WHERE a.assigned_user_id = u.id AND a.status = 'pending') wa ON true
        LEFT JOIN LATERAL (SELECT COALESCE((SELECT (value #>> '{}')::numeric FROM system_settings WHERE key = 'workload.capacity_points'), 20) AS capacity) cp ON true`,
      where: `u.deleted_at IS NULL AND u.status = 'active'
        AND u.department_id = (SELECT id FROM departments WHERE code = COALESCE((SELECT value #>> '{}' FROM system_settings WHERE key = 'kpi.department_code'), 'PROC'))
        AND ${workloadScope(p, ps)}`,
      fin: 'FALSE',

    }),
    dims: {
      person: d('Nhân sự', 'Person', 'u.full_name'),
      team: d('Team', 'Team', `COALESCE(tm.name_vi, '—')`),
      load_level: d('Mức tải', 'Load level', `CASE WHEN (wp.pr_points + wt.task_points) > cp.capacity THEN 'OVERLOADED' WHEN (wp.pr_points + wt.task_points) >= cp.capacity * 0.8 THEN 'HIGH' ELSE 'NORMAL' END`),
    },
    measures: {
      people: m('Số nhân sự', 'People', 'count(*)', 'COUNT', 'Số nhân sự Phòng Mua sắm đang hoạt động.', 'count(nhân sự)'),
      active_prs: m('PR / PR con đang xử lý', 'Active PRs / child PRs', 'COALESCE(SUM(wp.prs), 0)', 'COUNT', 'PR lá đang xử lý mà nhân sự là PIC.', 'Σ PR lá đang xử lý'),
      overdue_prs: m('PR quá hạn', 'Overdue PRs', 'COALESCE(SUM(wp.prs_overdue), 0)', 'COUNT', 'PR lá đang xử lý đã quá hạn.', 'Σ PR quá hạn'),
      active_tasks: m('Task đang mở', 'Active tasks', 'COALESCE(SUM(wt.tasks), 0)', 'COUNT', 'Task chưa xong / huỷ được giao.', 'Σ task đang mở'),
      overdue_tasks: m('Task quá hạn', 'Overdue tasks', 'COALESCE(SUM(wt.overdue), 0)', 'COUNT', 'Task đang mở đã quá hạn.', 'Σ task quá hạn'),
      due_7d: m('Hạn trong 7 ngày', 'Due in 7 days', 'COALESCE(SUM(wt.due7), 0)', 'COUNT', 'Task đang mở có hạn trong 7 ngày tới.', 'Σ task hạn ≤ 7 ngày'),
      admin_tasks: m('Việc hành chính / báo cáo / thanh toán', 'Admin / reporting / payment tasks', 'COALESCE(SUM(wt.non_pr), 0)', 'COUNT', 'Task đang mở không gắn PR.', 'Σ task không gắn PR'),
      pending_approvals: m('Việc chờ mình duyệt', 'Pending approvals', 'COALESCE(SUM(wa.pending), 0)', 'COUNT', 'Bước duyệt TTMS đang chờ nhân sự.', 'Σ bước pending'),
      weighted_load: m('Khối lượng theo độ phức tạp (điểm)', 'Complexity-weighted load (points)', 'COALESCE(SUM(wp.pr_points + wt.task_points), 0)', 'NUMBER',
        'PR: khẩn 3, cao 2, trung bình 1, thấp 0,5 điểm; task: khẩn 1,5, cao 1, trung bình 0,5, thấp 0,25 điểm.', 'Σ điểm PR + Σ điểm task'),
      capacity: m('Năng lực (điểm)', 'Capacity (points)', 'COALESCE(SUM(cp.capacity), 0)', 'NUMBER', 'Năng lực chuẩn mỗi người (cấu hình workload.capacity_points, mặc định 20).', 'Σ capacity'),
      available: m('Năng lực còn trống (điểm)', 'Available capacity (points)', 'COALESCE(SUM(GREATEST(cp.capacity - wp.pr_points - wt.task_points, 0)), 0)', 'NUMBER', 'Năng lực trừ khối lượng hiện tại, không âm.', 'Σ max(capacity − load, 0)'),
    },
    drill: { entity: 'user', id: 'u.id', code: 'u.username', title: 'u.full_name', status: `CASE WHEN (wp.pr_points + wt.task_points) > cp.capacity THEN 'OVERLOADED' ELSE 'OK' END`, order: 'u.full_name' },
  },

  audit: {
    key: 'audit', label: ['Nhật ký hoạt động & kiểm soát', 'Activity & audit log'], perm: 'audit.read', source: 'audit_logs, users, departments',
    description: 'Mọi hoạt động được ghi nhận (đăng nhập, xem, tạo, sửa, duyệt, xuất dữ liệu, từ chối truy cập, thay đổi quyền...).',
    base: () => ({
      from: `audit_logs al LEFT JOIN users au ON au.id = al.actor_id LEFT JOIN departments adep ON adep.id = au.department_id LEFT JOIN teams atm ON atm.id = au.team_id`,
      where: 'TRUE', fin: 'FALSE',

    }),
    dims: {
      action: d('Hành động', 'Action', 'al.action'),
      module: d('Phân hệ', 'Module', `split_part(al.action, '.', 1)`),
      entity: d('Đối tượng', 'Entity', `COALESCE(al.entity, '—')`),
      actor: d('Người thực hiện', 'Actor', `COALESCE(au.full_name, al.actor_username, '—')`),
      department: d('Đơn vị', 'Unit', `COALESCE(adep.name_vi, '—')`),
      team: d('Team', 'Team', `COALESCE(atm.name_vi, '—')`),
      ip: d('IP', 'IP', `COALESCE(al.ip, '—')`),
      result: d('Kết quả', 'Result', `CASE WHEN al.action ~ '(failed|blocked|denied|reuse)' THEN 'FAILED' ELSE 'OK' END`),
      occurred_at: d('Thời điểm', 'Time', 'al.occurred_at', 'date'),
    },
    measures: {
      events: m('Số sự kiện', 'Events', 'count(*)', 'COUNT', 'Số bản ghi nhật ký.', 'count(bản ghi)'),
      users: m('Số người dùng', 'Users', 'count(DISTINCT al.actor_id)', 'COUNT', 'Số người dùng phát sinh hoạt động.', 'count(distinct actor)'),
      failed_logins: m('Đăng nhập thất bại', 'Failed logins', `count(*) FILTER (WHERE al.action IN ('auth.login_failed','auth.login_blocked'))`, 'COUNT', 'Số lần đăng nhập sai / bị chặn.', 'count(login_failed + login_blocked)'),
      security_events: m('Sự kiện bảo mật', 'Security events', `count(*) FILTER (WHERE al.action ~ '(failed|blocked|denied|reuse)' OR al.action LIKE 'role.%' OR al.action LIKE 'user.%')`, 'COUNT',
        'Đăng nhập thất bại, chặn, từ chối truy cập, phát hiện dùng lại token, thay đổi người dùng / quyền.', 'count(sự kiện bảo mật)'),
      exports: m('Lượt xuất dữ liệu', 'Exports', `count(*) FILTER (WHERE al.action LIKE '%export%')`, 'COUNT', 'Số lần xuất báo cáo / dữ liệu.', 'count(*.export*)'),
    },
    drill: { entity: 'audit', id: 'al.id::text', code: 'al.action', title: `COALESCE(au.full_name, al.actor_username, '—') || ' · ' || COALESCE(al.entity, '') || ' ' || COALESCE(al.entity_id, '')`, status: `to_char(al.occurred_at, 'YYYY-MM-DD HH24:MI')`, order: 'al.id DESC' },
  },
};

/** TTMS: xem giá trị khi có pr.view_financial toàn bộ, hoặc thấy được mọi PR trên TTMS kèm quyền tài chính trên PR đó. */
function finViaPr(p: Principal, ps: SqlParams): string {
  if (!scopeOf(p, 'pr.view_financial')) return 'FALSE';
  return `NOT EXISTS (SELECT 1 FROM ttms_lines fl JOIN pr_line_items fli ON fli.id = fl.pr_line_id JOIN purchase_requests fpr ON fpr.id = fli.pr_id
                       WHERE fl.ttms_id = t.id AND NOT (${prScopeCond(p, 'pr.view_financial', 'fpr', ps)}))`;
}

/** Được xem giá hợp đồng: vai trò có contract.view_value trong phạm vi (và đọc được theo vai trò) hoặc quyền cấp theo hồ sơ có show_price. */
function contractPriceCond(p: Principal, ps: SqlParams): string {
  const me = ps.add(p.id);
  const conf = scopeOf(p, 'pr.read_confidential') === 'all' ? 'TRUE' : `(NOT ct.is_confidential OR ct.created_by = ${me} OR ct.owner_id = ${me})`;
  const roleRead = `(${contractScopeCond(p, 'contract.read', 'ct', ps)} AND ${conf})`;
  const grant = `EXISTS (SELECT 1 FROM contract_access_grants g WHERE g.user_id = ${me} AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()) AND g.can_view AND g.show_price
      AND ((g.contract_id = ct.id AND g.access_level IN (1,2)) OR (g.contract_id = ct.parent_contract_id AND g.access_level = 3 AND ct.id = ANY(g.appendix_ids))))`;
  return `((${roleRead} AND ${contractScopeCond(p, 'contract.view_value', 'ct', ps)}) OR ${grant})`;
}
/** Quyền cấp Level 1 (toàn bộ hợp đồng) cho phép xem thanh toán của hợp đồng đó. */
function contractLevel1(p: Principal, ps: SqlParams): string {
  const me = ps.add(p.id);
  return `EXISTS (SELECT 1 FROM contract_access_grants g WHERE g.user_id = ${me} AND g.contract_id = ct.id AND g.access_level = 1 AND g.can_view
            AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()))`;
}
/** Phạm vi khối lượng công việc theo task.read: own = bản thân, team = cùng team, department / all = toàn phòng. */
function workloadScope(p: Principal, ps: SqlParams): string {
  const scope = scopeOf(p, 'task.read');
  if (scope === 'all' || scope === 'department') return 'TRUE';
  if (scope === 'team' && p.teamId) return `(u.id = ${ps.add(p.id)} OR u.team_id = ${ps.add(p.teamId)})`;
  if (scope === 'own' || scope === 'team') return `u.id = ${ps.add(p.id)}`;
  return 'FALSE';
}

export const datasetFor = (p: Principal, key: string): Dataset | null => {
  const ds = DATASETS[key];
  return ds && p.perms[ds.perm] ? ds : null;
};
