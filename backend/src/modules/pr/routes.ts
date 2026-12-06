import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { badRequest } from '../../core/errors.js';
import { writeAudit } from '../../core/audit.js';
import { prAccessCond, requirePerm, scopeOf, SqlParams } from '../../core/rbac/policy.js';
import { withTx } from '../../db/pool.js';
import { PR_ACTIONS, PR_STATUSES } from './workflow.js';
import { addLine, deleteLine, removePlanLink, setPlanLink, splitChild, updateLine } from './lines.js';
import { Qty } from '../../core/schemas.js';
import {
  createPr, deletePr, flagColumns, grantAccess, loadPr, maskPr, prDetail, PR_JOINS, PR_SELECT, revokeAccess, transitionPr, updatePr,
} from './service.js';
import {
  addChecklistItem, completeMilestone, decideIntake, decidePause, endPause, INTAKE_DECISIONS, ITEM_STATUSES, onPrSubmitted,
  requestPause, skipMilestone, updateChecklistItem,
} from './intake-sla.js';
import { conflict, forbidden } from '../../core/errors.js';
import { approvalSheetData, renderApprovalSheet } from './approval-sheet.js';

const Uuid = Type.String({ format: 'uuid' });
const NullableUuid = Type.Union([Type.Null(), Uuid]);
const DateStr = Type.String({ format: 'date' });
const Money = Type.String({ pattern: '^[0-9]{1,18}(\\.[0-9]{1,2})?$', description: 'Decimal string, max 2 decimals' });
const lit = <T extends string>(vals: readonly T[]) => Type.Union(vals.map((v) => Type.Literal(v)));

const PR_TYPES = ['goods', 'services', 'it', 'construction', 'other'] as const;
const EXPENSE = ['CAPEX', 'OPEX'] as const;
const PRIORITY = ['low', 'normal', 'high', 'critical'] as const;
const RESP = ['procurement', 'requestor', 'bda', 'it', 'finance', 'approval', 'vendor', 'other'] as const;

const editable = {
  description: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
  priority: Type.Optional(lit(PRIORITY)),
  project_id: Type.Optional(NullableUuid),
  department_id: Type.Optional(Uuid),
  category_id: Type.Optional(NullableUuid),
  budget_amount: Type.Optional(Money),
  currency: Type.Optional(Type.String({ minLength: 3, maxLength: 3, pattern: '^[A-Z]{3}$' })),
  received_date: Type.Optional(Type.Union([Type.Null(), DateStr])),
  deadline: Type.Optional(Type.Union([Type.Null(), DateStr])),
  is_confidential: Type.Optional(Type.Boolean()),
  requester_id: Type.Optional(NullableUuid),
  pic_id: Type.Optional(NullableUuid),
  backup_pic_id: Type.Optional(NullableUuid),
  purchase_type: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 30 })])),
  package_type: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 30 })])),
  ttns_ref: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 80 })])),
  ttns_submitted_date: Type.Optional(Type.Union([Type.Null(), DateStr])),
  ttns_approved_date: Type.Optional(Type.Union([Type.Null(), DateStr])),
  docs_complete_date: Type.Optional(Type.Union([Type.Null(), DateStr])),
  accepted_date: Type.Optional(Type.Union([Type.Null(), DateStr])),
  required_delivery_date: Type.Optional(Type.Union([Type.Null(), DateStr])),
  business_owner_id: Type.Optional(NullableUuid),
  team_lead_id: Type.Optional(NullableUuid),
  ttns_id: Type.Optional(NullableUuid),
  pr_no: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 80 })])),
  budget_id: Type.Optional(NullableUuid),
  beneficiary_department_id: Type.Optional(NullableUuid),
  technical_owner_id: Type.Optional(NullableUuid),
  contact_name: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 150 })])),
  contact_email: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 200, format: 'email' })])),
  contact_phone: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 40, pattern: '^[0-9+() .-]*$' })])),
};
const SPLIT_CRITERIA = ['LINE', 'CATEGORY', 'VENDOR', 'DELIVERY', 'DEPARTMENT', 'PACKAGE_TYPE', 'OTHER'] as const;
const Text = (n: number) => Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: n })]));

