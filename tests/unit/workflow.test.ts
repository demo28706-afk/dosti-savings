import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { RegistrationService } from '../../src/services/registration.service';
import { SavingsError, SavingsService } from '../../src/services/savings.service';
import { formatPkr, toPaisa } from '../../src/utils/money';

/**
 * In-test Prisma mock verifying the exact service-layer workflows requested:
 * registration, dual confirmation, equal daily target changes, daily & extra deposits,
 * approve/reject deposits (by UUID and DS-DEP code), self-approval guard,
 * individual & combined balances, transaction history, pending withdrawals + approval.
 *
 * NOTE: Production code strictly uses PostgreSQL via Prisma; this mock exists ONLY in tests.
 */
function createMockPrisma() {
  const users = new Map<string, any>();
  const groups = new Map<string, any>();
  const members = new Map<string, any>();
  const settings = new Map<string, any>();
  const deposits = new Map<string, any>();
  const depositApprovals = new Map<string, any>();
  const withdrawals = new Map<string, any>();
  const withdrawalApprovals = new Map<string, any>();
  const targetRequests = new Map<string, any>();
  const targetApprovals = new Map<string, any>();
  const reminders = new Map<string, any>();
  const auditLogs: any[] = [];

  const decimalLike = (val: string | number) => ({
    toString: () => Number(val).toFixed(2),
  });

  const attachMember = (m: any) => ({ ...m, user: users.get(m.userId) });
  const attachGroup = (g: any) => ({
    ...g,
    settings: [...settings.values()].find((s) => s.savingsGroupId === g.id) ?? null,
    members: [...members.values()]
      .filter((m) => m.savingsGroupId === g.id)
      .sort((a, b) => a.slotNumber - b.slotNumber)
      .map(attachMember),
  });

  const prisma: any = {
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(prisma),
    user: {
      upsert: async ({ where, create, update }: any) => {
        const existing = [...users.values()].find((u) => u.phoneE164 === where.phoneE164);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const rec = { id: crypto.randomUUID(), isActive: true, ...create };
        users.set(rec.id, rec);
        return rec;
      },
      findUnique: async ({ where }: any) => {
        const user = [...users.values()].find((u) => u.waId === where.waId);
        if (!user) return null;
        return {
          ...user,
          memberships: [...members.values()]
            .filter((m) => m.userId === user.id)
            .map((m) => ({
              ...m,
              savingsGroup: attachGroup(groups.get(m.savingsGroupId)),
            })),
        };
      },
    },
    savingsGroup: {
      findFirst: async () => {
        const first = [...groups.values()][0];
        return first ? attachGroup(first) : null;
      },
      findUniqueOrThrow: async ({ where }: any) => attachGroup(groups.get(where.id)),
      create: async ({ data }: any) => {
        const rec = { id: crypto.randomUUID(), createdAt: new Date(), activatedAt: null, ...data };
        groups.set(rec.id, rec);
        return rec;
      },
      updateMany: async ({ where, data }: any) => {
        const g = groups.get(where.id);
        if (!g || (where.status && g.status !== where.status)) return { count: 0 };
        Object.assign(g, data);
        return { count: 1 };
      },
    },
    groupMember: {
      create: async ({ data }: any) => {
        const rec = { id: crypto.randomUUID(), confirmedAt: null, lastInboundAt: null, ...data };
        members.set(rec.id, rec);
        return rec;
      },
      findUniqueOrThrow: async ({ where }: any) => members.get(where.id),
      findMany: async ({ where }: any) =>
        [...members.values()].filter((m) => m.savingsGroupId === where.savingsGroupId),
      update: async ({ where, data }: any) => {
        const rec = members.get(where.id);
        Object.assign(rec, data);
        return rec;
      },
    },
    savingsSettings: {
      create: async ({ data }: any) => {
        const rec = { id: crypto.randomUUID(), ...data, dailyTargetAmount: decimalLike(data.dailyTargetAmount) };
        settings.set(rec.savingsGroupId, rec);
        return rec;
      },
      update: async ({ where, data }: any) => {
        const rec = settings.get(where.savingsGroupId);
        Object.assign(rec, data);
        if (data.dailyTargetAmount !== undefined) {
          rec.dailyTargetAmount = decimalLike(data.dailyTargetAmount);
        }
        return rec;
      },
    },
    reminder: {
      createMany: async ({ data }: any) => {
        for (const item of data) {
          reminders.set(`${item.savingsGroupId}:${item.memberId}`, { id: crypto.randomUUID(), ...item });
        }
        return { count: data.length };
      },
    },
    deposit: {
      create: async ({ data }: any) => {
        const rec = {
          id: crypto.randomUUID(),
          createdAt: new Date(),
          approvedAt: null,
          rejectedAt: null,
          ...data,
          amount: decimalLike(data.amount),
        };
        deposits.set(rec.id, rec);
        return rec;
      },
      findFirst: async ({ where }: any) => {
        // Strictly reject querying UUID column with non-UUID strings (mirrors PostgreSQL 22P02)
        if (where.id && !/^[0-9a-f-]{36}$/i.test(where.id)) {
          throw new Error(`22P02: invalid input syntax for type uuid: "${where.id}"`);
        }
        if (where.OR) {
          for (const clause of where.OR) {
            if (clause.id && !/^[0-9a-f-]{36}$/i.test(clause.id)) {
              throw new Error(`22P02: invalid input syntax for type uuid: "${clause.id}"`);
            }
          }
        }
        const found = [...deposits.values()].find((d) => {
          if (d.savingsGroupId !== where.savingsGroupId) return false;
          if (where.id) return d.id === where.id;
          if (where.transactionCode) return d.transactionCode === where.transactionCode;
          return false;
        });
        return found ? { ...found, member: attachMember(members.get(found.memberId)) } : null;
      },
      findMany: async ({ where }: any) =>
        [...deposits.values()]
          .filter(
            (d) =>
              d.savingsGroupId === where.savingsGroupId &&
              (!where.status || where.status.in.includes(d.status))
          )
          .map((d) => ({ ...d, member: attachMember(members.get(d.memberId)) })),
      updateMany: async ({ where, data }: any) => {
        const rec = deposits.get(where.id);
        if (!rec || rec.status !== where.status) return { count: 0 };
        Object.assign(rec, data);
        return { count: 1 };
      },
      findUniqueOrThrow: async ({ where }: any) => deposits.get(where.id),
      aggregate: async ({ where }: any) => {
        const sum = [...deposits.values()]
          .filter((d) => d.savingsGroupId === where.savingsGroupId && d.status === where.status)
          .reduce((acc, d) => acc + toPaisa(d.amount), 0n);
        return { _sum: { amount: sum > 0n ? decimalLike(Number(sum) / 100) : null } };
      },
    },
    depositApproval: {
      create: async ({ data }: any) => {
        depositApprovals.set(`${data.depositId}:${data.approverMemberId}`, data);
        return data;
      },
      upsert: async ({ where, create, update }: any) => {
        const k = `${where.depositId_approverMemberId.depositId}:${where.depositId_approverMemberId.approverMemberId}`;
        const existing = depositApprovals.get(k);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        depositApprovals.set(k, create);
        return create;
      },
    },
    targetChangeRequest: {
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const r of targetRequests.values()) {
          if (where.id && r.id !== where.id) continue;
          if (where.savingsGroupId && r.savingsGroupId !== where.savingsGroupId) continue;
          if (where.status && r.status !== where.status) continue;
          Object.assign(r, data);
          count += 1;
        }
        return { count };
      },
      create: async ({ data }: any) => {
        const rec = {
          id: crypto.randomUUID(),
          createdAt: new Date(),
          resolvedAt: null,
          ...data,
          previousAmount: decimalLike(data.previousAmount),
          proposedAmount: decimalLike(data.proposedAmount),
        };
        targetRequests.set(rec.id, rec);
        return rec;
      },
      findFirst: async ({ where }: any) => {
        if (where.id && !/^[0-9a-f-]{36}$/i.test(where.id)) {
          throw new Error(`22P02: invalid input syntax for type uuid: "${where.id}"`);
        }
        const found = [...targetRequests.values()].find((r) => {
          if (r.savingsGroupId !== where.savingsGroupId) return false;
          if (where.id) return r.id === where.id;
          if (where.requestCode) return r.requestCode === where.requestCode;
          return false;
        });
        return found
          ? {
              ...found,
              proposedByMember: attachMember(members.get(found.proposedByMemberId)),
              approvals: [...targetApprovals.values()].filter((a) => a.targetChangeRequestId === found.id),
            }
          : null;
      },
      findUniqueOrThrow: async ({ where }: any) => targetRequests.get(where.id),
    },
    targetChangeApproval: {
      createMany: async ({ data }: any) => {
        for (const a of data) {
          targetApprovals.set(`${a.targetChangeRequestId}:${a.approverMemberId}`, a);
        }
        return { count: data.length };
      },
      upsert: async ({ where, create, update }: any) => {
        const k = `${where.targetChangeRequestId_approverMemberId.targetChangeRequestId}:${where.targetChangeRequestId_approverMemberId.approverMemberId}`;
        const existing = targetApprovals.get(k);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        targetApprovals.set(k, create);
        return create;
      },
      findMany: async ({ where }: any) =>
        [...targetApprovals.values()].filter((a) => a.targetChangeRequestId === where.targetChangeRequestId),
    },
    withdrawal: {
      create: async ({ data }: any) => {
        const rec = {
          id: crypto.randomUUID(),
          createdAt: new Date(),
          approvedAt: null,
          rejectedAt: null,
          ...data,
          amount: decimalLike(data.amount),
        };
        withdrawals.set(rec.id, rec);
        return rec;
      },
      findFirst: async ({ where }: any) => {
        if (where.id && !/^[0-9a-f-]{36}$/i.test(where.id)) {
          throw new Error(`22P02: invalid input syntax for type uuid: "${where.id}"`);
        }
        const found = [...withdrawals.values()].find((w) => {
          if (w.savingsGroupId !== where.savingsGroupId) return false;
          if (where.id) return w.id === where.id;
          if (where.transactionCode) return w.transactionCode === where.transactionCode;
          return false;
        });
        return found
          ? { ...found, requestedByMember: attachMember(members.get(found.requestedByMemberId)) }
          : null;
      },
      findMany: async ({ where }: any) =>
        [...withdrawals.values()]
          .filter(
            (w) =>
              w.savingsGroupId === where.savingsGroupId &&
              (!where.status || where.status.in.includes(w.status))
          )
          .map((w) => ({ ...w, requestedByMember: attachMember(members.get(w.requestedByMemberId)) })),
      updateMany: async ({ where, data }: any) => {
        const rec = withdrawals.get(where.id);
        if (!rec || rec.status !== where.status) return { count: 0 };
        Object.assign(rec, data);
        return { count: 1 };
      },
      findUniqueOrThrow: async ({ where }: any) => withdrawals.get(where.id),
      aggregate: async ({ where }: any) => {
        const sum = [...withdrawals.values()]
          .filter((w) => w.savingsGroupId === where.savingsGroupId && w.status === where.status)
          .reduce((acc, w) => acc + toPaisa(w.amount), 0n);
        return { _sum: { amount: sum > 0n ? decimalLike(Number(sum) / 100) : null } };
      },
    },
    withdrawalApproval: {
      createMany: async ({ data }: any) => {
        for (const a of data) {
          withdrawalApprovals.set(`${a.withdrawalId}:${a.approverMemberId}`, a);
        }
        return { count: data.length };
      },
      upsert: async ({ where, create, update }: any) => {
        const k = `${where.withdrawalId_approverMemberId.withdrawalId}:${where.withdrawalId_approverMemberId.approverMemberId}`;
        const existing = withdrawalApprovals.get(k);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        withdrawalApprovals.set(k, create);
        return create;
      },
      findMany: async ({ where }: any) =>
        [...withdrawalApprovals.values()].filter((a) => a.withdrawalId === where.withdrawalId),
    },
    auditLog: {
      create: async ({ data }: any) => {
        auditLogs.push(data);
        return data;
      },
    },
  };

  return { prisma: prisma as PrismaClient, auditLogs };
}

