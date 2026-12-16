import { useCallback, useEffect, useState } from 'react'
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  LogOut,
  PackageX,
  RefreshCw,
  Settings,
  ShoppingBag,
  Trash2,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { useStoreProfile } from '../../services/storeProfile'
import { useUserProfile } from '../../services/avatarStorage'
import { formatFullName } from '../../utils/name'
import { formatManilaDateTime } from '../../utils/businessDateTime'
import { isOwnerUser } from '../../utils/userRole'
import {
  clearAllNotifications,
  dismissNotification,
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../../services/notifications'

function formatRelativeTime(iso) {
  if (!iso) return ''
  const diffMs = Date.now() - Date.parse(iso)
  if (!Number.isFinite(diffMs) || diffMs < 60000) return 'Just now'
  const mins = Math.floor(diffMs / 60000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return new Date(iso).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })
}

function notificationStyle(type, severity) {
  if (type === 'out_of_stock' || severity === 'critical') {
    return { Icon: PackageX, tone: 'bg-rose-50 text-rose-700 border-rose-200' }
  }
  if (type === 'low_stock' || severity === 'warning') {
    return { Icon: AlertTriangle, tone: 'bg-amber-50 text-amber-700 border-amber-200' }
  }
  if (type === 'sale_completed') {
    return { Icon: ShoppingBag, tone: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
  }
  if (severity === 'success' || type === 'restocked') {
    return { Icon: CheckCircle2, tone: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
  }
  return { Icon: Bell, tone: 'bg-slate-50 text-slate-700 border-slate-200' }
}

function BusinessClock() {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(interval)
  }, [])

  const formatted = formatManilaDateTime(now)
  return (
    <div role="group" aria-label="Philippine date and time" className="hidden shrink-0 text-right leading-tight xs:block sm:block">
      <time dateTime={formatted.iso} className="block text-[10px] font-semibold text-emerald-100 sm:text-xs">
        <span className="sm:hidden">{formatted.shortDate}</span>
        <span className="hidden sm:inline">{formatted.date}</span>
      </time>
      <time dateTime={formatted.iso} className="mt-0.5 block whitespace-nowrap text-[10px] font-bold tabular-nums text-white sm:text-xs">
        {formatted.time}
      </time>
    </div>
  )
}

