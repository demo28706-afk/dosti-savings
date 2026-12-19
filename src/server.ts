import cron from 'node-cron';
import { buildApp } from './app';
import { loadEnv } from './config/env';
import { disconnectPrisma, getPrisma } from './db/client';
import { KARACHI_TZ } from './utils/time';

async function main() {
  const env = loadEnv();
  const prisma = getPrisma();

  const { app, reminders } = await buildApp(env, { prisma });

  // Schedule automated Asia/Karachi reminder check every minute
  // Each member's individual reminder_time and last_sent_date_pkt prevent duplicates.
  let cronTask: cron.ScheduledTask | null = null;
  if (env.ENABLE_SCHEDULER) {
    cronTask = cron.schedule(
      '* * * * *',
      async () => {
        try {
          const summary = await reminders.runDueReminders(new Date());
          if (summary.sentFreeform > 0 || summary.sentTemplate > 0 || summary.failed > 0) {
            app.log.info({ summary }, 'Reminder scheduler cycle finished');
          }
        } catch (err) {
          app.log.error({ err }, 'Reminder scheduler cycle failed');
        }
      },
      { timezone: KARACHI_TZ }
    );
    app.log.info({ timezone: KARACHI_TZ }, 'Automated daily reminder scheduler started');
  }

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutting down gracefully...');
    cronTask?.stop();
    await app.close();
    await disconnectPrisma();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: env.PORT, host: env.HOST });
  app.log.info(
    { port: env.PORT, host: env.HOST, env: env.NODE_ENV },
    'Dosti Savings server listening'
  );
}

main().catch((err) => {
  console.error('Fatal startup error:', err instanceof Error ? err.message : err);
  process.exit(1);
});

