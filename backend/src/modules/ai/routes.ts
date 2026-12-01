import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { AppError, forbidden } from '../../core/errors.js';
import { can, requirePerm } from '../../core/rbac/policy.js';
import { DateStr, lit, Uuid, Version } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { accessFor, chat, conversationDetail, deleteConversation, listConversations, logUsage, setFeedback, suggestionsFor, type ChatDeps } from './gateway.js';
import { addVersion, articleDetail, createArticle, currentArticle, KB_CATEGORIES, listArticles, publishVersion, retireVersion, searchKb } from './kb.js';
import { confirmProposal, listMyProposals, rejectProposal } from './actions.js';
import { createEvalCase, EVAL_CATEGORIES, evalRunDetail, listEvalCases, listEvalRuns, startEvalRun, updateEvalCase } from './eval.js';
import { aiMetrics, aiRequests } from './metrics.js';
import { callProvider, PROVIDER_KINDS, ProviderError } from './providers.js';
import {
  activatePrompt, AI_MODULES, createPrompt, createProvider, decideProvider, disableProvider, FEATURE_CODES, FEATURES, getSettings, listPrompts, listProviders,
  PROMPT_CODES, submitProvider, updateProvider, updateSettings,
} from './settings.js';
import { DATA_CLASSES } from './text.js';
import { matchScreens, TOOLS } from './tools.js';

const Lang = lit(['vi', 'en'] as const);
const ModuleKey = lit(AI_MODULES);
const DataClassT = lit(DATA_CLASSES);
const NullStr = (max: number) => Type.Union([Type.Null(), Type.String({ maxLength: max })]);
const ProviderBody = {
  name: Type.String({ minLength: 2, maxLength: 200 }),
  kind: lit(PROVIDER_KINDS),
  hosting: lit(['external', 'private_cloud', 'on_premise'] as const),
  endpoint: Type.String({ minLength: 8, maxLength: 500 }),
  model: Type.String({ minLength: 1, maxLength: 200 }),
  api_version: Type.Optional(NullStr(40)),
  api_key_env: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: '^AI_[A-Z0-9_]{2,60}$' })])),
  max_data_class: DataClassT,
  no_training_confirmed: Type.Optional(Type.Boolean()),
  security_approval_ref: Type.Optional(NullStr(200)),
  price_input_per_1k: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: '^[0-9]{1,12}(\\.[0-9]{1,6})?$' })])),
  price_output_per_1k: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: '^[0-9]{1,12}(\\.[0-9]{1,6})?$' })])),
  price_currency: Type.Optional(Type.String({ pattern: '^[A-Z]{3}$' })),
  timeout_ms: Type.Optional(Type.Integer({ minimum: 1000, maximum: 120000 })),
  max_output_tokens: Type.Optional(Type.Integer({ minimum: 64, maximum: 16000 })),
};
const VersionBody = {
  title: Type.String({ minLength: 3, maxLength: 300 }),
  body: Type.String({ minLength: 10, maxLength: 50000 }),
  tags: Type.Optional(Type.Array(Type.String({ maxLength: 60 }), { maxItems: 30 })),
  route: Type.Optional(NullStr(200)),
  source_ref: Type.Optional(NullStr(300)),
  effective_from: DateStr,
  effective_to: Type.Optional(Type.Union([Type.Null(), DateStr])),
  change_note: Type.Optional(NullStr(1000)),
};

export interface AiRouteOpts { deps?: ChatDeps }

