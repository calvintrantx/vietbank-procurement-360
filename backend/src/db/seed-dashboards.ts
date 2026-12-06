/**
 * 34 dashboard mẫu (mục 15). Chỉ lưu cấu hình widget (nguồn dữ liệu, chiều, chỉ số, bộ lọc, biểu đồ, vị trí);
 * KHÔNG có số liệu cứng: mọi số liệu được truy vấn từ database theo quyền người xem khi mở dashboard.
 * Idempotent theo mã dashboard: lần chạy sau cập nhật cấu hình mẫu nếu mẫu chưa bị Quản lý sửa (version = 1).
 */
import type pg from 'pg';
import type { Widget } from '../modules/analytics/service.js';
import type { QFilter } from '../modules/analytics/engine.js';

type Chart = Widget['chart'];
interface WOpt { filters?: QFilter[]; sort?: { field: string; dir?: 'asc' | 'desc' }[]; limit?: number; w?: number; h?: number }
type WDef = [string, string, Chart, string, string[], string[], WOpt?];

/** 'created_at:month' -> { key, grain } */
const dimOf = (s: string) => { const [key, grain] = s.split(':'); return grain ? { key, grain: grain as any } : { key }; };
const eq = (field: string, value: string | number): QFilter => ({ field, op: 'eq', value });
const inList = (field: string, value: (string | number)[]): QFilter => ({ field, op: 'in', value });

function build(defs: WDef[]): Widget[] {
  let x = 0; let y = 0; let rowH = 0;
  return defs.map(([vi, en, chart, dataset, measures, dims, o], i) => {
    const w = o?.w ?? (chart === 'kpi_card' || chart === 'gauge' ? 3 : chart === 'table' || chart === 'pivot' ? 12 : 6);
    const h = o?.h ?? (chart === 'kpi_card' || chart === 'gauge' ? 2 : chart === 'table' || chart === 'pivot' ? 5 : 4);
    if (x + w > 12) { x = 0; y += rowH; rowH = 0; }
    const layout = { x, y, w, h };
    x += w; rowH = Math.max(rowH, h);
    return {
      id: `w${i + 1}`, title_vi: vi, title_en: en, chart, layout,
      query: { dataset, measures, dimensions: dims.map(dimOf), ...(o?.filters ? { filters: o.filters } : {}), ...(o?.sort ? { sort: o.sort } : {}), ...(o?.limit ? { limit: o.limit } : {}) },
    };
  });
}
const top = (field: string, n = 10): WOpt => ({ sort: [{ field, dir: 'desc' }], limit: n });

