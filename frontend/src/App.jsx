import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import AppShell from './components/layout/AppShell'
import POS from './pages/POS'
import Login from './pages/Login'
import ForgotPassword from './pages/ForgotPassword'
import Onboarding from './pages/Onboarding'
import StoreSelection from './pages/StoreSelection'
import { useAuth } from './context/AuthContext'
import { AdminRoute, ProtectedRoute } from './components/auth/ProtectedRoute'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const SignUp = lazy(() => import('./pages/SignUp'))
const Inventory = lazy(() => import('./pages/Inventory'))
const Sales = lazy(() => import('./pages/Sales'))
const LocalLedger = lazy(() => import('./pages/LocalLedger'))
const Reports = lazy(() => import('./pages/Reports'))
const SettingsPage = lazy(() => import('./pages/Settings'))
const PhoneScanner = lazy(() => import('./pages/PhoneScanner'))

function RouteFallback() {
  return (
    <div className="mx-auto max-w-[1400px] p-6">
      <div className="h-32 animate-pulse rounded-2xl bg-slate-200/80" />
    </div>
  )
}

export default function App() {
const { user } = useAuth()
return <Suspense fallback={<RouteFallback />}><Routes>
  <Route path="/login" element={<Login/>}/>
  <Route path="/signup" element={<SignUp/>}/>
  <Route path="/register" element={<Navigate to="/signup" replace/>}/>
  <Route path="/forgot-password" element={<ForgotPassword/>}/>
  <Route path="/forgot-pin" element={<Navigate to="/forgot-password" replace/>}/>
  <Route path="/reset-password" element={<Navigate to="/forgot-password" replace/>}/>
  <Route element={<ProtectedRoute/>}>
    <Route path="/stores" element={<StoreSelection/>}/>
    <Route path="/onboarding" element={<Onboarding/>}/>
    <Route path="/scan" element={<PhoneScanner/>}/>
    <Route element={<AppShell key={`${user?.id}:${user?.storeId}:${user?.storeRole}`}/> }>
      <Route path="/dashboard" element={<Dashboard/>}/>
      <Route path="/pos" element={<POS/>}/>
      <Route path="/sales" element={<Sales/>}/>
      <Route path="/profile" element={<Navigate to="/settings?section=profile" replace/>}/>
      <Route path="/sync" element={<Navigate to="/settings?section=sync-center" replace/>}/>
      <Route path="/devices" element={<Navigate to="/settings" replace/>}/>
      <Route path="/employees" element={<Navigate to="/settings?section=staff" replace/>}/>
      <Route path="/guide" element={<Navigate to="/settings?section=sync-center" replace/>}/>
      <Route path="/integration-guide" element={<Navigate to="/settings?section=sync-center" replace/>}/>
      <Route path="/utang" element={<LocalLedger type="utang"/>}/>
      <Route path="/gcash" element={<LocalLedger type="gcash"/>}/>
      <Route path="/eload" element={<LocalLedger type="eload"/>}/>
      <Route path="/settings" element={<SettingsPage/>}/>
      <Route element={<AdminRoute/>}>
        <Route path="/expenses" element={<LocalLedger type="expense"/>}/>
        <Route path="/inventory" element={<Inventory/>}/>
        <Route path="/reports" element={<Reports/>}/>
      </Route>
    </Route>
  </Route>
  <Route path="/" element={<Navigate to="/pos" replace/>}/>
  <Route path="*" element={<Navigate to="/" replace/>}/>
</Routes></Suspense>
}
