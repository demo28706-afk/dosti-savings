import { useState, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  ArrowDownCircle,
  BarChart3,
  Bell,
  CheckSquare,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  PlusCircle,
  Sparkles,
  Target,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/add-daily', label: 'Add Daily', icon: PlusCircle },
  { to: '/extra-savings', label: 'Extra Savings', icon: Sparkles },
  { to: '/approvals', label: 'Approvals', icon: CheckSquare },
  { to: '/transactions', label: 'History', icon: History },
  { to: '/reports', label: 'Reports & Charts', icon: BarChart3 },
  { to: '/target-goal', label: 'Target & Goal', icon: Target },
  { to: '/withdrawals', label: 'Withdrawals', icon: ArrowDownCircle },
  { to: '/notifications', label: 'Notifications', icon: Bell },
];

export function AppLayout({ children }: { children: ReactNode }) {
  const { user, unreadNotifications, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col bg-emerald-950 text-emerald-50 lg:flex">
        <div className="flex h-16 items-center gap-3 border-b border-emerald-900/80 px-5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500 text-sm font-extrabold text-emerald-950 shadow-sm">
            DS
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-extrabold tracking-wide text-white">DOSTI SAVINGS</p>
            <p className="truncate text-[11px] text-emerald-300/80">Private Joint Ledger • PKR</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                  isActive
                    ? 'bg-emerald-800/90 text-white shadow-sm'
                    : 'text-emerald-100/80 hover:bg-emerald-900/70 hover:text-white'
                }`
              }
            >
              <span className="flex items-center gap-3">
                <Icon className="h-4.5 w-4.5 shrink-0" />
                {label}
              </span>
              {to === '/notifications' && unreadNotifications > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-400 px-1.5 text-[11px] font-bold text-emerald-950">
                  {unreadNotifications > 99 ? '99+' : unreadNotifications}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-emerald-900/80 p-4">
          <div className="mb-3 flex items-center gap-3 rounded-xl bg-emerald-900/60 p-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-xs font-bold text-white">
              {user?.displayName.slice(0, 2).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-white">{user?.displayName}</p>
              <p className="truncate text-xs text-emerald-300/80">@{user?.username}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-800 px-3 py-2 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-900 hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs" onClick={() => setMobileOpen(false)} />
          <div className="fixed inset-y-0 left-0 flex w-72 flex-col bg-emerald-950 text-emerald-50 shadow-2xl">
            <div className="flex h-16 items-center justify-between border-b border-emerald-900 px-5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500 text-xs font-extrabold text-emerald-950">
                  DS
                </div>
                <span className="text-sm font-extrabold tracking-wide text-white">DOSTI SAVINGS</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                className="rounded-lg p-1.5 text-emerald-200 hover:bg-emerald-900"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
              {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  onClick={() => setMobileOpen(false)}
                  className={({ isActive }) =>
                    `flex items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                      isActive ? 'bg-emerald-800 text-white' : 'text-emerald-100/80 hover:bg-emerald-900'
                    }`
                  }
                >
                  <span className="flex items-center gap-3">
                    <Icon className="h-4.5 w-4.5" />
                    {label}
                  </span>
                  {to === '/notifications' && unreadNotifications > 0 && (
                    <span className="rounded-full bg-emerald-400 px-2 py-0.5 text-[11px] font-bold text-emerald-950">
                      {unreadNotifications}
                    </span>
                  )}
                </NavLink>
              ))}
            </nav>
            <div className="border-t border-emerald-900 p-4">
              <p className="mb-2 text-xs text-emerald-300">Signed in as <strong>{user?.displayName}</strong></p>
              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-800 py-2.5 text-xs font-semibold text-white hover:bg-emerald-900"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex min-h-screen flex-col lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white/90 px-4 backdrop-blur-md sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-xl p-2 text-slate-700 hover:bg-slate-100 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="lg:hidden">
              <p className="text-sm font-extrabold tracking-tight text-emerald-950">DOSTI SAVINGS</p>
            </div>
            <div className="hidden lg:block">
              <p className="text-xs font-medium text-slate-500">
                Shared Account • {user?.displayName} &amp; {user?.partner?.displayName ?? 'Friend'} • Asia/Karachi
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <NavLink
              to="/notifications"
              className="relative rounded-xl border border-slate-200 bg-white p-2 text-slate-700 transition hover:border-emerald-600 hover:text-emerald-900"
              aria-label="Notifications"
            >
              <Bell className="h-4.5 w-4.5" />
              {unreadNotifications > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-emerald-700 px-1 text-[10px] font-bold text-white">
                  {unreadNotifications > 9 ? '9+' : unreadNotifications}
                </span>
              )}
            </NavLink>
            <NavLink
              to="/add-daily"
              className="hidden items-center gap-1.5 rounded-xl bg-emerald-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 sm:inline-flex"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              Add Daily
            </NavLink>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-24 pt-6 sm:px-6 lg:px-8 lg:pb-12">
          {children}
        </main>

        {/* Mobile Bottom Navigation */}
        <nav className="fixed inset-x-0 bottom-0 z-20 flex h-16 items-center justify-around border-t border-slate-200 bg-white/95 px-2 backdrop-blur-md lg:hidden">
          {[
            { to: '/', label: 'Home', icon: LayoutDashboard, end: true },
            { to: '/add-daily', label: 'Daily', icon: PlusCircle },
            { to: '/approvals', label: 'Approvals', icon: CheckSquare },
            { to: '/reports', label: 'Reports', icon: BarChart3 },
            { to: '/transactions', label: 'History', icon: History },
          ].map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex flex-col items-center gap-0.5 rounded-xl px-3 py-1 text-[11px] font-semibold transition ${
                  isActive ? 'text-emerald-900' : 'text-slate-400 hover:text-slate-700'
                }`
              }
            >
              <Icon className="h-5 w-5" />
              {label}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  );
}

