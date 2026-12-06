/**
 * Configuration Governance: Draft -> Validate -> Test -> Submit -> Review -> Approve/Publish -> Version History -> Rollback.
 * Maker-Checker 3 người (người soạn / người kiểm tra / người phê duyệt), có hiệu lực theo ngày, đánh giá ảnh hưởng,
 * xuất / nhập cấu hình (chuyển môi trường) và ghi audit trong cùng transaction.
 */
import { createHash } from 'node:crypto';
import type { DbClient } from '../../db/pool.js';
import { canonicalJson, writeAudit, type AuditEntry } from '../../core/audit.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import type { Principal } from '../../core/rbac/policy.js';
import { publishDomainEvent } from './events.js';
import { CONFIG_KINDS, validatePayload, type ConfigKind, type FieldSetPayload, type ValidationResult } from './kinds.js';

export type AuditCtx = Omit<AuditEntry, 'action' | 'entity' | 'entityId' | 'before' | 'after'>;
export const hashPayload = (p: unknown) => createHash('sha256').update(canonicalJson(p)).digest('hex');

export interface VersionRow {
  id: string; item_id: string; version_no: number; status: string; payload: any; payload_hash: string; change_note: string | null;
  validation: ValidationResult | null; impact: any; test_result: any; effective_from: string | null; rollback_of: string | null; source: string;
  created_by: string; submitted_by: string | null; reviewed_by: string | null; approved_by: string | null;
}

export async function getItem(c: DbClient, id: string) {
  const r = await c.query('SELECT * FROM config_items WHERE id = $1', [id]);
  if (!r.rowCount) throw notFound('Configuration item');
  return r.rows[0];
}
export async function getVersion(c: DbClient, id: string, lock = false): Promise<VersionRow & { kind: ConfigKind; entity: string | null; code: string }> {
  const r = await c.query(
    `SELECT v.*, i.kind, i.entity, i.code FROM config_versions v JOIN config_items i ON i.id = v.item_id WHERE v.id = $1 ${lock ? 'FOR UPDATE OF v' : ''}`, [id]);
  if (!r.rowCount) throw notFound('Configuration version');
  return r.rows[0];
}

/** Phiên bản đang hiệu lực của hạng mục: PUBLISHED, effective_from <= thời điểm, mới nhất. */
export async function activeVersion(c: DbClient, itemId: string, at: Date = new Date()): Promise<VersionRow | null> {
  const r = await c.query(
    `SELECT * FROM config_versions WHERE item_id = $1 AND status = 'PUBLISHED' AND effective_from <= $2
      ORDER BY effective_from DESC, version_no DESC LIMIT 1`, [itemId, at]);
  return r.rows[0] ?? null;
}

/** Bộ Custom Field đang hiệu lực của một đối tượng (null nếu chưa cấu hình hoặc đã tắt). */
export async function activeFieldSet(c: DbClient, entity: string): Promise<{ version: VersionRow; payload: FieldSetPayload } | null> {
  const it = await c.query(`SELECT id FROM config_items WHERE kind = 'CUSTOM_FIELD_SET' AND entity = $1 AND is_active`, [entity]);
  if (!it.rowCount) return null;
  const v = await activeVersion(c, it.rows[0].id);
  return v ? { version: v, payload: v.payload as FieldSetPayload } : null;
}

/** Chính sách tài chính / mẫu văn bản: không đổi loại chính sách hoặc phạm vi mẫu giữa các phiên bản. */
function assertSameScope(kind: string, entity: string | null, payload: unknown) {
  const pl = payload as any;
  if (kind === 'FINANCE_POLICY' && pl?.policy !== entity) throw badRequest('ENTITY_MISMATCH', 'Không được đổi loại chính sách');
  if (kind === 'DOCUMENT_TEMPLATE' && pl?.scope !== entity) throw badRequest('ENTITY_MISMATCH', 'Không được đổi phạm vi của mẫu');
}

