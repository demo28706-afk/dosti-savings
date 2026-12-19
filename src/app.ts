import fs from 'node:fs';
import path from 'node:path';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import type { PrismaClient } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import type { AppEnv } from './config/env';
import { checkDatabaseHealth } from './db/client';
import { registerAdminRoutes } from './routes/admin.routes';
import { registerWebRoutes } from './routes/web.routes';
import { registerWebhookRoutes } from './routes/webhook.routes';
import { AuthService } from './services/auth.service';
import { ConversationService } from './services/conversation.service';
import { NotificationService } from './services/notification.service';
import { RegistrationService } from './services/registration.service';
import { ReminderService } from './services/reminder.service';
import { SavingsService } from './services/savings.service';
import { SessionService } from './services/session.service';
import { createReceiptStorage, MAX_RECEIPT_BYTES, type ReceiptStorage } from './services/storage.service';
import { WebhookService } from './services/webhook.service';
import { MetaWhatsAppClient, type WhatsAppClient } from './services/whatsapp.service';

export interface AppDependencies {
  prisma: PrismaClient;
  whatsapp?: WhatsAppClient;
  storage?: ReceiptStorage;
  healthCheck?: () => Promise<boolean>;
}

export async function buildApp(
  env: AppEnv,
  deps: AppDependencies
): Promise<{
  app: FastifyInstance;
  reminders: ReminderService;
  registration: RegistrationService;
  auth: AuthService;
}> {
  const app = Fastify({
    trustProxy: env.NODE_ENV === 'production',
    logger: {
      level: env.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers["x-admin-api-key"]', 'req.headers.cookie'],
    },
    bodyLimit: 2 * 1024 * 1024,
  });

  // Preserve exact raw JSON body bytes for Meta HMAC-SHA256 webhook verification
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as { rawBody?: Buffer }).rawBody = body as Buffer;
    try {
      const str = (body as Buffer).toString('utf8');
      done(null, str.length > 0 ? JSON.parse(str) : {});
    } catch (err) {
      done(err as Error);
    }
  });

  await app.register(fastifyCookie);
  await app.register(fastifyMultipart, {
    limits: {
      fileSize: MAX_RECEIPT_BYTES,
      files: 1,
      fields: 10,
    },
  });

  // Rate limiting
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_MS,
  });

  // Security headers
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    return payload;
  });

  const whatsapp = deps.whatsapp ?? new MetaWhatsAppClient(env);
  const storage = deps.storage ?? createReceiptStorage(env);
  const registration = new RegistrationService(deps.prisma);
  const savings = new SavingsService(deps.prisma);
  const auth = new AuthService(deps.prisma, env.WEB_SESSION_DAYS);
  const notifications = new NotificationService(deps.prisma);
  const sessions = new SessionService(deps.prisma, env.CONVERSATION_TTL_MINUTES);
  const conversation = new ConversationService(registration, savings, sessions, whatsapp, storage);
  const webhookService = new WebhookService(deps.prisma, registration, conversation, whatsapp);
  const reminders = new ReminderService(deps.prisma, whatsapp, env);

  // Health endpoint (used by Render / Railway)
  app.get('/health', async (_req, reply) => {
    const dbOk = deps.healthCheck ? await deps.healthCheck() : await checkDatabaseHealth();
    const status = dbOk ? 'ok' : 'degraded';
    return reply.code(dbOk ? 200 : 503).send({
      service: 'dosti-savings',
      status,
      database: dbOk ? 'connected' : 'unavailable',
      timezone: 'Asia/Karachi',
      currency: 'PKR',
      whatsappConfigured: whatsapp.configured,
      receiptStorageConfigured: storage.enabled,
      timestamp: new Date().toISOString(),
    });
  });

  registerWebhookRoutes(app, env, webhookService);
  registerAdminRoutes(app, env, {
    prisma: deps.prisma,
    registration,
    reminders,
    whatsapp,
  });
  registerWebRoutes(app, env, {
    prisma: deps.prisma,
    auth,
    savings,
    notifications,
    storage,
  });

  // Serve built React frontend (single HTTPS domain deployment on Render)
  const frontendDistPath = path.resolve(process.cwd(), 'frontend', 'dist');
  const hasFrontendDist = fs.existsSync(path.join(frontendDistPath, 'index.html'));

  if (hasFrontendDist) {
    await app.register(fastifyStatic, {
      root: frontendDistPath,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((request, reply) => {
      if (
        request.url.startsWith('/api/') ||
        request.url.startsWith('/webhook/') ||
        request.url === '/health'
      ) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  // Safe error handler (never leak stack traces or DB credentials)
  app.setErrorHandler((err, request, reply) => {
    request.log.error({ err }, 'Unhandled HTTP error');
    const httpErr = err as { statusCode?: number; message?: string };
    const statusCode =
      typeof httpErr.statusCode === 'number' && httpErr.statusCode >= 400 && httpErr.statusCode < 600
        ? httpErr.statusCode
        : 500;
    return reply.code(statusCode).send({
      error: statusCode >= 500 ? 'Internal server error' : httpErr.message ?? 'Request error',
    });
  });

  return { app, reminders, registration, auth };
}

