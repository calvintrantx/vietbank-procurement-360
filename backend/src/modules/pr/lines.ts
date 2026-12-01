/**
 * PR Line Item, Parent/Child PR và liên kết PR ↔ Kế hoạch.
 *
 * Quy tắc kiểm soát (không mua trùng, không tính trùng):
 *  - Child PR chỉ 1 cấp (Child không có Child). Child kế thừa đơn vị, ngành hàng, loại chi phí, tiền tệ, độ mật của Parent.
 *  - Tổng ngân sách các Child (chưa huỷ) ≤ ngân sách Parent.
 *  - Mỗi line của Child trỏ về 1 line của Parent; tổng số lượng tách ≤ số lượng line Parent (trừ phần đã đưa vào TTMS trực tiếp).
 *  - Số lượng còn có thể đưa vào TTMS của 1 line = SL line − SL đã tách cho Child − SL trong TTMS còn hiệu lực.
 *  - Chỉ PR gốc được liên kết kế hoạch. Tổng phân bổ của 1 hạng mục ≤ ngân sách được duyệt; tổng phân bổ của 1 PR ≤ ngân sách PR.
 */
import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { planScopeCond, prAccessCond, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { writeAudit } from '../../core/audit.js';
import { createPr, loadPr, rollupParentProgress, type AuditCtx, type PrRow } from './service.js';
import { loadChain } from '../finance/loader.js';
import { figuresToJson } from '../finance/engine.js';
import { notifyPrSplit } from '../notifications/hooks.js';

const LOCKED = ['CLOSED', 'CANCELLED'];
const ACTIVE_TTMS = `('DRAFT','INTERNAL_REVIEW','RETURNED','INTERNAL_APPROVED','COMMITTEE_REVIEW','APPROVED')`;

function requireSplit(pr: PrRow) {
  if (!pr.can_split) throw forbidden('Missing permission pr.split on this record');
  if (LOCKED.includes(pr.status)) throw conflict('PR_LOCKED', `PR is ${pr.status}`);
}

/** Số lượng đã dùng của từng line: tách cho Child (Child chưa huỷ) và trong TTMS còn hiệu lực. */
export async function lineUsage(c: DbClient, lineIds: string[]) {
  if (!lineIds.length) return new Map<string, { split: string; in_ttms: string }>();
  const r = await c.query(
    `SELECT li.id,
            COALESCE((SELECT SUM(ch.quantity) FROM pr_line_items ch JOIN purchase_requests cp ON cp.id = ch.pr_id
                       WHERE ch.source_line_id = li.id AND ch.deleted_at IS NULL AND cp.deleted_at IS NULL AND cp.status <> 'CANCELLED'), 0) AS split,
            COALESCE((SELECT SUM(tl.quantity) FROM ttms_lines tl JOIN ttms t ON t.id = tl.ttms_id
                       WHERE tl.pr_line_id = li.id AND t.status IN ${ACTIVE_TTMS}), 0) AS in_ttms
       FROM pr_line_items li WHERE li.id = ANY($1::uuid[])`, [lineIds]);
  return new Map(r.rows.map((x) => [x.id as string, { split: String(x.split), in_ttms: String(x.in_ttms) }]));
}

export async function listLines(c: DbClient, prId: string) {
  const r = await c.query(
    `WITH u AS (
       SELECT li.id,
              COALESCE((SELECT SUM(ch.quantity) FROM pr_line_items ch JOIN purchase_requests cp ON cp.id = ch.pr_id
                         WHERE ch.source_line_id = li.id AND ch.deleted_at IS NULL AND cp.deleted_at IS NULL AND cp.status <> 'CANCELLED'), 0) AS split,
              COALESCE((SELECT SUM(tl.quantity) FROM ttms_lines tl JOIN ttms t ON t.id = tl.ttms_id
                         WHERE tl.pr_line_id = li.id AND t.status IN ${ACTIVE_TTMS}), 0) AS in_ttms
         FROM pr_line_items li WHERE li.pr_id = $1 AND li.deleted_at IS NULL)
     SELECT li.id, li.line_no, li.source_line_id, sl.line_no AS source_line_no, li.item_name, li.specification, li.uom, li.quantity,
            li.est_unit_price, li.est_amount, li.est_amount_vnd, li.category_id, c.name_vi AS category_name,
            li.catalog_item_id, ci.code AS catalog_item_code,
            li.oem, li.brand, li.model, li.sku, li.license_term, li.warranty_term, li.support_term,
            li.delivery_requirement, li.acceptance_requirement, li.remarks,
            u.split AS qty_split_to_children, u.in_ttms AS qty_in_ttms, (li.quantity - u.split - u.in_ttms) AS qty_available
       FROM pr_line_items li JOIN u ON u.id = li.id
       LEFT JOIN pr_line_items sl ON sl.id = li.source_line_id LEFT JOIN categories c ON c.id = li.category_id
       LEFT JOIN catalog_items ci ON ci.id = li.catalog_item_id
      ORDER BY li.line_no`, [prId]);
  return r.rows;
}

export interface LineInput {
  item_name: string; specification?: string | null; uom?: string; quantity: string; est_unit_price?: string; category_id?: string | null;
  catalog_item_id?: string | null;
  oem?: string | null; brand?: string | null; model?: string | null; sku?: string | null; license_term?: string | null;
  warranty_term?: string | null; support_term?: string | null; delivery_requirement?: string | null; acceptance_requirement?: string | null;
  remarks?: string | null;
}

/** Thông tin hàng hoá mở rộng (REQ-MN-012 G). Dòng PR con lấy theo dòng PR gốc. */
export const LINE_EXTRA = ['oem', 'brand', 'model', 'sku', 'license_term', 'warranty_term', 'support_term', 'delivery_requirement',
  'acceptance_requirement', 'remarks'] as const;

async function setLineExtra(c: DbClient, lineId: string, input: Partial<LineInput>, cascadeToChildren: boolean) {
  const keys = LINE_EXTRA.filter((k) => input[k] !== undefined);
  if (!keys.length) return;
  const params: unknown[] = [lineId];
  const sets = keys.map((k) => { params.push(input[k] ?? null); return `${k} = $${params.length}`; });
  await c.query(`UPDATE pr_line_items SET ${sets.join(', ')} WHERE id = $1`, params);
  if (cascadeToChildren) await c.query(`UPDATE pr_line_items SET ${sets.join(', ')} WHERE source_line_id = $1`, params);
}

async function assertCategory(c: DbClient, id: string | null | undefined) {
  if (!id) return;
  const r = await c.query('SELECT 1 FROM categories WHERE id = $1 AND is_active', [id]);
  if (!r.rowCount) throw badRequest('INVALID_CATEGORY', 'Unknown category');
}

export async function addLine(c: DbClient, p: Principal, prId: string, input: LineInput, ctx: AuditCtx) {
  const pr = await loadPr(c, p, prId, true);
  requireSplit(pr);
  if (pr.parent_id) throw conflict('CHILD_LINES_FROM_PARENT', 'Child PR lines are created by splitting the parent PR');
  await assertCategory(c, input.category_id);
  if (input.catalog_item_id) {
    const ci = await c.query('SELECT 1 FROM catalog_items WHERE id = $1 AND is_active', [input.catalog_item_id]);
    if (!ci.rowCount) throw badRequest('INVALID_CATALOG_ITEM', 'Unknown or inactive catalogue item');
  }
  const fx = (await c.query('SELECT fx_rate_to_vnd FROM purchase_requests WHERE id = $1', [prId])).rows[0].fx_rate_to_vnd;
  const no = await c.query('SELECT COALESCE(MAX(line_no), 0) + 1 AS n FROM pr_line_items WHERE pr_id = $1', [prId]);
  const r = await c.query(
    `INSERT INTO pr_line_items (pr_id, line_no, item_name, specification, uom, quantity, est_unit_price, est_amount, est_amount_vnd, category_id, created_by, catalog_item_id)
     VALUES ($1,$2,$3,$4,$5,$6::numeric,$7::numeric, ROUND($6::numeric * $7::numeric, 2), ROUND(ROUND($6::numeric * $7::numeric, 2) * $8::numeric, 0), $9, $10, $11)
     RETURNING id`,
    [prId, no.rows[0].n, input.item_name, input.specification ?? null, input.uom ?? 'unit', input.quantity, input.est_unit_price ?? '0',
     fx, input.category_id ?? pr.category_id ?? null, p.id, input.catalog_item_id ?? null]);
  await setLineExtra(c, r.rows[0].id, input, false);
  await writeAudit(c, { ...ctx, action: 'pr.line_added', entity: 'pr', entityId: prId, after: { line_id: r.rows[0].id, ...input } });
  return r.rows[0].id as string;
}

export async function updateLine(c: DbClient, p: Principal, prId: string, lineId: string, input: Partial<LineInput>, ctx: AuditCtx) {
  const pr = await loadPr(c, p, prId, true);
  requireSplit(pr);
  const cur = await c.query('SELECT * FROM pr_line_items WHERE id = $1 AND pr_id = $2 AND deleted_at IS NULL FOR UPDATE', [lineId, prId]);
  if (!cur.rowCount) throw notFound('Line item');
  const line = cur.rows[0];
  if (input.category_id !== undefined) await assertCategory(c, input.category_id);
  if (input.quantity !== undefined) {
    const u = (await lineUsage(c, [lineId])).get(lineId)!;
    const ok = await c.query('SELECT $1::numeric >= ($2::numeric + $3::numeric) AS ok', [input.quantity, u.split, u.in_ttms]);
    if (!ok.rows[0].ok) throw unprocessable('QTY_BELOW_USED', 'Quantity cannot be lower than the quantity already split or in TTMS', u);
    if (line.source_line_id) await assertChildQty(c, line.source_line_id, input.quantity, lineId);
  }
  if (line.source_line_id && input.est_unit_price !== undefined) throw conflict('CHILD_PRICE_FROM_PARENT', 'Child line price follows the parent line');
  if (line.source_line_id && LINE_EXTRA.some((k) => input[k] !== undefined)) throw conflict('CHILD_ITEM_FROM_PARENT', 'Child line item details follow the parent line');
  if (input.catalog_item_id !== undefined) {
    if (line.source_line_id) throw conflict('CHILD_ITEM_FROM_PARENT', 'Child line catalogue item follows the parent line');
    if (input.catalog_item_id) {
      const ci = await c.query('SELECT 1 FROM catalog_items WHERE id = $1 AND is_active', [input.catalog_item_id]);
      if (!ci.rowCount) throw badRequest('INVALID_CATALOG_ITEM', 'Unknown or inactive catalogue item');
    }
    await c.query('UPDATE pr_line_items SET catalog_item_id = $2 WHERE id = $1', [lineId, input.catalog_item_id]);
    // Dòng PR con kế thừa hàng hoá chuẩn của dòng cha
    await c.query('UPDATE pr_line_items SET catalog_item_id = $2 WHERE source_line_id = $1', [lineId, input.catalog_item_id]);
  }
  const fx = (await c.query('SELECT fx_rate_to_vnd FROM purchase_requests WHERE id = $1', [prId])).rows[0].fx_rate_to_vnd;
  await c.query(
    `UPDATE pr_line_items SET item_name = COALESCE($3, item_name), specification = CASE WHEN $4::boolean THEN $5 ELSE specification END,
            uom = COALESCE($6, uom), quantity = COALESCE($7::numeric, quantity), est_unit_price = COALESCE($8::numeric, est_unit_price),
            category_id = CASE WHEN $9::boolean THEN $10::uuid ELSE category_id END, updated_at = now()
      WHERE id = $1 AND pr_id = $2`,
    [lineId, prId, input.item_name ?? null, input.specification !== undefined, input.specification ?? null, input.uom ?? null,
     input.quantity ?? null, input.est_unit_price ?? null, input.category_id !== undefined, input.category_id ?? null]);
  await c.query(`UPDATE pr_line_items SET est_amount = ROUND(quantity * est_unit_price, 2),
                   est_amount_vnd = ROUND(ROUND(quantity * est_unit_price, 2) * $2::numeric, 0) WHERE id = $1`, [lineId, fx]);
  await setLineExtra(c, lineId, input, true);
  await writeAudit(c, { ...ctx, action: 'pr.line_updated', entity: 'pr', entityId: prId, before: { line_id: lineId, quantity: line.quantity, est_unit_price: line.est_unit_price, item_name: line.item_name }, after: { line_id: lineId, ...input } });
}

export async function deleteLine(c: DbClient, p: Principal, prId: string, lineId: string, ctx: AuditCtx) {
  const pr = await loadPr(c, p, prId, true);
  requireSplit(pr);
  const cur = await c.query('SELECT * FROM pr_line_items WHERE id = $1 AND pr_id = $2 AND deleted_at IS NULL FOR UPDATE', [lineId, prId]);
  if (!cur.rowCount) throw notFound('Line item');
  const used = await c.query(
    `SELECT EXISTS (SELECT 1 FROM pr_line_items ch WHERE ch.source_line_id = $1 AND ch.deleted_at IS NULL)
         OR EXISTS (SELECT 1 FROM ttms_lines tl WHERE tl.pr_line_id = $1) AS used`, [lineId]);
  if (used.rows[0].used) throw conflict('LINE_IN_USE', 'Line is used by a child PR or a TTMS and cannot be deleted');
  await c.query('UPDATE pr_line_items SET deleted_at = now() WHERE id = $1', [lineId]);
  await writeAudit(c, { ...ctx, action: 'pr.line_deleted', entity: 'pr', entityId: prId, before: cur.rows[0] });
}

/** Tổng SL các line Child tách từ sourceLine (kể cả SL mới của excludeLine) ≤ SL line Parent − SL Parent đã đưa vào TTMS. */
async function assertChildQty(c: DbClient, sourceLineId: string, newQty: string, excludeLineId: string | null) {
  const r = await c.query(
    `SELECT sl.quantity,
            COALESCE((SELECT SUM(ch.quantity) FROM pr_line_items ch JOIN purchase_requests cp ON cp.id = ch.pr_id
                       WHERE ch.source_line_id = sl.id AND ch.deleted_at IS NULL AND cp.deleted_at IS NULL AND cp.status <> 'CANCELLED'
                         AND ($2::uuid IS NULL OR ch.id <> $2::uuid)), 0) AS other_split,
            COALESCE((SELECT SUM(tl.quantity) FROM ttms_lines tl JOIN ttms t ON t.id = tl.ttms_id
                       WHERE tl.pr_line_id = sl.id AND t.status IN ${ACTIVE_TTMS}), 0) AS in_ttms
       FROM pr_line_items sl WHERE sl.id = $1`, [sourceLineId, excludeLineId]);
  const x = r.rows[0];
  const ok = await c.query('SELECT ($1::numeric + $2::numeric + $3::numeric) <= $4::numeric AS ok, ($4::numeric - $2::numeric - $3::numeric) AS avail',
    [newQty, x.other_split, x.in_ttms, x.quantity]);
  if (!ok.rows[0].ok) throw unprocessable('QTY_EXCEEDS_PARENT', 'Split quantity exceeds the available quantity of the parent line', { available: String(ok.rows[0].avail) });
}

export interface SplitInput {
  title: string; budget_amount: string; pic_id?: string | null; backup_pic_id?: string | null; deadline?: string | null;
  purchase_type?: string | null; priority?: string; lines: { source_line_id: string; quantity: string }[];
  split_criteria?: string; split_note?: string | null; pr_no?: string | null;
  contact_name?: string | null; contact_email?: string | null; contact_phone?: string | null;
}

/** Tách Parent PR thành Child PR. */
export async function splitChild(c: DbClient, p: Principal, parentId: string, input: SplitInput, ctx: AuditCtx) {
  const parent = await loadPr(c, p, parentId, true);
  requireSplit(parent);
  if (parent.parent_id) throw conflict('CHILD_DEPTH', 'A child PR cannot be split further');
  if (!input.lines.length) throw badRequest('LINES_REQUIRED', 'Select at least one parent line');
  const seen = new Set<string>();
  for (const l of input.lines) {
    if (seen.has(l.source_line_id)) throw badRequest('DUPLICATE_LINE', 'A parent line can appear only once');
    seen.add(l.source_line_id);
  }
  const src = await c.query('SELECT * FROM pr_line_items WHERE id = ANY($1::uuid[]) AND pr_id = $2 AND deleted_at IS NULL FOR UPDATE',
    [[...seen], parentId]);
  if (src.rowCount !== seen.size) throw badRequest('INVALID_LINE', 'All lines must belong to the parent PR');
  for (const l of input.lines) await assertChildQty(c, l.source_line_id, l.quantity, null);

  const fin = (await c.query('SELECT budget_amount_vnd, currency, fx_rate_to_vnd, pr_type, expense_type FROM purchase_requests WHERE id = $1', [parentId])).rows[0];
  const childVnd = BigInt((await c.query('SELECT ROUND($1::numeric * $2::numeric, 0) AS v', [input.budget_amount, fin.fx_rate_to_vnd])).rows[0].v);
  const siblings = BigInt((await c.query(
    `SELECT COALESCE(SUM(budget_amount_vnd), 0) AS s FROM purchase_requests WHERE parent_id = $1 AND deleted_at IS NULL AND status <> 'CANCELLED'`,
    [parentId])).rows[0].s);
  if (siblings + childVnd > BigInt(fin.budget_amount_vnd)) {
    throw unprocessable('CHILD_BUDGET_EXCEEDS_PARENT', 'Total child budgets exceed the parent budget',
      { parent_budget_vnd: String(fin.budget_amount_vnd), allocated_to_children_vnd: String(siblings), requested_vnd: String(childVnd) });
  }
  const child = await createPr(c, p, {
    title: input.title, pr_type: fin.pr_type, expense_type: fin.expense_type, priority: input.priority ?? parent.priority,
    project_id: parent.project_id, department_id: parent.department_id, category_id: parent.category_id,
    budget_amount: input.budget_amount, currency: fin.currency, deadline: input.deadline ?? parent.deadline,
    is_confidential: parent.is_confidential, requester_id: parent.requester_id, pic_id: input.pic_id ?? null,
    backup_pic_id: input.backup_pic_id ?? null, purchase_type: input.purchase_type ?? parent.purchase_type, package_type: parent.package_type ?? null,
    ttns_ref: parent.ttns_ref, business_owner_id: parent.business_owner_id, team_lead_id: parent.team_lead_id,
    required_delivery_date: parent.required_delivery_date,
    ttns_id: parent.ttns_id, budget_id: parent.budget_id, beneficiary_department_id: parent.beneficiary_department_id,
    technical_owner_id: parent.technical_owner_id, pr_no: input.pr_no ?? null,
    contact_name: input.contact_name ?? parent.contact_name, contact_email: input.contact_email ?? parent.contact_email,
    contact_phone: input.contact_phone ?? parent.contact_phone,
    split_criteria: input.split_criteria ?? 'LINE', split_note: input.split_note ?? null,
  }, ctx, { parentId });
  let no = 0;
  for (const l of input.lines) {
    const s = src.rows.find((x) => x.id === l.source_line_id)!;
    no++;
    await c.query(
      `INSERT INTO pr_line_items (pr_id, line_no, source_line_id, item_name, specification, uom, quantity, est_unit_price, est_amount, est_amount_vnd, category_id, created_by, catalog_item_id,
          oem, brand, model, sku, license_term, warranty_term, support_term, delivery_requirement, acceptance_requirement, remarks)
       VALUES ($1,$2,$3,$4,$5,$6,$7::numeric,$8::numeric, ROUND($7::numeric * $8::numeric, 2), ROUND(ROUND($7::numeric * $8::numeric, 2) * $9::numeric, 0), $10, $11, $12,
          $13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
      [child.id, no, s.id, s.item_name, s.specification, s.uom, l.quantity, s.est_unit_price, fin.fx_rate_to_vnd, s.category_id, p.id, s.catalog_item_id ?? null,
       s.oem, s.brand, s.model, s.sku, s.license_term, s.warranty_term, s.support_term, s.delivery_requirement, s.acceptance_requirement, s.remarks]);
  }
  await writeAudit(c, { ...ctx, action: 'pr.split', entity: 'pr', entityId: parentId, after: { child_id: child.id, child_code: child.code, budget_amount: input.budget_amount, lines: input.lines } });
  await notifyPrSplit(c, p, parentId, child.id);
  await rollupParentProgress(c, parentId, ctx);
  return child.id as string;
}

/** Ràng buộc ngân sách sau khi sửa budget: Child ≤ Parent; Parent ≥ tổng Child và ≥ tổng phân bổ kế hoạch... */
export async function assertBudgetConsistency(c: DbClient, prId: string) {
  const r = await c.query(
    `SELECT pr.parent_id, pr.budget_amount_vnd,
            COALESCE((SELECT SUM(ch.budget_amount_vnd) FROM purchase_requests ch WHERE ch.parent_id = pr.id AND ch.deleted_at IS NULL AND ch.status <> 'CANCELLED'), 0) AS children,
            COALESCE((SELECT SUM(l.allocated_amount_vnd) FROM pr_plan_links l WHERE l.pr_id = pr.id), 0) AS linked,
            (SELECT p.budget_amount_vnd FROM purchase_requests p WHERE p.id = pr.parent_id) AS parent_budget,
            COALESCE((SELECT SUM(s.budget_amount_vnd) FROM purchase_requests s WHERE s.parent_id = pr.parent_id AND s.deleted_at IS NULL AND s.status <> 'CANCELLED'), 0) AS siblings
       FROM purchase_requests pr WHERE pr.id = $1`, [prId]);
  const x = r.rows[0];
  const budget = BigInt(x.budget_amount_vnd);
  if (budget < BigInt(x.children)) throw unprocessable('BUDGET_BELOW_CHILDREN', 'Budget cannot be lower than the total of child PR budgets', { children_vnd: String(x.children) });
  if (budget < BigInt(x.linked)) throw unprocessable('BUDGET_BELOW_PLAN_ALLOCATION', 'Budget cannot be lower than the amount allocated from plan items', { allocated_vnd: String(x.linked) });
  if (x.parent_id && BigInt(x.siblings) > BigInt(x.parent_budget)) {
    throw unprocessable('CHILD_BUDGET_EXCEEDS_PARENT', 'Total child budgets exceed the parent budget', { parent_budget_vnd: String(x.parent_budget), children_vnd: String(x.siblings) });
  }
}

/** Liên kết PR gốc với hạng mục kế hoạch (tạo mới hoặc đổi số tiền). */
export async function setPlanLink(c: DbClient, p: Principal, prId: string, planId: string, amountVnd: string, ctx: AuditCtx) {
  const pr = await loadPr(c, p, prId, true);
  requireSplit(pr);
  if (pr.parent_id) throw conflict('CHILD_NO_PLAN_LINK', 'Only the parent (root) PR can be linked to plan items');
  const params = new SqlParams();
  const idP = params.add(planId);
  const plan = await c.query(`SELECT pi.id, pi.status, pi.approved_amount_vnd FROM plan_items pi
      WHERE pi.id = ${idP} AND pi.deleted_at IS NULL AND ${planScopeCond(p, 'plan.read', 'pi', params)} FOR UPDATE`, params.values);
  if (!plan.rowCount) throw notFound('Plan item');
  if (plan.rows[0].status !== 'APPROVED') throw conflict('PLAN_NOT_APPROVED', 'Only APPROVED plan items can be allocated');
  const amount = BigInt(amountVnd);
  if (amount <= 0n) throw badRequest('AMOUNT_REQUIRED', 'Allocated amount must be greater than 0');
  const others = BigInt((await c.query(
    `SELECT COALESCE(SUM(l.allocated_amount_vnd), 0) AS s FROM pr_plan_links l
       JOIN purchase_requests x ON x.id = l.pr_id AND x.deleted_at IS NULL AND x.status <> 'CANCELLED'
      WHERE l.plan_item_id = $1 AND l.pr_id <> $2`, [planId, prId])).rows[0].s);
  const approved = BigInt(plan.rows[0].approved_amount_vnd);
  if (others + amount > approved) {
    throw unprocessable('PLAN_BUDGET_EXCEEDED', 'Allocation exceeds the available plan budget', { available_vnd: String(approved - others) });
  }
  const prOthers = BigInt((await c.query('SELECT COALESCE(SUM(allocated_amount_vnd), 0) AS s FROM pr_plan_links WHERE pr_id = $1 AND plan_item_id <> $2', [prId, planId])).rows[0].s);
  const prBudget = BigInt((await c.query('SELECT budget_amount_vnd FROM purchase_requests WHERE id = $1', [prId])).rows[0].budget_amount_vnd);
  if (prOthers + amount > prBudget) {
    throw unprocessable('PR_ALLOCATION_EXCEEDS_BUDGET', 'Total plan allocations exceed the PR budget', { pr_budget_vnd: String(prBudget), other_allocations_vnd: String(prOthers) });
  }
  const before = await c.query('SELECT allocated_amount_vnd FROM pr_plan_links WHERE pr_id = $1 AND plan_item_id = $2', [prId, planId]);
  await c.query(
    `INSERT INTO pr_plan_links (pr_id, plan_item_id, allocated_amount_vnd, created_by) VALUES ($1,$2,$3,$4)
     ON CONFLICT (pr_id, plan_item_id) DO UPDATE SET allocated_amount_vnd = EXCLUDED.allocated_amount_vnd`,
    [prId, planId, amountVnd, p.id]);
  await writeAudit(c, { ...ctx, action: 'pr.plan_linked', entity: 'pr', entityId: prId, before: before.rows[0] ?? null, after: { plan_item_id: planId, allocated_amount_vnd: amountVnd } });
}

export async function removePlanLink(c: DbClient, p: Principal, prId: string, planId: string, ctx: AuditCtx) {
  const pr = await loadPr(c, p, prId, true);
  requireSplit(pr);
  const r = await c.query('DELETE FROM pr_plan_links WHERE pr_id = $1 AND plan_item_id = $2 RETURNING allocated_amount_vnd', [prId, planId]);
  if (!r.rowCount) throw notFound('Plan link');
  await writeAudit(c, { ...ctx, action: 'pr.plan_unlinked', entity: 'pr', entityId: prId, before: { plan_item_id: planId, ...r.rows[0] } });
}

/** Phần mở rộng hiển thị trong chi tiết PR: line items, PR con, liên kết kế hoạch, phân loại, số liệu tài chính (nếu có quyền). */
export async function prExtension(c: DbClient, p: Principal, pr: PrRow) {
  const lines = await listLines(c, pr.id);
  const params = new SqlParams();
  const parentP = params.add(pr.id);
  const children = await c.query(
    `SELECT pr.id, pr.code, pr.title, pr.status, pr.progress, pr.pic_id, u.full_name AS pic_name, pr.deadline,
            ${prAccessCond(p, 'pr.read', 'pr', params)} AS readable, pr.budget_amount_vnd
       FROM purchase_requests pr LEFT JOIN users u ON u.id = pr.pic_id
      WHERE pr.parent_id = ${parentP} AND pr.deleted_at IS NULL ORDER BY pr.code`, params.values);
  const lp = new SqlParams();
  const prP = lp.add(pr.id);
  const links = await c.query(
    `SELECT l.plan_item_id, l.allocated_amount_vnd, pi.code, pi.name, pi.fiscal_year, pi.plan_type, pi.status,
            ${planScopeCond(p, 'plan.read', 'pi', lp)} AS readable
       FROM pr_plan_links l JOIN plan_items pi ON pi.id = l.plan_item_id WHERE l.pr_id = ${prP} ORDER BY pi.code`, lp.values);
  const rootLinks = pr.parent_id
    ? (await c.query(`SELECT pi.plan_type FROM pr_plan_links l JOIN plan_items pi ON pi.id = l.plan_item_id WHERE l.pr_id = $1`, [pr.parent_id])).rows
    : links.rows;
  const classification = !rootLinks.length ? 'UNPLANNED' : rootLinks.some((l) => l.plan_type === 'ADDITIONAL') ? 'ADDITIONAL' : 'PLANNED';

  const showMoney = !!pr.can_view_financial;
  let figures: Record<string, string> | null = null;
  let progressRollup: number | null = null;
  if (showMoney) {
    const chain = await loadChain(c);
    const own = chain.byPrOwn.get(pr.id);
    const root = !pr.parent_id ? chain.byRoot.get(pr.id) : undefined;
    figures = {
      budget_vnd: String(pr.budget_amount_vnd ?? 0),
      ...figuresToJson(own ?? { inApproval: 0n, committed: 0n, ordered: 0n, paid: 0n }),
      ...(root ? Object.fromEntries(Object.entries(figuresToJson(root)).map(([k, v]) => [`total_${k}`, v])) : {}),
      allocated_to_children_vnd: String(children.rows.filter((x) => x.status !== 'CANCELLED').reduce((a, x) => a + BigInt(x.budget_amount_vnd), 0n)),
      plan_allocated_vnd: String(links.rows.reduce((a, x) => a + BigInt(x.allocated_amount_vnd), 0n)),
    };
  }
  // Tiến độ Parent = bình quân gia quyền theo ngân sách các Child chưa huỷ (nếu có Child).
  const active = children.rows.filter((x) => x.status !== 'CANCELLED');
  if (active.length) {
    const w = active.reduce((a, x) => a + BigInt(x.budget_amount_vnd), 0n);
    progressRollup = w > 0n
      ? Number(active.reduce((a, x) => a + BigInt(x.budget_amount_vnd) * BigInt(x.progress), 0n) / w)
      : Math.round(active.reduce((a, x) => a + x.progress, 0) / active.length);
  }
  return {
    lines: showMoney ? lines : lines.map((l) => ({ ...l, est_unit_price: null, est_amount: null, est_amount_vnd: null })),
    children: children.rows.map((ch) => ch.readable
      ? { id: ch.id, code: ch.code, title: ch.title, status: ch.status, progress: ch.progress, pic_name: ch.pic_name, deadline: ch.deadline, budget_amount_vnd: showMoney ? ch.budget_amount_vnd : null }
      : { id: null, code: ch.code, title: null, status: ch.status, progress: ch.progress, hidden: true }),
    plan_links: links.rows.map((l) => ({
      plan_item_id: l.plan_item_id, code: l.readable ? l.code : null, name: l.readable ? l.name : null, fiscal_year: l.fiscal_year,
      plan_type: l.plan_type, status: l.status, allocated_amount_vnd: showMoney ? l.allocated_amount_vnd : null,
    })),
    plan_classification: classification,
    figures,
    children_progress: progressRollup,
  };
}

/** Parent chỉ được đóng khi mọi Child đã CLOSED hoặc CANCELLED. */
export async function assertChildrenDone(c: DbClient, prId: string) {
  const r = await c.query(
    `SELECT code, status FROM purchase_requests WHERE parent_id = $1 AND deleted_at IS NULL AND status NOT IN ('CLOSED','CANCELLED')`, [prId]);
  if (r.rowCount) throw conflict('CHILDREN_OPEN', 'All child PRs must be closed or cancelled first', r.rows.map((x) => x.code));
}
