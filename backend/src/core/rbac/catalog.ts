/**
 * Danh mục quyền & vai trò mặc định (nguồn sự thật cho seed + Permission Matrix).
 * Admin có thể chỉnh role_permissions trong DB; file này là cấu hình khởi tạo.
 */
import { AI_PERMISSIONS, AI_ROLE_GRANTS } from '../../modules/ai/permissions.js';

export type Scope = 'granted' | 'own' | 'team' | 'department' | 'all';
export const SCOPE_RANK: Record<Scope, number> = { granted: 0, own: 1, team: 2, department: 3, all: 4 };

export interface PermissionDef { code: string; module: string; action: string; description: string }

export const PERMISSIONS: PermissionDef[] = [
  { code: 'dashboard.read', module: 'dashboard', action: 'read', description: 'Xem dashboard theo phạm vi' },
  { code: 'pr.read', module: 'pr', action: 'read', description: 'Xem PR/TTNS' },
  { code: 'pr.create', module: 'pr', action: 'create', description: 'Tạo PR' },
  { code: 'pr.update', module: 'pr', action: 'update', description: 'Cập nhật PR (tiến độ, deadline, nguyên nhân chậm...)' },
  { code: 'pr.delete', module: 'pr', action: 'delete', description: 'Xoá mềm PR (chỉ khi DRAFT)' },
  { code: 'pr.assign', module: 'pr', action: 'assign', description: 'Phân công PIC/Backup PIC, cấp quyền xem hồ sơ' },
  { code: 'pr.transition', module: 'pr', action: 'transition', description: 'Chuyển bước workflow mua sắm' },
  { code: 'pr.approve', module: 'pr', action: 'approve', description: 'Phê duyệt / từ chối PR theo Approval Matrix' },
  { code: 'pr.cancel', module: 'pr', action: 'cancel', description: 'Huỷ PR' },
  { code: 'pr.view_financial', module: 'pr', action: 'view_financial', description: 'Xem trường tài chính (ngân sách, giá trị)' },
  { code: 'pr.read_confidential', module: 'pr', action: 'read_confidential', description: 'Xem hồ sơ mật' },
  { code: 'task.read', module: 'task', action: 'read', description: 'Xem task' },
  { code: 'task.create', module: 'task', action: 'create', description: 'Tạo task/subtask' },
  { code: 'task.update', module: 'task', action: 'update', description: 'Cập nhật tiến độ, trạng thái, ngày hoàn thành' },
  { code: 'task.assign', module: 'task', action: 'assign', description: 'Giao việc, đổi người phụ trách, đổi deadline' },
  { code: 'task.delete', module: 'task', action: 'delete', description: 'Xoá mềm task' },
  { code: 'task.comment', module: 'task', action: 'comment', description: 'Bình luận task' },
  { code: 'user.read', module: 'user', action: 'read', description: 'Xem danh sách người dùng' },
  { code: 'user.manage', module: 'user', action: 'manage', description: 'Tạo/sửa/khoá tài khoản, gán vai trò' },
  { code: 'role.manage', module: 'role', action: 'manage', description: 'Cấu hình vai trò & quyền' },
  { code: 'master.read', module: 'master', action: 'read', description: 'Xem master data' },
  { code: 'master.approve_config', module: 'master', action: 'approve_config', description: 'Duyệt đề xuất thay đổi Approval Matrix (Checker)' },
  { code: 'master.manage', module: 'master', action: 'manage', description: 'Cấu hình master data, Approval Matrix' },
  { code: 'audit.read', module: 'audit', action: 'read', description: 'Xem & kiểm tra toàn vẹn audit trail' },
  // v0.2 - Kế hoạch ngân sách & mua sắm
  { code: 'plan.read', module: 'plan', action: 'read', description: 'Xem kế hoạch ngân sách & mua sắm' },
  { code: 'plan.create', module: 'plan', action: 'create', description: 'Tạo hạng mục kế hoạch' },
  { code: 'plan.update', module: 'plan', action: 'update', description: 'Sửa hạng mục kế hoạch, đề xuất điều chỉnh' },
  { code: 'plan.approve', module: 'plan', action: 'approve', description: 'Duyệt kế hoạch và điều chỉnh kế hoạch' },
  { code: 'budget.manage', module: 'plan', action: 'budget_manage', description: 'Lập, sửa và đề xuất điều chỉnh ngân sách gốc (Budget Master); duyệt dùng plan.approve' },
  { code: 'package.read', module: 'package', action: 'read', description: 'Xem gói mua sắm (Menu 06) theo phạm vi; số liệu tài chính của gói theo pr.view_financial' },
  { code: 'package.manage', module: 'package', action: 'manage', description: 'Tạo, sửa gói mua sắm và liên kết kế hoạch / PR (phạm vi own: gói mình là PIC / quản lý / người tạo)' },
  { code: 'plan.unit_confirm', module: 'plan', action: 'unit_confirm', description: 'Trưởng đơn vị xác nhận / trả lại kế hoạch của đơn vị trước khi gửi Phòng Mua sắm' },
  { code: 'catalogue.manage', module: 'catalogue', action: 'manage', description: 'Quản lý danh mục hàng hoá chuẩn và hạng mục mua sắm theo năm' },
  { code: 'catalogue.approve', module: 'catalogue', action: 'approve', description: 'Duyệt hạng mục mua sắm theo năm' },
  // v0.2 - PR mở rộng
  { code: 'pr.split', module: 'pr', action: 'split', description: 'Tách Parent PR thành Child PR, quản lý Line Item, liên kết kế hoạch' },
  // v0.2 - TTMS & phê duyệt
  { code: 'ttms.read', module: 'ttms', action: 'read', description: 'Xem tờ trình mua sắm (TTMS)' },
  { code: 'ttms.create', module: 'ttms', action: 'create', description: 'Lập TTMS' },
  { code: 'ttms.update', module: 'ttms', action: 'update', description: 'Sửa TTMS khi chưa khoá, trình duyệt' },
  { code: 'ttms.approve', module: 'ttms', action: 'approve', description: 'Review/duyệt TTMS cấp nội bộ Phòng Mua sắm' },
  { code: 'ttms.committee', module: 'ttms', action: 'committee', description: 'Phê duyệt TTMS cấp HĐQLMS' },
  // v0.2 - Nhà cung cấp, hợp đồng, thanh toán
  { code: 'rfq.read', module: 'rfq', action: 'read', description: 'Xem RFQ/RFP, báo giá, so sánh giá (theo phạm vi PR)' },
  { code: 'rfq.manage', module: 'rfq', action: 'manage', description: 'Tạo RFQ/RFP, mời NCC, ghi nhận báo giá' },
  { code: 'rfq.award', module: 'rfq', action: 'award', description: 'Chọn nhà cung cấp trúng (khác người tạo RFQ)' },
  { code: 'vendor.read', module: 'vendor', action: 'read', description: 'Xem nhà cung cấp' },
  { code: 'vendor.manage', module: 'vendor', action: 'manage', description: 'Thêm/sửa nhà cung cấp' },
  { code: 'vendor.status_approve', module: 'vendor', action: 'status_approve', description: 'Duyệt đề nghị đổi trạng thái nhà cung cấp (khác người đề nghị)' },
  { code: 'contract.read', module: 'contract', action: 'read', description: 'Xem hợp đồng / phụ lục / PO' },
  { code: 'contract.create', module: 'contract', action: 'create', description: 'Tạo hợp đồng / phụ lục / PO' },
  { code: 'contract.update', module: 'contract', action: 'update', description: 'Cập nhật hợp đồng, Payment Milestone' },
  { code: 'contract.view_value', module: 'contract', action: 'view_value', description: 'Xem giá trị hợp đồng (che giá phía server nếu không có)' },
  { code: 'contract.grant', module: 'contract', action: 'grant', description: 'Cấp quyền xem hợp đồng theo Access Level' },
  { code: 'payment.read', module: 'payment', action: 'read', description: 'Xem thanh toán' },
  { code: 'payment.request', module: 'payment', action: 'request', description: 'Lập / cập nhật đề nghị thanh toán' },
  { code: 'payment.confirm', module: 'payment', action: 'confirm', description: 'Xác nhận đã thanh toán (người khác người lập)' },
  // v0.2 - Giao hàng & nghiệm thu
  { code: 'delivery.read', module: 'delivery', action: 'read', description: 'Xem giao hàng và nghiệm thu của hợp đồng' },
  { code: 'delivery.record', module: 'delivery', action: 'record', description: 'Ghi nhận giao hàng, lập biên bản nghiệm thu' },
  { code: 'delivery.accept', module: 'delivery', action: 'accept', description: 'Quyết định nghiệm thu (khác người lập biên bản)' },
  // v0.2 - Thông báo & email
  { code: 'notification.manage', module: 'notification', action: 'manage', description: 'Cấu hình hộp thư gửi, mẫu email, quy tắc thông báo' },
  { code: 'notification.send', module: 'notification', action: 'send', description: 'Xem trước / sửa / duyệt & gửi email từ hộp thư Phòng Mua sắm (muasam@)' },
  { code: 'notification.send_committee', module: 'notification', action: 'send_committee', description: 'Xem trước / sửa / duyệt & gửi email từ hộp thư HĐQLMS (hoidongquanlymuasam@)' },
  // v0.2 - KPI
  { code: 'kpi.read', module: 'kpi', action: 'read', description: 'Xem kết quả KPI (của mình / nhóm / toàn phòng theo phạm vi)' },
  { code: 'kpi.manage', module: 'kpi', action: 'manage', description: 'Cấu hình KPI, bộ chỉ tiêu, kỳ đánh giá; chạy tính KPI; khoá kỳ' },
  { code: 'kpi.evaluate', module: 'kpi', action: 'evaluate', description: 'Nhập KPI định tính, điều chỉnh có lý do, trình kết quả (không tự đánh giá mình)' },
  { code: 'dashboard.manage', module: 'dashboard', action: 'manage', description: 'Sửa cấu hình dashboard mẫu của hệ thống' },
  { code: 'report.export', module: 'report', action: 'export', description: 'Xuất dữ liệu báo cáo / dashboard ra file (có ghi nhật ký)' },
  { code: 'kpi.approve', module: 'kpi', action: 'approve', description: 'Duyệt / trả lại kết quả KPI (khác người trình và người được đánh giá)' },
  // Tái cấu trúc Menu & cơ cấu tổ chức động (REQ-MN-002, REQ-MN-005; migration 050)
  { code: 'nav.configure', module: 'nav', action: 'configure', description: 'Cấu hình Menu / Submenu: tên, icon, thứ tự, quyền, Show/Hide (trong phạm vi cho phép)' },
  { code: 'org.manage', module: 'org', action: 'manage', description: 'Tạo / đổi tên / di chuyển / ngừng đơn vị và loại đơn vị trong cơ cấu tổ chức' },
  // Administration Studio - Configuration Governance (Maker / Checker / Approver là 3 người khác nhau)
  { code: 'config.read', module: 'config', action: 'read', description: 'Xem cấu hình Low-code, lịch sử phiên bản, giám sát Automation' },
  { code: 'config.design', module: 'config', action: 'design', description: 'Soạn cấu hình (Custom Field, Workflow, Automation), chạy thử, trình duyệt, xuất / nhập cấu hình (Maker)' },
  { code: 'config.review', module: 'config', action: 'review', description: 'Kiểm tra cấu hình đã trình (Checker), khác người soạn' },
  { code: 'config.approve', module: 'config', action: 'approve', description: 'Phê duyệt & publish, đặt ngày hiệu lực, rollback, bật / tắt khẩn cấp cấu hình (khác người soạn và người kiểm tra)' },
];

