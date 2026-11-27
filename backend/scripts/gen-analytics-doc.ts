// Sinh docs/09-dashboards-reporting.md từ mã nguồn: npx tsx scripts/gen-analytics-doc.ts > ../docs/09-dashboards-reporting.md
import { DATASETS } from '../src/modules/analytics/datasets.ts';
import { DASHBOARD_TEMPLATES } from '../src/db/seed-dashboards.ts';
const L: string[] = [];
L.push('# 09. Dashboard & Báo cáo (Procurement 360)', '');
L.push('Tài liệu này được sinh tự động từ mã nguồn (`backend/src/modules/analytics/datasets.ts`, `backend/src/db/seed-dashboards.ts`). Không sửa tay: sửa mã rồi sinh lại.', '');
L.push('## 1. Nguyên tắc', '');
L.push('- Không có số liệu cứng: dashboard chỉ lưu cấu hình (nguồn dữ liệu, chiều, chỉ số, bộ lọc, loại biểu đồ, vị trí). Số liệu được truy vấn trực tiếp từ PostgreSQL mỗi lần mở.');
L.push('- Không vượt quyền: mỗi nguồn dữ liệu dùng lại điều kiện phạm vi của module gốc (PR, task, TTMS, hợp đồng, kế hoạch, KPI). Hồ sơ mật chỉ hiện với người có quyền. Chỉ số tiền chỉ cộng các bản ghi người xem được xem giá; nếu không được xem thì trả rỗng (không hiển thị 0).');
L.push('- Không tính trùng: PR cha đã tách PR con không được đếm là đầu việc; ngân sách chỉ cộng PR gốc; dòng hàng tính theo dòng gốc; thanh toán tính đã trả ròng theo đợt.');
L.push('- Truy xuất: mọi điểm dữ liệu drill-down được về danh sách hồ sơ gốc (`POST /api/v1/analytics/drill`).');
L.push('- Xuất dữ liệu (CSV UTF-8, mở bằng Excel) cần quyền `report.export` và được ghi nhật ký `analytics.export`.');
L.push('- Ngày làm việc tính theo lịch làm việc (`calendar.working_days`) và bảng ngày lễ, cùng quy ước với SLA / KPI (đã kiểm thử đối chiếu).', '');
L.push('## 2. API', '');
for (const [m, u, d] of [
  ['GET', '/api/v1/analytics/datasets', 'Danh mục nguồn dữ liệu được dùng, kèm chiều / chỉ số, định nghĩa, công thức, nguồn'],
  ['POST', '/api/v1/analytics/query', 'Truy vấn: dataset, dimensions (có grain year/quarter/month/week/day), measures, filters, having, sort, limit (Top N), compare (so sánh 2 kỳ)'],
  ['POST', '/api/v1/analytics/drill', 'Danh sách hồ sơ gốc của 1 điểm dữ liệu'],
  ['POST', '/api/v1/analytics/export', 'Xuất CSV (quyền report.export)'],
  ['GET / POST / PATCH / DELETE', '/api/v1/analytics/dashboards', 'Dashboard mẫu + tự tạo (sao chép từ mẫu, chia sẻ, sửa bố cục)'],
  ['POST', '/api/v1/analytics/dashboards/:id/data', 'Chạy toàn bộ widget với bộ lọc chung (cross-filter)'],
  ['GET / POST / PATCH / DELETE', '/api/v1/analytics/reports', 'Báo cáo tuỳ chỉnh; chạy ngay; lịch DAILY / WEEKLY / MONTHLY; lịch sử chạy'],
]) L.push(`- \`${m} ${u}\`: ${d}`);
L.push('');
L.push('## 3. Nguồn dữ liệu và chỉ số', '');
for (const ds of Object.values(DATASETS)) {
  L.push(`### ${ds.label[0]} (\`${ds.key}\`)`, '');
  L.push(`${ds.description}`, '');
  L.push(`- Quyền cần có: \`${ds.perm}\` (phạm vi theo vai trò). Nguồn: ${ds.source}. Drill-down tới: \`${ds.drill.entity}\`.`);
  L.push(`- Chiều phân tích: ${Object.entries(ds.dims).map(([k, v]) => `${v.label[0]} (\`${k}\`${v.type === 'date' ? ', theo năm/quý/tháng/tuần/ngày' : ''})`).join('; ')}.`, '');
  L.push('| Chỉ số | Đơn vị | Định nghĩa | Công thức |', '|---|---|---|---|');
  for (const [k, v] of Object.entries(ds.measures)) L.push(`| ${v.label[0]} (\`${k}\`)${v.financial ? ' (tiền)' : ''} | ${v.unit} | ${v.definition.replace(/\|/g, '/')} | ${v.formula.replace(/\|/g, '/')} |`);
  L.push('');
}
L.push('(tiền): chỉ số tiền, chỉ cộng bản ghi người xem được xem giá.', '');
L.push(`## 4. ${DASHBOARD_TEMPLATES.length} dashboard mẫu`, '');
L.push('| # | Mã | Dashboard | Mô tả | Widget (nguồn dữ liệu) |', '|---|---|---|---|---|');
DASHBOARD_TEMPLATES.forEach(([code, vi, , , desc, defs], i) => {
  L.push(`| ${i + 1} | \`${code}\` | ${vi} | ${desc} | ${defs.map((w) => `${w[0]} (${w[3]})`).join('; ')} |`);
});
L.push('', 'Loại biểu đồ hỗ trợ: KPI card, bar, stacked bar, line, area, pie, donut, combo, waterfall, funnel, heatmap, treemap, scatter, gauge, pivot, table, gantt, kanban, calendar (phần vẽ biểu đồ thuộc giao diện Flutter, giai đoạn J).', '');
console.log(L.join('\n'));
