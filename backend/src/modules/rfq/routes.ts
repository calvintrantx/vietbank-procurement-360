import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { prAccessCond, requirePerm, scopeOf, SqlParams, type Principal } from '../../core/rbac/policy.js';
import { Currency, DateStr, lit, NullableDate, NullableUuid, Pct, Qty, Money, Uuid, Version } from '../../core/schemas.js';
import { withTx, type DbClient } from '../../db/pool.js';
import { rfqAccessCond } from './access.js';
import { computeSavings, evaluateQuotes, FINANCIAL_DICTIONARY, type CostAvoidanceBasis } from './evaluation.js';
import { costAvoidancePolicy, vendorEligibility } from './eligibility.js';
import { vendorCanTransact } from '../vendors/status.js';

export const RFQ_STATUSES = ['DRAFT', 'ISSUED', 'CLOSED', 'AWARDED', 'CANCELLED'] as const;
export const RFX_KINDS = ['RFI', 'RFQ', 'RFP'] as const;
export const EVALUATION_METHODS = ['LOWEST_PRICE', 'WEIGHTED'] as const;
const Score = Type.String({ pattern: '^(100(\\.0{1,2})?|[0-9]{1,2}(\\.[0-9]{1,2})?)$', description: 'Điểm / trọng số 0-100, tối đa 2 chữ số thập phân' });

