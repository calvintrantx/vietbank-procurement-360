import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';

let ctx: Ctx;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await closeCtx(ctx); });

const list = async (u: string, qs = '') => ctx.api(u, 'GET', `/api/v1/prs?page_size=200${qs}`);

describe('RBAC: record-level scope (own / team / granted / all)', () => {
  it('Purchaser only sees PRs where they participate', async () => {
    const id = await ctx.userId('buyer3');
    const r = await list('buyer3');
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeGreaterThan(0);
    for (const pr of r.body.items) {
      expect([pr.pic_id, pr.backup_pic_id, pr.created_by, pr.requester_id]).toContain(id);
    }
  });

  it('IDOR/BOLA: Purchaser gets 404 for a PR outside their scope', async () => {
    const all = (await list('manager')).body.items;
    const b3 = await ctx.userId('buyer3');
    const foreign = all.find((p: any) => ![p.pic_id, p.backup_pic_id, p.created_by, p.requester_id].includes(b3));
    const r = await ctx.api('buyer3', 'GET', `/api/v1/prs/${foreign.id}`);
    expect(r.status).toBe(404);
    const patch = await ctx.api('buyer3', 'PATCH', `/api/v1/prs/${foreign.id}`, { version: foreign.version, progress: 99 });
    expect(patch.status).toBe(404);
  });

  it('Team Lead sees the whole team but not other teams', async () => {
    const lead = (await list('lead.it')).body.items;
    const manager = (await list('manager')).body.items;
    expect(lead.length).toBeLessThan(manager.length);
    const team = await ctx.pool.query(`SELECT id FROM users WHERE team_id = (SELECT id FROM teams WHERE code = 'PROC-IT')`);
    const ids = new Set(team.rows.map((x) => x.id));
    for (const pr of lead) expect(ids.has(pr.pic_id) || ids.has(pr.backup_pic_id) || ids.has(pr.created_by)).toBe(true);
  });

  it('Guest only sees explicitly granted PRs, with financial fields masked', async () => {
    const r = await list('guest');
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(3);
    for (const pr of r.body.items) {
      expect(pr.budget_amount).toBeNull();
      expect(pr.budget_amount_vnd).toBeNull();
      expect(pr.masked_fields).toContain('budget_amount');
    }
  });

  it('Admin has no access to PR data, approvals or audit by default', async () => {
    expect((await list('admin')).status).toBe(403);
    expect((await ctx.api('admin', 'GET', '/api/v1/audit-logs')).status).toBe(403);
    expect((await ctx.api('admin', 'GET', '/api/v1/dashboard/summary')).status).toBe(403);
  });

  it('Legal sees PRs but not financial fields (field-level security)', async () => {
    const r = await list('legal');
    expect(r.status).toBe(200);
    expect(r.body.items.every((p: any) => p.budget_amount === null)).toBe(true);
    expect((await ctx.api('legal', 'GET', '/api/v1/prs?sort=budget')).status).toBe(400);
  });

  it('Confidential PRs are hidden from Finance and Legal but visible to Auditor/Director and participants', async () => {
    const conf = await ctx.pool.query('SELECT id FROM purchase_requests WHERE is_confidential LIMIT 1');
    const id = conf.rows[0].id;
    expect((await ctx.api('finance', 'GET', `/api/v1/prs/${id}`)).status).toBe(404);
    expect((await ctx.api('legal', 'GET', `/api/v1/prs/${id}`)).status).toBe(404);
    expect((await ctx.api('auditor', 'GET', `/api/v1/prs/${id}`)).status).toBe(200);
    expect((await ctx.api('director', 'GET', `/api/v1/prs/${id}`)).status).toBe(200);
    const pic = await ctx.pool.query('SELECT u.username FROM purchase_requests p JOIN users u ON u.id = p.pic_id WHERE p.id = $1', [id]);
    expect((await ctx.api(pic.rows[0].username, 'GET', `/api/v1/prs/${id}`)).status).toBe(200);
  });

  it('Auditor is read-only', async () => {
    const pr = (await list('auditor')).body.items.find((p: any) => p.status === 'RFQ');
    const r = await ctx.api('auditor', 'PATCH', `/api/v1/prs/${pr.id}`, { version: pr.version, progress: 50 });
    expect(r.status).toBe(403);
    expect((await ctx.api('auditor', 'POST', '/api/v1/prs', { title: 'Test PR', pr_type: 'it', expense_type: 'OPEX' })).status).toBe(403);
  });

  it('dashboard numbers respect scope', async () => {
    const m = await ctx.api('manager', 'GET', '/api/v1/dashboard/summary');
    const b = await ctx.api('buyer1', 'GET', '/api/v1/dashboard/summary');
    expect(m.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body.pr.active).toBeLessThan(m.body.pr.active);
  });
});

