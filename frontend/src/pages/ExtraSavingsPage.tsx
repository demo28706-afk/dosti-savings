import { useEffect, useState } from 'react';
import { Info, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatPkr } from '../lib/format';
import type { DashboardResponse } from '../lib/types';
import { DepositForm } from '../components/DepositForm';
import { PageLoader } from '../components/Feedback';

export function ExtraSavingsPage() {
  const { user } = useAuth();
  const [info, setInfo] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    try {
      const res = await apiFetch<DashboardResponse>('/api/dashboard');
      setInfo(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading) return <PageLoader />;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-extrabold tracking-tight text-slate-900">
          <Sparkles className="h-6 w-6 text-teal-700" />
          Extra Savings
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Add bonus or extra money anytime — tracked separately from your daily target.
        </p>
      </div>

      <div className="flex items-start gap-3 rounded-2xl border border-teal-200 bg-teal-50/70 p-4 text-xs leading-relaxed text-teal-950">
        <Info className="mt-0.5 h-4.5 w-4.5 shrink-0 text-teal-700" />
        <p>
          Extra savings <strong>never change</strong> your agreed equal daily target ({formatPkr(info?.metrics.dailyTargetPerMember ?? 200)}) and never cover the other member's unpaid daily obligation. Combined extra savings so far:{' '}
          <strong>{formatPkr(info?.metrics.totalExtraSavings ?? 0)}</strong>.
        </p>
      </div>

      <DepositForm
        contributionType="EXTRA"
        presets={[500, 1000, 2000, 5000]}
        receiptStorageEnabled={info?.receiptStorageEnabled ?? false}
        partnerName={user?.partner?.displayName ?? 'your friend'}
        onSuccess={() => void load()}
      />
    </div>
  );
}

