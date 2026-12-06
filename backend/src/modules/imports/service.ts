import { createHash } from 'node:crypto';
import type { DbClient } from '../../db/pool.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { writeAudit } from '../../core/audit.js';
import { fxRateOf, getSetting, nextSeqCode } from '../../core/codes.js';
import { fromCents, toCents } from '../../core/money.js';
import { scopeOf, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { readXlsx, XlsxError } from '../../core/xlsx.js';
import type { AuditCtx } from '../pr/service.js';
import { assertBudgetLinkable } from '../budgets/service.js';
import { assertDepartmentAllowed, catalogueQty, createPlan, resolveCatalogueItem, setSchedule, validateCustomFields, type PlanInput } from '../plans/service.js';
import { addLine } from '../plans/lines.js';
import { extract, type ExtractedRow, type Issue, type MappingConfig } from './extract.js';
import { FIELDS, lineTotal, norm, roundDec, type Target } from './fields.js';

/**
 * Import kế hoạch mua sắm năm từ Excel (REQ-MN-009):
 * Upload -> Extract -> Map -> Validate -> Duplicate Check -> Preview (lưu lô) -> Review (bỏ qua / giữ dòng) -> Confirm -> Import -> Reconcile.
 * Gói được tạo ở trạng thái DRAFT qua createPlan (đủ kiểm tra quyền, phạm vi, ngân sách gốc, audit như nhập tay).
 * Ngân sách gói = cột "Ngân sách dự kiến" của gói. Tổng chi tiết hạng mục chỉ là ước tính, KHÔNG cộng vào ngân sách (không tính trùng).
 */

const PLAN_KEYS: (keyof PlanInput)[] = ['name', 'description', 'department_id', 'category_id', 'purchase_type', 'expense_type', 'plan_type',
  'planned_quantity', 'currency', 'vat_rate', 'proposed_amount', 'planned_submit_month', 'planned_pr_receive_date', 'planned_completion_date',
  'planned_contract_date', 'planned_delivery_date', 'priority', 'notes', 'custom_fields', 'catalog_item_id', 'justification', 'budget_id'];
const LINE_KEYS = ['description', 'brand', 'model', 'sku', 'specification', 'uom', 'quantity', 'unit_price', 'discount_pct', 'vat_rate', 'notes'];

/** Phạm vi xem lô import: người tạo; plan.read 'all' xem được mọi lô. Ngoài phạm vi -> 404. */
function batchScope(p: Principal, a: string, params: SqlParams) {
  if (scopeOf(p, 'plan.read') === 'all') return 'TRUE';
  return `${a}.created_by = ${params.add(p.id)}`;
}

interface Dict { byKey: Map<string, { id: string; label: string }> }
async function dict(c: DbClient, sql: string): Promise<Dict> {
  const r = await c.query(sql);
  const byKey = new Map<string, { id: string; label: string }>();
  for (const row of r.rows) {
    const v = { id: row.id as string, label: `${row.code} · ${row.name}` };
    for (const k of [row.code, row.name, row.name_en]) if (k) { const n = norm(k); if (!byKey.has(n)) byKey.set(n, v); }
  }
  return { byKey };
}

const err = (row: ExtractedRow, field: string, code: string, message: string) =>
  row.errors.push({ field, code, message, cell: row.source[field] });
const warn = (row: ExtractedRow, field: string | undefined, code: string, message: string) =>
  row.warnings.push({ field, code, message, cell: field ? row.source[field] : undefined });

/** Bước Validate + Duplicate Check: tra mã, quyền, ngân sách gốc, trùng trong file và trùng với kế hoạch đã có. */
async function validate(c: DbClient, p: Principal, rows: ExtractedRow[], year: number, defaultDept: string | null) {
  const depts = await dict(c, `SELECT id, code, name_vi AS name, name_en FROM departments WHERE is_active`);
  const cats = await dict(c, `SELECT id, code, name_vi AS name, name_en FROM categories WHERE is_active`);
  const ptypes = await dict(c, `SELECT code AS id, code, name_vi AS name, name_en FROM purchase_types WHERE is_active`);
  const items = await dict(c, `SELECT id, code, name, NULL AS name_en FROM catalog_items WHERE is_active`);
  const budgets = await c.query(`SELECT id, code FROM budgets WHERE fiscal_year = $1 AND deleted_at IS NULL`, [year]);
  const budgetByCode = new Map(budgets.rows.map((b) => [String(b.code).toLowerCase(), b.id as string]));
  const requireCatalogue = await getSetting<boolean>(c, 'plan.require_catalogue', false);
  const fxCache = new Map<string, string | null>();
  const fx = async (cur: string) => {
    if (!fxCache.has(cur)) fxCache.set(cur, await fxRateOf(c, cur).catch(() => null));
    return fxCache.get(cur)!;
  };

  const pkgs = new Map<string, ExtractedRow>();
  const nameKeys = new Map<string, number>();
  for (const row of rows.filter((r) => r.target === 'PACKAGE')) {
    const d = row.data;
    const ref = String(d.package_ref ?? '');
    if (ref && pkgs.has(ref)) err(row, 'package_ref', 'DUPLICATE_REF', `Package ref ${ref} appears more than once`);
    else if (ref) pkgs.set(ref, row);
    // Đơn vị
    let deptId = defaultDept ?? p.departmentId ?? null;
    if (d.department_code) {
      const hit = depts.byKey.get(norm(d.department_code));
      if (!hit) { err(row, 'department_code', 'UNKNOWN_DEPARTMENT', `Unknown unit: ${d.department_code}`); deptId = null; }
      else { deptId = hit.id; d.department_label = hit.label; }
    }
    if (!deptId && !row.errors.some((e) => e.field === 'department_code')) err(row, 'department_code', 'DEPARTMENT_REQUIRED', 'Requesting unit is required');
    if (deptId) {
      d.department_id = deptId;
      try { await assertDepartmentAllowed(p, 'plan.create', deptId); }
      catch { err(row, 'department_code', 'DEPARTMENT_NOT_ALLOWED', 'You can only import plans for your own unit'); }
    }
    if (d.category_code) {
      const hit = cats.byKey.get(norm(d.category_code));
      if (hit) { d.category_id = hit.id; d.category_label = hit.label; } else err(row, 'category_code', 'UNKNOWN_CATEGORY', `Unknown category: ${d.category_code}`);
    }
    if (d.purchase_type) {
      const hit = ptypes.byKey.get(norm(d.purchase_type));
      if (hit) d.purchase_type = hit.id; else err(row, 'purchase_type', 'UNKNOWN_PURCHASE_TYPE', `Unknown procurement type: ${d.purchase_type}`);
    }
    if (d.budget_code) {
      const id = budgetByCode.get(String(d.budget_code).toLowerCase());
      if (!id) err(row, 'budget_code', 'UNKNOWN_BUDGET', `No budget ${d.budget_code} in ${year}`);
      else {
        try { await assertBudgetLinkable(c, p, id, year); d.budget_id = id; }
        catch (e: any) { err(row, 'budget_code', e.code ?? 'INVALID_BUDGET', e.message); }
      }
    }
    d.currency = d.currency ?? 'VND';
    if (!(await fx(String(d.currency)))) err(row, 'currency', 'INVALID_CURRENCY', `Currency ${d.currency} is not supported`);
    if (d.catalog_item_code) {
      const hit = items.byKey.get(norm(d.catalog_item_code));
      if (!hit) err(row, 'catalog_item_code', 'UNKNOWN_CATALOG_ITEM', `Unknown catalogue item: ${d.catalog_item_code}`);
      else if (deptId) {
        try {
          const it = await resolveCatalogueItem(c, year, deptId, hit.id);
          d.catalog_item_id = hit.id;
          if (d.currency !== 'VND') err(row, 'currency', 'CATALOGUE_CURRENCY', 'Catalogue items are registered in VND');
          try {
            const total = fromCents(toCents(it.unit_price) * catalogueQty(d.planned_quantity as string | undefined));
            if (d.proposed_amount !== undefined && toCents(String(d.proposed_amount)) !== toCents(total)) {
              err(row, 'proposed_amount', 'AMOUNT_MISMATCH', `For catalogue items the amount is unit price x quantity (${total})`);
            }
          } catch (e: any) { err(row, 'planned_quantity', e.code ?? 'INVALID_QUANTITY', e.message); }
        } catch (e: any) { err(row, 'catalog_item_code', e.code ?? 'ITEM_NOT_IN_CATALOGUE', e.message); }
      }
    } else if (requireCatalogue && d.plan_type !== 'ADDITIONAL') {
      err(row, 'catalog_item_code', 'CATALOGUE_REQUIRED', 'Register a catalogue item for planned items');
    }
    try { validateCustomFields(d.custom_fields as Record<string, unknown> | undefined); }
    catch (e: any) { err(row, 'custom_fields', e.code ?? 'CUSTOM_FIELD', e.message); }
    // Trùng trong file (cùng đơn vị + tên)
    if (deptId && d.name) {
      const k = `${deptId}|${norm(d.name)}`;
      if (nameKeys.has(k)) warn(row, 'name', 'DUPLICATE_IN_FILE', `Same unit and name as row ${nameKeys.get(k)}`);
      else nameKeys.set(k, row.row_no);
      // Trùng với kế hoạch đã có cùng năm, cùng đơn vị, cùng tên (không tính gói đã huỷ)
      const dup = await c.query(
        `SELECT id, code FROM plan_items WHERE fiscal_year = $1 AND department_id = $2 AND deleted_at IS NULL AND status <> 'CANCELLED'
            AND lower(regexp_replace(name, '\\s+', ' ', 'g')) = lower($3) LIMIT 1`, [year, deptId, String(d.name)]);
      if (dup.rowCount) {
        (row as any).duplicate_of = dup.rows[0].id;
        warn(row, 'name', 'DUPLICATE_EXISTING', `A plan item with this name already exists: ${dup.rows[0].code}`);
      }
    }
  }

  const linesByPkg = new Map<string, bigint>();
  for (const row of rows.filter((r) => r.target === 'LINE')) {
    const d = row.data;
    const pkg = pkgs.get(String(d.package_ref ?? ''));
    if (d.package_ref !== undefined && !pkg) err(row, 'package_ref', 'UNKNOWN_PACKAGE_REF', `Package ref ${d.package_ref} is not in the packages sheet`);
    if (d.quantity !== undefined && /^0(\.0*)?$/.test(String(d.quantity))) err(row, 'quantity', 'OUT_OF_RANGE', 'Quantity must be > 0');
    if (row.errors.length) continue;
    d.line_total = lineTotal(String(d.quantity), String(d.unit_price), String(d.discount_pct ?? '0'), String(d.vat_rate ?? '0'));
    d.currency = pkg!.data.currency;
    linesByPkg.set(String(d.package_ref), (linesByPkg.get(String(d.package_ref)) ?? 0n) + toCents(String(d.line_total)));
  }
  for (const [ref, sum] of linesByPkg) {
    const pkg = pkgs.get(ref)!;
    pkg.data.lines_total = fromCents(sum);
    if (pkg.data.proposed_amount !== undefined && sum > toCents(String(pkg.data.proposed_amount))) {
      warn(pkg, 'proposed_amount', 'LINES_EXCEED_PACKAGE', `Line items total ${fromCents(sum)} exceeds the package budget`);
    }
  }

  const periods = new Map<string, Set<string>>();
  const paySum = new Map<string, bigint>();
  const canSchedule = !!scopeOf(p, 'plan.update');
  for (const row of rows.filter((r) => r.target === 'PAYMENT')) {
    const d = row.data;
    const ref = String(d.package_ref ?? '');
    const pkg = pkgs.get(ref);
    if (d.package_ref !== undefined && !pkg) err(row, 'package_ref', 'UNKNOWN_PACKAGE_REF', `Package ref ${d.package_ref} is not in the packages sheet`);
    if (!canSchedule) err(row, 'period', 'PERMISSION_PLAN_UPDATE', 'Importing a payment plan needs permission plan.update');
    if (row.errors.length) continue;
    const set = periods.get(ref) ?? new Set<string>();
    if (set.has(String(d.period))) { err(row, 'period', 'DUPLICATE_PERIOD', `Duplicate period ${d.period}`); continue; }
    set.add(String(d.period)); periods.set(ref, set);
    const total = (paySum.get(ref) ?? 0n) + BigInt(String(d.amount_vnd));
    paySum.set(ref, total);
    const rate = pkg!.data.currency ? await fx(String(pkg!.data.currency)) : null;
    if (rate && pkg!.data.proposed_amount !== undefined) {
      const ceiling = BigInt((await c.query('SELECT ROUND($1::numeric * $2::numeric, 0)::text AS v', [pkg!.data.proposed_amount, rate])).rows[0].v);
      if (total > ceiling) err(row, 'amount_vnd', 'SCHEDULE_EXCEEDS_BUDGET', `Payment plan total ${total} exceeds the package budget ${ceiling} VND`);
    }
  }
}

function sumBy(rows: ExtractedRow[], field: string, currency?: (r: ExtractedRow) => string) {
  const out: Record<string, string> = {};
  const acc = new Map<string, bigint>();
  for (const r of rows) {
    if (r.data[field] === undefined) continue;
    const cur = currency ? currency(r) : 'VND';
    acc.set(cur, (acc.get(cur) ?? 0n) + toCents(String(r.data[field])));
  }
  for (const [k, v] of acc) out[k] = field === 'amount_vnd' ? String(v / 100n) : fromCents(v);
  return out;
}

/** Tổng hợp xem trước. Chỉ tính dòng sẽ được nhập (CREATE, gói cha không bị bỏ qua). */
function summarize(rows: (ExtractedRow & { action: string })[], declared: { sheet: string; field: string; value: string }[]) {
  const pkgs = rows.filter((r) => r.target === 'PACKAGE');
  const active = new Set(pkgs.filter((r) => r.action === 'CREATE').map((r) => String(r.data.package_ref)));
  const willImport = (r: ExtractedRow & { action: string }) => r.action === 'CREATE' && (r.target === 'PACKAGE' || active.has(String(r.data.package_ref)));
  const curOf = new Map(pkgs.map((r) => [String(r.data.package_ref), String(r.data.currency ?? 'VND')]));
  const by = (t: Target) => rows.filter((r) => r.target === t);
  const count = (t: Target) => ({
    total: by(t).length,
    errors: by(t).filter((r) => r.errors.length).length,
    warnings: by(t).filter((r) => r.warnings.length).length,
    to_import: by(t).filter(willImport).length,
    blocking: by(t).filter((r) => willImport(r) && r.errors.length).length,
  });
  // Tổng toàn file (mọi dòng gói, kể cả bỏ qua) so với dòng "Tổng cộng" do file tự khai báo
  const fileSum = sumBy(pkgs.filter((r) => !r.errors.some((e) => e.field === 'proposed_amount')), 'proposed_amount', (r) => String(r.data.currency ?? 'VND'));
  const lastDeclared = [...declared].reverse().find((d) => d.field === 'proposed_amount');
  const currencies = Object.keys(fileSum);
  const declaredCheck = lastDeclared ? {
    declared: roundDec(lastDeclared.value, 2), computed: currencies.length === 1 ? fileSum[currencies[0]] : null,
    match: currencies.length === 1 && toCents(lastDeclared.value) === toCents(fileSum[currencies[0]]),
  } : null;
  return {
    packages: count('PACKAGE'), lines: count('LINE'), payments: count('PAYMENT'),
    package_totals: sumBy(pkgs.filter(willImport), 'proposed_amount', (r) => String(r.data.currency ?? 'VND')),
    line_totals: sumBy(by('LINE').filter(willImport), 'line_total', (r) => curOf.get(String(r.data.package_ref)) ?? 'VND'),
    payment_total_vnd: sumBy(by('PAYMENT').filter(willImport), 'amount_vnd').VND ?? '0',
    file_package_totals: fileSum,
    declared_total_check: declaredCheck,
    can_confirm: count('PACKAGE').to_import > 0 && !count('PACKAGE').blocking && !count('LINE').blocking && !count('PAYMENT').blocking,
    note: 'Line item totals are detailed estimates and are not added to the package or master budget.',
  };
}

export interface UploadInput {
  fileName: string; buf: Buffer; mode: 'STANDARD' | 'INTELLIGENT'; fiscalYear: number; departmentId?: string | null; profileId?: string | null;
}

export async function uploadBatch(c: DbClient, p: Principal, input: UploadInput, ctx: AuditCtx) {
  if (!scopeOf(p, 'plan.create')) throw forbidden('Missing permission plan.create');
  let profile: MappingConfig | undefined;
  if (input.profileId) {
    const r = await c.query('SELECT config FROM import_mapping_profiles WHERE id = $1 AND deleted_at IS NULL', [input.profileId]);
    if (!r.rowCount) throw badRequest('UNKNOWN_PROFILE', 'Unknown mapping profile');
    profile = r.rows[0].config;
  }
  if (input.departmentId) {
    const d = await c.query('SELECT 1 FROM departments WHERE id = $1 AND is_active', [input.departmentId]);
    if (!d.rowCount) throw badRequest('UNKNOWN_DEPARTMENT', 'Unknown default unit');
  }
  let sheets;
  try { sheets = readXlsx(input.buf); }
  catch (e) {
    if (e instanceof XlsxError) throw unprocessable(e.code, e.message);
    throw unprocessable('XLSX_INVALID', 'The file could not be read as XLSX');
  }
  const ex = extract(sheets, input.mode, input.fiscalYear, profile);
  if (!ex.rows.some((r) => r.target === 'PACKAGE')) {
    throw unprocessable('NO_PACKAGES_FOUND', ex.warnings.map((w) => w.message).join(' ') || 'No package rows found in the file', { warnings: ex.warnings });
  }
  await validate(c, p, ex.rows, input.fiscalYear, input.departmentId ?? null);
  const sha = createHash('sha256').update(input.buf).digest('hex');
  const prev = await c.query(`SELECT code FROM import_batches WHERE file_sha256 = $1 AND status = 'IMPORTED' LIMIT 1`, [sha]);
  if (prev.rowCount) ex.warnings.push({ code: 'FILE_ALREADY_IMPORTED', message: `The same file was already imported in batch ${prev.rows[0].code}` });
  const rows = ex.rows.map((r) => ({ ...r, action: (r as any).duplicate_of ? 'SKIP' : 'CREATE' }));
  const summary = summarize(rows, ex.declared_totals);
  if (summary.declared_total_check && !summary.declared_total_check.match) {
    ex.warnings.push({ code: 'DECLARED_TOTAL_MISMATCH', message: `File total ${summary.declared_total_check.declared} differs from the sum of package rows ${summary.declared_total_check.computed ?? '(several currencies)'}` });
  }
  const code = await nextSeqCode(c, 'plan_import', 'IMP', input.fiscalYear);
  const { rows: _drop, ...extraction } = ex;
  const b = await c.query(
    `INSERT INTO import_batches (code, mode, fiscal_year, default_department_id, mapping_profile_id, file_name, file_sha256, file_size, source_file,
                                 template_version, extraction, summary, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13) RETURNING id`,
    [code, input.mode, input.fiscalYear, input.departmentId ?? null, input.profileId ?? null, input.fileName, sha, input.buf.length, input.buf,
     ex.template_version, JSON.stringify(extraction), JSON.stringify(summary), p.id]);
  const id = b.rows[0].id as string;
  for (const r of rows) {
    await c.query(
      `INSERT INTO import_rows (batch_id, target, seq, sheet, row_no, package_ref, raw, data, source, errors, warnings, duplicate_of, action)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13)`,
      [id, r.target, r.seq, r.sheet.slice(0, 64), r.row_no, r.data.package_ref ? String(r.data.package_ref).slice(0, 60) : null,
       JSON.stringify(r.raw), JSON.stringify(r.data), JSON.stringify(r.source), JSON.stringify(r.errors), JSON.stringify(r.warnings),
       (r as any).duplicate_of ?? null, r.action]);
  }
  await writeAudit(c, { ...ctx, action: 'plan.import_uploaded', entity: 'import_batch', entityId: id,
    after: { code, mode: input.mode, fiscal_year: input.fiscalYear, file_name: input.fileName, sha256: sha, summary } });
  return id;
}

export async function loadBatch(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(
    `SELECT b.id, b.code, b.kind, b.mode, b.fiscal_year, b.default_department_id, b.mapping_profile_id, mp.name AS mapping_profile_name,
            b.file_name, b.file_sha256, b.file_size, b.template_version, b.status, b.extraction, b.summary, b.reconciliation,
            b.created_by, u.full_name AS created_by_name, b.created_at, b.imported_by, b.imported_at, b.version
       FROM import_batches b JOIN users u ON u.id = b.created_by LEFT JOIN import_mapping_profiles mp ON mp.id = b.mapping_profile_id
      WHERE b.id = ${idP} AND ${batchScope(p, 'b', params)} ${forUpdate ? 'FOR UPDATE OF b' : ''}`, params.values);
  if (!r.rowCount) throw notFound('Import batch');
  return r.rows[0];
}

export async function batchDetail(c: DbClient, p: Principal, id: string) {
  const b = await loadBatch(c, p, id);
  const rows = await c.query(
    `SELECT r.id, r.target, r.seq, r.sheet, r.row_no, r.package_ref, r.raw, r.data, r.source, r.errors, r.warnings, r.action,
            r.duplicate_of, d.code AS duplicate_code, r.created_entity_id
       FROM import_rows r LEFT JOIN plan_items d ON d.id = r.duplicate_of
      WHERE r.batch_id = $1 ORDER BY CASE r.target WHEN 'PACKAGE' THEN 1 WHEN 'LINE' THEN 2 ELSE 3 END, r.seq`, [id]);
  return { ...b, rows: rows.rows, can_confirm: b.status === 'VALIDATED' && b.summary?.can_confirm === true && b.created_by === p.id };
}

export async function listBatches(c: DbClient, p: Principal, year?: number) {
  const params = new SqlParams();
  const where = [batchScope(p, 'b', params)];
  if (year) where.push(`b.fiscal_year = ${params.add(year)}`);
  const r = await c.query(
    `SELECT b.id, b.code, b.mode, b.fiscal_year, b.file_name, b.status, b.summary, b.created_at, u.full_name AS created_by_name, b.imported_at, b.version
       FROM import_batches b JOIN users u ON u.id = b.created_by WHERE ${where.join(' AND ')} ORDER BY b.created_at DESC LIMIT 200`, params.values);
  return r.rows;
}

export async function sourceFile(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  const b = await loadBatch(c, p, id);
  const r = await c.query('SELECT source_file FROM import_batches WHERE id = $1', [id]);
  await writeAudit(c, { ...ctx, action: 'plan.import_source_downloaded', entity: 'import_batch', entityId: id, after: { code: b.code } });
  return { name: b.file_name as string, buf: r.rows[0].source_file as Buffer };
}

async function ownEditable(c: DbClient, p: Principal, id: string, version: number) {
  const b = await loadBatch(c, p, id, true);
  if (b.created_by !== p.id) throw forbidden('Only the uploader can review or confirm this import', 'NOT_BATCH_OWNER');
  if (b.status !== 'VALIDATED') throw conflict('BATCH_NOT_OPEN', `Import batch is ${b.status}`);
  if (b.version !== version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: b.version });
  return b;
}