// AI Copilot: quyền khai báo trong module ai (xem src/modules/ai/permissions.ts)
PERMISSIONS.push(...AI_PERMISSIONS);

export interface RoleDef { code: string; name_vi: string; name_en: string; description: string; permissions: Record<string, Scope> }

export const ROLES: RoleDef[] = [
  {
    code: 'DIRECTOR', name_vi: 'Giám đốc Mua sắm', name_en: 'Procurement Director', description: 'Quản trị tổng thể, báo cáo, phê duyệt',
    permissions: {
      'delivery.read': 'all', 'delivery.accept': 'all',
      'dashboard.read': 'all', 'pr.read': 'all', 'pr.create': 'all', 'pr.view_financial': 'all', 'pr.read_confidential': 'all',
      'pr.approve': 'all', 'pr.cancel': 'all', 'pr.assign': 'all', 'task.read': 'all', 'task.comment': 'all',
      'user.read': 'all', 'master.read': 'all', 'master.approve_config': 'all', 'audit.read': 'all',
      'plan.read': 'all', 'plan.approve': 'all', 'catalogue.approve': 'all', 'ttms.read': 'all', 'ttms.approve': 'all', 'rfq.read': 'all', 'rfq.award': 'all', 'vendor.read': 'all',
      'contract.read': 'all', 'contract.view_value': 'all', 'contract.grant': 'all', 'payment.read': 'all',
      'notification.send': 'all', 'notification.send_committee': 'all',
      'kpi.read': 'all', 'kpi.evaluate': 'all', 'kpi.approve': 'all',
      'report.export': 'all',
    },
  },
  {
    code: 'MANAGER', name_vi: 'Trưởng phòng Mua sắm', name_en: 'Procurement Manager', description: 'Quản lý nhân sự, giao việc, KPI/SLA',
    permissions: {
      'delivery.read': 'all', 'delivery.record': 'all', 'delivery.accept': 'all',
      'dashboard.read': 'all', 'pr.read': 'all', 'pr.create': 'all', 'pr.update': 'all', 'pr.delete': 'all',
      'pr.assign': 'all', 'pr.transition': 'all', 'pr.approve': 'all', 'pr.cancel': 'all',
      'pr.view_financial': 'all', 'pr.read_confidential': 'all', 'pr.split': 'all',
      'task.read': 'all', 'task.create': 'all', 'task.update': 'all', 'task.assign': 'all', 'task.delete': 'all',
      'task.comment': 'all', 'user.read': 'all', 'master.read': 'all',
      'plan.read': 'all', 'plan.create': 'all', 'plan.update': 'all', 'plan.approve': 'all', 'budget.manage': 'all',
      'catalogue.manage': 'all', 'catalogue.approve': 'all',
      'ttms.read': 'all', 'ttms.create': 'all', 'ttms.update': 'all', 'ttms.approve': 'all',
      'rfq.read': 'all', 'rfq.manage': 'all', 'rfq.award': 'all', 'vendor.read': 'all', 'vendor.manage': 'all', 'vendor.status_approve': 'all',
      'contract.read': 'all', 'contract.create': 'all', 'contract.update': 'all', 'contract.view_value': 'all', 'contract.grant': 'all',
      'payment.read': 'all', 'payment.request': 'all',
      'notification.manage': 'all', 'notification.send': 'all',
      'kpi.read': 'all', 'kpi.manage': 'all', 'kpi.evaluate': 'all', 'kpi.approve': 'all',
      'report.export': 'all', 'dashboard.manage': 'all',
      'config.read': 'all', 'config.review': 'all',
    },
  },
  {
    code: 'TEAM_LEAD', name_vi: 'Trưởng nhóm', name_en: 'Team Lead', description: 'Điều phối, kiểm tra tiến độ, review TTMS',
    permissions: {
      'delivery.read': 'team', 'delivery.record': 'team', 'delivery.accept': 'team',
      'dashboard.read': 'team', 'pr.read': 'team', 'pr.create': 'team', 'pr.update': 'team', 'pr.assign': 'team',
      'pr.transition': 'team', 'pr.view_financial': 'team', 'pr.split': 'team',
      'task.read': 'team', 'task.create': 'team', 'task.update': 'team', 'task.assign': 'team', 'task.comment': 'team',
      'user.read': 'all', 'master.read': 'all',
      'plan.read': 'all', 'ttms.read': 'team', 'ttms.create': 'team', 'ttms.update': 'team', 'ttms.approve': 'team',
      'rfq.read': 'team', 'rfq.manage': 'team', 'vendor.read': 'all', 'contract.read': 'team', 'contract.create': 'team', 'contract.update': 'team', 'contract.view_value': 'team',
      'payment.read': 'team', 'payment.request': 'team',
      'kpi.read': 'team', 'kpi.evaluate': 'team',
      'report.export': 'all',
    },
  },
  {
    code: 'PURCHASER', name_vi: 'Chuyên viên mua sắm', name_en: 'Purchaser', description: 'Nhập liệu, cập nhật PR, task, deadline, ngày hoàn thành, lập TTMS',
    permissions: {
      'delivery.read': 'own', 'delivery.record': 'own',
      'dashboard.read': 'own', 'pr.read': 'own', 'pr.create': 'own', 'pr.update': 'own', 'pr.delete': 'own',
      'pr.transition': 'own', 'pr.view_financial': 'own', 'pr.split': 'own',
      'task.read': 'own', 'task.create': 'own', 'task.update': 'own', 'task.comment': 'own',
      'user.read': 'all', 'master.read': 'all',
      'plan.read': 'all', 'ttms.read': 'own', 'ttms.create': 'own', 'ttms.update': 'own',
      'rfq.read': 'own', 'rfq.manage': 'own', 'vendor.read': 'all', 'contract.read': 'own', 'contract.create': 'own', 'contract.update': 'own', 'contract.view_value': 'own',
      'payment.read': 'own', 'payment.request': 'own',
      'kpi.read': 'own',
    },
  },
  {
    code: 'PROC_ADMIN', name_vi: 'Quản trị nghiệp vụ Mua sắm', name_en: 'Procurement Administrator',
    description: 'Hành chính nghiệp vụ: tổng hợp hồ sơ, báo cáo, theo dõi trình ký, hỗ trợ thanh toán, Task được giao',
    permissions: {
      'delivery.read': 'all', 'delivery.record': 'all',
      'dashboard.read': 'all', 'pr.read': 'all', 'task.read': 'own', 'task.create': 'own', 'task.update': 'own', 'task.comment': 'own',
      'user.read': 'all', 'master.read': 'all', 'plan.read': 'all', 'plan.create': 'all', 'plan.update': 'all', 'budget.manage': 'all', 'catalogue.manage': 'all',
      'ttms.read': 'all', 'rfq.read': 'all', 'rfq.manage': 'all', 'vendor.read': 'all', 'vendor.manage': 'all', 'contract.read': 'all', 'payment.read': 'all',
      'notification.manage': 'all', 'notification.send': 'all', 'notification.send_committee': 'all',
      'kpi.read': 'own',
      'report.export': 'all',
    },
  },
  {
    code: 'REPORT_ADMIN', name_vi: 'Quản trị báo cáo', name_en: 'Reporting Administrator', description: 'Tổng hợp, kiểm tra và phát hành báo cáo',
    permissions: {
      'dashboard.read': 'all', 'pr.read': 'all', 'pr.view_financial': 'all', 'task.read': 'all', 'task.update': 'own', 'task.comment': 'own',
      'user.read': 'all', 'master.read': 'all', 'plan.read': 'all', 'ttms.read': 'all', 'vendor.read': 'all',
      'contract.read': 'all', 'contract.view_value': 'all', 'payment.read': 'all',
      'kpi.read': 'all', 'kpi.evaluate': 'all',
      'report.export': 'all', 'dashboard.manage': 'all',
    },
  },
  {
    code: 'PAYMENT_ADMIN', name_vi: 'Quản trị thanh toán', name_en: 'Payment Administrator', description: 'Hồ sơ thanh toán, theo dõi tiến độ, cập nhật thanh toán',
    permissions: {
      'delivery.read': 'all',
      'dashboard.read': 'all', 'pr.read': 'all', 'pr.view_financial': 'all', 'task.read': 'own', 'task.update': 'own', 'task.comment': 'own',
      'user.read': 'all', 'master.read': 'all', 'vendor.read': 'all',
      'contract.read': 'all', 'contract.view_value': 'all', 'payment.read': 'all', 'payment.request': 'all', 'payment.confirm': 'all',
      'kpi.read': 'own',
      'report.export': 'all',
    },
  },
  {
    code: 'ADMIN', name_vi: 'Quản trị hệ thống', name_en: 'System Administrator', description: 'Tài khoản, kỹ thuật, cấu hình. Không đọc hồ sơ mật, không phê duyệt, không xem tài chính',
    permissions: {
      'user.read': 'all', 'user.manage': 'all', 'role.manage': 'all', 'master.read': 'all', 'master.manage': 'all', 'notification.manage': 'all',
      'nav.configure': 'all', 'org.manage': 'all',
      'config.read': 'all', 'config.design': 'all',
    },
  },
  {
    code: 'COMMITTEE', name_vi: 'Thành viên HĐQLMS', name_en: 'Procurement Committee Member', description: 'Phê duyệt TTMS cấp Hội đồng Quản lý Mua sắm',
    permissions: {
      'dashboard.read': 'all', 'pr.read': 'all', 'pr.view_financial': 'all', 'pr.read_confidential': 'all',
      'pr.approve': 'all', 'master.read': 'all', 'user.read': 'all',
      'plan.read': 'all', 'ttms.read': 'all', 'ttms.committee': 'all', 'vendor.read': 'all', 'contract.read': 'all', 'contract.view_value': 'all',
    },
  },
  {
    code: 'COMMITTEE_VICE_CHAIR', name_vi: 'Phó Chủ tịch HĐQLMS', name_en: 'Procurement Committee Vice Chairman', description: 'Phê duyệt TTMS cấp HĐQLMS',
    permissions: {
      'dashboard.read': 'all', 'pr.read': 'all', 'pr.approve': 'all', 'pr.view_financial': 'all', 'pr.read_confidential': 'all', 'master.read': 'all', 'user.read': 'all',
      'plan.read': 'all', 'ttms.read': 'all', 'ttms.committee': 'all', 'vendor.read': 'all', 'contract.read': 'all', 'contract.view_value': 'all',
    },
  },
  {
    code: 'COMMITTEE_CHAIR', name_vi: 'Chủ tịch HĐQLMS', name_en: 'Procurement Committee Chairman', description: 'Phê duyệt cuối cùng TTMS cấp HĐQLMS',
    permissions: {
      'dashboard.read': 'all', 'pr.read': 'all', 'pr.approve': 'all', 'pr.view_financial': 'all', 'pr.read_confidential': 'all', 'master.read': 'all', 'user.read': 'all',
      'plan.read': 'all', 'ttms.read': 'all', 'ttms.committee': 'all', 'vendor.read': 'all', 'contract.read': 'all', 'contract.view_value': 'all',
    },
  },
  {
    code: 'FINANCE', name_vi: 'Tài chính / Kế toán', name_en: 'Finance / Accounting', description: 'Xem ngân sách, giá trị, xác nhận thanh toán',
    permissions: {
      'delivery.read': 'all',
      'dashboard.read': 'all', 'pr.read': 'all', 'pr.view_financial': 'all', 'master.read': 'all', 'user.read': 'all',
      'plan.read': 'all', 'vendor.read': 'all', 'contract.read': 'all', 'contract.view_value': 'all', 'payment.read': 'all', 'payment.confirm': 'all',
      'report.export': 'all',
    },
  },
  {
    code: 'AUDITOR', name_vi: 'Kiểm toán', name_en: 'Auditor', description: 'Chỉ đọc, kiểm tra audit trail',
    permissions: {
      'delivery.read': 'all',
      'dashboard.read': 'all', 'pr.read': 'all', 'pr.view_financial': 'all', 'pr.read_confidential': 'all',
      'task.read': 'all', 'user.read': 'all', 'master.read': 'all', 'audit.read': 'all', 'config.read': 'all',
      'plan.read': 'all', 'ttms.read': 'all', 'rfq.read': 'all', 'vendor.read': 'all', 'contract.read': 'all', 'contract.view_value': 'all', 'payment.read': 'all',
      'kpi.read': 'all',
      'report.export': 'all',
    },
  },
  {
    code: 'REQUESTOR', name_vi: 'Đơn vị yêu cầu', name_en: 'Requestor', description: 'Tạo & theo dõi PR, đề xuất kế hoạch của đơn vị mình',
    permissions: {
      'dashboard.read': 'own', 'pr.read': 'own', 'pr.create': 'own', 'pr.update': 'own', 'pr.delete': 'own',
      'pr.view_financial': 'own', 'master.read': 'all', 'user.read': 'all',
      'plan.read': 'department', 'plan.create': 'own', 'plan.update': 'own',
    },
  },
  {
    code: 'GUEST', name_vi: 'Khách', name_en: 'Guest', description: 'Chỉ xem dữ liệu được cấp quyền',
    permissions: { 'pr.read': 'granted', 'task.read': 'granted', 'master.read': 'all' },
  },
  // Vai trò tuỳ chỉnh (không thuộc 15 vai trò mặc định) - giữ để tương thích
  {
    code: 'UNIT_HEAD', name_vi: 'Trưởng đơn vị yêu cầu', name_en: 'Requesting Unit Head',
    description: 'Xem và xác nhận / trả lại kế hoạch mua sắm của đơn vị mình trước khi gửi Phòng Mua sắm; theo dõi PR của đơn vị',
    permissions: {
      'dashboard.read': 'own', 'pr.read': 'department', 'pr.create': 'own', 'pr.update': 'own', 'pr.view_financial': 'department',
      'master.read': 'all', 'user.read': 'all',
      'plan.read': 'department', 'plan.create': 'own', 'plan.update': 'department', 'plan.unit_confirm': 'department',
    },
  },
  {
    code: 'LEGAL', name_vi: 'Pháp chế', name_en: 'Legal', description: 'Xem hồ sơ phục vụ rà soát pháp lý (không xem tài chính)',
    permissions: { 'pr.read': 'all', 'master.read': 'all', 'user.read': 'all', 'contract.read': 'all', 'vendor.read': 'all' },
  },
  {
    code: 'BUSINESS_ADMIN', name_vi: 'Quản trị cấu hình nghiệp vụ', name_en: 'Business Configuration Administrator',
    description: 'Soạn cấu hình Low-code (trường động, quy trình, tự động hoá) trong Administration Studio. Không đọc hồ sơ, không phê duyệt cấu hình của mình',
    permissions: { 'config.read': 'all', 'config.design': 'all', 'master.read': 'all', 'user.read': 'all' },
  },
  {
    code: 'CONTRACT_OWNER', name_vi: 'Chủ sở hữu hợp đồng', name_en: 'Contract Owner', description: 'Theo dõi hợp đồng được giao',
    permissions: {
      'pr.read': 'granted', 'pr.view_financial': 'granted', 'master.read': 'all', 'user.read': 'all',
      'contract.read': 'own', 'contract.view_value': 'own', 'payment.read': 'own',
    },
  },
];

