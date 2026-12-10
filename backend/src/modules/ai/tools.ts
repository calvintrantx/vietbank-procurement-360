/**
 * Công cụ (tool) AI được phép gọi. LLM KHÔNG truy cập DB trực tiếp: mọi dữ liệu đi qua các hàm dưới đây,
 * chạy với quyền của CHÍNH người hỏi (Principal), dùng lại điều kiện phạm vi / che trường tài chính của module gốc.
 * Mỗi kết quả mang phân loại dữ liệu; Gateway quyết định có được gửi cho provider hay chỉ hiển thị cho người dùng.
 *
 * Level 1 (Read only): các công cụ đọc bên dưới. Level 2 (Draft) / Level 3 (Confirmed action): công cụ propose_* chỉ TẠO ĐỀ XUẤT
 * (actions.ts); người dùng phải bấm Xác nhận thì nghiệp vụ mới chạy.
 */
import { AppError, badRequest } from '../../core/errors.js';
import { can, prAccessCond, scopeOf, SqlParams, type Principal } from '../../core/rbac/policy.js';
import type { DbClient } from '../../db/pool.js';
import { DATASETS } from '../analytics/datasets.js';
import { catalog, drill, runQuery, type QFilter, type Query } from '../analytics/engine.js';
import { flagColumns, maskPr, PR_JOINS, PR_SELECT } from '../pr/service.js';
import { attentionFor, withReasons } from '../attention/service.js';
import { ACTIONS, createProposal } from './actions.js';
import { searchKb } from './kb.js';
import type { Feature } from './settings.js';
import { fold, keywords, maxClass, type DataClass } from './text.js';
import type { ToolSpec } from './providers.js';

export interface Citation {
  n?: number; type: 'kb' | 'data' | 'record' | 'screen'; title: string; ref: string; route?: string | null;
  version_no?: number; effective_from?: string; effective_to?: string | null; source?: string; as_of?: string; scope?: string | null;
  filters?: unknown; financial?: string;
}
export interface ActionCard {
  type: 'action'; proposal_id: string; level: 2 | 3; action_code: string; title: string; payload: Record<string, unknown>; status: string; expires_at: string;
  withheld_from_ai?: boolean;
}
export interface Card {
  type: 'table'; title: string; columns: { key: string; label: string; unit?: string; masked?: boolean }[]; rows: Record<string, unknown>[];
  source: string; as_of: string; scope: string | null; filters: unknown; financial?: string; truncated?: boolean; withheld_from_ai?: boolean;
  links?: { label: string; route: string }[];
}
export interface ToolOutput { content: unknown; classification: DataClass; citations: Citation[]; card?: Card | ActionCard; links?: { label: string; route: string }[] }
export interface ToolCtx { c: DbClient; p: Principal; lang: 'vi' | 'en'; module: string | null; pool?: import('pg').Pool }
export interface ToolDef {
  name: string; feature: Feature; level: 1 | 2 | 3; description: string; parameters: Record<string, unknown>;
  /** Quyền nghiệp vụ tối thiểu (ngoài ai.use) để công cụ được đề xuất cho LLM. */
  requires: (p: Principal) => boolean;
  run: (ctx: ToolCtx, args: Record<string, unknown>) => Promise<ToolOutput>;
}

