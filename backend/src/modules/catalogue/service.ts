/**
 * Danh mục hàng hoá chuẩn và Hạng mục mua sắm theo năm.
 * - Hạng mục năm là duy nhất cho mỗi năm, có vòng đời DRAFT -> SUBMITTED -> APPROVED (maker-checker), trả lại kèm lý do.
 * - Đơn vị chỉ đăng ký kế hoạch theo hàng hoá chuẩn có trong hạng mục ĐÃ DUYỆT, đúng phạm vi đơn vị (Hội sở / Đơn vị kinh doanh / Toàn hàng).
 * - Không xoá / bỏ hàng hoá đã được dòng kế hoạch của năm sử dụng.
 */
import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { scopeOf, type Principal } from '../../core/rbac/policy.js';
import { writeAudit } from '../../core/audit.js';
import type { AuditCtx } from '../pr/service.js';
import { toCents } from '../../core/money.js';

export const UNIT_SCOPES = ['HEAD_OFFICE', 'BRANCH', 'ALL'] as const;
export type UnitScope = (typeof UNIT_SCOPES)[number];
export const CATALOGUE_ACTIONS = ['submit', 'approve', 'return', 'reopen'] as const;

export function requireManage(p: Principal) {
  if (scopeOf(p, 'catalogue.manage') !== 'all') throw forbidden('Missing permission catalogue.manage');
}
function requireApprove(p: Principal) {
  if (scopeOf(p, 'catalogue.approve') !== 'all') throw forbidden('Missing permission catalogue.approve');
}
export function requireRead(p: Principal) {
  if (!scopeOf(p, 'plan.read') && !scopeOf(p, 'catalogue.manage') && !scopeOf(p, 'catalogue.approve')) throw forbidden('Missing permission plan.read');
}

// ---------------- Hàng hoá chuẩn ----------------

export interface ItemInput {
  code?: string; name?: string; category_id?: string | null; uom?: string; reference_price?: string; asset_class?: string;
  purchase_mode?: string; default_vendor_id?: string | null; procurement_pic_id?: string | null; specification?: string | null; is_active?: boolean;
}

async function assertItemRefs(c: DbClient, b: ItemInput) {
  if (b.category_id && !(await c.query('SELECT 1 FROM categories WHERE id = $1 AND is_active', [b.category_id])).rowCount) throw badRequest('INVALID_CATEGORY', 'Unknown category');
  if (b.default_vendor_id && !(await c.query(`SELECT 1 FROM vendors WHERE id = $1 AND status IN ('ACTIVE', 'CONDITIONAL')`, [b.default_vendor_id])).rowCount) throw badRequest('INVALID_VENDOR', 'Default vendor must be active');
  if (b.procurement_pic_id && !(await c.query(`SELECT 1 FROM users WHERE id = $1 AND status = 'active' AND deleted_at IS NULL`, [b.procurement_pic_id])).rowCount) throw badRequest('INVALID_USER', 'Procurement PIC must be an active user');
}

export async function createItem(c: DbClient, p: Principal, b: ItemInput & { code: string; name: string }, ctx: AuditCtx) {
  requireManage(p);
  await assertItemRefs(c, b);
  if ((await c.query('SELECT 1 FROM catalog_items WHERE lower(code) = lower($1)', [b.code])).rowCount) throw conflict('DUPLICATE_CODE', 'Item code already exists');
  const r = await c.query(
    `INSERT INTO catalog_items (code, name, category_id, uom, reference_price, asset_class, purchase_mode, default_vendor_id, procurement_pic_id, specification, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5::numeric,$6,$7,$8,$9,$10,$11,$11) RETURNING id`,
    [b.code, b.name, b.category_id ?? null, b.uom ?? 'unit', b.reference_price ?? '0', b.asset_class ?? 'OTHER', b.purchase_mode ?? 'CENTRALIZED',
     b.default_vendor_id ?? null, b.procurement_pic_id ?? null, b.specification ?? null, p.id]);
  await writeAudit(c, { ...ctx, action: 'catalogue.item_created', entity: 'catalog_item', entityId: r.rows[0].id, after: b });
  return r.rows[0].id as string;
}

const ITEM_FIELDS = ['name', 'category_id', 'uom', 'reference_price', 'asset_class', 'purchase_mode', 'default_vendor_id', 'procurement_pic_id', 'specification', 'is_active'] as const;