async function reloadRows(c: DbClient, id: string) {
  return (await c.query('SELECT * FROM import_rows WHERE batch_id = $1 ORDER BY target, seq', [id])).rows.map((r) => ({
    ...r, errors: r.errors as Issue[], warnings: r.warnings as Issue[],
  })) as (ExtractedRow & { id: string; action: string; duplicate_of: string | null })[];
}

/** Review: giữ hoặc bỏ qua một dòng trước khi xác nhận. */
export async function setRowAction(c: DbClient, p: Principal, id: string, rowId: string, action: 'CREATE' | 'SKIP', version: number, ctx: AuditCtx) {
  const b = await ownEditable(c, p, id, version);
  const r = await c.query('UPDATE import_rows SET action = $3 WHERE id = $1 AND batch_id = $2 RETURNING target, seq, sheet, row_no', [rowId, id, action]);
  if (!r.rowCount) throw notFound('Import row');
  const summary = summarize(await reloadRows(c, id), b.extraction?.declared_totals ?? []);
  await c.query('UPDATE import_batches SET summary = $2::jsonb, version = version + 1, updated_at = now() WHERE id = $1', [id, JSON.stringify(summary)]);
  await writeAudit(c, { ...ctx, action: 'plan.import_row_reviewed', entity: 'import_batch', entityId: id, after: { row: r.rows[0], action } });
}

