import { useCallback, useEffect, useRef, useState } from 'react'
import { Cloud, LayoutDashboard, MoreHorizontal, Package, ReceiptText, ShoppingBasket, WalletCards, X } from 'lucide-react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { clearSyncDiagnostics, getSyncDiagnostics, isHostedSyncEnabled, repairAndRecoverOutboxOperations, syncService } from '../../services/sync'
import Header from './Header'
import Sidebar, { MAIN_NAV_ITEMS } from './Sidebar'
import { useAuth } from '../../context/AuthContext'
import PreviewEnvironmentBanner from '../common/PreviewEnvironmentBanner'
import { isOwnerUser } from '../../utils/userRole'

const titles = {
  '/dashboard': 'Dashboard', '/pos': 'POS', '/inventory': 'Inventory', '/sales': 'Sales & Transactions',
  '/utang': 'Utang', '/gcash': 'GCash Services', '/eload': 'e-Load',
  '/expenses': 'Expenses', '/reports': 'Reports', '/settings': 'Settings',
}

export default function AppShell() {
  const location = useLocation()
  const { user } = useAuth()
  const syncEnabled = isHostedSyncEnabled()
  const [moreOpen, setMoreOpen] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  const [pending, setPending] = useState(0)
  const [syncState, setSyncState] = useState('idle')
  const [syncError, setSyncError] = useState('')
  const [lastSyncedAt, setLastSyncedAt] = useState(() => (user ? getSyncDiagnostics(user)?.lastSyncedAt || null : null))
  const userId = user?.id ?? null
  const storeId = user?.storeId ?? null
  const userRef = useRef(user)
  userRef.current = user
  const syncInFlightRef = useRef(false)
  const lastRemoteDispatchAtRef = useRef(0)

  const dispatchRemoteSyncDebounced = useCallback((detail = {}) => {
    if (typeof window === 'undefined') return false
    const now = Date.now()
    if (now - lastRemoteDispatchAtRef.current < 2500) return false
    lastRemoteDispatchAtRef.current = now
    window.dispatchEvent(new CustomEvent('grosari:remote-sync', { detail }))
    return true
  }, [])

  const updatePending = useCallback(async () => {
    const activeUser = userRef.current
    if (!activeUser?.id || !activeUser?.storeId) {
      setPending((prev) => (prev === 0 ? prev : 0))
      return 0
    }
    const count = await syncService.pendingCount(activeUser)
    setPending((prev) => (prev === count ? prev : count))
    if (!navigator.onLine) {
      const nextState = count > 0 ? 'offline-pending' : 'offline'
      setSyncState((prev) => (prev === nextState ? prev : nextState))
    }
    return count
  }, [])

  const runCloudSync = useCallback(async ({ manual = true } = {}) => {
    const activeUser = userRef.current
    if (!activeUser?.storeId || !isHostedSyncEnabled()) {
      await updatePending()
      return null
    }
    if (!manual && !navigator.onLine) {
      await updatePending()
      return null
    }
    if (syncInFlightRef.current) return null
    syncInFlightRef.current = true
    try {
      setSyncState((prev) => (prev === 'syncing' ? prev : 'syncing'))
      const outcome = await syncService.sync(activeUser, { manual: true })
      const count = await syncService.pendingCount(activeUser)
      const diag = getSyncDiagnostics(activeUser)
      setPending((prev) => (prev === count ? prev : count))
      const nextLastSynced = outcome?.lastSyncedAt || diag?.lastSyncedAt || null
      setLastSyncedAt((prev) => (prev === nextLastSynced ? prev : nextLastSynced))
      if (outcome?.state === 'failed') {
        const nextErr = diag?.lastErrorMessage || outcome?.message || 'Sync needs attention'
        setSyncError((prev) => (prev === nextErr ? prev : nextErr))
      } else if (outcome?.state === 'synced' || outcome?.state === 'offline') {
        setSyncError((prev) => (prev === '' ? prev : ''))
      }
      const resolvedState = outcome?.state === 'synced'
        ? 'synced'
        : outcome?.state === 'failed'
          ? 'failed'
          : outcome?.state === 'offline'
            ? (count > 0 ? 'offline-pending' : 'offline')
            : 'idle'
      setSyncState((prev) => (prev === resolvedState ? prev : resolvedState))
      if (outcome?.state === 'synced') {
        window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
        dispatchRemoteSyncDebounced({ storeId: activeUser.storeId, source: 'sync' })
      }
      return outcome
    } finally {
      syncInFlightRef.current = false
    }
  }, [updatePending, dispatchRemoteSyncDebounced])

  const isAdmin = isOwnerUser(user)
  const authorizedItems = isAdmin ? MAIN_NAV_ITEMS : MAIN_NAV_ITEMS.filter((item) => !item.adminOnly)
  const visibleMobileItems = isAdmin
    ? [
        { label: 'Dashboard', path: '/dashboard', icon: LayoutDashboard },
        { label: 'Inventory', path: '/inventory', icon: Package },
        { label: 'POS', path: '/pos', icon: ShoppingBasket, isCenter: true },
        { label: 'Utang', path: '/utang', icon: WalletCards },
      ]
    : [
        { label: 'Dashboard', path: '/dashboard', icon: LayoutDashboard },
        { label: 'Sales', path: '/sales', icon: ReceiptText },
        { label: 'POS', path: '/pos', icon: ShoppingBasket, isCenter: true },
        { label: 'Utang', path: '/utang', icon: WalletCards },
      ]
  const visibleMobilePaths = new Set(visibleMobileItems.map((item) => item.path))
  const baseMobileMoreItems = authorizedItems.filter((item) => !visibleMobilePaths.has(item.path))
  const visibleMobileMoreItems = isAdmin
    ? baseMobileMoreItems
    : [
        ...baseMobileMoreItems.filter((item) => item.path !== '/settings'),
        { label: 'Sync Center', path: '/settings?section=sync-center', icon: Cloud },
        ...baseMobileMoreItems.filter((item) => item.path === '/settings'),
      ]

  useEffect(() => {
    const activeUser = userRef.current
    if (activeUser?.id && activeUser?.storeId) {
      void repairAndRecoverOutboxOperations(activeUser)
        .catch(() => 0)
        .then(async (recovered) => {
          const count = await updatePending()
          if (recovered > 0 && count === 0) {
            clearSyncDiagnostics?.(activeUser)
            setSyncError('')
            setSyncState('synced')
          }
        })
    } else {
      void updatePending()
    }

    const connected = () => {
      const isOnline = navigator.onLine
      setOnline((prev) => (prev === isOnline ? prev : isOnline))
      void updatePending()
    }
    const onSyncCompleted = () => {
      void updatePending().then((count) => {
        const currentActor = userRef.current
        const diag = currentActor ? getSyncDiagnostics(currentActor) : null
        if (count === 0 && !diag?.lastErrorCode) {
          setSyncError((prev) => (prev === '' ? prev : ''))
          setSyncState((prev) => (prev === 'synced' ? prev : 'synced'))
        }
      })
    }
    const onLocalMutation = () => {
      void updatePending()
    }
    window.addEventListener('online', connected)
    window.addEventListener('offline', connected)
    window.addEventListener('grosari:sync-completed', onSyncCompleted)
    window.addEventListener('grosari:local-mutation', onLocalMutation)
    window.addEventListener('grosari:sale-completed', onLocalMutation)

    return () => {
      window.removeEventListener('online', connected)
      window.removeEventListener('offline', connected)
      window.removeEventListener('grosari:sync-completed', onSyncCompleted)
      window.removeEventListener('grosari:local-mutation', onLocalMutation)
      window.removeEventListener('grosari:sale-completed', onLocalMutation)
    }
  }, [userId, storeId, updatePending])

  return <div className="flex min-h-svh lg:min-h-dvh bg-slate-50">
    <Sidebar role={isAdmin ? 'admin' : user?.role} storeRole={user?.storeRole} />
    <div className="min-w-0 flex-1 pb-24 lg:pb-8 lg:pl-[248px]">
      <PreviewEnvironmentBanner />
      <Header
        pending={pending}
        syncState={syncState}
        syncError={syncError}
        lastSyncedAt={lastSyncedAt}
        online={online}
        syncEnabled={syncEnabled}
        onSyncNow={syncEnabled ? () => runCloudSync({ manual: true }) : undefined}
        title={titles[location.pathname] || 'Workspace'}
      />
      <Outlet context={{ online, pending, syncState, syncError, lastSyncedAt, refreshPending: updatePending, runCloudSync }}/>
    </div>
    {moreOpen && <div className="fixed inset-0 z-30 bg-white lg:hidden">
      <section role="dialog" aria-modal="true" aria-labelledby="more-navigation-title" className="flex h-full flex-col bg-slate-50 px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(5.75rem+env(safe-area-inset-bottom))]">
        <div className="mb-4 flex items-center justify-between rounded-2xl bg-gradient-to-r from-emerald-800 to-sari-700 px-4 py-3.5 text-white shadow-sm">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-widest text-amber-300">Grosari POS</p>
            <h2 id="more-navigation-title" className="text-lg font-black">All Store Modules</h2>
          </div>
          <button onClick={() => setMoreOpen(false)} aria-label="Close navigation menu" className="rounded-xl bg-white/15 p-2 text-white hover:bg-white/25"><X size={20}/></button>
        </div>
        <nav aria-label="More navigation" className="scrollbar-hide grid flex-1 auto-rows-min grid-cols-1 content-start gap-2 overflow-y-auto pb-2">{visibleMobileMoreItems.map((item) => { const Icon = item.icon; return <NavLink key={item.path} to={item.path} onClick={() => setMoreOpen(false)} className={({ isActive }) => `flex min-h-14 items-center gap-3 rounded-2xl border px-4 py-3 text-sm font-bold shadow-sm transition ${isActive ? 'border-sari-700 bg-sari-700 text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}>{({ isActive }) => <><span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${isActive ? 'bg-white/15 text-amber-300' : 'bg-slate-100 text-slate-400'}`}><Icon size={18}/></span><span>{item.label}</span></>}</NavLink> })}</nav>
      </section>
    </div>}
    <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 items-end border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_rgba(15,23,42,0.08)] lg:hidden" aria-label="Mobile navigation">
      {visibleMobileItems.map((item) => {
        const Icon = item.icon
        if (item.isCenter) {
          return (
            <NavLink
              key={item.path}
              to={item.path}
              onClick={() => setMoreOpen(false)}
              className={({ isActive }) => `flex flex-col items-center justify-end pb-1.5 text-[11px] font-extrabold transition ${isActive ? 'text-sari-700' : 'text-slate-700'}`}
            >
              {({ isActive }) => (
                <>
                  <span className={`-mt-5 flex h-14 w-14 items-center justify-center rounded-full shadow-lg ring-4 ring-white transition ${isActive ? 'border-2 border-amber-300 bg-sari-700 text-amber-300' : 'bg-sari-700 text-white hover:bg-sari-800'}`}>
                    <Icon size={24} strokeWidth={2.3} />
                  </span>
                  <span className="mt-0.5">{item.label}</span>
                </>
              )}
            </NavLink>
          )
        }
        return (
          <NavLink
            key={item.path}
            to={item.path}
            onClick={() => setMoreOpen(false)}
            className={({ isActive }) => `flex flex-col items-center justify-center gap-1 py-2 text-[11px] font-extrabold transition ${isActive ? 'text-sari-700' : 'text-slate-600'}`}
          >
            {({ isActive }) => (
              <>
                <span className={`grid h-7 w-11 place-items-center rounded-full transition ${isActive ? 'bg-sari-700 text-amber-300 shadow-sm' : 'text-slate-400'}`}>
                  <Icon size={19} strokeWidth={isActive ? 2.4 : 2} />
                </span>
                <span>{item.label}</span>
              </>
            )}
          </NavLink>
        )
      })}
      <button
        type="button"
        onClick={() => setMoreOpen((open) => !open)}
        aria-expanded={moreOpen}
        className={`flex flex-col items-center justify-center gap-1 py-2 text-[11px] font-extrabold transition ${moreOpen || visibleMobileMoreItems.some((item) => item.path === location.pathname) ? 'text-sari-700' : 'text-slate-600'}`}
      >
        <span className={`grid h-7 w-11 place-items-center rounded-full transition ${moreOpen || visibleMobileMoreItems.some((item) => item.path === location.pathname) ? 'bg-sari-700 text-amber-300 shadow-sm' : 'text-slate-400'}`}>
          <MoreHorizontal size={19} />
        </span>
        <span>More</span>
      </button>
    </nav>
  </div>
}
