/**
 * Seed CLI.
 *   npm run seed            -> dữ liệu tham chiếu + Admin ban đầu (SEED_ADMIN_PASSWORD)
 *   npm run seed -- --demo  -> thêm DỮ LIỆU GIẢ LẬP (SEED_DEMO_PASSWORD), từ chối chạy khi NODE_ENV=production
 */
import { createPool, withTx } from './pool.js';
import { migrate } from './migrate.js';
import { seedDemo, seedInitialAdmin, seedReference } from './seed.js';
import { seedDemoV2 } from './seed-demo-v2.js';
import { seedDemoIntakeSla } from './seed-demo-sla.js';
import { seedDemoCatalogue } from './seed-demo-catalogue.js';
import { checkPasswordPolicy } from '../core/password.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const demo = process.argv.includes('--demo');
const pool = createPool(url);

try {
  await migrate(pool, undefined, console.log);
  await withTx(pool, async (c) => {
    await seedReference(c);
    console.log('Reference data OK');
    if (demo) {
      if (process.env.NODE_ENV === 'production') throw new Error('Refusing to load demo data in production');
      const pw = process.env.SEED_DEMO_PASSWORD;
      if (!pw || checkPasswordPolicy(pw).length) throw new Error('SEED_DEMO_PASSWORD must be set and satisfy the password policy');
      const r = await seedDemo(c, pw);
      console.log(r.users ? `Demo data: ${r.users} users, ${r.prs} PRs, ${r.tasks} tasks` : 'Demo data already present');
      const v2 = await seedDemoV2(c, pw);
      console.log(v2.plans ? `Demo data v0.2: ${v2.plans} plan items, ${v2.ttms} TTMS, ${v2.contracts} contracts, ${v2.payments} payments` : 'Demo data v0.2 already present');
      const catl = await seedDemoCatalogue(c);
      console.log(catl.items ? `Demo catalogue: ${catl.items} items, ${catl.plans} plan lines` : 'Demo catalogue already present');
      const sla = await seedDemoIntakeSla(c);
      console.log(sla.prs ? `Demo intake/SLA: ${sla.prs} PRs, ${sla.pauses} pauses` : 'Demo intake/SLA already present');
    } else {
      const pw = process.env.SEED_ADMIN_PASSWORD;
      if (pw) {
        if (checkPasswordPolicy(pw).length) throw new Error('SEED_ADMIN_PASSWORD does not satisfy the password policy');
        await seedInitialAdmin(c, pw);
        console.log('Initial admin ensured (must change password at first login)');
      }
    }
  });
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
