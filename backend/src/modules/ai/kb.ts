/**
 * Knowledge Base cho AI Copilot: bài viết có phiên bản, ngày hiệu lực, trạng thái (DRAFT / PUBLISHED / RETIRED),
 * phân loại dữ liệu. Tìm kiếm toàn văn không phân biệt dấu (PostgreSQL tsvector 'simple' trên văn bản đã bỏ dấu).
 * Tìm kiếm không cần LLM: hoạt động cả khi chưa có AI provider.
 */
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { requirePerm, type Principal } from '../../core/rbac/policy.js';
import type { DbClient } from '../../db/pool.js';
import type { AuditCtx } from '../pr/service.js';
import { fold, toTsQuery, type DataClass } from './text.js';

export const KB_CATEGORIES = ['USER_GUIDE', 'FAQ', 'SOP', 'BUSINESS_RULE', 'SYSTEM_DOC', 'GLOSSARY'] as const;
export type KbCategory = (typeof KB_CATEGORIES)[number];

export const kbSearchText = (title: string, tags: string[], body: string) => fold(`${title} ${title} ${tags.join(' ')} ${body}`);

export interface KbHit {
  article_id: string; code: string; version_id: string; version_no: number; title: string; category: KbCategory; module: string; lang: string;
  classification: DataClass; effective_from: string; effective_to: string | null; route: string | null; source_ref: string | null;
  snippet: string; body: string; rank: number;
}

const today = () => new Date().toISOString().slice(0, 10);

/** Phiên bản hiệu lực tại ngày `asOf` của mỗi bài viết (đã xuất bản, trong khoảng hiệu lực). */
const CURRENT_CTE = `
  cur AS (
    SELECT DISTINCT ON (v.article_id) v.*
      FROM ai_kb_versions v JOIN ai_kb_articles a ON a.id = v.article_id AND a.deleted_at IS NULL
     WHERE v.status = 'PUBLISHED' AND v.effective_from <= $1::date AND (v.effective_to IS NULL OR v.effective_to >= $1::date)
     ORDER BY v.article_id, v.effective_from DESC, v.version_no DESC)`;

function snippetOf(body: string, words: string[], len = 420): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  const f = fold(flat);
  let at = -1;
  for (const w of words) { const i = f.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
  const start = Math.max(0, at < 0 ? 0 : at - 80);
  return (start > 0 ? '…' : '') + flat.slice(start, start + len) + (start + len < flat.length ? '…' : '');
}

export async function searchKb(c: DbClient, q: string, opts: { module?: string | null; lang?: string; limit?: number; asOf?: string } = {}): Promise<KbHit[]> {
  const tsq = toTsQuery(q);
  if (!tsq) return [];
  const limit = Math.min(Math.max(opts.limit ?? 5, 1), 20);
  const r = await c.query(
    `WITH ${CURRENT_CTE}
     SELECT a.id AS article_id, a.code, cur.id AS version_id, cur.version_no, cur.title, a.category, a.module, a.lang, a.classification,
            cur.effective_from, cur.effective_to, cur.route, cur.source_ref, cur.body,
            ts_rank(cur.search_tsv, to_tsquery('simple', $2)) * (CASE WHEN a.module = $3 THEN 1.5 ELSE 1 END) * (CASE WHEN a.lang = $4 THEN 1.2 ELSE 1 END) AS rank
       FROM cur JOIN ai_kb_articles a ON a.id = cur.article_id
      WHERE cur.search_tsv @@ to_tsquery('simple', $2)
      ORDER BY rank DESC, cur.title LIMIT ${limit}`,
    [opts.asOf ?? today(), tsq, opts.module ?? '', opts.lang ?? 'vi']);
  const words = tsq.split(' | ').map((w) => w.replace(':*', ''));
  return r.rows.map((row) => ({ ...row, rank: Number(row.rank), snippet: snippetOf(row.body, words) }));
}

