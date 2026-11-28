/**
 * AI Monitoring: tổng hợp từ nhật ký sử dụng ai_requests (metadata, không có nội dung hội thoại) và phản hồi người dùng.
 */
import { requirePerm, type Principal } from '../../core/rbac/policy.js';
import type { DbClient } from '../../db/pool.js';
import { getSettings } from './settings.js';

export async function aiMetrics(c: DbClient, p: Principal, range: { from: string; to: string }) {
  requirePerm(p, 'ai.monitor');
  const args = [range.from, range.to];
  const W = `occurred_at >= $1::date AND occurred_at < ($2::date + 1)`;
  const [tot, byStatus, byMode, byRole, byModule, byFeature, byModel, flags, tools, daily, fb, cost, top] = await Promise.all([
    c.query(`SELECT count(*)::int AS total_requests, count(DISTINCT user_id)::int AS active_users,
                    COALESCE(sum(input_tokens),0)::bigint AS input_tokens, COALESCE(sum(output_tokens),0)::bigint AS output_tokens,
                    ROUND(AVG(latency_ms) FILTER (WHERE mode = 'LLM'))::int AS avg_latency_ms,
                    (percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE mode = 'LLM'))::int AS p95_latency_ms,
                    count(*) FILTER (WHERE status = 'ERROR')::int AS errors,
                    ROUND(100.0 * count(*) FILTER (WHERE status = 'ERROR') / NULLIF(count(*) FILTER (WHERE status IN ('OK','FALLBACK','ERROR')), 0), 2) AS error_rate_pct,
                    count(*) FILTER (WHERE cardinality(security_flags) > 0)::int AS requests_with_security_flags,
                    COALESCE(sum(withheld_count),0)::int AS withheld_results
               FROM ai_requests WHERE ${W}`, args),
    c.query(`SELECT status AS key, count(*)::int AS n FROM ai_requests WHERE ${W} GROUP BY 1 ORDER BY 2 DESC`, args),
    c.query(`SELECT mode AS key, count(*)::int AS n FROM ai_requests WHERE ${W} GROUP BY 1 ORDER BY 2 DESC`, args),
    c.query(`SELECT r AS key, count(*)::int AS n FROM ai_requests, unnest(roles) r WHERE ${W} GROUP BY 1 ORDER BY 2 DESC`, args),
    c.query(`SELECT COALESCE(module,'general') AS key, count(*)::int AS n FROM ai_requests WHERE ${W} GROUP BY 1 ORDER BY 2 DESC`, args),
    c.query(`SELECT feature AS key, count(*)::int AS n FROM ai_requests WHERE ${W} GROUP BY 1 ORDER BY 2 DESC`, args),
    c.query(`SELECT COALESCE(provider_code,'-') || ' / ' || COALESCE(model,'-') AS key, count(*)::int AS n,
                    COALESCE(sum(input_tokens + output_tokens),0)::bigint AS tokens FROM ai_requests WHERE ${W} AND mode = 'LLM' GROUP BY 1 ORDER BY 2 DESC`, args),
    c.query(`SELECT f AS key, count(*)::int AS n FROM ai_requests, unnest(security_flags) f WHERE ${W} GROUP BY 1 ORDER BY 2 DESC`, args),
    c.query(`SELECT t AS key, count(*)::int AS n FROM ai_requests, unnest(tool_calls) t WHERE ${W} GROUP BY 1 ORDER BY 2 DESC`, args),
    c.query(`SELECT to_char(date_trunc('day', occurred_at), 'YYYY-MM-DD') AS day, count(*)::int AS requests,
                    COALESCE(sum(input_tokens + output_tokens),0)::bigint AS tokens, count(DISTINCT user_id)::int AS users
               FROM ai_requests WHERE ${W} GROUP BY 1 ORDER BY 1`, args),
    c.query(`SELECT count(*) FILTER (WHERE m.feedback = 1)::int AS up, count(*) FILTER (WHERE m.feedback = -1)::int AS down
               FROM ai_messages m WHERE m.role = 'assistant' AND m.created_at >= $1::date AND m.created_at < ($2::date + 1)`, args),
    c.query(`SELECT cost_currency AS currency, sum(cost)::text AS cost FROM ai_requests WHERE ${W} AND cost IS NOT NULL GROUP BY 1`, args),
    c.query(`SELECT u.username, u.full_name, count(*)::int AS requests, COALESCE(sum(r.input_tokens + r.output_tokens),0)::bigint AS tokens
               FROM ai_requests r JOIN users u ON u.id = r.user_id WHERE ${W.replaceAll('occurred_at', 'r.occurred_at')} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 10`, args),
  ]);
  const s = await getSettings(c);
  const budget = await c.query(
    `SELECT COALESCE(sum(cost) FILTER (WHERE occurred_at >= date_trunc('day', now())), 0)::text AS day, COALESCE(sum(cost), 0)::text AS month
       FROM ai_requests WHERE occurred_at >= date_trunc('month', now()) AND cost_currency = $1`, [s.quotas.budget_currency]);
  const pctOf = (used: string, limit: string | null) => (limit === null || Number(limit) === 0 ? null : Math.round((Number(used) / Number(limit)) * 10000) / 100);
  const dayPct = pctOf(budget.rows[0].day, s.quotas.daily_budget);
  const monthPct = pctOf(budget.rows[0].month, s.quotas.monthly_budget);
  const alerts: { code: string; detail: string }[] = [];
  if (dayPct !== null && dayPct >= s.quotas.budget_alert_pct) alerts.push({ code: 'DAILY_BUDGET', detail: `${dayPct}%` });
  if (monthPct !== null && monthPct >= s.quotas.budget_alert_pct) alerts.push({ code: 'MONTHLY_BUDGET', detail: `${monthPct}%` });
  if (tot.rows[0].requests_with_security_flags > 0) alerts.push({ code: 'SECURITY_FLAGS', detail: String(tot.rows[0].requests_with_security_flags) });
  if (Number(tot.rows[0].error_rate_pct ?? 0) >= 10) alerts.push({ code: 'HIGH_ERROR_RATE', detail: `${tot.rows[0].error_rate_pct}%` });
  const heavy = top.rows.filter((r) => s.quotas.user_daily_requests > 0 && r.requests >= s.quotas.user_daily_requests * 0.8);
  if (heavy.length) alerts.push({ code: 'HEAVY_USERS', detail: heavy.map((h) => h.username).join(', ') });
  return {
    range, totals: tot.rows[0], by_status: byStatus.rows, by_mode: byMode.rows, by_role: byRole.rows, by_module: byModule.rows, by_feature: byFeature.rows,
    by_model: byModel.rows, security_flags: flags.rows, tool_usage: tools.rows, daily: daily.rows, feedback: fb.rows[0], cost: cost.rows, top_users: top.rows,
    budget: { currency: s.quotas.budget_currency, today: budget.rows[0].day, month: budget.rows[0].month, daily_budget: s.quotas.daily_budget, monthly_budget: s.quotas.monthly_budget, daily_pct: dayPct, monthly_pct: monthPct },
    alerts,
    note: 'Accuracy evaluation needs a real provider and the evaluation set in backend/test/ai-eval; not available yet.',
  };
}

export async function aiRequests(c: DbClient, p: Principal, q: { from: string; to: string; status?: string; page: number; page_size: number }) {
  requirePerm(p, 'ai.monitor');
  const args: unknown[] = [q.from, q.to];
  let where = `r.occurred_at >= $1::date AND r.occurred_at < ($2::date + 1)`;
  if (q.status) { args.push(q.status); where += ` AND r.status = $${args.length}`; }
  const off = (q.page - 1) * q.page_size;
  const r = await c.query(
    `SELECT r.id, r.occurred_at, u.username, r.roles, r.module, r.feature, r.provider_code, r.model, r.mode, r.status, r.block_reason, r.input_tokens, r.output_tokens,
            r.cost, r.cost_currency, r.latency_ms, r.tool_calls, r.security_flags, r.withheld_count, r.error_code, count(*) OVER () AS total
       FROM ai_requests r JOIN users u ON u.id = r.user_id WHERE ${where} ORDER BY r.occurred_at DESC LIMIT ${q.page_size} OFFSET ${off}`, args);
  return { total: Number(r.rows[0]?.total ?? 0), items: r.rows.map(({ total: _t, ...x }) => x) };
}
