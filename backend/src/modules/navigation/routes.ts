import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { writeAudit } from '../../core/audit.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import { requirePerm, type Principal } from '../../core/rbac/policy.js';
import { withTx } from '../../db/pool.js';

/**
 * Menu động (REQ-MN-002).
 * - 8 menu cấp 1 đầu tiên theo thứ tự bắt buộc của đặc tả: is_locked = true, không đổi thứ tự / không ẩn / không đổi cha.
 * - Administrator (nav.configure) đổi tên vi/en, icon, quyền, Show/Hide, thứ tự các menu còn lại.
 * - Menu chỉ là lối vào: quyền dữ liệu vẫn kiểm tra ở API của từng module. Đổi quyền hiển thị menu không cấp thêm quyền dữ liệu.
 * - Mục PLANNED (chưa triển khai) không bao giờ hiện với người dùng cuối.
 */

/** Icon được phép (khớp bảng ánh xạ trong frontend/lib/widgets/nav_icons.dart). */
export const NAV_ICONS = [
  'space_dashboard', 'dashboard_customize', 'account_balance_wallet', 'receipt_long', 'request_quote', 'description', 'inventory_2',
  'handshake', 'storefront', 'local_shipping', 'task_alt', 'groups', 'emoji_events', 'folder', 'notifications', 'auto_awesome',
  'insights', 'admin_panel_settings', 'info', 'event_note', 'account_tree', 'apartment', 'work', 'category', 'list_alt', 'upload_file',
  'stacked_line_chart', 'move_to_inbox', 'subdirectory_arrow_right', 'autorenew', 'check_circle', 'warning', 'pause_circle',
  'pending_actions', 'incomplete_circle', 'travel_explore', 'article', 'price_check', 'savings', 'event_repeat', 'payments', 'contacts',
  'history', 'person', 'summarize', 'manage_accounts', 'menu', 'security', 'circle', 'star', 'bookmark', 'calendar_month', 'gavel', 'menu_book',
] as const;

/** Số menu cấp 1 bắt buộc đứng đầu (Tổng quan … Nhà cung cấp). */
export const MANDATORY_TOP_COUNT = 8;

interface NavRow {
  code: string; parent_code: string | null; label_vi: string; label_en: string; icon: string; route: string | null;
  permission: string | null; sort_order: number; is_visible: boolean; is_locked: boolean; availability: string;
  planned_phase: string | null; version: number;
}
const COLS = 'code, parent_code, label_vi, label_en, icon, route, permission, sort_order, is_visible, is_locked, availability, planned_phase, version, updated_at';

/** Lọc cây menu cho một người dùng (`permission` dạng `a|b` nghĩa là có một trong các quyền): chỉ mục đang hiện, đã triển khai và người dùng có quyền. Nhóm cha không quyền thì ẩn cả nhóm. */
export function menuForUser(rows: NavRow[], p: Pick<Principal, 'perms'>) {
  const allowed = (r: NavRow) => r.is_visible && r.availability === 'AVAILABLE' && (r.permission === null || r.permission.split('|').some((x) => x in p.perms));
  const sorted = [...rows].sort((a, b) => a.sort_order - b.sort_order || a.code.localeCompare(b.code));
  return sorted
    .filter((r) => r.parent_code === null && allowed(r))
    .map((top) => ({
      code: top.code, label_vi: top.label_vi, label_en: top.label_en, icon: top.icon, route: top.route,
      children: sorted.filter((c) => c.parent_code === top.code && allowed(c))
        .map((c) => ({ code: c.code, label_vi: c.label_vi, label_en: c.label_en, icon: c.icon, route: c.route })),
    }))
    // Nhóm không có đường dẫn riêng chỉ hiện khi còn ít nhất 1 submenu người dùng được thấy.
    .filter((top) => top.route !== null || top.children.length > 0);
}

