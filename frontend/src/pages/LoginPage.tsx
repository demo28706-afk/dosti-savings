import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, Loader2, ShieldCheck, User, ArrowRight } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { InlineAlert } from '../components/Feedback';

export function LoginPage() {
  const { login, user } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setupReady, setSetupReady] = useState<boolean | null>(null);

  useEffect(() => {
    if (user) {
      navigate('/', { replace: true });
    }
  }, [user, navigate]);

  useEffect(() => {
    apiFetch<{ webAccountsReady: boolean }>('/api/auth/setup-status')
      .then((res) => setSetupReady(res.webAccountsReady))
      .catch(() => setSetupReady(null));
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(username, password);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 lg:grid lg:grid-cols-2">
      {/* Left Brand Showcase */}
      <div className="relative flex flex-col justify-between overflow-hidden bg-gradient-to-br from-emerald-950 via-emerald-900 to-teal-900 p-8 text-white sm:p-12 lg:p-16">
        <div className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-emerald-400/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -left-24 h-80 w-80 rounded-full bg-teal-300/10 blur-3xl" />

        <div className="relative flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-400 text-base font-extrabold text-emerald-950 shadow-lg">
            DS
          </div>
          <div>
            <p className="text-lg font-extrabold tracking-wide">DOSTI SAVINGS</p>
            <p className="text-xs text-emerald-200/80">Joint Savings Ledger • PKR</p>
          </div>
        </div>

        <div className="relative my-10 space-y-5 lg:my-0">
          <h1 className="max-w-md text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl">
            Save together with complete trust &amp; transparency.
          </h1>
          <p className="max-w-md text-sm leading-relaxed text-emerald-100/85 sm:text-base">
            A private two-friend finance workspace backed by PostgreSQL. Track equal daily targets, extra deposits, dual approvals, withdrawals, and shared savings goals in real time.
          </p>
          <div className="grid max-w-md grid-cols-2 gap-3 pt-2">
            {[
              { label: 'Dual Approval', desc: 'Every deposit & withdrawal' },
              { label: 'PKR • PKT', desc: 'Asia/Karachi timezone' },
              { label: 'Private Ledger', desc: 'Strictly 2 members' },
              { label: 'Argon2id Auth', desc: 'HTTP-only sessions' },
            ].map((item) => (
              <div key={item.label} className="rounded-xl border border-emerald-700/60 bg-emerald-950/40 p-3.5">
                <p className="text-xs font-bold text-emerald-300">{item.label}</p>
                <p className="mt-0.5 text-[11px] text-emerald-100/75">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="relative flex items-center gap-2 text-xs text-emerald-200/75">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          Protected by Argon2id hashing &amp; encrypted PostgreSQL storage
        </div>
      </div>

      {/* Right Sign-In Form */}
      <div className="flex flex-1 items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-md">
          <div className="rounded-3xl border border-slate-200 bg-white p-7 shadow-xl shadow-slate-200/60 sm:p-9">
            <div className="mb-7">
              <h2 className="text-2xl font-extrabold tracking-tight text-slate-900">Sign In</h2>
              <p className="mt-1.5 text-sm text-slate-500">
                Enter your authorized Dosti Savings member credentials.
              </p>
            </div>

            {setupReady === false && (
              <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-900">
                <strong>First-time setup required:</strong> Run{' '}
                <code className="rounded bg-amber-100 px-1.5 py-0.5 font-mono">
                  npm.cmd run setup:web-users
                </code>{' '}
                in your terminal to create the two authorized member accounts securely.
              </div>
            )}

            {error && (
              <div className="mb-5">
                <InlineAlert alert={{ type: 'error', text: error }} onClose={() => setError(null)} />
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="username" className="mb-1.5 block text-sm font-semibold text-slate-700">
                  Username
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute left-3.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 text-slate-400" />
                  <input
                    id="username"
                    type="text"
                    autoComplete="username"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Enter username"
                    className="w-full rounded-xl border border-slate-300 bg-slate-50/60 py-3 pl-11 pr-4 text-sm font-medium text-slate-900 outline-none transition focus:border-emerald-700 focus:bg-white focus:ring-2 focus:ring-emerald-700/15"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="password" className="mb-1.5 block text-sm font-semibold text-slate-700">
                  Password
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4.5 w-4.5 -translate-y-1/2 text-slate-400" />
                  <input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full rounded-xl border border-slate-300 bg-slate-50/60 py-3 pl-11 pr-4 text-sm font-medium text-slate-900 outline-none transition focus:border-emerald-700 focus:bg-white focus:ring-2 focus:ring-emerald-700/15"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-900 py-3.5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting ? (
                  <Loader2 className="h-4.5 w-4.5 animate-spin" />
                ) : (
                  <>
                    Sign In to Dashboard
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </form>

            <p className="mt-6 text-center text-xs text-slate-400">
              Private access for exactly two registered members. Unauthorized access is logged and blocked.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

