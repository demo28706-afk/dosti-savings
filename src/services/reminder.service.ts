import type { PrismaClient } from '@prisma/client';
import type { AppEnv } from '../config/env';
import { formatPkr, toPaisa } from '../utils/money';
import { getKarachiDateKey, getKarachiTimeHHMM, isWithin24HourWindow } from '../utils/time';
import { writeAuditLog } from './audit.service';
import type { WhatsAppClient } from './whatsapp.service';

export interface ReminderDecisionInput {
  isEnabled: boolean;
  reminderTime: string;
  lastSentDatePkt: string | null;
  confirmedDailyTodayPaisa: bigint;
  dailyTargetPaisa: bigint;
  now: Date;
}

export interface ReminderDecisionResult {
  shouldSend: boolean;
  reason: string;
  remainingPaisa: bigint;
  todayKey: string;
  currentHHMM: string;
}

/**
 * Pure decision function determining whether a member should receive a reminder now.
 * Uses Asia/Karachi local date/time and checks each member's OWN daily target.
 */
export function evaluateReminderDecision(input: ReminderDecisionInput): ReminderDecisionResult {
  const todayKey = getKarachiDateKey(input.now);
  const currentHHMM = getKarachiTimeHHMM(input.now);
  const remainingPaisa =
    input.dailyTargetPaisa > input.confirmedDailyTodayPaisa
      ? input.dailyTargetPaisa - input.confirmedDailyTodayPaisa
      : 0n;

  if (!input.isEnabled) {
    return { shouldSend: false, reason: 'disabled', remainingPaisa, todayKey, currentHHMM };
  }

  if (input.lastSentDatePkt === todayKey) {
    return { shouldSend: false, reason: 'already_sent_today', remainingPaisa, todayKey, currentHHMM };
  }

  if (currentHHMM < input.reminderTime) {
    return { shouldSend: false, reason: 'before_reminder_time', remainingPaisa, todayKey, currentHHMM };
  }

  if (input.dailyTargetPaisa <= 0n) {
    return { shouldSend: false, reason: 'no_daily_target', remainingPaisa, todayKey, currentHHMM };
  }

  if (remainingPaisa <= 0n) {
    return { shouldSend: false, reason: 'target_completed', remainingPaisa, todayKey, currentHHMM };
  }

  return { shouldSend: true, reason: 'due_now', remainingPaisa, todayKey, currentHHMM };
}

export function formatReminderMessage(params: {
  memberName: string;
  dailyTargetPaisa: bigint;
  confirmedTodayPaisa: bigint;
  remainingPaisa: bigint;
}): string {
  return [
    '*Dosti Savings Reminder!*',
    '',
    `Assalam-o-Alaikum ${params.memberName}!`,
    `Today's daily savings target: ${formatPkr(params.dailyTargetPaisa)}`,
    `Your confirmed savings today: ${formatPkr(params.confirmedTodayPaisa)}`,
    `Remaining: ${formatPkr(params.remainingPaisa)}`,
    '',
    'Keep saving consistently! Reply /add to record your daily savings.',
    '_To change or pause reminders, reply /reminder._',
  ].join('\n');
}

export interface ReminderRunSummary {
  checked: number;
  sentFreeform: number;
  sentTemplate: number;
  skippedCompleted: number;
  skippedAlreadySent: number;
  skippedNotDue: number;
  skippedDisabled: number;
  skippedNoTemplate: number;
  failed: number;
}

