import { BarChart3, CircleDollarSign, ContactRound, CreditCard, LayoutDashboard, Package, PanelLeftClose, PanelLeftOpen, ReceiptText, Settings, ShoppingBasket, WalletCards } from 'lucide-react'
import { NavLink, useNavigate } from 'react-router-dom'
import { formatFullName } from '../../utils/name'

export const MAIN_NAV_ITEMS = [
  { label: 'POS', icon: ShoppingBasket, path: '/pos' },
  { label: 'Inventory', icon: Package, path: '/inventory', adminOnly: true },
  { label: 'Reports', icon: BarChart3, path: '/reports', adminOnly: true },
  { label: 'Dashboard', icon: LayoutDashboard, path: '/dashboard' },
  { label: 'Sales & Transactions', icon: ReceiptText, path: '/sales' },
  { label: 'Customers', icon: ContactRound, path: '/customers' },
  { label: 'Utang', icon: WalletCards, path: '/utang' },
  { label: 'GCash Services', icon: CircleDollarSign, path: '/gcash' },
  { label: 'Expenses', icon: CreditCard, path: '/expenses', adminOnly: true },
  { label: 'Settings', icon: Settings, path: '/settings' },
]

export default function Sidebar({ collapsed, onToggle, role, profile = null, user = null }) {
  const navigate = useNavigate()
  const visibleItems = role === 'admin' ? MAIN_NAV_ITEMS : MAIN_NAV_ITEMS.filter((item) => !item.adminOnly)
  const displayName = profile?.displayName || formatFullName(user) || (role === 'admin' ? 'Owner' : 'Cashier')
  const initials = profile?.initials || String(displayName || 'U').slice(0, 2).toUpperCase()
  return (
    <aside className={`sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-slate-200 bg-white transition-[width] duration-300 lg:flex ${collapsed ? 'w-[80px]' : 'w-[248px]'}`}>
      <div className={`flex h-16 items-center border-b border-slate-100 ${collapsed ? 'justify-center px-3' : 'gap-2.5 px-4'}`}>
        <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl border border-emerald-200 bg-sari-50 p-1">
          <img src="/icons/grosari-icon-192-v2.png" className="h-full w-full object-contain" alt="Grosari POS — Sari-Sari Store & Grocery POS System"/>
        </span>
        {!collapsed && (
          <div className="min-w-0">
            <p className="truncate text-base font-black tracking-tight text-slate-950">Grosari POS</p>
            <p className="truncate text-[10px] font-bold uppercase tracking-wider text-sari-700">Sari-Sari &amp; Grocery</p>
          </div>
        )}
      </div>
      <div className="scrollbar-hide flex-1 overflow-y-auto px-3 py-4">
        <nav aria-label="Main navigation" className="space-y-1">
          {visibleItems.map((item) => {
            const Icon = item.icon
            return (
              <NavLink
                key={item.path}
                to={item.path}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) => `relative flex w-full items-center rounded-xl py-2.5 text-sm font-semibold transition ${collapsed ? 'justify-center px-2.5' : 'gap-3 px-3'} ${isActive ? 'border border-emerald-200/80 bg-sari-50 font-bold text-sari-800 shadow-sm' : 'border border-transparent text-slate-600 hover:bg-slate-50 hover:text-slate-900'}`}
              >
                {({ isActive }) => (
                  <>
                    {isActive && <span className="absolute -left-3 h-7 w-1 rounded-r-full bg-amber-400" />}
                    <Icon size={19} strokeWidth={isActive ? 2.3 : 1.9} className={isActive ? 'text-sari-700' : 'text-slate-500'} />
                    {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>}
                  </>
                )}
              </NavLink>
            )
          })}
        </nav>
      </div>
      <div className="border-t border-slate-100 p-3">
        {user && (
          <button
            type="button"
            onClick={() => navigate('/settings?section=profile')}
            className={`mb-2 flex w-full items-center rounded-xl border border-slate-200/80 bg-slate-50/70 p-2 text-left transition hover:border-sari-200 hover:bg-sari-50/50 ${collapsed ? 'justify-center' : 'gap-2.5'}`}
          >
            {profile?.avatarUrl
              ? <img src={profile.avatarUrl} alt={displayName} className="h-8 w-8 shrink-0 rounded-full object-cover ring-2 ring-sari-100"/>
              : <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sari-700 text-[11px] font-black text-white">{initials}</span>}
            {!collapsed && (
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-bold text-slate-900">{displayName}</span>
                <span className="block truncate text-[10px] font-medium text-slate-500">{user?.username ? `@${user.username} · ` : ''}{role === 'admin' ? 'Owner' : 'Cashier'}</span>
              </span>
            )}
          </button>
        )}
        <button onClick={onToggle} className={`flex w-full items-center rounded-xl py-2 text-xs font-semibold text-slate-500 hover:bg-slate-50 hover:text-slate-800 ${collapsed ? 'justify-center' : 'gap-2.5 px-2.5'}`}>
          {collapsed ? <PanelLeftOpen size={18}/> : <PanelLeftClose size={18}/>}
          {!collapsed && 'Collapse sidebar'}
        </button>
        {!collapsed && (
          <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-2.5 text-[10px] font-medium text-slate-400">
            <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500"/>Grosari POS v1.0</span>
            <span>Offline ready</span>
          </div>
        )}
      </div>
    </aside>
  )
}
