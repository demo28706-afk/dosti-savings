import { describe, expect, it } from 'vitest';
import {
  calculateGroupReport,
  formatCombinedReportMessage,
} from '../../src/services/calculations.service';
import type { DepositLedgerRow, WithdrawalLedgerRow } from '../../src/types/domain';
import { formatPkr, parseUserAmountPkr, toPaisa } from '../../src/utils/money';

const members = [
  { memberId: 'm1', displayName: 'Ali', slotNumber: 1 },
  { memberId: 'm2', displayName: 'Bilal', slotNumber: 2 },
];

describe('PKR money helpers', () => {
  it('converts and formats PKR accurately without floating-point drift', () => {
    expect(toPaisa('200')).toBe(20000n);
    expect(toPaisa('1250.50')).toBe(125050n);
    expect(formatPkr(20000n)).toBe('Rs. 200');
    expect(formatPkr(190000n)).toBe('Rs. 1,900');
    expect(formatPkr(190050n)).toBe('Rs. 1,900.50');
    expect(parseUserAmountPkr('Rs. 1,500')).toBe(150000n);
    expect(parseUserAmountPkr('Rs.500')).toBe(50000n);
    expect(parseUserAmountPkr('PKR 1,250.50')).toBe(125050n);
    expect(parseUserAmountPkr('-200')).toBeNull();
    expect(parseUserAmountPkr('0')).toBeNull();
    expect(parseUserAmountPkr('abc')).toBeNull();
  });
});

