import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { isOwnerUser } from '../../utils/userRole'

export function ProtectedRoute() {
  const { user, loading, sessionError, refreshSession } = useAuth()
  const location = useLocation()

  if (loading) {
    return <div className="grid min-h-dvh place-items-center bg-slate-50 text-sm font-semibold text-slate-600">Checking your session…</div>
  }
  if (sessionError) {
    return <main className="grid min-h-dvh place-items-center bg-slate-50 p-5"><section className="max-w-md rounded-2xl bg-white p-6 text-center shadow-soft"><h1 className="text-xl font-black text-slate-900">Unable to verify your session</h1><p role="alert" className="mt-3 text-sm text-rose-700">{sessionError}</p><button onClick={refreshSession} className="mt-5 min-h-11 rounded-xl bg-sari-700 px-5 font-bold text-white">Try again</button></section></main>
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }}/>
  if (user.needsStoreSelection && location.pathname !== '/stores') return <Navigate to="/stores" replace/>
  if (user.needsOnboarding && location.pathname !== '/onboarding') {
    return <Navigate to="/onboarding" replace />
  }
  if (!user.needsOnboarding && location.pathname === '/onboarding') {
    return <Navigate to={isOwnerUser(user) ? '/dashboard' : '/pos'} replace />
  }
  return <Outlet/>
}


export function AdminRoute() {
  const { user } = useAuth()
  const location = useLocation()

  return isOwnerUser(user)
    ? <Outlet />
    : <Navigate
        to="/pos"
        replace
        state={{ forbiddenFrom: location.pathname }}
      />
}
