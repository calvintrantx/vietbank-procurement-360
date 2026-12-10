import type { FastifyPluginAsyncTypebox as FastifyPluginAsync } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { auditCtx, me } from '../../app.js';
import { lit } from '../../core/schemas.js';
import { withTx } from '../../db/pool.js';
import { attentionFor, getPrefs, setPrefs, withReasons } from './service.js';

/** "Việc cần chú ý": mọi người dùng đã đăng nhập; từng loại việc tự kiểm tra quyền đọc của module gốc. */
const routes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  app.addHook('onRequest', app.authenticate);

  app.get('/', {
    schema: { tags: ['attention'], querystring: Type.Object({ lang: Type.Optional(lit(['vi', 'en'] as const)) }) },
  }, async (req) => withReasons(await attentionFor(db, me(req)), req.query.lang ?? 'vi'));

  app.get('/preferences', { schema: { tags: ['attention'] } }, async (req) => getPrefs(db, me(req)));

  app.put('/preferences', {
    schema: { tags: ['attention'], body: Type.Object({ digest_enabled: Type.Boolean() }, { additionalProperties: false }) },
  }, async (req) => {
    const p = me(req);
    return withTx(db, (c) => setPrefs(c, p, req.body, auditCtx(req)));
  });
};

export default routes;
