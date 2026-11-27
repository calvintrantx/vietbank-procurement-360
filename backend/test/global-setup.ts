/**
 * Tạo database kiểm thử sạch cho mỗi lần chạy: drop + create + migrate + seed tham chiếu + dữ liệu giả lập.
 * Unit test không cần DB; nếu chỉ chạy unit (không có TEST_DATABASE_URL hợp lệ) thì bỏ qua.
 */
import pg from 'pg';
import { createPool, withTx } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { seedDemo, seedReference } from '../src/db/seed.js';
import { seedDemoV2 } from '../src/db/seed-demo-v2.js';
import { seedDemoIntakeSla } from '../src/db/seed-demo-sla.js';
import { seedDemoCatalogue } from '../src/db/seed-demo-catalogue.js';

export const TEST_PASSWORD = 'Demo@Vbp360!2026';

export default async function setup() {
  if (process.env.SKIP_DB_SETUP === 'true') return;
  const url = process.env.TEST_DATABASE_URL ?? 'postgres://vbp:devpass_local_only@localhost:5432/vbp360_test';
  const u = new URL(url);
  const dbName = u.pathname.slice(1);
  if (!/_test$/.test(dbName)) throw new Error('Refusing to reset a database whose name does not end with _test');
  const adminUrl = new URL(url);
  adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();
  const pool = createPool(url);
  await migrate(pool);
  await withTx(pool, async (c) => {
    await seedReference(c);
    await seedDemo(c, TEST_PASSWORD);
    await seedDemoV2(c, TEST_PASSWORD);
    await seedDemoIntakeSla(c);
    await seedDemoCatalogue(c);
  });
  await pool.end();
  process.env.TEST_DATABASE_URL = url;
}
