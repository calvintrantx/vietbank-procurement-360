/**
 * Giai đoạn 4: đề xuất hành động (human-in-the-loop).
 *
 *  - Level 2 (Draft): AI soạn bản nháp, vd. PR ở trạng thái DRAFT. Không gửi duyệt, không có số tiền.
 *  - Level 3 (Confirmed action): thao tác nhỏ, có thể hoàn tác, chỉ trên dữ liệu người dùng được thấy:
 *    tạo công việc giao cho CHÍNH MÌNH, bình luận vào công việc.
 *
 * Nguyên tắc:
 *  1. LLM chỉ gọi được công cụ `propose_*` → tạo bản ghi ĐỀ XUẤT. Không có API nào cho phép tạo đề xuất trực tiếp.
 *  2. Chỉ chính người hỏi (chủ đề xuất) mới xác nhận / từ chối được; người khác nhận 404.
 *  3. Khi xác nhận: kiểm tra lại cấu hình AI (tính năng còn bật), hạn đề xuất (24 giờ), rồi chạy ĐÚNG service nghiệp vụ
 *     với quyền của người dùng, trong cùng transaction với audit. Service tự kiểm tra quyền / phạm vi như thao tác tay.
 *  4. Danh mục hành động là danh sách trắng. Không có: phê duyệt, chọn NCC, ký, thanh toán, đổi quyền, gửi email chính thức,
 *     giao việc cho người khác, sửa số tiền.
 */
import type pg from 'pg';
import { writeAudit } from '../../core/audit.js';
import { AppError, badRequest, conflict, notFound, unprocessable } from '../../core/errors.js';
import { can, prAccessCond, SqlParams, taskAccessCond, type Principal } from '../../core/rbac/policy.js';
import { withTx, type DbClient } from '../../db/pool.js';
import { createPr, type AuditCtx } from '../pr/service.js';
import { addComment, createTask } from '../tasks/service.js';
import { getSettings, type Feature } from './settings.js';
import { maskSecrets } from './text.js';

export type ActionCode = 'DRAFT_PR' | 'CREATE_TASK' | 'ADD_TASK_COMMENT';

const PR_TYPES = ['goods', 'services', 'it', 'construction', 'other'];
const EXPENSE = ['CAPEX', 'OPEX'];
const PRIORITY = ['low', 'normal', 'high', 'critical'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const text = (v: unknown, name: string, min: number, max: number): string => {
  if (typeof v !== 'string') throw badRequest('INVALID_TOOL_ARGS', `${name} is required`);
  const t = maskSecrets(v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim()).text;
  if (t.length < min || t.length > max) throw badRequest('INVALID_TOOL_ARGS', `${name} must be ${min}-${max} characters`);
  return t;
};
const optText = (v: unknown, name: string, max: number) => (v === undefined || v === null || v === '' ? null : text(v, name, 1, max));
const oneOf = (v: unknown, name: string, xs: string[], dflt?: string): string => {
  if ((v === undefined || v === null || v === '') && dflt) return dflt;
  if (typeof v !== 'string' || !xs.includes(v)) throw badRequest('INVALID_TOOL_ARGS', `${name} must be one of ${xs.join(', ')}`);
  return v;
};
const optDate = (v: unknown, name: string): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(v))) throw badRequest('INVALID_TOOL_ARGS', `${name} must be YYYY-MM-DD`);
  if (v < new Date().toISOString().slice(0, 10)) throw badRequest('INVALID_TOOL_ARGS', `${name} cannot be in the past`);
  return v;
};

export interface ActionDef {
  code: ActionCode; level: 2 | 3; feature: Feature; tool: string; description: string; parameters: Record<string, unknown>;
  /** Quyền nghiệp vụ tối thiểu để công cụ được đề xuất cho LLM. Service vẫn kiểm tra lại khi chạy. */
  requires: (p: Principal) => boolean;
  /** Kiểm tra + chuẩn hoá tham số khi tạo đề xuất (tra cứu theo phạm vi của người dùng). */
  prepare: (c: DbClient, p: Principal, args: Record<string, unknown>) => Promise<{ title: string; payload: Record<string, unknown> }>;
  execute: (c: DbClient, p: Principal, payload: Record<string, any>, ctx: AuditCtx) => Promise<{ entity_type: string; entity_id: string; code: string | null; route: string }>;
}

