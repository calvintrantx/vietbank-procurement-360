import type { DbClient } from '../../db/pool.js';

export type AssignmentKind = 'INITIAL' | 'PERMANENT' | 'TEMPORARY' | 'LEAVE_COVER';

/** Ghi 1 dòng lịch sử phân công. */
export async function recordAssignment(c: DbClient, row: {
  entity: 'pr' | 'task'; entityId: string; field: string; from: string | null; to: string | null;
  type: AssignmentKind; validUntil?: string | null; reason?: string | null; handoverId?: string | null; by: string;
}) {
  await c.query(
    `INSERT INTO assignment_history (entity, entity_id, field, from_user_id, to_user_id, assignment_type, valid_until, reason, handover_id, changed_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [row.entity, row.entityId, row.field, row.from, row.to, row.type, row.validUntil ?? null, row.reason ?? null, row.handoverId ?? null, row.by]);
}

