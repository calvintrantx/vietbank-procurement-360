#!/usr/bin/env node
/**
 * Đóng gói app Microsoft 365 Copilot (Declarative Agent + API plugin) từ appPackage/ -> dist/procurement360-copilot.zip.
 * Thay các chỗ ${{TEN}} bằng biến môi trường; không có secret nào trong gói (client secret nằm trong Teams Developer Portal
 * / OAuth plugin vault, chỉ có reference id ở đây). Dừng nếu còn chỗ trống chưa điền.
 *
 *   TEAMS_APP_ID=<guid> APP_BASE_URL=https://procurement.vietbank.example ENTRA_TENANT_ID=<guid> \
 *   API_SCOPE=api://<api-client-id>/Procurement.Read OAUTH_REFERENCE_ID=<id từ Developer Portal> node build-package.mjs
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, 'appPackage');
const out = join(here, 'dist', 'package');
const env = { ...process.env };
env.API_BASE_URL ??= env.APP_BASE_URL;
if (env.API_BASE_URL) env.API_HOST ??= new URL(env.API_BASE_URL).host;

const required = ['TEAMS_APP_ID', 'APP_BASE_URL', 'API_BASE_URL', 'API_HOST', 'ENTRA_TENANT_ID', 'API_SCOPE', 'OAUTH_REFERENCE_ID'];
const missing = required.filter((k) => !env[k]);
if (missing.length) {
  console.error(`Thiếu biến môi trường: ${missing.join(', ')}`);
  process.exit(1);
}
for (const k of ['APP_BASE_URL', 'API_BASE_URL']) {
  if (!env[k].startsWith('https://')) { console.error(`${k} phải là https:// (Copilot chỉ gọi API qua HTTPS công khai)`); process.exit(1); }
  env[k] = env[k].replace(/\/+$/, '');
}

const fill = (text) => text.replace(/\$\{\{([A-Z_]+)\}\}/g, (_, k) => env[k] ?? `\${{${k}}}`);
rmSync(join(here, 'dist'), { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const instructions = readFileSync(join(src, 'instruction.txt'), 'utf8').trim();
if (instructions.length > 8000) { console.error('instruction.txt vượt 8000 ký tự (giới hạn của Declarative Agent)'); process.exit(1); }
for (const f of ['manifest.json', 'declarativeAgent.json', 'ai-plugin.json', 'openapi.json']) {
  let text = fill(readFileSync(join(src, f), 'utf8'));
  if (f === 'declarativeAgent.json') {
    const j = JSON.parse(text);
    j.instructions = instructions;
    text = JSON.stringify(j, null, 2);
  }
  JSON.parse(text);
  const left = text.match(/\$\{\{[A-Z_]+\}\}/g);
  if (left) { console.error(`${f}: còn chỗ trống ${[...new Set(left)].join(', ')}`); process.exit(1); }
  writeFileSync(join(out, f), text);
}
for (const f of ['color.png', 'outline.png']) copyFileSync(join(src, f), join(out, f));
const zip = join(here, 'dist', 'procurement360-copilot.zip');
try {
  execFileSync('zip', ['-j', '-q', zip, ...['manifest.json', 'declarativeAgent.json', 'ai-plugin.json', 'openapi.json', 'color.png', 'outline.png'].map((f) => join(out, f))]);
  console.log(`Đã tạo ${zip}`);
} catch {
  console.log(`Không có lệnh zip. Nén các tệp trong ${out} (không kèm thư mục) thành một file .zip, ví dụ PowerShell:\n  Compress-Archive -Path "${out}\\*" -DestinationPath procurement360-copilot.zip`);
}