describe('Savings calculations engine', () => {
  it('separates daily vs extra savings and matches prompt example exactly', () => {
    const now = new Date('2026-12-19T14:00:00Z'); // 2026-12-19 19:00 PKT
    const deposits: DepositLedgerRow[] = [
      {
        memberId: 'm1',
        amountPaisa: toPaisa(200),
        contributionType: 'DAILY',
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-19',
      },
      {
        memberId: 'm1',
        amountPaisa: toPaisa(500),
        contributionType: 'EXTRA',
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-19',
      },
      {
        memberId: 'm2',
        amountPaisa: toPaisa(200),
        contributionType: 'DAILY',
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-19',
      },
      {
        memberId: 'm2',
        amountPaisa: toPaisa(1000),
        contributionType: 'EXTRA',
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-19',
      },
    ];

    const report = calculateGroupReport({
      period: 'TODAY',
      now,
      groupActivatedDateKey: '2026-12-19',
      dailyTargetPerMemberPaisa: toPaisa(200),
      members,
      deposits,
      withdrawals: [],
    });

    expect(report.combinedDailyTargetPaisa).toBe(toPaisa(400));
    expect(report.combinedDailyConfirmedPaisa).toBe(toPaisa(400));
    expect(report.combinedExtraConfirmedPaisa).toBe(toPaisa(1500));
    expect(report.combinedNetConfirmedPaisa).toBe(toPaisa(1900));
    expect(report.periodRemainingTargetPaisa).toBe(0n);

    expect(report.members[0].totalDepositsConfirmedPaisa).toBe(toPaisa(700));
    expect(report.members[1].totalDepositsConfirmedPaisa).toBe(toPaisa(1200));

    const formatted = formatCombinedReportMessage(report, {
      combinedConfirmedTodayPaisa: report.combinedDailyConfirmedPaisa,
      combinedRemainingTodayPaisa: report.periodRemainingTargetPaisa,
    });
    expect(formatted).toContain('DOSTI SAVINGS REPORT');
    expect(formatted).toContain('Rs. 1,900');
    expect(formatted).toContain('Remaining Daily Target: Rs. 0');
  });

  it('never counts one friend’s extra deposit toward the other friend’s daily target', () => {
    const now = new Date('2026-12-19T14:00:00Z');
    const deposits: DepositLedgerRow[] = [
      {
        memberId: 'm1',
        amountPaisa: toPaisa(200),
        contributionType: 'DAILY',
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-19',
      },
      {
        memberId: 'm1',
        amountPaisa: toPaisa(1000),
        contributionType: 'EXTRA',
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-19',
      },
    ];

    const report = calculateGroupReport({
      period: 'TODAY',
      now,
      groupActivatedDateKey: '2026-12-19',
      dailyTargetPerMemberPaisa: toPaisa(200),
      members,
      deposits,
      withdrawals: [],
    });

    expect(report.members[0].remainingTargetPaisa).toBe(0n);
    expect(report.members[1].remainingTargetPaisa).toBe(toPaisa(200));
    expect(report.members[1].missedDaysCount).toBe(1);
    expect(report.periodRemainingTargetPaisa).toBe(toPaisa(200));
  });

  it('excludes pending and rejected transactions from confirmed balance', () => {
    const now = new Date('2026-12-19T14:00:00Z');
    const deposits: DepositLedgerRow[] = [
      {
        memberId: 'm1',
        amountPaisa: toPaisa(200),
        contributionType: 'DAILY',
        entryKind: 'REGULAR',
        status: 'PENDING',
        recordedDatePkt: '2026-12-19',
      },
      {
        memberId: 'm2',
        amountPaisa: toPaisa(200),
        contributionType: 'DAILY',
        entryKind: 'REGULAR',
        status: 'REJECTED',
        recordedDatePkt: '2026-12-19',
      },
    ];

    const report = calculateGroupReport({
      period: 'TODAY',
      now,
      groupActivatedDateKey: '2026-12-19',
      dailyTargetPerMemberPaisa: toPaisa(200),
      members,
      deposits,
      withdrawals: [],
    });

    expect(report.combinedNetConfirmedPaisa).toBe(0n);
    expect(report.combinedPendingDepositsPaisa).toBe(toPaisa(200));
    expect(report.periodRemainingTargetPaisa).toBe(toPaisa(400));
  });

  it('deducts only approved withdrawals and computes multi-day missed targets accurately', () => {
    const now = new Date('2026-12-19T14:00:00Z');
    const deposits: DepositLedgerRow[] = [
      {
        memberId: 'm1',
        amountPaisa: toPaisa(200),
        contributionType: 'DAILY',
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-17',
      },
      {
        memberId: 'm1',
        amountPaisa: toPaisa(100),
        contributionType: 'DAILY',
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-19',
      },
      {
        memberId: 'm2',
        amountPaisa: toPaisa(500),
        contributionType: 'EXTRA',
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-18',
      },
    ];
    const withdrawals: WithdrawalLedgerRow[] = [
      {
        memberId: 'm1',
        amountPaisa: toPaisa(100),
        entryKind: 'REGULAR',
        status: 'APPROVED',
        recordedDatePkt: '2026-12-19',
      },
      {
        memberId: 'm2',
        amountPaisa: toPaisa(200),
        entryKind: 'REGULAR',
        status: 'PENDING',
        recordedDatePkt: '2026-12-19',
      },
    ];

    const report = calculateGroupReport({
      period: 'ALL_TIME',
      now,
      groupActivatedDateKey: '2026-12-17',
      dailyTargetPerMemberPaisa: toPaisa(200),
      members,
      deposits,
      withdrawals,
    });

    // Ali: 2026-12-17 paid 200 (ok), 12-18 missed 200, 12-19 partial 100 -> 300 due, 2 missed/partial days
    expect(report.members[0].remainingTargetPaisa).toBe(toPaisa(300));
    expect(report.members[0].missedDaysCount).toBe(2);
    expect(report.members[0].netConfirmedPaisa).toBe(toPaisa(200));

    // Bilal: 3 days * 200 = 600 due (extra 500 does NOT pay daily obligation)
    expect(report.members[1].remainingTargetPaisa).toBe(toPaisa(600));
    expect(report.members[1].missedDaysCount).toBe(3);
    expect(report.members[1].netConfirmedPaisa).toBe(toPaisa(500));

    expect(report.combinedNetConfirmedPaisa).toBe(toPaisa(700));
    expect(report.combinedPendingWithdrawalsPaisa).toBe(toPaisa(200));
  });
});