// Gói mua sắm (Menu 06, MN-5a). ADMIN, LEGAL không có (gói mang số liệu tài chính tổng hợp).
const PACKAGE_ROLE_GRANTS: Record<string, Record<string, Scope>> = {
  MANAGER: { 'package.read': 'all', 'package.manage': 'all' },
  PROC_ADMIN: { 'package.read': 'all', 'package.manage': 'all' },
  TEAM_LEAD: { 'package.read': 'all', 'package.manage': 'own' },
  PURCHASER: { 'package.read': 'own', 'package.manage': 'own' },
  REPORT_ADMIN: { 'package.read': 'all' },
  PAYMENT_ADMIN: { 'package.read': 'all' },
  FINANCE: { 'package.read': 'all' },
  AUDITOR: { 'package.read': 'all' },
  UNIT_HEAD: { 'package.read': 'department' },
  REQUESTOR: { 'package.read': 'department' },
};
for (const [role, grants] of Object.entries(PACKAGE_ROLE_GRANTS)) {
  const r = ROLES.find((x) => x.code === role);
  if (r) Object.assign(r.permissions, grants);
}

for (const [role, grants] of Object.entries(AI_ROLE_GRANTS)) {
  const r = ROLES.find((x) => x.code === role);
  if (r) Object.assign(r.permissions, grants);
}

