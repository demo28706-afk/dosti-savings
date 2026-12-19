export type PaymentMethod = 'JAZZCASH' | 'EASYPAISA' | 'OTHER';
export type ContributionType = 'DAILY' | 'EXTRA';
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface UserProfile {
  id: string;
  memberId: string;
  slotNumber: number;
  username: string;
  displayName: string;
  groupId: string;
  groupName: string;
  groupStatus: string;
  currency: string;
  timezone: string;
  partner: {
    id: string;
    memberId: string;
    displayName: string;
    slotNumber: number;
  } | null;
}

export interface DashboardResponse {
  asOfPktDate: string;
  currency: string;
  timezone: string;
  receiptStorageEnabled: boolean;
  metrics: {
    combinedConfirmed: number;
    myTotalSavings: number;
    friendTotalSavings: number;
    dailyTargetPerMember: number;
    combinedDailyTarget: number;
    todayTotalContributions: number;
    todayDailyConfirmed: number;
    todayExtraConfirmed: number;
    todayRemainingTarget: number;
    pendingDeposits: number;
    pendingDepositsCount: number;
    pendingWithdrawals: number;
    pendingWithdrawalsCount: number;
    pendingTargetChangesCount: number;
    actionableApprovalsCount: number;
    totalExtraSavings: number;
    totalDailySavings: number;
    totalWithdrawals: number;
    savingsGoal: number | null;
    remainingGoal: number | null;
    goalPercentCompleted: number | null;
    unreadNotifications: number;
  };
  members: Array<{
    memberId: string;
    displayName: string;
    slotNumber: number;
    isMe: boolean;
    dailyConfirmed: number;
    extraConfirmed: number;
    withdrawalsConfirmed: number;
    netConfirmed: number;
    pendingDeposits: number;
    todayDailyConfirmed: number;
    todayExtraConfirmed: number;
    todayRemaining: number;
    missedDaysCount: number;
    outstandingDailyTotal: number;
  }>;
  recentTransactions: Array<{
    code: string;
    kind: string;
    memberName: string;
    amount: number;
    paymentMethod: PaymentMethod;
    contributionType: ContributionType | null;
    status: ApprovalStatus;
    hasReceipt: boolean;
    createdAt: string;
    reference: string | null;
  }>;
}

export interface ApprovalsResponse {
  deposits: Array<{
    id: string;
    transactionCode: string;
    memberId: string;
    memberName: string;
    amount: number;
    paymentMethod: PaymentMethod;
    contributionType: ContributionType;
    transactionReference: string | null;
    note: string | null;
    hasReceipt: boolean;
    recordedDatePkt: string;
    createdAt: string;
    canAct: boolean;
  }>;
  withdrawals: Array<{
    id: string;
    transactionCode: string;
    memberId: string;
    memberName: string;
    amount: number;
    paymentMethod: PaymentMethod;
    reason: string | null;
    entryKind: string;
    recordedDatePkt: string;
    createdAt: string;
    canAct: boolean;
  }>;
  targetChanges: Array<{
    id: string;
    requestCode: string;
    memberId: string;
    memberName: string;
    previousAmount: number;
    proposedAmount: number;
    note: string | null;
    createdAt: string;
    canAct: boolean;
  }>;
}

export interface TargetResponse {
  dailyTargetPerMember: number;
  combinedDailyTarget: number;
  effectiveDate: string;
  savingsGoal: number | null;
  history: Array<{
    id: string;
    requestCode: string;
    proposedByMemberId: string;
    proposedByName: string;
    previousAmount: number;
    proposedAmount: number;
    status: ApprovalStatus;
    effectiveDatePkt: string | null;
    note: string | null;
    createdAt: string;
    resolvedAt: string | null;
    canAct: boolean;
  }>;
}

export interface WithdrawalsResponse {
  availableBalance: number;
  pendingWithdrawalsTotal: number;
  items: Array<{
    id: string;
    transactionCode: string;
    memberId: string;
    memberName: string;
    amount: number;
    paymentMethod: PaymentMethod;
    entryKind: string;
    reason: string | null;
    status: ApprovalStatus;
    recordedDatePkt: string;
    createdAt: string;
    approvedAt: string | null;
    rejectedAt: string | null;
    canAct: boolean;
  }>;
}

export interface TransactionItem {
  id: string;
  code: string;
  kind: string;
  memberId: string;
  memberName: string;
  category: 'DAILY' | 'EXTRA' | 'WITHDRAWAL';
  amount: number;
  paymentMethod: PaymentMethod;
  transactionReference: string | null;
  note: string | null;
  hasReceipt: boolean;
  status: ApprovalStatus;
  recordedDatePkt: string;
  createdAt: string;
  approvedAt: string | null;
}

export interface ReportsResponse {
  summaries: {
    today: PeriodSummary;
    week: PeriodSummary;
    month: PeriodSummary;
    allTime: PeriodSummary;
  };
  memberNames: { member1: string; member2: string };
  memberComparison: Array<{
    name: string;
    daily: number;
    extra: number;
    withdrawals: number;
    total: number;
  }>;
  dailySeries: Array<{
    date: string;
    fullDate: string;
    member1: number;
    member2: number;
    daily: number;
    extra: number;
    combined: number;
    cumulative: number;
  }>;
  weeklySeries: Array<{
    label: string;
    range: string;
    daily: number;
    extra: number;
    total: number;
  }>;
  monthlySeries: Array<{
    month: string;
    daily: number;
    extra: number;
    total: number;
  }>;
}

export interface PeriodSummary {
  periodLabel: string;
  dailyConfirmed: number;
  extraConfirmed: number;
  withdrawalsConfirmed: number;
  netConfirmed: number;
  pendingDeposits: number;
  periodTarget: number;
  remainingTarget: number;
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  actorName: string | null;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  createdAt: string;
}

