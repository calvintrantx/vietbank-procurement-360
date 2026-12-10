import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';

// Ô "Ghi nhớ mật khẩu" của ứng dụng cài đặt: máy chủ chỉ cho biết có được hiện ô hay không, không lưu mật khẩu.
let ctx: Ctx;
let off: Ctx;
beforeAll(async () => {
  ctx = await createCtx();
  off = await createCtx({ ALLOW_REMEMBER_PASSWORD: 'false' });
});
afterAll(async () => {
  await closeCtx(off);
  await closeCtx(ctx);
});

const options = (c: Ctx) => c.app.inject({ method: 'GET', url: '/api/v1/auth/login-options' });
const MS = '/api/v1/master/control-settings';

describe('GET /auth/login-options (remember password policy)', () => {
  it('is public and allowed by default', async () => {
    const r = await options(ctx);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ rememberPasswordAllowed: true });
  });

  it('server hard switch ALLOW_REMEMBER_PASSWORD=false wins over the DB setting', async () => {
    expect((await options(off)).json()).toEqual({ rememberPasswordAllowed: false });
  });

  it('admin turns it off only through maker-checker, then back on, with audit', async () => {
    const list = await ctx.api('admin', 'GET', MS);
    expect(list.status).toBe(200);
    expect(list.body.settings.map((s: any) => s.key)).toContain('auth.allow_remember_password');
    // không có quyền master.manage thì không đề xuất được
    expect((await ctx.api('buyer1', 'POST', `${MS}/proposals`, { setting_key: 'auth.allow_remember_password', new_value: false, reason: 'Thử nghiệm' })).status).toBe(403);
    const prop = await ctx.api('admin', 'POST', `${MS}/proposals`, { setting_key: 'auth.allow_remember_password', new_value: false, reason: 'Chính sách ATTT: không lưu mật khẩu trên máy' });
    expect(prop.status, JSON.stringify(prop.body)).toBe(200);
    // chưa duyệt thì chưa có hiệu lực; người đề xuất không tự duyệt
    expect((await options(ctx)).json().rememberPasswordAllowed).toBe(true);
    expect((await ctx.api('admin', 'POST', `${MS}/proposals/${prop.body.id}/decision`, { decision: 'approve' })).status).toBe(403);
    expect((await ctx.api('director', 'POST', `${MS}/proposals/${prop.body.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await options(ctx)).json().rememberPasswordAllowed).toBe(false);
    const back = await ctx.api('admin', 'POST', `${MS}/proposals`, { setting_key: 'auth.allow_remember_password', new_value: true, reason: 'Bật lại sau kiểm thử' });
    expect((await ctx.api('director', 'POST', `${MS}/proposals/${back.body.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect((await options(ctx)).json().rememberPasswordAllowed).toBe(true);
    const a = await ctx.pool.query(
      `SELECT count(*)::int AS n FROM audit_logs WHERE action = 'config.control_setting_changed' AND after_data->>'key' = 'auth.allow_remember_password'`);
    expect(a.rows[0].n).toBe(2);
  });
});
