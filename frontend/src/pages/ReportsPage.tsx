import { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch } from '../lib/api';
import { formatPkr } from '../lib/format';
import type { ReportsResponse } from '../lib/types';
import { InlineAlert, PageLoader } from '../components/Feedback';

export function ReportsPage() {
  const [data, setData] = useState<ReportsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activePeriod, setActivePeriod] = useState<'today' | 'week' | 'month' | 'allTime'>('allTime');

  useEffect(() => {
    apiFetch<ReportsResponse>('/api/reports')
      .then((res) => setData(res))
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load reports.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <PageLoader label="Generating live PostgreSQL reports..." />;
  if (error || !data) return <InlineAlert alert={{ type: 'error', text: error ?? 'No report data available.' }} />;

  const summary = data.summaries[activePeriod];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Reports &amp; Charts</h1>
          <p className="mt-1 text-sm text-slate-500">
            Visual analytics powered strictly by confirmed PostgreSQL records.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-xl border border-slate-200 bg-white p-1">
          {[
            { key: 'today', label: 'Today' },
            { key: 'week', label: 'Week' },
            { key: 'month', label: 'Month' },
            { key: 'allTime', label: 'All Time' },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActivePeriod(tab.key as typeof activePeriod)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activePeriod === tab.key
                  ? 'bg-emerald-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Period KPI Summary */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[
          { label: 'Net Confirmed', value: formatPkr(summary.netConfirmed), sub: summary.periodLabel },
          { label: 'Daily Savings', value: formatPkr(summary.dailyConfirmed), sub: `Target: ${formatPkr(summary.periodTarget)}` },
          { label: 'Extra Savings', value: formatPkr(summary.extraConfirmed), sub: 'Bonus contributions' },
          { label: 'Remaining Target', value: formatPkr(summary.remainingTarget), sub: `Pending: ${formatPkr(summary.pendingDeposits)}` },
        ].map((card) => (
          <div key={card.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-xs font-semibold text-slate-500">{card.label}</p>
            <p className="mt-2 text-2xl font-extrabold text-emerald-950 tabular-nums">{card.value}</p>
            <p className="mt-1 truncate text-[11px] text-slate-400">{card.sub}</p>
          </div>
        ))}
      </div>

      {/* Combined Savings Growth */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="mb-4 text-base font-bold text-slate-900">Combined Savings Growth (Last 30 Days)</h2>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data.dailySeries} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="growthGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#065f46" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#065f46" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#64748b' }} />
              <YAxis tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => `Rs.${v}`} width={70} />
              <Tooltip
                formatter={(val: number) => formatPkr(val)}
                contentStyle={{ borderRadius: 12, borderColor: '#cbd5e1', fontSize: 12 }}
              />
              <Area
                type="monotone"
                dataKey="cumulative"
                name="Cumulative Confirmed"
                stroke="#064e3b"
                strokeWidth={2.5}
                fill="url(#growthGrad)"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Individual Savings Comparison */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="mb-4 text-base font-bold text-slate-900">Individual Savings Comparison</h2>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.memberComparison}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#334155' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={64} />
                <Tooltip formatter={(val: number) => formatPkr(val)} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="daily" name="Daily Savings" fill="#064e3b" radius={[6, 6, 0, 0]} />
                <Bar dataKey="extra" name="Extra Savings" fill="#14b8a6" radius={[6, 6, 0, 0]} />
                <Bar dataKey="withdrawals" name="Withdrawals" fill="#e11d48" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Daily Contribution History */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="mb-4 text-base font-bold text-slate-900">Daily Contributions (Last 30 Days)</h2>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.dailySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={64} />
                <Tooltip formatter={(val: number) => formatPkr(val)} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="daily" stackId="a" name="Daily" fill="#047857" />
                <Bar dataKey="extra" stackId="a" name="Extra" fill="#5eead4" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Weekly Savings */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="mb-4 text-base font-bold text-slate-900">Weekly Savings (Last 8 Weeks)</h2>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.weeklySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={64} />
                <Tooltip formatter={(val: number) => formatPkr(val)} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="daily" stackId="w" name="Daily" fill="#065f46" />
                <Bar dataKey="extra" stackId="w" name="Extra" fill="#2dd4bf" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Monthly Savings */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="mb-4 text-base font-bold text-slate-900">Monthly Savings (Last 6 Months)</h2>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.monthlySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={64} />
                <Tooltip formatter={(val: number) => formatPkr(val)} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="daily" stackId="m" name="Daily" fill="#022c22" />
                <Bar dataKey="extra" stackId="m" name="Extra" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}

