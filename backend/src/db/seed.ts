/**
 * Seed dữ liệu:
 *  - seedReference: dữ liệu tham chiếu bắt buộc (quyền, vai trò, Approval Matrix, tiền tệ, danh mục, ngày lễ).
 *  - seedDemo: DỮ LIỆU GIẢ LẬP để demo/kiểm thử (người dùng, PR, task). KHÔNG chạy trên môi trường thật.
 * Mật khẩu lấy từ biến môi trường, không hard-code.
 */
import type pg from 'pg';
import { seedNotifications } from './seed-notifications.js';
import { seedKpi } from './seed-kpi.js';
import { seedDashboards } from './seed-dashboards.js';
import { seedAi, seedAiEval } from './seed-ai.js';
import { writeAudit } from '../core/audit.js';
import { hashPassword } from '../core/password.js';
import { PERMISSIONS, ROLES } from '../core/rbac/catalog.js';
import { STAGE_PROGRESS, type PrStatus } from '../modules/pr/workflow.js';

type C = pg.PoolClient;

export async function seedReference(c: C): Promise<void> {
  // Quyền mới xuất hiện ở phiên bản này (chưa có trong DB) sẽ được cấp mặc định cho các vai trò đã tồn tại;
  // quyền cũ giữ nguyên cấu hình Admin đã chỉnh (nâng cấp không mất cấu hình).
  const existingPerms = new Set((await c.query<{ code: string }>('SELECT code FROM permissions')).rows.map((r) => r.code));
  const firstRun = existingPerms.size === 0;
  for (const p of PERMISSIONS) {
    await c.query(
      `INSERT INTO permissions (code, module, action, description) VALUES ($1,$2,$3,$4)
       ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, action = EXCLUDED.action, description = EXCLUDED.description`,
      [p.code, p.module, p.action, p.description]);
  }
  for (const r of ROLES) {
    const row = await c.query(
      `INSERT INTO roles (code, name_vi, name_en, description, is_system) VALUES ($1,$2,$3,$4,true)
       ON CONFLICT (code) DO UPDATE SET name_vi = EXCLUDED.name_vi, name_en = EXCLUDED.name_en, description = EXCLUDED.description
       RETURNING id`, [r.code, r.name_vi, r.name_en, r.description]);
    const exists = await c.query('SELECT 1 FROM role_permissions WHERE role_id = $1 LIMIT 1', [row.rows[0].id]);
    for (const [perm, scope] of Object.entries(r.permissions)) {
      // Vai trò mới / lần đầu: cấp toàn bộ. Vai trò đã có: chỉ cấp quyền mới thêm ở phiên bản này.
      if (exists.rowCount && !firstRun && existingPerms.has(perm)) continue;
      await c.query('INSERT INTO role_permissions (role_id, permission_code, scope) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [row.rows[0].id, perm, scope]);
    }
  }

  // Tỷ giá GIẢ LẬP - cần cập nhật từ nguồn tỷ giá chính thức của ngân hàng.
  const currencies: [string, string, number, string, boolean][] = [
    ['VND', 'Việt Nam Đồng', 0, '1', true], ['USD', 'US Dollar', 2, '26300', false], ['EUR', 'Euro', 2, '30500', false],
    ['JPY', 'Japanese Yen', 0, '172', false], ['SGD', 'Singapore Dollar', 2, '20300', false],
  ];
  for (const [code, name, dec, rate, base] of currencies) {
    await c.query(`INSERT INTO currencies (code, name, decimals, rate_to_vnd, is_base) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING`,
      [code, name, dec, rate, base]);
  }

  const am = await c.query('SELECT 1 FROM approval_matrix LIMIT 1');
  if (!am.rowCount) {
    // Approval Matrix mặc định: 9 dải giá trị theo yêu cầu của Calvin (28/11/2026), mỗi dải "≤ ngưỡng" (đúng bằng ngưỡng thuộc dải thấp):
    // ≤50tr, ≤100tr, ≤200tr, ≤300tr, ≤500tr, ≤1 tỷ, ≤1,5 tỷ, ≤2 tỷ, >2 tỷ.
    // Số cấp duyệt mỗi dải và chức danh từng cấp là GIẢ LẬP (Calvin chưa nêu), chỉnh qua màn hình cấu hình (Maker-Checker).
    // Tên cấp mặc định "Approver 1..5" theo yêu cầu Calvin (28/11), gắn tạm với 5 vai trò sẵn có; đổi tên / vai trò / người chỉ định qua màn hình cấu hình.
    const LEVELS: [string, string][] = [
      ['MANAGER', 'Approver 1'], ['DIRECTOR', 'Approver 2'], ['COMMITTEE', 'Approver 3'],
      ['COMMITTEE_VICE_CHAIR', 'Approver 4'], ['COMMITTEE_CHAIR', 'Approver 5'],
    ];
    const M = 1_000_000;
    const bands: [number, number | null, number][] = [
      [0, 50 * M, 1], [50 * M, 100 * M, 1], [100 * M, 200 * M, 2], [200 * M, 300 * M, 2], [300 * M, 500 * M, 2],
      [500 * M, 1_000 * M, 2], [1_000 * M, 1_500 * M, 3], [1_500 * M, 2_000 * M, 4], [2_000 * M, null, 5],
    ];
    for (const [min, max, levels] of bands) {
      for (let i = 0; i < levels; i++) {
        await c.query('INSERT INTO approval_matrix (pr_type, min_amount_vnd, max_amount_vnd, step_no, required_role_code, level_name) VALUES (NULL,$1,$2,$3,$4,$5)',
          [min, max, i + 1, LEVELS[i][0], LEVELS[i][1]]);
      }
    }
  }

  const departments: [string, string, string][] = [
    ['PROC', 'Phòng Mua sắm', 'Procurement Department'], ['IT', 'Khối Công nghệ Thông tin', 'Information Technology Division'],
    ['OPS', 'Khối Vận hành', 'Operations Division'], ['ADM', 'Phòng Hành chính Quản trị', 'Administration Department'],
    ['FIN', 'Khối Tài chính Kế toán', 'Finance & Accounting Division'], ['LEG', 'Ban Pháp chế', 'Legal Department'],
    ['MKT', 'Khối Marketing', 'Marketing Division'], ['BDA', 'Ban Quản lý Dự án (BDA)', 'Project Management Board (BDA)'],
  ];
  for (const [code, vi, en] of departments) {
    await c.query('INSERT INTO departments (code, name_vi, name_en) VALUES ($1,$2,$3) ON CONFLICT (code) DO NOTHING', [code, vi, en]);
  }

  const categories: [string, string, string][] = [
    ['IT-HW', 'Phần cứng CNTT', 'IT Hardware'], ['IT-SW', 'Bản quyền phần mềm', 'Software Licenses'],
    ['IT-SVC', 'Dịch vụ CNTT', 'IT Services'], ['SEC', 'An ninh - Bảo vệ', 'Security Services'],
    ['FAC', 'Xây dựng - Sửa chữa', 'Construction & Renovation'], ['OFF', 'Văn phòng phẩm', 'Office Supplies'],
    ['MKT', 'Marketing - Truyền thông', 'Marketing & Communications'], ['CON', 'Tư vấn', 'Consulting'],
    ['FUR', 'Nội thất - Thiết bị', 'Furniture & Equipment'], ['TEL', 'Viễn thông', 'Telecommunications'],
  ];
  for (const [code, vi, en] of categories) {
    await c.query('INSERT INTO categories (code, name_vi, name_en) VALUES ($1,$2,$3) ON CONFLICT (code) DO NOTHING', [code, vi, en]);
  }

  // Ngày lễ GIẢ LẬP - cần Phòng Nhân sự xác nhận lịch nghỉ chính thức từng năm.
  const holidays: [string, string, string][] = [
    ['2026-01-01', 'Tết Dương lịch', "New Year's Day"],
    ['2026-02-16', 'Tết Nguyên đán', 'Lunar New Year'], ['2026-02-17', 'Tết Nguyên đán', 'Lunar New Year'],
    ['2026-02-18', 'Tết Nguyên đán', 'Lunar New Year'], ['2026-02-19', 'Tết Nguyên đán', 'Lunar New Year'],
    ['2026-02-20', 'Tết Nguyên đán', 'Lunar New Year'], ['2026-04-27', 'Giỗ Tổ Hùng Vương (nghỉ bù)', 'Hung Kings Commemoration (in lieu)'],
    ['2026-04-30', 'Ngày Giải phóng miền Nam', 'Reunification Day'], ['2026-05-01', 'Quốc tế Lao động', 'Labour Day'],
    ['2026-09-01', 'Quốc khánh', 'National Day'], ['2026-09-02', 'Quốc khánh', 'National Day'],
    ['2027-01-01', 'Tết Dương lịch', "New Year's Day"],
  ];
  for (const [d, vi, en] of holidays) {
    await c.query('INSERT INTO holidays (holiday_date, name_vi, name_en) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [d, vi, en]);
  }
  await seedReferenceV2(c);
  await seedAi(c);
  await seedAiEval(c);
}

/** v0.2: Purchase Type, cơ cấu tổ chức, ngành hàng con, quy tắc phê duyệt TTMS, cấu hình HĐQLMS (GIẢ LẬP - cần Vietbank xác nhận). */
export async function seedReferenceV2(c: C): Promise<void> {
  const types: [string, string, string, number][] = [
    ['NEW', 'Mua mới', 'New purchase', 1], ['RENEWAL', 'Tái ký', 'Renewal', 2], ['EXTENSION', 'Gia hạn', 'Extension', 3],
    ['ADDITIONAL', 'Mua bổ sung', 'Additional purchase', 4], ['REPLACEMENT', 'Thay thế', 'Replacement', 5],
    ['PROJECT', 'Dự án', 'Project', 6], ['EMERGENCY', 'Khẩn cấp', 'Emergency', 7],
  ];
  for (const [code, vi, en, order] of types) {
    await c.query('INSERT INTO purchase_types (code, name_vi, name_en, sort_order) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO NOTHING', [code, vi, en, order]);
  }
  // Loại gói mua sắm mặc định (Admin tuỳ chỉnh được; không ghi đè khi nâng cấp)
  const pkgs: [string, string, string, string, number][] = [
    ['GOODS_ITEMIZED', 'Gói mua sắm Hàng hoá có đơn giá (PC, nội thất, quà tặng, lịch...)', 'Procurement package: itemised goods with unit price', 'ITEMIZED', 1],
    ['INFRA_PACKAGE', 'Gói mua sắm Thiết bị hạ tầng', 'Procurement package: infrastructure equipment', 'LUMP_SUM', 2],
    ['CONSULTING_PACKAGE', 'Gói mua sắm Tư vấn', 'Procurement package: consulting', 'LUMP_SUM', 3],
    ['SERVICE_PACKAGE', 'Gói mua sắm Dịch vụ', 'Procurement package: services', 'LUMP_SUM', 4],
    ['PROJECT_PACKAGE', 'Gói mua sắm Dự án', 'Procurement package: project', 'MIXED', 5],
    ['EVENT_PACKAGE', 'Gói mua sắm Sự kiện', 'Procurement package: event', 'MIXED', 6],
    ['SOLUTION_PACKAGE', 'Gói mua sắm Giải pháp', 'Procurement package: solution', 'MIXED', 7],
    ['CONSTRUCTION_PACKAGE', 'Gói mua sắm Xây dựng', 'Procurement package: construction', 'MIXED', 8],
    ['RENOVATION_PACKAGE', 'Gói mua sắm Cải tạo, sửa chữa', 'Procurement package: renovation and repair', 'MIXED', 9],
    ['OPENING_PACKAGE', 'Gói mua sắm Khai trương', 'Procurement package: opening', 'MIXED', 10],
  ];

  for (const [code, vi, en, mode, order] of pkgs) {
    await c.query('INSERT INTO package_types (code, name_vi, name_en, pricing_mode, sort_order) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING', [code, vi, en, mode, order]);
  }
  // Loại đơn vị (chỉ áp dụng lần đầu, không ghi đè cấu hình Admin đã chỉnh)
  const unitTypes: [string, string, number][] = [
    ['IT', 'DIVISION', 10], ['OPS', 'DIVISION', 20], ['FIN', 'DIVISION', 30], ['MKT', 'DIVISION', 40],
    ['PROC', 'DEPARTMENT', 50], ['ADM', 'DEPARTMENT', 60], ['LEG', 'BOARD', 70], ['BDA', 'BOARD', 80],
  ];
  for (const [code, type, order] of unitTypes) {
    await c.query(`UPDATE departments SET unit_type = $2, sort_order = $3 WHERE code = $1 AND sort_order = 0`, [code, type, order]);
  }
  // Ngành hàng con (cây Category / Subcategory)
  const subs: [string, string, string, string][] = [
    ['IT-HW-SRV', 'IT-HW', 'Máy chủ - Lưu trữ', 'Servers & Storage'], ['IT-HW-NET', 'IT-HW', 'Thiết bị mạng - Bảo mật', 'Network & Security Devices'],
    ['IT-HW-EUC', 'IT-HW', 'Thiết bị người dùng cuối', 'End-user Devices'], ['IT-SW-LIC', 'IT-SW', 'Bản quyền thuê bao', 'Subscription Licenses'],
    ['IT-SVC-MNT', 'IT-SVC', 'Bảo trì - Hỗ trợ kỹ thuật', 'Maintenance & Support'],
  ];
  for (const [code, parent, vi, en] of subs) {
    await c.query(`INSERT INTO categories (code, name_vi, name_en, parent_id) SELECT $1,$2,$3,id FROM categories WHERE code = $4 ON CONFLICT (code) DO NOTHING`, [code, vi, en, parent]);
  }
  // Quy tắc phê duyệt TTMS nội bộ GIẢ LẬP: < 500 triệu: Trưởng nhóm -> Trưởng phòng; >= 500 triệu: + Giám đốc.
  const hasRules = await c.query(`SELECT 1 FROM approval_rules WHERE stage = 'INTERNAL' LIMIT 1`);
  if (!hasRules.rowCount) {
    const rules: [number, number | null, number, string][] = [
      [0, 500_000_000, 1, 'TEAM_LEAD'], [0, 500_000_000, 2, 'MANAGER'],
      [500_000_000, null, 1, 'TEAM_LEAD'], [500_000_000, null, 2, 'MANAGER'], [500_000_000, null, 3, 'DIRECTOR'],
    ];
    for (const [min, max, step, role] of rules) {
      await c.query(`INSERT INTO approval_rules (stage, min_amount_vnd, max_amount_vnd, step_no, required_role_code) VALUES ('INTERNAL',$1,$2,$3,$4)`, [min, max, step, role]);
    }
  }
  const settings: [string, unknown, string][] = [
    ['committee.threshold_vnd', '1000000000', 'TTMS từ giá trị này (VND, gồm VAT) phải trình HĐQLMS - GIẢ LẬP, cần Vietbank xác nhận'],
    ['committee.members_mode', 'parallel', 'parallel: 3 thành viên duyệt song song; sequential: lần lượt'],
    ['ttms.require_final_document', true, 'Bắt buộc có bản TTMS PDF đã duyệt / bản ký trước khi phê duyệt cuối'],
    ['payment.require_acceptance', true, 'Bắt buộc có biên bản nghiệm thu đã chấp nhận cho mốc trước khi yêu cầu thanh toán đợt (PARTIAL / FINAL / RETENTION)'],
    ['break_glass.minutes', 30, 'Thời hạn (phút) của mỗi lần SUPER_ADMIN truy cập hồ sơ mật kiểu break-glass (D-22)'],
    ['intake.require_acceptance', true, 'Bắt buộc có quyết định Chấp nhận / Chấp nhận có điều kiện trước khi PR rời bước Đã nộp'],
    ['calendar.working_days', [1, 2, 3, 4, 5], 'Ngày làm việc trong tuần (0 = Chủ nhật ... 6 = Thứ bảy) dùng tính SLA'],
    ['plan.unit_review_required', true, 'Kế hoạch do đơn vị lập phải được Trưởng đơn vị xác nhận trước khi gửi Phòng Mua sắm'],
    ['plan.require_catalogue', false, 'true: dòng kế hoạch thường phải chọn hàng hoá chuẩn trong hạng mục năm (trừ dòng theo dự án / bổ sung)'],
    ['sla.at_risk_ratio', 0.8, 'Mốc chuyển sang "Có nguy cơ trễ" khi đã dùng tỷ lệ này của số ngày mục tiêu'],
  ];
  for (const [key, value, desc] of settings) {
    await c.query(`INSERT INTO system_settings (key, value, description) VALUES ($1, $2::jsonb, $3) ON CONFLICT (key) DO NOTHING`, [key, JSON.stringify(value), desc]);
  }
  await seedSlaAndChecklist(c);
  await seedNotifications(c);
  await seedKpi(c);
  await seedDashboards(c);
}

/** SLA 15 mốc + số ngày mục tiêu mặc định + mẫu checklist hồ sơ đầu vào. Toàn bộ là GIẢ LẬP, cần Vietbank xác nhận. */
export const SLA_MILESTONES: [string, string, string, boolean, number, number][] = [
  // code, tên VI, tên EN, chỉ khi trình HĐQLMS, ngày mục tiêu chung, ngày mục tiêu loại Khẩn cấp
  ['INTAKE', 'Tiếp nhận & kiểm tra hồ sơ', 'Intake & document check', false, 2, 1],
  ['REQUIREMENT_CLARIFY', 'Làm rõ yêu cầu', 'Requirement clarification', false, 3, 1],
  ['SOURCING', 'Tìm kiếm nguồn cung', 'Sourcing', false, 5, 2],
  ['RFQ', 'Phát hành RFQ/RFP', 'RFQ/RFP issuance', false, 5, 2],
  ['QUOTATION', 'Nhận báo giá / hồ sơ chào', 'Quotation receipt', false, 7, 3],
  ['EVALUATION', 'Đánh giá', 'Evaluation', false, 5, 2],
  ['NEGOTIATION', 'Đàm phán', 'Negotiation', false, 5, 2],
  ['TTMS_PREP', 'Lập Tờ trình mua sắm', 'TTMS preparation', false, 3, 1],
  ['INTERNAL_APPROVAL', 'Phê duyệt nội bộ', 'Internal approval', false, 5, 2],
  ['COMMITTEE_APPROVAL', 'Phê duyệt HĐQLMS', 'Procurement Committee approval', true, 7, 3],
  ['CONTRACT_DRAFTING', 'Soạn thảo hợp đồng', 'Contract drafting', false, 5, 2],
  ['CONTRACT_SIGNING', 'Ký hợp đồng / PO', 'Contract / PO signing', false, 5, 2],
  ['DELIVERY', 'Giao hàng / triển khai', 'Delivery / implementation', false, 30, 15],
  ['ACCEPTANCE', 'Nghiệm thu', 'Acceptance', false, 5, 3],
  ['CLOSURE', 'Thanh toán & đóng hồ sơ', 'Payment & closure', false, 3, 2],
];

export async function seedSlaAndChecklist(c: C): Promise<void> {
  for (const [i, [code, vi, en, committeeOnly]] of SLA_MILESTONES.entries()) {
    await c.query(`INSERT INTO sla_milestones (code, seq, name_vi, name_en, committee_only) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING`,
      [code, i + 1, vi, en, committeeOnly]);
  }
  const hasRules = await c.query('SELECT 1 FROM sla_rules LIMIT 1');
  if (!hasRules.rowCount) {
    for (const [code, , , , days, emergencyDays] of SLA_MILESTONES) {
      await c.query(`INSERT INTO sla_rules (purchase_type, priority, milestone_code, target_days) VALUES (NULL, NULL, $1, $2)`, [code, days]);
      await c.query(`INSERT INTO sla_rules (purchase_type, priority, milestone_code, target_days) VALUES ('EMERGENCY', NULL, $1, $2)`, [code, emergencyDays]);
    }
  }
  const hasTpl = await c.query('SELECT 1 FROM checklist_templates LIMIT 1');
  if (hasTpl.rowCount) return;
  type Item = [string, string, 'MANDATORY' | 'OPTIONAL' | 'CONDITIONAL', string | null];
  const tpl = async (code: string, vi: string, en: string, opts: { type?: string; categoryCode?: string; min?: number }, items: Item[]) => {
    const t = await c.query(
      `INSERT INTO checklist_templates (code, name_vi, name_en, purchase_type, category_id, min_amount_vnd)
       VALUES ($1,$2,$3,$4,(SELECT id FROM categories WHERE code = $5),$6) RETURNING id`,
      [code, vi, en, opts.type ?? null, opts.categoryCode ?? null, opts.min ?? 0]);
    for (const [i, [nvi, nen, req, cond]] of items.entries()) {
      await c.query(`INSERT INTO checklist_template_items (template_id, sort_order, name_vi, name_en, requirement, condition_note) VALUES ($1,$2,$3,$4,$5,$6)`,
        [t.rows[0].id, (i + 1) * 10, nvi, nen, req, cond]);
    }
  };
  await tpl('GENERAL', 'Hồ sơ chung', 'General documents', {}, [
    ['Tờ trình nhu cầu (TTNS) đã được phê duyệt', 'Approved needs statement (TTNS)', 'MANDATORY', null],
    ['Mô tả yêu cầu / đặc tả kỹ thuật', 'Requirement description / technical specification', 'MANDATORY', null],
    ['Dự toán / ngân sách ước tính', 'Cost estimate / budget', 'MANDATORY', null],
    ['Báo giá tham khảo', 'Reference quotation', 'CONDITIONAL', 'Bắt buộc khi nhu cầu không nằm trong kế hoạch ngân sách đã duyệt'],
    ['Danh sách nhà cung cấp đề xuất', 'Proposed vendor list', 'OPTIONAL', null],
  ]);
  for (const cat of ['IT-HW', 'IT-SW', 'IT-SVC']) {
    await tpl(`IT-${cat}`, `Hồ sơ CNTT (${cat})`, `IT documents (${cat})`, { categoryCode: cat }, [
      ['Ý kiến thẩm định kỹ thuật của Khối CNTT', 'IT technical assessment', 'MANDATORY', null],
      ['Đánh giá an toàn thông tin', 'Information security assessment', 'CONDITIONAL', 'Bắt buộc khi hệ thống kết nối mạng nội bộ hoặc xử lý dữ liệu khách hàng'],
    ]);
  }
  await tpl('HIGH-VALUE', 'Hồ sơ giá trị lớn (từ 1 tỷ)', 'High-value documents (from 1 billion)', { min: 1_000_000_000 }, [
    ['Phương án lựa chọn nhà cung cấp', 'Vendor selection plan', 'MANDATORY', null],
    ['Ý kiến Pháp chế', 'Legal opinion', 'CONDITIONAL', 'Bắt buộc khi dùng mẫu hợp đồng của nhà cung cấp'],
  ]);
  for (const type of ['RENEWAL', 'EXTENSION']) {
    await tpl(`TYPE-${type}`, `Hồ sơ ${type === 'RENEWAL' ? 'tái ký' : 'gia hạn'}`, `${type === 'RENEWAL' ? 'Renewal' : 'Extension'} documents`, { type }, [
      ['Hợp đồng hiện hữu', 'Existing contract', 'MANDATORY', null],
      ['Đánh giá nhà cung cấp hiện tại', 'Current vendor performance review', 'MANDATORY', null],
    ]);
  }
  await tpl('TYPE-EMERGENCY', 'Hồ sơ mua sắm khẩn cấp', 'Emergency purchase documents', { type: 'EMERGENCY' }, [
    ['Giải trình tính khẩn cấp được cấp có thẩm quyền xác nhận', 'Emergency justification confirmed by an authorised approver', 'MANDATORY', null],
  ]);
}

/** Tạo tài khoản Admin ban đầu (production) - bắt buộc đổi mật khẩu khi đăng nhập lần đầu. */
export async function seedInitialAdmin(c: C, password: string): Promise<void> {
  const exists = await c.query(`SELECT 1 FROM users WHERE lower(username) = 'admin' AND deleted_at IS NULL`);
  if (exists.rowCount) return;
  const dept = await c.query(`SELECT id FROM departments WHERE code = 'IT'`);
  const u = await c.query(
    `INSERT INTO users (username, email, full_name, title, password_hash, department_id, must_change_password)
     VALUES ('admin', 'admin@localhost', 'System Administrator', 'Quản trị hệ thống', $1, $2, true) RETURNING id`,
    [await hashPassword(password), dept.rows[0]?.id ?? null]);
  await c.query(`INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = 'ADMIN'`, [u.rows[0].id]);
}

// ---------------- DỮ LIỆU GIẢ LẬP ----------------
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

const addDays = (base: Date, days: number) => {
  const d = new Date(base); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
};

export const DEMO_USERS: { username: string; full_name: string; title: string; dept: string; team?: string; roles: string[] }[] = [
  { username: 'director', full_name: 'Nguyễn Văn An', title: 'Giám đốc Khối Mua sắm', dept: 'PROC', roles: ['DIRECTOR'] },
  { username: 'manager', full_name: 'Trần Thị Bình', title: 'Trưởng phòng Mua sắm', dept: 'PROC', roles: ['MANAGER'] },
  { username: 'lead.it', full_name: 'Lê Minh Cường', title: 'Trưởng nhóm Mua sắm CNTT', dept: 'PROC', team: 'PROC-IT', roles: ['TEAM_LEAD'] },
  { username: 'lead.gen', full_name: 'Phạm Thu Dung', title: 'Trưởng nhóm Mua sắm Tổng hợp', dept: 'PROC', team: 'PROC-GEN', roles: ['TEAM_LEAD'] },
  { username: 'buyer1', full_name: 'Hoàng Văn Em', title: 'Chuyên viên Mua sắm', dept: 'PROC', team: 'PROC-IT', roles: ['PURCHASER'] },
  { username: 'buyer2', full_name: 'Đỗ Thị Hoa', title: 'Chuyên viên Mua sắm', dept: 'PROC', team: 'PROC-IT', roles: ['PURCHASER'] },
  { username: 'buyer3', full_name: 'Vũ Quốc Huy', title: 'Chuyên viên Mua sắm', dept: 'PROC', team: 'PROC-GEN', roles: ['PURCHASER'] },
  { username: 'buyer4', full_name: 'Bùi Ngọc Lan', title: 'Chuyên viên Mua sắm', dept: 'PROC', team: 'PROC-GEN', roles: ['PURCHASER'] },
  { username: 'admin', full_name: 'Quản trị Hệ thống', title: 'Quản trị viên', dept: 'IT', roles: ['ADMIN'] },
  { username: 'auditor', full_name: 'Ngô Thanh Kiên', title: 'Kiểm toán viên nội bộ', dept: 'FIN', roles: ['AUDITOR'] },
  { username: 'committee', full_name: 'Đặng Hữu Long', title: 'Thành viên Hội đồng Mua sắm', dept: 'FIN', roles: ['COMMITTEE'] },
  { username: 'finance', full_name: 'Mai Thị Minh', title: 'Chuyên viên Tài chính', dept: 'FIN', roles: ['FINANCE'] },
  { username: 'legal', full_name: 'Phan Quang Nam', title: 'Chuyên viên Pháp chế', dept: 'LEG', roles: ['LEGAL'] },
  { username: 'requestor', full_name: 'Trịnh Văn Phúc', title: 'Chuyên viên Khối CNTT', dept: 'IT', roles: ['REQUESTOR'] },
  { username: 'contract.owner', full_name: 'Lý Thu Quỳnh', title: 'Chuyên viên Quản lý Hợp đồng', dept: 'ADM', roles: ['CONTRACT_OWNER'] },
  { username: 'guest', full_name: 'Khách Tham quan', title: 'Khách', dept: 'ADM', roles: ['GUEST'] },
  // v0.2: đủ 15 vai trò mặc định + 5 ghế HĐQLMS
  { username: 'proc.admin', full_name: 'Tạ Minh Sơn', title: 'Quản trị nghiệp vụ Mua sắm', dept: 'PROC', roles: ['PROC_ADMIN'] },
  { username: 'report.admin', full_name: 'Châu Ngọc Trâm', title: 'Quản trị báo cáo', dept: 'PROC', roles: ['REPORT_ADMIN'] },
  { username: 'payment.admin', full_name: 'Lâm Thị Uyên', title: 'Quản trị thanh toán', dept: 'PROC', roles: ['PAYMENT_ADMIN'] },
  { username: 'committee2', full_name: 'Hà Văn Vinh', title: 'Thành viên HĐQLMS', dept: 'OPS', roles: ['COMMITTEE'] },
  { username: 'committee3', full_name: 'Kiều Thị Xuân', title: 'Thành viên HĐQLMS', dept: 'IT', roles: ['COMMITTEE'] },
  { username: 'vice.chair', full_name: 'Quách Đình Yên', title: 'Phó Chủ tịch HĐQLMS', dept: 'FIN', roles: ['COMMITTEE_VICE_CHAIR'] },
  { username: 'chair', full_name: 'Tôn Thất Bảo', title: 'Chủ tịch HĐQLMS', dept: 'FIN', roles: ['COMMITTEE_CHAIR'] },
  { username: 'unit.head', full_name: 'Phan Quốc Đạt', title: 'Giám đốc Khối CNTT', dept: 'IT', roles: ['UNIT_HEAD'] },
];

const PR_TEMPLATES: { title: string; type: string; exp: string; cat: string; dept: string; amount: number; cur?: string; team: 'PROC-IT' | 'PROC-GEN' }[] = [
  { title: 'Mua sắm máy chủ nâng cấp Core Banking', type: 'it', exp: 'CAPEX', cat: 'IT-HW', dept: 'IT', amount: 8_500_000_000, team: 'PROC-IT' },
  { title: 'Gia hạn bản quyền Microsoft 365 năm 2027', type: 'it', exp: 'OPEX', cat: 'IT-SW', dept: 'IT', amount: 185_000, cur: 'USD', team: 'PROC-IT' },
  { title: 'Thiết bị mạng cho Data Center dự phòng (DR)', type: 'it', exp: 'CAPEX', cat: 'IT-HW', dept: 'IT', amount: 4_200_000_000, team: 'PROC-IT' },
  { title: 'Dịch vụ kiểm thử xâm nhập (Pentest) ứng dụng Mobile Banking', type: 'services', exp: 'OPEX', cat: 'IT-SVC', dept: 'IT', amount: 650_000_000, team: 'PROC-IT' },
  { title: 'Laptop cho nhân sự mới Quý 1/2027', type: 'goods', exp: 'CAPEX', cat: 'IT-HW', dept: 'ADM', amount: 1_150_000_000, team: 'PROC-IT' },
  { title: 'Bản quyền phần mềm diệt virus Endpoint', type: 'it', exp: 'OPEX', cat: 'IT-SW', dept: 'IT', amount: 920_000_000, team: 'PROC-IT' },
  { title: 'Dịch vụ bảo trì hệ thống ATM', type: 'services', exp: 'OPEX', cat: 'IT-SVC', dept: 'OPS', amount: 2_300_000_000, team: 'PROC-IT' },
  { title: 'Nâng cấp hệ thống SIEM/SOC', type: 'it', exp: 'CAPEX', cat: 'IT-SW', dept: 'IT', amount: 3_600_000_000, team: 'PROC-IT' },
  { title: 'Thiết bị lưu trữ SAN mở rộng', type: 'it', exp: 'CAPEX', cat: 'IT-HW', dept: 'IT', amount: 2_750_000_000, team: 'PROC-IT' },
  { title: 'Dịch vụ đường truyền leased line chi nhánh', type: 'services', exp: 'OPEX', cat: 'TEL', dept: 'IT', amount: 780_000_000, team: 'PROC-IT' },
  { title: 'Máy in đa năng cho Hội sở', type: 'goods', exp: 'CAPEX', cat: 'IT-HW', dept: 'ADM', amount: 95_000_000, team: 'PROC-IT' },
  { title: 'Phần mềm quản lý tài sản cố định', type: 'it', exp: 'CAPEX', cat: 'IT-SW', dept: 'FIN', amount: 480_000_000, team: 'PROC-IT' },
  { title: 'Sửa chữa, cải tạo Chi nhánh Quận 1', type: 'construction', exp: 'CAPEX', cat: 'FAC', dept: 'ADM', amount: 3_200_000_000, team: 'PROC-GEN' },
  { title: 'Dịch vụ bảo vệ Hội sở năm 2027', type: 'services', exp: 'OPEX', cat: 'SEC', dept: 'ADM', amount: 1_850_000_000, team: 'PROC-GEN' },
  { title: 'Văn phòng phẩm Quý 1/2027', type: 'goods', exp: 'OPEX', cat: 'OFF', dept: 'ADM', amount: 62_000_000, team: 'PROC-GEN' },
  { title: 'Chiến dịch truyền thông ra mắt thẻ tín dụng mới', type: 'services', exp: 'OPEX', cat: 'MKT', dept: 'MKT', amount: 2_400_000_000, team: 'PROC-GEN' },
  { title: 'Ấn phẩm, quà tặng khách hàng dịp Tết', type: 'goods', exp: 'OPEX', cat: 'MKT', dept: 'MKT', amount: 860_000_000, team: 'PROC-GEN' },
  { title: 'Tư vấn chuyển đổi chuẩn mực IFRS 9', type: 'services', exp: 'OPEX', cat: 'CON', dept: 'FIN', amount: 45_000, cur: 'USD', team: 'PROC-GEN' },
  { title: 'Nội thất phòng giao dịch Thủ Đức', type: 'goods', exp: 'CAPEX', cat: 'FUR', dept: 'ADM', amount: 740_000_000, team: 'PROC-GEN' },
  { title: 'Hệ thống camera giám sát chi nhánh miền Bắc', type: 'goods', exp: 'CAPEX', cat: 'SEC', dept: 'OPS', amount: 1_320_000_000, team: 'PROC-GEN' },
  { title: 'Dịch vụ vệ sinh công nghiệp Hội sở', type: 'services', exp: 'OPEX', cat: 'FAC', dept: 'ADM', amount: 420_000_000, team: 'PROC-GEN' },
  { title: 'Máy phát điện dự phòng chi nhánh Đà Nẵng', type: 'goods', exp: 'CAPEX', cat: 'FAC', dept: 'OPS', amount: 560_000_000, team: 'PROC-GEN' },
  { title: 'Tư vấn đánh giá ISO 27001', type: 'services', exp: 'OPEX', cat: 'CON', dept: 'IT', amount: 38_000, cur: 'EUR', team: 'PROC-IT' },
  { title: 'Dịch vụ tổng đài Contact Center (thuê ngoài)', type: 'services', exp: 'OPEX', cat: 'TEL', dept: 'OPS', amount: 1_480_000_000, team: 'PROC-IT' },
  { title: 'Thiết bị đếm tiền, soi tiền cho chi nhánh', type: 'goods', exp: 'CAPEX', cat: 'FUR', dept: 'OPS', amount: 890_000_000, team: 'PROC-GEN' },
  { title: 'Bản quyền Oracle Database (gia hạn)', type: 'it', exp: 'OPEX', cat: 'IT-SW', dept: 'IT', amount: 5_100_000_000, team: 'PROC-IT' },
  { title: 'Đồng phục giao dịch viên 2027', type: 'goods', exp: 'OPEX', cat: 'OFF', dept: 'ADM', amount: 1_050_000_000, team: 'PROC-GEN' },
  { title: 'Dịch vụ chuyển phát nhanh chứng từ', type: 'services', exp: 'OPEX', cat: 'OFF', dept: 'OPS', amount: 310_000_000, team: 'PROC-GEN' },
  { title: 'Tư vấn thiết kế ứng dụng Digital Banking', type: 'services', exp: 'CAPEX', cat: 'CON', dept: 'BDA', amount: 2_900_000_000, team: 'PROC-IT' },
  { title: 'Mua sắm thiết bị HSM (Hardware Security Module)', type: 'it', exp: 'CAPEX', cat: 'IT-HW', dept: 'IT', amount: 6_800_000_000, team: 'PROC-IT' },
];

const STATUS_PLAN: PrStatus[] = [
  'CONTRACTING', 'DELIVERY', 'APPROVAL', 'NEGOTIATION', 'CLOSED', 'QUOTATION', 'PAYMENT', 'EVALUATION', 'RFQ', 'SUBMITTED',
  'DRAFT', 'ACCEPTANCE', 'APPROVAL', 'RFQ', 'CLOSED', 'NEGOTIATION', 'ON_HOLD', 'QUOTATION', 'SUBMITTED', 'EVALUATION',
  'CLOSED', 'CANCELLED', 'APPROVAL', 'DELIVERY', 'RFQ', 'DRAFT', 'QUOTATION', 'CLOSED', 'EVALUATION', 'NEGOTIATION',
];

const TASK_TEMPLATES = [
  'Rà soát yêu cầu kỹ thuật với đơn vị đề nghị', 'Gửi RFQ cho tối thiểu 3 nhà cung cấp', 'Tổng hợp & so sánh báo giá',
  'Lập tờ trình mua sắm (TTMS)', 'Đàm phán giá & điều khoản bảo hành', 'Chuẩn bị hồ sơ trình Hội đồng',
  'Theo dõi giao hàng & lập biên bản nghiệm thu', 'Chuyển hồ sơ thanh toán cho Tài chính', 'Cập nhật Master Tracker tuần',
  'Kiểm tra hiệu lực báo giá', 'Xác minh pháp lý nhà cung cấp', 'Họp kick-off với BDA',
];

export async function seedDemo(c: C, password: string): Promise<{ users: number; prs: number; tasks: number }> {
  const already = await c.query(`SELECT 1 FROM users WHERE username = 'buyer1'`);
  if (already.rowCount) return { users: 0, prs: 0, tasks: 0 };
  const rand = rng(20261127);
  const pick = <T>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
  const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');

  const dept = new Map<string, string>((await c.query('SELECT id, code FROM departments')).rows.map((r) => [r.code, r.id]));
  const cat = new Map<string, string>((await c.query('SELECT id, code FROM categories')).rows.map((r) => [r.code, r.id]));
  const rate = new Map<string, string>((await c.query('SELECT code, rate_to_vnd FROM currencies')).rows.map((r) => [r.code, r.rate_to_vnd]));

  for (const [code, vi, en] of [['PROC-IT', 'Nhóm Mua sắm CNTT', 'IT Procurement Team'], ['PROC-GEN', 'Nhóm Mua sắm Tổng hợp', 'General Procurement Team']]) {
    await c.query('INSERT INTO teams (code, name_vi, name_en, department_id) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO NOTHING', [code, vi, en, dept.get('PROC')]);
  }
  const team = new Map<string, string>((await c.query('SELECT id, code FROM teams')).rows.map((r) => [r.code, r.id]));
  const hash = await hashPassword(password);
  const uid = new Map<string, string>();
  for (const u of DEMO_USERS) {
    const r = await c.query(
      `INSERT INTO users (username, email, full_name, title, password_hash, department_id, team_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT DO NOTHING RETURNING id`,
      [u.username, `${u.username}@demo.vbp360.local`, u.full_name, u.title, hash, dept.get(u.dept), u.team ? team.get(u.team) : null]);
    const id = r.rows[0]?.id ?? (await c.query('SELECT id FROM users WHERE username = $1', [u.username])).rows[0].id;
    uid.set(u.username, id);
    for (const role of u.roles) {
      await c.query('INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = $2 ON CONFLICT DO NOTHING', [id, role]);
    }
  }
  await c.query('UPDATE teams SET lead_user_id = $1 WHERE code = $2', [uid.get('lead.it'), 'PROC-IT']);
  await c.query('UPDATE teams SET lead_user_id = $1 WHERE code = $2', [uid.get('lead.gen'), 'PROC-GEN']);
  await c.query(`UPDATE users SET manager_id = $1 WHERE username IN ('lead.it','lead.gen')`, [uid.get('manager')]);
  await c.query(`UPDATE users SET manager_id = $1 WHERE username IN ('buyer1','buyer2')`, [uid.get('lead.it')]);
  await c.query(`UPDATE users SET manager_id = $1 WHERE username IN ('buyer3','buyer4')`, [uid.get('lead.gen')]);

  const projects: [string, string][] = [
    ['CBS-2027', 'Nâng cấp Core Banking 2027'], ['DR-DC', 'Trung tâm dữ liệu dự phòng'], ['BR-RENO', 'Cải tạo mạng lưới chi nhánh 2026-2027'],
    ['DIGI-APP', 'Ứng dụng Digital Banking thế hệ mới'], ['SEC-UP', 'Nâng cao an toàn thông tin'],
  ];
  for (const [code, name] of projects) await c.query('INSERT INTO projects (code, name) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING', [code, name]);
  const proj = (await c.query('SELECT id FROM projects ORDER BY code')).rows.map((r) => r.id as string);

  const matrix = (await c.query('SELECT min_amount_vnd, max_amount_vnd, step_no, required_role_code FROM approval_matrix WHERE pr_type IS NULL')).rows;
  const approverFor: Record<string, string> = { MANAGER: 'manager', DIRECTOR: 'director', COMMITTEE: 'committee' };
  const year = today.getUTCFullYear();
  const prIds: { id: string; status: PrStatus; pic: string; team: string }[] = [];
  const delays = ['vendor', 'requestor', 'bda', 'it', 'finance', 'approval', 'procurement'];
  const delayText: Record<string, string> = {
    vendor: 'Nhà cung cấp chậm gửi báo giá điều chỉnh', requestor: 'Đơn vị yêu cầu chưa chốt thông số kỹ thuật',
    bda: 'Chờ BDA xác nhận phạm vi dự án', it: 'Chờ Khối CNTT thẩm định giải pháp', finance: 'Chờ Tài chính xác nhận ngân sách',
    approval: 'Chờ lịch họp Hội đồng', procurement: 'Khối lượng công việc cao, cần điều phối lại',
  };

  for (let i = 0; i < PR_TEMPLATES.length; i++) {
    const t = PR_TEMPLATES[i];
    const status = STATUS_PLAN[i];
    const buyers = t.team === 'PROC-IT' ? ['buyer1', 'buyer2'] : ['buyer3', 'buyer4'];
    const pic = buyers[i % 2];
    const backup = buyers[(i + 1) % 2];
    const cur = t.cur ?? 'VND';
    const fx = rate.get(cur)!;
    const amountVnd = Math.round(t.amount * Number(fx));
    const created = addDays(today, -Math.floor(20 + rand() * 120));
    const deadlineOffset = status === 'CLOSED' || status === 'CANCELLED' ? -Math.floor(rand() * 30) : Math.floor(-25 + rand() * 75);
    const deadline = addDays(today, deadlineOffset);
    const isLate = deadlineOffset < 0 && !['CLOSED', 'CANCELLED', 'DRAFT'].includes(status);
    const delay = isLate || rand() < 0.15 ? pick(delays) : null;
    const code = `PR-${year}-${String(i + 1).padStart(4, '0')}`;
    const statusForRow = status === 'ON_HOLD' ? 'ON_HOLD' : status;
    const r = await c.query(
      `INSERT INTO purchase_requests (code, title, description, pr_type, expense_type, priority, project_id, department_id, category_id,
          budget_amount, currency, fx_rate_to_vnd, budget_amount_vnd, status, held_from_status, stage_entered_at, received_date, deadline,
          progress, delay_reason, delay_responsibility, is_confidential, requester_id, pic_id, backup_pic_id, created_by, updated_by,
          submitted_at, closed_at, cancel_reason, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now() - make_interval(days => $16), $17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$26,
               $27,$28,$29,$30::date,$30::date) RETURNING id`,
      [code, t.title, `Dữ liệu giả lập phục vụ demo. ${t.title}.`, t.type, t.exp,
       pick(['low', 'normal', 'normal', 'high', 'high', 'critical']), pick(proj), dept.get(t.dept), cat.get(t.cat),
       t.amount, cur, fx, amountVnd, statusForRow, status === 'ON_HOLD' ? 'QUOTATION' : null, Math.floor(rand() * 15),
       status === 'DRAFT' ? null : created, deadline,
       status === 'ON_HOLD' ? STAGE_PROGRESS.QUOTATION : STAGE_PROGRESS[status],
       delay ? delayText[delay] : null, delay, i === 29 || i === 0,
       uid.get(t.dept === 'IT' ? 'requestor' : pic), uid.get(pic), uid.get(backup),
       uid.get(i % 5 === 0 ? 'requestor' : pic),
       status === 'DRAFT' ? null : created, status === 'CLOSED' ? addDays(today, -Math.floor(rand() * 20)) : null,
       status === 'CANCELLED' ? 'Đơn vị yêu cầu điều chỉnh kế hoạch, dừng mua sắm' : null, created]);
    const id = r.rows[0].id as string;
    prIds.push({ id, status, pic, team: t.team });
    if (i % 5 === 0) await c.query('UPDATE purchase_requests SET requester_id = $2 WHERE id = $1', [id, uid.get('requestor')]);

    // Lịch sử trạng thái hợp lệ theo chuỗi bước chính
    const seq: PrStatus[] = ['DRAFT', 'SUBMITTED', 'RFQ', 'QUOTATION', 'EVALUATION', 'NEGOTIATION', 'APPROVAL', 'CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT', 'CLOSED'];
    const target = status === 'ON_HOLD' ? 'QUOTATION' : status === 'CANCELLED' ? 'RFQ' : status;
    const upto = seq.indexOf(target);
    await c.query(`INSERT INTO pr_status_history (pr_id, from_status, to_status, action, actor_id, created_at) VALUES ($1, NULL, 'DRAFT', 'create', $2, $3::date)`,
      [id, uid.get(pic), created]);
    for (let s = 1; s <= upto; s++) {
      const action = seq[s] === 'SUBMITTED' ? 'submit' : seq[s] === 'APPROVAL' ? 'submit_for_approval' : seq[s] === 'CONTRACTING' ? 'approve' : 'advance';
      const actor = action === 'approve' ? 'director' : pic;
      await c.query('INSERT INTO pr_status_history (pr_id, from_status, to_status, action, actor_id, created_at) VALUES ($1,$2,$3,$4,$5,$6::date + $7::int)',
        [id, seq[s - 1], seq[s], action, uid.get(actor), created, s * 3]);
    }
    if (status === 'ON_HOLD') {
      await c.query(`INSERT INTO pr_status_history (pr_id, from_status, to_status, action, comment, actor_id) VALUES ($1,'QUOTATION','ON_HOLD','hold',$2,$3)`,
        [id, 'Tạm dừng chờ đơn vị yêu cầu xác nhận lại nhu cầu', uid.get('lead.gen')]);
    }
    if (status === 'CANCELLED') {
      await c.query(`INSERT INTO pr_status_history (pr_id, from_status, to_status, action, comment, actor_id) VALUES ($1,'RFQ','CANCELLED','cancel',$2,$3)`,
        [id, 'Đơn vị yêu cầu điều chỉnh kế hoạch, dừng mua sắm', uid.get('manager')]);
    }
    // Phê duyệt theo Approval Matrix
    if (upto >= seq.indexOf('APPROVAL') && status !== 'CANCELLED') {
      const steps = matrix
        .filter((m) => Number(m.min_amount_vnd) <= amountVnd && (m.max_amount_vnd === null || amountVnd < Number(m.max_amount_vnd)))
        .sort((a, b) => a.step_no - b.step_no);
      const pendingFrom = status === 'APPROVAL' ? (i % 2 === 0 ? 0 : 1) : steps.length;
      for (const [idx, s] of steps.entries()) {
        const approved = idx < pendingFrom;
        await c.query(
          `INSERT INTO pr_approvals (pr_id, round_no, step_no, required_role_code, status, approver_id, comment, decided_at)
           VALUES ($1, 1, $2, $3, $4, $5, $6, $7)`,
          [id, s.step_no, s.required_role_code, approved ? 'approved' : 'pending', approved ? uid.get(approverFor[s.required_role_code] ?? 'committee') : null,
           approved ? 'Đồng ý' : null, approved ? addDays(today, -Math.floor(rand() * 10)) : null]);
      }
    }
  }
  await c.query(`INSERT INTO pr_code_counters (year, last_no) VALUES ($1, $2) ON CONFLICT (year) DO UPDATE SET last_no = GREATEST(pr_code_counters.last_no, EXCLUDED.last_no)`,
    [year, PR_TEMPLATES.length]);

  // Cấp quyền xem cho Guest và Contract Owner (record-level)
  for (const pr of prIds.slice(0, 3)) {
    await c.query(`INSERT INTO record_grants (entity, entity_id, user_id, granted_by) VALUES ('pr', $1, $2, $3)`, [pr.id, uid.get('guest'), uid.get('manager')]);
  }
  for (const pr of prIds.filter((x) => ['CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT'].includes(x.status))) {
    await c.query(`INSERT INTO record_grants (entity, entity_id, user_id, granted_by) VALUES ('pr', $1, $2, $3)`, [pr.id, uid.get('contract.owner'), uid.get('manager')]);
  }

  // Tasks
  let taskNo = 0;
  const statuses = ['todo', 'in_progress', 'in_progress', 'blocked', 'done', 'done'] as const;
  for (const pr of prIds.filter((x) => x.status !== 'DRAFT')) {
    const n = 1 + Math.floor(rand() * 3);
    const lead = pr.team === 'PROC-IT' ? 'lead.it' : 'lead.gen';
    for (let k = 0; k < n; k++) {
      taskNo++;
      const st = ['CLOSED', 'CANCELLED'].includes(pr.status) ? 'done' : pick([...statuses]);
      const assigned = addDays(today, -Math.floor(5 + rand() * 40));
      const deadline = addDays(today, Math.floor(-12 + rand() * 30));
      const done = st === 'done' ? (deadline < addDays(today, 0) ? deadline : addDays(today, -1)) : null;
      const completed = done && done < assigned ? assigned : done;
      const r = await c.query(
        `INSERT INTO tasks (code, pr_id, title, description, status, priority, assignee_id, backup_assignee_id, assigned_by, assigned_date,
                            deadline, completed_date, progress, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$9,$9) RETURNING id`,
        [`TSK-${year}-${String(taskNo).padStart(4, '0')}`, pr.id, pick(TASK_TEMPLATES), 'Dữ liệu giả lập.', st,
         pick(['low', 'normal', 'high', 'critical']), uid.get(pr.pic), null, uid.get(lead), assigned,
         deadline < assigned ? assigned : deadline, completed, st === 'done' ? 100 : st === 'todo' ? 0 : Math.floor(10 + rand() * 80)]);
      const items = ['Thu thập tài liệu', 'Kiểm tra số liệu', 'Trình duyệt'];
      for (const [idx, content] of items.entries()) {
        await c.query('INSERT INTO task_checklist_items (task_id, content, is_done, sort_order) VALUES ($1,$2,$3,$4)',
          [r.rows[0].id, content, st === 'done' || (st !== 'todo' && idx === 0), idx]);
      }
      if (k === 0 && rand() < 0.5) {
        await c.query('INSERT INTO task_comments (task_id, author_id, body) VALUES ($1,$2,$3)',
          [r.rows[0].id, uid.get(lead), 'Em cập nhật tiến độ trước 17h hằng ngày nhé.']);
      }
    }
  }
  await c.query(`INSERT INTO task_code_counters (year, last_no) VALUES ($1, $2) ON CONFLICT (year) DO UPDATE SET last_no = GREATEST(task_code_counters.last_no, EXCLUDED.last_no)`,
    [year, taskNo]);

  await writeAudit(c, { actorUsername: 'system', action: 'system.seed_demo', entity: 'system', after: { users: DEMO_USERS.length, prs: prIds.length, tasks: taskNo } });
  return { users: DEMO_USERS.length, prs: prIds.length, tasks: taskNo };
}