// Giám đốc và Siêu quản trị có toàn bộ quyền ở phạm vi ALL (theo yêu cầu của Calvin 27/11/2026).
// Mọi thao tác vẫn ghi audit (audit_logs không sửa / xoá được) và maker-checker vẫn chặn tự duyệt.
const ALL_PERMISSIONS: Record<string, Scope> = Object.fromEntries(PERMISSIONS.map((p) => [p.code, 'all' as Scope]));
ROLES.find((r) => r.code === 'DIRECTOR')!.permissions = { ...ALL_PERMISSIONS };
ROLES.unshift({
  code: 'SUPER_ADMIN', name_vi: 'Siêu quản trị', name_en: 'Super Administrator',
  description: 'Toàn quyền trừ xem hồ sơ mật: hồ sơ mật chỉ truy cập kiểu break-glass (nhập lý do, có thời hạn, ghi audit, báo Auditor). Bắt buộc MFA (D-22). Mọi thao tác đều được ghi audit; nên giao cho rất ít người',
  permissions: Object.fromEntries(Object.entries(ALL_PERMISSIONS).filter(([code]) => code !== 'pr.read_confidential')),
});

/** 15 vai trò mặc định theo yêu cầu nghiệp vụ (mục 11). */
export const DEFAULT_ROLE_CODES = [
  'DIRECTOR', 'MANAGER', 'TEAM_LEAD', 'PURCHASER', 'PROC_ADMIN', 'REPORT_ADMIN', 'PAYMENT_ADMIN', 'ADMIN',
  'COMMITTEE', 'COMMITTEE_VICE_CHAIR', 'COMMITTEE_CHAIR', 'FINANCE', 'AUDITOR', 'REQUESTOR', 'GUEST',
];