export const DASHBOARD_TEMPLATES: [string, string, string, string, string, WDef[]][] = [
  ['EXEC_360', 'Executive 360', 'Executive 360', 'executive', 'Toàn cảnh hoạt động mua sắm: pipeline, SLA, ngân sách, tiết kiệm, thanh toán.', [
    ['PR đang xử lý', 'Active PRs', 'kpi_card', 'pr', ['active'], []],
    ['PR quá hạn', 'Overdue PRs', 'kpi_card', 'pr', ['overdue'], []],
    ['Tuân thủ SLA', 'SLA compliance', 'gauge', 'sla', ['compliance_pct'], []],
    ['Sử dụng ngân sách', 'Budget utilization', 'gauge', 'plan', ['utilization_pct'], []],
    ['Tiết kiệm (VND)', 'Savings (VND)', 'kpi_card', 'spend', ['savings_vnd'], []],
    ['Còn phải trả (VND)', 'Outstanding payments (VND)', 'kpi_card', 'payment_milestone', ['outstanding_vnd'], []],
    ['Giá trị hợp đồng (VND)', 'Contract value (VND)', 'kpi_card', 'contract', ['value_vnd'], []],
    ['Task quá hạn', 'Overdue tasks', 'kpi_card', 'task', ['overdue'], []],
    ['Đầu việc PR theo tháng nhận', 'PR work items by month received', 'line', 'pr', ['work_items'], ['received_date:month']],
    ['PR đang xử lý theo mảng', 'Active PRs by category', 'bar', 'pr', ['active'], ['category'], top('active')],
  ]],
  ['DEPARTMENT_PERFORMANCE', 'Hiệu quả toàn Phòng', 'Department performance', 'performance', 'KPI cấp Phòng và các chỉ số hiệu quả theo tháng.', [
    ['Điểm KPI Phòng theo kỳ', 'Department KPI score by period', 'line', 'kpi', ['avg_total_score'], ['period'], { filters: [eq('subject_type', 'DEPARTMENT'), eq('period_type', 'MONTH')] }],
    ['Hoàn thành đúng hạn theo tháng hạn', 'On-time completion by deadline month', 'line', 'pr', ['completion_rate_pct'], ['deadline:month']],
    ['Tuân thủ SLA theo tháng', 'SLA compliance by month', 'line', 'sla', ['compliance_pct'], ['actual_end:month']],
    ['Task đúng hạn theo tháng', 'Tasks on time by month', 'line', 'task', ['on_time_pct'], ['deadline:month']],
    ['KPI Phòng: chỉ tiêu vs thực tế', 'Department KPIs: target vs actual', 'table', 'kpi', ['target', 'actual', 'avg_achievement', 'score'], ['period', 'kpi'], { filters: [eq('subject_type', 'DEPARTMENT')] }],
  ]],
  ['BUDGET_PLANNING', 'Ngân sách & Kế hoạch mua sắm', 'Budget & procurement planning', 'planning', 'Ngân sách kế hoạch, phân bổ, còn lại theo đơn vị / mảng.', [
    ['Ngân sách được duyệt', 'Approved budget', 'kpi_card', 'plan', ['approved_vnd'], []],
    ['Đã phân bổ cho PR', 'Allocated to PRs', 'kpi_card', 'plan', ['allocated_vnd'], []],
    ['Ngân sách còn lại', 'Remaining budget', 'kpi_card', 'plan', ['remaining_vnd'], []],
    ['Sử dụng ngân sách', 'Budget utilization', 'gauge', 'plan', ['utilization_pct'], []],
    ['Ngân sách theo đơn vị', 'Budget by unit', 'stacked_bar', 'plan', ['allocated_vnd', 'remaining_vnd'], ['department'], top('allocated_vnd', 15)],
    ['Hạng mục theo mảng và tiến độ', 'Plan items by category and progress', 'stacked_bar', 'plan', ['items'], ['category', 'progress']],
    ['Kế hoạch theo năm và loại', 'Plan by year and type', 'pivot', 'plan', ['items', 'approved_vnd', 'allocated_vnd'], ['fiscal_year', 'plan_type']],
  ]],
  ['PLANNED_VS_ACTUAL', 'Kế hoạch vs Thực tế', 'Planned vs actual', 'planning', 'So sánh kế hoạch và thực hiện: nhận PR, ngân sách, tiến độ, thanh toán; ngoài kế hoạch; dự báo cuối năm.', [
    ['Hoàn thành kế hoạch', 'Plan completion', 'gauge', 'plan', ['completion_pct'], []],
    ['Mua sắm ngoài kế hoạch', 'Unplanned procurement', 'kpi_card', 'pr', ['unplanned_pct'], []],
    ['Hạng mục chậm / chưa nộp PR', 'Delayed / unsubmitted items', 'kpi_card', 'plan', ['delayed_items'], []],
    ['Dự báo chi tiêu cuối năm', 'Year-end spending forecast', 'kpi_card', 'plan', ['forecast_vnd'], []],
    ['Kế hoạch nhận PR theo tháng', 'Planned PR receipt by month', 'bar', 'plan', ['items'], ['planned_pr_receive_date:month']],
    ['Thực tế nhận PR theo tháng', 'Actual PRs received by month', 'bar', 'pr', ['pr_count'], ['received_date:month'], { filters: [eq('hierarchy', 'STANDALONE')] }],
    ['Ngân sách duyệt vs phân bổ theo đơn vị', 'Approved vs allocated by unit', 'combo', 'plan', ['approved_vnd', 'allocated_vnd'], ['department']],
    ['Thanh toán kế hoạch vs thực tế', 'Payments planned vs actual', 'combo', 'payment_milestone', ['planned_vnd', 'paid_vnd'], ['planned_date:month']],
    ['Tiến độ kế hoạch theo ngày hoàn thành dự kiến', 'Plan timeline by planned completion', 'stacked_bar', 'plan', ['items'], ['planned_completion_date:quarter', 'progress']],
  ]],
  ['PR_INTAKE', 'Tiếp nhận PR & Sẵn sàng hồ sơ', 'PR intake & document readiness', 'pr', 'Checklist hồ sơ, quyết định tiếp nhận, thời gian chờ trước khi Procurement xử lý.', [
    ['Mức sẵn sàng hồ sơ', 'Document readiness', 'gauge', 'checklist', ['readiness_pct'], []],
    ['Hồ sơ bắt buộc còn thiếu', 'Missing mandatory documents', 'kpi_card', 'checklist', ['missing_mandatory'], []],
    ['TTNS duyệt → Procurement nhận', 'TTNS approval → received', 'kpi_card', 'pr', ['avg_receive_wait_days'], []],
    ['Thời gian bổ sung hồ sơ', 'Document completion time', 'kpi_card', 'pr', ['avg_doc_completion_days'], []],
    ['Hồ sơ thiếu nhiều nhất', 'Most missing documents', 'bar', 'checklist', ['missing_mandatory'], ['document'], top('missing_mandatory')],
    ['Quyết định tiếp nhận', 'Intake decisions', 'donut', 'intake_decision', ['decisions'], ['decision']],
    ['Trạng thái hồ sơ theo đơn vị', 'Document status by unit', 'stacked_bar', 'checklist', ['items'], ['department', 'status']],
  ]],
  ['PR_PIPELINE_AGING', 'Pipeline & Tuổi PR', 'PR pipeline & aging', 'pr', 'PR đang xử lý theo bước, tuổi PR, tình trạng hạn.', [
    ['PR đang xử lý', 'Active PRs', 'kpi_card', 'pr', ['active'], []],
    ['Tuổi TB (ngày LV)', 'Average age (business days)', 'kpi_card', 'pr', ['avg_aging_days'], []],
    ['PR quá hạn', 'Overdue PRs', 'kpi_card', 'pr', ['overdue'], []],
    ['Pipeline theo trạng thái', 'Pipeline by status', 'funnel', 'pr', ['active'], ['status']],
    ['Tuổi PR', 'PR aging', 'bar', 'pr', ['active'], ['aging_bucket']],
    ['Tình trạng hạn', 'Deadline status', 'donut', 'pr', ['work_items'], ['deadline_status']],
    ['PR quá hạn theo người phụ trách', 'Overdue PRs by PIC', 'table', 'pr', ['overdue', 'active', 'avg_aging_days'], ['pic'], top('overdue', 50)],
  ]],
  ['PARENT_CHILD', 'PR cha – con', 'Parent–child PRs', 'pr', 'Cấu trúc PR cha / con, phạm vi đã tách, không tính trùng.', [
    ['PR theo cấp', 'PRs by level', 'donut', 'pr', ['pr_count'], ['hierarchy']],
    ['Đầu việc (không tính trùng)', 'Work items (no double counting)', 'kpi_card', 'pr', ['work_items'], []],
    ['Số lượng yêu cầu', 'Requested quantity', 'kpi_card', 'pr_line', ['quantity'], []],
    ['Số lượng đã tách PR con', 'Quantity split to children', 'kpi_card', 'pr_line', ['split_qty'], []],
    ['Trạng thái theo cấp', 'Status by level', 'stacked_bar', 'pr', ['pr_count'], ['hierarchy', 'status']],
    ['Ngân sách PR gốc theo mảng', 'Root PR budget by category', 'bar', 'pr', ['budget_vnd'], ['category'], top('budget_vnd')],
  ]],
  ['PR_TTMS_CONTRACT_MAPPING', 'Liên kết PR – TTMS/PO – Hợp đồng', 'PR–PO–TTMS–contract mapping', 'pr', 'Dòng hàng PR gốc đã đặt hàng / ký hợp đồng bao nhiêu, còn lại bao nhiêu.', [
    ['Dự toán', 'Estimate', 'kpi_card', 'pr_line', ['est_vnd'], []],
    ['Giá trị TTMS', 'TTMS value', 'kpi_card', 'pr_line', ['awarded_vnd'], []],
    ['Giá trị hợp đồng', 'Contracted value', 'kpi_card', 'pr_line', ['contracted_vnd'], []],
    ['Số lượng còn lại', 'Remaining quantity', 'kpi_card', 'pr_line', ['remaining_qty'], []],
    ['Tình trạng đặt hàng × hợp đồng', 'Ordering × contract status', 'heatmap', 'pr_line', ['lines'], ['mapping_status', 'contract_status']],
    ['Số lượng theo mảng', 'Quantities by category', 'bar', 'pr_line', ['quantity', 'ordered_qty', 'contracted_qty'], ['category']],
    ['PR còn nhiều số lượng chưa đặt', 'PRs with most unordered quantity', 'table', 'pr_line', ['lines', 'quantity', 'ordered_qty', 'remaining_qty', 'ttms_count'], ['pr'], top('remaining_qty', 50)],
  ]],
  ['PROJECT_PROCUREMENT', 'Mua sắm theo dự án', 'Project procurement', 'pr', 'PR, ngân sách, kế hoạch và chi tiêu theo dự án.', [
    ['Đầu việc theo dự án', 'Work items by project', 'bar', 'pr', ['work_items', 'active'], ['project'], top('work_items', 15)],
    ['Ngân sách PR theo dự án', 'PR budget by project', 'bar', 'pr', ['budget_vnd'], ['project'], top('budget_vnd', 15)],
    ['Kế hoạch theo dự án', 'Plan by project', 'bar', 'plan', ['approved_vnd', 'allocated_vnd'], ['project'], top('approved_vnd', 15)],
    ['Chi tiêu theo dự án', 'Spend by project', 'treemap', 'spend', ['spend_vnd'], ['project']],
  ]],
  ['PROCUREMENT_CATEGORY', 'Mảng mua sắm', 'Procurement category', 'pr', 'Khối lượng, SLA, ngân sách, chi tiêu theo mảng mua sắm.', [
    ['Đầu việc theo mảng', 'Work items by category', 'bar', 'pr', ['work_items'], ['category'], top('work_items', 15)],
    ['Chi tiêu theo mảng', 'Spend by category', 'treemap', 'spend', ['spend_vnd'], ['category']],
    ['Tuân thủ SLA theo mảng', 'SLA compliance by category', 'bar', 'sla', ['compliance_pct'], ['category']],
    ['Kế hoạch theo mảng', 'Plan by category', 'bar', 'plan', ['approved_vnd', 'allocated_vnd'], ['category']],
  ]],
  ['REQUESTING_UNIT', 'Đơn vị yêu cầu', 'Requesting unit', 'pr', 'PR, ngân sách, chất lượng hồ sơ và thời gian chờ theo Khối / Trung tâm / Phòng / BU.', [
    ['Đầu việc theo đơn vị', 'Work items by unit', 'bar', 'pr', ['work_items', 'active'], ['department'], top('work_items', 15)],
    ['Ngân sách PR theo đơn vị', 'PR budget by unit', 'bar', 'pr', ['budget_vnd'], ['department'], top('budget_vnd', 15)],
    ['Sẵn sàng hồ sơ theo đơn vị', 'Document readiness by unit', 'bar', 'checklist', ['readiness_pct'], ['department']],
    ['Thời gian chờ theo đơn vị', 'Waiting time by unit', 'table', 'pr', ['avg_receive_wait_days', 'avg_doc_completion_days', 'unplanned_pct'], ['department']],
  ]],
  ['PRIORITY_CRITICAL', 'Ưu tiên & PR quan trọng', 'Priority & critical PRs', 'pr', 'PR theo mức ưu tiên; PR khẩn / cao đang xử lý và nguy cơ trễ.', [
    ['PR đang xử lý theo ưu tiên', 'Active PRs by priority', 'donut', 'pr', ['active'], ['priority']],
    ['Quá hạn theo ưu tiên', 'Overdue by priority', 'bar', 'pr', ['overdue'], ['priority']],
    ['Mốc có nguy cơ trễ theo ưu tiên', 'At-risk milestones by priority', 'bar', 'sla', ['at_risk', 'overdue'], ['priority']],
    ['PR khẩn / cao theo người phụ trách', 'Urgent / high PRs by PIC', 'table', 'pr', ['active', 'overdue', 'avg_aging_days'], ['pic', 'priority'], { filters: [inList('priority', ['urgent', 'high'])], sort: [{ field: 'overdue', dir: 'desc' }] }],
  ]],
  ['SLA_MILESTONE', 'SLA & Milestone', 'SLA & milestones', 'sla', 'Tuân thủ SLA theo 15 mốc, đã trừ thời gian tạm dừng được duyệt.', [
    ['Tuân thủ SLA', 'SLA compliance', 'gauge', 'sla', ['compliance_pct'], []],
    ['Mốc quá hạn đang mở', 'Open overdue milestones', 'kpi_card', 'sla', ['overdue'], []],
    ['Mốc có nguy cơ trễ', 'At-risk milestones', 'kpi_card', 'sla', ['at_risk'], []],
    ['Ngày tạm dừng được duyệt', 'Approved paused days', 'kpi_card', 'sla', ['paused_days'], []],
    ['Tuân thủ theo mốc', 'Compliance by milestone', 'bar', 'sla', ['compliance_pct'], ['milestone']],
    ['Trạng thái theo mốc', 'State by milestone', 'stacked_bar', 'sla', ['milestones'], ['milestone', 'state']],
    ['Xu hướng tuân thủ', 'Compliance trend', 'line', 'sla', ['compliance_pct', 'done'], ['actual_end:month']],
  ]],
  ['BOTTLENECK_ROOT_CAUSE', 'Điểm nghẽn & Nguyên nhân', 'Bottleneck & root cause', 'sla', 'Mốc chậm nhất, bên phải chờ, trách nhiệm chậm (không quy toàn bộ cho Procurement).', [
    ['Chênh lệch TB theo mốc', 'Average variance by milestone', 'bar', 'sla', ['avg_variance_days'], ['milestone'], { sort: [{ field: 'avg_variance_days', dir: 'desc' }] }],
    ['Ngày chờ theo bên', 'Waiting days by party', 'donut', 'sla_pause', ['approved_days'], ['waiting_party']],
    ['PR chậm theo trách nhiệm', 'Delayed PRs by responsibility', 'bar', 'pr', ['active'], ['delay_responsibility'], { filters: [{ field: 'delay_responsibility', op: 'neq', value: '—' }] }],
    ['Mốc quá hạn theo người thực hiện', 'Overdue milestones by owner', 'table', 'sla', ['overdue', 'at_risk', 'avg_variance_days'], ['owner'], top('overdue', 50)],
  ]],
  ['INTERNAL_APPROVAL', 'Phê duyệt nội bộ', 'Internal approval', 'approval', 'Luồng duyệt nội bộ Procurement: kết quả, thời gian, việc đang chờ.', [
    ['Thời gian duyệt nội bộ (ngày LV)', 'Internal approval time (business days)', 'kpi_card', 'ttms', ['avg_internal_days'], []],
    ['Tỷ lệ bị trả lại / từ chối', 'Rework rate', 'kpi_card', 'ttms', ['rework_pct'], []],
    ['Đang chờ duyệt', 'Pending approvals', 'kpi_card', 'approval', ['pending'], [], { filters: [eq('stage', 'INTERNAL')] }],
    ['Kết quả duyệt', 'Approval results', 'donut', 'approval', ['steps'], ['status'], { filters: [eq('stage', 'INTERNAL')] }],
    ['Thời gian duyệt theo bước', 'Turnaround by step', 'bar', 'approval', ['avg_turnaround_hours'], ['level'], { filters: [eq('stage', 'INTERNAL')] }],
    ['Việc chờ theo người duyệt', 'Pending by approver', 'table', 'approval', ['pending', 'avg_pending_hours'], ['approver'], { filters: [eq('stage', 'INTERNAL')], ...top('pending', 50) }],
  ]],
  ['COMMITTEE_APPROVAL', 'Phê duyệt HĐQLMS', 'Procurement Committee approval', 'approval', 'Theo dõi 5 ghế HĐQLMS: kết quả, thời gian xử lý từng cấp.', [
    ['Thời gian duyệt HĐQLMS (ngày LV)', 'Committee approval time (business days)', 'kpi_card', 'ttms', ['avg_committee_days'], []],
    ['Đang chờ HĐQLMS', 'Pending at committee', 'kpi_card', 'approval', ['pending'], [], { filters: [eq('stage', 'COMMITTEE')] }],
    ['Thời gian theo ghế', 'Turnaround by seat', 'bar', 'approval', ['avg_turnaround_hours', 'avg_pending_hours'], ['level'], { filters: [eq('stage', 'COMMITTEE')] }],
    ['Kết quả theo ghế', 'Results by seat', 'stacked_bar', 'approval', ['steps'], ['level', 'status'], { filters: [eq('stage', 'COMMITTEE')] }],
    ['TTMS duyệt cuối theo tháng', 'Final approvals by month', 'line', 'ttms', ['approved'], ['approved_at:month'], { filters: [eq('route', 'COMMITTEE')] }],
  ]],
  ['APPROVER_TURNAROUND', 'Thời gian xử lý của người duyệt', 'Approver turnaround time', 'approval', 'Mỗi người duyệt: số lượt, thời gian quyết định, thời gian đang chờ.', [
    ['Thời gian duyệt TB theo người duyệt', 'Average turnaround by approver', 'bar', 'approval', ['avg_turnaround_hours'], ['approver'], top('avg_turnaround_hours', 15)],
    ['Xu hướng thời gian duyệt', 'Turnaround trend', 'line', 'approval', ['avg_turnaround_hours'], ['decided_at:month']],
    ['Người duyệt', 'Approvers', 'table', 'approval', ['decided', 'returned', 'pending', 'avg_turnaround_hours', 'avg_pending_hours'], ['approver', 'stage'], top('decided', 100)],
  ]],
  ['EMPLOYEE_PERFORMANCE', 'Hiệu quả nhân viên', 'Employee performance', 'performance', 'Điểm KPI, xếp hạng và các chỉ số theo từng nhân viên trong phạm vi.', [
    ['Xếp hạng điểm KPI', 'KPI score ranking', 'bar', 'kpi', ['avg_total_score'], ['subject'], { filters: [eq('subject_type', 'USER')], ...top('avg_total_score', 30) }],
    ['Xếp loại', 'Ratings', 'donut', 'kpi', ['evaluations'], ['rating'], { filters: [eq('subject_type', 'USER')] }],
    ['PR hoàn thành theo người phụ trách', 'PRs closed by PIC', 'bar', 'pr', ['closed'], ['pic'], top('closed', 30)],
    ['Tuân thủ SLA theo người thực hiện', 'SLA compliance by owner', 'bar', 'sla', ['compliance_pct', 'done'], ['owner']],
    ['KPI chi tiết theo nhân viên', 'KPI detail by employee', 'pivot', 'kpi', ['actual', 'avg_achievement', 'score'], ['subject', 'kpi'], { filters: [eq('subject_type', 'USER')] }],
  ]],
  ['TEAM_PERFORMANCE', 'Hiệu quả Team', 'Team performance', 'performance', 'Điểm KPI Team, hoàn thành, SLA và task theo Team.', [
    ['Điểm KPI Team', 'Team KPI score', 'bar', 'kpi', ['avg_total_score'], ['subject'], { filters: [eq('subject_type', 'TEAM')] }],
    ['Hoàn thành đúng hạn theo Team', 'On-time completion by team', 'bar', 'pr', ['completion_rate_pct'], ['team']],
    ['Tuân thủ SLA theo Team', 'SLA compliance by team', 'bar', 'sla', ['compliance_pct'], ['team']],
    ['Task đúng hạn theo Team', 'Tasks on time by team', 'bar', 'task', ['on_time_pct', 'overdue'], ['team']],
  ]],
  ['KPI_PRODUCTIVITY', 'KPI & Năng suất', 'KPI & productivity', 'performance', 'Chỉ tiêu vs thực tế, mức đạt, xu hướng, điều chỉnh có lý do, truy xuất bằng chứng.', [
    ['Số đánh giá', 'Evaluations', 'kpi_card', 'kpi', ['evaluations'], []],
    ['% đạt TB', 'Average achievement', 'gauge', 'kpi', ['avg_achievement'], []],
    ['KPI được điều chỉnh', 'Adjusted KPIs', 'kpi_card', 'kpi', ['adjusted'], []],
    ['Chỉ tiêu vs thực tế theo KPI', 'Target vs actual by KPI', 'combo', 'kpi', ['target', 'actual'], ['kpi']],
    ['Mức đạt theo KPI', 'Achievement by KPI', 'bar', 'kpi', ['avg_achievement'], ['kpi']],
    ['Xu hướng tổng điểm', 'Total score trend', 'line', 'kpi', ['avg_total_score'], ['period'], { filters: [eq('period_type', 'MONTH')] }],
  ]],
  ['WORKLOAD_CAPACITY', 'Khối lượng & Năng lực', 'Workload & capacity', 'workload', 'Khối lượng từng người theo độ phức tạp so với năng lực; việc chờ duyệt; hành chính / thanh toán / báo cáo.', [
    ['Nhân sự quá tải', 'Overloaded people', 'kpi_card', 'workload', ['people'], [], { filters: [eq('load_level', 'OVERLOADED')] }],
    ['Năng lực còn trống', 'Available capacity', 'kpi_card', 'workload', ['available'], []],
    ['Mức tải', 'Load level', 'donut', 'workload', ['people'], ['load_level']],
    ['Khối lượng theo Team', 'Load by team', 'stacked_bar', 'workload', ['weighted_load', 'available'], ['team']],
    ['Phân bổ công việc theo nhân sự', 'Workload distribution', 'table', 'workload',
      ['active_prs', 'overdue_prs', 'active_tasks', 'overdue_tasks', 'due_7d', 'admin_tasks', 'pending_approvals', 'weighted_load', 'capacity', 'available'], ['person', 'team'], top('weighted_load', 100)],
  ]],
  ['ADMIN_REPORTING', 'Hành chính & Báo cáo', 'Administration & reporting', 'workload', 'Task không gắn PR (hành chính, báo cáo, thanh toán...): khối lượng, đúng hạn.', [
    ['Task theo loại', 'Tasks by type', 'donut', 'task', ['tasks'], ['work_type']],
    ['Task hành chính đang mở / quá hạn', 'Open / overdue admin tasks', 'bar', 'task', ['active', 'overdue'], ['assignee'], { filters: [eq('work_type', 'NON_PR')], ...top('active', 20) }],
    ['Đúng hạn theo người thực hiện', 'On-time by assignee', 'bar', 'task', ['on_time_pct'], ['assignee'], { filters: [eq('work_type', 'NON_PR')] }],
    ['Task hoàn thành theo tháng', 'Tasks completed by month', 'line', 'task', ['done'], ['completed_date:month'], { filters: [eq('work_type', 'NON_PR')] }],
  ]],
  ['VENDOR_PERFORMANCE_RISK', 'Nhà cung cấp & Rủi ro', 'Vendor performance & risk', 'vendor', 'Giá trị, tiết kiệm, thanh toán quá hạn theo nhà cung cấp; nhà cung cấp bị hạn chế.', [
    ['Chi tiêu theo NCC (Top 10)', 'Spend by vendor (top 10)', 'bar', 'spend', ['spend_vnd'], ['vendor'], top('spend_vnd')],
    ['Tiết kiệm theo NCC (Top 10)', 'Savings by vendor (top 10)', 'bar', 'spend', ['savings_vnd'], ['vendor'], top('savings_vnd')],
    ['Hợp đồng theo loại NCC', 'Contracts by vendor type', 'donut', 'contract', ['contracts'], ['vendor_type']],
    ['Đợt thanh toán quá hạn theo NCC', 'Overdue payments by vendor', 'bar', 'payment_milestone', ['overdue', 'overdue_vnd'], ['vendor'], top('overdue')],
    ['Hợp đồng với NCC bị hạn chế', 'Contracts with restricted vendors', 'table', 'contract', ['contracts', 'value_vnd', 'outstanding_vnd'], ['vendor', 'vendor_status'], { filters: [{ field: 'vendor_status', op: 'neq', value: 'ACTIVE' }] }],
  ]],
  ['SPEND_ANALYSIS', 'Phân tích chi tiêu', 'Spend analysis', 'spend', 'Chi tiêu theo thời gian, mảng, đơn vị, CAPEX/OPEX, loại nhà cung cấp.', [
    ['Tổng chi tiêu', 'Total spend', 'kpi_card', 'spend', ['spend_vnd'], []],
    ['Số TTMS đã duyệt', 'Approved TTMS', 'kpi_card', 'spend', ['ttms'], []],
    ['Chi tiêu theo tháng', 'Spend by month', 'area', 'spend', ['spend_vnd'], ['approved_at:month']],
    ['Chi tiêu theo mảng', 'Spend by category', 'treemap', 'spend', ['spend_vnd'], ['category']],
    ['CAPEX / OPEX', 'CAPEX / OPEX', 'donut', 'spend', ['spend_vnd'], ['expense_type']],
    ['Chi tiêu theo đơn vị', 'Spend by unit', 'bar', 'spend', ['spend_vnd'], ['department'], top('spend_vnd', 15)],
    ['Chi tiêu theo loại NCC', 'Spend by vendor type', 'pie', 'spend', ['spend_vnd'], ['vendor_type']],
  ]],
  ['SAVINGS_COST_AVOIDANCE', 'Tiết kiệm & Tránh chi phí', 'Savings & cost avoidance', 'spend', 'Tiết kiệm = dự toán tương ứng − giá trị TTMS được duyệt; ghi nhận cho người lập TTMS.', [
    ['Tiết kiệm', 'Savings', 'kpi_card', 'spend', ['savings_vnd'], []],
    ['Tỷ lệ tiết kiệm', 'Savings rate', 'gauge', 'ttms', ['savings_pct'], []],
    ['Tiết kiệm theo tháng', 'Savings by month', 'waterfall', 'spend', ['savings_vnd'], ['approved_at:month']],
    ['Tiết kiệm theo mảng', 'Savings by category', 'bar', 'spend', ['savings_vnd', 'baseline_vnd'], ['category']],
    ['Tiết kiệm theo người lập TTMS', 'Savings by TTMS preparer', 'table', 'ttms', ['approved', 'value_vnd', 'savings_vnd', 'savings_pct'], ['prepared_by'], top('savings_vnd', 50)],
  ]],
  ['HISTORICAL_PRICE_BENCHMARK', 'Lịch sử giá & Benchmark', 'Historical price & benchmark', 'spend', 'Đơn giá đã mua theo thời gian so với giá tham chiếu danh mục.', [
    ['Đơn giá theo hàng hoá', 'Unit price by item', 'table', 'spend', ['lines', 'avg_unit_price_vnd', 'min_unit_price_vnd', 'max_unit_price_vnd', 'reference_price_vnd'], ['item'], top('lines', 100)],
    ['Xu hướng đơn giá theo quý', 'Unit price trend by quarter', 'line', 'spend', ['avg_unit_price_vnd'], ['approved_at:quarter']],
    ['Đơn giá theo NCC', 'Unit price by vendor', 'scatter', 'spend', ['avg_unit_price_vnd', 'lines'], ['vendor']],
  ]],
  ['PACKAGE_DASHBOARD', 'Package Dashboard', 'Package dashboard', 'package', 'Gói mua sắm: đang thực hiện, chậm, mốc quá hạn, rủi ro, tiến độ; ngân sách kế hoạch liên kết theo quyền xem tài chính (Menu 06, MN-7).', [
    ['Gói đang thực hiện', 'Open packages', 'kpi_card', 'package', ['active'], []],
    ['Gói chậm tiến độ', 'Delayed packages', 'kpi_card', 'package', ['delayed'], []],
    ['Mốc quá hạn', 'Overdue milestones', 'kpi_card', 'package', ['overdue_milestones'], []],
    ['Rủi ro cao đang mở', 'Open high risks', 'kpi_card', 'package', ['high_risks'], []],
    ['Gói theo trạng thái', 'Packages by status', 'donut', 'package', ['packages'], ['status']],
    ['Tình trạng tiến độ', 'Schedule state', 'bar', 'package', ['packages'], ['schedule']],
    ['Gói theo đơn vị đề xuất', 'Packages by requesting unit', 'stacked_bar', 'package', ['active', 'delayed'], ['department'], top('active', 15)],
    ['Gói theo mức rủi ro', 'Packages by risk level', 'bar', 'package', ['packages', 'open_risks'], ['risk_level']],
    ['Ngân sách kế hoạch liên kết theo loại gói', 'Linked plan budget by package type', 'bar', 'package', ['plan_budget_vnd', 'contingency_vnd'], ['package_type']],
    ['Gói theo người phụ trách', 'Packages by PIC', 'table', 'package', ['active', 'delayed', 'avg_progress', 'overdue_milestones', 'high_risks'], ['pic'], top('active', 50)],
  ]],
  ['CONTRACT_PORTFOLIO', 'Danh mục hợp đồng', 'Contract portfolio', 'contract', 'Hợp đồng / phụ lục, giá trị, đã thanh toán, còn lại (chỉ cộng hồ sơ được xem giá).', [
    ['Hợp đồng / phụ lục', 'Contracts / appendices', 'kpi_card', 'contract', ['contracts'], []],
    ['Đang hiệu lực', 'Active', 'kpi_card', 'contract', ['active'], []],
    ['Giá trị', 'Value', 'kpi_card', 'contract', ['value_vnd'], []],
    ['Giá trị còn lại', 'Outstanding', 'kpi_card', 'contract', ['outstanding_vnd'], []],
    ['Theo trạng thái', 'By status', 'donut', 'contract', ['contracts'], ['status']],
    ['Giá trị theo NCC (Top 10)', 'Value by vendor (top 10)', 'bar', 'contract', ['value_vnd', 'paid_vnd'], ['vendor'], top('value_vnd')],
    ['Hợp đồng chính / phụ lục', 'Contracts vs appendices', 'pie', 'contract', ['contracts'], ['doc_type']],
  ]],
  ['CONTRACT_EXPIRY_RENEWAL', 'Hết hạn & Gia hạn hợp đồng', 'Contract expiry & renewal', 'contract', 'Hợp đồng đang hiệu lực sắp hết hạn để chủ động gia hạn / tái ký.', [
    ['Sắp hết hạn (≤90 ngày)', 'Expiring ≤90 days', 'kpi_card', 'contract', ['expiring_90'], []],
    ['Thời hạn còn lại', 'Time to expiry', 'bar', 'contract', ['contracts'], ['expiry_bucket'], { filters: [eq('status', 'ACTIVE')] }],
    ['Hết hạn theo tháng', 'Expiries by month', 'calendar', 'contract', ['contracts'], ['expiry_date:month'], { filters: [eq('status', 'ACTIVE')] }],
    ['Hợp đồng cần gia hạn', 'Contracts to renew', 'table', 'contract', ['contracts', 'value_vnd'], ['vendor', 'owner', 'expiry_bucket'], { filters: [eq('status', 'ACTIVE'), inList('expiry_bucket', ['≤30', '31-60', '61-90'])] }],
  ]],
  ['DELIVERY_ACCEPTANCE', 'Giao hàng & Nghiệm thu', 'Delivery & acceptance', 'sla', 'Mốc Giao hàng và Nghiệm thu: đúng hạn, đang trễ, người thực hiện.', [
    ['Tuân thủ giao hàng / nghiệm thu', 'Delivery / acceptance compliance', 'bar', 'sla', ['compliance_pct', 'done'], ['milestone'], { filters: [inList('milestone_code', ['DELIVERY', 'ACCEPTANCE'])] }],
    ['Trạng thái', 'State', 'donut', 'sla', ['milestones'], ['state'], { filters: [inList('milestone_code', ['DELIVERY', 'ACCEPTANCE'])] }],
    ['Thời gian thực hiện TB', 'Average elapsed days', 'kpi_card', 'sla', ['avg_elapsed_days'], [], { filters: [inList('milestone_code', ['DELIVERY', 'ACCEPTANCE'])] }],
    ['Đang trễ theo người thực hiện', 'Late by owner', 'table', 'sla', ['overdue', 'at_risk', 'avg_variance_days'], ['owner', 'milestone'], { filters: [inList('milestone_code', ['DELIVERY', 'ACCEPTANCE'])] }],
  ]],
  ['PAYMENT_PLANNED_VS_ACTUAL', 'Thanh toán kế hoạch vs thực tế', 'Payment planned vs actual', 'payment', 'Số tiền và thời điểm thanh toán so với kế hoạch theo hợp đồng.', [
    ['Chênh lệch thực tế − kế hoạch', 'Variance (actual − planned)', 'kpi_card', 'payment_milestone', ['variance_vnd'], []],
    ['Chi đúng hạn', 'Paid on time', 'gauge', 'payment', ['on_time_pct'], []],
    ['Số ngày trễ TB', 'Average delay days', 'kpi_card', 'payment_milestone', ['avg_delay_days'], []],
    ['Đề nghị → chi (ngày LV)', 'Request → paid (business days)', 'kpi_card', 'payment', ['avg_processing_days'], []],
    ['Kế hoạch vs thực tế theo tháng', 'Planned vs actual by month', 'combo', 'payment_milestone', ['planned_vnd', 'paid_vnd'], ['planned_date:month']],
    ['Theo nhà cung cấp', 'By vendor', 'table', 'payment_milestone', ['milestones', 'planned_vnd', 'paid_vnd', 'variance_vnd', 'avg_delay_days'], ['vendor'], top('planned_vnd', 50)],
  ]],
  ['CASH_FLOW_FORECAST', 'Dự báo dòng tiền', 'Cash flow forecast', 'payment', 'Số còn phải trả theo tháng / quý dự kiến (đợt quá hạn dồn vào tháng hiện tại).', [
    ['Dự báo chi theo tháng', 'Forecast by month', 'bar', 'payment_milestone', ['outstanding_vnd'], ['forecast_month'], { filters: [inList('status', ['NOT_DUE', 'PARTIALLY_PAID', 'OVERDUE'])] }],
    ['Dự báo theo quý', 'Forecast by quarter', 'bar', 'payment_milestone', ['outstanding_vnd'], ['planned_date:quarter'], { filters: [inList('status', ['NOT_DUE', 'PARTIALLY_PAID'])] }],
    ['Dự báo theo năm', 'Forecast by year', 'bar', 'payment_milestone', ['outstanding_vnd', 'planned_vnd'], ['planned_date:year']],
    ['Dự báo chi tiêu kế hoạch cuối năm', 'Plan year-end forecast', 'kpi_card', 'plan', ['forecast_vnd'], []],
  ]],
  ['OUTSTANDING_OVERDUE_PAYMENT', 'Thanh toán còn lại & quá hạn', 'Outstanding & overdue payments', 'payment', 'Đợt thanh toán quá hạn, sắp đến hạn và còn phải trả.', [
    ['Đợt quá hạn', 'Overdue milestones', 'kpi_card', 'payment_milestone', ['overdue'], []],
    ['Số tiền quá hạn', 'Overdue amount', 'kpi_card', 'payment_milestone', ['overdue_vnd'], []],
    ['Đến hạn 30 ngày', 'Due in 30 days', 'kpi_card', 'payment_milestone', ['upcoming_30'], []],
    ['Còn phải trả theo trạng thái', 'Outstanding by status', 'donut', 'payment_milestone', ['outstanding_vnd'], ['status']],
    ['Đợt quá hạn theo hợp đồng', 'Overdue by contract', 'table', 'payment_milestone', ['overdue', 'overdue_vnd', 'avg_delay_days'], ['contract', 'vendor', 'owner'], { filters: [eq('status', 'OVERDUE')], ...top('overdue_vnd', 100) }],
  ]],
  ['USER_ACTIVITY_SECURITY', 'Hoạt động người dùng & Bảo mật', 'User activity & security', 'audit', 'Đăng nhập, hoạt động, sự kiện bảo mật, IP.', [
    ['Đăng nhập thất bại', 'Failed logins', 'kpi_card', 'audit', ['failed_logins'], []],
    ['Sự kiện bảo mật', 'Security events', 'kpi_card', 'audit', ['security_events'], []],
    ['Người dùng hoạt động', 'Active users', 'kpi_card', 'audit', ['users'], []],
    ['Lượt xuất dữ liệu', 'Data exports', 'kpi_card', 'audit', ['exports'], []],
    ['Hoạt động theo ngày', 'Activity by day', 'line', 'audit', ['events', 'security_events'], ['occurred_at:day']],
    ['Hoạt động theo người dùng', 'Activity by user', 'bar', 'audit', ['events'], ['actor'], top('events')],
    ['Sự kiện bảo mật theo IP', 'Security events by IP', 'table', 'audit', ['security_events', 'failed_logins', 'users'], ['ip'], { ...top('security_events', 50), filters: [eq('result', 'FAILED')] }],
  ]],
  ['AUDIT_COMPLIANCE', 'Kiểm toán & Tuân thủ', 'Audit & compliance', 'audit', 'Nhật ký thay đổi theo phân hệ, đơn vị, người thực hiện; truy xuất tới bản ghi.', [
    ['Sự kiện theo phân hệ', 'Events by module', 'bar', 'audit', ['events'], ['module'], top('events', 20)],
    ['Sự kiện theo đơn vị', 'Events by unit', 'bar', 'audit', ['events', 'users'], ['department']],
    ['Kết quả', 'Results', 'donut', 'audit', ['events'], ['result']],
    ['Hành động theo đối tượng', 'Actions by entity', 'pivot', 'audit', ['events'], ['entity', 'action']],
  ]],
];

export async function seedDashboards(c: pg.PoolClient): Promise<void> {
  for (const [i, [code, vi, en, category, description, defs]] of DASHBOARD_TEMPLATES.entries()) {
    const widgets = JSON.stringify(build(defs));
    await c.query(
      `INSERT INTO dashboards (code, name_vi, name_en, description, category, is_template, widgets, sort_order) VALUES ($1,$2,$3,$4,$5,true,$6::jsonb,$7)
       ON CONFLICT (code) DO UPDATE SET name_vi = EXCLUDED.name_vi, name_en = EXCLUDED.name_en, description = EXCLUDED.description, category = EXCLUDED.category,
             widgets = EXCLUDED.widgets, sort_order = EXCLUDED.sort_order, updated_at = now()
       WHERE dashboards.version = 1`,
      [code, vi, en, description, category, widgets, (i + 1) * 10]);
  }
}
export const buildWidgets = build;
