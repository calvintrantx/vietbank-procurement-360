/**
 * Dữ liệu GIẢ LẬP v0.2 cho Tiếp nhận hồ sơ + SLA 15 mốc trên các PR demo đã có.
 * Chỉ chạy khi chưa có bản ghi SLA nào. Ngày thực tế được suy ra từ ngày nhận PR và số ngày mục tiêu (dao động -2..+2 ngày làm việc),
 * không vượt quá hôm nay.
 */
import type pg from 'pg';
import { addBusinessDays } from '../modules/sla/calendar.js';
import { ensureSla, generateChecklist, loadCalendar, onPrTerminated } from '../modules/pr/intake-sla.js';

type C = pg.PoolClient;

/** Số mốc đã hoàn thành ứng với từng bước workflow PR (theo thứ tự 15 mốc). */
export const DONE_BY_STATUS: Record<string, number> = {
  SUBMITTED: 0, RFQ: 3, QUOTATION: 4, EVALUATION: 5, NEGOTIATION: 6, APPROVAL: 8,
  CONTRACTING: 10, DELIVERY: 12, ACCEPTANCE: 13, PAYMENT: 14, CLOSED: 15, CANCELLED: 2,
};

export async function seedDemoIntakeSla(c: C): Promise<{ prs: number; pauses: number }> {
  const has = await c.query('SELECT 1 FROM pr_sla_milestones LIMIT 1');
  if (has.rowCount) return { prs: 0, pauses: 0 };
  const cal = await loadCalendar(c);
  const today = new Date().toISOString().slice(0, 10);
  const prs = (await c.query(
    `SELECT pr.id, pr.status, pr.held_from_status, pr.received_date, pr.pic_id, COALESCE(t.lead_user_id, pr.pic_id) AS lead_id
       FROM purchase_requests pr LEFT JOIN users u ON u.id = pr.pic_id LEFT JOIN teams t ON t.id = u.team_id
      WHERE pr.status <> 'DRAFT' AND pr.received_date IS NOT NULL AND pr.deleted_at IS NULL ORDER BY pr.code`)).rows;
  let pauses = 0;
  for (const [idx, pr] of prs.entries()) {
    const eff: string = pr.status === 'ON_HOLD' ? pr.held_from_status : pr.status;
    const doneCount = DONE_BY_STATUS[eff] ?? 0;
    await generateChecklist(c, pr.id);
    await ensureSla(c, pr.id, pr.received_date > today ? today : pr.received_date);
    const items = (await c.query('SELECT id, requirement FROM pr_checklist_items WHERE pr_id = $1 ORDER BY sort_order, name', [pr.id])).rows;
    const ms = (await c.query('SELECT id, milestone_code, target_days, status FROM pr_sla_milestones WHERE pr_id = $1 ORDER BY seq', [pr.id])).rows;

    let cursor: string = pr.received_date > today ? today : pr.received_date;
    let done = 0;
    let active: { id: string; code: string } | null = null;
    for (const [k, m] of ms.entries()) {
      if (m.status === 'SKIPPED') continue;
      if (done < doneCount) {
        const dur = Math.max(m.milestone_code === 'INTAKE' ? 1 : 0, m.target_days + (((idx * 7 + k * 3) % 5) - 2));
        let end = addBusinessDays(cursor, dur, cal);
        if (end > today) end = today;
        await c.query(`UPDATE pr_sla_milestones SET status = 'DONE', actual_start = $2, actual_end = $3, owner_id = $4, completed_by = $4 WHERE id = $1`,
          [m.id, cursor, end, pr.pic_id]);
        if (m.milestone_code === 'INTAKE') {
          await c.query('UPDATE purchase_requests SET docs_complete_date = $2, accepted_date = $2 WHERE id = $1', [pr.id, end]);
        }
        cursor = end;
        done++;
      } else if (!active) {
        await c.query(`UPDATE pr_sla_milestones SET status = 'IN_PROGRESS', actual_start = $2 WHERE id = $1`, [m.id, cursor]);
        active = { id: m.id, code: m.milestone_code };
      } else {
        await c.query(`UPDATE pr_sla_milestones SET status = 'NOT_STARTED', actual_start = NULL WHERE id = $1`, [m.id]);
      }
    }

    // Checklist + quyết định tiếp nhận
    if (eff === 'SUBMITTED') {
      if (items[0]) await c.query(`UPDATE pr_checklist_items SET status = 'SUBMITTED', note = 'Đã gửi bản scan (giả lập)', updated_by = $2 WHERE id = $1`, [items[0].id, pr.pic_id]);
    } else {
      const conditional = idx % 4 === 1;
      let heldBack: string | null = null;
      for (const it of items) {
        let st = it.requirement === 'CONDITIONAL' ? 'NOT_APPLICABLE' : 'ACCEPTED';
        if (conditional && !heldBack && it.requirement === 'MANDATORY') { st = 'SUBMITTED'; heldBack = it.id; }
        await c.query('UPDATE pr_checklist_items SET status = $2, updated_by = $3 WHERE id = $1', [it.id, st, pr.lead_id]);
      }
      await c.query(
        `INSERT INTO pr_intake_decisions (pr_id, decision, conditions, comment, missing_mandatory, decided_by, decided_at)
         VALUES ($1,$2,$3,$4,$5,$6, (SELECT accepted_date FROM purchase_requests WHERE id = $1)::timestamptz + interval '10 hours')`,
        [pr.id, conditional ? 'ACCEPT_WITH_CONDITIONS' : 'ACCEPT',
          conditional ? 'Đơn vị yêu cầu bổ sung bản gốc trước khi trình TTMS (giả lập)' : null,
          'Hồ sơ đạt yêu cầu (giả lập)', conditional ? 1 : 0, pr.lead_id]);
      if (conditional) await c.query('UPDATE purchase_requests SET docs_complete_date = NULL WHERE id = $1', [pr.id]);
    }

    // Một số PR có tạm dừng đã duyệt (chờ Nhà cung cấp) trong mốc đang thực hiện
    if (active && idx % 6 === 2 && pr.status !== 'CANCELLED' && pr.lead_id !== pr.pic_id) {
      const start = addBusinessDays(cursor, 1, cal);
      if (start < today) {
        let end: string | null = addBusinessDays(start, 3, cal);
        if (end >= today) end = null; // vẫn đang chờ
        await c.query(
          `INSERT INTO sla_pauses (pr_id, milestone_code, waiting_party, reason, start_date, end_date, status, requested_by, decided_by, decided_at, decision_note)
           VALUES ($1,$2,'VENDOR','Chờ nhà cung cấp gửi báo giá điều chỉnh (giả lập)',$3,$4,'APPROVED',$5,$6,now(),'Đồng ý (giả lập)')`,
          [pr.id, active.code, start, end, pr.pic_id, pr.lead_id]);
        pauses++;
      }
    }
    if (pr.status === 'CANCELLED') await onPrTerminated(c, pr.id, 'PR_CANCELLED');
  }
  return { prs: prs.length, pauses };
}
