import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './components/AppLayout';
import { PageLoader } from './components/Feedback';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AddDailyPage } from './pages/AddDailyPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { DashboardPage } from './pages/DashboardPage';
import { ExtraSavingsPage } from './pages/ExtraSavingsPage';
import { LoginPage } from './pages/LoginPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { ReportsPage } from './pages/ReportsPage';
import { TargetGoalPage } from './pages/TargetGoalPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { WithdrawalsPage } from './pages/WithdrawalsPage';

function ProtectedApp() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <PageLoader label="Verifying your session..." />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return (
    <AppLayout>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/add-daily" element={<AddDailyPage />} />
        <Route path="/extra-savings" element={<ExtraSavingsPage />} />
        <Route path="/approvals" element={<ApprovalsPage />} />
        <Route path="/transactions" element={<TransactionsPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/target-goal" element={<TargetGoalPage />} />
        <Route path="/withdrawals" element={<WithdrawalsPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppLayout>
  );
}

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/*" element={<ProtectedApp />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
export default App;

