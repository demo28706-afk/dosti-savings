import type {
  Deposit,
  PaymentMethod,
  PrismaClient,
  TargetChangeRequest,
  Withdrawal,
} from '@prisma/client';
import type {
  CreateDepositInput,
  DepositLedgerRow,
  GroupReport,
  MemberContext,
  ReportPeriod,
  WithdrawalLedgerRow,
} from '../types/domain';
import { generateTransactionCode, isUuid } from '../utils/crypto';
import { paisaToDecimalString, toPaisa } from '../utils/money';
import { getKarachiDateKey, isValidTimeHHMM } from '../utils/time';
import { writeAuditLog } from './audit.service';
import { calculateGroupReport } from './calculations.service';

export class SavingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SavingsError';
  }
}

export class SavingsService {
  constructor(private readonly prisma: PrismaClient) {}

  private ensureActiveGroup(ctx: MemberContext): void {
    if (ctx.group.status !== 'ACTIVE' || ctx.member.status !== 'ACTIVE') {
      throw new SavingsError(
        'Both friends must confirm registration before recording transactions. Reply /confirm to activate Dosti Savings.'
      );
    }
    if (!ctx.partner) {
      throw new SavingsError('Partner member is not registered yet.');
    }
  }

  /**
   * Submits a new deposit in PENDING status.
   * Confirmed balance NEVER increases until the partner explicitly approves it.
   */
  async createPendingDeposit(
    ctx: MemberContext,
    input: Omit<CreateDepositInput, 'savingsGroupId' | 'memberId'>
  ): Promise<Deposit> {
    this.ensureActiveGroup(ctx);
    const partner = ctx.partner!;

    if (input.amountPaisa <= 0n) {
      throw new SavingsError('Deposit amount must be greater than zero PKR.');
    }

    const recordedDatePkt = input.recordedDatePkt ?? getKarachiDateKey();
    const prefix = input.entryKind === 'ADJUSTMENT' ? 'ADJ' : 'DEP';
    const transactionCode = generateTransactionCode(prefix);

    return this.prisma.$transaction(async (tx) => {
      const deposit = await tx.deposit.create({
        data: {
          transactionCode,
          savingsGroupId: ctx.group.id,
          memberId: ctx.member.id,
          amount: paisaToDecimalString(input.amountPaisa),
          currency: 'PKR',
          paymentMethod: input.paymentMethod,
          contributionType: input.contributionType,
          entryKind: input.entryKind ?? 'REGULAR',
          originalTransactionCode: input.originalTransactionCode ?? null,
          transactionReference: input.transactionReference ?? null,
          receiptStorageKey: input.receiptStorageKey ?? null,
          receiptMimeType: input.receiptMimeType ?? null,
          note: input.note ?? null,
          status: 'PENDING',
          recordedDatePkt,
          webhookEventId: input.webhookEventId ?? null,
        },
      });

      // Partner must review & approve/reject
      await tx.depositApproval.create({
        data: {
          depositId: deposit.id,
          approverMemberId: partner.id,
          decision: 'PENDING',
        },
      });

      await writeAuditLog(tx, {
        savingsGroupId: ctx.group.id,
        actorUserId: ctx.user.id,
        actorWaId: ctx.user.waId,
        action: input.entryKind === 'ADJUSTMENT' ? 'ADJUSTMENT_DEPOSIT_REQUESTED' : 'DEPOSIT_SUBMITTED',
        entityType: 'deposit',
        entityId: deposit.id,
        metadata: {
          transactionCode,
          amountPkr: paisaToDecimalString(input.amountPaisa),
          paymentMethod: input.paymentMethod,
          contributionType: input.contributionType,
          hasReceipt: Boolean(input.receiptStorageKey),
          originalTransactionCode: input.originalTransactionCode ?? null,
        },
      });

      return deposit;
    });
  }

