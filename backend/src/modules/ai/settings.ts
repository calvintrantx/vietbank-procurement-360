/**
 * Cấu hình AI (Admin Console): bật/tắt, tính năng, module, vai trò, quota, ngân sách, provider (Maker-Checker), mẫu prompt.
 */
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../../core/errors.js';
import { can, requirePerm, type Principal } from '../../core/rbac/policy.js';
import type { DbClient } from '../../db/pool.js';
import type { AuditCtx } from '../pr/service.js';
import { PROVIDER_KINDS, type ProviderConfig, type ProviderKind } from './providers.js';
import { classRank, DATA_CLASSES, type DataClass } from './text.js';

/** Tính năng AI theo Phase. Chỉ bật được tính năng đã lập trình (implemented); phần còn lại hiển thị "chưa phát triển". */
export const FEATURES = {
  USER_GUIDE: { phase: 1, implemented: true, vi: 'Hướng dẫn sử dụng, FAQ, Knowledge Base, điều hướng, giải thích chỉ số', en: 'User guide, FAQ, knowledge base, navigation, metric explanations' },
  DATA_QUERY: { phase: 2, implemented: true, vi: 'Tra cứu dữ liệu bằng ngôn ngữ tự nhiên (chỉ đọc, qua Reporting Engine)', en: 'Natural-language read-only data query (via the reporting engine)' },
  REPORT_BUILDER: { phase: 2, implemented: false, vi: 'AI tạo báo cáo / dashboard', en: 'AI report / dashboard builder' },
  PROCUREMENT_ASSIST: { phase: 3, implemented: false, vi: 'Trợ lý nghiệp vụ mua sắm (PR/TTNS, báo giá, TCO)', en: 'Procurement assistant (PR, quotations, TCO)' },
  CONTRACT_ASSIST: { phase: 3, implemented: false, vi: 'Trợ lý hợp đồng & thanh toán', en: 'Contract & payment assistant' },
  DOCUMENT_ANALYSIS: { phase: 3, implemented: false, vi: 'Phân tích tài liệu đính kèm theo quyền', en: 'Permission-aware document analysis' },
  MANAGEMENT_COPILOT: { phase: 3, implemented: false, vi: 'Copilot quản lý (tiến độ, workload, KPI/SLA)', en: 'Management copilot (progress, workload, KPI/SLA)' },
  DRAFT_ACTIONS: { phase: 4, implemented: true, vi: 'Level 2: AI đề xuất bản nháp (PR nháp); chỉ tạo khi người dùng bấm Xác nhận', en: 'Level 2: AI proposes drafts (draft PR); created only when the user confirms' },
  M365_COPILOT: { phase: 4, implemented: true, vi: 'Microsoft 365 Copilot / Teams: tra cứu chỉ đọc PR, công việc của tôi, Knowledge Base qua API plugin (SSO Entra, theo quyền người dùng; không trả số tiền, không trả hồ sơ mật)', en: 'Microsoft 365 Copilot / Teams: read-only lookup of PRs, my tasks and the knowledge base via the API plugin (Entra SSO, per-user permissions; no amounts, no confidential records)' },
  CONFIRMED_ACTIONS: { phase: 4, implemented: true, vi: 'Level 3: AI đề xuất thao tác (tạo công việc cho chính mình, bình luận công việc); chỉ chạy khi người dùng bấm Xác nhận', en: 'Level 3: AI proposes actions (create a task for yourself, comment on a task); run only when the user confirms' },
} as const;
export type Feature = keyof typeof FEATURES;
export const FEATURE_CODES = Object.keys(FEATURES) as Feature[];

/** Module của ứng dụng (dùng cho ngữ cảnh và giới hạn AI theo module). */
export const AI_MODULES = ['general', 'dashboard', 'pr', 'plan', 'rfq', 'ttms', 'contract', 'payment', 'task', 'analytics', 'kpi', 'vendor', 'assignment', 'package', 'notification', 'user', 'ai'] as const;

export interface Quotas {
  user_daily_requests: number;
  user_per_minute: number;
  user_daily_tokens: number;
  max_input_chars: number;
  history_messages: number;
  max_tool_rounds: number;
  budget_currency: string;
  daily_budget: string | null;
  monthly_budget: string | null;
  budget_alert_pct: number;
}
export const DEFAULT_QUOTAS: Quotas = {
  user_daily_requests: 100, user_per_minute: 10, user_daily_tokens: 200000, max_input_chars: 4000,
  history_messages: 10, max_tool_rounds: 4, budget_currency: 'USD', daily_budget: null, monthly_budget: null, budget_alert_pct: 80,
};

