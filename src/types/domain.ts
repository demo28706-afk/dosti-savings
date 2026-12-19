import type {
  ContributionType,
  EntryKind,
  GroupMember,
  GroupStatus,
  MemberStatus,
  PaymentMethod,
  SavingsGroup,
  SavingsSettings,
  User,
} from '@prisma/client';

export interface MemberContext {
  user: User;
  member: GroupMember;
  group: SavingsGroup & { settings: SavingsSettings | null };
  partner: (GroupMember & { user: User }) | null;
}

export type ReportPeriod = 'TODAY' | 'WEEK' | 'MONTH' | 'ALL_TIME';

export interface DepositLedgerRow {
  memberId: string;
  amountPaisa: bigint;
  contributionType: ContributionType;
  entryKind: EntryKind;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  recordedDatePkt: string;
}

export interface WithdrawalLedgerRow {
  memberId: string;
  amountPaisa: bigint;
  entryKind: EntryKind;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  recordedDatePkt: string;
}

export interface MemberPeriodMetrics {
  memberId: string;
  displayName: string;
  slotNumber: number;
  dailyConfirmedPaisa: bigint;
  extraConfirmedPaisa: bigint;
  totalDepositsConfirmedPaisa: bigint;
  withdrawalsConfirmedPaisa: bigint;
  netConfirmedPaisa: bigint;
  pendingDepositsPaisa: bigint;
  pendingWithdrawalsPaisa: bigint;
  targetForPeriodPaisa: bigint;
  remainingTargetPaisa: bigint;
  missedDaysCount: number;
}

export interface GroupReport {
  period: ReportPeriod;
  periodLabel: string;
  startDateKey: string;
  endDateKey: string;
  dailyTargetPerMemberPaisa: bigint;
  combinedDailyTargetPaisa: bigint;
  members: MemberPeriodMetrics[];
  combinedDailyConfirmedPaisa: bigint;
  combinedExtraConfirmedPaisa: bigint;
  combinedDepositsConfirmedPaisa: bigint;
  combinedWithdrawalsConfirmedPaisa: bigint;
  combinedNetConfirmedPaisa: bigint;
  combinedPendingDepositsPaisa: bigint;
  combinedPendingWithdrawalsPaisa: bigint;
  periodCombinedTargetPaisa: bigint;
  periodRemainingTargetPaisa: bigint;
}

export interface ParsedInboundMessage {
  messageId: string;
  fromWaId: string;
  contactName?: string;
  timestamp: Date;
  type: 'text' | 'interactive_button' | 'interactive_list' | 'button' | 'image' | 'unsupported';
  text?: string;
  replyId?: string;
  replyTitle?: string;
  mediaId?: string;
  mediaMimeType?: string;
  caption?: string;
}

export interface SetupTwoMembersInput {
  groupName: string;
  friend1Name: string;
  friend1Phone: string;
  friend2Name: string;
  friend2Phone: string;
  dailyTargetPkr: number;
  reminderTime: string;
}

export interface SetupTwoMembersResult {
  groupId: string;
  groupStatus: GroupStatus;
  members: Array<{
    memberId: string;
    slotNumber: number;
    displayName: string;
    phoneE164: string;
    waId: string;
    status: MemberStatus;
  }>;
  dailyTargetPkr: string;
  reminderTime: string;
}

export interface CreateDepositInput {
  savingsGroupId: string;
  memberId: string;
  amountPaisa: bigint;
  paymentMethod: PaymentMethod;
  contributionType: ContributionType;
  entryKind?: EntryKind;
  originalTransactionCode?: string;
  transactionReference?: string;
  receiptStorageKey?: string;
  receiptMimeType?: string;
  note?: string;
  webhookEventId?: string;
  recordedDatePkt?: string;
}

