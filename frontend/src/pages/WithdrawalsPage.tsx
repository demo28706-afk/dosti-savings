import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowDownCircle, Check, Loader2, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatDateTimePkt, formatPaymentMethod, formatPkr } from '../lib/format';
import type { PaymentMethod, WithdrawalsResponse } from '../lib/types';
import { InlineAlert, PageLoader, type ToastMessage } from '../components/Feedback';
import { StatusBadge } from '../components/StatusBadge';

export function WithdrawalsPage() {
  const { user } = useAuth();
  const [data, setData] = useState<WithdrawalsResponse | null>(null);
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('JAZZCASH');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [alert, setAlert] = useState<ToastMessage | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<WithdrawalsResponse>('/api/withdrawals');
      setData(res);
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Unable to load withdrawals.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('submit');
    setAlert(null);
    try {
      const res = await apiFetch<{ withdrawal: { transactionCode: string; amount: number } }>(
        '/api/withdrawals',
        {
          method: 'POST',
          body: JSON.stringify({
            amount: Number(amount),
            paymentMethod,
            reason: reason.trim() || undefined,
          }),
        }
      );
      setAlert({
        type: 'success',
        text: `Withdrawal request ${res.withdrawal.transactionCode} (${formatPkr(res.withdrawal.amount)}) submitted. Balance updates only after ${user?.partner?.displayName ?? 'your friend'} approves.`,
      });
      setAmount('');
      setReason('');
      await load();
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Unable to request withdrawal.' });
    } finally {
      setBusy(null);
    }
  };

  const handleDecision = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    setBusy(id);
    setAlert(null);
    try {
      await apiFetch(`/api/withdrawals/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setAlert({
        type: 'success',
        text: `Withdrawal ${decision === 'APPROVED' ? 'approved' : 'rejected'}.`,
      });
      await load();
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusy(null);
    }
  };

  if (loading || !data) return <PageLoader />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Withdrawals</h1>
        <p className="mt-1 text-sm text-slate-500">
          Every withdrawal requires both friends' approval. Confirmed history is never deleted.
        </p>
      </div>

      <InlineAlert alert={alert} onClose={() => setAlert(null)} />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5">
          <p className="text-xs font-semibold text-emerald-800">Available Combined Confirmed Balance</p>
          <p className="mt-1.5 text-3xl font-extrabold text-emerald-950 tabular-nums">
            {formatPkr(data.availableBalance)}
          </p>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5">
          <p className="text-xs font-semibold text-amber-800">Pending Withdrawal Requests</p>
          <p className="mt-1.5 text-3xl font-extrabold text-amber-900 tabular-nums">
            {formatPkr(data.pendingWithdrawalsTotal)}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
          <ArrowDownCircle className="h-5 w-5 text-emerald-900" />
          Request a Withdrawal
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">Amount (PKR)</label>
            <input
              type="number"
              min="1"
              step="0.01"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="e.g. 500"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold text-slate-900 tabular-nums outline-none focus:border-emerald-700"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">Wallet / Method</label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-medium text-slate-900 outline-none focus:border-emerald-700"
            >
              <option value="JAZZCASH">JazzCash</option>
              <option value="EASYPAISA">Easypaisa</option>
              <option value="OTHER">Other</option>
            </select>
          </div>
        </div>
        <div>
          <label className="mb-1.5 block text-xs font-semibold text-slate-700">Reason</label>
          <input
            type="text"
            maxLength={400}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Shared expense or emergency"
            className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-700"
          />
        </div>
        <button
          type="submit"
          disabled={busy === 'submit'}
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-900 px-5 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
        >
          {busy === 'submit' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Submit Withdrawal Request
        </button>
      </form>

      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-bold text-slate-900">Withdrawal History</h2>
        </div>
        {data.items.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-500">No withdrawals recorded yet.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {data.items.map((w) => (
              <div
                key={w.id}
                className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    <span className="text-rose-700 tabular-nums">-{formatPkr(w.amount)}</span> •{' '}
                    {w.memberName}{' '}
                    <span className="font-normal text-slate-400">• {formatPaymentMethod(w.paymentMethod)}</span>
                  </p>
                  <p className="text-xs text-slate-500">
                    <code className="font-mono">{w.transactionCode}</code> • {formatDateTimePkt(w.createdAt)}
                  </p>
                  {w.reason && <p className="mt-0.5 text-xs italic text-slate-600">"{w.reason}"</p>}
                </div>
                <div className="flex items-center gap-2">
                  {w.canAct ? (
                    <>
                      <button
                        type="button"
                        disabled={busy === w.id}
                        onClick={() => void handleDecision(w.id, 'REJECTED')}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
                      >
                        <X className="h-3.5 w-3.5" /> Reject
                      </button>
                      <button
                        type="button"
                        disabled={busy === w.id}
                        onClick={() => void handleDecision(w.id, 'APPROVED')}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve
                      </button>
                    </>
                  ) : (
                    <StatusBadge status={w.status} />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