const SORTS: Record<string, string> = {
  created_at: 'pr.created_at', deadline: 'pr.deadline', code: 'pr.code', priority:
    `CASE pr.priority WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'normal' THEN 2 ELSE 1 END`,
  status: 'pr.status', progress: 'pr.progress', budget: 'pr.budget_amount_vnd', updated_at: 'pr.updated_at',
};

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['pr'],
      querystring: Type.Object({
        q: Type.Optional(Type.String({ maxLength: 100 })),
        status: Type.Optional(Type.String({ maxLength: 300, description: 'Comma separated statuses' })),
        priority: Type.Optional(lit(PRIORITY)),
        pr_type: Type.Optional(lit(PR_TYPES)),
        expense_type: Type.Optional(lit(EXPENSE)),
        pic_id: Type.Optional(Uuid),
        department_id: Type.Optional(Uuid),
        category_id: Type.Optional(Uuid),
        overdue: Type.Optional(Type.Boolean()),
        parent_id: Type.Optional(Uuid),
        root_only: Type.Optional(Type.Boolean({ description: 'Only parent/standalone PRs' })),
        children_only: Type.Optional(Type.Boolean({ description: 'Only child PRs (split from a parent PR)' })),
        purchase_type: Type.Optional(Type.String({ maxLength: 30 })),
        package_type: Type.Optional(Type.String({ maxLength: 30 })),
        mine: Type.Optional(Type.Boolean()),
        active: Type.Optional(Type.Boolean({ description: 'Exclude CLOSED/CANCELLED' })),
        ttns_id: Type.Optional(Uuid),
        pending: Type.Optional(lit(['docs', 'assignment', 'any'] as const)),
        partial: Type.Optional(Type.Boolean({ description: 'Parent PRs with some child PRs closed and others still open' })),
        sort: Type.Optional(Type.String({ maxLength: 30 })),
        order: Type.Optional(lit(['asc', 'desc'] as const)),
        page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
        page_size: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 20 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'pr.read');
    const q = req.query;
    const params = new SqlParams();
    const where = ['pr.deleted_at IS NULL', prAccessCond(p, 'pr.read', 'pr', params)];
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(pr.code ILIKE ${v} OR pr.title ILIKE ${v})`); }
    if (q.status) {
      const statuses = q.status.split(',').map((s) => s.trim()).filter(Boolean);
      const bad = statuses.filter((s) => !(PR_STATUSES as readonly string[]).includes(s));
      if (bad.length) throw badRequest('INVALID_STATUS', 'Unknown status', bad);
      where.push(`pr.status = ANY(${params.add(statuses)}::text[])`);
    }
    if (q.priority) where.push(`pr.priority = ${params.add(q.priority)}`);
    if (q.pr_type) where.push(`pr.pr_type = ${params.add(q.pr_type)}`);
    if (q.expense_type) where.push(`pr.expense_type = ${params.add(q.expense_type)}`);
    if (q.pic_id) where.push(`pr.pic_id = ${params.add(q.pic_id)}`);
    if (q.department_id) where.push(`pr.department_id = ${params.add(q.department_id)}`);
    if (q.category_id) where.push(`pr.category_id = ${params.add(q.category_id)}`);
    if (q.parent_id) where.push(`pr.parent_id = ${params.add(q.parent_id)}`);
    if (q.root_only) where.push('pr.parent_id IS NULL');
    if (q.children_only) where.push('pr.parent_id IS NOT NULL');
    if (q.purchase_type) where.push(`pr.purchase_type = ${params.add(q.purchase_type)}`);
    if (q.package_type) where.push(`pr.package_type = ${params.add(q.package_type)}`);
    if (q.overdue) where.push(`pr.deadline < CURRENT_DATE AND pr.status NOT IN ('CLOSED','CANCELLED')`);
    if (q.active) where.push(`pr.status NOT IN ('CLOSED','CANCELLED')`);
    if (q.ttns_id) where.push(`pr.ttns_id = ${params.add(q.ttns_id)}`);
    if (q.pending) {
      // Chưa đủ hồ sơ: đã nộp, chưa được chấp nhận (chưa có quyết định ACCEPT* mới nhất) hoặc còn mục bắt buộc chưa đạt.
      const docs = `(pr.status = 'SUBMITTED' AND (
          COALESCE((SELECT d.decision FROM pr_intake_decisions d WHERE d.pr_id = pr.id ORDER BY d.decided_at DESC, d.id DESC LIMIT 1), '') NOT IN ('ACCEPT','ACCEPT_WITH_CONDITIONS')
          OR EXISTS (SELECT 1 FROM pr_checklist_items ci WHERE ci.pr_id = pr.id AND ci.requirement = 'MANDATORY'
                       AND ci.status NOT IN ('ACCEPTED','WAIVED','NOT_APPLICABLE'))))`;
      // Chờ phân công: đã nộp, chưa kết thúc, chưa có PIC.
      const assign = `(pr.pic_id IS NULL AND pr.status NOT IN ('DRAFT','CLOSED','CANCELLED'))`;
      where.push(q.pending === 'docs' ? docs : q.pending === 'assignment' ? assign : `(${docs} OR ${assign})`);
    }
    if (q.partial) {
      where.push(`pr.parent_id IS NULL AND pr.status NOT IN ('CLOSED','CANCELLED')
        AND EXISTS (SELECT 1 FROM purchase_requests c1 WHERE c1.parent_id = pr.id AND c1.deleted_at IS NULL AND c1.status = 'CLOSED')
        AND EXISTS (SELECT 1 FROM purchase_requests c2 WHERE c2.parent_id = pr.id AND c2.deleted_at IS NULL AND c2.status NOT IN ('CLOSED','CANCELLED'))`);
    }
    if (q.mine) { const v = params.add(p.id); where.push(`(pr.pic_id = ${v} OR pr.backup_pic_id = ${v})`); }
    const sortKey = q.sort ?? 'created_at';
    if (!SORTS[sortKey]) throw badRequest('INVALID_SORT', `Sort must be one of ${Object.keys(SORTS).join(', ')}`);
    // Sắp xếp theo ngân sách có thể làm lộ thứ tự giá trị bị ẩn -> chỉ cho phép khi xem tài chính toàn bộ.
    if (sortKey === 'budget' && scopeOf(p, 'pr.view_financial') !== 'all') throw badRequest('INVALID_SORT', 'Sorting by budget is not permitted');
    const pageSize = q.page_size ?? 20;
    const offset = ((q.page ?? 1) - 1) * pageSize;
    const sql = `SELECT ${PR_SELECT}, ${flagColumns(p, params, ['can_view_financial'])}, COUNT(*) OVER() AS total_count
      ${PR_JOINS} WHERE ${where.join(' AND ')}
      ORDER BY ${SORTS[sortKey]} ${q.order === 'asc' ? 'ASC' : 'DESC'} NULLS LAST, pr.code DESC
      LIMIT ${params.add(pageSize)} OFFSET ${params.add(offset)}`;
    const r = await db.query(sql, params.values);
    return {
      items: r.rows.map((row) => { const { total_count, ...rest } = row; return maskPr(rest); }),
      total: Number(r.rows[0]?.total_count ?? 0), page: q.page ?? 1, page_size: pageSize,
    };
  });

  app.get('/:id', { schema: { tags: ['pr'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'pr.read');
    return prDetail(db, p, req.params.id);
  });

  app.get('/:id/approval-sheet', {
    schema: { tags: ['pr'], params: Type.Object({ id: Uuid }) },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'pr.read');
    const { pr, approvals } = await withTx(db, async (c) => {
      const d = await approvalSheetData(c, p, req.params.id);
      await writeAudit(c, { ...auditCtx(req), action: 'pr.approval_sheet_printed', entity: 'pr', entityId: req.params.id, after: { rounds: d.approvals.length } });
      return d;
    });
    const pdf = await renderApprovalSheet(pr, approvals, p.fullName ?? p.username);
    return reply.header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `attachment; filename="phieu-trinh-ky-${String(pr.code).replace(/[^A-Za-z0-9-]/g, '_')}.pdf"`)
      .header('Cache-Control', 'no-store').send(pdf);
  });

  app.post('/', {
    schema: {
      tags: ['pr'],
      body: Type.Object({
        title: Type.String({ minLength: 3, maxLength: 300 }),
        pr_type: lit(PR_TYPES),
        expense_type: lit(EXPENSE),
        ...editable,
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    const pr = await withTx(db, (c) => createPr(c, p, req.body, auditCtx(req)));
    return reply.status(201).send(await prDetail(db, p, pr.id));
  });

  app.patch('/:id', {
    schema: {
      tags: ['pr'],
      params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Type.Integer({ minimum: 1 }),
        title: Type.Optional(Type.String({ minLength: 3, maxLength: 300 })),
        pr_type: Type.Optional(lit(PR_TYPES)),
        expense_type: Type.Optional(lit(EXPENSE)),
        progress: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
        split_criteria: Type.Optional(Type.Union([Type.Null(), lit(SPLIT_CRITERIA)])),
        split_note: Text(500),
        delay_reason: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])),
        delay_responsibility: Type.Optional(Type.Union([Type.Null(), lit(RESP)])),
        deadline_change_reason: Type.Optional(Type.String({ maxLength: 1000 })),
        assignment_reason: Type.Optional(Type.String({ maxLength: 1000 })),
        ...editable,
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => updatePr(c, p, req.params.id, req.body, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  app.delete('/:id', { schema: { tags: ['pr'], params: Type.Object({ id: Uuid }) } }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => deletePr(c, p, req.params.id, auditCtx(req)));
    return reply.status(204).send();
  });

  app.post('/:id/transitions', {
    schema: {
      tags: ['pr'],
      params: Type.Object({ id: Uuid }),
      body: Type.Object({
        action: lit(PR_ACTIONS),
        comment: Type.Optional(Type.String({ maxLength: 2000 })),
        version: Type.Integer({ minimum: 1 }),
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => transitionPr(c, p, req.params.id, req.body, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  app.post('/:id/grants', {
    schema: {
      tags: ['pr'],
      params: Type.Object({ id: Uuid }),
      body: Type.Object({ user_id: Uuid, expires_at: Type.Optional(Type.Union([Type.Null(), Type.String({ format: 'date-time' })])) }),
    },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => grantAccess(c, p, req.params.id, req.body.user_id, req.body.expires_at ?? null, auditCtx(req)));
    return reply.status(204).send();
  });

  app.delete('/:id/grants/:userId', {
    schema: { tags: ['pr'], params: Type.Object({ id: Uuid, userId: Uuid }) },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, (c) => revokeAccess(c, p, req.params.id, req.params.userId, auditCtx(req)));
    return reply.status(204).send();
  });

  const LineBody = {
    item_name: Type.String({ minLength: 1, maxLength: 300 }),
    specification: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 5000 })])),
    uom: Type.Optional(Type.String({ minLength: 1, maxLength: 30 })),
    quantity: Qty,
    est_unit_price: Type.Optional(Money),
    category_id: Type.Optional(NullableUuid),
    catalog_item_id: Type.Optional(NullableUuid),
    oem: Text(150), brand: Text(150), model: Text(150), sku: Text(100),
    license_term: Text(100), warranty_term: Text(100), support_term: Text(100),
    delivery_requirement: Text(1000), acceptance_requirement: Text(1000), remarks: Text(1000),
  };

  app.post('/:id/lines', { schema: { tags: ['pr'], params: Type.Object({ id: Uuid }), body: Type.Object(LineBody) } }, async (req, reply) => {
    const p = me(req);
    if (Number(req.body.quantity) <= 0) throw badRequest('INVALID_QUANTITY', 'Quantity must be greater than 0');
    await withTx(db, (c) => addLine(c, p, req.params.id, req.body, auditCtx(req)));
    return reply.status(201).send(await prDetail(db, p, req.params.id));
  });

  app.patch('/:id/lines/:lineId', {
    schema: { tags: ['pr'], params: Type.Object({ id: Uuid, lineId: Uuid }), body: Type.Partial(Type.Object(LineBody)) },
  }, async (req) => {
    const p = me(req);
    if (req.body.quantity !== undefined && Number(req.body.quantity) <= 0) throw badRequest('INVALID_QUANTITY', 'Quantity must be greater than 0');
    await withTx(db, (c) => updateLine(c, p, req.params.id, req.params.lineId, req.body, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  app.delete('/:id/lines/:lineId', { schema: { tags: ['pr'], params: Type.Object({ id: Uuid, lineId: Uuid }) } }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => deleteLine(c, p, req.params.id, req.params.lineId, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  app.post('/:id/children', {
    schema: {
      tags: ['pr'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        title: Type.String({ minLength: 3, maxLength: 300 }),
        budget_amount: Money,
        pic_id: Type.Optional(NullableUuid),
        backup_pic_id: Type.Optional(NullableUuid),
        deadline: Type.Optional(Type.Union([Type.Null(), DateStr])),
        purchase_type: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 30 })])),
        priority: Type.Optional(lit(PRIORITY)),
        lines: Type.Array(Type.Object({ source_line_id: Uuid, quantity: Qty }), { minItems: 1, maxItems: 500 }),
        split_criteria: Type.Optional(lit(SPLIT_CRITERIA)),
        split_note: Text(500),
        pr_no: Text(80),
        contact_name: Text(150),
        contact_email: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 200, format: 'email' })])),
        contact_phone: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 40, pattern: '^[0-9+() .-]*$' })])),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    for (const l of req.body.lines) if (Number(l.quantity) <= 0) throw badRequest('INVALID_QUANTITY', 'Quantity must be greater than 0');
    const childId = await withTx(db, (c) => splitChild(c, p, req.params.id, req.body, auditCtx(req)));
    return reply.status(201).send(await prDetail(db, p, childId));
  });

  app.put('/:id/plan-links/:planId', {
    schema: {
      tags: ['pr'], params: Type.Object({ id: Uuid, planId: Uuid }),
      body: Type.Object({ allocated_amount_vnd: Type.String({ pattern: '^[0-9]{1,18}$' }) }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => setPlanLink(c, p, req.params.id, req.params.planId, req.body.allocated_amount_vnd, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  app.delete('/:id/plan-links/:planId', { schema: { tags: ['pr'], params: Type.Object({ id: Uuid, planId: Uuid }) } }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => removePlanLink(c, p, req.params.id, req.params.planId, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  // ---------- Tiếp nhận hồ sơ (checklist + quyết định) ----------
  /** Khởi tạo checklist + SLA cho PR đã nộp (dùng cho PR nộp trước v0.2 hoặc sau khi thêm mẫu checklist mới). Không trùng, không reset SLA. */
  app.post('/:id/intake/initialize', { schema: { tags: ['pr'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    await withTx(db, async (c) => {
      const pr = await loadPr(c, p, req.params.id, true);
      if (!pr.can_transition) throw forbidden('Missing permission pr.transition on this record');
      if (['DRAFT', 'CLOSED', 'CANCELLED'].includes(pr.status)) throw conflict('INVALID_STATUS', `Not possible while the PR is ${pr.status}`);
      const r = await onPrSubmitted(c, pr.id, auditCtx(req));
      await writeAudit(c, { ...auditCtx(req), action: 'pr.intake_initialized', entity: 'pr', entityId: pr.id, after: r });
    });
    return prDetail(db, p, req.params.id);
  });

  app.patch('/:id/checklist/:itemId', {
    schema: {
      tags: ['pr'], params: Type.Object({ id: Uuid, itemId: Uuid }),
      body: Type.Object({ status: lit(ITEM_STATUSES), note: Type.Optional(Type.String({ maxLength: 2000 })), document_id: Type.Optional(NullableUuid) }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, async (c) => updateChecklistItem(c, p, await loadPr(c, p, req.params.id, true), req.params.itemId, req.body, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  app.post('/:id/checklist', {
    schema: {
      tags: ['pr'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        name: Type.String({ minLength: 3, maxLength: 300 }), requirement: lit(['MANDATORY', 'OPTIONAL', 'CONDITIONAL'] as const),
        condition_note: Type.Optional(Type.String({ maxLength: 500 })),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, async (c) => {
      const pr = await loadPr(c, p, req.params.id, true);
      if (['DRAFT', 'CLOSED', 'CANCELLED'].includes(pr.status)) throw conflict('INVALID_STATUS', `Not possible while the PR is ${pr.status}`);
      await addChecklistItem(c, p, pr, req.body, auditCtx(req));
    });
    reply.code(201);
    return prDetail(db, p, req.params.id);
  });

  app.post('/:id/intake-decisions', {
    schema: {
      tags: ['pr'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        decision: lit(INTAKE_DECISIONS), conditions: Type.Optional(Type.String({ maxLength: 2000 })),
        comment: Type.Optional(Type.String({ maxLength: 2000 })), version: Type.Integer({ minimum: 1 }),
      }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, (c) => decideIntake(c, p, req.params.id, req.body, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  // ---------- SLA ----------
  const MilestoneCode = Type.String({ pattern: '^[A-Z_]{2,30}$' });
  app.post('/:id/sla/milestones/:code/complete', {
    schema: { tags: ['pr'], params: Type.Object({ id: Uuid, code: MilestoneCode }), body: Type.Object({ date: Type.Optional(DateStr) }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, async (c) => completeMilestone(c, p, await loadPr(c, p, req.params.id, true), req.params.code, req.body, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  app.post('/:id/sla/milestones/:code/skip', {
    schema: { tags: ['pr'], params: Type.Object({ id: Uuid, code: MilestoneCode }), body: Type.Object({ reason: Type.String({ minLength: 5, maxLength: 1000 }) }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, async (c) => skipMilestone(c, p, await loadPr(c, p, req.params.id, true), req.params.code, req.body.reason, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  app.post('/:id/sla/pauses', {
    schema: {
      tags: ['pr'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        waiting_party: lit(['REQUESTOR', 'VENDOR', 'APPROVER', 'FINANCE', 'LEGAL', 'IT', 'BDA', 'OTHER'] as const),
        reason: Type.String({ minLength: 5, maxLength: 2000 }), start_date: Type.Optional(DateStr), evidence_document_id: Type.Optional(NullableUuid),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    await withTx(db, async (c) => requestPause(c, p, await loadPr(c, p, req.params.id, true), req.body, auditCtx(req)));
    reply.code(201);
    return prDetail(db, p, req.params.id);
  });

  app.post('/:id/sla/pauses/:pauseId/decision', {
    schema: {
      tags: ['pr'], params: Type.Object({ id: Uuid, pauseId: Uuid }),
      body: Type.Object({ decision: lit(['approve', 'reject'] as const), note: Type.Optional(Type.String({ maxLength: 2000 })) }),
    },
  }, async (req) => {
    const p = me(req);
    await withTx(db, async (c) => decidePause(c, p, await loadPr(c, p, req.params.id, true), req.params.pauseId, req.body, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });

  app.post('/:id/sla/pauses/:pauseId/end', {
    schema: { tags: ['pr'], params: Type.Object({ id: Uuid, pauseId: Uuid }), body: Type.Object({ end_date: Type.Optional(DateStr) }) },
  }, async (req) => {
    const p = me(req);
    await withTx(db, async (c) => endPause(c, p, await loadPr(c, p, req.params.id, true), req.params.pauseId, req.body.end_date, auditCtx(req)));
    return prDetail(db, p, req.params.id);
  });
};

export default routes;
