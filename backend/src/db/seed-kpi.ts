/**
 * KPI mặc định (GIẢ LẬP, cần Phòng Mua sắm xác nhận chỉ tiêu và trọng số). Idempotent: chỉ thêm khi chưa có.
 * Mỗi vai trò được đánh giá theo đúng chức năng (không đánh giá mọi vai trò theo số lượng PR).
 */
import type pg from 'pg';

type C = pg.PoolClient;
// code, tên VI, tên EN, định nghĩa, công thức, nguồn dữ liệu, đơn vị, chiều, loại, đánh giá, metric
type Def = [string, string, string, string, string, string, string, 'HIGHER_BETTER' | 'LOWER_BETTER', 'QUANTITATIVE' | 'QUALITATIVE', 'AUTO' | 'MANUAL', string | null];

export const KPI_DEFINITIONS: Def[] = [
  ['PR_COMPLETED', 'Số PR / Child PR hoàn thành', 'PRs / child PRs completed',
    'Số PR đã đóng trong kỳ do người phụ trách xử lý. PR cha đã tách PR con chỉ đếm các PR con (không tính trùng).',
    'count(PR lá có status = CLOSED, closed_at trong kỳ)', 'purchase_requests', 'COUNT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'PR_COMPLETED'],
  ['PR_COMPLETION_RATE', 'Tỷ lệ PR hoàn thành đúng hạn', 'On-time PR completion rate',
    'Trong các PR lá có hạn xử lý rơi vào kỳ (trừ PR huỷ), tỷ lệ PR đã đóng không muộn hơn hạn.',
    'PR đóng trước / đúng hạn ÷ PR có hạn trong kỳ × 100', 'purchase_requests', 'PERCENT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'PR_COMPLETION_RATE'],
  ['MILESTONES_DONE', 'Số mốc SLA hoàn thành', 'SLA milestones completed',
    'Số mốc SLA hoàn thành trong kỳ, ghi nhận cho người thực tế hoàn thành mốc (kể cả khi PR đã được bàn giao).',
    'count(mốc DONE, actual_end trong kỳ, completed_by = người được đánh giá)', 'pr_sla_milestones', 'COUNT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'MILESTONES_DONE'],
  ['SLA_COMPLIANCE', 'Tuân thủ SLA', 'SLA compliance',
    'Tỷ lệ mốc SLA hoàn thành trong kỳ đúng số ngày làm việc mục tiêu, đã trừ thời gian tạm dừng được duyệt (chờ đơn vị yêu cầu, nhà cung cấp...).',
    'mốc hoàn thành đúng hạn ÷ mốc hoàn thành trong kỳ × 100', 'pr_sla_milestones, sla_pauses, lịch làm việc', 'PERCENT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'SLA_COMPLIANCE'],
  ['AVG_PROCESSING_DAYS', 'Thời gian xử lý trung bình', 'Average processing time',
    'Số ngày làm việc trung bình từ ngày Phòng Mua sắm chấp nhận PR đến ngày đóng PR, với các PR lá đóng trong kỳ.',
    'Σ ngày làm việc (accepted_date → closed_at) ÷ số PR', 'purchase_requests, lịch làm việc', 'DAYS', 'LOWER_BETTER', 'QUANTITATIVE', 'AUTO', 'AVG_PROCESSING_DAYS'],
  ['TASK_ON_TIME', 'Tỷ lệ task hoàn thành đúng hạn', 'On-time task completion',
    'Trong các task có hạn rơi vào kỳ (trừ task huỷ), tỷ lệ task đã hoàn thành không muộn hơn hạn.',
    'task hoàn thành đúng hạn ÷ task có hạn trong kỳ × 100', 'tasks', 'PERCENT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'TASK_ON_TIME'],
  ['TASKS_COMPLETED', 'Số task hoàn thành', 'Tasks completed',
    'Số task (hành chính, báo cáo, thanh toán...) hoàn thành trong kỳ.', 'count(task done, completed_date trong kỳ)', 'tasks', 'COUNT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'TASKS_COMPLETED'],
  ['SAVINGS_VND', 'Tiết kiệm qua đàm phán', 'Negotiation savings',
    'Chênh lệch giữa dự toán (gồm VAT) của các dòng PR và giá trị TTMS được duyệt (gồm VAT), với TTMS được duyệt trong kỳ. Ghi nhận cho người lập TTMS (không tính trùng).',
    'Σ (dự toán phần số lượng đưa vào TTMS − giá trị TTMS)', 'ttms, ttms_lines, pr_line_items', 'VND', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'SAVINGS_VND'],
  ['REWORK_RATE', 'Tỷ lệ TTMS phải làm lại', 'TTMS rework rate',
    'Trong các TTMS có quyết định duyệt trong kỳ, tỷ lệ TTMS bị trả lại hoặc từ chối.', 'TTMS bị trả lại / từ chối ÷ TTMS có quyết định trong kỳ × 100',
    'ttms, ttms_approvals', 'PERCENT', 'LOWER_BETTER', 'QUANTITATIVE', 'AUTO', 'REWORK_RATE'],
  ['APPROVAL_TURNAROUND_HOURS', 'Thời gian phê duyệt trung bình', 'Approval turnaround time',
    'Số giờ trung bình từ khi bước duyệt TTMS được kích hoạt đến khi người duyệt ra quyết định, trong kỳ.', 'Σ (decided_at − activated_at) ÷ số lượt duyệt',
    'ttms_approvals', 'HOURS', 'LOWER_BETTER', 'QUANTITATIVE', 'AUTO', 'APPROVAL_TURNAROUND_HOURS'],
  ['PAYMENT_ON_TIME', 'Thanh toán đúng hạn', 'Payment timeliness',
    'Trong các khoản thanh toán đã chi trong kỳ, tỷ lệ chi không muộn hơn ngày dự kiến của đợt thanh toán. Ghi nhận cho người lập đề nghị thanh toán.',
    'khoản chi đúng hạn ÷ khoản đã chi trong kỳ × 100', 'payments, payment_milestones', 'PERCENT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'PAYMENT_ON_TIME'],
  ['PAYMENTS_PROCESSED', 'Số đề nghị thanh toán đã xử lý', 'Payment requests processed',
    'Số khoản thanh toán đã chi trong kỳ do người được đánh giá lập đề nghị.', 'count(payments PAID, actual_date trong kỳ)', 'payments', 'COUNT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'PAYMENTS_PROCESSED'],
  ['PLAN_COMPLETION', 'Hoàn thành kế hoạch mua sắm', 'Procurement plan completion',
    'Tỷ lệ dòng kế hoạch đã duyệt của năm (năm của ngày cuối kỳ) đã có PR được nộp tính đến cuối kỳ.', 'dòng kế hoạch đã có PR ÷ dòng kế hoạch đã duyệt × 100',
    'plan_items, pr_plan_links, purchase_requests', 'PERCENT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'PLAN_COMPLETION'],
  ['BUDGET_UTILIZATION', 'Sử dụng ngân sách', 'Budget utilization',
    'Tỷ lệ ngân sách đã phân bổ cho PR (không tính PR huỷ) trên ngân sách kế hoạch được duyệt của năm.', 'Σ phân bổ cho PR ÷ Σ ngân sách duyệt × 100',
    'plan_items, pr_plan_links', 'PERCENT', 'HIGHER_BETTER', 'QUANTITATIVE', 'AUTO', 'BUDGET_UTILIZATION'],
  ['DOC_QUALITY', 'Chất lượng hồ sơ', 'Documentation quality',
    'Đánh giá của cấp quản lý về tính đầy đủ, chính xác của hồ sơ mua sắm / thanh toán (thang 1–5).', 'Điểm đánh giá 1–5', 'Đánh giá của quản lý', 'SCORE', 'HIGHER_BETTER', 'QUALITATIVE', 'MANUAL', null],
  ['DATA_ACCURACY', 'Độ chính xác dữ liệu / báo cáo', 'Data / report accuracy',
    'Đánh giá về độ chính xác, đúng hạn của dữ liệu và báo cáo phát hành (thang 1–5).', 'Điểm đánh giá 1–5', 'Đánh giá của quản lý', 'SCORE', 'HIGHER_BETTER', 'QUALITATIVE', 'MANUAL', null],
  ['CUSTOMER_SATISFACTION', 'Hài lòng của khách hàng nội bộ', 'Internal customer satisfaction',
    'Điểm khảo sát hài lòng của các đơn vị yêu cầu (thang 1–5).', 'Điểm khảo sát trung bình 1–5', 'Khảo sát đơn vị yêu cầu', 'SCORE', 'HIGHER_BETTER', 'QUALITATIVE', 'MANUAL', null],
  ['COMPLIANCE_RISK', 'Tuân thủ & quản lý rủi ro', 'Compliance & risk management',
    'Đánh giá việc tuân thủ quy chế mua sắm, phát hiện của kiểm toán / kiểm soát (thang 1–5).', 'Điểm đánh giá 1–5', 'Kiểm toán, kiểm soát nội bộ', 'SCORE', 'HIGHER_BETTER', 'QUALITATIVE', 'MANUAL', null],
];

// code, tên, loại đối tượng, vai trò, [kpi, phạm vi, chỉ tiêu (theo tháng với COUNT/VND), trọng số]
type Card = [string, string, 'DEPARTMENT' | 'TEAM' | 'USER', string | null, [string, 'SELF' | 'TEAM' | 'DEPARTMENT', number, number][]];
export const KPI_SCORECARDS: Card[] = [
  ['DEPT_PROC', 'KPI Phòng Mua sắm', 'DEPARTMENT', null, [
    ['PLAN_COMPLETION', 'SELF', 90, 15], ['PR_COMPLETION_RATE', 'SELF', 90, 15], ['SLA_COMPLIANCE', 'SELF', 90, 20], ['AVG_PROCESSING_DAYS', 'SELF', 30, 10],
    ['BUDGET_UTILIZATION', 'SELF', 85, 10], ['SAVINGS_VND', 'SELF', 200_000_000, 10], ['PAYMENT_ON_TIME', 'SELF', 95, 10], ['CUSTOMER_SATISFACTION', 'SELF', 4, 10]]],
  ['TEAM', 'KPI Team mua sắm', 'TEAM', null, [
    ['PR_COMPLETION_RATE', 'SELF', 90, 30], ['SLA_COMPLIANCE', 'SELF', 90, 30], ['TASK_ON_TIME', 'SELF', 90, 20], ['AVG_PROCESSING_DAYS', 'SELF', 30, 20]]],
  ['ROLE_MANAGER', 'KPI Trưởng phòng Mua sắm', 'USER', 'MANAGER', [
    ['SLA_COMPLIANCE', 'DEPARTMENT', 90, 25], ['PR_COMPLETION_RATE', 'DEPARTMENT', 90, 20], ['APPROVAL_TURNAROUND_HOURS', 'SELF', 24, 20],
    ['SAVINGS_VND', 'DEPARTMENT', 200_000_000, 15], ['COMPLIANCE_RISK', 'SELF', 4, 20]]],
  ['ROLE_TEAM_LEAD', 'KPI Trưởng nhóm', 'USER', 'TEAM_LEAD', [
    ['PR_COMPLETION_RATE', 'TEAM', 90, 25], ['SLA_COMPLIANCE', 'TEAM', 90, 25], ['TASK_ON_TIME', 'TEAM', 90, 15], ['APPROVAL_TURNAROUND_HOURS', 'SELF', 16, 15],
    ['DOC_QUALITY', 'SELF', 4, 20]]],
  ['ROLE_PURCHASER', 'KPI Chuyên viên mua sắm', 'USER', 'PURCHASER', [
    ['PR_COMPLETED', 'SELF', 3, 15], ['MILESTONES_DONE', 'SELF', 15, 10], ['SLA_COMPLIANCE', 'SELF', 90, 25], ['AVG_PROCESSING_DAYS', 'SELF', 30, 10],
    ['SAVINGS_VND', 'SELF', 50_000_000, 15], ['REWORK_RATE', 'SELF', 10, 10], ['TASK_ON_TIME', 'SELF', 90, 5], ['DOC_QUALITY', 'SELF', 4, 10]]],
  ['ROLE_PROC_ADMIN', 'KPI Quản trị nghiệp vụ Mua sắm', 'USER', 'PROC_ADMIN', [
    ['TASK_ON_TIME', 'SELF', 95, 30], ['TASKS_COMPLETED', 'SELF', 20, 20], ['DATA_ACCURACY', 'SELF', 4, 25], ['DOC_QUALITY', 'SELF', 4, 25]]],
  ['ROLE_REPORT_ADMIN', 'KPI Quản trị báo cáo', 'USER', 'REPORT_ADMIN', [
    ['TASK_ON_TIME', 'SELF', 95, 30], ['TASKS_COMPLETED', 'SELF', 10, 20], ['DATA_ACCURACY', 'SELF', 4, 35], ['DOC_QUALITY', 'SELF', 4, 15]]],
  ['ROLE_PAYMENT_ADMIN', 'KPI Quản trị thanh toán', 'USER', 'PAYMENT_ADMIN', [
    ['PAYMENTS_PROCESSED', 'SELF', 15, 20], ['PAYMENT_ON_TIME', 'SELF', 95, 35], ['TASK_ON_TIME', 'SELF', 90, 15], ['DOC_QUALITY', 'SELF', 4, 15], ['DATA_ACCURACY', 'SELF', 4, 15]]],
];

export async function seedKpi(c: C): Promise<void> {
  for (const [code, vi, en, definition, formula, source, unit, direction, kind, assessment, metric] of KPI_DEFINITIONS) {
    await c.query(
      `INSERT INTO kpi_definitions (code, name_vi, name_en, definition, formula, data_source, unit, direction, kind, assessment, metric)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (code) DO NOTHING`,
      [code, vi, en, definition, formula, source, unit, direction, kind, assessment, metric]);
  }
  for (const [code, name, type, role, items] of KPI_SCORECARDS) {
    const ins = await c.query(
      `INSERT INTO kpi_scorecards (code, name, subject_type, role_code) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO NOTHING RETURNING id`, [code, name, type, role]);
    if (!ins.rowCount) continue; // đã có: không ghi đè chỉ tiêu đã chỉnh
    for (const [i, [kpi, scope, target, weight]] of items.entries()) {
      await c.query(`INSERT INTO kpi_scorecard_items (scorecard_id, kpi_id, scope, target, weight, sort_order) SELECT $1, id, $3, $4, $5, $6 FROM kpi_definitions WHERE code = $2`,
        [ins.rows[0].id, kpi, scope, target, weight, i + 1]);
    }
  }
  const settings: [string, unknown, string][] = [
    ['kpi.department_code', 'PROC', 'Mã đơn vị Phòng Mua sắm dùng cho KPI cấp Phòng / Team'],
    ['kpi.achievement_cap', 120, 'Trần % đạt của mỗi KPI'],
    ['kpi.rating_scale', [
      { min: 110, label: 'Xuất sắc / Outstanding' }, { min: 100, label: 'Tốt / Good' }, { min: 85, label: 'Đạt / Meets' },
      { min: 70, label: 'Cần cải thiện / Needs improvement' }, { min: 0, label: 'Không đạt / Below' }], 'Thang xếp loại theo tổng điểm'],
  ];
  for (const [key, value, desc] of settings) {
    await c.query(`INSERT INTO system_settings (key, value, description) VALUES ($1, $2::jsonb, $3) ON CONFLICT (key) DO NOTHING`, [key, JSON.stringify(value), desc]);
  }
}
