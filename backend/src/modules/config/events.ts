/** Transactional Outbox: tách riêng, không phụ thuộc module khác (tránh vòng import với Notification Engine). */
import type { DbClient } from '../../db/pool.js';

export interface DomainEventInput {
  event: string; entity?: string | null; entityId?: string | null; payload?: Record<string, unknown>; actorId?: string | null; confidential?: boolean; dedupe: string;
}
/** Ghi sự kiện vào outbox trong CÙNG transaction với thay đổi nghiệp vụ. Trùng dedupe -> bỏ qua. */
export async function publishDomainEvent(c: DbClient, e: DomainEventInput): Promise<void> {
  await c.query(
    `INSERT INTO domain_events (event, entity, entity_id, payload, actor_id, confidential, dedupe_key) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [e.event, e.entity ?? null, e.entityId ?? null, JSON.stringify(e.payload ?? {}), e.actorId ?? null, !!e.confidential, e.dedupe.slice(0, 300)]);
}