  /**
   * Partner approves or rejects a pending deposit atomically.
   * Prevents self-approval and double-processing race conditions.
   */
  async decideDeposit(
    ctx: MemberContext,
    depositIdOrCode: string,
    decision: 'APPROVED' | 'REJECTED',
    reason?: string
  ): Promise<{ deposit: Deposit; submitterWaId: string; submitterName: string }> {
    this.ensureActiveGroup(ctx);

    return this.prisma.$transaction(async (tx) => {
      const normalizedRef = depositIdOrCode.trim();
      const deposit = await tx.deposit.findFirst({
        where: {
          savingsGroupId: ctx.group.id,
          ...(isUuid(normalizedRef)
            ? { id: normalizedRef }
            : { transactionCode: normalizedRef.toUpperCase() }),
        },
        include: {
          member: { include: { user: true } },
        },
      });

      if (!deposit) {
        throw new SavingsError('Deposit record not found.');
      }

      if (deposit.memberId === ctx.member.id) {
        throw new SavingsError('You cannot approve or reject your own deposit. Your friend must review it.');
      }

      if (deposit.status !== 'PENDING') {
        throw new SavingsError(
          `Deposit ${deposit.transactionCode} is already ${deposit.status.toLowerCase()}.`
        );
      }

      const now = new Date();
      const updatedCount = await tx.deposit.updateMany({
        where: { id: deposit.id, status: 'PENDING' },
        data: {
          status: decision,
          approvedAt: decision === 'APPROVED' ? now : null,
          rejectedAt: decision === 'REJECTED' ? now : null,
        },
      });

      if (updatedCount.count !== 1) {
        throw new SavingsError('This deposit was already processed.');
      }

      await tx.depositApproval.upsert({
        where: {
          depositId_approverMemberId: {
            depositId: deposit.id,
            approverMemberId: ctx.member.id,
          },
        },
        update: {
          decision,
          reason: reason ?? null,
          decidedAt: now,
        },
        create: {
          depositId: deposit.id,
          approverMemberId: ctx.member.id,
          decision,
          reason: reason ?? null,
          decidedAt: now,
        },
      });

      const updated = await tx.deposit.findUniqueOrThrow({ where: { id: deposit.id } });

      await writeAuditLog(tx, {
        savingsGroupId: ctx.group.id,
        actorUserId: ctx.user.id,
        actorWaId: ctx.user.waId,
        action: decision === 'APPROVED' ? 'DEPOSIT_APPROVED' : 'DEPOSIT_REJECTED',
        entityType: 'deposit',
        entityId: deposit.id,
        metadata: {
          transactionCode: deposit.transactionCode,
          amountPkr: deposit.amount.toString(),
          reason: reason ?? null,
        },
      });

      return {
        deposit: updated,
        submitterWaId: deposit.member.user.waId,
        submitterName: deposit.member.user.displayName,
      };
    });
  }

  /**
   * Proposes changing the equal shared daily target.
   * Proposer's approval is recorded immediately; target updates ONLY when partner approves.
   */
  async proposeDailyTargetChange(
    ctx: MemberContext,
    newTargetPaisa: bigint,
    note?: string
  ): Promise<TargetChangeRequest> {
    this.ensureActiveGroup(ctx);
    const partner = ctx.partner!;

    if (newTargetPaisa <= 0n) {
      throw new SavingsError('Daily target must be greater than zero PKR.');
    }

    const currentTargetPaisa = ctx.group.settings
      ? toPaisa(ctx.group.settings.dailyTargetAmount)
      : 0n;

    if (currentTargetPaisa === newTargetPaisa) {
      throw new SavingsError('The new daily target is already the current active target.');
    }

    return this.prisma.$transaction(async (tx) => {
      // Cancel any stale pending request from the same group to keep workflow unambiguous
      await tx.targetChangeRequest.updateMany({
        where: { savingsGroupId: ctx.group.id, status: 'PENDING' },
        data: { status: 'CANCELLED', resolvedAt: new Date() },
      });

      const request = await tx.targetChangeRequest.create({
        data: {
          requestCode: generateTransactionCode('TGT'),
          savingsGroupId: ctx.group.id,
          proposedByMemberId: ctx.member.id,
          previousAmount: paisaToDecimalString(currentTargetPaisa),
          proposedAmount: paisaToDecimalString(newTargetPaisa),
          status: 'PENDING',
          note: note ?? null,
        },
      });

      await tx.targetChangeApproval.createMany({
        data: [
          {
            targetChangeRequestId: request.id,
            approverMemberId: ctx.member.id,
            decision: 'APPROVED',
            decidedAt: new Date(),
          },
          {
            targetChangeRequestId: request.id,
            approverMemberId: partner.id,
            decision: 'PENDING',
          },
        ],
      });

      await writeAuditLog(tx, {
        savingsGroupId: ctx.group.id,
        actorUserId: ctx.user.id,
        actorWaId: ctx.user.waId,
        action: 'DAILY_TARGET_CHANGE_PROPOSED',
        entityType: 'target_change_request',
        entityId: request.id,
        metadata: {
          requestCode: request.requestCode,
          previousAmountPkr: paisaToDecimalString(currentTargetPaisa),
          proposedAmountPkr: paisaToDecimalString(newTargetPaisa),
        },
      });

      return request;
    });
  }

