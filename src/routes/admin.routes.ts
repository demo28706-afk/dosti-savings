import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env';
import type { RegistrationService } from '../services/registration.service';
import type { ReminderService } from '../services/reminder.service';
import type { WhatsAppClient } from '../services/whatsapp.service';
import { safeEqualSecret } from '../utils/crypto';
import { maskPhone } from '../utils/phone';

const setupBodySchema = z.object({
  groupName: z.string().min(2).max(100).optional(),
  friend1Name: z.string().min(1).max(100),
  friend1Phone: z.string().min(8).max(20),
  friend2Name: z.string().min(1).max(100),
  friend2Phone: z.string().min(8).max(20),
  dailyTargetPkr: z.coerce.number().positive().max(1_000_000).optional(),
  reminderTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  sendWhatsAppInvites: z.boolean().optional().default(true),
});

function requireAdminKey(env: AppEnv) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const headerKey = request.headers['x-admin-api-key'];
    const provided = Array.isArray(headerKey) ? headerKey[0] : headerKey;
    if (!env.ADMIN_API_KEY || !safeEqualSecret(provided, env.ADMIN_API_KEY)) {
      return reply.code(401).send({ error: 'Unauthorized' });
    }
  };
}

export function registerAdminRoutes(
  app: FastifyInstance,
  env: AppEnv,
  deps: {
    prisma: PrismaClient;
    registration: RegistrationService;
    reminders: ReminderService;
    whatsapp: WhatsAppClient;
  }
): void {
  const preHandler = requireAdminKey(env);

  app.get('/api/admin/status', { preHandler }, async () => {
    const group = await deps.prisma.savingsGroup.findFirst({
      include: {
        settings: true,
        members: { include: { user: true }, orderBy: { slotNumber: 'asc' } },
      },
      orderBy: { createdAt: 'asc' },
    });

    if (!group) {
      return { configured: false, group: null };
    }

    return {
      configured: true,
      group: {
        id: group.id,
        name: group.name,
        status: group.status,
        currency: group.currency,
        timezone: group.timezone,
        dailyTargetPkr: group.settings?.dailyTargetAmount.toString() ?? null,
        reminderTime: group.settings?.defaultReminderTime ?? null,
        members: group.members.map((m) => ({
          slotNumber: m.slotNumber,
          displayName: m.user.displayName,
          phoneMasked: maskPhone(m.user.phoneE164),
          status: m.status,
          confirmedAt: m.confirmedAt,
        })),
      },
    };
  });

  app.post('/api/admin/setup', { preHandler }, async (request, reply) => {
    const parsed = setupBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'Validation failed',
        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
    }

    const result = await deps.registration.setupTwoMembers({
      groupName: parsed.data.groupName ?? env.GROUP_NAME,
      friend1Name: parsed.data.friend1Name,
      friend1Phone: parsed.data.friend1Phone,
      friend2Name: parsed.data.friend2Name,
      friend2Phone: parsed.data.friend2Phone,
      dailyTargetPkr: parsed.data.dailyTargetPkr ?? env.DEFAULT_DAILY_TARGET_PKR,
      reminderTime: parsed.data.reminderTime ?? env.DEFAULT_REMINDER_TIME,
    });

    const inviteResults: Array<{ slot: number; sent: boolean; error?: string }> = [];
    if (parsed.data.sendWhatsAppInvites && deps.whatsapp.configured) {
      for (const member of result.members) {
        if (member.status === 'ACTIVE') continue;
        try {
          await deps.whatsapp.sendInteractiveButtons({
            toWaId: member.waId,
            headerText: 'Dosti Savings Setup',
            bodyText:
              `Assalam-o-Alaikum ${member.displayName}!\n` +
              `You have been registered for *Dosti Savings*.\n` +
              `Initial equal daily target: *${result.dailyTargetPkr}* per member.\n\n` +
              `Tap below (or reply /confirm) to confirm your membership.`,
            buttons: [{ id: 'reg:confirm', title: 'Confirm Join' }],
          });
          inviteResults.push({ slot: member.slotNumber, sent: true });
        } catch (err) {
          inviteResults.push({
            slot: member.slotNumber,
            sent: false,
            error: err instanceof Error ? err.message : 'failed',
          });
        }
      }
    }

    return reply.code(201).send({
      ...result,
      members: result.members.map((m) => ({
        slotNumber: m.slotNumber,
        displayName: m.displayName,
        phoneMasked: maskPhone(m.phoneE164),
        status: m.status,
      })),
      invites: inviteResults,
    });
  });

  app.post('/api/admin/reminders/trigger', { preHandler }, async () => {
    const summary = await deps.reminders.runDueReminders(new Date());
    return { ok: true, summary };
  });
}

