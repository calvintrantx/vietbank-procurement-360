/**
 * Phase MN-6b: Due Diligence có nguồn / ngày / người xác minh (REQ-MN-044), Scorecard theo tiêu chí cấu hình trong
 * Administration Studio (VENDOR_SCORECARD), 6 trạng thái NCC và đổi trạng thái cần lý do + phê duyệt (REQ-MN-045).
 *
 * Kiểm soát:
 *  - DD: người xác minh khác người nhập (maker-checker, có CHECK ở DB); VERIFIED bắt buộc có nguồn + ngày nguồn.
 *    Không có đường AI tự xác minh: `ai_assisted` chỉ đánh dấu bản nhập có AI hỗ trợ soạn.
 *  - Trạng thái NCC chỉ đổi qua đề nghị; người duyệt có `vendor.status_approve` và khác người đề nghị.
 *  - Điểm tính bằng số nguyên, chụp lại tên / trọng số tiêu chí tại thời điểm chấm.
 */
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { requirePerm, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { DateStr, lit, Paging, Uuid } from '../../core/schemas.js';
import type { DbClient } from '../../db/pool.js';
import { withTx } from '../../db/pool.js';
import { activePayload } from '../config/service.js';
import { DEFAULT_VENDOR_SCORECARD, periodAllowed, validateVendorScorecard, weightedTotal, type VendorScorecardPayload } from '../config/vendor-scorecard.js';

import { VENDOR_STATUSES, vendorCanTransact } from './status.js';
export { TRANSACTABLE_STATUSES, VENDOR_STATUSES, vendorCanTransact, type VendorStatus } from './status.js';

export const DD_VERIFICATION = ['UNVERIFIED', 'VERIFIED', 'REJECTED'] as const;

/** Bộ tiêu chí đang hiệu lực: bản PUBLISHED trong Studio, hoặc mặc định nếu chưa có / không hợp lệ. */
export async function activeScorecardConfig(c: DbClient): Promise<{ source: 'STUDIO' | 'DEFAULT'; code: string | null; version_no: number | null; payload: VendorScorecardPayload }> {
  const a = await activePayload(c, 'VENDOR_SCORECARD', { entity: 'VENDOR_SCORECARD' });
  if (a && validateVendorScorecard(a.payload).valid) return { source: 'STUDIO', code: a.code, version_no: a.version_no, payload: a.payload as VendorScorecardPayload };
  return { source: 'DEFAULT', code: null, version_no: null, payload: DEFAULT_VENDOR_SCORECARD };
}

const LEGACY = ['quality', 'delivery', 'price', 'service', 'compliance'] as const;

/** Ghi một scorecard theo bộ tiêu chí đang hiệu lực. `scores` theo mã tiêu chí; nhận cả 5 trường cũ để tương thích. */
export async function recordScorecard(c: DbClient, p: Principal, a: ReturnType<typeof auditCtx>, vendorId: string,
  body: { period: string; scores?: Record<string, number>; comment?: string } & Partial<Record<(typeof LEGACY)[number], number>>) {
  const v = await c.query('SELECT id FROM vendors WHERE id = $1', [vendorId]);
  if (!v.rowCount) throw notFound('Vendor');
  const cfg = await activeScorecardConfig(c);
  const roles = cfg.payload.evaluator_roles;
  if (roles?.length && !p.roles.some((r) => roles.includes(r))) throw forbidden('Vai trò của bạn không được chấm Scorecard theo cấu hình hiện hành', 'EVALUATOR_NOT_ALLOWED');
  if (!periodAllowed(body.period, cfg.payload.period_types)) throw unprocessable('PERIOD_NOT_ALLOWED', `Kỳ ${body.period} không thuộc loại kỳ được phép (${(cfg.payload.period_types ?? []).join(', ')})`);
  const given: Record<string, number> = { ...(body.scores ?? {}) };
  if (!body.scores) for (const k of LEGACY) if (body[k] !== undefined) given[k] = body[k]!;
  const codes = cfg.payload.criteria.map((x) => x.code);
  const unknown = Object.keys(given).filter((k) => !codes.includes(k));
  const missing = codes.filter((k) => given[k] === undefined);
  if (unknown.length || missing.length) throw unprocessable('SCORES_MISMATCH', 'Điểm phải đủ và đúng các tiêu chí đang hiệu lực', { missing, unknown });
  for (const k of codes) if (!Number.isInteger(given[k]) || given[k]! < 1 || given[k]! > 5) throw unprocessable('INVALID_SCORE', `Điểm ${k} phải là số nguyên 1-5`);
  const dup = await c.query('SELECT 1 FROM vendor_scorecards WHERE vendor_id = $1 AND period = $2', [vendorId, body.period]);
  if (dup.rowCount) throw conflict('DUPLICATE_SCORECARD', `A scorecard for ${body.period} already exists`);
  const rows = cfg.payload.criteria.map((x, i) => ({ code: x.code, name: x.name_vi, weight: x.weight, score: given[x.code]!, ord: i + 1 }));
  const total = weightedTotal(rows);
  const legacy = LEGACY.map((k) => (cfg.source === 'DEFAULT' ? given[k] ?? null : null));
  const sc = (await c.query(
    `INSERT INTO vendor_scorecards (vendor_id, period, quality, delivery, price, service, compliance, total_score, comment, evaluated_by, config_code, config_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id, vendor_id, period, total_score, comment, evaluated_at, config_code, config_version`,
    [vendorId, body.period, ...legacy, total, body.comment ?? null, p.id, cfg.code, cfg.version_no])).rows[0];
  for (const r of rows) {
    await c.query(`INSERT INTO vendor_scorecard_scores (scorecard_id, criterion_code, criterion_name, weight, score, sort_order) VALUES ($1,$2,$3,$4,$5,$6)`,
      [sc.id, r.code, r.name, r.weight, r.score, r.ord]);
  }
  const out = { ...sc, scores: rows.map((r) => ({ criterion_code: r.code, criterion_name: r.name, weight: r.weight, score: r.score })) };
  await writeAudit(c, { ...a, action: 'vendor.scorecard_recorded', entity: 'vendor', entityId: vendorId, after: out });
  return out;
}

const DD_COLS = `d.id, d.vendor_id, d.check_type, d.result, d.valid_until, d.notes, d.checked_at, cu.full_name AS checked_by_name, d.checked_by,
  d.source, d.source_ref, d.source_date, d.ai_assisted, d.verification_status, d.verified_at, d.verification_note, vu.full_name AS verified_by_name,
  (d.valid_until IS NOT NULL AND d.valid_until < CURRENT_DATE) AS is_expired`;
const DD_FROM = `vendor_due_diligence d JOIN users cu ON cu.id = d.checked_by LEFT JOIN users vu ON vu.id = d.verified_by`;

export async function vendorDueDiligence(c: DbClient, vendorId: string) {
  return (await c.query(`SELECT ${DD_COLS} FROM ${DD_FROM} WHERE d.vendor_id = $1 ORDER BY d.checked_at DESC`, [vendorId])).rows;
}

export async function vendorScorecards(c: DbClient, vendorId: string) {
  const sc = (await c.query(
    `SELECT s.id, s.period, s.total_score, s.comment, s.evaluated_at, s.config_code, s.config_version, u.full_name AS evaluated_by_name,
            s.quality, s.delivery, s.price, s.service, s.compliance
       FROM vendor_scorecards s JOIN users u ON u.id = s.evaluated_by WHERE s.vendor_id = $1 ORDER BY s.period DESC`, [vendorId])).rows;
  if (!sc.length) return sc;
  const scores = (await c.query(
    `SELECT scorecard_id, criterion_code, criterion_name, weight, score FROM vendor_scorecard_scores WHERE scorecard_id = ANY($1::uuid[]) ORDER BY sort_order`,
    [sc.map((s) => s.id)])).rows;
  return sc.map((s) => ({ ...s, scores: scores.filter((x) => x.scorecard_id === s.id).map(({ scorecard_id, ...x }) => x) }));
}

const REQ_COLS = `r.id, r.vendor_id, v.code AS vendor_code, v.name AS vendor_name, r.from_status, r.to_status, r.reason, r.status,
  r.requested_at, ru.full_name AS requested_by_name, r.requested_by, r.decided_at, du.full_name AS decided_by_name, r.decision_note`;
const REQ_FROM = `vendor_status_requests r JOIN vendors v ON v.id = r.vendor_id JOIN users ru ON ru.id = r.requested_by LEFT JOIN users du ON du.id = r.decided_by`;

export async function pendingStatusRequest(c: DbClient, vendorId: string) {
  return (await c.query(`SELECT ${REQ_COLS} FROM ${REQ_FROM} WHERE r.vendor_id = $1 AND r.status = 'PENDING'`, [vendorId])).rows[0] ?? null;
}

export function registerVendorGovernance(app: FastifyInstance) {
  const db = (app as any).db as DbClient & { query: DbClient['query'] };
  const r = app.withTypeProvider<any>();

  // ---------- Scorecard ----------
  r.get('/scorecard-config', { schema: { tags: ['vendor'] } }, async (req: any) => {
    requirePerm(me(req), 'vendor.read');
    return activeScorecardConfig(db);
  });

  r.get('/scorecards', {
    schema: { tags: ['vendor'], querystring: Type.Object({ q: Type.Optional(Type.String({ maxLength: 100 })), period: Type.Optional(Type.String({ pattern: '^[0-9]{4}(-(Q[1-4]|H[12]|FY))?$' })), ...Paging }) },
  }, async (req: any) => {
    requirePerm(me(req), 'vendor.read');
    const params = new SqlParams();
    const where = ['true'];
    if (req.query.q) { const v = params.add(`%${req.query.q}%`); where.push(`(vd.name ILIKE ${v} OR vd.code ILIKE ${v})`); }
    if (req.query.period) where.push(req.query.period.length === 4 ? `s.period LIKE ${params.add(`${req.query.period}-%`)}` : `s.period = ${params.add(req.query.period)}`);
    const size = req.query.page_size ?? 50;
    const rows = (await db.query(
      `SELECT s.id, s.vendor_id, vd.code AS vendor_code, vd.name AS vendor_name, vd.status AS vendor_status, s.period, s.total_score, s.evaluated_at,
              u.full_name AS evaluated_by_name, s.config_code, s.config_version, COUNT(*) OVER() AS total_count
         FROM vendor_scorecards s JOIN vendors vd ON vd.id = s.vendor_id JOIN users u ON u.id = s.evaluated_by
        WHERE ${where.join(' AND ')} ORDER BY s.period DESC, s.total_score DESC, vd.name
        LIMIT ${params.add(size)} OFFSET ${params.add(((req.query.page ?? 1) - 1) * size)}`, params.values)).rows;
    return { items: rows.map(({ total_count, ...x }: any) => x), total: Number(rows[0]?.total_count ?? 0) };
  });

  // ---------- Due Diligence ----------
  r.get('/due-diligence', {
    schema: {
      tags: ['vendor'],
      querystring: Type.Object({
        q: Type.Optional(Type.String({ maxLength: 100 })), verification_status: Type.Optional(lit(DD_VERIFICATION)),
        expiring_within_days: Type.Optional(Type.Integer({ minimum: 0, maximum: 365 })), vendor_id: Type.Optional(Uuid), ...Paging,
      }),
    },
  }, async (req: any) => {
    requirePerm(me(req), 'vendor.read');
    const q = req.query;
    const params = new SqlParams();
    const where = ['true'];
    if (q.q) { const v = params.add(`%${q.q}%`); where.push(`(vd.name ILIKE ${v} OR vd.code ILIKE ${v} OR d.source ILIKE ${v})`); }
    if (q.verification_status) where.push(`d.verification_status = ${params.add(q.verification_status)}`);
    if (q.vendor_id) where.push(`d.vendor_id = ${params.add(q.vendor_id)}`);
    if (q.expiring_within_days !== undefined) where.push(`d.valid_until IS NOT NULL AND d.valid_until BETWEEN CURRENT_DATE AND CURRENT_DATE + ${params.add(q.expiring_within_days)}::int`);
    const size = q.page_size ?? 50;
    const rows = (await db.query(
      `SELECT ${DD_COLS}, vd.code AS vendor_code, vd.name AS vendor_name, COUNT(*) OVER() AS total_count
         FROM ${DD_FROM} JOIN vendors vd ON vd.id = d.vendor_id WHERE ${where.join(' AND ')}
        ORDER BY (d.verification_status = 'UNVERIFIED') DESC, d.checked_at DESC
        LIMIT ${params.add(size)} OFFSET ${params.add(((q.page ?? 1) - 1) * size)}`, params.values)).rows;
    return { items: rows.map(({ total_count, checked_by, ...x }: any) => x), total: Number(rows[0]?.total_count ?? 0) };
  });

  r.post('/due-diligence/:ddId/verify', {
    schema: {
      tags: ['vendor'], params: Type.Object({ ddId: Uuid }),
      body: Type.Object({ decision: lit(['VERIFIED', 'REJECTED'] as const), note: Type.Optional(Type.String({ maxLength: 1000 })) }),
    },
  }, async (req: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    return withTx(db as any, async (c) => {
      const cur = (await c.query('SELECT * FROM vendor_due_diligence WHERE id = $1 FOR UPDATE', [req.params.ddId])).rows[0];
      if (!cur) throw notFound('Due diligence');
      if (cur.verification_status !== 'UNVERIFIED') throw conflict('ALREADY_VERIFIED', 'Mục DD đã được xác minh / từ chối; hãy nhập mục mới');
      if (cur.checked_by === p.id) throw conflict('SELF_VERIFICATION', 'Người xác minh phải khác người nhập mục DD');
      if (req.body.decision === 'VERIFIED' && (!cur.source || !cur.source_date)) throw unprocessable('SOURCE_REQUIRED', 'Cần nguồn và ngày của nguồn trước khi xác minh');
      if (req.body.decision === 'REJECTED' && (req.body.note ?? '').trim().length < 5) throw conflict('REASON_REQUIRED', 'Cần lý do khi từ chối xác minh');
      const up = (await c.query(
        `UPDATE vendor_due_diligence SET verification_status = $2, verified_by = $3, verified_at = now(), verification_note = $4 WHERE id = $1 RETURNING *`,
        [cur.id, req.body.decision, p.id, req.body.note ?? null])).rows[0];
      await writeAudit(c, { ...auditCtx(req), action: req.body.decision === 'VERIFIED' ? 'vendor.due_diligence_verified' : 'vendor.due_diligence_rejected',
        entity: 'vendor', entityId: cur.vendor_id, before: { id: cur.id, verification_status: cur.verification_status }, after: { id: cur.id, verification_status: up.verification_status, note: up.verification_note } });
      return (await c.query(`SELECT ${DD_COLS} FROM ${DD_FROM} WHERE d.id = $1`, [cur.id])).rows.map(({ checked_by, ...x }: any) => x)[0];
    });
  });

  // ---------- Đổi trạng thái NCC (đề nghị › phê duyệt) ----------
  r.get('/status-requests', {
    schema: { tags: ['vendor'], querystring: Type.Object({ status: Type.Optional(lit(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const)), vendor_id: Type.Optional(Uuid), ...Paging }) },
  }, async (req: any) => {
    requirePerm(me(req), 'vendor.read');
    const params = new SqlParams();
    const where = ['true'];
    if (req.query.status) where.push(`r.status = ${params.add(req.query.status)}`);
    if (req.query.vendor_id) where.push(`r.vendor_id = ${params.add(req.query.vendor_id)}`);
    const size = req.query.page_size ?? 50;
    const rows = (await db.query(
      `SELECT ${REQ_COLS}, COUNT(*) OVER() AS total_count FROM ${REQ_FROM} WHERE ${where.join(' AND ')}
        ORDER BY (r.status = 'PENDING') DESC, r.requested_at DESC LIMIT ${params.add(size)} OFFSET ${params.add(((req.query.page ?? 1) - 1) * size)}`, params.values)).rows;
    return { items: rows.map(({ total_count, ...x }: any) => x), total: Number(rows[0]?.total_count ?? 0) };
  });

  r.post('/:id/status-requests', {
    schema: {
      tags: ['vendor'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ to_status: lit(VENDOR_STATUSES), reason: Type.String({ minLength: 5, maxLength: 1000 }) }),
    },
  }, async (req: any, reply: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    const out = await withTx(db as any, async (c) => {
      const v = (await c.query('SELECT id, status FROM vendors WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
      if (!v) throw notFound('Vendor');
      if (v.status === req.body.to_status) throw conflict('SAME_STATUS', 'NCC đã ở trạng thái này');
      if ((await c.query(`SELECT 1 FROM vendor_status_requests WHERE vendor_id = $1 AND status = 'PENDING'`, [v.id])).rowCount) {
        throw conflict('PENDING_REQUEST_EXISTS', 'NCC đang có đề nghị đổi trạng thái chờ duyệt');
      }
      const ins = (await c.query(
        `INSERT INTO vendor_status_requests (vendor_id, from_status, to_status, reason, requested_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [v.id, v.status, req.body.to_status, req.body.reason.trim(), p.id])).rows[0];
      const row = (await c.query(`SELECT ${REQ_COLS} FROM ${REQ_FROM} WHERE r.id = $1`, [ins.id])).rows[0];
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.status_change_requested', entity: 'vendor', entityId: v.id, after: row });
      return row;
    });
    return reply.status(201).send(out);
  });

  r.post('/status-requests/:rid/decision', {
    schema: {
      tags: ['vendor'], params: Type.Object({ rid: Uuid }),
      body: Type.Object({ decision: lit(['APPROVE', 'REJECT'] as const), note: Type.Optional(Type.String({ maxLength: 1000 })) }),
    },
  }, async (req: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.status_approve');
    return withTx(db as any, async (c) => {
      const rq = (await c.query('SELECT * FROM vendor_status_requests WHERE id = $1 FOR UPDATE', [req.params.rid])).rows[0];
      if (!rq) throw notFound('Status request');
      if (rq.status !== 'PENDING') throw conflict('REQUEST_CLOSED', 'Đề nghị đã được xử lý');
      if (rq.requested_by === p.id) throw conflict('SELF_APPROVAL', 'Người duyệt phải khác người đề nghị');
      if (req.body.decision === 'REJECT' && (req.body.note ?? '').trim().length < 5) throw conflict('REASON_REQUIRED', 'Cần lý do khi từ chối');
      const v = (await c.query('SELECT * FROM vendors WHERE id = $1 FOR UPDATE', [rq.vendor_id])).rows[0];
      if (req.body.decision === 'APPROVE' && v.status !== rq.from_status) {
        throw conflict('STATUS_CHANGED', `Trạng thái NCC đã đổi thành ${v.status} sau khi đề nghị; hãy huỷ và đề nghị lại`);
      }
      await c.query(`UPDATE vendor_status_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1`,
        [rq.id, req.body.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', p.id, req.body.note ?? null]);
      if (req.body.decision === 'APPROVE') {
        await c.query(`UPDATE vendors SET status = $2, status_reason = $3, status_changed_at = now(), version = version + 1, updated_at = now() WHERE id = $1`,
          [v.id, rq.to_status, rq.reason]);
        await writeAudit(c, { ...auditCtx(req), action: 'vendor.status_changed', entity: 'vendor', entityId: v.id,
          before: { status: v.status }, after: { status: rq.to_status, reason: rq.reason, request_id: rq.id, requested_by: rq.requested_by } });
      } else {
        await writeAudit(c, { ...auditCtx(req), action: 'vendor.status_change_rejected', entity: 'vendor', entityId: v.id, after: { request_id: rq.id, note: req.body.note } });
      }
      return (await c.query(`SELECT ${REQ_COLS} FROM ${REQ_FROM} WHERE r.id = $1`, [rq.id])).rows[0];
    });
  });

  r.post('/status-requests/:rid/cancel', { schema: { tags: ['vendor'], params: Type.Object({ rid: Uuid }) } }, async (req: any) => {
    const p = me(req);
    requirePerm(p, 'vendor.manage');
    return withTx(db as any, async (c) => {
      const rq = (await c.query('SELECT * FROM vendor_status_requests WHERE id = $1 FOR UPDATE', [req.params.rid])).rows[0];
      if (!rq) throw notFound('Status request');
      if (rq.status !== 'PENDING') throw conflict('REQUEST_CLOSED', 'Đề nghị đã được xử lý');
      if (rq.requested_by !== p.id) throw forbidden('Chỉ người đề nghị được huỷ', 'NOT_REQUESTER');
      await c.query(`UPDATE vendor_status_requests SET status = 'CANCELLED' WHERE id = $1`, [rq.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'vendor.status_change_cancelled', entity: 'vendor', entityId: rq.vendor_id, after: { request_id: rq.id } });
      return (await c.query(`SELECT ${REQ_COLS} FROM ${REQ_FROM} WHERE r.id = $1`, [rq.id])).rows[0];
    });
  });
}

export const DdSourceFields = {
  source: Type.Optional(Type.String({ minLength: 2, maxLength: 300 })),
  source_ref: Type.Optional(Type.String({ maxLength: 300 })),
  source_date: Type.Optional(DateStr),
  ai_assisted: Type.Optional(Type.Boolean()),
};
