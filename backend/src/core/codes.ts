import type { DbClient } from '../db/pool.js';
import { badRequest } from './errors.js';

/** Sinh mã tuần tự theo loại + năm: PREFIX-YYYY-NNNN (khoá dòng bằng UPSERT -> an toàn khi chạy đồng thời). */
export async function nextSeqCode(c: DbClient, kind: string, prefix: string, year = new Date().getFullYear()): Promise<string> {
  const r = await c.query<{ last_no: number }>(
    `INSERT INTO code_counters (kind, year, last_no) VALUES ($1, $2, 1)
     ON CONFLICT (kind, year) DO UPDATE SET last_no = code_counters.last_no + 1 RETURNING last_no`, [kind, year]);
  return `${prefix}-${year}-${String(r.rows[0].last_no).padStart(4, '0')}`;
}

export async function getSetting<T>(c: DbClient, key: string, fallback: T): Promise<T> {
  const r = await c.query('SELECT value FROM system_settings WHERE key = $1', [key]);
  return r.rowCount ? (r.rows[0].value as T) : fallback;
}

export async function fxRateOf(c: DbClient, currency: string): Promise<string> {
  const r = await c.query('SELECT rate_to_vnd FROM currencies WHERE code = $1 AND is_active', [currency]);
  if (!r.rowCount) throw badRequest('INVALID_CURRENCY', `Currency ${currency} is not supported`);
  return r.rows[0].rate_to_vnd;
}
