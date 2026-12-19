import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RegistrationService } from '../../src/services/registration.service';
import { SavingsError, SavingsService } from '../../src/services/savings.service';
import { toPaisa } from '../../src/utils/money';

/**
 * Full PostgreSQL integration test suite.
 * Requires TEST_DATABASE_URL pointing to a dedicated disposable PostgreSQL database
 * (never run against production). Automatically skips when TEST_DATABASE_URL is not set.
 */
const testDbUrl = process.env.TEST_DATABASE_URL;
const describePg = testDbUrl ? describe : describe.skip;

describePg('PostgreSQL integration: full two-friend savings workflow', () => {
  let prisma: PrismaClient;
  let registration: RegistrationService;
  let savings: SavingsService;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    registration = new RegistrationService(prisma);
    savings = new SavingsService(prisma);

    // Clean tables in FK order before running suite
    await prisma.conversationSession.deleteMany();
    await prisma.webhookEvent.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.reminder.deleteMany();
    await prisma.withdrawalApproval.deleteMany();
    await prisma.withdrawal.deleteMany();
    await prisma.depositApproval.deleteMany();
    await prisma.deposit.deleteMany();
    await prisma.targetChangeApproval.deleteMany();
    await prisma.targetChangeRequest.deleteMany();
    await prisma.savingsSettings.deleteMany();
    await prisma.groupMember.deleteMany();
    await prisma.savingsGroup.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('runs registration -> dual confirmation -> deposits -> approvals -> target change -> withdrawal -> audit logs', async () => {
    const setup = await registration.setupTwoMembers({
      groupName: 'Dosti Savings Test',
      friend1Name: 'Ali',
      friend1Phone: '+923001111111',
      friend2Name: 'Bilal',
      friend2Phone: '+923002222222',
      dailyTargetPkr: 200,
      reminderTime: '21:00',
    });

    expect(setup.groupStatus).toBe('PENDING_CONFIRMATION');
    expect(setup.members).toHaveLength(2);

    // Unauthorized sender rejected
    expect(await registration.authorizeSender('923999999999')).toBeNull();

    // Both members confirm
    const aliCtx1 = (await registration.authorizeSender('923001111111'))!;
    const c1 = await registration.confirmMemberRegistration(aliCtx1);
    expect(c1.groupActivatedNow).toBe(false);

    const bilalCtx1 = (await registration.authorizeSender('923002222222'))!;
    const c2 = await registration.confirmMemberRegistration(bilalCtx1);
    expect(c2.groupActivatedNow).toBe(true);

    const aliCtx = (await registration.authorizeSender('923001111111'))!;
    const bilalCtx = (await registration.authorizeSender('923002222222'))!;

    // Ali submits daily Rs. 200 (PENDING)
    const d1 = await savings.createPendingDeposit(aliCtx, {
      amountPaisa: toPaisa(200),
      paymentMethod: 'JAZZCASH',
      contributionType: 'DAILY',
      transactionReference: 'JC-001',
    });
    expect(d1.status).toBe('PENDING');

    // Self-approval MUST fail
    await expect(savings.decideDeposit(aliCtx, d1.id, 'APPROVED')).rejects.toThrow(SavingsError);

    // Before approval, confirmed balance is 0
    const beforeReport = await savings.getGroupReport(setup.groupId, 'TODAY');
    expect(beforeReport.combinedNetConfirmedPaisa).toBe(0n);
    expect(beforeReport.combinedPendingDepositsPaisa).toBe(toPaisa(200));

    // Bilal approves Ali's deposit
    await savings.decideDeposit(bilalCtx, d1.id, 'APPROVED');

    // Ali submits extra Rs. 500 and Bilal approves
    const d2 = await savings.createPendingDeposit(aliCtx, {
      amountPaisa: toPaisa(500),
      paymentMethod: 'EASYPAISA',
      contributionType: 'EXTRA',
    });
    await savings.decideDeposit(bilalCtx, d2.id, 'APPROVED');

    // Bilal submits daily Rs. 200 + extra Rs. 1,000, Ali approves
    const d3 = await savings.createPendingDeposit(bilalCtx, {
      amountPaisa: toPaisa(200),
      paymentMethod: 'EASYPAISA',
      contributionType: 'DAILY',
    });
    const d4 = await savings.createPendingDeposit(bilalCtx, {
      amountPaisa: toPaisa(1000),
      paymentMethod: 'OTHER',
      contributionType: 'EXTRA',
    });
    await savings.decideDeposit(aliCtx, d3.id, 'APPROVED');
    await savings.decideDeposit(aliCtx, d4.id, 'APPROVED');

    const report = await savings.getGroupReport(setup.groupId, 'TODAY');
    expect(report.combinedNetConfirmedPaisa).toBe(toPaisa(1900));
    expect(report.periodRemainingTargetPaisa).toBe(0n);

    // Target change requires both members' approval
    const tgtReq = await savings.proposeDailyTargetChange(aliCtx, toPaisa(300));
    expect((await savings.getGroupReport(setup.groupId, 'TODAY')).dailyTargetPerMemberPaisa).toBe(
      toPaisa(200)
    );
    await savings.decideTargetChange(bilalCtx, tgtReq.id, 'APPROVED');
    expect((await savings.getGroupReport(setup.groupId, 'TODAY')).dailyTargetPerMemberPaisa).toBe(
      toPaisa(300)
    );

    // Withdrawal requires both members' approval
    const wdr = await savings.createWithdrawalRequest(aliCtx, {
      amountPaisa: toPaisa(400),
      paymentMethod: 'JAZZCASH',
      reason: 'Emergency',
    });
    await savings.decideWithdrawal(bilalCtx, wdr.id, 'APPROVED');

    const afterWdr = await savings.getGroupReport(setup.groupId, 'ALL_TIME');
    expect(afterWdr.combinedNetConfirmedPaisa).toBe(toPaisa(1500));

    // Audit trail persisted
    const auditCount = await prisma.auditLog.count({ where: { savingsGroupId: setup.groupId } });
    expect(auditCount).toBeGreaterThanOrEqual(8);
  });
});

