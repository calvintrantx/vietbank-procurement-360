/**
 * Sinh lại mục 3 (ma trận quyền × vai trò), mục 4 (danh sách vai trò) và mục 6 (SoD) của docs/03-permission-matrix.md
 * từ nguồn sự thật backend/src/core/rbac/catalog.ts. Các mục khác giữ nguyên.
 *   cd backend && npx tsx scripts/gen-permission-matrix.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERMISSIONS, ROLES, SOD_CONFLICTS } from '../src/core/rbac/catalog.js';

const docPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/03-permission-matrix.md');
const SC: Record<string, string> = { all: 'ALL', department: 'DEPT', team: 'TEAM', own: 'OWN', granted: 'GRANT' };

const matrix = [
  `| Quyền | Mô tả | ${ROLES.map((r) => r.code).join(' | ')} |`,
  `|---|---|${ROLES.map(() => ':-:').join('|')}|`,
  ...PERMISSIONS.map((p) => `| \`${p.code}\` | ${p.description} | ${ROLES.map((r) => SC[r.permissions[p.code] ?? ''] ?? '—').join(' | ')} |`),
].join('\n');
const roles = [
  '| Mã | Tên (VI) | Tên (EN) | Trách nhiệm | Số quyền |', '|---|---|---|---|:-:|',
  ...ROLES.map((r) => `| ${r.code} | ${r.name_vi} | ${r.name_en} | ${r.description} | ${Object.keys(r.permissions).length} |`),
].join('\n');
const sod = ['| Vai trò A | Vai trò B |', '|---|---|', ...SOD_CONFLICTS.map(([a, b]) => `| ${a} | ${b} |`)].join('\n');

function replaceTable(doc: string, heading: RegExp, table: string): string {
  const m = heading.exec(doc);
  if (!m) throw new Error(`Không tìm thấy mục ${heading}`);
  const start = doc.indexOf('\n|', m.index);
  let end = start + 1;
  const lines = doc.slice(start + 1).split('\n');
  for (const l of lines) { if (!l.startsWith('|')) break; end += l.length + 1; }
  return doc.slice(0, start + 1) + table + '\n' + doc.slice(end);
}

let doc = readFileSync(docPath, 'utf8');
doc = replaceTable(doc, /^## 3\. .*$/m, matrix);
doc = replaceTable(doc, /^## 4\. .*$/m, roles);
doc = replaceTable(doc, /^## 6\. .*$/m, sod);
writeFileSync(docPath, doc);
console.log(`Đã sinh lại: ${PERMISSIONS.length} quyền, ${ROLES.length} vai trò, ${SOD_CONFLICTS.length} cặp SoD`);
