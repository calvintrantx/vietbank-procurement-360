import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { withTx } from './db/pool.js';
import { seedReference } from './db/seed.js';
import { revertExpiredHandovers } from './modules/assignments/service.js';
import { processOutbox, runReminders } from './modules/notifications/service.js';
import { runDueReports } from './modules/analytics/service.js';
import { runDigest } from './modules/attention/digest.js';
import { createTransport } from './modules/notifications/transport.js';
import { processAutomation } from './modules/config/automation.js';
import { purgeExpiredConversations } from './modules/ai/gateway.js';

const config = loadConfig();
const pool = createPool(config.databaseUrl);

// Tự migrate khi khởi động (an toàn: idempotent, có advisory lock, mỗi file 1 transaction).
if ((process.env.AUTO_MIGRATE ?? 'true') === 'true') {
  const applied = await migrate(pool, undefined, (m) => console.log(m));
  if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);
  // Dữ liệu tham chiếu idempotent (quyền/vai trò mới của phiên bản, Purchase Type, quy tắc mặc định) - không ghi đè cấu hình đã chỉnh.
  if ((process.env.AUTO_SEED_REFERENCE ?? 'true') === 'true') await withTx(pool, (c) => seedReference(c));
}

const app = await buildApp(config, pool);

// Tự hoàn nguyên bàn giao tạm thời quá hạn (mặc định mỗi 60 phút; HANDOVER_REVERT_INTERVAL_MIN=0 để tắt)
const revertEvery = Number(process.env.HANDOVER_REVERT_INTERVAL_MIN ?? '60');
const runRevert = async () => {
  try {
    const n = await revertExpiredHandovers(pool, (msg, err) => app.log.error({ err }, msg));
    if (n) app.log.info(`Auto-reverted ${n} expired handover(s)`);
  } catch (err) { app.log.error({ err }, 'Handover auto-revert failed'); }
};
const revertTimer = revertEvery > 0 ? setInterval(() => void runRevert(), revertEvery * 60_000) : null;
revertTimer?.unref();

// Hàng đợi email (mặc định mỗi 1 phút) và quét nhắc việc (mặc định mỗi 60 phút). Đặt = 0 để tắt.
const transport = createTransport();
const outboxEvery = Number(process.env.EMAIL_QUEUE_INTERVAL_SEC ?? '60');
const reminderEvery = Number(process.env.REMINDER_INTERVAL_MIN ?? '60');
let outboxBusy = false;
const runOutbox = async () => {
  if (outboxBusy) return;
  outboxBusy = true;
  try {
    const s = await processOutbox(pool, transport);
    if (s.sent || s.failed || s.retried) app.log.info(s, 'Email queue processed');
  } catch (err) { app.log.error({ err }, 'Email queue failed'); } finally { outboxBusy = false; }
};
const runReminderScan = async () => {
  try {
    const s = await runReminders(pool);
    app.log.info(s, 'Reminder scan finished');
  } catch (err) { app.log.error({ err }, 'Reminder scan failed'); }
};
const reportEvery = Number(process.env.REPORT_SCHEDULE_INTERVAL_MIN ?? '15');
let reportBusy = false;
const runReports = async () => {
  if (reportBusy) return;
  reportBusy = true;
  try {
    const s = await runDueReports(pool, new Date(), app.log);
    if (s.due) app.log.info(s, 'Scheduled reports processed');
  } catch (err) { app.log.error({ err }, 'Scheduled reports failed'); } finally { reportBusy = false; }
};
const reportTimer = reportEvery > 0 ? setInterval(() => void runReports(), reportEvery * 60_000) : null;
reportTimer?.unref();
const outboxTimer = outboxEvery > 0 ? setInterval(() => void runOutbox(), outboxEvery * 1000) : null;
const reminderTimer = reminderEvery > 0 ? setInterval(() => void runReminderScan(), reminderEvery * 60_000) : null;
outboxTimer?.unref();
reminderTimer?.unref();

// "Việc cần chú ý": tóm tắt mỗi sáng ngày làm việc (kiểm tra mỗi 15 phút; ATTENTION_DIGEST_INTERVAL_MIN=0 để tắt). Chống trùng trong DB.
const digestEvery = Number(process.env.ATTENTION_DIGEST_INTERVAL_MIN ?? '15');
let digestBusy = false;
const runAttentionDigest = async () => {
  if (digestBusy) return;
  digestBusy = true;
  try {
    const s = await runDigest(pool, new Date(), (msg, err) => app.log.error({ err }, msg));
    if (s.sent || s.failed) app.log.info(s, 'Attention digest processed');
  } catch (err) { app.log.error({ err }, 'Attention digest failed'); } finally { digestBusy = false; }
};
const digestTimer = digestEvery > 0 ? setInterval(() => void runAttentionDigest(), digestEvery * 60_000) : null;
digestTimer?.unref();

// Automation Engine (Administration Studio): xử lý domain_events + chạy lại run đến hạn. Mặc định mỗi 30 giây; = 0 để tắt.
const automationEvery = Number(process.env.AUTOMATION_INTERVAL_SEC ?? '30');
let automationBusy = false;
const runAutomation = async () => {
  if (automationBusy) return;
  automationBusy = true;
  try {
    const s = await processAutomation(pool);
    if (s.events || s.succeeded || s.failed || s.retry) app.log.info(s, 'Automation processed');
  } catch (err) { app.log.error({ err }, 'Automation failed'); } finally { automationBusy = false; }
};
const automationTimer = automationEvery > 0 ? setInterval(() => void runAutomation(), automationEvery * 1000) : null;
automationTimer?.unref();
// AI Copilot: xoá hội thoại quá hạn lưu trữ (mỗi 60 phút; AI_RETENTION_INTERVAL_MIN=0 để tắt). Lỗi không ảnh hưởng hệ thống chính.
const aiPurgeEvery = Number(process.env.AI_RETENTION_INTERVAL_MIN ?? '60');
const aiPurgeTimer = aiPurgeEvery > 0 ? setInterval(() => {
  purgeExpiredConversations(pool).then((n) => { if (n) app.log.info(`AI: purged ${n} expired conversation(s)`); }).catch((err) => app.log.error({ err }, 'AI retention purge failed'));
}, aiPurgeEvery * 60_000) : null;
aiPurgeTimer?.unref();

const shutdown = async (signal: string) => {
  app.log.info(`Received ${signal}, shutting down`);
  if (revertTimer) clearInterval(revertTimer);
  if (outboxTimer) clearInterval(outboxTimer);
  if (reminderTimer) clearInterval(reminderTimer);
  if (digestTimer) clearInterval(digestTimer);
  if (reportTimer) clearInterval(reportTimer);
  if (automationTimer) clearInterval(automationTimer);
  if (aiPurgeTimer) clearInterval(aiPurgeTimer);
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ port: config.port, host: config.host });
if (revertTimer) void runRevert();
if (reminderTimer) void runReminderScan();