export class ReminderService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly whatsapp: WhatsAppClient,
    private readonly env: AppEnv
  ) {}

  async runDueReminders(now: Date = new Date()): Promise<ReminderRunSummary> {
    const summary: ReminderRunSummary = {
      checked: 0,
      sentFreeform: 0,
      sentTemplate: 0,
      skippedCompleted: 0,
      skippedAlreadySent: 0,
      skippedNotDue: 0,
      skippedDisabled: 0,
      skippedNoTemplate: 0,
      failed: 0,
    };

    const todayKey = getKarachiDateKey(now);

    const reminders = await this.prisma.reminder.findMany({
      include: {
        member: {
          include: { user: true },
        },
        savingsGroup: {
          include: { settings: true },
        },
      },
      where: {
        savingsGroup: { status: 'ACTIVE' },
        member: { status: 'ACTIVE' },
      },
    });

    for (const reminder of reminders) {
      summary.checked += 1;

      const dailyTargetPaisa = reminder.savingsGroup.settings
        ? toPaisa(reminder.savingsGroup.settings.dailyTargetAmount)
        : 0n;

      const todayApproved = await this.prisma.deposit.aggregate({
        where: {
          savingsGroupId: reminder.savingsGroupId,
          memberId: reminder.memberId,
          contributionType: 'DAILY',
          status: 'APPROVED',
          recordedDatePkt: todayKey,
        },
        _sum: { amount: true },
      });

      const confirmedTodayPaisa = todayApproved._sum.amount
        ? toPaisa(todayApproved._sum.amount)
        : 0n;

      const decision = evaluateReminderDecision({
        isEnabled: reminder.isEnabled,
        reminderTime: reminder.reminderTime,
        lastSentDatePkt: reminder.lastSentDatePkt,
        confirmedDailyTodayPaisa: confirmedTodayPaisa,
        dailyTargetPaisa,
        now,
      });

      if (!decision.shouldSend) {
        if (decision.reason === 'disabled') summary.skippedDisabled += 1;
        else if (decision.reason === 'already_sent_today') summary.skippedAlreadySent += 1;
        else if (decision.reason === 'target_completed') summary.skippedCompleted += 1;
        else summary.skippedNotDue += 1;
        continue;
      }

      const remainingText = formatPkr(decision.remainingPaisa);

      // Always record an in-app web notification once per PKT day (even when WhatsApp is disabled)
      const existingWebReminder = await this.prisma.webNotification.findFirst({
        where: {
          savingsGroupId: reminder.savingsGroupId,
          recipientUserId: reminder.member.userId,
          type: 'DAILY_REMINDER',
          createdAt: { gte: new Date(now.getTime() - 18 * 60 * 60 * 1000) },
        },
        select: { id: true },
      });

      if (!existingWebReminder) {
        await this.prisma.webNotification.create({
          data: {
            savingsGroupId: reminder.savingsGroupId,
            recipientUserId: reminder.member.userId,
            type: 'DAILY_REMINDER',
            title: 'Daily Savings Reminder',
            message: `Today's target is ${formatPkr(dailyTargetPaisa)}. Confirmed so far: ${formatPkr(confirmedTodayPaisa)}. Remaining: ${remainingText}.`,
            entityType: 'reminder',
            entityId: reminder.id,
          },
        });
      }

      if (!this.whatsapp.configured) {
        summary.skippedNoTemplate += 1;
        await this.prisma.reminder.update({
          where: { id: reminder.id },
          data: {
            lastSentDatePkt: todayKey,
            lastSentAt: now,
          },
        });
        continue;
      }

      const in24hWindow = isWithin24HourWindow(reminder.member.lastInboundAt, now);
      const waId = reminder.member.user.waId;

      try {
        if (in24hWindow) {
          await this.whatsapp.sendText(
            waId,
            formatReminderMessage({
              memberName: reminder.member.user.displayName,
              dailyTargetPaisa,
              confirmedTodayPaisa,
              remainingPaisa: decision.remainingPaisa,
            })
          );
          summary.sentFreeform += 1;
        } else if (this.env.REMINDER_TEMPLATE_NAME) {
          // Outside Meta's 24-hour customer service window -> MUST use approved template
          await this.whatsapp.sendTemplate({
            toWaId: waId,
            templateName: this.env.REMINDER_TEMPLATE_NAME,
            languageCode: this.env.REMINDER_TEMPLATE_LANG,
            bodyParameters: [
              reminder.member.user.displayName,
              formatPkr(dailyTargetPaisa),
              formatPkr(confirmedTodayPaisa),
              formatPkr(decision.remainingPaisa),
            ],
          });
          summary.sentTemplate += 1;
        } else {
          // Policy-safe skip: never attempt freeform message outside 24h window without template
          summary.skippedNoTemplate += 1;
          await writeAuditLog(this.prisma, {
            savingsGroupId: reminder.savingsGroupId,
            actorUserId: reminder.member.userId,
            actorWaId: waId,
            action: 'REMINDER_SKIPPED_OUTSIDE_24H_NO_TEMPLATE',
            entityType: 'reminder',
            entityId: reminder.id,
            metadata: { todayKey },
          });
          continue;
        }

        // Atomic mark-sent to avoid duplicate reminders across overlapping cron triggers
        await this.prisma.reminder.update({
          where: { id: reminder.id },
          data: {
            lastSentDatePkt: todayKey,
            lastSentAt: now,
          },
        });

        await writeAuditLog(this.prisma, {
          savingsGroupId: reminder.savingsGroupId,
          actorUserId: reminder.member.userId,
          actorWaId: waId,
          action: in24hWindow ? 'REMINDER_SENT_FREEFORM' : 'REMINDER_SENT_TEMPLATE',
          entityType: 'reminder',
          entityId: reminder.id,
          metadata: {
            todayKey,
            remainingPkr: formatPkr(decision.remainingPaisa),
          },
        });
      } catch (err) {
        summary.failed += 1;
        await writeAuditLog(this.prisma, {
          savingsGroupId: reminder.savingsGroupId,
          actorUserId: reminder.member.userId,
          actorWaId: waId,
          action: 'REMINDER_SEND_FAILED',
          entityType: 'reminder',
          entityId: reminder.id,
          metadata: {
            error: err instanceof Error ? err.message.slice(0, 200) : 'unknown error',
          },
        });
      }
    }

    return summary;
  }
}