export async function cancelBatch(c: DbClient, p: Principal, id: string, version: number, ctx: AuditCtx) {
  await ownEditable(c, p, id, version);
  await c.query(`UPDATE import_batches SET status = 'CANCELLED', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await writeAudit(c, { ...ctx, action: 'plan.import_cancelled', entity: 'import_batch', entityId: id });
}

/** Confirm -> Import -> Reconcile, tất cả hoặc không. Lệch đối chiếu thì huỷ toàn bộ giao dịch. */
export async function confirmBatch(c: DbClient, p: Principal, id: string, version: number, ctx: AuditCtx) {
  const b = await ownEditable(c, p, id, version);
  const rows = await reloadRows(c, id);
  const summary = summarize(rows, b.extraction?.declared_totals ?? []);
  if (!summary.can_confirm) throw unprocessable('IMPORT_HAS_ERRORS', 'Fix or skip the rows with errors before confirming', { summary });
  const fail = (r: ExtractedRow, e: any): never => {
    throw unprocessable('IMPORT_ROW_FAILED', `${r.sheet} row ${r.row_no}: ${e.message}`, { sheet: r.sheet, row: r.row_no, code: e.code ?? null });
  };
  const planIds = new Map<string, string>();
  for (const r of rows.filter((x) => x.target === 'PACKAGE' && x.action === 'CREATE')) {
    const input = Object.fromEntries(PLAN_KEYS.filter((k) => r.data[k] !== undefined).map((k) => [k, r.data[k]])) as PlanInput;
    try {
      const planId = await createPlan(c, p, { ...input, fiscal_year: b.fiscal_year, name: String(r.data.name), expense_type: r.data.expense_type as 'CAPEX' | 'OPEX' }, ctx);
      planIds.set(String(r.data.package_ref), planId);
      await c.query('UPDATE import_rows SET created_entity_id = $2 WHERE id = $1', [r.id, planId]);
    } catch (e) { fail(r, e); }
  }
  for (const r of rows.filter((x) => x.target === 'LINE' && x.action === 'CREATE')) {
    const planId = planIds.get(String(r.data.package_ref));
    if (!planId) continue; // gói cha bị bỏ qua
    const input = Object.fromEntries(LINE_KEYS.filter((k) => r.data[k] !== undefined).map((k) => [k, String(r.data[k])]));
    try {
      const lineId = await addLine(c, p, planId, input as any, ctx);
      await c.query('UPDATE import_rows SET created_entity_id = $2 WHERE id = $1', [r.id, lineId]);
    } catch (e) { fail(r, e); }
  }
  const schedules = new Map<string, { period: string; amount_vnd: string }[]>();
  for (const r of rows.filter((x) => x.target === 'PAYMENT' && x.action === 'CREATE')) {
    if (!planIds.has(String(r.data.package_ref))) continue;
    const list = schedules.get(String(r.data.package_ref)) ?? [];
    list.push({ period: String(r.data.period), amount_vnd: String(r.data.amount_vnd) });
    schedules.set(String(r.data.package_ref), list);
  }
  for (const [ref, items] of schedules) {
    try { await setSchedule(c, p, planIds.get(ref)!, items, ctx); }
    catch (e) { fail(rows.find((x) => x.target === 'PAYMENT' && String(x.data.package_ref) === ref)!, e); }
  }
  // Reconcile: tổng theo file (dòng đã chọn) phải khớp tổng trong DB sau import
  const ids = [...planIds.values()];
  const dbPk = await c.query(`SELECT currency, SUM(proposed_amount)::text AS t, count(*)::int AS n FROM plan_items WHERE id = ANY($1::uuid[]) GROUP BY currency`, [ids]);
  const dbLn = await c.query(
    `SELECT pi.currency, SUM(l.line_total)::text AS t, count(*)::int AS n FROM plan_item_lines l JOIN plan_items pi ON pi.id = l.plan_item_id
      WHERE l.plan_item_id = ANY($1::uuid[]) AND l.deleted_at IS NULL GROUP BY pi.currency`, [ids]);
  const dbPay = await c.query(`SELECT COALESCE(SUM(amount_vnd), 0)::text AS t, count(*)::int AS n FROM plan_payment_schedule WHERE plan_item_id = ANY($1::uuid[])`, [ids]);
  const norm2 = (rs: { currency: string; t: string }[]) => Object.fromEntries(rs.map((x) => [x.currency, fromCents(toCents(x.t))]));
  const eq = (a: Record<string, string>, b2: Record<string, string>) => {
    const keys = new Set([...Object.keys(a), ...Object.keys(b2)]);
    return [...keys].every((k) => toCents(a[k] ?? '0') === toCents(b2[k] ?? '0'));
  };
  const imported = { packages: norm2(dbPk.rows), lines: norm2(dbLn.rows), payment_vnd: dbPay.rows[0].t };
  const reconciliation = {
    packages: { file: summary.package_totals, imported: imported.packages, count_file: summary.packages.to_import, count_imported: ids.length,
      match: eq(summary.package_totals, imported.packages) && summary.packages.to_import === ids.length },
    lines: { file: summary.line_totals, imported: imported.lines, count_file: summary.lines.to_import,
      count_imported: dbLn.rows.reduce((s, x) => s + x.n, 0), match: eq(summary.line_totals, imported.lines) },
    payments: { file_vnd: summary.payment_total_vnd, imported_vnd: imported.payment_vnd, count_file: summary.payments.to_import,
      count_imported: dbPay.rows[0].n, match: BigInt(summary.payment_total_vnd) === BigInt(imported.payment_vnd) },
    budget_basis: 'package proposed_amount; line totals are estimates and are not added (no double counting)',
  };
  const ok = reconciliation.packages.match && reconciliation.lines.match && reconciliation.payments.match
    && reconciliation.lines.count_file === reconciliation.lines.count_imported && reconciliation.payments.count_file === reconciliation.payments.count_imported;
  if (!ok) throw conflict('RECONCILE_MISMATCH', 'Totals after import do not match the file. Nothing was imported.', reconciliation);
  await c.query(
    `UPDATE import_batches SET status = 'IMPORTED', reconciliation = $2::jsonb, imported_by = $3, imported_at = now(), version = version + 1, updated_at = now() WHERE id = $1`,
    [id, JSON.stringify(reconciliation), p.id]);
  await writeAudit(c, { ...ctx, action: 'plan.import_confirmed', entity: 'import_batch', entityId: id,
    after: { code: b.code, plan_ids: ids, reconciliation } });
  return reconciliation;
}

// ------------------------------------------------------------------ Mapping Profile

const PROFILE_TARGETS = { packages: 'PACKAGE', lines: 'LINE', payments: 'PAYMENT' } as const;
export function validateProfileConfig(cfg: MappingConfig) {
  for (const [k, t] of Object.entries(cfg)) {
    const target = PROFILE_TARGETS[k as keyof typeof PROFILE_TARGETS];
    if (!target) throw badRequest('PROFILE_INVALID', `Unknown section ${k}`);
    for (const field of Object.keys(t?.columns ?? {})) {
      if (!FIELDS[target].some((f) => f.key === field)) throw badRequest('PROFILE_INVALID', `Unknown field ${k}.${field}`);
    }
  }
}

export async function listProfiles(c: DbClient) {
  return (await c.query(
    `SELECT mp.id, mp.name, mp.description, mp.config, mp.created_by, u.full_name AS created_by_name, mp.updated_at, mp.version
       FROM import_mapping_profiles mp JOIN users u ON u.id = mp.created_by WHERE mp.deleted_at IS NULL ORDER BY mp.name`)).rows;
}

export async function createProfile(c: DbClient, p: Principal, input: { name: string; description?: string | null; config: MappingConfig }, ctx: AuditCtx) {
  if (!scopeOf(p, 'plan.create')) throw forbidden('Missing permission plan.create');
  validateProfileConfig(input.config);
  const dup = await c.query('SELECT 1 FROM import_mapping_profiles WHERE lower(name) = lower($1) AND deleted_at IS NULL', [input.name.trim()]);
  if (dup.rowCount) throw conflict('PROFILE_NAME_EXISTS', 'A mapping profile with this name exists');
  const r = await c.query(
    `INSERT INTO import_mapping_profiles (name, description, config, created_by, updated_by) VALUES ($1,$2,$3::jsonb,$4,$4) RETURNING id`,
    [input.name.trim(), input.description ?? null, JSON.stringify(input.config), p.id]);
  await writeAudit(c, { ...ctx, action: 'plan.import_profile_created', entity: 'import_profile', entityId: r.rows[0].id, after: input });
  return r.rows[0].id as string;
}

async function editableProfile(c: DbClient, p: Principal, id: string, version: number) {
  const r = await c.query('SELECT * FROM import_mapping_profiles WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id]);
  if (!r.rowCount) throw notFound('Mapping profile');
  const prof = r.rows[0];
  if (prof.created_by !== p.id && scopeOf(p, 'budget.manage') !== 'all') throw forbidden('Only the owner can change this mapping profile');
  if (prof.version !== version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: prof.version });
  return prof;
}

export async function updateProfile(c: DbClient, p: Principal, id: string, input: { version: number; name?: string; description?: string | null; config?: MappingConfig }, ctx: AuditCtx) {
  const prof = await editableProfile(c, p, id, input.version);
  if (input.config) validateProfileConfig(input.config);
  if (input.name && input.name.trim().toLowerCase() !== String(prof.name).toLowerCase()) {
    const dup = await c.query('SELECT 1 FROM import_mapping_profiles WHERE lower(name) = lower($1) AND deleted_at IS NULL AND id <> $2', [input.name.trim(), id]);
    if (dup.rowCount) throw conflict('PROFILE_NAME_EXISTS', 'A mapping profile with this name exists');
  }
  await c.query(
    `UPDATE import_mapping_profiles SET name = COALESCE($2, name), description = CASE WHEN $5 THEN $3 ELSE description END,
            config = COALESCE($4::jsonb, config), updated_by = $6, updated_at = now(), version = version + 1 WHERE id = $1`,
    [id, input.name?.trim() ?? null, input.description ?? null, input.config ? JSON.stringify(input.config) : null, input.description !== undefined, p.id]);
  await writeAudit(c, { ...ctx, action: 'plan.import_profile_updated', entity: 'import_profile', entityId: id,
    before: { name: prof.name, description: prof.description, config: prof.config }, after: input });
}

export async function deleteProfile(c: DbClient, p: Principal, id: string, version: number, ctx: AuditCtx) {
  const prof = await editableProfile(c, p, id, version);
  await c.query('UPDATE import_mapping_profiles SET deleted_at = now(), updated_by = $2, updated_at = now() WHERE id = $1', [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'plan.import_profile_deleted', entity: 'import_profile', entityId: id, before: { name: prof.name, config: prof.config } });
}