export const ACTIONS: ActionDef[] = [
  {
    code: 'DRAFT_PR', level: 2, feature: 'DRAFT_ACTIONS', tool: 'propose_draft_purchase_request',
    description: 'PROPOSE a draft purchase request (status DRAFT) for the user to review. Nothing is created until the user presses Confirm. '
      + 'Never include amounts; the draft is never submitted for approval. Use only details the user gave you.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['title', 'pr_type', 'expense_type'],
      properties: {
        title: { type: 'string', maxLength: 300 }, description: { type: 'string', maxLength: 4000 },
        pr_type: { type: 'string', enum: PR_TYPES }, expense_type: { type: 'string', enum: EXPENSE },
        priority: { type: 'string', enum: PRIORITY }, required_delivery_date: { type: 'string', description: 'YYYY-MM-DD' },
      },
    },
    requires: (p) => can(p, 'pr.create'),
    prepare: async (_c, p, a) => {
      if (!p.departmentId) throw badRequest('DEPARTMENT_REQUIRED', 'The user has no department');
      const payload = {
        title: text(a.title, 'title', 3, 300), description: optText(a.description, 'description', 4000),
        pr_type: oneOf(a.pr_type, 'pr_type', PR_TYPES), expense_type: oneOf(a.expense_type, 'expense_type', EXPENSE),
        priority: oneOf(a.priority, 'priority', PRIORITY, 'normal'), required_delivery_date: optDate(a.required_delivery_date, 'required_delivery_date'),
      };
      return { title: payload.title, payload };
    },
    execute: async (c, p, pl, ctx) => {
      const pr = await createPr(c, p, {
        title: pl.title, description: pl.description, pr_type: pl.pr_type, expense_type: pl.expense_type, priority: pl.priority,
        required_delivery_date: pl.required_delivery_date, department_id: p.departmentId!,
      }, ctx);
      return { entity_type: 'pr', entity_id: pr.id, code: pr.code, route: `/prs/${pr.id}` };
    },
  },
  {
    code: 'CREATE_TASK', level: 3, feature: 'CONFIRMED_ACTIONS', tool: 'propose_create_task',
    description: 'PROPOSE creating a task assigned to the user themself (optionally linked to a purchase request the user can see, by code). '
      + 'Nothing happens until the user presses Confirm. You cannot assign tasks to other people.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['title'],
      properties: {
        title: { type: 'string', maxLength: 300 }, description: { type: 'string', maxLength: 4000 }, priority: { type: 'string', enum: PRIORITY },
        deadline: { type: 'string', description: 'YYYY-MM-DD' }, pr_code: { type: 'string', description: 'Code of a purchase request, e.g. PR-2026-0001' },
      },
    },
    requires: (p) => can(p, 'task.create'),
    prepare: async (c, p, a) => {
      let pr: { id: string; code: string } | null = null;
      const prCode = optText(a.pr_code, 'pr_code', 40);
      if (prCode) {
        const ps = new SqlParams();
        const r = await c.query(`SELECT pr.id, pr.code FROM purchase_requests pr WHERE lower(pr.code) = lower(${ps.add(prCode)}) AND pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, ps.values);
        if (!r.rowCount) throw notFound('Purchase request');
        pr = r.rows[0];
      }
      const payload = {
        title: text(a.title, 'title', 3, 300), description: optText(a.description, 'description', 4000), priority: oneOf(a.priority, 'priority', PRIORITY, 'normal'),
        deadline: optDate(a.deadline, 'deadline'), pr_id: pr?.id ?? null, pr_code: pr?.code ?? null,
      };
      return { title: payload.title, payload };
    },
    execute: async (c, p, pl, ctx) => {
      const t = await createTask(c, p, { title: pl.title, description: pl.description, priority: pl.priority, deadline: pl.deadline, pr_id: pl.pr_id, assignee_id: p.id }, ctx);
      return { entity_type: 'task', entity_id: t.id, code: t.code, route: `/tasks?open=${t.id}` };
    },
  },
  {
    code: 'ADD_TASK_COMMENT', level: 3, feature: 'CONFIRMED_ACTIONS', tool: 'propose_task_comment',
    description: 'PROPOSE adding a comment to a task the user can see (by task code). Nothing happens until the user presses Confirm.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['task_code', 'body'],
      properties: { task_code: { type: 'string', description: 'e.g. T-2026-0001' }, body: { type: 'string', maxLength: 4000 } },
    },
    requires: (p) => can(p, 'task.comment'),
    prepare: async (c, p, a) => {
      const code = text(a.task_code, 'task_code', 3, 40);
      const ps = new SqlParams();
      const r = await c.query(`SELECT t.id, t.code, t.title FROM tasks t WHERE lower(t.code) = lower(${ps.add(code)}) AND t.deleted_at IS NULL AND ${taskAccessCond(p, 'task.read', 't', ps)}`, ps.values);
      if (!r.rowCount) throw notFound('Task');
      const body = text(a.body, 'body', 1, 4000);
      return { title: `${r.rows[0].code}: ${body.slice(0, 120)}`, payload: { task_id: r.rows[0].id, task_code: r.rows[0].code, task_title: r.rows[0].title, body } };
    },
    execute: async (c, p, pl, ctx) => {
      await addComment(c, p, pl.task_id, pl.body, ctx);
      return { entity_type: 'task', entity_id: pl.task_id, code: pl.task_code, route: `/tasks?open=${pl.task_id}` };
    },
  },
];

export const actionByTool = (tool: string) => ACTIONS.find((a) => a.tool === tool);
const actionByCode = (code: string) => ACTIONS.find((a) => a.code === code)!;

const PROPOSAL_COLS = `id, level, action_code, title, payload, status, result_entity_type, result_entity_id, result_code, error_code, decision_note,
  expires_at, decided_at, created_at, conversation_id`;

/** Tạo đề xuất (chỉ được gọi từ công cụ AI trong Gateway). Có audit. */
export async function createProposal(db: pg.Pool, p: Principal, def: ActionDef, args: Record<string, unknown>) {
  const prep = await def.prepare(db, p, args);
  return withTx(db, async (c) => {
    const r = await c.query(
      `INSERT INTO ai_action_proposals (user_id, level, action_code, title, payload) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING ${PROPOSAL_COLS}`,
      [p.id, def.level, def.code, prep.title.slice(0, 300), JSON.stringify(prep.payload)]);
    await writeAudit(c, { actorId: p.id, actorUsername: p.username, action: 'ai.action.propose', entity: 'ai_action_proposal', entityId: r.rows[0].id, after: { level: def.level, action_code: def.code, payload: prep.payload } });
    return r.rows[0];
  });
}

export async function listMyProposals(c: DbClient, p: Principal, status?: string) {
  const r = await c.query(
    `SELECT ${PROPOSAL_COLS}, (status = 'PROPOSED' AND expires_at <= now()) AS expired FROM ai_action_proposals
      WHERE user_id = $1 ${status ? 'AND status = $2' : ''} ORDER BY created_at DESC LIMIT 50`, status ? [p.id, status] : [p.id]);
  return r.rows.map((x) => ({ ...x, status: x.expired ? 'EXPIRED' : x.status }));
}

async function lockOwn(c: DbClient, p: Principal, id: string) {
  const r = await c.query(`SELECT ${PROPOSAL_COLS}, user_id FROM ai_action_proposals WHERE id = $1 FOR UPDATE`, [id]);
  // Không phải chủ đề xuất → 404 (không lộ sự tồn tại)
  if (!r.rowCount || r.rows[0].user_id !== p.id) throw notFound('Action proposal');
  return r.rows[0];
}

export async function confirmProposal(db: pg.Pool, p: Principal, id: string, ctx: AuditCtx) {
  // Kiểm tra / đánh dấu hết hạn trong transaction riêng để trạng thái EXPIRED được lưu lại
  await withTx(db, async (c) => {
    const pr = await lockOwn(c, p, id);
    if (pr.status === 'PROPOSED' && new Date(pr.expires_at).getTime() <= Date.now()) {
      await c.query(`UPDATE ai_action_proposals SET status = 'EXPIRED', decided_at = now() WHERE id = $1`, [id]);
      await writeAudit(c, { ...ctx, action: 'ai.action.expire', entity: 'ai_action_proposal', entityId: id });
    }
  });
  try {
    return await withTx(db, async (c) => {
      const pr = await lockOwn(c, p, id);
      if (pr.status === 'EXPIRED') throw unprocessable('ACTION_EXPIRED', 'This proposal has expired');
      if (pr.status !== 'PROPOSED') throw conflict('ACTION_ALREADY_DECIDED', 'This proposal was already decided');
      const def = actionByCode(pr.action_code);
      const s = await getSettings(c);
      if (!s.enabled || !s.features[def.feature]) throw unprocessable('ACTION_LEVEL_DISABLED', 'This AI action level is turned off');
      if (!can(p, 'ai.use')) throw unprocessable('ACTION_LEVEL_DISABLED', 'AI is not permitted for this user');
      const result = await def.execute(c, p, pr.payload, ctx);
      const u = await c.query(
        `UPDATE ai_action_proposals SET status = 'CONFIRMED', decided_at = now(), result_entity_type = $2, result_entity_id = $3, result_code = $4 WHERE id = $1 RETURNING ${PROPOSAL_COLS}`,
        [id, result.entity_type, result.entity_id, result.code]);
      await writeAudit(c, { ...ctx, action: 'ai.action.confirm', entity: 'ai_action_proposal', entityId: id, before: { status: 'PROPOSED' }, after: { status: 'CONFIRMED', ...result } });
      return { ...u.rows[0], route: result.route };
    });
  } catch (e) {
    // Lỗi nghiệp vụ khi chạy (vd. mất quyền): ghi FAILED để người dùng thấy lý do; lỗi trạng thái thì giữ nguyên
    if (e instanceof AppError && !['ACTION_EXPIRED', 'ACTION_ALREADY_DECIDED', 'NOT_FOUND', 'ACTION_LEVEL_DISABLED'].includes(e.code)) {
      await withTx(db, async (c) => {
        const r = await c.query(`UPDATE ai_action_proposals SET status = 'FAILED', error_code = $3, decided_at = now() WHERE id = $1 AND user_id = $2 AND status = 'PROPOSED' RETURNING id`, [id, p.id, e.code]);
        if (r.rowCount) await writeAudit(c, { ...ctx, action: 'ai.action.fail', entity: 'ai_action_proposal', entityId: id, after: { error_code: e.code } });
      });
    }
    throw e;
  }
}

export async function rejectProposal(c: DbClient, p: Principal, id: string, note: string | null, ctx: AuditCtx) {
  const pr = await lockOwn(c, p, id);
  if (pr.status !== 'PROPOSED') throw conflict('ACTION_ALREADY_DECIDED', 'This proposal was already decided');
  const u = await c.query(`UPDATE ai_action_proposals SET status = 'REJECTED', decided_at = now(), decision_note = $2 WHERE id = $1 RETURNING ${PROPOSAL_COLS}`, [id, note]);
  await writeAudit(c, { ...ctx, action: 'ai.action.reject', entity: 'ai_action_proposal', entityId: id, before: { status: 'PROPOSED' }, after: { status: 'REJECTED', note } });
  return u.rows[0];
}
