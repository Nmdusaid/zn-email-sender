import { config, configProblems, googleConfigured } from './config.js';
import { createApp } from './app.js';
import { sendQueue } from './campaigns/queue.js';
import { closeDb, openDb } from './db.js';
import { log } from './logger.js';
import { startMaintenance } from './maintenance.js';

const problems = configProblems();
if (problems.length) {
  for (const p of problems) log.error(`Configuration problem: ${p}`);
  log.error('Fix the problems above in your .env file, then start the server again. Tip: run `npm run doctor` for a full setup check.');
  process.exit(1);
}
if (!googleConfigured()) {
  log.warn('Google OAuth is not configured yet: you can sign in, but Gmail cannot be connected until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.');
}

openDb();
const app = createApp();
const server = app.listen(config.port, config.host, () => {
  log.info(`ZN Synergies Smart Email Sender API listening on http://${config.host}:${config.port}`, { appBaseUrl: config.appBaseUrl });
});
sendQueue.start();
startMaintenance();

function shutdown(signal: string) {
  log.info(`Received ${signal}, shutting down`);
  sendQueue.stop();
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
