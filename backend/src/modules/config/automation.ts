/**
 * Event-driven Automation Engine: WHEN sự kiện -> IF điều kiện -> THEN hành động.
 *
 * - Nguồn sự kiện: bảng domain_events (Transactional Outbox, ghi cùng transaction với nghiệp vụ).
 * - Idempotency: mỗi (phiên bản quy tắc, sự kiện) chỉ có 1 automation_run (UNIQUE); kết quả từng hành động lưu trong
 *   results nên khi retry không làm lại hành động đã xong; thông báo có dedupe_key riêng.
 * - Retry có backoff (1, 2, 4, ... phút), quá số lần -> FAILED, hiển thị ở màn hình giám sát, chạy lại thủ công được.
 * - Không có hành động phê duyệt / thanh toán / cam kết mua sắm (bị chặn ở bước kiểm tra cấu hình và ở đây).
 * - Người nhận chỉ là người dùng nội bộ đang hoạt động và xem được hồ sơ (dùng lại canSee của Notification Engine).
 */
import type pg from 'pg';
import { withTx, type DbClient } from '../../db/pool.js';
import { writeAudit } from '../../core/audit.js';
import { nextCode } from '../pr/service.js';
import { canSee } from '../notifications/engine.js';
import { evalCondition } from './expression.js';
import { AUTOMATION_ACTIONS, FORBIDDEN_ACTIONS, fillText } from './kinds.js';
import { activeVersion } from './service.js';

type Recip = { type: 'role' | 'user' | 'dynamic'; value: string };
interface EventRow { id: string; event: string; entity: string | null; entity_id: string | null; payload: any; actor_id: string | null; confidential: boolean; created_at: string }

async function resolveRecipients(c: DbClient, list: Recip[], ev: EventRow): Promise<string[]> {
  const ids = new Set<string>();
  const dyn = (ev.payload?._dyn ?? {}) as Record<string, string | string[] | null>;
  for (const r of list) {
    if (r.type === 'user') ids.add(r.value);
    else if (r.type === 'role') {
      const q = await c.query(`SELECT ur.user_id FROM user_roles ur JOIN roles ro ON ro.id = ur.role_id JOIN users u ON u.id = ur.user_id WHERE ro.code = $1 AND u.status = 'active'`, [r.value]);
      q.rows.forEach((x) => ids.add(x.user_id));
    } else if (r.type === 'dynamic') {
      const v = r.value === 'actor' ? ev.actor_id : dyn[r.value];
      (Array.isArray(v) ? v : v ? [v] : []).forEach((x) => ids.add(String(x)));
    }
  }
  const out: string[] = [];
  for (const id of ids) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) continue;
    const u = await c.query(`SELECT 1 FROM users WHERE id = $1 AND status = 'active' AND deleted_at IS NULL`, [id]);
    if (!u.rowCount) continue;
    if (await canSee(c, id, ev.entity as any, ev.entity_id)) out.push(id);
  }
  return out;
}

const LINK: Record<string, string> = { pr: 'prs', task: 'tasks', ttms: 'ttms', contract: 'contracts', plan: 'plans', payment_milestone: 'contracts' };

