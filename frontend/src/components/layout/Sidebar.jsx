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
  { label: 'Settings', icon: Settings, path: '/settings', adminOnly: true },
]

export default function Sidebar({ collapsed, onToggle, role, profile = null, user = null }) {
  const navigate = useNavigate()
  const visibleItems = role === 'admin' ? MAIN_NAV_ITEMS : MAIN_NAV_ITEMS.filter((item) => !item.adminOnly)
  const displayName = profile?.displayName || formatFullName(user) || (role === 'admin' ? 'Owner' : 'Cashier')
  const initials = profile?.initials || String(displayName || 'U').slice(0, 2).toUpperCase()
  return <aside className={`sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-slate-200 bg-white transition-[width] duration-300 lg:flex ${collapsed ? 'w-[88px]' : 'w-[320px]'}`}>
    <div className={`flex h-[184px] items-center border-b border-slate-100 ${collapsed ? 'justify-center px-3' : 'justify-center px-4'}`}><img src={collapsed ? '/icons/grosari-icon-192-v2.png' : '/grosari-logo.png'} className={collapsed ? 'h-16 w-16 shrink-0 object-contain' : 'h-[166px] w-full object-contain'} alt="Grosari POS — Sari-Sari Store & Grocery POS System"/></div>
    <div className="scrollbar-hide flex-1 overflow-y-auto px-4 py-5">
      <nav aria-label="Main navigation" className="space-y-1">{visibleItems.map((item) => { const Icon = item.icon; return <NavLink key={item.path} to={item.path} title={collapsed ? item.label : undefined} className={({ isActive }) => `relative flex w-full items-center rounded-xl py-3 text-sm font-semibold transition ${collapsed ? 'justify-center px-3' : 'gap-3 px-3'} ${isActive ? 'bg-sari-50 text-sari-700' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-800'}`}>{({ isActive }) => <>{isActive && <span className="absolute -left-4 h-8 w-1 rounded-r-full bg-sari-600"/>}<Icon size={21} strokeWidth={isActive ? 2.2 : 1.8}/>{!collapsed && <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>}</>}</NavLink> })}</nav>
    </div>
    <div className="border-t border-slate-100 p-4">{user && role === 'admin' && <button type="button" onClick={() => navigate('/settings?section=profile')} className={`mb-2 flex w-full items-center rounded-xl border border-slate-100 p-2 text-left transition hover:border-sari-200 hover:bg-sari-50/40 ${collapsed ? 'justify-center' : 'gap-2.5'}`}>{profile?.avatarUrl ? <img src={profile.avatarUrl} alt={displayName} className="h-8 w-8 shrink-0 rounded-full object-cover"/> : <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sari-100 text-[11px] font-black text-sari-800">{initials}</span>}{!collapsed && <span className="min-w-0 flex-1"><span className="block truncate text-xs font-bold text-slate-800">{displayName}</span><span className="block truncate text-[10px] text-slate-400">{user?.username ? `@${user.username} · ` : ''}Owner</span></span>}</button>}<button onClick={onToggle} className={`flex w-full items-center rounded-xl py-2.5 text-sm font-semibold text-slate-500 hover:bg-slate-50 hover:text-slate-800 ${collapsed ? 'justify-center' : 'gap-3 px-2'}`}>{collapsed ? <PanelLeftOpen size={20}/> : <PanelLeftClose size={20}/>} {!collapsed && 'Collapse sidebar'}</button>{!collapsed && <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-4 text-[10px] text-slate-400"><span className="flex items-center gap-2"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500"/>Grosari POS v1.0</span><span>Offline ready</span></div>}</div>
  </aside>
}
