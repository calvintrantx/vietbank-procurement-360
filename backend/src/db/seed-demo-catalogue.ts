/**
 * Dữ liệu GIẢ LẬP: danh mục hàng hoá chuẩn, hạng mục mua sắm năm hiện tại + năm sau (đã duyệt) và vài dòng kế hoạch
 * đăng ký theo hàng hoá chuẩn ở các trạng thái Chờ Trưởng đơn vị xác nhận / Chờ Phòng Mua sắm duyệt. Chỉ chạy khi chưa có hàng hoá chuẩn.
 */
import type pg from 'pg';
import { writeAudit } from '../core/audit.js';

type C = pg.PoolClient;

const ITEMS: [string, string, string, string, number, string, string][] = [
  // code, tên, ngành hàng, ĐVT, đơn giá tham khảo (VND gồm VAT), phân loại tài sản, hình thức mua
  ['HH-LAP-01', 'Máy tính xách tay tiêu chuẩn (Core i5, 16GB RAM)', 'IT-HW', 'Chiếc', 22_000_000, 'FIXED_ASSET', 'CENTRALIZED'],
  ['HH-DES-01', 'Máy tính để bàn giao dịch viên', 'IT-HW', 'Bộ', 16_500_000, 'FIXED_ASSET', 'CENTRALIZED'],
  ['HH-MON-01', 'Màn hình 24 inch', 'IT-HW', 'Chiếc', 4_200_000, 'TOOLS_EQUIPMENT', 'CENTRALIZED'],
  ['HH-PRN-01', 'Máy in laser đa năng A4', 'IT-HW', 'Chiếc', 9_800_000, 'TOOLS_EQUIPMENT', 'CENTRALIZED'],
  ['HH-UPS-01', 'Bộ lưu điện UPS 2kVA', 'IT-HW', 'Bộ', 12_000_000, 'TOOLS_EQUIPMENT', 'CENTRALIZED'],
  ['HH-CNT-01', 'Máy đếm tiền', 'FUR', 'Chiếc', 18_000_000, 'FIXED_ASSET', 'CENTRALIZED'],
  ['HH-CHR-01', 'Ghế văn phòng', 'FUR', 'Chiếc', 2_600_000, 'TOOLS_EQUIPMENT', 'UNIT_SELF'],
  ['HH-OFF-01', 'Văn phòng phẩm theo định mức (gói/người/quý)', 'OFF', 'Gói', 450_000, 'OTHER', 'UNIT_SELF'],
  ['HH-SW-01', 'Bản quyền Microsoft 365 (thuê bao/người/năm)', 'IT-SW', 'Bản quyền', 5_400_000, 'SOFTWARE', 'CENTRALIZED'],
];

