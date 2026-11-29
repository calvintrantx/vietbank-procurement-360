import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { badRequest } from '../../core/errors.js';
import { planScopeCond, requirePerm, SqlParams } from '../../core/rbac/policy.js';
import { Currency, lit, Money, NullableDate, NullableUuid, Paging, Pct, Qty, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { loadChain } from '../finance/loader.js';
import {
  ASSET_CLASSES, batchPlanAction, CHANGE_TYPES, copyYear, createPlan, decideRevision, departmentFilter, PLAN_ACTIONS, PLAN_JOINS, PLAN_SELECT,
  PLAN_STATUSES, planAction, planDetail, plansByUnit, planSummary, requestRevision, setSchedule, updatePlan, withFigures,
} from './service.js';
import { addLine, deleteLine, updateLine } from './lines.js';

const PRIORITY = ['low', 'normal', 'high', 'critical'] as const;
const CustomFields = Type.Record(Type.String(), Type.Union([Type.String({ maxLength: 1000 }), Type.Number(), Type.Boolean(), Type.Null()]));

export const planFields = {
  budget_code: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 60 })])),
  budget_id: Type.Optional(NullableUuid),
  description: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
  project_id: Type.Optional(NullableUuid),
  department_id: Type.Optional(Uuid),
  category_id: Type.Optional(NullableUuid),
  purchase_type: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 30 })])),
  plan_type: Type.Optional(lit(['PLANNED', 'ADDITIONAL'] as const)),
  planned_quantity: Type.Optional(Type.Union([Type.Null(), Qty])),
  currency: Type.Optional(Currency),
  vat_rate: Type.Optional(Pct),
  proposed_amount: Type.Optional(Money),
  planned_submit_month: Type.Optional(Type.Union([Type.Null(), Type.Integer({ minimum: 1, maximum: 12 })])),
  planned_pr_receive_date: Type.Optional(NullableDate),
  planned_completion_date: Type.Optional(NullableDate),
  planned_contract_date: Type.Optional(NullableDate),
  planned_delivery_date: Type.Optional(NullableDate),
  priority: Type.Optional(lit(PRIORITY)),
  pic_id: Type.Optional(NullableUuid),
  notes: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
  custom_fields: Type.Optional(CustomFields),
  catalog_item_id: Type.Optional(NullableUuid),
  justification: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 1000 })])),
  cost_center_id: Type.Optional(NullableUuid),
  asset_class: Type.Optional(Type.Union([Type.Null(), lit(ASSET_CLASSES)])),
  purchase_mode: Type.Optional(Type.Union([Type.Null(), lit(['CENTRALIZED', 'UNIT_SELF'] as const)])),
};

export const PlanCreate = Type.Object({
  fiscal_year: Type.Integer({ minimum: 2000, maximum: 2100 }),
  name: Type.String({ minLength: 3, maxLength: 300 }),
  expense_type: lit(['CAPEX', 'OPEX'] as const),
  ...planFields,
});

/** Dòng nhập liệu: như PlanCreate, được dùng mã đơn vị / hàng hoá chuẩn / ngành hàng thay cho id. */
const CodeStr = Type.Optional(Type.String({ minLength: 1, maxLength: 40 }));
const ImportRow = Type.Object({ ...PlanCreate.properties, department_code: CodeStr, catalog_item_code: CodeStr, category_code: CodeStr });

const SORTS: Record<string, string> = {
  code: 'pi.code', name: 'pi.name', approved: 'pi.approved_amount_vnd', month: 'pi.planned_submit_month', updated_at: 'pi.updated_at',
};

const CSV_COLUMNS = ['code', 'budget_code', 'fiscal_year', 'name', 'department_name', 'category_name', 'purchase_type', 'expense_type',
  'plan_type', 'catalog_item_code', 'planned_quantity', 'unit_price', 'currency', 'proposed_amount', 'approved_amount', 'approved_amount_vnd',
  'original_approved_vnd', 'planned_submit_month', 'priority', 'status', 'pic_name', 'justification'] as const;
/** Cột của mẫu nhập liệu (client đọc file mẫu, điền rồi gửi JSON tới /plans/import; cột *_code được server đổi sang id). */
const IMPORT_TEMPLATE_COLUMNS = ['fiscal_year', 'name', 'expense_type', 'department_code', 'catalog_item_code', 'planned_quantity', 'proposed_amount',
  'currency', 'category_code', 'purchase_type', 'plan_type', 'planned_submit_month', 'priority', 'justification', 'notes'] as const;
