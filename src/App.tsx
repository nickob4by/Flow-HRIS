import { lazy, Suspense, useEffect, useState } from 'react';
import { apiFetch, getAdminToken, setAdminToken } from './lib/api';
import { KioskView } from './components/KioskView';
import { AdminLoginModal } from './components/AdminLoginModal';

const AdminPortal = lazy(() =>
  import('./components/AdminPortal').then((m) => ({ default: m.AdminPortal }))
);

export default function App() {
  const [admin, setAdmin] = useState<{ username: string; fullName: string } | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);

  // Restore existing Admin session if token is still valid
  useEffect(() => {
    if (!getAdminToken()) return;
    apiFetch<{ admin: { username: string; fullName: string } }>('/api/auth/me', { auth: true })
      .then((res) => setAdmin(res.admin))
      .catch(() => setAdminToken(null));
  }, []);

  const handleLockToKiosk = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', auth: true });
    } catch {
      // ignore network error on lock
    }
    setAdminToken(null);
    setAdmin(null);
  };

  if (admin) {
    return (
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-[var(--canvas)] text-sm text-[var(--ink-muted)]">
            Loading Admin Portal...
          </div>
        }
      >
        <AdminPortal adminName={admin.fullName} onLockToKiosk={handleLockToKiosk} />
      </Suspense>
    );
  }

  return (
    <>
      <KioskView
        onOpenAdminLogin={() => setLoginOpen(true)}
        adminLoginOpen={loginOpen}
      />
      <AdminLoginModal
        open={loginOpen}
        onClose={() => setLoginOpen(false)}
        onSuccess={(loggedInAdmin) => {
          setAdmin(loggedInAdmin);
          setLoginOpen(false);
        }}
      />
    </>
  );
}
