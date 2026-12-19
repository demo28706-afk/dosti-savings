import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Clock,
  Flag,
  PlusCircle,
  RefreshCw,
  Sparkles,
  Target,
  TrendingUp,
  User,
  Users,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatDateTimePkt, formatPaymentMethod, formatPkr } from '../lib/format';
import type { DashboardResponse } from '../lib/types';
import { InlineAlert, PageLoader } from '../components/Feedback';
import { CategoryBadge, StatusBadge } from '../components/StatusBadge';

export function DashboardPage() {
  const { user, setUnreadNotifications } = useAuth();
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const res = await apiFetch<DashboardResponse>('/api/dashboard');
      setData(res);
      setUnreadNotifications(res.metrics.unreadNotifications);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [setUnreadNotifications]);

  useEffect(() => {
    void loadDashboard();
    const timer = window.setInterval(() => void loadDashboard(false), 20_000);
    return () => window.clearInterval(timer);
  }, [loadDashboard]);

  if (loading) return <PageLoader label="Loading live PostgreSQL balances..." />;
  if (error && !data) return <InlineAlert alert={{ type: 'error', text: error }} />;
  if (!data) return null;

  const { metrics } = data;
  const friendName = user?.partner?.displayName ?? 'Friend';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">
            Assalam-o-Alaikum, {user?.displayName}
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Live shared ledger as of <span className="font-semibold text-slate-700">{data.asOfPktDate}</span> (Asia/Karachi)
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDashboard(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-xs transition hover:border-emerald-600 hover:text-emerald-900"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <Link
            to="/add-daily"
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-900 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-800"
          >
            <PlusCircle className="h-3.5 w-3.5" />
            Add Daily
          </Link>
          <Link
            to="/extra-savings"
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-800 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-900 transition hover:bg-emerald-100"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Extra
          </Link>
        </div>
      </div>

      {/* Actionable Approval Banner */}
      {metrics.actionableApprovalsCount > 0 && (
        <Link
          to="/approvals"
          className="flex items-center justify-between rounded-2xl border border-amber-300 bg-amber-50 px-5 py-3.5 text-sm text-amber-950 transition hover:bg-amber-100/80"
        >
          <span className="flex items-center gap-2.5 font-semibold">
            <Clock className="h-4.5 w-4.5 text-amber-700" />
            You have {metrics.actionableApprovalsCount} pending item(s) waiting for your approval
          </span>
          <ArrowRight className="h-4 w-4 text-amber-800" />
        </Link>
      )}

      {/* Hero Combined Confirmed Balance Card */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-emerald-950 via-emerald-900 to-teal-900 p-6 text-white shadow-lg sm:p-8">
        <div className="pointer-events-none absolute -right-12 -top-12 h-56 w-56 rounded-full bg-emerald-400/15 blur-2xl" />
        <div className="relative flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-300">
              <Wallet className="h-4 w-4" />
              Combined Confirmed Savings
            </p>
            <p className="mt-2 text-4xl font-extrabold tracking-tight tabular-nums sm:text-5xl">
              {formatPkr(metrics.combinedConfirmed)}
            </p>
            <p className="mt-2 text-xs text-emerald-200/85">
              Daily Confirmed: <strong>{formatPkr(metrics.totalDailySavings)}</strong> • Extra Confirmed:{' '}
              <strong>{formatPkr(metrics.totalExtraSavings)}</strong>
              {metrics.totalWithdrawals > 0 && (
                <> • Withdrawals: <strong>-{formatPkr(metrics.totalWithdrawals)}</strong></>
              )}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:min-w-[300px]">
            <div className="rounded-2xl border border-emerald-700/60 bg-emerald-950/50 p-3.5">
              <p className="text-[11px] font-medium text-emerald-300">My Total Savings</p>
              <p className="mt-1 text-lg font-extrabold tabular-nums">{formatPkr(metrics.myTotalSavings)}</p>
            </div>
            <div className="rounded-2xl border border-emerald-700/60 bg-emerald-950/50 p-3.5">
              <p className="text-[11px] font-medium text-emerald-300">{friendName}'s Total</p>
              <p className="mt-1 text-lg font-extrabold tabular-nums">{formatPkr(metrics.friendTotalSavings)}</p>
            </div>
          </div>
        </div>

        {/* Goal Progress inside Hero */}
        {metrics.savingsGoal !== null && (
          <div className="relative mt-6 border-t border-emerald-800/80 pt-5">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-emerald-200">
                Shared Goal: {formatPkr(metrics.savingsGoal)}
              </span>
              <span className="font-bold text-emerald-300 tabular-nums">
                {(metrics.goalPercentCompleted ?? 0).toFixed(1)}% completed • Remaining:{' '}
                {formatPkr(metrics.remainingGoal ?? 0)}
              </span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-emerald-950/80">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-teal-300 transition-all duration-500"
                style={{ width: `${Math.min(100, metrics.goalPercentCompleted ?? 0)}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* 8 KPI Cards Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            label: 'Combined Confirmed',
            value: formatPkr(metrics.combinedConfirmed),
            sub: 'Approved net balance',
            icon: Users,
            accent: 'text-emerald-900 bg-emerald-50',
          },
          {
            label: 'My Total Savings',
            value: formatPkr(metrics.myTotalSavings),
            sub: user?.displayName ?? 'You',
            icon: User,
            accent: 'text-emerald-900 bg-emerald-50',
          },
          {
            label: `${friendName}'s Total`,
            value: formatPkr(metrics.friendTotalSavings),
            sub: 'Partner net confirmed',
            icon: User,
            accent: 'text-teal-900 bg-teal-50',
          },
          {
            label: 'Daily Savings Target',
            value: formatPkr(metrics.dailyTargetPerMember),
            sub: `Combined: ${formatPkr(metrics.combinedDailyTarget)} / day`,
            icon: Target,
            accent: 'text-emerald-900 bg-emerald-50',
          },
          {
            label: "Today's Contributions",
            value: formatPkr(metrics.todayTotalContributions),
            sub: `Remaining daily: ${formatPkr(metrics.todayRemainingTarget)}`,
            icon: TrendingUp,
            accent: 'text-emerald-900 bg-emerald-50',
          },
          {
            label: 'Pending Deposits',
            value: formatPkr(metrics.pendingDeposits),
            sub: `${metrics.pendingDepositsCount} awaiting approval`,
            icon: Clock,
            accent: 'text-amber-800 bg-amber-50',
          },
          {
            label: 'Total Extra Savings',
            value: formatPkr(metrics.totalExtraSavings),
            sub: 'Separate from daily target',
            icon: Sparkles,
            accent: 'text-teal-800 bg-teal-50',
          },
          {
            label: 'Remaining Savings Goal',
            value: metrics.remainingGoal !== null ? formatPkr(metrics.remainingGoal) : 'Not set',
            sub:
              metrics.savingsGoal !== null
                ? `Goal: ${formatPkr(metrics.savingsGoal)}`
                : 'Set a goal in Target & Goal',
            icon: Flag,
            accent: 'text-slate-800 bg-slate-100',
          },
        ].map(({ label, value, sub, icon: Icon, accent }) => (
          <div
            key={label}
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition hover:border-emerald-200"
          >
            <div className="flex items-start justify-between">
              <p className="text-xs font-semibold text-slate-500">{label}</p>
              <div className={`rounded-xl p-2 ${accent}`}>
                <Icon className="h-4 w-4" />
              </div>
            </div>
            <p className="mt-3 text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums">
              {value}
            </p>
            <p className="mt-1 text-xs text-slate-500">{sub}</p>
          </div>
        ))}
      </div>

      {/* Member Breakdown Cards */}
      <div className="grid gap-4 md:grid-cols-2">
        {data.members.map((member) => {
          const pctToday =
            metrics.dailyTargetPerMember > 0
              ? Math.min(100, (member.todayDailyConfirmed / metrics.dailyTargetPerMember) * 100)
              : 0;
          return (
            <div
              key={member.memberId}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-900 text-xs font-bold text-white">
                    {member.displayName.slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      {member.displayName}{' '}
                      {member.isMe && (
                        <span className="ml-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900">
                          You
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-slate-500">
                      {member.todayRemaining > 0
                        ? `${formatPkr(member.todayRemaining)} remaining today`
                        : "Today's daily target completed!"}
                    </p>
                  </div>
                </div>
                <p className="text-lg font-extrabold text-emerald-900 tabular-nums">
                  {formatPkr(member.netConfirmed)}
                </p>
              </div>

              <div className="mt-4">
                <div className="mb-1 flex justify-between text-[11px] font-medium text-slate-500">
                  <span>Today's Daily Progress</span>
                  <span className="tabular-nums">
                    {formatPkr(member.todayDailyConfirmed)} / {formatPkr(metrics.dailyTargetPerMember)}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-emerald-700 transition-all"
                    style={{ width: `${pctToday}%` }}
                  />
                </div>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-center">
                <div>
                  <p className="text-[11px] text-slate-500">Daily</p>
                  <p className="text-xs font-bold text-slate-900 tabular-nums">{formatPkr(member.dailyConfirmed)}</p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">Extra</p>
                  <p className="text-xs font-bold text-teal-800 tabular-nums">{formatPkr(member.extraConfirmed)}</p>
                </div>
                <div>
                  <p className="text-[11px] text-slate-500">Pending</p>
                  <p className="text-xs font-bold text-amber-700 tabular-nums">{formatPkr(member.pendingDeposits)}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Recent Transactions */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-bold text-slate-900">Recent Transactions</h2>
          <Link
            to="/transactions"
            className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 hover:underline"
          >
            View all
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {data.recentTransactions.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-sm font-medium text-slate-600">No transactions recorded yet.</p>
            <p className="mt-1 text-xs text-slate-400">
              Start by adding your first daily saving contribution.
            </p>
            <Link
              to="/add-daily"
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-emerald-900 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              Add Daily Savings
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {data.recentTransactions.map((tx) => {
              const isWithdrawal = tx.kind.includes('WITHDRAWAL');
              return (
                <div
                  key={tx.code}
                  className="flex flex-col gap-2 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-center gap-3">
                    <CategoryBadge category={isWithdrawal ? 'WITHDRAWAL' : tx.contributionType ?? 'DAILY'} />
                    <div>
                      <p className="text-sm font-semibold text-slate-900">
                        {tx.memberName}{' '}
                        <span className="font-normal text-slate-400">• {formatPaymentMethod(tx.paymentMethod)}</span>
                      </p>
                      <p className="text-xs text-slate-500">
                        <code className="font-mono text-[11px]">{tx.code}</code> • {formatDateTimePkt(tx.createdAt)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 sm:justify-end">
                    <StatusBadge status={tx.status} />
                    <span
                      className={`text-sm font-extrabold tabular-nums ${
                        isWithdrawal ? 'text-rose-700' : 'text-emerald-900'
                      }`}
                    >
                      {isWithdrawal ? '-' : '+'}
                      {formatPkr(tx.amount)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <p className="text-center text-xs text-slate-400">
        All balances are calculated live from PostgreSQL. Recorded ledger totals only — funds stay in your JazzCash, Easypaisa, or other wallet.
      </p>
    </div>
  );
}

