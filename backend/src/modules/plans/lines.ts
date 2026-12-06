import type { DbClient } from '../../db/pool.js';
import { conflict, forbidden, notFound } from '../../core/errors.js';
import { writeAudit } from '../../core/audit.js';
import type { Principal } from '../../core/rbac/policy.js';
import type { AuditCtx } from '../pr/service.js';
import { loadPlan } from './service.js';

/**
 * Chi tiết hạng mục (Line Items / BOM) của gói kế hoạch, REQ-MN-008.
 * Tổng dòng là ước tính chi tiết của gói, tính theo nguyên tệ của gói; KHÔNG cộng thêm vào ngân sách gói hay ngân sách gốc.
 * Thành tiền tính ở máy chủ bằng numeric của PostgreSQL (không dùng float).
 */

export const LINE_TOTAL_SQL = (q: string, price: string, disc: string, vat: string) =>
  `ROUND(${q}::numeric * ${price}::numeric * (100 - ${disc}::numeric) / 100 * (100 + ${vat}::numeric) / 100, 2)`;

const LOCKED_STATUSES = ['CANCELLED', 'CLOSED', 'CARRIED_FORWARD'];

export interface LineInput {
  description?: string; brand?: string | null; model?: string | null; sku?: string | null; specification?: string | null;
  uom?: string; quantity?: string; unit_price?: string; discount_pct?: string; vat_rate?: string; notes?: string | null;
}

export async function listLines(c: DbClient, planId: string) {
  const r = await c.query(
    `SELECT id, line_no, description, brand, model, sku, specification, uom, quantity, unit_price, discount_pct, vat_rate, line_total,
            notes, version, created_at, updated_at
       FROM plan_item_lines WHERE plan_item_id = $1 AND deleted_at IS NULL ORDER BY line_no`, [planId]);
  const total = await c.query(`SELECT COALESCE(SUM(line_total), 0)::text AS t FROM plan_item_lines WHERE plan_item_id = $1 AND deleted_at IS NULL`, [planId]);
  return { lines: r.rows, lines_total: total.rows[0].t as string };
}

async function editablePlan(c: DbClient, p: Principal, planId: string) {
  const plan = await loadPlan(c, p, planId, true);
  if (!plan.can_update) throw forbidden('Missing permission plan.update on this record');
  if (LOCKED_STATUSES.includes(plan.status)) throw conflict('PLAN_LOCKED', `Plan item is ${plan.status}`);
  return plan;
}

export async function addLine(c: DbClient, p: Principal, planId: string, input: Required<Pick<LineInput, 'description' | 'uom' | 'quantity' | 'unit_price'>> & LineInput, ctx: AuditCtx) {
  await editablePlan(c, p, planId);
  const no = (await c.query('SELECT COALESCE(MAX(line_no), 0) + 1 AS n FROM plan_item_lines WHERE plan_item_id = $1 AND deleted_at IS NULL', [planId])).rows[0].n;
  const disc = input.discount_pct ?? '0';
  const vat = input.vat_rate ?? '0';
  const r = await c.query(
    `INSERT INTO plan_item_lines (plan_item_id, line_no, description, brand, model, sku, specification, uom, quantity, unit_price,
                                  discount_pct, vat_rate, line_total, notes, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$10::numeric,$11::numeric,$12::numeric,${LINE_TOTAL_SQL('$9', '$10', '$11', '$12')},$13,$14,$14)
     RETURNING id, line_total`,
    [planId, no, input.description.trim(), input.brand ?? null, input.model ?? null, input.sku ?? null, input.specification ?? null,
     input.uom.trim(), input.quantity, input.unit_price, disc, vat, input.notes ?? null, p.id]);
  await writeAudit(c, { ...ctx, action: 'plan.line_added', entity: 'plan', entityId: planId,
    after: { line_id: r.rows[0].id, line_no: no, ...input, line_total: r.rows[0].line_total } });
  return r.rows[0].id as string;
}

const LINE_FIELDS = ['description', 'brand', 'model', 'sku', 'specification', 'uom', 'quantity', 'unit_price', 'discount_pct', 'vat_rate', 'notes'] as const;
const NUMERIC = new Set(['quantity', 'unit_price', 'discount_pct', 'vat_rate']);

export async function updateLine(c: DbClient, p: Principal, planId: string, lineId: string, input: LineInput & { version: number }, ctx: AuditCtx) {
  await editablePlan(c, p, planId);
  const cur = await c.query('SELECT * FROM plan_item_lines WHERE id = $1 AND plan_item_id = $2 AND deleted_at IS NULL FOR UPDATE', [lineId, planId]);
  if (!cur.rowCount) throw notFound('Line');
  const line = cur.rows[0];
  if (line.version !== input.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: line.version });
  const changes: Record<string, unknown> = {};
  for (const f of LINE_FIELDS) {
    const v = input[f];
    if (v === undefined) continue;
    const same = NUMERIC.has(f) ? (await c.query('SELECT $1::numeric = $2::numeric AS s', [v, line[f]])).rows[0].s : (v ?? null) === (line[f] ?? null);
    if (!same) changes[f] = typeof v === 'string' && !NUMERIC.has(f) ? v.trim() : v;
  }
  if (!Object.keys(changes).length) return;
  const vals: unknown[] = [lineId];
  const sets: string[] = [];
  for (const [k, v] of Object.entries(changes)) { vals.push(v); sets.push(`${k} = $${vals.length}${NUMERIC.has(k) ? '::numeric' : ''}`); }
  vals.push(p.id);
  sets.push(`updated_by = $${vals.length}`, 'updated_at = now()', 'version = version + 1');
  // Thành tiền tính lại từ giá trị sau cập nhật (tham chiếu cột trong cùng câu lệnh dùng giá trị cũ, nên tính ở bước 2).
  await c.query(`UPDATE plan_item_lines SET ${sets.join(', ')} WHERE id = $1`, vals);
  const t = await c.query(`UPDATE plan_item_lines SET line_total = ${LINE_TOTAL_SQL('quantity', 'unit_price', 'discount_pct', 'vat_rate')} WHERE id = $1 RETURNING line_total`, [lineId]);
  await writeAudit(c, { ...ctx, action: 'plan.line_updated', entity: 'plan', entityId: planId,
    before: { line_id: lineId, ...Object.fromEntries(Object.keys(changes).map((k) => [k, line[k]])), line_total: line.line_total },
    after: { line_id: lineId, ...changes, line_total: t.rows[0].line_total } });
}

export async function deleteLine(c: DbClient, p: Principal, planId: string, lineId: string, version: number, ctx: AuditCtx) {
  await editablePlan(c, p, planId);
  const cur = await c.query('SELECT * FROM plan_item_lines WHERE id = $1 AND plan_item_id = $2 AND deleted_at IS NULL FOR UPDATE', [lineId, planId]);
  if (!cur.rowCount) throw notFound('Line');
  if (cur.rows[0].version !== version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: cur.rows[0].version });
  await c.query('UPDATE plan_item_lines SET deleted_at = now(), updated_by = $2, updated_at = now() WHERE id = $1', [lineId, p.id]);
  await writeAudit(c, { ...ctx, action: 'plan.line_deleted', entity: 'plan', entityId: planId, before: cur.rows[0] });
}