/** Bài viết hiệu lực theo mã (cho người dùng đọc đầy đủ). */
export async function currentArticle(c: DbClient, code: string) {
  const r = await c.query(
    `WITH ${CURRENT_CTE}
     SELECT a.id AS article_id, a.code, a.category, a.module, a.lang, a.classification, cur.id AS version_id, cur.version_no, cur.title, cur.body,
            cur.tags, cur.route, cur.source_ref, cur.effective_from, cur.effective_to, cur.published_at
       FROM cur JOIN ai_kb_articles a ON a.id = cur.article_id WHERE lower(a.code) = lower($2)`, [today(), code]);
  if (!r.rowCount) throw notFound('Knowledge base article');
  return r.rows[0];
}

// ---------------- Quản trị KB ----------------
export async function listArticles(c: DbClient, p: Principal) {
  requirePerm(p, 'ai.kb_manage');
  const r = await c.query(
    `WITH ${CURRENT_CTE}
     SELECT a.id, a.code, a.category, a.module, a.lang, a.classification, a.created_at,
            cur.version_no AS current_version, cur.title AS current_title, cur.effective_from AS current_effective_from,
            (SELECT max(version_no) FROM ai_kb_versions v WHERE v.article_id = a.id) AS latest_version,
            (SELECT count(*)::int FROM ai_kb_versions v WHERE v.article_id = a.id AND v.status = 'DRAFT') AS draft_count,
            (SELECT title FROM ai_kb_versions v WHERE v.article_id = a.id ORDER BY version_no DESC LIMIT 1) AS latest_title
       FROM ai_kb_articles a LEFT JOIN cur ON cur.article_id = a.id
      WHERE a.deleted_at IS NULL ORDER BY a.module, a.code`, [today()]);
  return r.rows;
}

export async function articleDetail(c: DbClient, p: Principal, id: string) {
  requirePerm(p, 'ai.kb_manage');
  const a = await c.query('SELECT * FROM ai_kb_articles WHERE id = $1 AND deleted_at IS NULL', [id]);
  if (!a.rowCount) throw notFound('Knowledge base article');
  const v = await c.query(
    `SELECT v.id, v.version_no, v.title, v.body, v.tags, v.route, v.source_ref, v.effective_from, v.effective_to, v.status, v.change_note,
            v.created_at, cu.full_name AS created_by_name, v.created_by, v.published_at, pu.full_name AS published_by_name
       FROM ai_kb_versions v LEFT JOIN users cu ON cu.id = v.created_by LEFT JOIN users pu ON pu.id = v.published_by
      WHERE v.article_id = $1 ORDER BY v.version_no DESC`, [id]);
  return { ...a.rows[0], versions: v.rows };
}

export interface KbVersionInput { title: string; body: string; tags?: string[]; route?: string | null; source_ref?: string | null; effective_from: string; effective_to?: string | null; change_note?: string | null }

function checkVersion(v: KbVersionInput) {
  if (v.effective_to && v.effective_to < v.effective_from) throw badRequest('INVALID_EFFECTIVE_RANGE', 'effective_to must be on or after effective_from');
  if (v.route && !/^\/[A-Za-z0-9/_\-?=&.]*$/.test(v.route)) throw badRequest('INVALID_ROUTE', 'Route must be an in-app path such as /prs');
}

async function insertVersion(c: DbClient, articleId: string, no: number, v: KbVersionInput, userId: string | null) {
  checkVersion(v);
  const tags = v.tags ?? [];
  const r = await c.query(
    `INSERT INTO ai_kb_versions (article_id, version_no, title, body, tags, route, source_ref, effective_from, effective_to, change_note, search_text, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id, version_no, status`,
    [articleId, no, v.title, v.body, tags, v.route ?? null, v.source_ref ?? null, v.effective_from, v.effective_to ?? null, v.change_note ?? null,
     kbSearchText(v.title, tags, v.body), userId]);
  return r.rows[0];
}