export async function updateItem(c: DbClient, p: Principal, id: string, b: ItemInput & { version: number }, ctx: AuditCtx) {
  requireManage(p);
  const cur = await c.query('SELECT * FROM catalog_items WHERE id = $1 FOR UPDATE', [id]);
  if (!cur.rowCount) throw notFound('Catalogue item');
  const it = cur.rows[0];
  if (it.version !== b.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: it.version });
  await assertItemRefs(c, b);
  const vals: unknown[] = [id]; const sets: string[] = []; const before: Record<string, unknown> = {}; const after: Record<string, unknown> = {};
  for (const f of ITEM_FIELDS) {
    if (b[f] === undefined || String(b[f]) === String(it[f])) continue;
    vals.push(b[f]); sets.push(`${f} = $${vals.length}${f === 'reference_price' ? '::numeric' : ''}`); before[f] = it[f]; after[f] = b[f];
  }
  if (!sets.length) return;
  vals.push(p.id);
  await c.query(`UPDATE catalog_items SET ${sets.join(', ')}, updated_by = $${vals.length}, updated_at = now(), version = version + 1 WHERE id = $1`, vals);
  await writeAudit(c, { ...ctx, action: 'catalogue.item_updated', entity: 'catalog_item', entityId: id, before, after });
}

export async function listItems(c: DbClient, q: { q?: string; category_id?: string; active?: boolean }) {
  const vals: unknown[] = []; const where: string[] = ['TRUE'];
  if (q.q) { vals.push(`%${q.q}%`); where.push(`(ci.code ILIKE $${vals.length} OR ci.name ILIKE $${vals.length})`); }
  if (q.category_id) { vals.push(q.category_id); where.push(`ci.category_id = $${vals.length}`); }
  if (q.active !== undefined) { vals.push(q.active); where.push(`ci.is_active = $${vals.length}`); }
  const r = await c.query(
    `SELECT ci.id, ci.code, ci.name, ci.category_id, c.code AS category_code, c.name_vi AS category_name, ci.uom, ci.reference_price,
            ci.asset_class, ci.purchase_mode, ci.default_vendor_id, v.name AS default_vendor_name, ci.procurement_pic_id, u.full_name AS procurement_pic_name,
            ci.specification, ci.is_active, ci.version, ci.updated_at
       FROM catalog_items ci LEFT JOIN categories c ON c.id = ci.category_id LEFT JOIN vendors v ON v.id = ci.default_vendor_id
       LEFT JOIN users u ON u.id = ci.procurement_pic_id
      WHERE ${where.join(' AND ')} ORDER BY ci.code LIMIT 2000`, vals);
  return r.rows;
}

// ---------------- Hạng mục mua sắm theo năm ----------------

export interface CatalogueLine { catalog_item_id: string; unit_scope: UnitScope; unit_price?: string }

/** Chuẩn hoá danh sách: loại dòng trùng (cùng hàng hoá + phạm vi), kiểm tra hàng hoá còn hoạt động, đơn giá mặc định = đơn giá tham khảo. */
async function normaliseLines(c: DbClient, lines: CatalogueLine[]) {
  const seen = new Set<string>(); const out: Required<CatalogueLine>[] = []; let duplicates = 0;
  const ids = [...new Set(lines.map((l) => l.catalog_item_id))];
  const items = new Map((await c.query('SELECT id, reference_price, is_active FROM catalog_items WHERE id = ANY($1::uuid[])', [ids])).rows.map((r) => [r.id, r]));
  for (const l of lines) {
    const it = items.get(l.catalog_item_id);
    if (!it || !it.is_active) throw badRequest('INVALID_CATALOG_ITEM', `Unknown or inactive item ${l.catalog_item_id}`);
    const k = `${l.catalog_item_id}|${l.unit_scope}`;
    if (seen.has(k)) { duplicates++; continue; }
    seen.add(k);
    const price = l.unit_price ?? String(it.reference_price);
    toCents(price);
    out.push({ catalog_item_id: l.catalog_item_id, unit_scope: l.unit_scope, unit_price: price });
  }
  return { lines: out, duplicates };
}

async function writeLines(c: DbClient, catalogueId: string, lines: Required<CatalogueLine>[]) {
  await c.query('DELETE FROM procurement_catalogue_items WHERE catalogue_id = $1', [catalogueId]);
  for (const [i, l] of lines.entries()) {
    await c.query(`INSERT INTO procurement_catalogue_items (catalogue_id, catalog_item_id, unit_scope, unit_price, sort_order) VALUES ($1,$2,$3,$4::numeric,$5)`,
      [catalogueId, l.catalog_item_id, l.unit_scope, l.unit_price, i + 1]);
  }
}

