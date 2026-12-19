import { useEffect, useState } from 'react';
import { CalendarCheck, Target } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatPkr } from '../lib/format';
import type { DashboardResponse } from '../lib/types';
import { DepositForm } from '../components/DepositForm';
import { PageLoader } from '../components/Feedback';

export function AddDailyPage() {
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

  const myMember = info?.members.find((m) => m.isMe);
  const target = info?.metrics.dailyTargetPerMember ?? 200;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Add Daily Savings</h1>
        <p className="mt-1 text-sm text-slate-500">
          Record your daily contribution as <strong>{user?.displayName}</strong>.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
          <div className="rounded-xl bg-emerald-900 p-2.5 text-white">
            <Target className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs font-medium text-emerald-800">Equal Daily Target</p>
            <p className="text-lg font-extrabold text-emerald-950 tabular-nums">{formatPkr(target)}</p>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4">
          <div className="rounded-xl bg-slate-100 p-2.5 text-emerald-900">
            <CalendarCheck className="h-5 w-5" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Your Remaining Today</p>
            <p className="text-lg font-extrabold text-slate-900 tabular-nums">
              {formatPkr(myMember?.todayRemaining ?? target)}
            </p>
          </div>
        </div>
      </div>

      <DepositForm
        contributionType="DAILY"
        presets={[target, target * 2, 500, 1000].filter((v, i, a) => v > 0 && a.indexOf(v) === i)}
        defaultAmount={myMember && myMember.todayRemaining > 0 ? myMember.todayRemaining : target}
        receiptStorageEnabled={info?.receiptStorageEnabled ?? false}
        partnerName={user?.partner?.displayName ?? 'your friend'}
        onSuccess={() => void load()}
      />
    </div>
  );
}