export interface AiSettings {
  enabled: boolean;
  active_provider_id: string | null;
  fallback_provider_id: string | null;
  features: Record<Feature, boolean>;
  allowed_modules: string[];
  allowed_roles: string[];
  quotas: Quotas;
  retention_days: number;
  version: number;
  updated_at: string;
}

export async function getSettings(c: DbClient): Promise<AiSettings> {
  const r = await c.query('SELECT * FROM ai_settings WHERE id = 1');
  const row = r.rows[0] ?? { enabled: false, features: {}, quotas: {}, allowed_modules: [], allowed_roles: [], retention_days: 180, version: 1 };
  const features = Object.fromEntries(FEATURE_CODES.map((f) => [f, FEATURES[f].implemented && row.features?.[f] === true])) as Record<Feature, boolean>;
  return {
    enabled: !!row.enabled, active_provider_id: row.active_provider_id ?? null, fallback_provider_id: row.fallback_provider_id ?? null,
    features, allowed_modules: row.allowed_modules ?? [], allowed_roles: row.allowed_roles ?? [],
    quotas: { ...DEFAULT_QUOTAS, ...(row.quotas ?? {}) }, retention_days: row.retention_days, version: row.version, updated_at: row.updated_at,
  };
}

const MONEY_RE = /^[0-9]{1,12}(\.[0-9]{1,6})?$/;

export async function updateSettings(c: DbClient, p: Principal, input: Partial<Omit<AiSettings, 'version' | 'updated_at' | 'quotas'>> & { quotas?: Partial<Quotas>; version: number }, ctx: AuditCtx) {
  requirePerm(p, 'ai.admin');
  const cur = await c.query('SELECT * FROM ai_settings WHERE id = 1 FOR UPDATE');
  if (cur.rows[0].version !== input.version) throw conflict('VERSION_CONFLICT', 'Settings were changed by someone else');
  const before = await getSettings(c);
  if (input.features) {
    for (const [f, on] of Object.entries(input.features)) {
      if (!(f in FEATURES)) throw badRequest('UNKNOWN_FEATURE', `Unknown AI feature ${f}`);
      if (on && !FEATURES[f as Feature].implemented) throw unprocessable('FEATURE_NOT_IMPLEMENTED', `AI feature ${f} is not implemented yet`);
    }
  }
  for (const m of input.allowed_modules ?? []) if (!(AI_MODULES as readonly string[]).includes(m)) throw badRequest('UNKNOWN_MODULE', `Unknown module ${m}`);
  if (input.allowed_roles?.length) {
    const r = await c.query('SELECT code FROM roles WHERE code = ANY($1)', [input.allowed_roles]);
    if (r.rowCount !== new Set(input.allowed_roles).size) throw badRequest('UNKNOWN_ROLE', 'Unknown role in allowed_roles');
  }
  for (const key of ['active_provider_id', 'fallback_provider_id'] as const) {
    const id = input[key];
    if (id) {
      const pr = await c.query(`SELECT status FROM ai_providers WHERE id = $1 AND deleted_at IS NULL`, [id]);
      if (!pr.rowCount) throw badRequest('UNKNOWN_PROVIDER', 'Provider does not exist');
      if (pr.rows[0].status !== 'APPROVED') throw unprocessable('PROVIDER_NOT_APPROVED', 'Only an approved provider can be selected');
    }
  }
  const activeId = input.active_provider_id !== undefined ? input.active_provider_id : before.active_provider_id;
  const fallbackId = input.fallback_provider_id !== undefined ? input.fallback_provider_id : before.fallback_provider_id;
  if (activeId && fallbackId && activeId === fallbackId) throw badRequest('SAME_PROVIDER', 'Fallback provider must differ from the active provider');
  const quotas = { ...before.quotas, ...(input.quotas ?? {}) };
  const ints: (keyof Quotas)[] = ['user_daily_requests', 'user_per_minute', 'user_daily_tokens', 'max_input_chars', 'history_messages', 'max_tool_rounds', 'budget_alert_pct'];
  for (const k of ints) {
    const v = quotas[k] as number;
    if (!Number.isInteger(v) || v < 0 || v > 100_000_000) throw badRequest('INVALID_QUOTA', `Invalid quota ${k}`);
  }
  if (quotas.max_input_chars < 100 || quotas.max_input_chars > 20000) throw badRequest('INVALID_QUOTA', 'max_input_chars must be 100-20000');
  if (quotas.max_tool_rounds < 1 || quotas.max_tool_rounds > 8) throw badRequest('INVALID_QUOTA', 'max_tool_rounds must be 1-8');
  if (quotas.history_messages > 40) throw badRequest('INVALID_QUOTA', 'history_messages must be at most 40');
  if (quotas.budget_alert_pct > 100) throw badRequest('INVALID_QUOTA', 'budget_alert_pct must be at most 100');
  if (!/^[A-Z]{3}$/.test(quotas.budget_currency)) throw badRequest('INVALID_QUOTA', 'budget_currency must be an ISO code');
  for (const k of ['daily_budget', 'monthly_budget'] as const) {
    if (quotas[k] !== null && !MONEY_RE.test(String(quotas[k]))) throw badRequest('INVALID_QUOTA', `Invalid ${k}`);
  }
  const features = { ...before.features, ...(input.features ?? {}) };
  const r = await c.query(
    `UPDATE ai_settings SET enabled = $1, active_provider_id = $2, fallback_provider_id = $3, features = $4::jsonb, allowed_modules = $5, allowed_roles = $6,
            quotas = $7::jsonb, retention_days = $8, version = version + 1, updated_by = $9, updated_at = now() WHERE id = 1 RETURNING version`,
    [input.enabled ?? before.enabled, activeId, fallbackId, JSON.stringify(features), input.allowed_modules ?? before.allowed_modules,
     input.allowed_roles ?? before.allowed_roles, JSON.stringify(quotas), input.retention_days ?? before.retention_days, p.id]);
  const after = await getSettings(c);
  await writeAudit(c, { ...ctx, action: 'ai.settings.update', entity: 'ai_settings', entityId: null, before, after });
  return { ...after, version: r.rows[0].version };
}

