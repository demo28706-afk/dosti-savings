import type { PaymentMethod, PrismaClient } from '@prisma/client';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env';
import { writeAuditLog } from '../services/audit.service';
import {
  AuthError,
  SESSION_COOKIE_NAME,
  toWebUserProfile,
  type AuthService,
} from '../services/auth.service';
import type { NotificationService } from '../services/notification.service';
import { SavingsError, type SavingsService } from '../services/savings.service';
import type { ReceiptStorage } from '../services/storage.service';
import type { MemberContext, ReportPeriod } from '../types/domain';
import { formatContributionType, formatPaymentMethod, sanitizeUserText } from '../utils/i18n';
import {
  clampZero,
  formatPkr,
  paisaToDecimalString,
  paisaToNumber,
  parseUserAmountPkr,
  toPaisa,
} from '../utils/money';
import {
  enumerateDateKeys,
  getKarachiDateKey,
  getMonthRangeUtc,
  getWeekRangeUtc,
  isValidDateKey,
  isValidTimeHHMM,
} from '../utils/time';

const loginSchema = z.object({
  username: z.string().min(1).max(50),
  password: z.string().min(1).max(200),
});

const depositJsonSchema = z.object({
  amount: z.union([z.number(), z.string()]),
  date: z.string().optional(),
  paymentMethod: z.enum(['JAZZCASH', 'EASYPAISA', 'OTHER']),
  contributionType: z.enum(['DAILY', 'EXTRA']),
  transactionReference: z.string().max(120).optional(),
  note: z.string().max(400).optional(),
});

const decisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reason: z.string().max(300).optional(),
});

const proposeTargetSchema = z.object({
  amount: z.union([z.number(), z.string()]),
  note: z.string().max(300).optional(),
});

const goalSchema = z.object({
  goalAmount: z.union([z.number(), z.string()]).nullable(),
});

const withdrawalSchema = z.object({
  amount: z.union([z.number(), z.string()]),
  paymentMethod: z.enum(['JAZZCASH', 'EASYPAISA', 'OTHER']),
  reason: z.string().max(400).optional(),
});