  /**
   * Partner approves/rejects a daily target proposal.
   * Updates `savings_settings.daily_target_amount` ONLY when both members approve.
   */
  async decideTargetChange(
    ctx: MemberContext,
    requestIdOrCode: string,
    decision: 'APPROVED' | 'REJECTED'
  ): Promise<{ request: TargetChangeRequest; proposerWaId: string; proposerName: string }> {
    this.ensureActiveGroup(ctx);

    return this.prisma.$transaction(async (tx) => {
      const normalizedRef = requestIdOrCode.trim();
      const request = await tx.targetChangeRequest.findFirst({
        where: {
          savingsGroupId: ctx.group.id,
          ...(isUuid(normalizedRef)
            ? { id: normalizedRef }
            : { requestCode: normalizedRef.toUpperCase() }),
        },
        include: {
          proposedByMember: { include: { user: true } },
          approvals: true,
        },
      });

      if (!request) {
        throw new SavingsError('Target change request not found.');
      }

      if (request.proposedByMemberId === ctx.member.id) {
        throw new SavingsError('You already approved your own proposal. Waiting for your friend.');
      }

      if (request.status !== 'PENDING') {
        throw new SavingsError(`Target request ${request.requestCode} is already ${request.status.toLowerCase()}.`);
      }

      const now = new Date();
      await tx.targetChangeApproval.upsert({
        where: {
          targetChangeRequestId_approverMemberId: {
            targetChangeRequestId: request.id,
            approverMemberId: ctx.member.id,
          },
        },
        update: { decision, decidedAt: now },
        create: {
          targetChangeRequestId: request.id,
          approverMemberId: ctx.member.id,
          decision,
          decidedAt: now,
        },
      });

      const approvals = await tx.targetChangeApproval.findMany({
        where: { targetChangeRequestId: request.id },
      });

      const bothApproved = approvals.length === 2 && approvals.every((a) => a.decision === 'APPROVED');

      let finalStatus: 'APPROVED' | 'REJECTED' = decision;
      if (decision === 'APPROVED' && bothApproved) {
        const updated = await tx.targetChangeRequest.updateMany({
          where: { id: request.id, status: 'PENDING' },
          data: {
            status: 'APPROVED',
            effectiveDatePkt: getKarachiDateKey(now),
            resolvedAt: now,
          },
        });
        if (updated.count !== 1) {
          throw new SavingsError('Target change request was already processed.');
        }

        await tx.savingsSettings.update({
          where: { savingsGroupId: ctx.group.id },
          data: {
            dailyTargetAmount: request.proposedAmount,
            targetEffectiveDate: getKarachiDateKey(now),
          },
        });

        finalStatus = 'APPROVED';
      } else if (decision === 'REJECTED') {
        await tx.targetChangeRequest.updateMany({
          where: { id: request.id, status: 'PENDING' },
          data: { status: 'REJECTED', resolvedAt: now },
        });
        finalStatus = 'REJECTED';
      }

      const refreshed = await tx.targetChangeRequest.findUniqueOrThrow({ where: { id: request.id } });

      await writeAuditLog(tx, {
        savingsGroupId: ctx.group.id,
        actorUserId: ctx.user.id,
        actorWaId: ctx.user.waId,
        action: finalStatus === 'APPROVED' ? 'DAILY_TARGET_CHANGE_APPROVED' : 'DAILY_TARGET_CHANGE_REJECTED',
        entityType: 'target_change_request',
        entityId: request.id,
        metadata: {
          requestCode: request.requestCode,
          previousAmountPkr: request.previousAmount.toString(),
          proposedAmountPkr: request.proposedAmount.toString(),
        },
      });

      return {
        request: refreshed,
        proposerWaId: request.proposedByMember.user.waId,
        proposerName: request.proposedByMember.user.displayName,
      };
    });
  }