async function nextRfqCode(c: DbClient, kind: string): Promise<string> {
  const year = new Date().getFullYear();
  const n = await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ('rfq', $1, 1)
                           ON CONFLICT (kind, year) DO UPDATE SET last_no = code_counters.last_no + 1 RETURNING last_no`, [year]);
  // Dùng chung bộ đếm để mã không trùng giữa các loại; RFI có tiền tố riêng cho dễ nhận biết.
  return `${kind === 'RFI' ? 'RFI' : 'RFQ'}-${year}-${String(n.rows[0].last_no).padStart(4, '0')}`;
}

/** Tải RFx trong phạm vi xem của người dùng (ngoài phạm vi: 404). */
export async function loadRfq(c: DbClient, p: Principal, id: string, forUpdate = false) {
  const params = new SqlParams();
  const idP = params.add(id);
  const r = await c.query(
    `SELECT r.*, pr.code AS pr_code, pr.title AS pr_title, pr.status AS pr_status, d.name_vi AS department_name, cat.name_vi AS category_name
       FROM rfqs r LEFT JOIN purchase_requests pr ON pr.id = r.pr_id
       LEFT JOIN departments d ON d.id = r.department_id LEFT JOIN categories cat ON cat.id = r.category_id
      WHERE r.id = ${idP} AND ${rfqAccessCond(p, 'r', params)} ${forUpdate ? 'FOR UPDATE OF r' : ''}`,
    params.values);
  if (!r.rowCount) throw notFound('RFQ');
  return r.rows[0];
}

export async function activeVendor(c: DbClient, vendorId: string) {
  const v = await c.query('SELECT id, code, name, status FROM vendors WHERE id = $1', [vendorId]);
  if (!v.rowCount) throw badRequest('INVALID_VENDOR', 'Vendor not found');
  if (!vendorCanTransact(v.rows[0].status)) throw unprocessable('VENDOR_NOT_ACTIVE', `Vendor ${v.rows[0].code} is ${v.rows[0].status} and cannot be selected`);
  return v.rows[0];
}

/** Giá benchmark: chuỗi rỗng / 0 coi như không có (cột chỉ nhận > 0). */
const nonZero = (s: string | null | undefined) => (s && /[1-9]/.test(s) ? s : null);
export const cents = (s: string) => { const [i, f = ''] = s.split('.'); return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2)); };

/**
 * Bảng so sánh: chỉ phiên bản báo giá hiện hành. Xếp hạng theo giá (total_amount) giữ như cũ để tương thích,
 * khối `evaluation` tính TCO / điểm thương mại / điểm kỹ thuật / điểm tổng theo phương pháp của RFx (evaluation.ts).
 */
export async function comparison(c: DbClient, rfqId: string) {
  const rfq = (await c.query('SELECT evaluation_method, technical_weight, commercial_weight FROM rfqs WHERE id = $1', [rfqId])).rows[0];
  const items = (await c.query(
    'SELECT id, line_no, description, uom, quantity, specification, oem, brand, model, sku, compliance_requirement FROM rfq_items WHERE rfq_id = $1 ORDER BY line_no', [rfqId])).rows;
  const quotes = (await c.query(
    `SELECT q.id, q.vendor_id, v.code AS vendor_code, v.name AS vendor_name, v.status AS vendor_status, q.vat_rate, q.amount_before_vat, q.vat_amount, q.total_amount,
            q.other_costs, q.other_costs_note, q.quote_ref, q.quote_date, q.revision, q.revision_kind,
            q.delivery_days, q.validity_days, q.payment_terms,
            RANK() OVER (ORDER BY q.total_amount) AS rank,
            ROUND((q.total_amount - MIN(q.total_amount) OVER ()) * 100 / NULLIF(MIN(q.total_amount) OVER (), 0), 2) AS delta_pct
       FROM rfq_quotes q JOIN vendors v ON v.id = q.vendor_id WHERE q.rfq_id = $1 AND q.is_current ORDER BY q.total_amount, v.code`, [rfqId])).rows;
  const lines = (await c.query(
    `SELECT ql.quote_id, ql.rfq_item_id, ql.unit_price, ql.amount FROM rfq_quote_lines ql JOIN rfq_quotes q ON q.id = ql.quote_id WHERE q.rfq_id = $1 AND q.is_current`, [rfqId])).rows;
  const evals = (await c.query('SELECT vendor_id, technical_score FROM rfq_evaluations WHERE rfq_id = $1', [rfqId])).rows;
  const matrix = items.map((it) => {
    const prices = quotes.map((q) => {
      const l = lines.find((x) => x.quote_id === q.id && x.rfq_item_id === it.id);
      return { vendor_id: q.vendor_id, unit_price: (l?.unit_price as string | undefined) ?? null, amount: l?.amount ?? null };
    });
    const nums = prices.filter((x) => x.unit_price !== null).map((x) => cents(x.unit_price!));
    const min = nums.length ? nums.reduce((a, b) => (b < a ? b : a)) : null;
    return { ...it, prices: prices.map((x) => ({ ...x, is_lowest: min !== null && x.unit_price !== null && cents(x.unit_price) === min })) };
  });
  const evaluation = evaluateQuotes(
    quotes.map((q) => ({
      vendor_id: q.vendor_id, total_amount: String(q.total_amount), other_costs: String(q.other_costs),
      technical_score: evals.find((e) => e.vendor_id === q.vendor_id)?.technical_score ?? null,
    })),
    rfq.evaluation_method, String(rfq.technical_weight), String(rfq.commercial_weight));
  return {
    quote_count: quotes.length,
    fewer_than_three: quotes.length < 3,
    lowest_vendor_id: quotes[0]?.vendor_id ?? null,
    recommended_vendor_id: evaluation.recommended_vendor_id,
    evaluation: { method: rfq.evaluation_method, technical_weight: rfq.technical_weight, commercial_weight: rfq.commercial_weight, complete: evaluation.complete, rows: evaluation.rows },
    quotes: quotes.map((q) => ({ ...q, rank: Number(q.rank) })),
    items: matrix,
  };
}

/** Savings của RFx đã chọn NCC: báo giá ban đầu (phiên bản 1) và giá chốt (phiên bản hiện hành) của NCC trúng. */
export async function rfqSavings(c: DbClient, rfq: { id: string; awarded_vendor_id: string; currency: string; pr_id: string | null; benchmark_amount?: string | null }, policy?: Awaited<ReturnType<typeof costAvoidancePolicy>>) {
  const pol = policy ?? await costAvoidancePolicy(c);
  const q = (await c.query(
    `SELECT vendor_id, revision, is_current, total_amount FROM rfq_quotes WHERE rfq_id = $1 AND (revision = 1 OR is_current)`, [rfq.id])).rows;
  const winInitial = q.find((x) => x.vendor_id === rfq.awarded_vendor_id && x.revision === 1);
  const winFinal = q.find((x) => x.vendor_id === rfq.awarded_vendor_id && x.is_current);
  if (!winInitial || !winFinal) return null;
  const budget = rfq.pr_id ? (await c.query('SELECT budget_amount_vnd FROM purchase_requests WHERE id = $1', [rfq.pr_id])).rows[0]?.budget_amount_vnd ?? null : null;
  return computeSavings({
    awarded_initial_total: String(winInitial.total_amount),
    awarded_final_total: String(winFinal.total_amount),
    initial_totals: q.filter((x) => x.revision === 1).map((x) => String(x.total_amount)),
    budget_vnd: budget === null ? null : String(budget),
    currency: rfq.currency,
    basis: pol.cost_avoidance_basis as CostAvoidanceBasis,
    benchmark: rfq.benchmark_amount == null ? null : String(rfq.benchmark_amount),
    benchmark_fallback: pol.benchmark_fallback,
    finance_confirmed: pol.finance_confirmed,
  });
}

const ItemExtra = {
  specification: Type.Optional(Type.String({ maxLength: 5000 })),
  oem: Type.Optional(Type.String({ maxLength: 150 })),
  brand: Type.Optional(Type.String({ maxLength: 150 })),
  model: Type.Optional(Type.String({ maxLength: 150 })),
  sku: Type.Optional(Type.String({ maxLength: 100 })),
  compliance_requirement: Type.Optional(Type.String({ maxLength: 1000 })),
};
const ITEM_EXTRA_KEYS = ['specification', 'oem', 'brand', 'model', 'sku', 'compliance_requirement'] as const;
const ItemBody = Type.Object({
  pr_line_id: Type.Optional(Uuid),
  description: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  uom: Type.Optional(Type.String({ maxLength: 30 })),
  quantity: Type.Optional(Qty),
  ...ItemExtra,
});

const QuoteFields = {
  vat_rate: Type.Optional(Pct), delivery_days: Type.Optional(Type.Integer({ minimum: 0, maximum: 3650 })),
  validity_days: Type.Optional(Type.Integer({ minimum: 0, maximum: 3650 })), payment_terms: Type.Optional(Type.String({ maxLength: 300 })),
  notes: Type.Optional(Type.String({ maxLength: 2000 })),
  other_costs: Type.Optional(Money), other_costs_note: Type.Optional(Type.String({ maxLength: 500 })),
  quote_ref: Type.Optional(Type.String({ maxLength: 100 })), quote_date: Type.Optional(DateStr),
  lines: Type.Array(Type.Object({ rfq_item_id: Uuid, unit_price: Money }), { minItems: 1, maxItems: 300 }),
};
export interface QuoteInput {
  vat_rate?: string; delivery_days?: number; validity_days?: number; payment_terms?: string; notes?: string;
  other_costs?: string; other_costs_note?: string; quote_ref?: string; quote_date?: string;
  lines: { rfq_item_id: string; unit_price: string }[];
}

/** Ghi một phiên bản báo giá (tổng tính bằng numeric trong SQL). Trả id phiên bản mới. */
export async function insertQuote(c: DbClient, rfqId: string, vendorId: string, b: QuoteInput, userId: string, rev: { revision: number; kind: string; supersedes: string | null },
  source: { kind: 'MANUAL' | 'EXCEL'; file_name?: string; sha256?: string } = { kind: 'MANUAL' }) {
  const items = (await c.query('SELECT id FROM rfq_items WHERE rfq_id = $1', [rfqId])).rows;
  const ids = b.lines.map((l) => l.rfq_item_id);
  if (new Set(ids).size !== ids.length || ids.length !== items.length || items.some((i) => !ids.includes(i.id))) {
    throw unprocessable('QUOTE_INCOMPLETE', 'A quote must price every RFQ item exactly once');
  }
  const q = await c.query(
    `INSERT INTO rfq_quotes (rfq_id, vendor_id, vat_rate, amount_before_vat, vat_amount, total_amount, delivery_days, validity_days, payment_terms, notes, recorded_by,
                             revision, revision_kind, is_current, other_costs, other_costs_note, quote_ref, quote_date, supersedes_id, source, source_file_name, source_file_sha256)
     VALUES ($1,$2,$3::numeric,0,0,0,$4,$5,$6,$7,$8,$9,$10,true,$11::numeric,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
    [rfqId, vendorId, b.vat_rate ?? '0', b.delivery_days ?? null, b.validity_days ?? null, b.payment_terms ?? null, b.notes ?? null, userId,
      rev.revision, rev.kind, b.other_costs ?? '0', b.other_costs_note ?? null, b.quote_ref ?? null, b.quote_date ?? null, rev.supersedes,
      source.kind, source.file_name ?? null, source.sha256 ?? null]);
  const qid = q.rows[0].id as string;
  for (const l of b.lines) {
    await c.query(
      `INSERT INTO rfq_quote_lines (quote_id, rfq_item_id, unit_price, amount)
       SELECT $1, i.id, $3::numeric, ROUND(i.quantity * $3::numeric, 2) FROM rfq_items i WHERE i.id = $2`, [qid, l.rfq_item_id, l.unit_price]);
  }
  await c.query(
    `UPDATE rfq_quotes SET amount_before_vat = s.sum, vat_amount = ROUND(s.sum * vat_rate / 100, 2), total_amount = s.sum + ROUND(s.sum * vat_rate / 100, 2)
       FROM (SELECT COALESCE(SUM(amount), 0) AS sum FROM rfq_quote_lines WHERE quote_id = $1) s WHERE id = $1`, [qid]);
  return qid;
}


