import type { DbClient } from '../../db/pool.js';
import { activePayload } from '../config/service.js';
import { DEFAULT_COST_AVOIDANCE, type FinancePolicyPayload } from '../config/documents.js';

/**
 * NCC đủ điều kiện theo ngành hàng (REQ-MN-018, Phase MN-4b): có bản ghi vendor_categories APPROVED, còn hiệu lực,
 * cho đúng ngành hàng của RFx hoặc một ngành hàng cha của nó. RFx chưa có ngành hàng thì không kiểm tra (eligible = null).
 */
export async function vendorEligibility(c: DbClient, vendorId: string, categoryId: string | null): Promise<{ eligible: boolean | null; category_id: string | null }> {
  if (!categoryId) return { eligible: null, category_id: null };
  const r = await c.query(
    `WITH RECURSIVE anc AS (
       SELECT id, parent_id, 0 AS depth FROM categories WHERE id = $2
       UNION ALL SELECT p.id, p.parent_id, a.depth + 1 FROM categories p JOIN anc a ON p.id = a.parent_id WHERE a.depth < 10
     )
     SELECT vc.category_id FROM vendor_categories vc JOIN anc ON anc.id = vc.category_id
      WHERE vc.vendor_id = $1 AND vc.status = 'APPROVED' AND (vc.valid_until IS NULL OR vc.valid_until >= CURRENT_DATE)
      ORDER BY anc.depth LIMIT 1`, [vendorId, categoryId]);
  return r.rowCount ? { eligible: true, category_id: r.rows[0].category_id } : { eligible: false, category_id: null };
}

/** Chính sách chi phí tránh được đang hiệu lực (FINANCE_POLICY / COST_AVOIDANCE); chưa publish thì dùng mặc định. */
export async function costAvoidancePolicy(c: DbClient): Promise<FinancePolicyPayload & { source: string }> {
  const a = await activePayload(c, 'FINANCE_POLICY', { entity: 'COST_AVOIDANCE' });
  if (!a) return { ...DEFAULT_COST_AVOIDANCE, source: 'DEFAULT' };
  return { ...DEFAULT_COST_AVOIDANCE, ...(a.payload as FinancePolicyPayload), source: `${a.code} v${a.version_no}` };
}
