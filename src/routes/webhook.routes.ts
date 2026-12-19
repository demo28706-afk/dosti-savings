import type { FastifyInstance } from 'fastify';
import type { AppEnv } from '../config/env';
import type { WebhookService } from '../services/webhook.service';
import { safeEqualSecret, verifyMetaWebhookSignature } from '../utils/crypto';

export function registerWebhookRoutes(
  app: FastifyInstance,
  env: AppEnv,
  webhookService: WebhookService
): void {
  // Meta WhatsApp Webhook verification handshake
  app.get('/webhook/whatsapp', async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const mode = query['hub.mode'];
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];

    if (mode === 'subscribe' && challenge && safeEqualSecret(token, env.WHATSAPP_VERIFY_TOKEN)) {
      return reply.code(200).type('text/plain').send(challenge);
    }

    return reply.code(403).send({ error: 'Webhook verification failed' });
  });

  // Incoming Meta WhatsApp events with raw-body HMAC-SHA256 verification
  app.post('/webhook/whatsapp', async (request, reply) => {
    const rawBody = (request as { rawBody?: Buffer }).rawBody;
    const signatureHeader = request.headers['x-hub-signature-256'];
    const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;

    // In production (or whenever WHATSAPP_APP_SECRET is set), strictly verify HMAC signature
    if (env.WHATSAPP_APP_SECRET || env.NODE_ENV === 'production') {
      if (!rawBody || !verifyMetaWebhookSignature(rawBody, signature, env.WHATSAPP_APP_SECRET)) {
        request.log.warn('Rejected webhook request with invalid X-Hub-Signature-256');
        return reply.code(401).send({ error: 'Invalid webhook signature' });
      }
    }

    try {
      const result = await webhookService.handlePayload(request.body);
      return reply.code(200).send({ ok: true, ...result });
    } catch (err) {
      request.log.error({ err }, 'Webhook processing error');
      // Return 200 after logging so Meta does not flood with retries on transient app bugs
      return reply.code(200).send({ ok: false, error: 'Processing error logged' });
    }
  });
}

