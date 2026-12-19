import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { homeFor, RequireRole, useAuth } from './auth/AuthProvider';
import { AppShell } from './components/layout/AppShell';
import { FullScreenLoader, PageLoader } from './components/layout/FullScreenLoader';
import { LoginPage } from './pages/Login';
import { NotFound } from './pages/NotFound';

const Overview = lazy(() => import('./pages/admin/Overview'));
const Shifts = lazy(() => import('./pages/admin/Shifts'));
const Employees = lazy(() => import('./pages/admin/Employees'));
const SettingsPage = lazy(() => import('./pages/admin/Settings'));
const Reports = lazy(() => import('./pages/admin/Reports'));

function Home() {
  const { profile, ready } = useAuth();
  if (!ready) return <FullScreenLoader />;
  return <Navigate to={profile ? homeFor(profile.role) : '/login'} replace />;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireRole role="employee"><AppShell /></RequireRole>}>
        <Route path="/employee" element={<Suspense fallback={<PageLoader />}><Overview /></Suspense>} />
        <Route path="/employee/reports" element={<Suspense fallback={<PageLoader />}><Reports /></Suspense>} />
      </Route>
      <Route element={<RequireRole role="admin"><AppShell /></RequireRole>}>
        {[
          ['/admin', Overview],
          ['/admin/reports', Reports],
          ['/admin/shifts', Shifts],
          ['/admin/employees', Employees],
          ['/admin/settings', SettingsPage],
        ].map(([path, Page]) => {
          const C = Page as React.ComponentType;
          return <Route key={path as string} path={path as string} element={<Suspense fallback={<PageLoader />}><C /></Suspense>} />;
        })}
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
