import dgram from 'node:dgram';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeCtx, createCtx, type Ctx } from '../helpers.js';
import {
  DISCOVERY_PROBE, buildDiscoveryReply, isDiscoveryProbe, isDiscoverySettingOn, startDiscoveryResponder, type DiscoveryResponder,
} from '../../src/modules/discovery/responder.js';
import { loadConfig } from '../../src/config.js';

// Nút "Tìm máy chủ": máy chủ trả lời gói UDP trong LAN, chỉ có tên + phiên bản; tắt được bằng .env hoặc Maker-Checker.
let ctx: Ctx;
let responder: DiscoveryResponder;
beforeAll(async () => {
  ctx = await createCtx();
  responder = await startDiscoveryResponder({
    port: 0, address: '127.0.0.1',
    info: { name: 'VB Floor 10 laptop', version: '0.2.3', port: 8080, apiPath: '/api/v1' },
    isEnabled: () => isDiscoverySettingOn(ctx.pool),
  });
});
afterAll(async () => {
  await responder.close();
  await closeCtx(ctx);
});

/** Gửi một gói tới máy chủ, gom các trả lời trong `ms`. */
async function probe(payload: string, ms = 600): Promise<any[]> {
  const sock = dgram.createSocket('udp4');
  const replies: any[] = [];
  sock.on('message', (m) => replies.push(JSON.parse(m.toString('utf8'))));
  await new Promise<void>((r) => sock.bind(0, '127.0.0.1', () => r()));
  sock.send(Buffer.from(payload), responder.port(), '127.0.0.1');
  await new Promise((r) => setTimeout(r, ms));
  sock.close();
  return replies;
}

const MS = '/api/v1/master/control-settings';

describe('LAN discovery responder', () => {
  it('answers the probe with only app id, name, version, port and API path', async () => {
    const replies = await probe(DISCOVERY_PROBE);
    expect(replies).toEqual([{ app: 'vbp360', name: 'VB Floor 10 laptop', version: '0.2.3', port: 8080, apiPath: '/api/v1' }]);
  });

  it('ignores anything that is not the exact probe', async () => {
    expect(await probe('hello')).toEqual([]);
    expect(await probe(DISCOVERY_PROBE + ' x'.repeat(40))).toEqual([]);
    expect(isDiscoveryProbe(Buffer.from(` ${DISCOVERY_PROBE}\n`))).toBe(true);
  });

  it('strips unexpected characters from the advertised name', () => {
    const r = JSON.parse(buildDiscoveryReply({ name: 'Máy <script>"x"', version: '0.2.3', port: 8080, apiPath: '/api/v1' }).toString('utf8'));
    expect(r.name).toBe('Máy scriptx');
  });

  it('admin turns it off only through maker-checker; then the server stays silent', async () => {
    const list = await ctx.api('admin', 'GET', MS);
    expect(list.body.settings.map((s: any) => s.key)).toContain('network.discovery_enabled');
    const prop = await ctx.api('admin', 'POST', `${MS}/proposals`, { setting_key: 'network.discovery_enabled', new_value: false, reason: 'Kiểm thử tắt tìm máy chủ' });
    expect(prop.status, JSON.stringify(prop.body)).toBe(200);
    expect(await probe(DISCOVERY_PROBE)).toHaveLength(1); // chưa duyệt -> chưa có hiệu lực
    expect((await ctx.api('director', 'POST', `${MS}/proposals/${prop.body.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect(await probe(DISCOVERY_PROBE)).toEqual([]);
    const back = await ctx.api('admin', 'POST', `${MS}/proposals`, { setting_key: 'network.discovery_enabled', new_value: true, reason: 'Bật lại sau kiểm thử' });
    expect((await ctx.api('director', 'POST', `${MS}/proposals/${back.body.id}/decision`, { decision: 'approve' })).status).toBe(200);
    expect(await probe(DISCOVERY_PROBE)).toHaveLength(1);
  });

  it('config: DISCOVERY_ENABLED=false is the hard switch; SERVER_NAME overrides the host name', () => {
    const base = { DATABASE_URL: 'postgres://x/y', JWT_SECRET: 'x'.repeat(40) };
    expect(loadConfig(base).discovery.enabled).toBe(true);
    expect(loadConfig({ ...base, DISCOVERY_ENABLED: 'false' }).discovery.enabled).toBe(false);
    expect(loadConfig({ ...base, SERVER_NAME: 'VB Floor 10', DISCOVERY_PORT: '50000' }).discovery).toEqual({ enabled: true, port: 50000, serverName: 'VB Floor 10' });
  });
});
