import { useState, type FormEvent } from 'react';
import {
  Calendar,
  Hash,
  ImagePlus,
  Loader2,
  Send,
  Smartphone,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatPkr, getTodayPktDateInput } from '../lib/format';
import type { ContributionType, PaymentMethod } from '../lib/types';
import { InlineAlert, type ToastMessage } from './Feedback';

const PAYMENT_OPTIONS: Array<{ value: PaymentMethod; label: string; desc: string }> = [
  { value: 'JAZZCASH', label: 'JazzCash', desc: 'Mobile wallet transfer' },
  { value: 'EASYPAISA', label: 'Easypaisa', desc: 'Mobile wallet transfer' },
  { value: 'OTHER', label: 'Other', desc: 'Bank, Raast, or cash' },
];

export function DepositForm({
  contributionType,
  presets,
  defaultAmount,
  receiptStorageEnabled,
  partnerName,
  onSuccess,
}: {
  contributionType: ContributionType;
  presets: number[];
  defaultAmount?: number;
  receiptStorageEnabled: boolean;
  partnerName: string;
  onSuccess?: () => void;
}) {
  const [amount, setAmount] = useState(defaultAmount ? String(defaultAmount) : '');
  const [date, setDate] = useState(getTodayPktDateInput());
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('JAZZCASH');
  const [transactionReference, setTransactionReference] = useState('');
  const [note, setNote] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [alert, setAlert] = useState<ToastMessage | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setAlert(null);

    const numericAmount = Number(amount);
    if (!numericAmount || numericAmount <= 0) {
      setAlert({ type: 'error', text: 'Please enter a valid positive amount in PKR.' });
      return;
    }

    setSubmitting(true);
    try {
      let body: FormData | string;
      if (receiptFile) {
        const fd = new FormData();
        fd.append('amount', String(numericAmount));
        fd.append('date', date);
        fd.append('paymentMethod', paymentMethod);
        fd.append('contributionType', contributionType);
        if (transactionReference.trim()) fd.append('transactionReference', transactionReference.trim());
        if (note.trim()) fd.append('note', note.trim());
        fd.append('receipt', receiptFile);
        body = fd;
      } else {
        body = JSON.stringify({
          amount: numericAmount,
          date,
          paymentMethod,
          contributionType,
          transactionReference: transactionReference.trim() || undefined,
          note: note.trim() || undefined,
        });
      }

      const res = await apiFetch<{ deposit: { transactionCode: string; amount: number } }>(
        '/api/deposits',
        { method: 'POST', body }
      );

      setAlert({
        type: 'success',
        text: `Submitted ${formatPkr(res.deposit.amount)} (${res.deposit.transactionCode}) as Pending. It will be added to confirmed savings once ${partnerName} approves it.`,
      });
      setAmount(defaultAmount ? String(defaultAmount) : '');
      setTransactionReference('');
      setNote('');
      setReceiptFile(null);
      onSuccess?.();
    } catch (err) {
      setAlert({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit deposit.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
      <InlineAlert alert={alert} onClose={() => setAlert(null)} />

      <div>
        <label className="mb-2 block text-sm font-semibold text-slate-800">
          Amount (PKR)
        </label>
        <div className="relative">
          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-sm font-bold text-emerald-900">
            Rs.
          </span>
          <input
            type="number"
            min="1"
            step="0.01"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={contributionType === 'DAILY' ? '200' : '1000'}
            className="w-full rounded-xl border border-slate-300 bg-slate-50/50 py-3 pl-12 pr-4 text-lg font-bold text-slate-900 tabular-nums outline-none transition focus:border-emerald-700 focus:bg-white focus:ring-2 focus:ring-emerald-700/15"
          />
        </div>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {presets.map((val) => (
            <button
              key={val}
              type="button"
              onClick={() => setAmount(String(val))}
              className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                Number(amount) === val
                  ? 'border-emerald-900 bg-emerald-900 text-white'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-600 hover:text-emerald-800'
              }`}
            >
              {formatPkr(val)}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800">
            <Calendar className="h-4 w-4 text-emerald-800" />
            Contribution Date (PKT)
          </label>
          <input
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
          />
        </div>

        <div>
          <label className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800">
            <Hash className="h-4 w-4 text-emerald-800" />
            Transaction Reference <span className="font-normal text-slate-400">(optional)</span>
          </label>
          <input
            type="text"
            maxLength={120}
            value={transactionReference}
            onChange={(e) => setTransactionReference(e.target.value)}
            placeholder="e.g. JC-123456789"
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
          />
        </div>
      </div>

      <div>
        <label className="mb-2.5 block text-sm font-semibold text-slate-800">Payment Method</label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {PAYMENT_OPTIONS.map((opt) => {
            const active = paymentMethod === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setPaymentMethod(opt.value)}
                className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition ${
                  active
                    ? 'border-emerald-800 bg-emerald-50/80 ring-2 ring-emerald-800/15'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                    active ? 'bg-emerald-900 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {opt.value === 'OTHER' ? <Wallet className="h-4 w-4" /> : <Smartphone className="h-4 w-4" />}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900">{opt.label}</p>
                  <p className="text-xs text-slate-500">{opt.desc}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <label className="mb-2 block text-sm font-semibold text-slate-800">
          Note <span className="font-normal text-slate-400">(optional)</span>
        </label>
        <textarea
          rows={2}
          maxLength={400}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Add any helpful details for your friend..."
          className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/15"
        />
      </div>

      <div>
        <label className="mb-2 block text-sm font-semibold text-slate-800">
          Receipt Screenshot <span className="font-normal text-slate-400">(optional, private storage)</span>
        </label>
        {receiptStorageEnabled ? (
          receiptFile ? (
            <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-sm">
              <span className="truncate font-medium text-emerald-900">{receiptFile.name}</span>
              <button
                type="button"
                onClick={() => setReceiptFile(null)}
                className="ml-3 rounded-lg p-1 text-emerald-800 hover:bg-emerald-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-200 bg-slate-50/60 px-4 py-5 text-center transition hover:border-emerald-600 hover:bg-emerald-50/30">
              <ImagePlus className="mb-1.5 h-6 w-6 text-emerald-800" />
              <span className="text-sm font-medium text-slate-700">Click to upload JPEG, PNG, or WEBP</span>
              <span className="text-xs text-slate-400">Max 5 MB — stored privately, never public</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => setReceiptFile(e.target.files?.[0] ?? null)}
              />
            </label>
          )
        ) : (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            Receipt uploads are currently disabled on this server because private cloud storage is not configured yet. You can submit deposits cleanly without an attachment right now.
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3 border-t border-slate-100 pt-5 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-slate-500">
          Saved as <strong className="text-amber-700">Pending</strong> until <strong>{partnerName}</strong> approves it.
        </p>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-900 px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          Submit for Approval
        </button>
      </div>
    </form>
  );
}

