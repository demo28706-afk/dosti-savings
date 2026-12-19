import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import type { RegistrationService } from '../../src/services/registration.service';
import type { WhatsAppClient } from '../../src/services/whatsapp.service';
import { WebhookService } from '../../src/services/webhook.service';
import { ConversationService } from '../../src/services/conversation.service';

function makeMockWhatsApp(): WhatsAppClient & { sentTexts: Array<{ to: string; body: string }> } {
  const sentTexts: Array<{ to: string; body: string }> = [];
  return {
    configured: true,
    sentTexts,
    async sendText(toWaId, body) {
      sentTexts.push({ to: toWaId, body });
      return 'wamid.out';
    },
    async sendInteractiveButtons({ toWaId, bodyText }) {
      sentTexts.push({ to: toWaId, body: bodyText });
      return 'wamid.btn';
    },
    async sendInteractiveList({ toWaId, bodyText }) {
      sentTexts.push({ to: toWaId, body: bodyText });
      return 'wamid.list';
    },
    async sendTemplate() {
      return 'wamid.tpl';
    },
    async downloadMedia() {
      return { buffer: Buffer.alloc(0), mimeType: 'image/jpeg' };
    },
    async markAsRead() {},
  };
}

describe('Webhook deduplication, unauthorized rejection, and HTTP routes', () => {
  it('rejects duplicate webhook events and unauthorized WhatsApp numbers', async () => {
    const seenEventIds = new Set<string>();
    const mockPrisma = {
      webhookEvent: {
        create: vi.fn(async ({ data }: { data: { providerEventId: string } }) => {
          if (seenEventIds.has(data.providerEventId)) {
            const dupErr = new Error('Unique constraint') as Error & { code: string };
            dupErr.code = 'P2002';
            throw dupErr;
          }
          seenEventIds.add(data.providerEventId);
          return { id: `evt-${data.providerEventId}` };
        }),
        update: vi.fn(async () => ({})),
      },
    } as unknown as PrismaClient;

    const authorizedCtx = {
      user: { id: 'u1', waId: '923001111111', displayName: 'Ali' },
      member: { id: 'm1', status: 'ACTIVE' },
      group: { id: 'g1', status: 'ACTIVE', name: 'Dosti Savings', settings: null },
      partner: { id: 'm2', user: { waId: '923002222222', displayName: 'Bilal' } },
    };

    const mockReg = {
      authorizeSender: vi.fn(async (waId: string) => (waId === '923001111111' ? authorizedCtx : null)),
      touchInboundTimestamp: vi.fn(async () => {}),
    } as unknown as RegistrationService;

    const mockConversation = {
      handleMessage: vi.fn(async () => {}),
    } as unknown as ConversationService;

    const wa = makeMockWhatsApp();
    const webhook = new WebhookService(mockPrisma, mockReg, mockConversation, wa);

    const validPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messages: [
                  {
                    id: 'wamid.DUP1',
                    from: '923001111111',
                    timestamp: '1766152800',
                    type: 'text',
                    text: { body: '/add 200' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const first = await webhook.handlePayload(validPayload);
    const second = await webhook.handlePayload(validPayload);

    expect(first).toMatchObject({ totalMessages: 1, processed: 1, duplicates: 0 });
    expect(second).toMatchObject({ totalMessages: 1, processed: 0, duplicates: 1 });
    expect(mockConversation.handleMessage).toHaveBeenCalledTimes(1);

    const unauthorizedPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messages: [
                  {
                    id: 'wamid.STRANGER',
                    from: '923999999999',
                    timestamp: '1766152800',
                    type: 'text',
                    text: { body: '/total' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const stranger = await webhook.handlePayload(unauthorizedPayload);
    expect(stranger).toMatchObject({ totalMessages: 1, unauthorized: 1, processed: 0 });
    expect(wa.sentTexts[0]?.body).toContain('Access denied');
  });

  it('verifies GET webhook handshake, rejects bad HMAC signature, and enforces admin auth', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/test',
      WHATSAPP_VERIFY_TOKEN: 'my-secret-verify-token',
      WHATSAPP_APP_SECRET: 'my-meta-app-secret',
      ADMIN_API_KEY: 'super-secret-admin-key-123456',
      ENABLE_SCHEDULER: 'false',
    });

    const { app } = await buildApp(env, {
      prisma: {} as PrismaClient,
      whatsapp: makeMockWhatsApp(),
      healthCheck: async () => true,
    });

    // Health check
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ service: 'dosti-savings', status: 'ok' });

    // Valid handshake
    const okHandshake = await app.inject({
      method: 'GET',
      url: '/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=my-secret-verify-token&hub.challenge=987654',
    });
    expect(okHandshake.statusCode).toBe(200);
    expect(okHandshake.body).toBe('987654');

    // Invalid handshake
    const badHandshake = await app.inject({
      method: 'GET',
      url: '/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=987654',
    });
    expect(badHandshake.statusCode).toBe(403);

    // Invalid signature rejected
    const badSig = await app.inject({
      method: 'POST',
      url: '/webhook/whatsapp',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      },
      payload: JSON.stringify({ object: 'whatsapp_business_account', entry: [] }),
    });
    expect(badSig.statusCode).toBe(401);

    // Valid HMAC signature accepted
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const sig = `sha256=${crypto.createHmac('sha256', 'my-meta-app-secret').update(body).digest('hex')}`;
    const okWebhook = await app.inject({
      method: 'POST',
      url: '/webhook/whatsapp',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sig,
      },
      payload: body,
    });
    expect(okWebhook.statusCode).toBe(200);
    expect(okWebhook.json()).toMatchObject({ ok: true, totalMessages: 0 });

    // Admin endpoint rejects missing key
    const unauthAdmin = await app.inject({ method: 'GET', url: '/api/admin/status' });
    expect(unauthAdmin.statusCode).toBe(401);

    await app.close();
  });

  it('reports 503 degraded and database unavailable when PostgreSQL check fails', async () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/test',
      WHATSAPP_VERIFY_TOKEN: 'my-secret-verify-token',
      ENABLE_SCHEDULER: 'false',
    });

    const { app } = await buildApp(env, {
      prisma: {} as PrismaClient,
      healthCheck: async () => false,
    });

    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(503);
    expect(health.json()).toMatchObject({
      service: 'dosti-savings',
      status: 'degraded',
      database: 'unavailable',
      whatsappConfigured: false,
      receiptStorageConfigured: false,
    });

    await app.close();
  });
});