  /**
   * Creates a withdrawal (or reversal adjustment) request.
   * Requires approval from BOTH members before deducting from confirmed savings balance.
   */
  async createWithdrawalRequest(
    ctx: MemberContext,
    params: {
      amountPaisa: bigint;
      paymentMethod: PaymentMethod;
      reason?: string;
      entryKind?: 'REGULAR' | 'ADJUSTMENT';
      originalTransactionCode?: string;
    }
  ): Promise<Withdrawal> {
    this.ensureActiveGroup(ctx);
    const partner = ctx.partner!;

    if (params.amountPaisa <= 0n) {
      throw new SavingsError('Withdrawal amount must be greater than zero PKR.');
    }

    const report = await this.getGroupReport(ctx.group.id, 'ALL_TIME');
    if (params.amountPaisa > report.combinedNetConfirmedPaisa) {
      throw new SavingsError(
        `Insufficient confirmed balance. Available combined balance is less than the requested withdrawal.`
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const code = generateTransactionCode(params.entryKind === 'ADJUSTMENT' ? 'ADJ' : 'WDR');
      const withdrawal = await tx.withdrawal.create({
        data: {
          transactionCode: code,
          savingsGroupId: ctx.group.id,
          requestedByMemberId: ctx.member.id,
          amount: paisaToDecimalString(params.amountPaisa),
          currency: 'PKR',
          paymentMethod: params.paymentMethod,
          entryKind: params.entryKind ?? 'REGULAR',
          originalTransactionCode: params.originalTransactionCode ?? null,
          reason: params.reason ?? null,
          status: 'PENDING',
          recordedDatePkt: getKarachiDateKey(),
        },
      });

      await tx.withdrawalApproval.createMany({
        data: [
          {
            withdrawalId: withdrawal.id,
            approverMemberId: ctx.member.id,
            decision: 'APPROVED',
            decidedAt: new Date(),
          },
          {
            withdrawalId: withdrawal.id,
            approverMemberId: partner.id,
            decision: 'PENDING',
          },
        ],
      });

      await writeAuditLog(tx, {
        savingsGroupId: ctx.group.id,
        actorUserId: ctx.user.id,
        actorWaId: ctx.user.waId,
        action: params.entryKind === 'ADJUSTMENT' ? 'ADJUSTMENT_WITHDRAWAL_REQUESTED' : 'WITHDRAWAL_REQUESTED',
        entityType: 'withdrawal',
        entityId: withdrawal.id,
        metadata: {
          transactionCode: code,
          amountPkr: paisaToDecimalString(params.amountPaisa),
          paymentMethod: params.paymentMethod,
          reason: params.reason ?? null,
          originalTransactionCode: params.originalTransactionCode ?? null,
        },
      });

      return withdrawal;
    });
  }

