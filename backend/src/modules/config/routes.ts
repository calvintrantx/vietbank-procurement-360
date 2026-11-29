/**
 * Administration Studio API (/api/v1/config): cấu hình Low-code có quản trị + dữ liệu Custom Field + giám sát Automation.
 *
 * Quyền: config.read (xem), config.design (soạn - Maker), config.review (kiểm tra - Checker 1), config.approve (phê duyệt & publish,
 * rollback - Checker 2). Ba vai trò phải là ba người khác nhau cho cùng một phiên bản (kiểm tra ở service + ràng buộc DB).
 */
import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { can, prAccessCond, requirePerm, SqlParams, taskAccessCond, type Principal } from '../../core/rbac/policy.js';
import { withTx, type DbClient } from '../../db/pool.js';
import { checkExpression, evalExpr, FUNCTIONS } from './expression.js';
import {
  AUTOMATION_ACTIONS, AUTOMATION_EVENTS, CONFIG_KINDS, DATA_ENABLED_ENTITIES, ENTITIES, FIELD_TYPES, FORBIDDEN_ACTIONS, LOOKUP_TARGETS, NODE_TYPES,
  VALIDATION_PRESETS, checkRecordData, previewForm, testPayload, validateFieldSet, validatePayload, type ConfigKind, type FieldDef, type FieldSetPayload,
} from './kinds.js';
import {
  activeFieldSet, activeVersion, approveVersion, createDraft, createItem, exportBundle, getItem, getVersion, importBundle, reviewVersion,
  rollbackTo, submitVersion, updateDraft, withdrawVersion,
} from './service.js';
import { processAutomation, retryRun } from './automation.js';
import { DYNAMIC_RECIPIENTS } from '../notifications/engine.js';

const Uuid = Type.String({ format: 'uuid' });
const Kind = Type.Union(CONFIG_KINDS.map((k) => Type.Literal(k)));

/** Bản ghi gốc (để kiểm tra phạm vi + làm ngữ cảnh công thức). Ngoài phạm vi -> 404 (chống IDOR). */
async function loadRecord(c: DbClient, p: Principal, entity: string, id: string, perm: 'read' | 'update', lock = false): Promise<Record<string, unknown>> {
  const params = new SqlParams();
  const idP = params.add(id);
  if (entity === 'pr') {
    const r = await c.query(
      `SELECT pr.code, pr.title, pr.pr_type, pr.expense_type, pr.priority, pr.status, pr.budget_amount, pr.budget_amount_vnd, pr.currency, pr.deadline::text,
              pr.received_date::text, pr.progress, pr.is_confidential, pr.package_type
         FROM purchase_requests pr WHERE pr.id = ${idP} AND pr.deleted_at IS NULL AND ${prAccessCond(p, `pr.${perm}`, 'pr', params)} ${lock ? 'FOR UPDATE OF pr' : ''}`, params.values);
    if (!r.rowCount) throw notFound('PR');
    return r.rows[0];
  }
  if (entity === 'task') {
    const r = await c.query(
      `SELECT t.code, t.title, t.status, t.priority, t.deadline::text, t.progress, t.assigned_date::text, t.completed_date::text
         FROM tasks t WHERE t.id = ${idP} AND t.deleted_at IS NULL AND ${taskAccessCond(p, `task.${perm}`, 't', params)} ${lock ? 'FOR UPDATE OF t' : ''}`, params.values);
    if (!r.rowCount) throw notFound('Task');
    return r.rows[0];
  }
  throw badRequest('ENTITY_NOT_DATA_ENABLED', `Đối tượng ${entity} chưa hỗ trợ nhập dữ liệu Custom Field`);
}

const canView = (p: Principal, f: FieldDef) => !f.view_permission || can(p, f.view_permission);
const canEdit = (p: Principal, f: FieldDef) => !f.read_only && !['CALCULATED', 'FORMULA'].includes(f.type) && !f.deprecated && canView(p, f) && (!f.edit_permission || can(p, f.edit_permission));
const publicField = (p: Principal, f: FieldDef) => ({ ...f, editable: canEdit(p, f) });

