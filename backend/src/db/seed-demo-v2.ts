/**
 * DỮ LIỆU GIẢ LẬP v0.2: chuỗi Kế hoạch → PR (Parent/Child, Line Item) → TTMS (đã duyệt nội bộ + HĐQLMS) → Hợp đồng → Payment Milestone → Thanh toán.
 * Chỉ chạy khi chưa có hạng mục kế hoạch nào. KHÔNG dùng trên môi trường thật.
 */
import type pg from 'pg';
import { writeAudit } from '../core/audit.js';
import { hashPassword } from '../core/password.js';
import { fromCents, toCents } from '../core/money.js';
import { DEMO_USERS } from './seed.js';
import { selectTtmsMatrixSteps } from '../modules/ttms/approval.js';

type C = pg.PoolClient;

const addDays = (base: string, days: number) => {
  const d = new Date(`${base}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
};

interface PlanDef {
  key: string; name: string; dept: string; cat: string; exp: 'CAPEX' | 'OPEX'; amount: number; type?: 'PLANNED' | 'ADDITIONAL';
  status?: 'APPROVED' | 'DEFERRED' | 'CANCELLED' | 'DRAFT' | 'SUBMITTED'; month: number; ptype: string; nextYear?: boolean;
}

const PLANS: PlanDef[] = [
  { key: 'CBS', name: 'Hạ tầng máy chủ & lưu trữ Core Banking', dept: 'IT', cat: 'IT-HW', exp: 'CAPEX', amount: 10_000_000_000, month: 3, ptype: 'PROJECT' },
  { key: 'SW', name: 'Bản quyền phần mềm & thuê bao năm', dept: 'IT', cat: 'IT-SW', exp: 'OPEX', amount: 12_500_000_000, month: 1, ptype: 'RENEWAL' },
  { key: 'DR', name: 'Hạ tầng Data Center dự phòng (DR)', dept: 'IT', cat: 'IT-HW', exp: 'CAPEX', amount: 5_000_000_000, month: 4, ptype: 'PROJECT' },
  { key: 'SEC', name: 'Chương trình an toàn thông tin', dept: 'IT', cat: 'IT-SVC', exp: 'OPEX', amount: 5_000_000_000, month: 5, ptype: 'NEW' },
  { key: 'EUC', name: 'Thiết bị CNTT người dùng cuối', dept: 'ADM', cat: 'IT-HW', exp: 'CAPEX', amount: 1_500_000_000, month: 2, ptype: 'NEW' },
  { key: 'ATM', name: 'Bảo trì hệ thống ATM', dept: 'OPS', cat: 'IT-SVC', exp: 'OPEX', amount: 2_500_000_000, month: 1, ptype: 'RENEWAL' },
  { key: 'BR', name: 'Cải tạo mạng lưới chi nhánh', dept: 'ADM', cat: 'FAC', exp: 'CAPEX', amount: 6_000_000_000, month: 6, ptype: 'PROJECT' },
  { key: 'GUARD', name: 'Dịch vụ bảo vệ Hội sở', dept: 'ADM', cat: 'SEC', exp: 'OPEX', amount: 2_000_000_000, month: 11, ptype: 'RENEWAL' },
  { key: 'CARD', name: 'Truyền thông ra mắt thẻ tín dụng (bổ sung)', dept: 'MKT', cat: 'MKT', exp: 'OPEX', amount: 3_000_000_000, type: 'ADDITIONAL', month: 8, ptype: 'NEW' },
  { key: 'OFF', name: 'Văn phòng phẩm', dept: 'ADM', cat: 'OFF', exp: 'OPEX', amount: 300_000_000, month: 1, ptype: 'RENEWAL' },
  { key: 'FUR', name: 'Nội thất phòng giao dịch mới', dept: 'ADM', cat: 'FUR', exp: 'CAPEX', amount: 1_000_000_000, status: 'DEFERRED', month: 9, ptype: 'NEW' },
  { key: 'DIGI', name: 'Tư vấn chiến lược chuyển đổi số', dept: 'BDA', cat: 'CON', exp: 'OPEX', amount: 3_000_000_000, status: 'CANCELLED', month: 7, ptype: 'NEW' },
  { key: 'N-SW', name: 'Bản quyền phần mềm năm sau', dept: 'IT', cat: 'IT-SW', exp: 'OPEX', amount: 13_000_000_000, status: 'SUBMITTED', month: 1, ptype: 'RENEWAL', nextYear: true },
  { key: 'N-BR', name: 'Cải tạo chi nhánh năm sau', dept: 'ADM', cat: 'FAC', exp: 'CAPEX', amount: 4_000_000_000, status: 'DRAFT', month: 5, ptype: 'PROJECT', nextYear: true },
];

/** PR (theo thứ tự PR_TEMPLATES) -> hạng mục kế hoạch + line item. qty * price phải bằng ngân sách PR (nguyên tệ). */
const PR_LINKS: { pr: number; plan: string; lines: [string, number, number][] }[] = [
  { pr: 0, plan: 'CBS', lines: [['Máy chủ Core Banking 2 CPU / 1TB RAM', 4, 1_500_000_000], ['Thiết bị lưu trữ SAN All-Flash', 2, 1_250_000_000]] },
  { pr: 1, plan: 'SW', lines: [['Microsoft 365 E3 (user/năm)', 1000, 185]] },
  { pr: 2, plan: 'DR', lines: [['Core switch DC', 2, 1_350_000_000], ['Firewall thế hệ mới', 2, 750_000_000]] },
  { pr: 3, plan: 'SEC', lines: [['Dịch vụ Pentest Mobile Banking', 1, 650_000_000]] },
  { pr: 4, plan: 'EUC', lines: [['Laptop cấu hình chuẩn', 50, 23_000_000]] },
  { pr: 5, plan: 'SW', lines: [['Bản quyền Endpoint Protection (thiết bị/năm)', 2000, 460_000]] },
  { pr: 6, plan: 'ATM', lines: [['Bảo trì ATM (máy/năm)', 230, 10_000_000]] },
  { pr: 7, plan: 'SEC', lines: [['Nâng cấp nền tảng SIEM', 1, 3_600_000_000]] },
  { pr: 10, plan: 'EUC', lines: [['Máy in đa năng A3', 5, 19_000_000]] },
  { pr: 11, plan: 'SW', lines: [['Phần mềm quản lý tài sản cố định', 1, 480_000_000]] },
  { pr: 12, plan: 'BR', lines: [['Thi công cải tạo Chi nhánh Quận 1 (trọn gói)', 1, 3_200_000_000]] },
  { pr: 13, plan: 'GUARD', lines: [['Dịch vụ bảo vệ (vị trí/năm)', 25, 74_000_000]] },
  { pr: 14, plan: 'OFF', lines: [['Văn phòng phẩm Quý 1 (gói)', 1, 62_000_000]] },
  { pr: 15, plan: 'CARD', lines: [['Chiến dịch truyền thông đa kênh', 1, 2_400_000_000]] },
];

const VENDORS: [string, string, string, string][] = [
  ['Công ty TNHH Giải pháp Hạ tầng Số Sài Gòn (giả lập)', '0300000001', 'SI', 'it'],
  ['Công ty CP Phân phối Thiết bị CNTT Phương Nam (giả lập)', '0300000002', 'DISTRIBUTOR', 'hw'],
  ['Công ty TNHH Phần mềm Toàn Cầu Việt Nam (giả lập)', '0300000003', 'OEM', 'sw'],
  ['Công ty CP Dịch vụ Kỹ thuật Ngân hàng (giả lập)', '0300000004', 'SERVICE', 'svc'],
  ['Công ty CP Xây dựng Nội thất An Phát (giả lập)', '0300000005', 'CONTRACTOR', 'fac'],
  ['Công ty TNHH Truyền thông Sáng Tạo (giả lập)', '0300000006', 'SERVICE', 'mkt'],
  ['Công ty TNHH Thương mại Đông Á (giả lập) - BLACKLIST', '0300000007', 'DISTRIBUTOR', 'black'],
];
const VENDOR_FOR_PR: Record<number, string> = { 0: 'hw', 1: 'sw', 2: 'it', 4: 'hw', 6: 'svc', 11: 'sw', 14: 'hw', 13: 'svc', 12: 'fac' };

/** PR đã qua phê duyệt (theo trạng thái demo) -> TTMS APPROVED; PR giai đoạn sau -> hợp đồng + thanh toán. */
const AFTER_APPROVAL = ['CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT', 'CLOSED'];

export async function seedDemoV2(c: C, password: string): Promise<{ plans: number; ttms: number; contracts: number; payments: number }> {
  const hasPlans = await c.query('SELECT 1 FROM plan_items LIMIT 1');
  if (hasPlans.rowCount) return { plans: 0, ttms: 0, contracts: 0, payments: 0 };
  const dept = new Map<string, string>((await c.query('SELECT id, code FROM departments')).rows.map((r) => [r.code, r.id]));
  const cat = new Map<string, string>((await c.query('SELECT id, code FROM categories')).rows.map((r) => [r.code, r.id]));

  // Bổ sung người dùng demo mới (nâng cấp từ bản 0.1.0)
  const hash = await hashPassword(password);
  for (const u of DEMO_USERS) {
    const r = await c.query(
      `INSERT INTO users (username, email, full_name, title, password_hash, department_id) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT DO NOTHING RETURNING id`, [u.username, `${u.username}@demo.vbp360.local`, u.full_name, u.title, hash, dept.get(u.dept)]);
    if (r.rowCount) {
      for (const role of u.roles) await c.query('INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = $2 ON CONFLICT DO NOTHING', [r.rows[0].id, role]);
    }
  }
  const uid = new Map<string, string>((await c.query('SELECT id, username FROM users')).rows.map((r) => [r.username, r.id]));
  const U = (n: string) => { const v = uid.get(n); if (!v) throw new Error(`Demo user ${n} missing`); return v; };

  const seats: [string, string][] = [['MEMBER_1', 'committee'], ['MEMBER_2', 'committee2'], ['MEMBER_3', 'committee3'], ['VICE_CHAIR', 'vice.chair'], ['CHAIR', 'chair']];
  for (const [seat, user] of seats) {
    await c.query('INSERT INTO committee_members (seat, user_id) VALUES ($1,$2) ON CONFLICT (seat) DO NOTHING', [seat, U(user)]);
  }

  const vendorId = new Map<string, string>();
  for (const [i, [name, tax, type, key]] of VENDORS.entries()) {
    const r = await c.query(
      `INSERT INTO vendors (code, name, tax_code, vendor_type, status, contact_name, email, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
      [`NCC-${String(i + 1).padStart(5, '0')}`, name, tax, type, key === 'black' ? 'BLACKLISTED' : 'ACTIVE', 'Đầu mối kinh doanh', `sales${i + 1}@vendor.demo.local`, U('proc.admin')]);
    vendorId.set(key, r.rows[0].id);
  }
  // Phase MN-4b: NCC demo đang hoạt động được duyệt cho mọi ngành hàng gốc (ngành hàng con kế thừa qua ngành hàng cha).
  await c.query(
    `INSERT INTO vendor_categories (vendor_id, category_id, approved_by, note)
     SELECT v.id, cat.id, $1, 'Dữ liệu demo' FROM vendors v CROSS JOIN categories cat
      WHERE v.status = 'ACTIVE' AND cat.parent_id IS NULL AND v.code LIKE 'NCC-%' ON CONFLICT DO NOTHING`, [U('proc.admin')]);
  await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ('vendor', 0, $1) ON CONFLICT (kind, year) DO UPDATE SET last_no = GREATEST(code_counters.last_no, EXCLUDED.last_no)`, [VENDORS.length]);

  const today = new Date().toISOString().slice(0, 10);
  const year = Number(today.slice(0, 4));
  const planId = new Map<string, string>();
  const counters = new Map<number, number>();
  for (const pd of PLANS) {
    const fy = pd.nextYear ? year + 1 : year;
    const no = (counters.get(fy) ?? 0) + 1;
    counters.set(fy, no);
    const status = pd.status ?? 'APPROVED';
    const approved = ['APPROVED', 'DEFERRED', 'CANCELLED'].includes(status);
    const r = await c.query(
      `INSERT INTO plan_items (code, budget_code, fiscal_year, name, description, department_id, category_id, purchase_type, expense_type, plan_type,
          currency, fx_rate_to_vnd, vat_rate, proposed_amount, approved_amount, approved_amount_vnd, original_approved_vnd, planned_submit_month,
          planned_completion_date, priority, pic_id, status, approved_by, approved_at, created_by, updated_by, planned_pr_receive_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'VND',1,10,$11,$12,$12,$13,$14,$15,'normal',$16,$17,$18,$19,$20,$20,$21) RETURNING id`,
      [`PL-${fy}-${String(no).padStart(4, '0')}`, `NS-${fy}-${pd.key}`, fy, pd.name, 'Dữ liệu giả lập phục vụ demo.', dept.get(pd.dept), cat.get(pd.cat),
       pd.ptype, pd.exp, pd.type ?? 'PLANNED', pd.amount, approved ? pd.amount : 0, approved ? pd.amount : null, pd.month,
       `${fy}-${String(Math.min(12, pd.month + 4)).padStart(2, '0')}-28`, U(pd.cat.startsWith('IT') ? 'lead.it' : 'lead.gen'), status,
       approved ? U('director') : null, approved ? `${fy}-01-15` : null, U('manager'), `${fy}-${String(pd.month).padStart(2, '0')}-15`]);
    planId.set(pd.key, r.rows[0].id);
    if (approved) {
      // Kế hoạch thanh toán theo quý (VND), tổng = ngân sách duyệt
      const q = Math.floor(pd.amount / 4);
      for (const [k, m] of ['03', '06', '09', '12'].entries()) {
        await c.query('INSERT INTO plan_payment_schedule (plan_item_id, period, amount_vnd) VALUES ($1,$2,$3)', [r.rows[0].id, `${fy}-${m}`, k === 3 ? pd.amount - 3 * q : q]);
      }
    }
  }
  for (const [fy, n] of counters) {
    await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ('plan', $1, $2) ON CONFLICT (kind, year) DO UPDATE SET last_no = GREATEST(code_counters.last_no, EXCLUDED.last_no)`, [fy, n]);
  }
  // 1 đề nghị điều chỉnh (bổ sung ngân sách) đang chờ duyệt
  await c.query(
    `INSERT INTO plan_item_revisions (plan_item_id, revision_no, change_type, old_values, new_values, reason, requested_by)
     VALUES ($1, 1, 'ADDITIONAL_BUDGET', $2::jsonb, $3::jsonb, $4, $5)`,
    [planId.get('SEC'), JSON.stringify({ approved_amount: '5000000000.00', approved_amount_vnd: '5000000000' }), JSON.stringify({ additional_amount: '800000000' }),
     'Phát sinh yêu cầu đánh giá an ninh theo quy định mới của NHNN (giả lập)', U('lead.it')]);

  // PR theo mã demo (PR-YYYY-0001 ... theo thứ tự template)
  const prs = (await c.query(`SELECT id, code, status, budget_amount, budget_amount_vnd, currency, fx_rate_to_vnd, pic_id, category_id, is_confidential
                                FROM purchase_requests WHERE deleted_at IS NULL AND parent_id IS NULL ORDER BY code`)).rows;
  const lineIds = new Map<number, string[]>();
  for (const link of PR_LINKS) {
    const pr = prs[link.pr];
    if (!pr || pr.status === 'CANCELLED') continue;
    const ids: string[] = [];
    for (const [no, [name, qty, price]] of link.lines.entries()) {
      const r = await c.query(
        `INSERT INTO pr_line_items (pr_id, line_no, item_name, uom, quantity, est_unit_price, est_amount, est_amount_vnd, category_id, created_by)
         VALUES ($1,$2,$3,$4,$5::numeric,$6::numeric, ROUND($5::numeric * $6::numeric, 2), ROUND(ROUND($5::numeric * $6::numeric, 2) * $7::numeric, 0), $8, $9) RETURNING id`,
        [pr.id, no + 1, name, qty > 1 ? 'cái/gói' : 'gói', qty, price, pr.fx_rate_to_vnd, pr.category_id, pr.pic_id]);
      ids.push(r.rows[0].id);
    }
    lineIds.set(link.pr, ids);
    await c.query('INSERT INTO pr_plan_links (pr_id, plan_item_id, allocated_amount_vnd, created_by) VALUES ($1,$2,$3,$4)',
      [pr.id, planId.get(link.plan), pr.budget_amount_vnd, U('manager')]);
  }
  // Kiểm tra an toàn: không hạng mục nào bị phân bổ vượt ngân sách duyệt
  const over = await c.query(`SELECT pi.code FROM plan_items pi JOIN pr_plan_links l ON l.plan_item_id = pi.id
                                GROUP BY pi.id, pi.code, pi.approved_amount_vnd HAVING SUM(l.allocated_amount_vnd) > pi.approved_amount_vnd`);
  if (over.rowCount) throw new Error(`Demo plan over-allocated: ${over.rows.map((r) => r.code).join(', ')}`);

  // Parent/Child: tách PR #0 (máy chủ Core Banking): Child mua SAN (line 2) do buyer2 phụ trách
  const parent = prs[0];
  const sanLine = lineIds.get(0)![1];
  const childCode = await c.query(`INSERT INTO pr_code_counters (year, last_no) VALUES ($1, 1)
                                   ON CONFLICT (year) DO UPDATE SET last_no = pr_code_counters.last_no + 1 RETURNING last_no`, [year]);
  const child = await c.query(
    `INSERT INTO purchase_requests (code, title, description, pr_type, expense_type, priority, project_id, department_id, category_id,
        budget_amount, currency, fx_rate_to_vnd, budget_amount_vnd, status, received_date, deadline, progress, is_confidential,
        requester_id, pic_id, backup_pic_id, created_by, updated_by, parent_id, purchase_type, submitted_at)
     SELECT $1, 'PR con: Thiết bị lưu trữ SAN cho Core Banking', 'Tách từ ' || code || ' (giả lập)', pr_type, expense_type, priority, project_id, department_id,
            category_id, 2500000000, currency, fx_rate_to_vnd, 2500000000, 'RFQ', CURRENT_DATE - 10, deadline, 15, is_confidential,
            requester_id, $2, $3, $4, $4, id, 'PROJECT', now() - interval '10 days'
       FROM purchase_requests WHERE id = $5 RETURNING id`,
    [`PR-${year}-${String(childCode.rows[0].last_no).padStart(4, '0')}`, U('buyer2'), U('buyer1'), U('lead.it'), parent.id]);
  const childId = child.rows[0].id;
  for (const [from, to, action] of [[null, 'DRAFT', 'create'], ['DRAFT', 'SUBMITTED', 'submit'], ['SUBMITTED', 'RFQ', 'advance']] as const) {
    await c.query('INSERT INTO pr_status_history (pr_id, from_status, to_status, action, actor_id) VALUES ($1,$2,$3,$4,$5)', [childId, from, to, action, U('buyer2')]);
  }
  await c.query(
    `INSERT INTO pr_line_items (pr_id, line_no, source_line_id, item_name, uom, quantity, est_unit_price, est_amount, est_amount_vnd, category_id, created_by)
     SELECT $1, 1, id, item_name, uom, quantity, est_unit_price, est_amount, est_amount_vnd, category_id, $2 FROM pr_line_items WHERE id = $3`,
    [childId, U('lead.it'), sanLine]);
  await c.query(`UPDATE purchase_requests SET purchase_type = 'PROJECT' WHERE id = $1`, [parent.id]);

  // TTMS đã duyệt cho PR đã qua bước phê duyệt
  let ttmsNo = 0; let contractNo = 0; let milestoneNo = 0; let paymentNo = 0;
  // TTMS dùng chung Approval Matrix với PR (DEF-002): lịch sử duyệt mẫu lấy theo cấu hình chung của ma trận.
  const matrix = (await c.query(`SELECT pr_type, min_amount_vnd, max_amount_vnd, step_no, required_role_code, level_name, approver_user_id FROM approval_matrix WHERE is_active AND pr_type IS NULL`)).rows;
  const approverOf: Record<string, string> = { TEAM_LEAD: 'lead.it', MANAGER: 'manager', DIRECTOR: 'director' };
  for (const link of PR_LINKS) {
    const pr = prs[link.pr];
    if (!pr || !AFTER_APPROVAL.includes(pr.status)) continue;
    const vendor = vendorId.get(VENDOR_FOR_PR[link.pr] ?? 'it')!;
    const lines = lineIds.get(link.pr)!;
    const useLines = link.pr === 0 ? [lines[0]] : lines; // line SAN đã tách sang Child
    ttmsNo++;
    const t = await c.query(
      `INSERT INTO ttms (code, title, status, prepared_by, updated_by, submitted_at, internal_approved_at, approved_at, locked_at, is_confidential)
       VALUES ($1, $2, 'APPROVED', $3, $3, now() - interval '20 days', now() - interval '15 days', now() - interval '10 days', now() - interval '15 days', $4) RETURNING id`,
      [`TTMS-${year}-${String(ttmsNo).padStart(4, '0')}`, `Tờ trình mua sắm cho ${pr.code}`, pr.pic_id, pr.is_confidential]);
    const ttmsId = t.rows[0].id;
    for (const li of useLines) {
      // Giá chốt = 90% dự toán (đã gồm VAT 10%) -> đơn giá trước VAT = dự toán * 0.9 / 1.1
      await c.query(
        `INSERT INTO ttms_lines (ttms_id, pr_line_id, vendor_id, quantity, unit_price, currency, fx_rate_to_vnd, vat_rate, amount_before_vat, vat_amount, total_amount, total_vnd)
         SELECT $1, li.id, $2, li.quantity, up, pr.currency, pr.fx_rate_to_vnd, 10, abv, vat, abv + vat, ROUND((abv + vat) * pr.fx_rate_to_vnd, 0)
           FROM pr_line_items li JOIN purchase_requests pr ON pr.id = li.pr_id,
                LATERAL (SELECT ROUND(li.est_unit_price * 0.9 / 1.1, 2) AS up) u,
                LATERAL (SELECT ROUND(li.quantity * u.up, 2) AS abv) a,
                LATERAL (SELECT ROUND(a.abv * 10 / 100, 2) AS vat) v
          WHERE li.id = $3`, [ttmsId, vendor, li]);
    }
    const tot = await c.query(`UPDATE ttms SET total_vnd = (SELECT SUM(total_vnd) FROM ttms_lines WHERE ttms_id = $1) WHERE id = $1 RETURNING total_vnd`, [ttmsId]);
    const total = BigInt(tot.rows[0].total_vnd);
    const steps = selectTtmsMatrixSteps(matrix, [], total, total >= 1_000_000_000n);
    for (const s of steps) {
      await c.query(
        `INSERT INTO ttms_approvals (ttms_id, round_no, stage, step_no, required_role_code, level_name, status, decided_by, comment, doc_version, activated_at, decided_at)
         VALUES ($1, 1, 'INTERNAL', $2, $3, $5, 'approved', $4, 'Đồng ý', 1, now() - interval '19 days', now() - interval '17 days')`,
        [ttmsId, s.step_no, s.required_role_code, U(approverOf[s.required_role_code!] ?? 'manager'), s.level_name ?? null]);
    }
    const committee = total >= 1_000_000_000n;
    if (committee) {
      const cs: [string, string, number][] = [['MEMBER_1', 'committee', 1], ['MEMBER_2', 'committee2', 1], ['MEMBER_3', 'committee3', 1], ['VICE_CHAIR', 'vice.chair', 2], ['CHAIR', 'chair', 3]];
      for (const [seat, user, step] of cs) {
        const role = seat === 'CHAIR' ? 'COMMITTEE_CHAIR' : seat === 'VICE_CHAIR' ? 'COMMITTEE_VICE_CHAIR' : 'COMMITTEE';
        await c.query(
          `INSERT INTO ttms_approvals (ttms_id, round_no, stage, step_no, required_role_code, assigned_user_id, seat, status, decided_by, comment, doc_version, activated_at, decided_at)
           VALUES ($1, 1, 'COMMITTEE', $2, $3, $4, $5, 'approved', $4, 'Thông qua', 1, now() - interval '14 days', now() - interval '11 days')`,
          [ttmsId, step, role, U(user), seat]);
      }
      await c.query('UPDATE ttms SET committee_required = true WHERE id = $1', [ttmsId]);
    }

    if (pr.status === 'CONTRACTING') continue; // đang soạn hợp đồng
    contractNo++;
    const signed = addDays(today, -60);
    const ct = await c.query(
      `INSERT INTO contracts (code, doc_type, contract_no, title, vendor_id, signed_date, effective_date, expiry_date, currency, fx_rate_to_vnd,
                              payment_terms, status, owner_id, is_confidential, created_by, updated_by)
       VALUES ($1, 'CONTRACT', $2, $3, $4, $5, $5, $6, $7, $8, 'Tạm ứng 30% - Giao hàng 60% - Bảo hành 10%', $9, $10, $11, $12, $12) RETURNING id`,
      [`HD-${year}-${String(contractNo).padStart(4, '0')}`, `${String(contractNo).padStart(3, '0')}/${year}/HĐMB-VB`, `Hợp đồng cho ${pr.code}`, vendor, signed,
       addDays(today, link.pr === 6 ? 45 : 305), pr.currency, pr.fx_rate_to_vnd, pr.status === 'CLOSED' ? 'COMPLETED' : 'ACTIVE', U('contract.owner'), pr.is_confidential, pr.pic_id]);
    const contractId = ct.rows[0].id;
    await c.query(
      `INSERT INTO contract_lines (contract_id, ttms_line_id, quantity, amount_before_vat, vat_amount, total_amount, total_vnd)
       SELECT $1, id, quantity, amount_before_vat, vat_amount, total_amount, total_vnd FROM ttms_lines WHERE ttms_id = $2`, [contractId, ttmsId]);
    const sums = (await c.query(
      `UPDATE contracts SET value_before_vat = s.abv, vat_amount = s.vat, total_value = s.total, total_vnd = s.vnd
         FROM (SELECT SUM(amount_before_vat) abv, SUM(vat_amount) vat, SUM(total_amount) total, SUM(total_vnd) vnd FROM contract_lines WHERE contract_id = $1) s
        WHERE id = $1 RETURNING value_before_vat, vat_amount, total_value, fx_rate_to_vnd`, [contractId])).rows[0];
    // Quyền xem hạn chế (Level 2, không xem giá) cho Pháp chế
    await c.query(`INSERT INTO contract_access_grants (contract_id, user_id, access_level, show_price, can_view, granted_by) VALUES ($1,$2,2,false,true,$3)`,
      [contractId, U('legal'), U('manager')]);

    // Milestone 30/60/10 (chia theo cent, phần dư dồn vào mốc cuối -> tổng đúng bằng giá trị hợp đồng)
    const abv = toCents(sums.value_before_vat); const vat = toCents(sums.vat_amount);
    const parts: [string, number, number][] = [['Tạm ứng 30% sau khi ký hợp đồng', 30, 15], ['Thanh toán 60% sau giao hàng & nghiệm thu', 60, 60], ['Thanh toán 10% còn lại sau bảo hành', 10, 365]];
    let usedAbv = 0n; let usedVat = 0n;
    const msIds: string[] = [];
    for (const [k, [desc, pct, offset]] of parts.entries()) {
      const a = k === 2 ? abv - usedAbv : (abv * BigInt(pct)) / 100n;
      const v = k === 2 ? vat - usedVat : (vat * BigInt(pct)) / 100n;
      usedAbv += a; usedVat += v;
      milestoneNo++;
      const m = await c.query(
        `INSERT INTO payment_milestones (code, contract_id, seq, description, payment_condition, planned_percentage, planned_amount_before_vat, vat_amount,
                                         planned_total, planned_total_vnd, planned_date, required_documents, owner_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7::numeric,$8::numeric,$7::numeric + $8::numeric, ROUND(($7::numeric + $8::numeric) * $9::numeric, 0), $10, $11, $12, $12) RETURNING id`,
        [`PAY-${year}-${String(milestoneNo).padStart(4, '0')}`, contractId, k + 1, desc, k === 0 ? 'Có bảo lãnh tạm ứng' : k === 1 ? 'Biên bản nghiệm thu' : 'Hết thời hạn bảo hành',
         pct, fromCents(a), fromCents(v), sums.fx_rate_to_vnd, addDays(signed, offset), 'Đề nghị thanh toán, hoá đơn, biên bản', U('payment.admin')]);
      msIds.push(m.rows[0].id);
    }
    const paidCount = pr.status === 'CLOSED' ? 2 : 1; // CLOSED: đã trả tạm ứng + giao hàng; giai đoạn khác: đã trả tạm ứng
    for (let k = 0; k < 2; k++) {
      const ms = (await c.query('SELECT planned_total, planned_date FROM payment_milestones WHERE id = $1', [msIds[k]])).rows[0];
      const paid = k < paidCount;
      const status = paid ? 'PAID' : pr.status === 'PAYMENT' ? 'SUBMITTED_TO_FINANCE' : null;
      if (!status) continue;
      paymentNo++;
      await c.query(
        `INSERT INTO payments (code, milestone_id, payment_type, status, request_date, amount, currency, fx_rate_to_vnd, amount_vnd, actual_date, invoice_no,
                               payment_ref, requested_by, confirmed_by, confirmed_at)
         VALUES ($1,$2,$3,$4,$5,$6::numeric,$7,$8::numeric, ROUND($6::numeric * $8::numeric, 0), $9, $10, $11, $12, $13, $14)`,
        [`PMT-${year}-${String(paymentNo).padStart(4, '0')}`, msIds[k], k === 0 ? 'ADVANCE' : 'PARTIAL', status, addDays(ms.planned_date, -3), ms.planned_total,
         pr.currency, sums.fx_rate_to_vnd, paid ? addDays(ms.planned_date, k === 0 ? 2 : -1) : null, `HD-${paymentNo}`, paid ? `UNC-${year}-${paymentNo}` : null,
         U('payment.admin'), paid ? U('finance') : null, paid ? new Date() : null]);
    }
  }
  for (const [kind, n] of [['ttms', ttmsNo], ['contract_CONTRACT', contractNo], ['pay_milestone', milestoneNo], ['payment', paymentNo]] as const) {
    await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ($1, $2, $3) ON CONFLICT (kind, year) DO UPDATE SET last_no = GREATEST(code_counters.last_no, EXCLUDED.last_no)`, [kind, year, n]);
  }
  await writeAudit(c, { actorUsername: 'system', action: 'system.seed_demo_v2', entity: 'system', after: { plans: PLANS.length, ttms: ttmsNo, contracts: contractNo, payments: paymentNo } });
  return { plans: PLANS.length, ttms: ttmsNo, contracts: contractNo, payments: paymentNo };
}
