/**
 * Seed CLI.
 *   npm run seed            -> dữ liệu tham chiếu + Admin ban đầu (SEED_ADMIN_PASSWORD)
 *   npm run seed -- --demo  -> thêm DỮ LIỆU GIẢ LẬP (mật khẩu demo: SEED_DEMO_PASSWORD, mặc định demo123456789), từ chối chạy khi NODE_ENV=production
 *   npm run seed -- --reset-demo-passwords -> đặt lại mật khẩu mọi tài khoản demo (@demo.vbp360.local) về mật khẩu demo, có audit
 */
import { createPool, withTx } from './pool.js';
import { migrate } from './migrate.js';
import { seedDemo, seedInitialAdmin, seedReference } from './seed.js';
import { seedDemoV2 } from './seed-demo-v2.js';
import { seedDemoIntakeSla } from './seed-demo-sla.js';
import { seedDemoCatalogue } from './seed-demo-catalogue.js';
import { checkPasswordPolicy } from '../core/password.js';
import { resetDemoPasswords, resolveDemoPassword } from './demo-passwords.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const demo = process.argv.includes('--demo');
const resetDemo = process.argv.includes('--reset-demo-passwords');
const pool = createPool(url);

try {
  await migrate(pool, undefined, console.log);
  await withTx(pool, async (c) => {
    await seedReference(c);
    console.log('Reference data OK');
    if (resetDemo) {
      const n = await resetDemoPasswords(c, resolveDemoPassword());
      console.log(`Demo passwords reset: ${n} demo account(s)`);
    } else if (demo) {
      const pw = resolveDemoPassword();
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