// ---------------- Danh mục màn hình (điều hướng) ----------------
export interface Screen { key: string; route: string; perm: string | null; vi: string; en: string; module: string; keywords: string }
export const SCREENS: Screen[] = [
  { key: 'dashboard', route: '/dashboard', perm: 'dashboard.read', vi: 'Tổng quan', en: 'Dashboard', module: 'dashboard', keywords: 'tong quan dashboard trang chu' },
  { key: 'attention', route: '/attention', perm: null, vi: 'Việc cần chú ý', en: 'Needs attention', module: 'dashboard', keywords: 'viec can chu y hom nay tre han sap den han nhac viec todo attention' },
  { key: 'pr_list', route: '/prs', perm: 'pr.read', vi: 'Yêu cầu mua sắm (PR)', en: 'Purchase requests', module: 'pr', keywords: 'pr ttns yeu cau mua sam danh sach' },
  { key: 'pr_new', route: '/prs/new', perm: 'pr.create', vi: 'Tạo PR mới', en: 'New purchase request', module: 'pr', keywords: 'tao pr moi lap yeu cau' },
  { key: 'plans', route: '/plans', perm: 'plan.read', vi: 'Kế hoạch / Ngân sách', en: 'Plans / Budget', module: 'plan', keywords: 'ke hoach ngan sach plan budget' },
  { key: 'rfqs', route: '/rfqs', perm: 'rfq.read', vi: 'RFQ / RFP', en: 'RFQ / RFP', module: 'rfq', keywords: 'rfq rfp bao gia so sanh gia moi thau' },
  { key: 'ttms', route: '/ttms', perm: 'ttms.read', vi: 'TTMS / PO', en: 'TTMS / PO', module: 'ttms', keywords: 'ttms po to trinh lenh mua sam' },
  { key: 'contracts', route: '/contracts', perm: 'contract.read', vi: 'Hợp đồng & Thanh toán', en: 'Contracts & payments', module: 'contract', keywords: 'hop dong phu luc thanh toan payment contract' },
  { key: 'tasks', route: '/tasks', perm: 'task.read', vi: 'Công việc', en: 'Tasks', module: 'task', keywords: 'cong viec task kanban giao viec' },
  { key: 'analytics', route: '/analytics', perm: 'dashboard.read', vi: 'Dashboard & Báo cáo', en: 'Dashboards & reports', module: 'analytics', keywords: 'bao cao dashboard bieu do report' },
  { key: 'reports', route: '/analytics/reports', perm: 'dashboard.read', vi: 'Báo cáo đã lưu / lập lịch', en: 'Saved & scheduled reports', module: 'analytics', keywords: 'bao cao lap lich luu report schedule' },
  { key: 'assignments', route: '/assignments', perm: 'pr.assign', vi: 'Bàn giao / phân công', en: 'Handover & assignment', module: 'assignment', keywords: 'ban giao phan cong dieu chuyen workload' },
  { key: 'vendors', route: '/vendors', perm: 'vendor.read', vi: 'Nhà cung cấp', en: 'Vendors', module: 'vendor', keywords: 'nha cung cap vendor ncc tham dinh scorecard danh sach den' },
  { key: 'kpi', route: '/kpi', perm: 'kpi.read', vi: 'KPI', en: 'KPI', module: 'kpi', keywords: 'kpi chi tieu danh gia hieu suat' },
  { key: 'packages', route: '/packages', perm: 'master.read', vi: 'Gói mua sắm', en: 'Procurement packages', module: 'package', keywords: 'goi mua sam loai goi package' },
  { key: 'notifications', route: '/notifications', perm: null, vi: 'Thông báo', en: 'Notifications', module: 'notification', keywords: 'thong bao canh bao notification email' },
  { key: 'users', route: '/users', perm: 'user.read', vi: 'Người dùng & Phân quyền', en: 'Users & permissions', module: 'user', keywords: 'nguoi dung phan quyen vai tro role ma tran phe duyet approval matrix audit' },
  { key: 'ai_admin', route: '/ai-admin', perm: 'ai.admin|ai.monitor|ai.kb_manage', vi: 'Quản trị AI Copilot', en: 'AI Copilot administration', module: 'ai', keywords: 'quan tri ai copilot knowledge base provider quota' },
  { key: 'about', route: '/about', perm: null, vi: 'Giới thiệu', en: 'About', module: 'general', keywords: 'gioi thieu about phien ban' },
];
const canScreen = (p: Principal, s: Screen) => !s.perm || s.perm.split('|').some((x) => can(p, x));
export const screensFor = (p: Principal) => SCREENS.filter((s) => canScreen(p, s));

/** Gợi ý màn hình theo từ khoá (không dùng LLM). */
export function matchScreens(p: Principal, q: string, limit = 3): Screen[] {
  const k = keywords(q);
  if (!k.length) return [];
  return screensFor(p)
    .map((s) => { const hay = `${s.keywords} ${fold(s.vi)} ${fold(s.en)}`; return { s, score: k.filter((w) => hay.includes(w)).length }; })
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.s);
}