  async decideWithdrawal(
    ctx: MemberContext,
    withdrawalIdOrCode: string,
    decision: 'APPROVED' | 'REJECTED',
    reason?: string
  ): Promise<{ withdrawal: Withdrawal; requesterWaId: string; requesterName: string }> {
    this.ensureActiveGroup(ctx);

    return this.prisma.$transaction(async (tx) => {
      const normalizedRef = withdrawalIdOrCode.trim();
      const withdrawal = await tx.withdrawal.findFirst({
        where: {
          savingsGroupId: ctx.group.id,
          ...(isUuid(normalizedRef)
            ? { id: normalizedRef }
            : { transactionCode: normalizedRef.toUpperCase() }),
        },
        include: {
          requestedByMember: { include: { user: true } },
        },
      });

      if (!withdrawal) {
        throw new SavingsError('Withdrawal request not found.');
      }

      if (withdrawal.requestedByMemberId === ctx.member.id) {
        throw new SavingsError('You already approved your withdrawal request. Waiting for your friend.');
      }

      if (withdrawal.status !== 'PENDING') {
        throw new SavingsError(
          `Withdrawal ${withdrawal.transactionCode} is already ${withdrawal.status.toLowerCase()}.`
        );
      }

      if (decision === 'APPROVED') {
        // Re-check confirmed balance inside transaction before finalizing withdrawal
        const [approvedDeposits, approvedWithdrawals] = await Promise.all([
          tx.deposit.aggregate({
            where: { savingsGroupId: ctx.group.id, status: 'APPROVED' },
            _sum: { amount: true },
          }),
          tx.withdrawal.aggregate({
            where: { savingsGroupId: ctx.group.id, status: 'APPROVED' },
            _sum: { amount: true },
          }),
        ]);

        const totalDeposits = approvedDeposits._sum.amount ? toPaisa(approvedDeposits._sum.amount) : 0n;
        const totalWithdrawals = approvedWithdrawals._sum.amount
          ? toPaisa(approvedWithdrawals._sum.amount)
          : 0n;
        const available = totalDeposits - totalWithdrawals;

        if (toPaisa(withdrawal.amount) > available) {
          throw new SavingsError('Cannot approve: withdrawal exceeds current confirmed balance.');
        }
      }

      const now = new Date();
      await tx.withdrawalApproval.upsert({
        where: {
          withdrawalId_approverMemberId: {
            withdrawalId: withdrawal.id,
            approverMemberId: ctx.member.id,
          },
        },
        update: { decision, reason: reason ?? null, decidedAt: now },
        create: {
          withdrawalId: withdrawal.id,
          approverMemberId: ctx.member.id,
          decision,
          reason: reason ?? null,
          decidedAt: now,
        },
      });

      const approvals = await tx.withdrawalApproval.findMany({
        where: { withdrawalId: withdrawal.id },
      });
      const bothApproved = approvals.length === 2 && approvals.every((a) => a.decision === 'APPROVED');

      if (decision === 'APPROVED' && bothApproved) {
        const updated = await tx.withdrawal.updateMany({
          where: { id: withdrawal.id, status: 'PENDING' },
          data: { status: 'APPROVED', approvedAt: now },
        });
        if (updated.count !== 1) {
          throw new SavingsError('Withdrawal request was already processed.');
        }
      } else if (decision === 'REJECTED') {
        await tx.withdrawal.updateMany({
          where: { id: withdrawal.id, status: 'PENDING' },
          data: { status: 'REJECTED', rejectedAt: now },
        });
      }

      const refreshed = await tx.withdrawal.findUniqueOrThrow({ where: { id: withdrawal.id } });

      await writeAuditLog(tx, {
        savingsGroupId: ctx.group.id,
        actorUserId: ctx.user.id,
        actorWaId: ctx.user.waId,
        action: decision === 'APPROVED' ? 'WITHDRAWAL_APPROVED' : 'WITHDRAWAL_REJECTED',
        entityType: 'withdrawal',
        entityId: withdrawal.id,
        metadata: {
          transactionCode: withdrawal.transactionCode,
          amountPkr: withdrawal.amount.toString(),
          reason: reason ?? null,
        },
      });

      return {
        withdrawal: refreshed,
        requesterWaId: withdrawal.requestedByMember.user.waId,
        requesterName: withdrawal.requestedByMember.user.displayName,
      };
    });
  }

  /**
   * Computes a live savings report directly from PostgreSQL records.
   */
  async getGroupReport(groupId: string, period: ReportPeriod, now: Date = new Date()): Promise<GroupReport> {
    const group = await this.prisma.savingsGroup.findUniqueOrThrow({
      where: { id: groupId },
      include: {
        settings: true,
        members: {
          include: { user: true },
          orderBy: { slotNumber: 'asc' },
        },
      },
    });

    const [deposits, withdrawals] = await Promise.all([
      this.prisma.deposit.findMany({
        where: {
          savingsGroupId: groupId,
          status: { in: ['APPROVED', 'PENDING'] },
        },
        select: {
          memberId: true,
          amount: true,
          contributionType: true,
          entryKind: true,
          status: true,
          recordedDatePkt: true,
        },
      }),
      this.prisma.withdrawal.findMany({
        where: {
          savingsGroupId: groupId,
          status: { in: ['APPROVED', 'PENDING'] },
        },
        select: {
          requestedByMemberId: true,
          amount: true,
          entryKind: true,
          status: true,
          recordedDatePkt: true,
        },
      }),
    ]);

    const depositRows: DepositLedgerRow[] = deposits.map((d) => ({
      memberId: d.memberId,
      amountPaisa: toPaisa(d.amount),
      contributionType: d.contributionType,
      entryKind: d.entryKind,
      status: d.status,
      recordedDatePkt: d.recordedDatePkt,
    }));

    const withdrawalRows: WithdrawalLedgerRow[] = withdrawals.map((w) => ({
      memberId: w.requestedByMemberId,
      amountPaisa: toPaisa(w.amount),
      entryKind: w.entryKind,
      status: w.status,
      recordedDatePkt: w.recordedDatePkt,
    }));

    const activatedDateKey = getKarachiDateKey(group.activatedAt ?? group.createdAt);
    const dailyTargetPaisa = group.settings ? toPaisa(group.settings.dailyTargetAmount) : 0n;

    return calculateGroupReport({
      period,
      now,
      groupActivatedDateKey: activatedDateKey,
      dailyTargetPerMemberPaisa: dailyTargetPaisa,
      members: group.members.map((m) => ({
        memberId: m.id,
        displayName: m.user.displayName,
        slotNumber: m.slotNumber,
      })),
      deposits: depositRows,
      withdrawals: withdrawalRows,
    });
  }

