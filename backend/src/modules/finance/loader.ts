import type { DbClient } from '../../db/pool.js';
import { computeChain, type ChainInput, type ChainResult } from './engine.js';

/** Đọc dữ liệu thô từ DB rồi tính chuỗi số liệu (dữ liệu thật, không hard-code). */
export async function loadChain(c: DbClient): Promise<ChainResult> {
  return computeChain(await loadChainInput(c));
}

/** Dữ liệu thô của chuỗi số liệu (dùng khi cần cả quan hệ PR cha / con, ví dụ tổng hợp gói mua sắm). */
export async function loadChainInput(c: DbClient): Promise<ChainInput> {
  const [prs, links, lines, ttms, cls, pays] = await Promise.all([
    c.query(`SELECT id, parent_id FROM purchase_requests WHERE deleted_at IS NULL`),
    c.query(`SELECT l.pr_id, l.plan_item_id, l.allocated_amount_vnd
               FROM pr_plan_links l
               JOIN purchase_requests pr ON pr.id = l.pr_id AND pr.deleted_at IS NULL AND pr.status <> 'CANCELLED'
               JOIN plan_items pi ON pi.id = l.plan_item_id AND pi.deleted_at IS NULL`),
    c.query(`SELECT li.id, li.pr_id FROM pr_line_items li WHERE li.deleted_at IS NULL`),
    c.query(`SELECT tl.id, tl.pr_line_id, tl.total_vnd, t.status FROM ttms_lines tl JOIN ttms t ON t.id = tl.ttms_id`),
    c.query(`SELECT cl.id, cl.contract_id, cl.ttms_line_id, cl.total_vnd
               FROM contract_lines cl JOIN contracts ct ON ct.id = cl.contract_id
              WHERE ct.deleted_at IS NULL AND ct.status <> 'CANCELLED'`),
    c.query(`SELECT m.contract_id, p.amount_vnd, p.payment_type
               FROM payments p JOIN payment_milestones m ON m.id = p.milestone_id
               JOIN contracts ct ON ct.id = m.contract_id AND ct.deleted_at IS NULL
              WHERE p.status = 'PAID'`),
  ]);
  const input: ChainInput = {
    prParent: new Map(prs.rows.map((r) => [r.id, r.parent_id])),
    links: links.rows.map((r) => ({ prId: r.pr_id, planId: r.plan_item_id, allocated: BigInt(r.allocated_amount_vnd) })),
    lineToPr: new Map(lines.rows.map((r) => [r.id, r.pr_id])),
    ttmsLines: ttms.rows.map((r) => ({ id: r.id, prLineId: r.pr_line_id, totalVnd: BigInt(r.total_vnd), status: r.status })),
    contractLines: cls.rows.map((r) => ({ id: r.id, contractId: r.contract_id, ttmsLineId: r.ttms_line_id, totalVnd: BigInt(r.total_vnd) })),
    payments: pays.rows.map((r) => ({ contractId: r.contract_id, amountVnd: BigInt(r.amount_vnd), type: r.payment_type })),
  };
  return input;
}