export async function seedDemoCatalogue(c: C): Promise<{ items: number; plans: number }> {
  if ((await c.query('SELECT 1 FROM catalog_items LIMIT 1')).rowCount) return { items: 0, plans: 0 };
  const users = new Map<string, string>((await c.query('SELECT id, username FROM users')).rows.map((r) => [r.username, r.id]));
  const U = (n: string) => { const v = users.get(n); if (!v) throw new Error(`Demo user ${n} missing`); return v; };
  const cat = new Map<string, string>((await c.query('SELECT id, code FROM categories')).rows.map((r) => [r.code, r.id]));
  const dept = new Map<string, string>((await c.query('SELECT id, code FROM departments')).rows.map((r) => [r.code, r.id]));
  const year = new Date().getUTCFullYear();
  const itemId = new Map<string, string>();
  for (const [code, name, catCode, uom, price, cls, mode] of ITEMS) {
    const pic = catCode.startsWith('IT') ? 'buyer1' : 'buyer3';
    const r = await c.query(
      `INSERT INTO catalog_items (code, name, category_id, uom, reference_price, asset_class, purchase_mode, procurement_pic_id, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
      [code, name, cat.get(catCode) ?? null, uom, price, cls, mode, U(pic), U('proc.admin')]);
    itemId.set(code, r.rows[0].id);
  }
  for (const y of [year, year + 1]) {
    const pc = await c.query(
      `INSERT INTO procurement_catalogues (fiscal_year, name, status, created_by, updated_by, submitted_by, approved_by, approved_at)
       VALUES ($1,$2,'APPROVED',$3,$3,$3,$4,now()) RETURNING id`,
      [y, `Hạng mục mua sắm năm ${y}`, U('proc.admin'), U('manager')]);
    for (const [i, [code, , , , price]] of ITEMS.entries()) {
      const scope = code === 'HH-CNT-01' ? 'BRANCH' : code === 'HH-DES-01' ? 'BRANCH' : 'ALL';
      // Năm sau: đơn giá dự kiến tăng 3% (làm tròn nghìn đồng)
      const p = y === year ? price : Math.round((price * 1.03) / 1000) * 1000;
      await c.query('INSERT INTO procurement_catalogue_items (catalogue_id, catalog_item_id, unit_scope, unit_price, sort_order) VALUES ($1,$2,$3,$4,$5)',
        [pc.rows[0].id, itemId.get(code), scope, p, i + 1]);
    }
  }
  // Dòng kế hoạch năm sau đăng ký theo hàng hoá chuẩn
  const lines: [string, string, number, string, string, string][] = [
    // người lập, mã hàng, số lượng, trạng thái, đơn vị, lý do
    ['requestor', 'HH-LAP-01', 25, 'UNIT_REVIEW', 'IT', 'Thay thế máy tính xách tay hết khấu hao cho cán bộ Khối CNTT'],
    ['requestor', 'HH-MON-01', 40, 'UNIT_REVIEW', 'IT', 'Trang bị màn hình phụ cho nhóm vận hành 24/7'],
    ['requestor', 'HH-SW-01', 120, 'SUBMITTED', 'IT', 'Gia hạn bản quyền Microsoft 365 cho Khối CNTT'],
    ['proc.admin', 'HH-PRN-01', 15, 'SUBMITTED', 'ADM', 'Bổ sung máy in cho các phòng ban Hội sở'],
    ['proc.admin', 'HH-CHR-01', 60, 'SUBMITTED', 'ADM', 'Thay ghế văn phòng tầng 5-7 Hội sở'],
  ];
  let n = 0;
  const priceOf = async (code: string) => (await c.query(
    `SELECT pci.unit_price FROM procurement_catalogue_items pci JOIN procurement_catalogues pc ON pc.id = pci.catalogue_id
      WHERE pc.fiscal_year = $1 AND pci.catalog_item_id = $2 ORDER BY (pci.unit_scope = 'ALL') LIMIT 1`, [year + 1, itemId.get(code)])).rows[0].unit_price;
  const counter = await c.query(`SELECT last_no FROM code_counters WHERE kind = 'plan' AND year = $1`, [year + 1]);
  let last = Number(counter.rows[0]?.last_no ?? 0);
  for (const [user, code, qty, status, d, reason] of lines) {
    const item = ITEMS.find((x) => x[0] === code)!;
    const price = await priceOf(code);
    last++;
    await c.query(
      `INSERT INTO plan_items (code, fiscal_year, name, department_id, category_id, expense_type, plan_type, planned_quantity, currency, fx_rate_to_vnd,
                               proposed_amount, priority, pic_id, status, created_by, updated_by, catalog_item_id, unit_price, justification, asset_class,
                               purchase_mode, submitted_at, unit_confirmed_by, unit_confirmed_at)
       VALUES ($1,$2,$3,$4,$5,$6,'PLANNED',$7,'VND',1,$8::numeric * $7,'normal',$9,$10,$11,$11,$12,$8,$13,$14,$15,now(),$16, CASE WHEN $16::uuid IS NULL THEN NULL ELSE now() END)`,
      [`PL-${year + 1}-${String(last).padStart(4, '0')}`, year + 1, item[1], dept.get(d), cat.get(item[2]) ?? null,
       item[5] === 'FIXED_ASSET' ? 'CAPEX' : 'OPEX', qty, price, U(item[2].startsWith('IT') ? 'buyer1' : 'buyer3'), status, U(user),
       itemId.get(code), reason, item[5], item[6], status === 'SUBMITTED' && user === 'requestor' ? U('unit.head') : null]);
    n++;
  }
  await c.query(`INSERT INTO code_counters (kind, year, last_no) VALUES ('plan', $1, $2) ON CONFLICT (kind, year) DO UPDATE SET last_no = GREATEST(code_counters.last_no, EXCLUDED.last_no)`, [year + 1, last]);
  await writeAudit(c, { actorUsername: 'system', action: 'system.seed_demo_catalogue', entity: 'system', after: { items: ITEMS.length, plans: n } });
  return { items: ITEMS.length, plans: n };
}
