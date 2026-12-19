import { useCallback, useEffect, useState } from 'react';
import { Download, ExternalLink, Filter, Search } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDateTimePkt, formatPaymentMethod, formatPkr } from '../lib/format';
import type { TransactionItem } from '../lib/types';
import { InlineAlert, PageLoader } from '../components/Feedback';
import { CategoryBadge, StatusBadge } from '../components/StatusBadge';

export function TransactionsPage() {
  const [items, setItems] = useState<TransactionItem[]>([]);
  const [members, setMembers] = useState<Array<{ memberId: string; displayName: string }>>([]);
  const [period, setPeriod] = useState('ALL_TIME');
  const [memberId, setMemberId] = useState('ALL');
  const [type, setType] = useState('ALL');
  const [status, setStatus] = useState('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const buildQuery = useCallback(() => {
    const qs = new URLSearchParams();
    qs.set('period', period);
    if (memberId !== 'ALL') qs.set('memberId', memberId);
    if (type !== 'ALL') qs.set('type', type);
    if (status !== 'ALL') qs.set('status', status);
    if (search.trim()) qs.set('search', search.trim());
    return qs.toString();
  }, [period, memberId, type, status, search]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        items: TransactionItem[];
        members: Array<{ memberId: string; displayName: string }>;
      }>(`/api/transactions?${buildQuery()}`);
      setItems(res.items);
      setMembers(res.members);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load transactions.');
    } finally {
      setLoading(false);
    }
  }, [buildQuery]);

  useEffect(() => {
    const id = window.setTimeout(() => void load(), 150);
    return () => window.clearTimeout(id);
  }, [load]);

  const handleExportCsv = () => {
    window.location.href = `/api/transactions/export?${buildQuery()}`;
  };

  const openReceipt = async (depositId: string) => {
    try {
      const res = await apiFetch<{ url: string }>(`/api/deposits/${depositId}/receipt`);
      window.open(res.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open receipt.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Transaction History</h1>
          <p className="mt-1 text-sm text-slate-500">
            Transparent, filterable PostgreSQL ledger of all deposits and withdrawals.
          </p>
        </div>
        <button
          type="button"
          onClick={handleExportCsv}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-900 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-emerald-800"
        >
          <Download className="h-4 w-4" />
          Export CSV
        </button>
      </div>

      {/* Filters */}
      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-wrap gap-2">
          {[
            { value: 'TODAY', label: 'Today' },
            { value: 'WEEK', label: 'This Week' },
            { value: 'MONTH', label: 'This Month' },
            { value: 'ALL_TIME', label: 'All Time' },
          ].map((p) => (
            <button
              key={p.value}
              type="button"
              onClick={() => setPeriod(p.value)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                period === p.value
                  ? 'bg-emerald-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, ref, or name..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs outline-none focus:border-emerald-700 focus:bg-white"
            />
          </div>

          <select
            value={memberId}
            onChange={(e) => setMemberId(e.target.value)}
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 outline-none focus:border-emerald-700 focus:bg-white"
          >
            <option value="ALL">All Members</option>
            {members.map((m) => (
              <option key={m.memberId} value={m.memberId}>
                {m.displayName}
              </option>
            ))}
          </select>

          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 outline-none focus:border-emerald-700 focus:bg-white"
          >
            <option value="ALL">All Categories</option>
            <option value="DAILY">Daily Savings</option>
            <option value="EXTRA">Extra Savings</option>
            <option value="WITHDRAWAL">Withdrawals</option>
          </select>

          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 outline-none focus:border-emerald-700 focus:bg-white"
          >
            <option value="ALL">All Statuses</option>
            <option value="APPROVED">Approved</option>
            <option value="PENDING">Pending</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>
      </div>

      {error && <InlineAlert alert={{ type: 'error', text: error }} onClose={() => setError(null)} />}

      {loading ? (
        <PageLoader />
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white px-6 py-16 text-center shadow-xs">
          <Filter className="mx-auto mb-2 h-8 w-8 text-slate-300" />
          <p className="text-sm font-semibold text-slate-700">No matching transactions</p>
          <p className="mt-1 text-xs text-slate-400">Try changing your filters or add a new savings entry.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3.5">Member</th>
                  <th className="px-4 py-3.5">Category</th>
                  <th className="px-4 py-3.5">Amount</th>
                  <th className="px-4 py-3.5">Method</th>
                  <th className="px-4 py-3.5">Date &amp; Time (PKT)</th>
                  <th className="px-4 py-3.5">Reference</th>
                  <th className="px-4 py-3.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => (
                  <tr key={item.id} className="transition hover:bg-emerald-50/30">
                    <td className="px-4 py-3.5 font-semibold text-slate-900">{item.memberName}</td>
                    <td className="px-4 py-3.5">
                      <CategoryBadge category={item.category} />
                    </td>
                    <td
                      className={`px-4 py-3.5 font-extrabold tabular-nums ${
                        item.amount < 0 ? 'text-rose-700' : 'text-emerald-900'
                      }`}
                    >
                      {item.amount < 0 ? '' : '+'}
                      {formatPkr(item.amount)}
                    </td>
                    <td className="px-4 py-3.5 text-xs font-medium text-slate-600">
                      {formatPaymentMethod(item.paymentMethod)}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-600">
                      {formatDateTimePkt(item.createdAt)}
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-600">
                      <code className="font-mono text-[11px]">{item.code}</code>
                      {item.transactionReference && (
                        <p className="text-[11px] text-slate-400">TID: {item.transactionReference}</p>
                      )}
                      {item.hasReceipt && (
                        <button
                          type="button"
                          onClick={() => void openReceipt(item.id)}
                          className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 hover:underline"
                        >
                          Receipt <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusBadge status={item.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