type Audit = ReturnType<typeof auditCtx>;

/** Báo giá ban đầu (phiên bản 1) của NCC được mời, khi RFx đang phát hành. Dùng chung cho nhập tay và nhập file Excel. */
export async function recordInitialQuote(c: DbClient, rfq: Record<string, any>, vendorId: string, b: QuoteInput, userId: string, a: Audit,
  source: { kind: 'MANUAL' | 'EXCEL'; file_name?: string; sha256?: string } = { kind: 'MANUAL' }) {
  if (rfq.status !== 'ISSUED') throw conflict('RFQ_NOT_ISSUED', 'Quotes can only be recorded while the RFQ is issued');
  await activeVendor(c, vendorId);
  const inv = await c.query('SELECT 1 FROM rfq_invitations WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, vendorId]);
  if (!inv.rowCount) throw unprocessable('VENDOR_NOT_INVITED', 'Only invited vendors can quote');
  const dup = await c.query('SELECT 1 FROM rfq_quotes WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, vendorId]);
  if (dup.rowCount) throw conflict('QUOTE_EXISTS', 'This vendor already has a quote on this RFQ; record a revision instead');
  const qid = await insertQuote(c, rfq.id, vendorId, b, userId, { revision: 1, kind: 'INITIAL', supersedes: null }, source);
  await writeAudit(c, { ...a, action: 'rfq.quote_recorded', entity: 'rfq', entityId: rfq.id, after: { vendor_id: vendorId, quote_id: qid, revision: 1, source: source.kind, file_sha256: source.sha256 ?? null } });
  return qid;
}

/** Phiên bản mới của báo giá hiện hành: REVISED khi đang phát hành, NEGOTIATED sau khi đóng (không cho RFI). */
export async function recordRevision(c: DbClient, rfq: Record<string, any>, quoteId: string, kind: 'REVISED' | 'NEGOTIATED', b: QuoteInput, userId: string, a: Audit,
  source: { kind: 'MANUAL' | 'EXCEL'; file_name?: string; sha256?: string } = { kind: 'MANUAL' }) {
  const cur = await c.query('SELECT id, vendor_id, is_current, revision FROM rfq_quotes WHERE id = $1 AND rfq_id = $2', [quoteId, rfq.id]);
  if (!cur.rowCount) throw notFound('Quote');
  if (!cur.rows[0].is_current) throw conflict('QUOTE_NOT_CURRENT', 'Only the current quote revision can be revised');
  if (kind === 'REVISED' && rfq.status !== 'ISSUED') throw conflict('RFQ_NOT_ISSUED', 'A revised quote can only be recorded while the RFx is issued');
  if (kind === 'NEGOTIATED') {
    if (rfq.kind === 'RFI') throw unprocessable('RFI_NO_NEGOTIATION', 'An RFI has no price negotiation');
    if (rfq.status !== 'CLOSED') throw conflict('RFQ_NOT_CLOSED', 'A negotiated price can only be recorded after closing and before award');
  }
  const vendorId = cur.rows[0].vendor_id as string;
  const max = (await c.query('SELECT max(revision)::int AS m FROM rfq_quotes WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, vendorId])).rows[0].m as number;
  await c.query('UPDATE rfq_quotes SET is_current = false WHERE id = $1', [cur.rows[0].id]);
  const qid = await insertQuote(c, rfq.id, vendorId, b, userId, { revision: max + 1, kind, supersedes: cur.rows[0].id }, source);
  await writeAudit(c, {
    ...a, action: 'rfq.quote_revised', entity: 'rfq', entityId: rfq.id,
    before: { quote_id: cur.rows[0].id, revision: cur.rows[0].revision }, after: { vendor_id: vendorId, quote_id: qid, revision: max + 1, kind, source: source.kind, file_sha256: source.sha256 ?? null },
  });
  return qid;
}

/** Phương pháp đánh giá + trọng số: LOWEST_PRICE luôn 0/100; WEIGHTED cần trọng số kỹ thuật > 0 và tổng = 100. */
function resolveWeights(method: string, tw: string | undefined, cw: string | undefined) {
  if (method === 'LOWEST_PRICE') return { tw: '0', cw: '100' };
  if (tw === undefined || cw === undefined) throw unprocessable('WEIGHTS_REQUIRED', 'Technical and commercial weights are required for weighted evaluation');
  if (cents(tw) + cents(cw) !== 10000n) throw unprocessable('WEIGHTS_SUM', 'Technical weight + commercial weight must equal 100');
  if (cents(tw) === 0n) throw unprocessable('WEIGHTS_REQUIRED', 'Weighted evaluation needs a technical weight above 0');
  return { tw, cw };
}

function checkDeadlines(clar: string | null | undefined, due: string | null | undefined) {
  if (clar && due && clar > due) throw unprocessable('CLARIFICATION_AFTER_DUE', 'The clarification deadline must not be after the submission due date');
}

/** PR mà người dùng xem được và còn mở. */
async function openPr(c: DbClient, p: Principal, prId: string) {
  const params = new SqlParams();
  const prRow = await c.query(
    `SELECT pr.id, pr.status, pr.department_id, pr.category_id FROM purchase_requests pr WHERE pr.id = ${params.add(prId)} AND pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', params)}`, params.values);
  if (!prRow.rowCount) throw notFound('Purchase request');
  if (['CANCELLED', 'CLOSED'].includes(prRow.rows[0].status)) throw conflict('PR_LOCKED', 'RFQ cannot be created for a closed or cancelled PR');
  return prRow.rows[0];
}

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: {
      tags: ['rfq'],
      querystring: Type.Object({
        pr_id: Type.Optional(Uuid), status: Type.Optional(lit(RFQ_STATUSES)), kind: Type.Optional(lit(RFX_KINDS)),
        standalone: Type.Optional(Type.Boolean()), q: Type.Optional(Type.String({ maxLength: 100 })),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const params = new SqlParams();
    const where = [rfqAccessCond(p, 'r', params)];
    if (req.query.pr_id) where.push(`r.pr_id = ${params.add(req.query.pr_id)}`);
    if (req.query.status) where.push(`r.status = ${params.add(req.query.status)}`);
    if (req.query.kind) where.push(`r.kind = ${params.add(req.query.kind)}`);
    if (req.query.standalone !== undefined) where.push(req.query.standalone ? 'r.pr_id IS NULL' : 'r.pr_id IS NOT NULL');
    if (req.query.q) { const q = params.add(`%${req.query.q}%`); where.push(`(r.code ILIKE ${q} OR r.title ILIKE ${q})`); }
    const r = await db.query(
      `SELECT r.id, r.code, r.kind, r.title, r.status, r.pr_id, pr.code AS pr_code, r.due_date, r.clarification_deadline, r.evaluation_method,
              r.is_confidential, r.department_id, r.created_at,
              (SELECT count(*)::int FROM rfq_invitations i WHERE i.rfq_id = r.id) AS invited_count,
              (SELECT count(*)::int FROM rfq_quotes q WHERE q.rfq_id = r.id AND q.is_current) AS quote_count
         FROM rfqs r LEFT JOIN purchase_requests pr ON pr.id = r.pr_id WHERE ${where.join(' AND ')} ORDER BY r.created_at DESC LIMIT 200`, params.values);
    return { items: r.rows };
  });

  /** Financial Calculation Dictionary (REQ-MN-051): định nghĩa các chỉ số tiền dùng trong đánh giá và savings. */
  app.get('/financial-dictionary', { schema: { tags: ['rfq'] } }, async (req) => {
    requirePerm(me(req), 'rfq.read');
    const pol = await costAvoidancePolicy(db);
    return {
      items: FINANCIAL_DICTIONARY,
      cost_avoidance_policy: { basis: pol.cost_avoidance_basis, benchmark_fallback: pol.benchmark_fallback, finance_confirmed: pol.finance_confirmed, source: pol.source, note: pol.note ?? null },
    };
  });

  /**
   * Savings & Cost Analysis: các RFx đã chọn NCC trong phạm vi. Tổng cộng tách theo tiền tệ (không cộng chéo tiền tệ).
   * Negotiated savings và cost avoidance báo cáo riêng, không cộng vào nhau.
   */
  app.get('/savings', {
    schema: { tags: ['rfq'], querystring: Type.Object({ from: Type.Optional(DateStr), to: Type.Optional(DateStr), kind: Type.Optional(lit(['RFQ', 'RFP'] as const)) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const params = new SqlParams();
    const where = [`r.status = 'AWARDED'`, rfqAccessCond(p, 'r', params)];
    if (req.query.from) where.push(`r.awarded_at >= ${params.add(req.query.from)}::date`);
    if (req.query.to) where.push(`r.awarded_at < ${params.add(req.query.to)}::date + 1`);
    if (req.query.kind) where.push(`r.kind = ${params.add(req.query.kind)}`);
    const rows = (await db.query(
      `SELECT r.id, r.code, r.kind, r.title, r.currency, r.pr_id, r.benchmark_amount, pr.code AS pr_code, r.awarded_vendor_id, v.name AS awarded_vendor_name, r.awarded_at
         FROM rfqs r LEFT JOIN purchase_requests pr ON pr.id = r.pr_id LEFT JOIN vendors v ON v.id = r.awarded_vendor_id
        WHERE ${where.join(' AND ')} ORDER BY r.awarded_at DESC LIMIT 500`, params.values)).rows;
    const items = [];
    const policy = await costAvoidancePolicy(db);
    const totals = new Map<string, { currency: string; count: number; initial: bigint; final: bigint; negotiated: bigint; avoidance: bigint }>();
    for (const r of rows) {
      const s = await rfqSavings(db, r, policy);
      if (!s) continue;
      items.push({ ...r, savings: s });
      const t = totals.get(r.currency) ?? { currency: r.currency, count: 0, initial: 0n, final: 0n, negotiated: 0n, avoidance: 0n };
      t.count += 1; t.initial += cents(s.initial_quote); t.final += cents(s.final_price);
      t.negotiated += cents(s.negotiated_savings); t.avoidance += cents(s.cost_avoidance);
      totals.set(r.currency, t);
    }
    const money = (c: bigint) => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
    const pct = (part: bigint, base: bigint) => (base > 0n ? money((part * 10000n * 2n + base) / (2n * base)) : '0.00');
    return {
      items,
      cost_avoidance_policy: { basis: policy.cost_avoidance_basis, finance_confirmed: policy.finance_confirmed, source: policy.source },
      totals: [...totals.values()].map((t) => ({
        currency: t.currency, rfq_count: t.count, initial_quote: money(t.initial), final_price: money(t.final),
        negotiated_savings: money(t.negotiated), negotiated_savings_pct: pct(t.negotiated, t.initial), cost_avoidance: money(t.avoidance),
      })),
    };
  });

  app.get('/:id', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const rfq = await loadRfq(db, p, req.params.id);
    const [items, inv, evals] = await Promise.all([
      db.query(`SELECT id, line_no, pr_line_id, description, uom, quantity, ${ITEM_EXTRA_KEYS.join(', ')} FROM rfq_items WHERE rfq_id = $1 ORDER BY line_no`, [rfq.id]),
      db.query(`SELECT i.vendor_id, v.code AS vendor_code, v.name AS vendor_name, v.status AS vendor_status, i.invited_at, i.is_exception, i.exception_reason,
                       EXISTS (SELECT 1 FROM rfq_quotes q WHERE q.rfq_id = i.rfq_id AND q.vendor_id = i.vendor_id AND q.is_current) AS has_quote,
                       (SELECT q.id FROM rfq_quotes q WHERE q.rfq_id = i.rfq_id AND q.vendor_id = i.vendor_id AND q.is_current) AS current_quote_id,
                       (SELECT max(q.revision) FROM rfq_quotes q WHERE q.rfq_id = i.rfq_id AND q.vendor_id = i.vendor_id) AS revisions
                  FROM rfq_invitations i JOIN vendors v ON v.id = i.vendor_id WHERE i.rfq_id = $1 ORDER BY v.code`, [rfq.id]),
      db.query(`SELECT e.vendor_id, e.technical_score, e.note, e.scored_at, u.full_name AS scored_by_name
                  FROM rfq_evaluations e JOIN users u ON u.id = e.scored_by WHERE e.rfq_id = $1`, [rfq.id]),
    ]);
    const cmp = await comparison(db, rfq.id);
    const savings = rfq.status === 'AWARDED' ? await rfqSavings(db, rfq) : null;
    return {
      ...rfq, items: items.rows, invitations: inv.rows, evaluations: evals.rows, comparison: cmp, savings,
      can_manage: p.perms['rfq.manage'] !== undefined, can_award: rfq.kind !== 'RFI' && p.perms['rfq.award'] !== undefined && rfq.created_by !== p.id,
    };
  });

  app.post('/', {
    schema: {
      tags: ['rfq'],
      body: Type.Object({
        pr_id: Type.Optional(Uuid), kind: Type.Optional(lit(RFX_KINDS)), title: Type.String({ minLength: 3, maxLength: 300 }),
        description: Type.Optional(Type.String({ maxLength: 5000 })), due_date: Type.Optional(DateStr), currency: Type.Optional(Currency),
        clarification_deadline: Type.Optional(DateStr), department_id: Type.Optional(Uuid), category_id: Type.Optional(Uuid),
        evaluation_method: Type.Optional(lit(EVALUATION_METHODS)), technical_weight: Type.Optional(Score), commercial_weight: Type.Optional(Score),
        is_confidential: Type.Optional(Type.Boolean()), benchmark_amount: Type.Optional(Money), benchmark_source: Type.Optional(Type.String({ maxLength: 500 })),
        items: Type.Optional(Type.Array(ItemBody, { minItems: 1, maxItems: 300 })), vendor_ids: Type.Optional(Type.Array(Uuid, { maxItems: 50 })),
      }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    const b = req.body;
    const kind: string = b.kind ?? 'RFQ';
    const method: string = b.evaluation_method ?? 'LOWEST_PRICE';
    if (kind === 'RFI' && method === 'WEIGHTED') throw unprocessable('RFI_NO_EVALUATION', 'An RFI collects information and is not evaluated for award');
    const w = resolveWeights(method, b.technical_weight, b.commercial_weight);
    checkDeadlines(b.clarification_deadline, b.due_date);
    const id = await withTx(db, async (c) => {
      let deptId: string | null;
      let categoryId = b.category_id ?? null;
      if (b.pr_id) {
        const pr = await openPr(c, p, b.pr_id);
        deptId = pr.department_id;
        categoryId = categoryId ?? pr.category_id;
      } else {
        if (!b.items) throw unprocessable('ITEMS_REQUIRED', 'A standalone RFx needs at least one item');
        deptId = b.department_id ?? p.departmentId;
        if (!deptId) throw unprocessable('DEPARTMENT_REQUIRED', 'A standalone RFx needs an owning department');
        // RFx độc lập chỉ lập cho đơn vị của mình, trừ người có rfq.manage toàn hàng.
        if (deptId !== p.departmentId && scopeOf(p, 'rfq.manage') !== 'all') throw forbidden('A standalone RFx can only be created for your own department', 'DEPARTMENT_OUT_OF_SCOPE');
        const d = await c.query('SELECT 1 FROM departments WHERE id = $1', [deptId]);
        if (!d.rowCount) throw badRequest('INVALID_DEPARTMENT', 'Department not found');
      }
      if (categoryId && b.category_id) {
        const cat = await c.query('SELECT 1 FROM categories WHERE id = $1', [categoryId]);
        if (!cat.rowCount) throw badRequest('INVALID_CATEGORY', 'Category not found');
      }
      const code = await nextRfqCode(c, kind);
      const r = await c.query(
        `INSERT INTO rfqs (code, pr_id, kind, title, description, currency, due_date, created_by, department_id, category_id, clarification_deadline,
                           evaluation_method, technical_weight, commercial_weight, is_confidential, pr_linked_at, benchmark_amount, benchmark_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::numeric,$14::numeric,$15, CASE WHEN $2::uuid IS NULL THEN NULL ELSE now() END, $16::numeric, $17) RETURNING id`,
        [code, b.pr_id ?? null, kind, b.title, b.description ?? null, b.currency ?? 'VND', b.due_date ?? null, p.id, deptId, categoryId,
          b.clarification_deadline ?? null, method, w.tw, w.cw, b.is_confidential ?? false, nonZero(b.benchmark_amount), b.benchmark_source ?? null]);
      const rfqId = r.rows[0].id as string;
      // Hạng mục: theo danh sách gửi lên, nếu không thì lấy toàn bộ dòng PR, nếu PR không có dòng thì 1 hạng mục "toàn gói".
      type Item = { pr_line_id: string | null; description: string; uom: string; quantity: string } & Partial<Record<(typeof ITEM_EXTRA_KEYS)[number], string | null>>;
      let items: Item[] = [];
      const extra = (src: Record<string, unknown>, fallback: Record<string, unknown> = {}) =>
        Object.fromEntries(ITEM_EXTRA_KEYS.map((k) => [k, (src[k] as string | undefined) ?? (fallback[k] as string | null | undefined) ?? null]));
      if (b.items) {
        for (const it of b.items) {
          if (it.pr_line_id) {
            if (!b.pr_id) throw badRequest('INVALID_PR_LINE', 'A standalone RFx cannot reference PR lines');
            const l = await c.query('SELECT id, item_name, uom, quantity, oem, brand, model, sku FROM pr_line_items WHERE id = $1 AND pr_id = $2 AND deleted_at IS NULL', [it.pr_line_id, b.pr_id]);
            if (!l.rowCount) throw badRequest('INVALID_PR_LINE', 'PR line does not belong to this PR');
            items.push({ pr_line_id: it.pr_line_id, description: it.description ?? l.rows[0].item_name, uom: it.uom ?? l.rows[0].uom, quantity: it.quantity ?? String(l.rows[0].quantity), ...extra(it, l.rows[0]) });
          } else {
            if (!it.description || !it.quantity) throw badRequest('INVALID_ITEM', 'description and quantity are required for a free item');
            items.push({ pr_line_id: null, description: it.description, uom: it.uom ?? 'unit', quantity: it.quantity, ...extra(it) });
          }
        }
      } else {
        const lines = await c.query('SELECT id, item_name, uom, quantity, oem, brand, model, sku FROM pr_line_items WHERE pr_id = $1 AND deleted_at IS NULL ORDER BY line_no', [b.pr_id]);
        items = lines.rows.length
          ? lines.rows.map((l) => ({ pr_line_id: l.id, description: l.item_name, uom: l.uom, quantity: String(l.quantity), ...extra({}, l) }))
          : [{ pr_line_id: null, description: b.title, uom: 'gói', quantity: '1' }];
      }
      for (const [i, it] of items.entries()) {
        await c.query(
          `INSERT INTO rfq_items (rfq_id, line_no, pr_line_id, description, uom, quantity, ${ITEM_EXTRA_KEYS.join(', ')}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [rfqId, i + 1, it.pr_line_id, it.description, it.uom, it.quantity, ...ITEM_EXTRA_KEYS.map((k) => it[k] ?? null)]);
      }
      for (const vid of new Set(b.vendor_ids ?? [])) {
        const v = await activeVendor(c, vid);
        // Mời kèm khi tạo chỉ dành cho NCC đủ điều kiện; mời ngoại lệ phải qua POST /:id/invitations kèm lý do.
        if ((await vendorEligibility(c, vid, categoryId)).eligible === false) {
          throw unprocessable('VENDOR_NOT_ELIGIBLE', `Vendor ${v.code} is not approved for this category; invite it separately with an exception reason`);
        }
        await c.query('INSERT INTO rfq_invitations (rfq_id, vendor_id, invited_by) VALUES ($1,$2,$3)', [rfqId, vid, p.id]);
      }
      await writeAudit(c, {
        ...auditCtx(req), action: 'rfq.created', entity: 'rfq', entityId: rfqId,
        after: { code, kind, pr_id: b.pr_id ?? null, department_id: deptId, evaluation_method: method, technical_weight: w.tw, commercial_weight: w.cw, items: items.length, vendors: b.vendor_ids?.length ?? 0 },
      });
      return rfqId;
    });
    const rfq = await loadRfq(db, p, id);
    return reply.status(201).send({ id: rfq.id, code: rfq.code, status: rfq.status, kind: rfq.kind, version: rfq.version });
  });

  /** Sửa thông tin RFx khi còn Nháp. Phương pháp đánh giá / trọng số khoá sau khi phát hành (không đổi sau khi đã thấy giá). */
  app.patch('/:id', {
    schema: {
      tags: ['rfq'], params: Type.Object({ id: Uuid }),
      body: Type.Object({
        version: Version, title: Type.Optional(Type.String({ minLength: 3, maxLength: 300 })), description: Type.Optional(Type.String({ maxLength: 5000 })),
        due_date: Type.Optional(NullableDate), clarification_deadline: Type.Optional(NullableDate), category_id: Type.Optional(NullableUuid),
        evaluation_method: Type.Optional(lit(EVALUATION_METHODS)), technical_weight: Type.Optional(Score), commercial_weight: Type.Optional(Score),
        is_confidential: Type.Optional(Type.Boolean()),
        benchmark_amount: Type.Optional(Type.Union([Type.Null(), Money])), benchmark_source: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 500 })])),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    const b = req.body;
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.version !== b.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: rfq.version });
      if (rfq.status !== 'DRAFT') throw conflict('RFQ_NOT_DRAFT', 'Only a draft RFx can be edited');
      const method = b.evaluation_method ?? rfq.evaluation_method;
      if (rfq.kind === 'RFI' && method === 'WEIGHTED') throw unprocessable('RFI_NO_EVALUATION', 'An RFI collects information and is not evaluated for award');
      const weightsTouched = b.evaluation_method !== undefined || b.technical_weight !== undefined || b.commercial_weight !== undefined;
      const w = weightsTouched
        ? resolveWeights(method, b.technical_weight ?? (method === rfq.evaluation_method ? String(rfq.technical_weight) : undefined), b.commercial_weight ?? (method === rfq.evaluation_method ? String(rfq.commercial_weight) : undefined))
        : { tw: String(rfq.technical_weight), cw: String(rfq.commercial_weight) };
      const due = b.due_date === undefined ? rfq.due_date : b.due_date;
      const clar = b.clarification_deadline === undefined ? rfq.clarification_deadline : b.clarification_deadline;
      const iso = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : (d as string | null));
      checkDeadlines(iso(clar), iso(due));
      if (b.category_id) {
        const cat = await c.query('SELECT 1 FROM categories WHERE id = $1', [b.category_id]);
        if (!cat.rowCount) throw badRequest('INVALID_CATEGORY', 'Category not found');
      }
      const next = {
        title: b.title ?? rfq.title, description: b.description ?? rfq.description, due_date: iso(due), clarification_deadline: iso(clar),
        category_id: b.category_id === undefined ? rfq.category_id : b.category_id, evaluation_method: method, technical_weight: w.tw, commercial_weight: w.cw,
        is_confidential: b.is_confidential ?? rfq.is_confidential,
        benchmark_amount: b.benchmark_amount === undefined ? (rfq.benchmark_amount === null ? null : String(rfq.benchmark_amount)) : nonZero(b.benchmark_amount),
        benchmark_source: b.benchmark_source === undefined ? rfq.benchmark_source : b.benchmark_source,
      };
      await c.query(
        `UPDATE rfqs SET title = $2, description = $3, due_date = $4, clarification_deadline = $5, category_id = $6, evaluation_method = $7,
                technical_weight = $8::numeric, commercial_weight = $9::numeric, is_confidential = $10, benchmark_amount = $11::numeric, benchmark_source = $12,
                version = version + 1, updated_at = now() WHERE id = $1`,
        [rfq.id, next.title, next.description, next.due_date, next.clarification_deadline, next.category_id, next.evaluation_method, next.technical_weight, next.commercial_weight, next.is_confidential,
          next.benchmark_amount, next.benchmark_source]);
      await writeAudit(c, {
        ...auditCtx(req), action: 'rfq.updated', entity: 'rfq', entityId: rfq.id,
        before: { title: rfq.title, due_date: iso(rfq.due_date), clarification_deadline: iso(rfq.clarification_deadline), evaluation_method: rfq.evaluation_method, technical_weight: rfq.technical_weight, commercial_weight: rfq.commercial_weight, is_confidential: rfq.is_confidential, benchmark_amount: rfq.benchmark_amount, benchmark_source: rfq.benchmark_source },
        after: next,
      });
      return { id: rfq.id, version: rfq.version + 1 };
    });
  });

  /** Liên kết RFx độc lập với PR sau (REQ-MN-015). Chỉ một lần; PR phải xem được và còn mở. */
  app.post('/:id/link-pr', {
    schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }), body: Type.Object({ pr_id: Uuid, version: Version }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.version !== req.body.version) throw conflict('VERSION_CONFLICT', 'The record was modified by someone else. Reload and try again.', { currentVersion: rfq.version });
      if (rfq.pr_id) throw conflict('RFQ_ALREADY_LINKED', 'This RFx is already linked to a PR');
      if (rfq.status === 'CANCELLED') throw conflict('RFQ_FINAL', 'A cancelled RFx cannot be linked');
      const pr = await openPr(c, p, req.body.pr_id);
      await c.query(`UPDATE rfqs SET pr_id = $2, pr_linked_at = now(), category_id = COALESCE(category_id, $3), version = version + 1, updated_at = now() WHERE id = $1`,
        [rfq.id, pr.id, pr.category_id]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.pr_linked', entity: 'rfq', entityId: rfq.id, before: { pr_id: null }, after: { pr_id: pr.id } });
      return { id: rfq.id, pr_id: pr.id, version: rfq.version + 1 };
    });
  });

  app.post('/:id/invitations', {
    schema: {
      tags: ['rfq'], params: Type.Object({ id: Uuid }),
      body: Type.Object({ vendor_id: Uuid, exception_reason: Type.Optional(Type.String({ maxLength: 2000 })) }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    await withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (!['DRAFT', 'ISSUED'].includes(rfq.status)) throw conflict('RFQ_NOT_OPEN', 'Vendors can only be invited while the RFQ is draft or issued');
      const v = await activeVendor(c, req.body.vendor_id);
      const dup = await c.query('SELECT 1 FROM rfq_invitations WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, req.body.vendor_id]);
      if (dup.rowCount) throw conflict('ALREADY_INVITED', 'Vendor is already invited');
      // REQ-MN-018: chỉ mời NCC được duyệt ngành hàng của RFx; ngoại lệ phải ghi lý do (≥ 10 ký tự), được đánh dấu và audit.
      const el = await vendorEligibility(c, req.body.vendor_id, rfq.category_id);
      const reason = (req.body.exception_reason ?? '').trim();
      const isException = el.eligible === false;
      if (isException && reason.length < 10) {
        throw unprocessable('VENDOR_NOT_ELIGIBLE', `Vendor ${v.code} is not approved for this category. Give an exception reason (at least 10 characters) to invite it anyway`);
      }
      await c.query('INSERT INTO rfq_invitations (rfq_id, vendor_id, invited_by, is_exception, exception_reason) VALUES ($1,$2,$3,$4,$5)',
        [rfq.id, req.body.vendor_id, p.id, isException, isException ? reason : null]);
      await writeAudit(c, {
        ...auditCtx(req), action: isException ? 'rfq.vendor_invited_exception' : 'rfq.vendor_invited', entity: 'rfq', entityId: rfq.id,
        after: { vendor_id: req.body.vendor_id, eligible: el.eligible, exception_reason: isException ? reason : null },
      });
    });
    return reply.status(201).send({ ok: true });
  });

  app.post('/:id/issue', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.status !== 'DRAFT') throw conflict('RFQ_NOT_DRAFT', 'Only a draft RFQ can be issued');
      const n = await c.query('SELECT count(*)::int AS n FROM rfq_invitations WHERE rfq_id = $1', [rfq.id]);
      if (n.rows[0].n < 1) throw unprocessable('NO_VENDOR_INVITED', 'Invite at least one vendor before issuing');
      await c.query(`UPDATE rfqs SET status = 'ISSUED', issued_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [rfq.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.issued', entity: 'rfq', entityId: rfq.id, before: { status: 'DRAFT' }, after: { status: 'ISSUED' } });
      return { id: rfq.id, status: 'ISSUED' };
    });
  });

  /** Báo giá ban đầu (phiên bản 1, INITIAL) của một NCC. */
  app.post('/:id/quotes', {
    schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }), body: Type.Object({ vendor_id: Uuid, ...QuoteFields }) },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    const b = req.body;
    await withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      await recordInitialQuote(c, rfq, b.vendor_id, b, p.id, auditCtx(req));
    });
    return reply.status(201).send(await comparison(db, req.params.id));
  });

  /**
   * Phiên bản báo giá mới (REQ-MN-019): REVISED khi RFx đang phát hành, NEGOTIATED sau khi đóng (trước khi chọn NCC).
   * Phiên bản cũ giữ nguyên (không sửa), chỉ bỏ cờ hiện hành.
   */
  app.post('/:id/quotes/:quoteId/revisions', {
    schema: {
      tags: ['rfq'], params: Type.Object({ id: Uuid, quoteId: Uuid }),
      body: Type.Object({ kind: lit(['REVISED', 'NEGOTIATED'] as const), ...QuoteFields }),
    },
  }, async (req, reply) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    const b = req.body;
    await withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      await recordRevision(c, rfq, req.params.quoteId, b.kind, b, p.id, auditCtx(req));
    });
    return reply.status(201).send(await comparison(db, req.params.id));
  });

  /** Lịch sử phiên bản báo giá của mọi NCC trên RFx. */
  app.get('/:id/quotes/history', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const rfq = await loadRfq(db, p, req.params.id);
    const r = await db.query(
      `SELECT q.id, q.vendor_id, v.code AS vendor_code, v.name AS vendor_name, q.revision, q.revision_kind, q.is_current, q.supersedes_id,
              q.amount_before_vat, q.vat_rate, q.total_amount, q.other_costs, q.quote_ref, q.quote_date, q.recorded_at, u.full_name AS recorded_by_name
         FROM rfq_quotes q JOIN vendors v ON v.id = q.vendor_id JOIN users u ON u.id = q.recorded_by
        WHERE q.rfq_id = $1 ORDER BY v.code, q.revision`, [rfq.id]);
    return { items: r.rows };
  });

  /** Điểm kỹ thuật theo NCC (REQ-MN-021). Chỉ khi RFx đang phát hành / đã đóng và NCC đã có báo giá. */
  app.put('/:id/evaluations/:vendorId', {
    schema: {
      tags: ['rfq'], params: Type.Object({ id: Uuid, vendorId: Uuid }),
      body: Type.Object({ technical_score: Score, note: Type.Optional(Type.String({ maxLength: 2000 })) }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.evaluation_method !== 'WEIGHTED') throw unprocessable('NOT_WEIGHTED', 'Technical scores apply only to weighted evaluation');
      if (!['ISSUED', 'CLOSED'].includes(rfq.status)) throw conflict('RFQ_NOT_OPEN', 'Scores can only be entered while the RFx is issued or closed');
      const q = await c.query('SELECT 1 FROM rfq_quotes WHERE rfq_id = $1 AND vendor_id = $2 AND is_current', [rfq.id, req.params.vendorId]);
      if (!q.rowCount) throw unprocessable('NO_QUOTE_FOR_VENDOR', 'The vendor has no quote on this RFx');
      const before = (await c.query('SELECT technical_score, note FROM rfq_evaluations WHERE rfq_id = $1 AND vendor_id = $2', [rfq.id, req.params.vendorId])).rows[0] ?? null;
      await c.query(
        `INSERT INTO rfq_evaluations (rfq_id, vendor_id, technical_score, note, scored_by) VALUES ($1,$2,$3::numeric,$4,$5)
         ON CONFLICT (rfq_id, vendor_id) DO UPDATE SET technical_score = EXCLUDED.technical_score, note = EXCLUDED.note, scored_by = EXCLUDED.scored_by, scored_at = now()`,
        [rfq.id, req.params.vendorId, req.body.technical_score, req.body.note ?? null, p.id]);
      await writeAudit(c, {
        ...auditCtx(req), action: 'rfq.evaluation_scored', entity: 'rfq', entityId: rfq.id,
        before, after: { vendor_id: req.params.vendorId, technical_score: req.body.technical_score, note: req.body.note ?? null },
      });
      return (await comparison(c, rfq.id)).evaluation;
    });
  });

  app.get('/:id/comparison', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const rfq = await loadRfq(db, p, req.params.id);
    return comparison(db, rfq.id);
  });

  app.get('/:id/savings', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const rfq = await loadRfq(db, p, req.params.id);
    if (rfq.status !== 'AWARDED') throw conflict('RFQ_NOT_AWARDED', 'Savings are computed after a vendor is awarded');
    return rfqSavings(db, rfq);
  });

  app.post('/:id/close', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.status !== 'ISSUED') throw conflict('RFQ_NOT_ISSUED', 'Only an issued RFQ can be closed');
      if (rfq.kind !== 'RFI') {
        const n = await c.query('SELECT count(*)::int AS n FROM rfq_quotes WHERE rfq_id = $1 AND is_current', [rfq.id]);
        if (n.rows[0].n < 1) throw unprocessable('NO_QUOTES', 'Record at least one quote before closing');
      }
      await c.query(`UPDATE rfqs SET status = 'CLOSED', closed_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [rfq.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.closed', entity: 'rfq', entityId: rfq.id, before: { status: 'ISSUED' }, after: { status: 'CLOSED' } });
      return { id: rfq.id, status: 'CLOSED' };
    });
  });

  /**
   * Chọn NCC trúng. Maker-Checker: người tạo RFQ không được tự chọn. RFI không chọn NCC.
   * WEIGHTED: phải chấm đủ điểm kỹ thuật. Cần lý do nếu không phải NCC được đề xuất (giá / điểm tổng tốt nhất) hoặc có dưới 3 báo giá.
   */
  app.post('/:id/award', {
    schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }), body: Type.Object({ vendor_id: Uuid, reason: Type.Optional(Type.String({ maxLength: 2000 })) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.award');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (rfq.kind === 'RFI') throw unprocessable('RFI_NO_AWARD', 'An RFI is for information only and cannot be awarded');
      if (rfq.status !== 'CLOSED') throw conflict('RFQ_NOT_CLOSED', 'Close the RFQ before awarding');
      if (rfq.created_by === p.id) throw forbidden('Maker-checker: the creator of an RFQ cannot award it', 'SOD_VIOLATION');
      await activeVendor(c, req.body.vendor_id);
      const cmp = await comparison(c, rfq.id);
      if (!cmp.quotes.some((q) => q.vendor_id === req.body.vendor_id)) throw unprocessable('NO_QUOTE_FOR_VENDOR', 'The selected vendor has no quote');
      if (!cmp.evaluation.complete) throw unprocessable('EVALUATION_INCOMPLETE', 'Enter technical scores for every quoted vendor before awarding');
      const recommended = cmp.recommended_vendor_id ?? cmp.lowest_vendor_id;
      const needReason = req.body.vendor_id !== recommended || cmp.fewer_than_three;
      if (needReason && (req.body.reason ?? '').trim().length < 10) {
        throw unprocessable('AWARD_REASON_REQUIRED', 'A reason (at least 10 characters) is required when the winner is not the recommended vendor or fewer than 3 quotes were received');
      }
      await c.query(`UPDATE rfqs SET status = 'AWARDED', awarded_vendor_id = $2, award_reason = $3, awarded_by = $4, awarded_at = now(), version = version + 1, updated_at = now() WHERE id = $1`,
        [rfq.id, req.body.vendor_id, req.body.reason ?? null, p.id]);
      await writeAudit(c, {
        ...auditCtx(req), action: 'rfq.awarded', entity: 'rfq', entityId: rfq.id, before: { status: 'CLOSED' },
        after: { status: 'AWARDED', vendor_id: req.body.vendor_id, reason: req.body.reason ?? null, lowest: cmp.lowest_vendor_id, recommended, method: cmp.evaluation.method },
      });
      return { id: rfq.id, status: 'AWARDED', awarded_vendor_id: req.body.vendor_id };
    });
  });

  /** Dữ liệu điền sẵn để lập TTMS từ RFQ đã chọn NCC (dùng với POST /ttms). RFx độc lập phải liên kết PR trước. */
  app.get('/:id/ttms-draft', { schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.read');
    const rfq = await loadRfq(db, p, req.params.id);
    if (rfq.status !== 'AWARDED') throw conflict('RFQ_NOT_AWARDED', 'Award a vendor before creating a TTMS draft');
    if (!rfq.pr_id) throw conflict('RFQ_NO_PR', 'Link this RFx to a PR before creating a TTMS draft');
    const q = await db.query('SELECT id, vat_rate, amount_before_vat FROM rfq_quotes WHERE rfq_id = $1 AND vendor_id = $2 AND is_current', [rfq.id, rfq.awarded_vendor_id]);
    const lines = await db.query(
      `SELECT i.pr_line_id, i.quantity, ql.unit_price, ql.amount FROM rfq_items i JOIN rfq_quote_lines ql ON ql.rfq_item_id = i.id AND ql.quote_id = $1 WHERE i.rfq_id = $2 ORDER BY i.line_no`,
      [q.rows[0].id, rfq.id]);
    const vat = String(q.rows[0].vat_rate);
    return {
      title: `TTMS ${rfq.pr_title ?? rfq.title}`,
      source_rfq: rfq.code,
      lines: lines.rows.map((l) => l.pr_line_id
        ? { pr_line_id: l.pr_line_id, vendor_id: rfq.awarded_vendor_id, quantity: String(l.quantity), unit_price: String(l.unit_price), vat_rate: vat }
        : { pr_id: rfq.pr_id, vendor_id: rfq.awarded_vendor_id, quantity: '1', unit_price: String(l.amount), vat_rate: vat }),
    };
  });

  app.post('/:id/cancel', {
    schema: { tags: ['rfq'], params: Type.Object({ id: Uuid }), body: Type.Object({ reason: Type.String({ minLength: 5, maxLength: 1000 }) }) },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'rfq.manage');
    return withTx(db, async (c) => {
      const rfq = await loadRfq(c, p, req.params.id, true);
      if (['AWARDED', 'CANCELLED'].includes(rfq.status)) throw conflict('RFQ_FINAL', 'An awarded or cancelled RFQ cannot be cancelled');
      await c.query(`UPDATE rfqs SET status = 'CANCELLED', cancel_reason = $2, version = version + 1, updated_at = now() WHERE id = $1`, [rfq.id, req.body.reason]);
      await writeAudit(c, { ...auditCtx(req), action: 'rfq.cancelled', entity: 'rfq', entityId: rfq.id, before: { status: rfq.status }, after: { status: 'CANCELLED', reason: req.body.reason } });
      return { id: rfq.id, status: 'CANCELLED' };
    });
  });
};

export default routes;
