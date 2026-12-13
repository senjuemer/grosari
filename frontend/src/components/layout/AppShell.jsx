import { useCallback, useEffect, useState } from 'react'
import { Store, X } from 'lucide-react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { isHostedSyncEnabled, syncService } from '../../services/sync'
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
const primaryMobilePaths = new Set(['/pos', '/inventory', '/reports'])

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
  const updatePending = useCallback(async () => {
    if (!user) { setPending(0); return }
    const count = await syncService.pendingCount(user)
    setPending(count)
    if (!navigator.onLine) {
      setSyncState(count > 0 ? 'offline-pending' : 'offline')
    }
  }, [user])

  const runCloudSync = useCallback(async ({ manual = false } = {}) => {
    if (!user?.storeId || !isHostedSyncEnabled()) {
      await updatePending()
      return null
    }
    if (!manual && !navigator.onLine) {
      await updatePending()
      return null
    }
    setSyncState('syncing')
    const outcome = await syncService.sync(user, { manual })
    const count = await syncService.pendingCount(user)
    setPending(count)
    setSyncState(outcome?.state === 'synced' ? 'synced' : outcome?.state === 'failed' ? 'failed' : outcome?.state === 'offline' ? (count > 0 ? 'offline-pending' : 'offline') : 'idle')
    if (outcome?.state === 'synced') {
      window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
    }
    return outcome
  }, [user, updatePending])

  const authorizedItems = user?.role === 'admin' ? MAIN_NAV_ITEMS : MAIN_NAV_ITEMS.filter((item) => !item.adminOnly)
  const visibleMobileItems = authorizedItems.filter((item) => primaryMobilePaths.has(item.path))
  const visibleMobileMoreItems = authorizedItems.filter((item) => !primaryMobilePaths.has(item.path))

  useEffect(() => {
    void runCloudSync()
    if (user?.storeId && navigator.onLine && isHostedSyncEnabled()) {
      void fetchAndCacheCloudStoreProfile({ user }).catch(() => {})
    }
    const queue = setInterval(updatePending, 3000)
    const periodicSync = setInterval(() => {
      if (navigator.onLine && isHostedSyncEnabled()) void runCloudSync()
    }, 15000)
    const connected = () => {
      const isOnline = navigator.onLine
      setOnline(isOnline)
      if (isOnline) {
        void runCloudSync()
        if (user?.storeId) void fetchAndCacheCloudStoreProfile({ user }).catch(() => {})
      } else {
        void updatePending()
      }
    }
    const onForeground = () => {
      if (navigator.onLine && isHostedSyncEnabled()) {
        if (user?.storeId) void fetchAndCacheCloudStoreProfile({ user }).catch(() => {})
        void runCloudSync()
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onForeground()
    }
    window.addEventListener('online', connected); window.addEventListener('offline', connected)
    window.addEventListener('focus', onForeground)
    document.addEventListener('visibilitychange', onVisibility)

    let channel = null
    if (user?.storeId && isHostedSyncEnabled() && typeof supabase?.channel === 'function') {
      void fetchAndCacheActorProfile({ user }).catch(() => {})
      try {
        channel = supabase
          .channel(`store-profile:${user.storeId}`)
          .on(
            'postgres_changes',
            { event: 'UPDATE', schema: 'public', table: 'stores', filter: `id=eq.${user.storeId}` },
            (payload) => {
              if (payload?.new?.id === user.storeId) {
                void applyRealtimeStoreProfileUpdate(user, payload.new).catch(() => {})
              } else {
                void fetchAndCacheCloudStoreProfile({ user }).catch(() => {})
              }
            },
          )
          .subscribe()
      } catch {
        channel = null
      }
    }

    return () => {
      clearInterval(queue)
      clearInterval(periodicSync)
      window.removeEventListener('online', connected)
      window.removeEventListener('offline', connected)
      window.removeEventListener('focus', onForeground)
      document.removeEventListener('visibilitychange', onVisibility)
      if (channel && typeof supabase?.removeChannel === 'function') {
        void supabase.removeChannel(channel)
      }
    }
  }, [runCloudSync, updatePending, user])

  const toggle = () => setCollapsed((current) => { localStorage.setItem('sari-sidebar-collapsed', String(!current)); return !current })
  return <div className="flex min-h-dvh bg-slate-50">
    <Sidebar collapsed={collapsed} onToggle={toggle} role={user?.role} profile={userProfile} user={user}/>
    <div className="min-w-0 flex-1 pb-20 lg:pb-0">
      <PreviewEnvironmentBanner />
      <Header
        pending={pending}
        syncState={syncState}
        syncEnabled={syncEnabled}
        onSyncNow={syncEnabled ? () => runCloudSync({ manual: true }) : undefined}
        title={titles[location.pathname] || 'Workspace'}
      />
      <Outlet context={{ online, pending, syncState, refreshPending: updatePending, runCloudSync }}/>
    </div>
    {moreOpen && <div className="fixed inset-0 z-40 bg-white lg:hidden">
      <section role="dialog" aria-modal="true" aria-labelledby="more-navigation-title" className="flex h-full flex-col bg-white px-5 pt-[calc(1.25rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <div className="mb-4 flex items-center justify-between"><div><p className="text-xs font-bold uppercase tracking-wider text-sari-700">Grosari POS</p><h2 id="more-navigation-title" className="text-xl font-black">Navigation</h2></div><button onClick={() => setMoreOpen(false)} aria-label="Close navigation menu" className="rounded-xl bg-slate-100 p-2 text-slate-600"><X size={20}/></button></div>
        <nav aria-label="More navigation" className="scrollbar-hide grid flex-1 auto-rows-min grid-cols-1 content-start gap-2 overflow-y-auto pb-2">{visibleMobileMoreItems.map((item) => { const Icon = item.icon; return <NavLink key={item.path} to={item.path} onClick={() => setMoreOpen(false)} className={({ isActive }) => `flex min-h-14 items-center gap-3 rounded-xl border px-4 py-3 text-sm font-semibold ${isActive ? 'border-sari-200 bg-sari-50 text-sari-800' : 'border-slate-100 text-slate-700 hover:bg-sari-50'}`}><Icon size={19} className="shrink-0 text-sari-700"/><span>{item.label}</span></NavLink> })}</nav>
      </section>
    </div>}
    <nav style={{ gridTemplateColumns: `repeat(${visibleMobileItems.length + 1}, minmax(0, 1fr))` }} className="fixed inset-x-0 bottom-0 z-30 grid border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] lg:hidden" aria-label="Mobile navigation">{visibleMobileItems.map((item) => { const Icon = item.icon; return <NavLink key={item.path} to={item.path} onClick={() => setMoreOpen(false)} className={({ isActive }) => `flex flex-col items-center gap-1 py-3 text-[10px] font-bold ${isActive ? 'text-sari-700' : 'text-slate-400'}`}><Icon size={20}/>{item.label}</NavLink> })}<button type="button" onClick={() => setMoreOpen((open) => !open)} aria-expanded={moreOpen} className={`flex flex-col items-center gap-1 py-3 text-[10px] font-bold ${moreOpen || visibleMobileMoreItems.some((item) => item.path === location.pathname) ? 'text-sari-700' : 'text-slate-400'}`}><Store size={20}/>More</button></nav>
  </div>
}