/**
 * Segregation of Duties: các cặp vai trò không được cùng gán cho 1 người.
 */
export const SOD_CONFLICTS: [string, string][] = [
  ['ADMIN', 'DIRECTOR'], ['ADMIN', 'MANAGER'], ['ADMIN', 'COMMITTEE'], ['ADMIN', 'AUDITOR'],
  ['AUDITOR', 'PURCHASER'], ['AUDITOR', 'MANAGER'], ['AUDITOR', 'TEAM_LEAD'], ['AUDITOR', 'DIRECTOR'],
  ['PURCHASER', 'COMMITTEE'], ['REQUESTOR', 'COMMITTEE'],
  ['ADMIN', 'COMMITTEE_VICE_CHAIR'], ['ADMIN', 'COMMITTEE_CHAIR'], ['ADMIN', 'PAYMENT_ADMIN'], ['ADMIN', 'FINANCE'],
  ['AUDITOR', 'PAYMENT_ADMIN'], ['AUDITOR', 'COMMITTEE_VICE_CHAIR'], ['AUDITOR', 'COMMITTEE_CHAIR'],
  ['PURCHASER', 'COMMITTEE_VICE_CHAIR'], ['PURCHASER', 'COMMITTEE_CHAIR'], ['PURCHASER', 'PAYMENT_ADMIN'],
  ['SUPER_ADMIN', 'AUDITOR'],
  ['BUSINESS_ADMIN', 'AUDITOR'],
  ['COMMITTEE', 'COMMITTEE_VICE_CHAIR'], ['COMMITTEE', 'COMMITTEE_CHAIR'], ['COMMITTEE_VICE_CHAIR', 'COMMITTEE_CHAIR'],
];

export function findSodConflicts(roleCodes: string[]): [string, string][] {
  const set = new Set(roleCodes);
  return SOD_CONFLICTS.filter(([a, b]) => set.has(a) && set.has(b));
}