/** Payload đang hiệu lực (PUBLISHED) của một cấu hình theo loại + đối tượng (hoặc mã). */
export async function activePayload(c: DbClient, kind: ConfigKind, by: { entity?: string; code?: string }): Promise<{ code: string; version_no: number; payload: unknown } | null> {
  const it = await c.query(
    `SELECT id, code FROM config_items WHERE kind = $1 AND is_active AND ${by.code ? 'code = $2' : 'entity = $2'} ORDER BY code LIMIT 1`, [kind, by.code ?? by.entity]);
  if (!it.rowCount) return null;
  const v = await activeVersion(c, it.rows[0].id);
  return v ? { code: it.rows[0].code, version_no: v.version_no, payload: v.payload } : null;
}

export async function createItem(c: DbClient, p: Principal, a: AuditCtx, input: { kind: ConfigKind; code: string; name: string; description?: string; payload: unknown; change_note?: string }) {
  if (!CONFIG_KINDS.includes(input.kind)) throw badRequest('INVALID_KIND', 'Loại cấu hình không hỗ trợ');
  const pl = input.payload as any;
  const entity = input.kind === 'CUSTOM_FIELD_SET' ? String(pl?.entity ?? '')
    : input.kind === 'WORKFLOW' ? String(pl?.applies_to?.entity ?? '')
    : input.kind === 'FINANCE_POLICY' ? String(pl?.policy ?? '')
    : input.kind === 'DOCUMENT_TEMPLATE' ? String(pl?.scope ?? '')
    : input.kind === 'VENDOR_SCORECARD' ? 'VENDOR_SCORECARD' : null;
  const dup = await c.query('SELECT 1 FROM config_items WHERE kind = $1 AND code = $2', [input.kind, input.code]);
  if (dup.rowCount) throw conflict('CONFIG_CODE_EXISTS', 'Mã cấu hình đã tồn tại');
  if (input.kind === 'FINANCE_POLICY') {
    // Một chính sách cho mỗi loại (vd. COST_AVOIDANCE): thay đổi bằng phiên bản mới để giữ lịch sử và vòng duyệt.
    const e = await c.query(`SELECT code FROM config_items WHERE kind = 'FINANCE_POLICY' AND entity = $1`, [entity]);
    if (e.rowCount) throw conflict('POLICY_EXISTS', `Đã có chính sách ${entity} (${e.rows[0].code}); hãy tạo phiên bản mới`);
  }
  if (input.kind === 'VENDOR_SCORECARD') {
    // Một bộ tiêu chí Scorecard cho toàn hệ thống: thay đổi bằng phiên bản mới (soạn › kiểm tra › duyệt › publish).
    const e = await c.query(`SELECT code FROM config_items WHERE kind = 'VENDOR_SCORECARD'`);
    if (e.rowCount) throw conflict('SCORECARD_CONFIG_EXISTS', `Đã có cấu hình Scorecard (${e.rows[0].code}); hãy tạo phiên bản mới`);
  }
  if (input.kind === 'CUSTOM_FIELD_SET') {
    const e = await c.query(`SELECT code FROM config_items WHERE kind = 'CUSTOM_FIELD_SET' AND entity = $1`, [entity]);
    if (e.rowCount) throw conflict('FIELDSET_EXISTS', `Đối tượng đã có bộ trường (${e.rows[0].code}); hãy tạo phiên bản mới`);
  }
  const item = (await c.query(
    `INSERT INTO config_items (kind, code, name, description, entity, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [input.kind, input.code, input.name, input.description ?? null, entity || null, p.id])).rows[0];
  const validation = validatePayload(input.kind, input.payload);
  const v = (await c.query(
    `INSERT INTO config_versions (item_id, version_no, payload, payload_hash, change_note, validation, created_by)
     VALUES ($1, 1, $2::jsonb, $3, $4, $5::jsonb, $6) RETURNING id, version_no, status`,
    [item.id, JSON.stringify(input.payload), hashPayload(input.payload), input.change_note ?? null, JSON.stringify(validation), p.id])).rows[0];
  await writeAudit(c, { ...a, action: 'config.item_created', entity: 'config_item', entityId: item.id, after: { kind: input.kind, code: input.code, name: input.name, version: 1 } });
  return { item, version: { ...v, validation } };
}

/** Tạo bản nháp mới từ phiên bản đang hiệu lực (hoặc payload truyền vào). */
export async function createDraft(c: DbClient, p: Principal, a: AuditCtx, itemId: string, input: { payload?: unknown; change_note?: string; from_version_id?: string; source?: 'STUDIO' | 'IMPORT' | 'CLONE' }) {
  const item = await getItem(c, itemId);
  await c.query('SELECT id FROM config_items WHERE id = $1 FOR UPDATE', [itemId]);
  const open = await c.query(`SELECT id, status FROM config_versions WHERE item_id = $1 AND status IN ('DRAFT','IN_REVIEW','REVIEWED')`, [itemId]);
  if (open.rowCount) throw conflict('OPEN_VERSION_EXISTS', `Đang có phiên bản ${open.rows[0].status}; hoàn tất hoặc rút lại trước khi tạo bản mới`);
  let payload = input.payload;
  if (payload === undefined) {
    const src = input.from_version_id ? await getVersion(c, input.from_version_id) : await activeVersion(c, itemId);
    if (!src || src.item_id !== itemId) throw badRequest('NO_SOURCE_VERSION', 'Không có phiên bản nguồn để sao chép');
    payload = src.payload;
  }
  if (item.kind === 'CUSTOM_FIELD_SET' && (payload as any)?.entity !== item.entity) throw badRequest('ENTITY_MISMATCH', 'Không được đổi đối tượng của bộ trường');
  assertSameScope(item.kind, item.entity, payload);
  const no = (await c.query('SELECT COALESCE(MAX(version_no),0)+1 AS n FROM config_versions WHERE item_id = $1', [itemId])).rows[0].n as number;
  const validation = validatePayload(item.kind, payload);
  const v = (await c.query(
    `INSERT INTO config_versions (item_id, version_no, payload, payload_hash, change_note, validation, created_by, source)
     VALUES ($1,$2,$3::jsonb,$4,$5,$6::jsonb,$7,$8) RETURNING id, version_no, status`,
    [itemId, no, JSON.stringify(payload), hashPayload(payload), input.change_note ?? null, JSON.stringify(validation), p.id, input.source ?? 'STUDIO'])).rows[0];
  await writeAudit(c, { ...a, action: 'config.draft_created', entity: 'config_item', entityId: itemId, after: { version: no, source: input.source ?? 'STUDIO' } });
  return { ...v, validation };
}

export async function updateDraft(c: DbClient, p: Principal, a: AuditCtx, versionId: string, input: { payload: unknown; change_note?: string }) {
  const v = await getVersion(c, versionId, true);
  if (v.status !== 'DRAFT') throw conflict('NOT_DRAFT', 'Chỉ sửa được phiên bản ở trạng thái DRAFT');
  if (v.created_by !== p.id && !p.roles.includes('SUPER_ADMIN')) throw forbidden('Chỉ người soạn mới sửa được bản nháp', 'NOT_DRAFT_OWNER');
  if (v.kind === 'CUSTOM_FIELD_SET' && (input.payload as any)?.entity !== v.entity) throw badRequest('ENTITY_MISMATCH', 'Không được đổi đối tượng của bộ trường');
  assertSameScope(v.kind, v.entity, input.payload);
  const validation = validatePayload(v.kind, input.payload);
  await c.query(`UPDATE config_versions SET payload = $2::jsonb, payload_hash = $3, change_note = COALESCE($4, change_note), validation = $5::jsonb, test_result = NULL, updated_at = now() WHERE id = $1`,
    [versionId, JSON.stringify(input.payload), hashPayload(input.payload), input.change_note ?? null, JSON.stringify(validation)]);
  await writeAudit(c, { ...a, action: 'config.draft_updated', entity: 'config_version', entityId: versionId, before: { hash: v.payload_hash }, after: { hash: hashPayload(input.payload), valid: validation.valid } });
  return { id: versionId, status: 'DRAFT', validation };
}

/** Impact Assessment: so với bản đang hiệu lực - trường bị xoá / đổi loại, số bản ghi có dữ liệu, quy tắc đang chạy. */
export async function assessImpact(c: DbClient, v: VersionRow & { kind: ConfigKind; entity: string | null }) {
  const cur = await activeVersion(c, v.item_id);
  const impact: Record<string, unknown> = { compared_to_version: cur?.version_no ?? null, blocking: [] as string[], notes: [] as string[] };
  const blocking = impact.blocking as string[]; const notes = impact.notes as string[];
  if (v.kind === 'CUSTOM_FIELD_SET' && cur) {
    const oldF = new Map((cur.payload.fields as any[]).map((f) => [f.key, f]));
    const newF = new Map((v.payload.fields as any[]).map((f) => [f.key, f]));
    const removed = [...oldF.keys()].filter((k) => !newF.has(k));
    const typeChanged = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k).type !== newF.get(k).type);
    const deprecated = [...newF.keys()].filter((k) => newF.get(k).deprecated && !oldF.get(k)?.deprecated);
    const countWith = async (k: string) => Number((await c.query(`SELECT count(*)::int AS n FROM entity_custom_data WHERE entity = $1 AND data ? $2 AND data->>$2 IS NOT NULL`, [v.entity, k])).rows[0].n);
    const records: Record<string, number> = {};
    for (const k of [...removed, ...typeChanged, ...deprecated]) records[k] = await countWith(k);
    Object.assign(impact, { removed_fields: removed, type_changed_fields: typeChanged, deprecated_fields: deprecated, records_with_data: records });
    for (const k of removed) if (records[k]! > 0) blocking.push(`Trường "${k}" đang có dữ liệu ở ${records[k]} bản ghi: không xoá được, hãy đánh dấu deprecated (ngừng sử dụng) để bảo toàn lịch sử`);
    for (const k of typeChanged) if (records[k]! > 0) blocking.push(`Trường "${k}" đổi loại dữ liệu khi đã có ${records[k]} bản ghi: tạo trường mới thay vì đổi loại`);
    if (deprecated.length) notes.push(`Ngừng sử dụng ${deprecated.length} trường: dữ liệu cũ vẫn giữ, chỉ đọc`);
  }
  if (v.kind === 'AUTOMATION_RULE') {
    const runs = await c.query(`SELECT count(*)::int AS n FROM automation_runs WHERE rule_item_id = $1 AND status IN ('PENDING','RETRY')`, [v.item_id]);
    impact.pending_runs_on_old_version = runs.rows[0].n;
    if (runs.rows[0].n) notes.push(`${runs.rows[0].n} lần chạy đang chờ sẽ tiếp tục theo phiên bản cũ (đã gắn phiên bản lúc phát sinh sự kiện)`);
  }
  if (v.kind === 'WORKFLOW') {
    notes.push('Hồ sơ đang xử lý giữ nguyên phiên bản quy trình lúc khởi tạo; phiên bản mới chỉ áp dụng cho hồ sơ tạo sau ngày hiệu lực. SLA và lịch sử của hồ sơ đang chạy không bị thay đổi');
  }
  return impact;
}

export async function submitVersion(c: DbClient, p: Principal, a: AuditCtx, versionId: string) {
  const v = await getVersion(c, versionId, true);
  if (v.status !== 'DRAFT') throw conflict('NOT_DRAFT', 'Chỉ trình được phiên bản DRAFT');
  if (v.created_by !== p.id && !p.roles.includes('SUPER_ADMIN')) throw forbidden('Chỉ người soạn mới trình được bản nháp', 'NOT_DRAFT_OWNER');
  const validation = validatePayload(v.kind, v.payload);
  if (!validation.valid) throw unprocessable('CONFIG_INVALID', 'Cấu hình chưa hợp lệ, không trình được', validation.issues);
  const impact = await assessImpact(c, v);
  if ((impact.blocking as string[]).length) throw unprocessable('CONFIG_IMPACT_BLOCKED', 'Thay đổi ảnh hưởng dữ liệu đang có', impact);
  await c.query(`UPDATE config_versions SET status = 'IN_REVIEW', validation = $2::jsonb, impact = $3::jsonb, submitted_by = $4, submitted_at = now(), updated_at = now() WHERE id = $1`,
    [versionId, JSON.stringify(validation), JSON.stringify(impact), p.id]);
  await writeAudit(c, { ...a, action: 'config.submitted', entity: 'config_version', entityId: versionId, after: { item: v.code, version: v.version_no, hash: v.payload_hash, impact } });
  return { id: versionId, status: 'IN_REVIEW', impact };
}

export async function withdrawVersion(c: DbClient, p: Principal, a: AuditCtx, versionId: string) {
  const v = await getVersion(c, versionId, true);
  if (!['DRAFT', 'IN_REVIEW'].includes(v.status)) throw conflict('CANNOT_WITHDRAW', 'Chỉ rút được bản DRAFT / IN_REVIEW');
  if (v.created_by !== p.id) throw forbidden('Chỉ người soạn mới rút được', 'NOT_DRAFT_OWNER');
  await c.query(`UPDATE config_versions SET status = 'WITHDRAWN', updated_at = now() WHERE id = $1`, [versionId]);
  await writeAudit(c, { ...a, action: 'config.withdrawn', entity: 'config_version', entityId: versionId, after: { version: v.version_no } });
  return { id: versionId, status: 'WITHDRAWN' };
}

export async function reviewVersion(c: DbClient, p: Principal, a: AuditCtx, versionId: string, input: { decision: 'pass' | 'reject'; comment?: string }) {
  const v = await getVersion(c, versionId, true);
  if (v.status !== 'IN_REVIEW') throw conflict('NOT_IN_REVIEW', 'Phiên bản không ở trạng thái chờ kiểm tra');
  if (v.submitted_by === p.id || v.created_by === p.id) throw forbidden('Người soạn không được tự kiểm tra cấu hình của mình (Maker-Checker)', 'SELF_REVIEW');
  if (input.decision === 'reject') {
    if (!input.comment?.trim()) throw badRequest('REASON_REQUIRED', 'Cần lý do từ chối');
    await c.query(`UPDATE config_versions SET status = 'REJECTED', rejected_by = $2, rejected_at = now(), reject_reason = $3, updated_at = now() WHERE id = $1`, [versionId, p.id, input.comment]);
    await writeAudit(c, { ...a, action: 'config.review_rejected', entity: 'config_version', entityId: versionId, after: { reason: input.comment } });
    return { id: versionId, status: 'REJECTED' };
  }
  await c.query(`UPDATE config_versions SET status = 'REVIEWED', reviewed_by = $2, reviewed_at = now(), review_comment = $3, updated_at = now() WHERE id = $1`, [versionId, p.id, input.comment ?? null]);
  await writeAudit(c, { ...a, action: 'config.reviewed', entity: 'config_version', entityId: versionId, after: { comment: input.comment ?? null } });
  return { id: versionId, status: 'REVIEWED' };
}

export async function approveVersion(c: DbClient, p: Principal, a: AuditCtx, versionId: string, input: { decision: 'approve' | 'reject'; comment?: string; effective_from?: string }) {
  const v = await getVersion(c, versionId, true);
  if (v.status !== 'REVIEWED') throw conflict('NOT_REVIEWED', 'Phiên bản chưa qua bước kiểm tra');
  if ([v.submitted_by, v.created_by, v.reviewed_by].includes(p.id)) throw forbidden('Người phê duyệt phải khác người soạn và người kiểm tra (Maker-Checker)', 'SELF_APPROVAL');
  if (input.decision === 'reject') {
    if (!input.comment?.trim()) throw badRequest('REASON_REQUIRED', 'Cần lý do từ chối');
    await c.query(`UPDATE config_versions SET status = 'REJECTED', rejected_by = $2, rejected_at = now(), reject_reason = $3, updated_at = now() WHERE id = $1`, [versionId, p.id, input.comment]);
    await writeAudit(c, { ...a, action: 'config.approval_rejected', entity: 'config_version', entityId: versionId, after: { reason: input.comment } });
    return { id: versionId, status: 'REJECTED' };
  }
  // kiểm tra lại ngay trước khi publish (dữ liệu có thể đã thay đổi từ lúc trình)
  const validation = validatePayload(v.kind, v.payload);
  if (!validation.valid) throw unprocessable('CONFIG_INVALID', 'Cấu hình không còn hợp lệ', validation.issues);
  const impact = await assessImpact(c, v);
  if ((impact.blocking as string[]).length) throw unprocessable('CONFIG_IMPACT_BLOCKED', 'Thay đổi ảnh hưởng dữ liệu đang có', impact);
  const eff = input.effective_from ? new Date(input.effective_from) : new Date();
  if (Number.isNaN(eff.getTime())) throw badRequest('INVALID_DATE', 'Ngày hiệu lực không hợp lệ');
  if (eff.getTime() < Date.now() - 60_000) throw badRequest('EFFECTIVE_IN_PAST', 'Ngày hiệu lực không được ở quá khứ');
  await c.query(`UPDATE config_versions SET status = 'PUBLISHED', approved_by = $2, approved_at = now(), approve_comment = $3, effective_from = $4, impact = $5::jsonb, updated_at = now() WHERE id = $1`,
    [versionId, p.id, input.comment ?? null, eff, JSON.stringify(impact)]);
  await c.query('UPDATE config_items SET updated_at = now() WHERE id = $1', [v.item_id]);
  await writeAudit(c, { ...a, action: 'config.published', entity: 'config_version', entityId: versionId, after: { item: v.code, kind: v.kind, version: v.version_no, hash: v.payload_hash, effective_from: eff.toISOString() } });
  await publishDomainEvent(c, { event: 'CONFIG_PUBLISHED', entity: null, entityId: null, payload: { code: v.code, kind: v.kind, version: v.version_no }, actorId: p.id, dedupe: `config:${versionId}` });
  return { id: versionId, status: 'PUBLISHED', effective_from: eff.toISOString() };
}

/**
 * Rollback: tạo phiên bản mới (copy nội dung phiên bản cũ đã PUBLISHED) và publish ngay. Không sửa lịch sử.
 * Cần quyền phê duyệt cấu hình + lý do; vẫn kiểm tra hợp lệ và ảnh hưởng dữ liệu như publish thường.
 */
export async function rollbackTo(c: DbClient, p: Principal, a: AuditCtx, versionId: string, reason: string) {
  const target = await getVersion(c, versionId);
  if (target.status !== 'PUBLISHED') throw conflict('NOT_PUBLISHED', 'Chỉ quay về được phiên bản đã từng PUBLISHED');
  const cur = await activeVersion(c, target.item_id);
  if (cur?.id === target.id) throw conflict('ALREADY_ACTIVE', 'Phiên bản này đang hiệu lực');
  await c.query('SELECT id FROM config_items WHERE id = $1 FOR UPDATE', [target.item_id]);
  const open = await c.query(`SELECT id FROM config_versions WHERE item_id = $1 AND status IN ('DRAFT','IN_REVIEW','REVIEWED')`, [target.item_id]);
  if (open.rowCount) throw conflict('OPEN_VERSION_EXISTS', 'Đang có phiên bản soạn / chờ duyệt; xử lý trước khi rollback');
  const validation = validatePayload(target.kind, target.payload);
  if (!validation.valid) throw unprocessable('CONFIG_INVALID', 'Phiên bản cũ không còn hợp lệ với hệ thống hiện tại', validation.issues);
  const tmp = { ...target, payload: target.payload };
  const impact = await assessImpact(c, tmp);
  if ((impact.blocking as string[]).length) throw unprocessable('CONFIG_IMPACT_BLOCKED', 'Rollback ảnh hưởng dữ liệu đang có', impact);
  const no = (await c.query('SELECT COALESCE(MAX(version_no),0)+1 AS n FROM config_versions WHERE item_id = $1', [target.item_id])).rows[0].n as number;
  const v = (await c.query(
    `INSERT INTO config_versions (item_id, version_no, status, payload, payload_hash, change_note, validation, impact, effective_from, rollback_of, source,
                                  created_by, submitted_by, submitted_at, approved_by, approved_at, approve_comment)
     VALUES ($1,$2,'PUBLISHED',$3::jsonb,$4,$5,$6::jsonb,$7::jsonb, now(), $8, 'ROLLBACK', $9, $9, now(), NULL, now(), $5) RETURNING id, version_no`,
    [target.item_id, no, JSON.stringify(target.payload), target.payload_hash, `Rollback về v${target.version_no}: ${reason}`, JSON.stringify(validation), JSON.stringify(impact), target.id, p.id])).rows[0];
  await writeAudit(c, { ...a, action: 'config.rolled_back', entity: 'config_version', entityId: v.id, before: { active_version: cur?.version_no ?? null }, after: { version: no, restored_from: target.version_no, reason } });
  return { id: v.id, version_no: v.version_no, status: 'PUBLISHED', restored_from: target.version_no };
}

// ------------------------------------------------ Export / Import (chuyển môi trường Test/UAT -> Production)
export async function exportBundle(c: DbClient, kinds?: string[]) {
  const r = await c.query(`SELECT * FROM config_items WHERE is_active ${kinds?.length ? 'AND kind = ANY($1)' : ''} ORDER BY kind, code`, kinds?.length ? [kinds] : []);
  const items = [];
  for (const it of r.rows) {
    const v = await activeVersion(c, it.id);
    if (v) items.push({ kind: it.kind, code: it.code, name: it.name, description: it.description, version_no: v.version_no, payload: v.payload, payload_hash: v.payload_hash });
  }
  const body = { format: 'vbp360-config', format_version: 1, exported_at: new Date().toISOString(), items };
  return { ...body, checksum: hashPayload(body) };
}

export async function importBundle(c: DbClient, p: Principal, a: AuditCtx, bundle: any) {
  if (bundle?.format !== 'vbp360-config' || bundle?.format_version !== 1 || !Array.isArray(bundle?.items)) throw badRequest('INVALID_BUNDLE', 'Tệp cấu hình không đúng định dạng');
  const { checksum, ...body } = bundle;
  if (checksum !== hashPayload(body)) throw badRequest('CHECKSUM_MISMATCH', 'Checksum không khớp: tệp cấu hình đã bị sửa hoặc hỏng');
  const results: { kind: string; code: string; action: string; version_id?: string; valid?: boolean; error?: string }[] = [];
  for (const it of bundle.items) {
    if (!CONFIG_KINDS.includes(it.kind)) { results.push({ kind: it.kind, code: it.code, action: 'skipped', error: 'Loại không hỗ trợ' }); continue; }
    if (hashPayload(it.payload) !== it.payload_hash) { results.push({ kind: it.kind, code: it.code, action: 'skipped', error: 'Hash nội dung không khớp' }); continue; }
    const ex = await c.query('SELECT id FROM config_items WHERE kind = $1 AND code = $2', [it.kind, it.code]);
    try {
      await c.query('SAVEPOINT imp');
      if (!ex.rowCount) {
        const r = await createItem(c, p, a, { kind: it.kind, code: it.code, name: it.name, description: it.description ?? undefined, payload: it.payload, change_note: 'Nhập từ tệp cấu hình' });
        await c.query(`UPDATE config_versions SET source = 'IMPORT' WHERE id = $1`, [r.version.id]);
        results.push({ kind: it.kind, code: it.code, action: 'created_draft', version_id: r.version.id, valid: r.version.validation.valid });
      } else {
        const cur = await activeVersion(c, ex.rows[0].id);
        if (cur?.payload_hash === it.payload_hash) { results.push({ kind: it.kind, code: it.code, action: 'unchanged' }); await c.query('RELEASE SAVEPOINT imp'); continue; }
        const d = await createDraft(c, p, a, ex.rows[0].id, { payload: it.payload, change_note: 'Nhập từ tệp cấu hình', source: 'IMPORT' });
        results.push({ kind: it.kind, code: it.code, action: 'created_draft', version_id: d.id, valid: d.validation.valid });
      }
      await c.query('RELEASE SAVEPOINT imp');
    } catch (e) {
      await c.query('ROLLBACK TO SAVEPOINT imp');
      results.push({ kind: it.kind, code: it.code, action: 'skipped', error: e instanceof Error ? e.message : String(e) });
    }
  }
  await writeAudit(c, { ...a, action: 'config.imported', entity: 'config_bundle', entityId: null, after: { checksum, results } });
  return { results, note: 'Cấu hình nhập vào chỉ tạo bản nháp; phải qua Kiểm tra và Phê duyệt mới có hiệu lực' };
}

export { publishDomainEvent } from './events.js';