// ---------------- Kiểm tra tham số ----------------
const str = (v: unknown, name: string, max = 300): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw badRequest('INVALID_TOOL_ARGS', `${name} must be a non-empty string`);
  return v.trim();
};
const optStr = (v: unknown, name: string, max = 300) => (v === undefined || v === null || v === '' ? null : str(v, name, max));
const KEY_RE = /^[a-z0-9_]{1,40}$/;
const keyList = (v: unknown, name: string, max: number): string[] => {
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || !KEY_RE.test(x))) throw badRequest('INVALID_TOOL_ARGS', `${name} must be a list of keys`);
  return v as string[];
};
function filtersArg(v: unknown): QFilter[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 10) throw badRequest('INVALID_TOOL_ARGS', 'filters must be a list (max 10)');
  return v.map((f) => {
    if (!f || typeof f !== 'object') throw badRequest('INVALID_TOOL_ARGS', 'invalid filter');
    const { field, op, value, grain } = f as Record<string, unknown>;
    if (typeof field !== 'string' || !KEY_RE.test(field) || typeof op !== 'string') throw badRequest('INVALID_TOOL_ARGS', 'invalid filter');
    return { field, op, value, ...(typeof grain === 'string' ? { grain } : {}) } as QFilter;
  });
}

const L = (lang: 'vi' | 'en', label: [string, string]) => (lang === 'vi' ? label[0] : label[1]);
const nowIso = () => new Date().toISOString();

