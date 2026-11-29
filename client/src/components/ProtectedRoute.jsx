import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext.jsx";

function SessionLoading() {
  return (
    <main className="grid min-h-screen place-items-center bg-forest-900 px-5 text-ivory-100">
      <div className="text-center">
        <div className="relative mx-auto h-10 w-10">
          <div className="absolute inset-0 rounded-full border-2 border-forest-750" />
          <div className="absolute inset-0 animate-spin rounded-full border-2 border-transparent border-t-jade-400 border-r-champagne-400" />
        </div>
        <p className="mt-4 text-sm font-semibold tracking-wide text-ivory-200 font-display">Verifying workspace session…</p>
        <p className="mt-1 text-xs text-ink-400">Scoped to your active organization</p>
      </div>
    </main>
  );
}

export default function ProtectedRoute({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) return <SessionLoading />;
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />;
  return children || <Outlet />;
}

export function GuestRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <SessionLoading />;
  if (user) return <Navigate to="/" replace />;
  return children;
}