describe('Complete Dosti Savings service workflows (mocked repository)', () => {
  it('verifies registration, equal target, daily/extra deposits, approve/reject, balances, history, and withdrawals', async () => {
    const { prisma, auditLogs } = createMockPrisma();
    const registration = new RegistrationService(prisma);
    const savings = new SavingsService(prisma);

    // 1. Register two WhatsApp users
    const setup = await registration.setupTwoMembers({
      groupName: 'Dosti Savings',
      friend1Name: 'Ali',
      friend1Phone: '+923001111111',
      friend2Name: 'Bilal',
      friend2Phone: '+923002222222',
      dailyTargetPkr: 200,
      reminderTime: '21:00',
    });
    expect(setup.groupStatus).toBe('PENDING_CONFIRMATION');
    expect(await registration.authorizeSender('923999999999')).toBeNull();

    // Both confirm registration
    const aliPre = (await registration.authorizeSender('923001111111'))!;
    expect((await registration.confirmMemberRegistration(aliPre)).groupActivatedNow).toBe(false);
    const bilalPre = (await registration.authorizeSender('923002222222'))!;
    expect((await registration.confirmMemberRegistration(bilalPre)).groupActivatedNow).toBe(true);

    const ali = (await registration.authorizeSender('923001111111'))!;
    const bilal = (await registration.authorizeSender('923002222222'))!;

    // 2. Add daily & extra contributions (remain PENDING initially)
    const dAliDaily = await savings.createPendingDeposit(ali, {
      amountPaisa: toPaisa(200),
      paymentMethod: 'JAZZCASH',
      contributionType: 'DAILY',
      transactionReference: 'JC-101',
    });
    const dAliExtra = await savings.createPendingDeposit(ali, {
      amountPaisa: toPaisa(500),
      paymentMethod: 'EASYPAISA',
      contributionType: 'EXTRA',
    });
    const dRejected = await savings.createPendingDeposit(bilal, {
      amountPaisa: toPaisa(999),
      paymentMethod: 'OTHER',
      contributionType: 'EXTRA',
    });

    // Self-approval blocked
    await expect(savings.decideDeposit(ali, dAliDaily.transactionCode, 'APPROVED')).rejects.toThrow(
      SavingsError
    );

    // 3. Approve by transaction code (regression test for PostgreSQL UUID 22P02 fix!) & reject deposit
    await savings.decideDeposit(bilal, dAliDaily.transactionCode, 'APPROVED');
    await savings.decideDeposit(bilal, dAliExtra.id, 'APPROVED');
    await savings.decideDeposit(ali, dRejected.transactionCode, 'REJECTED', 'Wrong amount');

    const dBilalDaily = await savings.createPendingDeposit(bilal, {
      amountPaisa: toPaisa(200),
      paymentMethod: 'EASYPAISA',
      contributionType: 'DAILY',
    });
    const dBilalExtra = await savings.createPendingDeposit(bilal, {
      amountPaisa: toPaisa(1000),
      paymentMethod: 'JAZZCASH',
      contributionType: 'EXTRA',
    });
    await savings.decideDeposit(ali, dBilalDaily.transactionCode, 'APPROVED');
    await savings.decideDeposit(ali, dBilalExtra.transactionCode, 'APPROVED');

    // 4. Individual & combined balances
    const report = await savings.getGroupReport(setup.groupId, 'TODAY');
    expect(report.members[0].dailyConfirmedPaisa).toBe(toPaisa(200));
    expect(report.members[0].extraConfirmedPaisa).toBe(toPaisa(500));
    expect(report.members[0].netConfirmedPaisa).toBe(toPaisa(700));
    expect(report.members[1].dailyConfirmedPaisa).toBe(toPaisa(200));
    expect(report.members[1].extraConfirmedPaisa).toBe(toPaisa(1000));
    expect(report.members[1].netConfirmedPaisa).toBe(toPaisa(1200));
    expect(formatPkr(report.combinedNetConfirmedPaisa)).toBe('Rs. 1,900');

    // 5. Equal daily savings target change (requires partner approval by DS-TGT code)
    const tgtReq = await savings.proposeDailyTargetChange(ali, toPaisa(300));
    expect((await savings.getGroupReport(setup.groupId, 'TODAY')).dailyTargetPerMemberPaisa).toBe(
      toPaisa(200)
    );
    await savings.decideTargetChange(bilal, tgtReq.requestCode, 'APPROVED');
    expect((await savings.getGroupReport(setup.groupId, 'TODAY')).dailyTargetPerMemberPaisa).toBe(
      toPaisa(300)
    );

    // 6. Pending withdrawal & approval by DS-WDR code
    const wdr = await savings.createWithdrawalRequest(ali, {
      amountPaisa: toPaisa(400),
      paymentMethod: 'JAZZCASH',
      reason: 'Shared expense',
    });
    const duringWdr = await savings.getGroupReport(setup.groupId, 'ALL_TIME');
    expect(duringWdr.combinedNetConfirmedPaisa).toBe(toPaisa(1900));
    expect(duringWdr.combinedPendingWithdrawalsPaisa).toBe(toPaisa(400));

    await savings.decideWithdrawal(bilal, wdr.transactionCode, 'APPROVED');
    const afterWdr = await savings.getGroupReport(setup.groupId, 'ALL_TIME');
    expect(afterWdr.combinedNetConfirmedPaisa).toBe(toPaisa(1500));

    // 7. Transaction history includes deposits & withdrawal (including rejected deposit auditability)
    const history = await savings.getRecentHistory(setup.groupId, 10);
    expect(history).toHaveLength(6);
    expect(history.some((h) => h.status === 'REJECTED' && h.code === dRejected.transactionCode)).toBe(true);
    expect(history.some((h) => h.kind === 'WITHDRAWAL' && h.status === 'APPROVED')).toBe(true);

    // Audit logs recorded for security & financial transparency
    expect(auditLogs.length).toBeGreaterThanOrEqual(10);
  });
});

