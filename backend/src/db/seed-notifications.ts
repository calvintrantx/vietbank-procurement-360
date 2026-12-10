/**
 * Hộp thư gửi, mẫu email (Việt/Anh) và quy tắc thông báo mặc định. Idempotent: chỉ thêm khi chưa có, không ghi đè cấu hình đã chỉnh.
 * Địa chỉ hộp thư theo yêu cầu nghiệp vụ; máy chủ thư / thông tin đăng nhập cấu hình sau qua biến môi trường.
 */
import type pg from 'pg';
import type { RecipientSet } from '../modules/notifications/engine.js';

type C = pg.PoolClient;
type Row = [label: string, value: string];

/** Thân email chuẩn: lời chào, đoạn mở đầu, bảng thông tin, liên kết (nếu có). */
function body(locale: 'vi' | 'en', intro: string, rows: Row[], extra = ''): string {
  const hi = locale === 'vi' ? 'Kính gửi Anh/Chị,' : 'Dear colleague,';
  const open = locale === 'vi' ? 'Mở hồ sơ trên VIETBANK PROCUREMENT 360' : 'Open the record in VIETBANK PROCUREMENT 360';
  const table = rows.map(([l, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;white-space:nowrap">${l}</td><td style="padding:4px 0"><b>${v}</b></td></tr>`).join('');
  return `<p>${hi}</p><p>${intro}</p><table role="presentation" cellpadding="0" cellspacing="0">${table}</table>${extra}`
    + `{{#link}}<p style="margin-top:20px"><a href="{{link}}" style="background:#00539b;color:#ffffff;padding:10px 16px;border-radius:4px;text-decoration:none">${open}</a></p>{{/link}}`;
}
const sect = (k: string, label: string) => `{{#${k}}}<p><b>${label}:</b> {{${k}}}</p>{{/${k}}}`;

// code, [vi subject, vi intro, vi rows, vi extra], [en ...]
type Tpl = [string, [string, string, Row[], string?], [string, string, Row[], string?]];
const V = { code: ['Mã', 'Code'], title: ['Nội dung', 'Title'], status: ['Trạng thái', 'Status'], deadline: ['Hạn', 'Due date'] };
const r = (k: keyof typeof V, l: 0 | 1): Row => [V[k][l], `{{${k}}}`];

export const TEMPLATES: Tpl[] = [
  ['PLAN_UNIT_REVIEW',
    ['[Kế hoạch] {{code}} chờ Trưởng đơn vị xác nhận', 'Dòng kế hoạch mua sắm của đơn vị đang chờ Anh/Chị xác nhận trước khi gửi Phòng Mua sắm.', [r('code', 0), r('title', 0), ['Người lập', '{{actor_name}}']]],
    ['[Plan] {{code}} awaiting unit head confirmation', 'A procurement plan line of your unit is waiting for your confirmation before it goes to Procurement.', [r('code', 1), r('title', 1), ['Prepared by', '{{actor_name}}']]]],
  ['PLAN_SUBMITTED',
    ['[Kế hoạch] {{code}} chờ Phòng Mua sắm xem xét', 'Dòng kế hoạch mua sắm đã được gửi và đang chờ xem xét, phê duyệt.', [r('code', 0), r('title', 0), ['Người gửi', '{{actor_name}}']]],
    ['[Plan] {{code}} awaiting Procurement review', 'A procurement plan line was submitted and is waiting for review and approval.', [r('code', 1), r('title', 1), ['Submitted by', '{{actor_name}}']]]],
  ['PLAN_RETURNED',
    ['[Kế hoạch] {{code}} bị trả lại', 'Dòng kế hoạch mua sắm đã bị trả lại. Vui lòng xem lý do và cập nhật.', [r('code', 0), r('title', 0), ['Người trả lại', '{{actor_name}}']], sect('reason', 'Lý do')],
    ['[Plan] {{code}} returned', 'A procurement plan line was returned. Please review the reason and update it.', [r('code', 1), r('title', 1), ['Returned by', '{{actor_name}}']], sect('reason', 'Reason')]],
  ['PR_RECEIVED',
    ['[PR] Phòng Mua sắm đã nhận {{code}}', 'Phòng Mua sắm đã nhận đề nghị mua sắm và đang kiểm tra hồ sơ.', [r('code', 0), r('title', 0), ['Người phụ trách', '{{pic_name}}'], r('deadline', 0)]],
    ['[PR] Procurement received {{code}}', 'Procurement has received the purchase request and is checking the documents.', [r('code', 1), r('title', 1), ['PIC', '{{pic_name}}'], r('deadline', 1)]]],
  ['PR_MISSING_DOCUMENTS',
    ['[PR] {{code}} cần bổ sung hồ sơ', 'Đề nghị mua sắm được trả lại để làm rõ / bổ sung hồ sơ. Thời gian chờ bổ sung không tính vào SLA của Phòng Mua sắm.', [r('code', 0), r('title', 0)], sect('missing', 'Hồ sơ còn thiếu') + sect('reason', 'Yêu cầu')],
    ['[PR] {{code}} needs more documents', 'The purchase request was returned for clarification / missing documents. Waiting time is not counted in the Procurement SLA.', [r('code', 1), r('title', 1)], sect('missing', 'Missing documents') + sect('reason', 'Request')]],
  ['PR_INTAKE_DECISION',
    ['[PR] {{code}}: {{decision}}', 'Phòng Mua sắm đã ra quyết định tiếp nhận đề nghị mua sắm.', [r('code', 0), r('title', 0), ['Quyết định', '{{decision}}'], ['Người quyết định', '{{actor_name}}']], sect('conditions', 'Điều kiện') + sect('reason', 'Ý kiến')],
    ['[PR] {{code}}: {{decision}}', 'Procurement has made an intake decision on the purchase request.', [r('code', 1), r('title', 1), ['Decision', '{{decision}}'], ['Decided by', '{{actor_name}}']], sect('conditions', 'Conditions') + sect('reason', 'Comment')]],
  ['PR_ASSIGNED',
    ['[PR] Phân công {{code}}', 'Đề nghị mua sắm được phân công / điều chuyển người phụ trách. SLA và hạn xử lý giữ nguyên.', [r('code', 0), r('title', 0), ['Người phụ trách', '{{pic_name}}'], r('deadline', 0)], sect('reason', 'Lý do')],
    ['[PR] {{code}} assigned', 'The purchase request was assigned / reassigned. SLA and due dates are unchanged.', [r('code', 1), r('title', 1), ['PIC', '{{pic_name}}'], r('deadline', 1)], sect('reason', 'Reason')]],
  ['HANDOVER_CREATED',
    ['[Bàn giao] {{from_name}} bàn giao công việc cho {{to_name}}', 'Công việc đang mở đã được bàn giao. Người nhận vui lòng xác nhận và hoàn thành checklist bàn giao.', [['Hình thức', '{{assignment_type}}'], ['Đến ngày', '{{valid_until}}'], ['Số PR', '{{pr_count}}'], ['Số task', '{{task_count}}']], sect('reason', 'Lý do')],
    ['[Handover] {{from_name}} handed work over to {{to_name}}', 'Open work was handed over. The receiver should acknowledge it and complete the handover checklist.', [['Type', '{{assignment_type}}'], ['Until', '{{valid_until}}'], ['PRs', '{{pr_count}}'], ['Tasks', '{{task_count}}']], sect('reason', 'Reason')]],
  ['PR_SPLIT',
    ['[PR] {{code}} đã tách Child PR', 'Đề nghị mua sắm đã được tách thành PR con để xử lý riêng.', [r('code', 0), r('title', 0), ['PR con', '{{child_code}}']]],
    ['[PR] {{code}} split into a child PR', 'The purchase request was split into a child PR to be processed separately.', [r('code', 1), r('title', 1), ['Child PR', '{{child_code}}']]]],
  ['TASK_ASSIGNED',
    ['[Task] Bạn được giao {{code}}', 'Anh/Chị được giao một công việc mới.', [r('code', 0), r('title', 0), r('deadline', 0), ['Người giao', '{{actor_name}}']]],
    ['[Task] {{code}} assigned to you', 'A new task was assigned to you.', [r('code', 1), r('title', 1), r('deadline', 1), ['Assigned by', '{{actor_name}}']]]],
  ['TASK_COMPLETED',
    ['[Task] {{code}} đã hoàn thành', 'Công việc Anh/Chị giao đã được đánh dấu hoàn thành.', [r('code', 0), r('title', 0), ['Người thực hiện', '{{actor_name}}']]],
    ['[Task] {{code}} completed', 'A task you assigned was marked as completed.', [r('code', 1), r('title', 1), ['Completed by', '{{actor_name}}']]]],
  ['SLA_WARNING',
    ['[SLA] {{code}} có nguy cơ trễ mốc {{milestone}}', 'Mốc SLA đang thực hiện sắp hết thời gian mục tiêu.', [r('code', 0), r('title', 0), ['Mốc', '{{milestone}}'], ['Người phụ trách', '{{pic_name}}']]],
    ['[SLA] {{code}} at risk on milestone {{milestone}}', 'The current SLA milestone is close to its target time.', [r('code', 1), r('title', 1), ['Milestone', '{{milestone}}'], ['PIC', '{{pic_name}}']]]],
  ['SLA_BREACH',
    ['[SLA] {{code}} đã trễ mốc {{milestone}}', 'Mốc SLA đang thực hiện đã vượt thời gian mục tiêu. Vui lòng cập nhật nguyên nhân chậm và trách nhiệm.', [r('code', 0), r('title', 0), ['Mốc', '{{milestone}}'], ['Người phụ trách', '{{pic_name}}']]],
    ['[SLA] {{code}} breached milestone {{milestone}}', 'The current SLA milestone exceeded its target time. Please record the delay reason and responsibility.', [r('code', 1), r('title', 1), ['Milestone', '{{milestone}}'], ['PIC', '{{pic_name}}']]]],
  ['DEADLINE_DUE',
    ['[Nhắc hạn] {{code}} đến hạn trong {{hours}} giờ', 'Hồ sơ / công việc sắp đến hạn xử lý.', [r('code', 0), r('title', 0), r('deadline', 0), r('status', 0)]],
    ['[Reminder] {{code}} is due in {{hours}} hours', 'A record / task is approaching its due date.', [r('code', 1), r('title', 1), r('deadline', 1), r('status', 1)]]],
  ['PENDING_APPROVAL',
    ['[Chờ duyệt] Tờ trình {{code}}', 'Tờ trình mua sắm đang chờ Anh/Chị phê duyệt.', [r('code', 0), r('title', 0), ['Cấp duyệt', '{{stage}}']]],
    ['[Approval] TTMS {{code}} awaiting your approval', 'A procurement submission (TTMS) is waiting for your approval.', [r('code', 1), r('title', 1), ['Stage', '{{stage}}']]]],
  ['TTMS_INTERNAL_APPROVED',
    ['[Mua sắm] {{code}}: Tờ trình {{ttms_code}} đã được Phòng Mua sắm phê duyệt', 'Tờ trình mua sắm cho đề nghị của đơn vị đã hoàn tất phê duyệt nội bộ Phòng Mua sắm.', [r('code', 0), r('title', 0), ['Tờ trình', '{{ttms_code}}'], ['Bước tiếp theo', '{{next_step}}']]],
    ['[Procurement] {{code}}: TTMS {{ttms_code}} approved by Procurement', 'The procurement submission for your request has completed internal Procurement approval.', [r('code', 1), r('title', 1), ['TTMS', '{{ttms_code}}'], ['Next step', '{{next_step}}']]]],
  ['TTMS_COMMITTEE_APPROVED',
    ['[HĐQLMS] {{code}}: Tờ trình {{ttms_code}} đã được Hội đồng Quản lý Mua sắm phê duyệt', 'Tờ trình mua sắm cho đề nghị của đơn vị đã được Hội đồng Quản lý Mua sắm phê duyệt cuối cùng.', [r('code', 0), r('title', 0), ['Tờ trình', '{{ttms_code}}']]],
    ['[Committee] {{code}}: TTMS {{ttms_code}} approved by the Procurement Committee', 'The procurement submission for your request received final approval from the Procurement Committee.', [r('code', 1), r('title', 1), ['TTMS', '{{ttms_code}}']]]],
  ['TTMS_RETURNED',
    ['[TTMS] {{code}}: {{status}}', 'Tờ trình mua sắm đã bị trả lại / từ chối.', [r('code', 0), r('title', 0), ['Người xử lý', '{{actor_name}}']], sect('reason', 'Ý kiến')],
    ['[TTMS] {{code}}: {{status}}', 'The procurement submission was returned / rejected.', [r('code', 1), r('title', 1), ['By', '{{actor_name}}']], sect('reason', 'Comment')]],
  ['CONTRACT_EXPIRY',
    ['[Hợp đồng] {{code}} hết hạn sau {{days_left}} ngày', 'Hợp đồng sắp hết hiệu lực. Vui lòng xem xét gia hạn / tái ký.', [r('code', 0), r('title', 0), ['Ngày hết hạn', '{{deadline}}']]],
    ['[Contract] {{code}} expires in {{days_left}} days', 'The contract is about to expire. Please consider extension / renewal.', [r('code', 1), r('title', 1), ['Expiry date', '{{deadline}}']]]],
  ['CONTRACT_NOTICE_DEADLINE',
    ['[Hợp đồng] {{code}}: còn {{days_left}} ngày đến hạn báo trước gia hạn / chấm dứt', 'Hợp đồng sắp đến HẠN BÁO TRƯỚC. Sau hạn này, hợp đồng tự gia hạn có thể tự động gia hạn theo điều khoản. Vui lòng chốt quyết định gia hạn.', [r('code', 0), r('title', 0), ['Hạn báo trước', '{{deadline}}'], ['Tự gia hạn', '{{status}}']]],
    ['[Contract] {{code}}: {{days_left}} days to the renewal notice deadline', 'The contract is approaching its NOTICE DEADLINE. After it, an auto-renewing contract may renew under its terms. Please record the renewal decision.', [r('code', 1), r('title', 1), ['Notice deadline', '{{deadline}}'], ['Auto-renewal', '{{status}}']]]],
  ['PAYMENT_UPCOMING',
    ['[Thanh toán] {{code}} đến hạn ngày {{deadline}}', 'Đợt thanh toán theo hợp đồng sắp đến hạn. Vui lòng chuẩn bị hồ sơ thanh toán.', [['Đợt thanh toán', '{{code}}'], ['Hợp đồng', '{{contract_code}}'], ['Nội dung', '{{description}}'], ['Ngày dự kiến', '{{deadline}}']]],
    ['[Payment] {{code}} due on {{deadline}}', 'A contract payment milestone is coming due. Please prepare the payment documents.', [['Payment', '{{code}}'], ['Contract', '{{contract_code}}'], ['Description', '{{description}}'], ['Planned date', '{{deadline}}']]]],
  ['PAYMENT_OVERDUE',
    ['[Thanh toán] {{code}} quá hạn từ ngày {{deadline}}', 'Đợt thanh toán theo hợp đồng đã quá ngày dự kiến nhưng chưa thanh toán đủ.', [['Đợt thanh toán', '{{code}}'], ['Hợp đồng', '{{contract_code}}'], ['Nội dung', '{{description}}'], ['Ngày dự kiến', '{{deadline}}']]],
    ['[Payment] {{code}} overdue since {{deadline}}', 'A contract payment milestone is past its planned date and not fully paid.', [['Payment', '{{code}}'], ['Contract', '{{contract_code}}'], ['Description', '{{description}}'], ['Planned date', '{{deadline}}']]]],
  ['KPI_REVIEW',
    ['[KPI] Đánh giá KPI kỳ {{title}}', 'Kết quả đánh giá KPI của bạn trong kỳ đã được phê duyệt.', [['Kỳ', '{{title}}'], r('status', 0)]],
    ['[KPI] KPI review for {{title}}', 'Your KPI evaluation for the period has been approved.', [['Period', '{{title}}'], r('status', 1)]]],
  ['SECURITY_ALERT',
    ['[Bảo mật] {{title}}', 'Hệ thống ghi nhận một sự kiện bảo mật cần kiểm tra.', [['Sự kiện', '{{title}}'], ['Tài khoản', '{{code}}']], sect('reason', 'Chi tiết')],
    ['[Security] {{title}}', 'A security event that needs attention was recorded.', [['Event', '{{title}}'], ['Account', '{{code}}']], sect('reason', 'Details')]],
  ['BREAK_GLASS_ACCESS',
    ['[Bảo mật] Truy cập khẩn cấp hồ sơ mật {{code}}', 'Siêu quản trị đã truy cập hồ sơ mật theo cơ chế break-glass. Đề nghị Auditor đối chiếu lý do.', [['Hồ sơ', '{{code}}'], ['Loại', '{{title}}'], ['Người truy cập', '{{actor_name}}'], ['Hiệu lực đến', '{{deadline}}']], sect('reason', 'Lý do')],
    ['[Security] Break-glass access to confidential record {{code}}', 'A super administrator accessed a confidential record through break-glass. Auditor: please review the stated reason.', [['Record', '{{code}}'], ['Type', '{{title}}'], ['Accessed by', '{{actor_name}}'], ['Valid until', '{{deadline}}']], sect('reason', 'Reason')]],
  ['EMAIL_FAILED',
    ['[Email lỗi] Không gửi được: {{title}}', 'Một email không gửi được sau nhiều lần thử. Vui lòng kiểm tra hàng đợi email.', [['Tiêu đề', '{{title}}']], sect('reason', 'Lỗi')],
    ['[Email failed] Could not send: {{title}}', 'An email could not be delivered after several attempts. Please check the email queue.', [['Subject', '{{title}}']], sect('reason', 'Error')]],
  ['ATTENTION_DIGEST',
    ['[Việc cần chú ý] {{headline}}', 'Tóm tắt việc cần xử lý hôm nay trong phạm vi của Anh/Chị.', [['Đã trễ', '{{overdue}}'], ['Sắp đến hạn', '{{due_soon}}'], ['Sắp tới', '{{upcoming}}'], ['Của tôi', '{{mine}}']], sect('top_items', 'Khẩn nhất') + '<p><a href="{{app_url}}/#/attention">Mở danh sách Việc cần chú ý</a></p>'],
    ['[Needs attention] {{headline}}', 'Summary of what needs your attention today within your scope.', [['Overdue', '{{overdue}}'], ['Due soon', '{{due_soon}}'], ['Upcoming', '{{upcoming}}'], ['Mine', '{{mine}}']], sect('top_items', 'Most urgent') + '<p><a href="{{app_url}}/#/attention">Open the Needs attention list</a></p>']],
  ['MANUAL_GENERIC',
    ['[{{code}}] {{title}}', 'Anh/Chị nhận được thông tin về hồ sơ dưới đây.', [r('code', 0), r('title', 0), r('status', 0), ['Người gửi', '{{actor_name}}']], sect('message', 'Nội dung')],
    ['[{{code}}] {{title}}', 'You received information about the record below.', [r('code', 1), r('title', 1), r('status', 1), ['Sender', '{{actor_name}}']], sect('message', 'Message')]],
];

const d = (value: string) => ({ type: 'dynamic' as const, value });
const role = (value: string) => ({ type: 'role' as const, value });
// code, event, name, sender, template, mode, recipients, email?, extra
type RuleDef = [string, string, string, string, string, 'AUTO' | 'REVIEW' | 'MANUAL', RecipientSet, boolean?, { remind?: number; escalate?: number; escalateTo?: RecipientSet }?];
export const RULES: RuleDef[] = [
  ['PLAN_UNIT_REVIEW', 'PLAN_UNIT_REVIEW', 'Kế hoạch chờ Trưởng đơn vị xác nhận', 'SYSTEM', 'PLAN_UNIT_REVIEW', 'AUTO', { to: [role('UNIT_HEAD')] }],
  ['PLAN_SUBMITTED', 'PLAN_SUBMITTED', 'Kế hoạch chờ Phòng Mua sắm duyệt', 'SYSTEM', 'PLAN_SUBMITTED', 'AUTO', { to: [role('MANAGER')] }],
  ['PLAN_RETURNED', 'PLAN_RETURNED', 'Kế hoạch bị trả lại', 'SYSTEM', 'PLAN_RETURNED', 'AUTO', { to: [d('creator')] }],
  ['PR_RECEIVED', 'PR_RECEIVED', 'Phòng Mua sắm đã nhận PR', 'PROCUREMENT', 'PR_RECEIVED', 'AUTO', { to: [d('requester'), d('pic')], cc: [d('team_lead')] }],
  ['PR_MISSING_DOCUMENTS', 'PR_MISSING_DOCUMENTS', 'PR cần bổ sung hồ sơ', 'PROCUREMENT', 'PR_MISSING_DOCUMENTS', 'AUTO', { to: [d('requester')], cc: [d('pic')] }],
  ['PR_INTAKE_DECISION', 'PR_INTAKE_DECISION', 'Quyết định tiếp nhận PR', 'PROCUREMENT', 'PR_INTAKE_DECISION', 'AUTO', { to: [d('requester'), d('pic')], cc: [d('team_lead')] }],
  ['PR_ASSIGNED', 'PR_ASSIGNED', 'Phân công / điều chuyển PR', 'SYSTEM', 'PR_ASSIGNED', 'AUTO', { to: [d('pic'), d('handover_from')], cc: [d('pic_manager')] }],
  ['HANDOVER_CREATED', 'HANDOVER_CREATED', 'Bàn giao công việc', 'SYSTEM', 'HANDOVER_CREATED', 'AUTO', { to: [d('handover_from'), d('handover_to')], cc: [d('pic_manager')] }],
  ['PR_SPLIT', 'PR_SPLIT', 'Tách Child PR', 'SYSTEM', 'PR_SPLIT', 'AUTO', { to: [d('pic')], cc: [d('requester')] }, false],
  ['TASK_ASSIGNED', 'TASK_ASSIGNED', 'Giao task', 'SYSTEM', 'TASK_ASSIGNED', 'AUTO', { to: [d('assignee'), d('backup_assignee')] }],
  ['TASK_COMPLETED', 'TASK_COMPLETED', 'Task hoàn thành', 'SYSTEM', 'TASK_COMPLETED', 'AUTO', { to: [d('creator')] }, false],
  ['SLA_WARNING', 'SLA_WARNING', 'Cảnh báo nguy cơ trễ SLA', 'SYSTEM', 'SLA_WARNING', 'AUTO', { to: [d('pic')], cc: [d('team_lead')] }],
  ['SLA_BREACH', 'SLA_BREACH', 'Vi phạm SLA', 'SYSTEM', 'SLA_BREACH', 'AUTO', { to: [d('pic'), d('team_lead')], cc: [d('pic_manager')] }],
  ['DEADLINE_DUE', 'DEADLINE_DUE', 'Nhắc hạn 24h / 48h', 'SYSTEM', 'DEADLINE_DUE', 'AUTO', { to: [d('pic'), d('assignee')], cc: [d('backup_pic'), d('backup_assignee')] }],
  ['PENDING_APPROVAL', 'PENDING_APPROVAL', 'Tờ trình chờ duyệt (nhắc sau 24h, leo thang sau 48h)', 'SYSTEM', 'PENDING_APPROVAL', 'AUTO', { to: [d('approvers')] }, true,
    { remind: 24, escalate: 48, escalateTo: { to: [role('MANAGER')] } }],
  // Email chính thức: mặc định Xem trước / Sửa / Duyệt & Gửi
  ['TTMS_INTERNAL_APPROVED', 'TTMS_INTERNAL_APPROVED', 'Thông báo phê duyệt nội bộ (từ muasam@)', 'PROCUREMENT', 'TTMS_INTERNAL_APPROVED', 'REVIEW', { to: [d('requester')], cc: [d('pic'), d('team_lead')] }],
  ['TTMS_COMMITTEE_APPROVED', 'TTMS_COMMITTEE_APPROVED', 'Thông báo phê duyệt HĐQLMS (từ hoidongquanlymuasam@)', 'COMMITTEE', 'TTMS_COMMITTEE_APPROVED', 'REVIEW', { to: [d('requester')], cc: [d('pic'), d('team_lead')] }],
  ['TTMS_RETURNED', 'TTMS_RETURNED', 'Tờ trình bị trả lại / từ chối', 'SYSTEM', 'TTMS_RETURNED', 'AUTO', { to: [d('creator')] }],
  ['CONTRACT_EXPIRY', 'CONTRACT_EXPIRY', 'Hợp đồng sắp hết hạn', 'SYSTEM', 'CONTRACT_EXPIRY', 'AUTO', { to: [d('owner')], cc: [d('creator')] }],
  ['CONTRACT_NOTICE_DEADLINE', 'CONTRACT_NOTICE_DEADLINE', 'Sắp đến hạn báo trước gia hạn / chấm dứt hợp đồng', 'SYSTEM', 'CONTRACT_NOTICE_DEADLINE', 'AUTO', { to: [d('owner')], cc: [d('creator')] }],
  ['PAYMENT_UPCOMING', 'PAYMENT_UPCOMING', 'Thanh toán sắp đến hạn', 'SYSTEM', 'PAYMENT_UPCOMING', 'AUTO', { to: [d('owner')], cc: [role('PAYMENT_ADMIN')] }],
  ['PAYMENT_OVERDUE', 'PAYMENT_OVERDUE', 'Thanh toán quá hạn', 'SYSTEM', 'PAYMENT_OVERDUE', 'AUTO', { to: [d('owner'), role('PAYMENT_ADMIN')], cc: [role('MANAGER')] }],
  ['KPI_REVIEW', 'KPI_REVIEW', 'Kỳ đánh giá KPI', 'SYSTEM', 'KPI_REVIEW', 'AUTO', { to: [d('owner')] }],
  ['SECURITY_ALERT', 'SECURITY_ALERT', 'Cảnh báo bảo mật', 'SYSTEM', 'SECURITY_ALERT', 'AUTO', { to: [role('ADMIN'), role('AUDITOR')] }],
  ['BREAK_GLASS_ACCESS', 'BREAK_GLASS_ACCESS', 'Siêu quản trị truy cập hồ sơ mật (break-glass) - báo Auditor', 'SYSTEM', 'BREAK_GLASS_ACCESS', 'AUTO', { to: [role('AUDITOR')] }],
  ['ATTENTION_DIGEST', 'ATTENTION_DIGEST', 'Tóm tắt việc cần chú ý mỗi sáng (trong ứng dụng)', 'SYSTEM', 'ATTENTION_DIGEST', 'AUTO', { to: [d('owner')] }, false],
  ['EMAIL_FAILED', 'EMAIL_FAILED', 'Email gửi thất bại (chỉ thông báo trong ứng dụng)', 'SYSTEM', 'EMAIL_FAILED', 'AUTO', { to: [d('notification_admins')] }, false],
  ['MANUAL_PROCUREMENT', 'MANUAL', 'Gửi thủ công từ muasam@', 'PROCUREMENT', 'MANUAL_GENERIC', 'MANUAL', { to: [d('owner')] }],
  ['MANUAL_COMMITTEE', 'MANUAL', 'Gửi thủ công từ hoidongquanlymuasam@', 'COMMITTEE', 'MANUAL_GENERIC', 'MANUAL', { to: [d('owner')] }],
];

export async function seedNotifications(c: C): Promise<void> {
  const senders: [string, string, string, string][] = [
    ['PROCUREMENT', 'muasam@vietbank.com.vn', 'Phòng Mua sắm Vietbank', 'notification.send'],
    ['COMMITTEE', 'hoidongquanlymuasam@vietbank.com.vn', 'Hội đồng Quản lý Mua sắm Vietbank', 'notification.send_committee'],
    ['SYSTEM', 'muasam@vietbank.com.vn', 'VIETBANK PROCUREMENT 360', 'notification.send'],
  ];
  for (const [key, address, name, perm] of senders) {
    await c.query(`INSERT INTO email_senders (key, address, display_name, send_permission) VALUES ($1,$2,$3,$4) ON CONFLICT (key) DO NOTHING`, [key, address, name, perm]);
  }
  for (const [code, vi, en] of TEMPLATES) {
    for (const [locale, [subject, intro, rows, extra]] of [['vi', vi], ['en', en]] as const) {
      await c.query(
        `INSERT INTO email_templates (code, locale, version, subject, body_html, change_note)
         SELECT $1::varchar, $2::varchar, 1, $3, $4, 'Mặc định' WHERE NOT EXISTS (SELECT 1 FROM email_templates WHERE code = $1::varchar AND locale = $2::varchar)`,
        [code, locale, subject, body(locale, intro, rows, extra ?? '')]);
    }
  }
  for (const [code, event, name, sender, tpl, mode, recipients, email, extra] of RULES) {
    await c.query(
      `INSERT INTO notification_rules (code, event, name, sender_key, template_code, send_mode, recipients, send_email, remind_after_hours, escalate_after_hours, escalate_to)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11::jsonb) ON CONFLICT (code) DO NOTHING`,
      [code, event, name, sender, tpl, mode, JSON.stringify(recipients), email ?? true, extra?.remind ?? null, extra?.escalate ?? null,
       extra?.escalateTo ? JSON.stringify(extra.escalateTo) : null]);
  }
  const settings: [string, unknown, string][] = [
    ['notification.contract_expiry_days', [60, 30], 'Các mốc cảnh báo hợp đồng sắp hết hạn (số ngày trước ngày hết hạn)'],
    ['notification.contract_notice_days', [30, 14, 7], 'Các mốc cảnh báo trước HẠN BÁO TRƯỚC gia hạn / chấm dứt hợp đồng (số ngày trước hạn báo trước)'],
    ['notification.payment_upcoming_days', 7, 'Cảnh báo thanh toán sắp đến hạn trước số ngày này'],
    ['attention.digest_enabled', true, 'Bật / tắt tóm tắt "Việc cần chú ý" mỗi sáng cho toàn hệ thống'],
    ['attention.digest_time', '07:30', 'Giờ gửi tóm tắt "Việc cần chú ý" (giờ Việt Nam, HH:MM), chỉ ngày làm việc'],
    ['attention.due_soon_days', 2, 'PR / Task còn số ngày này trở xuống được coi là "sắp đến hạn"'],
  ];
  for (const [key, value, desc] of settings) {
    await c.query(`INSERT INTO system_settings (key, value, description) VALUES ($1, $2::jsonb, $3) ON CONFLICT (key) DO NOTHING`, [key, JSON.stringify(value), desc]);
  }
}