// ---------------- Provider ----------------
export interface ProviderInput {
  code: string; name: string; kind: ProviderKind; hosting: 'external' | 'private_cloud' | 'on_premise';
  endpoint: string; model: string; api_version?: string | null; api_key_env?: string | null; max_data_class: DataClass;
  no_training_confirmed?: boolean; security_approval_ref?: string | null;
  price_input_per_1k?: string | null; price_output_per_1k?: string | null; price_currency?: string;
  timeout_ms?: number; max_output_tokens?: number;
}

const PROVIDER_COLS = `id, code, name, kind, hosting, endpoint, model, api_version, api_key_env, max_data_class, no_training_confirmed, security_approval_ref,
  price_input_per_1k, price_output_per_1k, price_currency, timeout_ms, max_output_tokens, status, submitted_by, submitted_at, decided_by, decided_at,
  decision_note, version, created_by, created_at, updated_at`;

/** Không trả giá trị key; chỉ cho biết biến môi trường đã có giá trị hay chưa. */
export const providerView = (row: Record<string, any>) => ({ ...row, api_key_present: !!(row.api_key_env && process.env[row.api_key_env]?.trim()) });

export async function listProviders(c: DbClient) {
  const r = await c.query(`SELECT ${PROVIDER_COLS} FROM ai_providers WHERE deleted_at IS NULL ORDER BY created_at`);
  return r.rows.map(providerView);
}

async function loadProvider(c: DbClient, id: string, forUpdate = false) {
  const r = await c.query(`SELECT ${PROVIDER_COLS} FROM ai_providers WHERE id = $1 AND deleted_at IS NULL ${forUpdate ? 'FOR UPDATE' : ''}`, [id]);
  if (!r.rowCount) throw notFound('AI provider');
  return r.rows[0];
}

