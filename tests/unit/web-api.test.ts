import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import { hashPassword, hashSessionToken, verifyPassword } from '../../src/services/auth.service';
import { toPaisa } from '../../src/utils/money';

function createInMemoryDb() {
  const users = new Map<string, any>();
  const groups = new Map<string, any>();
  const members = new Map<string, any>();
  const settings = new Map<string, any>();
  const webSessions = new Map<string, any>();
  const webNotifications: any[] = [];
  const deposits = new Map<string, any>();
  const depositApprovals = new Map<string, any>();
  const withdrawals = new Map<string, any>();
  const withdrawalApprovals = new Map<string, any>();
  const targetRequests = new Map<string, any>();
  const targetApprovals = new Map<string, any>();
  const reminders = new Map<string, any>();
  const auditLogs: any[] = [];

  const dec = (v: string | number) => ({ toString: () => Number(v).toFixed(2) });
  const attachMember = (m: any) => ({ ...m, user: users.get(m.userId) });
  const attachGroup = (g: any) => ({
    ...g,
    settings: settings.get(g.id) ?? null,
    members: [...members.values()]
      .filter((m) => m.savingsGroupId === g.id)
      .sort((a, b) => a.slotNumber - b.slotNumber)
      .map(attachMember),
  });

  const prisma: any = {
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(prisma),
    user: {
      findUnique: async ({ where }: any) => {
        const u = [...users.values()].find(
          (x) => (where.username && x.username === where.username) || (where.id && x.id === where.id)
        );
        if (!u) return null;
        return {
          ...u,
          memberships: [...members.values()]
            .filter((m) => m.userId === u.id)
            .map((m) => ({ ...m, savingsGroup: attachGroup(groups.get(m.savingsGroupId)) })),
        };
      },
      create: async ({ data }: any) => {
        const r = { id: crypto.randomUUID(), createdAt: new Date(), updatedAt: new Date(), ...data };
        users.set(r.id, r);
        return r;
      },
      update: async ({ where, data }: any) => {
        const r = users.get(where.id);
        Object.assign(r, data);
        return r;
      },
    },
    savingsGroup: {
      findFirst: async () => {
        const g = [...groups.values()][0];
        return g ? attachGroup(g) : null;
      },
      findUniqueOrThrow: async ({ where }: any) => attachGroup(groups.get(where.id)),
      create: async ({ data }: any) => {
        const r = { id: crypto.randomUUID(), createdAt: new Date(), activatedAt: new Date(), ...data };
        groups.set(r.id, r);
        return r;
      },
      update: async ({ where, data }: any) => {
        const r = groups.get(where.id);
        Object.assign(r, data);
        return r;
      },
    },
    groupMember: {
      create: async ({ data }: any) => {
        const r = { id: crypto.randomUUID(), confirmedAt: new Date(), lastInboundAt: null, ...data };
        members.set(r.id, r);
        return r;
      },
      updateMany: async () => ({ count: 2 }),
    },
    savingsSettings: {
      create: async ({ data }: any) => {
        const r = {
          id: crypto.randomUUID(),
          ...data,
          dailyTargetAmount: dec(data.dailyTargetAmount),
          savingsGoalAmount: data.savingsGoalAmount ? dec(data.savingsGoalAmount) : null,
        };
        settings.set(data.savingsGroupId, r);
        return r;
      },
      findUnique: async ({ where }: any) => settings.get(where.savingsGroupId) ?? null,
      update: async ({ where, data }: any) => {
        const r = settings.get(where.savingsGroupId);
        if (data.dailyTargetAmount !== undefined) r.dailyTargetAmount = dec(data.dailyTargetAmount);
        if (data.savingsGoalAmount !== undefined) {
          r.savingsGoalAmount = data.savingsGoalAmount === null ? null : dec(data.savingsGoalAmount);
        }
        if (data.targetEffectiveDate !== undefined) r.targetEffectiveDate = data.targetEffectiveDate;
        return r;
      },
    },
    webSession: {
      create: async ({ data }: any) => {
        const r = { id: crypto.randomUUID(), createdAt: new Date(), ...data };
        webSessions.set(r.tokenHash, r);
        return r;
      },
      findUnique: async ({ where }: any) => {
        const s = webSessions.get(where.tokenHash);
        if (!s) return null;
        const u = users.get(s.userId);
        return {
          ...s,
          user: {
            ...u,
            memberships: [...members.values()]
              .filter((m) => m.userId === u.id)
              .map((m) => ({ ...m, savingsGroup: attachGroup(groups.get(m.savingsGroupId)) })),
          },
        };
      },
      update: async ({ where, data }: any) => {
        const s = [...webSessions.values()].find((x) => x.id === where.id);
        if (s) Object.assign(s, data);
        return s;
      },
      delete: async ({ where }: any) => {
        for (const [k, v] of webSessions.entries()) {
          if (v.id === where.id) webSessions.delete(k);
        }
      },
      deleteMany: async ({ where }: any) => {
        if (where.tokenHash) webSessions.delete(where.tokenHash);
        return { count: 1 };
      },
    },
    webNotification: {
      create: async ({ data }: any) => {
        const r = { id: crypto.randomUUID(), isRead: false, readAt: null, createdAt: new Date(), ...data };
        webNotifications.push(r);
        return r;
      },
      count: async ({ where }: any) =>
        webNotifications.filter(
          (n) => n.recipientUserId === where.recipientUserId && (where.isRead === undefined || n.isRead === where.isRead)
        ).length,
      findMany: async ({ where }: any) =>
        webNotifications
          .filter((n) => n.recipientUserId === where.recipientUserId)
          .map((n) => ({ ...n, actor: n.actorUserId ? users.get(n.actorUserId) : null })),
    },
    reminder: {
      createMany: async ({ data }: any) => {
        for (const item of data) {
          reminders.set(`${item.savingsGroupId}:${item.memberId}`, { id: crypto.randomUUID(), ...item });
        }
        return { count: data.length };
      },
      findUnique: async ({ where }: any) =>
        reminders.get(`${where.savingsGroupId_memberId.savingsGroupId}:${where.savingsGroupId_memberId.memberId}`) ?? null,
    },
    deposit: {
      create: async ({ data }: any) => {
        const r = { id: crypto.randomUUID(), createdAt: new Date(), approvedAt: null, rejectedAt: null, ...data, amount: dec(data.amount) };
        deposits.set(r.id, r);
        return r;
      },
      findFirst: async ({ where }: any) => {
        const found = [...deposits.values()].find((d) => d.savingsGroupId === where.savingsGroupId && (where.id ? d.id === where.id : d.transactionCode === where.transactionCode));
        return found ? { ...found, member: attachMember(members.get(found.memberId)) } : null;
      },
      findMany: async ({ where }: any) =>
        [...deposits.values()]
          .filter((d) => {
            if (d.savingsGroupId !== where.savingsGroupId) return false;
            if (where.memberId && d.memberId !== where.memberId) return false;
            if (where.contributionType && d.contributionType !== where.contributionType) return false;
            if (typeof where.status === 'string' && d.status !== where.status) return false;
            if (where.status?.in && !where.status.in.includes(d.status)) return false;
            return true;
          })
          .map((d) => ({ ...d, member: attachMember(members.get(d.memberId)) })),
      updateMany: async ({ where, data }: any) => {
        const r = deposits.get(where.id);
        if (!r || r.status !== where.status) return { count: 0 };
        Object.assign(r, data);
        return { count: 1 };
      },
      findUniqueOrThrow: async ({ where }: any) => deposits.get(where.id),
      aggregate: async ({ where }: any) => {
        const sum = [...deposits.values()]
          .filter((d) => d.savingsGroupId === where.savingsGroupId && d.status === where.status)
          .reduce((acc, d) => acc + toPaisa(d.amount), 0n);
        return { _sum: { amount: sum > 0n ? dec(Number(sum) / 100) : null } };
      },
    },
    depositApproval: {
      create: async ({ data }: any) => {
        depositApprovals.set(`${data.depositId}:${data.approverMemberId}`, data);
        return data;
      },
      upsert: async ({ where, create, update }: any) => {
        const k = `${where.depositId_approverMemberId.depositId}:${where.depositId_approverMemberId.approverMemberId}`;
        depositApprovals.set(k, depositApprovals.has(k) ? { ...depositApprovals.get(k), ...update } : create);
        return depositApprovals.get(k);
      },
    },
    targetChangeRequest: {
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const r of targetRequests.values()) {
          if (where.id && r.id !== where.id) continue;
          if (where.status && r.status !== where.status) continue;
          Object.assign(r, data);
          count += 1;
        }
        return { count };
      },
      create: async ({ data }: any) => {
        const r = { id: crypto.randomUUID(), createdAt: new Date(), resolvedAt: null, ...data, previousAmount: dec(data.previousAmount), proposedAmount: dec(data.proposedAmount) };
        targetRequests.set(r.id, r);
        return r;
      },
      findFirst: async ({ where }: any) => {
        const found = [...targetRequests.values()].find((r) => r.id === where.id || r.requestCode === where.requestCode);
        return found ? { ...found, proposedByMember: attachMember(members.get(found.proposedByMemberId)), approvals: [] } : null;
      },
      findMany: async () => [...targetRequests.values()].map((r) => ({ ...r, proposedByMember: attachMember(members.get(r.proposedByMemberId)) })),
      findUniqueOrThrow: async ({ where }: any) => targetRequests.get(where.id),
    },
    targetChangeApproval: {
      createMany: async ({ data }: any) => {
        for (const a of data) targetApprovals.set(`${a.targetChangeRequestId}:${a.approverMemberId}`, a);
        return { count: data.length };
      },
      upsert: async ({ where, create, update }: any) => {
        const k = `${where.targetChangeRequestId_approverMemberId.targetChangeRequestId}:${where.targetChangeRequestId_approverMemberId.approverMemberId}`;
        targetApprovals.set(k, targetApprovals.has(k) ? { ...targetApprovals.get(k), ...update } : create);
        return targetApprovals.get(k);
      },
      findMany: async ({ where }: any) => [...targetApprovals.values()].filter((a) => a.targetChangeRequestId === where.targetChangeRequestId),
    },
    withdrawal: {
      create: async ({ data }: any) => {
        const r = { id: crypto.randomUUID(), createdAt: new Date(), approvedAt: null, rejectedAt: null, ...data, amount: dec(data.amount) };
        withdrawals.set(r.id, r);
        return r;
      },
      findFirst: async ({ where }: any) => {
        const found = [...withdrawals.values()].find((w) => w.id === where.id || w.transactionCode === where.transactionCode);
        return found ? { ...found, requestedByMember: attachMember(members.get(found.requestedByMemberId)) } : null;
      },
      findMany: async ({ where }: any) =>
        [...withdrawals.values()]
          .filter((w) => w.savingsGroupId === where.savingsGroupId && (!where.status?.in || where.status.in.includes(w.status)))
          .map((w) => ({ ...w, requestedByMember: attachMember(members.get(w.requestedByMemberId)) })),
      updateMany: async ({ where, data }: any) => {
        const r = withdrawals.get(where.id);
        if (!r || r.status !== where.status) return { count: 0 };
        Object.assign(r, data);
        return { count: 1 };
      },
      findUniqueOrThrow: async ({ where }: any) => withdrawals.get(where.id),
      aggregate: async ({ where }: any) => {
        const sum = [...withdrawals.values()]
          .filter((w) => w.savingsGroupId === where.savingsGroupId && w.status === where.status)
          .reduce((acc, w) => acc + toPaisa(w.amount), 0n);
        return { _sum: { amount: sum > 0n ? dec(Number(sum) / 100) : null } };
      },
    },
    withdrawalApproval: {
      createMany: async ({ data }: any) => {
        for (const a of data) withdrawalApprovals.set(`${a.withdrawalId}:${a.approverMemberId}`, a);
        return { count: data.length };
      },
      upsert: async ({ where, create, update }: any) => {
        const k = `${where.withdrawalId_approverMemberId.withdrawalId}:${where.withdrawalId_approverMemberId.approverMemberId}`;
        withdrawalApprovals.set(k, withdrawalApprovals.has(k) ? { ...withdrawalApprovals.get(k), ...update } : create);
        return withdrawalApprovals.get(k);
      },
      findMany: async ({ where }: any) => [...withdrawalApprovals.values()].filter((a) => a.withdrawalId === where.withdrawalId),
    },
    auditLog: {
      create: async ({ data }: any) => {
        auditLogs.push(data);
        return data;
      },
    },
  };

  return { prisma: prisma as PrismaClient, webNotifications, auditLogs };
}

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? first.split(';')[0] : '';
}

