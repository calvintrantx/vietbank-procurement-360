import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db/pool.js';

export const PASSWORD = 'Demo@Vbp360!2026';
export const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://vbp:devpass_local_only@localhost:5432/vbp360_test';

export interface Ctx {
  app: FastifyInstance;
  pool: pg.Pool;
  token: (username: string) => Promise<string>;
  api: (username: string, method: string, url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
  userId: (username: string) => Promise<string>;
  upload: (username: string, fields: Record<string, string>, filename: string, content: Buffer, url?: string) => Promise<{ status: number; body: any }>;
}

export async function createCtx(overrides: Record<string, string> = {}): Promise<Ctx> {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DB_URL,
    JWT_SECRET: 'test-secret-0123456789-abcdefghijklmnopqrstuvwxyz',
    LOGIN_RATE_LIMIT_PER_MIN: '10000',
    DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    DOCUMENT_STORAGE_DIR: path.join(os.tmpdir(), 'vbp360-test-documents'),
    ...overrides,
  });
  const pool = createPool(TEST_DB_URL);
  const app = await buildApp(config, pool);
  await app.ready();
  const cache = new Map<string, string>();
  const token = async (username: string) => {
    if (cache.has(username)) return cache.get(username)!;
    const r = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username, password: PASSWORD } });
    if (r.statusCode !== 200) throw new Error(`login ${username} failed: ${r.statusCode} ${r.body}`);
    const t = r.json().accessToken as string;
    cache.set(username, t);
    return t;
  };
  const api: Ctx['api'] = async (username, method, url, payload) => {
    const r = await app.inject({
      method: method as any, url, payload: payload as any,
      headers: { authorization: `Bearer ${await token(username)}` },
    });
    return { status: r.statusCode, body: r.body ? safeJson(r.body) : null };
  };
  const userId = async (username: string) => (await pool.query('SELECT id FROM users WHERE username = $1', [username])).rows[0].id as string;
  const upload: Ctx['upload'] = async (username, fields, filename, content, url = '/api/v1/documents') => {
    const boundary = `----vbp360test${Math.random().toString(16).slice(2)}`;
    const chunks: Buffer[] = [];
    for (const [k, v] of Object.entries(fields)) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`));
    chunks.push(content, Buffer.from(`\r\n--${boundary}--\r\n`));
    const r = await app.inject({
      method: 'POST', url, payload: Buffer.concat(chunks),
      headers: { authorization: `Bearer ${await token(username)}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    return { status: r.statusCode, body: r.body ? safeJson(r.body) : null };
  };
  return { app, pool, token, api, userId, upload };
}

function safeJson(s: string) {
  try { return JSON.parse(s); } catch { return s; }
}

export async function closeCtx(ctx: Ctx) {
  await ctx.app.close();
  await ctx.pool.end();
}

export const isoDate = (offsetDays = 0) => {
  const d = new Date(); d.setUTCDate(d.getUTCDate() + offsetDays); return d.toISOString().slice(0, 10);
};

export const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