describe('RBAC: user administration & Segregation of Duties', () => {
  it('Purchaser cannot manage users', async () => {
    const r = await ctx.api('buyer1', 'POST', '/api/v1/users', { username: 'tester1', email: 'x1@demo.local', full_name: 'X', password: 'Strong@Pass2026', roles: ['GUEST'] });
    expect(r.status).toBe(403);
  });

  it('Admin creates users but SoD conflicts are rejected', async () => {
    const bad = await ctx.api('admin', 'POST', '/api/v1/users', { username: 'tester2', email: 'x2@demo.local', full_name: 'X2', password: 'Strong@Pass2026', roles: ['ADMIN', 'DIRECTOR'] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('SOD_CONFLICT');
    const weak = await ctx.api('admin', 'POST', '/api/v1/users', { username: 'tester3', email: 'x3@demo.local', full_name: 'X3', password: 'weakpass', roles: ['GUEST'] });
    expect(weak.body.error.code).toBe('WEAK_PASSWORD');
    const ok = await ctx.api('admin', 'POST', '/api/v1/users', { username: 'new.buyer', email: 'nb@demo.local', full_name: 'New Buyer', password: 'Strong@Pass2026', roles: ['PURCHASER'] });
    expect(ok.status).toBe(201);
    const dup = await ctx.api('admin', 'POST', '/api/v1/users', { username: 'NEW.BUYER', email: 'nb2@demo.local', full_name: 'Dup', password: 'Strong@Pass2026', roles: ['PURCHASER'] });
    expect(dup.status).toBe(409);
  });

  it('Admin cannot change their own roles (no self privilege escalation)', async () => {
    const id = await ctx.userId('admin');
    const r = await ctx.api('admin', 'PATCH', `/api/v1/users/${id}`, { roles: ['ADMIN', 'AUDITOR'] });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('SELF_PRIVILEGE_CHANGE');
  });

  it('disabled users lose access immediately (permissions re-read every request)', async () => {
    const token = await ctx.token('contract.owner');
    const id = await ctx.userId('contract.owner');
    expect((await ctx.api('admin', 'PATCH', `/api/v1/users/${id}`, { status: 'disabled' })).status).toBe(200);
    const r = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: `Bearer ${token}` } });
    expect(r.statusCode).toBe(401);
    await ctx.api('admin', 'PATCH', `/api/v1/users/${id}`, { status: 'active' });
  });

  it('exposes the permission matrix', async () => {
    const r = await ctx.api('manager', 'GET', '/api/v1/roles');
    expect(r.status).toBe(200);
    expect(r.body.roles.map((x: any) => x.code)).toContain('CONTRACT_OWNER');
    expect(r.body.roles.find((x: any) => x.code === 'ADMIN').permissions['pr.approve']).toBeUndefined();
  });
});

describe('input validation & injection resistance', () => {
  it('rejects malformed ids and unknown fields gracefully', async () => {
    expect((await ctx.api('manager', 'GET', '/api/v1/prs/not-a-uuid')).status).toBe(400);
    expect((await ctx.api('manager', 'GET', '/api/v1/prs?status=HACKED')).status).toBe(400);
    expect((await ctx.api('manager', 'GET', '/api/v1/prs?sort=id;DROP TABLE users')).status).toBe(400);
  });
  it('treats SQL meta-characters in search as data', async () => {
    const r = await ctx.api('manager', 'GET', `/api/v1/prs?q=${encodeURIComponent("' OR 1=1 --")}`);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(0);
    const users = await ctx.pool.query('SELECT count(*)::int AS n FROM users');
    expect(users.rows[0].n).toBeGreaterThan(10);
  });
});