const reminderUpdateSchema = z.object({
  reminderTime: z.string().optional(),
  isEnabled: z.boolean().optional(),
});

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Prevent CSV formula injection in Excel/Google Sheets
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function addDaysToKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function shiftMonthKey(yearMonth: string, deltaMonths: number): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function registerWebRoutes(
  app: FastifyInstance,
  env: AppEnv,
  deps: {
    prisma: PrismaClient;
    auth: AuthService;
    savings: SavingsService;
    notifications: NotificationService;
    storage: ReceiptStorage;
  }
): void {
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.NODE_ENV === 'production',
    path: '/',
  };

  async function requireAuth(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<MemberContext | null> {
    const token = request.cookies?.[SESSION_COOKIE_NAME];
    const ctx = await deps.auth.getSessionContext(token);
    if (!ctx) {
      await reply.code(401).send({ error: 'Authentication required. Please sign in.' });
      return null;
    }
    return ctx;
  }

  // ===========================================================================
  // Public Authentication Routes
  // ===========================================================================

  app.get('/api/auth/setup-status', async () => {
    return deps.auth.getSetupStatus();
  });

  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: {
          max: 15,
          timeWindow: '1 minute',
        },
      },
    },
    async (request, reply) => {
      const parsed = loginSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Please enter both username and password.' });
      }

      try {
        const result = await deps.auth.login(
          parsed.data.username,
          parsed.data.password,
          request.headers['user-agent']
        );

        reply.setCookie(SESSION_COOKIE_NAME, result.token, {
          ...cookieOptions,
          expires: result.expiresAt,
        });

        return reply.send({ user: result.profile });
      } catch (err) {
        if (err instanceof AuthError) {
          return reply.code(err.statusCode).send({ error: err.message });
        }
        throw err;
      }
    }
  );

  app.post('/api/auth/logout', async (request, reply) => {
    const token = request.cookies?.[SESSION_COOKIE_NAME];
    await deps.auth.logout(token);
    reply.clearCookie(SESSION_COOKIE_NAME, cookieOptions);
    return reply.send({ ok: true });
  });

  app.get('/api/auth/me', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;
    const unreadNotifications = await deps.notifications.countUnread(ctx.user.id);
    return {
      user: toWebUserProfile(ctx),
      unreadNotifications,
    };
  });

  // ===========================================================================
  // Dashboard Summary (100% live PostgreSQL data)
  // ===========================================================================

  app.get('/api/dashboard', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const now = new Date();
    const [allTime, today, pending, history, unreadNotifications, settings] = await Promise.all([
      deps.savings.getGroupReport(ctx.group.id, 'ALL_TIME', now),
      deps.savings.getGroupReport(ctx.group.id, 'TODAY', now),
      deps.savings.getPendingItems(ctx.group.id),
      deps.savings.getRecentHistory(ctx.group.id, 8),
      deps.notifications.countUnread(ctx.user.id),
      deps.prisma.savingsSettings.findUnique({ where: { savingsGroupId: ctx.group.id } }),
    ]);

    const myAll = allTime.members.find((m) => m.memberId === ctx.member.id) ?? null;
    const friendAll = allTime.members.find((m) => m.memberId !== ctx.member.id) ?? null;
    const myToday = today.members.find((m) => m.memberId === ctx.member.id) ?? null;
    const friendToday = today.members.find((m) => m.memberId !== ctx.member.id) ?? null;

    const goalPaisa = settings?.savingsGoalAmount ? toPaisa(settings.savingsGoalAmount) : null;
    const remainingGoalPaisa =
      goalPaisa !== null ? clampZero(goalPaisa - allTime.combinedNetConfirmedPaisa) : null;
    const goalPercent =
      goalPaisa !== null && goalPaisa > 0n
        ? Math.min(100, Math.max(0, Number((allTime.combinedNetConfirmedPaisa * 10000n) / goalPaisa) / 100))
        : null;

    const todayTotalContributionsPaisa =
      today.combinedDailyConfirmedPaisa + today.combinedExtraConfirmedPaisa;

    const actionableApprovalsCount =
      pending.deposits.filter((d) => d.memberId !== ctx.member.id).length +
      pending.withdrawals.filter((w) => w.requestedByMemberId !== ctx.member.id).length +
      pending.targetChanges.filter((t) => t.proposedByMemberId !== ctx.member.id).length;

    return {
      asOfPktDate: today.startDateKey,
      currency: ctx.group.currency,
      timezone: ctx.group.timezone,
      receiptStorageEnabled: deps.storage.enabled,
      metrics: {
        combinedConfirmed: paisaToNumber(allTime.combinedNetConfirmedPaisa),
        myTotalSavings: myAll ? paisaToNumber(myAll.netConfirmedPaisa) : 0,
        friendTotalSavings: friendAll ? paisaToNumber(friendAll.netConfirmedPaisa) : 0,
        dailyTargetPerMember: paisaToNumber(allTime.dailyTargetPerMemberPaisa),
        combinedDailyTarget: paisaToNumber(allTime.combinedDailyTargetPaisa),
        todayTotalContributions: paisaToNumber(todayTotalContributionsPaisa),
        todayDailyConfirmed: paisaToNumber(today.combinedDailyConfirmedPaisa),
        todayExtraConfirmed: paisaToNumber(today.combinedExtraConfirmedPaisa),
        todayRemainingTarget: paisaToNumber(today.periodRemainingTargetPaisa),
        pendingDeposits: paisaToNumber(allTime.combinedPendingDepositsPaisa),
        pendingDepositsCount: pending.deposits.length,
        pendingWithdrawals: paisaToNumber(allTime.combinedPendingWithdrawalsPaisa),
        pendingWithdrawalsCount: pending.withdrawals.length,
        pendingTargetChangesCount: pending.targetChanges.length,
        actionableApprovalsCount,
        totalExtraSavings: paisaToNumber(allTime.combinedExtraConfirmedPaisa),
        totalDailySavings: paisaToNumber(allTime.combinedDailyConfirmedPaisa),
        totalWithdrawals: paisaToNumber(allTime.combinedWithdrawalsConfirmedPaisa),
        savingsGoal: goalPaisa !== null ? paisaToNumber(goalPaisa) : null,
        remainingGoal: remainingGoalPaisa !== null ? paisaToNumber(remainingGoalPaisa) : null,
        goalPercentCompleted: goalPercent,
        unreadNotifications,
      },
      members: allTime.members.map((m) => {
        const isMe = m.memberId === ctx.member.id;
        const t = isMe ? myToday : friendToday;
        return {
          memberId: m.memberId,
          displayName: m.displayName,
          slotNumber: m.slotNumber,
          isMe,
          dailyConfirmed: paisaToNumber(m.dailyConfirmedPaisa),
          extraConfirmed: paisaToNumber(m.extraConfirmedPaisa),
          withdrawalsConfirmed: paisaToNumber(m.withdrawalsConfirmedPaisa),
          netConfirmed: paisaToNumber(m.netConfirmedPaisa),
          pendingDeposits: paisaToNumber(m.pendingDepositsPaisa),
          todayDailyConfirmed: t ? paisaToNumber(t.dailyConfirmedPaisa) : 0,
          todayExtraConfirmed: t ? paisaToNumber(t.extraConfirmedPaisa) : 0,
          todayRemaining: t ? paisaToNumber(t.remainingTargetPaisa) : 0,
          missedDaysCount: m.missedDaysCount,
          outstandingDailyTotal: paisaToNumber(m.remainingTargetPaisa),
        };
      }),
      recentTransactions: history.map((h) => ({
        code: h.code,
        kind: h.kind,
        memberName: h.memberName,
        amount: paisaToNumber(h.amountPaisa),
        paymentMethod: h.paymentMethod,
        contributionType: h.contributionType,
        status: h.status,
        hasReceipt: h.hasReceipt,
        createdAt: h.createdAt.toISOString(),
        reference: h.reference,
      })),
    };
  });

  // ===========================================================================
  // Deposits (Daily & Extra) + Receipt Upload + Approvals
  // ===========================================================================

  app.post('/api/deposits', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    let amountRaw = '';
    let dateRaw: string | undefined;
    let paymentMethodRaw = '';
    let contributionTypeRaw = '';
    let transactionReference: string | undefined;
    let note: string | undefined;
    let receiptBuffer: Buffer | null = null;
    let receiptMimeType: string | undefined;

    if (request.isMultipart()) {
      const fields: Record<string, string> = {};
      for await (const part of request.parts()) {
        if (part.type === 'file') {
          if (part.fieldname === 'receipt') {
            receiptBuffer = await part.toBuffer();
            receiptMimeType = part.mimetype;
          } else {
            await part.toBuffer();
          }
        } else {
          fields[part.fieldname] = String(part.value ?? '').trim();
        }
      }
      amountRaw = fields.amount ?? '';
      dateRaw = fields.date || undefined;
      paymentMethodRaw = fields.paymentMethod ?? '';
      contributionTypeRaw = fields.contributionType ?? '';
      transactionReference = fields.transactionReference || undefined;
      note = fields.note || undefined;
    } else {
      const parsed = depositJsonSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Invalid deposit payload.' });
      }
      amountRaw = String(parsed.data.amount);
      dateRaw = parsed.data.date || undefined;
      paymentMethodRaw = parsed.data.paymentMethod;
      contributionTypeRaw = parsed.data.contributionType;
      transactionReference = parsed.data.transactionReference;
      note = parsed.data.note;
    }

    const amountPaisa = parseUserAmountPkr(amountRaw);
    if (!amountPaisa) {
      return reply.code(400).send({ error: 'Please enter a valid positive amount in PKR.' });
    }

    if (
      paymentMethodRaw !== 'JAZZCASH' &&
      paymentMethodRaw !== 'EASYPAISA' &&
      paymentMethodRaw !== 'OTHER'
    ) {
      return reply.code(400).send({ error: 'Select JazzCash, Easypaisa, or Other.' });
    }

    if (contributionTypeRaw !== 'DAILY' && contributionTypeRaw !== 'EXTRA') {
      return reply.code(400).send({ error: 'Contribution type must be DAILY or EXTRA.' });
    }

    const recordedDatePkt = dateRaw && isValidDateKey(dateRaw) ? dateRaw : getKarachiDateKey();

    let receiptStorageKey: string | undefined;
    let storedMime: string | undefined;
    if (receiptBuffer && receiptBuffer.length > 0) {
      if (!deps.storage.enabled) {
        return reply.code(400).send({
          error:
            'Receipt storage is not configured on the server yet. Submit without a receipt or configure private Supabase Storage.',
        });
      }
      try {
        const stored = await deps.storage.uploadReceipt({
          groupId: ctx.group.id,
          memberId: ctx.member.id,
          buffer: receiptBuffer,
          declaredMimeType: receiptMimeType,
        });
        receiptStorageKey = stored.storageKey;
        storedMime = stored.mimeType;
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Failed to upload receipt image.',
        });
      }
    }

    try {
      const deposit = await deps.savings.createPendingDeposit(ctx, {
        amountPaisa,
        paymentMethod: paymentMethodRaw as PaymentMethod,
        contributionType: contributionTypeRaw,
        transactionReference: transactionReference ? sanitizeUserText(transactionReference, 120) : undefined,
        note: note ? sanitizeUserText(note, 400) : undefined,
        receiptStorageKey,
        receiptMimeType: storedMime,
        recordedDatePkt,
      });

      if (ctx.partner) {
        await deps.notifications.create({
          savingsGroupId: ctx.group.id,
          recipientUserId: ctx.partner.userId,
          actorUserId: ctx.user.id,
          type: 'DEPOSIT_SUBMITTED',
          title: 'New Deposit Pending Approval',
          message: `${ctx.user.displayName} submitted ${formatPkr(amountPaisa)} (${formatContributionType(contributionTypeRaw)}, ${formatPaymentMethod(paymentMethodRaw as PaymentMethod)}). Ref: ${deposit.transactionCode}.`,
          entityType: 'deposit',
          entityId: deposit.id,
        });
      }

      return reply.code(201).send({
        deposit: {
          id: deposit.id,
          transactionCode: deposit.transactionCode,
          amount: paisaToNumber(toPaisa(deposit.amount)),
          paymentMethod: deposit.paymentMethod,
          contributionType: deposit.contributionType,
          recordedDatePkt: deposit.recordedDatePkt,
          transactionReference: deposit.transactionReference,
          status: deposit.status,
          hasReceipt: Boolean(deposit.receiptStorageKey),
          createdAt: deposit.createdAt.toISOString(),
        },
      });
    } catch (err) {
      if (err instanceof SavingsError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/deposits/:id/decision', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const { id } = request.params as { id: string };
    const parsed = decisionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid decision payload.' });
    }

    try {
      const result = await deps.savings.decideDeposit(
        ctx,
        id,
        parsed.data.decision,
        parsed.data.reason ? sanitizeUserText(parsed.data.reason, 300) : undefined
      );

      if (ctx.partner) {
        await deps.notifications.create({
          savingsGroupId: ctx.group.id,
          recipientUserId: ctx.partner.userId,
          actorUserId: ctx.user.id,
          type: parsed.data.decision === 'APPROVED' ? 'DEPOSIT_APPROVED' : 'DEPOSIT_REJECTED',
          title:
            parsed.data.decision === 'APPROVED' ? 'Deposit Approved' : 'Deposit Rejected',
          message: `${ctx.user.displayName} ${parsed.data.decision.toLowerCase()} your deposit ${result.deposit.transactionCode} (${formatPkr(result.deposit.amount)}).`,
          entityType: 'deposit',
          entityId: result.deposit.id,
        });
      }

      return {
        deposit: {
          id: result.deposit.id,
          transactionCode: result.deposit.transactionCode,
          status: result.deposit.status,
          amount: paisaToNumber(toPaisa(result.deposit.amount)),
          approvedAt: result.deposit.approvedAt?.toISOString() ?? null,
          rejectedAt: result.deposit.rejectedAt?.toISOString() ?? null,
        },
      };
    } catch (err) {
      if (err instanceof SavingsError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.get('/api/deposits/:id/receipt', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const { id } = request.params as { id: string };
    const deposit = await deps.prisma.deposit.findFirst({
      where: { id, savingsGroupId: ctx.group.id },
      select: { id: true, receiptStorageKey: true },
    });

    if (!deposit || !deposit.receiptStorageKey) {
      return reply.code(404).send({ error: 'Receipt not found for this deposit.' });
    }

    const signedUrl = await deps.storage.createSignedViewUrl(deposit.receiptStorageKey);
    if (!signedUrl) {
      return reply.code(503).send({ error: 'Private receipt storage is not configured.' });
    }

    return { url: signedUrl, expiresInSeconds: env.RECEIPT_SIGNED_URL_TTL_SECONDS };
  });

  // ===========================================================================
  // Approvals Center
  // ===========================================================================

  app.get('/api/approvals', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const pending = await deps.savings.getPendingItems(ctx.group.id);
    return {
      deposits: pending.deposits.map((d) => ({
        id: d.id,
        transactionCode: d.transactionCode,
        memberId: d.memberId,
        memberName: d.member.user.displayName,
        amount: paisaToNumber(toPaisa(d.amount)),
        paymentMethod: d.paymentMethod,
        contributionType: d.contributionType,
        transactionReference: d.transactionReference,
        note: d.note,
        hasReceipt: Boolean(d.receiptStorageKey),
        recordedDatePkt: d.recordedDatePkt,
        createdAt: d.createdAt.toISOString(),
        canAct: d.memberId !== ctx.member.id,
      })),
      withdrawals: pending.withdrawals.map((w) => ({
        id: w.id,
        transactionCode: w.transactionCode,
        memberId: w.requestedByMemberId,
        memberName: w.requestedByMember.user.displayName,
        amount: paisaToNumber(toPaisa(w.amount)),
        paymentMethod: w.paymentMethod,
        reason: w.reason,
        entryKind: w.entryKind,
        recordedDatePkt: w.recordedDatePkt,
        createdAt: w.createdAt.toISOString(),
        canAct: w.requestedByMemberId !== ctx.member.id,
      })),
      targetChanges: pending.targetChanges.map((t) => ({
        id: t.id,
        requestCode: t.requestCode,
        memberId: t.proposedByMemberId,
        memberName: t.proposedByMember.user.displayName,
        previousAmount: paisaToNumber(toPaisa(t.previousAmount)),
        proposedAmount: paisaToNumber(toPaisa(t.proposedAmount)),
        note: t.note,
        createdAt: t.createdAt.toISOString(),
        canAct: t.proposedByMemberId !== ctx.member.id,
      })),
    };
  });

  // ===========================================================================
  // Equal Daily Target & History
  // ===========================================================================

  app.get('/api/target', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const [settings, history] = await Promise.all([
      deps.prisma.savingsSettings.findUnique({ where: { savingsGroupId: ctx.group.id } }),
      deps.prisma.targetChangeRequest.findMany({
        where: { savingsGroupId: ctx.group.id },
        include: { proposedByMember: { include: { user: true } } },
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
    ]);

    const currentDaily = settings ? paisaToNumber(toPaisa(settings.dailyTargetAmount)) : 0;
    return {
      dailyTargetPerMember: currentDaily,
      combinedDailyTarget: currentDaily * 2,
      effectiveDate: settings?.targetEffectiveDate ?? getKarachiDateKey(),
      savingsGoal: settings?.savingsGoalAmount
        ? paisaToNumber(toPaisa(settings.savingsGoalAmount))
        : null,
      history: history.map((h) => ({
        id: h.id,
        requestCode: h.requestCode,
        proposedByMemberId: h.proposedByMemberId,
        proposedByName: h.proposedByMember.user.displayName,
        previousAmount: paisaToNumber(toPaisa(h.previousAmount)),
        proposedAmount: paisaToNumber(toPaisa(h.proposedAmount)),
        status: h.status,
        effectiveDatePkt: h.effectiveDatePkt,
        note: h.note,
        createdAt: h.createdAt.toISOString(),
        resolvedAt: h.resolvedAt?.toISOString() ?? null,
        canAct: h.status === 'PENDING' && h.proposedByMemberId !== ctx.member.id,
      })),
    };
  });

  app.post('/api/target/propose', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const parsed = proposeTargetSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid target proposal.' });
    }

    const amountPaisa = parseUserAmountPkr(String(parsed.data.amount));
    if (!amountPaisa) {
      return reply.code(400).send({ error: 'Please enter a valid positive target in PKR.' });
    }

    try {
      const reqItem = await deps.savings.proposeDailyTargetChange(
        ctx,
        amountPaisa,
        parsed.data.note ? sanitizeUserText(parsed.data.note, 300) : undefined
      );

      if (ctx.partner) {
        await deps.notifications.create({
          savingsGroupId: ctx.group.id,
          recipientUserId: ctx.partner.userId,
          actorUserId: ctx.user.id,
          type: 'TARGET_PROPOSED',
          title: 'New Daily Target Proposed',
          message: `${ctx.user.displayName} proposed changing the equal daily target from ${formatPkr(reqItem.previousAmount)} to ${formatPkr(reqItem.proposedAmount)} per member.`,
          entityType: 'target_change',
          entityId: reqItem.id,
        });
      }

      return reply.code(201).send({
        request: {
          id: reqItem.id,
          requestCode: reqItem.requestCode,
          previousAmount: paisaToNumber(toPaisa(reqItem.previousAmount)),
          proposedAmount: paisaToNumber(toPaisa(reqItem.proposedAmount)),
          status: reqItem.status,
          createdAt: reqItem.createdAt.toISOString(),
        },
      });
    } catch (err) {
      if (err instanceof SavingsError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/target/:id/decision', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const { id } = request.params as { id: string };
    const parsed = decisionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid target decision.' });
    }

    try {
      const result = await deps.savings.decideTargetChange(ctx, id, parsed.data.decision);
      if (ctx.partner) {
        await deps.notifications.create({
          savingsGroupId: ctx.group.id,
          recipientUserId: ctx.partner.userId,
          actorUserId: ctx.user.id,
          type: parsed.data.decision === 'APPROVED' ? 'TARGET_APPROVED' : 'TARGET_REJECTED',
          title:
            parsed.data.decision === 'APPROVED'
              ? 'Daily Target Approved'
              : 'Daily Target Change Rejected',
          message:
            parsed.data.decision === 'APPROVED'
              ? `${ctx.user.displayName} approved the new equal daily target of ${formatPkr(result.request.proposedAmount)} per member.`
              : `${ctx.user.displayName} rejected target change ${result.request.requestCode}. Target stays ${formatPkr(result.request.previousAmount)}.`,
          entityType: 'target_change',
          entityId: result.request.id,
        });
      }

      return { request: result.request };
    } catch (err) {
      if (err instanceof SavingsError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  // ===========================================================================
  // Shared Savings Goal
  // ===========================================================================

  app.put('/api/goal', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const parsed = goalSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid goal amount.' });
    }

    let goalDecimal: string | null = null;
    if (parsed.data.goalAmount !== null && String(parsed.data.goalAmount).trim() !== '') {
      const paisa = parseUserAmountPkr(String(parsed.data.goalAmount));
      if (!paisa) {
        return reply.code(400).send({ error: 'Please enter a valid positive savings goal in PKR.' });
      }
      goalDecimal = paisaToDecimalString(paisa);
    }

    const updated = await deps.prisma.$transaction(async (tx) => {
      const settings = await tx.savingsSettings.update({
        where: { savingsGroupId: ctx.group.id },
        data: { savingsGoalAmount: goalDecimal },
      });

      await writeAuditLog(tx, {
        savingsGroupId: ctx.group.id,
        actorUserId: ctx.user.id,
        action: 'SAVINGS_GOAL_UPDATED',
        entityType: 'savings_settings',
        entityId: settings.id,
        metadata: { savingsGoalPkr: goalDecimal },
      });

      return settings;
    });

    if (ctx.partner) {
      await deps.notifications.create({
        savingsGroupId: ctx.group.id,
        recipientUserId: ctx.partner.userId,
        actorUserId: ctx.user.id,
        type: 'GOAL_UPDATED',
        title: 'Shared Savings Goal Updated',
        message: goalDecimal
          ? `${ctx.user.displayName} updated the shared savings goal to ${formatPkr(goalDecimal)}.`
          : `${ctx.user.displayName} cleared the shared savings goal.`,
        entityType: 'savings_settings',
        entityId: updated.id,
      });
    }

    return {
      savingsGoal: updated.savingsGoalAmount
        ? paisaToNumber(toPaisa(updated.savingsGoalAmount))
        : null,
    };
  });

  // ===========================================================================
  // Withdrawals
  // ===========================================================================

  app.get('/api/withdrawals', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const [allTime, withdrawals] = await Promise.all([
      deps.savings.getGroupReport(ctx.group.id, 'ALL_TIME'),
      deps.prisma.withdrawal.findMany({
        where: { savingsGroupId: ctx.group.id },
        include: { requestedByMember: { include: { user: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);

    return {
      availableBalance: paisaToNumber(allTime.combinedNetConfirmedPaisa),
      pendingWithdrawalsTotal: paisaToNumber(allTime.combinedPendingWithdrawalsPaisa),
      items: withdrawals.map((w) => ({
        id: w.id,
        transactionCode: w.transactionCode,
        memberId: w.requestedByMemberId,
        memberName: w.requestedByMember.user.displayName,
        amount: paisaToNumber(toPaisa(w.amount)),
        paymentMethod: w.paymentMethod,
        entryKind: w.entryKind,
        reason: w.reason,
        status: w.status,
        recordedDatePkt: w.recordedDatePkt,
        createdAt: w.createdAt.toISOString(),
        approvedAt: w.approvedAt?.toISOString() ?? null,
        rejectedAt: w.rejectedAt?.toISOString() ?? null,
        canAct: w.status === 'PENDING' && w.requestedByMemberId !== ctx.member.id,
      })),
    };
  });

  app.post('/api/withdrawals', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const parsed = withdrawalSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid withdrawal request.' });
    }

    const amountPaisa = parseUserAmountPkr(String(parsed.data.amount));
    if (!amountPaisa) {
      return reply.code(400).send({ error: 'Please enter a valid positive withdrawal amount in PKR.' });
    }

    try {
      const withdrawal = await deps.savings.createWithdrawalRequest(ctx, {
        amountPaisa,
        paymentMethod: parsed.data.paymentMethod,
        reason: parsed.data.reason ? sanitizeUserText(parsed.data.reason, 400) : undefined,
      });

      if (ctx.partner) {
        await deps.notifications.create({
          savingsGroupId: ctx.group.id,
          recipientUserId: ctx.partner.userId,
          actorUserId: ctx.user.id,
          type: 'WITHDRAWAL_REQUESTED',
          title: 'Withdrawal Approval Requested',
          message: `${ctx.user.displayName} requested a withdrawal of ${formatPkr(amountPaisa)} (${formatPaymentMethod(parsed.data.paymentMethod)}). Ref: ${withdrawal.transactionCode}.`,
          entityType: 'withdrawal',
          entityId: withdrawal.id,
        });
      }

      return reply.code(201).send({
        withdrawal: {
          id: withdrawal.id,
          transactionCode: withdrawal.transactionCode,
          amount: paisaToNumber(toPaisa(withdrawal.amount)),
          paymentMethod: withdrawal.paymentMethod,
          status: withdrawal.status,
          reason: withdrawal.reason,
          createdAt: withdrawal.createdAt.toISOString(),
        },
      });
    } catch (err) {
      if (err instanceof SavingsError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/withdrawals/:id/decision', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const { id } = request.params as { id: string };
    const parsed = decisionSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid decision payload.' });
    }

    try {
      const result = await deps.savings.decideWithdrawal(
        ctx,
        id,
        parsed.data.decision,
        parsed.data.reason ? sanitizeUserText(parsed.data.reason, 300) : undefined
      );

      if (ctx.partner) {
        await deps.notifications.create({
          savingsGroupId: ctx.group.id,
          recipientUserId: ctx.partner.userId,
          actorUserId: ctx.user.id,
          type:
            parsed.data.decision === 'APPROVED' ? 'WITHDRAWAL_APPROVED' : 'WITHDRAWAL_REJECTED',
          title:
            parsed.data.decision === 'APPROVED'
              ? 'Withdrawal Approved'
              : 'Withdrawal Rejected',
          message: `${ctx.user.displayName} ${parsed.data.decision.toLowerCase()} withdrawal ${result.withdrawal.transactionCode} (${formatPkr(result.withdrawal.amount)}).`,
          entityType: 'withdrawal',
          entityId: result.withdrawal.id,
        });
      }

      return { withdrawal: result.withdrawal };
    } catch (err) {
      if (err instanceof SavingsError) {
        return reply.code(400).send({ error: err.message });
      }
      throw err;
    }
  });

  // ===========================================================================
  // Transaction History + Filtering + CSV Export
  // ===========================================================================

  async function queryFilteredTransactions(groupId: string, query: Record<string, string | undefined>) {
    const period = (query.period ?? 'ALL_TIME') as ReportPeriod;
    const memberId = query.memberId && query.memberId !== 'ALL' ? query.memberId : undefined;
    const type = query.type ?? 'ALL';
    const status = query.status ?? 'ALL';
    const search = (query.search ?? '').trim().toLowerCase();

    const now = new Date();
    let startDateKey: string | null = null;
    let endDateKey: string | null = null;

    if (period === 'TODAY') {
      const todayKey = getKarachiDateKey(now);
      startDateKey = todayKey;
      endDateKey = todayKey;
    } else if (period === 'WEEK') {
      const w = getWeekRangeUtc(now);
      startDateKey = w.startDateKey;
      endDateKey = w.endDateKey;
    } else if (period === 'MONTH') {
      const m = getMonthRangeUtc(now);
      startDateKey = m.startDateKey;
      endDateKey = m.endDateKey;
    }

    const [deposits, withdrawals] = await Promise.all([
      deps.prisma.deposit.findMany({
        where: {
          savingsGroupId: groupId,
          ...(memberId ? { memberId } : {}),
          ...(status !== 'ALL' ? { status: status as 'PENDING' | 'APPROVED' | 'REJECTED' } : {}),
          ...(startDateKey && endDateKey
            ? { recordedDatePkt: { gte: startDateKey, lte: endDateKey } }
            : {}),
          ...(type === 'DAILY' || type === 'EXTRA' ? { contributionType: type } : {}),
        },
        include: { member: { include: { user: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      type === 'DAILY' || type === 'EXTRA'
        ? Promise.resolve([])
        : deps.prisma.withdrawal.findMany({
            where: {
              savingsGroupId: groupId,
              ...(memberId ? { requestedByMemberId: memberId } : {}),
              ...(status !== 'ALL'
                ? { status: status as 'PENDING' | 'APPROVED' | 'REJECTED' }
                : {}),
              ...(startDateKey && endDateKey
                ? { recordedDatePkt: { gte: startDateKey, lte: endDateKey } }
                : {}),
            },
            include: { requestedByMember: { include: { user: true } } },
            orderBy: { createdAt: 'desc' },
          }),
    ]);

    const rows = [
      ...(type === 'WITHDRAWAL'
        ? []
        : deposits.map((d) => ({
            id: d.id,
            code: d.transactionCode,
            kind: d.entryKind === 'ADJUSTMENT' ? 'ADJ_DEPOSIT' : 'DEPOSIT',
            memberId: d.memberId,
            memberName: d.member.user.displayName,
            category: d.contributionType,
            amount: paisaToNumber(toPaisa(d.amount)),
            paymentMethod: d.paymentMethod,
            transactionReference: d.transactionReference,
            note: d.note,
            hasReceipt: Boolean(d.receiptStorageKey),
            status: d.status,
            recordedDatePkt: d.recordedDatePkt,
            createdAt: d.createdAt.toISOString(),
            approvedAt: d.approvedAt?.toISOString() ?? null,
          }))),
      ...withdrawals.map((w) => ({
        id: w.id,
        code: w.transactionCode,
        kind: w.entryKind === 'ADJUSTMENT' ? 'ADJ_WITHDRAWAL' : 'WITHDRAWAL',
        memberId: w.requestedByMemberId,
        memberName: w.requestedByMember.user.displayName,
        category: 'WITHDRAWAL',
        amount: -paisaToNumber(toPaisa(w.amount)),
        paymentMethod: w.paymentMethod,
        transactionReference: null,
        note: w.reason,
        hasReceipt: false,
        status: w.status,
        recordedDatePkt: w.recordedDatePkt,
        createdAt: w.createdAt.toISOString(),
        approvedAt: w.approvedAt?.toISOString() ?? null,
      })),
    ];

    const filtered = search
      ? rows.filter(
          (r) =>
            r.code.toLowerCase().includes(search) ||
            r.memberName.toLowerCase().includes(search) ||
            (r.transactionReference ?? '').toLowerCase().includes(search) ||
            (r.note ?? '').toLowerCase().includes(search)
        )
      : rows;

    return filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  app.get('/api/transactions', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const query = request.query as Record<string, string | undefined>;
    const items = await queryFilteredTransactions(ctx.group.id, query);
    const groupMembers = [
      { memberId: ctx.member.id, displayName: ctx.user.displayName, slotNumber: ctx.member.slotNumber },
      ...(ctx.partner
        ? [{ memberId: ctx.partner.id, displayName: ctx.partner.user.displayName, slotNumber: ctx.partner.slotNumber }]
        : []),
    ].sort((a, b) => a.slotNumber - b.slotNumber);

    return {
      items,
      members: groupMembers.map(({ memberId: id, displayName }) => ({ memberId: id, displayName })),
    };
  });

  app.get('/api/transactions/export', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const query = request.query as Record<string, string | undefined>;
    const items = await queryFilteredTransactions(ctx.group.id, query);

    const header = [
      'Transaction ID',
      'Date (PKT)',
      'Created At (UTC)',
      'Member',
      'Category',
      'Amount (PKR)',
      'Payment Method',
      'Reference',
      'Status',
      'Note',
    ];

    const csvLines = [
      header.map(escapeCsvCell).join(','),
      ...items.map((r) =>
        [
          r.code,
          r.recordedDatePkt,
          r.createdAt,
          r.memberName,
          r.category,
          r.amount.toFixed(2),
          formatPaymentMethod(r.paymentMethod),
          r.transactionReference ?? '',
          r.status,
          r.note ?? '',
        ]
          .map(escapeCsvCell)
          .join(',')
      ),
    ];

    const dateTag = getKarachiDateKey();
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="dosti-savings-${dateTag}.csv"`)
      .send(csvLines.join('\r\n'));
  });

  // ===========================================================================
  // Reports & Analytics Charts (100% live PostgreSQL data)
  // ===========================================================================

  app.get('/api/reports', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const now = new Date();
    const todayKey = getKarachiDateKey(now);

    const [today, week, month, allTime, approvedDeposits, approvedWithdrawals] = await Promise.all([
      deps.savings.getGroupReport(ctx.group.id, 'TODAY', now),
      deps.savings.getGroupReport(ctx.group.id, 'WEEK', now),
      deps.savings.getGroupReport(ctx.group.id, 'MONTH', now),
      deps.savings.getGroupReport(ctx.group.id, 'ALL_TIME', now),
      deps.prisma.deposit.findMany({
        where: { savingsGroupId: ctx.group.id, status: 'APPROVED' },
        select: { memberId: true, amount: true, contributionType: true, recordedDatePkt: true },
        orderBy: { recordedDatePkt: 'asc' },
      }),
      deps.prisma.withdrawal.findMany({
        where: { savingsGroupId: ctx.group.id, status: 'APPROVED' },
        select: { amount: true, recordedDatePkt: true },
        orderBy: { recordedDatePkt: 'asc' },
      }),
    ]);

    const sortedMembers = [
      { id: ctx.member.id, displayName: ctx.user.displayName, slotNumber: ctx.member.slotNumber },
      ...(ctx.partner
        ? [{ id: ctx.partner.id, displayName: ctx.partner.user.displayName, slotNumber: ctx.partner.slotNumber }]
        : []),
    ].sort((a, b) => a.slotNumber - b.slotNumber);
    const m1 = sortedMembers[0];
    const m2 = sortedMembers[1];

    // Daily 30-day chart series + cumulative combined growth
    const start30 = addDaysToKey(todayKey, -29);
    const keys30 = enumerateDateKeys(start30, todayKey);

    let cumulativePaisa = 0n;
    for (const d of approvedDeposits) {
      if (d.recordedDatePkt < start30) cumulativePaisa += toPaisa(d.amount);
    }
    for (const w of approvedWithdrawals) {
      if (w.recordedDatePkt < start30) cumulativePaisa -= toPaisa(w.amount);
    }

    const dailySeries = keys30.map((dateKey) => {
      let f1 = 0n;
      let f2 = 0n;
      let daily = 0n;
      let extra = 0n;
      let withdrawn = 0n;

      for (const d of approvedDeposits) {
        if (d.recordedDatePkt !== dateKey) continue;
        const amt = toPaisa(d.amount);
        if (m1 && d.memberId === m1.id) f1 += amt;
        if (m2 && d.memberId === m2.id) f2 += amt;
        if (d.contributionType === 'DAILY') daily += amt;
        else extra += amt;
      }
      for (const w of approvedWithdrawals) {
        if (w.recordedDatePkt === dateKey) withdrawn += toPaisa(w.amount);
      }

      cumulativePaisa += daily + extra - withdrawn;
      return {
        date: dateKey.slice(5), // MM-DD
        fullDate: dateKey,
        member1: paisaToNumber(f1),
        member2: paisaToNumber(f2),
        daily: paisaToNumber(daily),
        extra: paisaToNumber(extra),
        combined: paisaToNumber(daily + extra),
        cumulative: paisaToNumber(cumulativePaisa),
      };
    });

    // Weekly series (last 8 weeks)
    const weeklySeries = [];
    const thisWeek = getWeekRangeUtc(now);
    for (let i = 7; i >= 0; i -= 1) {
      const ws = addDaysToKey(thisWeek.startDateKey, -i * 7);
      const we = addDaysToKey(ws, 6);
      let daily = 0n;
      let extra = 0n;
      for (const d of approvedDeposits) {
        if (d.recordedDatePkt >= ws && d.recordedDatePkt <= we) {
          if (d.contributionType === 'DAILY') daily += toPaisa(d.amount);
          else extra += toPaisa(d.amount);
        }
      }
      weeklySeries.push({
        label: ws.slice(5),
        range: `${ws} to ${we}`,
        daily: paisaToNumber(daily),
        extra: paisaToNumber(extra),
        total: paisaToNumber(daily + extra),
      });
    }

    // Monthly series (last 6 months)
    const currentYM = todayKey.slice(0, 7);
    const monthlySeries = [];
    for (let i = 5; i >= 0; i -= 1) {
      const ym = shiftMonthKey(currentYM, -i);
      let daily = 0n;
      let extra = 0n;
      for (const d of approvedDeposits) {
        if (d.recordedDatePkt.startsWith(ym)) {
          if (d.contributionType === 'DAILY') daily += toPaisa(d.amount);
          else extra += toPaisa(d.amount);
        }
      }
      monthlySeries.push({
        month: ym,
        daily: paisaToNumber(daily),
        extra: paisaToNumber(extra),
        total: paisaToNumber(daily + extra),
      });
    }

    const serializeSummary = (r: typeof allTime) => ({
      periodLabel: r.periodLabel,
      dailyConfirmed: paisaToNumber(r.combinedDailyConfirmedPaisa),
      extraConfirmed: paisaToNumber(r.combinedExtraConfirmedPaisa),
      withdrawalsConfirmed: paisaToNumber(r.combinedWithdrawalsConfirmedPaisa),
      netConfirmed: paisaToNumber(r.combinedNetConfirmedPaisa),
      pendingDeposits: paisaToNumber(r.combinedPendingDepositsPaisa),
      periodTarget: paisaToNumber(r.periodCombinedTargetPaisa),
      remainingTarget: paisaToNumber(r.periodRemainingTargetPaisa),
    });

    return {
      summaries: {
        today: serializeSummary(today),
        week: serializeSummary(week),
        month: serializeSummary(month),
        allTime: serializeSummary(allTime),
      },
      memberNames: {
        member1: m1?.displayName ?? 'Friend 1',
        member2: m2?.displayName ?? 'Friend 2',
      },
      memberComparison: allTime.members.map((m) => ({
        name: m.displayName,
        daily: paisaToNumber(m.dailyConfirmedPaisa),
        extra: paisaToNumber(m.extraConfirmedPaisa),
        withdrawals: paisaToNumber(m.withdrawalsConfirmedPaisa),
        total: paisaToNumber(m.netConfirmedPaisa),
      })),
      dailySeries,
      weeklySeries,
      monthlySeries,
    };
  });

  // ===========================================================================
  // Notifications & Reminder Settings
  // ===========================================================================

  app.get('/api/notifications', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const result = await deps.notifications.listForUser(ctx.user.id, 40);
    return {
      unreadCount: result.unreadCount,
      items: result.items.map((n) => ({
        id: n.id,
        type: n.type,
        title: n.title,
        message: n.message,
        actorName: n.actor?.displayName ?? null,
        entityType: n.entityType,
        entityId: n.entityId,
        isRead: n.isRead,
        createdAt: n.createdAt.toISOString(),
      })),
    };
  });

  app.post('/api/notifications/:id/read', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const { id } = request.params as { id: string };
    await deps.notifications.markRead(ctx.user.id, id);
    return { ok: true };
  });

  app.post('/api/notifications/read-all', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const updated = await deps.notifications.markAllRead(ctx.user.id);
    return { ok: true, updated };
  });

  app.get('/api/settings', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const reminder = await deps.savings.getMemberReminder(ctx.group.id, ctx.member.id);
    return {
      groupName: ctx.group.name,
      timezone: ctx.group.timezone,
      currency: ctx.group.currency,
      receiptStorageEnabled: deps.storage.enabled,
      reminder: {
        reminderTime: reminder?.reminderTime ?? ctx.group.settings?.defaultReminderTime ?? '21:00',
        isEnabled: reminder?.isEnabled ?? true,
        timezone: reminder?.timezone ?? 'Asia/Karachi',
      },
    };
  });

  app.patch('/api/settings/reminder', async (request, reply) => {
    const ctx = await requireAuth(request, reply);
    if (!ctx) return;

    const parsed = reminderUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid reminder settings.' });
    }
    if (parsed.data.reminderTime && !isValidTimeHHMM(parsed.data.reminderTime)) {
      return reply.code(400).send({ error: 'Reminder time must be HH:MM (24-hour PKT).' });
    }

    const updated = await deps.savings.updateMemberReminder(ctx, parsed.data);
    return {
      reminder: {
        reminderTime: updated.reminderTime,
        isEnabled: updated.isEnabled,
        timezone: updated.timezone,
      },
    };
  });
}