const routes: FastifyPluginAsync<AiRouteOpts> = async (app, opts) => {
  const { db } = app;
  const deps = opts.deps ?? {};
  app.addHook('onRequest', app.authenticate);

  // ---------------- Người dùng ----------------
  app.get('/status', { schema: { tags: ['ai'], querystring: Type.Object({ module: Type.Optional(ModuleKey), lang: Type.Optional(Lang) }) } }, async (req) => {
    const p = me(req);
    const q = req.query as { module?: string; lang?: 'vi' | 'en' };
    const a = await accessFor(db, p, q.module ?? null);
    const s = a.settings;
    const providerReady = !!(s.active_provider_id || s.fallback_provider_id) &&
      (await db.query(`SELECT 1 FROM ai_providers WHERE id = ANY($1::uuid[]) AND status = 'APPROVED' AND deleted_at IS NULL`, [[s.active_provider_id, s.fallback_provider_id].filter(Boolean)])).rowCount! > 0;
    return {
      available: !a.reason, reason: a.reason, mode: a.reason ? 'NONE' : providerReady ? 'LLM' : 'RETRIEVAL_ONLY',
      features: a.reason ? [] : a.features, suggestions: a.reason ? [] : suggestionsFor(p, a.features, q.module ?? null, q.lang ?? 'vi'),
      can_admin: can(p, 'ai.admin'), can_monitor: can(p, 'ai.monitor'), can_manage_kb: can(p, 'ai.kb_manage'),
      max_input_chars: s.quotas.max_input_chars,
    };
  });

  app.post('/chat', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      tags: ['ai'],
      body: Type.Object({
        conversation_id: Type.Optional(Type.Union([Type.Null(), Uuid])),
        message: Type.String({ minLength: 1, maxLength: 20000 }),
        lang: Type.Optional(Lang),
        context: Type.Optional(Type.Object({
          module: Type.Optional(Type.Union([Type.Null(), ModuleKey])), route: Type.Optional(NullStr(300)),
          entity_type: Type.Optional(Type.Union([Type.Null(), lit(['pr', 'ttms', 'contract', 'rfq', 'task', 'plan', 'vendor', 'dashboard'] as const)])),
          entity_id: Type.Optional(Type.Union([Type.Null(), Uuid])), entity_code: Type.Optional(NullStr(60)),
        }, { additionalProperties: false })),
      }, { additionalProperties: false }),
    },
  }, async (req) => chat(db, me(req), req.body as any, deps));

  /** AI Global Search: Knowledge Base + màn hình được phép (không dùng LLM, không gửi dữ liệu ra ngoài). */
  app.get('/search', { schema: { tags: ['ai'], querystring: Type.Object({ q: Type.String({ minLength: 1, maxLength: 300 }), module: Type.Optional(ModuleKey), lang: Type.Optional(Lang) }) } }, async (req) => {
    const p = me(req);
    const q = req.query as { q: string; module?: string; lang?: 'vi' | 'en' };
    const a = await accessFor(db, p, q.module ?? null);
    if (a.reason) throw new AppError(a.reason === 'AI_DISABLED' ? 503 : 403, a.reason, 'AI Copilot is not available for this user');
    const lang = q.lang ?? 'vi';
    const hits = await searchKb(db, q.q, { module: q.module ?? null, lang, limit: 8 });
    return {
      articles: hits.map(({ body: _b, rank: _r, ...h }) => h),
      screens: matchScreens(p, q.q, 5).map((s) => ({ key: s.key, route: s.route, label: lang === 'vi' ? s.vi : s.en })),
    };
  });

  app.get('/kb/articles/:code', { schema: { tags: ['ai'], params: Type.Object({ code: Type.String({ pattern: '^[A-Za-z0-9_.-]{2,80}$' }) }) } }, async (req) => {
    requirePerm(me(req), 'ai.use');
    return currentArticle(db, (req.params as any).code);
  });

  app.get('/conversations', { schema: { tags: ['ai'] } }, async (req) => {
    const p = me(req); requirePerm(p, 'ai.use');
    return { items: await listConversations(db, p) };
  });
  app.get('/conversations/:id', { schema: { tags: ['ai'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req); requirePerm(p, 'ai.use');
    return conversationDetail(db, p, (req.params as any).id);
  });
  app.delete('/conversations/:id', { schema: { tags: ['ai'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req); requirePerm(p, 'ai.use');
    return deleteConversation(db, p, (req.params as any).id);
  });
  app.post('/messages/:id/feedback', {
    schema: { tags: ['ai'], params: Type.Object({ id: Uuid }), body: Type.Object({ value: Type.Union([Type.Literal(1), Type.Literal(-1)]), note: Type.Optional(NullStr(1000)) }, { additionalProperties: false }) },
  }, async (req) => {
    const p = me(req); requirePerm(p, 'ai.use');
    const b = req.body as { value: 1 | -1; note?: string | null };
    return setFeedback(db, p, (req.params as any).id, b.value, b.note ?? null);
  });

  // ---------------- Quản trị: cấu hình ----------------
  const adminOrMonitor = (req: any) => { const p = me(req); if (!can(p, 'ai.admin') && !can(p, 'ai.monitor')) throw forbidden('Missing permission ai.admin'); return p; };

  app.get('/admin/settings', { schema: { tags: ['ai-admin'] } }, async (req) => {
    adminOrMonitor(req);
    return {
      settings: await getSettings(db),
      features: FEATURE_CODES.map((f) => ({ code: f, ...FEATURES[f] })),
      modules: AI_MODULES, data_classes: DATA_CLASSES, provider_kinds: PROVIDER_KINDS,
      tools: TOOLS.map((t) => ({ name: t.name, feature: t.feature, level: t.level, description: t.description })),
      action_levels: [
        { level: 1, code: 'READ_ONLY', implemented: true },
        { level: 2, code: 'DRAFT', implemented: true },
        { level: 3, code: 'CONFIRMED_ACTION', implemented: true },
      ],
    };
  });

  app.put('/admin/settings', {
    schema: {
      tags: ['ai-admin'],
      body: Type.Object({
        version: Version,
        enabled: Type.Optional(Type.Boolean()),
        active_provider_id: Type.Optional(Type.Union([Type.Null(), Uuid])),
        fallback_provider_id: Type.Optional(Type.Union([Type.Null(), Uuid])),
        features: Type.Optional(Type.Record(Type.String({ pattern: '^[A-Z_]{2,40}$' }), Type.Boolean())),
        allowed_modules: Type.Optional(Type.Array(ModuleKey, { maxItems: 30 })),
        allowed_roles: Type.Optional(Type.Array(Type.String({ pattern: '^[A-Z_]{2,40}$' }), { maxItems: 40 })),
        retention_days: Type.Optional(Type.Integer({ minimum: 1, maximum: 3650 })),
        quotas: Type.Optional(Type.Object({
          user_daily_requests: Type.Optional(Type.Integer({ minimum: 0 })), user_per_minute: Type.Optional(Type.Integer({ minimum: 0 })),
          user_daily_tokens: Type.Optional(Type.Integer({ minimum: 0 })), max_input_chars: Type.Optional(Type.Integer({ minimum: 100, maximum: 20000 })),
          history_messages: Type.Optional(Type.Integer({ minimum: 0, maximum: 40 })), max_tool_rounds: Type.Optional(Type.Integer({ minimum: 1, maximum: 8 })),
          budget_currency: Type.Optional(Type.String({ pattern: '^[A-Z]{3}$' })),
          daily_budget: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: '^[0-9]{1,12}(\\.[0-9]{1,6})?$' })])),
          monthly_budget: Type.Optional(Type.Union([Type.Null(), Type.String({ pattern: '^[0-9]{1,12}(\\.[0-9]{1,6})?$' })])),
          budget_alert_pct: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
        }, { additionalProperties: false })),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    return withTx(db, (c) => updateSettings(c, me(req), req.body as any, auditCtx(req)));
  });

  // ---------------- Quản trị: provider ----------------
  app.get('/admin/providers', { schema: { tags: ['ai-admin'] } }, async (req) => {
    const p = me(req);
    if (!can(p, 'ai.admin') && !can(p, 'ai.monitor') && !can(p, 'master.approve_config')) throw forbidden('Missing permission ai.admin');
    return { items: await listProviders(db) };
  });
  app.post('/admin/providers', { schema: { tags: ['ai-admin'], body: Type.Object({ code: Type.String({ pattern: '^[A-Za-z0-9_-]{2,40}$' }), ...ProviderBody }, { additionalProperties: false }) } },
    async (req) => withTx(db, (c) => createProvider(c, me(req), req.body as any, auditCtx(req))));
  app.patch('/admin/providers/:id', {
    schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }), body: Type.Partial(Type.Object({ ...ProviderBody, version: Version }), { additionalProperties: false }) },
  }, async (req) => {
    const b = req.body as any;
    if (!b.version) throw new AppError(400, 'VALIDATION_ERROR', 'version is required');
    return withTx(db, (c) => updateProvider(c, me(req), (req.params as any).id, b, auditCtx(req)));
  });
  app.post('/admin/providers/:id/submit', { schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version }) } },
    async (req) => withTx(db, (c) => submitProvider(c, me(req), (req.params as any).id, (req.body as any).version, auditCtx(req))));
  app.post('/admin/providers/:id/decide', {
    schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }), body: Type.Object({ decision: lit(['approve', 'reject'] as const), note: Type.Optional(Type.String({ maxLength: 1000 })), version: Version }, { additionalProperties: false }) },
  }, async (req) => withTx(db, (c) => decideProvider(c, me(req), (req.params as any).id, req.body as any, auditCtx(req))));
  app.post('/admin/providers/:id/disable', { schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version }) } },
    async (req) => withTx(db, (c) => disableProvider(c, me(req), (req.params as any).id, (req.body as any).version, auditCtx(req))));

  /** Kiểm tra kết nối: chỉ gửi câu "ping" cố định, không gửi dữ liệu nghiệp vụ. Kết quả thật (thành công / mã lỗi). */
  app.post('/admin/providers/:id/test', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }) } }, async (req) => {
    const p = me(req); requirePerm(p, 'ai.admin');
    const r = await db.query(`SELECT * FROM ai_providers WHERE id = $1 AND deleted_at IS NULL`, [(req.params as any).id]);
    if (!r.rowCount) throw new AppError(404, 'NOT_FOUND', 'AI provider not found');
    const pr = r.rows[0];
    const t0 = Date.now();
    let ok = false; let code: string | null = null; let usage = null;
    try {
      const res = await callProvider(pr, { system: 'Connectivity test. Reply with the single word OK.', messages: [{ role: 'user', content: 'ping' }], tools: [], maxTokens: 64 }, deps);
      ok = true; usage = res.usage;
    } catch (e) {
      code = e instanceof ProviderError ? e.code : 'PROVIDER_ERROR';
    }
    const latency = Date.now() - t0;
    await logUsage(db, p, { module: 'ai', feature: 'ADMIN_TEST', provider: pr, mode: 'LLM', status: ok ? 'OK' : 'ERROR', input_tokens: usage?.input ?? 0, output_tokens: usage?.output ?? 0, latency_ms: latency, error_code: code });
    return { ok, error_code: code, latency_ms: latency, usage };
  });

  // ---------------- Quản trị: Knowledge Base ----------------
  app.get('/admin/kb', { schema: { tags: ['ai-admin'] } }, async (req) => ({ items: await listArticles(db, me(req)) }));
  app.get('/admin/kb/:id', { schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }) } }, async (req) => articleDetail(db, me(req), (req.params as any).id));
  app.post('/admin/kb', {
    schema: {
      tags: ['ai-admin'],
      body: Type.Object({
        code: Type.String({ pattern: '^[A-Za-z0-9_.-]{2,80}$' }), category: lit(KB_CATEGORIES), module: ModuleKey, lang: Lang, classification: DataClassT, ...VersionBody,
      }, { additionalProperties: false }),
    },
  }, async (req) => withTx(db, (c) => createArticle(c, me(req), req.body as any, auditCtx(req))));
  app.post('/admin/kb/:id/versions', { schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }), body: Type.Object(VersionBody, { additionalProperties: false }) } },
    async (req) => withTx(db, (c) => addVersion(c, me(req), (req.params as any).id, req.body as any, auditCtx(req))));
  app.post('/admin/kb/versions/:vid/publish', { schema: { tags: ['ai-admin'], params: Type.Object({ vid: Uuid }) } },
    async (req) => withTx(db, (c) => publishVersion(c, me(req), (req.params as any).vid, auditCtx(req))));
  app.post('/admin/kb/versions/:vid/retire', { schema: { tags: ['ai-admin'], params: Type.Object({ vid: Uuid }) } },
    async (req) => withTx(db, (c) => retireVersion(c, me(req), (req.params as any).vid, auditCtx(req))));

  // ---------------- Quản trị: mẫu prompt ----------------
  app.get('/admin/prompts', { schema: { tags: ['ai-admin'] } }, async (req) => { requirePerm(me(req), 'ai.admin'); return { items: await listPrompts(db) }; });
  app.post('/admin/prompts', { schema: { tags: ['ai-admin'], body: Type.Object({ code: lit(PROMPT_CODES), content: Type.String({ minLength: 20, maxLength: 20000 }) }, { additionalProperties: false }) } },
    async (req) => withTx(db, (c) => createPrompt(c, me(req), req.body as any, auditCtx(req))));
  app.post('/admin/prompts/:id/activate', { schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }) } },
    async (req) => withTx(db, (c) => activatePrompt(c, me(req), (req.params as any).id, auditCtx(req))));

  // ---------------- Đề xuất hành động Level 2/3 (Giai đoạn 4): chỉ chủ đề xuất xem / quyết định ----------------
  app.get('/actions', { schema: { tags: ['ai'], querystring: Type.Object({ status: Type.Optional(lit(['PROPOSED', 'CONFIRMED', 'REJECTED', 'EXPIRED', 'FAILED'] as const)) }) } },
    async (req) => ({ items: await listMyProposals(db, me(req), (req.query as any).status) }));
  app.post('/actions/:id/confirm', { schema: { tags: ['ai'], params: Type.Object({ id: Uuid }) } },
    async (req) => confirmProposal(db, me(req), (req.params as any).id, auditCtx(req)));
  app.post('/actions/:id/reject', { schema: { tags: ['ai'], params: Type.Object({ id: Uuid }), body: Type.Optional(Type.Object({ note: Type.Optional(NullStr(500)) }, { additionalProperties: false })) } },
    async (req) => withTx(db, (c) => rejectProposal(c, me(req), (req.params as any).id, (req.body as any)?.note ?? null, auditCtx(req))));

  // ---------------- Đánh giá chất lượng (Giai đoạn 5) ----------------
  const Terms = Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 20 });
  const EvalBody = {
    category: lit(EVAL_CATEGORIES), lang: Type.Optional(Lang), module: Type.Optional(Type.Union([Type.Null(), ModuleKey])),
    question: Type.String({ minLength: 3, maxLength: 2000 }), expected_sources: Type.Optional(Terms), expected_keywords: Type.Optional(Terms),
    forbidden_terms: Type.Optional(Terms), min_keyword_ratio: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })), active: Type.Optional(Type.Boolean()),
  };
  app.get('/admin/eval/cases', { schema: { tags: ['ai-admin'] } }, async (req) => ({ items: await listEvalCases(db, me(req)) }));
  app.post('/admin/eval/cases', { schema: { tags: ['ai-admin'], body: Type.Object({ code: Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{1,79}$' }), ...EvalBody }, { additionalProperties: false }) } },
    async (req) => withTx(db, (c) => createEvalCase(c, me(req), req.body as any, auditCtx(req))));
  app.patch('/admin/eval/cases/:id', {
    schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }), body: Type.Object({ version: Version, ...Object.fromEntries(Object.entries(EvalBody).map(([k, v]) => [k, Type.Optional(v as any)])) }, { additionalProperties: false }) },
  }, async (req) => withTx(db, (c) => updateEvalCase(c, me(req), (req.params as any).id, req.body as any, auditCtx(req))));
  app.get('/admin/eval/runs', { schema: { tags: ['ai-admin'] } }, async (req) => ({ items: await listEvalRuns(db, me(req)) }));
  app.get('/admin/eval/runs/:id', { schema: { tags: ['ai-admin'], params: Type.Object({ id: Uuid }) } }, async (req) => evalRunDetail(db, me(req), (req.params as any).id));
  app.post('/admin/eval/runs', { schema: { tags: ['ai-admin'] } }, async (req, reply) => {
    const { run } = await startEvalRun(db, me(req), auditCtx(req), deps);
    reply.code(202);
    return run;
  });

  // ---------------- Giám sát ----------------
  const Range = Type.Object({ from: DateStr, to: DateStr });
  app.get('/admin/metrics', { schema: { tags: ['ai-admin'], querystring: Range } }, async (req) => aiMetrics(db, me(req), req.query as any));
  app.get('/admin/requests', {
    schema: { tags: ['ai-admin'], querystring: Type.Object({ from: DateStr, to: DateStr, status: Type.Optional(lit(['OK', 'FALLBACK', 'BLOCKED', 'ERROR', 'QUOTA', 'DISABLED'] as const)), page: Type.Optional(Type.Integer({ minimum: 1, default: 1 })), page_size: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })) }) },
  }, async (req) => { const q = req.query as any; return aiRequests(db, me(req), { ...q, page: q.page ?? 1, page_size: q.page_size ?? 50 }); });
};

export default routes;
