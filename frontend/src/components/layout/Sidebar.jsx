import { BarChart3, CircleDollarSign, CreditCard, LayoutDashboard, Package, ReceiptText, Settings, ShoppingBasket, Smartphone, WalletCards } from 'lucide-react'
import { NavLink } from 'react-router-dom'
import { isOwnerRoleValue } from '../../utils/userRole'

export const MAIN_NAV_ITEMS = [
  { label: 'POS', icon: ShoppingBasket, path: '/pos' },
  { label: 'Inventory', icon: Package, path: '/inventory', adminOnly: true },
  { label: 'Reports', icon: BarChart3, path: '/reports', adminOnly: true },
  { label: 'Dashboard', icon: LayoutDashboard, path: '/dashboard' },
  { label: 'Sales & Transactions', icon: ReceiptText, path: '/sales' },
  { label: 'Utang', icon: WalletCards, path: '/utang' },
  { label: 'GCash Services', icon: CircleDollarSign, path: '/gcash' },
  { label: 'e-Load', icon: Smartphone, path: '/eload' },
  { label: 'Expenses', icon: CreditCard, path: '/expenses', adminOnly: true },
  { label: 'Settings', icon: Settings, path: '/settings' },
]

export default function Sidebar({ role, storeRole }) {
  const isOwner = isOwnerRoleValue(role) || isOwnerRoleValue(storeRole)
  const visibleItems = isOwner ? MAIN_NAV_ITEMS : MAIN_NAV_ITEMS.filter((item) => !item.adminOnly)
  return (
    <aside className="hidden border-r border-slate-200 bg-white lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-[248px] lg:flex-col">
      <div className="flex h-16 items-center gap-2.5 border-b border-slate-100 px-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl border border-emerald-200 bg-sari-50 p-1">
          <img src="/icons/grosari-icon-192-v2.png" className="h-full w-full object-contain" alt="Grosari POS — Sari-Sari Store & Grocery POS System"/>
        </span>
        <div className="min-w-0">
          <p className="truncate text-base font-black tracking-tight text-slate-950">Grosari POS</p>
          <p className="truncate text-[10px] font-bold uppercase tracking-wider text-sari-700">Sari-Sari &amp; Grocery</p>
        </div>
      </div>
      <div className="scrollbar-hide flex-1 overflow-y-auto px-3 py-4">
        <nav aria-label="Main navigation" className="space-y-1">
          {visibleItems.map((item) => {
            const Icon = item.icon
            return (
              <NavLink
                key={item.path}
                to={item.path}
                className={({ isActive }) => `relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition ${isActive ? 'bg-sari-700 font-bold text-white shadow-sm' : 'font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}
              >
                {({ isActive }) => (
                  <>
                    <Icon size={19} strokeWidth={isActive ? 2.3 : 1.9} className={`shrink-0 ${isActive ? 'text-amber-300' : 'text-slate-400'}`} />
                    <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                  </>
                )}
              </NavLink>
            )
          })}
        </nav>
      </div>
      <div className="border-t border-slate-100 px-4 py-3 text-[10px] font-medium text-slate-400">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500"/>Grosari POS v1.0</span>
          <span>Offline ready</span>
        </div>
      </div>
    </aside>
  )
}