  async getRecentHistory(groupId: string, limit = 12) {
    const [deposits, withdrawals] = await Promise.all([
      this.prisma.deposit.findMany({
        where: { savingsGroupId: groupId },
        include: { member: { include: { user: true } } },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      this.prisma.withdrawal.findMany({
        where: { savingsGroupId: groupId },
        include: { requestedByMember: { include: { user: true } } },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    ]);

    const combined = [
      ...deposits.map((d) => ({
        kind: d.entryKind === 'ADJUSTMENT' ? 'ADJ_DEPOSIT' : 'DEPOSIT',
        code: d.transactionCode,
        memberName: d.member.user.displayName,
        amountPaisa: toPaisa(d.amount),
        paymentMethod: d.paymentMethod,
        contributionType: d.contributionType,
        status: d.status,
        hasReceipt: Boolean(d.receiptStorageKey),
        createdAt: d.createdAt,
        reference: d.transactionReference,
      })),
      ...withdrawals.map((w) => ({
        kind: w.entryKind === 'ADJUSTMENT' ? 'ADJ_WITHDRAWAL' : 'WITHDRAWAL',
        code: w.transactionCode,
        memberName: w.requestedByMember.user.displayName,
        amountPaisa: toPaisa(w.amount),
        paymentMethod: w.paymentMethod,
        contributionType: null,
        status: w.status,
        hasReceipt: false,
        createdAt: w.createdAt,
        reference: null,
      })),
    ];

    return combined.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, limit);
  }

  async getPendingItems(groupId: string) {
    const [deposits, withdrawals, targetChanges] = await Promise.all([
      this.prisma.deposit.findMany({
        where: { savingsGroupId: groupId, status: 'PENDING' },
        include: { member: { include: { user: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.withdrawal.findMany({
        where: { savingsGroupId: groupId, status: 'PENDING' },
        include: { requestedByMember: { include: { user: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.targetChangeRequest.findMany({
        where: { savingsGroupId: groupId, status: 'PENDING' },
        include: { proposedByMember: { include: { user: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    return { deposits, withdrawals, targetChanges };
  }

  async updateMemberReminder(
    ctx: MemberContext,
    updates: { reminderTime?: string; isEnabled?: boolean }
  ) {
    if (updates.reminderTime && !isValidTimeHHMM(updates.reminderTime)) {
      throw new SavingsError('Invalid time format. Use 24-hour HH:MM like 21:00 or 09:30.');
    }

    const updated = await this.prisma.reminder.upsert({
      where: {
        savingsGroupId_memberId: {
          savingsGroupId: ctx.group.id,
          memberId: ctx.member.id,
        },
      },
      update: {
        ...(updates.reminderTime !== undefined ? { reminderTime: updates.reminderTime } : {}),
        ...(updates.isEnabled !== undefined ? { isEnabled: updates.isEnabled } : {}),
      },
      create: {
        savingsGroupId: ctx.group.id,
        memberId: ctx.member.id,
        reminderTime: updates.reminderTime ?? ctx.group.settings?.defaultReminderTime ?? '21:00',
        isEnabled: updates.isEnabled ?? true,
        timezone: 'Asia/Karachi',
      },
    });

    await writeAuditLog(this.prisma, {
      savingsGroupId: ctx.group.id,
      actorUserId: ctx.user.id,
      actorWaId: ctx.user.waId,
      action: 'REMINDER_SETTINGS_UPDATED',
      entityType: 'reminder',
      entityId: updated.id,
      metadata: {
        reminderTime: updated.reminderTime,
        isEnabled: updated.isEnabled,
      },
    });

    return updated;
  }

  async getMemberReminder(groupId: string, memberId: string) {
    return this.prisma.reminder.findUnique({
      where: {
        savingsGroupId_memberId: {
          savingsGroupId: groupId,
          memberId,
        },
      },
    });
  }

  async findDepositByCode(groupId: string, code: string) {
    return this.prisma.deposit.findFirst({
      where: { savingsGroupId: groupId, transactionCode: code.toUpperCase() },
      include: { member: { include: { user: true } } },
    });
  }
}

