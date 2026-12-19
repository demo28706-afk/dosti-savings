import type {
  DepositLedgerRow,
  GroupReport,
  MemberPeriodMetrics,
  ReportPeriod,
  WithdrawalLedgerRow,
} from '../types/domain';
import { clampZero, formatPkr } from '../utils/money';
import {
  daysInclusiveBetweenKeys,
  enumerateDateKeys,
  getDayRangeUtc,
  getKarachiDateKey,
  getMonthRangeUtc,
  getWeekRangeUtc,
} from '../utils/time';

export interface MemberDescriptor {
  memberId: string;
  displayName: string;
  slotNumber: number;
}

/**
 * Pure, deterministic report calculation engine.
 * Rules enforced:
 * 1. Only APPROVED deposits and APPROVED withdrawals affect confirmed balances.
 * 2. PENDING deposits/withdrawals are reported separately and never mixed into confirmed totals.
 * 3. Member A's EXTRA (or overpaid DAILY) savings NEVER cover Member B's daily target.
 * 4. Daily target is equal for both members by default.
 * 5. Missed days count days in the period where member's own confirmed DAILY savings < daily target.
 */
export function calculateGroupReport(params: {
  period: ReportPeriod;
  now?: Date;
  groupActivatedDateKey: string;
  dailyTargetPerMemberPaisa: bigint;
  members: MemberDescriptor[];
  deposits: DepositLedgerRow[];
  withdrawals: WithdrawalLedgerRow[];
}): GroupReport {
  const now = params.now ?? new Date();
  const todayKey = getKarachiDateKey(now);

  let startDateKey: string;
  let endDateKey: string;
  let periodLabel: string;

  switch (params.period) {
    case 'TODAY': {
      const range = getDayRangeUtc(now);
      startDateKey = range.dateKey;
      endDateKey = range.dateKey;
      periodLabel = `Today (${range.dateKey})`;
      break;
    }
    case 'WEEK': {
      const range = getWeekRangeUtc(now);
      startDateKey = range.startDateKey;
      endDateKey = range.endDateKey;
      periodLabel = `This Week (${range.startDateKey} to ${range.endDateKey})`;
      break;
    }
    case 'MONTH': {
      const range = getMonthRangeUtc(now);
      startDateKey = range.startDateKey;
      endDateKey = range.endDateKey;
      periodLabel = `This Month (${range.startDateKey} to ${range.endDateKey})`;
      break;
    }
    case 'ALL_TIME': {
      startDateKey = params.groupActivatedDateKey;
      endDateKey = todayKey;
      periodLabel = `All Time (Since ${startDateKey})`;
      break;
    }
  }

  // Clamp obligation evaluation range from group activation date through today
  const effectiveTargetStart =
    startDateKey < params.groupActivatedDateKey ? params.groupActivatedDateKey : startDateKey;
  const effectiveTargetEnd = endDateKey > todayKey ? todayKey : endDateKey;

  const obligationDateKeys =
    effectiveTargetEnd >= effectiveTargetStart
      ? enumerateDateKeys(effectiveTargetStart, effectiveTargetEnd)
      : [];
  const targetDaysCount = BigInt(daysInclusiveBetweenKeys(effectiveTargetStart, effectiveTargetEnd));
  const targetPerMemberForPeriod = params.dailyTargetPerMemberPaisa * targetDaysCount;

  const inPeriod = (dateKey: string): boolean =>
    params.period === 'ALL_TIME' || (dateKey >= startDateKey && dateKey <= endDateKey);

  const sortedMembers = [...params.members].sort((a, b) => a.slotNumber - b.slotNumber);

  const memberMetrics: MemberPeriodMetrics[] = sortedMembers.map((member) => {
    let dailyConfirmedPaisa = 0n;
    let extraConfirmedPaisa = 0n;
    let pendingDepositsPaisa = 0n;
    let withdrawalsConfirmedPaisa = 0n;
    let pendingWithdrawalsPaisa = 0n;
    const confirmedDailyByDate = new Map<string, bigint>();

    for (const dep of params.deposits) {
      if (dep.memberId !== member.memberId) continue;
      if (!inPeriod(dep.recordedDatePkt)) continue;

      if (dep.status === 'APPROVED') {
        if (dep.contributionType === 'DAILY') {
          dailyConfirmedPaisa += dep.amountPaisa;
          confirmedDailyByDate.set(
            dep.recordedDatePkt,
            (confirmedDailyByDate.get(dep.recordedDatePkt) ?? 0n) + dep.amountPaisa
          );
        } else {
          extraConfirmedPaisa += dep.amountPaisa;
        }
      } else if (dep.status === 'PENDING') {
        pendingDepositsPaisa += dep.amountPaisa;
      }
    }

    for (const wdr of params.withdrawals) {
      if (wdr.memberId !== member.memberId) continue;
      if (!inPeriod(wdr.recordedDatePkt)) continue;

      if (wdr.status === 'APPROVED') {
        withdrawalsConfirmedPaisa += wdr.amountPaisa;
      } else if (wdr.status === 'PENDING') {
        pendingWithdrawalsPaisa += wdr.amountPaisa;
      }
    }

    let missedDaysCount = 0;
    let remainingTargetPaisa = 0n;
    for (const dateKey of obligationDateKeys) {
      const paidThatDay = confirmedDailyByDate.get(dateKey) ?? 0n;
      if (paidThatDay < params.dailyTargetPerMemberPaisa) {
        missedDaysCount += 1;
        remainingTargetPaisa += params.dailyTargetPerMemberPaisa - paidThatDay;
      }
    }

    const totalDepositsConfirmedPaisa = dailyConfirmedPaisa + extraConfirmedPaisa;
    const netConfirmedPaisa = totalDepositsConfirmedPaisa - withdrawalsConfirmedPaisa;

    return {
      memberId: member.memberId,
      displayName: member.displayName,
      slotNumber: member.slotNumber,
      dailyConfirmedPaisa,
      extraConfirmedPaisa,
      totalDepositsConfirmedPaisa,
      withdrawalsConfirmedPaisa,
      netConfirmedPaisa,
      pendingDepositsPaisa,
      pendingWithdrawalsPaisa,
      targetForPeriodPaisa: targetPerMemberForPeriod,
      remainingTargetPaisa,
      missedDaysCount,
    };
  });

  const combinedDailyConfirmedPaisa = memberMetrics.reduce((s, m) => s + m.dailyConfirmedPaisa, 0n);
  const combinedExtraConfirmedPaisa = memberMetrics.reduce((s, m) => s + m.extraConfirmedPaisa, 0n);
  const combinedDepositsConfirmedPaisa = combinedDailyConfirmedPaisa + combinedExtraConfirmedPaisa;
  const combinedWithdrawalsConfirmedPaisa = memberMetrics.reduce(
    (s, m) => s + m.withdrawalsConfirmedPaisa,
    0n
  );
  const combinedNetConfirmedPaisa =
    combinedDepositsConfirmedPaisa - combinedWithdrawalsConfirmedPaisa;
  const combinedPendingDepositsPaisa = memberMetrics.reduce((s, m) => s + m.pendingDepositsPaisa, 0n);
  const combinedPendingWithdrawalsPaisa = memberMetrics.reduce(
    (s, m) => s + m.pendingWithdrawalsPaisa,
    0n
  );

  // IMPORTANT: sum each member's OWN remaining obligation so one friend's overpayment
  // never hides the other friend's unpaid daily target.
  const periodCombinedTargetPaisa = targetPerMemberForPeriod * BigInt(sortedMembers.length);
  const periodRemainingTargetPaisa = memberMetrics.reduce((s, m) => s + m.remainingTargetPaisa, 0n);

  return {
    period: params.period,
    periodLabel,
    startDateKey,
    endDateKey,
    dailyTargetPerMemberPaisa: params.dailyTargetPerMemberPaisa,
    combinedDailyTargetPaisa: params.dailyTargetPerMemberPaisa * BigInt(sortedMembers.length),
    members: memberMetrics,
    combinedDailyConfirmedPaisa,
    combinedExtraConfirmedPaisa,
    combinedDepositsConfirmedPaisa,
    combinedWithdrawalsConfirmedPaisa,
    combinedNetConfirmedPaisa,
    combinedPendingDepositsPaisa,
    combinedPendingWithdrawalsPaisa,
    periodCombinedTargetPaisa,
    periodRemainingTargetPaisa,
  };
}

