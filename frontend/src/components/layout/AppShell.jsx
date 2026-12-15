import { useCallback, useEffect, useRef, useState } from 'react'
import { BarChart3, CircleDollarSign, MoreHorizontal, Package, ReceiptText, ShoppingBasket, Smartphone, WalletCards, X } from 'lucide-react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { getSyncDiagnostics, isHostedSyncEnabled, repairAndRecoverOutboxOperations, syncService } from '../../services/sync'
import { fetchStoreSyncSchedule, getStoreSyncSchedule } from '../../services/syncSchedule'
import Header from './Header'
import Sidebar, { MAIN_NAV_ITEMS } from './Sidebar'
import { useAuth } from '../../context/AuthContext'
import { useUserProfile } from '../../services/avatarStorage'
import PreviewEnvironmentBanner from '../common/PreviewEnvironmentBanner'
import { supabase } from '../../services/supabase'
import { applyRealtimeStoreProfileUpdate, fetchAndCacheActorProfile, fetchAndCacheCloudStoreProfile } from '../../services/storeProfile'

const titles = {
  '/dashboard': 'Dashboard', '/pos': 'POS', '/inventory': 'Inventory', '/sales': 'Sales & Transactions',
  '/customers': 'Customers', '/utang': 'Utang', '/gcash': 'GCash Services',
  '/expenses': 'Expenses', '/reports': 'Reports', '/settings': 'Settings',
}
const DESKTOP_QUICK_MODULES = [
  { label: 'POS Sell', path: '/pos', icon: ShoppingBasket },
  { label: 'Utang Credit', path: '/utang', icon: WalletCards },
  { label: 'GCash', path: '/gcash', icon: CircleDollarSign },
  { label: 'e-Load', path: '/gcash', icon: Smartphone, aliasFor: 'eload' },
  { label: 'Inventory', path: '/inventory', icon: Package, adminOnly: true },
  { label: 'Sales History', path: '/sales', icon: ReceiptText },
  { label: 'Reports', path: '/reports', icon: BarChart3, adminOnly: true },
]

