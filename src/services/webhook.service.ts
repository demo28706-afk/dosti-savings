import type { Prisma, PrismaClient } from '@prisma/client';
import type { ParsedInboundMessage } from '../types/domain';
import { writeAuditLog } from './audit.service';
import type { ConversationService } from './conversation.service';
import type { RegistrationService } from './registration.service';
import { parseMetaWebhookPayload, type WhatsAppClient } from './whatsapp.service';

export interface WebhookProcessResult {
  totalMessages: number;
  processed: number;
  duplicates: number;
  unauthorized: number;
  failed: number;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === 'P2002'
  );
}

/**
 * Handles incoming Meta WhatsApp webhook events with strict idempotency
 * backed by the `webhook_events.provider_event_id` unique constraint.
 */
export class WebhookService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly registration: RegistrationService,
    private readonly conversation: ConversationService,
    private readonly whatsapp: WhatsAppClient
  ) {}

  async handlePayload(payload: unknown): Promise<WebhookProcessResult> {
    const messages = parseMetaWebhookPayload(payload);
    const result: WebhookProcessResult = {
      totalMessages: messages.length,
      processed: 0,
      duplicates: 0,
      unauthorized: 0,
      failed: 0,
    };

    for (const message of messages) {
      const status = await this.handleSingleMessage(message, payload);
      result[status] += 1;
    }

    return result;
  }

  private async handleSingleMessage(
    message: ParsedInboundMessage,
    rawPayload: unknown
  ): Promise<'processed' | 'duplicates' | 'unauthorized' | 'failed'> {
    // 1. Atomic deduplication insert
    let webhookEventId: string;
    try {
      const event = await this.prisma.webhookEvent.create({
        data: {
          provider: 'META_WHATSAPP',
          providerEventId: message.messageId,
          senderWaId: message.fromWaId.slice(0, 30),
          messageType: message.type,
          payload: rawPayload as Prisma.InputJsonValue,
          status: 'RECEIVED',
        },
      });
      webhookEventId = event.id;
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        return 'duplicates';
      }
      throw err;
    }

    // 2. Authorize sender strictly against registered two members
    const ctx = await this.registration.authorizeSender(message.fromWaId);
    if (!ctx) {
      await this.prisma.webhookEvent.update({
        where: { id: webhookEventId },
        data: {
          status: 'IGNORED',
          errorMessage: 'Unauthorized WhatsApp sender rejected',
          processedAt: new Date(),
        },
      });

      if (this.whatsapp.configured) {
        await this.whatsapp
          .sendText(
            message.fromWaId,
            'Access denied. Dosti Savings is a private savings group limited to two authorized members.'
          )
          .catch(() => {
            // Do not fail webhook on rejection reply error
          });
      }
      return 'unauthorized';
    }

    // 3. Track inbound timestamp for Meta's 24-hour customer service window
    await this.registration.touchInboundTimestamp(ctx.member.id, message.timestamp);

    if (this.whatsapp.configured) {
      await this.whatsapp.markAsRead(message.messageId);
    }

    // 4. Route message into conversation engine
    try {
      await this.conversation.handleMessage(ctx, message, webhookEventId);
      await this.prisma.webhookEvent.update({
        where: { id: webhookEventId },
        data: {
          status: 'PROCESSED',
          processedAt: new Date(),
        },
      });
      return 'processed';
    } catch (err) {
      const errMsg = err instanceof Error ? err.message.slice(0, 480) : 'Unexpected processing error';
      await this.prisma.webhookEvent.update({
        where: { id: webhookEventId },
        data: {
          status: 'FAILED',
          errorMessage: errMsg,
          processedAt: new Date(),
        },
      });
      await writeAuditLog(this.prisma, {
        savingsGroupId: ctx.group.id,
        actorUserId: ctx.user.id,
        actorWaId: ctx.user.waId,
        action: 'WEBHOOK_PROCESSING_FAILED',
        entityType: 'webhook_event',
        entityId: webhookEventId,
        metadata: { error: errMsg, messageId: message.messageId },
      });

      if (this.whatsapp.configured) {
        await this.whatsapp
          .sendText(
            ctx.user.waId,
            'Sorry, something went wrong while processing that message. Please try again or reply /menu.'
          )
          .catch(() => {});
      }
      return 'failed';
    }
  }
}