// ---------------- Định nghĩa công cụ ----------------
export const TOOLS: ToolDef[] = [
  {
    name: 'search_knowledge_base', feature: 'USER_GUIDE', level: 1,
    description: 'Search the official VIETBANK PROCUREMENT 360 knowledge base (user manual, FAQ, SOP, business rules). Returns the currently effective version of each article with version number and effective date. Use for how-to questions, field/status explanations, procedures and error troubleshooting.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Search keywords (Vietnamese or English)' }, module: { type: 'string', description: 'Optional module key, e.g. pr, ttms, contract' } }, required: ['query'], additionalProperties: false },
    requires: () => true,
    run: async ({ c, lang, module }, a) => {
      const hits = await searchKb(c, str(a.query, 'query'), { module: optStr(a.module, 'module', 40) ?? module, lang, limit: 4 });
      let cls: DataClass = 'PUBLIC';
      for (const h of hits) cls = maxClass(cls, h.classification);
      return {
        classification: cls,
        content: { results: hits.map((h) => ({ code: h.code, title: h.title, version: h.version_no, effective_from: h.effective_from, category: h.category, route: h.route, text: h.body.slice(0, 3000) })) },
        citations: hits.map((h) => ({ type: 'kb' as const, title: h.title, ref: h.code, route: h.route, version_no: h.version_no, effective_from: h.effective_from, effective_to: h.effective_to, source: 'Knowledge Base' })),
      };
    },
  },
  {
    name: 'navigate_to', feature: 'USER_GUIDE', level: 1,
    description: 'Get an in-app link to a screen the user is allowed to open, or to a purchase request by its code (e.g. PR-2026-0001). Only returns links within the user\'s permissions.',
    parameters: { type: 'object', properties: { screen: { type: 'string', description: `One of: ${SCREENS.map((s) => s.key).join(', ')}` }, pr_code: { type: 'string', description: 'Optional PR code' } }, additionalProperties: false },
    requires: () => true,
    run: async ({ c, p, lang }, a) => {
      const prCode = optStr(a.pr_code, 'pr_code', 40);
      if (prCode) {
        const ps = new SqlParams();
        const code = ps.add(prCode);
        const r = await c.query(`SELECT pr.id, pr.code, pr.title FROM purchase_requests pr WHERE lower(pr.code) = lower(${code}) AND pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, ps.values);
        if (!r.rowCount) return { classification: 'PUBLIC', content: { found: false, note: 'No purchase request with that code is visible to this user' }, citations: [] };
        const link = { label: `${r.rows[0].code} - ${r.rows[0].title}`, route: `/prs/${r.rows[0].id}` };
        return { classification: 'INTERNAL', content: { found: true, ...link }, links: [link], citations: [{ type: 'record', title: link.label, ref: r.rows[0].code, route: link.route }] };
      }
      const key = optStr(a.screen, 'screen', 40);
      const s = screensFor(p).find((x) => x.key === key);
      if (!s) return { classification: 'PUBLIC', content: { found: false, available_screens: screensFor(p).map((x) => x.key) }, citations: [] };
      const link = { label: lang === 'vi' ? s.vi : s.en, route: s.route };
      return { classification: 'PUBLIC', content: { found: true, ...link }, links: [link], citations: [{ type: 'screen', title: link.label, ref: s.key, route: s.route }] };
    },
  },
  {
    name: 'explain_metric', feature: 'USER_GUIDE', level: 1,
    description: 'Explain the official definition, formula and unit of KPI / SLA / reporting measures from the reporting engine catalog (only data sources the user may use).',
    parameters: { type: 'object', properties: { keyword: { type: 'string', description: 'Measure name or keyword, e.g. SLA, overdue, savings' }, dataset: { type: 'string' } }, required: ['keyword'], additionalProperties: false },
    requires: (p) => can(p, 'dashboard.read'),
    run: async ({ p, lang }, a) => {
      const k = keywords(str(a.keyword, 'keyword'));
      const ds = optStr(a.dataset, 'dataset', 40);
      const out: Record<string, unknown>[] = [];
      for (const d of catalog(p)) {
        if (ds && d.key !== ds) continue;
        for (const m of d.measures) {
          const hay = fold(`${m.key} ${m.label[0]} ${m.label[1]} ${m.definition}`);
          if (!k.length || k.some((w) => hay.includes(w))) out.push({ dataset: d.key, dataset_label: L(lang, d.label), measure: m.key, label: L(lang, m.label), unit: m.unit, definition: m.definition, formula: m.formula, financial: m.financial });
          if (out.length >= 12) break;
        }
      }
      return { classification: 'INTERNAL', content: { measures: out }, citations: out.length ? [{ type: 'data', title: lang === 'vi' ? 'Danh mục chỉ số của Reporting Engine' : 'Reporting engine metric catalog', ref: 'analytics.catalog', route: '/analytics', source: 'backend/src/modules/analytics/datasets.ts' }] : [] };
    },
  },
  {
    name: 'list_data_sources', feature: 'DATA_QUERY', level: 1,
    description: 'List the reporting data sources (datasets), dimensions and measures the user may query. Call this before query_data to pick valid keys.',
    parameters: { type: 'object', properties: { dataset: { type: 'string', description: 'Optional: return details of one dataset only' } }, additionalProperties: false },
    requires: (p) => can(p, 'dashboard.read'),
    run: async ({ p, lang }, a) => {
      const only = optStr(a.dataset, 'dataset', 40);
      const items = catalog(p).filter((d) => !only || d.key === only).map((d) => ({
        key: d.key, label: L(lang, d.label), description: d.description,
        dimensions: d.dimensions.map((x) => ({ key: x.key, label: L(lang, x.label), type: x.type })),
        measures: d.measures.map((x) => ({ key: x.key, label: L(lang, x.label), unit: x.unit, financial: x.financial })),
      }));
      return { classification: 'INTERNAL', content: { datasets: items, filter_ops: ['eq', 'neq', 'in', 'nin', 'gte', 'lte', 'between', 'contains'], grains: ['year', 'quarter', 'month', 'week', 'day'] }, citations: [] };
    },
  },
  {
    name: 'query_data', feature: 'DATA_QUERY', level: 1,
    description: 'Run a read-only aggregate query on the official reporting engine (same formulas, permissions and financial masking as dashboards). Never estimate numbers yourself; only report what this tool returns.',
    parameters: {
      type: 'object',
      properties: {
        dataset: { type: 'string' },
        measures: { type: 'array', items: { type: 'string' }, maxItems: 6 },
        dimensions: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, grain: { type: 'string' } }, required: ['key'] }, maxItems: 3 },
        filters: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, op: { type: 'string' }, value: {}, grain: { type: 'string' } }, required: ['field', 'op'] }, maxItems: 10 },
        sort: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, dir: { type: 'string', enum: ['asc', 'desc'] } }, required: ['field'] }, maxItems: 3 },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      required: ['dataset', 'measures'], additionalProperties: false,
    },
    requires: (p) => can(p, 'dashboard.read'),
    run: async ({ c, p, lang }, a) => {
      const dataset = str(a.dataset, 'dataset', 40);
      const dims = a.dimensions === undefined ? [] : (Array.isArray(a.dimensions) && a.dimensions.length <= 3 ? a.dimensions : null);
      if (!dims) throw badRequest('INVALID_TOOL_ARGS', 'dimensions must be a list (max 3)');
      const q: Query = {
        dataset, measures: keyList(a.measures, 'measures', 6),
        dimensions: dims.map((d: any) => ({ key: str(d?.key, 'dimension.key', 40), ...(typeof d?.grain === 'string' ? { grain: d.grain } : {}) })) as Query['dimensions'],
        filters: filtersArg(a.filters),
        sort: Array.isArray(a.sort) ? a.sort.slice(0, 3).map((s: any) => ({ field: str(s?.field, 'sort.field', 60), dir: s?.dir === 'asc' ? 'asc' : 'desc' })) : undefined,
        limit: Math.min(Math.max(Number.isInteger(a.limit) ? (a.limit as number) : 50, 1), 200),
      };
      const res = await runQuery(c, p, q);
      const ds = DATASETS[dataset];
      const scope = scopeOf(p, ds.perm);
      const hasFin = q.measures.some((k) => ds.measures[k]?.financial) && res.financial !== 'NONE';
      const cardTitle = L(lang, ds.label);
      const card: Card = {
        type: 'table', title: cardTitle,
        columns: res.columns.map((col) => ({ key: col.key, label: L(lang, col.label), unit: col.unit, masked: col.masked })),
        rows: res.rows, source: ds.source, as_of: nowIso(), scope, filters: q.filters, financial: res.financial, truncated: res.truncated,
      };
      return {
        classification: hasFin ? 'CONFIDENTIAL' : 'INTERNAL',
        content: { columns: card.columns, rows: res.rows, truncated: res.truncated, financial_access: res.financial, scope, as_of: card.as_of },
        card,
        citations: [{ type: 'data', title: cardTitle, ref: `analytics:${dataset}`, route: '/analytics', source: ds.source, as_of: card.as_of, scope, filters: q.filters, financial: res.financial }],
      };
    },
  },
  {
    name: 'find_records', feature: 'DATA_QUERY', level: 1,
    description: 'List the underlying records (code, title, status, link) behind a dataset with filters, optionally only the records a given measure counts (e.g. overdue PRs). Read only, within the user\'s permissions.',
    parameters: {
      type: 'object',
      properties: { dataset: { type: 'string' }, measure: { type: 'string' }, filters: { type: 'array', items: { type: 'object' }, maxItems: 10 }, limit: { type: 'integer', minimum: 1, maximum: 50 } },
      required: ['dataset'], additionalProperties: false,
    },
    requires: (p) => can(p, 'dashboard.read'),
    run: async ({ c, p, lang }, a) => {
      const dataset = str(a.dataset, 'dataset', 40);
      const measure = optStr(a.measure, 'measure', 40) ?? undefined;
      const filters = filtersArg(a.filters);
      const res = await drill(c, p, { dataset, measure, filters, limit: Math.min(Math.max(Number.isInteger(a.limit) ? (a.limit as number) : 20, 1), 50) });
      const ds = DATASETS[dataset];
      const routeOf = (id: string) => (res.entity === 'pr' ? `/prs/${id}` : res.entity === 'task' ? '/tasks' : res.entity === 'contract' ? '/contracts' : res.entity === 'ttms' ? '/ttms' : res.entity === 'plan' ? '/plans' : '/analytics');
      const links = res.items.map((r: any) => ({ label: `${r.code} - ${r.title}`, route: routeOf(r.id) }));
      const scope = scopeOf(p, ds.perm);
      const card: Card = {
        type: 'table', title: L(lang, ds.label),
        columns: [{ key: 'code', label: lang === 'vi' ? 'Mã' : 'Code' }, { key: 'title', label: lang === 'vi' ? 'Tên' : 'Title' }, { key: 'status', label: lang === 'vi' ? 'Trạng thái' : 'Status' }],
        rows: res.items.map((r: any) => ({ code: r.code, title: r.title, status: r.status })), source: ds.source, as_of: nowIso(), scope, filters, links,
        truncated: res.total > res.items.length,
      };
      return {
        // Tiêu đề hồ sơ có thể thuộc hồ sơ mật mà người hỏi được xem: xếp CONFIDENTIAL (mặc định không gửi provider ngoài).
        classification: 'CONFIDENTIAL',
        content: { total: res.total, items: res.items.map((r: any, i: number) => ({ code: r.code, title: r.title, status: r.status, link: links[i].route })) },
        card, links: links.slice(0, 10),
        citations: [{ type: 'data', title: L(lang, ds.label), ref: `analytics:${dataset}`, route: '/analytics', source: ds.source, as_of: card.as_of, scope, filters }],
      };
    },
  },
  {
    name: 'get_purchase_request', feature: 'DATA_QUERY', level: 1,
    description: 'Read one purchase request the user can see (by id or code): status, priority, PIC, deadline, progress, SLA overdue flag; budget only if the user may view financial fields.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, code: { type: 'string' } }, additionalProperties: false },
    requires: (p) => can(p, 'pr.read'),
    run: async ({ c, p }, a) => {
      const id = optStr(a.id, 'id', 40); const code = optStr(a.code, 'code', 40);
      if (!id && !code) throw badRequest('INVALID_TOOL_ARGS', 'id or code is required');
      if (id && !/^[0-9a-f-]{36}$/i.test(id)) throw badRequest('INVALID_TOOL_ARGS', 'invalid id');
      const ps = new SqlParams();
      const cond = id ? `pr.id = ${ps.add(id)}` : `lower(pr.code) = lower(${ps.add(code)})`;
      const r = await c.query(`SELECT ${PR_SELECT}, ${flagColumns(p, ps, ['can_view_financial'])} ${PR_JOINS}
         WHERE ${cond} AND pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`, ps.values);
      if (!r.rowCount) return { classification: 'PUBLIC', content: { found: false }, citations: [] };
      const m = maskPr(r.rows[0]);
      const pick = ['code', 'title', 'status', 'priority', 'pr_type', 'expense_type', 'department_name', 'category_name', 'pic_name', 'backup_pic_name', 'requester_name',
        'received_date', 'deadline', 'is_overdue', 'days_to_deadline', 'progress', 'delay_reason', 'delay_responsibility', 'child_count', 'parent_code', 'purchase_type', 'package_type',
        'budget_amount', 'currency', 'budget_amount_vnd', 'masked_fields'];
      const data = Object.fromEntries(pick.map((k) => [k, m[k]]));
      const link = { label: `${m.code} - ${m.title}`, route: `/prs/${m.id}` };
      const cls: DataClass = m.is_confidential || r.rows[0].can_view_financial ? 'CONFIDENTIAL' : 'INTERNAL';
      return { classification: cls, content: data, links: [link], citations: [{ type: 'record', title: link.label, ref: m.code, route: link.route, source: 'purchase_requests', as_of: nowIso() }] };
    },
  },
  {
    name: 'get_my_attention', feature: 'DATA_QUERY', level: 1,
    description: 'List what needs the user\'s attention right now within their own permissions: late or at-risk SLA milestones, overdue / due-soon purchase requests and tasks, procurement submissions (TTMS) waiting for the user\'s approval, contracts expiring or near the renewal notice deadline, and payments due. Use for questions like "what should I work on today", "what is overdue", "what is waiting for me".',
    parameters: { type: 'object', properties: { group: { type: 'string', enum: ['MINE', 'SCOPE', 'ALL'], description: 'MINE = only items the user is responsible for; SCOPE = items of their team / unit; ALL (default)' } }, additionalProperties: false },
    requires: () => true,
    run: async ({ c, p, lang }, a) => {
      const group = a.group === 'MINE' || a.group === 'SCOPE' ? a.group : 'ALL';
      const res = withReasons(await attentionFor(c, p), lang);
      const items = res.items.filter((i) => group === 'ALL' || i.group === group);
      const top = items.slice(0, 15);
      const cls: DataClass = top.some((i) => i.confidential || i.amount_due_vnd !== undefined) ? 'CONFIDENTIAL' : 'INTERNAL';
      const links = top.map((i) => ({ label: `${i.code} - ${i.title}`, route: i.route }));
      const card: Card = {
        type: 'table', title: L(lang, ['Việc cần chú ý', 'Needs attention']),
        columns: [{ key: 'severity', label: L(lang, ['Mức', 'Level']) }, { key: 'code', label: L(lang, ['Mã', 'Code']) }, { key: 'title', label: L(lang, ['Tiêu đề', 'Title']) },
          { key: 'reason', label: L(lang, ['Lý do', 'Reason']) }, { key: 'owner_name', label: L(lang, ['Phụ trách', 'Owner']) }],
        rows: top.map((i) => ({ severity: i.severity, code: i.code, title: i.title, reason: i.reason, owner_name: i.owner_name })),
        source: 'attention', as_of: res.as_of, scope: group, filters: null, truncated: items.length > top.length, links,
      };
      return {
        classification: cls, card, links: links.slice(0, 10),
        content: {
          as_of: res.as_of, counts: res.counts, total_in_group: items.length,
          items: top.map((i) => ({ kind: i.kind, severity: i.severity, group: i.group, code: i.code, title: i.title, reason: i.reason, due_date: i.due_date, owner: i.owner_name, link: i.route, ...(i.amount_due_vnd !== undefined ? { amount_due_vnd: i.amount_due_vnd } : {}) })),
        },
        citations: [{ type: 'data', title: L(lang, ['Việc cần chú ý', 'Needs attention']), ref: 'attention', route: '/attention', source: 'attention', as_of: res.as_of, scope: group }],
      };
    },
  },
];

// ---------------- Level 2 / 3: công cụ đề xuất (không tự thực hiện) ----------------
for (const a of ACTIONS) {
  TOOLS.push({
    name: a.tool, feature: a.feature, level: a.level, description: a.description, parameters: a.parameters, requires: a.requires,
    run: async ({ c, p, pool }, args) => {
      if (!pool) throw badRequest('ACTION_NOT_AVAILABLE', 'Action proposals need a database pool');
      const pr = await createProposal(pool, p, a, args);
      const card: ActionCard = { type: 'action', proposal_id: pr.id, level: a.level, action_code: a.code, title: pr.title, payload: pr.payload, status: pr.status, expires_at: pr.expires_at };
      void c;
      return {
        classification: 'INTERNAL', card, citations: [],
        content: { proposal_id: pr.id, status: 'AWAITING_USER_CONFIRMATION', note: 'Nothing has been done yet. Tell the user to review the proposal card and press Confirm or Reject.' },
      };
    },
  });
}

export const toolByName = (name: string) => TOOLS.find((t) => t.name === name);

/** Công cụ được đề xuất cho LLM: theo tính năng đang bật và quyền nghiệp vụ của người hỏi. */
export function toolsFor(p: Principal, features: Record<string, boolean>): ToolDef[] {
  return TOOLS.filter((t) => features[t.feature] && t.requires(p));
}
export const toolSpecs = (tools: ToolDef[]): ToolSpec[] => tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));

/** Chạy công cụ; lỗi nghiệp vụ trả về dạng dữ liệu (không lộ chi tiết nội bộ). */
export async function runTool(ctx: ToolCtx, t: ToolDef, args: Record<string, unknown>): Promise<ToolOutput & { error?: string }> {
  try {
    return await t.run(ctx, args);
  } catch (e) {
    if (e instanceof AppError) return { classification: 'PUBLIC', content: { error: e.code, message: e.statusCode === 403 ? 'Not permitted for this user' : e.message }, citations: [], error: e.code };
    return { classification: 'PUBLIC', content: { error: 'TOOL_FAILED' }, citations: [], error: 'TOOL_FAILED' };
  }
}