const plugin: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  // ---------------- Danh mục (metadata cho Studio) ----------------
  app.get('/catalog', { schema: { tags: ['config'] } }, async (req) => {
    requirePerm(me(req), 'config.read');
    return {
      kinds: CONFIG_KINDS, entities: Object.entries(ENTITIES).map(([code, e]) => ({ code, label: e.label, base_fields: e.base, data_enabled: (DATA_ENABLED_ENTITIES as readonly string[]).includes(code) })),
      field_types: FIELD_TYPES, validation_presets: Object.keys(VALIDATION_PRESETS), lookup_targets: LOOKUP_TARGETS,
      functions: Object.keys(FUNCTIONS), automation: { events: AUTOMATION_EVENTS, actions: AUTOMATION_ACTIONS, forbidden_actions: FORBIDDEN_ACTIONS, dynamic_recipients: DYNAMIC_RECIPIENTS },
      workflow: { node_types: NODE_TYPES, edge_kinds: ['NORMAL', 'RETURN', 'REJECT'] },
    };
  });

  // Formula Builder: kiểm tra và tính thử biểu thức (không có quyền ghi gì)
  app.post('/expressions/evaluate', {
    schema: { tags: ['config'], body: Type.Object({ expression: Type.String({ minLength: 1, maxLength: 2000 }), context: Type.Optional(Type.Record(Type.String(), Type.Unknown())) }) },
  }, async (req) => {
    requirePerm(me(req), 'config.read');
    const chk = checkExpression(req.body.expression);
    if (!chk.ok) return { ok: false, errors: chk.errors, refs: [] };
    try { return { ok: true, refs: chk.refs, value: evalExpr(req.body.expression, (req.body.context ?? {}) as Record<string, unknown>) }; }
    catch (e) { return { ok: false, refs: chk.refs, errors: [e instanceof Error ? e.message : String(e)] }; }
  });

  // ---------------- Hạng mục & phiên bản ----------------
  app.get('/items', { schema: { tags: ['config'], querystring: Type.Object({ kind: Type.Optional(Kind) }) } }, async (req) => {
    requirePerm(me(req), 'config.read');
    const r = await db.query(
      `SELECT i.id, i.kind, i.code, i.name, i.description, i.entity, i.is_active, i.updated_at,
              (SELECT json_build_object('id', v.id, 'version_no', v.version_no, 'effective_from', v.effective_from) FROM config_versions v
                WHERE v.item_id = i.id AND v.status = 'PUBLISHED' AND v.effective_from <= now() ORDER BY v.effective_from DESC, v.version_no DESC LIMIT 1) AS active,
              (SELECT json_build_object('id', v.id, 'version_no', v.version_no, 'status', v.status) FROM config_versions v
                WHERE v.item_id = i.id AND v.status IN ('DRAFT','IN_REVIEW','REVIEWED') LIMIT 1) AS open_version,
              (SELECT count(*)::int FROM config_versions v WHERE v.item_id = i.id AND v.status = 'PUBLISHED' AND v.effective_from > now()) AS scheduled
         FROM config_items i ${req.query.kind ? 'WHERE i.kind = $1' : ''} ORDER BY i.kind, i.code`, req.query.kind ? [req.query.kind] : []);
    return { items: r.rows };
  });

  app.post('/items', {
    schema: {
      tags: ['config'],
      body: Type.Object({
        kind: Kind, code: Type.String({ pattern: '^[A-Z][A-Z0-9_]{1,59}$' }), name: Type.String({ minLength: 2, maxLength: 200 }),
        description: Type.Optional(Type.String({ maxLength: 2000 })), payload: Type.Unknown(), change_note: Type.Optional(Type.String({ maxLength: 1000 })),
      }),
    },
  }, async (req, reply) => {
    const p = me(req); requirePerm(p, 'config.design');
    const r = await withTx(db, (c) => createItem(c, p, auditCtx(req), req.body as any));
    reply.code(201);
    return r;
  });

  app.get('/items/:id', { schema: { tags: ['config'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    requirePerm(me(req), 'config.read');
    const item = await getItem(db, req.params.id);
    const versions = await db.query(
      `SELECT v.id, v.version_no, v.status, v.change_note, v.source, v.effective_from, v.rollback_of, v.payload_hash, v.created_at,
              (v.validation->>'valid')::boolean AS valid,
              cu.full_name AS created_by_name, su.full_name AS submitted_by_name, ru.full_name AS reviewed_by_name, au.full_name AS approved_by_name,
              v.submitted_at, v.reviewed_at, v.approved_at, v.reject_reason
         FROM config_versions v JOIN users cu ON cu.id = v.created_by LEFT JOIN users su ON su.id = v.submitted_by
         LEFT JOIN users ru ON ru.id = v.reviewed_by LEFT JOIN users au ON au.id = v.approved_by
        WHERE v.item_id = $1 ORDER BY v.version_no DESC`, [item.id]);
    const active = await activeVersion(db, item.id);
    return { item, active_version_id: active?.id ?? null, versions: versions.rows };
  });

  app.patch('/items/:id', {
    schema: { tags: ['config'], params: Type.Object({ id: Uuid }), body: Type.Object({ is_active: Type.Boolean(), reason: Type.String({ minLength: 3, maxLength: 1000 }) }) },
  }, async (req) => {
    // Tắt / bật khẩn cấp một cấu hình (không đổi nội dung): cần quyền phê duyệt cấu hình
    const p = me(req); requirePerm(p, 'config.approve');
    return withTx(db, async (c) => {
      const it = await getItem(c, req.params.id);
      await c.query('UPDATE config_items SET is_active = $2, updated_at = now() WHERE id = $1', [it.id, req.body.is_active]);
      await writeAudit(c, { ...auditCtx(req), action: req.body.is_active ? 'config.item_enabled' : 'config.item_disabled', entity: 'config_item', entityId: it.id, before: { is_active: it.is_active }, after: { is_active: req.body.is_active, reason: req.body.reason } });
      return { id: it.id, is_active: req.body.is_active };
    });
  });

  app.post('/items/:id/drafts', {
    schema: { tags: ['config'], params: Type.Object({ id: Uuid }), body: Type.Object({ payload: Type.Optional(Type.Unknown()), from_version_id: Type.Optional(Uuid), change_note: Type.Optional(Type.String({ maxLength: 1000 })) }) },
  }, async (req, reply) => {
    const p = me(req); requirePerm(p, 'config.design');
    const r = await withTx(db, (c) => createDraft(c, p, auditCtx(req), req.params.id, { ...(req.body as any), source: req.body.from_version_id ? 'CLONE' : 'STUDIO' }));
    reply.code(201);
    return r;
  });

  app.get('/versions/:id', { schema: { tags: ['config'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    requirePerm(me(req), 'config.read');
    return getVersion(db, req.params.id);
  });

  app.put('/versions/:id', {
    schema: { tags: ['config'], params: Type.Object({ id: Uuid }), body: Type.Object({ payload: Type.Unknown(), change_note: Type.Optional(Type.String({ maxLength: 1000 })) }) },
  }, async (req) => {
    const p = me(req); requirePerm(p, 'config.design');
    return withTx(db, (c) => updateDraft(c, p, auditCtx(req), req.params.id, req.body as any));
  });

  app.post('/versions/:id/validate', { schema: { tags: ['config'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    requirePerm(me(req), 'config.read');
    const v = await getVersion(db, req.params.id);
    return validatePayload(v.kind as ConfigKind, v.payload);
  });

  // Sandbox Test: chạy thử với dữ liệu mẫu, không ghi dữ liệu nghiệp vụ; lưu kết quả lần chạy thử vào phiên bản
  app.post('/versions/:id/test', {
    schema: { tags: ['config'], params: Type.Object({ id: Uuid }), body: Type.Object({ sample: Type.Record(Type.String(), Type.Unknown()) }) },
  }, async (req) => {
    const p = me(req); requirePerm(p, 'config.read');
    return withTx(db, async (c) => {
      const v = await getVersion(c, req.params.id, true);
      const validation = validatePayload(v.kind as ConfigKind, v.payload);
      if (!validation.valid) throw unprocessable('CONFIG_INVALID', 'Cấu hình chưa hợp lệ', validation.issues);
      let result: unknown;
      try { result = testPayload(v.kind as ConfigKind, v.payload, req.body.sample); }
      catch (e) { throw unprocessable('TEST_FAILED', e instanceof Error ? e.message : String(e)); }
      if (['DRAFT', 'IN_REVIEW', 'REVIEWED'].includes(v.status)) {
        await c.query('UPDATE config_versions SET test_result = $2::jsonb, updated_at = now() WHERE id = $1',
          [v.id, JSON.stringify({ at: new Date().toISOString(), by: p.username, sample: req.body.sample, result })]);
      }
      return { result };
    });
  });

  app.post('/versions/:id/submit', { schema: { tags: ['config'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req); requirePerm(p, 'config.design');
    return withTx(db, (c) => submitVersion(c, p, auditCtx(req), req.params.id));
  });
  app.post('/versions/:id/withdraw', { schema: { tags: ['config'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req); requirePerm(p, 'config.design');
    return withTx(db, (c) => withdrawVersion(c, p, auditCtx(req), req.params.id));
  });
  app.post('/versions/:id/review', {
    schema: { tags: ['config'], params: Type.Object({ id: Uuid }), body: Type.Object({ decision: Type.Union([Type.Literal('pass'), Type.Literal('reject')]), comment: Type.Optional(Type.String({ maxLength: 1000 })) }) },
  }, async (req) => {
    const p = me(req); requirePerm(p, 'config.review');
    return withTx(db, (c) => reviewVersion(c, p, auditCtx(req), req.params.id, req.body));
  });
  app.post('/versions/:id/approve', {
    schema: {
      tags: ['config'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ decision: Type.Union([Type.Literal('approve'), Type.Literal('reject')]), comment: Type.Optional(Type.String({ maxLength: 1000 })), effective_from: Type.Optional(Type.String({ format: 'date-time' })) }),
    },
  }, async (req) => {
    const p = me(req); requirePerm(p, 'config.approve');
    return withTx(db, (c) => approveVersion(c, p, auditCtx(req), req.params.id, req.body));
  });
  app.post('/versions/:id/rollback', {
    schema: { tags: ['config'], params: Type.Object({ id: Uuid }), body: Type.Object({ reason: Type.String({ minLength: 5, maxLength: 1000 }) }) },
  }, async (req) => {
    const p = me(req); requirePerm(p, 'config.approve');
    return withTx(db, (c) => rollbackTo(c, p, auditCtx(req), req.params.id, req.body.reason));
  });
  app.get('/versions/:id/diff', { schema: { tags: ['config'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    requirePerm(me(req), 'config.read');
    const v = await getVersion(db, req.params.id);
    const cur = await activeVersion(db, v.item_id);
    return { version: v.version_no, compared_to: cur?.version_no ?? null, current: cur?.payload ?? null, proposed: v.payload };
  });

  // ---------------- Export / Import (Environment Promotion, Configuration Backup) ----------------
  app.get('/export', { schema: { tags: ['config'], querystring: Type.Object({ kind: Type.Optional(Kind) }) } }, async (req) => {
    const p = me(req); requirePerm(p, 'config.design');
    const bundle = await exportBundle(db, req.query.kind ? [req.query.kind] : undefined);
    await withTx(db, (c) => writeAudit(c, { ...auditCtx(req), action: 'config.exported', entity: 'config_bundle', entityId: null, after: { items: bundle.items.length, checksum: bundle.checksum } }));
    return bundle;
  });
  app.post('/import', { schema: { tags: ['config'], body: Type.Object({ bundle: Type.Unknown() }) }, bodyLimit: 5 * 1024 * 1024 }, async (req) => {
    const p = me(req); requirePerm(p, 'config.design');
    return withTx(db, (c) => importBundle(c, p, auditCtx(req), req.body.bundle));
  });

  // ---------------- Dữ liệu Custom Field theo bản ghi ----------------
  app.get('/fields/:entity', { schema: { tags: ['config'], params: Type.Object({ entity: Type.String({ maxLength: 30 }) }) } }, async (req) => {
    // Form động: bộ trường đang hiệu lực, đã lọc theo quyền xem của người dùng
    const p = me(req); requirePerm(p, 'master.read');
    const fs = await activeFieldSet(db, req.params.entity);
    if (!fs) return { entity: req.params.entity, version_id: null, groups: [], fields: [] };
    return { entity: req.params.entity, version_id: fs.version.id, version_no: fs.version.version_no, groups: fs.payload.groups ?? [], fields: fs.payload.fields.filter((f) => canView(p, f) && !f.deprecated).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((f) => publicField(p, f)) };
  });

  // Xem trước form theo vai trò (bộ trường nháp hoặc đang hiệu lực). Chỉ đọc quyền của vai trò, không đọc dữ liệu nghiệp vụ.
  app.get('/form-preview/roles', { schema: { tags: ['config'] } }, async (req) => {
    requirePerm(me(req), 'config.read');
    return (await db.query('SELECT code, name_vi, name_en FROM roles ORDER BY code')).rows;
  });

  app.post('/form-preview', {
    schema: { tags: ['config'], body: Type.Object({ payload: Type.Unknown(), role: Type.String({ minLength: 1, maxLength: 50 }) }) },
  }, async (req) => {
    requirePerm(me(req), 'config.read');
    const v = validateFieldSet(req.body.payload);
    if (!v.valid) throw unprocessable('CONFIG_INVALID', 'Bộ trường chưa hợp lệ', v.issues.filter((i) => i.level === 'error'));
    const role = (await db.query(
      `SELECT r.code, COALESCE(json_object_agg(rp.permission_code, rp.scope) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS perms
         FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id WHERE r.code = $1 GROUP BY r.id`, [req.body.role])).rows[0];
    if (!role) throw notFound('Vai trò');
    return { role: role.code, ...previewForm(req.body.payload as FieldSetPayload, role.perms) };
  });

  app.get('/custom-data/:entity/:id', { schema: { tags: ['config'], params: Type.Object({ entity: Type.String({ maxLength: 30 }), id: Uuid }) } }, async (req) => {
    const p = me(req);
    await loadRecord(db, p, req.params.entity, req.params.id, 'read');
    const fs = await activeFieldSet(db, req.params.entity);
    const row = (await db.query('SELECT data, version, config_version_id, updated_at FROM entity_custom_data WHERE entity = $1 AND entity_id = $2', [req.params.entity, req.params.id])).rows[0];
    const data: Record<string, unknown> = {};
    const fields = fs?.payload.fields ?? [];
    for (const f of fields) if (canView(p, f)) data[f.key] = row?.data?.[f.key] ?? null;
    return { entity: req.params.entity, id: req.params.id, version: row?.version ?? 0, config_version_id: row?.config_version_id ?? null, updated_at: row?.updated_at ?? null, groups: fs?.payload.groups ?? [], fields: fields.filter((f) => canView(p, f)).map((f) => publicField(p, f)), data };
  });

  app.put('/custom-data/:entity/:id', {
    schema: {
      tags: ['config'], params: Type.Object({ entity: Type.String({ maxLength: 30 }), id: Uuid }),
      body: Type.Object({ data: Type.Record(Type.String(), Type.Unknown()), version: Type.Integer({ minimum: 0 }) }),
    },
  }, async (req) => {
    const p = me(req);
    return withTx(db, async (c) => {
      const rec = await loadRecord(c, p, req.params.entity, req.params.id, 'update', true);
      const fs = await activeFieldSet(c, req.params.entity);
      if (!fs) throw conflict('NO_FIELDSET', 'Đối tượng chưa có bộ Custom Field đang hiệu lực');
      const cur = (await c.query('SELECT data, version FROM entity_custom_data WHERE entity = $1 AND entity_id = $2 FOR UPDATE', [req.params.entity, req.params.id])).rows[0];
      if ((cur?.version ?? 0) !== req.body.version) throw conflict('VERSION_CONFLICT', 'Dữ liệu đã được người khác cập nhật; tải lại trước khi lưu');
      const byKey = new Map(fs.payload.fields.map((f) => [f.key, f]));
      const old = (cur?.data ?? {}) as Record<string, unknown>;
      for (const k of Object.keys(req.body.data)) {
        const f = byKey.get(k);
        if (!f) throw badRequest('UNKNOWN_FIELD', `Trường không tồn tại: ${k}`);
        if (['CALCULATED', 'FORMULA'].includes(f.type)) continue; // server tự tính, bỏ qua giá trị client gửi
        if (!canEdit(p, f) && JSON.stringify(req.body.data[k] ?? null) !== JSON.stringify(old[k] ?? null)) {
          // không tiết lộ trường bị ẩn: trả cùng một lỗi cho cả hai trường hợp
          throw forbidden(`Không có quyền sửa trường ${canView(p, f) ? k : '(ẩn)'}`, 'FIELD_NOT_EDITABLE');
        }
      }
      // giữ nguyên giá trị các trường người dùng không xem / không sửa được
      const merged: Record<string, unknown> = { ...old };
      for (const [k, v] of Object.entries(req.body.data)) if (canEdit(p, byKey.get(k)!)) merged[k] = v;
      for (const f of fs.payload.fields) if (['CALCULATED', 'FORMULA'].includes(f.type) || f.deprecated) delete merged[f.key];
      const chk = checkRecordData(fs.payload, merged, rec);
      if (chk.errors.length) throw unprocessable('CUSTOM_DATA_INVALID', 'Dữ liệu không hợp lệ', chk.errors);
      // giữ dữ liệu lịch sử của trường đã ngừng sử dụng
      for (const f of fs.payload.fields) if (f.deprecated && old[f.key] !== undefined) chk.data[f.key] = old[f.key];
      const newVersion = (cur?.version ?? 0) + 1;
      await c.query(
        `INSERT INTO entity_custom_data (entity, entity_id, data, config_version_id, version, updated_by) VALUES ($1,$2,$3::jsonb,$4,$5,$6)
         ON CONFLICT (entity, entity_id) DO UPDATE SET data = EXCLUDED.data, config_version_id = EXCLUDED.config_version_id, version = EXCLUDED.version, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [req.params.entity, req.params.id, JSON.stringify(chk.data), fs.version.id, newVersion, p.id]);
      const changed = Object.keys(chk.data).filter((k) => JSON.stringify(chk.data[k] ?? null) !== JSON.stringify(old[k] ?? null));
      await writeAudit(c, {
        ...auditCtx(req), action: 'custom_data.updated', entity: req.params.entity, entityId: req.params.id,
        before: Object.fromEntries(changed.map((k) => [k, old[k] ?? null])), after: Object.fromEntries(changed.map((k) => [k, chk.data[k] ?? null])),
      });
      const visible: Record<string, unknown> = {};
      for (const f of fs.payload.fields) if (canView(p, f)) visible[f.key] = chk.data[f.key] ?? null;
      return { version: newVersion, data: visible, changed };
    });
  });

  // ---------------- Giám sát Automation ----------------
  app.get('/automation/runs', {
    schema: { tags: ['config'], querystring: Type.Object({ status: Type.Optional(Type.String({ maxLength: 12 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })) }) },
  }, async (req) => {
    requirePerm(me(req), 'config.read');
    const r = await db.query(
      `SELECT ar.id, ar.status, ar.attempts, ar.max_attempts, ar.last_error, ar.results, ar.created_at, ar.finished_at, ar.next_attempt_at,
              i.code AS rule_code, i.name AS rule_name, v.version_no AS rule_version, e.event, e.entity, e.entity_id
         FROM automation_runs ar JOIN config_items i ON i.id = ar.rule_item_id JOIN config_versions v ON v.id = ar.rule_version_id JOIN domain_events e ON e.id = ar.event_id
        ${req.query.status ? 'WHERE ar.status = $2' : ''} ORDER BY ar.created_at DESC LIMIT $1`,
      req.query.status ? [req.query.limit ?? 50, req.query.status] : [req.query.limit ?? 50]);
    const stats = await db.query(`SELECT status, count(*)::int AS n FROM automation_runs GROUP BY status`);
    const pending = await db.query(`SELECT count(*)::int AS n FROM domain_events WHERE status = 'PENDING'`);
    return { items: r.rows, stats: Object.fromEntries(stats.rows.map((x) => [x.status, x.n])), pending_events: pending.rows[0].n };
  });
  app.post('/automation/runs/:id/retry', { schema: { tags: ['config'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req); requirePerm(p, 'config.approve');
    return withTx(db, async (c) => {
      if (!(await retryRun(c, req.params.id))) throw conflict('NOT_FAILED', 'Chỉ chạy lại được lần chạy FAILED');
      await writeAudit(c, { ...auditCtx(req), action: 'automation.run_retried', entity: 'automation_run', entityId: req.params.id });
      return { id: req.params.id, status: 'RETRY' };
    });
  });
  app.post('/automation/process', { schema: { tags: ['config'] } }, async (req) => {
    // chạy ngay một lô (bình thường do tiến trình nền chạy định kỳ)
    requirePerm(me(req), 'config.approve');
    return processAutomation(db);
  });
};
export default plugin;
