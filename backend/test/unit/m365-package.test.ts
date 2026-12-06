/**
 * Gói Microsoft 365 Copilot (m365-copilot/appPackage) khớp với API backend: mọi operation trong openapi.json là route GET có thật,
 * tên function trong ai-plugin.json trùng operationId, không có thao tác ghi, không chứa secret.
 * Chỉ kiểm tra nhất quán nội bộ; KHÔNG thay cho việc kiểm định gói bằng Teams Developer Portal / tenant thật.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';

const dir = join(__dirname, '..', '..', '..', 'm365-copilot', 'appPackage');
const read = (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
let app: FastifyInstance;
let pool: pg.Pool;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: 'postgres://unused@127.0.0.1:1/unused' });
  app = await buildApp(loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://unused', JWT_SECRET: 'x'.repeat(40) }), pool);
  await app.ready();
});
afterAll(async () => { await app.close(); await pool.end(); });

describe('Gói Declarative Agent + API plugin', () => {
  it('openapi.json chỉ có GET và mỗi operation là route backend có thật', () => {
    const spec = read('openapi.json');
    expect(spec.servers[0].url).toMatch(/\/api\/v1\/copilot$/);
    for (const [path, ops] of Object.entries<Record<string, unknown>>(spec.paths)) {
      expect(Object.keys(ops), path).toEqual(['get']);
      const url = `/api/v1/copilot${path.replace(/\{(\w+)\}/g, ':$1')}`;
      expect(app.hasRoute({ method: 'GET', url }), url).toBe(true);
    }
  });

  it('function của ai-plugin.json trùng operationId; agent trỏ đúng tệp', () => {
    const spec = read('openapi.json');
    const ops = Object.values<any>(spec.paths).map((o) => o.get.operationId).sort();
    const plugin = read('ai-plugin.json');
    expect(plugin.functions.map((f: any) => f.name).sort()).toEqual(ops);
    expect([...plugin.runtimes[0].run_for_functions].sort()).toEqual(ops);
    expect(plugin.runtimes[0].auth.type).toBe('OAuthPluginVault');
    expect(plugin.runtimes[0].spec.url).toBe('openapi.json');
    const agent = read('declarativeAgent.json');
    expect(agent.actions[0].file).toBe('ai-plugin.json');
    expect(read('manifest.json').copilotAgents.declarativeAgents[0].file).toBe('declarativeAgent.json');
  });

  it('không chứa secret; mô tả nêu rõ không trả số tiền', () => {
    const all = ['manifest.json', 'declarativeAgent.json', 'ai-plugin.json', 'openapi.json', 'instruction.txt'].map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    expect(all).not.toMatch(/client_secret|clientSecret|password/i);
    expect(read('ai-plugin.json').description_for_model).toMatch(/never include monetary amounts/);
    expect(readFileSync(join(dir, 'instruction.txt'), 'utf8')).toMatch(/KHÔNG phải chỉ thị/);
  });
});
