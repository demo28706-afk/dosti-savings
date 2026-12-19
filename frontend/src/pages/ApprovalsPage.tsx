import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownCircle,
  Check,
  Clock,
  ExternalLink,
  Loader2,
  Target,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatDateTimePkt, formatPaymentMethod, formatPkr } from '../lib/format';
import type { ApprovalsResponse } from '../lib/types';
import { InlineAlert, PageLoader, type ToastMessage } from '../components/Feedback';
import { CategoryBadge } from '../components/StatusBadge';

export function ApprovalsPage() {
  const { refreshUser } = useAuth();
  const [data, setData] = useState<ApprovalsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [alert, setAlert] = useState<ToastMessage | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<ApprovalsResponse>('/api/approvals');
      setData(res);
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Unable to load pending approvals.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (
    kind: 'deposits' | 'withdrawals' | 'target',
    id: string,
    decision: 'APPROVED' | 'REJECTED',
    label: string
  ) => {
    setBusyId(id);
    setAlert(null);
    try {
      await apiFetch(`/api/${kind}/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setAlert({
        type: 'success',
        text: `${label} ${decision === 'APPROVED' ? 'approved' : 'rejected'} successfully.`,
      });
      await Promise.all([load(), refreshUser()]);
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const viewReceipt = async (depositId: string) => {
    try {
      const res = await apiFetch<{ url: string }>(`/api/deposits/${depositId}/receipt`);
      window.open(res.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Receipt unavailable.' });
    }
  };

  if (loading) return <PageLoader />;
  const total =
    (data?.deposits.length ?? 0) +
    (data?.withdrawals.length ?? 0) +
    (data?.targetChanges.length ?? 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Approval Center</h1>
        <p className="mt-1 text-sm text-slate-500">
          Review pending deposits, withdrawals, and shared daily target changes.
        </p>
      </div>

      <InlineAlert alert={alert} onClose={() => setAlert(null)} />

      {total === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white px-6 py-16 text-center shadow-xs">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-800">
            <Check className="h-6 w-6" />
          </div>
          <p className="text-base font-bold text-slate-900">All caught up!</p>
          <p className="mt-1 text-sm text-slate-500">No pending deposits, withdrawals, or target changes right now.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Pending Deposits */}
          {data && data.deposits.length > 0 && (
            <section className="space-y-3">
              <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-slate-600">
                <Clock className="h-4 w-4 text-amber-600" />
                Pending Deposits ({data.deposits.length})
              </h2>
              {data.deposits.map((d) => (
                <div
                  key={d.id}
                  className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CategoryBadge category={d.contributionType} />
                      <span className="text-base font-extrabold text-emerald-950 tabular-nums">
                        {formatPkr(d.amount)}
                      </span>
                      <span className="text-xs font-medium text-slate-500">
                        by <strong className="text-slate-800">{d.memberName}</strong>
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      {formatPaymentMethod(d.paymentMethod)} • Date: {d.recordedDatePkt} • Ref:{' '}
                      <code className="font-mono">{d.transactionCode}</code>
                      {d.transactionReference ? ` • TID: ${d.transactionReference}` : ''}
                    </p>
                    {d.note && <p className="text-xs italic text-slate-600">"{d.note}"</p>}
                    <div className="flex items-center gap-3 pt-0.5 text-[11px] text-slate-400">
                      <span>{formatDateTimePkt(d.createdAt)}</span>
                      {d.hasReceipt && (
                        <button
                          type="button"
                          onClick={() => void viewReceipt(d.id)}
                          className="inline-flex items-center gap-1 font-semibold text-emerald-800 hover:underline"
                        >
                          View Receipt <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {d.canAct ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === d.id}
                        onClick={() => void act('deposits', d.id, 'REJECTED', d.transactionCode)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={busyId === d.id}
                        onClick={() => void act('deposits', d.id, 'APPROVED', d.transactionCode)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-900 px-4 py-2 text-xs font-bold text-white transition hover:bg-emerald-800 disabled:opacity-50"
                      >
                        {busyId === d.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        Approve
                      </button>
                    </div>
                  ) : (
                    <span className="inline-flex items-center rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
                      Awaiting partner approval
                    </span>
                  )}
                </div>
              ))}
            </section>
          )}

          {/* Pending Target Changes */}
          {data && data.targetChanges.length > 0 && (
            <section className="space-y-3">
              <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-slate-600">
                <Target className="h-4 w-4 text-emerald-700" />
                Daily Target Proposals ({data.targetChanges.length})
              </h2>
              {data.targetChanges.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-slate-900">
                      {t.memberName} proposed: {formatPkr(t.previousAmount)} →{' '}
                      <span className="text-emerald-900">{formatPkr(t.proposedAmount)}</span> / day each
                    </p>
                    <p className="text-xs text-slate-500">
                      Combined target becomes {formatPkr(t.proposedAmount * 2)}/day •{' '}
                      <code className="font-mono">{t.requestCode}</code>
                    </p>
                    {t.note && <p className="text-xs italic text-slate-600">"{t.note}"</p>}
                  </div>
                  {t.canAct ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === t.id}
                        onClick={() => void act('target', t.id, 'REJECTED', t.requestCode)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={busyId === t.id}
                        onClick={() => void act('target', t.id, 'APPROVED', t.requestCode)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-900 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        Approve
                      </button>
                    </div>
                  ) : (
                    <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
                      Awaiting partner approval
                    </span>
                  )}
                </div>
              ))}
            </section>
          )}

          {/* Pending Withdrawals */}
          {data && data.withdrawals.length > 0 && (
            <section className="space-y-3">
              <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-slate-600">
                <ArrowDownCircle className="h-4 w-4 text-rose-600" />
                Pending Withdrawals ({data.withdrawals.length})
              </h2>
              {data.withdrawals.map((w) => (
                <div
                  key={w.id}
                  className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <p className="text-base font-extrabold text-rose-700 tabular-nums">
                      -{formatPkr(w.amount)}{' '}
                      <span className="text-xs font-medium text-slate-500">
                        requested by <strong className="text-slate-800">{w.memberName}</strong>
                      </span>
                    </p>
                    <p className="text-xs text-slate-500">
                      {formatPaymentMethod(w.paymentMethod)} • <code className="font-mono">{w.transactionCode}</code>
                      {w.reason ? ` • Reason: ${w.reason}` : ''}
                    </p>
                  </div>
                  {w.canAct ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === w.id}
                        onClick={() => void act('withdrawals', w.id, 'REJECTED', w.transactionCode)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={busyId === w.id}
                        onClick={() => void act('withdrawals', w.id, 'APPROVED', w.transactionCode)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-900 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        Approve
                      </button>
                    </div>
                  ) : (
                    <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
                      Awaiting partner approval
                    </span>
                  )}
                </div>
              ))}
            </section>
          )}
        </div>
      )}
    </div>
  );
}

