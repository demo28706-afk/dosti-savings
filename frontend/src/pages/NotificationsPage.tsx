import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Bell, CheckCheck, Clock, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatDateTimePkt, relativeTime } from '../lib/format';
import type { NotificationItem } from '../lib/types';
import { InlineAlert, PageLoader, type ToastMessage } from '../components/Feedback';

export function NotificationsPage() {
  const { setUnreadNotifications } = useAuth();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [reminderTime, setReminderTime] = useState('21:00');
  const [reminderEnabled, setReminderEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [savingReminder, setSavingReminder] = useState(false);
  const [alert, setAlert] = useState<ToastMessage | null>(null);

  const load = useCallback(async () => {
    try {
      const [nRes, sRes] = await Promise.all([
        apiFetch<{ unreadCount: number; items: NotificationItem[] }>('/api/notifications'),
        apiFetch<{ reminder: { reminderTime: string; isEnabled: boolean } }>('/api/settings'),
      ]);
      setItems(nRes.items);
      setUnreadNotifications(nRes.unreadCount);
      setReminderTime(sRes.reminder.reminderTime);
      setReminderEnabled(sRes.reminder.isEnabled);
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Unable to load notifications.' });
    } finally {
      setLoading(false);
    }
  }, [setUnreadNotifications]);

  useEffect(() => {
    void load();
  }, [load]);

  const markRead = async (id: string) => {
    await apiFetch(`/api/notifications/${id}/read`, { method: 'POST' });
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    setUnreadNotifications(items.filter((n) => !n.isRead && n.id !== id).length);
  };

  const markAllRead = async () => {
    await apiFetch('/api/notifications/read-all', { method: 'POST' });
    setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnreadNotifications(0);
  };

  const saveReminder = async (e: FormEvent) => {
    e.preventDefault();
    setSavingReminder(true);
    setAlert(null);
    try {
      await apiFetch('/api/settings/reminder', {
        method: 'PATCH',
        body: JSON.stringify({ reminderTime, isEnabled: reminderEnabled }),
      });
      setAlert({
        type: 'success',
        text: reminderEnabled
          ? `Daily reminder saved for ${reminderTime} PKT.`
          : 'Daily reminders paused.',
      });
    } catch (err) {
      setAlert({ type: 'error', text: err instanceof Error ? err.message : 'Failed to update reminder.' });
    } finally {
      setSavingReminder(false);
    }
  };

  if (loading) return <PageLoader />;
  const hasUnread = items.some((n) => !n.isRead);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Notifications &amp; Reminders</h1>
          <p className="mt-1 text-sm text-slate-500">
            Stay updated on deposits, approvals, target changes, withdrawals, and daily PKT reminders.
          </p>
        </div>
        {hasUnread && (
          <button
            type="button"
            onClick={() => void markAllRead()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
          >
            <CheckCheck className="h-4 w-4" />
            Mark all as read
          </button>
        )}
      </div>

      <InlineAlert alert={alert} onClose={() => setAlert(null)} />

      {/* Daily Reminder Settings */}
      <form
        onSubmit={saveReminder}
        className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:flex-row sm:items-end sm:justify-between"
      >
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-emerald-900 p-2.5 text-white">
              <Clock className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-900">Daily Reminder (Asia/Karachi)</p>
              <p className="text-xs text-slate-500">Reminds you if your daily target is incomplete</p>
            </div>
          </div>

          <input
            type="time"
            value={reminderTime}
            onChange={(e) => setReminderTime(e.target.value)}
            className="rounded-xl border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-900 outline-none focus:border-emerald-700"
          />

          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={reminderEnabled}
              onChange={(e) => setReminderEnabled(e.target.checked)}
              className="h-4 w-4 rounded accent-emerald-800"
            />
            Enabled
          </label>
        </div>

        <button
          type="submit"
          disabled={savingReminder}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-900 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
        >
          {savingReminder && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Save Reminder
        </button>
      </form>

      {/* Notification List */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        {items.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <Bell className="mx-auto mb-2 h-8 w-8 text-slate-300" />
            <p className="text-sm font-semibold text-slate-700">No notifications yet</p>
            <p className="mt-1 text-xs text-slate-400">
              Activity alerts will appear here when you or your friend make updates.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {items.map((n) => (
              <div
                key={n.id}
                onClick={() => !n.isRead && void markRead(n.id)}
                className={`flex cursor-pointer items-start justify-between gap-4 px-5 py-4 transition ${
                  n.isRead ? 'bg-white hover:bg-slate-50' : 'bg-emerald-50/60 hover:bg-emerald-50'
                }`}
              >
                <div className="flex items-start gap-3">
                  <span
                    className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${
                      n.isRead ? 'bg-slate-200' : 'bg-emerald-700'
                    }`}
                  />
                  <div>
                    <p className="text-sm font-bold text-slate-900">{n.title}</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{n.message}</p>
                    <p className="mt-1 text-[11px] text-slate-400" title={formatDateTimePkt(n.createdAt)}>
                      {relativeTime(n.createdAt)} • {formatDateTimePkt(n.createdAt)}
                    </p>
                  </div>
                </div>
                {!n.isRead && (
                  <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-900">
                    New
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