export function formatCombinedReportMessage(
  report: GroupReport,
  todaySnapshot?: { combinedConfirmedTodayPaisa: bigint; combinedRemainingTodayPaisa: bigint }
): string {
  const lines: string[] = [
    '*DOSTI SAVINGS REPORT*',
    `Period: ${report.periodLabel}`,
    `Daily Target Per Member: ${formatPkr(report.dailyTargetPerMemberPaisa)}`,
    '',
  ];

  for (const member of report.members) {
    lines.push(`*${member.displayName}:*`);
    lines.push(`Daily Savings: ${formatPkr(member.dailyConfirmedPaisa)}`);
    lines.push(`Extra Savings: ${formatPkr(member.extraConfirmedPaisa)}`);
    if (member.withdrawalsConfirmedPaisa > 0n) {
      lines.push(`Withdrawals: -${formatPkr(member.withdrawalsConfirmedPaisa)}`);
      lines.push(`Net Total: ${formatPkr(member.netConfirmedPaisa)}`);
    } else {
      lines.push(`Total: ${formatPkr(member.totalDepositsConfirmedPaisa)}`);
    }
    if (member.remainingTargetPaisa > 0n) {
      lines.push(
        `Outstanding Daily Target: ${formatPkr(member.remainingTargetPaisa)} (${member.missedDaysCount} day(s))`
      );
    }
    if (member.pendingDepositsPaisa > 0n) {
      lines.push(`Pending Approval: ${formatPkr(member.pendingDepositsPaisa)}`);
    }
    lines.push('');
  }

  lines.push(`*Combined Confirmed Savings:* ${formatPkr(report.combinedNetConfirmedPaisa)}`);
  lines.push(`Pending Deposits: ${formatPkr(report.combinedPendingDepositsPaisa)}`);
  if (report.combinedPendingWithdrawalsPaisa > 0n) {
    lines.push(`Pending Withdrawals: ${formatPkr(report.combinedPendingWithdrawalsPaisa)}`);
  }

  if (todaySnapshot) {
    lines.push('');
    lines.push(`Today's Combined Target: ${formatPkr(report.combinedDailyTargetPaisa)}`);
    lines.push(`Today's Confirmed Savings: ${formatPkr(todaySnapshot.combinedConfirmedTodayPaisa)}`);
    lines.push(`Remaining Daily Target: ${formatPkr(clampZero(todaySnapshot.combinedRemainingTodayPaisa))}`);
  } else {
    lines.push('');
    lines.push(`Period Combined Target: ${formatPkr(report.periodCombinedTargetPaisa)}`);
    lines.push(`Remaining Daily Target: ${formatPkr(report.periodRemainingTargetPaisa)}`);
  }

  lines.push('');
  lines.push('_Note: Recorded ledger balance only. Funds remain in your JazzCash/Easypaisa/other wallet._');

  return lines.join('\n');
}