function validateProvider(v: ProviderInput) {
  if (!PROVIDER_KINDS.includes(v.kind)) throw badRequest('UNKNOWN_PROVIDER_KIND', 'Unknown provider kind');
  let url: URL;
  try { url = new URL(v.endpoint); } catch { throw badRequest('INVALID_ENDPOINT', 'Endpoint must be a valid URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw badRequest('INVALID_ENDPOINT', 'Endpoint must be http(s)');
  if (url.username || url.password) throw badRequest('INVALID_ENDPOINT', 'Do not put credentials in the endpoint URL');
  if (v.hosting === 'external' && url.protocol !== 'https:') throw badRequest('TLS_REQUIRED', 'External providers must use https');
  if (v.api_key_env && !/^AI_[A-Z0-9_]{2,60}$/.test(v.api_key_env)) throw badRequest('INVALID_KEY_ENV', 'API key variable name must match AI_[A-Z0-9_]');
  if (!DATA_CLASSES.includes(v.max_data_class)) throw badRequest('INVALID_DATA_CLASS', 'Unknown data class');
  if (v.hosting === 'external' && v.max_data_class === 'RESTRICTED') throw unprocessable('RESTRICTED_EXTERNAL', 'RESTRICTED data can never be sent to an external provider');
  for (const k of ['price_input_per_1k', 'price_output_per_1k'] as const) {
    if (v[k] !== undefined && v[k] !== null && !MONEY_RE.test(String(v[k]))) throw badRequest('INVALID_PRICE', `Invalid ${k}`);
  }
}

export async function createProvider(c: DbClient, p: Principal, v: ProviderInput, ctx: AuditCtx) {
  requirePerm(p, 'ai.admin');
  validateProvider(v);
  const r = await c.query(
    `INSERT INTO ai_providers (code, name, kind, hosting, endpoint, model, api_version, api_key_env, max_data_class, no_training_confirmed, security_approval_ref,
       price_input_per_1k, price_output_per_1k, price_currency, timeout_ms, max_output_tokens, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING ${PROVIDER_COLS}`,
    [v.code, v.name, v.kind, v.hosting, v.endpoint, v.model, v.api_version ?? null, v.api_key_env ?? null, v.max_data_class, v.no_training_confirmed ?? false,
     v.security_approval_ref ?? null, v.price_input_per_1k ?? null, v.price_output_per_1k ?? null, v.price_currency ?? 'USD', v.timeout_ms ?? 30000,
     v.max_output_tokens ?? 1500, p.id]);
  await writeAudit(c, { ...ctx, action: 'ai.provider.create', entity: 'ai_provider', entityId: r.rows[0].id, after: r.rows[0] });
  return providerView(r.rows[0]);
}

/** Sửa provider: mọi thay đổi đưa provider về DRAFT và phải duyệt lại (gỡ khỏi active/fallback nếu đang dùng). */
export async function updateProvider(c: DbClient, p: Principal, id: string, v: Partial<ProviderInput> & { version: number }, ctx: AuditCtx) {
  requirePerm(p, 'ai.admin');
  const before = await loadProvider(c, id, true);
  if (before.version !== v.version) throw conflict('VERSION_CONFLICT', 'Provider was changed by someone else');
  const merged = { ...before, ...v } as ProviderInput;
  validateProvider(merged);
  const r = await c.query(
    `UPDATE ai_providers SET name=$2, kind=$3, hosting=$4, endpoint=$5, model=$6, api_version=$7, api_key_env=$8, max_data_class=$9, no_training_confirmed=$10,
       security_approval_ref=$11, price_input_per_1k=$12, price_output_per_1k=$13, price_currency=$14, timeout_ms=$15, max_output_tokens=$16,
       status='DRAFT', submitted_by=NULL, submitted_at=NULL, decided_by=NULL, decided_at=NULL, decision_note=NULL, version=version+1, updated_at=now()
     WHERE id=$1 RETURNING ${PROVIDER_COLS}`,
    [id, merged.name, merged.kind, merged.hosting, merged.endpoint, merged.model, merged.api_version ?? null, merged.api_key_env ?? null, merged.max_data_class,
     merged.no_training_confirmed ?? false, merged.security_approval_ref ?? null, merged.price_input_per_1k ?? null, merged.price_output_per_1k ?? null,
     merged.price_currency ?? 'USD', merged.timeout_ms ?? 30000, merged.max_output_tokens ?? 1500]);
  await c.query(`UPDATE ai_settings SET active_provider_id = CASE WHEN active_provider_id = $1 THEN NULL ELSE active_provider_id END,
                   fallback_provider_id = CASE WHEN fallback_provider_id = $1 THEN NULL ELSE fallback_provider_id END, version = version + 1, updated_at = now()
                  WHERE id = 1 AND (active_provider_id = $1 OR fallback_provider_id = $1)`, [id]);
  await writeAudit(c, { ...ctx, action: 'ai.provider.update', entity: 'ai_provider', entityId: id, before, after: r.rows[0] });
  return providerView(r.rows[0]);
}

/** Gửi duyệt: provider ngoài cần xác nhận không dùng dữ liệu để huấn luyện và số văn bản phê duyệt bảo mật của Vietbank. */
export async function submitProvider(c: DbClient, p: Principal, id: string, version: number, ctx: AuditCtx) {
  requirePerm(p, 'ai.admin');
  const pr = await loadProvider(c, id, true);
  if (pr.version !== version) throw conflict('VERSION_CONFLICT', 'Provider was changed by someone else');
  if (!['DRAFT', 'REJECTED'].includes(pr.status)) throw unprocessable('INVALID_STATE', 'Only a draft or rejected provider can be submitted');
  const needsApprovalRef = pr.hosting === 'external' || classRank(pr.max_data_class) > classRank('PUBLIC');
  if (needsApprovalRef && !pr.security_approval_ref?.trim()) throw unprocessable('SECURITY_APPROVAL_REQUIRED', 'Enter the Vietbank security approval reference');
  if (pr.hosting === 'external' && !pr.no_training_confirmed) throw unprocessable('NO_TRAINING_REQUIRED', 'Confirm the contract forbids training on Vietbank data');
  const r = await c.query(`UPDATE ai_providers SET status='PENDING_APPROVAL', submitted_by=$2, submitted_at=now(), version=version+1, updated_at=now() WHERE id=$1 RETURNING ${PROVIDER_COLS}`, [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'ai.provider.submit', entity: 'ai_provider', entityId: id, before: { status: pr.status }, after: { status: 'PENDING_APPROVAL' } });
  return providerView(r.rows[0]);
}

/** Duyệt / từ chối (Checker): cần master.approve_config, khác người gửi duyệt và người tạo. */
export async function decideProvider(c: DbClient, p: Principal, id: string, b: { decision: 'approve' | 'reject'; note?: string; version: number }, ctx: AuditCtx) {
  if (!can(p, 'master.approve_config')) throw forbidden('Missing permission master.approve_config');
  const pr = await loadProvider(c, id, true);
  if (pr.version !== b.version) throw conflict('VERSION_CONFLICT', 'Provider was changed by someone else');
  if (pr.status !== 'PENDING_APPROVAL') throw unprocessable('INVALID_STATE', 'Provider is not pending approval');
  if (pr.submitted_by === p.id || pr.created_by === p.id) throw forbidden('The maker cannot approve their own provider configuration', 'MAKER_CHECKER');
  if (b.decision === 'reject' && (b.note ?? '').trim().length < 3) throw badRequest('COMMENT_REQUIRED', 'A reason is required');
  const status = b.decision === 'approve' ? 'APPROVED' : 'REJECTED';
  const r = await c.query(`UPDATE ai_providers SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4, version=version+1, updated_at=now() WHERE id=$1 RETURNING ${PROVIDER_COLS}`,
    [id, status, p.id, b.note ?? null]);
  await writeAudit(c, { ...ctx, action: `ai.provider.${b.decision}`, entity: 'ai_provider', entityId: id, before: { status: pr.status }, after: { status, note: b.note ?? null } });
  return providerView(r.rows[0]);
}

export async function disableProvider(c: DbClient, p: Principal, id: string, version: number, ctx: AuditCtx) {
  requirePerm(p, 'ai.admin');
  const pr = await loadProvider(c, id, true);
  if (pr.version !== version) throw conflict('VERSION_CONFLICT', 'Provider was changed by someone else');
  const r = await c.query(`UPDATE ai_providers SET status='DISABLED', version=version+1, updated_at=now() WHERE id=$1 RETURNING ${PROVIDER_COLS}`, [id]);
  await c.query(`UPDATE ai_settings SET active_provider_id = CASE WHEN active_provider_id = $1 THEN NULL ELSE active_provider_id END,
                   fallback_provider_id = CASE WHEN fallback_provider_id = $1 THEN NULL ELSE fallback_provider_id END, version = version + 1, updated_at = now()
                  WHERE id = 1 AND (active_provider_id = $1 OR fallback_provider_id = $1)`, [id]);
  await writeAudit(c, { ...ctx, action: 'ai.provider.disable', entity: 'ai_provider', entityId: id, before: { status: pr.status }, after: { status: 'DISABLED' } });
  return providerView(r.rows[0]);
}

export interface RuntimeProvider extends ProviderConfig {
  id: string; code: string; hosting: string; max_data_class: DataClass; max_output_tokens: number;
  price_input_per_1k: string | null; price_output_per_1k: string | null; price_currency: string;
}

/** Provider dùng lúc chạy: chỉ provider APPROVED. */
export async function runtimeProvider(c: DbClient, id: string | null): Promise<RuntimeProvider | null> {
  if (!id) return null;
  const r = await c.query(`SELECT ${PROVIDER_COLS} FROM ai_providers WHERE id = $1 AND deleted_at IS NULL AND status = 'APPROVED'`, [id]);
  return (r.rows[0] as RuntimeProvider) ?? null;
}

/** Chi phí = token / 1000 x đơn giá do Admin nhập theo hợp đồng. Không có đơn giá thì trả null (không tự ước tính). */
export function computeCost(pr: Pick<RuntimeProvider, 'price_input_per_1k' | 'price_output_per_1k'>, input: number, output: number): string | null {
  if (pr.price_input_per_1k === null || pr.price_output_per_1k === null) return null;
  // numeric(18,6): tính bằng số nguyên micro-đơn vị để không sai số dấu phẩy động
  const micro = (s: string) => { const [i, f = ''] = String(s).split('.'); return BigInt(i) * 1_000_000n + BigInt((f + '000000').slice(0, 6)); };
  const total = (micro(pr.price_input_per_1k) * BigInt(input) + micro(pr.price_output_per_1k) * BigInt(output)) / 1000n; // micro-đơn vị
  const neg = total < 0n; const abs = neg ? -total : total;
  return `${neg ? '-' : ''}${abs / 1_000_000n}.${(abs % 1_000_000n).toString().padStart(6, '0')}`;
}

// ---------------- Mẫu prompt ----------------
export const PROMPT_CODES = ['system'] as const;

export async function listPrompts(c: DbClient) {
  return (await c.query(`SELECT t.id, t.code, t.version_no, t.content, t.status, t.created_at, cu.full_name AS created_by_name, t.activated_at, au.full_name AS activated_by_name
                           FROM ai_prompt_templates t JOIN users cu ON cu.id = t.created_by LEFT JOIN users au ON au.id = t.activated_by
                          ORDER BY t.code, t.version_no DESC`)).rows;
}

export async function createPrompt(c: DbClient, p: Principal, b: { code: string; content: string }, ctx: AuditCtx) {
  requirePerm(p, 'ai.admin');
  if (!(PROMPT_CODES as readonly string[]).includes(b.code)) throw badRequest('UNKNOWN_PROMPT', 'Unknown prompt code');
  const n = await c.query('SELECT COALESCE(max(version_no), 0) + 1 AS n FROM ai_prompt_templates WHERE code = $1', [b.code]);
  const r = await c.query(`INSERT INTO ai_prompt_templates (code, version_no, content, created_by) VALUES ($1,$2,$3,$4) RETURNING id, code, version_no, status`,
    [b.code, n.rows[0].n, b.content, p.id]);
  await writeAudit(c, { ...ctx, action: 'ai.prompt.create', entity: 'ai_prompt_template', entityId: r.rows[0].id, after: { code: b.code, version_no: n.rows[0].n, content: b.content } });
  return r.rows[0];
}

/** Kích hoạt mẫu prompt: người kích hoạt khác người soạn (Maker-Checker). */
export async function activatePrompt(c: DbClient, p: Principal, id: string, ctx: AuditCtx) {
  requirePerm(p, 'ai.admin');
  const t = await c.query('SELECT * FROM ai_prompt_templates WHERE id = $1 FOR UPDATE', [id]);
  if (!t.rowCount) throw notFound('Prompt template');
  if (t.rows[0].created_by === p.id) throw forbidden('The author cannot activate their own prompt template', 'MAKER_CHECKER');
  if (t.rows[0].status !== 'DRAFT') throw unprocessable('INVALID_STATE', 'Only a draft template can be activated');
  await c.query(`UPDATE ai_prompt_templates SET status = 'RETIRED' WHERE code = $1 AND status = 'ACTIVE'`, [t.rows[0].code]);
  await c.query(`UPDATE ai_prompt_templates SET status = 'ACTIVE', activated_by = $2, activated_at = now() WHERE id = $1`, [id, p.id]);
  await writeAudit(c, { ...ctx, action: 'ai.prompt.activate', entity: 'ai_prompt_template', entityId: id, after: { code: t.rows[0].code, version_no: t.rows[0].version_no } });
  return { id, status: 'ACTIVE' };
}

export async function activePrompt(c: DbClient, code: string): Promise<string | null> {
  const r = await c.query(`SELECT content FROM ai_prompt_templates WHERE code = $1 AND status = 'ACTIVE'`, [code]);
  return r.rows[0]?.content ?? null;
}