const FIGURE_COLUMNS = ['allocated_vnd', 'available_vnd', 'committed_vnd', 'ordered_vnd', 'paid_vnd', 'remaining_vnd'] as const;

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  // Chống CSV/Formula injection khi mở bằng Excel
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  const listQuery = Type.Object({
    year: Type.Optional(Type.Integer({ minimum: 2000, maximum: 2100 })),
    department_id: Type.Optional(Uuid),
    include_children: Type.Optional(Type.Boolean()),
    category_id: Type.Optional(Uuid),
    status: Type.Optional(lit(PLAN_STATUSES)),
    plan_type: Type.Optional(lit(['PLANNED', 'ADDITIONAL'] as const)),
    expense_type: Type.Optional(lit(['CAPEX', 'OPEX'] as const)),
    q: Type.Optional(Type.String({ maxLength: 100 })),
    sort: Type.Optional(Type.String({ maxLength: 30 })),
    order: Type.Optional(lit(['asc', 'desc'] as const)),
    ...Paging,
  });

  async function queryPlans(req: any, paged: boolean) {
    const p = me(req);
    requirePerm(p, 'plan.read');
    const q = req.query;
    const params = new SqlParams();
    const where = ['pi.deleted_at IS NULL', planScopeCond(p, 'plan.read', 'pi', params)];
    if (q.year) where.push(`pi.fiscal_year = ${params.add(q.year)}`);
    if (q.department_id) where.push(departmentFilter(params, q.department_id, q.include_children));
    if (q.category_id) where.push(`pi.category_id = ${params.add(q.category_id)}`);
    if (q.status) where.push(`pi.status = ${params.add(q.status)}`);
    if (q.plan_type) where.push(`pi.plan_type = ${params.add(q.plan_type)}`);
    if (q.expense_type) where.push(`pi.expense_type = ${params.add(q.expense_type)}`);
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(pi.code ILIKE ${v} OR pi.name ILIKE ${v} OR pi.budget_code ILIKE ${v})`); }
    const sortKey = q.sort ?? 'code';
    if (!SORTS[sortKey]) throw badRequest('INVALID_SORT', `Sort must be one of ${Object.keys(SORTS).join(', ')}`);
    const pageSize = q.page_size ?? 50;
    const offset = ((q.page ?? 1) - 1) * pageSize;
    const limit = paged ? `LIMIT ${params.add(pageSize)} OFFSET ${params.add(offset)}` : 'LIMIT 20000';
    const r = await db.query(`SELECT ${PLAN_SELECT}, COUNT(*) OVER() AS total_count ${PLAN_JOINS}
      WHERE ${where.join(' AND ')} ORDER BY ${SORTS[sortKey]} ${q.order === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, pi.code ${limit}`, params.values);
    const chain = await loadChain(db);
    const items = withFigures(r.rows.map(({ total_count, ...rest }) => rest), chain);
    return { items, total: Number(r.rows[0]?.total_count ?? 0), page: q.page ?? 1, page_size: pageSize };
  }

  app.get('/', { schema: { tags: ['plan'], querystring: listQuery } }, async (req) => queryPlans(req, true));

  app.get('/export', { schema: { tags: ['plan'], querystring: listQuery } }, async (req, reply) => {
    const { items } = await queryPlans(req, false);
    const header = [...CSV_COLUMNS, ...FIGURE_COLUMNS];
    const lines = [header.join(',')];
    for (const it of items as any[]) {
      lines.push([...CSV_COLUMNS.map((k) => csvCell(it[k])), ...FIGURE_COLUMNS.map((k) => csvCell(it.figures[k]))].join(','));
    }
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="plan-${(req.query as any).year ?? 'all'}.csv"`);
    return '﻿' + lines.join('\r\n');
  });

  app.get('/summary', {
    schema: { tags: ['plan'], querystring: Type.Object({ year: Type.Integer({ minimum: 2000, maximum: 2100 }) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'plan.read');
    return planSummary(db, p, req.query.year);
  });

  /** Tổng hợp theo đơn vị (phục vụ duyệt theo lô). */
  app.get('/by-unit', {
    schema: {
      tags: ['plan'],
      querystring: Type.Object({ year: Type.Integer({ minimum: 2000, maximum: 2100 }), department_id: Type.Optional(Uuid), include_children: Type.Optional(Type.Boolean()) }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'plan.read');
    return plansByUnit(db, p, req.query);
  });

  app.get('/import-template', { schema: { tags: ['plan'] } }, async (req, reply) => {
    requirePerm(me(req), 'plan.create');
    reply.header('content-type', 'text/csv; charset=utf-8');
    reply.header('content-disposition', 'attachment; filename="plan-import-template.csv"');
    return '\ufeff' + IMPORT_TEMPLATE_COLUMNS.join(',') + '\r\n';
  });

  /** Thao tác hàng loạt: tất cả hoặc không. */
  app.post('/batch-actions', {
    schema: {
      tags: ['plan'],
      body: Type.Object({
        action: lit(['unit_confirm', 'unit_return', 'approve', 'return'] as const),
        ids: Type.Array(Uuid, { minItems: 1, maxItems: 500 }),
        comment: Type.Optional(Type.String({ maxLength: 2000 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'plan.read');
    return withTx(db, (c) => batchPlanAction(c, p, req.body, auditCtx(req)));
  });

  app.get('/:id', { schema: { tags: ['plan'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'plan.read');
    return planDetail(db, p, req.params.id);
  });

  app.post('/', { schema: { tags: ['plan'], body: PlanCreate } }, async (req, reply) => {
    const p = me(req);
    const id = await withTx(db, (c) => createPlan(c, p, req.body, auditCtx(req)));
    return reply.status(201).send(await planDetail(db, p, id));
  });

  app.post('/import', {
    schema: { tags: ['plan'], body: Type.Object({ items: Type.Array(ImportRow, { minItems: 1, maxItems: 2000 }) }) },
  }, async (req, reply) => {
    const p = me(req);
    // Tất cả hoặc không: lỗi ở dòng nào thì huỷ toàn bộ và báo số dòng.
    const ids = await withTx(db, async (c) => {
      const out: string[] = [];
      const byCode = async (table: 'departments' | 'catalog_items' | 'categories', code: string, err: string) => {
        const r = await c.query(`SELECT id FROM ${table} WHERE code = $1 AND is_active`, [code]);
        if (!r.rowCount) throw badRequest(err, `Unknown or inactive code: ${code}`);
        return r.rows[0].id as string;
      };
      for (const [i, row] of req.body.items.entries()) {
        try {
          // Cho phép dùng mã (theo file mẫu) thay cho id
          const { department_code, catalog_item_code, category_code, ...item } = row;
          if (department_code && !item.department_id) item.department_id = await byCode('departments', department_code, 'UNKNOWN_DEPARTMENT');
          if (catalog_item_code && !item.catalog_item_id) item.catalog_item_id = await byCode('catalog_items', catalog_item_code, 'UNKNOWN_CATALOG_ITEM');
          if (category_code && !item.category_id) item.category_id = await byCode('categories', category_code, 'UNKNOWN_CATEGORY');
          out.push(await createPlan(c, p, item, auditCtx(req)));
        } catch (err: any) {
          throw badRequest('IMPORT_ROW_FAILED', `Row ${i + 1}: ${err.message}`, { row: i + 1, code: err.code ?? null });
        }
      }
      return out;
    });
    return reply.status(201).send({ created: ids.length, ids });
  });

  app.post('/copy-year', {
    schema: {
      tags: ['plan'],
      body: Type.Object({ from_year: Type.Integer({ minimum: 2000, maximum: 2100 }), to_year: Type.Integer({ minimum: 2000, maximum: 2100 }), department_id: Type.Optional(Uuid) }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const ids = await withTx(db, (c) => copyYear(c, p, req.body, auditCtx(req)));
    return reply.status(201).send({ created: ids.length, ids });
  });

  app.patch('/:id', {
    schema: {
      tags: ['plan'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Version,
        fiscal_year: Type.Optional(Type.Integer({ minimum: 2000, maximum: 2100 })),
        name: Type.Optional(Type.String({ minLength: 3, maxLength: 300 })),
        expense_type: Type.Optional(lit(['CAPEX', 'OPEX'] as const)),
        ...planFields,
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updatePlan(c, p, req.params.id, req.body, auditCtx(req)));
    return planDetail(db, p, req.params.id);
  });

  app.post('/:id/actions', {
    schema: {
      tags: ['plan'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        action: lit(PLAN_ACTIONS),
        version: Version,
        approved_amount: Type.Optional(Money),
        comment: Type.Optional(Type.String({ maxLength: 2000 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => planAction(c, p, req.params.id, req.body, auditCtx(req)));
    return planDetail(db, p, req.params.id);
  });

  // Chi tiết hạng mục (Line Items) của gói kế hoạch.
  const Pct2 = Type.String({ pattern: '^(100(\\.0{1,2})?|[0-9]{1,2}(\\.[0-9]{1,2})?)$', description: 'Percentage 0-100, max 2 decimals' });
  const PosQty = Type.String({ pattern: '^(?!0+(\\.0+)?$)[0-9]{1,15}(\\.[0-9]{1,3})?$', description: 'Quantity > 0, max 3 decimals' });
  const Opt120 = Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 120 })]));
  const lineFields = {
    brand: Opt120, model: Opt120, sku: Opt120,
    specification: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
    discount_pct: Type.Optional(Pct2), vat_rate: Type.Optional(Pct2),
    notes: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])),
  };
  const LineParams = Type.Object({ id: Uuid, lineId: Uuid });

  app.post('/:id/lines', {
    schema: {
      tags: ['plan'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        description: Type.String({ minLength: 2, maxLength: 500 }), uom: Type.String({ minLength: 1, maxLength: 30 }),
        quantity: PosQty, unit_price: Money, ...lineFields,
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => addLine(c, p, req.params.id, req.body, auditCtx(req)));
    return reply.status(201).send(await planDetail(db, p, req.params.id));
  });

  app.patch('/:id/lines/:lineId', {
    schema: {
      tags: ['plan'], params: LineParams,
      body: Type.Object({
        version: Version, description: Type.Optional(Type.String({ minLength: 2, maxLength: 500 })),
        uom: Type.Optional(Type.String({ minLength: 1, maxLength: 30 })), quantity: Type.Optional(PosQty), unit_price: Type.Optional(Money), ...lineFields,
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updateLine(c, p, req.params.id, req.params.lineId, req.body, auditCtx(req)));
    return planDetail(db, p, req.params.id);
  });

  app.delete('/:id/lines/:lineId', {
    schema: { tags: ['plan'], params: LineParams, querystring: Type.Object({ version: Version }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => deleteLine(c, p, req.params.id, req.params.lineId, req.query.version, auditCtx(req)));
    return planDetail(db, p, req.params.id);
  });

  app.put('/:id/schedule', {
    schema: {
      tags: ['plan'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        items: Type.Array(Type.Object({
          period: Type.String({ pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' }),
          amount_vnd: Type.String({ pattern: '^[0-9]{1,18}$' }),
        }), { maxItems: 120 }),
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => setSchedule(c, p, req.params.id, req.body.items, auditCtx(req)));
    return planDetail(db, p, req.params.id);
  });

  app.post('/:id/revisions', {
    schema: {
      tags: ['plan'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        change_type: lit(CHANGE_TYPES),
        reason: Type.String({ minLength: 5, maxLength: 2000 }),
        approved_amount: Type.Optional(Money),
        additional_amount: Type.Optional(Money),
        target_year: Type.Optional(Type.Integer({ minimum: 2000, maximum: 2100 })),
        carry_amount: Type.Optional(Money),
        planned_completion_date: Type.Optional(NullableDate),
        planned_contract_date: Type.Optional(NullableDate),
        planned_delivery_date: Type.Optional(NullableDate),
        planned_submit_month: Type.Optional(Type.Union([Type.Null(), Type.Integer({ minimum: 1, maximum: 12 })])),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => requestRevision(c, p, req.params.id, req.body, auditCtx(req)));
    return reply.status(201).send(await planDetail(db, p, req.params.id));
  });

  app.post('/:id/revisions/:revisionId/decision', {
    schema: {
      tags: ['plan'], params: Type.Object({ id: Uuid, revisionId: Uuid }),
      body: Type.Object({ decision: lit(['approve', 'reject'] as const), note: Type.Optional(Type.String({ maxLength: 2000 })) }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => decideRevision(c, p, req.params.id, req.params.revisionId, req.body, auditCtx(req)));
    return planDetail(db, p, req.params.id);
  });
};

export default routes;
