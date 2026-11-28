/**
 * Quyền của module AI Copilot. Khai báo riêng để giảm xung đột với luồng phát triển lõi;
 * catalog.ts gộp vào PERMISSIONS / ROLES (nguồn sự thật cho seed và Permission Matrix).
 *
 * Nguyên tắc: quyền AI KHÔNG mở rộng quyền dữ liệu. `ai.use` chỉ cho phép hỏi; mỗi công cụ (tool) AI
 * vẫn kiểm tra quyền nghiệp vụ gốc (pr.read, dashboard.read, contract.view_value...) của chính người hỏi.
 */
import type { PermissionDef, Scope } from '../../core/rbac/catalog.js';

export const AI_PERMISSIONS: PermissionDef[] = [
  { code: 'ai.use', module: 'ai', action: 'use', description: 'Dùng AI Copilot (hỏi đáp, hướng dẫn, tra cứu trong phạm vi quyền dữ liệu của chính mình)' },
  { code: 'ai.admin', module: 'ai', action: 'admin', description: 'Cấu hình AI: bật/tắt, tính năng, provider, model, quota, ngân sách, lưu trữ, mẫu prompt (không xem nội dung hội thoại)' },
  { code: 'ai.monitor', module: 'ai', action: 'monitor', description: 'Xem giám sát AI: số lượt, token, chi phí, lỗi, vi phạm bảo mật (metadata, không có nội dung hội thoại)' },
  { code: 'ai.kb_manage', module: 'ai', action: 'kb_manage', description: 'Soạn / xuất bản Knowledge Base của AI (người xuất bản khác người soạn phiên bản)' },
];

/** Cấp mặc định theo vai trò. DIRECTOR / SUPER_ADMIN nhận toàn bộ qua ALL_PERMISSIONS trong catalog.ts. */
export const AI_ROLE_GRANTS: Record<string, Record<string, Scope>> = {
  MANAGER: { 'ai.use': 'all', 'ai.monitor': 'all', 'ai.kb_manage': 'all' },
  TEAM_LEAD: { 'ai.use': 'all' },
  PURCHASER: { 'ai.use': 'all' },
  PROC_ADMIN: { 'ai.use': 'all', 'ai.kb_manage': 'all' },
  REPORT_ADMIN: { 'ai.use': 'all' },
  PAYMENT_ADMIN: { 'ai.use': 'all' },
  ADMIN: { 'ai.use': 'all', 'ai.admin': 'all', 'ai.monitor': 'all' },
  COMMITTEE: { 'ai.use': 'all' },
  COMMITTEE_VICE_CHAIR: { 'ai.use': 'all' },
  COMMITTEE_CHAIR: { 'ai.use': 'all' },
  FINANCE: { 'ai.use': 'all' },
  AUDITOR: { 'ai.use': 'all', 'ai.monitor': 'all' },
  REQUESTOR: { 'ai.use': 'all' },
  GUEST: { 'ai.use': 'all' },
  UNIT_HEAD: { 'ai.use': 'all' },
  LEGAL: { 'ai.use': 'all' },
  CONTRACT_OWNER: { 'ai.use': 'all' },
};