export default function AppShell() {
  const location = useLocation()
  const { user } = useAuth()
  const syncEnabled = isHostedSyncEnabled()
  const userProfile = useUserProfile(user)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sari-sidebar-collapsed') === 'true')
  const [moreOpen, setMoreOpen] = useState(false)
  const [online, setOnline] = useState(navigator.onLine)
  const [pending, setPending] = useState(0)
  const [syncState, setSyncState] = useState('idle')
  const [syncError, setSyncError] = useState('')
  const [lastSyncedAt, setLastSyncedAt] = useState(() => (user ? getSyncDiagnostics(user)?.lastSyncedAt || null : null))
  const userId = user?.id ?? null
  const storeId = user?.storeId ?? null
  const storeRole = user?.storeRole ?? null
  const userRef = useRef(user)
  userRef.current = user
  const backoffFailuresRef = useRef(0)
  const periodicTimerRef = useRef(null)
  const mutationTimerRef = useRef(null)
  const syncInFlightRef = useRef(false)
  const lastRemoteDispatchAtRef = useRef(0)
  const lastSyncCompletedAtRef = useRef(0)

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

  const runCloudSync = useCallback(async ({ manual = false, quiet = !manual } = {}) => {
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
    if (!manual && Date.now() - lastSyncCompletedAtRef.current < 2500) return null
    syncInFlightRef.current = true
    try {
      if (manual) backoffFailuresRef.current = 0
      const pendingBefore = await syncService.pendingCount(activeUser).catch(() => 0)
      if (!quiet || pendingBefore > 0) {
        setSyncState((prev) => (prev === 'syncing' ? prev : 'syncing'))
      }
      const outcome = await syncService.sync(activeUser, { manual })
      const count = await syncService.pendingCount(activeUser)
      const diag = getSyncDiagnostics(activeUser)
      setPending((prev) => (prev === count ? prev : count))
      const nextLastSynced = outcome?.lastSyncedAt || diag?.lastSyncedAt || null
      setLastSyncedAt((prev) => (prev === nextLastSynced ? prev : nextLastSynced))
      if (outcome?.state === 'failed') {
        backoffFailuresRef.current = Math.min(3, backoffFailuresRef.current + 1)
        const nextErr = diag?.lastErrorMessage || outcome?.message || 'Sync needs attention'
        setSyncError((prev) => (prev === nextErr ? prev : nextErr))
      } else if (outcome?.state === 'synced' || outcome?.state === 'offline') {
        backoffFailuresRef.current = 0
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
      lastSyncCompletedAtRef.current = Date.now()
      const hasChanges = Boolean(
        manual
        || outcome?.synced > 0
        || outcome?.downloaded?.products > 0
        || outcome?.downloaded?.transactions > 0,
      )
      if (outcome?.state === 'synced' && hasChanges) {
        window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
        dispatchRemoteSyncDebounced({ storeId: activeUser.storeId, source: 'sync' })
      }
      return outcome
    } finally {
      syncInFlightRef.current = false
    }
  }, [updatePending, dispatchRemoteSyncDebounced])

  const isAdmin = user?.role === 'admin'
  const authorizedItems = isAdmin ? MAIN_NAV_ITEMS : MAIN_NAV_ITEMS.filter((item) => !item.adminOnly)
  const visibleMobileItems = isAdmin
    ? [
        { label: 'POS', path: '/pos', icon: ShoppingBasket },
        { label: 'Inventory', path: '/inventory', icon: Package },
        { label: 'Ledger', path: '/utang', icon: WalletCards },
      ]
    : [
        { label: 'POS', path: '/pos', icon: ShoppingBasket },
        { label: 'Utang', path: '/utang', icon: WalletCards },
        { label: 'GCash', path: '/gcash', icon: CircleDollarSign },
      ]
  const visibleMobilePaths = new Set(visibleMobileItems.map((item) => item.path))
  const visibleMobileMoreItems = authorizedItems.filter((item) => !visibleMobilePaths.has(item.path))
  const visibleQuickModules = isAdmin ? DESKTOP_QUICK_MODULES : DESKTOP_QUICK_MODULES.filter((item) => !item.adminOnly)

  useEffect(() => {
    let active = true
    const activeUser = userRef.current
    const scheduleNextSync = () => {
      if (periodicTimerRef.current) clearTimeout(periodicTimerRef.current)
      const schedule = getStoreSyncSchedule(storeId)
      if (!schedule.enabled) return
      const baseMs = Math.max(10, schedule.intervalMinutes) * 60_000
      const delayMs = backoffFailuresRef.current > 0
        ? Math.min(baseMs, 60_000 * (2 ** backoffFailuresRef.current))
        : baseMs
      periodicTimerRef.current = setTimeout(async () => {
        if (!active) return
        const latest = getStoreSyncSchedule(storeId)
        if (latest.enabled && navigator.onLine && isHostedSyncEnabled()) {
          await runCloudSync({ quiet: true })
        }
        if (active) scheduleNextSync()
      }, delayMs)
    }

    if (storeId && navigator.onLine && isHostedSyncEnabled()) {
      void repairAndRecoverOutboxOperations(activeUser).catch(() => 0).finally(() => {
        if (!active) return
        void fetchStoreSyncSchedule({ storeId }).finally(() => {
          if (active) scheduleNextSync()
        })
        void runCloudSync({ quiet: true })
        if (activeUser) void fetchAndCacheCloudStoreProfile({ user: activeUser }).catch(() => {})
      })
    } else {
      if (activeUser) void repairAndRecoverOutboxOperations(activeUser).catch(() => 0)
      scheduleNextSync()
    }
    const queue = setInterval(updatePending, 15_000)
    const connected = () => {
      const isOnline = navigator.onLine
      setOnline((prev) => (prev === isOnline ? prev : isOnline))
      if (isOnline) {
        backoffFailuresRef.current = 0
        void runCloudSync({ quiet: true }).then(() => { if (active) scheduleNextSync() })
        const currentActor = userRef.current
        if (currentActor?.storeId) {
          void fetchAndCacheCloudStoreProfile({ user: currentActor }).catch(() => {})
          void fetchAndCacheActorProfile({ user: currentActor }).then(() => {
            window.dispatchEvent(new CustomEvent('grosari:profile-updated'))
          }).catch(() => {})
        }
      } else {
        void updatePending()
      }
    }
    const onScheduleUpdated = () => {
      scheduleNextSync()
    }
    const onLocalMutation = () => {
      void updatePending()
      if (!navigator.onLine || !isHostedSyncEnabled()) return
      if (mutationTimerRef.current) clearTimeout(mutationTimerRef.current)
      mutationTimerRef.current = setTimeout(() => {
        backoffFailuresRef.current = 0
        void runCloudSync({ quiet: true })
      }, 1200)
    }
    window.addEventListener('online', connected); window.addEventListener('offline', connected)
    window.addEventListener('grosari:sync-schedule-updated', onScheduleUpdated)
    window.addEventListener('grosari:local-mutation', onLocalMutation)
    window.addEventListener('grosari:sale-completed', onLocalMutation)

    let channel = null
    let realtimeDebounce = null
    const triggerRemoteRefresh = (tableName) => {
      const currentActor = userRef.current
      if (!currentActor?.storeId) return
      // Suppress echoes caused immediately by our own upload/bootstrap cycle.
      if (Date.now() - lastSyncCompletedAtRef.current < 3000) return
      if (tableName === 'users') {
        void fetchAndCacheActorProfile({ user: currentActor }).then(() => {
          window.dispatchEvent(new CustomEvent('grosari:profile-updated'))
        }).catch(() => {})
      }
      if (realtimeDebounce) clearTimeout(realtimeDebounce)
      realtimeDebounce = setTimeout(() => {
        if (!active || syncInFlightRef.current) return
        dispatchRemoteSyncDebounced({ storeId: currentActor.storeId, table: tableName, source: 'realtime' })
      }, 2000)
    }
    if (storeId && activeUser && isHostedSyncEnabled() && typeof supabase?.channel === 'function') {
      void fetchAndCacheActorProfile({ user: activeUser }).catch(() => {})
      try {
        let nextChannel = supabase
          .channel(`store-sync:${storeId}`)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'store', filter: `store_id=eq.${storeId}` },
            (payload) => {
              const currentActor = userRef.current
              if (currentActor && String(payload?.new?.store_id ?? '') === String(storeId)) {
                void applyRealtimeStoreProfileUpdate(currentActor, payload.new).catch(() => {})
              } else if (currentActor) {
                void fetchAndCacheCloudStoreProfile({ user: currentActor }).catch(() => {})
              }
              triggerRemoteRefresh('store')
            },
          )
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'users', filter: `store_id=eq.${storeId}` },
            () => triggerRemoteRefresh('users'),
          )
        for (const table of ['products', 'pos', 'inventory']) {
          nextChannel = nextChannel.on(
            'postgres_changes',
            { event: '*', schema: 'public', table, filter: `store_id=eq.${storeId}` },
            () => triggerRemoteRefresh(table),
          )
        }
        for (const table of ['sales', 'utang', 'gcash', 'eload']) {
          nextChannel = nextChannel.on(
            'postgres_changes',
            { event: '*', schema: 'public', table },
            () => triggerRemoteRefresh(table),
          )
        }
        channel = nextChannel.subscribe()
      } catch {
        channel = null
      }
    }

    return () => {
      active = false
      clearInterval(queue)
      if (periodicTimerRef.current) clearTimeout(periodicTimerRef.current)
      if (mutationTimerRef.current) clearTimeout(mutationTimerRef.current)
      if (realtimeDebounce) clearTimeout(realtimeDebounce)
      window.removeEventListener('online', connected)
      window.removeEventListener('offline', connected)
      window.removeEventListener('grosari:sync-schedule-updated', onScheduleUpdated)
      window.removeEventListener('grosari:local-mutation', onLocalMutation)
      window.removeEventListener('grosari:sale-completed', onLocalMutation)
      if (channel && typeof supabase?.removeChannel === 'function') {
        void supabase.removeChannel(channel)
      }
    }
  }, [userId, storeId, storeRole, syncEnabled, runCloudSync, updatePending, dispatchRemoteSyncDebounced])

  const toggle = () => setCollapsed((current) => { localStorage.setItem('sari-sidebar-collapsed', String(!current)); return !current })
  return <div className="flex min-h-svh lg:min-h-dvh bg-slate-50">
    <Sidebar collapsed={collapsed} onToggle={toggle} role={user?.role} profile={userProfile} user={user}/>
    <div className="min-w-0 flex-1 pb-20 lg:pb-0">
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
      <div className="hidden border-b border-slate-200 bg-white/90 px-6 py-2 lg:block">
        <nav aria-label="Quick module launcher" className="scrollbar-hide flex items-center gap-1.5 overflow-x-auto">
          {visibleQuickModules.map((mod) => {
            const Icon = mod.icon
            const active = !mod.aliasFor && location.pathname === mod.path
            return (
              <NavLink
                key={`${mod.label}:${mod.path}`}
                to={mod.path}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                  active
                    ? 'border-sari-700 bg-sari-700 text-white shadow-sm'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-sari-300 hover:bg-sari-50 hover:text-sari-800'
                }`}
              >
                <Icon size={14} className={active ? 'text-amber-300' : 'text-sari-700'} />
                <span>{mod.label}</span>
              </NavLink>
            )
          })}
        </nav>
      </div>
      <Outlet context={{ online, pending, syncState, syncError, lastSyncedAt, refreshPending: updatePending, runCloudSync }}/>
    </div>
    {moreOpen && <div className="fixed inset-0 z-40 bg-white lg:hidden">
      <section role="dialog" aria-modal="true" aria-labelledby="more-navigation-title" className="flex h-full flex-col bg-slate-50 px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(5.25rem+env(safe-area-inset-bottom))]">
        <div className="mb-4 flex items-center justify-between rounded-2xl bg-gradient-to-r from-emerald-800 to-sari-700 px-4 py-3.5 text-white shadow-sm">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-widest text-amber-300">Grosari POS</p>
            <h2 id="more-navigation-title" className="text-lg font-black">All Store Modules</h2>
          </div>
          <button onClick={() => setMoreOpen(false)} aria-label="Close navigation menu" className="rounded-xl bg-white/15 p-2 text-white hover:bg-white/25"><X size={20}/></button>
        </div>
        <nav aria-label="More navigation" className="scrollbar-hide grid flex-1 auto-rows-min grid-cols-1 content-start gap-2 overflow-y-auto pb-2">{visibleMobileMoreItems.map((item) => { const Icon = item.icon; return <NavLink key={item.path} to={item.path} onClick={() => setMoreOpen(false)} className={({ isActive }) => `flex min-h-14 items-center gap-3 rounded-2xl border bg-white px-4 py-3 text-sm font-bold shadow-sm transition ${isActive ? 'border-sari-500 bg-sari-50 text-sari-800' : 'border-slate-200 text-slate-700 hover:bg-sari-50'}`}><span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sari-50 text-sari-700"><Icon size={18}/></span><span>{item.label}</span></NavLink> })}</nav>
      </section>
    </div>}
    <nav style={{ gridTemplateColumns: `repeat(${visibleMobileItems.length + 1}, minmax(0, 1fr))` }} className="fixed inset-x-0 bottom-0 z-30 grid h-16 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_rgba(15,23,42,0.06)] lg:hidden" aria-label="Mobile navigation">{visibleMobileItems.map((item) => { const Icon = item.icon; return <NavLink key={item.path} to={item.path} onClick={() => setMoreOpen(false)} className={({ isActive }) => `flex flex-col items-center justify-center gap-1 py-2 text-[11px] font-extrabold transition ${isActive ? 'text-sari-700' : 'text-slate-500'}`}>{({ isActive }) => <><span className={`grid h-7 w-11 place-items-center rounded-full transition ${isActive ? 'bg-sari-50 text-sari-700' : ''}`}><Icon size={19} strokeWidth={isActive ? 2.4 : 2}/></span><span>{item.label}</span></>}</NavLink> })}<button type="button" onClick={() => setMoreOpen((open) => !open)} aria-expanded={moreOpen} className={`flex flex-col items-center justify-center gap-1 py-2 text-[11px] font-extrabold transition ${moreOpen || visibleMobileMoreItems.some((item) => item.path === location.pathname) ? 'text-sari-700' : 'text-slate-500'}`}><span className={`grid h-7 w-11 place-items-center rounded-full ${moreOpen || visibleMobileMoreItems.some((item) => item.path === location.pathname) ? 'bg-amber-100 text-amber-900' : ''}`}><MoreHorizontal size={19}/></span><span>More</span></button></nav>
  </div>
}
