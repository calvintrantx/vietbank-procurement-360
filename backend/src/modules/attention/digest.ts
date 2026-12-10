/**
 * Tóm tắt "Việc cần chú ý" mỗi sáng ngày làm việc (trong ứng dụng; email khi Admin bật trên quy tắc ATTENTION_DIGEST).
 * - Mỗi người tối đa 1 bản / ngày: khoá chính attention_digests(user_id, digest_date), ghi cùng transaction với thông báo,
 *   nên chạy lại nhiều lần hoặc chạy song song nhiều instance API vẫn an toàn (DEF-005).
 * - Không có việc thì không gửi (vẫn ghi đánh dấu đã xử lý để không tính lại trong ngày).
 * - Hồ sơ mật chỉ được đếm, không ghi mã / tiêu đề vào thông báo.
 */
import type pg from 'pg';
import { withTx } from '../../db/pool.js';
import { getSetting } from '../../core/codes.js';
import { loadPrincipal } from '../../core/rbac/policy.js';
import { isBusinessDay } from '../sla/calendar.js';
import { loadCalendar } from '../pr/intake-sla.js';
import { emit } from '../notifications/engine.js';
import { attentionFor } from './service.js';
import { parseHhmm, summarize, vnClock, type Lang, type Severity } from './rules.js';

export interface DigestRun { date: string; sent: number; empty: number; skipped: number; failed: number; reason?: 'DISABLED' | 'NOT_WORKING_DAY' | 'TOO_EARLY' }

const LABELS: Record<Lang, Record<Severity, string> & { none: string; more: string }> = {
  vi: { OVERDUE: 'việc đã trễ', DUE_SOON: 'sắp đến hạn', UPCOMING: 'sắp tới', none: 'Không có việc', more: 'và {n} việc khác' },
  en: { OVERDUE: 'overdue', DUE_SOON: 'due soon', UPCOMING: 'upcoming', none: 'Nothing pending', more: 'and {n} more' },
};

export function headline(counts: Record<Severity, number>, lang: Lang): string {
  const L = LABELS[lang];
  const parts = (['OVERDUE', 'DUE_SOON', 'UPCOMING'] as Severity[]).filter((s) => counts[s] > 0).map((s) => `${counts[s]} ${L[s]}`);
  return parts.length ? parts.join(', ') : L.none;
}

export async function runDigest(pool: pg.Pool, now: Date = new Date(), log?: (msg: string, err: unknown) => void): Promise<DigestRun> {
  const clock = vnClock(now);
  const gate = await withTx(pool, async (c) => {
    const [enabled, time, cal] = await Promise.all([
      getSetting<boolean>(c, 'attention.digest_enabled', true), getSetting<string>(c, 'attention.digest_time', '07:30'), loadCalendar(c),
    ]);
    if (!enabled) return 'DISABLED' as const;
    if (!isBusinessDay(clock.date, cal)) return 'NOT_WORKING_DAY' as const;
    if (clock.minutes < parseHhmm(time)) return 'TOO_EARLY' as const;
    return null;
  });
  const run: DigestRun = { date: clock.date, sent: 0, empty: 0, skipped: 0, failed: 0 };
  if (gate) return { ...run, reason: gate };

  const users = (await pool.query(
    `SELECT u.id, COALESCE(u.preferred_language, 'vi') AS lang
       FROM users u LEFT JOIN attention_prefs ap ON ap.user_id = u.id
       LEFT JOIN attention_digests d ON d.user_id = u.id AND d.digest_date = $1::date
      WHERE u.deleted_at IS NULL AND u.status = 'active' AND u.email IS NOT NULL AND COALESCE(ap.digest_enabled, true) AND d.user_id IS NULL
      ORDER BY u.id`, [clock.date])).rows as { id: string; lang: string }[];

  for (const u of users) {
    const lang: Lang = u.lang === 'en' ? 'en' : 'vi';
    try {
      const outcome = await withTx(pool, async (c) => {
        const p = await loadPrincipal(c, u.id);
        if (!p) return 'skipped' as const;
        const res = await attentionFor(c, p, now);
        const s = summarize(res.items, lang, 5);
        const claimed = await c.query(
          `INSERT INTO attention_digests (user_id, digest_date, counts) VALUES ($1, $2::date, $3::jsonb) ON CONFLICT DO NOTHING RETURNING user_id`,
          [u.id, clock.date, JSON.stringify({ ...s.counts, total: res.total, mine: s.mine })]);
        if (!claimed.rowCount) return 'skipped' as const; // instance khác đã xử lý
        if (!res.total) return 'empty' as const;
        const topItems = [...s.top, ...(s.more > 0 ? [LABELS[lang].more.replace('{n}', String(s.more))] : [])].join('; ');
        const r = await emit(c, {
          event: 'ATTENTION_DIGEST', entity: null, entityId: null, dyn: { owner: u.id }, dedupe: `${u.id}:${clock.date}`,
          vars: {
            headline: headline(s.counts, lang), overdue: s.counts.OVERDUE, due_soon: s.counts.DUE_SOON, upcoming: s.counts.UPCOMING,
            mine: s.mine, total: res.total, top_items: topItems, date: clock.date,
          },
        });
        return r.in_app || r.emails.length ? 'sent' as const : 'skipped' as const;
      });
      run[outcome] += 1;
    } catch (err) {
      run.failed += 1;
      log?.(`Attention digest failed for user ${u.id}`, err);
    }
  }
  return run;
}
