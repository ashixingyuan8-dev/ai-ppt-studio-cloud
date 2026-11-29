import { createCloudApp } from '../netlify/lib/cloud-app.js';
import { ensureSchema } from '../netlify/lib/cloud-db.js';
import { ensureStorage } from '../netlify/lib/cloud-storage.js';
import { recoverInterruptedJobs } from '../netlify/lib/cloud-service.js';

const port = Number(process.env.PORT || 10000);
const app = createCloudApp();

async function main() {
  await ensureSchema();
  await ensureStorage();
  const recovered = await recoverInterruptedJobs();
  if (recovered.resumed || recovered.failedOutlines) {
    console.log(
      `[startup] recovered ${recovered.resumed} generation job(s), failed ${recovered.failedOutlines} interrupted outline(s)`,
    );
  }
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`AI PPT Studio cloud API listening on ${port}`);
  });
  const shutdown = (signal: string) => {
    console.log(`[shutdown] ${signal}`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error) => {
  console.error('[startup]', error);
  process.exit(1);
});
