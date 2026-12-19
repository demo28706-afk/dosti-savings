import type { ApprovalStatus, ContributionType } from '../lib/types';

export function StatusBadge({ status }: { status: ApprovalStatus }) {
  const styles: Record<ApprovalStatus, string> = {
    APPROVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    PENDING: 'bg-amber-50 text-amber-700 border-amber-200',
    REJECTED: 'bg-rose-50 text-rose-700 border-rose-200',
    CANCELLED: 'bg-slate-100 text-slate-600 border-slate-200',
  };
  const label = status.charAt(0) + status.slice(1).toLowerCase();
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${styles[status]}`}>
      {label}
    </span>
  );
}

export function CategoryBadge({ category }: { category: ContributionType | 'WITHDRAWAL' }) {
  if (category === 'DAILY') {
    return (
      <span className="inline-flex items-center rounded-md bg-emerald-900/10 px-2 py-0.5 text-xs font-semibold text-emerald-900">
        Daily
      </span>
    );
  }
  if (category === 'EXTRA') {
    return (
      <span className="inline-flex items-center rounded-md bg-teal-50 px-2 py-0.5 text-xs font-semibold text-teal-800 border border-teal-200">
        Extra
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-md bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700 border border-rose-200">
      Withdrawal
    </span>
  );
}