export function formatPersonalReportMessage(
  member: MemberPeriodMetrics,
  dailyTargetPerMemberPaisa: bigint,
  todayConfirmedDailyPaisa: bigint,
  allTimeNetPaisa: bigint
): string {
  const todayRemaining = clampZero(dailyTargetPerMemberPaisa - todayConfirmedDailyPaisa);
  const lines: string[] = [
    `*MY SAVINGS — ${member.displayName}*`,
    `Daily Target: ${formatPkr(dailyTargetPerMemberPaisa)}`,
    '',
    `*All-Time Confirmed:*`,
    `Daily Savings: ${formatPkr(member.dailyConfirmedPaisa)}`,
    `Extra Savings: ${formatPkr(member.extraConfirmedPaisa)}`,
  ];

  if (member.withdrawalsConfirmedPaisa > 0n) {
    lines.push(`Approved Withdrawals: -${formatPkr(member.withdrawalsConfirmedPaisa)}`);
  }

  lines.push(`Net Confirmed Balance: ${formatPkr(allTimeNetPaisa)}`);
  lines.push(`Pending Deposits: ${formatPkr(member.pendingDepositsPaisa)}`);
  if (member.pendingWithdrawalsPaisa > 0n) {
    lines.push(`Pending Withdrawals: ${formatPkr(member.pendingWithdrawalsPaisa)}`);
  }

  lines.push('');
  lines.push(`*Today's Status:*`);
  lines.push(`Confirmed Today (Daily): ${formatPkr(todayConfirmedDailyPaisa)}`);
  lines.push(`Remaining Today: ${formatPkr(todayRemaining)}`);

  if (member.remainingTargetPaisa > 0n) {
    lines.push('');
    lines.push(
      `Total Outstanding Daily Target: ${formatPkr(member.remainingTargetPaisa)} (${member.missedDaysCount} missed/partial day(s))`
    );
  }

  return lines.join('\n');
}

