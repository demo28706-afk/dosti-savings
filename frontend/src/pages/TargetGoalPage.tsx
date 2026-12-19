import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Check, Flag, Loader2, Target, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatDateTimePkt, formatPkr } from '../lib/format';
import type { DashboardResponse, TargetResponse } from '../lib/types';
import { InlineAlert, PageLoader, type ToastMessage } from '../components/Feedback';
import { StatusBadge } from '../components/StatusBadge';

export function TargetGoalPage() {
  const { user } = useAuth();
  const [targetData, setTargetData] = useState<TargetResponse | null>(null);
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [newTarget, setNewTarget] = useState('');
  const [targetNote, setTargetNote] = useState('');
  const [goalInput, setGoalInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [alert, setAlert] = useState<ToastMessage | null>(null);

  const load = useCallback(async () => {
    try {
      const [tRes, dRes] = await Promise.all([
        apiFetch<TargetResponse>('/api/target'),
        apiFetch<DashboardResponse>('/api/dashboard'),
      ]);
      setTargetData(tRes);
      setDashboard(dRes);
      setGoalInput(tRes.savingsGoal ? String(tRes.savingsGoal) : '');
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Unable to load settings.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleProposeTarget = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('propose');
    setAlert(null);
    try {
      await apiFetch('/api/target/propose', {
        method: 'POST',
        body: JSON.stringify({ amount: Number(newTarget), note: targetNote.trim() || undefined }),
      });
      setAlert({
        type: 'success',
        text: `Proposed new equal daily target of ${formatPkr(Number(newTarget))}. It updates only after ${user?.partner?.displayName ?? 'your friend'} approves.`,
      });
      setNewTarget('');
      setTargetNote('');
      await load();
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Failed to propose target.' });
    } finally {
      setBusy(null);
    }
  };

  const handleDecision = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    setBusy(id);
    setAlert(null);
    try {
      await apiFetch(`/api/target/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setAlert({
        type: 'success',
        text: `Target change ${decision === 'APPROVED' ? 'approved and applied!' : 'rejected.'}`,
      });
      await load();
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleUpdateGoal = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('goal');
    setAlert(null);
    try {
      const value = goalInput.trim() ? Number(goalInput) : null;
      await apiFetch('/api/goal', {
        method: 'PUT',
        body: JSON.stringify({ goalAmount: value }),
      });
      setAlert({
        type: 'success',
        text: value ? `Shared savings goal updated to ${formatPkr(value)}.` : 'Shared savings goal cleared.',
      });
      await load();
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Failed to update goal.' });
    } finally {
      setBusy(null);
    }
  };

  if (loading || !targetData || !dashboard) return <PageLoader />;

  const goal = dashboard.metrics.savingsGoal;
  const confirmed = dashboard.metrics.combinedConfirmed;
  const remaining = dashboard.metrics.remainingGoal ?? 0;
  const pct = dashboard.metrics.goalPercentCompleted ?? 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Equal Daily Target &amp; Savings Goal</h1>
        <p className="mt-1 text-sm text-slate-500">
          Both friends share the exact same daily target. Any change requires approval from both members.
        </p>
      </div>

      <InlineAlert alert={alert} onClose={() => setAlert(null)} />

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Shared Savings Goal Card */}
        <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-emerald-900 p-2.5 text-white">
              <Flag className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">Shared Savings Goal</h2>
              <p className="text-xs text-slate-500">Track progress toward your joint milestone</p>
            </div>
          </div>

          {goal !== null ? (
            <div className="rounded-2xl bg-emerald-50/70 p-4">
              <div className="flex items-baseline justify-between">
                <span className="text-xs font-semibold text-emerald-800">Progress</span>
                <span className="text-lg font-extrabold text-emerald-950 tabular-nums">{pct.toFixed(1)}%</span>
              </div>
              <div className="mt-2 h-3 w-full overflow-hidden rounded-full bg-emerald-200/70">
                <div
                  className="h-full rounded-full bg-emerald-800 transition-all duration-500"
                  style={{ width: `${Math.min(100, pct)}%` }}
                />
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
                <div>
                  <p className="text-emerald-700">Goal</p>
                  <p className="font-bold text-emerald-950 tabular-nums">{formatPkr(goal)}</p>
                </div>
                <div>
                  <p className="text-emerald-700">Confirmed</p>
                  <p className="font-bold text-emerald-950 tabular-nums">{formatPkr(confirmed)}</p>
                </div>
                <div>
                  <p className="text-emerald-700">Remaining</p>
                  <p className="font-bold text-emerald-950 tabular-nums">{formatPkr(remaining)}</p>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-500">
              No shared savings goal set yet. Set one below (e.g., Rs. 100,000).
            </div>
          )}

          <form onSubmit={handleUpdateGoal} className="space-y-3">
            <label className="block text-xs font-semibold text-slate-700">Goal Amount (PKR)</label>
            <input
              type="number"
              min="1"
              step="1"
              value={goalInput}
              onChange={(e) => setGoalInput(e.target.value)}
              placeholder="e.g. 100000"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold text-slate-900 tabular-nums outline-none focus:border-emerald-700"
            />
            <div className="flex flex-wrap gap-2">
              {[25000, 50000, 100000, 250000].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setGoalInput(String(v))}
                  className="rounded-full border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-600 hover:border-emerald-600 hover:text-emerald-800"
                >
                  {formatPkr(v)}
                </button>
              ))}
            </div>
            <button
              type="submit"
              disabled={busy === 'goal'}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-900 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              {busy === 'goal' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save Shared Goal
            </button>
          </form>
        </div>

        {/* Equal Daily Target Card */}
        <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-teal-700 p-2.5 text-white">
              <Target className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">Equal Daily Target</h2>
              <p className="text-xs text-slate-500">Effective since {targetData.effectiveDate}</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 rounded-2xl bg-slate-50 p-4 text-center">
            <div>
              <p className="text-[11px] font-medium text-slate-500">Per Member</p>
              <p className="mt-0.5 text-xl font-extrabold text-emerald-950 tabular-nums">
                {formatPkr(targetData.dailyTargetPerMember)}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-500">Combined Daily</p>
              <p className="mt-0.5 text-xl font-extrabold text-teal-800 tabular-nums">
                {formatPkr(targetData.combinedDailyTarget)}
              </p>
            </div>
          </div>

          <form onSubmit={handleProposeTarget} className="space-y-3">
            <label className="block text-xs font-semibold text-slate-700">
              Propose New Target Per Member (PKR)
            </label>
            <input
              type="number"
              min="1"
              step="1"
              required
              value={newTarget}
              onChange={(e) => setNewTarget(e.target.value)}
              placeholder="e.g. 300"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold text-slate-900 tabular-nums outline-none focus:border-emerald-700"
            />
            <input
              type="text"
              maxLength={300}
              value={targetNote}
              onChange={(e) => setTargetNote(e.target.value)}
              placeholder="Optional reason for increasing/decreasing target"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs text-slate-900 outline-none focus:border-emerald-700"
            />
            <button
              type="submit"
              disabled={busy === 'propose'}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-900 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              {busy === 'propose' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Propose Target Change
            </button>
          </form>
        </div>
      </div>

      {/* Target Change History */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-bold text-slate-900">Target Change History</h2>
        </div>
        {targetData.history.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-slate-500">
            No target change requests recorded yet.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {targetData.history.map((h) => (
              <div
                key={h.id}
                className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    {formatPkr(h.previousAmount)} → {formatPkr(h.proposedAmount)} / day each
                  </p>
                  <p className="text-xs text-slate-500">
                    Proposed by <strong>{h.proposedByName}</strong> • {formatDateTimePkt(h.createdAt)} •{' '}
                    <code className="font-mono">{h.requestCode}</code>
                  </p>
                  {h.note && <p className="mt-0.5 text-xs italic text-slate-600">"{h.note}"</p>}
                </div>
                <div className="flex items-center gap-2">
                  {h.canAct ? (
                    <>
                      <button
                        type="button"
                        disabled={busy === h.id}
                        onClick={() => void handleDecision(h.id, 'REJECTED')}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
                      >
                        <X className="h-3.5 w-3.5" /> Reject
                      </button>
                      <button
                        type="button"
                        disabled={busy === h.id}
                        onClick={() => void handleDecision(h.id, 'APPROVED')}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-800"
                      >
                        <Check className="h-3.5 w-3.5" /> Approve
                      </button>
                    </>
                  ) : (
                    <StatusBadge status={h.status} />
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