export async function createArticle(c: DbClient, p: Principal, b: { code: string; category: KbCategory; module: string; lang: 'vi' | 'en'; classification: DataClass } & KbVersionInput, ctx: AuditCtx) {
  requirePerm(p, 'ai.kb_manage');
  const a = await c.query(`INSERT INTO ai_kb_articles (code, category, module, lang, classification, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [b.code, b.category, b.module, b.lang, b.classification, p.id]);
  const v = await insertVersion(c, a.rows[0].id, 1, b, p.id);
  await writeAudit(c, { ...ctx, action: 'ai.kb.create', entity: 'ai_kb_article', entityId: a.rows[0].id, after: { code: b.code, title: b.title, version_no: 1 } });
  return { ...a.rows[0], version: v };
}

export async function addVersion(c: DbClient, p: Principal, articleId: string, b: KbVersionInput, ctx: AuditCtx) {
  requirePerm(p, 'ai.kb_manage');
  const a = await c.query('SELECT id FROM ai_kb_articles WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [articleId]);
  if (!a.rowCount) throw notFound('Knowledge base article');
  const n = await c.query('SELECT COALESCE(max(version_no), 0) + 1 AS n FROM ai_kb_versions WHERE article_id = $1', [articleId]);
  const v = await insertVersion(c, articleId, n.rows[0].n, b, p.id);
  await writeAudit(c, { ...ctx, action: 'ai.kb.version', entity: 'ai_kb_article', entityId: articleId, after: { version_no: v.version_no, title: b.title, effective_from: b.effective_from } });
  return v;
}

/**
 * Xuất bản phiên bản (Checker khác người soạn). Phiên bản đang hiệu lực trước đó được đóng hiệu lực
 * vào ngày trước ngày hiệu lực của bản mới (hoặc chuyển RETIRED nếu bắt đầu cùng ngày / sau).
 */
export async function publishVersion(c: DbClient, p: Principal, versionId: string, ctx: AuditCtx, opts: { system?: boolean } = {}) {
  if (!opts.system) requirePerm(p, 'ai.kb_manage');
  const r = await c.query('SELECT * FROM ai_kb_versions WHERE id = $1 FOR UPDATE', [versionId]);
  if (!r.rowCount) throw notFound('Knowledge base version');
  const v = r.rows[0];
  if (v.status !== 'DRAFT') throw unprocessable('INVALID_STATE', 'Only a draft version can be published');
  if (!opts.system && v.created_by === p.id) throw forbidden('The author cannot publish their own version (maker-checker)', 'MAKER_CHECKER');
  await c.query(
    `UPDATE ai_kb_versions SET
        status = CASE WHEN effective_from >= $2::date THEN 'RETIRED' ELSE status END,
        effective_to = CASE WHEN effective_from < $2::date THEN ($2::date - 1) ELSE effective_to END
      WHERE article_id = $1 AND id <> $3 AND status = 'PUBLISHED' AND (effective_to IS NULL OR effective_to >= $2::date)`,
    [v.article_id, v.effective_from, versionId]);
  await c.query(`UPDATE ai_kb_versions SET status = 'PUBLISHED', published_by = $2, published_at = now() WHERE id = $1`, [versionId, opts.system ? null : p.id]);
  await writeAudit(c, { ...ctx, action: 'ai.kb.publish', entity: 'ai_kb_article', entityId: v.article_id, after: { version_no: v.version_no, effective_from: v.effective_from } });
  return { id: versionId, status: 'PUBLISHED' };
}

export async function retireVersion(c: DbClient, p: Principal, versionId: string, ctx: AuditCtx) {
  requirePerm(p, 'ai.kb_manage');
  const r = await c.query('SELECT * FROM ai_kb_versions WHERE id = $1 FOR UPDATE', [versionId]);
  if (!r.rowCount) throw notFound('Knowledge base version');
  if (r.rows[0].status === 'RETIRED') throw conflict('INVALID_STATE', 'Version is already retired');
  await c.query(`UPDATE ai_kb_versions SET status = 'RETIRED' WHERE id = $1`, [versionId]);
  await writeAudit(c, { ...ctx, action: 'ai.kb.retire', entity: 'ai_kb_article', entityId: r.rows[0].article_id, before: { status: r.rows[0].status }, after: { status: 'RETIRED', version_no: r.rows[0].version_no } });
  return { id: versionId, status: 'RETIRED' };
}