describe('Web App Auth (Argon2id), Sessions, RBAC, and Full API Workflow', () => {
  it('hashes passwords with Argon2id and hashes session tokens with SHA-256', async () => {
    const hashed = await hashPassword('StrongPass!123');
    expect(hashed).toContain('$argon2id$');
    expect(hashed).not.toContain('StrongPass!123');
    expect(await verifyPassword(hashed, 'StrongPass!123')).toBe(true);
    expect(await verifyPassword(hashed, 'WrongPassword')).toBe(false);
    expect(hashSessionToken('raw-token')).toHaveLength(64);
  });

  it('blocks unauthorized users and executes full 12-step two-friend web workflow', async () => {
    const { prisma, webNotifications, auditLogs } = createInMemoryDb();
    const env = loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/test',
      ENABLE_SCHEDULER: 'false',
    });

    const { app, auth } = await buildApp(env, {
      prisma,
      healthCheck: async () => true,
    });

    await auth.setupTwoWebAccounts({
      groupName: 'Dosti Savings',
      dailyTargetPkr: 200,
      savingsGoalPkr: 100000,
      friend1: { displayName: 'Ali', username: 'ali', password: 'Password1!' },
      friend2: { displayName: 'Bilal', username: 'bilal', password: 'Password2!' },
    });

    // Unauthorized access strictly blocked
    for (const url of ['/api/dashboard', '/api/approvals', '/api/transactions', '/api/reports', '/api/withdrawals']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(401);
    }

    // Wrong password rejected
    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'ali', password: 'wrong' },
    });
    expect(badLogin.statusCode).toBe(401);

    // 1. Login as Friend 1 (Ali)
    const aliLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'ali', password: 'Password1!' },
    });
    expect(aliLogin.statusCode).toBe(200);
    const aliCookie = extractCookie(aliLogin.headers['set-cookie']);
    expect(aliLogin.headers['set-cookie']).toMatch(/HttpOnly/i);

    // 2. Ali adds Rs. 200 daily savings
    const depRes = await app.inject({
      method: 'POST',
      url: '/api/deposits',
      headers: { cookie: aliCookie },
      payload: {
        amount: 200,
        paymentMethod: 'JAZZCASH',
        contributionType: 'DAILY',
        transactionReference: 'JC-001',
      },
    });
    expect(depRes.statusCode).toBe(201);
    const depId = depRes.json().deposit.id;

    // 3. Login as Friend 2 (Bilal)
    const bilalLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'bilal', password: 'Password2!' },
    });
    expect(bilalLogin.statusCode).toBe(200);
    const bilalCookie = extractCookie(bilalLogin.headers['set-cookie']);

    // 4. Bilal views pending deposit
    const approvals = await app.inject({
      method: 'GET',
      url: '/api/approvals',
      headers: { cookie: bilalCookie },
    });
    expect(approvals.json().deposits).toHaveLength(1);
    expect(approvals.json().deposits[0].canAct).toBe(true);

    // 5. Bilal approves the deposit
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/deposits/${depId}/decision`,
      headers: { cookie: bilalCookie },
      payload: { decision: 'APPROVED' },
    });
    expect(approveRes.statusCode).toBe(200);

    // 6. Verify combined savings = Rs. 200 & goal percentage = 0.2%
    const dash1 = (
      await app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: bilalCookie } })
    ).json();
    expect(dash1.metrics.combinedConfirmed).toBe(200);
    expect(dash1.metrics.savingsGoal).toBe(100000);
    expect(dash1.metrics.goalPercentCompleted).toBe(0.2);

    // 7. Add extra savings (Ali Rs. 500, approved by Bilal)
    const extraRes = await app.inject({
      method: 'POST',
      url: '/api/deposits',
      headers: { cookie: aliCookie },
      payload: { amount: 500, paymentMethod: 'EASYPAISA', contributionType: 'EXTRA' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/deposits/${extraRes.json().deposit.id}/decision`,
      headers: { cookie: bilalCookie },
      payload: { decision: 'APPROVED' },
    });

    // 8. Verify balances
    const dash2 = (
      await app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: aliCookie } })
    ).json();
    expect(dash2.metrics.combinedConfirmed).toBe(700);
    expect(dash2.metrics.totalDailySavings).toBe(200);
    expect(dash2.metrics.totalExtraSavings).toBe(500);
    expect(dash2.metrics.dailyTargetPerMember).toBe(200);

    // 9. Equal daily target change (requires approval)
    const tgtProp = await app.inject({
      method: 'POST',
      url: '/api/target/propose',
      headers: { cookie: aliCookie },
      payload: { amount: 300 },
    });
    expect(tgtProp.statusCode).toBe(201);
    await app.inject({
      method: 'POST',
      url: `/api/target/${tgtProp.json().request.id}/decision`,
      headers: { cookie: bilalCookie },
      payload: { decision: 'APPROVED' },
    });
    const tgtAfter = (
      await app.inject({ method: 'GET', url: '/api/target', headers: { cookie: aliCookie } })
    ).json();
    expect(tgtAfter.dailyTargetPerMember).toBe(300);

    // 10. Withdrawal request & approval
    const wdrRes = await app.inject({
      method: 'POST',
      url: '/api/withdrawals',
      headers: { cookie: aliCookie },
      payload: { amount: 150, paymentMethod: 'JAZZCASH', reason: 'Test' },
    });
    expect(wdrRes.statusCode).toBe(201);
    await app.inject({
      method: 'POST',
      url: `/api/withdrawals/${wdrRes.json().withdrawal.id}/decision`,
      headers: { cookie: bilalCookie },
      payload: { decision: 'APPROVED' },
    });

    const dashFinal = (
      await app.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: aliCookie } })
    ).json();
    expect(dashFinal.metrics.combinedConfirmed).toBe(550);

    // 11. Transaction history & CSV export
    const txRes = await app.inject({
      method: 'GET',
      url: '/api/transactions?type=ALL',
      headers: { cookie: aliCookie },
    });
    expect(txRes.json().items).toHaveLength(3);

    const csvRes = await app.inject({
      method: 'GET',
      url: '/api/transactions/export',
      headers: { cookie: aliCookie },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.body).toContain('Transaction ID');

    // Notifications created & audit trail logged
    expect(webNotifications.length).toBeGreaterThanOrEqual(6);
    expect(auditLogs.length).toBeGreaterThanOrEqual(8);

    // 12. Logout invalidates session
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: aliCookie } });
    const afterLogout = await app.inject({
      method: 'GET',
      url: '/api/dashboard',
      headers: { cookie: aliCookie },
    });
    expect(afterLogout.statusCode).toBe(401);

    await app.close();
  });
});