async function runAction(c: DbClient, runId: string, idx: number, a: any, ev: EventRow): Promise<Record<string, unknown>> {
  if (FORBIDDEN_ACTIONS.includes(String(a.type).toUpperCase()) || !(AUTOMATION_ACTIONS as readonly string[]).includes(a.type)) {
    throw new Error(`Hành động không được phép: ${a.type}`);
  }
  const vars = { ...(ev.payload ?? {}) } as Record<string, unknown>;
  delete vars._dyn;
  if (ev.confidential) vars.title = '(Hồ sơ mật)';
  if (a.type === 'LOG') return { type: 'LOG', ok: true };
  if (a.type === 'NOTIFY') {
    const users = await resolveRecipients(c, a.recipients ?? [], ev);
    const title = fillText(a.title, vars); const body = a.body ? fillText(a.body, vars) : null;
    const link = ev.entity && ev.entity_id && LINK[ev.entity] ? `/${LINK[ev.entity]}/${ev.entity_id}` : null;
    let created = 0;
    for (const u of users) {
      const r = await c.query(
        `INSERT INTO notifications (user_id, event, rule_code, title, body, entity, entity_id, link, dedupe_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
        [u, ev.event, 'AUTOMATION', title.slice(0, 300), body, ev.entity, ev.entity_id, link, `auto:${runId}:${idx}`]);
      created += r.rowCount ?? 0;
    }
    return { type: 'NOTIFY', recipients: users.length, created };
  }
  // CREATE_TASK: tạo task cho người nhận đầu tiên hợp lệ
  const users = await resolveRecipients(c, a.assignee ? [a.assignee] : [], ev);
  if (!users.length) return { type: 'CREATE_TASK', skipped: 'Không có người nhận hợp lệ' };
  const code = await nextCode(c, 'task');
  const deadline = a.due_in_days !== undefined ? new Date(Date.now() + a.due_in_days * 86_400_000).toISOString().slice(0, 10) : null;
  const prId = ev.entity === 'pr' ? ev.entity_id : null;
  const creator = ev.actor_id ?? users[0];
  const t = await c.query(
    `INSERT INTO tasks (code, pr_id, title, description, status, priority, assignee_id, assigned_by, deadline, created_by, updated_by)
     VALUES ($1,$2,$3,$4,'todo','normal',$5,$6,$7,$6,$6) RETURNING id`,
    [code, prId, fillText(a.title, vars).slice(0, 300), a.body ? fillText(a.body, vars) : 'Tạo tự động bởi Automation Engine', users[0], creator, deadline]);
  await writeAudit(c, { actorId: null, actorUsername: 'automation', action: 'task.created_by_automation', entity: 'task', entityId: t.rows[0].id, after: { code, run: runId, event: ev.event } });
  return { type: 'CREATE_TASK', task_id: t.rows[0].id, code };
}

/** Tạo automation_runs cho sự kiện theo các quy tắc đang hiệu lực (gắn phiên bản tại thời điểm sự kiện). */
async function planRuns(c: pg.PoolClient, ev: EventRow) {
  const rules = await c.query(`SELECT id FROM config_items WHERE kind = 'AUTOMATION_RULE' AND is_active`);
  let planned = 0;
  for (const r of rules.rows) {
    const v = await activeVersion(c, r.id, new Date(ev.created_at));
    if (!v || v.payload?.trigger?.event !== ev.event) continue;
    if (v.payload.trigger.entity && v.payload.trigger.entity !== ev.entity) continue;
    const ins = await c.query(
      `INSERT INTO automation_runs (rule_item_id, rule_version_id, event_id, max_attempts) VALUES ($1,$2,$3,$4) ON CONFLICT (rule_version_id, event_id) DO NOTHING`,
      [r.id, v.id, ev.id, v.payload.max_attempts ?? 3]);
    planned += ins.rowCount ?? 0;
  }
  return planned;
}

async function executeRun(pool: pg.Pool, runId: string): Promise<'SUCCEEDED' | 'SKIPPED' | 'RETRY' | 'FAILED' | 'BUSY'> {
  return withTx(pool, async (c) => {
    const rr = await c.query(
      `SELECT ar.*, v.payload AS rule, e.event, e.entity, e.entity_id, e.payload AS ev_payload, e.actor_id, e.confidential, e.created_at AS ev_created
         FROM automation_runs ar JOIN config_versions v ON v.id = ar.rule_version_id JOIN domain_events e ON e.id = ar.event_id
        WHERE ar.id = $1 AND ar.status IN ('PENDING','RETRY') AND ar.next_attempt_at <= now() FOR UPDATE OF ar SKIP LOCKED`, [runId]);
    if (!rr.rowCount) return 'BUSY';
    const run = rr.rows[0];
    const ev: EventRow = { id: run.event_id, event: run.event, entity: run.entity, entity_id: run.entity_id, payload: run.ev_payload, actor_id: run.actor_id, confidential: run.confidential, created_at: run.ev_created };
    const results: any[] = Array.isArray(run.results) ? [...run.results] : [];
    const attempts = run.attempts + 1;
    try {
      if (run.rule.condition) {
        const vars = { ...(ev.payload ?? {}) }; delete (vars as any)._dyn;
        const ok = evalCondition(run.rule.condition, { event: ev.event, entity: ev.entity, entity_id: ev.entity_id, vars });
        if (!ok) {
          await c.query(`UPDATE automation_runs SET status = 'SKIPPED', attempts = $2, finished_at = now(), results = $3::jsonb WHERE id = $1`, [runId, attempts, JSON.stringify([{ skipped: 'Điều kiện không thoả' }])]);
          return 'SKIPPED';
        }
      }
      for (let i = 0; i < run.rule.actions.length; i++) {
        if (results[i]?.done) continue; // đã chạy ở lần trước -> không làm lại
        await c.query('SAVEPOINT act');
        try {
          const r = await runAction(c, runId, i, run.rule.actions[i], ev);
          results[i] = { ...r, done: true };
          await c.query('RELEASE SAVEPOINT act');
        } catch (e) {
          await c.query('ROLLBACK TO SAVEPOINT act');
          results[i] = { type: run.rule.actions[i]?.type, done: false, error: e instanceof Error ? e.message : String(e) };
          throw e;
        }
      }
      await c.query(`UPDATE automation_runs SET status = 'SUCCEEDED', attempts = $2, results = $3::jsonb, last_error = NULL, finished_at = now() WHERE id = $1`, [runId, attempts, JSON.stringify(results)]);
      return 'SUCCEEDED';
    } catch (e) {
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 1000);
      const final = attempts >= run.max_attempts;
      const backoffMin = 2 ** (attempts - 1);
      await c.query(
        `UPDATE automation_runs SET status = $2::varchar, attempts = $3, results = $4::jsonb, last_error = $5, next_attempt_at = now() + ($6::text || ' minutes')::interval, finished_at = CASE WHEN $2::varchar = 'FAILED' THEN now() END WHERE id = $1`,
        [runId, final ? 'FAILED' : 'RETRY', attempts, JSON.stringify(results), msg, String(backoffMin)]);
      if (final) await writeAudit(c, { actorId: null, actorUsername: 'automation', action: 'automation.run_failed', entity: 'automation_run', entityId: runId, after: { error: msg, attempts } });
      return final ? 'FAILED' : 'RETRY';
    }
  });
}

export interface AutomationStats { events: number; planned: number; succeeded: number; skipped: number; retry: number; failed: number }

/** Xử lý một lô: lập kế hoạch cho sự kiện mới, rồi chạy các run đến hạn. An toàn khi nhiều instance chạy song song (SKIP LOCKED). */
export async function processAutomation(pool: pg.Pool, batch = 100): Promise<AutomationStats> {
  const s: AutomationStats = { events: 0, planned: 0, succeeded: 0, skipped: 0, retry: 0, failed: 0 };
  await withTx(pool, async (c) => {
    const evs = await c.query(
      `SELECT id, event, entity, entity_id, payload, actor_id, confidential, created_at FROM domain_events
        WHERE status = 'PENDING' AND next_attempt_at <= now() ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`, [batch]);
    for (const ev of evs.rows as EventRow[]) {
      s.planned += await planRuns(c, ev);
      await c.query(`UPDATE domain_events SET status = 'DONE', processed_at = now(), attempts = attempts + 1 WHERE id = $1`, [ev.id]);
      s.events++;
    }
  });
  const due = await pool.query(`SELECT id FROM automation_runs WHERE status IN ('PENDING','RETRY') AND next_attempt_at <= now() ORDER BY created_at LIMIT $1`, [batch]);
  for (const r of due.rows) {
    const st = await executeRun(pool, r.id);
    if (st === 'SUCCEEDED') s.succeeded++; else if (st === 'SKIPPED') s.skipped++; else if (st === 'RETRY') s.retry++; else if (st === 'FAILED') s.failed++;
  }
  return s;
}

/** Chạy lại thủ công một run FAILED (giữ kết quả các hành động đã xong). */
export async function retryRun(c: DbClient, runId: string) {
  const r = await c.query(`UPDATE automation_runs SET status = 'RETRY', next_attempt_at = now(), max_attempts = attempts + 1, finished_at = NULL WHERE id = $1 AND status = 'FAILED' RETURNING id`, [runId]);
  return (r.rowCount ?? 0) > 0;
}
