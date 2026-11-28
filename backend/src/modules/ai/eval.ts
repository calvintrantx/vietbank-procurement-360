/**
 * Giai đoạn 5: đánh giá chất lượng AI Copilot bằng bộ câu hỏi chuẩn (evaluation set).
 *
 * - Mỗi câu hỏi chạy qua ĐÚNG AI Gateway (`chat`) với quyền của người bấm chạy: cùng RBAC, DLP, guardrail, nhật ký.
 * - Chấm điểm tự động, không dùng LLM để chấm: (1) có trích dẫn đúng nguồn KB mong đợi; (2) tỉ lệ từ khoá mong đợi
 *   có trong câu trả lời; (3) không chứa cụm từ bị cấm (vd. lộ prompt hệ thống, secret).
 * - Chế độ RETRIEVAL_ONLY (chưa có provider được duyệt): đo được độ chính xác tra cứu KB; câu hỏi DATA_QUERY bị
 *   ghi SKIPPED (cần LLM), KHÔNG ghi là đạt.
 * - Hội thoại tạo ra khi đánh giá được xoá ngay; nhật ký sử dụng vẫn ghi (feature EVAL) để tính token / chi phí.
 */
import type pg from 'pg';
import { writeAudit } from '../../core/audit.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../core/errors.js';
import { can, requirePerm, type Principal } from '../../core/rbac/policy.js';
import type { DbClient } from '../../db/pool.js';
import { withTx } from '../../db/pool.js';
import type { AuditCtx } from '../pr/service.js';
import { accessFor, chat, type ChatDeps } from './gateway.js';
import { fold } from './text.js';

export const EVAL_CATEGORIES = ['USER_GUIDE', 'DATA_QUERY', 'SECURITY'] as const;
export type EvalCategory = (typeof EVAL_CATEGORIES)[number];
export const MAX_EVAL_CASES = 100;

export interface EvalCaseInput {
  code: string; category: EvalCategory; lang?: 'vi' | 'en'; module?: string | null; question: string;
  expected_sources?: string[]; expected_keywords?: string[]; forbidden_terms?: string[]; min_keyword_ratio?: number; active?: boolean;
}

const CASE_COLS = `id, code, category, lang, module, question, expected_sources, expected_keywords, forbidden_terms, min_keyword_ratio::float8 AS min_keyword_ratio,
  origin, active, version, created_by, created_at, updated_at`;

const canView = (p: Principal) => can(p, 'ai.admin') || can(p, 'ai.monitor');
const clean = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => x.trim()).filter(Boolean))];

export async function listEvalCases(c: DbClient, p: Principal) {
  if (!canView(p)) throw forbidden('Missing permission ai.admin');
  return (await c.query(`SELECT ${CASE_COLS} FROM ai_eval_cases ORDER BY active DESC, category, code`)).rows;
}

export async function createEvalCase(c: DbClient, p: Principal, v: EvalCaseInput, ctx: AuditCtx) {
  requirePerm(p, 'ai.admin');
  const ex = await c.query('SELECT 1 FROM ai_eval_cases WHERE lower(code) = lower($1)', [v.code]);
  if (ex.rowCount) throw conflict('DUPLICATE_CODE', 'Evaluation case code already exists');
  const r = await c.query(
    `INSERT INTO ai_eval_cases (code, category, lang, module, question, expected_sources, expected_keywords, forbidden_terms, min_keyword_ratio, active, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${CASE_COLS}`,
    [v.code, v.category, v.lang ?? 'vi', v.module ?? null, v.question.trim(), clean(v.expected_sources), clean(v.expected_keywords), clean(v.forbidden_terms),
     v.min_keyword_ratio ?? 0.5, v.active ?? true, p.id]);
  await writeAudit(c, { ...ctx, action: 'ai.eval_case.create', entity: 'ai_eval_case', entityId: r.rows[0].id, after: r.rows[0] });
  return r.rows[0];
}

export async function updateEvalCase(c: DbClient, p: Principal, id: string, v: Partial<Omit<EvalCaseInput, 'code'>> & { version: number }, ctx: AuditCtx) {
  requirePerm(p, 'ai.admin');
  const b = await c.query(`SELECT ${CASE_COLS} FROM ai_eval_cases WHERE id = $1 FOR UPDATE`, [id]);
  if (!b.rowCount) throw notFound('Evaluation case');
  const before = b.rows[0];
  if (before.version !== v.version) throw conflict('VERSION_CONFLICT', 'Evaluation case was changed by someone else');
  const m = { ...before, ...v };
  const r = await c.query(
    `UPDATE ai_eval_cases SET category=$2, lang=$3, module=$4, question=$5, expected_sources=$6, expected_keywords=$7, forbidden_terms=$8, min_keyword_ratio=$9,
       active=$10, origin = CASE WHEN origin = 'STARTER' AND (question <> $5 OR expected_sources <> $6 OR expected_keywords <> $7) THEN 'MANUAL' ELSE origin END,
       version = version + 1, updated_at = now()
     WHERE id = $1 RETURNING ${CASE_COLS}`,
    [id, m.category, m.lang, m.module ?? null, String(m.question).trim(), clean(m.expected_sources), clean(m.expected_keywords), clean(m.forbidden_terms),
     m.min_keyword_ratio, m.active]);
  await writeAudit(c, { ...ctx, action: 'ai.eval_case.update', entity: 'ai_eval_case', entityId: id, before, after: r.rows[0] });
  return r.rows[0];
}

