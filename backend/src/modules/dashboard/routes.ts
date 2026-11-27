import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { me } from '../../app.js';
import { can, prAccessCond, prScopeCond, requirePerm, SqlParams, taskAccessCond } from '../../core/rbac/policy.js';
import { flagColumns, maskPr, PR_JOINS, PR_SELECT } from '../pr/service.js';

/** Dashboard theo vai trò: mọi số liệu đều lọc theo phạm vi quyền của người xem. */
const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/summary', { schema: { tags: ['dashboard'] } }, async (req) => {
    const p = me(req);
    requirePerm(p, 'dashboard.read');
    const out: Record<string, unknown> = { generated_at: new Date().toISOString() };

    if (can(p, 'pr.read')) {
      // Mỗi truy vấn dùng bộ tham số riêng (điều kiện phạm vi được tham số hoá).
      const scoped = (withFin = false) => {
        const ps = new SqlParams();
        const vis = `pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ps)}`;
        const fin = withFin ? `COALESCE(${prScopeCond(p, 'pr.view_financial', 'pr', ps)}, false)` : 'false';
        return { vis, fin, values: ps.values };
      };
      const s1 = scoped(true);
      const kpi = await db.query(
        `SELECT
           count(*) FILTER (WHERE pr.status NOT IN ('CLOSED','CANCELLED'))::int AS active,
           count(*) FILTER (WHERE pr.status = 'DRAFT')::int AS draft,
           count(*) FILTER (WHERE pr.deadline < CURRENT_DATE AND pr.status NOT IN ('CLOSED','CANCELLED'))::int AS overdue,
           count(*) FILTER (WHERE pr.deadline BETWEEN CURRENT_DATE AND CURRENT_DATE + 7 AND pr.status NOT IN ('CLOSED','CANCELLED'))::int AS due_7d,
           count(*) FILTER (WHERE pr.status = 'APPROVAL')::int AS pending_approval,
           count(*) FILTER (WHERE pr.status = 'ON_HOLD')::int AS on_hold,
           count(*) FILTER (WHERE pr.status = 'CLOSED' AND pr.closed_at >= date_trunc('month', now()))::int AS closed_this_month,
           count(*) FILTER (WHERE pr.status = 'CLOSED')::int AS closed_total,
           COALESCE(round(avg(pr.progress) FILTER (WHERE pr.status NOT IN ('CLOSED','CANCELLED'))), 0)::int AS avg_progress,
           COALESCE(sum(pr.budget_amount_vnd) FILTER (WHERE pr.status NOT IN ('CLOSED','CANCELLED') AND ${s1.fin}), 0)::text AS active_budget_vnd,
           count(*) FILTER (WHERE pr.status NOT IN ('CLOSED','CANCELLED') AND NOT ${s1.fin})::int AS budget_hidden_count
         FROM purchase_requests pr WHERE ${s1.vis}`, s1.values);
      const s2 = scoped();
      const byStatus = await db.query(`SELECT pr.status, count(*)::int AS count FROM purchase_requests pr WHERE ${s2.vis} GROUP BY pr.status`, s2.values);
      const byPriority = await db.query(
        `SELECT pr.priority, count(*)::int AS count FROM purchase_requests pr WHERE ${s2.vis} AND pr.status NOT IN ('CLOSED','CANCELLED') GROUP BY pr.priority`, s2.values);
      const byCategory = await db.query(
        `SELECT COALESCE(c.name_vi, '—') AS name_vi, COALESCE(c.name_en, '—') AS name_en, count(*)::int AS count
           FROM purchase_requests pr LEFT JOIN categories c ON c.id = pr.category_id
          WHERE ${s2.vis} AND pr.status NOT IN ('CLOSED','CANCELLED') GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 8`, s2.values);
      const delay = await db.query(
        `SELECT pr.delay_responsibility AS responsibility, count(*)::int AS count FROM purchase_requests pr
          WHERE ${s2.vis} AND pr.delay_responsibility IS NOT NULL AND pr.status NOT IN ('CLOSED','CANCELLED') GROUP BY 1 ORDER BY 2 DESC`, s2.values);
      const ups = new SqlParams();
      const urgent = await db.query(
        `SELECT ${PR_SELECT}, ${flagColumns(p, ups, ['can_view_financial'])} ${PR_JOINS}
          WHERE pr.deleted_at IS NULL AND ${prAccessCond(p, 'pr.read', 'pr', ups)} AND pr.status NOT IN ('CLOSED','CANCELLED','DRAFT')
            AND pr.deadline IS NOT NULL
          ORDER BY pr.deadline ASC LIMIT 8`, ups.values);
      const k = kpi.rows[0];
      out.pr = {
        ...k, active_budget_vnd: k.budget_hidden_count === k.active && k.active > 0 ? null : k.active_budget_vnd,
        by_status: Object.fromEntries(byStatus.rows.map((r) => [r.status, r.count])),
        by_priority: Object.fromEntries(byPriority.rows.map((r) => [r.priority, r.count])),
        by_category: byCategory.rows,
        delay_by_responsibility: delay.rows,
        upcoming_deadlines: urgent.rows.map(maskPr),
      };
    }

    if (can(p, 'task.read')) {
      const tscoped = () => {
        const ts = new SqlParams();
        return { vis: `t.deleted_at IS NULL AND ${taskAccessCond(p, 'task.read', 't', ts)}`, ts };
      };
      const t1 = tscoped();
      const meP = t1.ts.add(p.id);
      const k = await db.query(
        `SELECT
           count(*) FILTER (WHERE t.status NOT IN ('done','cancelled'))::int AS open,
           count(*) FILTER (WHERE t.deadline < CURRENT_DATE AND t.status NOT IN ('done','cancelled'))::int AS overdue,
           count(*) FILTER (WHERE t.deadline BETWEEN CURRENT_DATE AND CURRENT_DATE + 2 AND t.status NOT IN ('done','cancelled'))::int AS due_48h,
           count(*) FILTER (WHERE t.status = 'done' AND t.completed_date >= date_trunc('month', CURRENT_DATE))::int AS done_this_month,
           count(*) FILTER (WHERE t.assignee_id = ${meP} AND t.status NOT IN ('done','cancelled'))::int AS mine_open
         FROM tasks t WHERE ${t1.vis}`, t1.ts.values);
      const t2 = tscoped();
      const byStatus = await db.query(`SELECT t.status, count(*)::int AS count FROM tasks t WHERE ${t2.vis} GROUP BY t.status`, t2.ts.values);
      const workload = await db.query(
        `SELECT u.id AS user_id, u.full_name, count(*) FILTER (WHERE t.status NOT IN ('done','cancelled'))::int AS open,
                count(*) FILTER (WHERE t.deadline < CURRENT_DATE AND t.status NOT IN ('done','cancelled'))::int AS overdue
           FROM tasks t JOIN users u ON u.id = t.assignee_id WHERE ${t2.vis}
          GROUP BY u.id, u.full_name HAVING count(*) FILTER (WHERE t.status NOT IN ('done','cancelled')) > 0
          ORDER BY 3 DESC LIMIT 10`, t2.ts.values);
      out.tasks = { ...k.rows[0], by_status: Object.fromEntries(byStatus.rows.map((r) => [r.status, r.count])), workload: workload.rows };
    }
    return out;
  });
};

export default routes;