const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  /** Menu của người dùng hiện tại (mọi người đã đăng nhập). */
  app.get('/', { schema: { tags: ['navigation'] } }, async (req) => {
    const p = me(req);
    const r = await db.query<NavRow>(`SELECT ${COLS} FROM nav_menus`);
    return { items: menuForUser(r.rows, p) };
  });

  /** Toàn bộ cấu hình (kể cả mục ẩn / chưa triển khai) cho Administrator. */
  app.get('/config', { schema: { tags: ['navigation'] } }, async (req) => {
    requirePerm(me(req), 'nav.configure');
    const [items, perms] = await Promise.all([
      db.query(`SELECT ${COLS} FROM nav_menus ORDER BY parent_code NULLS FIRST, sort_order, code`),
      db.query('SELECT code, module, description FROM permissions ORDER BY module, code'),
    ]);
    return { items: items.rows, icons: NAV_ICONS, permissions: perms.rows, mandatory_top_count: MANDATORY_TOP_COUNT };
  });

  app.patch('/config/:code', {
    schema: {
      tags: ['navigation'],
      params: Type.Object({ code: Type.String({ pattern: '^[A-Z0-9_]{2,40}$' }) }),
      body: Type.Object({
        version: Type.Integer({ minimum: 1 }),
        label_vi: Type.Optional(Type.String({ minLength: 2, maxLength: 120 })),
        label_en: Type.Optional(Type.String({ minLength: 2, maxLength: 120 })),
        icon: Type.Optional(Type.String({ maxLength: 60 })),
        permission: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 60 })])),
        sort_order: Type.Optional(Type.Integer({ minimum: 1, maximum: 10000 })),
        is_visible: Type.Optional(Type.Boolean()),
      }, { additionalProperties: false }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'nav.configure');
    const b = req.body;
    if (b.icon !== undefined && !(NAV_ICONS as readonly string[]).includes(b.icon)) throw badRequest('INVALID_ICON', `Icon ${b.icon} is not in the allowed list`);
    return withTx(db, async (c) => {
      const cur = await c.query<NavRow>(`SELECT ${COLS} FROM nav_menus WHERE code = $1 FOR UPDATE`, [req.params.code]);
      if (!cur.rowCount) throw notFound('Menu');
      const row = cur.rows[0];
      if (row.version !== b.version) throw conflict('VERSION_CONFLICT', 'The menu was changed by someone else; reload and try again', { current_version: row.version });
      if (row.is_locked && b.sort_order !== undefined && b.sort_order !== row.sort_order) {
        throw conflict('NAV_LOCKED', 'The position of the 8 mandatory menus cannot be changed');
      }
      if (row.is_locked && b.is_visible === false) throw conflict('NAV_LOCKED', 'The 8 mandatory menus cannot be hidden');
      if (!row.is_locked && row.parent_code === null && b.sort_order !== undefined && b.sort_order <= MANDATORY_TOP_COUNT) {
        throw badRequest('NAV_RESERVED_ORDER', `Positions 1-${MANDATORY_TOP_COUNT} are reserved for the mandatory menus`);
      }
      if (b.permission) {
        const codes = b.permission.split('|');
        const ok = await c.query('SELECT count(*)::int AS n FROM permissions WHERE code = ANY($1::text[])', [codes]);
        if (new Set(codes).size !== codes.length || ok.rows[0].n !== codes.length) {
          throw badRequest('INVALID_PERMISSION', `Unknown permission ${b.permission}`);
        }
      }
      const r = await c.query(
        `UPDATE nav_menus SET label_vi = COALESCE($2, label_vi), label_en = COALESCE($3, label_en), icon = COALESCE($4, icon),
                permission = CASE WHEN $5::boolean THEN $6 ELSE permission END, sort_order = COALESCE($7, sort_order),
                is_visible = COALESCE($8, is_visible), version = version + 1, updated_by = $9, updated_at = now()
          WHERE code = $1 RETURNING ${COLS}`,
        [row.code, b.label_vi ?? null, b.label_en ?? null, b.icon ?? null, b.permission !== undefined, b.permission ?? null,
         b.sort_order ?? null, b.is_visible ?? null, p.id]);
      await writeAudit(c, { ...auditCtx(req), action: 'nav.menu_updated', entity: 'nav_menus', entityId: row.code, before: row, after: r.rows[0] });
      return r.rows[0];
    });
  });

  /** Sắp xếp lại các mục cùng cha (menu cấp 1 không khoá, hoặc submenu của một menu). Mục khoá giữ nguyên vị trí. */
  app.post('/config/reorder', {
    schema: {
      tags: ['navigation'],
      body: Type.Object({
        parent_code: Type.Union([Type.Null(), Type.String({ pattern: '^[A-Z0-9_]{2,40}$' })]),
        codes: Type.Array(Type.String({ pattern: '^[A-Z0-9_]{2,40}$' }), { minItems: 1, maxItems: 100 }),
      }),
    },
  }, async (req) => {
    const p = me(req);
    requirePerm(p, 'nav.configure');
    const { parent_code, codes } = req.body;
    if (new Set(codes).size !== codes.length) throw badRequest('DUPLICATE_CODE', 'Each menu may appear once');
    return withTx(db, async (c) => {
      const sib = await c.query<NavRow>(
        `SELECT ${COLS} FROM nav_menus WHERE parent_code IS NOT DISTINCT FROM $1 AND NOT is_locked ORDER BY sort_order FOR UPDATE`, [parent_code]);
      const expected = new Set(sib.rows.map((r) => r.code));
      if (codes.length !== expected.size || codes.some((x) => !expected.has(x))) {
        throw badRequest('NAV_REORDER_MISMATCH', 'codes must list every unlocked menu under this parent exactly once', { expected: [...expected] });
      }
      const base = parent_code === null ? MANDATORY_TOP_COUNT : 0;
      for (let i = 0; i < codes.length; i++) {
        await c.query('UPDATE nav_menus SET sort_order = $2, version = version + 1, updated_by = $3, updated_at = now() WHERE code = $1',
          [codes[i], base + i + 1, p.id]);
      }
      await writeAudit(c, {
        ...auditCtx(req), action: 'nav.menu_reordered', entity: 'nav_menus', entityId: parent_code ?? 'ROOT',
        before: sib.rows.map((r) => r.code), after: codes,
      });
      const r = await c.query(`SELECT ${COLS} FROM nav_menus WHERE parent_code IS NOT DISTINCT FROM $1 ORDER BY sort_order`, [parent_code]);
      return { items: r.rows };
    });
  });
};

export default routes;