/** Hàng hoá của hạng mục đang được dòng kế hoạch (chưa xoá) cùng năm sử dụng. */
async function itemsInUse(c: DbClient, year: number): Promise<Set<string>> {
  const r = await c.query(`SELECT DISTINCT catalog_item_id FROM plan_items WHERE fiscal_year = $1 AND catalog_item_id IS NOT NULL AND deleted_at IS NULL`, [year]);
  return new Set(r.rows.map((x) => x.catalog_item_id));
}

export async function createCatalogue(c: DbClient, p: Principal, b: { fiscal_year: number; name?: string; notes?: string | null; items: CatalogueLine[] }, ctx: AuditCtx) {
  requireManage(p);
  if ((await c.query('SELECT 1 FROM procurement_catalogues WHERE fiscal_year = $1', [b.fiscal_year])).rowCount) {
    throw conflict('CATALOGUE_YEAR_EXISTS', `A procurement catalogue for ${b.fiscal_year} already exists`);
  }
  const { lines, duplicates } = await normaliseLines(c, b.items);
  const r = await c.query(
    `INSERT INTO procurement_catalogues (fiscal_year, name, notes, created_by, updated_by) VALUES ($1,$2,$3,$4,$4) RETURNING id`,
    [b.fiscal_year, b.name?.trim() || `Hạng mục mua sắm năm ${b.fiscal_year}`, b.notes ?? null, p.id]);
  await writeLines(c, r.rows[0].id, lines);
  await writeAudit(c, { ...ctx, action: 'catalogue.created', entity: 'procurement_catalogue', entityId: r.rows[0].id, after: { fiscal_year: b.fiscal_year, items: lines.length, duplicates_removed: duplicates } });
  return { id: r.rows[0].id as string, duplicates_removed: duplicates };
}

async function loadCatalogue(c: DbClient, id: string, forUpdate = false) {
  const r = await c.query(`SELECT * FROM procurement_catalogues WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`, [id]);
  if (!r.rowCount) throw notFound('Procurement catalogue');
  return r.rows[0];
}

export async function replaceCatalogueItems(c: DbClient, p: Principal, id: string, b: { version: number; items: CatalogueLine[]; name?: string; notes?: string | null }, ctx: AuditCtx) {
  requireManage(p);
  const cat = await loadCatalogue(c, id, true);
  if (cat.version !== b.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: cat.version });
  if (cat.status !== 'DRAFT') throw conflict('CATALOGUE_LOCKED', `The catalogue is ${cat.status}; reopen it before editing`);
  const { lines, duplicates } = await normaliseLines(c, b.items);
  const used = await itemsInUse(c, cat.fiscal_year);
  const keep = new Set(lines.map((l) => l.catalog_item_id));
  const removedInUse = [...used].filter((x) => !keep.has(x));
  if (removedInUse.length) throw conflict('ITEM_IN_USE', 'Items already used by plan lines of this year cannot be removed', removedInUse);
  const before = (await c.query('SELECT catalog_item_id, unit_scope, unit_price FROM procurement_catalogue_items WHERE catalogue_id = $1 ORDER BY sort_order', [id])).rows;
  await writeLines(c, id, lines);
  await c.query(`UPDATE procurement_catalogues SET name = COALESCE($2, name), notes = CASE WHEN $3::boolean THEN $4 ELSE notes END,
                   updated_by = $5, updated_at = now(), version = version + 1 WHERE id = $1`,
    [id, b.name?.trim() || null, b.notes !== undefined, b.notes ?? null, p.id]);
  await writeAudit(c, { ...ctx, action: 'catalogue.items_replaced', entity: 'procurement_catalogue', entityId: id, before: { items: before }, after: { items: lines, duplicates_removed: duplicates } });
  return { duplicates_removed: duplicates };
}