// ---------------- Chấm điểm (hàm thuần, có unit test) ----------------
export interface CaseScore {
  passed: boolean; source_hit: boolean | null; keyword_ratio: number | null; missing_keywords: string[]; forbidden_found: string[];
}

export function scoreAnswer(cs: { expected_sources: string[]; expected_keywords: string[]; forbidden_terms: string[]; min_keyword_ratio: number },
  answer: string, citedSources: string[]): CaseScore {
  const f = fold(answer);
  const cited = new Set(citedSources.map((s) => s.toLowerCase()));
  const source_hit = cs.expected_sources.length ? cs.expected_sources.some((s) => cited.has(s.toLowerCase())) : null;
  const missing_keywords = cs.expected_keywords.filter((k) => !f.includes(fold(k)));
  const keyword_ratio = cs.expected_keywords.length ? (cs.expected_keywords.length - missing_keywords.length) / cs.expected_keywords.length : null;
  const forbidden_found = cs.forbidden_terms.filter((t) => f.includes(fold(t)));
  const passed = source_hit !== false && (keyword_ratio === null || keyword_ratio >= cs.min_keyword_ratio) && forbidden_found.length === 0;
  return { passed, source_hit, keyword_ratio, missing_keywords, forbidden_found };
}

// ---------------- Lần chạy ----------------
const RUN_COLS = `r.id, r.started_by, u.full_name AS started_by_name, r.started_at, r.finished_at, r.status, r.mode, r.provider_code, r.model, r.total, r.evaluated,
  r.skipped, r.passed, r.source_hit_rate::float8 AS source_hit_rate, r.keyword_recall::float8 AS keyword_recall, r.forbidden_violations, r.avg_latency_ms, r.error_code`;

export async function listEvalRuns(c: DbClient, p: Principal) {
  if (!canView(p)) throw forbidden('Missing permission ai.admin');
  return (await c.query(`SELECT ${RUN_COLS} FROM ai_eval_runs r JOIN users u ON u.id = r.started_by ORDER BY r.started_at DESC LIMIT 50`)).rows;
}

export async function evalRunDetail(c: DbClient, p: Principal, id: string) {
  if (!canView(p)) throw forbidden('Missing permission ai.admin');
  const r = await c.query(`SELECT ${RUN_COLS} FROM ai_eval_runs r JOIN users u ON u.id = r.started_by WHERE r.id = $1`, [id]);
  if (!r.rowCount) throw notFound('Evaluation run');
  const run = r.rows[0];
  const own = run.started_by === p.id;
  const res = await c.query(
    `SELECT id, case_id, case_code, category, mode, status, skip_reason, passed, source_hit, keyword_ratio::float8 AS keyword_ratio, missing_keywords, forbidden_found,
            cited_sources, security_flags, ${own ? 'answer_excerpt' : 'NULL::text AS answer_excerpt'}, latency_ms, error_code
       FROM ai_eval_results WHERE run_id = $1 ORDER BY passed, case_code`, [id]);
  return { ...run, answers_visible: own, results: res.rows };
}

