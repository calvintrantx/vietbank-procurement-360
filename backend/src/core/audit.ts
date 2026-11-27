import { createHash } from 'node:crypto';
import type { DbClient } from '../db/pool.js';

export const GENESIS_HASH = '0'.repeat(64);

export interface AuditEntry {
  actorId?: string | null;
  actorUsername?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

/** JSON chuẩn hoá (sắp xếp key) để hash ổn định giữa lúc ghi và lúc kiểm tra. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  const normalised = JSON.parse(JSON.stringify(value ?? null));
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      return Object.keys(v as object).sort().reduce<Record<string, unknown>>((acc, k) => {
        acc[k] = sort((v as Record<string, unknown>)[k]);
        return acc;
      }, {});
    }
    return v;
  };
  return JSON.stringify(sort(normalised));
}

export function computeAuditHash(prevHash: string, occurredAtIso: string, e: AuditEntry): string {
  const payload = [
    prevHash, occurredAtIso, e.actorId ?? '', e.actorUsername ?? '', e.action, e.entity, e.entityId ?? '',
    canonicalJson(e.before ?? null), canonicalJson(e.after ?? null),
  ].join('|');
  return createHash('sha256').update(payload).digest('hex');
}

/**
 * Ghi audit trong CÙNG transaction với thay đổi nghiệp vụ.
 * Advisory xact lock tuần tự hoá chuỗi hash.
 */
export async function writeAudit(client: DbClient, e: AuditEntry): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(727361)');
  const last = await client.query<{ hash: string }>('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1');
  const prevHash = last.rows[0]?.hash ?? GENESIS_HASH;
  const occurredAt = new Date().toISOString();
  const hash = computeAuditHash(prevHash, occurredAt, e);
  const toJson = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
  await client.query(
    `INSERT INTO audit_logs (occurred_at, actor_id, actor_username, action, entity, entity_id, before_data, after_data,
                             ip, user_agent, request_id, prev_hash, hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13)`,
    [occurredAt, e.actorId ?? null, e.actorUsername ?? null, e.action, e.entity, e.entityId ?? null,
     toJson(e.before), toJson(e.after), e.ip ?? null, e.userAgent?.slice(0, 300) ?? null, e.requestId ?? null,
     prevHash, hash],
  );
}

export interface ChainVerification { valid: boolean; checked: number; brokenAtId?: string; reason?: string }

/** Kiểm tra toàn vẹn chuỗi hash audit (phát hiện sửa/xoá trái phép ở tầng DB). */
export async function verifyAuditChain(client: DbClient): Promise<ChainVerification> {
  const { rows } = await client.query(
    `SELECT id, occurred_at, actor_id, actor_username, action, entity, entity_id, before_data, after_data, prev_hash, hash
       FROM audit_logs ORDER BY id ASC`,
  );
  let prev = GENESIS_HASH;
  for (const r of rows) {
    if (r.prev_hash !== prev) return { valid: false, checked: rows.length, brokenAtId: String(r.id), reason: 'prev_hash mismatch' };
    const expected = computeAuditHash(prev, new Date(r.occurred_at).toISOString(), {
      actorId: r.actor_id, actorUsername: r.actor_username, action: r.action, entity: r.entity,
      entityId: r.entity_id, before: r.before_data, after: r.after_data,
    });
    if (expected !== r.hash) return { valid: false, checked: rows.length, brokenAtId: String(r.id), reason: 'hash mismatch' };
    prev = r.hash;
  }
  return { valid: true, checked: rows.length };
}

/** Chỉ giữ các trường thay đổi giữa before/after (audit gọn, đủ before/after). */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {}, a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    if (after[k] === undefined) continue;
    if (canonicalJson(before[k]) !== canonicalJson(after[k])) { b[k] = before[k]; a[k] = after[k]; }
  }
  return { before: b, after: a };
}