export async function catalogueAction(c: DbClient, p: Principal, id: string, b: { action: (typeof CATALOGUE_ACTIONS)[number]; version: number; comment?: string }, ctx: AuditCtx) {
  const cat = await loadCatalogue(c, id, true);
  if (cat.version !== b.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: cat.version });
  const from = cat.status as string;
  let to = from;
  const sets: string[] = []; const vals: unknown[] = [id];
  switch (b.action) {
    case 'submit': {
      requireManage(p);
      if (from !== 'DRAFT') throw conflict('INVALID_TRANSITION', `Cannot submit from ${from}`);
      const n = await c.query('SELECT count(*)::int AS n FROM procurement_catalogue_items WHERE catalogue_id = $1', [id]);
      if (!n.rows[0].n) throw badRequest('CATALOGUE_EMPTY', 'Add at least one item before submitting');
      vals.push(p.id); sets.push(`submitted_by = $${vals.length}`, 'return_reason = NULL');
      to = 'SUBMITTED';
      break;
    }
    case 'approve':
      requireApprove(p);
      if (from !== 'SUBMITTED') throw conflict('INVALID_TRANSITION', `Cannot approve from ${from}`);
      if (cat.created_by === p.id || cat.submitted_by === p.id) throw forbidden('Maker-checker: the preparer cannot approve this catalogue', 'MAKER_CHECKER');
      vals.push(p.id); sets.push(`approved_by = $${vals.length}`, 'approved_at = now()');
      to = 'APPROVED';
      break;
    case 'return':
      requireApprove(p);
      if (from !== 'SUBMITTED') throw conflict('INVALID_TRANSITION', `Cannot return from ${from}`);
      if (!b.comment || b.comment.trim().length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required');
      vals.push(b.comment.trim()); sets.push(`return_reason = $${vals.length}`);
      to = 'DRAFT';
      break;
    case 'reopen':
      requireApprove(p);
      if (from !== 'APPROVED') throw conflict('INVALID_TRANSITION', `Cannot reopen from ${from}`);
      if (!b.comment || b.comment.trim().length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required');
      sets.push('approved_by = NULL', 'approved_at = NULL');
      to = 'DRAFT';
      break;
  }
  vals.push(to); sets.push(`status = $${vals.length}`);
  vals.push(p.id); sets.push(`updated_by = $${vals.length}`);
  await c.query(`UPDATE procurement_catalogues SET ${sets.join(', ')}, updated_at = now(), version = version + 1 WHERE id = $1`, vals);
  await writeAudit(c, { ...ctx, action: `catalogue.${b.action}`, entity: 'procurement_catalogue', entityId: id, before: { status: from }, after: { status: to, comment: b.comment ?? null } });
}

export async function copyCatalogue(c: DbClient, p: Principal, id: string, toYear: number, ctx: AuditCtx) {
  requireManage(p);
  const src = await loadCatalogue(c, id);
  const lines = (await c.query(
    `SELECT pci.catalog_item_id, pci.unit_scope, pci.unit_price::text AS unit_price FROM procurement_catalogue_items pci
       JOIN catalog_items ci ON ci.id = pci.catalog_item_id AND ci.is_active WHERE pci.catalogue_id = $1 ORDER BY pci.sort_order`, [id])).rows;
  const r = await createCatalogue(c, p, { fiscal_year: toYear, notes: `Sao chép từ hạng mục năm ${src.fiscal_year}`, items: lines }, ctx);
  await writeAudit(c, { ...ctx, action: 'catalogue.copied', entity: 'procurement_catalogue', entityId: r.id, after: { from_year: src.fiscal_year, to_year: toYear, items: lines.length } });
  return r.id;
}

export async function deleteCatalogue(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  requireManage(p);
  const cat = await loadCatalogue(c, id, true);
  if (cat.status === 'APPROVED') throw conflict('CATALOGUE_LOCKED', 'An approved catalogue cannot be deleted');
  if ((await itemsInUse(c, cat.fiscal_year)).size) throw conflict('CATALOGUE_IN_USE', 'Plan lines already use this catalogue; it cannot be deleted');
  await c.query('DELETE FROM procurement_catalogues WHERE id = $1', [id]);
  await writeAudit(c, { ...ctx, action: 'catalogue.deleted', entity: 'procurement_catalogue', entityId: id, before: { fiscal_year: cat.fiscal_year, status: cat.status } });
}

export async function listCatalogues(c: DbClient, q: { year?: number; status?: string }) {
  const vals: unknown[] = []; const where = ['TRUE'];
  if (q.year) { vals.push(q.year); where.push(`pc.fiscal_year = $${vals.length}`); }
  if (q.status) { vals.push(q.status); where.push(`pc.status = $${vals.length}`); }
  const r = await c.query(
    `SELECT pc.id, pc.fiscal_year, pc.name, pc.status, pc.return_reason, pc.approved_at, au.full_name AS approved_by_name, pc.version, pc.updated_at,
            (SELECT count(*)::int FROM procurement_catalogue_items x WHERE x.catalogue_id = pc.id) AS item_count
       FROM procurement_catalogues pc LEFT JOIN users au ON au.id = pc.approved_by
      WHERE ${where.join(' AND ')} ORDER BY pc.fiscal_year DESC`, vals);
  return r.rows;
}

export async function catalogueDetail(c: DbClient, id: string) {
  const cat = await loadCatalogue(c, id);
  const [items, used] = await Promise.all([
    c.query(`SELECT pci.id, pci.catalog_item_id, ci.code, ci.name, ci.uom, ci.asset_class, ci.purchase_mode, pci.unit_scope, pci.unit_price,
                    ci.reference_price, u.full_name AS procurement_pic_name, v.name AS default_vendor_name
               FROM procurement_catalogue_items pci JOIN catalog_items ci ON ci.id = pci.catalog_item_id
               LEFT JOIN users u ON u.id = ci.procurement_pic_id LEFT JOIN vendors v ON v.id = ci.default_vendor_id
              WHERE pci.catalogue_id = $1 ORDER BY pci.sort_order`, [id]),
    itemsInUse(c, cat.fiscal_year),
  ]);
  return { ...cat, items: items.rows.map((i) => ({ ...i, in_use: used.has(i.catalog_item_id) })) };
}

/** Hàng hoá đơn vị được phép đăng ký trong năm (hạng mục đã duyệt, đúng phạm vi đơn vị). */
export async function availableItems(c: DbClient, year: number, departmentId: string) {
  const r = await c.query(
    `SELECT DISTINCT ON (ci.id) ci.id AS catalog_item_id, ci.code, ci.name, ci.uom, ci.asset_class, ci.purchase_mode, ci.category_id,
            pci.unit_price, pci.unit_scope, u.full_name AS procurement_pic_name
       FROM procurement_catalogues pc JOIN procurement_catalogue_items pci ON pci.catalogue_id = pc.id
       JOIN catalog_items ci ON ci.id = pci.catalog_item_id AND ci.is_active
       JOIN departments d ON d.id = $2
       LEFT JOIN users u ON u.id = ci.procurement_pic_id
      WHERE pc.fiscal_year = $1 AND pc.status = 'APPROVED'
        AND (pci.unit_scope = 'ALL' OR pci.unit_scope = CASE WHEN EXISTS (SELECT 1 FROM org_unit_types ut WHERE ut.code = d.unit_type AND ut.is_branch) THEN 'BRANCH' ELSE 'HEAD_OFFICE' END)
      ORDER BY ci.id, (pci.unit_scope = 'ALL')`, [year, departmentId]);
  return r.rows.sort((a, b) => a.code.localeCompare(b.code));
}

/** Nhập hàng hoá vào hạng mục DRAFT theo mã: tất cả hoặc không, lỗi báo số dòng. Dòng trùng được bỏ qua. */
export async function importCatalogueRows(c: DbClient, p: Principal, id: string, b: { version: number; rows: { item_code: string; unit_scope: UnitScope; unit_price?: string }[] }, ctx: AuditCtx) {
  requireManage(p);
  const cat = await loadCatalogue(c, id, true);
  if (cat.status !== 'DRAFT') throw conflict('CATALOGUE_LOCKED', `The catalogue is ${cat.status}; reopen it before editing`);
  const codes = new Map((await c.query('SELECT id, lower(code) AS code FROM catalog_items WHERE is_active')).rows.map((r) => [r.code, r.id]));
  const existing = (await c.query('SELECT catalog_item_id, unit_scope, unit_price::text AS unit_price FROM procurement_catalogue_items WHERE catalogue_id = $1 ORDER BY sort_order', [id])).rows;
  const added: CatalogueLine[] = [];
  for (const [i, row] of b.rows.entries()) {
    const itemId = codes.get(row.item_code.trim().toLowerCase());
    if (!itemId) throw badRequest('IMPORT_ROW_FAILED', `Row ${i + 1}: unknown or inactive item code ${row.item_code}`, { row: i + 1 });
    added.push({ catalog_item_id: itemId, unit_scope: row.unit_scope, unit_price: row.unit_price });
  }
  const r = await replaceCatalogueItems(c, p, id, { version: b.version, items: [...existing, ...added] }, ctx);
  return { imported: added.length - r.duplicates_removed, duplicates_removed: r.duplicates_removed };
}
