import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type, type Static } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { requirePerm } from '../../core/rbac/policy.js';
import { withTx } from '../../db/pool.js';

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  /** Toàn bộ master data dùng cho dropdown/autocomplete (1 lần gọi). */
  app.get('/all', { schema: { tags: ['master'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const [departments, teams, categories, projects, currencies, holidays, purchaseTypes, packageTypes, unitTypes] = await Promise.all([
      db.query('SELECT id, code, name_vi, name_en, unit_type, parent_id, sort_order FROM departments WHERE is_active ORDER BY sort_order, code'),
      db.query('SELECT id, code, name_vi, name_en, department_id, lead_user_id FROM teams WHERE is_active ORDER BY code'),
      db.query('SELECT id, code, name_vi, name_en, parent_id, sort_order FROM categories WHERE is_active ORDER BY sort_order, code'),
      db.query('SELECT id, code, name FROM projects WHERE is_active ORDER BY code'),
      db.query('SELECT code, name, decimals, rate_to_vnd, is_base FROM currencies WHERE is_active ORDER BY is_base DESC, code'),
      db.query(`SELECT holiday_date, name_vi, name_en FROM holidays WHERE holiday_date >= date_trunc('year', CURRENT_DATE) - interval '1 year' ORDER BY holiday_date`),
      db.query('SELECT code, name_vi, name_en, sort_order FROM purchase_types WHERE is_active ORDER BY sort_order, code'),
      db.query('SELECT code, name_vi, name_en, pricing_mode, sort_order FROM package_types WHERE is_active ORDER BY sort_order, code'),
      db.query('SELECT code, name_vi, name_en, is_branch, sort_order FROM org_unit_types WHERE is_active ORDER BY sort_order, code'),
    ]);
    return {
      departments: departments.rows, teams: teams.rows, categories: categories.rows, projects: projects.rows,
      currencies: currencies.rows, holidays: holidays.rows, purchase_types: purchaseTypes.rows, package_types: packageTypes.rows, unit_types: unitTypes.rows,
      enums: {
        package_pricing_modes: ['ITEMIZED', 'LUMP_SUM', 'MIXED'],
        pr_types: ['goods', 'services', 'it', 'construction', 'other'],
        expense_types: ['CAPEX', 'OPEX'],
        priorities: ['low', 'normal', 'high', 'critical'],
        delay_responsibilities: ['procurement', 'requestor', 'bda', 'it', 'finance', 'approval', 'vendor', 'other'],
        task_statuses: ['todo', 'in_progress', 'blocked', 'done', 'cancelled'],
        unit_types: unitTypes.rows.map((t) => t.code as string),
        plan_statuses: ['DRAFT', 'SUBMITTED', 'APPROVED', 'DEFERRED', 'CANCELLED', 'CARRIED_FORWARD', 'CLOSED'],
        vendor_types: ['OEM', 'DISTRIBUTOR', 'SI', 'SERVICE', 'CONTRACTOR', 'OTHER'],
        ttms_statuses: ['DRAFT', 'INTERNAL_REVIEW', 'RETURNED', 'INTERNAL_APPROVED', 'COMMITTEE_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'],
        payment_types: ['ADVANCE', 'PARTIAL', 'FINAL', 'RETENTION', 'REFUND', 'ADJUSTMENT'],
        payment_statuses: ['REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'SUBMITTED_TO_FINANCE', 'PAID', 'ON_HOLD', 'REJECTED', 'CANCELLED'],
      },
    };
  });

  // ---------- Loại gói mua sắm (Admin tuỳ chỉnh) ----------
  const PackageBody = {
    name_vi: Type.String({ minLength: 2, maxLength: 200 }),
    name_en: Type.String({ minLength: 2, maxLength: 200 }),
    pricing_mode: Type.Union([Type.Literal('ITEMIZED'), Type.Literal('LUMP_SUM'), Type.Literal('MIXED')]),
    description: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 2000 })])),
    sort_order: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000 })),
  };
  const PKG_COLS = 'code, name_vi, name_en, pricing_mode, description, sort_order, is_active';

  app.get('/package-types', { schema: { tags: ['master'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const r = await db.query(
      `SELECT ${PKG_COLS}, (SELECT count(*)::int FROM purchase_requests pr WHERE pr.package_type = pt.code AND pr.deleted_at IS NULL) AS pr_count
         FROM package_types pt ORDER BY sort_order, code`);
    return { items: r.rows };
  });

  app.post('/package-types', {
    schema: { tags: ['master'], body: Type.Object({ code: Type.String({ pattern: '^[A-Z0-9_]{2,30}$' }), ...PackageBody }) },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'master.manage');
    const b = req.body;
    const row = await withTx(db, async (c) => {
      if ((await c.query('SELECT 1 FROM package_types WHERE code = $1', [b.code])).rowCount) throw conflict('PACKAGE_TYPE_EXISTS', `Package type ${b.code} already exists`);
      const r = await c.query(
        `INSERT INTO package_types (code, name_vi, name_en, pricing_mode, description, sort_order) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${PKG_COLS}`,
        [b.code, b.name_vi, b.name_en, b.pricing_mode, b.description ?? null, b.sort_order ?? 0]);
      await writeAudit(c, { ...auditCtx(req), action: 'config.package_type_created', entity: 'package_types', entityId: b.code, after: r.rows[0] });
      return r.rows[0];
    });
    return reply.status(201).send(row);
  });

  app.patch('/package-types/:code', {
    schema: {
      tags: ['master'],
      params: Type.Object({ code: Type.String({ pattern: '^[A-Z0-9_]{2,30}$' }) }),
      body: Type.Object({
        name_vi: Type.Optional(PackageBody.name_vi), name_en: Type.Optional(PackageBody.name_en),
        pricing_mode: Type.Optional(PackageBody.pricing_mode), description: PackageBody.description, sort_order: PackageBody.sort_order,
        is_active: Type.Optional(Type.Boolean()),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'master.manage');
    const b = req.body;
    return withTx(db, async (c) => {
      const cur = await c.query(`SELECT ${PKG_COLS} FROM package_types WHERE code = $1 FOR UPDATE`, [req.params.code]);
      if (!cur.rowCount) throw notFound('Package type');
      if (b.pricing_mode && b.pricing_mode !== cur.rows[0].pricing_mode) {
        const used = await c.query('SELECT count(*)::int AS n FROM purchase_requests WHERE package_type = $1 AND deleted_at IS NULL', [req.params.code]);
        if (used.rows[0].n > 0) throw conflict('PACKAGE_TYPE_IN_USE', 'The pricing mode cannot change while PRs use this package type; add a new type instead', { pr_count: used.rows[0].n });
      }
      const r = await c.query(
        `UPDATE package_types SET name_vi = COALESCE($2, name_vi), name_en = COALESCE($3, name_en), pricing_mode = COALESCE($4, pricing_mode),
                description = CASE WHEN $5::boolean THEN $6 ELSE description END, sort_order = COALESCE($7, sort_order),
                is_active = COALESCE($8, is_active), updated_at = now()
          WHERE code = $1 RETURNING ${PKG_COLS}`,
        [req.params.code, b.name_vi ?? null, b.name_en ?? null, b.pricing_mode ?? null, b.description !== undefined, b.description ?? null, b.sort_order ?? null, b.is_active ?? null]);
      await writeAudit(c, { ...auditCtx(req), action: 'config.package_type_updated', entity: 'package_types', entityId: req.params.code, before: cur.rows[0], after: r.rows[0] });
      return r.rows[0];
    });
  });

  const MatrixItem = Type.Object({
    pr_type: Type.Union([Type.Null(), Type.String({ maxLength: 20 })]),
    min_amount_vnd: Type.String({ pattern: '^[0-9]{1,18}$' }),
    max_amount_vnd: Type.Union([Type.Null(), Type.String({ pattern: '^[0-9]{1,18}$' })]),
    step_no: Type.Integer({ minimum: 1, maximum: 10 }),
    required_role_code: Type.String({ maxLength: 40 }),
    level_name: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 100 })])),
    approver_user_id: Type.Optional(Type.Union([Type.Null(), Type.String({ format: 'uuid' })])),
  });
  type MatrixItemT = Static<typeof MatrixItem>;

  app.get('/approval-matrix', { schema: { tags: ['master'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const r = await db.query(
      `SELECT m.id, m.pr_type, m.min_amount_vnd, m.max_amount_vnd, m.step_no, m.required_role_code, m.level_name, m.approver_user_id,
              u.full_name AS approver_name, m.is_active
         FROM approval_matrix m LEFT JOIN users u ON u.id = m.approver_user_id
        ORDER BY m.pr_type NULLS FIRST, m.min_amount_vnd, m.step_no`);
    return { items: r.rows };
  });

  /** Kiểm tra cấu hình: khoảng hợp lệ, vai trò được phép, dải giá trị liên tục từ 0 đến không giới hạn, các cấp liên tục 1..n, người chỉ định đúng vai trò. */
  async function validateMatrix(c: Parameters<Parameters<typeof withTx>[1]>[0], items: MatrixItemT[]) {
    const FORBIDDEN = ['ADMIN', 'GUEST', 'AUDITOR', 'REQUESTOR'];
    const groups = new Map<string, Map<string, MatrixItemT[]>>();
    for (const it of items) {
      if (it.max_amount_vnd !== null && BigInt(it.max_amount_vnd) <= BigInt(it.min_amount_vnd)) {
        throw badRequest('INVALID_RANGE', 'max_amount_vnd must be greater than min_amount_vnd', it);
      }
      if (FORBIDDEN.includes(it.required_role_code)) throw badRequest('INVALID_APPROVER_ROLE', `${it.required_role_code} cannot be an approver role`);
      const g = groups.get(it.pr_type ?? '') ?? new Map<string, MatrixItemT[]>();
      const key = `${it.min_amount_vnd}|${it.max_amount_vnd ?? ''}`;
      g.set(key, [...(g.get(key) ?? []), it]);
      groups.set(it.pr_type ?? '', g);
    }
    for (const [type, bands] of groups) {
      const sorted = [...bands.values()].map((v) => v[0]).sort((x, y) => (BigInt(x.min_amount_vnd) < BigInt(y.min_amount_vnd) ? -1 : 1));
      if (BigInt(sorted[0].min_amount_vnd) !== 0n) throw badRequest('MATRIX_GAP', `Ma trận (${type || 'mọi loại'}) phải bắt đầu từ 0`);
      for (let i = 0; i < sorted.length; i++) {
        const next = sorted[i + 1];
        if (!next) { if (sorted[i].max_amount_vnd !== null) throw badRequest('MATRIX_GAP', `Dải cuối (${type || 'mọi loại'}) phải không giới hạn trên`); }
        else if (sorted[i].max_amount_vnd === null || BigInt(sorted[i].max_amount_vnd!) !== BigInt(next.min_amount_vnd)) {
          throw badRequest('MATRIX_GAP', `Các dải giá trị (${type || 'mọi loại'}) phải liên tục, không chồng lấn`);
        }
      }
      for (const v of bands.values()) {
        const nos = v.map((x) => x.step_no).sort((x, y) => x - y);
        if (nos.some((n, i) => n !== i + 1)) throw badRequest('MATRIX_STEPS', 'Các cấp trong mỗi dải phải liên tục 1..n, không trùng');
      }
    }
    for (const it of items) {
      if (!it.approver_user_id) continue;
      const u = await c.query(
        `SELECT 1 FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
          WHERE u.id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = $2`, [it.approver_user_id, it.required_role_code]);
      if (!u.rowCount) throw badRequest('INVALID_APPROVER_USER', 'Người chỉ định phải đang hoạt động và có đúng vai trò của cấp', it);
    }
  }

  /** Maker: đề xuất thay đổi ma trận (chưa có hiệu lực). */
  app.post('/approval-matrix/proposals', {
    schema: { tags: ['master'], body: Type.Object({ items: Type.Array(MatrixItem, { minItems: 1, maxItems: 200 }), reason: Type.String({ minLength: 3, maxLength: 1000 }) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'master.manage');
    return withTx(db, async (c) => {
      await validateMatrix(c, req.body.items);
      const r = await c.query(
        `INSERT INTO approval_matrix_proposals (items, reason, proposed_by) VALUES ($1::jsonb,$2,$3) RETURNING id, status, proposed_at`,
        [JSON.stringify(req.body.items), req.body.reason, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'config.approval_matrix_proposed', entity: 'approval_matrix', entityId: r.rows[0].id, after: { reason: req.body.reason, items: req.body.items } });
      return { id: r.rows[0].id, status: r.rows[0].status, proposed_at: r.rows[0].proposed_at };
    });
  });

  app.get('/approval-matrix/proposals', { schema: { tags: ['master'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const r = await db.query(
      `SELECT pp.id, pp.items, pp.reason, pp.status, pp.proposed_at, pu.full_name AS proposed_by_name, pp.proposed_by,
              pp.decided_at, du.full_name AS decided_by_name, pp.decision_comment
         FROM approval_matrix_proposals pp JOIN users pu ON pu.id = pp.proposed_by LEFT JOIN users du ON du.id = pp.decided_by
        ORDER BY pp.proposed_at DESC LIMIT 50`);
    return { items: r.rows };
  });

  /** Checker: duyệt/từ chối. Người đề xuất không được tự duyệt (SoD). Khi duyệt, ma trận mới có hiệu lực ngay cho các lần trình duyệt sau (PR đang chạy giữ nguyên các bước đã tạo). */
  app.post('/approval-matrix/proposals/:id/decision', {
    schema: {
      tags: ['master'], params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
      body: Type.Object({ decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]), comment: Type.Optional(Type.String({ maxLength: 1000 })) }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'master.approve_config');
    return withTx(db, async (c) => {
      const cur = await c.query('SELECT * FROM approval_matrix_proposals WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!cur.rowCount) throw notFound('Proposal');
      const prop = cur.rows[0];
      if (prop.status !== 'pending') throw conflict('PROPOSAL_NOT_PENDING', 'Đề xuất đã được xử lý');
      if (prop.proposed_by === p.id) throw forbidden('Maker-checker: người đề xuất không được tự duyệt', 'SOD_VIOLATION');
      if (req.body.decision === 'reject' && !req.body.comment) throw badRequest('COMMENT_REQUIRED', 'Cần ghi lý do từ chối');
      if (req.body.decision === 'approve') {
        const items = prop.items as MatrixItemT[];
        await validateMatrix(c, items);
        const before = (await c.query('SELECT pr_type, min_amount_vnd, max_amount_vnd, step_no, required_role_code, level_name, approver_user_id FROM approval_matrix ORDER BY 1,2,4')).rows;
        await c.query('DELETE FROM approval_matrix');
        for (const it of items) {
          await c.query(
            'INSERT INTO approval_matrix (pr_type, min_amount_vnd, max_amount_vnd, step_no, required_role_code, level_name, approver_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
            [it.pr_type, it.min_amount_vnd, it.max_amount_vnd, it.step_no, it.required_role_code, it.level_name ?? null, it.approver_user_id ?? null]);
        }
        await writeAudit(c, { ...auditCtx(req), action: 'config.approval_matrix_replaced', entity: 'approval_matrix', entityId: prop.id, before, after: items });
      }
      const status = req.body.decision === 'approve' ? 'approved' : 'rejected';
      await c.query('UPDATE approval_matrix_proposals SET status = $2, decided_by = $3, decided_at = now(), decision_comment = $4 WHERE id = $1',
        [prop.id, status, p.id, req.body.comment ?? null]);
      await writeAudit(c, { ...auditCtx(req), action: `config.approval_matrix_proposal_${status}`, entity: 'approval_matrix', entityId: prop.id, after: { comment: req.body.comment ?? null } });
      return { id: prop.id, status };
    });
  });

  // ---------- Quy tắc phê duyệt TTMS (nội bộ) ----------
  app.get('/approval-rules', { schema: { tags: ['master'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const r = await db.query(
      `SELECT id, stage, category_id, purchase_type, min_amount_vnd, max_amount_vnd, step_no, required_role_code, is_active
         FROM approval_rules ORDER BY stage, category_id NULLS FIRST, purchase_type NULLS FIRST, min_amount_vnd, step_no`);
    return { items: r.rows };
  });

  app.put('/approval-rules', {
    schema: {
      tags: ['master'],
      body: Type.Object({
        items: Type.Array(Type.Object({
          category_id: Type.Union([Type.Null(), Type.String({ format: 'uuid' })]),
          purchase_type: Type.Union([Type.Null(), Type.String({ maxLength: 30 })]),
          min_amount_vnd: Type.String({ pattern: '^[0-9]{1,18}$' }),
          max_amount_vnd: Type.Union([Type.Null(), Type.String({ pattern: '^[0-9]{1,18}$' })]),
          step_no: Type.Integer({ minimum: 1, maximum: 10 }),
          required_role_code: Type.String({ maxLength: 40 }),
        }), { minItems: 1, maxItems: 300 }),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'master.manage');
    for (const it of req.body.items) {
      if (it.max_amount_vnd !== null && BigInt(it.max_amount_vnd) <= BigInt(it.min_amount_vnd)) {
        throw badRequest('INVALID_RANGE', 'max_amount_vnd must be greater than min_amount_vnd', it);
      }
      if (['ADMIN', 'GUEST', 'AUDITOR', 'REQUESTOR'].includes(it.required_role_code)) {
        throw badRequest('INVALID_APPROVER_ROLE', `${it.required_role_code} cannot be an approver role`);
      }
    }
    return withTx(db, async (c) => {
      const before = (await c.query(`SELECT category_id, purchase_type, min_amount_vnd, max_amount_vnd, step_no, required_role_code FROM approval_rules WHERE stage = 'INTERNAL' ORDER BY 1,2,3,5`)).rows;
      await c.query(`DELETE FROM approval_rules WHERE stage = 'INTERNAL'`);
      for (const it of req.body.items) {
        await c.query(
          `INSERT INTO approval_rules (stage, category_id, purchase_type, min_amount_vnd, max_amount_vnd, step_no, required_role_code)
           VALUES ('INTERNAL',$1,$2,$3,$4,$5,$6)`,
          [it.category_id, it.purchase_type, it.min_amount_vnd, it.max_amount_vnd, it.step_no, it.required_role_code]);
      }
      await writeAudit(c, { ...auditCtx(req), action: 'config.approval_rules_replaced', entity: 'approval_rules', before, after: req.body.items });
      return { items: req.body.items };
    });
  });

  // ---------- HĐQLMS: 5 ghế ----------
  app.get('/committee', { schema: { tags: ['master'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const [seats, settings] = await Promise.all([
      db.query(`SELECT cm.seat, cm.user_id, u.full_name, u.title FROM committee_members cm JOIN users u ON u.id = cm.user_id ORDER BY cm.seat`),
      db.query(`SELECT key, value FROM system_settings WHERE key LIKE 'committee.%'`),
    ]);
    return { seats: seats.rows, settings: Object.fromEntries(settings.rows.map((r) => [r.key, r.value])) };
  });

  const SEAT_ROLE: Record<string, string> = {
    MEMBER_1: 'COMMITTEE', MEMBER_2: 'COMMITTEE', MEMBER_3: 'COMMITTEE', VICE_CHAIR: 'COMMITTEE_VICE_CHAIR', CHAIR: 'COMMITTEE_CHAIR',
  };
  app.put('/committee', {
    schema: {
      tags: ['master'],
      body: Type.Object({
        seats: Type.Object({
          MEMBER_1: Type.String({ format: 'uuid' }), MEMBER_2: Type.String({ format: 'uuid' }), MEMBER_3: Type.String({ format: 'uuid' }),
          VICE_CHAIR: Type.String({ format: 'uuid' }), CHAIR: Type.String({ format: 'uuid' }),
        }),
        members_mode: Type.Union([Type.Literal('parallel'), Type.Literal('sequential')]),
        threshold_vnd: Type.String({ pattern: '^[0-9]{1,18}$' }),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'master.manage');
    const ids = Object.values(req.body.seats);
    if (new Set(ids).size !== ids.length) throw badRequest('DUPLICATE_SEAT_HOLDER', 'One person cannot hold two committee seats');
    return withTx(db, async (c) => {
      for (const [seat, userId] of Object.entries(req.body.seats)) {
        const ok = await c.query(
          `SELECT 1 FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
            WHERE u.id = $1 AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = $2`, [userId, SEAT_ROLE[seat]]);
        if (!ok.rowCount) throw badRequest('SEAT_ROLE_MISMATCH', `${seat} must be held by an active user with role ${SEAT_ROLE[seat]}`);
      }
      const before = (await c.query('SELECT seat, user_id FROM committee_members ORDER BY seat')).rows;
      await c.query('DELETE FROM committee_members');
      for (const [seat, userId] of Object.entries(req.body.seats)) {
        await c.query('INSERT INTO committee_members (seat, user_id, updated_by) VALUES ($1,$2,$3)', [seat, userId, p.id]);
      }
      for (const [key, value] of [['committee.members_mode', req.body.members_mode], ['committee.threshold_vnd', req.body.threshold_vnd]] as const) {
        await c.query(`INSERT INTO system_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
                       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
          [key, JSON.stringify(value), p.id]);
      }
      await writeAudit(c, { ...auditCtx(req), action: 'config.committee_updated', entity: 'committee', before, after: req.body });
      return { ok: true };
    });
  });

  // ---------- Cài đặt kiểm soát: đổi qua Maker-Checker ----------
  // Chỉ các khoá trong danh sách này đổi được bằng đề xuất; kiểu giá trị được kiểm tra.
  const CONTROL_SETTINGS: Record<string, 'boolean'> = { 'payment.require_acceptance': 'boolean' };

  app.get('/control-settings', { schema: { tags: ['master'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const keys = Object.keys(CONTROL_SETTINGS);
    const [cur, props] = await Promise.all([
      db.query('SELECT key, value, description FROM system_settings WHERE key = ANY($1::text[]) ORDER BY key', [keys]),
      db.query(
        `SELECT pp.id, pp.setting_key, pp.new_value, pp.reason, pp.status, pp.proposed_at, pu.full_name AS proposed_by_name, pp.proposed_by,
                pp.decided_at, du.full_name AS decided_by_name, pp.decision_comment
           FROM control_setting_proposals pp JOIN users pu ON pu.id = pp.proposed_by LEFT JOIN users du ON du.id = pp.decided_by
          ORDER BY pp.proposed_at DESC LIMIT 50`),
    ]);
    return { settings: cur.rows, proposals: props.rows };
  });

  app.post('/control-settings/proposals', {
    schema: { tags: ['master'], body: Type.Object({ setting_key: Type.String({ maxLength: 100 }), new_value: Type.Boolean(), reason: Type.String({ minLength: 5, maxLength: 1000 }) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'master.manage');
    if (!(req.body.setting_key in CONTROL_SETTINGS)) throw badRequest('SETTING_NOT_CONTROLLED', 'This setting cannot be changed through proposals');
    return withTx(db, async (c) => {
      const cur = await c.query('SELECT value FROM system_settings WHERE key = $1', [req.body.setting_key]);
      if (!cur.rowCount) throw notFound('Setting');
      if (cur.rows[0].value === req.body.new_value) throw conflict('NO_CHANGE', 'The setting already has this value');
      const dup = await c.query(`SELECT 1 FROM control_setting_proposals WHERE setting_key = $1 AND status = 'pending'`, [req.body.setting_key]);
      if (dup.rowCount) throw conflict('PROPOSAL_PENDING', 'A proposal for this setting is already pending');
      const r = await c.query(
        `INSERT INTO control_setting_proposals (setting_key, new_value, reason, proposed_by) VALUES ($1,$2::jsonb,$3,$4) RETURNING id, status`,
        [req.body.setting_key, JSON.stringify(req.body.new_value), req.body.reason, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'config.control_setting_proposed', entity: 'system_settings', entityId: r.rows[0].id, before: { value: cur.rows[0].value }, after: { key: req.body.setting_key, new_value: req.body.new_value, reason: req.body.reason } });
      return { id: r.rows[0].id, status: r.rows[0].status };
    });
  });

  app.post('/control-settings/proposals/:id/decision', {
    schema: {
      tags: ['master'], params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
      body: Type.Object({ decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]), comment: Type.Optional(Type.String({ maxLength: 1000 })) }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'master.approve_config');
    return withTx(db, async (c) => {
      const cur = await c.query('SELECT * FROM control_setting_proposals WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!cur.rowCount) throw notFound('Proposal');
      const prop = cur.rows[0];
      if (prop.status !== 'pending') throw conflict('PROPOSAL_NOT_PENDING', 'Đề xuất đã được xử lý');
      if (prop.proposed_by === p.id) throw forbidden('Maker-checker: người đề xuất không được tự duyệt', 'SOD_VIOLATION');
      if (req.body.decision === 'reject' && !req.body.comment) throw badRequest('COMMENT_REQUIRED', 'Cần ghi lý do từ chối');
      if (req.body.decision === 'approve') {
        const before = (await c.query('SELECT value FROM system_settings WHERE key = $1', [prop.setting_key])).rows[0]?.value;
        await c.query('UPDATE system_settings SET value = $2::jsonb, updated_by = $3, updated_at = now() WHERE key = $1', [prop.setting_key, JSON.stringify(prop.new_value), p.id]);
        await writeAudit(c, { ...auditCtx(req), action: 'config.control_setting_changed', entity: 'system_settings', entityId: prop.id, before: { key: prop.setting_key, value: before }, after: { key: prop.setting_key, value: prop.new_value } });
      }
      const status = req.body.decision === 'approve' ? 'approved' : 'rejected';
      await c.query('UPDATE control_setting_proposals SET status = $2, decided_by = $3, decided_at = now(), decision_comment = $4 WHERE id = $1', [prop.id, status, p.id, req.body.comment ?? null]);
      await writeAudit(c, { ...auditCtx(req), action: `config.control_setting_proposal_${status}`, entity: 'system_settings', entityId: prop.id, after: { key: prop.setting_key, comment: req.body.comment ?? null } });
      return { id: prop.id, status };
    });
  });

  // ---------- SLA: mốc + số ngày mục tiêu ----------
  app.get('/sla', { schema: { tags: ['master'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const [milestones, rules] = await Promise.all([
      db.query('SELECT code, seq, name_vi, name_en, committee_only, is_active FROM sla_milestones ORDER BY seq'),
      db.query(`SELECT r.id, r.purchase_type, r.priority, r.milestone_code, r.target_days FROM sla_rules r JOIN sla_milestones m ON m.code = r.milestone_code
                 WHERE r.is_active ORDER BY r.purchase_type NULLS FIRST, r.priority NULLS FIRST, m.seq`),
    ]);
    return { milestones: milestones.rows, rules: rules.rows };
  });

  /** Thay toàn bộ quy tắc SLA. Bắt buộc có quy tắc chung (không loại, không ưu tiên) cho mọi mốc đang dùng. Áp dụng cho PR nộp sau thời điểm đổi (PR cũ giữ baseline). */
  app.put('/sla-rules', {
    schema: {
      tags: ['master'],
      body: Type.Object({
        items: Type.Array(Type.Object({
          purchase_type: Type.Union([Type.Null(), Type.String({ maxLength: 30 })]),
          priority: Type.Union([Type.Null(), Type.Union(['critical', 'high', 'normal', 'low'].map((v) => Type.Literal(v)))]),
          milestone_code: Type.String({ maxLength: 30 }),
          target_days: Type.Integer({ minimum: 0, maximum: 365 }),
        }), { minItems: 1, maxItems: 1000 }),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'master.manage');
    return withTx(db, async (c) => {
      const ms = (await c.query('SELECT code FROM sla_milestones WHERE is_active')).rows.map((r) => r.code as string);
      const types = new Set((await c.query('SELECT code FROM purchase_types')).rows.map((r) => r.code as string));
      const seen = new Set<string>();
      for (const it of req.body.items) {
        if (!ms.includes(it.milestone_code)) throw badRequest('INVALID_MILESTONE', `Unknown or inactive milestone ${it.milestone_code}`);
        if (it.purchase_type !== null && !types.has(it.purchase_type)) throw badRequest('INVALID_PURCHASE_TYPE', `Unknown purchase type ${it.purchase_type}`);
        const k = `${it.purchase_type ?? '*'}|${it.priority ?? '*'}|${it.milestone_code}`;
        if (seen.has(k)) throw badRequest('DUPLICATE_RULE', `Duplicate rule ${k}`);
        seen.add(k);
      }
      const missing = ms.filter((m) => !seen.has(`*|*|${m}`));
      if (missing.length) throw badRequest('GENERIC_RULE_REQUIRED', 'Each active milestone needs a generic rule', missing);
      const before = (await c.query('SELECT purchase_type, priority, milestone_code, target_days FROM sla_rules WHERE is_active ORDER BY 3,1,2')).rows;
      await c.query('DELETE FROM sla_rules');
      for (const it of req.body.items) {
        await c.query('INSERT INTO sla_rules (purchase_type, priority, milestone_code, target_days) VALUES ($1,$2,$3,$4)',
          [it.purchase_type, it.priority, it.milestone_code, it.target_days]);
      }
      await writeAudit(c, { ...auditCtx(req), action: 'config.sla_rules_replaced', entity: 'sla_rules', before, after: req.body.items });
      return { items: req.body.items };
    });
  });

  // ---------- Mẫu checklist hồ sơ đầu vào ----------
  app.get('/checklist-templates', { schema: { tags: ['master'] } }, async (req) => {
    requirePerm(me(req), 'master.read');
    const [t, i] = await Promise.all([
      db.query(`SELECT t.id, t.code, t.name_vi, t.name_en, t.purchase_type, t.category_id, c.code AS category_code, t.min_amount_vnd, t.is_active
                  FROM checklist_templates t LEFT JOIN categories c ON c.id = t.category_id ORDER BY t.code`),
      db.query('SELECT id, template_id, sort_order, name_vi, name_en, requirement, condition_note FROM checklist_template_items ORDER BY template_id, sort_order'),
    ]);
    return { items: t.rows.map((x) => ({ ...x, items: i.rows.filter((y) => y.template_id === x.id) })) };
  });

  const ReqLit = Type.Union(['MANDATORY', 'OPTIONAL', 'CONDITIONAL'].map((v) => Type.Literal(v)));
  app.post('/checklist-templates', {
    schema: {
      tags: ['master'],
      body: Type.Object({
        code: Type.String({ pattern: '^[A-Z0-9_-]{2,40}$' }), name_vi: Type.String({ minLength: 2, maxLength: 200 }), name_en: Type.String({ minLength: 2, maxLength: 200 }),
        purchase_type: Type.Union([Type.Null(), Type.String({ maxLength: 30 })]), category_id: Type.Union([Type.Null(), Type.String({ format: 'uuid' })]),
        min_amount_vnd: Type.String({ pattern: '^[0-9]{1,18}$' }),
        items: Type.Array(Type.Object({
          name_vi: Type.String({ minLength: 3, maxLength: 300 }), name_en: Type.String({ minLength: 3, maxLength: 300 }), requirement: ReqLit,
          condition_note: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 500 })])),
        }), { minItems: 1, maxItems: 50 }),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'master.manage');
    const b = req.body;
    for (const it of b.items) if (it.requirement === 'CONDITIONAL' && !it.condition_note?.trim()) throw badRequest('CONDITION_REQUIRED', `Conditional item "${it.name_vi}" needs a condition note`);
    const id = await withTx(db, async (c) => {
      if (b.purchase_type && !(await c.query('SELECT 1 FROM purchase_types WHERE code = $1', [b.purchase_type])).rowCount) throw badRequest('INVALID_PURCHASE_TYPE', 'Unknown purchase type');
      if (b.category_id && !(await c.query('SELECT 1 FROM categories WHERE id = $1', [b.category_id])).rowCount) throw badRequest('INVALID_CATEGORY', 'Unknown category');
      if ((await c.query('SELECT 1 FROM checklist_templates WHERE code = $1', [b.code])).rowCount) throw badRequest('DUPLICATE_CODE', 'Template code already exists');
      const t = await c.query(`INSERT INTO checklist_templates (code, name_vi, name_en, purchase_type, category_id, min_amount_vnd) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [b.code, b.name_vi, b.name_en, b.purchase_type, b.category_id, b.min_amount_vnd]);
      for (const [i, it] of b.items.entries()) {
        await c.query('INSERT INTO checklist_template_items (template_id, sort_order, name_vi, name_en, requirement, condition_note) VALUES ($1,$2,$3,$4,$5,$6)',
          [t.rows[0].id, (i + 1) * 10, it.name_vi, it.name_en, it.requirement, it.condition_note ?? null]);
      }
      await writeAudit(c, { ...auditCtx(req), action: 'config.checklist_template_created', entity: 'checklist_templates', entityId: t.rows[0].id, after: b });
      return t.rows[0].id as string;
    });
    reply.code(201);
    return { id };
  });

  /** Bật / tắt mẫu (không xoá để giữ liên kết với checklist của PR đã sinh). */
  app.patch('/checklist-templates/:id', {
    schema: { tags: ['master'], params: Type.Object({ id: Type.String({ format: 'uuid' }) }), body: Type.Object({ is_active: Type.Boolean() }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'master.manage');
    return withTx(db, async (c) => {
      const r = await c.query('UPDATE checklist_templates SET is_active = $2 WHERE id = $1 RETURNING id, code, is_active', [req.params.id, req.body.is_active]);
      if (!r.rowCount) throw notFound('Checklist template');
      await writeAudit(c, { ...auditCtx(req), action: 'config.checklist_template_toggled', entity: 'checklist_templates', entityId: req.params.id, after: req.body });
      return r.rows[0];
    });
  });
};

export default routes;