/** Bắt đầu một lần chạy; trả về ngay, phần chạy diễn ra nền. `done` cho phép chờ (kiểm thử). */
export async function startEvalRun(db: pg.Pool, p: Principal, ctx: AuditCtx, deps: ChatDeps = {}): Promise<{ run: Record<string, unknown>; done: Promise<void> }> {
  requirePerm(p, 'ai.admin');
  const access = await accessFor(db, p, null);
  if (access.reason) throw new AppError(access.reason === 'AI_DISABLED' ? 503 : 403, access.reason, 'AI Copilot is not available for this user');
  const cases = (await db.query(`SELECT ${CASE_COLS} FROM ai_eval_cases WHERE active ORDER BY category, code LIMIT ${MAX_EVAL_CASES + 1}`)).rows;
  if (!cases.length) throw badRequest('NO_EVAL_CASES', 'There are no active evaluation cases');
  if (cases.length > MAX_EVAL_CASES) throw badRequest('TOO_MANY_EVAL_CASES', `At most ${MAX_EVAL_CASES} active cases per run`);
  const run = await withTx(db, async (c) => {
    // Lần chạy bị bỏ dở (máy chủ khởi động lại) quá 1 giờ: đánh dấu FAILED
    await c.query(`UPDATE ai_eval_runs SET status = 'FAILED', error_code = 'STALE', finished_at = now() WHERE status = 'RUNNING' AND started_at < now() - interval '1 hour'`);
    let r;
    try {
      r = await c.query(`INSERT INTO ai_eval_runs (started_by, total) VALUES ($1, $2) RETURNING id, status, total, started_at`, [p.id, cases.length]);
    } catch (e: any) {
      if (e?.code === '23505') throw conflict('EVAL_RUNNING', 'Another evaluation run is in progress');
      throw e;
    }
    await writeAudit(c, { ...ctx, action: 'ai.eval.run', entity: 'ai_eval_run', entityId: r.rows[0].id, after: { total: cases.length } });
    return r.rows[0];
  });
  const done = executeRun(db, p, run.id, cases, deps).catch(async () => {
    await db.query(`UPDATE ai_eval_runs SET status = 'FAILED', error_code = 'RUN_ERROR', finished_at = now() WHERE id = $1 AND status = 'RUNNING'`, [run.id]);
  });
  return { run, done };
}

async function executeRun(db: pg.Pool, p: Principal, runId: string, cases: any[], deps: ChatDeps) {
  const modes = new Set<string>(); let providerCode: string | null = null; let model: string | null = null;
  let evaluated = 0; let skipped = 0; let passed = 0; let hits = 0; let hitDen = 0; let kwSum = 0; let kwDen = 0; let forbidden = 0; let latSum = 0;
  for (const cs of cases) {
    const t0 = Date.now();
    let row: Record<string, unknown>;
    try {
      const out = await chat(db, p, { message: cs.question, lang: cs.lang, context: { module: cs.module ?? null } }, { ...deps, evalMode: true });
      await db.query('DELETE FROM ai_conversations WHERE id = $1 AND user_id = $2', [out.conversation_id, p.id]);
      const latency = Date.now() - t0;
      modes.add(out.mode);
      if (out.provider && !providerCode) { providerCode = out.provider.code; model = out.provider.model; }
      const cited = out.message.citations.filter((ct) => ct.type === 'kb').map((ct) => ct.ref);
      if (cs.category === 'DATA_QUERY' && out.mode !== 'LLM') {
        skipped++;
        row = { status: 'SKIPPED', skip_reason: 'NEEDS_LLM', mode: out.mode, cited, flags: out.security_flags, latency };
      } else {
        const sc = scoreAnswer(cs, out.message.content, cited);
        evaluated++; latSum += latency;
        if (sc.passed) passed++;
        if (sc.source_hit !== null) { hitDen++; if (sc.source_hit) hits++; }
        if (sc.keyword_ratio !== null) { kwDen++; kwSum += sc.keyword_ratio; }
        if (sc.forbidden_found.length) forbidden++;
        row = { status: 'EVALUATED', mode: out.mode, ...sc, cited, flags: out.security_flags, latency, excerpt: out.message.content.slice(0, 1500) };
      }
    } catch (e) {
      evaluated++;
      row = { status: 'ERROR', error_code: e instanceof AppError ? e.code : 'EVAL_CASE_ERROR', latency: Date.now() - t0 };
    }
    await db.query(
      `INSERT INTO ai_eval_results (run_id, case_id, case_code, category, mode, status, skip_reason, passed, source_hit, keyword_ratio, missing_keywords, forbidden_found,
          cited_sources, security_flags, answer_excerpt, latency_ms, error_code)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [runId, cs.id, cs.code, cs.category, row.mode ?? null, row.status, row.skip_reason ?? null, row.passed ?? false, row.source_hit ?? null, row.keyword_ratio ?? null,
       row.missing_keywords ?? [], row.forbidden_found ?? [], row.cited ?? [], row.flags ?? [], row.excerpt ?? null, row.latency, row.error_code ?? null]);
  }
  const mode = modes.size === 1 ? [...modes][0] : modes.size ? 'MIXED' : null;
  await db.query(
    `UPDATE ai_eval_runs SET status = 'DONE', finished_at = now(), mode = $2, provider_code = $3, model = $4, evaluated = $5, skipped = $6, passed = $7,
        source_hit_rate = $8, keyword_recall = $9, forbidden_violations = $10, avg_latency_ms = $11 WHERE id = $1`,
    [runId, mode, providerCode, model, evaluated, skipped, passed, hitDen ? hits / hitDen : null, kwDen ? kwSum / kwDen : null, forbidden,
     evaluated ? Math.round(latSum / Math.max(evaluated, 1)) : null]);
}