export default function Header({
  pending,
  syncState,
  syncError = '',
  online = true,
  syncEnabled = true,
  onSyncNow,
  title,
}) {
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const storeProfile = useStoreProfile(user)
  const userProfile = useUserProfile(user)
  const [panel, setPanel] = useState(null)
  const [logoutError, setLogoutError] = useState('')
  const [notifications, setNotifications] = useState([])

  const loadNotifications = useCallback(async () => {
    if (!user?.id || !user?.storeId) {
      setNotifications([])
      return
    }
    try {
      const rows = await getNotifications(user, { limit: 40 })
      setNotifications(rows)
    } catch {
      setNotifications([])
    }
  }, [user])

  useEffect(() => {
    void loadNotifications()
  }, [loadNotifications])

  useEffect(() => {
    const onUpdated = () => { void loadNotifications() }
    window.addEventListener('grosari:notifications-updated', onUpdated)
    window.addEventListener('grosari:sync-completed', onUpdated)
    return () => {
      window.removeEventListener('grosari:notifications-updated', onUpdated)
      window.removeEventListener('grosari:sync-completed', onUpdated)
    }
  }, [loadNotifications])

  const unreadCount = notifications.filter((item) => !item.read).length
  const totalBadgeCount = unreadCount + (syncEnabled && pending > 0 ? 1 : 0)

  async function handleOpenNotification(item) {
    if (!item.read) {
      await markNotificationRead(user, item.id).catch(() => {})
    }
    setPanel(null)
    if (item.route) navigate(item.route)
  }

  async function handleMarkAllRead() {
    await markAllNotificationsRead(user).catch(() => {})
  }

  async function handleDismiss(event, id) {
    event.stopPropagation()
    await dismissNotification(user, id).catch(() => {})
  }

  async function handleClearAll() {
    setPanel(null)
    setNotifications([])
    await clearAllNotifications(user).catch(() => {})
  }

  async function handleLogout() {
    setLogoutError('')
    try {
      await logout()
      navigate('/login', { replace: true })
    } catch (error) {
      setLogoutError(error.message)
    }
  }

  const initials = userProfile?.initials || (formatFullName(user) || user?.username || 'U').slice(0, 2).toUpperCase()
  const profileDisplayName = userProfile?.displayName || formatFullName(user) || (user?.username ? `@${user.username}` : '') || user?.mobileNumber || 'User'
  const storeName = storeProfile?.storeName || user?.storeName || 'Grosari Store'
  const isOwnerRole = isOwnerUser(user)
  const roleLabel = isOwnerRole ? 'Owner (Admin)' : 'Cashier'

  return <header className="sticky top-0 z-30 border-b border-emerald-900/20 bg-gradient-to-r from-emerald-800 via-sari-700 to-emerald-700 text-white shadow-sm">
    <div className="flex h-14 items-center gap-2 px-3 sm:h-16 lg:px-6">
      <div className="flex min-w-0 flex-1 items-center gap-2.5 lg:hidden">
        <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-xl bg-white p-1 shadow-sm">
          <img src="/icons/grosari-icon-192-v2.png" className="h-full w-full object-contain" alt="Grosari POS"/>
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-black leading-tight text-white">{storeName}</p>
          <span className="inline-block rounded-full bg-amber-400 px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wide text-slate-950">
            {isOwnerRole ? 'Owner' : 'Cashier'}
          </span>
        </div>
      </div>

      <div className="hidden min-w-0 flex-1 items-center gap-2.5 lg:flex">
        <span className="max-w-52 truncate text-sm font-bold text-white">{storeName}</span>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold tracking-wide ${isOwnerRole ? 'bg-amber-400 text-slate-950' : 'bg-emerald-950/40 text-emerald-100 border border-emerald-400/30'}`}>
          {roleLabel}
        </span>
        <ChevronRight size={15} className="shrink-0 text-emerald-200/80"/>
        <span className="truncate text-sm font-semibold text-emerald-50">{title}</span>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2">
        {syncEnabled && (
          <button
            type="button"
            onClick={() => navigate('/sync')}
            title={syncError || (pending > 0 ? `${pending} change(s) queued` : 'Open synchronization center')}
            aria-label="Open synchronization center"
            className={`hidden sm:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
              syncState === 'failed'
                ? 'border-rose-300/60 bg-rose-950/60 text-rose-100'
                : !online || syncState === 'offline' || syncState === 'offline-pending'
                  ? 'border-amber-300/60 bg-amber-400/20 text-amber-100'
                  : syncState === 'syncing'
                    ? 'border-sky-300/50 bg-sky-950/40 text-sky-100'
                    : 'border-emerald-400/30 bg-emerald-950/35 text-emerald-100'
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${
              syncState === 'failed'
                ? 'bg-rose-400'
                : !online || syncState === 'offline' || syncState === 'offline-pending'
                  ? 'bg-amber-300'
                  : syncState === 'syncing'
                    ? 'bg-sky-300'
                    : 'bg-emerald-400'
            }`} aria-hidden="true"/>
            {syncState === 'syncing'
              ? 'Syncing…'
              : !online || syncState === 'offline' || syncState === 'offline-pending'
                ? (pending > 0 ? `Offline · ${pending} Queued` : 'Offline')
                : syncState === 'failed'
                  ? 'Sync Error'
                  : pending > 0
                    ? `Queued (${pending})`
                    : 'Synced'}
          </button>
        )}
        {syncEnabled && onSyncNow && (
          <button
            type="button"
            onClick={onSyncNow}
            title="Synchronize now"
            aria-label="Synchronize now"
            className="grid h-9 w-9 place-items-center rounded-xl bg-emerald-950/30 text-emerald-100 transition hover:bg-emerald-950/50 hover:text-white"
          >
            <RefreshCw size={15} className={syncState === 'syncing' ? 'animate-spin' : ''}/>
          </button>
        )}
      </div>

      <div className="hidden h-6 w-px bg-emerald-500/40 lg:block"/>
      {Array.isArray(user?.memberships) && user.memberships.length > 1 && <button onClick={() => navigate('/stores')} className="rounded-xl border border-emerald-400/40 bg-emerald-950/30 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-950/50">Switch store</button>}
      <BusinessClock />
      <button onClick={() => setPanel(panel === 'notifications' ? null : 'notifications')} className="relative grid h-10 w-10 place-items-center rounded-xl text-emerald-50 transition hover:bg-emerald-950/30 hover:text-white" aria-label={`Notifications (${totalBadgeCount} unread)`}><Bell size={20}/>{totalBadgeCount > 0 && <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-amber-400 px-1 text-[10px] font-black text-slate-950 shadow-sm">{totalBadgeCount > 9 ? '9+' : totalBadgeCount}</span>}</button>
      <button onClick={() => setPanel(panel === 'profile' ? null : 'profile')} aria-label={`Profile: ${user?.username ? `@${user.username}` : (user?.email || profileDisplayName)}`} aria-expanded={panel === 'profile'} className="flex items-center gap-2 rounded-xl p-1 text-left transition hover:bg-emerald-950/30">{userProfile?.avatarUrl ? <img src={userProfile.avatarUrl} alt={profileDisplayName} className="h-9 w-9 rounded-full border-2 border-emerald-300/60 object-cover"/> : <span className="grid h-9 w-9 place-items-center rounded-full border-2 border-emerald-300/60 bg-white text-xs font-black text-sari-800">{initials}</span>}<span className="hidden lg:block"><span className="block max-w-40 truncate text-sm font-bold text-white">{profileDisplayName}</span><span className="block text-[11px] text-emerald-100/90">{user?.username ? `@${user.username}` : (user?.storeRole || user?.role)}</span></span><ChevronDown size={15} className="hidden text-emerald-100 lg:block"/></button>
    </div>
    {panel && <><button aria-label="Close menu" onClick={() => setPanel(null)} className="fixed inset-0 top-14 z-30 cursor-default bg-transparent sm:top-16"/><div className={`absolute right-3 top-[60px] z-40 rounded-2xl border border-slate-200 bg-white p-3 text-slate-900 shadow-xl sm:top-[68px] lg:right-6 ${panel === 'notifications' ? 'w-[calc(100vw-1.5rem)] max-w-sm' : 'w-72'}`}>{panel === 'notifications' ? <>
      <div className="flex items-center justify-between border-b border-slate-100 px-2 pb-2">
        <div>
          <p className="font-bold text-slate-900">Notifications</p>
          <p className="text-[11px] text-slate-400">{unreadCount} unread alert{unreadCount === 1 ? '' : 's'}</p>
        </div>
        <div className="flex items-center gap-1">
          {unreadCount > 0 && (
            <button type="button" onClick={handleMarkAllRead} className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold text-sari-700 hover:bg-sari-50" title="Mark all as read">
              <CheckCheck size={14}/>Mark read
            </button>
          )}
          {notifications.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              aria-label="Clear notifications"
              title="Clear all notifications"
              className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold text-rose-600 hover:bg-rose-50"
            >
              <Trash2 size={13}/>Clear
            </button>
          )}
          <button onClick={() => setPanel(null)} aria-label="Close notifications" className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"><X size={16}/></button>
        </div>
      </div>
      <div className="mt-2 max-h-[60dvh] space-y-2 overflow-y-auto pr-0.5">
        {syncEnabled && pending > 0 && (
          <button onClick={() => { navigate('/sync'); setPanel(null) }} className="w-full rounded-xl border border-amber-200 bg-amber-50 p-3 text-left transition hover:bg-amber-100/70">
            <p className="text-xs font-extrabold text-amber-900">{pending} sale{pending === 1 ? '' : 's'} pending sync</p>
            <p className="mt-0.5 text-[11px] text-amber-700">Review or retry offline queue in Sync Center.</p>
          </button>
        )}
        {notifications.map((item) => {
          const { Icon, tone } = notificationStyle(item.type, item.severity)
          return (
            <div key={item.id} className={`group relative flex items-start gap-2.5 rounded-xl border p-2.5 transition ${item.read ? 'border-slate-100 bg-white opacity-75' : 'border-slate-200 bg-slate-50/70 shadow-sm'}`}>
              <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border ${tone}`}><Icon size={15}/></span>
              <button type="button" onClick={() => handleOpenNotification(item)} className="min-w-0 flex-1 text-left">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-xs font-bold text-slate-900">{item.title}</p>
                  <span className="shrink-0 text-[10px] text-slate-400">{formatRelativeTime(item.createdAt)}</span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-slate-600">{item.message}</p>
              </button>
              <button type="button" onClick={(e) => handleDismiss(e, item.id)} aria-label={`Dismiss ${item.title}`} className="rounded-md p-1 text-slate-300 hover:bg-slate-100 hover:text-slate-600"><X size={13}/></button>
            </div>
          )
        })}
        {(!syncEnabled || pending === 0) && notifications.length === 0 && (
          <p className="py-8 text-center text-xs text-slate-400">All caught up — no active store alerts.</p>
        )}
      </div>
    </> : <div className="space-y-1">{logoutError && <p role="alert" className="px-3 py-2 text-xs text-rose-700">{logoutError}</p>}<button onClick={() => { navigate('/profile'); setPanel(null) }} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm hover:bg-slate-50"><UserRound size={18}/>My Profile Settings</button>{isOwnerRole && (<><button onClick={() => { navigate('/settings?section=store'); setPanel(null) }} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm hover:bg-slate-50"><Settings size={18}/>Store settings</button><button onClick={() => { navigate('/settings?section=staff'); setPanel(null) }} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm hover:bg-slate-50"><UsersRound size={18}/>Staff management</button></>)}<button onClick={handleLogout} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-rose-700 hover:bg-rose-50"><LogOut size={18}/>Sign out</button></div>}</div></>}
  </header>
}
